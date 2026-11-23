import { redactConversationText } from './sales-grading.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { createVersionedUpload } from './versioned-upload.mjs';
import { dossierFields } from './customer-dossier.mjs';

const grades = ['S', 'A', 'B', 'C'];
const columns = [
  '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像',
  '正式评级', '评级建议', '下一步', '计划日期', '最后同步时间',
];
export const dossierTableFields = [
  ...columns.filter(name => !['正式评级', '计划日期', '最后同步时间'].includes(name)).map(name => ({ name, type: 'text' })),
  ...Object.values(dossierFields).map(name => ({ name, type: 'text' })),
  { name: '最近联系时间', type: 'datetime' },
  { name: '计划日期', type: 'datetime' }, { name: '最后同步时间', type: 'datetime' },
  { name: '正式评级', type: 'select', multiple: false, options: grades.map(name => ({ name })) },
];
const clean = value => typeof value === 'string' ? value.trim() : '';
const newest = (a, b) => Date.parse(b.at) - Date.parse(a.at);

export class CustomerMasterError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const isMasterCustomer = lead => Boolean(lead && typeof lead.id === 'string' && !lead.feishuPilot &&
  /^[A-Za-z0-9_.-]{1,128}$/.test(lead.id) && !/^(DEMO|TEST)(?:-|$)/i.test(lead.id));

function snapshot(lead, portrait, suggestion, messages, dossier) {
  const events = (lead.events || []).filter(event => event.at &&
    ['follow', 'grade'].includes(event.type) && !event.revokedAt);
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
  const latest = dossier ? dossier.latest : [...followups, ...chats].sort(newest)[0];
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
    firstFollowAt: lead.firstFollowAt || firstOutgoingAt || null,
    grade: grades.includes(lead.grade) ? lead.grade : null,
    suggestion: grades.includes(suggestion?.grade) && !adopted ? suggestion.grade + ' 级 · 待人工确认' : null,
    nextStep: redactConversationText(clean(lifecycle.activePlan.nextStep)), nextAt: lifecycle.activePlan.nextAt || null,
    dossier: dossier || null,
    history: [...(dossier ? dossier.activities : [...followups, ...chats]), ...gradeHistory, ...planHistory].sort(newest),
  };
}

function contentFields(current, original) {
  const day = current.nextAt && /^\d{4}-\d{2}-\d{2}$/.test(current.nextAt) ? current.nextAt : null;
  const fields = {
    '客户 ID': current.id, '客户称呼': current.name, '负责人': current.owner,
    '当前进度': current.stage, '最新跟进情况': current.latest || null,
    '最新客户画像': current.portrait || null, '正式评级': current.grade ? [current.grade] : null,
    '评级建议': current.suggestion, '下一步': current.nextStep || null,
    '计划日期': day ? day + 'T00:00:00+08:00' : null,
  };
  if (!original) return fields;
  return { ...fields, '同步键': current.id,
    ...Object.fromEntries(Object.entries(dossierFields)
      .map(([key, label]) => [label, redactConversationText(current.dossier?.fields[key]?.value || '') || null])),
    ...(current.firstFollowAt ? { '首联状态': ['已首联'], '首联时间': current.firstFollowAt } : {}),
    '下次跟进时间': fields['计划日期'],
    '最近联系时间': current.dossier?.lastContactAt || null };
}

