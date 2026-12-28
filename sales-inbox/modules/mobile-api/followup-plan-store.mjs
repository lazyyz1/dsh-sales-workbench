// A 的内部跟单数据单独保存在工作台 documents，既有客户卡与发送队列都不写。
// 首次读不建表；事件、回执与计划由调用方在同一工作台写事务中保存。
import { createHash } from 'node:crypto';
import { mayChangePlan } from './plan-suggestions.mjs';

const planNamespace = 'a-followup-plans-v1';
const requestNamespace = 'a-followup-requests-v1';
export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyFor = (tenant, lead) => JSON.stringify([tenant, lead.wecom.corpId, lead.id]);

export function planStore(storage, tenant, lead, actorId, body) {
  const doc = storage.doc(planNamespace);
  const receipts = storage.doc(requestNamespace);
  const key = keyFor(tenant, lead);
  const requestKey = fingerprint([tenant, actorId, body.requestId]);
  const digest = fingerprint([key, Object.keys(body).sort().map(name => [name, body[name]])]);
  return {
    digest, receipt: receipts.get(requestKey),
    save(plans, item, at) {
      // 原话随证据权限和撤回即时失效，不复制到持久化计划中。
      doc.set(key, plans.map(({ quote, timeQuote, ...plan }) => plan));
      receipts.set(requestKey, { customerId: lead.id, digest, id: item.id, version: item.version, action: body.action,
        ...(body.result && { result: body.result }), actorId, at });
    },
  };
}

