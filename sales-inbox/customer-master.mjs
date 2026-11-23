import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { createReviewData } from './communication-review.mjs';
import { redactConversationText } from './sales-grading.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';

const grades = ['S', 'A', 'B', 'C'];
const columns = [
  '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像',
  '正式评级', '评级建议', '下一步', '计划日期', '最后同步时间',
];
const markedNote = /^(?:【测试】|\[测试\]|（测试）|测试[:：])/;
const clean = value => typeof value === 'string' ? value.trim() : '';
const newest = (a, b) => Date.parse(b.at) - Date.parse(a.at);

export class CustomerMasterError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const isMasterCustomer = lead => Boolean(lead && typeof lead.id === 'string' && !lead.feishuPilot &&
  /^[A-Za-z0-9_.-]{1,128}$/.test(lead.id) && !/^(DEMO|TEST)(?:-|$)/i.test(lead.id));

function snapshot(lead, portrait, suggestion, readMessages) {
  const events = (lead.events || []).filter(event => event.at &&
    ['follow', 'grade'].includes(event.type) && !event.revokedAt && !markedNote.test(clean(event.text)));
  const messages = readMessages?.(lead) ?? lead.profile?.chats ?? [];
  const firstOutgoingAt = messages.find(message => message.direction === 'outgoing' || message.from === '我')?.at;
  const lifecycle = customerLifecycle(lead, firstOutgoingAt);
  const chats = messages.filter(chat => chat.at && clean(chat.text))
    .map(chat => ({ at: chat.at, type: '企微聊天', detail: chat.text }));
  const followups = events.filter(event => event.type === 'follow' && event.actor !== '企微归档' && clean(event.text))
    .map(event => ({ at: event.occurredAt || event.at, type: event.channel || '跟进', detail: event.text }));
  const gradeHistory = events.filter(event => event.type === 'grade').map(event => ({
    at: event.at, type: '分级确认', detail: [event.actor, (event.fromGrade || '待分级') + ' → ' + (event.toGrade || '待分级')]
      .filter(Boolean).join(' · '),
  }));
  const planHistory = (lead.events || []).filter(event => event.at && event.type === 'queue-status' && !event.revokedAt)
    .map(event => ({ at: event.at, type: '客户状态', detail: [event.text,
      event.archivedPlan && [event.archivedPlan.nextStep, event.archivedPlan.nextAt].filter(Boolean).join(' · ')]
      .filter(Boolean).join(' · ') }));
  const latest = [...followups, ...chats].sort(newest)[0];
  const details = portrait?.portrait ?? lead.profile?.ai ?? {};
  const needs = Array.isArray(details.needs) ? details.needs.filter(Boolean).slice(0, 3).join('、') : clean(details.needs);
  const summary = [
    needs && '需求｜' + needs,
    clean(details.budget) && '预算｜' + clean(details.budget),
    clean(details.decisionMaker) && '决策｜' + clean(details.decisionMaker),
  ].filter(Boolean).join('。') || clean(portrait?.summary);
  const adopted = suggestion?.at && events.some(event => event.type === 'grade' && event.suggestedAt === suggestion.at);
  return {
    id: lead.id, name: lead.name, owner: lead.owner?.name || '未分派',
    stage: lifecycle.stage,
    latest: redactConversationText(latest?.detail || ''),
    latestAt: latest?.at || null, portrait: redactConversationText(summary),
    grade: grades.includes(lead.grade) ? lead.grade : null,
    suggestion: grades.includes(suggestion?.grade) && !adopted ? suggestion.grade + ' 级 · 待人工确认' : null,
    nextStep: redactConversationText(clean(lifecycle.activePlan.nextStep)), nextAt: lifecycle.activePlan.nextAt || null,
    history: [...followups, ...chats, ...gradeHistory, ...planHistory].sort(newest),
  };
}

function contentFields(current) {
  const day = current.nextAt && /^\d{4}-\d{2}-\d{2}$/.test(current.nextAt) ? current.nextAt : null;
  return {
    '客户 ID': current.id, '客户称呼': current.name, '负责人': current.owner,
    '当前进度': current.stage, '最新跟进情况': current.latest || null,
    '最新客户画像': current.portrait || null, '正式评级': current.grade ? [current.grade] : null,
    '评级建议': current.suggestion, '下一步': current.nextStep || null,
    '计划日期': day ? day + 'T00:00:00+08:00' : null,
  };
}
const contentVersion = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

