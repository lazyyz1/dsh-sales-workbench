"""HR summary for the Boss Board beyond attendance counts: people changes, HR to-dos, v1.1 sections and alerts.

Everything is read from plain columns (employee profile, attendance flags, tasks, roster and cloud review states),
like the rest of the snapshot. Task titles are never exported: reminders carry only the employee, the kind and the
due date. Alerts name an employee only by name and department; `personId` is attached only when that employee is
linked to one of the Sales people in the request.

Row types (the HR front end in the Boss Board reads these; the board passes rows through unchanged):

- `hr.attendance-day.v1`  {date, present, late, trip, leave, absent, offDuty, unregistered}: disjoint counts of the
  people on the roll that day, `present` being on time, `late` present but late, `offDuty` rest or a non-working day.
- `hr.department.v1`      {department, headcount, present, late, leave, absent, unregistered} on the latest elapsed
  working day of the window (named in the section subtitle), so a weekend `to` still shows a working day.
- `hr.milestone.v1`       {kind: hire|departure|probation|contract, name, department, date, page}.

Alert `code`s name the HR workbench page that resolves them: attendance.*, tasks.*, sync.*, mapping.*.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

from attendance import LEAVE, Person

UPCOMING_DAYS = 30
URGENT_DAYS = 7
LATE_REPEAT = 3
RATE_WARNING = 90
MAPPING_WARNING = 80
MAX_ROWS = 50
NO_DEPARTMENT = "未分部门"
REMINDER_KINDS = ("contract", "probation")


@dataclass
class OpenTask:
    employee_id: str | None
    due_date: str
    reminder_kind: str | None


@dataclass
class Window:
    """What `build_snapshot` already worked out for the request."""
    start: date
    end: date
    until: date
    as_of_day: date
    working: frozenset[date]
    people: list[Person]
    cells: dict[str, dict[str, dict]]
    on_roll: callable
    linked: dict[str, str] = field(default_factory=dict)  # employee_id -> requested personId


def open_tasks(db) -> list[OpenTask]:
    """Unfinished, undeleted tasks of employees that are not voided."""
    return [OpenTask(row["employee_id"], row["due_date"], row["reminder_kind"]) for row in db.execute(
        """SELECT employee_id, due_date, reminder_kind FROM tasks WHERE deleted_at IS NULL AND completed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM employees WHERE id = tasks.employee_id AND voided_at IS NOT NULL)""")]


def department_of(item: Person) -> str:
    return (item.employee.department or "").strip() or NO_DEPARTMENT


def day_counts(window: Window, day: date) -> dict:
    """Disjoint attendance counts for the people on the roll on `day`."""
    counts = dict.fromkeys(("present", "late", "trip", "leave", "absent", "offDuty", "unregistered"), 0)
    working = day in window.working
    for item in window.people:
        if not window.on_roll(item, day):
            continue
        cell = window.cells.get(item.employee.id, {}).get(day.isoformat())
        status = cell["status"] if cell else None
        if status == "present":
            counts["late" if cell["late"] else "present"] += 1
        elif status == "business_trip":
            counts["trip"] += 1
        elif status in LEAVE:
            counts["leave"] += 1
        elif status == "absent":
            counts["absent"] += 1
        elif status == "rest" or not working:
            counts["offDuty"] += 1
        else:
            counts["unregistered"] += 1
    return counts


def attendance_rate(counts: dict) -> int | None:
    """(present + late + trip) / (people expected at work); leave and rest are not expected."""
    expected = counts["present"] + counts["late"] + counts["trip"] + counts["absent"] + counts["unregistered"]
    return None if expected == 0 else round(100 * (counts["present"] + counts["late"] + counts["trip"]) / expected)


def summary_metrics(window: Window, tasks: list[OpenTask], query: dict, metric) -> dict[str, dict]:
    """The metrics added in P1, keyed by id; `metric` is the snapshot's own metric builder."""
    end, to = window.end, query["to"]
    period = {"today": "当天", "week": "本周", "month": "本月"}[query["range"]]
    elapsed = window.end <= window.as_of_day
    today = day_counts(window, end)
    staff = sum(today.values())
    day_rate = attendance_rate(today) if end in window.working and elapsed else None

    present = expected = 0
    day = window.start
    while day <= window.until:
        if day in window.working:
            counts = day_counts(window, day)
            present += counts["present"] + counts["late"] + counts["trip"]
            expected += counts["present"] + counts["late"] + counts["trip"] + counts["absent"] + counts["unregistered"]
        day += timedelta(days=1)
    range_rate = round(100 * present / expected) if expected else None

    overdue = sum(task.due_date < to for task in tasks)
    due_today = sum(task.due_date == to for task in tasks)
    horizon = (end + timedelta(days=UPCOMING_DAYS)).isoformat()
    upcoming = {kind: sum(task.reminder_kind == kind and task.due_date <= horizon for task in tasks)
                for kind in REMINDER_KINDS}
    in_range = lambda value: value is not None and window.start <= value <= window.end
    hires = sum(in_range(item.hire) for item in window.people)
    departures = sum(in_range(item.last) for item in window.people)

    def rate_tone(value):
        return "neutral" if value is None else "warning" if value < RATE_WARNING else "good"

    result = {
        "hr.day.attendance_rate": metric(
            "hr.day.attendance_rate", day_rate, "今日出勤率", "%",
            f"{to} 出勤+出差 ÷ 应出勤（在职−休息−请假，未登记按未到计）；非工作日为空", sample=staff, tone=rate_tone(day_rate)),
        "hr.range.attendance_rate": metric(
            "hr.range.attendance_rate", range_rate, f"{period}平均出勤率", "%",
            f"{query['from']} 至 {window.until.isoformat()} 已过工作日的出勤人天 ÷ 应出勤人天", sample=staff,
            tone=rate_tone(range_rate)),
        "hr.tasks.open_due": metric(
            "hr.tasks.open_due", overdue + due_today, "人事待办", "项", f"未完成且在 {to} 前到期的人事待办",
            sample=len(tasks), tone="warning" if overdue else "neutral") | {"note": f"逾期 {overdue} · 今日到期 {due_today}"},
        "hr.range.hires": metric("hr.range.hires", hires, f"{period}入职", "人", f"{query['from']} 至 {to} 的入职日期人数",
                                 sample=len(window.people)),
        "hr.range.departures": metric(
            "hr.range.departures", departures, f"{period}离职", "人", f"{query['from']} 至 {to} 的最后工作日人数",
            sample=len(window.people), tone="warning" if departures and departures >= hires else "neutral"),
        "hr.upcoming.contract_expiring": metric(
            "hr.upcoming.contract_expiring", upcoming["contract"], f"{UPCOMING_DAYS} 天内合同到期", "人",
            f"未处理且在 {horizon} 前到期的合同提醒", sample=len(tasks),
            tone="warning" if upcoming["contract"] else "neutral"),
        "hr.upcoming.probation_due": metric(
            "hr.upcoming.probation_due", upcoming["probation"], f"{UPCOMING_DAYS} 天内转正", "人",
            f"未处理且在 {horizon} 前到期的转正提醒", sample=len(tasks)),
    }
    if query["personIds"]:
        linked = len(window.linked)
        coverage = round(100 * linked / len(query["personIds"]))
        result["hr.mapping.coverage"] = metric(
            "hr.mapping.coverage", coverage, "人员映射覆盖", "%", "请求的销售人员中已对应到人事员工的比例",
            sample=len(query["personIds"]), tone="warning" if coverage < MAPPING_WARNING else "neutral")
    return result


