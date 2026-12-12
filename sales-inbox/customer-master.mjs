import { legacyArchiveActor } from './followup-events.mjs';
import { manualGradeLocked, redactConversationText } from './sales-grading.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { createVersionedUpload } from './versioned-upload.mjs';
import { currentDossierSummary, dossierFields } from './customer-dossier.mjs';
import { dialogueDossierFields } from './customer-dossier-extraction.mjs';
import { purchasePlanApplies } from './purchase-grading.mjs';
import { isRetired, retiredMessage } from './retired-tables.mjs';

const grades = ['S', 'A', 'B', 'C'];
const columns = [
  '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像',
  '正式评级', '评级建议', '下一步', '计划日期', '最后同步时间',
];
export const customerMasterFields = columns.map(name => {
  if (['计划日期', '最后同步时间'].includes(name)) return { name, type: 'datetime' };
  if (name === '正式评级') return { name, type: 'select', options: grades.map(value => ({ name: value })) };
  return { name, type: 'text' };
});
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

function snapshot(lead, portrait, suggestion, messages, dossier, automatic, dateFor) {
  const events = (lead.events || []).filter(event => event.at &&
    ['follow', 'grade'].includes(event.type) && !event.revokedAt);
  const firstOutgoingAt = messages.find(message => message.direction === 'outgoing' || message.from === '我')?.at;
  const lifecycle = customerLifecycle(lead, firstOutgoingAt);
  const chats = messages.filter(chat => chat.at && clean(chat.text))
    .map(chat => ({ at: chat.at, type: '企微聊天', detail: chat.text }));
  const followups = events.filter(event => event.type === 'follow' && event.actor !== legacyArchiveActor && clean(event.text))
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
  const legacySummary = [
    needs && '需求｜' + needs,
    clean(details.budget) && '预算｜' + clean(details.budget),
    clean(details.decisionMaker) && '决策｜' + clean(details.decisionMaker),
  ].filter(Boolean).join('。') || clean(portrait?.summary);
  const summary = dossier ? [currentDossierSummary(dossier),
    portrait?.stale ? '分析待更新' : portrait?.at ? '分析于 ' + dateFor(portrait.at) : ''].filter(Boolean).join('。')
    : legacySummary;
  const adopted = suggestion?.at && events.some(event => event.type === 'grade' && event.suggestedAt === suggestion.at);
  const manual = manualGradeLocked(lead);
  const grade = grades.includes(lead.grade) ? lead.grade : manual ? null : automatic?.grade || null;
  const manualEvent = events.find(event => event.type === 'grade');
  const basis = manual ? manualEvent?.gradeReason || manualEvent?.cReason || ''
    : automatic ? [automatic.reason, ...automatic.evidence.map(item => [item.at ? dateFor(item.at) : '', item.text].filter(Boolean).join(' '))].join('｜') : '';
  return {
    id: lead.id, name: lead.name, owner: lead.owner?.name || '未分派',
    stage: lifecycle.stage,
    latest: redactConversationText(latest?.detail || ''),
    latestAt: latest?.at || null, portrait: redactConversationText(summary),
    firstFollowAt: lead.firstFollowAt || firstOutgoingAt || null,
    grade, gradeSource: manual ? '人工' : automatic ? '系统' : null, gradeBasis: redactConversationText(basis),
    gradeCleared: manual && !grade,
    suggestion: !automatic && grades.includes(suggestion?.grade) && !adopted ? suggestion.grade + ' 级 · 待人工确认' : null,
    nextStep: redactConversationText(clean(lifecycle.activePlan.nextStep)), nextAt: lifecycle.activePlan.nextAt || null,
    dossier: dossier || null,
    history: [...(dossier ? dossier.activities : [...followups, ...chats]), ...gradeHistory, ...planHistory].sort(newest),
  };
}

