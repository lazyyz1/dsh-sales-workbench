ALTER TABLE cash_entries ADD COLUMN invoice_status TEXT NOT NULL DEFAULT '';
UPDATE cash_entries SET invoice_status = CASE WHEN invoice <> '' THEN 'issued' ELSE 'none' END WHERE kind = 'expense';
