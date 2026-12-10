import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { canReadOwner } from '../../platform/authorization.mjs';
import { withReadProjectionSync } from '../../store/projection.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { createCrmCommand } from '../crm-v2/command.mjs';
import { crmStages, sabcGrades, sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { bucketCounts, bucketOrder, crmCardView } from '../crm-v2/view.mjs';
import { authorizeWrite, inScope, invalid, jsonBody, missing, parameters, readOnly, salesRoute, timeline, versionConflict, wrongMethod } from './shared.mjs';
import { crmTagPatch } from './tags.mjs';
import { createHandoffs, handoffBodyLimit } from './handoffs.mjs';
import { createDealRegistration } from './deals-route.mjs';
import { recordQuickNote } from './quick-note.mjs';

const root = '/sales/m-api/customers';
export const mobileCustomersRouteSpec = { path: root, kind: 'prefix', transport: 'web', access: 'team', bodyLimit: handoffBodyLimit };

const badCursor = () => new RequestError(400, '分页已失效，请刷新列表', { code: 'CURSOR_INVALID' });
const normalize = value => String(value ?? '').replace(/\s+/gu, '').toLowerCase();

function listQuery(params) {
  const { bucket = '', stage = '', grade = '', q = '', limit = '20', asOf, cursor } =
    parameters(params, ['bucket', 'stage', 'grade', 'q', 'limit', 'asOf', 'cursor']);
  if ((bucket && !bucketOrder.includes(bucket) && bucket !== 'GRADE_UPDATE') || (stage && !crmStages.includes(stage)) ||
      (grade && !sabcGrades.includes(grade)) || Array.from(q).length > 40 ||
      !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw invalid();
  return { bucket, stage, grade, q: normalize(q), limit: Math.min(Number(limit), 50), asOf, cursor };
}

function createCursors(storage) {
  const secrets = storage.doc('mobile-customer-cursors');
  let key;
  function sign(payload) {
    // 首次翻页才建密钥；多进程在同一工作台事务中取得同一把钥匙。
    key ??= secrets.get('hmac') ?? secrets.update('hmac', saved => saved ?? randomBytes(32).toString('hex'));
    return createHmac('sha256', Buffer.from(key, 'hex')).update(payload).digest('base64url');
  }
  function encode(asOf, query, last) {
    const payload = Buffer.from(JSON.stringify({ asOf, query, last })).toString('base64url');
    return payload + '.' + sign(payload);
  }
  function decode(token, query, asOf, now) {
    if (token.length > 2048) throw badCursor();
    const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!parts || !timingSafeEqual(Buffer.from(parts[2]), Buffer.from(sign(parts[1])))) throw badCursor();
    const saved = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const age = now - Date.parse(saved.asOf);
    if (saved.query !== query || (asOf !== undefined && asOf !== saved.asOf) ||
        !Number.isFinite(age) || age < 0 || age > 86_400_000) throw badCursor();
    return saved;
  }
  return { encode, decode };
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function compareKeys(a, b) {
  // 每个待办分组内按等级、连锁优先，再按业务日期、最近来信和编号稳定翻页。
  return compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2]) ||
    compare(a[3] ?? '\uffff', b[3] ?? '\uffff') || compare(b[4] ?? -Infinity, a[4] ?? -Infinity) || compare(a[5], b[5]);
}

