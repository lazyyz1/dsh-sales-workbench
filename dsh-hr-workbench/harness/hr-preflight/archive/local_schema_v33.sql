CREATE TABLE hr_morning_reports (
    day TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('sending', 'sent', 'failed', 'unknown', 'missed')),
    trigger TEXT NOT NULL CHECK(trigger IN ('schedule', 'manual')),
    summary BLOB,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    error TEXT NOT NULL DEFAULT ''
);
