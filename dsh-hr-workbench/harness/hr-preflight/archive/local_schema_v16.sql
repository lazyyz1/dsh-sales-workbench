-- One row per employee per business day. A cleared registration keeps its row (status NULL) so the revision keeps rising.
CREATE TABLE IF NOT EXISTS attendance_records (
    employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    work_date TEXT NOT NULL CHECK (work_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
    status TEXT CHECK (status IS NULL OR status IN ('present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent')),
    late INTEGER NOT NULL DEFAULT 0 CHECK (late IN (0, 1)),
    early_leave INTEGER NOT NULL DEFAULT 0 CHECK (early_leave IN (0, 1)),
    note BLOB NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    updated_by TEXT NOT NULL,
    updated_by_name TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (employee_id, work_date),
    CHECK (status = 'present' OR (late = 0 AND early_leave = 0))
);

CREATE INDEX IF NOT EXISTS attendance_by_date ON attendance_records(work_date, employee_id);
