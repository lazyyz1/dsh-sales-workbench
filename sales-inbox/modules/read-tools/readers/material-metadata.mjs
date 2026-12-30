import { followupPool } from '../../../followup-pool.mjs';

// F1 supplies the current active roster. Require agreement between the index,
// the card and the source row, even after a transfer or a rebind.
export const activeCustomerSql = `
  c.owner_id IN (SELECT value FROM json_each($owners))
  AND c.id=c.body->>'$.id' AND c.owner_id=c.body->>'$.owner.id'
  AND coalesce(c.body->>'$.tenantKey',$tenant)=$tenant
  AND NOT coalesce(c.body->>'$.feishuPilot',0)
  AND json_type(c.body,'$.crmV2')='object'
  AND NOT coalesce(c.body->>'$.wecom.removed',0)
  AND coalesce(c.body->>'$.queueOverride','')!='closed'
  AND coalesce(c.body->>'$.stage','')!='已结束'
  AND coalesce(c.body->>'$.crmV2.stage','') NOT IN ('won','lost')
  AND coalesce(c.body->>'$.crmV2.terminalType','') NOT IN ('won','lost')`;

const card = `c.id,c.owner_id AS owner,c.body->>'$.wecom.corpId' AS corp`;
const screenshot = `
  JOIN customers c ON c.id=b.customer_id AND c.owner_id=b.person_id AND c.body->>'$.wecom.corpId'=b.corp_id
  JOIN employee_wecom_accounts a ON a.id=b.binding_id AND CAST(a.id AS TEXT)=b.binding_id AND a.employee_id=b.person_id
    AND a.corp_id=b.corp_id AND a.status='active' AND a.binding_status='verified'
  WHERE b.tenant_key=$tenant AND ${activeCustomerSql}`;
const pending = `SELECT ${card},b.batch_id,
    coalesce(b.upload_json->>'$.risk.highRisk',b.upload_json->>'$.highRisk',
      CASE WHEN json_type(b.upload_json,'$.risk') IN ('true','false') THEN b.upload_json->>'$.risk' END,
      length(b.mismatch_reason)>0,0) AS highRisk
  FROM pending_screenshot_batches b ${screenshot}
    AND b.confirmed_at IS NULL AND b.discarding_at IS NULL AND b.expires_at>$now`;
const recognizing = `SELECT ${card},b.batch_id
  FROM screenshot_jobs b ${screenshot} AND b.state IN ('queued','running')`;

// The persisted CRM stop flag includes legacy and purchase restrictions.
// A live grade projection would load message text, so never invoke it here.
const reviewable = `${activeCustomerSql} AND NOT coalesce(c.body->>'$.crmV2.contactRestricted',0)
  AND coalesce(c.body->>'$.grade','')!='D'`;
const audio = `WITH candidates AS (
    SELECT ${card},p.recording_id,coalesce(p.body->>'$.uploadedAt',p.occurred_at) AS at
    FROM customers c JOIN phone_recordings p ON p.customer_id=c.id AND p.tenant=$tenant
    JOIN audio_transcript_versions v ON v.recording_id=p.recording_id
      AND v.version=(SELECT max(version) FROM audio_transcript_versions WHERE recording_id=p.recording_id)
    WHERE ${reviewable} AND p.body->>'$.state'='ready' AND p.body->>'$.revokedAt' IS NULL
      -- recordings.mjs also persists rows without corpId. In that case use
      -- the tenant-scoped customer card, just as the speaker review does.
      AND (p.body->>'$.corpId' IS NULL OR p.body->>'$.corpId'=c.body->>'$.wecom.corpId')
      AND v.body->>'$.editor'='system'
      AND (SELECT count(DISTINCT nullif(s.value->>'$.speakerId',''))
           FROM json_each(v.body,'$.segments') s)>2
      AND NOT EXISTS (SELECT 1 FROM speaker_reviews r WHERE r.tenant=p.tenant
        AND r.corp=c.body->>'$.wecom.corpId' AND r.customer=p.customer_id
        AND r.id=p.recording_id AND r.version>=v.version)
  ), ranked AS (
    SELECT id,owner,corp,row_number() OVER (PARTITION BY id ORDER BY julianday(at) DESC,recording_id) AS n
    FROM candidates
  ) SELECT id,owner,corp FROM ranked WHERE n=1`;
const markdown = `SELECT ${card} FROM customers c
  JOIN transcript_materials m ON m.customer=c.id AND m.tenant=$tenant AND m.corp=c.body->>'$.wecom.corpId'
  JOIN speaker_reviews r ON r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer AND r.id=m.id
    AND r.version=(SELECT max(version) FROM speaker_reviews
      WHERE tenant=m.tenant AND corp=m.corp AND customer=m.customer AND id=m.id)
  WHERE ${reviewable} AND NOT EXISTS (
    SELECT 1 FROM json_each(r.body,'$.lines') l WHERE json_type(l.value,'$.primary')='true')`;

export function readMaterialMetadata({ db, context, deps, tables, companyProof }) {
  const { tenantKey, allowedPersonIds, asOf } = context;
  const params = { $tenant:tenantKey, $owners:JSON.stringify([...allowedPersonIds]) };
  const inPool = followupPool(deps.storage);
  const eligible = new Map();
  function included({ id, owner, corp }) {
    if (eligible.has(id)) return eligible.get(id);
    const lead = { id, owner:{ id:owner }, wecom:{ corpId:corp } };
    const valid = companyProof(lead).decision === 'keep' && (inPool(lead) || inPool({
      ...lead,
      // Only held customers need the event metadata to check re-entry.
      events: db.prepare(`SELECT e.value->>'$.type' AS type,e.value->>'$.at' AS at,
          e.value->>'$.recordedAt' AS recordedAt,e.value->>'$.revokedAt' AS revokedAt,
          e.value->>'$.handoffKind' AS handoffKind
        FROM customers c,json_each(c.body,'$.events') e WHERE c.id=?`).all(id),
    }));
    eligible.set(id, valid);
    return valid;
  }

  const totals = { pendingCallSlots:null, gradeBlockingLongAudioReviews:null };
  const bySales = new Map([...allowedPersonIds].map(id => [id, { ...totals }]));
  function count(required, fields, sql, bindings = params) {
    const available = required.every(name => tables.has(name));
    for (const key of fields) {
      totals[key] = available ? 0 : null;
      for (const row of bySales.values()) row[key] = totals[key];
    }
    if (!available) return;
    const seen = new Set();
    for (const row of db.prepare(sql).iterate(bindings)) {
      if (!included(row)) continue;
      if (row.batch_id != null) {
        if (seen.has(row.batch_id)) continue;
        seen.add(row.batch_id);
      }
      for (const key of fields) {
        if (key === 'highRiskScreenshots' && row.highRisk !== 1) continue;
        totals[key]++;
        bySales.get(row.owner)[key]++;
      }
    }
  }
  count(['pending_screenshot_batches'], ['pendingScreenshots','highRiskScreenshots'], pending,
    { ...params, $now:Date.parse(asOf) });
  count(['screenshot_jobs'], ['recognizingScreenshots'], recognizing);
  count(['phone_recordings','audio_transcript_versions','speaker_reviews'], ['multiSpeakerAudioReviews'], audio);
  count(['transcript_materials','speaker_reviews'], ['mdPrimarySpeakerReviews'], markdown);
  return { ...totals, bySales };
}
