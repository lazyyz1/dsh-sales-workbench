"""Daily attendance: one registration per employee per business day, month views, batch entry and Excel export."""
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, datetime, timedelta
import sqlite3
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from attendance_calendar import CalendarOverrideUpdate, CalendarUpdate, calendar_view, read_calendar, save_calendar, save_override
from employee_imports import excel_response
from local_store import Actor, employee_rows, now_text, record_audit
from storage import ON_ROLL_STATUSES, Employee
from workbook import write_book
from workbench import LOCAL_TIME, LocalWorkbench


ROOT = "/api/workbench/attendance"
STATUSES = ("present", "personal_leave", "sick_leave", "business_trip", "rest", "absent")
LABELS = {"present": "出勤", "personal_leave": "事假", "sick_leave": "病假", "business_trip": "出差", "rest": "休息", "absent": "缺勤"}
SYMBOLS = {"present": "✓", "personal_leave": "事", "sick_leave": "病", "business_trip": "出", "rest": "休", "absent": "缺"}
LEAVE = frozenset(("personal_leave", "sick_leave"))
MAX_PAGE_SIZE = 50
MAX_BATCH = 50
LOOKUP_PAGE_SIZE = 25
LOOKUP_MAX_DAYS = 31
Status = Literal["present", "personal_leave", "sick_leave", "business_trip", "rest", "absent"]
Scope = Literal["all", "abnormal", "missing"]
Month = Annotated[str, StringConstraints(pattern=r"^\d{4}-(?:0[1-9]|1[0-2])$")]
Identifier = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)]
LookupDay = Annotated[str, StringConstraints(pattern=r"^(?:today|yesterday|[0-9]{4}-[0-9]{2}-[0-9]{2})$")]


