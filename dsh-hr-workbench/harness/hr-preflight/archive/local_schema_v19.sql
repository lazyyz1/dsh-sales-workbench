ALTER TABLE employees ADD COLUMN voided_at TEXT;
ALTER TABLE employees ADD COLUMN voided_by TEXT;
ALTER TABLE employees ADD COLUMN void_reason TEXT;

CREATE TABLE roster_field_reviews (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES employees(id),
    source_key TEXT NOT NULL,
    source_user_id TEXT NOT NULL,
    field TEXT NOT NULL,
    values_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'feishu', 'local', 'superseded')),
    reusable INTEGER NOT NULL DEFAULT 0,
    observed_at TEXT NOT NULL,
    deferred_at TEXT,
    deferred_by TEXT,
    decided_at TEXT,
    decided_by TEXT
);
CREATE UNIQUE INDEX roster_field_reviews_pending ON roster_field_reviews(source_key, source_user_id, field) WHERE status='pending';
CREATE INDEX roster_field_reviews_history ON roster_field_reviews(source_key, source_user_id, field, observed_at DESC, id DESC);

CREATE TABLE roster_field_baselines (
    source_key TEXT NOT NULL,
    source_user_id TEXT NOT NULL,
    field TEXT NOT NULL,
    confirmed_value TEXT NOT NULL,
    PRIMARY KEY (source_key, source_user_id, field)
);

UPDATE roster_runs SET status='superseded', message='同步规则已更新，请重新读取花名册' WHERE status='preview';