export function createMobileCustomersRoutes({ storage, mobileAuth, customerFactsCompact, readProfile, regrade, queueDossier, lastScreenshotAt = () => null, deals, checkPromises, now = Date.now }) {
  const handoffs = createHandoffs({ storage, deals, checkPromises, now });
  const cursors = createCursors(storage);
  const command = createCrmCommand({ storage, deals, now });
  function card(lead, at = now(), facts = customerFactsCompact(lead)) {
    const view = crmCardView(lead, facts, { now: at, lastScreenshotAt: lastScreenshotAt(lead) });
    if (!view) return null;
    return { ...view, customTags: view.tags.filter(tag => tag.kind === 'custom').map(tag => tag.value),
      productTags: view.tags.filter(tag => tag.kind === 'product').map(tag => tag.value) };
  }
  const registerDeal = createDealRegistration({ storage, command, card, now });

  function list(params, identity) {
    const tenant = identity.workspaceTenant?.();
    if (!tenant || tenant !== identity.actor.tenantId) throw missing();
    const { bucket, stage, grade, q, limit, cursor, asOf: requested } = listQuery(params);
    const time = now();
    const { actor, session } = identity;
    const query = createHash('sha256').update(JSON.stringify(['grade-order-v2', actor.realActorId, tenant, session.corpId, bucket, stage, grade, q, limit])).digest('hex');
    const saved = cursor === undefined ? null : cursors.decode(cursor, query, requested, time);
    if (!saved && requested !== undefined) throw invalid();
    const asOf = saved?.asOf ?? new Date(time).toISOString();
    const instant = Date.parse(asOf);
    const rows = storage.listCustomers(actor.dataScope === 'SELF' ? { ownerId: actor.realActorId } : {});
    const cards = [];
    for (const { body: lead, version } of rows) {
      if (!lead.crmV2 || !inScope(lead, identity, canReadOwner, tenant) || (stage && stage !== lead.crmV2.stage)) continue;
      if (q && ![lead.name, lead.wecom.name, lead.wecom.remark].some(name => normalize(name).includes(q))) continue;
      if (grade && (sabcGradeView(lead.crmV2, instant).grade !== grade || ['S', 'A'].includes(grade) && lead.crmV2.nonTarget)) continue;
      const facts = customerFactsCompact(lead);
      const customer = { ...card(lead, instant, facts), version, readOnly: actor.realActorId !== lead.owner?.id };
      const incoming = Date.parse(facts?.lastIncomingAt);
      cards.push({ customer, actionBucket: customer.actionBucket, key: [bucketOrder.indexOf(customer.actionBucket.bucket),
        sabcGrades.indexOf(customer.grade.grade), customer.grade.scale === 'chain' ? 0 : 1,
        customer.actionBucket.dueDate, Number.isFinite(incoming) ? incoming : null, customer.id] });
    }
    const counts = bucketCounts(cards);
    counts.GRADE_UPDATE = cards.filter(row => row.customer.grade.reviewDue).length;
    const matches = cards.filter(row => (!bucket || (bucket === 'GRADE_UPDATE' ? row.customer.grade.reviewDue : row.actionBucket.bucket === bucket)) &&
      (!saved || compareKeys(row.key, saved.last) > 0)).sort((a, b) => compareKeys(a.key, b.key));
    const page = matches.slice(0, limit);
    return reply(200, { asOf, counts, items: page.map(row => row.customer),
      nextCursor: matches.length > limit ? cursors.encode(asOf, query, page.at(-1).key) : null });
  }

  function detail(id, identity, externalId) {
    const row = storage.getCustomer(id);
    const lead = row?.body;
    if (!inScope(lead, identity, canReadOwner) || !lead.crmV2 ||
        (externalId !== undefined && lead.wecom.externalId !== externalId)) throw missing();
    return detailResponse(row, identity);
  }

  function detailResponse(row, identity) {
    const lead = row.body;
    const customer = card(lead);
    return reply(200, { version: row.version, customer: { ...customer, version: row.version, readOnly: identity.actor.realActorId !== lead.owner?.id, source: lead.source ?? '', enteredAt: lead.enteredAt ?? null,
      wecom: { corpId: lead.wecom.corpId, externalId: lead.wecom.externalId ?? null }, events: timeline(lead) },
      evidenceCoverage: customer.actionBucket.evidenceCoverage });
  }

  // A legacy two-request client may submit either the version it read or the deal receipt's version.
  // Require the receipt for this exact revision, including for receipts written before dealId was audited.
  function registeredSuggestion(row, body) {
    const crm = row.body.crmV2;
    const entry = crm?.audit?.[0];
    const cleared = entry?.changes?.aiPendingSuggestion?.[0];
    if (entry?.source !== 'deal' || crm.aiPendingSuggestion || crm.terminalType !== 'won' ||
        cleared?.type !== 'won' || cleared.signature !== body.signature) return;
    const dealId = body.dealId ?? entry.dealId;
    if (typeof dealId !== 'string' || entry.dealId && dealId !== entry.dealId) return;
    const deal = deals.get(dealId);
    if (deal?.customerId !== row.id || deal.status !== 'confirmed' || !deal.requestId) return;
    const receipt = storage.doc('mobile-deal-receipts').get(JSON.stringify([row.id, deal.requestId]));
    if (receipt?.version === row.version && receipt.deal.id === dealId &&
        (entry.dealId || receipt.suggestionResolved === undefined)) return { dealId, clearedSuggestion: cleared };
  }

  function write(id, identity, body, mutation) {
    const suggestion = mutation === '/crm/suggestion';
    const { actor, person } = identity;
    const authorize = lead => {
      if ((mutation === '/crm' || mutation === '/quick-note') && inScope(lead, identity, () => true) && lead.owner?.id !== actor.realActorId) {
        actor.assertCurrent();
        throw readOnly();
      }
      authorizeWrite(lead, identity);
    };
    const result = storage.transaction(() => {
      const row = storage.getCustomer(id);
      // 存储层先判版本，必须先验权才能向调用方暴露当前版本。
      authorize(row?.body);
      if (!Number.isSafeInteger(body.version) || body.version < 0) throw invalid();
      if (suggestion && body.decision === 'accept' && body.signature && !row.body.crmV2?.aiPendingSuggestion &&
          row.body.crmV2?.audit?.some(entry => entry.source === 'command' && entry.decision === 'accept' &&
            entry.signature === body.signature && entry.dealId && (!body.dealId || entry.dealId === body.dealId))) return row;
      const registered = suggestion && body.decision === 'accept' && registeredSuggestion(row, body);
      if (body.version !== row.version && !(registered && body.version === row.version - 1)) return { conflict: row.version };
      if (mutation === '/quick-note') return recordQuickNote({ storage, queueDossier, id, identity, body, now: now() });
      const input = { id, expectedVersion: row.version, actor: { id: actor.realActorId, name: person.name }, authorize };
      if (mutation === '/crm/confirm-grade') command.confirmGrade(input);
      else if (suggestion) {
        const { decision, signature, wakeAt, dealId } = body;
        command.resolveSuggestion({ ...input, decision, signature, wakeAt, dealId, ...registered });
      } else {
        const { patch, tagGroups } = crmTagPatch(body, readProfile);
        if (typeof patch.dealId === 'string' && !patch.dealId.trim()) patch.dealId = null;
        command.apply({ ...input, patch, tagGroups });
      }
      return storage.getCustomer(id);
    });
    if (result.conflict !== undefined) return versionConflict(result.conflict);
    if (mutation === '/quick-note') return detailResponse(result, identity);
    return reply(200, { version: result.version, customer: card(result.body) });
  }

  const authenticate = request => {
    const path = new URL(request.url).pathname;
    const identity = mobileAuth(request, { wecomRequired: path === root + '/by-external' });
    if (request.method === 'POST' && /^\/[A-Za-z0-9_.-]+\/quick-note$/.test(path.slice(root.length)) &&
        (identity.session.sessionKind !== 'sales_wecom' || identity.actor.roles?.includes('boss'))) throw readOnly();
    if (identity.session.sessionKind === 'boss_feishu' && request.method === 'POST' &&
        /^\/[A-Za-z0-9_.-]+\/crm$/.test(path.slice(root.length))) throw readOnly();
    return identity;
  };
  return salesRoute(authenticate, async (request, identity, { pathname, searchParams }) => {
    if (pathname !== root && !pathname.startsWith(root + '/')) throw missing();
    const suffix = pathname.slice(root.length);
    const route = /^\/([A-Za-z0-9_.-]{1,128})(\/crm(?:\/(?:suggestion|confirm-grade|regrade))?|\/handoffs|\/deals|\/quick-note)?$/.exec(suffix);
    if (suffix && !route) throw missing();
    const mutation = route?.[2];
    if (mutation === '/deals') {
      parameters(searchParams, []);
      return registerDeal(request, route[1], identity);
    }
    if (mutation === '/handoffs') {
      parameters(searchParams, []);
      return handoffs(request, route[1], identity);
    }
    if (request.method !== (mutation ? 'POST' : 'GET')) throw wrongMethod();
    if (!suffix) return withReadProjectionSync(() => list(searchParams, identity));
    if (suffix === '/by-external') {
      const { corpId, externalId } = parameters(searchParams, ['corpId', 'externalId']);
      if (!validWeComId(corpId) || !validWeComId(externalId)) throw invalid();
      if (corpId !== identity.session.corpId) throw missing();
      return detail(weComCustomerId(corpId, externalId), identity, externalId);
    }
    parameters(searchParams, []);
    if (mutation === '/crm/regrade') {
      if (!identity.actor.roles?.some(role => ['admin', 'platform_admin'].includes(role))) {
        throw new RequestError(403, '批量重评仅限管理员');
      }
      const body = await jsonBody(request);
      if (typeof body.apply !== 'boolean') throw invalid();
      return storage.transaction(() => {
        const lead = storage.getCustomer(route[1])?.body;
        authorizeWrite(lead, identity);
        return reply(200, { id: lead.id, status: regrade(lead, body.apply) });
      });
    }
    if (mutation) return write(route[1], identity, await jsonBody(request), mutation);
    return detail(route[1], identity);
  });
}
