ALTER TABLE tasks ADD COLUMN reminder_kind TEXT CHECK (reminder_kind IN ('contract', 'probation'));
CREATE UNIQUE INDEX tasks_employee_reminder ON tasks(employee_id, reminder_kind) WHERE reminder_kind IS NOT NULL;
