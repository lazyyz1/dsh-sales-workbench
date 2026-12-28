import { createHash } from 'node:crypto';
import { customerTenant } from '../mobile-api/shared.mjs';

export const PLAYBOOK_SOURCE_TYPES = Object.freeze([
  'screenshot_batch','evidence_message','recording','markdown','speaker_review',
  'paste_note','deal','customer','manual_archive_doc',
]);

const present = value => typeof value==='string' && !!value.trim() && !value.includes('\0');
const positive = value => Number.isSafeInteger(value) && value>0;
const add = (set,...values) => values.filter(present).forEach(value => set.add(value));

export function activePlaybookOwner(db, tenantKey, id) {
  if (!present(tenantKey) || !present(id)) return false;
  return !!db.prepare(`SELECT 1 FROM people WHERE id=? AND feishu_tenant=? AND status='active'
    AND role='sales' AND sales_removed=0 AND roster_dismissed=0 AND placeholder=0`).get(id,tenantKey);
}

export function playbookCustomer(db, tenantKey, id, ownerTenantFor) {
  const row = db.prepare('SELECT body,owner_id FROM customers WHERE id=?').get(id);
  if (!row || !present(row.owner_id)) return null;
  const lead = JSON.parse(row.body);
  const tenantFor = ownerTenantFor ?? (owner =>
    db.prepare('SELECT feishu_tenant FROM people WHERE id=?').get(owner)?.feishu_tenant);
  if (lead?.id!==id || lead.deleted || lead.deletedAt!=null || lead.owner?.id!==row.owner_id ||
      customerTenant(lead,tenantFor)!==tenantKey || tenantFor(row.owner_id)!==tenantKey) return null;
  return lead;
}

function latestSpeaker(db, tenant, id, customer, corp, employees, names) {
  // Audio can be initialized before the speaker store.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='speaker_reviews'").get()) return 0;
  // Do not filter corrupt/revoked rows out of ORDER BY and resurrect an older review.
  const row = db.prepare(`SELECT customer,corp,version,actor,body,json_valid(body) intact,
    EXISTS(SELECT 1 FROM speaker_reviews x WHERE x.tenant=r.tenant AND x.id=r.id
      AND (x.customer<>r.customer OR x.corp<>r.corp)) ambiguous
    FROM speaker_reviews r WHERE tenant=? AND id=? ORDER BY version DESC LIMIT 1`).get(tenant,id);
  if (!row) return 0;
  if (!row.intact || row.ambiguous || row.customer!==customer || row.corp!==corp || !positive(row.version)) return null;
  const body = JSON.parse(row.body);
  if (!body || typeof body!=='object' || Array.isArray(body) || body.revokedAt!=null || body.revoked ||
      (body.customerId ?? customer)!==customer || (body.corpId ?? corp)!==corp ||
      (body.tenant ?? tenant)!==tenant || (body.recordingId ?? id)!==id) return null;
  add(employees,row.actor);
  if (Array.isArray(body.lines)) for (const line of body.lines) add(names,line?.name);
  return row.version;
}

const materials = {
  screenshot_batch: `SELECT customer_id customer,corp_id corp,committed_at version,person_id actor,owner_id owner
    FROM confirmed_screenshot_batches WHERE tenant_id=? AND batch_id=? AND revoked_at IS NULL`,
  evidence_message: `SELECT customer_id customer,corp_id corp,version,external_userid externalId,owner_userid memberId
    FROM evidence_messages WHERE tenant_key=? AND id=? AND revoked_at IS NULL`,
  markdown: `SELECT customer,corp,hash version,actor FROM transcript_materials WHERE tenant=? AND id=?`,
};

