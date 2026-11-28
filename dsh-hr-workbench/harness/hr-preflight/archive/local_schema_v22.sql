ALTER TABLE hr_ai_reviews RENAME COLUMN kind TO legacy_kind;
ALTER TABLE hr_ai_reviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'tasks'
    CHECK(kind IN ('tasks', 'onboarding', 'contract_template'));
UPDATE hr_ai_reviews SET kind = legacy_kind;
ALTER TABLE hr_ai_reviews DROP COLUMN legacy_kind;

CREATE TABLE hr_ai_template_publications (
    review_id TEXT PRIMARY KEY REFERENCES hr_ai_reviews(id),
    template_id TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('upload', 'document', 'template')),
    source_id TEXT,
    source_revision INTEGER,
    source_sha256 TEXT NOT NULL,
    template_sha256 TEXT NOT NULL,
    FOREIGN KEY(template_id, template_version) REFERENCES template_versions(template_id, version)
);
