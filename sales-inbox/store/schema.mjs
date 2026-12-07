import { DatabaseSync } from 'node:sqlite';
import { ensureFeishuCardEvents } from './feishu-card-events.mjs';
import { ensureFeishuBotEvents } from './feishu-bot-events.mjs';
import { ensureNotificationMutes } from './notification-mutes.mjs';
import { ensurePeopleSchema } from '../people.mjs';

export const databaseName = 'workbench.sqlite';
export const legacyChatDatabaseName = 'employee-wecom-chats.sqlite';

const crmFollowDate = "COALESCE(json_extract(body, '$.crmV2.nextFollowAt'), json_extract(body, '$.crmV2.wakeAt'))";
export const crmFollowDueSql = `SELECT id, version, body FROM customers
  WHERE owner_id IN (SELECT value FROM json_each(?)) AND ${crmFollowDate} < ?`;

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
  ensureFeishuCardEvents(db);
  ensureFeishuBotEvents(db);
  ensureNotificationMutes(db);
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

export function ensureSessionIndex(db) {
  if (db.prepare("SELECT 1 FROM workbench_migrations WHERE name = 'sales-session-index-v1'").get()) return;
  immediate(db, () => {
    if (db.prepare("SELECT 1 FROM workbench_migrations WHERE name = 'sales-session-index-v1'").get()) return;
    db.exec(`
      CREATE TABLE sales_session_index (
        session_key TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY (session_key, person_id)
      ) WITHOUT ROWID;
      CREATE INDEX sales_session_person ON sales_session_index (person_id);
      CREATE TRIGGER sales_session_insert AFTER INSERT ON documents WHEN NEW.namespace = 'sales-accounts'
      BEGIN
        INSERT OR IGNORE INTO sales_session_index
          SELECT session.value ->> '$.key', NEW.key FROM json_each(NEW.body, '$.sessions') session
          WHERE session.type = 'object';
      END;
      CREATE TRIGGER sales_session_update AFTER UPDATE ON documents
        WHEN OLD.namespace = 'sales-accounts' OR NEW.namespace = 'sales-accounts'
      BEGIN
        DELETE FROM sales_session_index WHERE person_id = OLD.key AND OLD.namespace = 'sales-accounts';
        INSERT OR IGNORE INTO sales_session_index
          SELECT session.value ->> '$.key', NEW.key FROM json_each(NEW.body, '$.sessions') session
          WHERE NEW.namespace = 'sales-accounts' AND session.type = 'object';
      END;
      CREATE TRIGGER sales_session_delete AFTER DELETE ON documents WHEN OLD.namespace = 'sales-accounts'
      BEGIN
        DELETE FROM sales_session_index WHERE person_id = OLD.key;
      END;
      INSERT OR IGNORE INTO sales_session_index
        SELECT session.value ->> '$.key', doc.key FROM documents doc, json_each(doc.body, '$.sessions') session
        WHERE doc.namespace = 'sales-accounts' AND session.type = 'object';
    `);
    db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run('sales-session-index-v1', new Date().toISOString());
  });
}

export function ensureCrmFollowIndex(db) {
  const name = 'crm-v2-follow-index-v1';
  const completed = db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?');
  if (completed.get(name)) return;
  immediate(db, () => {
    if (completed.get(name)) return;
    db.exec(`CREATE INDEX IF NOT EXISTS customers_crm_follow ON customers (owner_id, ${crmFollowDate})`);
    db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run(name, new Date().toISOString());
  });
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
