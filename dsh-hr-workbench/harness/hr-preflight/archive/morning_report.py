"""The daily HR morning report: collect what needs attention today and post it once to the HR group's Feishu bot."""
from dataclasses import dataclass, field
from datetime import date, datetime, time as clock, timedelta
import json
import logging
import os
from pathlib import Path
import re
from threading import Event
from typing import Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from attendance_calendar import read_calendar, workdays as attendance_workdays
from attendance_week import week_sheet
from cloud_notification import WriteNotification, deliver_card
from hr_knowledge import SENSITIVE_TEXT
from local_store import employee_rows, record_audit, task_rows
from petty_cash import balance_for
from storage import StorageError
from workbench import ACTORS, LOCAL_TIME

LOG = logging.getLogger("uvicorn.error")
ROOT = "/api/workbench/morning-report"
GAPS_PATH = "/api/workbench/materials/gaps"
STALE_SENDING = timedelta(minutes=5)
TITLE_LIMIT = 30
WEEKDAY_NAMES = "一二三四五六日"
SCHEDULE_SETTING = "morning_report_schedule"


# ---------------------------------------------------------------------------
# Configuration


@dataclass(frozen=True)
class ReportContent:
    """Settings used to collect data and build the card."""

    workbench_url: str
    weekdays: frozenset[int]
    detail: str = "names"
    max_names: int = 5
    required_materials: dict[str, tuple[str, ...]] = field(default_factory=dict)


@dataclass(frozen=True, kw_only=True)
class ReportConfig(ReportContent):
    """Validated card and delivery settings from `morning-report.json`."""

    enabled: bool
    destination: WriteNotification = field(repr=False)
    send_at: clock
    latest_at: clock


def config_path(store) -> Path:
    return Path(os.environ.get("HR_MORNING_REPORT_CONFIG") or store.path.with_name("morning-report.json"))


def parse_weekdays(text: str) -> frozenset[int]:
    days: set[int] = set()
    for part in str(text).replace(" ", "").split(","):
        first, _, last = part.partition("-")
        days.update(range(int(first), int(last or first) + 1))
    if not days or not days <= set(range(1, 8)):
        raise ValueError
    return frozenset(days)


def parse_clock(text) -> clock:
    if not isinstance(text, str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", text):
        raise ValueError
    return clock(int(text[:2]), int(text[3:]))


class ScheduleForm(BaseModel):
    """Editable automatic delivery policy; file configuration still owns the bot and card contents."""

    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0, strict=True)
    automatic: bool = Field(strict=True)
    days_mode: Literal["fixed", "attendance"]
    send_at: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    latest_at: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    weekdays: list[Literal[1, 2, 3, 4, 5, 6, 7]] = Field(max_length=7)

    @model_validator(mode="after")
    def valid_schedule(self):
        if self.latest_at <= self.send_at:
            raise ValueError("最晚发送时间须晚于定时发送时间")
        if self.days_mode == "fixed" and not self.weekdays:
            raise ValueError("请至少选择一个发送日")
        self.weekdays = sorted(set(self.weekdays))
        return self


def schedule_for(db, config: ReportConfig) -> ScheduleForm:
    row = db.execute("SELECT value FROM workbench_settings WHERE key=?", (SCHEDULE_SETTING,)).fetchone()
    if row:
        return ScheduleForm.model_validate_json(row[0])
    return ScheduleForm(revision=0, automatic=True, days_mode="fixed", send_at=config.send_at.strftime("%H:%M"),
                        latest_at=config.latest_at.strftime("%H:%M"), weekdays=sorted(config.weekdays))


def schedule_view(schedule: ScheduleForm, config: ReportConfig) -> dict:
    return {**schedule.model_dump(), "detail": config.detail, "max_names": config.max_names}


