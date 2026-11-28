"""One durable daily synchronization attempt after a reviewed scope is enabled."""
from datetime import datetime, timedelta, timezone
import logging
from fastapi import HTTPException

from roster_sync import SYSTEM_ACTOR

LOG = logging.getLogger('uvicorn.error')
ZONE = timezone(timedelta(hours=8))


def tick(service, now=None):
    """Claim the configured local day in SQLite before starting the scheduled read."""
    now = now or datetime.now(ZONE)
    with service.store.connection(write=True) as db:
        service.expire_runs(db)
        settings = service.settings(db)
        if (not settings['schedule_enabled'] or settings['verified_revision'] != settings['revision']
            or now.hour < settings['schedule_hour'] or settings['schedule_day'] == now.date().isoformat()):
            return
        if db.execute("SELECT 1 FROM roster_runs WHERE status IN ('reading','preview')").fetchone():
            return
        db.execute('UPDATE roster_settings SET schedule_day=? WHERE id=1', (now.date().isoformat(),))
    try:
        result = service.prepare(SYSTEM_ACTOR, 'scheduled')
    except HTTPException as error:
        if error.status_code != 409:
            raise
        result = None
    if result is None:
        with service.store.connection(write=True) as db:
            db.execute("UPDATE roster_settings SET schedule_day='' WHERE id=1 AND schedule_day=?", (now.date().isoformat(),))
        return
    if result['status'] == 'preview' and not result['issues']:
        service.confirm(result['id'], SYSTEM_ACTOR, automatic=True)


def run_scheduler(service):
    """Poll with cancellable waits; failed daily attempts remain in the run history."""
    while not service.stop.is_set():
        try:
            tick(service)
        except Exception:
            LOG.exception('飞书定时同步未完成，请在同步设置中检查任务记录')
        service.stop.wait(30)
