ALTER TABLE hr_ai_reviews RENAME COLUMN kind TO legacy_kind;
ALTER TABLE hr_ai_reviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'tasks'
    CHECK(kind IN ('tasks','onboarding','contract_template','maintenance','cloud','document'));
UPDATE hr_ai_reviews SET kind = legacy_kind;
ALTER TABLE hr_ai_reviews DROP COLUMN legacy_kind;

ALTER TABLE documents ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0 CHECK(sensitive IN (0, 1));

CREATE TABLE template_field_sets (
    template_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    fields TEXT NOT NULL,
    residue_hashes TEXT NOT NULL,
    has_images INTEGER NOT NULL CHECK(has_images IN (0, 1)),
    PRIMARY KEY (template_id, version),
    FOREIGN KEY (template_id, version) REFERENCES template_versions(template_id, version)
);

CREATE TABLE hr_generated_documents (
    id TEXT PRIMARY KEY,
    review_id TEXT NOT NULL UNIQUE REFERENCES hr_ai_reviews(id),
    template_id TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    employee_id TEXT REFERENCES employees(id),
    archive_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    subject_name BLOB,
    contents BLOB,
    sha256 TEXT NOT NULL,
    sensitive INTEGER NOT NULL CHECK(sensitive IN (0, 1)),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at INTEGER,
    FOREIGN KEY (template_id, template_version) REFERENCES template_field_sets(template_id, version),
    CHECK((employee_id IS NULL AND subject_name IS NOT NULL AND contents IS NOT NULL AND expires_at IS NOT NULL)
       OR (employee_id IS NOT NULL AND subject_name IS NULL AND contents IS NULL AND expires_at IS NULL))
);
CREATE INDEX hr_generated_documents_expiry ON hr_generated_documents(expires_at) WHERE expires_at IS NOT NULL;
