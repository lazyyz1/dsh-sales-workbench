import { createReviewData } from './communication-review.mjs';
import { contextHash } from './customer-ai-context.mjs';
import { redactConversationText } from './sales-grading.mjs';
import { dossierExtractionRequest, extraDossierFields, retainSupportedFacts } from './customer-dossier-extraction.mjs';

export const dossierFields = {
  company: '公司／机构',
  role: '职务',
  needs: '核心需求',
  budget: '预算',
  contact: '联系限制',
};
export const allDossierFields = { ...dossierFields, ...extraDossierFields };
const allFields = allDossierFields;
const repeatable = new Set(['needs', 'concerns', 'scale', 'contact', 'business', 'focus', 'inquiry', 'material']);
const progressFields = new Set(['needs', 'concerns', 'budget', 'contact', 'agreement', 'purchaseClue', 'inquiry', 'material']);

const trim = value => typeof value === 'string' ? value.trim() : '';
const chronological = (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id);
const beforeClause = text => text.split(/[，。；！？!?\n]/)[0].trim();
const meaningfulClause = (text, predicate) => text.split(/[，。；！？!?\n]/).map(part => part.trim()).find(predicate) || '';
const uncertain = /可能|听说|转述|朋友说|别人说|他说|她说|假如|如果|假设|[?？]/;

