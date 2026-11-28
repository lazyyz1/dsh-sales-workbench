CREATE TABLE hr_ai_reviews (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  login_hash TEXT NOT NULL,
  access_revision TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'cancelled', 'expired', 'stale')),
  expires_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  receipt TEXT,
  UNIQUE (session_id, turn)
);
