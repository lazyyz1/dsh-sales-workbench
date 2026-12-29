import { ensureDirectiveSchema } from '../modules/directives/schema.mjs';
import { ensureBrainSchema } from '../modules/brain/schema.mjs';
import { ensureDispositionSchema } from '../modules/disposition/schema.mjs';
import { ensureTacticSchema } from '../modules/tactics/schema.mjs';
import { installPlaybookSourceTriggers } from '../modules/playbook/source-triggers.mjs';
import { ensurePrivateReviewSchema } from '../modules/private-review/schema.mjs';
import { DatabaseSync } from 'node:sqlite';
import { ensureFeishuCardEvents } from './feishu-card-events.mjs';
import { ensureFeishuBotEvents } from './feishu-bot-events.mjs';
import { ensureNotificationMutes } from './notification-mutes.mjs';
import { ensureManualTableDeletionSchema } from './manual-table-deletions.mjs';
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
  CREATE TABLE IF NOT EXISTS workbench_migrations (name TEXT PRIMARY KEY, completed_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS mobile_one_time (
    digest TEXT PRIMARY KEY, kind TEXT NOT NULL, expires_at INTEGER NOT NULL, payload TEXT NOT NULL CHECK (json_valid(payload))
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS mobile_one_time_expiry ON mobile_one_time(expires_at);`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_view_audit (
    id INTEGER PRIMARY KEY, tenant_key TEXT NOT NULL, viewer_id TEXT NOT NULL, session_kind TEXT NOT NULL,
    customer_id TEXT NOT NULL, resource_type TEXT NOT NULL CHECK(resource_type IN ('detail','evidence','screenshot','recording')),
    resource_id TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS view_audit_resource ON customer_view_audit
    (tenant_key,viewer_id,customer_id,resource_type,resource_id,at);
  CREATE INDEX IF NOT EXISTS view_audit_time ON customer_view_audit(at);`);
  ensurePeopleSchema(db);
  ensureBrainSchema(db);
  ensureDirectiveSchema(db);
  ensureManualTableDeletionSchema(db);
  ensureDispositionSchema(db);
  ensurePrivateReviewSchema(db);
  ensureTacticSchema(db);
  installPlaybookSourceTriggers(db, 'core');
  db.exec(`CREATE TABLE IF NOT EXISTS coach_knowledge_snapshot (
    id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_fact_segments (
    tenant TEXT NOT NULL, corp TEXT NOT NULL, customer TEXT NOT NULL, material TEXT NOT NULL,
    part INTEGER NOT NULL, hash TEXT NOT NULL, rule TEXT NOT NULL, status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, lease TEXT, error TEXT,
    PRIMARY KEY(tenant,corp,customer,material,part,hash,rule)
  );
  CREATE TABLE IF NOT EXISTS customer_facts (
    tenant TEXT NOT NULL, corp TEXT NOT NULL, customer TEXT NOT NULL, id TEXT NOT NULL,
    field TEXT NOT NULL, value TEXT NOT NULL, quote TEXT NOT NULL, speaker TEXT NOT NULL,
    source TEXT NOT NULL, source_version TEXT NOT NULL, occurred_at TEXT NOT NULL, detail TEXT NOT NULL,
    rule TEXT NOT NULL, confirmed INTEGER NOT NULL, status TEXT NOT NULL, decision TEXT,
    reviewer TEXT, request_id TEXT, request_version TEXT, changed INTEGER, previous TEXT,
    PRIMARY KEY(tenant,corp,customer,id), UNIQUE(tenant,corp,customer,reviewer,request_id)
  );
  CREATE INDEX IF NOT EXISTS fact_customer ON customer_facts(customer);
  CREATE INDEX IF NOT EXISTS segment_customer ON customer_fact_segments(customer);
  CREATE TRIGGER IF NOT EXISTS customer_facts_delete AFTER DELETE ON customers BEGIN
    DELETE FROM customer_fact_segments WHERE customer=OLD.id;
    DELETE FROM customer_facts WHERE customer=OLD.id;
  END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS coach_chat_turns (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, person_id TEXT NOT NULL, binding_id INTEGER,
    customer_id TEXT, conversation_id TEXT NOT NULL, request_key TEXT NOT NULL UNIQUE,
    input_hash TEXT NOT NULL, at INTEGER NOT NULL, lease TEXT, body TEXT CHECK(json_valid(body)),
    CHECK((body IS NULL) = (lease IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS coach_chat_owner ON coach_chat_turns(scope, conversation_id, id);
  CREATE INDEX IF NOT EXISTS coach_chat_expiry ON coach_chat_turns(at);
  CREATE INDEX IF NOT EXISTS coach_chat_customer ON coach_chat_turns(customer_id);
  CREATE INDEX IF NOT EXISTS coach_chat_person ON coach_chat_turns(person_id,binding_id);
  CREATE UNIQUE INDEX IF NOT EXISTS coach_chat_running ON coach_chat_turns(conversation_id) WHERE body IS NULL;
  CREATE TRIGGER IF NOT EXISTS coach_chat_transfer AFTER UPDATE ON customers
  WHEN OLD.owner_id IS NOT NEW.owner_id OR NEW.body->>'$.wecom.removed'=1
    OR NEW.body->>'$.crmV2.contactRestricted'=1 OR OLD.body->>'$.tenantKey' IS NOT NEW.body->>'$.tenantKey'
  BEGIN DELETE FROM coach_chat_turns WHERE customer_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS coach_chat_delete AFTER DELETE ON customers
  BEGIN DELETE FROM coach_chat_turns WHERE customer_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS coach_chat_offboard AFTER UPDATE ON people
  WHEN NEW.status!='active' OR OLD.sales_epoch IS NOT NEW.sales_epoch OR OLD.feishu_tenant IS NOT NEW.feishu_tenant
  BEGIN DELETE FROM coach_chat_turns WHERE person_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS coach_chat_person_delete AFTER DELETE ON people
  BEGIN DELETE FROM coach_chat_turns WHERE person_id=OLD.id; END;`);
  ensureFeishuCardEvents(db);
  ensureFeishuBotEvents(db);
  ensureNotificationMutes(db);
  db.exec(`CREATE TABLE IF NOT EXISTS moments_checkins (
    id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, person_id TEXT NOT NULL,
    column_key TEXT NOT NULL CHECK(column_key IN ('video_forward','case','insight','daily')),
    posted_at INTEGER NOT NULL, undone_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS moments_person_posts ON moments_checkins(tenant_key,person_id,posted_at)
    WHERE undone_at IS NULL;
  CREATE TABLE IF NOT EXISTS moments_nurture (
    tenant_key TEXT NOT NULL, person_id TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER NOT NULL,
    PRIMARY KEY(tenant_key,person_id)
  ) WITHOUT ROWID;`);
  const migration = 'handoff-packets-v1';
  if (!db.prepare('SELECT 1 FROM workbench_migrations WHERE name=?').get(migration)) {
    db.exec(`CREATE TABLE handoff_packets (
      id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, version INTEGER NOT NULL, idempotency_key TEXT NOT NULL,
      body TEXT NOT NULL CHECK(json_valid(body)), created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(customer_id, version), UNIQUE(customer_id, idempotency_key)
    )`);
    db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run(migration, new Date().toISOString());
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('handoff_packets') WHERE name='input_hash'").get()) {
    db.exec('ALTER TABLE handoff_packets ADD COLUMN input_hash TEXT');
  }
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

export function ensureMobileSessionIndex(db) {
  const name = 'mobile-session-index-v1';
  const completed = db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?');
  if (completed.get(name)) return;
  immediate(db, () => {
    if (completed.get(name)) return;
    const selectSessions = (doc, source = '') => `SELECT s.value ->> '$.tokenHash', ${doc}.key, s.value ->> '$.bindingId'
      FROM ${source}json_each(${doc}.body, '$.mobileSessions') s
      WHERE ${doc}.namespace = 'sales-accounts' AND s.type = 'object' AND json_type(s.value, '$.tokenHash') = 'text'`;
    db.exec(`CREATE TABLE mobile_session_index (
        token_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL, binding_id INTEGER
      ) WITHOUT ROWID;
      CREATE INDEX mobile_session_person ON mobile_session_index(person_id);
      CREATE TABLE mobile_session_denials (
        token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, code TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX mobile_denial_expiry ON mobile_session_denials(expires_at);
      CREATE TRIGGER mobile_session_insert AFTER INSERT ON documents WHEN NEW.namespace = 'sales-accounts'
      BEGIN
        DELETE FROM mobile_session_index WHERE person_id = NEW.key;
        INSERT INTO mobile_session_index ${selectSessions('NEW')};
      END;
      CREATE TRIGGER mobile_session_update AFTER UPDATE ON documents
        WHEN OLD.namespace = 'sales-accounts' OR NEW.namespace = 'sales-accounts'
      BEGIN
        DELETE FROM mobile_session_index WHERE OLD.namespace = 'sales-accounts' AND person_id = OLD.key;
        INSERT INTO mobile_session_index ${selectSessions('NEW')};
      END;
      CREATE TRIGGER mobile_session_delete AFTER DELETE ON documents WHEN OLD.namespace = 'sales-accounts'
      BEGIN
        DELETE FROM mobile_session_index WHERE person_id = OLD.key;
      END;
      INSERT INTO mobile_session_index ${selectSessions('d', 'documents d, ')};`);
    db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run(name, new Date().toISOString());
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
