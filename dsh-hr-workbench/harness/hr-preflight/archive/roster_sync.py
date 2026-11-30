"""Reviewed Feishu roster synchronization with durable runs and field ownership."""
from collections import Counter
from dataclasses import asdict, replace
from datetime import UTC, datetime, timedelta
import json
import os
import re
from pathlib import Path
import sqlite3
from threading import Event
from time import monotonic
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field, ValidationError

from directory import FeishuDirectory, _pilot_employee_map
from employees import NewEmployee
from local_store import Actor, EMPLOYEE_COLUMNS, MissingRecord, StaleRecord, employee_number_key, employee_record, employee_rows, employee_profile, insert_employee, merge_employee_details, now_text, record_audit
from roster_field_reviews import current_review, employee_field, observe_conflicts, record_baselines, review_fields, review_page
from storage import FeishuApiError, RosterConflict, RosterEntry, StorageError

SOURCE_FIELDS = frozenset(('name', 'number', 'department', 'job', 'status', 'hire_date', 'last_day',
                           'manager', 'employment_type', 'work_location', 'email'))
LABELS = {'name': '姓名', 'number': '工号', 'department': '部门', 'job': '岗位', 'status': '在职状态',
          'hire_date': '入职日期', 'last_day': '离职日期', 'manager': '直属上级', 'employment_type': '用工类型',
          'work_location': '工作地点', 'email': '工作邮箱'}
SYSTEM_ACTOR = Actor('roster-scheduler', '飞书定时同步')
REVIEWABLE_FIELDS = SOURCE_FIELDS | {'mobile'}
PREVIEW_TTL = timedelta(minutes=15)
EXPIRED_PREVIEW = '预览已超过 15 分钟，请重新读取最新数据'
SUPERSEDED_PREVIEW = '已有更新的差异预览，请查看最新记录'
OFFBOARDING_STATUSES = frozenset(('待离职', '离职'))
EMPLOYMENT_FIELDS = frozenset(('status', 'last_day'))
REFRESH_EMPLOYMENT_PREVIEW = '请重新读取飞书差异，在同一次同步中确认在职状态和最后工作日'


class SyncSettings(BaseModel):
    revision: int = Field(ge=1)
    scope: Literal['pilot', 'all'] = 'pilot'
    pilot_employees: dict[str, str] = Field(default_factory=dict)
    confirm_all: bool = False
    schedule_enabled: bool = False
    schedule_hour: int = Field(default=2, ge=0, le=23)
    max_auto_changes: int = Field(default=20, ge=1, le=10000)


class ConfirmSync(BaseModel):
    confirmed: Literal[True]


# Fields a reviewer may correct in a preview before it is written; name and work number identify the person and stay as read.
EDITABLE_FIELDS = SOURCE_FIELDS - {'name', 'number'}


class RowCorrection(BaseModel):
    values: dict[str, str]


class ReviewDecision(BaseModel):
    decision: Literal["feishu", "local", "defer"]


def incoming_fields(entry):
    values = {key: value.strip() for key, value in asdict(entry.profile).items()
              if key in entry.present_fields and isinstance(value, str) and value.strip()}
    if isinstance(entry.mobile, str) and entry.mobile.strip():
        values["mobile"] = entry.mobile.strip()
    return values


def same_field(field, local, remote):
    if field in {'number', 'email'}:
        return local.casefold() == remote.casefold()
    if field == 'mobile':
        def digits(value):
            cleaned = re.sub(r'[+()\s-]', '', value)
            return cleaned[2:] if len(cleaned) == 13 and cleaned.startswith('86') else cleaned
        return digits(local) == digits(remote)
    return local == remote


def apply_source_fields(db, employee, values, details):
    updated = replace(employee, **values, details=merge_employee_details(employee.details, details), revision=employee.revision + 1)
    if db.execute('SELECT 1 FROM employees WHERE number=? COLLATE NOCASE AND id!=?', (updated.number, updated.id)).fetchone():
        raise StaleRecord('工号已被另一份档案使用，请先核对')
    db.execute('UPDATE employees SET number=?,profile=?,details=hr_encrypt(?),revision=? WHERE id=?',
               (updated.number, employee_profile(updated), json.dumps(updated.details, ensure_ascii=False), updated.revision, updated.id))


