"""Company workdays and dated attendance calendar changes."""

from dataclasses import dataclass
from datetime import date, timedelta
import os
import sqlite3
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from local_store import Actor, record_audit


SETTING = "attendance_calendar"
WEEKDAYS = frozenset(range(1, 6))
Mode = Literal["double_weekend", "alternating_saturday"]


def workdays() -> frozenset[int]:
    """Return the deployment's default working weekdays before a calendar is configured."""
    setting = os.environ.get("HR_ATTENDANCE_WORKDAYS", "1-5").replace(" ", "")
    days: set[int] = set()
    try:
        for part in setting.split(","):
            first, _, last = part.partition("-")
            days.update(range(int(first), int(last or first) + 1))
    except ValueError as error:
        raise ValueError("HR_ATTENDANCE_WORKDAYS must list weekdays 1-7, such as 1-5") from error
    if not days or not days <= set(range(1, 8)):
        raise ValueError("HR_ATTENDANCE_WORKDAYS must list weekdays 1-7, such as 1-5")
    return frozenset(days)


class CalendarPattern(BaseModel):
    """A five-day week with an optional working Saturday every other week."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    mode: Mode
    working_saturday: date | None = None

    @model_validator(mode="after")
    def valid_anchor(self):
        if self.mode == "alternating_saturday":
            if self.working_saturday is None or self.working_saturday.isoweekday() != 6:
                raise ValueError("大小周须指定一个确定上班的周六")
        elif self.working_saturday is not None:
            raise ValueError("双休无需指定上班周六")
        return self


class CalendarUpdate(CalendarPattern):
    """Save the selected pattern if the caller's settings revision is current."""

    revision: int = Field(ge=0, strict=True)


class CalendarOverrideUpdate(BaseModel):
    """Override one date, or remove its override with a null working value."""

    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0, strict=True)
    day: date
    working: bool | None = Field(strict=True)


class EffectiveRule(CalendarPattern):
    """A pattern in effect from the workbench's business date."""

    effective_from: date


class SavedCalendar(BaseModel):
    """Validated settings persisted in the workbench database."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    revision: int = Field(default=0, ge=0)
    rules: tuple[EffectiveRule, ...] = ()
    overrides: dict[date, bool] = Field(default_factory=dict)


@dataclass(frozen=True)
class AttendanceCalendar:
    """Resolve dates before and after attendance policy changes."""

    default_weekdays: frozenset[int]
    saved: SavedCalendar

    def rule_on(self, day: date) -> EffectiveRule | None:
        return next((rule for rule in reversed(self.saved.rules) if rule.effective_from <= day), None)

    def is_workday(self, day: date) -> bool:
        if day in self.saved.overrides:
            return self.saved.overrides[day]
        rule = self.rule_on(day)
        if rule is None:
            return day.isoweekday() in self.default_weekdays
        if day.isoweekday() in WEEKDAYS:
            return True
        return day.isoweekday() == 6 and rule.working_saturday is not None and (day - rule.working_saturday).days % 14 == 0

    def working_dates(self, start: date, end: date) -> frozenset[date]:
        days = (start + timedelta(days=offset) for offset in range((end - start).days + 1))
        return frozenset(day for day in days if self.is_workday(day))

    def previous_workday(self, day: date) -> date:
        candidate = day - timedelta(days=1)
        while not self.is_workday(candidate):
            candidate -= timedelta(days=1)
        return candidate


def read_calendar(db: sqlite3.Connection, default_weekdays: frozenset[int] | None = None) -> AttendanceCalendar:
    """Load saved rules with the caller's legacy weekdays as an optional default."""
    row = db.execute("SELECT value FROM workbench_settings WHERE key=?", (SETTING,)).fetchone()
    return AttendanceCalendar(default_weekdays if default_weekdays is not None else workdays(),
                              SavedCalendar.model_validate_json(row[0]) if row else SavedCalendar())


def calendar_view(calendar: AttendanceCalendar, current: date) -> dict:
    rule = calendar.rule_on(current)
    saturday = current + timedelta(days=(6 - current.isoweekday()) % 7)
    return {"revision": calendar.saved.revision, "today": current.isoformat(),
            "mode": rule.mode if rule else "double_weekend" if calendar.default_weekdays == WEEKDAYS else None,
            "working_saturday": rule.working_saturday if rule else None,
            "effective_from": rule.effective_from if rule else None,
            "overrides": [{"date": day, "working": working} for day, working in sorted(calendar.saved.overrides.items())],
            "saturdays": [{"date": day, "working": calendar.is_workday(day), "adjusted": day in calendar.saved.overrides}
                          for day in (saturday + timedelta(days=7 * week) for week in range(4))]}


def require_revision(calendar: AttendanceCalendar, revision: int) -> None:
    if revision != calendar.saved.revision:
        raise HTTPException(409, "考勤设置已被修改，请重新读取后再保存")


def persist(db: sqlite3.Connection, saved: SavedCalendar) -> None:
    db.execute("INSERT INTO workbench_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (SETTING, saved.model_dump_json()))


def save_calendar(db: sqlite3.Connection, actor: Actor, current: date, form: CalendarUpdate) -> dict:
    """Record a rule effective today and leave earlier dates under their existing rules."""
    calendar = read_calendar(db)
    require_revision(calendar, form.revision)
    rule = EffectiveRule(mode=form.mode, working_saturday=form.working_saturday, effective_from=current)
    previous = calendar.rule_on(current)
    if previous and previous.mode == rule.mode and previous.working_saturday == rule.working_saturday:
        return calendar_view(calendar, current)
    earlier = tuple(item for item in calendar.saved.rules if item.effective_from < current)
    saved = SavedCalendar(revision=calendar.saved.revision + 1, rules=(*earlier, rule), overrides=calendar.saved.overrides)
    persist(db, saved)
    record_audit(db, actor, "attendance.calendar", "attendance", "更新考勤工作日设置", rule.model_dump(mode="json"))
    return calendar_view(AttendanceCalendar(calendar.default_weekdays, saved), current)


def save_override(db: sqlite3.Connection, actor: Actor, current: date, form: CalendarOverrideUpdate) -> dict:
    """Save a dated exception without changing the normal two-week rotation."""
    calendar = read_calendar(db)
    require_revision(calendar, form.revision)
    overrides = dict(calendar.saved.overrides)
    if overrides.get(form.day) == form.working:
        return calendar_view(calendar, current)
    if form.working is None:
        overrides.pop(form.day, None)
    else:
        overrides[form.day] = form.working
    saved = SavedCalendar(revision=calendar.saved.revision + 1, rules=calendar.saved.rules, overrides=overrides)
    persist(db, saved)
    record_audit(db, actor, "attendance.calendar.override", "attendance", "更新考勤单日调整", {"date": form.day.isoformat(), "working": form.working})
    return calendar_view(AttendanceCalendar(calendar.default_weekdays, saved), current)
