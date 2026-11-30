"""The weekly attendance review card: the period's exceptions with proposed values, revised and confirmed as one batch."""
from datetime import date, timedelta
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

import attendance
from attendance import LABELS, LookupDay, Status, lookup_day
from attendance_week import MAX_ROWS, RowChange, RowsSave, default_period, save_rows, week_sheet
from local_store import now_text, record_audit

RowKey = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,64}:\d{4}-\d{2}-\d{2}$")]


class WeekChange(BaseModel):
    """A value the person stated for one employee's day."""

    model_config = ConfigDict(extra="forbid")
    employee_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    work_date: LookupDay
    status: Status
    late: StrictBool = False
    early_leave: StrictBool = False


class WeekCommand(BaseModel):
    """The period, an optional department and the changes the person stated."""

    model_config = ConfigDict(extra="forbid")
    start_date: LookupDay | None = None
    end_date: LookupDay | None = None
    department: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)] | None = None
    changes: list[WeekChange] = Field(default_factory=list, max_length=MAX_ROWS)

    def on_absolute_dates(self) -> dict:
        """Pin relative dates to the business day, so a recheck reviews the same period."""
        current = attendance.today()
        first, last = default_period(current)
        start = lookup_day(self.start_date, current) if self.start_date else first
        if self.end_date:
            end = lookup_day(self.end_date, current)
        else:
            end = last if self.start_date is None else min(start + timedelta(days=6), current)
        return {"start": start.isoformat(), "end": end.isoformat(), "department": self.department,
                "changes": [{**change.model_dump(), "work_date": lookup_day(change.work_date, current).isoformat()}
                            for change in self.changes]}


class WeekRowForm(BaseModel):
    """The reviewer's choice for one listed day; a null status leaves it as it is."""

    model_config = ConfigDict(extra="forbid")
    key: RowKey
    status: Status | None
    late: StrictBool = False
    early_leave: StrictBool = False
    selected: StrictBool

    @model_validator(mode="after")
    def flags_need_presence(self):
        if self.status != "present" and (self.late or self.early_leave):
            raise ValueError("只有出勤才可标记迟到或早退")
        return self


class WeekForm(BaseModel):
    """Every listed day as the reviewer left it."""

    model_config = ConfigDict(extra="forbid")
    rows: list[WeekRowForm] = Field(max_length=2000)


def values(cell) -> dict:
    return {"status": cell["status"], "late": bool(cell["late"]), "early_leave": bool(cell["early_leave"])}


def changed(row: dict) -> bool:
    target = row["target"]
    return target is not None and target != row["current"]


def build(db, request: dict, previous: dict | None = None, conflicts: frozenset[str] = frozenset()) -> dict:
    """List the period again and place the stated changes, or the reviewer's earlier choices, on the current rows."""
    sheet = week_sheet(db, date.fromisoformat(request["start"]), date.fromisoformat(request["end"]), request.get("department"))
    rows = []
    for section, items in (("abnormal", sheet["abnormal"]), ("missing", sheet["missing"])):
        for item in items:
            current = values(item) if section == "abnormal" else {"status": None, "late": False, "early_leave": False}
            rows.append({"key": f"{item['employee_id']}:{item['date']}", "section": section, "employee_id": item["employee_id"],
                         "number": item["number"], "name": item["name"], "department": item["department"], "date": item["date"],
                         "revision": item["revision"], "current": current, "has_note": item.get("has_note", False),
                         "updated_by": item.get("updated_by"), "target": current if section == "abnormal" else None,
                         "selected": False, "conflict": False})
    by_key = {row["key"]: row for row in rows}
    ignored = []
    if previous is None:
        numbers = {row["number"].casefold(): row["employee_id"] for row in rows}
        for change in request.get("changes", []):
            employee = numbers.get(change["employee_number"].casefold())
            row = by_key.get(f"{employee}:{change['work_date']}") if employee else None
            target = {"status": change["status"], "late": change["status"] == "present" and change["late"],
                      "early_leave": change["status"] == "present" and change["early_leave"]}
            reason = ("不在本次核对的异常或未登记记录中；已正常登记的日期请用单日考勤卡修改" if row is None
                      else "与当前登记一致" if row["current"] == target else None)
            if reason:
                ignored.append({"employee_number": change["employee_number"], "work_date": change["work_date"],
                                "status": LABELS[change["status"]], "reason": reason})
                continue
            row["target"], row["selected"] = target, True
    else:
        for old in previous["rows"]:
            row = by_key.get(old["key"])
            if row is None or old["key"] in conflicts:
                continue
            row["target"], row["selected"] = old["target"], old["selected"] and changed({**row, "target": old["target"]})
        ignored = previous.get("ignored", [])
    for key in conflicts:
        if key in by_key:
            by_key[key]["conflict"] = True
    return {"start": sheet["start"], "end": sheet["end"], "department": request.get("department"), "workdays": sheet["workdays"],
            "counts": sheet["counts"], "rows": rows, "ignored": ignored, "request": request}