def load_config(store, categories) -> tuple[ReportConfig | None, str]:
    """Return the configuration, or None and a reason that never repeats the webhook or secret."""
    path = config_path(store)
    if not path.is_file():
        return None, "未配置"
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(raw, dict):
            raise ValueError
    except (OSError, ValueError):
        return None, "配置文件不是有效的 JSON 对象"
    try:
        destination = WriteNotification.parse({"write_notifications": {"webhook": raw.get("webhook"), "secret": raw.get("secret", "")}})
    except ValueError:
        return None, "机器人地址或签名密钥无效，地址须为飞书自定义机器人 webhook"
    url = raw.get("workbench_url")
    parts = urlsplit(url) if isinstance(url, str) else None
    if not parts or not (parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in ("127.0.0.1", "localhost"))) \
            or not parts.netloc or parts.query or parts.fragment:
        return None, "workbench_url 须为工作台的 https 地址"
    try:
        send_at, latest_at = parse_clock(raw.get("send_at", "09:00")), parse_clock(raw.get("latest_at", "11:00"))
    except ValueError:
        return None, "send_at 和 latest_at 须为 HH:MM"
    if latest_at <= send_at:
        return None, "latest_at 须晚于 send_at"
    try:
        weekdays = parse_weekdays(raw["weekdays"]) if "weekdays" in raw else attendance_workdays()
    except (ValueError, TypeError):
        return None, "weekdays 须为 1-7 之间的星期，例如 1-5"
    detail = raw.get("detail", ReportContent.detail)
    if detail not in ("names", "counts"):
        return None, "detail 须为 names 或 counts"
    max_names = raw.get("max_names", ReportContent.max_names)
    if type(max_names) is not int or not 1 <= max_names <= 20:
        return None, "max_names 须为 1 到 20 的整数"
    required = raw.get("required_materials", {})
    if not isinstance(required, dict) or not all(
            isinstance(status, str) and isinstance(items, list) and items and all(item in categories for item in items)
            for status, items in required.items()):
        return None, "required_materials 须按员工状态列出现有资料类别"
    enabled = raw.get("enabled", True)
    if type(enabled) is not bool:
        return None, "enabled 须为 true 或 false"
    return ReportConfig(workbench_url=parts.geturl().rstrip("/") + "/", weekdays=weekdays, detail=detail, max_names=max_names,
                        required_materials={status: tuple(dict.fromkeys(items)) for status, items in required.items()},
                        enabled=enabled, destination=destination, send_at=send_at, latest_at=latest_at), ""


# ---------------------------------------------------------------------------
# Queries


def sync_problems(db, today: date) -> list[dict]:
    """Feishu synchronization problems that still need someone, newest state only."""
    problems = []
    latest = db.execute("""SELECT status, kind FROM roster_runs WHERE kind != 'check'
                           ORDER BY created_at DESC, rowid DESC LIMIT 1""").fetchone()
    if latest and latest["status"] == "failed":
        problems.append({"key": "roster_failed", "label": "花名册最近一次读取失败", "count": 1, "page": "sync"})
    waiting = db.execute("SELECT count(*) FROM roster_runs WHERE status='preview' AND kind='scheduled'").fetchone()[0]
    if waiting:
        problems.append({"key": "roster_preview", "label": "花名册定时同步待确认", "count": waiting, "page": "sync"})
    fields = db.execute("SELECT count(*) FROM roster_field_reviews WHERE status='pending'").fetchone()[0]
    if fields:
        problems.append({"key": "roster_fields", "label": "花名册字段待审核", "count": fields, "page": "confirmations"})
    uncertain = db.execute("SELECT count(*) FROM cloud_reviews WHERE status='uncertain'").fetchone()[0]
    if uncertain:
        problems.append({"key": "cloud_uncertain", "label": "云文档写入结果待核对", "count": uncertain, "page": "confirmations"})
    since = (today - timedelta(days=7)).isoformat()
    notices = db.execute("""SELECT count(*) FROM cloud_reviews WHERE notification IN ('failed', 'unknown')
                            AND created_at >= ?""", (since,)).fetchone()[0]
    if notices:
        problems.append({"key": "cloud_notice", "label": "近 7 天云文档写入通知未送达", "count": notices, "page": "confirmations"})
    return problems


