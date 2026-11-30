"""Local workbench API for synthetic identities, tasks, templates and audit history."""

from collections.abc import Callable
from dataclasses import asdict
from datetime import UTC, date, datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
import re
from secrets import token_urlsafe
import sqlite3
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import NAMESPACE_OID, uuid4, uuid5
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field, StringConstraints, UUID4

from directory import FeishuDirectory
from document_files import FILE_TYPES, matches_type, read_upload
from feishu_login import FeishuConfig, FeishuLogin
from local_reminders import ReminderRules, reconcile_reminders
from local_store import Actor, FileDraft, LocalStore, Task, Template, now_text, read_template_file, task_rows
from storage import Employee, ON_ROLL_STATUSES


SESSION_COOKIE = "hr_workbench_demo"
LOCAL_TIME = timezone(timedelta(hours=8))
FIXTURES = Path(__file__).parent / "fixtures"
TEMPLATE_CATEGORIES = ("录用", "入职", "转正", "调岗", "离职", "日常证明", "其他")
TEMPLATE_EXTENSIONS = ("docx", "xlsx", "pdf")
TEMPLATE_ZIP_MAX_BYTES = 100 * 1024 * 1024
SAMPLE_TEMPLATES = (
    ("onboarding", "入职登记表", "入职", "新员工入职时登记基本资料", "docx"),
    ("conversion", "转正考核评估表", "转正", "试用期转正考核", "docx"),
    ("transfer", "调岗审批表", "调岗", "记录员工岗位变更", "docx"),
    ("handover", "离职交接清单", "离职", "记录需移交的资料和设备", "xlsx"),
    ("contract", "劳动合同样例", "合同协议", "核对合同归档流程", "pdf"),
    ("employment", "在职证明模板", "日常证明", "按需出具员工在职证明", "docx"),
)
ACTORS = (Actor("hr-maintainer", "模拟人事 A", maintain_templates=True, review_employee_imports=True, view_sensitive=True, export_sensitive=True,
                view_attendance=True, manage_attendance=True),
          Actor("hr-staff", "模拟人事 B", view_sensitive=True))
SEED_ACTOR = Actor("system", "本地样例")


class Login(BaseModel):
    account: str


class TemplateDownload(BaseModel):
    template_ids: list[Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]] = Field(min_length=1)