export function createCustomerMaster({ file, table, url, callFeishu, loadLead, loadPortrait, loadSuggestion, dateFor, readMessages,
  dossierFor, dossierJob, originalRows = {}, original = false, configured = Boolean(table && url) }) {
  const keyColumn = original ? '同步键' : '客户 ID';
  const requested = original ? ['同步键', '首联状态', '首联时间', '下次跟进时间', ...dossierTableFields.map(field => field.name)] : columns;
  const transfer = createVersionedUpload({ file, target: ['customer-master',table,url], url, ErrorType: CustomerMasterError,
    lookup, matches: sameFields,
    send: (id, fields) => {
      let payload = fields;
      if (original && !id) {
        const lead = loadLead(fields['同步键']);
        payload = { '联调记录': fields['客户称呼'], '接待员工': fields['负责人'], '添加方式': lead.source || null,
          '添加时间': lead.enteredAt || null, '首联状态': [lead.firstFollowAt ? '已首联' : '待首联'],
          '首联时间': lead.firstFollowAt || null, '下次跟进时间': fields['计划日期'], ...fields };
      }
      return callFeishu('+record-upsert', [...(id ? ['--record-id', id] : []), '--json', JSON.stringify(payload)], table);
    },
  });

  function currentFor(lead) {
    const messages = readMessages?.(lead) ?? lead.profile?.chats ?? [];
    return snapshot(lead, loadPortrait(lead), loadSuggestion(lead), messages, dossierFor?.(lead, messages));
  }

  function view(lead) {
    const current = currentFor(lead);
    const { receipt, syncState } = configured ? transfer.state(lead.id, contentFields(current, original)) : { receipt: null, syncState: 'unconfigured' };
    return { ...current, url: configured ? url : null, configured, receipt, syncState,
      queued: original ? dossierJob?.(lead.id) || null : null };
  }

  async function lookup(id) {
    const filter = JSON.stringify({ logic: 'and', conditions: [[keyColumn, '==', id]] });
    const result = await callFeishu('+record-list', [
      '--format', 'json', '--limit', '2', ...requested.flatMap(column => ['--field-id', column]), '--filter-json', filter,
    ], table);
    if (!Array.isArray(result.record_id_list) || !Array.isArray(result.data) || !Array.isArray(result.fields) ||
        !requested.every(column => result.fields.includes(column)) || result.record_id_list.length !== result.data.length) {
      throw new CustomerMasterError(502, '飞书客户主表的返回字段有误，请核对表结构');
    }
    if (result.record_id_list.length > 1 || result.has_more) {
      throw new CustomerMasterError(409, '飞书有多行使用这个客户 ID，请合并重复行后再上传');
    }
    if (!result.record_id_list.length) return null;
    const fields = Object.fromEntries(requested.map(column => [column, result.data[0][result.fields.indexOf(column)]]));
    const recordId = result.record_id_list[0];
    if (fields[keyColumn] !== id || !/^rec[A-Za-z0-9_]+$/.test(recordId)) {
      throw new CustomerMasterError(409, '飞书返回的客户 ID 与所选客户不一致');
    }
    if (original && originalRows[id] && originalRows[id] !== recordId) {
      throw new CustomerMasterError(409, '飞书同步键没有指向验收时记录的原行，请先核对。');
    }
    return { id: recordId, fields };
  }

  function sameFields(row, fields) {
    return Object.keys(fields).every(column => {
      const remote = row.fields[column];
      const local = fields[column];
      if (['正式评级', '首联状态'].includes(column)) return (remote?.[0] ?? null) === (local?.[0] ?? null);
      if (['计划日期', '下次跟进时间'].includes(column)) return (remote ? dateFor(remote) : null) === (local ? dateFor(local) : null);
      if (['最后同步时间', '最近联系时间', '首联时间'].includes(column)) {
        return (remote ? new Date(remote).getTime() : null) === (local ? new Date(local).getTime() : null);
      }
      return (remote || null) === (local || null);
    });
  }

  async function upload(id) {
    if (!configured) throw new CustomerMasterError(503, '飞书客户主表尚未配置');
    const lead = loadLead(id);
    if (!isMasterCustomer(lead)) throw new CustomerMasterError(404, '找不到这张客户卡');
    const current = currentFor(lead);
    const content = contentFields(current, original);
    await transfer.upload(id, content, {
      stamp: fields => ({ ...fields, '最后同步时间': new Date().toISOString() }),
      beforeWrite(remote) {
        if (!original || remote) return;
        if (current.dossier?.unresolvedIdentity) throw new CustomerMasterError(409, '发现可能是同一客户的原档案，先核实身份再建飞书记录。');
        if (originalRows[id] || lead.feishuStage || lead.feishuCreateUncertain) {
          throw new CustomerMasterError(409, '暂时找不到原飞书行，请核对原表同步键后再更新。');
        }
      },
    });
    return view(loadLead(id) || lead);
  }

  return { view, upload };
}
