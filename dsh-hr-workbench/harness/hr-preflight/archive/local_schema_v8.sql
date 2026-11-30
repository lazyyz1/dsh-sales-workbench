CREATE TABLE recruitment_links (
    source TEXT NOT NULL,
    record_id TEXT NOT NULL,
    employee_id TEXT NOT NULL REFERENCES employees(id),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    PRIMARY KEY (source, record_id)
);