class AttendanceLookup(BaseModel):
    """Filters for a bounded, read-only workbench attendance lookup."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    start_date: LookupDay = "today"
    end_date: LookupDay | None = None
    scope: Scope = "all"
    employee: str | None = Field(default=None, min_length=1, max_length=80)
    department: str | None = Field(default=None, min_length=1, max_length=50)
    page: int = Field(default=1, ge=1, le=9_007_199_254_740_991, strict=True)


class CellSave(BaseModel):
    """Register or clear one cell. `status` None clears it."""
    employee_id: Identifier
    work_date: date
    status: Status | None
    late: bool = False
    early_leave: bool = False
    note: Note = ""
    expected_revision: int = Field(ge=0)


class BatchTarget(BaseModel):
    employee_id: Identifier
    expected_revision: int = Field(ge=0)


class BatchSave(BaseModel):
    """Register one day for selected employees. Existing registrations are kept unless `overwrite` is set."""
    work_date: date
    status: Status
    overwrite: bool = False
    targets: list[BatchTarget] = Field(min_length=1, max_length=MAX_BATCH)


@dataclass(frozen=True)
class Person:
    """An employee as the month view sees them, with their employment range when it is known."""
    employee: Employee
    hire: date | None
    last: date | None
    dates_missing: bool

    def employed_on(self, day: date) -> bool:
        return (self.hire is None or day >= self.hire) and (self.last is None or day <= self.last)


def today() -> date:
    return datetime.now(LOCAL_TIME).date()


def parse_day(text: str) -> date | None:
    try:
        return date.fromisoformat(text.strip()[:10]) if text and text.strip() else None
    except ValueError:
        return None


def person(employee: Employee) -> Person:
    hire, last = parse_day(employee.hire_date), parse_day(employee.last_day)
    left = bool(employee.status) and employee.status not in ON_ROLL_STATUSES
    return Person(employee, hire, last, hire is None or (left and last is None))


def month_range(month: str) -> tuple[date, date]:
    year, number = (int(part) for part in month.split("-"))
    return date(year, number, 1), date(year, number, monthrange(year, number)[1])


def record_view(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    return {"status": row["status"], "late": bool(row["late"]), "early_leave": bool(row["early_leave"]),
            "revision": row["revision"], "updated_by": row["updated_by_name"], "updated_at": row["updated_at"]}


def is_abnormal(cell: dict | None) -> bool:
    return bool(cell and (cell["status"] == "absent" or (cell["status"] == "present" and (cell["late"] or cell["early_leave"]))))


def cell_label(cell: dict | None) -> str:
    if not cell or not cell["status"]:
        return ""
    if cell["status"] == "present" and (cell["late"] or cell["early_leave"]):
        return "迟早" if cell["late"] and cell["early_leave"] else "迟" if cell["late"] else "早"
    return SYMBOLS[cell["status"]]


def attendance_cells(db: sqlite3.Connection, start: date, end: date) -> dict[str, dict[str, dict]]:
    rows = db.execute("""SELECT employee_id, work_date, status, late, early_leave, revision, updated_by_name, updated_at
                         FROM attendance_records WHERE work_date BETWEEN ? AND ?""", (start.isoformat(), end.isoformat()))
    cells: dict[str, dict[str, dict]] = {}
    for row in rows:
        cells.setdefault(row["employee_id"], {})[row["work_date"]] = record_view(row)
    return cells


def lookup_day(value: str, current: date) -> date:
    if value == "today":
        return current
    if value == "yesterday":
        return current - timedelta(days=1)
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise HTTPException(422, "请输入有效的考勤日期") from error


def lookup_attendance(db: sqlite3.Connection, lookup: AttendanceLookup) -> dict:
    """Project one page and coverage counts without notes, editor names or employee IDs."""
    current = today()
    start = lookup_day(lookup.start_date, current)
    end = lookup_day(lookup.end_date, current) if lookup.end_date else start
    if not start <= end <= current or (end - start).days >= LOOKUP_MAX_DAYS:
        raise HTTPException(422, "请查询今天或过去的考勤，每次最多 31 天，结束日不能早于开始日")

    dates = [start + timedelta(days=offset) for offset in range((end - start).days + 1)]
    working = read_calendar(db).working_dates(start, end)
    days = [(day, day.isoformat()) for day in dates]
    cells = attendance_cells(db, start, end)
    needle = lookup.employee.casefold() if lookup.employee else None
    employees = [employee for employee in employee_rows(db)
                 if (needle is None or needle in (employee.name.casefold(), employee.number.casefold()))
                 and (lookup.department is None or employee.department == lookup.department)]
    employees.sort(key=lambda employee: (employee.department, employee.number))
    first = (lookup.page - 1) * LOOKUP_PAGE_SIZE
    counts = dict.fromkeys(("employees", "registered", "abnormal", "missing"), 0)
    total = 0
    records = []
    for employee in employees:
        item = person(employee)
        own = cells.get(employee.id, {})
        covered = False
        for day, key in days:
            cell = own.get(key)
            if cell is not None and cell["status"] is None:
                cell = None
            if cell is None and (day not in working or not item.employed_on(day)):
                continue
            covered = True
            abnormal = is_abnormal(cell)
            counts["registered"] += cell is not None
            counts["abnormal"] += abnormal
            counts["missing"] += cell is None
            if (lookup.scope == "abnormal" and not abnormal) or (lookup.scope == "missing" and cell is not None):
                continue
            total += 1
            if first < total <= first + LOOKUP_PAGE_SIZE:
                records.append({"order": total, "date": key, "number": employee.number, "name": employee.name,
                                "department": employee.department, "status": LABELS[cell["status"]] if cell else "未登记",
                                "late": cell["late"] if cell else False, "early_leave": cell["early_leave"] if cell else False})
        counts["employees"] += covered
    return {"start_date": start.isoformat(), "end_date": end.isoformat(), "scope": lookup.scope, "counts": counts,
            "total": total, "page": lookup.page, "next_page": lookup.page + 1 if total > first + LOOKUP_PAGE_SIZE else None,
            "records": records}


def stats(item: Person, cells: dict[str, dict], start: date, end: date, until: date, working: frozenset[date]) -> dict:
    """Count stored attendance and elapsed working days without a registration."""
    result = dict.fromkeys(("present", "leave", "abnormal", "missing", "trip", "rest", "absent", "late", "early", "registered"), 0)
    day = start
    while day <= end:
        cell = cells.get(day.isoformat())
        status = cell["status"] if cell else None
        if status:
            result["registered"] += 1
            result["present"] += status == "present"
            result["leave"] += status in LEAVE
            result["trip"] += status == "business_trip"
            result["rest"] += status == "rest"
            result["absent"] += status == "absent"
            result["late"] += bool(cell["late"])
            result["early"] += bool(cell["early_leave"])
            result["abnormal"] += is_abnormal(cell)
        elif day <= until and day in working and item.employed_on(day):
            result["missing"] += 1
        day = date.fromordinal(day.toordinal() + 1)
    result["personal_leave"] = sum(1 for cell in cells.values() if cell["status"] == "personal_leave")
    result["sick_leave"] = sum(1 for cell in cells.values() if cell["status"] == "sick_leave")
    return result


def matching(db: sqlite3.Connection, month: str, q: str, department: str, scope: str) -> tuple[list[dict], date, date, date, frozenset[date]]:
    """The month's roster after filters, each with its cells and counts; the page and the export share it."""
    start, end = month_range(month)
    until = min(today(), end)
    working = read_calendar(db).working_dates(start, end)
    cells = attendance_cells(db, start, end)
    needle = q.strip().casefold()
    items = []
    for employee in employee_rows(db):
        item = person(employee)
        overlaps = (item.hire is None or item.hire <= end) and (item.last is None or item.last >= start)
        if not overlaps and employee.id not in cells:
            continue
        if department and employee.department != department:
            continue
        if needle and needle not in employee.name.casefold() and needle not in employee.number.casefold():
            continue
        own = cells.get(employee.id, {})
        counts = stats(item, own, start, end, until, working)
        if scope == "abnormal" and not counts["abnormal"]:
            continue
        if scope == "missing" and not counts["missing"]:
            continue
        items.append({"person": item, "cells": own, "stats": counts})
    items.sort(key=lambda entry: (entry["person"].employee.department, entry["person"].employee.number))
    return items, start, end, until, working


