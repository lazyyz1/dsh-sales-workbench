import { RequestError } from '../../core/request-error.mjs';
import { followupPool } from '../../followup-pool.mjs';
import { can } from '../../platform/authorization.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { hasGradeEvidence } from '../mobile-api/grade-evidence.mjs';
import { assertSalesTenant, missing, tenantForbidden } from '../mobile-api/shared.mjs';
import { materialFocusEnabled } from './auto-filing-policy.mjs';
import { callPositions } from './call-positions.mjs';

export function* pendingCallSlots(db, storage, tenant, owner, access) {
  const candidates = db.prepare(`SELECT id FROM customers WHERE owner_id=? AND id IN (
    SELECT customer_id FROM evidence_messages
    WHERE tenant_key=? AND source='screenshot_vlm' AND revoked_at IS NULL AND content LIKE '%通话%'
    UNION SELECT customer FROM call_positions WHERE tenant=?)`).all(owner, tenant, tenant);
  for (const { id } of candidates) {
    const lead = storage.getCustomer(id)?.body;
    if (!lead || lead.owner?.id !== owner || !access(lead)?.canEdit) continue;
    const slots = callPositions(db, { tenantId:tenant, corpId:lead.wecom.corpId, customerId:id });
    // callPositions uses a Map keyed by slot ID within this customer.
    for (const slot of slots) if (['pending','later','failed'].includes(slot.status)) yield { lead, slot };
  }
}

// Read only metadata for the latest revision. Never create a preview, sign media or start analysis.
function speakerCandidates(db, tenant, owner) {
  const audio = db.prepare(`SELECT p.customer_id AS customerId, p.recording_id AS id,
      p.body->>'$.corpId' AS corp, coalesce(p.body->>'$.uploadedAt', p.occurred_at) AS at,
      p.body->>'$.duration' AS duration, json_array_length(v.body,'$.segments') AS segments,
      (SELECT count(DISTINCT nullif(s.value->>'$.speakerId','')) FROM json_each(v.body,'$.segments') s) AS voices
    FROM customers c JOIN phone_recordings p ON p.customer_id=c.id
    JOIN audio_transcript_versions v ON v.recording_id=p.recording_id
      AND v.version=(SELECT max(version) FROM audio_transcript_versions WHERE recording_id=p.recording_id)
    WHERE c.owner_id=? AND p.tenant=? AND p.body->>'$.revokedAt' IS NULL AND p.body->>'$.state'='ready'
      AND v.body->>'$.editor'='system'
      AND NOT EXISTS (SELECT 1 FROM speaker_reviews r WHERE r.tenant=p.tenant AND r.corp=c.body->>'$.wecom.corpId'
        AND r.customer=p.customer_id AND r.id=p.recording_id AND r.version >= v.version)
    ORDER BY julianday(at) DESC,p.recording_id`).all(owner, tenant);
  const documents = db.prepare(`SELECT m.customer AS customerId,m.corp,m.id,m.created_at AS at
    FROM customers c JOIN transcript_materials m ON m.customer=c.id
    JOIN speaker_reviews r ON r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer AND r.id=m.id
      AND r.version=(SELECT max(version) FROM speaker_reviews
        WHERE tenant=m.tenant AND corp=m.corp AND customer=m.customer AND id=m.id)
    WHERE c.owner_id=? AND m.tenant=? AND m.corp=c.body->>'$.wecom.corpId'
      AND NOT EXISTS (SELECT 1 FROM json_each(r.body,'$.lines') l WHERE json_type(l.value,'$.primary')='true')
    ORDER BY m.id`).all(owner, tenant);
  return { audio, documents };
}

