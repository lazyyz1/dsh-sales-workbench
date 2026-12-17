import { contextHash } from './customer-ai-context.mjs';
import { qualityCategories } from './business-profile.mjs';
import { assertActorCurrent, can, canAccessOwner } from './core/authorization.mjs';
import { RequestError } from './core/request-error.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { dateInTimezone } from './business-clock.mjs';
import { qualityGate } from './ai-shadow.mjs';

const sourceOf = row => row?.source === '电话转写' ? 'call' : row?.source === '企微聊天' ? 'wecom' : null;
const timestamp = row => Date.parse(row.at) + (row.startSec || 0) * 1000;
const proofFor = row => ({ ref: row.ref, at: row.at, from: row.from, quote: row.quote,
  ...(row.startSec != null && { startSec: row.startSec }) });
const usable = row => sourceOf(row) && ['销售', '客户'].includes(row.from) && Number.isFinite(timestamp(row));

export function qualityInput(lead, evidence, quality, complete = false) {
  const stage = ['S', 'A'].includes(lead.grade) ? 'proposal' :
    lead.events?.some(row => row.type === 'follow' && !row.revokedAt) ? 'evaluation' : 'initial';
  const boundary = stage === 'proposal' ? lead.events?.find(row => ['grade', 'purchase-grade'].includes(row.type) &&
    ['A', 'S'].includes(row.grade || row.toGrade)) : stage === 'evaluation' ?
      lead.events?.filter(row => row.type === 'follow' && !row.revokedAt).at(-1) : null;
  const since = Date.parse(boundary?.occurredAt || boundary?.at);
  const rows = evidence.filter(row => usable(row) && (!Number.isFinite(since) || timestamp(row) >= since))
    .sort((a, b) => timestamp(a) - timestamp(b));
  complete = complete && rows.some(row => row.recordingId) && !evidence.some(row => row.recordingId && row.from === '未知');
  return { stage, checklist: quality.discovery[stage] || [], from: rows[0]?.at, to: rows.at(-1)?.at, complete };
}

export const qualityInstructions = `另输出 quality 数组。只判断销售实际发出或在通话中说出的内容。
风险类别为 perfunctory_reply、over_promise、missing_discovery、contact_limit_breach。
逐字证据项为 {ref,quote,from,at}，电话用输入的段落 ref。风险项为 {category,evidence:[逐字证据]}。
仅在 qualityContext.complete=true 的当天窗口内判断漏问和回复敷衍，截图或速记片段不足以判断。
违反联系限制同时引用客户限制与其后的销售触达。针对漏问，使用 qualityContext 中服务端给定的窗口、阶段和清单，输出
{category:"missing_discovery",from,to,stage,missing:[清单中原样条目]}，仅在窗口 complete=true 且双方实际交流时判断。
根据 qualityContext.rules 的配置核对，红线以销售自己的承诺为准。缺证不写。只提交有依据的风险。`;