function customerVersion(db, tenant, lead, type, id, employees, names) {
  const customer = lead.id, corp = lead.wecom?.corpId;
  const speaker = () => latestSpeaker(db,tenant,id,customer,corp,employees,names);
  if (type==='customer') return id===customer ? '' : null; // identity dependency, not the CRM edit counter
  if (type==='paste_note') {
    const events = Array.isArray(lead.events) ? lead.events.filter(e=>e?.id===id) : [];
    const [event] = events;
    if (events.length!==1 || event.type!=='follow' || event.source!=='paste' || event.revokedAt!=null || event.revoked)
      return null;
    add(employees,event.actorId);
    add(names,event.actorName);
    return createHash('sha256').update(JSON.stringify(event)).digest('hex');
  }
  if (type==='deal') {
    const row = db.prepare("SELECT body,version FROM documents WHERE namespace='customer-deals' AND key=?").get(id);
    const deal = row && JSON.parse(row.body);
    if (deal?.status!=='confirmed' || deal.customerId!==customer || deal.revokedAt!=null ||
        (deal.tenantKey ?? tenant)!==tenant || (deal.tenant ?? tenant)!==tenant || (deal.corpId ?? corp)!==corp) return null;
    add(employees,deal.ownerId,deal.confirmedById,deal.confirmedBy);
    add(names,deal.ownerName,deal.customerName,deal.wecomAccountName,deal.wecomAccountId,deal.dealId);
    return String(row.version);
  }
  if (type==='speaker_review') {
    const version = speaker();
    return version ? String(version) : null;
  }
  if (type==='recording') {
    const row = db.prepare(`SELECT body FROM phone_recordings WHERE recording_id=? AND tenant=?
      AND customer_id=? AND json_valid(body)`).get(id,tenant,customer);
    const audio = row && JSON.parse(row.body);
    if (audio?.id!==id || audio.tenant!==tenant || audio.customerId!==customer || audio.revokedAt!=null ||
        (audio.corpId ?? corp)!==corp || !positive(audio.transcriptVersion)) return null;
    add(employees,audio.uploadedBy,audio.businessOwner);
    add(names,audio.workMemberId,audio.callId);
    if (Array.isArray(audio.participants)) for (const participant of audio.participants) add(names,participant);
    const review = speaker();
    return review==null ? null : audio.transcriptVersion+':'+review;
  }
  const row = db.prepare(materials[type]).get(tenant,id);
  if (!row || row.customer!==customer || row.corp!==corp) return null;
  add(employees,row.actor,row.owner);
  add(names,row.externalId,row.memberId);
  if (type!=='markdown') return String(row.version);
  const review = speaker();
  return review==null || !present(row.version) ? null : row.version+':'+review;
}

export function verifiedManualCursor(db, tenantKey, documentId) {
  const row = db.prepare(`SELECT * FROM sales_playbook_source_cursors
    WHERE tenant_key=? AND document_id=? AND source_kind='manual_archive'
      AND auth_status='granted' AND revoked_at IS NULL AND grant_revision>0 AND grant_at>0`).get(tenantKey,documentId);
  return row && present(row.node_token) && present(row.grant_actor_id) &&
    activePlaybookOwner(db,tenantKey,row.grant_owner_id) ? row : null;
}

const failure = (reason,failedRef=null) => ({ok:false,reason,failedRef,validCount:0,groupCount:0,
  groups:[],names:new Set(),revisions:[]});

function snapshot(db, read) {
  if (db.isTransaction) return read();
  db.exec('BEGIN');
  try { return read(); } finally { db.exec('ROLLBACK'); }
}

export function resolvePlaybookSourceCandidates(db, tenantKey, sources) {
  return snapshot(db,()=>resolveCandidates(db,tenantKey,sources));
}

function resolveCandidates(db, tenantKey, sources) {
  if (!present(tenantKey) || !Array.isArray(sources) || !sources.length) return failure('SOURCE_MISSING');
  const names = new Set([tenantKey]), employees = new Set(), revisions = [], groups = new Map();
  const leads = new Map(), seen = new Set();
  let ref;
  try {
    for (const s of sources) {
      const type = s?.sourceType ?? s?.source_type;
      ref = s?.sourceRef ?? s?.source_ref ?? s?.sourceId;
      const group = s?.sourceGroupId ?? s?.source_group_id;
      const expected = s?.sourceVersion ?? s?.source_version;
      const grant = s?.grantRevision ?? s?.grant_revision;
      const docRevision = s?.documentRevision ?? s?.document_revision;
      const docId = s?.documentId ?? s?.document_id;
      if (!PLAYBOOK_SOURCE_TYPES.includes(type) || !present(ref) || !present(group) ||
          (s.tenantKey ?? s.tenant_key ?? tenantKey)!==tenantKey ||
          (s.sourceStatus ?? s.source_status ?? 'valid')!=='valid' || seen.has(type+':'+ref))
        return failure('SOURCE_INVALID',ref);
      seen.add(type+':'+ref);
      add(names,ref,docId);
      const manual = type==='manual_archive_doc';
      let customerId=null, corpId=null, cursor, version;
      if (manual) {
        if (group!=='manual:'+ref || (docId && docId!==ref) || s.customerId || s.customer_id || s.corpId || s.corp_id)
          return failure('SOURCE_GROUP_MISMATCH',ref);
        cursor = verifiedManualCursor(db,tenantKey,ref);
        if (!cursor || (grant!=null && grant!==cursor.grant_revision) ||
            (docRevision!=null && docRevision!==cursor.last_seen_revision)) return failure('SOURCE_REVOKED',ref);
        version = String(cursor.last_seen_revision);
        add(employees,cursor.grant_actor_id,cursor.grant_owner_id);
        add(names,cursor.node_token);
      } else {
        customerId = group.slice('customer:'.length);
        if (!group.startsWith('customer:') || !present(customerId) || grant!=null ||
            (s.customerId ?? s.customer_id ?? customerId)!==customerId) return failure('SOURCE_GROUP_MISMATCH',ref);
        if (!leads.has(customerId)) {
          const lead = playbookCustomer(db,tenantKey,customerId);
          if (!lead) return failure('SOURCE_REVOKED',ref);
          leads.set(customerId,lead);
          const w = lead.wecom ?? {};
          add(names,customerId,lead.name,lead.nickname,lead.nickName,lead.remark,lead.customerName,lead.ownerName,
            lead.owner.name,lead.externalId,w.corpId,w.externalId,w.memberId,w.name,w.nickname,w.nickName,w.remark,
            w.memberName,w.externalName);
          add(employees,lead.owner.id);
        }
        const lead = leads.get(customerId);
        corpId = lead.wecom?.corpId ?? null;
        if ((s.corpId ?? s.corp_id ?? corpId)!==corpId) return failure('SOURCE_GROUP_MISMATCH',ref);
        version = customerVersion(db,tenantKey,lead,type,ref,employees,names);
      }
      if (version==null) return failure('SOURCE_REVOKED',ref);
      if (expected!=null && expected!==version) return failure('SOURCE_VERSION_MISMATCH',ref);
      const revision = {sourceGroupId:group,customerId,corpId,sourceType:type,sourceRef:ref,sourceVersion:version,
        grantRevision:cursor?.grant_revision ?? null,documentId:cursor?.document_id ?? docId ?? '',
        documentRevision:cursor?.last_seen_revision ?? docRevision ?? 0};
      revisions.push(revision);
      if (!groups.has(group)) groups.set(group,{sourceGroupId:group,customerId,corpId,sources:[]});
      groups.get(group).sources.push(revision);
    }
    const employee = db.prepare('SELECT name FROM people WHERE id=? AND feishu_tenant=?');
    for (const id of employees) add(names,id,employee.get(id,tenantKey)?.name);
    return {ok:true,validCount:revisions.length,groupCount:groups.size,groups:[...groups.values()],names,revisions,reason:null};
  } catch (error) {
    if (error instanceof SyntaxError || /no such (table|column)|malformed JSON/.test(error.message))
      return failure('SOURCE_UNAVAILABLE',ref);
    throw error;
  }
}