export function createCustomerMaster({ file, table, url, callFeishu, loadLead, loadPortrait, loadSuggestion, dateFor, readMessages,
  configured = Boolean(table && url) }) {
  const { load, store } = createReviewData(file);
  const running = new Set();

  function view(lead) {
    const current = snapshot(lead, loadPortrait(lead), loadSuggestion(lead), readMessages);
    const state = load()[lead.id];
    const receipt = state?.receipt ?? null;
    const syncState = !configured ? 'unconfigured' : state?.pendingCreate || (receipt && (!receipt.version || receipt.target !== url))
      ? 'needs-review' : !receipt ? 'not-uploaded'
        : receipt.version === contentVersion(contentFields(current)) ? 'synced' : 'updated';
    return { ...current, url: configured ? url : null, configured, receipt, syncState };
  }

  async function lookup(id) {
    const filter = JSON.stringify({ logic: 'and', conditions: [['客户 ID', '==', id]] });
    const result = await callFeishu('+record-list', [
      '--format', 'json', '--limit', '2', ...columns.flatMap(column => ['--field-id', column]), '--filter-json', filter,
    ], table);
    if (!Array.isArray(result.record_id_list) || !Array.isArray(result.data) || !Array.isArray(result.fields) ||
        !columns.every(column => result.fields.includes(column)) || result.record_id_list.length !== result.data.length) {
      throw new CustomerMasterError(502, '飞书客户主表的返回字段有误，请核对表结构');
    }
    if (result.record_id_list.length > 1 || result.has_more) {
      throw new CustomerMasterError(409, '飞书有多行使用这个客户 ID，请合并重复行后再上传');
    }
    if (!result.record_id_list.length) return null;
    const fields = Object.fromEntries(columns.map(column => [column, result.data[0][result.fields.indexOf(column)]]));
    const recordId = result.record_id_list[0];
    if (fields['客户 ID'] !== id || !/^rec[A-Za-z0-9_]+$/.test(recordId)) {
      throw new CustomerMasterError(409, '飞书返回的客户 ID 与所选客户不一致');
    }
    return { recordId, fields };
  }

  function sameFields(row, fields) {
    return columns.every(column => {
      const remote = row.fields[column];
      const local = fields[column];
      if (column === '正式评级') return (remote?.[0] ?? null) === (local?.[0] ?? null);
      if (column === '计划日期') return (remote ? dateFor(remote) : null) === (local ? dateFor(local) : null);
      if (column === '最后同步时间') return new Date(remote).getTime() === new Date(local).getTime();
      return (remote || null) === (local || null);
    });
  }

  async function upload(id) {
    if (!configured) throw new CustomerMasterError(503, '飞书客户主表尚未配置');
    if (running.has(id)) throw new CustomerMasterError(409, '这个客户正在上传，请稍候');
    running.add(id);
    try {
      const match = await lookup(id);
      const state = load()[id];
      if (!match && state?.pendingCreate) {
        throw new CustomerMasterError(409, '上次新建尚未在飞书查到，请核对客户主表后处理，避免重复建行');
      }
      // Read from the saved card after the lookup so a just-saved follow-up is included.
      const lead = loadLead(id);
      if (!isMasterCustomer(lead)) throw new CustomerMasterError(404, '找不到这张客户卡');
      const current = snapshot(lead, loadPortrait(lead), loadSuggestion(lead), readMessages);
      const at = new Date().toISOString();
      const content = contentFields(current);
      const fields = { ...content, '最后同步时间': at };
      if (!match) store(id, { pendingCreate: at });
      await callFeishu('+record-upsert', [
        ...(match ? ['--record-id', match.recordId] : []), '--json', JSON.stringify(fields),
      ], table);

      for (const pause of [0, 350, 900]) {
        if (pause) await delay(pause);
        const verified = await lookup(id);
        if (verified && (!match || match.recordId === verified.recordId) && sameFields(verified, fields)) {
          const recordUrl = new URL(url);
          recordUrl.searchParams.set('record', verified.recordId);
          const receipt = { recordId: verified.recordId, url: recordUrl.href, at, created: !match,
            version: contentVersion(content), target: url };
          store(id, { receipt, pendingCreate: null });
          return view(loadLead(id) || lead);
        }
      }
      throw new CustomerMasterError(502, '飞书暂未读回预期结果，请稍后核对客户主表');
    } finally {
      running.delete(id);
    }
  }

  return { view, upload };
}
