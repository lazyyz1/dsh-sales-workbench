"""Generate HR reminders and record delivery to an isolated simulated inbox."""
from datetime import datetime, timedelta
import logging
from threading import Event
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request

from local_store import now_text
from petty_cash import balance_for
from storage import StorageError
from workbench import LOCAL_TIME, LocalWorkbench


ROOT = "/api/workbench/notices"
LOG = logging.getLogger(__name__)


def collect_notices(db, actor, date: str) -> list[tuple[str, str]]:
    """Derive eligible subjects from the current local records."""
    items = []
    for account in db.execute("SELECT * FROM cash_accounts WHERE owner_id=?", (actor.id,)).fetchall():
        if balance_for(db, account) < account["threshold_cents"]:
            items.append(("cash", f"{account['name']} · 余额低于提醒线"))
    for row in db.execute("""SELECT id, status FROM hr_outbound_changes WHERE actor_id=?
                             AND ((status='pending' AND created_on < ?) OR status='mismatch')""", (actor.id, date)):
        items.append(("outbound", f"模拟变更单 {row['id'][:8]} · " +
                      ("等待上传" if row["status"] == "pending" else "回核结果不一致")))
    for row in db.execute("""SELECT t.title, t.due_date FROM tasks t WHERE t.owner_id=?
                             AND t.due_date <= ? AND t.completed_at IS NULL AND t.reminder_kind IS NOT NULL""",
                          (actor.id, date)):
        items.append(("task", f"{row['title']} · {row['due_date']}"))
    if actor.review_employee_imports:
        for row in db.execute("""SELECT e.number FROM employees e
                                 WHERE json_extract(e.profile, '$.status') IN ('在职', '试用期', '待入职')
                                 AND NOT EXISTS(SELECT 1 FROM documents d WHERE d.employee_id=e.id AND d.voided_at IS NULL)
                                 ORDER BY e.number LIMIT 100"""):
            items.append(("materials", f"{row['number']} · 暂无归档材料"))
    return items


def enqueue_notices(workbench: LocalWorkbench, actors: list, now: datetime) -> int:
    """Enqueue one occurrence per subject, recipient, and local calendar date."""
    day = now.astimezone(LOCAL_TIME).date()
    count = 0
    with workbench.store.connection(write=True) as db:
        workbench.sync_reminders(db, day)
        for actor in actors:
            for kind, subject in collect_notices(db, actor, day.isoformat()):
                count += db.execute("""INSERT INTO hr_simulated_notices (id, subject, actor_id, kind, created_on)
                                       VALUES (?, ?, ?, ?, ?) ON CONFLICT(actor_id, kind, subject, created_on) DO NOTHING""",
                                    (uuid4().hex, subject, actor.id, kind, day.isoformat())).rowcount
    return count


def run_notice_scheduler(workbench: LocalWorkbench, stopped: Event) -> None:
    """Generate local reminders on start and at the next Singapore midnight."""
    while not stopped.is_set():
        now = datetime.now(LOCAL_TIME)
        try:
            enqueue_notices(workbench, workbench.accounts(), now)
            following = datetime.combine(now.date() + timedelta(days=1), datetime.min.time(), tzinfo=LOCAL_TIME)
            delay = max(0, (following - datetime.now(LOCAL_TIME)).total_seconds())
        except StorageError:
            LOG.warning("Simulated HR reminder generation failed")
            delay = 60
        stopped.wait(delay)


def register_notices(app: FastAPI, workbench: LocalWorkbench, simulated: bool) -> None:
    """Expose reminder delivery only in an isolated mock workbench."""
    if not simulated:
        return

    @app.get(ROOT)
    def inbox(request: Request):
        actor = workbench.require_actor(request)
        with workbench.store.connection() as db:
            rows = db.execute("""SELECT * FROM hr_simulated_notices WHERE actor_id=?
                                 ORDER BY created_on DESC, rowid DESC LIMIT 100""", (actor.id,)).fetchall()
            return {"items": list(map(dict, rows))}

    @app.post(ROOT + "/refresh")
    def refresh(request: Request):
        actor = workbench.require_actor(request)
        return {"created": enqueue_notices(workbench, [actor], datetime.now(LOCAL_TIME))}

    @app.post(ROOT + "/{identifier}/simulate")
    def simulate(request: Request, identifier: str):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=True) as db:
            entry = db.execute("SELECT delivered_at FROM hr_simulated_notices WHERE id=? AND actor_id=?",
                               (identifier, actor.id)).fetchone()
            if entry is None:
                raise HTTPException(404, "未找到当前账号的提醒")
            delivery = entry["delivered_at"] or now_text()
            if entry["delivered_at"] is None:
                db.execute("UPDATE hr_simulated_notices SET delivered_at=? WHERE id=?", (delivery, identifier))
        return {"status": "simulated", "delivered_at": delivery}
