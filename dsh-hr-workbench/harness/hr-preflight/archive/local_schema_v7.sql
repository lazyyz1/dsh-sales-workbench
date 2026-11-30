CREATE TABLE roster_links (
    employee_id TEXT PRIMARY KEY REFERENCES employees(id),
    source_key TEXT NOT NULL,
    source_user_id TEXT NOT NULL,
    synced_at TEXT NOT NULL,
    UNIQUE(source_key, source_user_id)
);
CREATE TABLE roster_runs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('reading','preview','applied','failed','cancelled')),
    kind TEXT NOT NULL CHECK(kind IN ('manual','scheduled','check')),
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    config_revision INTEGER NOT NULL,
    payload BLOB NOT NULL,
    message TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX roster_one_read ON roster_runs(status) WHERE status = 'reading';
CREATE TABLE roster_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    revision INTEGER NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('pilot','all')),
    pilot TEXT NOT NULL,
    schedule_enabled INTEGER NOT NULL DEFAULT 0,
    schedule_hour INTEGER NOT NULL DEFAULT 2 CHECK(schedule_hour BETWEEN 0 AND 23),
    max_auto_changes INTEGER NOT NULL DEFAULT 20 CHECK(max_auto_changes BETWEEN 1 AND 10000),
    schedule_day TEXT NOT NULL DEFAULT '',
    verified_revision INTEGER
);