def public_run(run, actor):
    run = {key: value for key, value in run.items() if key != 'employment_fields_checked'}
    if not actor.review_employee_imports:
        return {key: value for key, value in run.items() if key not in {'rows', 'source_key', 'review_count'}}
    if 'rows' not in run:
        return run
    result = {**run, 'rows': [{key: value for key, value in row.items() if key not in {'conflicts', 'review_fields'}} for row in run['rows']]}
    result['review_count'] = sum(sum(field != 'mobile' or actor.view_sensitive for field in row.get('review_fields', ())) for row in run['rows'])
    if not actor.view_sensitive:
        for row in result['rows']:
            row.pop('details', None)
            row['changes'] = [change for change in row['changes'] if change['field'] != 'mobile']
    return result


class ReadTransport:
    """Bound read-only retries and request rate; never retry a business write."""
    def __init__(self, transport, stop: Event, *, interval: float, timeout: int):
        self.transport, self.stop = transport, stop
        self.interval, self.deadline, self.last_request = interval, monotonic() + timeout, 0.0

    def request(self, method, path, **kwargs):
        if method != 'GET':
            raise StorageError('Roster transport only permits reads')
        for attempt in range(3):
            delay = max(0, self.interval - (monotonic() - self.last_request))
            if monotonic() + delay >= self.deadline or self.stop.wait(delay):
                raise StorageError('花名册读取已超时或服务正在停止')
            self.last_request = monotonic()
            try:
                result = self.transport.request(method, path, **kwargs)
                if monotonic() >= self.deadline:
                    raise StorageError('花名册读取超过时限，请缩小范围后重试')
                return result
            except FeishuApiError as error:
                if str(error.feishu_code) != '99991400' or attempt == 2:
                    raise
            if self.stop.wait(2 ** attempt):
                raise StorageError('服务正在停止，本次读取未提交')
        raise StorageError('飞书读取重试次数已用完')