def summary(items: list[dict]) -> dict:
    return {"employees": len(items),
            **{key: sum(entry["stats"][key] for entry in items) for key in ("registered", "leave", "abnormal", "missing")}}


def employee_view(entry: dict) -> dict:
    item: Person = entry["person"]
    employee = item.employee
    return {"id": employee.id, "name": employee.name, "number": employee.number, "department": employee.department,
            "status": employee.status, "hire_date": item.hire.isoformat() if item.hire else None,
            "last_day": item.last.isoformat() if item.last else None, "dates_missing": item.dates_missing,
            "cells": entry["cells"], "stats": entry["stats"]}


def require_person(db: sqlite3.Connection, employee_id: str) -> Person:
    employee = next((row for row in employee_rows(db) if row.id == employee_id), None)
    if employee is None:
        raise HTTPException(404, "未找到对应员工档案")
    return person(employee)


def check_day(item: Person, day: date) -> None:
    if day > today():
        raise HTTPException(422, "未来日期不能登记考勤")
    if not item.employed_on(day):
        raise HTTPException(422, f"{item.employee.name}（{item.employee.number}）{day.month}月{day.day}日不在在职期间")


def current_row(db: sqlite3.Connection, employee_id: str, day: date) -> sqlite3.Row | None:
    return db.execute("""SELECT employee_id, work_date, status, late, early_leave, revision, updated_by_name, updated_at
                         FROM attendance_records WHERE employee_id = ? AND work_date = ?""",
                      (employee_id, day.isoformat())).fetchone()


def conflict(item: Person, day: date, row: sqlite3.Row | None) -> HTTPException:
    if row is None:
        return HTTPException(409, f"{item.employee.name}（{item.employee.number}）{day.month}月{day.day}日的记录已变化，请读取最新记录后核对")
    label = LABELS.get(row["status"], "未登记")
    return HTTPException(409, f"{item.employee.name}（{item.employee.number}）{day.month}月{day.day}日已由{row['updated_by_name']}"
                              f"改为「{label}」，本次未保存。请读取最新记录核对后再提交")


def write_cell(db: sqlite3.Connection, actor: Actor, item: Person, day: date, row: sqlite3.Row | None,
               status: str | None, late: bool, early: bool, note: str | None) -> None:
    """Insert or update a cell and raise its revision. A None note keeps the stored one; clearing empties it."""
    present = status == "present"
    late, early = present and late, present and early
    if status is None:
        note = ""
    key = (item.employee.id, day.isoformat())
    who = (actor.identity_id or actor.id, actor.name, now_text())
    if row is None:
        db.execute("""INSERT INTO attendance_records(status, late, early_leave, note, updated_by, updated_by_name, updated_at,
                                                     employee_id, work_date, revision)
                      VALUES (?, ?, ?, hr_encrypt(?), ?, ?, ?, ?, ?, 1)""", (status, int(late), int(early), note or "", *who, *key))
        return
    db.execute("""UPDATE attendance_records SET status = ?, late = ?, early_leave = ?, updated_by = ?, updated_by_name = ?,
                         updated_at = ?, revision = revision + 1 WHERE employee_id = ? AND work_date = ?""",
               (status, int(late), int(early), *who, *key))
    if note is not None:
        db.execute("UPDATE attendance_records SET note = hr_encrypt(?) WHERE employee_id = ? AND work_date = ?", (note, *key))


