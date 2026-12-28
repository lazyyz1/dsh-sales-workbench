import { deleteAccess, manualCustomers } from './manual-customers.mjs';
import { dispositionEnabled } from '../merge/auto-filing-policy.mjs';
import { dispositionDetail, setDisposition, waivedDispositions } from '../disposition/index.mjs';
import { COHORT_REVIEW_PATH } from '../shared/contracts.mjs';
import { filterFinancial } from '../../customer-finance.mjs';
import { followupPool } from '../../followup-pool.mjs';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { dateInTimezone } from '../../business-clock.mjs';
import { createCustomerAccess, customerFlags } from './customer-access.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';
import { withReadProjectionSync } from '../../store/projection.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { createCrmCommand } from '../crm-v2/command.mjs';
import { crmStages, legacyToCrmV2, sabcGrades, sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { actionBucket, bucketCounts, bucketOrder, crmCardView, manualFields, isPipelineProspect } from '../crm-v2/view.mjs';
import { authorizeWrite, invalid, jsonBody, missing, parameters, readSnapshot, mobileTenantRoute, timeline, versionConflict, wrongMethod } from './shared.mjs';
import { crmTagPatch, displayTags, tagFilter } from './tags.mjs';
import { createHandoffs, handoffBodyLimit } from './handoffs.mjs';
import { createDealRegistration } from './deals-route.mjs';
import { createFollowupPlans } from './followup-plan.mjs';
import { planInputs } from './followup-plan-store.mjs';
import { projectPlans } from './followup-plan-logic.mjs';
import { createFollowupTranscript } from './followup-transcript.mjs';
import { customerPlanList, mayReadPlans, planBuckets, planPage, planSorts, uploadedCustomerIds, uploadStates } from './followup-plan-board.mjs';
import { recordQuickNote } from './quick-note.mjs';
import { gradeAnchor } from './grade-evidence.mjs';
import { createProfileRoute } from './customer-profile.mjs';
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
  const { scope = 'mine', focus, planBucket, uploadState, sort, bucket = '', stage = '', grade = '', q = '', ownerId, wecomAccount, tag, targetOnly, archived, limit = '20', asOf, cursor } =
    parameters(params, ['scope', 'focus', 'planBucket', 'uploadState', 'sort', 'bucket', 'stage', 'grade', 'q', 'ownerId', 'wecomAccount', 'tag', 'targetOnly', 'archived', 'limit', 'asOf', 'cursor']);
  if (sort !== undefined && (!planBucket || !planSorts.includes(sort))) throw invalid();
  if (focus !== undefined && focus !== 'saPipeline' || planBucket !== undefined && (!planBuckets.includes(planBucket) || focus)) throw invalid();
  if (uploadState !== undefined && !uploadStates.includes(uploadState)) throw invalid();
  if (!['mine', 'all'].includes(scope) || (bucket && !bucketOrder.includes(bucket) && bucket !== 'GRADE_UPDATE') || (stage && !crmStages.includes(stage)) ||
      (grade && !sabcGrades.includes(grade)) || Array.from(q).length > 40 ||
      !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw invalid();
  if (ownerId !== undefined && !validWeComId(ownerId) || wecomAccount !== undefined &&
      (wecomAccount.split(':').length !== 2 || !wecomAccount.split(':').every(validWeComId)) ||
      tag !== undefined && (!tag.trim() || [...tag].length > 20) ||
      [targetOnly, archived].some(flag => flag !== undefined && !['true','false','1','0'].includes(flag))) throw invalid();
  return { scope: focus ? 'all' : scope, focus, planBucket, uploadState: uploadState ?? 'all', sort, bucket, stage, grade, ownerId, wecomAccount, tag, targetOnly, archived: ['true','1'].includes(archived),
    q: normalize(q), limit: Math.min(Number(limit), 50), asOf, cursor };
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

export function createMobileCustomersRoutes({ configuredCorps, manualNotices, sourceEnv, enqueuePrivateReview, cohortReview, gradeView, ratingFor, queueMaterial, storage, mobileAuth, customerFactsCompact, readProfile, regrade, dossiers, queueDossier, planModel, lastScreenshotAt = () => null, deals, checkPromises, now = Date.now,
  currentEvidenceSignature, recomputeAutoStage, reconcileAutoStage,
  customerAccess = createCustomerAccess({ storage, now }), activeSalesMembers, recordingLinks, screenshotLinks, recordings, archiveState, archivedCustomers = () => new Set() }) {
  const manual = manualCustomers({ storage, configuredCorps, manualNotices, deals, now, detailBody });
  const handoffs = createHandoffs({ storage, deals, checkPromises, now });
  const cursors = createCursors(storage);
  const followups = createFollowupPlans({ storage, now, cursors, dossiers, planModel, queueDossier, ratingFor });
  const transcript = createFollowupTranscript({ storage, now, recordings });
  const command = createCrmCommand({ storage, deals, now, currentEvidenceSignature, recomputeAutoStage });
  // Project unconverted records for reads only. Authorization always uses the stored row.
  function forDisplay(lead, at) {
    if (lead.crmV2) return lead;
    const { crmV2 } = legacyToCrmV2({ lead, today: dateInTimezone(at) });
    return { ...lead, crmV2 };
  }
  function card(lead, at = now(), facts = customerFactsCompact(lead)) {
    const view = crmCardView(lead, facts, { now: at, lastScreenshotAt: lastScreenshotAt(lead) });
    if (!view) return null;
    const tags = displayTags(view.tags, readProfile);
    return { ...view, tags, customTags: tags.filter(tag => tag.kind === 'custom').map(tag => tag.value),
      productTags: tags.filter(tag => tag.kind === 'product').map(tag => tag.value) };
  }
  const registerDeal = createDealRegistration({ storage, card, now });
  const profile = createProfileRoute({ storage,dossiers,now,gradeView,recordingLinks });
  const portrait = createPortraitRoute({ storage, dossiers, queueDossier, now });

  function listPage(params, identity) {
    identity.actor.assertCurrent();
    const tenant = identity.workspaceTenant?.();
    if (!tenant || tenant !== identity.actor.tenantId) throw missing();
    const { scope, focus, planBucket, uploadState, sort, bucket, stage, grade, q, ownerId, wecomAccount, tag, targetOnly, archived, limit, cursor, asOf: requested } = listQuery(params);
    const time = now();
    const { actor, session } = identity;
    // 只有看板会话在验票和 assertCurrent 时按显式看板岗位复核，销售会话可能带旧版 boss 角色。
    if (focus && (session.sessionKind !== 'boss_feishu' || !actor.roles?.includes('boss'))) {
      throw new RequestError(403, '没有销售看板权限', { code: 'MOBILE_BOARD_FORBIDDEN' });
    }
    const mine = scope === 'mine';
    const directory = customerAccess.snapshot(identity);
    const keys = ['touch-order-v1', actor.realActorId, tenant, session.corpId, session.sessionKind, scope,
      bucket, stage, grade, q, limit, ownerId, wecomAccount, tag, targetOnly];
    if (focus) keys.push(focus);
    if (planBucket) keys.push('followup-cards-v1', planBucket);
    if (uploadState !== 'all') keys.push('upload-state-v1', uploadState);
    if (sort) keys.push(sort);
    if (archived) keys.push('archived');
    const query = createHash('sha256').update(JSON.stringify(keys)).digest('hex');
    const saved = cursor === undefined ? null : cursors.decode(cursor, query, requested, time);
    if (!saved && requested !== undefined) throw invalid();
    const asOf = saved?.asOf ?? new Date(time).toISOString();
    const instant = Date.parse(asOf);
    const rows = focus && activeSalesMembers
      ? storage.listCustomers({ ownerIds: activeSalesMembers(tenant).map(p => p.id).filter(id => !ownerId || id === ownerId) })
      : storage.listCustomers({ ownerId: mine ? actor.realActorId : ownerId });
    const eligible = [];
    const withArchive = archived && archivedCustomers();
    const inPool = followupPool(storage);
    const matchesTag = tag && tagFilter(tag, readProfile?.().products ?? []);
    for (const { body, version } of rows) {
      if (!inPool(body)) continue;
      const access = directory.access(body);
      if (!access || (mine && body.owner?.id !== actor.realActorId) || ownerId && ownerId !== body.owner?.id) continue;
      // 计划、重点名单只看已升级的客户；普通列表照常展示旧客户（只读投影）。
      if ((focus || planBucket) && !body.crmV2) continue;
      const lead = forDisplay(body, instant);
      if (q && !planBucket) {
        const { organization, contact, sourceNote } = filterFinancial(manualFields(lead), access);
        if (![lead.name, lead.wecom?.name, lead.wecom?.remark, organization, contact, sourceNote]
          .some(value => normalize(value).includes(q))) continue;
      }
      // 计划分组要看到本人全部安排才能算冲突，所以筛选只决定是否返回，不决定是否参与计算。
      let matchesFilters = (!withArchive || withArchive.has(lead.id)) && (!stage || stage === lead.crmV2.stage) &&
        (!wecomAccount || wecomAccount === lead.wecom.corpId + ':' + lead.wecom.memberId) &&
        (!matchesTag || filterFinancial(lead.crmV2,access).tags?.some(matchesTag));
      if (matchesFilters && (focus || grade || ['true', '1'].includes(targetOnly))) {
        const view = sabcGradeView(lead.crmV2, instant);
        if (focus && !isPipelineProspect(lead, view)) matchesFilters = false;
        if (grade && grade !== view.grade || view.nonTarget && (['S', 'A'].includes(grade) || ['true', '1'].includes(targetOnly))) matchesFilters = false;
      }
      if (planBucket || matchesFilters) eligible.push({ lead, version, access, matchesFilters });
    }
    const dispositions = dispositionEnabled(sourceEnv, actor.realActorId)
      ? storage.read(db => waivedDispositions(db, tenant, eligible.map(row => row.lead))) : null;
    const filtered = planBucket ? customerPlanList(storage, identity, eligible, time, q, planBucket, ratingFor, uploadState, dispositions) : null;
    let waived = filtered?.waived ?? 0;
    let uploadCounts = filtered?.uploadCounts;
    let fallbackRows = eligible;
    if (!filtered) {
      const uploaded = uploadedCustomerIds(storage, tenant, eligible.map(row => row.lead));
      uploadCounts = { all: 0, uploaded: 0, unuploaded: 0 };
      fallbackRows = [];
      for (const row of eligible) {
        const hasUploadedMaterial = uploaded.has(row.lead.id);
        const state = hasUploadedMaterial ? 'uploaded' : 'unuploaded';
        uploadCounts.all++;
        uploadCounts[state]++;
        if (!hasUploadedMaterial && dispositions?.has(row.lead.id)) waived++;
        if (uploadState !== 'all' && uploadState !== state) continue;
        fallbackRows.push({ ...row, extra: { ...(row.extra ?? {}), uploadState: state, hasUploadedMaterial } });
      }
    }
    // 只为可能未首联的新客核实历史外发消息。复用客户卡的首联判断，未接通仍可优先。
    if (sort === 'uncontacted' && !bucket) {
      for (const row of filtered.rows) {
        const crm = row.lead.crmV2;
        if (crm.stage !== 'new' || crm.firstContactAt || crm.terminalType || crm.contactRestricted) continue;
        row.facts = customerFactsCompact(row.lead);
        row.actionBucket = actionBucket(crm, row.facts, { now: instant });
      }
    }
    function listCard(row) {
      const { lead, version, access, extra } = row;
      const facts = row.facts ?? customerFactsCompact(lead);
      const customer = { ...card(lead, instant, facts), ...extra, version, ...customerFlags(access),
        ownerName: access.access.ownerName, wecomAccountName: access.access.wecomAccountName };
      if (dispositions) customer.disposition = dispositions.get(lead.id) ?? null;
      customer.lastUploadedAt = customer.screenshotUpload.lastUploadedAt;
      return { customer, access };
    }
    function listOrder(row) {
      const {lead}=row;
      const crm=lead.crmV2;
      // Only first-contact classification needs chat history before pagination.
      if (crm.stage==='new' && !crm.firstContactAt && !crm.terminalType && !crm.contactRestricted)
        row.facts ??= customerFactsCompact(lead);
      const grade=sabcGradeView(crm,instant);
      const bucket=actionBucket(crm,row.facts,{now:instant,grade,today});
      const touched=Date.parse(crm.lastTouchAt);
      return {...row,grade,actionBucket:bucket,key:[bucketOrder.indexOf(bucket.bucket),
        sabcGrades.indexOf(grade.grade),grade.scale==='small'?3:
          crm.decisionMaker || ['chain_owner','single_owner'].includes(crm.identity) || grade.scale==='chain'?0:crm.identity==='teacher'?1:2,
        bucket.dueDate,Number.isFinite(touched)?touched:null,lead.id]};
    }
    let matches = filtered?.rows ?? fallbackRows;
    let counts, page, last;
    const today=dateInTimezone(instant);
    // 排序、计数与分页先完成，再为本页读取截图和最近消息。
    if (!filtered || bucket) {
      const cards = matches.map(listOrder);
      const needsGradeReview = ({grade,lead}) => grade.reviewDue && !lead.crmV2.contactRestricted;
      counts = bucketCounts(cards);
      counts.GRADE_UPDATE = cards.filter(needsGradeReview).length;
      matches = bucket ? cards.filter(row => bucket === 'GRADE_UPDATE' ? needsGradeReview(row) : row.actionBucket.bucket === bucket) : cards;
    }
    if (filtered && (!bucket || sort)) {
      const window = planPage(matches, saved?.last, limit, sort);
      if (window.stale) throw badCursor();
      page = window.rows;
      last = window.last;
    } else {
      const ordered = matches.filter(row => !saved || compareKeys(row.key, saved.last) > 0)
        .sort((a, b) => compareKeys(a.key, b.key));
      page = ordered.slice(0, limit);
      last = ordered.length > limit ? page.at(-1).key : null;
    }
    page=page.map(listCard);
    // 跨人查看计划要留痕；普通列表只是名单，打开详情时再记。
    if (filtered && !mine) for (const { customer, access } of page) recordView(storage, identity, customer.id, access, 'detail', 'followups', time);
    const dispositionCounts = dispositions ? { waived, pendingUnuploaded: uploadCounts.unuploaded - waived } : undefined;
    return { asOf, counts, planCounts: filtered?.planCounts, uploadCounts, dispositionCounts, items: page.map(row => filterFinancial(row.customer,row.access)), query, last };
  }

  function detail(id, identity, externalId, corpId) {
    identity.actor.assertCurrent();
    const row = storage.getCustomer(id);
    const lead = row?.body;
    const access = customerAccess.snapshot(identity).access(lead);
    if (!access ||
        (externalId !== undefined && (lead.wecom.externalId !== externalId || lead.wecom.corpId !== corpId))) throw missing();
    recordView(storage, identity, id, access, 'detail', '', now());
    return reply(200, filterFinancial(detailBody(row, access, identity),access));
  }

  function detailBody(row, result, identity) {
    const flags = customerFlags(result);
    const lead = forDisplay(row.body, now());
    const customer = card(lead);
    const capabilities = { quickNoteAction: 1 };
    if (identity && dispositionEnabled(sourceEnv, identity.actor.realActorId)) {
      Object.assign(customer, storage.read(db => dispositionDetail(db, identity.actor.tenantId, row.body, result.writable, ratingFor)));
      if (!mayReadPlans(identity.actor, row.body, result)) capabilities.followups = false;
    }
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
    const transfer = lead.wecom?.transferReview ? 'review' : lead.wecom?.pendingInheritance ? 'waiting' :
      lead.events?.some(e => e.type === 'wecom-inherited') ? 'inherited' : lead.events?.some(e=>e.type==='handoff') ? 'assigned' : null;
    const archive = archiveState?.(lead.id,lead.owner?.id);
    const progress = archive?.progress;
    const verifiedUrl = progress?.state==='synced' && typeof progress.url==='string' &&
      /^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]+$/i.test(progress.url);
    return { version: row.version, ...flags, capabilities, portraitSummary,
      customer: { ...customer, version: row.version, ...flags, source: lead.source ?? '', enteredAt: lead.enteredAt ?? null,
        ...(transfer && { transfer }), ...(archive && (archive.status !== 'unbound' || progress) && { archive:{status:archive.status,checks:archive.checks,
          ...(progress && {progress:progress.state, at:progress.verifiedAt || progress.at}),
          ...(verifiedUrl && {url:progress.url})} }),
        wecom: { corpId: lead.wecom.corpId, externalId: lead.wecom.externalId ?? null }, events: events.slice(0, 20) },
      evidenceCoverage: customer.actionBucket.evidenceCoverage };
  }

  function write(id, identity, body, mutation) {
    const suggestion = mutation === '/crm/suggestion';
    const { actor, person } = identity;
    const authorize = lead => authorizeWrite(lead, identity);
    const result = storage.transaction(() => {
      const row = storage.getCustomer(id);
      // 存储层先判版本，必须先验权才能向调用方暴露当前版本。
      authorize(row?.body);
      if (!Number.isSafeInteger(body.version) || body.version < 0) throw invalid();
      function checkSchedule(title, day) {
        const plans = storage.read(db => planInputs(db, actor.tenantId, [row.body], null, ratingFor).get(id));
        const projection = projectPlans(plans, now());
        const decision = projection.permission({title, day, actionType:'outreach'});
        if (decision.code) throw new RequestError(409, decision.message, {code:decision.code});
        if (projection.restriction === 'stop' || projection.restriction === 'wait')
          throw new RequestError(409,'请先核实客户联系许可',{code:'CONTACT_RESTRICTED'});
      }
      if (mutation === '/quick-note') return recordQuickNote({ sourceEnv, enqueuePrivateReview, storage, reconcileAutoStage, queueDossier:queueMaterial ?? queueDossier, id, identity, body, now: now(), version: row.version, checkSchedule,
        detail: updated => detailBody(updated, customerAccess.snapshot(identity).access(updated.body), identity) });
      if (suggestion && body.decision === 'accept' && body.signature && !row.body.crmV2?.aiPendingSuggestion &&
          row.body.crmV2?.audit?.some(entry => entry.source === 'command' && entry.decision === 'accept' &&
            entry.signature === body.signature && entry.dealId && (!body.dealId || entry.dealId === body.dealId))) return row;
      if (body.version !== row.version) return { conflict: row.version };
      const input = { id, expectedVersion: row.version, actor: { id: actor.realActorId, name: person.name }, authorize };
      if (mutation === '/crm/confirm-grade') command.confirmGrade(input);
      else if (suggestion) {
        const { decision, signature, wakeAt } = body;
        command.resolveSuggestion({ ...input, decision, signature, wakeAt });
      } else {
        const direct = Object.hasOwn(body,'stageMode') || Object.hasOwn(body,'gradeMode') || Object.hasOwn(body,'stage');
        if (direct && Object.hasOwn(body,'patch')) throw invalid();
        const { version, ...fields } = body;
        const { patch, tagGroups } = crmTagPatch(direct ? {patch:fields} : body, readProfile, row.body.crmV2?.tags ?? []);
        if (typeof patch.dealId === 'string' && !patch.dealId.trim()) patch.dealId = null;
        const { gradeEvidence, ...changes } = patch;
        // The older CRM editor can also schedule outreach. Check it after ownership
        // and version verification, before any update to the lead or its audit trail.
        if (changes.nextStep || changes.nextFollowAt) {
          checkSchedule(changes.nextStep ?? row.body.crmV2.nextStep, changes.nextFollowAt ?? row.body.crmV2.nextFollowAt);
        }
        const evidence = storage.read(db => gradeAnchor(db, {
          tenantId: actor.tenantId, corpId: row.body.wecom.corpId, customerId: id,
        }, changes.sabcGrade, gradeEvidence));
        command.apply({ ...input, patch: changes, tagGroups, gradeEvidence: evidence });
        if (changes.gradeMode === 'auto' && row.body.crmV2.gradeSource === 'manual') {
          const lead = storage.getCustomer(id).body;
          regrade?.(lead, true);
          reconcileAutoStage?.(id, { triggerGrade:false, inspect:true });
          storage.afterCommit(() => reconcileAutoStage?.(id));
        }
      }
      return storage.getCustomer(id);
    });
    if (result.conflict !== undefined) return versionConflict(result.conflict);
    if (mutation === '/quick-note') return reply(200, result);
    return reply(200, { version: result.version, customer: card(result.body) });
  }

  const authenticate = request => {
    const url = new URL(request.url);
    const boardList = request.method === 'GET' && url.pathname === root && url.searchParams.has('focus');
    const verify = () => mobileAuth(request, { customer: !boardList });
    return { ...(request.method === 'DELETE' ? deleteAccess(verify) : verify()), customerAccess };
  };
  const handle = mobileTenantRoute(authenticate, async (request, identity, { pathname, searchParams }) => {
    if (pathname !== root && !pathname.startsWith(root + '/')) throw missing();
    const suffix = pathname.slice(root.length);
    if (!suffix && request.method === 'POST') return manual.create(request, identity, searchParams);
    if (pathname === COHORT_REVIEW_PATH) {
      if (request.method !== 'GET') throw wrongMethod();
      parameters(searchParams, []);
      if (request.body || Number(request.headers.get('content-length')) > 0 || request.headers.has('transfer-encoding')) throw invalid();
      if (!cohortReview) throw missing();
      return reply(200, withReadProjectionSync(() => cohortReview(identity, request)));
    }
    const disposition = /^\/([A-Za-z0-9_.-]{1,128})\/disposition$/.exec(suffix);
    if (disposition) {
      if (!dispositionEnabled(sourceEnv, identity.actor.realActorId)) throw missing();
      if (request.method !== 'POST') throw wrongMethod();
      parameters(searchParams, []);
      const id = disposition[1];
      authorizeWrite(storage.getCustomer(id)?.body, identity, '/disposition');
      return reply(200, setDisposition({ storage, sourceEnv, identity, id, body: await jsonBody(request), ratingFor, now }));
    }
    const transcriptPath = /^\/([A-Za-z0-9_.-]{1,128})\/followups\/transcript$/.exec(suffix);
    if (transcriptPath) return transcript(request,identity,searchParams,transcriptPath[1]);
    // A 侧独立跟单接口。沿用宿主鉴权和前缀路由，保留 B 侧 CRM 原处理器。
    const planRoute = /^\/(?:([A-Za-z0-9_.-]{1,128})\/)?followups(?:\/(recognize|profile|availability))?$/.exec(suffix);
    if (planRoute && (planRoute[1] || !planRoute[2])) return followups(request, identity, searchParams, planRoute[1], planRoute[2]);
    const route = /^\/([A-Za-z0-9_.-]{1,128})(\/crm(?:\/(?:suggestion|confirm-grade|regrade))?|\/handoffs|\/deals(?:\/revoke)?|\/quick-note|\/profile(?:\/review)?|\/portrait|\/recording-media|\/screenshot-media|\/recordings)?$/.exec(suffix);
    if (suffix && !route) throw missing();
    const mutation = route?.[2];
    if (route && !mutation && request.method === 'DELETE') return manual.remove(request, identity, searchParams, route[1]);
    if (mutation === '/profile' || mutation === '/profile/review') {
      const query=parameters(searchParams, mutation==='/profile'?['evidenceId','offset','version']:[]);
      return profile(request,identity,route[1],mutation.endsWith('/review'),query);
    }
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
        customerId: route[1], authorize: lead => authorizeWrite(lead, identity),
      });
    }
    if (mutation && request.method === 'POST') {
      authorizeWrite(storage.getCustomer(route[1])?.body, identity);
    }
    if (mutation === '/deals' || mutation === '/deals/revoke') {
      parameters(searchParams, []);
      return registerDeal(request, route[1], identity, mutation === '/deals/revoke');
    }
    if (mutation === '/handoffs') {
      parameters(searchParams, []);
      return handoffs(request, route[1], identity);
    }
    if (request.method !== (mutation ? 'POST' : 'GET')) throw wrongMethod();
    if (!suffix) return withReadProjectionSync(() => {
      const list = () => listPage(searchParams, identity);
      const crossView = searchParams.has('planBucket') && searchParams.get('scope') !== 'mine';
      const { asOf, counts, planCounts, uploadCounts, dispositionCounts, items, query, last } = crossView ? storage.transaction(list) : readSnapshot(storage, list);
      return reply(200, { asOf, counts, planCounts, uploadCounts, ...(dispositionCounts && { dispositionCounts }), items, nextCursor: last ? cursors.encode(asOf, query, last) : null });
    });
    if (suffix === '/by-external') {
      const { corpId, externalId } = parameters(searchParams, ['corpId', 'externalId']);
      if (!validWeComId(corpId) || !validWeComId(externalId)) throw invalid();
      return viewSnapshot(storage, () => detail(weComCustomerId(corpId, externalId), identity, externalId, corpId));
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
    return viewSnapshot(storage, () => detail(route[1], identity));
  }, missing);
  return async request => {
    const response = await handle(request);
    if (new URL(request.url).pathname === COHORT_REVIEW_PATH)
      response.headers.set('Cache-Control','private, no-store');
    return response;
  };
}