class RosterService:
    """Read full snapshots before planning; commit plans with unchanged local revisions."""
    def __init__(self, workbench, source: str, directory_factory=None):
        self.workbench, self.store, self.source = workbench, workbench.store, source
        self.stop = Event()
        self.timeout = int(os.environ.get('HR_EHR_SYNC_TIMEOUT_SECONDS', '120'))
        self.interval = float(os.environ.get('HR_EHR_REQUEST_INTERVAL_SECONDS', '0.65'))
        if not 15 <= self.timeout <= 1800 or not 0.6 <= self.interval <= 10:
            raise ValueError('同步时限需为 15–1800 秒，请求间隔需为 0.6–10 秒')
        self.directory_factory = directory_factory or self._directory
        config = workbench.feishu_login.config if workbench.feishu_login else None
        self.source_key = f'feishu:{config.tenant_key}:{config.app_id}' if config else 'unconfigured'
        with self.store.connection(write=True) as db:
            self.expire_runs(db)
            db.execute("""UPDATE roster_runs SET status='superseded',message=? WHERE status='preview'
                          AND json_extract(hr_decrypt(payload), '$.employment_fields_checked') IS NULL""",
                       (REFRESH_EMPLOYMENT_PREVIEW,))
            db.execute("""UPDATE roster_runs SET status='superseded',message=? WHERE status='preview' AND id != (
                          SELECT id FROM roster_runs WHERE status='preview' ORDER BY finished_at DESC,id DESC LIMIT 1)""",
                       (SUPERSEDED_PREVIEW,))
            if not db.execute('SELECT 1 FROM roster_settings').fetchone():
                pilot = json.loads(os.environ.get('HR_EHR_PILOT_EMPLOYEES', '{}'))
                if pilot:
                    _pilot_employee_map(pilot)
                db.execute("INSERT INTO roster_settings(id,revision,scope,pilot) VALUES (1,1,'pilot',?)", (json.dumps(pilot),))

    def _directory(self, settings):
        if self.source != 'feishu' or not self.workbench.feishu_login:
            raise StorageError('尚未启用真实飞书来源，请配置 HR_EHR_MODE=feishu 和飞书登录')
        config = self.workbench.feishu_login.config
        if os.environ.get('HR_EHR_APP_ID', config.app_id) != config.app_id:
            raise StorageError('同步与登录必须使用同一个自建应用，请核对配置')
        cli = os.environ.get('HR_EHR_LARK_CLI')
        if cli:
            folder = os.environ.get('HR_EHR_LARK_CONFIG_DIR')
            if not folder:
                raise StorageError('CLI 同步需要指定独立配置目录')
            apps = json.loads((Path(folder) / 'config.json').read_text(encoding='utf-8-sig')).get('apps', [])
            if len(apps) != 1 or apps[0].get('appId') != config.app_id:
                raise StorageError('CLI 必须只绑定当前登录应用，请核对同步配置')
        directory = FeishuDirectory.from_env(scope=settings['scope'], pilot_employees=settings['pilot_employees'])
        directory.transport = ReadTransport(directory.transport, self.stop, interval=self.interval,
                                            timeout=settings.get("read_timeout", self.timeout))
        return directory

    def active_headcount(self, settings):
        """Read the current Feishu scope without creating a synchronization run."""
        return self.directory_factory({**settings, "read_timeout": min(self.timeout, 18)}).active_headcount()

    def attachment_directory(self, employee):
        """Read one linked employee under the currently permitted synchronization scope."""
        with self.store.connection() as db:
            settings = self.settings(db)
            link = db.execute("SELECT source_user_id FROM roster_links WHERE source_key=? AND employee_id=?",
                              (self.source_key, employee.id)).fetchone()
        if not link:
            return None
        source_id = link["source_user_id"]
        if settings["scope"] == "pilot" and settings["pilot_employees"].get(source_id) != employee.number:
            return None
        return self.directory_factory({**settings, "scope": "pilot", "pilot_employees": {source_id: employee.number}})

    def settings(self, db=None):
        if db is None:
            with self.store.connection() as connection:
                return self.settings(connection)
        row = dict(db.execute('SELECT * FROM roster_settings WHERE id=1').fetchone())
        row['pilot_employees'] = json.loads(row.pop('pilot'))
        row['schedule_enabled'] = bool(row['schedule_enabled'])
        return row

    def save_settings(self, form: SyncSettings, actor: Actor):
        if form.scope == 'pilot':
            try:
                _pilot_employee_map(form.pilot_employees)
            except RuntimeError as error:
                raise HTTPException(422, '试点范围需要填写 1–2 个 Open ID 及不同的工号') from error
        elif not form.confirm_all:
            raise HTTPException(422, '请选择确认读取应用获权范围内的全部员工')
        with self.store.connection(write=True) as db:
            before = self.settings(db)
            if before['revision'] != form.revision:
                raise StaleRecord('同步设置已变更，请刷新后重试')
            same_scope = (before['scope'], before['pilot_employees']) == (form.scope, form.pilot_employees)
            verified = same_scope and before['verified_revision'] == before['revision']
            if form.schedule_enabled and not verified:
                raise HTTPException(409, '先完成当前范围的一次无异常人工同步，再开启定时同步')
            revision = form.revision + 1
            db.execute('''UPDATE roster_settings SET revision=?, scope=?, pilot=?, schedule_enabled=?, schedule_hour=?,
                          max_auto_changes=?, verified_revision=? WHERE id=1''',
                       (revision, form.scope, json.dumps(form.pilot_employees), int(form.schedule_enabled), form.schedule_hour,
                        form.max_auto_changes, revision if verified else None))
            record_audit(db, actor, 'roster.settings', 'roster', '飞书同步设置',
                         {'scope': form.scope, 'schedule_enabled': form.schedule_enabled})
        return self.settings()

    def expire_runs(self, db):
        """Close timed-out reads and previews in the caller's write transaction."""
        now = datetime.now(UTC)
        read_cutoff = (now - timedelta(seconds=self.timeout + 30)).isoformat()
        db.execute("UPDATE roster_runs SET status='failed', message='读取中断或超时，请重新发起', finished_at=? WHERE status='reading' AND created_at < ?", (now.isoformat(), read_cutoff))
        db.execute("UPDATE roster_runs SET status='expired',message=? WHERE status='preview' AND finished_at <= ?",
                   (EXPIRED_PREVIEW, (now - PREVIEW_TTL).isoformat()))

    def run(self, identifier: str, db=None):
        if db is None:
            with self.store.connection(write=True) as connection:
                self.expire_runs(connection)
                return self.run(identifier, connection)
        row = db.execute('SELECT *, hr_decrypt(payload) AS decoded FROM roster_runs WHERE id=?', (identifier,)).fetchone()
        if row is None:
            raise HTTPException(404, '同步记录不存在')
        return {**{key: row[key] for key in ('id','status','kind','created_at','finished_at','config_revision','message')},
                **json.loads(row['decoded'])}

    def history(self, offset=0, limit=30, *, db=None):
        if db is None:
            with self.store.connection(write=True) as connection:
                self.expire_runs(connection)
                return self.history(offset, limit, db=connection)
        return [dict(row) for row in db.execute('SELECT id,status,kind,created_at,finished_at,message FROM roster_runs ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?',
                                                (limit, offset))]

    def history_page(self, page: int, size: int):
        with self.store.connection(write=True) as db:
            self.expire_runs(db)
            total = db.execute('SELECT COUNT(*) FROM roster_runs').fetchone()[0]
            return {'items': self.history((page - 1) * size, size, db=db), 'total': total}

    def delete(self, identifier: str, actor: Actor):
        with self.store.connection(write=True) as db:
            self.expire_runs(db)
            run = self.run(identifier, db)
            if run['status'] == 'reading':
                raise HTTPException(409, '读取中的记录不能删除，请等待读取结束')
            db.execute('DELETE FROM roster_runs WHERE id=?', (identifier,))
            record_audit(db, actor, 'roster.deleted', identifier, '删除飞书同步记录', {'status': run['status']})

    def correct(self, identifier: str, source_user_id: str, values: dict[str, str], actor: Actor):
        """Replace previewed values of one person before confirmation; the next read takes Feishu's values again."""
        unknown = set(values) - EDITABLE_FIELDS - {'mobile'}
        if unknown or not values:
            raise HTTPException(422, '只能修改部门、岗位、状态、日期、上级、用工类型、地点、邮箱和手机号码')
        with self.store.connection(write=True) as db:
            run = self.run(identifier, db)
            self._require_pending_preview(run)
            row = next((item for item in run['rows'] if item['source_user_id'] == source_user_id), None)
            if row is None:
                raise HTTPException(404, '预览中没有这位员工')
            if row['action'] != 'create':
                raise StaleRecord('现有档案的字段差异请在待审核中逐项处理')
            existing = None
            row['values'] = {**row['values'], **{key: value.strip() for key, value in values.items() if key != 'mobile'}}
            if 'mobile' in values:
                row['details'] = {**row.get('details', {}), 'mobile': values['mobile'].strip()}
            resolved = {**(asdict(existing) if existing else {'department': ''}), **row['values']}
            if resolved.get('last_day') and resolved.get('status') not in OFFBOARDING_STATUSES:
                raise HTTPException(422, '最后工作日须与待离职或离职状态一起填写')
            try:
                NewEmployee.model_validate({**{key: value for key, value in resolved.items() if key in SOURCE_FIELDS},
                                            'details': row.get('details', {})})
            except ValidationError as error:
                raise HTTPException(422, '修改后的字段格式或状态无效，请核对后再保存') from error
            changes = [{'field': key, 'label': LABELS[key], 'before': getattr(existing, key) if existing else '', 'after': value}
                       for key, value in row['values'].items() if existing is None or getattr(existing, key) != value]
            previous_mobile = existing.details.get('mobile', '') if existing else ''
            mobile = row.get('details', {}).get('mobile')
            if mobile is not None and mobile != previous_mobile:
                changes.append({'field': 'mobile', 'label': '手机号码', 'before': previous_mobile, 'after': mobile})
            row['changes'] = changes
            if row['action'] in ('update', 'unchanged'):
                row['action'] = 'update' if changes else 'unchanged'
            row['edited'] = sorted(set(row.get('edited', [])) | set(values))
            run['counts'] = {action: sum(item['action'] == action for item in run['rows']) for action in ('create', 'link', 'update', 'unchanged')}
            payload = {key: value for key, value in run.items()
                       if key not in ('id', 'status', 'kind', 'created_at', 'finished_at', 'config_revision', 'message')}
            db.execute('UPDATE roster_runs SET payload=hr_encrypt(?) WHERE id=?', (json.dumps(payload, ensure_ascii=False), identifier))
            record_audit(db, actor, 'roster.corrected', identifier, f"修改同步预览：{row['name']}", {'fields': sorted(values)})
            return self.run(identifier, db)

    def prepare(self, actor: Actor, kind='manual'):
        identifier, settings = uuid4().hex, self.settings()
        with self.store.connection(write=True) as db:
            self.expire_runs(db)
            if db.execute("SELECT 1 FROM roster_runs WHERE status='reading'").fetchone():
                raise HTTPException(409, '已有花名册读取任务正在运行，请稍后查看记录')
            if kind == 'scheduled' and db.execute("SELECT 1 FROM roster_runs WHERE status='preview'").fetchone():
                return None
            db.execute("INSERT INTO roster_runs(id,status,kind,actor_id,created_at,config_revision,payload) VALUES (?,'reading',?,?,?,?,hr_encrypt(?))",
                       (identifier, kind, actor.identity_id or actor.id, now_text(), settings['revision'], '{}'))
        try:
            snapshot = self.directory_factory(settings).snapshot(refresh=True)
            with self.store.connection(write=True) as db:
                payload = self.plan(db, snapshot)
                if kind == 'check':
                    payload = {'counts': payload['counts'], 'issues': payload['issues'], 'warnings': payload['warnings']}
                self._finish_read(db, identifier, 'applied' if kind == 'check' else 'preview', payload)
                if kind != 'check':
                    self.expire_runs(db)
                    db.execute("UPDATE roster_runs SET status='superseded',message=? WHERE status='preview' AND id != ?",
                               (SUPERSEDED_PREVIEW, identifier))
                record_audit(db, actor, 'roster.read', identifier, '检查飞书连接' if kind == 'check' else '读取飞书花名册', payload['counts'])
        except (StorageError, RosterConflict, OSError, ValueError, RuntimeError) as error:
            if isinstance(error, FeishuApiError):
                message = f'飞书读取被拒绝（错误码 {error.feishu_code}），请核对应用权限、发布状态及数据范围'
            elif isinstance(error, RosterConflict):
                message = str(error)
            else:
                message = '飞书读取未完成，请核对试点范围、应用配置和网络后重试；员工档案未改变'
            with self.store.connection(write=True) as db:
                self._finish_read(db, identifier, 'failed', {}, message)
                record_audit(db, actor, 'roster.failed', identifier, '飞书同步读取失败', {'reason': message})
        return self.run(identifier)

    def _finish_read(self, db, identifier, status, payload, message=''):
        changed = db.execute("UPDATE roster_runs SET status=?,payload=hr_encrypt(?),message=?,finished_at=? WHERE id=? AND status='reading'",
                             (status, json.dumps(payload, ensure_ascii=False), message, now_text(), identifier))
        if changed.rowcount != 1:
            raise StaleRecord('本次读取已失效，请重新读取花名册')

    def plan(self, db, snapshot):
        employees = {employee.id: employee for employee in employee_rows(db, "all")}
        by_number = {employee_number_key(employee.number): employee for employee in employees.values()}
        links = {row['source_user_id']: dict(row) for row in db.execute('SELECT * FROM roster_links WHERE source_key=?', (self.source_key,))}
        all_links = {row['employee_id']: dict(row) for row in db.execute('SELECT * FROM roster_links')}
        rows, issues, seen_users, seen_numbers = [], [], set(), set()
        warnings = Counter(snapshot.warnings)
        if not snapshot.entries:
            issues.append({'number': '', 'reason': '没有读取到员工，请核对授权范围；现有档案保持不变'})
        for entry in snapshot.entries.values():
            profile, uid = entry.profile, entry.source_user_id
            number_key = employee_number_key(profile.number)
            if not re.fullmatch(r'ou_[A-Za-z0-9_-]{1,117}', uid):
                issues.append({'number': profile.number, 'reason': '缺少有效的飞书 Open ID，暂不自动建档或合并'})
                continue
            if uid in seen_users or number_key in seen_numbers:
                raise RosterConflict('源数据包含重复人员标识或重复工号，请核对后重新读取')
            seen_users.add(uid)
            seen_numbers.add(number_key)
            link = links.get(uid)
            existing = employees.get(link['employee_id']) if link else by_number.get(number_key)
            occupied = by_number.get(number_key)
            if occupied and existing and occupied.id != existing.id:
                issues.append({'number': profile.number, 'reason': '工号已被另一份档案使用'})
                continue
            if existing and not link and (existing.id in all_links or existing.name != profile.name):
                issues.append({'number': profile.number, 'reason': '已有档案身份不一致，请核对工号和姓名后再关联'})
                continue
            incoming = incoming_fields(entry)
            source_status = incoming.get('status')
            has_source_last_day = 'last_day' in incoming
            was_offboarding = existing is not None and existing.status in OFFBOARDING_STATUSES
            is_offboarding = source_status in OFFBOARDING_STATUSES
            if not source_status:
                warnings['employee_status_unavailable'] += 1
            if is_offboarding:
                if not has_source_last_day:
                    warnings['offboarding_last_day_unavailable'] += 1
            elif has_source_last_day:
                warnings['last_day_without_offboarding_status'] += 1
                incoming.pop('last_day')
                if was_offboarding:
                    incoming.pop('status', None)
            elif source_status and was_offboarding and existing.last_day:
                if 'last_day' in entry.present_fields:
                    incoming['last_day'] = ''
                else:
                    warnings['offboarding_last_day_unavailable'] += 1
                    incoming.pop('status')

            sync_employment_fields = is_offboarding or (was_offboarding and 'status' in incoming)
            conflicts = {}
            if existing:
                for field, value in incoming.items():
                    if sync_employment_fields and field in EMPLOYMENT_FIELDS:
                        continue
                    local = employee_field(existing, field)
                    if local:
                        if same_field(field, local, value):
                            incoming[field] = local
                        else:
                            conflicts[field] = {"local": local, "feishu": value}
            accepted = {key: value for key, value in incoming.items() if key not in conflicts}
            values = {key: value for key, value in accepted.items() if key != "mobile"}
            details = {"mobile": accepted["mobile"]} if "mobile" in accepted else {}
            if not existing and not {'name', 'number', 'status'}.issubset(values):
                issues.append({'number': profile.number, 'reason': '新员工缺少姓名、工号或状态'})
                continue
            resolved = {**(asdict(existing) if existing else {'department': ''}), **{key: value for key, value in incoming.items() if key != "mobile"}}
            try:
                NewEmployee.model_validate({
                    **{key: value for key, value in resolved.items() if key in SOURCE_FIELDS},
                    'details': {"mobile": incoming["mobile"]} if "mobile" in incoming else {},
                })
            except ValidationError:
                issues.append({'number': profile.number, 'reason': '员工字段格式或状态无效，请在飞书核对'})
                continue
            changes = [{'field': key, 'label': LABELS[key], 'before': getattr(existing, key) if existing else '', 'after': value}
                       for key, value in values.items() if existing is None or getattr(existing, key) != value]
            previous_mobile = existing.details.get('mobile', '') if existing else ''
            if 'mobile' in details and details['mobile'] != previous_mobile:
                changes.append({'field': 'mobile', 'label': '手机号码', 'before': previous_mobile, 'after': details['mobile']})
            action = 'create' if existing is None else 'link' if not link else 'update' if changes else 'unchanged'
            rows.append({'action': action, 'source_user_id': uid, 'employee_id': existing.id if existing else None,
                         'revision': existing.revision if existing else None, 'number': profile.number, 'name': profile.name,
                         'values': values, 'details': details, 'changes': changes, 'expected_link': link, 'conflicts': conflicts,
                         'review_fields': review_fields(db, self.source_key, uid, conflicts)})
        missing = [employees[link['employee_id']].number for uid, link in links.items() if uid not in seen_users]
        return {'rows': rows, 'issues': issues, 'warnings': dict(warnings), 'missing': missing,
                'employment_fields_checked': True,
                'review_count': sum(len(row['review_fields']) for row in rows),
                'counts': {action: sum(row['action'] == action for row in rows) for action in ('create','link','update','unchanged')},
                'source_key': self.source_key}

    @staticmethod
    def _require_pending_preview(run):
        if run['status'] in ('expired', 'superseded'):
            raise StaleRecord(run['message'])
        if run['status'] != 'preview':
            raise StaleRecord('只有待确认的预览可以处理')
        if datetime.now(UTC) - datetime.fromisoformat(run['finished_at']) >= PREVIEW_TTL:
            raise StaleRecord(EXPIRED_PREVIEW)

    def confirm(self, identifier: str, actor: Actor, *, automatic=False):
        with self.store.connection(write=True) as db:
            run, settings = self.run(identifier, db), self.settings(db)
            if run['kind'] == 'check':
                raise HTTPException(409, '连接检查不包含可提交的同步计划，请先生成差异预览')
            if run['status'] == 'applied':
                return run
            self._require_pending_preview(run)
            if not run.get('employment_fields_checked'):
                raise StaleRecord(REFRESH_EMPLOYMENT_PREVIEW)
            if run['config_revision'] != settings['revision'] or run['source_key'] != self.source_key:
                raise StaleRecord('同步预览或设置已失效，请重新读取')
            if run['issues']:
                raise HTTPException(409, '存在身份或字段异常，请先核对源数据后重新读取')
            if automatic and (run['warnings'] or run['missing'] or sum(run['counts'][key] for key in ('create','link','update')) > settings['max_auto_changes']
                              or any(row['action'] == 'link' or any(change['field'] == 'number' for change in row['changes']) and row['action'] != 'create' for row in run['rows'])):
                return run
            current = {employee.id: employee for employee in employee_rows(db, "all")}
            for item in run['rows']:
                existing = current.get(item['employee_id'])
                if item['employee_id'] and (existing is None or existing.revision != item['revision']):
                    raise StaleRecord('预览后员工档案已修改，请重新读取后确认')
                link = db.execute('SELECT * FROM roster_links WHERE employee_id=?', (item['employee_id'],)).fetchone()
                if (dict(link) if link else None) != item['expected_link']:
                    raise StaleRecord('员工关联已变化，请重新读取')
                source_link = db.execute('SELECT * FROM roster_links WHERE source_key=? AND source_user_id=?',
                                         (self.source_key, item['source_user_id'])).fetchone()
                if (dict(source_link) if source_link else None) != item['expected_link']:
                    raise StaleRecord('飞书人员已经关联其他档案，请重新读取')
                if existing is None:
                    existing = insert_employee(db, RosterEntry(**{'department': '', **item['values']}), actor, item.get('details', {}))
                elif item['changes']:
                    apply_source_fields(db, existing, item['values'], item.get('details', {}))
                db.execute('''INSERT INTO roster_links VALUES (?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET synced_at=excluded.synced_at''',
                           (existing.id, self.source_key, item['source_user_id'], now_text()))
                observe_conflicts(db, self.source_key, item['source_user_id'], existing.id, item['conflicts'])
                record_baselines(db, self.source_key, item['source_user_id'], {**item['values'], **item.get('details', {})})
            self.workbench.sync_reminders(db)
            timestamp = now_text()
            db.execute("UPDATE roster_runs SET status='applied',finished_at=? WHERE id=?", (timestamp, identifier))
            db.execute("INSERT INTO workbench_settings VALUES ('last_synced_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (timestamp,))
            if not automatic and not run['warnings'] and not run['missing']:
                db.execute('UPDATE roster_settings SET verified_revision=revision WHERE id=1')
            record_audit(db, actor, 'roster.applied', identifier, '确认飞书同步', run['counts'])
            return self.run(identifier, db)

    def cancel(self, identifier, actor):
        with self.store.connection(write=True) as db:
            self._require_pending_preview(self.run(identifier, db))
            db.execute("UPDATE roster_runs SET status='cancelled',finished_at=? WHERE id=?", (now_text(), identifier))
            record_audit(db, actor, 'roster.cancelled', identifier, '取消飞书同步预览', {})

    def decide_field(self, identifier, decision, actor):
        """Read Feishu again before resolving the pending local and remote value pair."""
        with self.store.connection(write=decision == 'defer') as db:
            review = current_review(db, identifier, self.source_key)
            if review is None or (review['field'] == 'mobile' and not actor.view_sensitive):
                raise MissingRecord
            if review['status'] != 'pending':
                raise StaleRecord('该字段已处理，请刷新审核列表')
            if decision == 'defer':
                db.execute('UPDATE roster_field_reviews SET deferred_at=?, deferred_by=? WHERE id=?',
                           (now_text(), actor.name, identifier))
                record_audit(db, actor, 'roster.field_review', review['employee_id'], '暂缓花名册字段审核',
                             {'field': review['field'], 'decision': decision})
                return {'saved': True}
            settings = self.settings(db)
        try:
            snapshot = self.directory_factory(settings).snapshot(refresh=True)
        except (StorageError, OSError, ValueError, RuntimeError) as error:
            raise HTTPException(502, '无法重新读取飞书花名册，请稍后再确认') from error
        remote = next((entry for entry in snapshot.entries.values() if entry.source_user_id == review['source_user_id']), None)
        if remote is None:
            raise StaleRecord('本次飞书未返回这位员工，请检查同步范围后重试')
        stale_message = '字段值已变化，审核列表已刷新，请核对最新差异'
        with self.store.connection(write=True) as db:
            current = current_review(db, identifier, self.source_key)
            if current['status'] != 'pending' or self.settings(db)['revision'] != settings['revision']:
                raise StaleRecord('审核项或同步设置已变更，请刷新后重试')
            row = db.execute(f'''SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE id=? AND EXISTS (
                             SELECT 1 FROM roster_links WHERE employee_id=employees.id AND source_key=? AND source_user_id=?
                             )''', (review['employee_id'], self.source_key, review['source_user_id'])).fetchone()
            if row is None:
                raise StaleRecord('员工关联已变化，请重新同步')
            employee = employee_record(row)
            field = review['field']
            local, feishu = employee_field(employee, field), incoming_fields(remote).get(field)
            values = json.loads(current['decoded'])
            offboarding_review = field == 'last_day' or (field == 'status' and any(
                status in OFFBOARDING_STATUSES for status in (local, feishu, values['local'], values['feishu'])
            ))
            stale = offboarding_review or local != values['local'] or feishu != values['feishu']
            patch = {} if field == 'mobile' or not feishu else {field: feishu}
            details = {field: feishu} if field == 'mobile' and feishu else {}
            if feishu and not offboarding_review:
                try:
                    NewEmployee.model_validate({**{key: value for key, value in asdict(employee).items() if key in SOURCE_FIELDS},
                                                **patch, 'details': details})
                except ValidationError as error:
                    raise StaleRecord('飞书最新字段格式无效，请在飞书人事修正后重新同步') from error
            if stale:
                conflicts = {field: {'local': local, 'feishu': feishu}} if (
                    not offboarding_review and local and feishu and not same_field(field, local, feishu)
                ) else {}
                observe_conflicts(db, self.source_key, review['source_user_id'], employee.id, conflicts, field_only=field)
                if offboarding_review:
                    stale_message = REFRESH_EMPLOYMENT_PREVIEW
            else:
                if decision == 'feishu':
                    apply_source_fields(db, employee, patch, details)
                    self.workbench.sync_reminders(db)
                record_baselines(db, self.source_key, review['source_user_id'], {field: feishu if decision == 'feishu' else local})
                db.execute('UPDATE roster_field_reviews SET status=?, reusable=?, decided_at=?, decided_by=? WHERE id=?',
                           (decision, int(decision == 'local'), now_text(), actor.name, identifier))
                record_audit(db, actor, 'roster.field_review', employee.id, employee.name, {'field': field, 'decision': decision})
        if stale:
            raise StaleRecord(stale_message)
        return {'saved': True}

    def register(self, app: FastAPI):
        def reviewer(request):
            actor = self.workbench.require_actor(request)
            if not actor.review_employee_imports:
                raise HTTPException(403, '仅管理员或审核人事可读取并确认飞书同步')
            return actor

        @app.get('/api/roster/me')
        def own_identity(request: Request):
            actor = self.workbench.require_actor(request)
            if not self.workbench.feishu_login or not actor.identity_id:
                raise HTTPException(409, '请先使用飞书账号登录')
            return {'open_id': actor.identity_id.rsplit(':', 1)[1]}

        @app.get('/api/roster/settings')
        def settings(request: Request):
            actor = self.workbench.require_actor(request)
            config = self.workbench.feishu_login.config if self.workbench.feishu_login else None
            values = self.settings()
            if not actor.manage_sync:
                values['pilot_employees'] = {}
            return {**values, 'source': self.source, 'configured': self.source == 'feishu' and config is not None,
                    'company': config.tenant_key if config else '', 'app_id': config.app_id if config else '', 'history': self.history()}

        @app.post('/api/roster/settings')
        def save_settings(request: Request, form: SyncSettings):
            actor = self.workbench.require_actor(request)
            if not actor.manage_sync:
                raise HTTPException(403, '当前角色无权设置飞书同步范围')
            return self.save_settings(form, actor)

        @app.post('/api/roster/check')
        def check(request: Request):
            actor = reviewer(request)
            return public_run(self.prepare(actor, 'check'), actor)

        @app.post('/api/roster/previews')
        def preview(request: Request):
            actor = reviewer(request)
            return public_run(self.prepare(actor), actor)

        @app.get('/api/roster/runs/{identifier}')
        def detail(request: Request, identifier: str):
            actor = self.workbench.require_actor(request)
            return public_run(self.run(identifier), actor)

        @app.post('/api/roster/runs/{identifier}/confirm')
        def confirm(request: Request, identifier: str, form: ConfirmSync):
            actor = reviewer(request)
            return public_run(self.confirm(identifier, actor), actor)

        @app.get('/api/roster/reviews')
        def reviews(request: Request, pending: bool = True, page: int = Query(1, ge=1),
                    size: int = Query(15, ge=1, le=100), q: str = Query('', max_length=150),
                    fields: str = Query('', max_length=200)):
            actor = reviewer(request)
            selected = tuple(dict.fromkeys(field for field in fields.split(',') if field))
            if set(selected) - REVIEWABLE_FIELDS:
                raise HTTPException(422, '请选择有效的花名册字段')
            with self.store.connection() as db:
                return review_page(db, self.source_key, actor, pending, page, size, q.strip(), {**LABELS, 'mobile': '手机号码'},
                                   selected)

        @app.post('/api/roster/reviews/{identifier}/decision')
        def decide(request: Request, identifier: str, form: ReviewDecision):
            return self.decide_field(identifier, form.decision, reviewer(request))

        @app.post('/api/roster/runs/{identifier}/cancel', status_code=204)
        def cancel(request: Request, identifier: str):
            self.cancel(identifier, reviewer(request))

        @app.get('/api/roster/runs')
        def runs(request: Request, page: int = Query(1, ge=1), size: int = Query(10, ge=1, le=100)):
            self.workbench.require_actor(request)
            return self.history_page(page, size)

        @app.post('/api/roster/runs/{identifier}/delete', status_code=204)
        def delete(request: Request, identifier: str):
            self.delete(identifier, reviewer(request))

        @app.post('/api/roster/runs/{identifier}/rows/{source_user_id}')
        def correct(request: Request, identifier: str, source_user_id: str, form: RowCorrection):
            actor = reviewer(request)
            if 'mobile' in form.values and not actor.view_sensitive:
                raise HTTPException(403, '当前人事账号无权修改手机号码')
            return public_run(self.correct(identifier, source_user_id, form.values, actor), actor)
