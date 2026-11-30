ALTER TABLE hr_ai_reviews RENAME COLUMN kind TO legacy_kind;
ALTER TABLE hr_ai_reviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'tasks'
    CHECK(kind IN ('tasks','onboarding','contract_template','maintenance','cloud','document','word_archive'));
UPDATE hr_ai_reviews SET kind = legacy_kind;
ALTER TABLE hr_ai_reviews DROP COLUMN legacy_kind;

ALTER TABLE hr_word_drafts ADD COLUMN employee_id TEXT REFERENCES employees(id);
ALTER TABLE hr_word_drafts ADD COLUMN edit_state BLOB;

UPDATE hr_word_drafts
SET employee_id = (
    SELECT e.id
    FROM audit AS a
    JOIN employees AS e ON e.id = json_extract(a.details, '$.employee_id')
    WHERE a.action = 'hr.document.draft' AND a.entity_id = hr_word_drafts.id
    ORDER BY a.at DESC LIMIT 1
);

CREATE TABLE hr_word_archive_previews (
    id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES hr_word_drafts(id) ON DELETE CASCADE,
    contents BLOB NOT NULL,
    sha256 TEXT NOT NULL,
    sensitive INTEGER NOT NULL CHECK(sensitive IN (0, 1)),
    mode TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    receipt BLOB
);
CREATE INDEX hr_word_archive_previews_expiry ON hr_word_archive_previews(expires_at);
