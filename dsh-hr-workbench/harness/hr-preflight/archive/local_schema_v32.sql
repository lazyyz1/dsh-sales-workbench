ALTER TABLE hr_ai_reviews RENAME COLUMN kind TO legacy_kind;
ALTER TABLE hr_ai_reviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'tasks'
    CHECK(kind IN ('tasks','onboarding','contract_template','maintenance','cloud','document','word_archive','attendance_week'));
UPDATE hr_ai_reviews SET kind = legacy_kind;
ALTER TABLE hr_ai_reviews DROP COLUMN legacy_kind;
