import { DatabaseSync } from 'node:sqlite';
import { ensurePeopleSchema } from '../people.mjs';

export const databaseName = 'workbench.sqlite';
export const legacyChatDatabaseName = 'employee-wecom-chats.sqlite';

export function connect(file, readOnly = false) {
  const db = new DatabaseSync(file, { readOnly });
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
  return db;
}

export function ensureSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY, owner_id TEXT, body TEXT NOT NULL CHECK (json_valid(body)),
    version INTEGER NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS customers_owner ON customers (owner_id);
  CREATE TABLE IF NOT EXISTS documents (
    namespace TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL CHECK (json_valid(body)),
    version INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)
  );
  CREATE TABLE IF NOT EXISTS workbench_migrations (name TEXT PRIMARY KEY, completed_at TEXT NOT NULL);`);
  ensurePeopleSchema(db);
}

export function immediate(db, write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    if (typeof result?.then === 'function') throw new TypeError('工作台存储事务必须同步完成');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function insertCustomer(db, body) {
  return db.prepare('INSERT INTO customers VALUES (?, ?, ?, 1, ?)').run(
    body.id, body.owner?.id ?? null, JSON.stringify(body), new Date().toISOString());
}

export function putDocument(db, namespace, key, value) {
  const body = JSON.stringify(value);
  db.prepare(`INSERT INTO documents VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(namespace, key) DO UPDATE SET body = excluded.body, version = documents.version + 1,
    updated_at = excluded.updated_at WHERE documents.body <> excluded.body`)
    .run(namespace, key, body, new Date().toISOString());
}