class TaskFields(BaseModel):
    title: str = Field(min_length=1, max_length=100)
    employee_id: str | None = None
    owner_id: str
    due_date: date
    due_time: Annotated[str, StringConstraints(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")] | None = None


class TaskDraft(TaskFields):
    id: UUID4


class TaskEdit(TaskFields):
    revision: int = Field(ge=1)


class TaskRevision(BaseModel):
    revision: int = Field(ge=1)


def task_values(fields: TaskFields, enabled_owners: set[str]) -> dict:
    """Normalize a manual task with a valid title and owner."""
    title = fields.title.strip()
    if not title or fields.owner_id not in enabled_owners:
        raise HTTPException(422, "填写事项名称并选择有效负责人")
    values = {"title": title, "employee_id": fields.employee_id, "owner_id": fields.owner_id,
              "due_date": fields.due_date.isoformat()}
    if "due_time" in fields.model_fields_set:
        values["due_time"] = fields.due_time
    return values


TaskIdentifier = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]+$", max_length=64)]


class TaskCompletion(BaseModel):
    task_ids: list[TaskIdentifier] = Field(min_length=1)


class LocalWorkbench:
    """Serve the independent workbench from its local store."""

    def __init__(self, store: LocalStore, max_file_size: int, reminders: ReminderRules | None = None,
                 feishu_config: FeishuConfig | None = None) -> None:
        self.store = store
        self.max_file_size = max_file_size
        self.reminders = reminders
        self.tokens = {token_urlsafe(32): actor for actor in ACTORS} if feishu_config is None else {}
        self.feishu_login = FeishuLogin(feishu_config, store) if feishu_config is not None else None

    def accounts(self) -> list[Actor]:
        return self.feishu_login.accounts() if self.feishu_login else list(ACTORS)

    def sync_reminders(self, db: sqlite3.Connection, today: date | None = None) -> None:
        """Apply reminder rules under the same transaction as any employee edits."""
        if self.reminders is not None:
            owner = db.execute("SELECT actor_id FROM access_accounts WHERE enabled = 1 AND role = 'admin' ORDER BY actor_id LIMIT 1").fetchone() if self.feishu_login else None
            reconcile_reminders(db, self.reminders, today or datetime.now(LOCAL_TIME).date(), owner[0] if owner else ACTORS[0].id)

    def actor(self, request: Request) -> Actor | None:
        if self.feishu_login is not None:
            return self.feishu_login.actor(request)
        return self.tokens.get(request.cookies.get(SESSION_COOKIE, ""))

    def require_actor(self, request: Request) -> Actor:
        actor = self.actor(request)
        if actor is None:
            raise HTTPException(401, "请使用飞书账号登录" if self.feishu_login else "请选择一个模拟人事身份")
        return actor

    def require_maintainer(self, request: Request) -> Actor:
        actor = self.require_actor(request)
        if not actor.maintain_templates:
            raise HTTPException(403, "仅资料维护人可以进行此操作")
        return actor

    def register(self, app: FastAPI, find_employee: Callable[[str], Employee],
                 validate_template: Callable[[str, bytes], None]) -> None:
        """Register local operations on the workbench app."""

        def validate_task(fields: TaskFields) -> dict:
            values = task_values(fields, {person.id for person in self.accounts() if person.enabled})
            if fields.employee_id is not None:
                find_employee(fields.employee_id)
            return values

        if self.feishu_login is not None:
            self.feishu_login.register(app)
        else:
            @app.post("/api/workbench/session")
            def choose_account(login: Login, response: Response):
                for token, actor in self.tokens.items():
                    if login.account == actor.id:
                        response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="strict")
                        return {"actor": asdict(actor)}
                raise HTTPException(422, "请选择有效的模拟人事身份")

        @app.get("/api/workbench/data")
        def workbench_data(request: Request):
            self.require_actor(request)
            today = datetime.now(LOCAL_TIME).date()
            with self.store.connection(write=self.reminders is not None) as db:
                self.sync_reminders(db, today)
                tasks = task_rows(db)
                latest_sync = db.execute("SELECT id,status,message FROM roster_runs ORDER BY CASE WHEN status IN ('reading','preview') THEN 0 ELSE 1 END, created_at DESC LIMIT 1").fetchone()
                attention = dict(latest_sync) if latest_sync and latest_sync['status'] in {'preview','failed','reading'} else None
                pending_imports = db.execute("SELECT count(*) FROM employee_imports WHERE status='pending' AND deleted_at IS NULL").fetchone()[0]
                people = [dict(row) for row in db.execute("""SELECT id, number, json_extract(profile,'$.name') AS name,
                          json_extract(profile,'$.status') AS status FROM employees
                          WHERE voided_at IS NULL ORDER BY number COLLATE NOCASE""")]
            return {
                "today": today,
                "on_roll": sum(person["status"] in ON_ROLL_STATUSES for person in people),
                "employee_choices": [{k: person[k] for k in ("id", "name", "number")} for person in people],
                "sync_attention": attention,
                "pending_imports": pending_imports,
                "tasks": tasks,
                "templates": [template_view(item) for item in self.store.templates()],
            }

        @app.get("/api/workbench/audit")
        def operation_history(request: Request, q: Annotated[str, Query(max_length=150)] = "",
                              page: Annotated[int | None, Query(ge=1, le=10_000)] = None,
                              page_size: Annotated[int, Query(ge=1, le=100)] = 20):
            self.require_actor(request)
            text = q.strip()
            if page is None:
                return {"items": self.store.audit(text)}
            return {"items": self.store.audit(text, offset=(page - 1) * page_size, limit=page_size),
                    "total": self.store.audit_count(text), "page": page, "page_size": page_size}

        @app.post("/api/workbench/tasks", status_code=201)
        def add_task(request: Request, draft: TaskDraft):
            actor = self.require_actor(request)
            task = Task(id=draft.id.hex, **validate_task(draft), created_at=now_text(), created_by=actor.name)
            return self.store.add_task(task, actor)

        @app.post("/api/workbench/tasks/{task_id}/edit")
        def edit_task(request: Request, task_id: str, edit: TaskEdit):
            actor = self.require_actor(request)
            return self.store.edit_task(task_id, edit.revision, actor, validate_task(edit))

        @app.post("/api/workbench/tasks/{task_id}/delete", status_code=204)
        def delete_task(request: Request, task_id: str, change: TaskRevision):
            self.store.delete_task(task_id, change.revision, self.require_actor(request))

        @app.post("/api/workbench/tasks/{task_id}/reopen")
        def reopen_task(request: Request, task_id: str, change: TaskRevision):
            return self.store.reopen_task(task_id, change.revision, self.require_actor(request))

        @app.post("/api/workbench/tasks/{task_id}/complete")
        def complete_task(request: Request, task_id: str):
            return self.store.complete_task(task_id, self.require_actor(request))

        @app.post("/api/workbench/tasks/complete")
        def complete_tasks(request: Request, completion: TaskCompletion):
            return {"count": len(self.store.complete_tasks(completion.task_ids, self.require_actor(request)))}

        @app.get("/api/workbench/templates")
        def list_templates(request: Request):
            self.require_actor(request)
            return {"items": [template_view(item) for item in self.store.templates()], "categories": TEMPLATE_CATEGORIES}

        @app.post("/api/workbench/templates", status_code=201)
        def create_template(
            request: Request, file: Annotated[UploadFile, File()],
            title: Annotated[str, Form(min_length=1, max_length=120)],
            category: Annotated[str, Form()], usage: Annotated[str, Form(max_length=200)] = "",
            proof_kind: Annotated[Literal["employment", "departure"] | None, Form()] = None,
        ):
            actor = self.require_maintainer(request)
            title = title.strip()
            if not title or any(char in '<>:"/\\|?*' or ord(char) < 32 for char in title):
                raise HTTPException(422, "请输入有效的模板名称，避免使用文件名特殊字符")
            if category not in TEMPLATE_CATEGORIES:
                raise HTTPException(422, "请选择有效的模板分类")
            _, extension, contents = read_upload(file, self.max_file_size)
            if extension not in TEMPLATE_EXTENSIONS:
                raise HTTPException(415, "模板仅支持 DOCX、XLSX 或 PDF 文件")
            if proof_kind and (category != "日常证明" or extension != "docx"):
                raise HTTPException(422, "自动填充证明须选择日常证明分类，并上传 DOCX 文件")
            item = Template(proof_kind or uuid4().hex, title, category, usage.strip(), extension, now_text(), actor.name, 1)
            validate_template(item.id, contents)
            with self.store.connection(write=True) as db:
                return template_view(self.store.add_template(db, item, contents, actor))

        @app.get("/api/workbench/templates/{template_id}/versions")
        def template_history(request: Request, template_id: str):
            actor = self.require_actor(request)
            items = [template_view(item, historical=True) for item in self.store.template_versions(template_id)]
            if actor.maintain_templates:
                with self.store.connection() as db:
                    approvals = {row['template_version']: row for row in db.execute(
                        'SELECT template_version,review_id,source_kind FROM hr_ai_template_publications WHERE template_id=?', (template_id,))}
                for item in items:
                    if origin := approvals.get(item['version']):
                        item['publication'] = {'source_kind': origin['source_kind'],
                                               'audit_url': '/hr-archive/api/workbench/audit?q=' + origin['review_id']}
            return {"items": items}

        @app.post("/api/workbench/templates/batch-download")
        def download_templates(request: Request, selection: TemplateDownload):
            self.require_actor(request)
            template_ids = dict.fromkeys(selection.template_ids)
            if len(template_ids) > 100:
                raise HTTPException(422, "每次最多下载 100 份模板，请分批下载")
            contents = BytesIO()
            names: set[str] = set()
            size = 0
            with self.store.connection() as db, ZipFile(contents, "w", ZIP_DEFLATED, compresslevel=3) as archive:
                for template_id in template_ids:
                    item, data = read_template_file(db, template_id)
                    size += len(data)
                    if size > TEMPLATE_ZIP_MAX_BYTES:
                        raise HTTPException(413, "所选模板总大小超过 100 MB，请分批下载")
                    archive.writestr(zip_template_name(item, names), data)
            return Response(contents.getvalue(), media_type="application/zip", headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote('空白模板.zip', safe='')}",
                "Cache-Control": "no-store",
            })

        @app.get("/api/workbench/templates/{template_id}/file")
        def download_template(request: Request, template_id: str, version: Annotated[int | None, Query(ge=1)] = None):
            self.require_actor(request)
            item, contents = self.store.template_file(template_id, version)
            suffix = "" if version is None else f"（第 {item.version} 版）"
            name = quote(f"{item.title}{suffix}.{item.extension}", safe="")
            return Response(contents, media_type=FILE_TYPES[item.extension][1], headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{name}",
            })

        @app.post("/api/workbench/templates/{template_id}/replace")
        def replace_template(
            request: Request, template_id: str, version: Annotated[int, Form()], file: Annotated[UploadFile, File()],
        ):
            actor = self.require_maintainer(request)
            item = self.store.template_versions(template_id)[0]
            contents = file.file.read(self.max_file_size + 1)
            if len(contents) > self.max_file_size:
                raise HTTPException(413, "模板文件最大支持 10 MB")
            if not (file.filename or "").lower().endswith(f".{item.extension}") or not matches_type(contents, item.extension):
                raise HTTPException(415, f"请选择有效的 .{item.extension} 文件")
            validate_template(template_id, contents)
            return template_view(self.store.replace_template(template_id, version, contents, actor))