def material_gaps(db, required: dict[str, tuple[str, ...]]) -> dict:
    """Employees in a configured status who lack an active document in a required category."""
    held: dict[str, set[str]] = {}
    for row in db.execute("SELECT employee_id, category FROM documents WHERE voided_at IS NULL AND employee_id IS NOT NULL"):
        held.setdefault(row["employee_id"], set()).add(row["category"])
    employees, counts = [], {}
    for employee in sorted(employee_rows(db), key=lambda item: (item.department, item.number)):
        needed = required.get(employee.status)
        if not needed:
            continue
        missing = [category for category in needed if category not in held.get(employee.id, set())]
        if not missing:
            continue
        for category in missing:
            counts[category] = counts.get(category, 0) + 1
        employees.append({"employee_id": employee.id, "number": employee.number, "name": employee.name,
                          "department": employee.department, "status": employee.status, "missing": missing})
    employees.sort(key=lambda item: (-len(item["missing"]), item["department"], item["number"]))
    return {"categories": counts, "employees": employees, "rules": {status: list(items) for status, items in required.items()}}


def previous_workday(today: date, weekdays: frozenset[int]) -> date:
    day = today - timedelta(days=1)
    for _ in range(7):
        if day.isoweekday() in weekdays:
            return day
        day -= timedelta(days=1)
    return today - timedelta(days=1)


def masked(title: str) -> str:
    text = SENSITIVE_TEXT.sub("〔已脱敏〕", title)
    return text if len(text) <= TITLE_LIMIT else text[:TITLE_LIMIT - 1] + "…"


def collect(db, today: date, config: ReportContent, owners: dict[str, str]) -> dict:
    """Everything the card shows, read in one transaction."""
    people = {employee.id: employee for employee in employee_rows(db)}
    tasks = [task for task in task_rows(db) if not task.completed_at]
    due = sorted((task for task in tasks if task.due_date <= today.isoformat()), key=lambda task: (task.due_date, task.due_time or ""))

    def task_item(task):
        employee = people.get(task.employee_id)
        return {"title": masked(task.title), "due_date": task.due_date, "owner": owners.get(task.owner_id, ""),
                "employee": f"{employee.name}（{employee.number}）" if employee else ""}

    def reminder(kind):
        items = []
        for task in sorted((task for task in tasks if task.reminder_kind == kind), key=lambda task: task.due_date):
            employee = people.get(task.employee_id)
            if employee:
                items.append({"name": employee.name, "number": employee.number, "department": employee.department, "date": task.due_date})
        return items

    calendar = read_calendar(db)
    day = calendar.previous_workday(today) if calendar.saved.rules or calendar.saved.overrides else previous_workday(today, config.weekdays)
    sheet = week_sheet(db, day, day)
    abnormal = sorted({(row["name"], row["number"]) for row in sheet["abnormal"]}, key=lambda item: item[1])
    missing = sorted({(row["name"], row["number"]) for row in sheet["missing"]}, key=lambda item: item[1])
    low = [account["name"] for account in db.execute("SELECT * FROM cash_accounts ORDER BY name").fetchall()
           if balance_for(db, account) < account["threshold_cents"]]
    gaps = material_gaps(db, config.required_materials)
    return {
        "day": today.isoformat(),
        "tasks": {"overdue": [task_item(task) for task in due if task.due_date < today.isoformat()],
                  "today": [task_item(task) for task in due if task.due_date == today.isoformat()]},
        "contracts": reminder("contract"),
        "probation": reminder("probation"),
        "attendance": {"date": day.isoformat(), "abnormal": [{"name": name, "number": number} for name, number in abnormal],
                       "missing": [{"name": name, "number": number} for name, number in missing]},
        "cash": low,
        "sync": sync_problems(db, today),
        "materials": {"categories": gaps["categories"],
                      "employees": [{key: item[key] for key in ("name", "number", "missing")} for item in gaps["employees"]]},
    }