export function validateQuality(raw, evidence, context, config) {
  if (!Array.isArray(raw)) return null;
  const rows = evidence.filter(usable);
  const covered = rows.filter(row => Date.parse(row.at) >= Date.parse(context.from) && Date.parse(row.at) <= Date.parse(context.to));
  const complete = context.complete && covered.some(row => row.recordingId);
  const byRef = new Map(rows.map(row => [row.ref, row]));
  const accepted = new Map();
  for (const item of raw.slice(0, 40)) {
    const category = item?.category;
    if (!Object.hasOwn(qualityCategories, category)) continue;
    const rule = config.rules[category];
    let proof;
    let source;
    if (category === 'missing_discovery') {
      const missing = Array.isArray(item.missing) ? [...new Set(item.missing)] : [];
      const sales = covered.filter(row => row.from === '销售');
      if (!complete || !context.from || item.from !== context.from || item.to !== context.to || item.stage !== context.stage ||
          !missing.length || !missing.every(field => context.checklist.includes(field) && !sales.some(row => row.text.includes(field))) ||
          !sales.length || !covered.some(row => row.from === '客户')) continue;
      proof = { from: context.from, to: context.to, stage: context.stage, checklist: context.checklist, missing,
        sources: covered.map(row => [row.evidenceId, row.evidenceVersion, row.from, row.at]) };
      source = sourceOf(sales.at(-1));
    } else {
      const matches = Array.isArray(item.evidence) ? item.evidence.slice(0, 4).flatMap(candidate => {
        const row = byRef.get(candidate?.ref);
        if (!row || row.from !== candidate.from || row.at !== candidate.at || typeof candidate.quote !== 'string' ||
            !candidate.quote.trim() || candidate.quote.length > 500 || /\[.+已隐藏\]/.test(candidate.quote) ||
            !row.text.includes(candidate.quote)) return [];
        return [{ ...row, quote: candidate.quote }];
      }) : [];
      const sales = matches.find(row => row.from === '销售');
      if (!sales) continue;
      const phrase = (row, exact = false) => rule.phrases.some(text => exact ?
        row.quote.replace(/[\s。！!]/g, '') === text : row.quote.includes(text));
      let constraint;
      if (category === 'over_promise' && (!phrase(sales) || /不(?:能|会|做|提供|作)?(?:保底|保证|承诺)|无法保证|不作任何承诺|没有保底/.test(sales.text))) continue;
      if (category === 'perfunctory_reply' && (!complete || !covered.includes(byRef.get(sales.ref)) || !phrase(sales, true) ||
          !covered.some(row => row.from === '客户' && timestamp(row) < timestamp(sales)))) continue;
      if (category === 'contact_limit_breach') {
        constraint = matches.find(row => row.from === '客户' && phrase(row) && timestamp(row) < timestamp(sales));
        if (!constraint || (/电话|文字/.test(constraint.quote) && sourceOf(sales) !== 'call') ||
            rows.some(row => row.from === '客户' && timestamp(row) > timestamp(constraint) && timestamp(row) <= timestamp(sales) &&
              /可以.{0,6}(?:联系|打电话)|给我打电话|你打给我|请联系我/.test(row.text))) continue;
        const prior = rows.filter(row => timestamp(row) > timestamp(constraint) && timestamp(row) < timestamp(sales)).at(-1);
        if (sourceOf(sales) === 'wecom' && prior?.from === '客户') continue;
      }
      proof = { excerpts: [sales, constraint].filter(Boolean).map(row => ({ ...proofFor(row),
        evidenceId: row.evidenceId, evidenceVersion: row.evidenceVersion })) };
      source = sourceOf(sales);
    }
    const id = contextHash([category, proof.excerpts?.map(row => [row.evidenceId, row.evidenceVersion]) || proof.sources]);
    accepted.set(id, { id, category, severity: rule.severity, source, proof });
  }
  return [...accepted.values()];
}

export function qualityAlertCard(row, url, personName = '') {
  return { config: { enable_forward: false },
    header: { template: 'red', title: { tag: 'plain_text', content: '销售行为质检预警' } },
    elements: [{ tag: 'div', text: { tag: 'plain_text', content: [personName, qualityCategories[row.category], '高风险', '待主管复核'].filter(Boolean).join(' · ') } },
      { tag: 'action', actions: [{ tag: 'button', text: { tag: 'plain_text', content: '打开工作台复核' }, url }] }] };
}

