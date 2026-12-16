import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';
import { FRIEND_STATUSES, PUBLISH_STATUSES } from '../shared/contracts.mjs';
import { newFriendNoticeKey } from '../../wecom-new-friend-notices.mjs';

const receiptTable = `CREATE TABLE IF NOT EXISTS publish_receipts (
  op_key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bitable_create','bitable_update','group_notice')),
  corp_id TEXT NOT NULL, customer_id TEXT NOT NULL, external_userid TEXT NOT NULL, target_key TEXT NOT NULL,
  feishu_record_id TEXT, feishu_msg_id TEXT, idempotency_uuid TEXT, first_attempt_at INTEGER,
  lease_generation INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER,
  next_attempt_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('sending','cancelled','${PUBLISH_STATUSES.join("','")}')),
  last_error TEXT, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL,
  awaiting_enrichment INTEGER NOT NULL DEFAULT 0, ledger_version INTEGER NOT NULL DEFAULT 0
)`;

export function prefixHash(previous, seq, eventKey) {
  return createHash('sha256').update((previous || 'GENESIS') + '|' + seq + '|' + eventKey).digest('hex');
}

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
        ${receiptTable};
        CREATE INDEX IF NOT EXISTS publish_due ON publish_receipts(status,next_attempt_at);
        CREATE INDEX IF NOT EXISTS publish_customer ON publish_receipts(corp_id,customer_id,kind);
        CREATE TABLE IF NOT EXISTS intake_customer_state (
          corp_id TEXT NOT NULL, external_id TEXT NOT NULL, primary_owner TEXT, ledger_version INTEGER NOT NULL,
          updated_at TEXT NOT NULL, PRIMARY KEY(corp_id,external_id)
        );
        CREATE TABLE IF NOT EXISTS publisher_authority (
          corp_id TEXT NOT NULL, target_key TEXT NOT NULL, owner TEXT NOT NULL, updated_at INTEGER NOT NULL,
          PRIMARY KEY(corp_id,target_key)
        );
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
        intake_ledger: { enrichment_failures: 'INTEGER NOT NULL DEFAULT 0', needs_enrichment: 'INTEGER NOT NULL DEFAULT 0',
          remark: 'TEXT', profile_version: 'INTEGER NOT NULL DEFAULT 0', time_provisional: 'INTEGER NOT NULL DEFAULT 0' },
        intake_events: { primary_owner_userid: 'TEXT', other_active_followers: 'INTEGER', prefix_hash: "TEXT NOT NULL DEFAULT ''", state_changed: 'INTEGER NOT NULL DEFAULT 1',
          event_version: 'INTEGER NOT NULL DEFAULT 1', add_way: 'INTEGER', time_provisional: 'INTEGER NOT NULL DEFAULT 0' },
        intake_customer_state: { last_published_owner: "TEXT NOT NULL DEFAULT ''" },
        publish_receipts: { awaiting_enrichment: 'INTEGER NOT NULL DEFAULT 0', ledger_version: 'INTEGER NOT NULL DEFAULT 0', lease_generation: 'INTEGER NOT NULL DEFAULT 0', claimed_at: 'INTEGER' },
      })) {
        const names = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(row => row.name));
        for (const [name, definition] of Object.entries(columns)) {
          if (names.has(name)) continue;
          db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + definition);
          if (name === 'awaiting_enrichment') {
            db.exec(`UPDATE publish_receipts AS r SET awaiting_enrichment=1 WHERE kind='group_notice'
              AND first_attempt_at IS NULL AND status IN ('pending','sending') AND EXISTS (
                SELECT 1 FROM intake_ledger l JOIN wecom_corps c USING(corp_id)
                WHERE l.corp_id=r.corp_id AND l.external_userid=r.external_userid AND l.needs_enrichment=1
                AND l.follow_userid=json_extract(r.payload_json,'$.followUserId')
                AND l.relation_epoch=json_extract(r.payload_json,'$.relationEpoch')
                AND EXISTS (SELECT 1 FROM json_each(c.business_line_routes_json,'$.deptName')))`);
          }
        }
      }
      const receiptDDL = db.prepare("SELECT sql FROM sqlite_schema WHERE name='publish_receipts'").get().sql;
      if (!receiptDDL.includes("'cancelled'")) {
        // SQLite CHECK constraints require a table rebuild. Preserve queue order and indexes.
        const columns = db.prepare('PRAGMA table_info(publish_receipts)').all().map(c => c.name).join(',');
        const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='publish_receipts' AND type='index' AND sql IS NOT NULL").all();
        db.exec(`ALTER TABLE publish_receipts RENAME TO old_publish_receipts;
          ${receiptTable};
          INSERT INTO publish_receipts(rowid,${columns}) SELECT rowid,${columns} FROM old_publish_receipts;
          DROP TABLE old_publish_receipts;`);
        for (const index of indexes) db.exec(index.sql);
        const updateKey = db.prepare('UPDATE publish_receipts SET idempotency_uuid=? WHERE op_key=?');
        const unattempted = db.prepare(`SELECT op_key,target_key,customer_id FROM publish_receipts WHERE kind='group_notice'
          AND first_attempt_at IS NULL AND attempts=0 AND status IN ('pending','sending')`);
        for (const row of unattempted.iterate()) updateKey.run(newFriendNoticeKey(row.target_key, row.customer_id), row.op_key);
      }
      db.exec(`UPDATE publish_receipts AS r SET status='cancelled',awaiting_enrichment=0,
        last_error='relation_ended_before_enrichment' WHERE kind='group_notice' AND status='pending' AND awaiting_enrichment=1
        AND NOT EXISTS (SELECT 1 FROM intake_ledger l WHERE l.corp_id=r.corp_id AND l.external_userid=r.external_userid
          AND l.follow_userid=json_extract(r.payload_json,'$.followUserId')
          AND l.relation_epoch=json_extract(r.payload_json,'$.relationEpoch') AND l.friend_status='active')`);
      // Resume only never-attempted v2 notices from the same still-active relation.
      db.exec(`UPDATE intake_ledger AS l SET needs_enrichment=1 WHERE friend_status='active'
        AND needs_enrichment=0 AND EXISTS (SELECT 1 FROM publish_receipts r WHERE r.corp_id=l.corp_id
        AND r.external_userid=l.external_userid AND r.kind='group_notice' AND r.status='pending'
        AND r.awaiting_enrichment=1 AND r.first_attempt_at IS NULL AND json_extract(r.payload_json,'$.eventVersion')=2
        AND json_extract(r.payload_json,'$.followUserId')=l.follow_userid
        AND json_extract(r.payload_json,'$.relationEpoch')=l.relation_epoch)`);
      if (db.prepare("SELECT 1 FROM intake_events WHERE prefix_hash='' LIMIT 1").get()) {
        db.exec('DROP TRIGGER events_no_update');
        const save = db.prepare('UPDATE intake_events SET prefix_hash=? WHERE seq=?');
        let previous = '';
        for (const row of db.prepare('SELECT seq,event_key FROM intake_events ORDER BY seq').iterate()) {
          previous = prefixHash(previous, row.seq, row.event_key);
          save.run(previous, row.seq);
        }
        db.exec(`CREATE TRIGGER events_no_update BEFORE UPDATE ON intake_events
          BEGIN SELECT RAISE(ABORT,'intake_events is append-only'); END`);
      }
      db.exec(`INSERT OR IGNORE INTO intake_customer_state(corp_id,external_id,primary_owner,ledger_version,updated_at)
        SELECT corp_id,external_userid,(SELECT follow_userid FROM intake_ledger a
          WHERE a.corp_id=l.corp_id AND a.external_userid=l.external_userid AND a.friend_status='active'
          ORDER BY entered_at,follow_userid LIMIT 1),0,max(updated_at)
        FROM intake_ledger l GROUP BY corp_id,external_userid;
        UPDATE intake_customer_state AS s SET last_published_owner=coalesce(nullif(primary_owner,''),
          (SELECT follow_userid FROM intake_events e WHERE e.corp_id=s.corp_id AND e.external_userid=s.external_id
            AND type='owner_changed' AND state_changed=1 ORDER BY seq DESC LIMIT 1),
          (SELECT follow_userid FROM intake_ledger l WHERE l.corp_id=s.corp_id AND l.external_userid=s.external_id
            AND entered_at IS NOT NULL ORDER BY (friend_status='active') DESC,entered_at ASC,follow_userid ASC LIMIT 1),'')
          WHERE last_published_owner='';
        UPDATE intake_customer_state SET primary_owner='' WHERE primary_owner IS NULL;
        CREATE INDEX IF NOT EXISTS publish_serial ON publish_receipts(corp_id,target_key,external_userid,status,next_attempt_at)`);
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
