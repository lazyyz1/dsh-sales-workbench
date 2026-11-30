ALTER TABLE cash_entries ADD COLUMN summary TEXT NOT NULL DEFAULT '';
UPDATE cash_entries SET summary = CASE WHEN memo <> '' THEN memo ELSE category END;
