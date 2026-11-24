import { createHash } from 'node:crypto';

const hash = key => createHash('sha256').update(JSON.stringify(key)).digest('hex');
export const pendingChatId = (tenant, source, conversation) => 'claim-' + hash([tenant, source, conversation]);
export const migratedChatId = lead => 'claim-' + hash(['legacy', lead]);
export const isPendingChatId = id => typeof id === 'string' && /^claim-[a-f0-9]{64}$/.test(id);

export function ensureClaimTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS employee_chat_claims (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL,
    name TEXT NOT NULL, owner TEXT NOT NULL, owner_name TEXT NOT NULL, external_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending', target TEXT, acted_by TEXT, acted_at TEXT, reason TEXT,
    legacy TEXT
  );
  CREATE INDEX IF NOT EXISTS employee_chat_claim_scope ON employee_chat_claims (tenant, owner, status);
  CREATE TABLE IF NOT EXISTS employee_chat_claim_events (
    claim TEXT PRIMARY KEY, lead TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS employee_chat_legacy_links (
    owner TEXT NOT NULL, source TEXT NOT NULL, lead TEXT NOT NULL,
    PRIMARY KEY (owner, source)
  );
  CREATE TABLE IF NOT EXISTS customer_identity_files (
    name TEXT PRIMARY KEY, body TEXT NOT NULL
  );`);
}

export const hasTable = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));

export function moveLocalChatIdentity(db, from, to, fingerprint) {
  if (from === to) return;
  if (hasTable(db, 'local_chat_messages')) {
    const duplicates = db.prepare(`SELECT old.* FROM local_chat_messages old JOIN local_chat_messages current
      ON current.owner = old.owner AND current.id = old.id AND current.lead = ?
      WHERE old.lead = ? AND (current.sent_at <> old.sent_at OR current.direction <> old.direction OR current.body <> old.body)`).all(to, from);
    for (const row of duplicates) {
      db.prepare('INSERT OR IGNORE INTO local_chat_revisions VALUES (?, ?, ?, ?)').run(row.owner, to, row.id,
        fingerprint(row.sent_at, row.direction, row.body));
    }
    db.prepare(`INSERT OR IGNORE INTO local_chat_messages
      SELECT owner, ?, id, sent_at, direction, body FROM local_chat_messages WHERE lead = ?`).run(to, from);
    db.prepare('DELETE FROM local_chat_messages WHERE lead = ?').run(from);
  }
  if (hasTable(db, 'local_chat_revisions')) {
    db.prepare(`INSERT OR IGNORE INTO local_chat_revisions
      SELECT owner, ?, id, fingerprint FROM local_chat_revisions WHERE lead = ?`).run(to, from);
    db.prepare('DELETE FROM local_chat_revisions WHERE lead = ?').run(from);
  }
  if (hasTable(db, 'local_chats')) {
    db.prepare('UPDATE employee_chat_legacy_links SET lead = ? WHERE lead = ?').run(to, from);
    db.prepare(`INSERT OR IGNORE INTO employee_chat_legacy_links (owner, source, lead)
      SELECT owner, source, ? FROM local_chats WHERE lead = ?`).run(to, from);
    db.prepare(`INSERT OR IGNORE INTO local_chats (owner, lead, source)
      SELECT owner, ?, source FROM local_chats WHERE lead = ?`).run(to, from);
    db.prepare('DELETE FROM local_chats WHERE lead = ?').run(from);
  }
  if (hasTable(db, 'employee_chat_threads')) {
    db.prepare('UPDATE employee_chat_threads SET lead = ? WHERE lead = ?').run(to, from);
  }
  if (hasTable(db, 'employee_chat_batches')) {
    const update = db.prepare('UPDATE employee_chat_batches SET receipt = ? WHERE rowid = ?');
    for (const row of db.prepare(`SELECT rowid, receipt FROM employee_chat_batches
      WHERE json_extract(receipt, '$.customerId') = ? OR json_extract(receipt, '$.claimId') = ?
        OR json_extract(receipt, '$.legacyCustomerId') = ?`).all(from, from, from)) {
      const receipt = JSON.parse(row.receipt);
      delete receipt.claimId;
      delete receipt.legacyCustomerId;
      delete receipt.legacyBinding;
      receipt.customerId = to;
      if (isPendingChatId(to)) {
        delete receipt.customerId;
        receipt.claimId = to;
        receipt.pendingClaim = 1;
        receipt.newCustomers = 0;
      } else if (receipt.pendingClaim) receipt.pendingClaim = 0;
      update.run(JSON.stringify(receipt), row.rowid);
    }
  }
  if (hasTable(db, 'customer_dossier_jobs')) {
    db.prepare(`INSERT INTO customer_dossier_jobs
      SELECT ?, generation, due, attempts, issue FROM customer_dossier_jobs WHERE lead = ?
      ON CONFLICT (lead) DO UPDATE SET generation = max(generation, excluded.generation) + 1,
        due = coalesce(min(due, excluded.due), due, excluded.due),
        attempts = max(attempts, excluded.attempts),
        issue = CASE WHEN issue = '' THEN excluded.issue ELSE issue END`).run(to, from);
    db.prepare('DELETE FROM customer_dossier_jobs WHERE lead = ?').run(from);
  }
  db.prepare('UPDATE employee_chat_claim_events SET lead = ? WHERE lead = ?').run(to, from);
  db.prepare('UPDATE employee_chat_claims SET target = ? WHERE target = ?').run(to, from);
}
