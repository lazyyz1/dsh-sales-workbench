import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createDailyFeishuSimulation } from './daily-feishu-simulation.mjs';
import { businessDate, createSalesDaily, makeDailyReport } from './sales-daily.mjs';

const testNote = '【测试】合成电话跟进，用于验证日报补录和撤销。';
const dates = new Set(['统计日期', '计划日期']);
const selects = new Set(['分级', '待办状态', '重点状态']);
const numbers = new Set(['新接客资', '有效跟进客户', '电话客户', '跟进记录', '今日到期', '逾期']);

function makeFixture() {
  const date = businessDate(new Date());
  const runId = 'TEST-3083-' + randomUUID().slice(0, 12);
  const person = { id: runId + '-SALES', name: '【测试】3083 联调销售' };
  const lead = {
    id: runId + '-CUSTOMER', name: '【测试】3083 重点客户', owner: person,
    enteredAt: date + 'T00:00:00+08:00', grade: 'B', stage: '待跟进',
    nextStep: '【测试】确认功能和人数', nextAt: date, events: [],
  };
  return { date, person, lead, records: {}, pendingCreates: {}, receipts: [] };
}

function fieldsFor(table, row) {
  const fields = { 同步键: row.key };
  for (const [name, label] of Object.entries(table.columns)) {
    const value = row.fields[name];
    fields[label] = value == null ? null
      : dates.has(label) ? value + 'T00:00:00+08:00'
      : selects.has(label) ? [value] : value;
  }
  return fields;
}

function normalizedCell(label, value) {
  if (value == null || value === '') return null;
  if (selects.has(label)) return Array.isArray(value) ? value[0] ?? null : value;
  if (dates.has(label)) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$| )/.test(value)
      ? value.slice(0, 10) : businessDate(value);
  }
  if (numbers.has(label)) return Number(value);
  return value;
}

class ManualSyncError extends Error {}