def require_attendance_manager(actor: Actor) -> None:
    """Enforce attendance management rights for a single-cell write."""
    if not actor.manage_attendance:
        raise HTTPException(403, "当前账号没有登记或导出考勤的权限")


def save_attendance_cell(db: sqlite3.Connection, actor: Actor, item: Person, form: CellSave,
                         *, review_id: str | None = None, preserve_note: bool = False) -> dict | None:
    """Apply one revision-checked cell change and its audit to the caller's transaction."""
    require_attendance_manager(actor)
    check_day(item, form.work_date)
    row = current_row(db, item.employee.id, form.work_date)
    if (row["revision"] if row else 0) != form.expected_revision:
        raise conflict(item, form.work_date, row)
    before = row["status"] if row else None
    if form.status is None and before is None:
        raise HTTPException(422, "这一格尚未登记，无需清除")
    write_cell(db, actor, item, form.work_date, row, form.status, form.late, form.early_leave,
               None if preserve_note else form.note)
    action = "attendance.clear" if form.status is None else "attendance.save"
    record_audit(db, actor, action, item.employee.id, f"{item.employee.name} {form.work_date.isoformat()} 考勤",
                 {"employee_id": item.employee.id, "number": item.employee.number, "date": form.work_date.isoformat(),
                  "status": {"before": LABELS.get(before, "未登记"), "after": LABELS.get(form.status, "未登记")},
                  **({"late": True} if form.status == "present" and form.late else {}),
                  **({"early_leave": True} if form.status == "present" and form.early_leave else {}),
                  **({"review_id": review_id} if review_id is not None else {})})
    return record_view(current_row(db, item.employee.id, form.work_date))


