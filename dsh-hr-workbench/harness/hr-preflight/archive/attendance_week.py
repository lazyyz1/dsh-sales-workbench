"""Weekly attendance exceptions: list the abnormal and unregistered days of a period and save many reviewed rows at once."""
from datetime import date, timedelta
import sqlite3
from typing import Annotated

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

import attendance
from attendance import (LABELS, ROOT, CellSave, Identifier, Note, Status, attendance_cells, current_row,
                        is_abnormal, person, record_view, require_attendance_manager, save_attendance_cell)
from attendance_calendar import read_calendar, workdays
from local_store import Actor, employee_rows, record_audit
from workbench import LocalWorkbench

MAX_DAYS = 14
MAX_ROWS = 300


def today() -> date:
    """Read the business day through the attendance module, so both share one clock."""
    return attendance.today()


def default_period(current: date) -> tuple[date, date]:
    """This Monday to today; on a Monday, the whole previous week."""
    monday = current - timedelta(days=current.weekday())
    if current == monday:
        return monday - timedelta(days=7), monday - timedelta(days=1)
    return monday, current


def check_period(start: date, end: date) -> None:
    if start > end or end > today() or (end - start).days >= MAX_DAYS:
        raise HTTPException(422, f"请选择今天或过去的日期，开始日不能晚于结束日，每次最多 {MAX_DAYS} 天")


def week_sheet(db: sqlite3.Connection, start: date, end: date, department: str | None = None) -> dict:
    """List abnormal registrations and unregistered workdays inside each employee's employment, without notes."""
    check_period(start, end)
    calendar = read_calendar(db)
    working = calendar.working_dates(start, end)
    cells = attendance_cells(db, start, end)
    noted = {(row["employee_id"], row["work_date"]) for row in db.execute(
        """SELECT employee_id, work_date FROM attendance_records WHERE work_date BETWEEN ? AND ?
           AND note IS NOT NULL AND length(hr_decrypt(note)) > 0""", (start.isoformat(), end.isoformat()))}
    days = [start + timedelta(days=offset) for offset in range((end - start).days + 1)]
    employees = sorted((employee for employee in employee_rows(db) if department is None or employee.department == department),
                       key=lambda employee: (employee.department, employee.number))
    abnormal, missing, covered = [], [], set()
    for employee in employees:
        item = person(employee)
        own = cells.get(employee.id, {})
        base = {"employee_id": employee.id, "number": employee.number, "name": employee.name, "department": employee.department}
        for day in days:
            key = day.isoformat()
            cell = own.get(key)
            if cell is not None and cell["status"] is not None:
                if is_abnormal(cell):
                    covered.add(employee.id)
                    abnormal.append({**base, "date": key, **cell, "has_note": (employee.id, key) in noted})
                continue
            if not item.employed_on(day) or day not in working:
                continue
            covered.add(employee.id)
            missing.append({**base, "date": key, "revision": cell["revision"] if cell else 0})
    return {"start": start.isoformat(), "end": end.isoformat(),
            "workdays": sorted({day.isoweekday() for day in working} if calendar.saved.rules or calendar.saved.overrides
                               else calendar.default_weekdays),
            "abnormal": abnormal, "missing": missing,
            "counts": {"employees": len(covered), "abnormal": len(abnormal), "missing": len(missing)}}


class RowChange(BaseModel):
    """One reviewed cell: the revision seen when it was reviewed and the values to store."""

    model_config = ConfigDict(extra="forbid")
    employee_id: Identifier
    work_date: date
    expected_revision: int = Field(ge=0)
    status: Status | None
    late: bool = False
    early_leave: bool = False
    note: Note | None = None

    @model_validator(mode="after")
    def flags_need_presence(self):
        if self.status != "present" and (self.late or self.early_leave):
            raise ValueError("只有出勤才可标记迟到或早退")
        return self


class RowsSave(BaseModel):
    """Several reviewed cells saved together, or not at all."""

    model_config = ConfigDict(extra="forbid")
    rows: list[RowChange] = Field(min_length=1, max_length=MAX_ROWS)
    source: str = Field(default="week", pattern=r"^(?:week|review)$")

    @model_validator(mode="after")
    def unique_cells(self):
        if len({(row.employee_id, row.work_date) for row in self.rows}) != len(self.rows):
            raise ValueError("同一员工同一天只能提交一次")
        return self


class RowsConflict(Exception):
    """Some reviewed rows changed after they were read; nothing was written."""

    def __init__(self, conflicts: list[dict]):
        super().__init__(f"{len(conflicts)} 行已被他人修改，本次未保存")
        self.conflicts = conflicts