// 先用调用方已授权的客户列表约束 SQL。一次读一个集合，不逐客读取材料、档案或调用模型。
export function planInputs(db, tenant, leads, interactionSince = null, ratingFor) {
  const inputs = new Map(leads.map(lead => [lead.id, { lead, saved: [], messages: [], recordings: [] }]));
  if (!inputs.size) return inputs;
  const keys = JSON.stringify(leads.map(lead => keyFor(tenant, lead)));
  for (const row of db.prepare(`SELECT key,body FROM documents
    WHERE namespace=? AND key IN (SELECT value FROM json_each(?))`).iterate(planNamespace, keys)) {
    inputs.get(JSON.parse(row.key)[2]).saved = JSON.parse(row.body);
  }
  for (const data of inputs.values()) {
    data.sources = new Set(data.saved.flatMap(item => [item.sourceId,item.timeLink?.sourceId]).filter(Boolean));
    data.older = new Set();
    // 单客近七日互动独立于建议窗口；即使当日超过六十条也要能查看前几天的材料。
    if (interactionSince !== null) data.week = { messages: [], recordings: [] };
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(t => t.name));
  const ids = JSON.stringify([...inputs.keys()]);
  // Keep the bulk schedule path cheap: only customers with saved purchase evidence
  // need the full server projection (including corrections and renewed consent).
  if (ratingFor && tables.has('documents')) {
    const saved = new Set(db.prepare(`SELECT key FROM documents WHERE namespace='sales-grade-suggestions'
      AND key IN (SELECT value FROM json_each(?)) AND json_array_length(body,'$.purchases.items')>0`)
      .all(ids).map(row=>row.key));
    for (const data of inputs.values()) {
      if (saved.has(data.lead.id) || data.lead.activePurchaseId) data.rating = ratingFor(data.lead);
    }
  }
  if (tables.has('evidence_messages')) {
    const timed = db.prepare("SELECT 1 FROM pragma_table_info('evidence_messages') WHERE name='time_estimated'").get();
    // 通过企微企业、客户联合索引确定范围，旧证据只保留引用、联系限制、改约和取消。
    const rows = db.prepare(`SELECT m.id,m.customer_id AS customerId,m.source,m.occurred_at AS occurredAt,
      m.observed_at AS observedAt,m.version,m.direction,m.content,m.msg_type AS msgType,m.batch_id AS batchId,
      ${timed ? 'm.time_estimated' : 'NULL'} AS timeEstimated,
      row_number() OVER (PARTITION BY m.customer_id ORDER BY m.occurred_at DESC, m.id DESC) AS n
      FROM json_each(?) AS auth CROSS JOIN evidence_messages m
      WHERE m.tenant_key=? AND m.corp_id=auth.value->>1 AND m.customer_id=auth.value->>2
        AND m.revoked_at IS NULL AND m.source IN ('screenshot_vlm','wecom_archive')`).iterate(keys, tenant);
    for (const row of rows) {
      const data = inputs.get(row.customerId);
      if (data.week && Date.parse(row.occurredAt) >= interactionSince) data.week.messages.push(row);
      if (row.n > 60) {
        if (!data.sources.has(row.id) && !(row.direction === 'incoming' && mayChangePlan(row.content))) continue;
        data.older.add(row.id);
      }
      data.messages.push(row);
    }
  }
  if (interactionSince !== null && tables.has('transcript_materials') && tables.has('speaker_reviews')) {
    for(const row of db.prepare(`SELECT m.customer,m.id,max(r.version) AS revision FROM json_each(?) auth
        CROSS JOIN transcript_materials m JOIN speaker_reviews r ON r.id=m.id AND r.tenant=m.tenant
        AND r.corp=m.corp AND r.customer=m.customer WHERE m.tenant=? AND m.corp=auth.value->>1
        AND m.customer=auth.value->>2 GROUP BY m.customer,m.id ORDER BY m.id`).iterate(keys,tenant)){
      (inputs.get(row.customer).positionVersions ??= []).push([row.id,row.revision]);
    }
  }
  if (interactionSince !== null && tables.has('call_positions')) {
    for (const row of db.prepare(`SELECT p.customer,p.id,p.body->>'$.version' AS revision
        FROM json_each(?) AS auth CROSS JOIN call_positions p
        WHERE p.tenant=? AND p.corp=auth.value->>1 AND p.customer=auth.value->>2 ORDER BY p.id`).iterate(keys,tenant)) {
      (inputs.get(row.customer).positionVersions ??= []).push([row.id,row.revision]);
    }
  }
  if (tables.has('phone_recordings')) {
    if (interactionSince !== null) {
      const states = db.prepare(`SELECT recording_id, customer_id, body->>'$.state' AS state,
        body->>'$.transcriptVersion' AS version FROM phone_recordings
        WHERE tenant=? AND customer_id IN (SELECT value FROM json_each(?))
        AND body->>'$.revokedAt' IS NULL ORDER BY recording_id`).iterate(tenant,ids);
      for (const row of states) (inputs.get(row.customer_id).audioStates ??= []).push([row.recording_id,row.state,row.version]);
    }
    const versions = tables.has('audio_transcript_versions');
    const rows = db.prepare(`WITH recent AS (
      SELECT recording_id, customer_id,
        row_number() OVER (PARTITION BY customer_id ORDER BY occurred_at DESC, recording_id DESC) AS n
      FROM phone_recordings WHERE tenant=? AND customer_id IN (SELECT value FROM json_each(?))
        AND body->>'$.state'='ready' AND body->>'$.revokedAt' IS NULL
    ) SELECT r.customer_id AS customerId,r.n,p.body,
      ${versions ? "v.body->>'$.editor'" : 'NULL'} AS editor FROM recent r
      JOIN phone_recordings p ON r.recording_id=p.recording_id
      ${versions ? "LEFT JOIN audio_transcript_versions v ON v.recording_id=p.recording_id AND v.version=p.body->>'$.transcriptVersion'" : ''}
      WHERE p.tenant=?`).iterate(tenant, ids, tenant);
    for (const row of rows) {
      const data = inputs.get(row.customerId);
      const recording = { ...JSON.parse(row.body), editor: row.editor };
      if (recording.speakerReviewPending)continue;
      if (data.week && Date.parse(recording.occurredAt) + (recording.duration ?? 86400) * 1000 >= interactionSince) {
        data.week.recordings.push(recording);
      }
      if (row.n > 3) {
        const prefix = 'recording:' + recording.id + ':';
        if (![...data.sources].some(id => id.startsWith(prefix)) && !mayChangePlan(row.body)) continue;
        data.older.add(prefix);
      }
      data.recordings.push(recording);
    }
  }
  return inputs;
}