export function verifyPlaybookSources(db, {tenantKey,templateId,contentVersion}) {
  return snapshot(db,()=>verifySnapshot(db,tenantKey,templateId,contentVersion));
}

function verifySnapshot(db,tenantKey,templateId,contentVersion) {
  const version = contentVersion ?? db.prepare(`SELECT content_version FROM sales_playbook_templates
    WHERE tenant_key=? AND template_id=?`).get(tenantKey,templateId)?.content_version;
  if (!positive(version)) return failure('SOURCE_MISSING');
  const rows = db.prepare(`SELECT * FROM sales_playbook_template_sources
    WHERE tenant_key=? AND template_id=? AND content_version=? ORDER BY source_group_id,source_type,source_ref`)
    .all(tenantKey,templateId,version);
  const invalid = rows.find(row=>row.source_status!=='valid' ||
    (row.source_type==='manual_archive_doc' && !positive(row.grant_revision)));
  if (invalid) return failure('SOURCE_REVOKED',invalid.source_ref);
  return resolveCandidates(db,tenantKey,rows);
}

export function markPlaybookSourceStale(db, tenantKey, templateId, {now=Date.now(),reason='source_revoked'}={}) {
  db.exec('SAVEPOINT playbook_stale');
  try {
    const row = db.prepare(`UPDATE sales_playbook_templates SET status='source_stale',recall_paused=1,
      policy_version=policy_version+1,updated_at=? WHERE tenant_key=? AND template_id=? RETURNING *`)
      .get(now,tenantKey,templateId);
    if (row) db.prepare(`INSERT INTO sales_playbook_revisions
      (tenant_key,template_id,revision_seq,content_version,policy_version,change_source,snapshot_json,summary,created_at)
      SELECT ?,?,coalesce(max(revision_seq),0)+1,?,?,'source_revoked',?,?,?
      FROM sales_playbook_revisions WHERE tenant_key=? AND template_id=?`)
      .run(tenantKey,templateId,row.content_version,row.policy_version,JSON.stringify(row),reason,now,tenantKey,templateId);
    db.exec('RELEASE playbook_stale');
    return !!row;
  } catch (error) {
    db.exec('ROLLBACK TO playbook_stale; RELEASE playbook_stale');
    throw error;
  }
}

export function canRestorePlaybookRevision(db, tenantKey, templateId, targetContentVersion) {
  const proof = positive(targetContentVersion) &&
    verifyPlaybookSources(db,{tenantKey,templateId,contentVersion:targetContentVersion});
  return proof.ok && proof.validCount>0 ? {ok:true} : {ok:false,reason:'SOURCE_REVOKED'};
}