export function createFeishuManualTest({ file, callFeishu, destinations }) {
  // Use the same report projection as 3083 with an isolated synthetic customer.
  const projector = createDailyFeishuSimulation({ file: file + '.projection', makeReport: makeDailyReport, dateFor: businessDate });
  let busy = false;
  const load = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : makeFixture();

  function save(state) {
    const temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(temp, file);
  }

  const project = state => projector.preview([state.lead], [state.person], state.date + 'T12:00:00+08:00').tables;
  const activePhone = state => state.lead.events.find(event => event.type === 'follow' && event.recordedBy && !event.revokedAt);

  function view(state) {
    const current = project(state).find(table => table.id === 'daily').rows[0].fields;
    return {
      date: state.date, salesName: state.person.name, customerName: state.lead.name,
      counts: { followed: current.followed, phoneCustomers: current.phoneCustomers, followEvents: current.followEvents },
      phoneState: activePhone(state) ? '已补录' : state.lead.events.length ? '已撤销' : '未补录',
      receipts: state.receipts,
      destinations: Object.fromEntries(Object.entries(destinations).map(([key, value]) => [key, value.url])),
    };
  }

  async function readRow(tableId, key, columns) {
    const result = await callFeishu('+record-list', [
      '--format', 'json', '--limit', '2', ...columns.flatMap(column => ['--field-id', column]),
      '--filter-json', JSON.stringify({ logic: 'and', conditions: [['同步键', '==', key]] }),
    ], tableId);
    const ids = result.record_id_list;
    if (!Array.isArray(ids) || !Array.isArray(result.fields) || !Array.isArray(result.data) ||
        ids.length !== result.data.length || result.has_more || ids.length > 1) {
      throw new ManualSyncError('同步键查询结果不唯一或无法核对，请检查飞书目标表。');
    }
    if (!ids.length) return null;
    if (!columns.every(column => result.fields.includes(column))) {
      throw new ManualSyncError('飞书表字段有变化，请先核对字段映射。');
    }
    return {
      recordId: ids[0],
      cells: Object.fromEntries(columns.map(column => [column, result.data[0][result.fields.indexOf(column)]])),
    };
  }

  async function syncTable(state, table) {
    const row = table.rows[0];
    const { id: tableId } = destinations[table.id];
    const fields = fieldsFor(table, row);
    const columns = Object.keys(fields);
    const nameColumn = table.id === 'daily' ? '销售' : '客户称呼';
    const testKey = table.id === 'daily' ? state.date + '|' + state.person.id : state.lead.id;
    if (!state.person.id.startsWith('TEST-3083-') || !state.lead.id.startsWith('TEST-3083-') ||
        row.key !== testKey || !fields[nameColumn].startsWith('【测试】')) {
      throw new ManualSyncError('此入口只允许同步合成测试记录。');
    }
    const matching = await readRow(tableId, row.key, columns);
    if ((matching && matching.cells[nameColumn] !== fields[nameColumn]) ||
        (state.records[table.id] && matching?.recordId !== state.records[table.id])) {
      throw new ManualSyncError('飞书记录与本次测试不匹配，请先核对同步键。');
    }
    if (!matching && state.pendingCreates[table.id]) {
      throw new ManualSyncError('上次新增尚未确认。请检查飞书测试记录，避免重复写入。');
    }
    const same = record => columns.every(label =>
      normalizedCell(label, fields[label]) === normalizedCell(label, record.cells[label]));
    let action = '无变化';
    if (!matching || !same(matching)) {
      if (!matching) {
        state.pendingCreates[table.id] = true;
        save(state);
      }
      await callFeishu('+record-upsert', [
        ...(matching ? ['--record-id', matching.recordId] : []), '--json', JSON.stringify(fields),
      ], tableId);
      action = matching ? '更新' : '新增';
    }
    let remote = matching;
    if (action !== '无变化') {
      for (const wait of [0, 350, 900]) {
        if (wait) await delay(wait);
        remote = await readRow(tableId, row.key, columns);
        if (remote && same(remote)) break;
      }
    }
    if (!remote || !same(remote) || (matching && remote.recordId !== matching.recordId)) {
      throw new ManualSyncError('飞书暂未读回预期结果，可稍后再试。');
    }
    state.records[table.id] = remote.recordId;
    delete state.pendingCreates[table.id];
    save(state);
    return { table: table.title, recordId: remote.recordId, action };
  }

  async function changePhone(state, revoke) {
    const event = activePhone(state);
    if (revoke ? !event : event) throw new ManualSyncError(revoke ? '没有可撤销的测试电话。' : '已有一条待撤销的测试电话。');
    const daily = createSalesDaily({
      loadLeads: () => [state.lead], peopleFor: () => [state.person],
      saveLeads(leads) { state.lead = leads[0]; save(state); },
    });
    const body = revoke ? { action: 'revoke-backfill', eventId: event.id }
      : { action: 'backfill', channel: '电话', occurredAt: state.date + 'T00:00', note: testNote };
    const response = await daily(new Request('http://dsh.internal/api/sales/daily?actor=' + state.person.id, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, id: state.lead.id }),
    }));
    if (!response.ok) throw new ManualSyncError((await response.json()).error || '测试跟进操作失败。');
  }

  return async action => {
    const headers = { 'cache-control': 'no-store' };
    if (!action) return Response.json(view(load()), { headers });
    if (busy) return Response.json({ error: '正在处理上一条联调操作。' }, { headers, status: 409 });
    busy = true;
    try {
      const state = load();
      if (action === 'feishu-test-sync') {
        const results = [];
        for (const table of project(state)) results.push(await syncTable(state, table));
        const current = view(state);
        state.receipts.push({ at: new Date().toISOString(), phoneState: current.phoneState, counts: current.counts, results });
        save(state);
      } else {
        await changePhone(state, action === 'feishu-test-revoke');
      }
      return Response.json(view(state), { headers });
    } catch (error) {
      if (!(error instanceof ManualSyncError)) console.error('[sales-inbox] 飞书手动联调未完成', error.message);
      return Response.json({ error: error instanceof ManualSyncError ? error.message : '飞书联调未确认，请核对目标表和当前登录权限。' },
        { status: 502, headers });
    } finally {
      busy = false;
    }
  };
}