def revise(draft: dict, form: WeekForm) -> dict:
    """Apply the reviewer's choices; only listed days can be changed."""
    by_key = {row["key"]: row for row in draft["rows"]}
    if {row.key for row in form.rows} - set(by_key):
        raise HTTPException(422, "请在审核卡列出的日期内修改")
    for choice in form.rows:
        row = by_key[choice.key]
        if row["section"] == "abnormal" and choice.status is None:
            raise HTTPException(422, "异常记录请选择处理后的状态")
        row["target"] = None if choice.status is None else {
            "status": choice.status, "late": choice.late, "early_leave": choice.early_leave}
        row["selected"] = choice.selected and changed(row)
        row["conflict"] = False
    return draft


def rows_to_save(draft: dict) -> RowsSave:
    chosen = [row for row in draft["rows"] if row["selected"] and changed(row)]
    if not chosen:
        raise HTTPException(422, "请至少勾选一条有变化的记录")
    return RowsSave(source="review", rows=[RowChange(
        employee_id=row["employee_id"], work_date=row["date"], expected_revision=row["revision"],
        status=row["target"]["status"], late=row["target"]["late"], early_leave=row["target"]["early_leave"]) for row in chosen])


def execute(db, review, draft: dict, actor) -> dict:
    """Save the chosen rows with their per-cell checks; raises RowsConflict without writing on any stale row."""
    result = save_rows(db, actor, rows_to_save(draft), review_id=review["id"])
    record_audit(db, actor, "hr.attendance_week.applied", review["id"], "考勤周核对 " + review["id"],
                 {"initiator": review["actor_id"], "version": review["version"], "saved": result["saved"],
                  "period": [draft["start"], draft["end"]], "changes": result["changes"]})
    return {"count": result["saved"], "executed_by": actor.name, "executed_at": now_text(),
            "workbench_href": "/?panel=hr-workbench", "audit_href": "/hr-archive/api/workbench/audit?q=" + review["id"],
            "attendance_week": {"start": draft["start"], "end": draft["end"], "changes": result["changes"]}}


def card(draft: dict) -> dict:
    """What the card shows: the rows and choices, without stored notes."""
    keys = ("key", "section", "number", "name", "department", "date", "current", "target", "selected", "conflict",
            "has_note", "updated_by")
    return {"start": draft["start"], "end": draft["end"], "department": draft.get("department"), "counts": draft["counts"],
            "ignored": draft.get("ignored", []), "rows": [{key: row.get(key) for key in keys} for row in draft["rows"]]}


def summary(draft: dict, origin: dict) -> str:
    """One line for the pending center."""
    start = draft.get("start") or origin.get("start", "")
    end = draft.get("end") or origin.get("end", "")
    span = f"{int(start[5:7])}月{int(start[8:])}日–{int(end[5:7])}月{int(end[8:])}日" if start and end else ""
    counts = draft.get("counts") or {}
    tail = f" · 异常 {counts.get('abnormal', 0)} · 未登记 {counts.get('missing', 0)}" if counts else ""
    return f"考勤周核对 · {span}{tail}" if span else "考勤周核对"


__all__ = ["WeekCommand", "WeekForm", "build", "card", "execute", "revise", "summary"]