export class DossierError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function factsIn(message, previous) {
  const text = trim(message.text);
  if (!text) return [];
  const material = /资料|开拍包|课表|报价单|方案|课件|介绍材料/;
  const sent = meaningfulClause(text, part => material.test(part) && /已发|发您了|发给您了|已经发|刚发给/.test(part));
  if (message.direction === 'outgoing' && sent && !/如果|稍后|晚点|回头发|下周发/.test(text)) {
    return [{ field: 'material', value: '销售记录已发：' + sent, actor: '销售' }];
  }
  if (message.direction !== 'incoming') return [];
  const facts = [];
  const put = (field, value) => {
    if (value) facts.push({ field, value: value.slice(0, 240) });
  };
  const company = text.match(/(?:我们?的?(?:公司|机构)(?:叫|是|[:：])|公司(?:名称)?[：:]|机构(?:名称)?[：:])\s*([^，。；！？!?\n]+)/);
  const role = text.match(/(?:我的?(?:岗位|职务)(?:是|[:：])|职务[：:])\s*([^，。；！？!?\n]+)/);
  if (!uncertain.test(text)) {
    put('company', trim(company?.[1]));
    put('role', trim(role?.[1]));
    const need = text.match(/(?:^|[，。；])\s*(?:我们?(?:现在|主要|还)?(?:需要|想(?:要)?做|想解决|想了解|希望了解)|想了解|(?:核心)?需求(?:是|[：:]))\s*([^，。；！？!?\n]+)/);
    if (need && !/^(不|取消|暂停|暂缓)/.test(need[1])) put('needs', trim(need[1]));
    const interest = text.match(/想(?:先|进一步)?了解(?:一下)?\s*([^，。；！？!?\n]+)/);
    if (interest && !/我还以为|有些什么|有哪些项目|是怎样|什么形式/.test(text)) put('focus', trim(interest[1]));
    const tool = text.match(/我(?:们)?想(?:要)?做(?:一个|一套)?\s*([^，。；！？!?\n]{2,30}?(?:工作台|系统|平台|工具))/);
    if (tool) put('focus', trim(tool[1]));
    const requested = meaningfulClause(text, part => material.test(part) && /求下|想领|想要|发一下|发给我|有没有.{0,10}资料|有资料吗/.test(part));
    if (requested) put('material', '客户索要：' + requested);
    const concern = meaningfulClause(text, part => /难点在|卡在|条件不允许|太贵|价格合不合适|^我担心|^我们担心/.test(part));
    if (concern) put('concerns', concern);
    const budgetStatus = text.match(/(?:预算.{0,12}(?:尚未批准|未批准|还没批|没有批|没批|撤回|取消)|(?:取消|撤回)了?预算)/);
    const budget = text.match(/(?:我们?的)?预算\s*(?:是|为|在|约|大概|[：:])?\s*((?:¥|￥)?\s*(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(?:万元|万|千元|千|元)(?:人民币)?)(?:\s*(?:到|至|[-–])\s*(\d+(?:\.\d+)?\s*(?:万元|万|千元|千|元)))?/);
    if (budgetStatus) put('budget', beforeClause(budgetStatus[0]));
    else if (budget && !/报价|你们的价格/.test(text)) put('budget', [budget[1], budget[2]].filter(Boolean).join('至'));
  }
  if (!/假如|如果|听说|转述/.test(text) &&
      /(?:收费|交付|合作|加盟|落地|设备|培训|课程|报价|方案)/.test(text) &&
      /怎么|如何|多少|能不能|可不可以|[?？]/.test(text)) put('inquiry', beforeClause(text));
  if (previous?.direction === 'outgoing' && Date.parse(message.at) - Date.parse(previous.at) <= 20 * 60000 &&
      /什么科目|教什么|哪个科目|多大年龄|什么学段|什么年级/.test(previous.text) &&
      !/以及|还是|或者|哪个城市/.test(previous.text) &&
      /^(?:英语|语文|数学|书法(?:美术)?|美术|编程|口才|物理|托管|小初|小学|初中|高中)[的。！! ]*$/.test(text)) {
    facts.push({ field: 'business', value: text, questionId: previous.id,
      questionVersion: contextHash([previous.at, previous.direction, previous.text]),
      questionText: redactConversationText(previous.text).slice(0, 240) });
  }
  const offered = previous?.text?.match(/《([^》]{2,40})》/);
  if (previous?.direction === 'outgoing' && Date.parse(message.at) - Date.parse(previous.at) <= 20 * 60000 &&
      /^(?:需要|要的|想要)[。！! ]*$/.test(text) && offered && material.test(offered[1]) && /需要|给您发/.test(previous.text)) {
    facts.push({ field: 'material', value: '客户索要：' + offered[1], questionId: previous.id,
      questionVersion: contextHash([previous.at, previous.direction, previous.text]),
      questionText: redactConversationText(previous.text).slice(0, 240) });
  }
  if (!uncertain.test(text) && /不要(?:再)?(?:打电话|电话联系|打我电话)|别(?:再)?(?:打电话|电话联系)|只(?:用|接受)(?:微信|文字)联系|请(?:勿|不要)(?:再)?联系/.test(text)) {
    put('contact', beforeClause(text));
  }
  return facts;
}

export function createCustomerDossiers({ file, readMessages, identityCandidates = () => [], generate, fieldVersion,
  hasModel = () => Boolean(generate) }) {
  const data = createReviewData(file);

  function view(lead, messages = readMessages(lead)) {
    const previous = data.get(lead.id) || {};
    const evidence = [];
    const fields = {};
    const rows = messages.filter(item => item.id && Number.isFinite(Date.parse(item.at)))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const revisionsById = new Map(rows.map(item => [item.id, contextHash([item.at, item.direction, item.text])]));
    const sources = new Set();
    for (const [index, message] of (hasModel() ? [] : rows).entries()) {
      for (const fact of factsIn(message, rows[index - 1])) {
        const version = [message.at, message.direction, message.text];
        if (fact.questionVersion) version.push(fact.questionVersion);
        const entry = { ...fact, id: contextHash([lead.id, message.id, fact.field]),
          evidenceId: message.id, version: contextHash(version),
          at: message.at, excerpt: trim(message.text).slice(0, 240) };
        evidence.push(entry);
        sources.add(entry.evidenceId + ':' + entry.field);
      }
    }
    for (const fact of previous.extraction?.facts || []) {
      if (!Object.hasOwn(allFields, fact.field) || sources.has(fact.evidenceId + ':' + fact.field) ||
          revisionsById.get(fact.evidenceId) !== fact.version ||
          (fact.questionId && revisionsById.get(fact.questionId) !== fact.questionVersion)) continue;
      evidence.push({ ...fact, id: contextHash([lead.id, fact.evidenceId, fact.field]) });
    }
    evidence.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const [field, label] of Object.entries(allFields)) {
      const matches = evidence.filter(item => item.field === field);
      const source = matches.at(-1);
      const manual = previous.overrides?.[field];
      const value = repeatable.has(field)
        ? [...new Set([field === 'contact' && trim(lead.contactRestriction), ...matches.map(item => item.value)].filter(Boolean))].slice(0, 8).join('；')
        : source?.value || '';
      fields[field] = { label, value: manual ? manual.value : value, manual: Boolean(manual),
        source: manual ? null : source || null,
        ...(manual && value ? { automatic: value } : {}) };
    }
    const activities = (lead.events || []).filter(item => item.type === 'follow' && !item.revokedAt &&
      item.actor !== '企微归档' && trim(item.text)).map(item => ({
        id: item.id || contextHash([item.at, item.actor, item.text]), at: item.occurredAt || item.at,
        type: item.channel || '人工跟进', detail: item.text, author: item.actor,
      })).filter(item => Number.isFinite(Date.parse(item.at)));
    for (const item of evidence) {
      const event = activities.find(event => event.evidenceId === item.evidenceId);
      const description = allFields[item.field] + '：' + item.value;
      if (event) {
        event.detail += '；' + description;
        event.progress ||= progressFields.has(item.field);
      } else activities.push({ id: contextHash([lead.id, item.evidenceId]), at: item.at,
        type: item.actor === '销售' ? '销售沟通记录' : '客户明确表达',
        detail: description, evidenceId: item.evidenceId,
        excerpt: item.questionText ? '销售：' + item.questionText + ' 客户：' + item.excerpt : item.excerpt,
        progress: progressFields.has(item.field) });
    }
    activities.sort(chronological).reverse();
    const currentEvidence = new Set(evidence.map(item => item.id + ':' + item.version));
    const revisions = Object.entries(previous.evidence || {}).filter(([id]) => !currentEvidence.has(id))
      .map(([id, item]) => ({ id, at: item.at, type: '历史依据 · 已变化',
        detail: allFields[item.field] + '：' + item.value, excerpt: item.excerpt }));
    const candidates = identityCandidates(lead);
    return {
      id: lead.id, fields, latest: activities.find(item => !item.evidenceId || item.progress) || activities[0] || null,
      activities: [...activities, ...revisions].sort(chronological).reverse(),
      evidence,
      lastContactAt: rows.at(-1)?.at ?? null, unresolvedIdentity: candidates.length > 0,
      version: contextHash([evidence, previous.overrides || {}, previous.revision || 0, candidates]),
    };
  }