function contentFields(current, original, dialogue = {}, autoGradeBasis = false) {
  const day = current.nextAt && /^\d{4}-\d{2}-\d{2}$/.test(current.nextAt) ? current.nextAt : null;
  const fields = {
    '客户 ID': current.id, '客户称呼': current.name, '负责人': current.owner,
    '当前进度': current.stage, '最新跟进情况': current.latest || null,
    '最新客户画像': current.portrait || null, '正式评级': current.grade ? [current.grade] : null,
    '评级建议': current.suggestion, '下一步': current.nextStep || null,
    '计划日期': day ? day + 'T00:00:00+08:00' : null,
  };
  if (current.purchase && (!current.unifiedGrade && !current.purchase.active?.effective || current.purchase.legacy?.grade === 'D')) delete fields['正式评级'];
  if (!original) return fields;
  const known = Object.fromEntries(Object.entries(fields).filter(([,value]) => value !== null && value !== ''));
  const dossier = Object.fromEntries(Object.entries({ ...dossierFields, ...dialogue }).flatMap(([key, label]) => {
    const item = current.dossier?.fields[key];
    const value = redactConversationText(item?.value || '');
    return value || item?.manual || item?.withdrawn ? [[label, value || null]] : [];
  }));
  // 原客户表沿用旧口径：负责人 / 接待员工写企微显示名（表上的飞书自动化按它通报）
  const receiver = current.ownerWeCom || current.owner;
  return { ...known, '负责人': receiver, '接待员工': receiver, '同步键': current.id, ...dossier,
    ...(autoGradeBasis && current.gradeCleared ? { '正式评级': null, '评级依据': null } : {}),
    ...(autoGradeBasis && current.gradeBasis ? { '评级依据': [current.gradeSource, current.gradeBasis].filter(Boolean).join('｜') } : {}),
    ...(current.firstFollowAt ? { '首联状态': ['已首联'], '首联时间': current.firstFollowAt } : {}),
    ...(fields['计划日期'] ? { '下次跟进时间': fields['计划日期'] } : {}),
    ...(current.dossier?.lastContactAt ? { '最近联系时间': current.dossier.lastContactAt } : {}) };
}

const empty = value => value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);

function formalPreview(current) {
  const sourced = {
    '客户姓名': 'customerName', '机构名称': 'company', '所在地区': 'region',
    '机构规模': 'scale', '年流水（万元，注明年份）': 'annualRevenue',
    '预算': 'budget', '核心需求': 'needs', '决策关系': 'decision', '联系限制': 'contact',
  };
  const data = Object.entries(sourced).flatMap(([field, key]) => {
    const result = current.dossier?.fields[key];
    if (!result?.value && !result?.manual && !result?.withdrawn) return [];
    return [{ field, value: result.value || null, at: result.source?.at || null,
      evidence: redactConversationText(result.source?.excerpt || ''),
      state: result.state,
      items: result.items?.map(item => ({ value: redactConversationText(item.value), evidence: redactConversationText(item.excerpt),
        at: item.at, evidenceId: item.evidenceId })),
      origin: result.manual ? '人工修正' : '客户表达' }];
  });
  if (current.nextStep) data.push({ field: '下一步跟进', value: current.nextStep, origin: '销售已保存计划' });
  if (current.nextAt) data.push({ field: '下次跟进时间', value: current.nextAt, origin: '销售已保存计划' });
  if (current.dossier?.lastContactAt) data.push({
    field: '最近沟通时间', value: current.dossier.lastContactAt, origin: '实际聊天时间',
  });
  return data;
}

