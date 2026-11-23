import { createReviewData } from './communication-review.mjs';
import { contextHash } from './customer-ai-context.mjs';

export const dossierFields = {
  company: '公司／机构',
  role: '职务',
  needs: '核心需求',
  budget: '预算',
  contact: '联系限制',
};

const trim = value => typeof value === 'string' ? value.trim() : '';
const chronological = (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id);
const beforeClause = text => text.split(/[，。；！？!?\n]/)[0].trim();
const uncertain = /可能|听说|转述|朋友说|别人说|他说|她说|假如|如果|假设|[?？]/;

export class DossierError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function factsIn(message) {
  const text = trim(message.text);
  if (message.direction !== 'incoming' || !text) return [];
  const facts = [];
  const put = (field, value) => {
    if (value) facts.push({ field, value: value.slice(0, 240) });
  };
  const company = text.match(/(?:我们?的?(?:公司|机构)(?:叫|是|[:：])|公司(?:名称)?[：:]|机构(?:名称)?[：:])\s*([^，。；！？!?\n]+)/);
  const role = text.match(/(?:我的?(?:岗位|职务)(?:是|[:：])|职务[：:])\s*([^，。；！？!?\n]+)/);
  if (!uncertain.test(text)) {
    put('company', trim(company?.[1]));
    put('role', trim(role?.[1]));
    const need = text.match(/(?:^|[，。；])\s*(?:我们?(?:现在|主要|还)?(?:需要|想做|想解决|想了解|希望了解)|想了解|(?:核心)?需求(?:是|[：:]))\s*([^，。；！？!?\n]+)/);
    if (need && !/^(不|取消|暂停|暂缓)/.test(need[1])) put('needs', trim(need[1]));
    const budgetStatus = text.match(/(?:预算.{0,12}(?:尚未批准|未批准|还没批|没有批|没批|撤回|取消)|(?:取消|撤回)了?预算)/);
    const budget = text.match(/(?:我们?的)?预算\s*(?:是|为|在|约|大概|[：:])?\s*((?:¥|￥)?\s*(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(?:万元|万|千元|千|元)(?:人民币)?)(?:\s*(?:到|至|[-–])\s*(\d+(?:\.\d+)?\s*(?:万元|万|千元|千|元)))?/);
    if (budgetStatus) put('budget', beforeClause(budgetStatus[0]));
    else if (budget && !/报价|你们的价格/.test(text)) put('budget', [budget[1], budget[2]].filter(Boolean).join('至'));
  }
  if (!uncertain.test(text) && /不要(?:再)?(?:打电话|电话联系|打我电话)|别(?:再)?(?:打电话|电话联系)|只(?:用|接受)(?:微信|文字)联系|请(?:勿|不要)(?:再)?联系/.test(text)) {
    put('contact', beforeClause(text));
  }
  return facts;
}

export function createCustomerDossiers({ file, readMessages, identityCandidates = () => [] }) {
  const data = createReviewData(file);

  function view(lead, messages = readMessages(lead)) {
    const previous = data.load()[lead.id] || {};
    const evidence = [];
    const fields = {};
    const rows = messages.filter(item => item.id && Number.isFinite(Date.parse(item.at))).sort(chronological);
    for (const message of rows) {
      for (const fact of factsIn(message)) {
        const entry = { ...fact, id: contextHash([lead.id, message.id, fact.field]),
          evidenceId: message.id, version: contextHash([message.at, message.direction, message.text]),
          at: message.at, excerpt: trim(message.text).slice(0, 240) };
        evidence.push(entry);
      }
    }
    for (const [field, label] of Object.entries(dossierFields)) {
      const matches = evidence.filter(item => item.field === field);
      const source = matches.at(-1);
      const manual = previous.overrides?.[field];
      const value = field === 'needs' ? [...new Set(matches.map(item => item.value))].slice(-8).join('；')
        : source?.value || (field === 'contact' ? trim(lead.contactRestriction) : '');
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
      const description = dossierFields[item.field] + '：' + item.value;
      if (event) event.detail += '；' + description;
      else activities.push({ id: contextHash([lead.id, item.evidenceId]), at: item.at, type: '客户明确表达',
        detail: description, evidenceId: item.evidenceId, excerpt: item.excerpt });
    }
    activities.sort(chronological).reverse();
    const currentEvidence = new Set(evidence.map(item => item.id + ':' + item.version));
    const revisions = Object.entries(previous.evidence || {}).filter(([id]) => !currentEvidence.has(id))
      .map(([id, item]) => ({ id, at: item.at, type: '历史依据 · 已变化',
        detail: dossierFields[item.field] + '：' + item.value, excerpt: item.excerpt }));
    const candidates = identityCandidates(lead);
    return {
      id: lead.id, fields, latest: activities[0] || null, activities: [...activities, ...revisions].sort(chronological).reverse(),
      evidence,
      lastContactAt: rows.at(-1)?.at ?? null, unresolvedIdentity: candidates.length > 0,
      version: contextHash([evidence, previous.overrides || {}, previous.revision || 0, candidates]),
    };
  }

  function edit(lead, actor, { version, changes } = {}) {
    if (actor !== lead.owner?.id) throw new DossierError(403, '请由负责销售修正资料。');
    if (version !== view(lead).version) throw new DossierError(409, '档案有新变化，请刷新后再修改。');
    const entries = Object.entries(changes || {});
    if (!entries.length || entries.some(([key, item]) => !Object.hasOwn(dossierFields, key) ||
      (!item?.restore && (typeof item?.value !== 'string' || item.value.length > 800)))) {
      throw new DossierError(400, '档案修正内容有误。');
    }
    const old = data.load()[lead.id] || {};
    const overrides = { ...old.overrides };
    const at = new Date().toISOString();
    for (const [key, item] of entries) {
      if (item.restore) delete overrides[key];
      else overrides[key] = { value: item.value.trim(), actor, at };
    }
    const revision = (old.revision || 0) + 1;
    data.store(lead.id, { overrides, revision,
      corrections: [...(old.corrections || []), { actor, at, revision, previous: old.overrides || {}, changes }] });
    return view(lead);
  }

  function retainEvidence(lead) {
    const { evidence } = view(lead);
    const old = data.load()[lead.id]?.evidence || {};
    const additions = Object.fromEntries(evidence.map(item => [item.id + ':' + item.version, item])
      .filter(([id]) => !Object.hasOwn(old, id)));
    if (Object.keys(additions).length) data.store(lead.id, { evidence: { ...old, ...additions } });
  }

  return { view, edit, retainEvidence };
}
