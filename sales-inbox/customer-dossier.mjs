import { legacyArchiveActor } from './followup-events.mjs';
import { createReviewData } from './communication-review.mjs';
import { projectionValue } from './store/projection.mjs';
import { contextHash } from './customer-ai-context.mjs';
import { redactConversationText } from './sales-grading.mjs';
import { dossierExtractionRequest, extraDossierFields, retainSupportedFacts, dossierRuleVersion, factClauses, factIdentity,
  factTopic, scaleQuantity, uncertainFact } from './customer-dossier-extraction.mjs';
import { brief } from './customer-fact-materials.mjs';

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
const uncertain = new RegExp(uncertainFact.source + '|[?？]');

export class DossierError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function factsInClause(message, previous) {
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
    const need = text.match(/(?:^|[，。；])\s*(?:我们?(?:现在|主要|还)?(?:需要|想(?:要)?做|想解决|想了解|希望了解|希望搭建|希望提升)|(?:现在|还)(?:需要|要采购|要)|想了解|(?:核心)?需求(?:是|[：:]))\s*([^，。；！？!?\n]+)/);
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
    if (budgetStatus) facts.push({ field: 'budget', value: beforeClause(budgetStatus[0]), action: 'withdraw' });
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
  if (!uncertain.test(text)) {
    for (const match of text.matchAll(scaleQuantity)) put('scale', match[0]);
    const decision = text.match(/(?:需(?:要)?|得|要|必须)(?:先)?(?:由|和|与|跟)?.{0,18}(?:共同决定|一起决定|拍板|审批|决定)/);
    if (decision) put('decision', decision[0]);
    if (/不要|别|只(?:用|接受)|请勿|不方便|可以|(?:^|^请)周[一二三四五六日天].{0,10}联系/.test(text) &&
        /电话|通话|语音|微信|文字|联系/.test(text)) put('contact', beforeClause(text));
    const withdrawn = text.match(/^(?:我们?)?(?:不再(?:需要|采购|购买)|不需要|取消|放弃|已经解决)(?:了)?\s*(.{2,60}?)(?:了)?$|^(.{2,60}?)(?:我们)?(?:不再需要|不需要|不采购|已(?:经)?解决|先取消|先停掉)(?:了)?$/);
    if (withdrawn) {
      const topic = trim(withdrawn[1] || withdrawn[2]).replace(/^(?:之前说的|原来的|前面提到的)/, '');
      if (topic) facts.push({ field: 'needs', value: topic, action: 'withdraw' });
    }
    const replaced = text.match(/^(.{2,60}?)(?:改成|换成)(.{2,60})$/);
    if (replaced && /系统|平台|工具|方案|需求/.test(replaced[1])) {
      facts.push({ field: 'needs', value: replaced[1], action: 'withdraw' });
      put('needs', replaced[2]);
    }
  }
  return facts;
}

