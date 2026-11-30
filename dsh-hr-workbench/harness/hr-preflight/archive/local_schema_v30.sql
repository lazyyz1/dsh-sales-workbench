CREATE TABLE hr_ai_onboarding_contracts_v30 (
    review_id TEXT PRIMARY KEY REFERENCES hr_ai_reviews(id),
    employee_id TEXT NOT NULL REFERENCES employees(id),
    document_id TEXT UNIQUE REFERENCES documents(id) ON DELETE SET NULL,
    template_id TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status = 'pending_signature'),
    created_at TEXT NOT NULL
);
INSERT INTO hr_ai_onboarding_contracts_v30
    (review_id, employee_id, document_id, template_id, template_version, status, created_at)
SELECT review_id, employee_id, document_id, template_id, template_version, status, created_at
FROM hr_ai_onboarding_contracts;
DROP TABLE hr_ai_onboarding_contracts;
ALTER TABLE hr_ai_onboarding_contracts_v30 RENAME TO hr_ai_onboarding_contracts;
