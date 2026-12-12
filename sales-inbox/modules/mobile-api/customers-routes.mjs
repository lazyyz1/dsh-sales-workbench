import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { createCustomerAccess } from './customer-access.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';
import { withReadProjectionSync } from '../../store/projection.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { createCrmCommand } from '../crm-v2/command.mjs';
import { crmStages, sabcGrades, sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { bucketCounts, bucketOrder, crmCardView } from '../crm-v2/view.mjs';
import { authorizeWrite, invalid, jsonBody, missing, parameters, readOnly, readSnapshot, mobileTenantRoute, timeline, versionConflict, wrongMethod } from './shared.mjs';
import { crmTagPatch } from './tags.mjs';
import { createHandoffs, handoffBodyLimit } from './handoffs.mjs';
import { createDealRegistration } from './deals-route.mjs';
import { createFollowupPlans } from './followup-plan.mjs';
import { createFollowupTranscript } from './followup-transcript.mjs';
import { customerPlanList, planBuckets, planPage } from './followup-plan-board.mjs';
import { recordQuickNote } from './quick-note.mjs';
import { createPortraitRoute } from './portrait.mjs';
import { projectPortrait } from '../crm-v2/portrait.mjs';
import { maxRecordingBytes } from '../../recording-media.mjs';
import { mobileRecordingUploadPath } from './recording-links.mjs';

const root = '/sales/m-api/customers';
export const mobileCustomersRouteSpec = { path: root, kind: 'prefix', transport: 'web', access: 'team', bodyLimit: handoffBodyLimit };
export const mobileRecordingUploadSpec = { path: root + '/:id/recordings', kind: 'exact', transport: 'web', access: 'team',
  methods: ['POST'], bodyLimit: maxRecordingBytes, matcher: mobileRecordingUploadPath };

const badCursor = () => new RequestError(400, '分页已失效，请刷新列表', { code: 'CURSOR_INVALID' });
const normalize = value => String(value ?? '').replace(/\s+/gu, '').toLowerCase();

function listQuery(params) {
  const { bucket = '', stage = '', grade = '', q = '', ownerId, wecomAccount, tag, targetOnly, limit = '20', asOf, cursor, scope, planBucket } =
    parameters(params, ['bucket', 'stage', 'grade', 'q', 'ownerId', 'wecomAccount', 'tag', 'targetOnly', 'limit', 'asOf', 'cursor', 'scope', 'planBucket']);
  if (scope !== undefined && scope !== 'mine' || planBucket !== undefined && !planBuckets.includes(planBucket)) throw invalid();
  if ((bucket && !bucketOrder.includes(bucket) && bucket !== 'GRADE_UPDATE') || (stage && !crmStages.includes(stage)) ||
      (grade && !sabcGrades.includes(grade)) || Array.from(q).length > 40 ||
      !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw invalid();
  if (ownerId !== undefined && !validWeComId(ownerId) || wecomAccount !== undefined &&
      (wecomAccount.split(':').length !== 2 || !wecomAccount.split(':').every(validWeComId)) ||
      tag !== undefined && (!tag.trim() || [...tag].length > 20) ||
      targetOnly !== undefined && !['true','false','1','0'].includes(targetOnly)) throw invalid();
  return { bucket, stage, grade, ownerId, wecomAccount, tag, targetOnly, q: normalize(q), limit: Math.min(Number(limit), 50),
    asOf, cursor, mine: scope === 'mine', planBucket };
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
    key ??= secrets.get('hmac');
    if (!key || token.length > 2048) throw badCursor();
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
  // 每个待办分组内按等级、连锁优先，再按业务日期、最近跟进和编号稳定翻页。
  return compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2]) ||
    compare(a[3] ?? '\uffff', b[3] ?? '\uffff') || compare(b[4] ?? -Infinity, a[4] ?? -Infinity) || compare(a[5], b[5]);
}