function factsIn(message, previous) {
  const safe = redactConversationText(message.text || '');
  const clauses = factClauses(safe);
  const questions = /[?？][。！!\s]*$/.test(safe);
  return clauses.flatMap((clause, index) => {
    const context = index === 0 ? previous : null;
    const text = clause + (questions && index === clauses.length - 1 ? '？' : '');
    const items = factsInClause({ ...message, text }, context);
    const row = { ...message, ref: 'current', safe, version: contextHash([message.at, message.direction, message.text]) };
    const prior = context && { ...context, ref: 'previous', safe: redactConversationText(context.text || ''),
      version: contextHash([context.at, context.direction, context.text]) };
    if (message.direction === 'incoming' && !questions && !uncertain.test(clause)) {
      const money = clause.match(/(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(?:万元|万|千元|元)/)?.[0];
      const number = clause.match(/^\s*(?:\d+|[一二两三四五六七八九十百千]+)\s*(?:个|位|名|人)?$/)?.[0];
      const proposed = [
        money && { field: 'annualRevenue', value: money },
        number && { field: 'scale', value: number },
      ].filter(Boolean).map(item => ({ ...item, quote: clause, ref: row.ref, questionRef: prior?.ref }));
      items.push(...retainSupportedFacts({ facts: proposed }, [prior, row].filter(Boolean)));
    }
    return items.map(item => ({ ...item, identity: item.identity || factIdentity(item.field, item.value),
      excerpt: item.excerpt || clause }));
  });
}

export function dossierContext(dossier) {
  return Object.fromEntries(Object.entries(dossier?.fields || {}).flatMap(([key, item]) => {
    if (item.state === 'unknown' && !item.candidates.length) return [];
    const evidence = item.items.map(({ value, evidenceId, version, at, actor }) =>
      ({ value: redactConversationText(value), evidenceId, version, at, source: actor === '销售' ? '销售记录' : actor && actor !== '客户' ? actor+'（转述）' : '客户自述' }));
    return [[key, { label: item.label, state: item.state, value: redactConversationText(item.value),
      source: item.manual ? '人工修正' : item.source ? '客户或销售原话' : '待核', evidence,
      ...(key === 'contact' && { restrictions: dossier.contactLimits, correction: dossier.contactCorrection }),
      ...(item.candidates.length ? { pending: item.candidates.map(({ value, evidenceId, version, at }) =>
        ({ value: redactConversationText(value), evidenceId, version, at })) } : {}) }]];
  }));
}

export function withFactPortrait(result,view) {
  if (!result || !view?.progress) return result;
  const {fields:f}=view;
  const list=field=>field.value ? [...new Set(field.items.length?field.items.map(i=>i.value):[field.value])] : [];
  const headline=[brief(f.company) || brief(f.region),brief(f.business),brief(f.role),brief(f.needs)].filter(Boolean);
  const card={...result.portrait?.card,city:f.region.value,subject:f.business.value,students:f.scale.value,
    role:f.role.value || '未知',want:f.needs.value,interests:list(f.focus),unknowns:list(f.missing),
    questions:f.inquiry.items.map(r=>({q:r.value,answered:r.answered,messageId:r.evidenceId})),
    headline:headline.length>1 && headline.join(' · ') || result.portrait?.card?.headline || headline[0] || ''};
  return {...result,portrait:{...result.portrait,card,budget:f.budget.value,decisionMaker:f.decision.value,
    needs:list(f.needs),objections:list(f.concerns)}};
}

export function currentDossierSummary(dossier) {
  return Object.values(dossier?.fields || {}).flatMap(item => item.value ? [item.label + '｜' + item.value] :
    item.state === 'cleared' ? [item.label + '｜已人工清空'] : []).join('。');
}

export function mergeDossierFacts(previous = {}, facts, rows, fieldVersion, meta = {}) {
  const visited = new Set(rows.map(row => row.id));
  const rule = dossierRuleVersion(fieldVersion);
  const old = previous.extraction || {};
  const keep = (old.facts || []).filter(item => !visited.has(item.evidenceId) || item.rule === rule);
  const entry = item => [item.evidenceId, item.field, item.identity || factIdentity(item.field, item.value), item.value, item.version, item.state].join('|');
  const merged = new Map(keep.map(item => [entry(item), item]));
  for (const item of facts) merged.set(entry(item), { ...item, rule });
  const archived = Object.fromEntries((old.facts || []).filter(item => visited.has(item.evidenceId) && item.rule !== rule)
    .map(item => [contextHash([item.evidenceId, item.field, item.identity, item.value, item.version]), item]));
  return { ...previous, evidence: { ...previous.evidence, ...archived }, extraction: { ...meta, facts: [...merged.values()] },
    coverage: { ...(previous.coverage || {}), ...Object.fromEntries(rows.map(row => [row.id,
      contextHash([rule, row.version, row.previousId, row.previousVersion])])) } };
}

export function createCustomerDossiers({ file, customerFacts, readMessages, identityCandidates = () => [], generate, fieldVersion,
  hasModel = () => Boolean(generate), previewOnly = false }) {
  const data = createReviewData(file);
  const running = new Map();
  const contactCorrectionFor = previous => previous?.overrides?.contact?.reason ? previous.overrides.contact : null;
  const contactCorrection = lead => contactCorrectionFor(data.get(lead.id));

  function legacyView(lead, messages = readMessages(lead), previous) {
    return projectionValue([legacyView, lead, messages, previous], () => project(lead, messages, previous ?? data.get(lead.id) ?? {}));
  }

  function view(lead, messages, previous) {
    if (!customerFacts?.enabled(lead)) return legacyView(lead,messages,previous);
    const active=(messages ?? readMessages(lead)).filter(m=>!m.revokedAt && !m.revoked && m.state!=='revoked' && !m.excluded);
    const record=previous ?? data.get(lead.id) ?? {};
    return customerFacts.project(lead,legacyView(lead,active,record),record);
  }
  function publicationView(lead,messages) {
    return customerFacts?.publish(lead) ? view(lead,messages) : legacyView(lead,messages);
  }

  function project(lead, messages, previous) {
    const evidence = [];
    const fields = {};
    const rows = messages.filter(item => item.id && Number.isFinite(Date.parse(item.at)))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const revisionsById = new Map(rows.map(item => [item.id, contextHash([item.at, item.direction, item.text])]));
    const structured = (previous.extraction?.facts || []).filter(fact => Object.hasOwn(allFields, fact.field) &&
      revisionsById.get(fact.evidenceId) === fact.version &&
      (!fact.questionId || revisionsById.get(fact.questionId) === fact.questionVersion));
    const supported = new Map();
    for (const item of structured) {
      const key = item.evidenceId + ':' + item.field;
      if (!supported.has(key)) supported.set(key, []);
      supported.get(key).push(item);
    }
    for (const [index, message] of rows.entries()) {
      for (const fact of factsIn(message, rows[index - 1])) {
        const version = [message.at, message.direction, message.text];
        if (fact.questionVersion) version.push(fact.questionVersion);
        if (!fact.action && supported.get(message.id + ':' + fact.field)?.some(item => item.state !== 'candidate' &&
            (item.identity === fact.identity || item.value === fact.value || fact.excerpt.includes(item.excerpt)))) continue;
        const entry = { ...fact, id: contextHash([lead.id, message.id, fact.field, fact.identity, fact.value]),
          evidenceId: message.id, version: contextHash(version),
          at: message.at, excerpt: fact.excerpt.slice(0, 240), actor: fact.actor || '客户' };
        evidence.push(entry);
      }
    }
    for (const fact of structured) {
      const identity = fact.identity || factIdentity(fact.field, fact.value);
      evidence.push({ ...fact, identity, id: contextHash([lead.id, fact.evidenceId, fact.field, identity, fact.value]) });
    }
    evidence.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const [field, label] of Object.entries(allFields)) {
      const matches = evidence.filter(item => item.field === field);
      const active = new Map();
      const pending = new Map();
      const manual = previous.overrides?.[field];
      for (const item of matches) {
        const dimension = ['scale', 'contact', 'annualRevenue'].includes(field) || repeatable.has(field) ? item.identity : field;
        if (item.state === 'candidate') { pending.set(item.id, item); continue; }
        if (item.action === 'withdraw') {
          for (const [key, found] of active) {
            if (key === dimension || (field === 'needs' && factTopic(found.value).includes(item.identity))) {
              found.state = 'inactive';
              active.delete(key);
            }
          }
          for (const [key, found] of pending) {
            if (found.identity === item.identity || field === 'budget') pending.delete(key);
          }
          continue;
        }
        const prior = active.get(dimension);
        if (prior && prior.value !== item.value && field !== 'contact' && prior.evidenceId !== item.evidenceId &&
            !/改成|更正|更新|现在|目前|已调整|从.+变/.test(item.excerpt)) {
          item.state = 'candidate';
          pending.set(item.id, item);
          continue;
        }
        if (prior) prior.state = 'inactive';
        active.set(dimension, item);
      }
      const items = [...active.values()];
      const source = items.at(-1);
      const withdrawal = matches.findLast(item => item.action === 'withdraw');
      const value = [...new Set([field === 'contact' && trim(lead.contactRestriction), ...items.map(item => item.value)].filter(Boolean))].join('；');
      const candidates = [...pending.values(), ...(manual && value && value !== manual.value ? items : [])];
      fields[field] = { label, value: manual ? manual.value : value, manual: Boolean(manual),
        state: manual ? (manual.value ? 'value' : 'cleared') : value ? 'value' : 'unknown',
        source: manual ? null : source || null, items: manual ? [] : items, candidates,
        ...(withdrawal && !value ? { withdrawn: withdrawal } : {}),
        ...(manual && value ? { automatic: value } : {}) };
    }
    const activities = (lead.events || []).filter(item => ['follow', 'attempt'].includes(item.type) && !item.revokedAt &&
      item.actor !== legacyArchiveActor && (trim(item.text) || item.quickTags?.length)).map(item => ({
        id: item.id || contextHash([item.at, item.actor, item.text]), at: item.occurredAt || item.at,
        type: item.channel || '人工跟进', detail: item.text || item.quickTags.join('、'), author: item.actor,
      })).filter(item => Number.isFinite(Date.parse(item.at)));
    for (const item of evidence.filter(item => item.state !== 'candidate')) {
      const event = activities.find(event => event.evidenceId === item.evidenceId);
      const description = allFields[item.field] + '：' + item.value;
      if (event) {
        event.detail += '；' + description;
        event.progress ||= progressFields.has(item.field);
      } else activities.push({ id: contextHash([lead.id, item.evidenceId]), at: item.at,
        type: item.action === 'withdraw' ? '客户撤回或未批准' : item.actor === '销售' ? '销售沟通记录' : '客户明确表达',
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
      evidence, history: coverage(lead, messages, previous),
      contactCorrection: contactCorrectionFor(previous),
      contactLimits: evidence.filter(item => item.field === 'contact' && !item.state && !item.action &&
        (item.actor !== '销售' || !previous.overrides?.contact?.suppressed?.includes(item.id + ':' + item.version)))
        .map(item => item.value),
      lastContactAt: rows.at(-1)?.at ?? null, unresolvedIdentity: candidates.length > 0,
      version: contextHash([evidence, previous.overrides || {}, previous.revision || 0, candidates]),
    };
  }

  function edit(lead, actor, { version, changes } = {}, authorize) {
    if (authorize) authorize(lead);
    else if (actor !== lead.owner?.id) throw new DossierError(403, '请由负责销售修正资料。');
    const current = view(lead);
    if (version !== current.version) throw new DossierError(409, '档案有新变化，请刷新后再修改。');
    const entries = Object.entries(changes || {});
    if (!entries.length || entries.some(([key, item]) => !Object.hasOwn(allFields, key) && !(customerFacts?.enabled(lead) && Object.hasOwn(current.fields,key)) ||
      (!item?.restore && (typeof item?.value !== 'string' || item.value.length > 800)))) {
      throw new DossierError(400, '档案修正内容有误。');
    }
    if (changes.contact && !changes.contact.restore && (!trim(changes.contact.reason) || trim(changes.contact.reason).length > 500)) {
      throw new DossierError(400, '请说明修正联系限制的依据');
    }
    data.update(lead.id, (old = {}) => {
      const overrides = { ...old.overrides };
      const at = new Date().toISOString();
      for (const [key, item] of entries) {
        if (item.restore) delete overrides[key];
        else overrides[key] = { value: item.value.trim(), actor, at, ...(key === 'contact' && {
          reason: trim(item.reason), formal: lead.contactRestriction,
          suppressed: current.evidence.filter(row => row.field === 'contact' && row.actor === '销售')
            .map(row => row.id + ':' + row.version),
        }) };
      }
      const revision = (old.revision || 0) + 1;
      return { ...old, overrides, revision,
        corrections: [...(old.corrections || []), { actor, at, revision, previous: old.overrides || {}, changes,
          ...(current.progress && {factRevision:current.factRevision,before:Object.fromEntries(entries.map(([field])=>[field,current.fields[field].state]))}) }] };
    });
    return view(lead);
  }

  function retainEvidence(lead) {
    const { evidence } = legacyView(lead);
    if (!evidence.length) return;
    data.update(lead.id, (row = {}) => {
      const old = row.evidence || {};
      const additions = Object.fromEntries(evidence.map(item => [item.id + ':' + item.version, item])
        .filter(([id]) => !Object.hasOwn(old, id)));
      return Object.keys(additions).length ? { ...row, evidence: { ...old, ...additions } } : undefined;
    });
  }

  function requestFor(messages) {
    return dossierExtractionRequest(messages, fieldVersion, 0, -1);
  }

  function coverage(lead, messages = readMessages(lead), previous = data.get(lead.id) || {}) {
    const { rows, signature } = requestFor(messages);
    const rule = dossierRuleVersion(fieldVersion);
    const pending = rows.filter(row => previous.coverage?.[row.id] !== contextHash([rule, row.version, row.previousId, row.previousVersion]));
    const failure = previous.historyFailure?.signature === signature ? previous.historyFailure : null;
    return { total: rows.length, done: rows.length - pending.length, pending: pending.map(row => row.id), rule, previewOnly,
      state: !pending.length ? 'complete' : failure ? 'failed' : running.has(lead.id) ? 'organizing' :
        !hasModel() || !generate ? 'unavailable' : 'pending',
      attempts: failure?.attempts || 0, signature };
  }

  function organize(lead, refresh, { exclude = [], maxBatches = 3, dryRun = false, retry = false } = {}) {
    if (previewOnly && !dryRun) throw new DossierError(409, '画像验收期间，历史资料仅可预览。');
    if (!hasModel() || !generate) return Promise.resolve(coverage(lead));
    const runningKey = dryRun ? 'preview:' + lead.id : lead.id;
    if (running.has(runningKey)) return running.get(runningKey);
    const job = runHistory().finally(() => running.delete(runningKey));
    running.set(runningKey, job);
    return job;

    async function runHistory() {
      const messages = readMessages(lead);
      const full = requestFor(messages);
      const byId = new Map(full.rows.map(row => [row.id, row]));
      const saved = data.get(lead.id) || {};
      let state = saved;
      const revision = saved.revision || 0;
      const progress = coverage(lead, messages, saved);
      const pending = new Set(progress.pending.filter(id => !exclude.includes(id)));
      const current = () => {
        const latest = refresh();
        return latest && latest.owner?.id === lead.owner?.id && requestFor(readMessages(latest)).signature === full.signature &&
          (data.get(lead.id)?.revision || 0) === revision;
      };
      if (!dryRun && !retry && progress.attempts >= 3) return progress;
      for (let batch = 0; pending.size && batch < maxBatches; batch++) {
        const attempts = state.historyFailure?.signature === full.signature ? state.historyFailure.attempts : 0;
        const maxRows = Math.max(4, 24 >> Math.min(3, attempts));
        const selected = new Set();
        let characters = 0;
        for (const id of pending) {
          const row = byId.get(id);
          const length = row.safe.length + (byId.get(row.previousId)?.safe.length || 0);
          if (selected.size && (selected.size >= maxRows || characters + length > 18000)) break;
          selected.add(id);
          characters += length;
        }
        const needed = new Set(selected);
        for (const row of full.rows) if (selected.has(row.id) && row.previousId) needed.add(row.previousId);
        const rows = full.rows.filter(row => needed.has(row.id));
        const refs = new Set(rows.filter(row => selected.has(row.id)).map(row => row.ref));
        try {
          const result = await generate({ instructions: full.instructions,
            messages: full.messages.filter(row => rows.some(item => item.ref === row.ref)),
            customerContext: dossierContext(legacyView(lead, messages, state)), evidenceOnly: true });
          if (!current()) return coverage(lead);
          if (!Array.isArray(result?.result?.facts) || result.finishReason === 'length' ||
              result.result.facts.some(item => !item || typeof item.field !== 'string' || typeof item.ref !== 'string' ||
                !trim(item.quote) || !trim(item.value) || !Object.hasOwn(allFields, item.field) ||
                !rows.some(row => row.ref === item.ref) ||
                (item.questionRef && !rows.some(row => row.ref === item.questionRef)))) throw new Error('历史资料输出不完整');
          const facts = retainSupportedFacts({ facts: result.result.facts.filter(item => refs.has(item.ref)) }, rows, { candidates: true });
          const processed = rows.filter(row => selected.has(row.id));
          const meta = { at: new Date().toISOString(), model: result.model };
          state = { ...mergeDossierFacts(state, facts, processed, fieldVersion, meta), historyFailure: null };
          if (!dryRun) data.update(lead.id, (old = {}) => ({ ...mergeDossierFacts(old, facts, processed, fieldVersion, meta), historyFailure: null }));
          for (const id of selected) pending.delete(id);
        } catch (error) {
          if (!current()) return coverage(lead);
          const failure = { signature: full.signature, attempts: (retry ? 0 : state.historyFailure?.attempts || 0) + 1,
            at: new Date().toISOString() };
          state = { ...state, historyFailure: failure };
          if (!dryRun) data.update(lead.id, old => ({ ...old, historyFailure: failure }));
          break;
        }
      }
      if (!dryRun) return coverage(lead);
      const before = view(lead, messages, saved);
      const after = view(lead, messages, state);
      const active = dossier => new Set(Object.values(dossier.fields).flatMap(item => item.items.map(fact => fact.id)));
      const previous = active(before);
      const next = active(after);
      return { ...coverage(lead, messages, state), changes: Object.entries(after.fields).flatMap(([field, item]) => {
        const old = before.fields[field];
        return old.value !== item.value || old.state !== item.state || item.manual
          ? [{ field, label: item.label, before: old.value, after: item.value, state: item.state, preserved: item.manual }] : [];
      }), added: after.evidence.filter(item => next.has(item.id) && !previous.has(item.id)),
        inactive: before.evidence.filter(item => previous.has(item.id) && !next.has(item.id)),
        summary: { before: currentDossierSummary(before), after: currentDossierSummary(after) } };
    }
  }

  return { view, legacyView, publicationView, customerFacts, contactCorrection, edit, retainEvidence, organize, coverage };
}
