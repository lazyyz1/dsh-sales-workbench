ALTER TABLE hr_ai_reviews ADD COLUMN origin BLOB;
ALTER TABLE hr_ai_reviews ADD COLUMN recheck_of TEXT REFERENCES hr_ai_reviews(id);
ALTER TABLE hr_ai_reviews ADD COLUMN rechecked_by TEXT;
CREATE UNIQUE INDEX hr_ai_reviews_recheck_of ON hr_ai_reviews(recheck_of) WHERE recheck_of IS NOT NULL;
CREATE INDEX hr_ai_reviews_actor_status ON hr_ai_reviews(actor_id, status, expires_at);
