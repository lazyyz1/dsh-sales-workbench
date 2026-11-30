"""Reconcile automatic HR reminders against employee dates and status."""

from calendar import monthrange
from dataclasses import dataclass
from datetime import date
import os
import sqlite3
from uuid import uuid4

from local_store import TASK_COLUMNS, Actor, Task, employee_rows, insert_task, now_text, record_audit
from storage import ON_ROLL_STATUSES, Employee


REMINDER_ACTOR = Actor("hr-reminders", "系统提醒")
TITLES = {"contract": "合同到期提醒", "probation": "试用期转正提醒"}


def configured_days(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ValueError(f"{name} must be a non-negative integer") from error
    if value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return value


@dataclass(frozen=True)
class ReminderRules:
    contract_days: int
    probation_days: int

    @classmethod
    def from_env(cls) -> "ReminderRules":
        return cls(configured_days("HR_CONTRACT_REMINDER_DAYS", 30), configured_days("HR_PROBATION_REMINDER_DAYS", 7))

    def due_dates(self, employee: Employee, today: date) -> dict[str, str]:
        if employee.status not in ON_ROLL_STATUSES:
            return {}
        detail = employee.details
        contract = read_day(detail.get("contract_end")) if detail.get("contract_type") != "无固定期限劳动合同" else None
        probation = probation_due(employee)
        return {kind: due.isoformat() for kind, due, lead in (
            ("contract", contract, self.contract_days), ("probation", probation, self.probation_days),
        ) if due is not None and (due - today).days <= lead}


def read_day(raw: str | int | None) -> date | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        # Legacy rows can omit or carry an invalid date. Only usable dates drive reminders.
        return None


def probation_due(employee: Employee) -> date | None:
    status = employee.details.get("conversion_status")
    if status in {"已转正", "无需转正"} or (status != "待转正" and employee.status != "试用期"):
        return None
    explicit = read_day(employee.details.get("conversion_date"))
    if explicit is not None:
        return explicit
    hire_date = read_day(employee.hire_date)
    months = employee.details.get("probation_months")
    if hire_date is None or not isinstance(months, int) or months <= 0:
        return None
    year, month = divmod(hire_date.year * 12 + hire_date.month - 1 + months, 12)
    if year > date.max.year:
        return None
    month += 1
    return date(year, month, min(hire_date.day, monthrange(year, month)[1]))


def reconcile_reminders(db: sqlite3.Connection, rules: ReminderRules, today: date, owner_id: str) -> None:
    """Keep one durable task per employee and reminder kind inside the caller's transaction."""
    wanted = {(employee.id, kind): due for employee in employee_rows(db)
              for kind, due in rules.due_dates(employee, today).items()}
    items = {(row["employee_id"], row["reminder_kind"]): Task(**row)
             for row in db.execute(f"SELECT {TASK_COLUMNS} FROM tasks WHERE reminder_kind IS NOT NULL")}
    timestamp = now_text()
    for key, item in items.items():
        due = wanted.pop(key, None)
        details = {"employee_id": item.employee_id, "due_date": item.due_date}
        if due is None:
            if item.completed_at is not None:
                continue
            db.execute("UPDATE tasks SET completed_at = ?, completed_by = ?, revision = revision + 1 WHERE id = ?",
                       (timestamp, REMINDER_ACTOR.name, item.id))
            record_audit(db, REMINDER_ACTOR, "reminder.close", item.id, item.title, details)
        elif item.completed_at is not None or item.due_date != due:
            db.execute("UPDATE tasks SET due_date = ?, completed_at = NULL, completed_by = NULL, revision = revision + 1 WHERE id = ?",
                       (due, item.id))
            action = "reminder.reopen" if item.completed_at is not None else "reminder.update"
            details["due_date"] = {"before": item.due_date, "after": due}
            record_audit(db, REMINDER_ACTOR, action, item.id, item.title, details)

    for (employee_id, kind), due in wanted.items():
        task = Task(id=uuid4().hex, title=TITLES[kind], employee_id=employee_id, owner_id=owner_id, due_date=due,
                    created_at=timestamp, created_by=REMINDER_ACTOR.name, reminder_kind=kind)
        insert_task(db, task)
        record_audit(db, REMINDER_ACTOR, "reminder.add", task.id, task.title, {"employee_id": employee_id, "due_date": due})
