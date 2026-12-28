import { crmBusinessDate, dateInTimezone } from '../../business-clock.mjs';
import { dailyWindow } from '../../daily-metrics.mjs';
import { lastCompletedDate } from '../../platform/sales-cohort.mjs';
import { followupPool } from '../../followup-pool.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { contactType } from '../../customer-fact-materials.mjs';
import { contactPolicy } from '../../customer-ai-context.mjs';
import { sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { hasGradeEvidence } from '../mobile-api/grade-evidence.mjs';
import { planInputs } from '../mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../mobile-api/followup-plan-logic.mjs';
import { missing, tenantForbidden } from '../mobile-api/shared.mjs';
import { overnightCardEnabled, privateReviewEnabled, privateReviewDraftsEnabled } from '../merge/auto-filing-policy.mjs';
import { futureOpenPlans } from './access.mjs';

const iso = ms => new Date(ms).toISOString();
const missed = new Set(['未接通','对方未接听','对方已取消','已取消','未接听','无应答']);

// Keep only the latest material timestamp and a count. Today's uploads veto the whole household.
// Scope every join by the current owner and the material's company before projecting customer details.
function recentUploads(db, tenant, owner, {start,end}, at) {
  const rows = new Map(), updated = new Set();
  function add(id, uploaded, occurred, estimated = false) {
    const time = typeof uploaded === 'number' ? uploaded : Date.parse(uploaded);
    if (!(time >= start && time <= at) || updated.has(id)) return;
    if (time >= end) {
      updated.add(id);
      rows.delete(id);
      return;
    }
    const actual = estimated ? NaN : typeof occurred === 'number' ? occurred : Date.parse(occurred);
    const row = rows.get(id) ?? { materialCount:0 };
    row.materialCount++;
    const uploadedAt = iso(time);
    const actualOccurredAt = Number.isFinite(actual) ? iso(actual) : null;
    if (!row.uploadedAt || uploadedAt > row.uploadedAt ||
        (uploadedAt === row.uploadedAt && (actualOccurredAt ?? '') > (row.actualOccurredAt ?? ''))) {
      Object.assign(row,{ uploadedAt,actualOccurredAt,historicalBackfill:actual < start });
    }
    rows.set(id,row);
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
  if (tables.has('confirmed_screenshot_batches') && tables.has('evidence_messages')) {
    // The originating batch is required: replaying shared evidence creates no new upload.
    const shots = db.prepare(`WITH active AS (
      SELECT c.id,coalesce(min(round(unixepoch(e.observed_at,'subsec')*1000)) OVER batch,b.committed_at) uploaded,
        round(unixepoch(e.occurred_at,'subsec')*1000) occurred, e.time_estimated estimated,
        row_number() OVER (batch ORDER BY julianday(e.occurred_at) DESC,e.id) latest
      FROM customers c JOIN confirmed_screenshot_batches b ON b.customer_id=c.id AND b.corp_id=c.body->>'$.wecom.corpId'
      JOIN json_each(b.evidence_ids_json) j JOIN evidence_messages e ON e.id=j.value AND e.batch_id=b.batch_id
        AND e.customer_id=c.id AND e.corp_id=b.corp_id AND e.tenant_key=b.tenant_id
      WHERE c.owner_id=? AND b.tenant_id=? AND b.revoked_at IS NULL AND b.committed_at BETWEEN ? AND ?
        AND e.revoked_at IS NULL AND e.source='screenshot_vlm' AND e.direction IN ('incoming','outgoing')
        AND trim(e.content) NOT IN ('','未接通','对方未接听','对方已取消','已取消','未接听','无应答')
      WINDOW batch AS (PARTITION BY c.id,b.batch_id)) SELECT * FROM active WHERE latest=1 AND uploaded BETWEEN ? AND ?`);
    for (const r of shots.iterate(owner,tenant,start,at,start,at)) add(r.id,r.uploaded,r.occurred,r.estimated !== 0);
  }
  if (tables.has('phone_recordings')) {
    const calls = db.prepare(`SELECT c.id,p.body->>'$.uploadedAt' uploaded,
        coalesce(p.body->>'$.occurredAt',p.occurred_at) occurred
      FROM customers c JOIN phone_recordings p ON p.customer_id=c.id
      WHERE c.owner_id=? AND p.tenant=? AND p.body->>'$.revokedAt' IS NULL AND p.body->>'$.state'='ready'
        AND p.body->>'$.id'=p.recording_id AND p.body->>'$.customerId'=c.id
        AND coalesce(p.body->>'$.corpId',c.body->>'$.wecom.corpId')=c.body->>'$.wecom.corpId'
        AND coalesce(p.body->>'$.tenant',p.tenant)=p.tenant
        AND round(unixepoch(p.body->>'$.uploadedAt','subsec')*1000) BETWEEN ? AND ?
        AND (EXISTS(SELECT 1 FROM json_each(p.body,'$.transcript.segments') s
          WHERE trim(s.value->>'$.text')<>'' AND NOT coalesce(s.value->>'$.excluded',0))
          OR (json_type(p.body,'$.transcript.segments') IS NULL AND trim(p.body->>'$.transcript.text')<>''))`);
    for (const r of calls.iterate(owner,tenant,start,at)) add(r.id,r.uploaded,r.occurred);
  }
  if (tables.has('transcript_materials') && tables.has('speaker_reviews')) {
    const docs = db.prepare(`SELECT c.id,m.occurred_at occurred,
        coalesce(min(round(unixepoch(r.at,'subsec')*1000)),round(unixepoch(m.created_at,'subsec')*1000)) uploaded
      FROM customers c JOIN transcript_materials m ON m.customer=c.id AND m.corp=c.body->>'$.wecom.corpId'
      JOIN speaker_reviews r ON r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer AND r.id=m.id
      WHERE c.owner_id=? AND m.tenant=? GROUP BY c.id,m.id HAVING uploaded BETWEEN ? AND ?`);
    for (const r of docs.iterate(owner,tenant,start,at)) add(r.id,r.uploaded,r.occurred);
  }
  const pasted = db.prepare(`SELECT c.id,e.value FROM customers c JOIN json_each(c.body,'$.events') e
    WHERE c.owner_id=? AND e.value->>'$.type'='follow' AND e.value->>'$.source'='paste'
      AND round(unixepoch(coalesce(nullif(e.value->>'$.recordedAt',''),e.value->>'$.at'),'subsec')*1000) BETWEEN ? AND ?`);
  for (const {id,value} of pasted.iterate(owner,start,at)) {
    const e = JSON.parse(value);
    if (!e.revokedAt && !e.revoked && !e.quickTags?.includes('未接通') && !missed.has(e.text?.trim()))
      add(id,e.recordedAt || e.at,e.occurredAt || e.at,e.timeEstimated);
  }
  return rows;
}

function channels(lead, rating, view, input, at, today) {
  const manual = view?.fields?.contact?.manual ? view.fields.contact.value : '';
  const policy = contactPolicy(lead.contactRestriction,{value:manual,correction:view?.contactCorrection});
  if (isContactRestricted(lead,rating) || lead.grade === 'D' || rating?.legacy?.grade === 'D' ||
      policy.stopped || contactType(lead.contactRestriction) === 'stop' || contactType(manual) === 'stop' ||
      view?.controls?.permission?.kind === 'stop' || crmBusinessDate(lead.crmV2.nextFollowAt) > today ||
      [rating?.active,...(rating?.items ?? [])].some(item => item?.restriction?.allowance?.day > today)) return;
  // The projection's permission delegates to planPermission, including refusals found in the original messages.
  const {items,restriction,permission} = projectPlans({...input,rating},at,today);
  if (['stop','closed','wait'].includes(restriction) || futureOpenPlans(items,at,today).length) return;
  const text = !permission({kind:'message',channel:'wecom_text',day:today}).code;
  const phone = !policy.calls && contactType(manual) !== 'textOnly' &&
    contactType(lead.contactRestriction) !== 'textOnly' && view?.controls?.channel?.kind !== 'textOnly' &&
    !permission({kind:'call',channel:'phone',day:today}).code;
  if (text || phone) return {text,phone};
}

function priority(db,tenant,lead,rating,view,at) {
  const effective = sabcGradeView(lead.crmV2,at);
  const grades = new Set([effective.nonTarget ? 'C' : effective.grade]);
  for (const item of [rating?.active,...(rating?.items ?? [])]) {
    if (!item?.effective || item.effective.cleared || item.permittedOutreach === false ||
        (item.restriction?.status && item.restriction.status !== 'open')) continue;
    grades.add(item.effective.grade);
  }
  const grade = ['S','A','B','C'].find(level => grades.has(level)) ?? 'pending';
  if (grade === 'S' || grade === 'A') return {grade,weight:grade==='S'?300:200,reason:grade+' 级重点客户'};
  const objection = ['blocker','concerns'].some(key => {
    const field = view?.fields?.[key] ?? view?.[key];
    const value = typeof field === 'string' ? field : field?.value;
    return typeof value === 'string' && value.trim() && !['unknown','cleared','candidate','inactive'].includes(field.state);
  }) || [...(lead.crmV2.tags ?? []),...(lead.tags ?? [])].some(tag => ['嫌贵','需商量'].includes(tag?.value ?? tag)) &&
    hasGradeEvidence(db,{tenantId:tenant,corpId:lead.wecom.corpId,customerId:lead.id});
  if (objection) return {grade,weight:150,reason:'存在待解异议'};
  return {grade,weight:grade==='B'?100:50,reason:grade==='B'?'B 级客户':'昨日已上传材料'};
}

function reuse(db,row,identity,allowed,{access,valid},env) {
  if (!row) return null;
  const owner = identity.person.id;
  try {
    const current = access.scope(db,row.customer_id,owner,identity,identity.session.bindingId);
    // The shared validator checks the same proof, versions and source freshness as the detail view.
    if (current.hasFuturePlan || !valid(db,row,current)) return null;
  } catch (error) {
    if ([403,404,409].includes(error.status)) return null;
    throw error;
  }
  const payload = JSON.parse(row.payload_json);
  if (payload?.status !== 'ready' || !payload.summary || !payload.nextFocus) return null;
  const {summary,nextFocus,materialAsOf,disclaimer} = payload;
  const safe = text => typeof text === 'string' && (allowed.phone || !/电话|致电|通话|语音|回拨|拨打|电联|打给|打过去/.test(text.normalize('NFKC').replace(/\s/g,'')));
  if (!safe(summary) || !safe(nextFocus)) return null;
  const drafts = [];
  if (allowed.text && privateReviewDraftsEnabled(env,owner) && payload.draftsEnabled === true && Array.isArray(payload.drafts)) {
    for (const draft of payload.drafts.slice(0,2)) {
      if (!draft) continue;
      const {id,text,priceVerification} = draft;
      if (!text || !safe(text)) continue;
      const copyAllowed = draft.copyAllowed === true && !draft.priceUnverified &&
        !priceVerification?.priceUnverified && !text.includes('［待核价］');
      drafts.push({id,text,priceVerification,copyAllowed});
    }
  }
  return {summary,nextFocus,drafts,materialAsOf,disclaimer};
}

function collect(db,identity,{storage,sourceEnv,ratingFor,dossierFor,customerAccess},services,at,profile) {
  const {person:{id:owner},actor:{tenantId:tenant}} = identity;
  const businessDate = lastCompletedDate(at,profile);
  const window = dailyWindow(businessDate,profile);
  const today = dateInTimezone(at);
  const uploads = recentUploads(db,tenant,owner,window,at);
  const {access} = customerAccess.snapshot(identity);
  const inPool = followupPool(storage);
  const leads = [];
  for (const id of uploads.keys()) {
    const lead = storage.getCustomer(id)?.body;
    if (lead?.owner?.id !== owner || !access(lead)?.canEdit || !inPool(lead) || lead.wecom.removed ||
        lead.queueOverride === 'closed' || lead.stage === '已结束' || lead.crmV2.terminalType ||
        ['won','lost'].includes(lead.crmV2.stage)) continue;
    leads.push(lead);
  }
  const inputs = planInputs(db,tenant,leads);
  const ready = privateReviewEnabled(sourceEnv,owner) && db.prepare(`SELECT * FROM sales_private_reviews
    WHERE tenant_key=? AND corp_id=? AND customer_id=? AND owner_person_id=? AND status='ready'
      AND trigger_at>=? AND trigger_at<? AND updated_at<=? ORDER BY updated_at DESC,rowid DESC LIMIT 1`);
  const items = [];
  for (const lead of leads) {
    const view = dossierFor?.(lead);
    const rating = ratingFor?.(lead);
    const allowed = channels(lead,rating,view,inputs.get(lead.id),at,today);
    if (!allowed) continue;
    const row = ready && ready.get(tenant,lead.wecom.corpId,lead.id,owner,window.start,window.end,at);
    const review = reuse(db,row,identity,allowed,services,sourceEnv);
    items.push({customerId:lead.id,customerName:lead.name || lead.id,...priority(db,tenant,lead,rating,view,at),
      ...uploads.get(lead.id),review,drafts:review?.drafts ?? []});
  }
  items.sort((a,b) => b.weight-a.weight || Number(Boolean(b.review))-Number(Boolean(a.review)) ||
    Date.parse(b.uploadedAt)-Date.parse(a.uploadedAt) || (a.customerId < b.customerId ? -1 : 1));
  const top = items.slice(0,3).map(({weight,...item}) => item);
  const time = iso(at+8*3600000).slice(11,16);
  return {schemaVersion:1,businessDate,windowLabel:window.label,asOf:iso(at),
    disclaimer:'基于截至 '+time+' 已上传材料生成，发送前请核对企微最新聊天',
    counts:{total:top.length,withReview:top.filter(item=>item.review).length},items:top};
}

export function readOvernight(request,options,services) {
  const {sourceEnv,readProfile,now=Date.now} = options;
  function check(previous) {
    const identity = services.access.desktopIdentity(request);
    const owner = identity.person.id;
    const expected = request.headers.get('x-sales-employee-id');
    if (expected !== null && expected !== owner || previous && (owner !== previous.person.id ||
        identity.actor.tenantId !== previous.actor.tenantId || identity.session.pcSessionKey !== previous.session.pcSessionKey))
      throw tenantForbidden();
    if (!overnightCardEnabled(sourceEnv,owner)) throw missing();
    return identity;
  }
  // Authenticate inside the read transaction, then re-read live credentials outside it.
  function read() {
    let identity;
    const result = services.snapshot(db => {
      identity = check();
      return collect(db,identity,options,services,now(),readProfile());
    });
    check(identity);
    return result;
  }
  const result = read();
  // A request that straddled the cutoff must not deliver the previous batch.
  return result.businessDate === lastCompletedDate(now(),readProfile()) ? result : read();
}