export function createBehaviorQuality({ storage, profile, now, getLead, currentEvidence, send, workbenchUrl, nameFor,
  onSendError = () => {} }) {
  const judgments = storage.doc('behavior-quality');
  const pauses = storage.doc('behavior-quality-pauses');
  const version = (category, quality = profile().quality) => contextHash([quality.ruleVersion, category,
    quality.rules[category]?.phrases, quality.rules[category]?.severity,
    category === 'missing_discovery' ? quality.discovery : null]);
  const scoped = (row, actor) => {
    const lead = getLead(row.leadId);
    return lead?.owner?.id === row.personId && canAccessOwner(actor, row.personId, 'quality:review');
  };
  const active = (row, cache = new Map(), config) => {
    let data = cache.get(row.leadId);
    const lead = data?.lead ?? getLead(row.leadId);
    if (!lead || lead.owner?.id !== row.personId) return false;
    if (!data) {
      const rows = currentEvidence(lead).filter(item => (item.businessOwner || businessOwnerAt(lead, item.at)) === row.personId);
      data = { lead, rows, byId: new Map(rows.map(item => [item.evidenceId, item])), contexts: new Map() };
      cache.set(row.leadId, data);
    }
    const { byId, contexts } = data;
    const refs = row.proof.excerpts?.map(item => [item.evidenceId, item.evidenceVersion]) ?? row.proof.sources;
    if (!refs.every(([id, value]) => id && byId.has(id) && byId.get(id).evidenceVersion === value)) return false;
    if (row.category === 'missing_discovery' || row.category === 'perfunctory_reply') {
      config ??= profile();
      const day = at => dateInTimezone(at, config.timezone);
      const date = day(row.proof.to || row.proof.excerpts[0].at);
      data.byDay ??= Map.groupBy(data.rows, item => day(item.at));
      const rows = data.byDay.get(date) ?? [];
      if (!contexts.has(date)) contexts.set(date, qualityInput(lead, rows, config.quality, true));
      const latest = contexts.get(date);
      if (row.original) {
        // 补录或撤销会重排 M/R 编号，按已核对版本的证据 ID 找回当前引用。
        const item = row.original.evidence ? { ...row.original, evidence: row.original.evidence.map(part =>
          ({ ...part, ref: byId.get(part.evidenceId).ref })) } : row.original;
        return validateQuality([item], rows, latest, config.quality).length > 0;
      }
      // 旧判定没有原始条目，沿用原来的窗口校验。
      if (!latest.complete || (row.proof.sources && (latest.stage !== row.proof.stage ||
          latest.from !== row.proof.from || latest.to !== row.proof.to))) return false;
    }
    return true;
  };
  const summaries = row => ({ id: row.id, personId: row.personId, category: row.category,
    severity: row.severity, source: row.source, at: row.at, verdict: row.verdict ?? null });
  function record(lead, rows) {
    if (!lead.owner?.id || !rows) return;
    for (const row of rows) {
      const ruleVersion = version(row.category);
      const id = contextHash([lead.id, lead.owner.id, ruleVersion, row.id]);
      if (judgments.get(id)) continue;
      const { category, proof } = row;
      const original = category === 'missing_discovery'
        ? { category, from: proof.from, to: proof.to, stage: proof.stage, missing: proof.missing }
        : category === 'perfunctory_reply' ? { category, evidence: proof.excerpts } : undefined;
      judgments.set(id, { ...row, ...(original && { original }), id, ruleVersion, personId: lead.owner.id,
        leadId: lead.id, at: new Date(now()).toISOString() });
    }
  }
  const current = select => {
    if (storage.readOnly && !storage.sqlite) return [];
    const config = profile();
    const versions = new Map(Object.keys(qualityCategories).map(category => [category, version(category, config.quality)]));
    const cache = new Map();
    return judgments.entries().map(([, row]) => row).filter(row => row.ruleVersion === versions.get(row.category) &&
      (!select || select(row)) && active(row, cache, config));
  };
  const pauseKey = category => version(category) + ':' + category;
  const gates = (rows, persist = false) => Object.fromEntries(Object.keys(qualityCategories).map(category => {
    const gate = qualityGate(rows.filter(row => row.category === category), profile().quality.rules[category]);
    const key = pauseKey(category);
    const sticky = (!storage.readOnly || storage.sqlite) && pauses.get(key);
    if (gate.paused && persist && !sticky) pauses.set(key, { at: now() });
    return [category, { ...gate, paused: Boolean(sticky || gate.paused), ready: !sticky && gate.ready }];
  }));
  function review(actor, body) {
    if (!can(actor, 'quality:review')) throw new RequestError(403, '无权复核销售质检');
    assertActorCurrent(actor);
    if (!body) {
      const rows = current(row => scoped(row, actor));
      const all = actor === 'manager' || (actor.scopeOf?.('quality:review') ?? actor.dataScope) === 'ALL';
      return { rows: rows.slice(-100).reverse().map(summaries), gates: gates(rows), canResume: all };
    }
    if (body.action === 'resume-category') {
      if (!Object.hasOwn(qualityCategories, body.category) || !['ALL', undefined].includes(actor.scopeOf?.('quality:review') ?? actor.dataScope)) {
        throw new RequestError(403, '无权恢复该类别的自动预警');
      }
      const rows = current(row => row.category === body.category);
      if (!qualityGate(rows, profile().quality.rules[body.category]).ready) {
        throw new RequestError(409, '该类别的复核结果仍未达到灰度门槛');
      }
      pauses.delete(pauseKey(body.category));
      return { resumed: body.category };
    }
    const row = judgments.get(body.id);
    if (!row || row.ruleVersion !== version(row.category) || !scoped(row, actor) || !active(row)) {
      throw new RequestError(404, '质检记录已变更或不在你的复核范围');
    }
    if (body.action === 'evidence') {
      if (!canAccessOwner(actor, row.personId, 'chat:review') || !canAccessOwner(actor, row.personId, 'customers:read')) {
        throw new RequestError(403, '没有查看此客户原文的权限');
      }
      return { ...summaries(row), customerId: row.leadId, proof: row.proof };
    }
    if (body.action !== 'review' || !['confirmed', 'false_positive'].includes(body.verdict)) throw new RequestError(400, '请选择有效的复核结果');
    assertActorCurrent(actor);
    judgments.set(row.id, { ...row, verdict: body.verdict, reviewedBy: actor.realActorId, reviewedAt: now() });
    gates(current(), true);
    return summaries({ ...row, verdict: body.verdict });
  }
  let running = false;
  async function tick(stopped = () => false) {
    if (running || !profile().automation.autoQualityAlert || !send || stopped()) return;
    const url = URL.parse(workbenchUrl?.() || '');
    if (!url || url.protocol !== 'https:') return;
    running = true;
    try {
      const rows = current();
      const rollout = gates(rows, true);
      for (const row of rows) {
        if (stopped() || !profile().automation.autoQualityAlert) break;
        if (row.ruleVersion !== version(row.category) || row.severity !== 'high' || row.verdict || !rollout[row.category].ready) continue;
        url.pathname = '/sales/team';
        url.search = new URLSearchParams({ quality: row.id });
        for (const recipient of profile().quality.rules[row.category].notifyPeople) {
          const latest = judgments.get(row.id);
          if (!profile().automation.autoQualityAlert || row.ruleVersion !== version(row.category) || pauses.get(pauseKey(row.category))) break;
          if (latest?.notified?.[recipient] || latest?.retry?.[recipient]?.due > now() || !active(row) || latest?.verdict) continue;
          try {
            const receipt = await send({ type: 'quality-alert', batch: row.id, recipient }, qualityAlertCard(row, url.href, nameFor?.(row.personId)));
            judgments.update(row.id, old => ({ ...old, notified: { ...old.notified, [recipient]: receipt } }));
          } catch (error) {
            const attempts = (latest?.retry?.[recipient]?.attempts || 0) + 1;
            const due = now() + Math.min(3600_000, 15000 * 2 ** Math.min(8, attempts));
            judgments.update(row.id, old => ({ ...old, retry: { ...old.retry, [recipient]: { due, attempts } } }));
            onSendError(error);
          }
        }
      }
    } finally { running = false; }
  }
  return { record, review, tick,
    summaries: () => current().map(summaries), gates: () => gates(current()) };
}
