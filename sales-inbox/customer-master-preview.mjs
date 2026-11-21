import { createHash } from 'node:crypto';
import { createReviewData } from './communication-review.mjs';

const fields = [
  ['stage', '当前进度'], ['latest', '最新跟进情况'], ['portrait', '最新客户画像'],
  ['grade', '正式评级'], ['suggestion', '评级建议'], ['nextStep', '下一步'], ['nextAt', '计划日期'],
];
const sourceKey = 'customer-master-demo';
const clean = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const dayStart = day => Date.parse(day + 'T00:00:00+08:00');
const testNote = /^(?:【测试】|\[测试\]|（测试）|测试[:：])/;
const byNewest = (a, b) => Date.parse(b.at) - Date.parse(a.at);

export class CustomerMasterPreviewError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function recentChat(lead) {
  return (lead.profile?.chats || []).filter(chat => chat.at && clean(chat.text)).sort(byNewest)[0];
}

function portraitText(lead, latestPortrait) {
  const details = latestPortrait?.portrait ?? lead.profile?.ai ?? {};
  const needs = Array.isArray(details.needs) ? details.needs.filter(Boolean).slice(0, 3).join('、') : clean(details.needs);
  return [
    needs && '需求｜' + needs,
    clean(details.budget) && '预算｜' + clean(details.budget),
    clean(details.decisionMaker) && '决策｜' + clean(details.decisionMaker),
  ].filter(Boolean).join('。') || clean(latestPortrait?.summary) || '待积累沟通依据';
}

function originalHistory(lead) {
  const entries = (lead.events || []).filter(event => ['grade', 'import', 'follow'].includes(event.type) &&
    !event.revokedAt && event.at && !testNote.test(clean(event.text)));
  const history = entries.map(event => ({
    at: event.at, type: { grade: '分级历史', follow: '跟进记录', import: '客资进入' }[event.type],
    detail: event.type === 'grade'
      ? [event.actor, (event.fromGrade || '待分级') + ' → ' + (event.toGrade || '待分级')].filter(Boolean).join(' · ')
      : clean(event.text),
  }));
  const chat = recentChat(lead);
  if (chat) history.push({ at: chat.at, type: '企微原话', detail: clean(chat.text) });
  return history.sort(byNewest).slice(0, 12);
}

export function customerMasterBaseline(lead, portrait, draft, at) {
  const latest = (lead.events || []).filter(event => event.type === 'follow' && event.at && !event.revokedAt &&
    event.actor !== '企微归档' && clean(event.text) && !testNote.test(clean(event.text)))
    .map(event => ({ ...event, at: event.occurredAt || event.at }));
  const chat = recentChat(lead);
  if (chat) latest.push(chat);
  const first = latest.sort(byNewest)[0];
  const adopted = (lead.events || []).some(event => event.type === 'grade' && event.suggestedAt === draft?.at && draft?.at);
  const fields = {
    stage: lead.stage || '待跟进', latest: clean(first?.text) || '暂无有效跟进记录', portrait: portraitText(lead, portrait),
    grade: lead.grade || '待分级', suggestion: draft && !adopted ? draft.grade + ' 级 · 待人工确认' : '—',
    nextStep: lead.nextStep || '待安排', nextAt: lead.nextAt || '—',
  };
  return {
    customerId: lead.id, customer: lead.name, owner: lead.owner?.name || '未分派', createdAt: at,
    row: { id: 'preview-' + createHash('sha256').update(lead.id).digest('hex').slice(0, 12), fields, syncedAt: null },
    draft: { ...fields }, originalHistory: originalHistory(lead), simulationHistory: [],
    follow: null, confirmedAt: null, receipt: null,
  };
}

export function createCustomerMasterPreview({ file, customerId, loadLeads, loadPortrait, loadSuggestion, dateFor }) {
  const { load, store } = createReviewData(file);

  function build(at) {
    const saved = load()[sourceKey];
    if (saved) return saved;
    const lead = loadLeads().find(l => l.id === customerId);
    if (!lead) throw new CustomerMasterPreviewError(404, '未找到演练客户');
    return customerMasterBaseline(lead, loadPortrait(lead), loadSuggestion(lead), at);
  }

  function changesFor(state) {
    return fields.flatMap(([key, label]) => state.row.fields[key] === state.draft[key] ? [] :
      [{ key, label, before: state.row.fields[key], after: state.draft[key] }]);
  }

  return (action = '', at = new Date().toISOString()) => {
    const state = build(at);
    if (action === 'master-simulate-followup' && !state.follow) {
      const date = dateFor(at);
      const nextAt = dateFor(dayStart(date) + 86400000);
      const following = '客户同意次日 15:00 电话聊落地方案，首批约 6 人试用，优先解决漏跟提醒，预算还待确认。';
      state.follow = { at, nextAt };
      state.draft = {
        ...state.draft, stage: '已预约', latest: following,
        portrait: '需求｜内部销售工作台、漏跟提醒。试用人员｜首批约 6 人。预算｜待确认。决策｜待确认。',
        suggestion: 'A 级 · 待人工确认', nextStep: '15:00 电话聊落地方案，确认优先功能和试用人数', nextAt,
      };
      state.simulationHistory.unshift({ at, type: '演练跟进', detail: following });
      store(sourceKey, state);
    }
    if (action === 'master-confirm-grade' && state.follow && !state.confirmedAt) {
      const oldGrade = state.draft.grade;
      const confirmedAt = new Date(Math.max(Date.parse(at), (Date.parse(state.row.syncedAt) || 0) + 1000)).toISOString();
      state.draft.grade = 'A';
      state.draft.suggestion = 'A 级 · 已模拟确认';
      state.confirmedAt = confirmedAt;
      state.simulationHistory.unshift({ at: confirmedAt, type: '模拟人工确认', detail: oldGrade + ' → A，客户同意聊具体落地方案。' });
      store(sourceKey, state);
    }
    if (action === 'master-simulate-sync' && state.follow) {
      const changes = changesFor(state);
      if (changes.length) {
        const after = Math.max(Date.parse(at), Date.parse(state.confirmedAt) || 0, (Date.parse(state.row.syncedAt) || 0) + 1000);
        const date = dateFor(after);
        const cutoff = date + 'T18:30:00+08:00';
        const scheduledAt = Date.parse(cutoff) < after
          ? dateFor(dayStart(date) + 86400000) + 'T18:30:00+08:00' : cutoff;
        state.row = { ...state.row, fields: { ...state.draft }, syncedAt: scheduledAt };
        state.receipt = { action: '更新原行', at: scheduledAt, rowId: state.row.id, changes };
        state.simulationHistory.unshift({ at: scheduledAt, type: '模拟定时同步', detail: '同一客户原行更新 ' + changes.length + ' 个字段。' });
        store(sourceKey, state);
      }
    }
    return { ...state, fields, pending: changesFor(state) };
  };
}
