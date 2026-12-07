import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';
import { FRIEND_STATUSES, PUBLISH_STATUSES } from '../shared/contracts.mjs';

export function immediate(db, fn) {
  if (types.isAsyncFunction(fn)) throw new TypeError('SQLite transaction must be synchronous');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    if (typeof result?.then === 'function') throw new TypeError('SQLite transaction returned a Promise');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openIntakeDatabase(file = 'intake-master.sqlite') {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON');
    immediate(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wecom_corps (
          corp_id TEXT PRIMARY KEY, name TEXT, agent_id TEXT, secret_enc TEXT, callback_token_enc TEXT,
          aes_key_enc TEXT, feishu_app_id TEXT, feishu_app_secret_enc TEXT, feishu_base TEXT,
          feishu_table TEXT, feishu_chat_id TEXT, business_line_routes_json TEXT, cutoff_at TEXT,
          status TEXT NOT NULL DEFAULT 'active', poll_interval_sec INTEGER NOT NULL DEFAULT 60,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS intake_ledger (
          corp_id TEXT NOT NULL, external_userid TEXT NOT NULL, follow_userid TEXT NOT NULL,
          customer_id TEXT NOT NULL, relation_epoch INTEGER NOT NULL DEFAULT 1, customer_name TEXT,
          follow_name_snapshot TEXT, dept_name TEXT, add_way INTEGER DEFAULT 0, state_code TEXT,
          entered_at TEXT, friend_status TEXT NOT NULL CHECK(friend_status IN ('${FRIEND_STATUSES.join("','")}')),
          deleted_by TEXT, deleted_at TEXT, last_observed_at TEXT, updated_at TEXT NOT NULL,
          needs_enrichment INTEGER NOT NULL DEFAULT 0, remark TEXT, profile_version INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(corp_id, external_userid, follow_userid)
        );
        CREATE INDEX IF NOT EXISTS ledger_customer ON intake_ledger(corp_id,customer_id);
        CREATE TABLE IF NOT EXISTS intake_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT UNIQUE NOT NULL, corp_id TEXT NOT NULL,
          customer_id TEXT NOT NULL, external_userid TEXT NOT NULL, follow_userid TEXT NOT NULL,
          prev_follow_userid TEXT, relation_epoch INTEGER NOT NULL, customer_name TEXT,
          follow_name_snapshot TEXT, dept_name TEXT, entered_at TEXT, type TEXT NOT NULL, source TEXT,
          state_code TEXT, occurred_at TEXT NOT NULL, created_at TEXT NOT NULL, state_changed INTEGER NOT NULL DEFAULT 1
        );
        CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON intake_events
          BEGIN SELECT RAISE(ABORT,'intake_events is append-only'); END;
        CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON intake_events
          BEGIN SELECT RAISE(ABORT,'intake_events is append-only'); END;
        CREATE TABLE IF NOT EXISTS publish_receipts (
          op_key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bitable_create','bitable_update','group_notice')),
          corp_id TEXT NOT NULL, customer_id TEXT NOT NULL, external_userid TEXT NOT NULL, target_key TEXT NOT NULL,
          feishu_record_id TEXT, feishu_msg_id TEXT, idempotency_uuid TEXT, first_attempt_at INTEGER,
          lease_generation INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER,
          next_attempt_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL CHECK(status IN ('sending','${PUBLISH_STATUSES.join("','")}')),
          last_error TEXT, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS publish_due ON publish_receipts(status,next_attempt_at);
        CREATE INDEX IF NOT EXISTS publish_customer ON publish_receipts(corp_id,customer_id,kind);
        CREATE TABLE IF NOT EXISTS host_forward_queue (
          event_id TEXT PRIMARY KEY, corp_id TEXT NOT NULL, event_type TEXT NOT NULL, member_id TEXT NOT NULL,
          occurred INTEGER NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, last_error TEXT, updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS directory_due ON host_forward_queue(status,next_attempt_at);
        CREATE TABLE IF NOT EXISTS ignored_members (
          corp_id TEXT NOT NULL, userid TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL, PRIMARY KEY(corp_id,userid)
        );
        CREATE TABLE IF NOT EXISTS master_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `);
      for (const [table, columns] of Object.entries({
        intake_ledger: { needs_enrichment: 'INTEGER NOT NULL DEFAULT 0', remark: 'TEXT', profile_version: 'INTEGER NOT NULL DEFAULT 0' },
        intake_events: { state_changed: 'INTEGER NOT NULL DEFAULT 1' },
        publish_receipts: { lease_generation: 'INTEGER NOT NULL DEFAULT 0', claimed_at: 'INTEGER' },
      })) {
        const names = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(row => row.name));
        for (const [name, definition] of Object.entries(columns)) {
          if (!names.has(name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + definition);
        }
      }
      db.exec('CREATE TABLE IF NOT EXISTS intake_deliveries(event_key TEXT PRIMARY KEY)');
      const init = db.prepare('INSERT OR IGNORE INTO master_meta(key,value) VALUES (?,?)');
      init.run('instance_epoch', randomUUID());
      init.run('poll_missing_counts', '{}');
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