  function edit(lead, actor, { version, changes } = {}) {
    if (actor !== lead.owner?.id) throw new DossierError(403, '请由负责销售修正资料。');
    if (version !== view(lead).version) throw new DossierError(409, '档案有新变化，请刷新后再修改。');
    const entries = Object.entries(changes || {});
    if (!entries.length || entries.some(([key, item]) => !Object.hasOwn(allFields, key) ||
      (!item?.restore && (typeof item?.value !== 'string' || item.value.length > 800)))) {
      throw new DossierError(400, '档案修正内容有误。');
    }
    data.update(lead.id, (old = {}) => {
      const overrides = { ...old.overrides };
      const at = new Date().toISOString();
      for (const [key, item] of entries) {
        if (item.restore) delete overrides[key];
        else overrides[key] = { value: item.value.trim(), actor, at };
      }
      const revision = (old.revision || 0) + 1;
      return { ...old, overrides, revision,
        corrections: [...(old.corrections || []), { actor, at, revision, previous: old.overrides || {}, changes }] };
    });
    return view(lead);
  }

  function retainEvidence(lead) {
    const { evidence } = view(lead);
    if (!evidence.length) return;
    data.update(lead.id, (row = {}) => {
      const old = row.evidence || {};
      const additions = Object.fromEntries(evidence.map(item => [item.id + ':' + item.version, item])
        .filter(([id]) => !Object.hasOwn(old, id)));
      return Object.keys(additions).length ? { ...row, evidence: { ...old, ...additions } } : undefined;
    });
  }

  async function organize(lead, refresh) {
    if (!generate) return;
    const readRequest = customer => dossierExtractionRequest(readMessages(customer), fieldVersion, data.get(customer.id)?.revision);
    const input = readRequest(lead);
    const previous = data.get(lead.id)?.extraction;
    if (!input.eligible || previous?.signature === input.signature) return;
    const currentFields = view(lead).fields;
    const customerContext = Object.fromEntries(Object.entries(currentFields).filter(([,item]) => item.value || item.manual)
      .map(([key, item]) => [key, { value: item.manual ? '[人工维护]' : redactConversationText(item.value), protected: item.manual }]));
    const result = await generate({ instructions: input.instructions, messages: input.messages, customerContext });
    const current = refresh();
    if (!current || current.owner?.id !== lead.owner?.id || readRequest(current).signature !== input.signature) return;
    const facts = retainSupportedFacts(result.result, input.rows);
    const unchanged = previous?.facts.filter(item => !input.rows.some(row => row.id === item.evidenceId)) || [];
    data.store(lead.id, { extraction: { signature: input.signature,
      at: new Date().toISOString(), facts: [...unchanged, ...facts], model: result.model } });
  }

  return { view, edit, retainEvidence, organize };
}