def value_label(status: str | None, late: bool = False, early: bool = False) -> str:
    """Name a day's value, with late and early-leave flags on a present day."""
    flags = "、".join(label for on, label in ((late, "迟到"), (early, "早退")) if on and status == "present")
    return LABELS.get(status, "未登记") + (f"（{flags}）" if flags else "")


def conflict_view(row_change: RowChange, row: sqlite3.Row | None) -> dict:
    return {"employee_id": row_change.employee_id, "work_date": row_change.work_date.isoformat(), "current": record_view(row)}


def save_rows(db: sqlite3.Connection, actor: Actor, form: RowsSave, *, review_id: str | None = None) -> dict:
    """Check every row first; write them all with per-cell audits, or raise without writing anything."""
    require_attendance_manager(actor)
    people = {employee.id: employee for employee in employee_rows(db)}
    checked, conflicts = [], []
    for change in form.rows:
        employee = people.get(change.employee_id)
        if employee is None:
            raise HTTPException(404, "未找到对应员工档案")
        item = person(employee)
        label = f"{employee.name}（{employee.number}）{change.work_date.month}月{change.work_date.day}日"
        if change.work_date > today():
            raise HTTPException(422, f"{label}是未来日期，不能登记考勤")
        if not item.employed_on(change.work_date):
            raise HTTPException(422, f"{label}不在在职期间")
        row = current_row(db, change.employee_id, change.work_date)
        if (row["revision"] if row else 0) != change.expected_revision:
            conflicts.append(conflict_view(change, row))
            continue
        before = (row["status"], bool(row["late"]), bool(row["early_leave"])) if row and row["status"] else (None, False, False)
        if before == (change.status, change.late, change.early_leave) and change.note is None:
            raise HTTPException(422, f"{label}的考勤没有变化")
        checked.append((item, change))
    if conflicts:
        raise RowsConflict(conflicts)
    counts: dict[str, int] = {}
    for item, change in checked:
        before = current_row(db, change.employee_id, change.work_date)
        old = value_label(before["status"], bool(before["late"]), bool(before["early_leave"])) if before else value_label(None)
        key = f"{old}→{value_label(change.status, change.late, change.early_leave)}"
        counts[key] = counts.get(key, 0) + 1
        form_cell = CellSave(employee_id=change.employee_id, work_date=change.work_date, status=change.status,
                             late=change.late, early_leave=change.early_leave, note=change.note or "",
                             expected_revision=change.expected_revision)
        save_attendance_cell(db, actor, item, form_cell, review_id=review_id, preserve_note=change.note is None)
    dates = sorted(change.work_date for _, change in checked)
    record_audit(db, actor, "attendance.rows", review_id or "attendance",
                 f"{dates[0].isoformat()}–{dates[-1].isoformat()} 考勤核对 {len(checked)} 条",
                 {"source": form.source, "saved": len(checked), "changes": counts,
                  **({"review_id": review_id} if review_id else {})})
    return {"saved": len(checked), "changes": counts}


def register_attendance_week(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Attach the weekly exception list and the reviewed multi-row save."""
    store = workbench.store
    workdays()

    @app.get(ROOT + "/week")
    def read_week(request: Request, start: date | None = None, end: date | None = None,
                  department: Annotated[str, Query(max_length=50)] = ""):
        actor = workbench.require_actor(request)
        if not actor.view_attendance:
            raise HTTPException(403, "当前账号没有查看考勤的权限")
        first, last = default_period(today())
        with store.connection() as db:
            sheet = week_sheet(db, start or first, end or (last if start is None else min(start + timedelta(days=6), today())),
                               department or None)
            departments = sorted({employee.department for employee in employee_rows(db) if employee.department})
        return {**sheet, "today": today().isoformat(), "departments": departments, "can_manage": actor.manage_attendance}

    @app.post(ROOT + "/rows")
    def write_rows(request: Request, form: RowsSave):
        actor = workbench.require_actor(request)
        require_attendance_manager(actor)
        try:
            with store.connection(write=True) as db:
                return save_rows(db, actor, form)
        except RowsConflict as error:
            return JSONResponse({"detail": str(error), "conflicts": error.conflicts}, 409)


__all__ = ["MAX_ROWS", "RowChange", "RowsConflict", "RowsSave", "default_period", "register_attendance_week",
           "save_rows", "week_sheet", "workdays"]
