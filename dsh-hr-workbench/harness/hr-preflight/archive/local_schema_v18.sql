ALTER TABLE employee_imports ADD COLUMN deleted_at TEXT;

CREATE TABLE feishu_roster_exports (
    employee_id TEXT NOT NULL REFERENCES employees(id),
    source_key TEXT NOT NULL,
    employee_revision INTEGER NOT NULL,
    exported_at TEXT NOT NULL,
    PRIMARY KEY (employee_id, source_key)
);
