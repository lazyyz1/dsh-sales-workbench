ALTER TABLE cash_accounts ADD COLUMN opened_on TEXT NOT NULL DEFAULT '';
ALTER TABLE cash_accounts ADD COLUMN quota_cents INTEGER NOT NULL DEFAULT 0 CHECK (quota_cents >= 0);
UPDATE cash_accounts SET opened_on = COALESCE(
    (SELECT MIN(occurred_on) FROM cash_entries e WHERE e.account_id = cash_accounts.id), date('now', 'localtime'));
UPDATE cash_accounts SET quota_cents = opening_cents;
ALTER TABLE cash_entries ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'topup', 'reimburse', 'adjust'));
ALTER TABLE cash_entries ADD COLUMN serial TEXT NOT NULL DEFAULT '';
ALTER TABLE cash_entries ADD COLUMN counterparty TEXT NOT NULL DEFAULT '';
ALTER TABLE cash_entries ADD COLUMN reimbursed_by TEXT;
UPDATE cash_entries SET kind = CASE
    WHEN direction = 'debit' THEN 'expense'
    WHEN summary LIKE '%报销%' OR memo LIKE '%报销%' THEN 'reimburse'
    ELSE 'topup' END;
UPDATE cash_entries SET category = '其他' WHERE category IN ('收入', '支出', '收', '支');
WITH numbered AS (
    SELECT id, 'BYJ-' || substr(replace(occurred_on, '-', ''), 1, 6) || '-' || printf('%03d', ROW_NUMBER() OVER (
        PARTITION BY account_id, substr(occurred_on, 1, 7) ORDER BY occurred_on, recorded_at, id)) AS serial
    FROM cash_entries
)
UPDATE cash_entries SET serial = (SELECT serial FROM numbered WHERE numbered.id = cash_entries.id);
CREATE INDEX cash_entries_reimbursed_by ON cash_entries(reimbursed_by) WHERE reimbursed_by IS NOT NULL;
CREATE TABLE cash_closings (
    account_id TEXT NOT NULL REFERENCES cash_accounts(id),
    month TEXT NOT NULL,
    balance_cents INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    closed_at TEXT NOT NULL,
    PRIMARY KEY (account_id, month)
);
