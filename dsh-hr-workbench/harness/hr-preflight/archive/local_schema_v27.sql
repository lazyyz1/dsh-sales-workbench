DROP INDEX hr_generated_documents_expiry;
ALTER TABLE hr_generated_documents RENAME TO hr_generated_documents_v26;

CREATE TABLE hr_generated_documents (
    id TEXT PRIMARY KEY,
    review_id TEXT NOT NULL REFERENCES hr_ai_reviews(id),
    item_index INTEGER NOT NULL DEFAULT 0 CHECK(item_index BETWEEN 0 AND 10),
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
    UNIQUE (review_id, item_index),
    FOREIGN KEY (template_id, template_version) REFERENCES template_field_sets(template_id, version),
    CHECK((employee_id IS NULL AND subject_name IS NOT NULL AND contents IS NOT NULL AND expires_at IS NOT NULL)
       OR (employee_id IS NOT NULL AND subject_name IS NULL AND contents IS NULL AND expires_at IS NULL))
);
INSERT INTO hr_generated_documents
    (id,review_id,template_id,template_version,employee_id,archive_document_id,subject_name,contents,sha256,
     sensitive,created_by,created_at,expires_at)
SELECT id,review_id,template_id,template_version,employee_id,archive_document_id,subject_name,contents,sha256,
       sensitive,created_by,created_at,expires_at FROM hr_generated_documents_v26;
DROP TABLE hr_generated_documents_v26;
CREATE INDEX hr_generated_documents_expiry ON hr_generated_documents(expires_at) WHERE expires_at IS NOT NULL;
