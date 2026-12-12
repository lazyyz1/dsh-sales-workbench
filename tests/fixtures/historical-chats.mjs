import { workbenchFor } from '../../sales-inbox/store/index.mjs';
import { ensureEvidenceSchema, readChatMessages } from '../../sales-inbox/modules/evidence-guard/evidence.mjs';

export function fixtureMessages(folder) {
  return lead => workbenchFor(folder).read(db => readChatMessages(db, 'fixture', 'wwFixture', lead.id));
}

// 测试可直接修改合成证据，模拟原文发生变化后画像与引用失效。
export function seedHistoricalChats(folder, lead, messages, queue) {
  const storage = workbenchFor(folder);
  storage.transaction(() => storage.read(db => {
    ensureEvidenceSchema(db);
    const put = db.prepare(`INSERT OR REPLACE INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,native_id,occurred_at,observed_at,
       msg_type,legacy_sender_id,legacy_raw_type)
      VALUES (?,'fixture','wwFixture',?,?,?,'legacy_collector',?,?,?,?,?,?)`);
    for (const row of messages) {
      put.run(row.id, lead.id, row.direction, row.text, row.id, row.at, row.at, row.kind || 'text',
        lead.owner.id, row.raw_type ?? null);
    }
  }));
  queue?.queueDossier(lead.id);
}
