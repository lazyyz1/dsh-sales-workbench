"""Persist business roles and browser sessions for Feishu-authorized identities."""
from hashlib import sha256
import logging
import os
from threading import Event
from time import monotonic, time
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field
from access_directory import AccessDirectory, OPEN_ID_PATTERN
from local_store import Actor, LocalStore, record_audit
from storage import StorageError


LOG = logging.getLogger('uvicorn.error')


class AccountChange(BaseModel):
    open_id: str = Field(pattern=OPEN_ID_PATTERN)
    name: str = Field(min_length=1, max_length=100)
    role: Literal['admin', 'reviewer', 'staff']
    enabled: Literal[True] = True
    revision: int = Field(ge=0)


class AccessControl:
    """Apply local business roles to identities authenticated for the Feishu app."""

    def __init__(self, store: LocalStore, config):
        self.store, self.config = store, config
        self.directory = AccessDirectory.from_env(config.app_id, config.app_secret)
        self.owners = config.owner_open_ids
        self.refresh_seconds: int | None = None
        self._hr_snapshot: tuple[float, frozenset[str]] | None = None
        self._review_members: frozenset[str] | None = None
        self._reviews_enabled = os.environ.get("HR_AI_REVIEW") == "1"
        if self.directory is not None:
            refresh = os.environ.get('HR_FEISHU_ACCESS_REFRESH_SECONDS', '60').strip()
            if not refresh.isdecimal() or not 5 <= int(refresh) <= 900:
                raise ValueError('HR_FEISHU_ACCESS_REFRESH_SECONDS 必须为 5 至 900 秒')
            self.refresh_seconds = int(refresh)
        with store.connection(write=True) as db:
            binding = f'{config.tenant_key}:{config.app_id}'
            previous = db.execute("SELECT value FROM workbench_settings WHERE key = 'auth_binding'").fetchone()
            if previous and previous[0] != binding:
                raise ValueError('登录应用或租户与数据库不一致，请恢复原配置')
            previous_policy = db.execute("SELECT value FROM workbench_settings WHERE key = 'access_policy'").fetchone()
            if previous_policy and previous_policy[0] in ('department', 'feishu_owners') and self.owners is None:
                raise ValueError('此数据库须保留 HR_FEISHU_OWNER_OPEN_IDS 以管理业务角色')
            policy = 'feishu_owners' if self.owners is not None else 'feishu'
            if not previous_policy or previous_policy[0] != policy:
                db.execute("""INSERT INTO workbench_settings VALUES ('access_policy', ?)
                              ON CONFLICT(key) DO UPDATE SET value=excluded.value""", (policy,))
                db.execute('DELETE FROM auth_sessions')
                db.execute("UPDATE access_accounts SET role='staff', enabled=1, revision=revision+1 WHERE enabled=0")
            if not previous:
                db.execute("INSERT INTO workbench_settings VALUES ('auth_binding', ?)", (binding,))
            if self.owners is not None:
                db.executemany("""INSERT INTO access_accounts VALUES (?, ?, '业务角色管理员', 'staff', 1, 1)
                                  ON CONFLICT(open_id) DO NOTHING""",
                               [(open_id, 'hr-' + uuid4().hex) for open_id in self.owners])
            elif not previous and config.reviewer_open_id:
                db.execute('INSERT INTO access_accounts VALUES (?, ?, ?, ?, 1, 1)',
                           (config.reviewer_open_id, 'hr-maintainer', '审核人事', 'admin'))
            if not previous and config.staff_open_id and config.staff_open_id not in (self.owners or ()):
                db.execute('INSERT INTO access_accounts VALUES (?, ?, ?, ?, 1, 1)',
                           (config.staff_open_id, 'hr-staff', '资料经办人事', 'staff'))

    def _hr_members(self) -> frozenset[str] | None:
        snapshot = self._hr_snapshot
        return snapshot[1] if snapshot and snapshot[0] > monotonic() else None

    def run_department_roles(self, stopped: Event) -> None:
        """Refresh full HR business access while leaving all Feishu sessions usable."""
        assert self.refresh_seconds is not None
        while not stopped.is_set():
            self.refresh_department_roles()
            stopped.wait(self.refresh_seconds)

    def refresh_department_roles(self) -> None:
        """Publish a complete, bounded membership result. Clear it on upstream failure."""
        assert self.directory is not None and self.refresh_seconds is not None
        started = monotonic()
        try:
            members = self.directory.active_open_ids()
            snapshot = (started + 2 * self.refresh_seconds, members)
        except StorageError:
            members, snapshot = frozenset(), None
            LOG.warning('人事部门核验失败，已暂停部门授予的业务权限，请检查飞书通讯录权限和连接')
        if self._reviews_enabled and members != self._review_members:
            with self.store.connection(write=True) as db:
                staff = db.execute("""SELECT a.open_id, a.actor_id FROM access_accounts a WHERE a.role='staff'
                    AND EXISTS (SELECT 1 FROM hr_ai_reviews r WHERE r.actor_id=a.actor_id AND r.status='pending')""")
                db.executemany("UPDATE hr_ai_reviews SET status='stale' WHERE actor_id=? AND status='pending'",
                               [(row["actor_id"],) for row in staff if row["open_id"] not in members])
                self._hr_snapshot = snapshot
            self._review_members = members
        else:
            self._hr_snapshot = snapshot

    def person(self, row) -> Actor:
        hr_members = self._hr_members()
        full_hr = hr_members is not None and row['open_id'] in hr_members
        privileged = full_hr or row['role'] in ('admin', 'reviewer')
        manage_sync = full_hr or row['role'] == 'admin'
        manage_access = row['role'] == 'admin' if self.owners is None else row['open_id'] in self.owners
        return Actor(row['actor_id'], row['name'], maintain_templates=privileged,
                     review_employee_imports=privileged, view_sensitive=privileged, export_sensitive=privileged,
                     identity_id=f"feishu:{self.config.tenant_key}:{row['open_id']}", manage_access=manage_access,
                     manage_sync=manage_sync, view_attendance=privileged, manage_attendance=privileged)

    def accounts(self) -> list[Actor]:
        with self.store.connection() as db:
            return [self.person(row) for row in db.execute('SELECT * FROM access_accounts ORDER BY actor_id')]

    def actor(self, token: str, db=None) -> Actor | None:
        if db is None:
            with self.store.connection() as connection:
                return self.actor(token, connection)
        row = db.execute('''SELECT a.* FROM auth_sessions s JOIN access_accounts a USING(open_id)
                            WHERE s.token_hash = ? AND s.expires_at > ?''',
                         (sha256(token.encode()).hexdigest(), time())).fetchone()
        return self.person(row) if row else None

    def issue(self, open_id: str, name: str, token: str, previous: str, lifetime: int, *, remember_seconds=None) -> None:
        """Create a staff record when needed and issue the session in the same transaction."""
        with self.store.connection(write=True) as db:
            row = db.execute("""INSERT INTO access_accounts VALUES (?, ?, ?, 'staff', 1, 1)
                                ON CONFLICT(open_id) DO UPDATE SET name=CASE WHEN ?='' THEN access_accounts.name ELSE excluded.name END
                                RETURNING *""", (open_id, 'hr-' + uuid4().hex, name or '飞书用户', name)).fetchone()
            actor = self.person(row)
            db.execute('DELETE FROM auth_sessions WHERE expires_at <= ? OR token_hash = ?',
                       (time(), sha256(previous.encode()).hexdigest()))
            now = time()
            db.execute('INSERT INTO auth_sessions(token_hash, open_id, expires_at, remember_until) VALUES (?, ?, ?, ?)',
                       (sha256(token.encode()).hexdigest(), row['open_id'], now + lifetime,
                        now + remember_seconds if remember_seconds else None))
            record_audit(db, actor, 'auth.login', actor.identity_id, '飞书账号登录', {})

    def remember_activity(self, token, idle_seconds):
        """Extend a valid remembered login without exceeding its original deadline."""
        now = time()
        with self.store.connection(write=True) as db:
            db.execute('''UPDATE auth_sessions SET expires_at=min(remember_until, ?)
                          WHERE token_hash=? AND expires_at>? AND expires_at<min(remember_until, ?)
                          AND open_id IN (SELECT open_id FROM access_accounts WHERE enabled=1)''',
                       (now + idle_seconds, sha256(token.encode()).hexdigest(), now, now + idle_seconds))

    def cookie_age(self, token, open_id):
        """Return the browser lifetime of an active session belonging to this account."""
        now = time()
        with self.store.connection() as db:
            row = db.execute('''SELECT coalesce(s.remember_until, s.expires_at)
                               FROM auth_sessions s JOIN access_accounts a USING(open_id)
                               WHERE s.token_hash=? AND s.open_id=? AND s.expires_at>? AND a.enabled=1''',
                             (sha256(token.encode()).hexdigest(), open_id, now)).fetchone()
        return max(1, int(row[0] - now)) if row else None

    def logout(self, token: str) -> None:
        with self.store.connection(write=True) as db:
            actor = self.actor(token, db)
            db.execute('DELETE FROM auth_sessions WHERE token_hash = ?', (sha256(token.encode()).hexdigest(),))
            if actor:
                record_audit(db, actor, 'auth.logout', actor.identity_id, '飞书账号退出登录', {})

    def register(self, app: FastAPI, cookie: str) -> None:
        """Expose administrator-only business role management with optimistic revisions."""
        def require_admin(request, db):
            actor = self.actor(request.cookies.get(cookie, ''), db)
            if not actor or not actor.manage_access:
                raise HTTPException(403, '仅管理员可以管理业务角色')
            return actor

        @app.get('/api/workbench/access')
        def accounts(request: Request):
            with self.store.connection() as db:
                require_admin(request, db)
                items = [dict(row) for row in db.execute('SELECT open_id, actor_id, name, role, revision FROM access_accounts ORDER BY actor_id')]
                hr_members = self._hr_members()
                for item in items:
                    item['department_hr'] = hr_members is not None and item['open_id'] in hr_members
                    if self.owners is not None:
                        item['owner'] = item['open_id'] in self.owners
                return {
                    'items': items,
                    'directory_configured': self.directory is not None,
                    'department_roles_ready': hr_members is not None,
                    'separate_role_managers': self.owners is not None,
                }

        @app.get('/api/workbench/access/candidates')
        def candidates(request: Request, q: Annotated[str, Query(min_length=1, max_length=80)]):
            with self.store.connection() as db:
                require_admin(request, db)
            if self.directory is None:
                raise HTTPException(503, '尚未配置可搜索的人事部门')
            if not q.strip():
                raise HTTPException(422, '请输入姓名')
            try:
                return {'items': self.directory.search(q.strip())}
            except StorageError:
                raise HTTPException(502, '飞书通讯录读取失败，请核对应用的通讯录权限与人事部门范围') from None

        @app.post('/api/workbench/access')
        def save(request: Request, change: AccountChange):
            with self.store.connection(write=True) as db:
                actor = require_admin(request, db)
                existing = db.execute('SELECT * FROM access_accounts WHERE open_id = ?', (change.open_id,)).fetchone()
                if change.revision != (existing['revision'] if existing else 0):
                    raise HTTPException(409, '账号权限已变更，请刷新后重试')
                if not change.name.strip():
                    raise HTTPException(422, '请填写账号名称')
                if self.owners is None and existing and existing['role'] == 'admin' and change.role != 'admin':
                    count = db.execute("SELECT count(*) FROM access_accounts WHERE enabled = 1 AND role = 'admin'").fetchone()[0]
                    if count <= 1:
                        raise HTTPException(409, '至少保留一名管理员')
                identifier = existing['actor_id'] if existing else 'hr-' + uuid4().hex
                db.execute('''INSERT INTO access_accounts VALUES (?, ?, ?, ?, 1, ?)
                              ON CONFLICT(open_id) DO UPDATE SET name=excluded.name, role=excluded.role,
                              revision=excluded.revision''',
                           (change.open_id, identifier, change.name.strip(), change.role, change.revision + 1))
                db.execute('DELETE FROM auth_sessions WHERE open_id = ?', (change.open_id,))
                record_audit(db, actor, 'access.update', identifier, change.name.strip(),
                             {'role': change.role})
                return {'saved': True}
