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
    legacy TEXT, participant_id TEXT NOT NULL DEFAULT '', suggestions TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS employee_chat_claim_scope ON employee_chat_claims (tenant, owner, status);
  CREATE TABLE IF NOT EXISTS employee_chat_claim_events (
    claim TEXT PRIMARY KEY, lead TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS employee_chat_legacy_links (
    owner TEXT NOT NULL, source TEXT NOT NULL, lead TEXT NOT NULL,
    PRIMARY KEY (owner, source)
  );
  CREATE TABLE IF NOT EXISTS employee_chat_participants (
    tenant TEXT NOT NULL, source TEXT NOT NULL, participant_id TEXT NOT NULL, lead TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('mobile', 'name+time', 'name+org', 'added-time', 'name+greeting', 'manual-attach', 'migration')),
    created_at TEXT NOT NULL, PRIMARY KEY (tenant, source, participant_id)
  );
  CREATE INDEX IF NOT EXISTS employee_chat_participant_lead ON employee_chat_participants (tenant, lead);
  CREATE TABLE IF NOT EXISTS customer_identity_files (
    name TEXT PRIMARY KEY, body TEXT NOT NULL
  );`);
  const definition = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'employee_chat_participants'").get().sql;
  if (!definition.includes("'added-time'")) db.exec(`
    ALTER TABLE employee_chat_participants RENAME TO employee_chat_participants_before_r3;
    CREATE TABLE employee_chat_participants (
      tenant TEXT NOT NULL, source TEXT NOT NULL, participant_id TEXT NOT NULL, lead TEXT NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('mobile', 'name+time', 'name+org', 'added-time', 'name+greeting', 'manual-attach', 'migration')),
      created_at TEXT NOT NULL, PRIMARY KEY (tenant, source, participant_id)
    );
    INSERT INTO employee_chat_participants SELECT * FROM employee_chat_participants_before_r3;
    DROP TABLE employee_chat_participants_before_r3;
    CREATE INDEX employee_chat_participant_lead ON employee_chat_participants (tenant, lead);
  `);
  const columns = tableColumns(db, 'employee_chat_claims');
  if (!columns.has('participant_id')) db.exec("ALTER TABLE employee_chat_claims ADD COLUMN participant_id TEXT NOT NULL DEFAULT ''");
  if (!columns.has('match_clues')) db.exec('ALTER TABLE employee_chat_claims ADD COLUMN match_clues TEXT');
  if (!columns.has('clues_only')) db.exec('ALTER TABLE employee_chat_claims ADD COLUMN clues_only INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('suggestions')) db.exec("ALTER TABLE employee_chat_claims ADD COLUMN suggestions TEXT NOT NULL DEFAULT '[]'");
}

export const hasTable = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
export const tableColumns = (db, table) => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));

export function bindParticipant(db, { tenant, source, participant, lead, method, at }) {
  if (!tenant || !source || !participant) return true;
  db.prepare('INSERT OR IGNORE INTO employee_chat_participants VALUES (?, ?, ?, ?, ?, ?)')
    .run(tenant, source, participant, lead, method, at);
  return db.prepare('SELECT lead FROM employee_chat_participants WHERE tenant = ? AND source = ? AND participant_id = ?')
    .get(tenant, source, participant).lead === lead;
}

export function boundChatLeads(db, tenant = null) {
  const ids = new Set();
  for (const table of ['employee_chat_participants', 'employee_chat_threads', 'local_chats', 'employee_chat_legacy_links']) {
    if (!hasTable(db, table)) continue;
    const scoped = tenant !== null && (table === 'employee_chat_participants' || table === 'employee_chat_threads');
    const rows = scoped ? db.prepare(`SELECT DISTINCT lead FROM ${table} WHERE tenant IN (?, '')`).all(tenant)
      : db.prepare(`SELECT DISTINCT lead FROM ${table}`).all();
    for (const row of rows) ids.add(row.lead);
  }
  return ids;
}

export function moveLocalChatIdentity(db, from, to, fingerprint) {
  if (from === to) return;
  if (hasTable(db, 'local_chat_messages')) {
    const duplicates = db.prepare(`SELECT old.* FROM local_chat_messages old JOIN local_chat_messages current
      ON current.owner = old.owner AND current.id = old.id AND current.lead = ?
      WHERE old.lead = ? AND (current.sent_at <> old.sent_at OR current.direction <> old.direction OR current.body <> old.body
        OR current.kind IS NOT old.kind OR current.raw_type IS NOT old.raw_type)`).all(to, from);
    for (const row of duplicates) {
      db.prepare('INSERT OR IGNORE INTO local_chat_revisions VALUES (?, ?, ?, ?)').run(row.owner, to, row.id,
        fingerprint(row.sent_at, row.direction, row.body));
    }
    const provenance = tableColumns(db, 'local_chat_messages').has('chat_source') ? ', chat_source, chat_key' : '';
    db.prepare(`INSERT OR IGNORE INTO local_chat_messages (owner, lead, id, sent_at, direction, body, kind, raw_type${provenance})
      SELECT owner, ?, id, sent_at, direction, body, kind, raw_type${provenance} FROM local_chat_messages WHERE lead = ?`).run(to, from);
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
  if (hasTable(db, 'employee_chat_admissions')) {
    db.prepare('DELETE FROM employee_chat_admissions WHERE lead = ?').run(from);
  }
  db.prepare('UPDATE employee_chat_participants SET lead = ? WHERE lead = ?').run(to, from);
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
