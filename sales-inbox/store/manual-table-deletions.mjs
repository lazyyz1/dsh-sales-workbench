import { randomUUID } from 'node:crypto';

// No customer FK. The intent and the remote receipt must outlive the local row.
export function ensureManualTableDeletionSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS manual_table_deletions (
    customer_id TEXT NOT NULL, tenant_key TEXT NOT NULL, target_fingerprint TEXT NOT NULL,
    base_id TEXT NOT NULL, table_id TEXT NOT NULL, field_map_json TEXT NOT NULL CHECK(json_valid(field_map_json)),
    record_id TEXT, status TEXT NOT NULL CHECK(status IN ('awaiting_create','pending_locate',
      'pending_delete','deleting','deleted','unknown','manual_review')),
    attempts INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until INTEGER, next_attempt_at INTEGER,
    created_at INTEGER NOT NULL, row_created_at INTEGER, last_error TEXT, last_feishu_code INTEGER,
    updated_at INTEGER NOT NULL, PRIMARY KEY(customer_id, target_fingerprint)
  );
  CREATE INDEX IF NOT EXISTS manual_table_deletions_due ON manual_table_deletions(next_attempt_at)
    WHERE next_attempt_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS manual_table_deletions_leases ON manual_table_deletions(lease_until)
    WHERE status='deleting';`);
}

export function createManualTableDeletions(storage, now = Date.now) {
  const write = work => storage.transaction(() => storage.read(work));
  if (!storage.readOnly) write(ensureManualTableDeletionSchema);

  function enqueue(id, tenant, config, key, { recordId, createdAt, awaitingUntil, locateAfter }) {
    const at = now();
    const status = awaitingUntil ? 'awaiting_create' : recordId ? 'pending_delete' : 'pending_locate';
    return write(db => db.prepare(`INSERT INTO manual_table_deletions
      (customer_id,tenant_key,target_fingerprint,base_id,table_id,field_map_json,record_id,
       status,next_attempt_at,created_at,row_created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(customer_id,target_fingerprint) DO NOTHING`)
      .run(id, tenant, key, config.base, config.table, JSON.stringify(config.fieldMap || {}),
        recordId ?? null, status, awaitingUntil || locateAfter || at, at, createdAt ?? null, at).changes);
  }

  const get = (id, key) => storage.read(db => db.prepare(`SELECT * FROM manual_table_deletions
    WHERE customer_id=? AND target_fingerprint=?`).get(id, key));

  // A late create invalidates an overlapping search, even across processes.
  // Never lift a manual block automatically.
  function bind(id, key, recordId) {
    const at = now();
    return write(db => db.prepare(`UPDATE manual_table_deletions SET record_id=?,row_created_at=?,updated_at=?,
      status=CASE WHEN status='manual_review' THEN status ELSE 'pending_delete' END,
      next_attempt_at=CASE WHEN status='manual_review' THEN NULL ELSE ? END, lease_token=NULL,lease_until=NULL
      WHERE customer_id=? AND target_fingerprint=?`).run(recordId, at, at, at, id, key).changes);
  }

  function due(id) {
    const at = now();
    return storage.read(db => db.prepare(`SELECT customer_id,target_fingerprint FROM manual_table_deletions
      WHERE (next_attempt_at<=? OR (status='deleting' AND lease_until<=?))
      ${id ? 'AND customer_id=?' : ''} ORDER BY coalesce(next_attempt_at,lease_until),created_at LIMIT 20`)
      .all(at, at, ...(id ? [id] : [])));
  }

  function expire(db, row, at) {
    return db.prepare(`UPDATE manual_table_deletions SET status='unknown',lease_token=NULL,lease_until=NULL,
      next_attempt_at=?,updated_at=?,last_error='删除租约过期，待核对'
      WHERE customer_id=? AND target_fingerprint=? AND lease_token=? AND lease_until<=?`)
      .run(at, at, row.customer_id, row.target_fingerprint, row.lease_token, at).changes;
  }

  function claim({ customer_id: id, target_fingerprint: key }) {
    return write(db => {
      const at = now(), row = get(id, key);
      if (row.status === 'deleting') {
        if (row.lease_until <= at) expire(db, row, at);
        return;
      }
      if (row.next_attempt_at == null || row.next_attempt_at > at) return;
      const token = randomUUID();
      db.prepare(`UPDATE manual_table_deletions SET status='deleting',attempts=attempts+1,
        lease_token=?,lease_until=?,next_attempt_at=NULL,updated_at=?
        WHERE customer_id=? AND target_fingerprint=?`).run(token, at + 120_000, at, id, key);
      return { ...row, attempts: row.attempts + 1, lease_token: token };
    });
  }

  // Persist the exact row before DELETE, so a crash cannot lose a newly located id.
  function located(row, recordId) {
    return write(db => db.prepare(`UPDATE manual_table_deletions SET record_id=?,updated_at=?
      WHERE customer_id=? AND target_fingerprint=? AND lease_token=? AND lease_until>?`)
      .run(recordId, now(), row.customer_id, row.target_fingerprint, row.lease_token, now()).changes);
  }

  function finish(row, status, { error = null, code = null, next = null } = {}) {
    return write(db => {
      const at = now();
      if (expire(db, row, at)) return 0;
      return db.prepare(`UPDATE manual_table_deletions SET status=?,last_error=?,last_feishu_code=?,
        next_attempt_at=?,updated_at=?,lease_token=NULL,lease_until=NULL
        WHERE customer_id=? AND target_fingerprint=? AND status='deleting' AND lease_token=?`)
        .run(status, error, code, next, at, row.customer_id, row.target_fingerprint, row.lease_token).changes;
    });
  }

  function summary() {
    return storage.read(db => {
      if (storage.readOnly && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='manual_table_deletions'").get()) return {};
      return Object.fromEntries(db.prepare('SELECT status,count(*) AS n FROM manual_table_deletions GROUP BY status')
        .all().map(row => [row.status, row.n]));
    });
  }
  return { enqueue, get, bind, due, claim, located, finish, summary };
}
