ALTER TABLE hr_ai_reviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'tasks' CHECK(kind IN ('tasks', 'onboarding'));
CREATE TABLE hr_ai_onboarding_contracts (
    review_id TEXT PRIMARY KEY REFERENCES hr_ai_reviews(id),
    employee_id TEXT NOT NULL REFERENCES employees(id),
    document_id TEXT NOT NULL UNIQUE REFERENCES documents(id),
    template_id TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status = 'pending_signature'),
    created_at TEXT NOT NULL
);
