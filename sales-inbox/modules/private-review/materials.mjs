import { createHash } from 'node:crypto';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const dimensions = ['tenant_key','corp_id','owner_person_id','employment_epoch','customer_id',
  'owner_relation_version','binding_version','purchase_id','material_version_hash',
  'prompt_version','rule_version','knowledge_version'];
export const reviewKey = row => digest(dimensions.map(key => row[key]));

// Keep references and versions only. A pure replay must neither enqueue nor obsolete a card.
// For each shared message retain its first still-live receipt, even after a batch revocation.
export function materialSources(db, scope, lead) {
  const { tenant_key:tenant, corp_id:corp, customer_id:customer } = scope;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  const sources = [];
  const add = (kind, id, version, occurred, uploaded) =>
    sources.push([kind, id, String(version), occurred ?? null, uploaded ?? null]);
  if (tables.has('confirmed_screenshot_batches')) {
    const batches = new Set(), messages = new Set();
    for (const row of db.prepare(`SELECT b.batch_id,b.committed_at,e.id,e.version,e.occurred_at,e.observed_at
      FROM confirmed_screenshot_batches b JOIN json_each(b.evidence_ids_json) j
      JOIN evidence_messages e ON e.id=j.value AND e.tenant_key=b.tenant_id AND e.corp_id=b.corp_id
        AND e.customer_id=b.customer_id AND e.revoked_at IS NULL
      WHERE b.tenant_id=? AND b.corp_id=? AND b.customer_id=? AND b.revoked_at IS NULL
      ORDER BY b.rowid`).iterate(tenant,corp,customer)) {
      if (messages.has(row.id)) continue;
      messages.add(row.id);
      if (!batches.has(row.batch_id)) {
        batches.add(row.batch_id);
        add('screenshot_batch',row.batch_id,row.committed_at,null,new Date(row.committed_at).toISOString());
      }
      add('evidence_message',row.id,row.version,row.occurred_at,row.observed_at);
    }
  }
  const speakers = new Map();
  if (tables.has('speaker_reviews')) {
    for (const row of db.prepare(`SELECT id,max(version) version FROM speaker_reviews
      WHERE tenant=? AND corp=? AND customer=? GROUP BY id`).iterate(tenant,corp,customer))
      speakers.set(row.id,row.version);
    for (const row of db.prepare(`SELECT id,hash,occurred_at,created_at FROM transcript_materials
      WHERE tenant=? AND corp=? AND customer=?`).iterate(tenant,corp,customer)) {
      if (speakers.has(row.id)) add('markdown',row.id,row.hash + ':' + speakers.get(row.id),row.occurred_at,row.created_at);
    }
  }
  if (tables.has('phone_recordings')) {
    for (const row of db.prepare(`SELECT recording_id id,occurred_at,body->>'$.uploadedAt' uploaded,
        body->>'$.transcriptVersion' version FROM phone_recordings
      WHERE tenant=? AND customer_id=? AND body->>'$.state'='ready' AND body->>'$.revokedAt' IS NULL
        AND body->>'$.id'=recording_id AND body->>'$.customerId'=customer_id
        AND coalesce(body->>'$.corpId',?)=?`).iterate(tenant,customer,corp,corp)) {
      if (Number.isSafeInteger(row.version) && row.version > 0)
        add('recording',row.id,row.version + ':' + (speakers.get(row.id) ?? 0),row.occurred_at,row.uploaded);
    }
  }
  for (const event of lead.events ?? []) {
    if (event.id && event.source === 'paste' && event.type === 'follow' && !event.revokedAt && !event.revoked)
      add('paste_note',event.id,digest(event),event.occurredAt ?? event.at,event.recordedAt ?? event.at);
  }
  return sources.sort(([a,x],[b,y]) => a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1);
}

export function currentMaterials(db, row, lead) {
  const saved = db.prepare(`SELECT source_kind,source_id,source_version,occurred_at,uploaded_at
    FROM sales_private_review_sources WHERE review_id=? AND tenant_key=? AND corp_id=? AND customer_id=?
    ORDER BY source_kind,source_id`);
  saved.setReturnArrays(true);
  const refs = saved.all(row.id,row.tenant_key,row.corp_id,row.customer_id);
  return refs.length > 0 && digest(refs) === row.material_version_hash &&
    digest(materialSources(db,row,lead)) === row.material_version_hash;
}
