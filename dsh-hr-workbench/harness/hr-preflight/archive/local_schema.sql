CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    profile TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    employee_id TEXT REFERENCES employees(id),
    dedupe_key TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    source TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    saved_by TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    voided_at TEXT,
    contents BLOB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS documents_active_dedupe ON documents(dedupe_key) WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS documents_employee ON documents(employee_id, saved_at) WHERE voided_at IS NULL;

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    employee_id TEXT REFERENCES employees(id),
    owner_id TEXT NOT NULL,
    due_date TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    completed_by TEXT,
    completed_at TEXT,
    revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    usage TEXT NOT NULL,
    extension TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS template_versions (
    template_id TEXT NOT NULL REFERENCES templates(id),
    version INTEGER NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    contents BLOB NOT NULL,
    PRIMARY KEY (template_id, version)
);

CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    title TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    at TEXT NOT NULL,
    details TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workbench_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
