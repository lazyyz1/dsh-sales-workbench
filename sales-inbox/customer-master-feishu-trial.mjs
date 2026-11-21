import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createReviewData } from './communication-review.mjs';

const stateKey = 'customer-master-two-step-trial';
const columns = [
  '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像',
  '正式评级', '评级建议', '下一步', '计划日期', '最后同步时间',
];
const neutral = value => value == null || value === '' || value === '—' ? null : value;
const select = value => Array.isArray(value) ? value[0] ?? null : value;

export class CustomerMasterFeishuTrialError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createCustomerMasterFeishuTrial({ file, table, url, customerId, loadBaseline, loadPreview, callFeishu, dateFor }) {
  const { load, store } = createReviewData(file);
  const testKey = 'TEST-3083-' + createHash('sha256').update('customer-master|' + customerId).digest('hex').slice(0, 12);
  const stateFor = () => load()[stateKey] || { receipts: [] };
  let running = false;

  function view() {
    const state = stateFor();
    const scheduled = state.scheduled;
    return { testKey, url, receipts: state.receipts, scheduled: scheduled && {
      status: scheduled.status, plannedAt: scheduled.plannedAt, receipt: scheduled.receipt, error: scheduled.error,
    } };
  }

  function comparable(name, value) {
    const cell = neutral(value);
    if (cell == null) return null;
    if (name === '正式评级') return select(cell);
    if (name === '计划日期') {
      if (typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}(?:$| )/.test(cell)) return cell.slice(0, 10);
      return dateFor(cell);
    }
    if (name === '最后同步时间') return typeof cell === 'number' ? cell : Date.parse(cell);
    return cell;
  }

  function differences(before, after) {
    return columns.flatMap(name => {
      const oldValue = comparable(name, before[name]), newValue = comparable(name, after[name]);
      return oldValue === newValue ? [] : [{ name, from: neutral(select(before[name])), to: neutral(select(after[name])) }];
    });
  }

  async function lookup() {
    const filter = JSON.stringify({ logic: 'and', conditions: [['客户 ID', '==', testKey]] });
    const data = await callFeishu('+record-list', [
      '--format', 'json', '--limit', '2', ...columns.flatMap(name => ['--field-id', name]), '--filter-json', filter,
    ], table);
    const ids = data.record_id_list;
    if (!Array.isArray(ids) || !Array.isArray(data.fields) || !Array.isArray(data.data) ||
        ids.length !== data.data.length || ids.length > 1 || data.has_more) {
      throw new CustomerMasterFeishuTrialError(409, '测试客户 ID 的查询结果不唯一，先核对客户主表');
    }
    if (!ids.length) return null;
    if (!columns.every(name => data.fields.includes(name))) {
      throw new CustomerMasterFeishuTrialError(409, '客户主表字段有变化，请先核对表结构');
    }
    const fields = Object.fromEntries(columns.map(name => [name, data.data[0][data.fields.indexOf(name)]]));
    if (fields['客户 ID'] !== testKey || !fields['客户称呼']?.startsWith('【测试】')) {
      throw new CustomerMasterFeishuTrialError(409, '匹配行缺少本次测试标记');
    }
    return { id: ids[0], fields };
  }

  function buildPayload(stage, at) {
    const frame = stage === 'B' ? loadBaseline(at) : loadPreview(at);
    const cells = frame.row.fields;
    if (frame.customerId !== customerId || cells.grade !== stage ||
        (stage === 'A' && !frame.confirmedAt)) {
      throw new CustomerMasterFeishuTrialError(409, '演练数据还没有达到本次的分级阶段');
    }
    return {
      '客户 ID': testKey, '客户称呼': '【测试】' + frame.customer, '负责人': frame.owner,
      '当前进度': cells.stage, '最新跟进情况': cells.latest, '最新客户画像': cells.portrait,
      '正式评级': [stage], '评级建议': neutral(cells.suggestion), '下一步': cells.nextStep,
      '计划日期': neutral(cells.nextAt) ? cells.nextAt + 'T00:00:00+08:00' : null,
      '最后同步时间': at,
    };
  }

  async function sync(stage, at) {
    if (!['B', 'A'].includes(stage)) throw new CustomerMasterFeishuTrialError(400, '未知演练阶段');
    if (running) throw new CustomerMasterFeishuTrialError(409, '上一轮手动同步还在进行');
    running = true;
    try {
      const state = stateFor();
      if (state.receipts.some(item => item.stage === stage)) return view();
      const baseline = state.receipts.find(item => item.stage === 'B');
      if (stage === 'A' && !baseline) throw new CustomerMasterFeishuTrialError(409, '请先完成 B 级测试同步');
      if (state.pending && state.pending.stage !== stage) {
        throw new CustomerMasterFeishuTrialError(409, '请先核对上一次未确认的测试写入');
      }
      const match = await lookup();
      if (stage === 'A' && match?.id !== baseline.recordId) {
        throw new CustomerMasterFeishuTrialError(409, 'B 级原行无法核对，已暂停更新');
      }
      if (stage === 'A' && !state.pending && select(match.fields['正式评级']) !== 'B') {
        throw new CustomerMasterFeishuTrialError(409, '原行已不在 B 级，请先核对客户主表');
      }
      if (stage === 'B' && Boolean(match) !== Boolean(state.pending)) {
        throw new CustomerMasterFeishuTrialError(409, match ? '测试客户 ID 已存在，未覆盖这条记录'
          : '上次新增结果尚未确认，先读回核对以免重建');
      }
      const attempt = state.pending ?? {
        stage, fields: buildPayload(stage, at), before: match?.fields ?? null,
      };
      if (stage === 'B' && match && differences(match.fields, attempt.fields).length) {
        throw new CustomerMasterFeishuTrialError(409, '原测试行与上次新增内容不一致，先核对结果');
      }
      if (!state.pending) store(stateKey, { ...state, pending: attempt });
      let verified = match;
      if (!match || differences(match.fields, attempt.fields).length) {
        await callFeishu('+record-upsert', [
          ...(match ? ['--record-id', match.id] : []), '--json', JSON.stringify(attempt.fields),
        ], table);
        for (const wait of [0, 350, 900]) {
          if (wait) await delay(wait);
          verified = await lookup();
          if (verified && !differences(verified.fields, attempt.fields).length) break;
        }
      }
      if (!verified || differences(verified.fields, attempt.fields).length || (match && verified.id !== match.id)) {
        throw new CustomerMasterFeishuTrialError(502, '飞书暂未读回预期行，请稍后核对');
      }
      const receipt = {
        stage, recordId: verified.id, action: stage === 'B' ? '新增测试行' : '更新原行',
        time: attempt.fields['最后同步时间'], changes: attempt.before ? differences(attempt.before, verified.fields) : [],
      };
      store(stateKey, { receipts: [...state.receipts, receipt], pending: null });
      return view();
    } catch (error) {
      if (error instanceof CustomerMasterFeishuTrialError) throw error;
      throw new CustomerMasterFeishuTrialError(502, '飞书测试同步未确认，请先核对目标表和当前权限');
    } finally {
      running = false;
    }
  }

  async function schedule(at) {
    if (running) throw new CustomerMasterFeishuTrialError(409, '上一轮测试还在进行');
    running = true;
    try {
      const state = stateFor();
      if (state.scheduled) return view();
      const confirmed = state.receipts.find(item => item.stage === 'A');
      if (!confirmed) throw new CustomerMasterFeishuTrialError(409, '请先完成 A 级演练同步');
      const row = await lookup();
      if (row?.id !== confirmed.recordId || select(row.fields['正式评级']) !== 'A') {
        throw new CustomerMasterFeishuTrialError(409, '已验收的 A 级测试原行无法核对');
      }
      const today = dateFor(at);
      const todayAt = today + 'T18:30:00+08:00';
      const plannedAt = Date.parse(todayAt) > Date.parse(at) ? todayAt :
        dateFor(Date.parse(today + 'T00:00:00+08:00') + 86400000) + 'T18:30:00+08:00';
      store(stateKey, { scheduled: { status: 'waiting', plannedAt, rowId: row.id, attempts: 0 } });
      return view();
    } finally {
      running = false;
    }
  }

  async function runScheduled(at = new Date().toISOString()) {
    if (running) return;
    const task = stateFor().scheduled;
    if (!task || !['waiting', 'running'].includes(task.status) || Date.parse(task.plannedAt) > Date.parse(at) ||
        Date.parse(task.retryAt) > Date.parse(at)) return;
    running = true;
    const attempt = { ...task, status: 'running', executedAt: task.executedAt ?? at, attempts: task.attempts + 1,
      retryAt: new Date(Date.parse(at) + 90000).toISOString() };
    try {
      store(stateKey, { scheduled: attempt });
      const current = await lookup();
      if (current?.id !== task.rowId || select(current.fields['正式评级']) !== 'A') {
        throw new CustomerMasterFeishuTrialError(409, '测试原行或 A 级无法核对，已暂停定时测试');
      }
      if (!attempt.fields) {
        attempt.fields = {
          '最新跟进情况': '【18:30 定时测试】' + (neutral(current.fields['最新跟进情况']) ?? ''),
          '最后同步时间': attempt.executedAt,
        };
        attempt.before = Object.fromEntries(Object.keys(attempt.fields).map(name => [name, current.fields[name]]));
        store(stateKey, { scheduled: attempt });
      }
      const matches = record => record?.id === task.rowId && Object.entries(attempt.fields).every(([name, value]) =>
        comparable(name, value) === comparable(name, record.fields[name]));
      let verified = current;
      if (!matches(current)) {
        await callFeishu('+record-upsert', ['--record-id', task.rowId, '--json', JSON.stringify(attempt.fields)], table);
        for (const wait of [0, 350, 900]) {
          if (wait) await delay(wait);
          verified = await lookup();
          if (matches(verified)) break;
        }
      }
      if (!matches(verified)) throw new CustomerMasterFeishuTrialError(502, '飞书尚未读回原行更新结果');
      const changes = differences(attempt.before, attempt.fields);
      store(stateKey, { scheduled: {
        status: 'complete', plannedAt: task.plannedAt, rowId: task.rowId, attempts: attempt.attempts,
        receipt: { recordId: verified.id, time: attempt.executedAt, checkedAt: new Date().toISOString(), changes },
      } });
    } catch (error) {
      const message = error instanceof CustomerMasterFeishuTrialError ? error.message : '飞书暂未确认定时测试结果';
      store(stateKey, { scheduled: { ...attempt,
        status: error.status === 409 || attempt.attempts >= 3 ? 'failed' : 'running', error: message } });
    } finally {
      running = false;
    }
  }

  return {
    view, sync, schedule, runScheduled,
    startSchedule() {
      const tick = () => { void runScheduled().catch(() => console.error('[sales-inbox] 客户主表测试定时任务无法读取')); };
      const timer = setInterval(tick, 5000);
      timer.unref();
      tick();
      return () => clearInterval(timer);
    },
  };
}