function readFocus({ db, jobs }, storage, identity, ratingFor, now) {
  const { person: { id: owner }, actor: { tenantId: tenant }, session } = identity;
  const { access } = identity.customerAccess.snapshot(identity);
  const inPool = followupPool(storage);
  const active = lead => !lead.wecom.removed && lead.queueOverride !== 'closed' && lead.stage !== '已结束' &&
    !['won','lost'].includes(lead.crmV2.stage) && !['won','lost'].includes(lead.crmV2.terminalType) && inPool(lead);
  const items = [];
  const counts = { total:0, screenshots:0, pendingCalls:0, speakerReviews:0, recognizing:0 };
  const customer = lead => ({ customerId:lead.id, customerName:lead.name || lead.id });

  if (session.sessionKind === 'sales_wecom' && session.bindingId) {
    // jobs.list already checks the active bindings, company and current editable owner.
    for (const job of jobs.list(identity).items) {
      if (job.status === 'recognizing') { counts.recognizing++; continue; }
      if (job.status !== 'pending_confirmation') continue;
      const highRisk = job.highRisk === true;
      items.push({ kind:'screenshot', id:job.pendingBatchId, customerId:job.customerId,
        customerName:job.customerName || job.customerId, at:job.uploadedAt, status:job.status,
        sameBinding:job.sameBinding, highRisk, reason:highRisk ? '高风险截图待核对' : '待核对截图' });
      counts.screenshots++;
    }
  }
  for (const { lead, slot } of pendingCallSlots(db, storage, tenant, owner, access)) {
    if (!active(lead)) continue;
    items.push({ kind:'pending_call', id:slot.id, ...customer(lead), at:slot.at, slotStatus:slot.status,
      reason:slot.status === 'failed' ? '录音转写失败待重补' : '通话待补录音' });
    counts.pendingCalls++;
  }

  const households = new Map();
  function eligible(row) {
    if (!households.has(row.customerId)) {
      const lead = storage.getCustomer(row.customerId)?.body;
      let entry;
      if (lead?.owner?.id === owner && access(lead)?.canEdit && active(lead)) {
        const rating = ratingFor?.(lead);
        if (!isContactRestricted(lead, rating)) entry = { lead, rating, seen:new Set() };
      }
      households.set(row.customerId, entry);
    }
    const entry = households.get(row.customerId);
    if (entry && (!row.corp || row.corp === entry.lead.wecom.corpId) && !entry.seen.has(row.id)) return entry;
  }
  function add(entry, row, materialKind, reason) {
    entry.seen.add(row.id);
    items.push({ kind:'speaker_review', id:row.id, ...customer(entry.lead), at:row.at, materialKind, reason });
    counts.speakerReviews++;
  }
  const { audio, documents } = speakerCandidates(db, tenant, owner);
  for (const row of audio) {
    const multi = row.voices > 2;
    if (!multi && !(row.duration >= 60 || row.segments >= 6)) continue;
    const entry = eligible(row);
    if (!entry || entry.audio) continue;
    if (!multi) {
      const { lead, rating } = entry;
      const high = grade => ['S','A','B'].includes(grade);
      entry.blocked ??= !high(sabcGradeView(lead.crmV2, now).grade) && !high(lead.grade) &&
        !high(rating?.legacy?.grade) && !rating?.items?.some(item => high(item.effective?.grade)) &&
        !hasGradeEvidence(db, { tenantId:tenant, corpId:lead.wecom.corpId, customerId:lead.id });
      if (!entry.blocked) continue;
    }
    add(entry, row, 'audio', multi ? '多人录音待核说话人' : '长录音待核说话人（影响定级）');
    entry.audio = true;
  }
  for (const row of documents) {
    const entry = eligible(row);
    if (entry) add(entry, row, 'markdown', 'MD 待确认客户本人发言');
  }
  counts.total = items.length;
  items.sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
  return { schemaVersion:1, asOf:new Date(now).toISOString(), counts, items };
}

export function collectMaterialFocus({ mobile, storage, identity, sourceEnv, ratingFor, now, matchesLogin }) {
  const { actor, session, person } = identity;
  function check() {
    actor.assertCurrent();
    assertSalesTenant(identity, tenantForbidden);
    if (session.origin !== 'pc' || !session.pcSessionKey || actor.boardSummaryOnly ||
        !(session.sessionKind === 'sales_pc' || session.sessionKind === 'sales_wecom' && session.bindingId) ||
        !person?.id || person.id !== actor.realActorId || person.feishu_tenant !== actor.tenantId ||
        !can(actor,'customers:read') || !can(actor,'customers:write') || !matchesLogin())
      throw new RequestError(403, '仅限本人电脑销售会话', { code:'MOBILE_SCOPE_FORBIDDEN' });
    if (!materialFocusEnabled(sourceEnv, person.id)) throw missing();
  }
  check();
  const result = mobile.snapshot(() => readFocus(mobile.services(), storage, identity, ratingFor, now()));
  check();
  return result;
}