export function createMobileCustomersRoutes({ storage, mobileAuth, customerFactsCompact, readProfile, regrade, dossiers, queueDossier, planModel, lastScreenshotAt = () => null, deals, checkPromises, now = Date.now,
  customerAccess = createCustomerAccess({ storage, now }), recordingLinks, screenshotLinks, recordings }) {
  const handoffs = createHandoffs({ storage, deals, checkPromises, now });
  const cursors = createCursors(storage);
  const followups = createFollowupPlans({ storage, now, cursors, dossiers, planModel, queueDossier });
  const transcript = createFollowupTranscript({ storage, now, recordings });
  const command = createCrmCommand({ storage, deals, now });
  function card(lead, at = now(), facts = customerFactsCompact(lead)) {
    const view = crmCardView(lead, facts, { now: at, lastScreenshotAt: lastScreenshotAt(lead) });
    if (!view) return null;
    return { ...view, customTags: view.tags.filter(tag => tag.kind === 'custom').map(tag => tag.value),
      productTags: view.tags.filter(tag => tag.kind === 'product').map(tag => tag.value) };
  }
  const registerDeal = createDealRegistration({ storage, command, card, now });
  const portrait = createPortraitRoute({ storage, dossiers, queueDossier, now });

  function listPage(params, identity) {
    identity.actor.assertCurrent();
    const tenant = identity.workspaceTenant?.();
    if (!tenant || tenant !== identity.actor.tenantId) throw missing();
    const { bucket, stage, grade, q, ownerId, wecomAccount, tag, targetOnly, limit, cursor, asOf: requested, mine, planBucket } = listQuery(params);
    const time = now();
    const { actor, session } = identity;
    const scope = customerAccess.snapshot(identity);
    if (ownerId && ownerId !== actor.realActorId && (mine || !scope.viewer)) {
      throw new RequestError(403, '无权筛选其他负责人的客户', { code: 'MOBILE_SCOPE_FORBIDDEN' });
    }
    const keys = ['touch-order-v1', actor.realActorId, tenant, session.corpId, bucket, stage, grade, q, limit];
    if (scope.viewer || scope.hasDeputies || ownerId || wecomAccount || tag || targetOnly) {
      keys.push(session.sessionKind, scope.viewer, scope.hasDeputies, ownerId, wecomAccount, tag, targetOnly);
    }
    if (mine || planBucket) keys.push('followup-cards-v1', mine, planBucket);
    const query = createHash('sha256').update(JSON.stringify(keys)).digest('hex');
    const saved = cursor === undefined ? null : cursors.decode(cursor, query, requested, time);
    if (!saved && requested !== undefined) throw invalid();
    const asOf = saved?.asOf ?? new Date(time).toISOString();
    const instant = Date.parse(asOf);
    const onlySelf = mine || actor.dataScope === 'SELF' && !scope.hasDeputies && !scope.viewer;
    const rows = storage.listCustomers({ ownerId: ownerId ?? (onlySelf ? actor.realActorId : undefined) });
    const eligible = [];
    for (const { body: lead, version } of rows) {
      const access = scope.access(lead);
      if (!lead.crmV2 || !access || mine && lead.owner?.id !== actor.realActorId || ownerId && ownerId !== lead.owner?.id) continue;
      if (q && !planBucket && ![lead.name, lead.wecom.name, lead.wecom.remark].some(name => normalize(name).includes(q))) continue;
      let matchesFilters = (!stage || stage === lead.crmV2.stage) &&
        (!wecomAccount || wecomAccount === lead.wecom.corpId + ':' + lead.wecom.memberId) &&
        (!tag || lead.crmV2.tags?.some(item => item.value === tag));
      if (matchesFilters && (grade || ['true', '1'].includes(targetOnly))) {
        const view = sabcGradeView(lead.crmV2, instant);
        if (grade && grade !== view.grade || view.nonTarget && (['S', 'A'].includes(grade) || ['true', '1'].includes(targetOnly))) matchesFilters = false;
      }
      if (planBucket || matchesFilters) eligible.push({ lead, version, access, matchesFilters });
    }
    const filtered = planBucket ? customerPlanList(storage, identity, eligible, time, q, planBucket) : null;
    const window = filtered && !bucket ? planPage(filtered.rows, saved?.last, limit) : null;
    if (window?.stale) throw badCursor();
    const cards = [];
    for (const { lead, version, access, extra } of window?.rows ?? filtered?.rows ?? eligible) {
      const facts = customerFactsCompact(lead);
      const customer = { ...card(lead, instant, facts), ...extra, version, readOnly: access.readOnly, canEdit: access.canEdit,
        ownerName: lead.owner?.name ?? '', wecomAccountName: access.wecomAccountName };
      customer.lastUploadedAt = customer.screenshotUpload.lastUploadedAt;
      const touched = Date.parse(lead.crmV2.lastTouchAt);
      cards.push({ customer, actionBucket: customer.actionBucket, key: [bucketOrder.indexOf(customer.actionBucket.bucket),
        sabcGrades.indexOf(customer.grade.grade), customer.grade.scale === 'chain' ? 0 : 1,
        customer.actionBucket.dueDate, Number.isFinite(touched) ? touched : null, customer.id] });
    }
    const counts = window ? undefined : bucketCounts(cards);
    const needsGradeReview = ({ customer }) => customer.grade.reviewDue && !customer.contactRestricted;
    if (counts) counts.GRADE_UPDATE = cards.filter(needsGradeReview).length;
    const matches = window ? cards : cards.filter(row => (!bucket || (bucket === 'GRADE_UPDATE' ? needsGradeReview(row) : row.actionBucket.bucket === bucket)) &&
      (!saved || compareKeys(row.key, saved.last) > 0)).sort((a, b) => compareKeys(a.key, b.key));
    const page = matches.slice(0, limit);
    const unnamed = page.map(row => row.customer).filter(customer => customer.ownerId && !customer.ownerName);
    if (unnamed.length) {
      const owners = storage.read(db => db.prepare(`SELECT id,name FROM people WHERE feishu_tenant=?
        AND id IN (SELECT value FROM json_each(?))`).all(tenant, JSON.stringify(unnamed.map(c => c.ownerId))));
      const names = new Map(owners.map(row => [row.id, row.name]));
      for (const customer of unnamed) customer.ownerName = names.get(customer.ownerId) ?? '';
    }
    if (filtered && !mine) {
      for (const { customer } of page) if (customer.ownerId !== actor.realActorId) {
        recordView(storage, identity, customer.id, { audited: true }, 'detail', 'followups', time);
      }
    }
    return { asOf, counts, planCounts: filtered?.planCounts, items: page.map(row => row.customer), query,
      last: window ? window.last : matches.length > limit ? page.at(-1).key : null };
  }

  function detail(id, identity, externalId, corpId) {
    identity.actor.assertCurrent();
    const row = storage.getCustomer(id);
    const lead = row?.body;
    const access = customerAccess.snapshot(identity).access(lead);
    if (!access || !lead.crmV2 ||
        (externalId !== undefined && (lead.wecom.externalId !== externalId || lead.wecom.corpId !== corpId))) throw missing();
    recordView(storage, identity, id, access, 'detail', '', now());
    return detailResponse(row, access, identity);
  }

  function detailResponse(row, { readOnly, canEdit }, identity) {
    const lead = row.body;
    const customer = card(lead);
    const events = timeline(lead);
    if (identity && screenshotLinks) {
      events.push(...screenshotLinks.events(lead, identity));
      events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    }
    let portraitSummary = '';
    if (dossiers) {
      try { portraitSummary = projectPortrait(dossiers.view(lead)).summary; }
      catch { /* A dossier read failure must not hide the customer card. */ }
    }
    return reply(200, { version: row.version, readOnly, canEdit, portraitSummary, customer: { ...customer, version: row.version, readOnly, canEdit, source: lead.source ?? '', enteredAt: lead.enteredAt ?? null,
      wecom: { corpId: lead.wecom.corpId, externalId: lead.wecom.externalId ?? null }, events: events.slice(0, 20) },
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
    const authorize = lead => authorizeWrite(lead, identity, mutation);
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
    if (mutation === '/quick-note') return detailResponse(result, { readOnly: false, canEdit: true });
    return reply(200, { version: result.version, customer: card(result.body) });
  }

  const authenticate = request => {
    const path = new URL(request.url).pathname;
    const identity = mobileAuth(request);
    if (customerAccess.enabled(identity)) return { ...identity, customerAccess };
    if (path === root + '/by-external' && !identity.session.bindingId) mobileAuth(request, { wecomRequired: true });
    if (request.method === 'POST' && /^\/[A-Za-z0-9_.-]+\/quick-note$/.test(path.slice(root.length)) &&
        (identity.session.sessionKind !== 'sales_wecom' || identity.actor.roles?.includes('boss'))) throw readOnly();
    if (identity.session.sessionKind === 'boss_feishu' && request.method === 'POST' &&
        /^\/[A-Za-z0-9_.-]+\/crm$/.test(path.slice(root.length))) throw readOnly();
    if (identity.session.sessionKind !== 'sales_wecom') {
      throw new RequestError(403, '当前登录方式没有客户权限', { code: 'MOBILE_SCOPE_FORBIDDEN' });
    }
    return { ...identity, customerAccess };
  };
  return mobileTenantRoute(authenticate, async (request, identity, { pathname, searchParams }) => {
    if (pathname !== root && !pathname.startsWith(root + '/')) throw missing();
    const suffix = pathname.slice(root.length);
    const transcriptPath = /^\/([A-Za-z0-9_.-]{1,128})\/followups\/transcript$/.exec(suffix);
    if (transcriptPath) return transcript(request,identity,searchParams,transcriptPath[1]);
    // A 侧独立跟单接口。沿用宿主鉴权和前缀路由，保留 B 侧 CRM 原处理器。
    const planRoute = /^\/(?:([A-Za-z0-9_.-]{1,128})\/)?followups(?:\/(recognize|profile|availability))?$/.exec(suffix);
    if (planRoute && (planRoute[1] || !planRoute[2])) return followups(request, identity, searchParams, planRoute[1], planRoute[2]);
    const route = /^\/([A-Za-z0-9_.-]{1,128})(\/crm(?:\/(?:suggestion|confirm-grade|regrade))?|\/handoffs|\/deals|\/quick-note|\/portrait|\/recording-media|\/screenshot-media|\/recordings)?$/.exec(suffix);
    if (suffix && !route) throw missing();
    const mutation = route?.[2];
    if (mutation === '/portrait') {
      parameters(searchParams, []);
      return portrait(request, identity, route[1]);
    }
    if (mutation === '/recording-media' || mutation === '/screenshot-media') {
      const links = mutation === '/recording-media' ? recordingLinks : screenshotLinks;
      if (!links) throw missing();
      if (request.method !== 'GET') throw wrongMethod();
      return links.open(request, identity, route[1], searchParams);
    }
    if (mutation === '/recordings') {
      if (request.method !== 'POST') throw wrongMethod();
      return recordings.uploadForCustomer(request, identity.actor, identity.actor.tenantId, {
        customerId: route[1], authorize: lead => authorizeWrite(lead, identity, mutation),
      });
    }
    if (mutation && request.method === 'POST' && customerAccess.enabled(identity)) {
      authorizeWrite(storage.getCustomer(route[1])?.body, identity, mutation);
    }
    if (mutation === '/deals') {
      parameters(searchParams, []);
      return registerDeal(request, route[1], identity);
    }
    if (mutation === '/handoffs') {
      parameters(searchParams, []);
      return handoffs(request, route[1], identity);
    }
    if (request.method !== (mutation ? 'POST' : 'GET')) throw wrongMethod();
    if (!suffix) return withReadProjectionSync(() => {
      const list = () => listPage(searchParams, identity);
      const crossView = searchParams.has('planBucket') && searchParams.get('scope') !== 'mine';
      const { asOf, counts, planCounts, items, query, last } = crossView ? storage.transaction(list) : readSnapshot(storage, list);
      return reply(200, { asOf, counts, planCounts, items, nextCursor: last ? cursors.encode(asOf, query, last) : null });
    });
    if (suffix === '/by-external') {
      const { corpId, externalId } = parameters(searchParams, ['corpId', 'externalId']);
      if (!validWeComId(corpId) || !validWeComId(externalId)) throw invalid();
      return viewSnapshot(storage, identity, () => detail(weComCustomerId(corpId, externalId), identity, externalId, corpId));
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
    return viewSnapshot(storage, identity, () => detail(route[1], identity));
  }, missing);
}
