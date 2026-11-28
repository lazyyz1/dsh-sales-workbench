CREATE TABLE cash_accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    opening_cents INTEGER NOT NULL CHECK (opening_cents >= 0),
    threshold_cents INTEGER NOT NULL CHECK (threshold_cents >= 0)
);
CREATE TABLE cash_entries (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES cash_accounts(id),
    direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
    cents INTEGER NOT NULL CHECK (cents > 0),
    occurred_on TEXT NOT NULL,
    category TEXT NOT NULL,
    memo TEXT NOT NULL,
    invoice TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    voided_at TEXT,
    void_reason TEXT
);
CREATE UNIQUE INDEX cash_active_invoice ON cash_entries(invoice) WHERE invoice <> '' AND voided_at IS NULL;
CREATE INDEX cash_entries_by_account ON cash_entries(account_id, occurred_on DESC, recorded_at DESC);
CREATE TABLE hr_outbound_changes (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES employees(id),
    employee_revision INTEGER NOT NULL,
    field TEXT NOT NULL,
    desired TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    created_on TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'uploaded', 'matched', 'mismatch'))
);
CREATE TABLE hr_simulated_notices (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_on TEXT NOT NULL,
    delivered_at TEXT,
    UNIQUE(actor_id, kind, subject, created_on)
);