def summary(report: dict) -> dict:
    """Counts only, kept in the delivery history."""
    return {"overdue": len(report["tasks"]["overdue"]), "today": len(report["tasks"]["today"]),
            "contracts": len(report["contracts"]), "probation": len(report["probation"]),
            "attendance_abnormal": len(report["attendance"]["abnormal"]), "attendance_missing": len(report["attendance"]["missing"]),
            "cash": len(report["cash"]), "sync": sum(item["count"] for item in report["sync"]),
            "materials": len(report["materials"]["employees"])}


# ---------------------------------------------------------------------------
# Card


def day_label(text: str) -> str:
    value = date.fromisoformat(text)
    return f"{value.month}月{value.day}日 周{WEEKDAY_NAMES[value.weekday()]}"


def short_day(text: str) -> str:
    value = date.fromisoformat(text)
    return f"{value.month}月{value.day}日"


def listing(items: list[str], config: ReportContent) -> list[str]:
    if config.detail == "counts" or not items:
        return []
    shown = items[:config.max_names]
    return shown + ([f"等 {len(items)} 条"] if len(items) > len(shown) else [])


def card(report: dict, config: ReportContent, generated_at: str) -> dict:
    """A Feishu interactive card in plain text, so names and titles cannot inject markup."""
    def link(params):
        return f"{config.workbench_url}?panel=hr-workbench&{params}"

    sections = []

    def section(title, lines, button, params):
        sections.append({"tag": "div", "text": {"tag": "plain_text", "content": title + "\n" + "\n".join(lines or ["无"])}})
        if button:
            sections.append({"tag": "action", "actions": [{"tag": "button", "text": {"tag": "plain_text", "content": button},
                                                           "type": "default", "url": link(params)}]})
        sections.append({"tag": "hr"})

    overdue, due_today = report["tasks"]["overdue"], report["tasks"]["today"]
    task_lines = [f"已逾期 {len(overdue)} 项，今日到期 {len(due_today)} 项"] if overdue or due_today else []
    task_lines += listing([f"{'逾期' if task in overdue else '今日'} · {task['title']}"
                           + (f" · {task['employee']}" if task["employee"] else "")
                           + (f" · {task['owner']}" if task["owner"] else "") + f" · {short_day(task['due_date'])}"
                           for task in overdue + due_today], config)
    section("【待办】", task_lines, "打开今日工作", "tasks=all")

    contracts, probation = report["contracts"], report["probation"]
    reminder_lines = []
    if contracts:
        reminder_lines.append(f"合同到期 {len(contracts)} 人")
        reminder_lines += listing([f"{item['name']}（{item['number']}）{short_day(item['date'])}到期" for item in contracts], config)
    if probation:
        reminder_lines.append(f"转正 {len(probation)} 人")
        reminder_lines += listing([f"{item['name']}（{item['number']}）{short_day(item['date'])}转正" for item in probation], config)
    section("【合同与转正】", reminder_lines, "查看提醒", "tasks=all")

    attendance = report["attendance"]
    attendance_lines = []
    if attendance["abnormal"]:
        attendance_lines.append(f"异常 {len(attendance['abnormal'])} 人")
        attendance_lines += listing([f"{item['name']}（{item['number']}）" for item in attendance["abnormal"]], config)
    if attendance["missing"]:
        attendance_lines.append(f"未登记 {len(attendance['missing'])} 人")
        attendance_lines += listing([f"{item['name']}（{item['number']}）" for item in attendance["missing"]], config)
    section(f"【考勤 · {day_label(attendance['date'])}】", attendance_lines, "周异常核对", "attendance=week")

    cash = report["cash"]
    section("【备用金】", [f"{len(cash)} 个账户低于提醒线"] + listing(cash, config) if cash else [], "打开备用金", "cash=1")

    sync = report["sync"]
    section("【飞书同步】", [f"{item['label']} {item['count']} 项" for item in sync], "打开审核中心", "confirmations=1")

    materials = report["materials"]
    material_lines = [f"{category}缺 {count} 人" for category, count in materials["categories"].items()]
    material_lines += listing([f"{item['name']}（{item['number']}）缺{'、'.join(item['missing'])}" for item in materials["employees"]], config)
    if not config.required_materials:
        material_lines.append("尚未配置必备材料类别")
    section("【材料缺项】", material_lines, "查看缺项", "materials=gaps")

    quiet = not any((overdue, due_today, contracts, probation, attendance["abnormal"], attendance["missing"], cash, sync,
                     materials["employees"]))
    urgent = bool(overdue or sync)
    title = f"人事晨报 · {day_label(report['day'])}" + (" · 今日无待处理事项" if quiet else "")
    sections.append({"tag": "note", "elements": [{"tag": "plain_text", "content": f"生成于 {generated_at}，数据截至生成时"}]})
    return {"msg_type": "interactive", "card": {
        "config": {"wide_screen_mode": True},
        "header": {"title": {"tag": "plain_text", "content": title}, "template": "orange" if urgent else "blue"},
        "elements": sections}}