def _days_text(due: date, end: date) -> str:
    gap = (due - end).days
    return "今天到期" if gap == 0 else f"{gap} 天后" if gap > 0 else f"已逾期 {-gap} 天"


def sections_and_alerts(window: Window, tasks: list[OpenTask], query: dict, kpi_ids: list[str],
                        sync: list[dict]) -> tuple[list[dict], list[dict]]:
    end, to = window.end, query["to"]
    elapsed = end <= window.as_of_day
    by_id = {item.employee.id: item for item in window.people}

    daily = []
    day = window.start
    while day <= min(window.end, window.as_of_day):
        daily.append({"date": day.isoformat(), **day_counts(window, day)})
        day += timedelta(days=1)

    # The table shows the latest elapsed working day of the window, so a weekend `to` still shows a real day.
    reference = next((day for day in (window.until - timedelta(days=offset)
                                      for offset in range((window.until - window.start).days + 1))
                      if day in window.working), end) if window.until >= window.start else end
    reference_text = reference.isoformat()
    counted = reference <= window.as_of_day and reference in window.working
    departments: dict[str, dict] = {}
    for item in window.people:
        if not window.on_roll(item, reference):
            continue
        row = departments.setdefault(department_of(item), {"department": department_of(item), "headcount": 0,
                                                           "present": 0, "late": 0, "leave": 0, "absent": 0,
                                                           "unregistered": 0})
        row["headcount"] += 1
        cell = window.cells.get(item.employee.id, {}).get(reference_text)
        status = cell["status"] if cell else None
        row["present"] += status in ("present", "business_trip")
        row["late"] += bool(cell and cell["late"])
        row["leave"] += status in LEAVE
        row["absent"] += status == "absent"
        row["unregistered"] += status is None and counted
    department_rows = sorted(departments.values(), key=lambda row: (-row["headcount"], row["department"]))[:200]

    horizon = end + timedelta(days=UPCOMING_DAYS)
    milestones = []
    for item in window.people:
        for kind, when in (("hire", item.hire), ("departure", item.last)):
            if when is not None and end <= when <= horizon:
                milestones.append({"kind": kind, "name": item.employee.name, "department": department_of(item),
                                   "date": when.isoformat(), "page": "roster"})
    for task in tasks:
        item = by_id.get(task.employee_id or "")
        if task.reminder_kind in REMINDER_KINDS and item and to <= task.due_date <= horizon.isoformat():
            milestones.append({"kind": task.reminder_kind, "name": item.employee.name, "department": department_of(item),
                               "date": task.due_date, "page": "tasks"})
    milestones.sort(key=lambda row: (row["date"], row["kind"], row["name"]))

    sections = [
        {"sectionId": "hr.kpi", "type": "metricGroup", "title": "人事核心指标", "metricIds": kpi_ids},
        {"sectionId": "hr.attendance.daily", "type": "distribution", "title": "出勤分布", "subtitle": "按登记状态，每天一行",
         "rowType": "hr.attendance-day.v1", "rows": daily},
        {"sectionId": "hr.departments", "type": "records", "title": "部门出勤明细",
         "subtitle": f"{reference_text} 按部门汇总" + ("（最近一个工作日）" if reference_text != to else ""),
         "rowType": "hr.department.v1", "rows": department_rows},
        {"sectionId": "hr.milestones", "type": "records", "title": f"人员节点 · 未来 {UPCOMING_DAYS} 天",
         "rowType": "hr.milestone.v1", "rows": milestones[:MAX_ROWS]},
    ]

    alerts = []

    def person_alert(item: Person, **fields):
        person_id = window.linked.get(item.employee.id)
        alerts.append({**fields, **({"personId": person_id} if person_id else {})})

    if elapsed:
        for item in window.people:
            cell = window.cells.get(item.employee.id, {}).get(to)
            if window.on_roll(item, end) and cell and cell["status"] == "absent":
                person_alert(item, id=f"absent:{item.employee.id}:{to}", category="attendance", code="attendance.absent",
                             severity="danger", at=to, drilldown={"target": "hr.attendance", "ref": to},
                             label=f"{item.employee.name} · {department_of(item)} · {to} 缺勤")
    if query["range"] != "today":
        for item in window.people:
            late = sum(bool(cell["late"]) for cell in window.cells.get(item.employee.id, {}).values())
            if late >= LATE_REPEAT:
                person_alert(item, id=f"late:{item.employee.id}:{query['from']}", category="attendance",
                             code="attendance.late_repeat", severity="warning", count=late,
                             drilldown={"target": "hr.attendance"},
                             label=f"{item.employee.name} · {department_of(item)} · 本期迟到 {late} 次")
    unregistered = [item for item in window.people if window.on_roll(item, end) and elapsed and end in window.working
                    and not window.cells.get(item.employee.id, {}).get(to)]
    if unregistered:
        names = "、".join(item.employee.name for item in unregistered[:3]) + ("等" if len(unregistered) > 3 else "")
        alerts.append({"id": f"unregistered:{to}", "category": "attendance", "code": "attendance.unregistered",
                       "severity": "warning", "count": len(unregistered), "at": to,
                       "drilldown": {"target": "hr.attendance", "ref": to},
                       "label": f"{to} 有 {len(unregistered)} 人未登记考勤（{names}）"[:160]})

    for task in sorted(tasks, key=lambda task: task.due_date):
        item = by_id.get(task.employee_id or "")
        if task.reminder_kind not in REMINDER_KINDS or item is None or task.due_date > horizon.isoformat():
            continue
        due = date.fromisoformat(task.due_date)
        urgent = (due - end).days <= URGENT_DAYS
        what = "劳动合同" if task.reminder_kind == "contract" else "试用期"
        after = "到期" if task.reminder_kind == "contract" else "到期，待转正评估"
        person_alert(item, id=f"{task.reminder_kind}:{item.employee.id}:{task.due_date}", category=task.reminder_kind,
                     code=f"tasks.{task.reminder_kind}", at=task.due_date,
                     severity="danger" if urgent and task.reminder_kind == "contract" else "warning",
                     label=f"{item.employee.name} · {department_of(item)} · {what} {task.due_date} {after}（{_days_text(due, end)}）")
    overdue = sum(task.due_date < to and task.reminder_kind not in REMINDER_KINDS for task in tasks)
    if overdue:
        alerts.append({"id": f"tasks-overdue:{to}", "category": "tasks", "code": "tasks.overdue", "severity": "warning",
                       "count": overdue, "label": f"有 {overdue} 项人事待办已逾期"})
    for problem in sync:
        alerts.append({"id": f"sync:{problem['key']}", "category": "sync", "code": f"sync.{problem['key']}",
                       "severity": "warning", "count": problem["count"],
                       "label": f"{problem['label']} {problem['count']} 项" if problem["count"] > 1 else problem["label"]})
    if query["personIds"]:
        linked, total = len(window.linked), len(query["personIds"])
        if 100 * linked < MAPPING_WARNING * total:
            alerts.append({"id": "mapping:coverage", "category": "mapping", "code": "mapping.coverage", "severity": "info",
                           "count": total - linked,
                           "label": f"人员映射覆盖 {linked}/{total}，{total - linked} 人在销售战报中考勤显示「未知」"})
    order = {"danger": 0, "warning": 1, "info": 2}
    alerts.sort(key=lambda alert: order[alert["severity"]])
    return sections, alerts[:200]
