ALTER TABLE roster_runs RENAME TO roster_runs_v10;
CREATE TABLE roster_runs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('reading','preview','applied','failed','cancelled','superseded','expired')),
    kind TEXT NOT NULL CHECK(kind IN ('manual','scheduled','check')),
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    config_revision INTEGER NOT NULL,
    payload BLOB NOT NULL,
    message TEXT NOT NULL DEFAULT ''
);
INSERT INTO roster_runs SELECT id,status,kind,actor_id,created_at,finished_at,config_revision,payload,message FROM roster_runs_v10;
DROP TABLE roster_runs_v10;
CREATE UNIQUE INDEX roster_one_read ON roster_runs(status) WHERE status = 'reading';