# ---------------------------------------------------------------------------
# Delivery


class MorningReport:
    """Build, schedule and deliver the report; every delivery is claimed in SQLite first."""

    def __init__(self, workbench, categories, deliver=deliver_card):
        self.workbench = workbench
        self.store = workbench.store
        self.categories = tuple(categories)
        self.deliver = deliver

    def config(self) -> tuple[ReportConfig | None, str]:
        return load_config(self.store, self.categories)

    def owners(self) -> dict[str, str]:
        names = {actor.id: actor.name for actor in ACTORS}
        try:
            names.update({actor.id: actor.name for actor in self.workbench.accounts()})
        except StorageError:
            pass
        return names

    def build(self, today: date, config: ReportContent) -> tuple[dict, dict]:
        """Refresh reminders and build the current report without contacting Feishu."""
        with self.store.connection(write=True) as db:
            self.workbench.sync_reminders(db, today)
        with self.store.connection() as db:
            report = collect(db, today, config, self.owners())
        generated = datetime.now(LOCAL_TIME)
        return report, card(report, config, f"{generated.month}月{generated.day}日 {generated:%H:%M}")

    def expire_sending(self, db, now: datetime) -> None:
        cutoff = (now - STALE_SENDING).isoformat()
        db.execute("""UPDATE hr_morning_reports SET status='unknown', error='发送过程中断，请确认群内是否已收到'
                      WHERE status='sending' AND created_at < ?""", (cutoff,))

    def send(self, day: date, config: ReportConfig) -> dict:
        """Build and post a claimed day, then record the outcome."""
        try:
            report, message = self.build(day, config)
            outcome = self.deliver(config.destination, message)
            error = {"sent": "", "failed": "飞书拒绝了消息，请检查机器人地址、签名密钥和安全设置",
                     "unknown": "未能确认飞书是否收到，请先在群内核对"}.get(outcome, "未知结果")
            counts = summary(report)
        except Exception:
            LOG.exception("人事晨报生成失败")
            outcome, error, counts = "failed", "晨报生成失败，请查看工作台日志", None
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE hr_morning_reports SET status=?, error=?, sent_at=?,
                          summary=CASE WHEN ? IS NULL THEN summary ELSE hr_encrypt(?) END WHERE day=?""",
                       (outcome if outcome in ("sent", "failed", "unknown") else "unknown", error,
                        datetime.now(LOCAL_TIME).isoformat() if outcome == "sent" else None,
                        None if counts is None else json.dumps(counts), None if counts is None else json.dumps(counts), day.isoformat()))
        return {"day": day.isoformat(), "status": outcome, "error": error}

    def tick(self, now: datetime | None = None) -> dict | None:
        """Claim a due delivery under the schedule held in the same transaction."""
        now = now or datetime.now(LOCAL_TIME)
        config, _ = self.config()
        with self.store.connection(write=True) as db:
            self.expire_sending(db, now)
            if config is None or not config.enabled:
                return None
            schedule = schedule_for(db, config)
            if not schedule.automatic or now.time() < parse_clock(schedule.send_at):
                return None
            date_today = now.date()
            due_day = (read_calendar(db).is_workday(date_today) if schedule.days_mode == "attendance"
                       else date_today.isoweekday() in schedule.weekdays)
            if not due_day:
                return None
            day = date_today.isoformat()
            status = "missed" if now.time() >= parse_clock(schedule.latest_at) else "sending"
            if db.execute("SELECT 1 FROM hr_morning_reports WHERE day=?", (day,)).fetchone():
                return None
            db.execute("""INSERT INTO hr_morning_reports(day, status, trigger, created_at, error)
                          VALUES (?, ?, 'schedule', ?, ?)""",
                       (day, status, now.isoformat(), "超过最晚发送时间，未自动发送" if status == "missed" else ""))
        if status == "missed":
            return {"day": day, "status": "missed"}
        return self.send(now.date(), config)

    def run(self, stopped: Event) -> None:
        while not stopped.is_set():
            try:
                self.tick()
            except Exception:
                LOG.exception("人事晨报定时任务未完成")
            stopped.wait(30)

    def history(self, limit=14, *, db=None) -> list[dict]:
        """Read visible delivery attempts, newest day first."""
        if db is None:
            with self.store.connection() as connection:
                return self.history(limit, db=connection)
        rows = db.execute("""SELECT day, status, trigger, created_at, sent_at, error,
                             CASE WHEN summary IS NOT NULL THEN hr_decrypt(summary) END AS counts
                             FROM hr_morning_reports WHERE history_hidden=0 ORDER BY day DESC LIMIT ?""", (limit,)).fetchall()
        return [{**{key: row[key] for key in ("day", "status", "trigger", "created_at", "sent_at", "error")},
                 "summary": json.loads(row["counts"]) if row["counts"] else None} for row in rows]

    def delete_history(self, actor, day: date, created_at: str) -> None:
        """Hide the reviewed attempt while keeping the claim used for delivery deduplication."""
        key = day.isoformat()
        with self.store.connection(write=True) as db:
            row = db.execute("SELECT status, created_at, history_hidden FROM hr_morning_reports WHERE day=?", (key,)).fetchone()
            if row is None:
                raise HTTPException(404, "找不到该晨报发送记录")
            if row["created_at"] != created_at:
                raise HTTPException(409, "发送记录已更新，请核对最新记录后再删除")
            if row["status"] == "sending":
                raise HTTPException(409, "晨报正在发送，请在发送结束后删除记录")
            if not row["history_hidden"]:
                db.execute("UPDATE hr_morning_reports SET history_hidden=1 WHERE day=?", (key,))
                record_audit(db, actor, "morning_report.history.delete", key, f"删除 {key} 的晨报发送记录",
                             {"status": row["status"], "created_at": created_at})

    def send_now(self, actor, day: date, confirm_resend: bool) -> dict:
        """Send today's report by hand when it was never sent or its last attempt did not succeed."""
        config, reason = self.config()
        if config is None:
            raise HTTPException(409, f"晨报未启用：{reason}")
        now = datetime.now(LOCAL_TIME)
        if day != now.date():
            raise HTTPException(422, "只能手动发送今天的晨报")
        with self.store.connection(write=True) as db:
            self.expire_sending(db, now)
            row = db.execute("SELECT status FROM hr_morning_reports WHERE day=?", (day.isoformat(),)).fetchone()
            if row and row["status"] in ("sent", "sending"):
                raise HTTPException(409, "今天的晨报已发送或正在发送")
            if row and row["status"] == "unknown" and not confirm_resend:
                raise HTTPException(409, "上一次发送结果不确定，请先在群内核对，确认未收到后再重发")
            if row:
                db.execute("""UPDATE hr_morning_reports SET status='sending', trigger='manual', created_at=?, error='', history_hidden=0
                              WHERE day=?""", (now.isoformat(), day.isoformat()))
            else:
                db.execute("""INSERT INTO hr_morning_reports(day, status, trigger, created_at, error)
                              VALUES (?, 'sending', 'manual', ?, '')""", (day.isoformat(), now.isoformat()))
            record_audit(db, actor, "morning_report.send", day.isoformat(), f"手动发送 {day.isoformat()} 人事晨报",
                         {"previous": row["status"] if row else None})
        return self.send(day, config)