def template_view(item: Template, *, historical: bool = False) -> dict:
    """Expose metadata and the file route for one template version."""
    suffix = f"?version={item.version}" if historical else ""
    return {**asdict(item), "kind": FILE_TYPES[item.extension][0],
            "file_url": f"/api/workbench/templates/{item.id}/file{suffix}"}


def zip_template_name(item: Template, used: set[str]) -> str:
    """Reserve a unique, portable ZIP entry name for a published template."""
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', "-", item.title).strip(" .") or "模板"
    title = title.encode("utf-8")[:220].decode("utf-8", errors="ignore").rstrip(" .")
    if re.match(r"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", title, re.IGNORECASE):
        title = f"_{title}"
    name = f"{title}.{item.extension}"
    suffix = 2
    while name.casefold() in used:
        name = f"{title} ({suffix}).{item.extension}"
        suffix += 1
    used.add(name.casefold())
    return name


def seed_workbench(store: LocalStore, directory: FeishuDirectory, *, sample_templates: bool) -> None:
    """Initialize the local store with repeatable synthetic employees and example files."""
    if store.is_seeded():
        return
    snapshot = directory.snapshot() if directory.source == 'fixture' else None
    employees = {}
    files = []
    for number, entry in (snapshot.entries.items() if snapshot else []):
        fields = asdict(entry.profile)
        fields["department"] = fields["department"] or ""
        employee = Employee(**fields, id=uuid5(NAMESPACE_OID, f"hr-workbench-fixture:{number}").hex)
        employees[number] = employee
        for item in entry.attachments.items:
            category = "合同与协议" if "合同" in item.category else "个人填写资料" if item.category == "个人填写资料" else "个人附件"
            files.append(FileDraft(item.title, category, item.mime_type, directory.read_attachment(item), employee.id, "档案原件"))

    for filename, title, category, extension in (
        ("office-archive-guide.pdf", "人事资料归档指引.pdf", "办公指南", "pdf"),
        ("template-handover.xlsx", "办公交接记录表.xlsx", "办公表单", "xlsx"),
    ):
        if snapshot:
            files.append(FileDraft(title, category, FILE_TYPES[extension][1], (FIXTURES / filename).read_bytes()))

    current = datetime.now(UTC)
    created = current.isoformat()
    today = current.astimezone(LOCAL_TIME).date()
    tasks = [
        Task(identifier, title, employees[number].id, owner.id, (today + timedelta(days=offset)).isoformat(), created,
             SEED_ACTOR.name, completed_at=created if done else None, completed_by=owner.name if done else None)
        for identifier, title, number, owner, offset, done in (
            ("demo-overdue", "收回离职交接清单", "TEST-002", ACTORS[0], -2, False),
            ("demo-today", "补齐入职签收回执", "TEST-001", ACTORS[1], 0, False),
            ("demo-upcoming", "核对待入职材料清单", "TEST-004", ACTORS[0], 3, False),
            ("demo-done", "确认在职证明已领取", "TEST-003", ACTORS[1], 0, True),
        ) if number in employees
    ]
    templates = [
        (Template(identifier, title, category, usage, extension, created, ACTORS[0].name, 1),
         (FIXTURES / ("employment-proof.docx" if identifier == "employment" else f"template-{identifier}.{extension}")).read_bytes())
        for identifier, title, category, usage, extension in (SAMPLE_TEMPLATES if sample_templates else ())
    ]
    store.seed(list(employees.values()), files, tasks, templates, SEED_ACTOR)
    if not snapshot:
        with store.connection(write=True) as db:
            db.execute("UPDATE workbench_settings SET value='' WHERE key='last_synced_at'")
