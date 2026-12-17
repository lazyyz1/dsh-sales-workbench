export function ensureNotificationMutes(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notification_mutes (
    tenant_key TEXT NOT NULL, layer TEXT NOT NULL CHECK (layer IN ('tenant','team')),
    scope TEXT NOT NULL CHECK (scope IN ('global','owner','customer')), target_key TEXT NOT NULL,
    owner_fence TEXT NOT NULL DEFAULT '', muted_at INTEGER NOT NULL, muted_until INTEGER NOT NULL,
    muted_by TEXT NOT NULL, muted_reason TEXT NOT NULL, ended_at INTEGER, end_kind TEXT,
    resume_floor_at INTEGER, revision INTEGER NOT NULL, source_event_id TEXT, last_command_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, layer, scope, target_key)
  );
  CREATE TABLE IF NOT EXISTS notification_mute_floors (
    tenant_key TEXT NOT NULL, layer TEXT NOT NULL, scope TEXT NOT NULL, target_key TEXT NOT NULL,
    owner_fence TEXT NOT NULL, resume_floor_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, layer, scope, target_key, owner_fence)
  );`);
}