def register_attendance(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Attach attendance reads and writes to the authenticated HR workbench."""
    store = workbench.store

    def viewer(request: Request) -> Actor:
        actor = workbench.require_actor(request)
        if not actor.view_attendance:
            raise HTTPException(403, "当前账号没有查看考勤的权限")
        return actor

    def manager(request: Request) -> Actor:
        actor = workbench.require_actor(request)
        require_attendance_manager(actor)
        return actor

    @app.get(ROOT + "/calendar")
    def calendar_settings(request: Request):
        manager(request)
        with store.connection() as db:
            return calendar_view(read_calendar(db), today())

    @app.post(ROOT + "/calendar")
    def change_calendar(request: Request, form: CalendarUpdate):
        actor = manager(request)
        with store.connection(write=True) as db:
            return save_calendar(db, actor, today(), form)

    @app.post(ROOT + "/calendar/override")
    def change_calendar_override(request: Request, form: CalendarOverrideUpdate):
        actor = manager(request)
        with store.connection(write=True) as db:
            return save_override(db, actor, today(), form)

    @app.get(ROOT)
    def month_view(request: Request, month: Month, q: Annotated[str, Query(max_length=50)] = "",
                   department: Annotated[str, Query(max_length=50)] = "", scope: Scope = "all",
                   page: Annotated[int, Query(ge=1)] = 1, page_size: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = 20):
        actor = viewer(request)
        with store.connection() as db:
            items, start, end, _, working = matching(db, month, q, department, scope)
            departments = sorted({employee.department for employee in employee_rows(db) if employee.department})
        page_count = max(1, -(-len(items) // page_size))
        page = min(page, page_count)
        return {"month": month, "today": today().isoformat(), "days": end.day, "start": start.isoformat(),
                "departments": departments, "work_dates": [day.isoformat() for day in sorted(working)],
                "summary": summary(items), "total": len(items), "page": page,
                "page_size": page_size, "page_count": page_count, "can_manage": actor.manage_attendance,
                "items": [employee_view(entry) for entry in items[(page - 1) * page_size:page * page_size]]}

    @app.get(ROOT + "/record")
    def read_cell(request: Request, employee_id: Annotated[str, Query(pattern=r"^[A-Za-z0-9_-]{1,64}$")], work_date: date):
        viewer(request)
        with store.connection() as db:
            require_person(db, employee_id)
            row = db.execute("""SELECT status, late, early_leave, revision, updated_by_name, updated_at, hr_decrypt(note) AS note
                                FROM attendance_records WHERE employee_id = ? AND work_date = ?""",
                             (employee_id, work_date.isoformat())).fetchone()
        if row is None:
            return {"record": None}
        return {"record": {"status": row["status"], "late": bool(row["late"]), "early_leave": bool(row["early_leave"]),
                           "revision": row["revision"], "updated_by": row["updated_by_name"], "updated_at": row["updated_at"],
                           "note": row["note"]}}

    @app.post(ROOT + "/save")
    def save_cell(request: Request, form: CellSave):
        actor = manager(request)
        with store.connection(write=True) as db:
            item = require_person(db, form.employee_id)
            return {"record": save_attendance_cell(db, actor, item, form)}

    @app.post(ROOT + "/batch")
    def save_batch(request: Request, form: BatchSave):
        actor = manager(request)
        if form.work_date > today():
            raise HTTPException(422, "未来日期不能登记考勤")
        targets = list({target.employee_id: target for target in form.targets}.values())
        with store.connection(write=True) as db:
            writes, skipped, invalid = [], 0, 0
            for target in targets:
                item = require_person(db, target.employee_id)
                if not item.employed_on(form.work_date):
                    invalid += 1
                    continue
                row = current_row(db, target.employee_id, form.work_date)
                if (row["revision"] if row else 0) != target.expected_revision:
                    raise conflict(item, form.work_date, row)
                if row is not None and row["status"] and not form.overwrite:
                    skipped += 1
                    continue
                writes.append((item, row))
            for item, row in writes:
                write_cell(db, actor, item, form.work_date, row, form.status, False, False, None)
            overwritten = sum(1 for _, row in writes if row is not None and row["status"])
            record_audit(db, actor, "attendance.batch", "attendance", f"{form.work_date.isoformat()} 批量登记考勤",
                         {"date": form.work_date.isoformat(), "status": LABELS[form.status], "saved": len(writes),
                          "skipped": skipped, "invalid": invalid, "overwritten": overwritten})
            return {"saved": len(writes), "skipped": skipped, "invalid": invalid, "overwritten": overwritten}

    @app.get(ROOT + "/export")
    def export(request: Request, month: Month, q: Annotated[str, Query(max_length=50)] = "",
               department: Annotated[str, Query(max_length=50)] = "", scope: Scope = "all"):
        actor = manager(request)
        with store.connection() as db:
            items, start, end, until, working = matching(db, month, q, department, scope)
        days = [date(start.year, start.month, number) for number in range(1, end.day + 1)]
        weekdays = "一二三四五六日"
        grid = [["姓名", "工号", "部门", *(f"{day.day}日 周{weekdays[day.weekday()]}" + ("（休息日）" if day not in working else "") for day in days)]]
        totals = [["姓名", "工号", "部门", "出勤", "事假", "病假", "出差", "休息", "缺勤", "迟到", "早退", "异常", "未登记"]]
        for entry in items:
            employee: Employee = entry["person"].employee
            grid.append([employee.name, employee.number, employee.department,
                         *(cell_label(entry["cells"].get(day.isoformat())) for day in days)])
            counts = entry["stats"]
            totals.append([employee.name, employee.number, employee.department, counts["present"], counts["personal_leave"],
                           counts["sick_leave"], counts["trip"], counts["rest"], counts["absent"], counts["late"],
                           counts["early"], counts["abnormal"], counts["missing"]])
        exported = datetime.now(LOCAL_TIME).strftime("%Y-%m-%d %H:%M")
        totals += [[], [f"统计口径：出勤含迟到和早退；异常为缺勤或带迟到/早退的出勤，同一天只计一次；"
                        f"未登记只计 {until.isoformat()} 及以前、在职期间内的空白工作日；备注不导出。"],
                   [f"导出时间：{exported}（UTC+8）；导出人：{actor.name}"]]
        contents = write_book([("月度考勤", grid), ("汇总", totals)])
        with store.connection(write=True) as db:
            record_audit(db, actor, "attendance.export", "attendance", f"导出 {month} 考勤",
                         {"month": month, "rows": len(items), "department": department, "scope": scope, **({"q": q} if q else {})})
        return excel_response(contents, f"{month} 考勤.xlsx")
