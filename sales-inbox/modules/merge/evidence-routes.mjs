import { materialRows, speakerReview } from './speaker-store.mjs';
import { callPositions, editCallPosition } from './call-positions.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { customerFlags } from '../mobile-api/customer-access.mjs';
import { recordView, viewSnapshot } from '../mobile-api/view-audit.mjs';
import { parseMultipartImages } from '../evidence-guard/screenshots.mjs';
import { assertSalesTenant, fields, invalid, jsonBody, missing, parameters, wrongMethod } from '../mobile-api/shared.mjs';
import { DEFAULT_LIMITS, MATERIAL_FOCUS_PATH, OVERNIGHT_CARD_PATH, PRIVATE_REVIEW_PATH, MOBILE_API_PREFIX, REDLINE_CATEGORIES, REDLINE_LEVELS } from '../shared/contracts.mjs';
import { collectMaterialFocus, pendingCallSlots } from './material-focus.mjs';
import { evidenceActor } from './evidence-services.mjs';

function operation(path, method, contentType, bodyLimit) {
  const full = path.startsWith('/') ? path : MOBILE_API_PREFIX + '/' + path;
  return { path: full, kind: 'exact', transport: 'web', access: 'team', methods: [method],
    matcher: new RegExp('^' + full.replace(':id', '([A-Za-z0-9_.-]{1,128})') + '$'),
    ...(contentType && { contentType, bodyLimit }) };
}
const evidence = operation('customers/:id/evidence', 'GET');
const speakers = operation('customers/:id/speaker-review','POST','application/json',DEFAULT_LIMITS.speakerReviewMaxBytes);
const changeCall = operation('customers/:id/call-positions', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
const pendingCalls = operation('pending-calls', 'GET');
const overnightCard = operation(OVERNIGHT_CARD_PATH, 'GET');
const privateReview = operation(PRIVATE_REVIEW_PATH, 'GET');
const materialFocus = operation(MATERIAL_FOCUS_PATH, 'GET');
const upload = operation('customers/:id/screenshots', 'POST', 'multipart/form-data', DEFAULT_LIMITS.screenshotRequestMaxBytes);
const pendingShots = operation('customers/:id/screenshots/pending', 'GET');
const shotJobs = operation('screenshot-jobs', 'GET');
const confirm = operation('customers/:id/screenshots/confirm', 'POST', 'application/json', DEFAULT_LIMITS.screenshotConfirmMaxBytes);
const discard = operation('customers/:id/screenshots/discard', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
const alerts = operation('redline/alerts', 'GET');
const resolve = operation('redline/alerts/:id/resolve', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
export const evidenceRouteSpecs = [evidence, speakers, changeCall, pendingCalls, materialFocus, overnightCard, privateReview, upload, pendingShots, shotJobs, confirm, discard, alerts, resolve];

function pageLimit(value) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw invalid();
  return Number(value);
}

export function createEvidenceRoutes({ privateReviews, mobile, analyzeSpeakers, recordings:audio, storage, mobileAuth, tenantKey, customerAccess, recordingLinks, screenshotLinks, ratingFor, now,
  sourceEnv, matchesDesktopLogin }) {
  async function handle(spec, request) {
    const url = new URL(request.url);
    const match = spec.matcher.exec(url.pathname);
    if (!match) throw missing();
    if (!spec.methods.includes(request.method)) throw wrongMethod();
    if (spec === privateReview || spec === overnightCard) {
      parameters(url.searchParams, []);
      if (request.body || Number(request.headers.get('content-length')) > 0 || request.headers.has('transfer-encoding'))
        throw invalid();
      if (spec === overnightCard) return privateReviews.readOvernightCard(request);
      return privateReviews.readPrivateReview(request,match[1]);
    }
    const review = spec === alerts || spec === resolve;
    const identity = { ...mobileAuth(request, { customer: !review && spec !== materialFocus }), customerAccess };
    if (spec === materialFocus) {
      parameters(url.searchParams, []);
      return collectMaterialFocus({ mobile, storage, identity, sourceEnv, ratingFor, now,
        matchesLogin: () => matchesDesktopLogin(request.headers.get('cookie'), identity.session) });
    }
    const actor = evidenceActor(identity);
    const tenant = tenantKey();
    const { db, redline, screenshots, jobs, evidence: store } = mobile.services();
    if (review) {
      if (spec === alerts) {
        const { status, limit, level, category, ownerId, customerId, cursor, paged } = parameters(url.searchParams,
          ['status', 'limit', 'level', 'category', 'ownerId', 'customerId', 'cursor', 'paged']);
        if (status !== undefined && !['open', 'confirmed', 'dismissed', 'remediated'].includes(status)) throw invalid();
        if (level !== undefined && !REDLINE_LEVELS.includes(level)) throw invalid();
        if (category !== undefined && !Object.hasOwn(REDLINE_CATEGORIES, category)) throw invalid();
        return mobile.snapshot(() => {
          const { access } = customerAccess.snapshot(identity);
          const readableCorps = new Map();
          function canReadCustomer(id, corpId) {
            if (!readableCorps.has(id)) {
              const lead = storage.getCustomer(id)?.body;
              readableCorps.set(id, access(lead) ? lead.wecom.corpId : null);
            }
            return readableCorps.get(id) === corpId;
          }
          return redline.listAlerts({ actor, tenantKey: tenantKey(), status, limit: pageLimit(limit),
            level, category, ownerId, customerId, cursor, paged: paged === '1', canReadCustomer });
        });
      }
      parameters(url.searchParams, []);
      const authorizeAlert = () => {
        const alert = db.prepare('SELECT customer_id,corp_id FROM redline_alerts WHERE tenant_key=? AND id=?').get(tenant, match[1]);
        const lead = alert && storage.getCustomer(alert.customer_id)?.body;
        if (!lead || lead.wecom?.corpId !== alert.corp_id || !customerAccess.snapshot(identity).access(lead)) throw missing();
      };
      authorizeAlert();
      const body = await jsonBody(request);
      fields(body, ['expectedVersion', 'expectedEvidenceVersion', 'action', 'note']);
      if (![body.expectedVersion, body.expectedEvidenceVersion].every(n => Number.isSafeInteger(n) && n > 0) ||
          (body.note !== undefined && typeof body.note !== 'string')) throw invalid();
      return storage.transaction(() => {
        authorizeAlert();
        return redline.resolveAlert({ ...body, actor, tenantKey: tenantKey(), alertId: match[1] });
      });
    }
    const customerId = match[1];
    if (spec === pendingCalls) {
      parameters(url.searchParams, []);
      return mobile.snapshot(() => {
        actor.assertCurrent();
        assertSalesTenant(identity);
        const { access } = customerAccess.snapshot(identity);
        const items = [];
        for (const { lead, slot } of pendingCallSlots(db, storage, tenant, actor.realActorId, access))
          items.push({ customerId:lead.id, name:lead.name, ...slot });
        return { items:items.sort((a,b) => b.at.localeCompare(a.at)) };
      });
    }
    if (spec === evidence) {
      const { cursor, limit } = parameters(url.searchParams, ['cursor', 'limit']);
      // 同一读快照内检查当前负责人和证据，避免客户转交时越权。
      return viewSnapshot(storage, () => {
        actor.assertCurrent();
        const lead = storage.getCustomer(customerId)?.body;
        const access = customerAccess.snapshot(identity).access(lead);
        if (tenant !== tenantKey() || !access) throw missing();
        const page = store.listForCustomer({ tenantId: tenant, corpId: lead.wecom.corpId, customerId, cursor, limit: pageLimit(limit) });
        screenshotLinks.attach([...page.messages, page.latestActive], lead, identity);
        if (access.readOnly) {
          // Screenshot mediaRef is an internal storage reference, not a downloadable URL.
          for (const message of [...page.messages, page.latestActive]) if (message) message.mediaRef = null;
        }
        const recordings = recordingLinks.list(lead, identity);
        const docs=materialRows(db,{tenantId:tenant,corpId:lead.wecom.corpId,customerId},true);
        for (const {recordingId,kind,occurredAt,state,transcriptVersion,phoneTranscript} of docs)
          recordings.push({recordingId,kind,occurredAt,state,transcriptVersion,phoneTranscript});
        if (recordings.length) page.recordings = recordings;
        const positions = callPositions(db, { tenantId:tenant, corpId:lead.wecom.corpId, customerId }, recordings);
        if (positions.length) page.positions = positions;
        Object.assign(page, customerFlags(access));
        recordView(storage, identity, customerId, access, 'evidence', '', now());
        return page;
      });
    }
    const { async: asyncMode, batchId } = parameters(url.searchParams,
      spec === upload ? ['async'] : spec === pendingShots ? ['batchId'] : []);
    if (asyncMode !== undefined && asyncMode !== '1') throw invalid();
    if (batchId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(batchId)) throw invalid();
    if (spec === shotJobs || spec === pendingShots) {
      return mobile.snapshot(() => {
        actor.assertCurrent();
        assertSalesTenant(identity);
        const corpId = customerId && storage.getCustomer(customerId)?.body?.wecom?.corpId;
        if (spec === pendingShots) mobile.assertCanWrite(db, actor, { tenantId: tenant, corpId, customerId });
        if (!actor.bindingId || actor.sessionKind !== 'sales_wecom') {
          throw new RequestError(403, '请使用已绑定企微的销售会话', { code: 'MOBILE_SCOPE_FORBIDDEN' });
        }
        return jobs.list(identity, customerId, screenshotLinks?.pendingUrls, { batchId, corpId });
      });
    }
    const scope = { tenantId: tenant, corpId: storage.getCustomer(customerId)?.body?.wecom?.corpId, customerId };
    mobile.assertCanWrite(db, actor, scope);
    if (spec === speakers) {
      const input=await jsonBody(request,spec.bodyLimit);
      fields(input,['action','recordingId','markdown','version','token','choices','indices','occurredAt','position']);
      if(!['preview','confirm'].includes(input.action))throw invalid();
      if(input.position) fields(input.position,['id','version','anchor','side','channel']);
      return speakerReview({sourceEnv,db,scope,input,actor:actor.realActorId,storage,now,
        enqueuePrivateReview:privateReviews?.enqueuePrivateReview,bindingId:actor.bindingId,
        authorize(){
          assertSalesTenant(identity);
          return mobile.assertCanWrite(db,actor,scope);
        },
        analyze:(source,lead,contacts)=>analyzeSpeakers(actor,source,lead,contacts,request.signal),
        commitAudio:audio?.commitSpeakers,queue:mobile.queueDossier,
        link:(position,recordingId)=>editCallPosition(db,scope,{...position,action:'link',recordingId},actor.realActorId,now())});
    }
    if (spec === changeCall) {
      const input = await jsonBody(request, spec.bodyLimit);
      fields(input, ['action','id','version','anchor','side','channel','recordingId','note']);
      return storage.transaction(() => {
        assertSalesTenant(identity);
        mobile.assertCanWrite(db, actor, scope);
        const result = editCallPosition(db, scope, input, actor.realActorId, now());
        mobile.queueDossier(customerId,db);
        return result;
      });
    }
    // Screenshots use the customer's corporate account; bindingId still identifies the actual uploader.
    actor.corpId = scope.corpId;
    if (spec === confirm || spec === discard) {
      const body = await jsonBody(request, spec.bodyLimit);
      fields(body, spec === confirm ? ['pendingBatchId', 'messages', 'confirmationSchema', 'painPoint', 'includeAnchors', 'highRiskConfirmed', 'riskVersion'] : ['pendingBatchId']);
      if (body.includeAnchors !== undefined && typeof body.includeAnchors !== 'boolean') throw invalid();
      if (body.painPoint !== undefined && typeof body.painPoint !== 'boolean') throw invalid();
      mobile.assertCanWrite(db, actor, scope);
      const input = { ...actor, ...body, customerId };
      if (spec === discard) return mobile.screenshot(request, () => jobs.discard(input));
      return mobile.screenshot(request, () => screenshots.confirm({ ...input,
        coachEligible: incoming => incoming > 0 && storage.runOn(db, () => {
          const lead = storage.getCustomer(customerId)?.body;
          const access = customerAccess.snapshot(identity).access(lead);
          return access?.access.actions.coach && !isContactRestricted(lead, ratingFor?.(lead));
        }),
      }));
    }
    const files = await parseMultipartImages(request);
    const background = asyncMode === '1';
    return mobile.screenshot(request, signal => jobs.submit({
      actor, session: identity.session, files, customer: mobile.assertCanWrite(db, actor, scope),
      background, signal,
    }), { background });
  }
  return evidenceRouteSpecs.map(spec => [spec.path, async request => {
    try {
      const result = await handle(spec, request);
      return reply(spec === upload && result.status === 'recognizing' ? 202 : 200, result);
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      if (error.code === 'CURSOR_INVALID') return reply(400, { code: error.code });
      return reply(error.status, { error: error.message, code: error.status === 413 ? 'BODY_TOO_LARGE' : error.code ?? null, ...error.customerFlags });
    }
  }]);
}
