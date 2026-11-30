"""Build the HR department snapshot for the Boss Board from the local workbench database.

Members carry the attendance of the business day `to`, as of `asOf`, for the Sales `personIds` that are linked to an
HR employee; every other requested person is `unknown`. Metrics count the whole company (agreed with the Sales
workbench owner on 2026-11-28): headcount and attendance on `to`, and totals for the requested range.

Only unencrypted columns are read (employee profile, attendance status flags, the work calendar and the link table),
so the snapshot service needs neither the workbench encryption key nor write access.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
import sqlite3

from attendance import LEAVE, Person, person, stats
from attendance_calendar import read_calendar
from boss_board_contract import empty_snapshot, instant_ns
from boss_board_sections import Window, department_of, open_tasks, sections_and_alerts, summary_metrics
from morning_report import sync_problems
from storage import ON_ROLL_STATUSES, Employee

# The Boss Board overview card shows a department's first four metrics.
KPI_ORDER = ("hr.headcount", "{rate}", "hr.day.absent", "hr.tasks.open_due")

DEPARTMENT = "hr"
# Attendance is registered in China Standard Time; a different board timezone would shift every business day.
SUPPORTED_TIMEZONES = {"Asia/Shanghai": timezone(timedelta(hours=8))}

# Feishu-agreed mapping from the HR registration to the six Boss Board states. Business trips count as working
# (`present`); leaving early is not a separate state and stays `present`, and is reported in the metrics.
STATUS_ATTENDANCE = {
    "present": "present",
    "business_trip": "present",
    "personal_leave": "leave",
    "sick_leave": "leave",
    "rest": "off-duty",
    "absent": "absent",
}


def active_people(db: sqlite3.Connection) -> list[Person]:
    """Operational (not voided) employees from the plain profile column; details stay encrypted and unread."""
    rows = db.execute("SELECT id, profile, revision FROM employees WHERE voided_at IS NULL ORDER BY number")
    return [person(Employee(**json.loads(row["profile"]), id=row["id"], revision=row["revision"])) for row in rows]


def cells_between(db: sqlite3.Connection, start: date, end: date) -> tuple[dict[str, dict[str, dict]], str | None]:
    """Registered cells by employee and day, and the latest registration time inside the window."""
    cells: dict[str, dict[str, dict]] = {}
    latest = None
    for row in db.execute("""SELECT employee_id, work_date, status, late, early_leave, updated_at
                             FROM attendance_records WHERE work_date BETWEEN ? AND ?""",
                          (start.isoformat(), end.isoformat())):
        cells.setdefault(row["employee_id"], {})[row["work_date"]] = {
            "status": row["status"], "late": bool(row["late"]), "early_leave": bool(row["early_leave"])}
        if latest is None or row["updated_at"] > latest:
            latest = row["updated_at"]
    return cells, latest


def departed(item: Person) -> bool:
    """Marked as left without a usable last day, so no day can be placed inside the employment."""
    return bool(item.employee.status) and item.employee.status not in ON_ROLL_STATUSES and item.last is None


def on_roll(item: Person, day: date) -> bool:
    return item.employed_on(day) and not departed(item)


def day_attendance(item: Person, cell: dict | None, day: date, working: bool) -> str:
    if not on_roll(item, day):
        return "off-duty"
    if cell and cell["status"]:
        if cell["status"] == "present" and cell["late"]:
            return "late"
        return STATUS_ATTENDANCE[cell["status"]]
    return "unknown" if working else "off-duty"


def _metric(metric_id: str, value: int | None, label: str, unit: str, definition: str, *,
            sample: int, tone: str = "neutral") -> dict:
    return {"metricId": metric_id, "value": value, "label": label, "unit": unit, "sampleSize": sample,
            "definition": definition, "tone": tone}


def watermark(latest: str | None, as_of: str) -> str | None:
    """The latest registration inside the window, never later than `asOf`."""
    if latest is None:
        return None
    seen = datetime.fromisoformat(latest)
    if seen.tzinfo is None:
        seen = seen.replace(tzinfo=timezone.utc)
    limit = instant_ns(as_of)
    stamp = seen.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return stamp if instant_ns(stamp) <= limit else as_of


def build_snapshot(db: sqlite3.Connection, query: dict, tenant_id: str) -> dict:
    zone = SUPPORTED_TIMEZONES.get(query["timezone"])
    if zone is None:
        return empty_snapshot(DEPARTMENT, "unconfigured")
    start, end = date.fromisoformat(query["from"]), date.fromisoformat(query["to"])
    as_of_day = datetime.fromtimestamp(instant_ns(query["asOf"]) / 1e9, zone).date()
    until = min(end, as_of_day)
    calendar = read_calendar(db)
    working = calendar.working_dates(start, end)
    people = active_people(db)
    cells, latest = cells_between(db, start, end)
    links = dict(db.execute("SELECT person_id, employee_id FROM boss_board_person_links WHERE tenant_id = ?",
                            (tenant_id,)).fetchall()) if query["personIds"] else {}

    by_id = {item.employee.id: item for item in people}
    members = []
    for person_id in query["personIds"]:
        item = by_id.get(links.get(person_id, ""))
        state = "unknown"
        if item is not None and end <= as_of_day:
            state = day_attendance(item, cells.get(item.employee.id, {}).get(end.isoformat()), end, end in working)
        members.append({"personId": person_id, "attendance": state})

    staff = [item for item in people if on_roll(item, end)]
    today = dict.fromkeys(("present", "late", "early", "leave", "trip", "absent", "unregistered"), 0)
    for item in staff:
        cell = cells.get(item.employee.id, {}).get(end.isoformat())
        status = cell["status"] if cell else None
        if status is None:
            today["unregistered"] += end in working and end <= as_of_day
            continue
        today["present"] += status in ("present", "business_trip")
        today["late"] += cell["late"]
        today["early"] += cell["early_leave"]
        today["leave"] += status in LEAVE
        today["trip"] += status == "business_trip"
        today["absent"] += status == "absent"
    totals = dict.fromkeys(("leave", "late", "early", "absent", "missing", "abnormal"), 0)
    counted = [item for item in people if any(on_roll(item, start + timedelta(days=offset))
                                              for offset in range((end - start).days + 1))]
    for item in counted:
        counts = stats(item, cells.get(item.employee.id, {}), start, end, until, working)
        for key in totals:
            totals[key] += counts[key]
    size = len(staff)
    period = {"today": "当天", "week": "本周", "month": "本月"}[query["range"]]
    metrics = [
        _metric("hr.headcount", size, "在职人数", "人", f"{query['to']} 在册且在任职期内的员工", sample=size),
        _metric("hr.day.present", today["present"], "已出勤", "人", f"{query['to']} 登记为出勤或出差的人数", sample=size,
                tone="good"),
        _metric("hr.day.late", today["late"], "迟到", "人", f"{query['to']} 出勤且标记迟到的人数", sample=size,
                tone="warning" if today["late"] else "neutral"),
        _metric("hr.day.early_leave", today["early"], "早退", "人", f"{query['to']} 出勤且标记早退的人数", sample=size,
                tone="warning" if today["early"] else "neutral"),
        _metric("hr.day.leave", today["leave"], "请假", "人", f"{query['to']} 登记事假或病假的人数", sample=size),
        _metric("hr.day.business_trip", today["trip"], "出差", "人", f"{query['to']} 登记出差的人数", sample=size),
        _metric("hr.day.absent", today["absent"], "缺勤", "人", f"{query['to']} 登记缺勤的人数", sample=size,
                tone="danger" if today["absent"] else "neutral"),
        _metric("hr.day.unregistered", today["unregistered"], "未登记", "人",
                f"{query['to']} 为工作日但人事尚未登记考勤的人数", sample=size,
                tone="warning" if today["unregistered"] else "neutral"),
        _metric("hr.range.leave_days", totals["leave"], f"{period}请假", "人次", f"{query['from']} 至 {query['to']} 事假、病假登记数",
                sample=len(counted)),
        _metric("hr.range.late", totals["late"], f"{period}迟到", "人次", f"{query['from']} 至 {query['to']} 迟到登记数",
                sample=len(counted), tone="warning" if totals["late"] else "neutral"),
        _metric("hr.range.absent_days", totals["absent"], f"{period}缺勤", "人次", f"{query['from']} 至 {query['to']} 缺勤登记数",
                sample=len(counted), tone="danger" if totals["absent"] else "neutral"),
        _metric("hr.range.unregistered", totals["missing"], f"{period}待补登记", "人次",
                f"{query['from']} 至 {until.isoformat()} 已过工作日中尚未登记的人天", sample=len(counted),
                tone="warning" if totals["missing"] else "neutral"),
    ]
    linked = {links[person_id]: person_id for person_id in query["personIds"]
              if links.get(person_id) in by_id}
    window = Window(start, end, until, as_of_day, working, people, cells, on_roll, linked)
    tasks = open_tasks(db)
    extra = summary_metrics(window, tasks, query, _metric)
    rate = "hr.day.attendance_rate" if query["range"] == "today" else "hr.range.attendance_rate"
    by_metric = {row["metricId"]: row for row in metrics} | extra
    kpi_ids = [rate if item == "{rate}" else item for item in KPI_ORDER]
    metrics = [by_metric[item] for item in kpi_ids] + [row for key, row in by_metric.items() if key not in kpi_ids]

    snapshot = {
        "schemaVersion": 1,
        "department": DEPARTMENT,
        "status": "ok",
        "watermark": watermark(latest, query["asOf"]),
        "coverage": {"sampleSize": size},
        "metrics": metrics,
        "members": members,
    }
    if query.get("schemaRevision") == "1.1":
        try:
            sync = sync_problems(db, as_of_day)
        except sqlite3.Error:
            sync = []
        sections, alerts = sections_and_alerts(window, tasks, query, kpi_ids, sync)
        departments = {employee_id: department_of(by_id[employee_id]) for employee_id in linked}
        for member in members:
            employee_id = links.get(member["personId"])
            if employee_id in departments:
                member["attributes"] = {"department": departments[employee_id]}
        snapshot.update(schemaRevision="1.1", label="人事", sections=sections, alerts=alerts)
        snapshot["coverage"] = {"sampleSize": size, "linkedPeople": len(linked)}
    return snapshot
