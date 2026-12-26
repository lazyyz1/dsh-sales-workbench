export function ensureDispositionSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_customer_dispositions (
      id TEXT PRIMARY KEY NOT NULL,
      tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
      acquisition_ref TEXT NOT NULL, owner_relation_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('waived','resumed')),
      reason_code TEXT NOT NULL CHECK (reason_code IN ('wrong_contact','non_buyer','duplicate_intake','no_need_now')),
      note TEXT NOT NULL DEFAULT '', marked_by TEXT NOT NULL, marked_at INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      resumed_at INTEGER, resumed_by TEXT, resume_reason TEXT, updated_at INTEGER NOT NULL,
      UNIQUE (tenant_key, corp_id, customer_id, acquisition_ref, owner_relation_version)
    );
    CREATE INDEX IF NOT EXISTS disposition_scope ON sales_customer_dispositions(tenant_key,corp_id,customer_id,status);
    CREATE INDEX IF NOT EXISTS disposition_customer ON sales_customer_dispositions(customer_id);
    CREATE TRIGGER IF NOT EXISTS disposition_customer_deleted AFTER DELETE ON customers
      BEGIN DELETE FROM sales_customer_dispositions WHERE customer_id=OLD.id; END;

    CREATE TABLE IF NOT EXISTS sales_customer_disposition_audit (
      id INTEGER PRIMARY KEY, disposition_id TEXT NOT NULL,
      tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
      acquisition_ref TEXT NOT NULL, owner_relation_version TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('waive','resume','auto_resume')),
      reason_code TEXT NOT NULL, resume_reason TEXT, note TEXT NOT NULL DEFAULT '',
      actor_id TEXT NOT NULL, at INTEGER NOT NULL, version INTEGER NOT NULL,
      UNIQUE (disposition_id, version)
    );
    CREATE TRIGGER IF NOT EXISTS disposition_audit_no_update BEFORE UPDATE ON sales_customer_disposition_audit
      BEGIN SELECT RAISE(ABORT,'immutable disposition audit'); END;
    CREATE TRIGGER IF NOT EXISTS disposition_audit_no_delete BEFORE DELETE ON sales_customer_disposition_audit
      BEGIN SELECT RAISE(ABORT,'immutable disposition audit'); END;
    -- SQLite REPLACE 可以绕过普通删除触发器，按主键和版本同时拦截。
    CREATE TRIGGER IF NOT EXISTS disposition_audit_no_replace BEFORE INSERT ON sales_customer_disposition_audit
      WHEN EXISTS (SELECT 1 FROM sales_customer_disposition_audit WHERE id=NEW.id
        OR (disposition_id=NEW.disposition_id AND version=NEW.version))
      BEGIN SELECT RAISE(ABORT,'immutable disposition audit'); END;
  `);
}
