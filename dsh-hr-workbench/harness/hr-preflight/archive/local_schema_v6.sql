CREATE TABLE access_accounts (
    open_id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'reviewer', 'staff')),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE auth_sessions (
    token_hash TEXT PRIMARY KEY,
    open_id TEXT NOT NULL REFERENCES access_accounts(open_id),
    expires_at REAL NOT NULL
);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);