export function createCustomerMaster({ file, table, url, callFeishu, loadLead, loadPortrait, loadSuggestion, dateFor, readMessages,
  dossierFor, dossierJob, projectionPending, gradeView, loadAutomaticGrade, loadPurchaseRating, originalRows = {}, original = false, dialogueColumns = [],
  autoGradeBasis = false, configured = Boolean(table && url), preflight, fieldMapping = {},
  weComName = lead => lead.wecom?.memberName || null, retired = isRetired }) {
  const dialogue = Object.fromEntries(Object.entries(dialogueDossierFields).filter(([key]) => original && dialogueColumns.includes(key)));
  const keyColumn = original ? '同步键' : '客户 ID';
  const requested = original ? ['同步键', '接待员工', '首联状态', '首联时间', '下次跟进时间',
    ...dossierTableFields.map(field => field.name), ...Object.values(dialogue), ...(autoGradeBasis ? ['评级依据'] : [])] : columns;
  const mapped = name => Object.hasOwn(fieldMapping, name) ? fieldMapping[name] : name;
  const mappedNames = [...new Set([...requested, ...(original ? ['联调记录', '添加方式', '添加时间'] : [])])];
  const namesValid = new Set(mappedNames.map(mapped)).size === mappedNames.length;
  let schema;
  function prepare() {
    if (!Object.keys(fieldMapping).length) return;
    if (!namesValid) throw new CustomerMasterError(409, '客户表字段映射冲突');
    schema ??= (async () => {
      const result = await callFeishu('+field-list', [], table);
      const types = new Map((result.fields || []).map(field => [field.name, field.type]));
      const expected = new Map((original ? dossierTableFields : customerMasterFields).map(field => [field.name, field.type]));
      const extras = { 首联状态: 'select', 首联时间: 'datetime', 下次跟进时间: 'datetime', 添加时间: 'datetime' };
      const wrong = mappedNames.filter(name => Object.hasOwn(fieldMapping, name) &&
        types.get(mapped(name)) !== (expected.get(name) || extras[name] || 'text'));
      if (wrong.length) throw new CustomerMasterError(409, '请核对客户表字段映射及类型：' + wrong.join('、'));
    })().catch(error => { schema = undefined; throw error; });
    return schema;
  }
  const transfer = createVersionedUpload({ file, target: ['customer-master',table,url], url, ErrorType: CustomerMasterError,
    preflight, prepare, lookup, matches: sameFields,
    send: (id, fields) => {
      let payload = fields;
      if (original && !id) {
        const lead = loadLead(fields['同步键']);
        payload = { '联调记录': fields['客户称呼'], '接待员工': fields['负责人'], '添加方式': lead.source || null,
          '添加时间': lead.enteredAt || null, '首联状态': [lead.firstFollowAt ? '已首联' : '待首联'],
          '首联时间': lead.firstFollowAt || null, '下次跟进时间': fields['计划日期'], ...fields };
      }
      const encoded = Object.fromEntries(Object.entries(payload).map(([column, value]) => [mapped(column), value]));
      return callFeishu('+record-upsert', [...(id ? ['--record-id', id] : []), '--json', JSON.stringify(encoded)], table);
    },
  });

  function project(lead) {
    const messages = readMessages?.(lead) ?? lead.profile?.chats ?? [];
    const purchase = loadPurchaseRating?.(lead);
    const active = purchase?.active;
    const dossier = dossierFor?.(lead, messages);
    let projected = dossier;
    if (dossier && purchase?.items.length) {
      const fields = { ...dossier.fields };
      for (const field of ['needs', 'decision', 'budget']) {
        const current = active?.fields[field];
        fields[field] = { ...fields[field], value: current?.value || '', state: current?.state || 'unknown',
          manual: Boolean(current?.manual), items: [], withdrawn: false, source: current?.source?.evidence || null };
      }
      projected = { ...dossier, fields };
    }
    const current = { ...snapshot(lead, loadPortrait(lead), loadSuggestion(lead), messages, projected,
      purchase ? null : loadAutomaticGrade?.(lead), dateFor), ownerWeCom: weComName(lead) };
    if (!purchase) return current;
    const suggestions = purchase.items.map(item => [
      item.name, item.effective?.cleared ? '已人工清空' : item.effective?.grade ? '生效 ' + item.effective.grade : '待确认评级',
      item.candidate.grade ? (item.candidate.status === 'ready' ? 'AI 建议 ' : '上次依据支持 ') + item.candidate.grade : '待判断',
      item.review ? '待复核' : '',
      ({ stopped: '停止联系', paused: '暂停跟进', won: '已成交', closed: '已关闭' })[item.restriction.status],
    ].filter(Boolean).join(' · '));
    const legacyText = purchase.legacy?.grade ? '历史 ' + purchase.legacy.grade + ' · 适用事项待核' : '';
    const keepGrade = purchase.legacy?.grade === 'D';
    return { ...current, purchase,
      portrait: redactConversationText([purchase.globalStop || keepGrade ? '主动跟进受限' : '', active ? '当前事项｜' + active.name : '',
        suggestions.join('；'), legacyText, current.portrait].filter(Boolean).join('。')),
      grade: keepGrade ? null : active?.effective?.grade || null,
      gradeCleared: !keepGrade && Boolean(active?.effective?.cleared),
      gradeSource: active?.effective?.source === 'system' ? '系统' : active?.effective ? '人工' : null,
      gradeBasis: !keepGrade && active?.effective ? active.name + '｜' + (active.effective.reason || '已确认') : '',
      suggestion: redactConversationText([suggestions.join('；'), legacyText].filter(Boolean).join('。')) || null,
      nextStep: purchasePlanApplies(lead, purchase) ? current.nextStep : '',
      nextAt: purchasePlanApplies(lead, purchase) ? current.nextAt : null,
    };
  }

  function currentFor(lead) {
    const current = project(lead);
    if (!gradeView || lead.grade === 'D' || current.purchase?.legacy?.grade === 'D') return current;
    const view = gradeView(lead);
    // The formal select column supports only S/A/B/C. A pending grade clears a previously written grade.
    return { ...current, unifiedGrade: true, grade: grades.includes(view.grade) ? view.grade : null,
      gradeSource: view.source, gradeBasis: view.reason, gradeCleared: !grades.includes(view.grade),
      suggestion: current.purchase ? current.suggestion : null };
  }

  function view(lead) {
    const current = currentFor(lead);
    const { receipt, syncState } = configured ? transfer.state(lead.id, contentFields(current, original, dialogue, autoGradeBasis)) : { receipt: null, syncState: 'unconfigured' };
    return { ...current, url: configured ? url : null, configured, receipt, syncState,
      queued: original ? dossierJob?.(lead.id) || null : null };
  }

  async function lookup(id) {
    if (!namesValid) throw new CustomerMasterError(409, '客户表字段映射冲突');
    const filter = JSON.stringify({ logic: 'and', conditions: [[mapped(keyColumn), '==', id]] });
    const result = await callFeishu('+record-list', [
      '--format', 'json', '--limit', '2', ...requested.flatMap(column => ['--field-id', mapped(column)]), '--filter-json', filter,
    ], table);
    if (!Array.isArray(result.record_id_list) || !Array.isArray(result.data) || !Array.isArray(result.fields) ||
        !requested.every(column => result.fields.includes(mapped(column))) || result.record_id_list.length !== result.data.length) {
      throw new CustomerMasterError(502, '飞书客户主表的返回字段有误，请核对表结构');
    }
    if (result.record_id_list.length > 1 || result.has_more) {
      throw new CustomerMasterError(409, '飞书有多行使用这个客户 ID，请合并重复行后再上传');
    }
    if (!result.record_id_list.length) return null;
    const fields = Object.fromEntries(requested.map(column => [column, result.data[0][result.fields.indexOf(mapped(column))]]));
    const recordId = result.record_id_list[0];
    if (fields[keyColumn] !== id || !/^rec[A-Za-z0-9_]+$/.test(recordId)) {
      throw new CustomerMasterError(409, '飞书返回的客户 ID 与所选客户不一致');
    }
    if (original && !empty(fields['客户 ID']) && fields['客户 ID'] !== id) {
      throw new CustomerMasterError(409, '飞书这一行的客户 ID 与同步键冲突，请先核对。');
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

  function planOriginalWrite({ remote, fields, previousFields, protections }, current) {
    if (!remote) return { fields, protections };
    const changes = {};
    const held = { ...protections };
    for (const [name, value] of Object.entries(fields)) {
      const previous = remote.fields[name];
      // 修复：统一人员身份后曾把人员姓名写进「接待员工」。只有当飞书里正好是这个人员姓名时才改回企微显示名，人工改过的值仍受保护。
      if (['接待员工', '负责人'].includes(name) && current?.ownerWeCom && current.owner && previous === current.owner && value !== current.owner) {
        delete held[name];
        changes[name] = value;
        continue;
      }
      if (['最近联系时间', '首联状态'].includes(name)) {
        const forward = name === '最近联系时间' ? empty(previous) || new Date(value) > new Date(previous)
          : (empty(previous) || previous?.[0] === '待首联') && value[0] === '已首联';
        if (!held[name] && forward) changes[name] = value;
        continue;
      }
      if (held[name]) continue;
      if (Object.hasOwn(previousFields, name)) {
        if (!sameFields(remote, { [name]: previousFields[name] })) { held[name] = true; continue; }
      } else if (!empty(previous)) { held[name] = true; continue; }
      if (!sameFields(remote, { [name]: value })) changes[name] = value;
    }
    if (Object.hasOwn(fields, '正式评级') && held['正式评级'] && !sameFields(remote, { '正式评级': fields['正式评级'] })) delete changes['评级依据'];
    if (Object.hasOwn(changes, '最新客户画像') &&
        [...Object.values(dossierFields), ...Object.values(dialogue)].some(name =>
          held[name] && Object.hasOwn(fields, name) && !sameFields(remote, { [name]: fields[name] }))) {
      delete changes['最新客户画像'];
    }
    return { fields: changes, protections: held };
  }

  async function preview(id) {
    if (!configured) throw new CustomerMasterError(503, '飞书客户主表尚未配置');
    const lead = loadLead(id);
    if (!isMasterCustomer(lead)) throw new CustomerMasterError(404, '找不到这张客户卡');
    const current = currentFor(lead);
    const fields = contentFields(current, original, dialogue, autoGradeBasis);
    const formalCandidates = formalPreview(current);
    const remote = retired(table) ? null : await lookup(id);
    if (!remote) return { id, linked: false, changes: [], protected: [], formalCandidates };
    const before = transfer.state(id, fields);
    const plan = original ? planOriginalWrite({ remote, fields,
      previousFields: before.receipt?.confirmedFields || (before.operation?.state === 'confirmed' ? before.operation.fields : {}),
      protections: before.protections }) : { fields, protections: {} };
    return { id, linked: true, recordId: remote.id, changes: Object.entries(plan.fields)
      .map(([field, value]) => ({ field, before: remote.fields[field] ?? null, value })),
      protected: Object.keys(plan.protections), formalCandidates };
  }

  async function upload(id) {
    if (retired(table)) return { id, skipped: true, message: retiredMessage };
    if (!configured) throw new CustomerMasterError(503, '飞书客户主表尚未配置');
    const assertProjectionCurrent = () => {
      if (projectionPending?.(id)) throw new CustomerMasterError(409, '会话关联已修正，客户证据正在重新整理');
    };
    assertProjectionCurrent();
    const lead = loadLead(id);
    if (!isMasterCustomer(lead)) throw new CustomerMasterError(404, '找不到这张客户卡');
    const current = currentFor(lead);
    const content = contentFields(current, original, dialogue, autoGradeBasis);
    await transfer.upload(id, content, {
      planWrite: original ? plan => planOriginalWrite(plan, current) : undefined,
      stamp: fields => ({ ...fields, '最后同步时间': new Date().toISOString() }),
      beforeWrite(remote) {
        assertProjectionCurrent();
        if (!original || remote) return;
        if (current.dossier?.unresolvedIdentity) throw new CustomerMasterError(409, '发现可能是同一客户的原档案，先核实身份再建飞书记录。');
        if (originalRows[id] || lead.feishuStage || lead.feishuCreateUncertain) {
          throw new CustomerMasterError(409, '暂时找不到原飞书行，请核对原表同步键后再更新。');
        }
      },
    });
    return view(loadLead(id) || lead);
  }

  return { view, upload, preview, originalReceipt: id => original && configured ? transfer.state(id, {}).receipt : null };
}
