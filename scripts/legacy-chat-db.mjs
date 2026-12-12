// 仅用于离线客户身份迁移和旧库测试，工作台不再读取本地聊天。
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ensureClaimTables, tableColumns } from '../sales-inbox/customer-identity-db.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const messageFingerprint = (at, direction, body) => hash([Date.parse(at), direction, body.trim()]);

export function openLocalWeComDatabase(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
    db.exec(`
    CREATE TABLE IF NOT EXISTS local_chats (
      owner TEXT NOT NULL, lead TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (owner, lead), UNIQUE (owner, source)
    );
    CREATE TABLE IF NOT EXISTS local_chat_messages (
      owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL,
      sent_at TEXT NOT NULL, direction TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (owner, lead, id)
    );
    CREATE INDEX IF NOT EXISTS local_chat_timeline ON local_chat_messages (owner, lead, sent_at);
    CREATE INDEX IF NOT EXISTS local_chat_customer ON local_chat_messages (lead, sent_at);
    CREATE INDEX IF NOT EXISTS local_chat_customer_message ON local_chat_messages (lead, id);
    CREATE TABLE IF NOT EXISTS local_chat_revisions (
      owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      PRIMARY KEY (owner, lead, id, fingerprint)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_sources (
      tenant TEXT NOT NULL, source TEXT NOT NULL, employee TEXT NOT NULL, label TEXT NOT NULL,
      PRIMARY KEY (tenant, source)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_active (
      tenant TEXT NOT NULL, employee TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (tenant, employee)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_device_sources (
      tenant TEXT NOT NULL, device TEXT NOT NULL, source TEXT NOT NULL, employee TEXT NOT NULL,
      PRIMARY KEY (tenant, device, source), UNIQUE (tenant, source)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_threads (
      tenant TEXT NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL,
      owner TEXT NOT NULL, lead TEXT NOT NULL, last_name TEXT NOT NULL,
      PRIMARY KEY (tenant, source, conversation)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_leads (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_chat_batches (
      tenant TEXT NOT NULL, source TEXT NOT NULL, batch TEXT NOT NULL,
      payload TEXT NOT NULL, receipt TEXT NOT NULL,
      PRIMARY KEY (tenant, source, batch)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_admissions (
      tenant TEXT NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL,
      token TEXT NOT NULL, owner TEXT NOT NULL, lead TEXT NOT NULL, start_at INTEGER NOT NULL,
      participant TEXT NOT NULL, legacy_source TEXT NOT NULL,
      PRIMARY KEY (tenant, source, conversation)
    );
    CREATE TABLE IF NOT EXISTS first_backfill_messages (
      batch TEXT NOT NULL, owner TEXT NOT NULL, lead TEXT NOT NULL, conversation TEXT NOT NULL, id TEXT NOT NULL,
      PRIMARY KEY (batch, owner, lead, id, conversation)
    );
    CREATE TABLE IF NOT EXISTS customer_dossier_jobs (
      lead TEXT PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER,
      attempts INTEGER NOT NULL, issue TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_chat_projection_repairs (lead TEXT PRIMARY KEY);`);
    const columns = tableColumns(db, 'local_chat_messages');
    if (!columns.has('kind')) db.exec("ALTER TABLE local_chat_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'link', 'placeholder'))");
    if (!columns.has('raw_type')) db.exec('ALTER TABLE local_chat_messages ADD COLUMN raw_type INTEGER');
    if (!columns.has('chat_source')) db.exec("ALTER TABLE local_chat_messages ADD COLUMN chat_source TEXT NOT NULL DEFAULT ''");
    if (!columns.has('chat_key')) db.exec("ALTER TABLE local_chat_messages ADD COLUMN chat_key TEXT NOT NULL DEFAULT ''");
    if (!tableColumns(db, 'employee_chat_batches').has('conversation')) {
      db.exec("ALTER TABLE employee_chat_batches ADD COLUMN conversation TEXT NOT NULL DEFAULT ''");
    }
    ensureClaimTables(db);
    db.exec('COMMIT');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
