ALTER TABLE auth_sessions ADD COLUMN remember_until REAL;

CREATE TABLE feishu_document_grants (
    identity_key TEXT PRIMARY KEY,
    credentials BLOB NOT NULL,
    version TEXT NOT NULL
);
