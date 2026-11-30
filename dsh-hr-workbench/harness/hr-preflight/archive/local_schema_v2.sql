ALTER TABLE employees ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE employees ADD COLUMN managed_locally INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX employees_number_nocase ON employees(number COLLATE NOCASE);
