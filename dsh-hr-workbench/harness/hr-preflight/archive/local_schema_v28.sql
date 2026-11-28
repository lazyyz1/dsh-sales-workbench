CREATE TABLE hr_word_drafts (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    turn INTEGER NOT NULL,
    item_index INTEGER NOT NULL,
    request_hash TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    template_id TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    contents BLOB NOT NULL,
    sha256 TEXT NOT NULL,
    sensitive INTEGER NOT NULL CHECK(sensitive IN (0, 1)),
    expires_at INTEGER NOT NULL,
    UNIQUE (session_id, turn, item_index),
    FOREIGN KEY (template_id, template_version) REFERENCES template_versions(template_id, version)
);
CREATE INDEX hr_word_drafts_expiry ON hr_word_drafts(expires_at);