class SendForm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: date
    confirm_resend: bool = False


class DeleteHistoryForm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: date
    created_at: str


def register_morning_report(app: FastAPI, workbench, categories) -> MorningReport:
    """Attach the admin endpoints and the missing-materials list; the caller starts `run` in a thread."""
    service = MorningReport(workbench, categories)
    app.state.morning_report = service

    def admin(request: Request):
        actor = workbench.require_actor(request)
        if not actor.manage_access:
            raise HTTPException(403, "仅访问管理员可查看人事晨报")
        return actor

    @app.get(ROOT)
    def status(request: Request):
        admin(request)
        config, reason = service.config()
        state = "disabled" if config is not None and not config.enabled else "ready" if config else "invalid" if reason != "未配置" else "unconfigured"
        today = datetime.now(LOCAL_TIME).date().isoformat()
        with service.store.connection() as db:
            schedule = None if config is None else schedule_view(schedule_for(db, config), config)
            delivery = db.execute("SELECT status FROM hr_morning_reports WHERE day=?", (today,)).fetchone()
            history = service.history(db=db)
        return {"state": state, "reason": reason, "today": today, "today_status": delivery["status"] if delivery else None,
                "schedule": schedule, "history": history}

    @app.post(ROOT + "/history/delete")
    def delete_history(request: Request, form: DeleteHistoryForm):
        service.delete_history(admin(request), form.day, form.created_at)
        return {"deleted": True}

    @app.post(ROOT + "/schedule")
    def update_schedule(request: Request, form: ScheduleForm):
        actor = admin(request)
        config, reason = service.config()
        if config is None:
            raise HTTPException(409, f"晨报尚未配置：{reason}")
        with service.store.connection(write=True) as db:
            current = schedule_for(db, config)
            if current.revision != form.revision:
                raise HTTPException(409, "定时设置已被修改，请刷新后再保存")
            if form != current:
                saved = form.model_copy(update={"revision": form.revision + 1})
                db.execute("INSERT INTO workbench_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                           (SCHEDULE_SETTING, saved.model_dump_json()))
                record_audit(db, actor, "morning_report.schedule", "morning-report", "更新晨报定时设置",
                             {"before": current.model_dump(), "after": saved.model_dump()})
                current = saved
        return schedule_view(current, config)

    @app.get(ROOT + "/preview")
    def preview(request: Request):
        admin(request)
        config, _ = service.config()
        content = config or ReportContent(workbench_url="/", weekdays=attendance_workdays())
        report, message = service.build(datetime.now(LOCAL_TIME).date(), content)
        return {"summary": summary(report), "card": message["card"]}

    @app.post(ROOT + "/send")
    def send(request: Request, form: SendForm):
        return service.send_now(admin(request), form.day, form.confirm_resend)

    @app.get(GAPS_PATH)
    def gaps(request: Request):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "当前账号无权查看员工材料缺项")
        config, _ = service.config()
        required = config.required_materials if config else {}
        with workbench.store.connection() as db:
            return {**material_gaps(db, required), "configured": bool(required)}

    return service


__all__ = ["MorningReport", "ReportConfig", "card", "collect", "load_config", "material_gaps", "previous_workday",
           "register_morning_report", "summary", "sync_problems"]
