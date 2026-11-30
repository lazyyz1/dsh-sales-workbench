"""Independent local workbench and the existing archive API."""

from contextlib import asynccontextmanager
import asyncio
from types import SimpleNamespace
from threading import Event, Thread
from dataclasses import asdict
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from threading import Lock
from typing import Annotated
from urllib.parse import quote
from uuid import UUID
import logging
import os

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from directory import SAFE_INLINE_TYPES, EhrAttachment, FeishuDirectory
from cloud_documents import CloudDocuments, register_cloud_documents
from hr_ai_cloud import CloudAssistant, enabled as cloud_ai_enabled
from employee_intake import register_intake
from document_files import FILE_TYPES, file_label, read_upload
from employee_privacy import SENSITIVE_FIELDS, employee_view
from employee_imports import register_employee_imports
from feishu_roster_imports import register_feishu_roster_imports
from hr_assistant import register_assistant
from hr_ai_queries import ai_access_policy, register_ai_queries
from hr_ai_documents import run_document_cleanup
from hr_ai_reviews import register_ai_reviews, review_enabled
from hr_notices import register_notices, run_notice_scheduler
from material_migration import register_material_migration
from petty_cash import register_cash
from attendance import register_attendance
from attendance_week import register_attendance_week
from morning_report import register_morning_report
from cash_import import register_cash_import
from employees import EMPLOYEE_OPTIONS, register_employees
from employment_proof import (
    DEPARTURE_CATEGORY, PROOF_CATEGORY, InvalidProofTemplate, install_default_proof_template,
    install_departure_proof_template, register_employee_proofs, validate_proof_template,
)
from feishu_login import FeishuConfig, bind_auth_mode, LOGIN_PATH, CALLBACK_PATH, HOST_SESSION_PATH
from library import file_response, material_view, register_library
from local_reminders import ReminderRules
from local_store import PROTECTED_ONBOARDING_MATERIAL, AccessDenied, FileDraft, InvalidCategory, LocalStore, MissingRecord, StaleRecord, can_read_employee_material, employee_rows
from roster_excel import InvalidRosterWorkbook
from roster_sync import RosterService
from roster_schedule import run_scheduler
from storage import DemoStorage, Employee, RosterConflict, RosterSync, StorageError
from workbench import LocalWorkbench, seed_workbench


ROOT = Path(__file__).resolve().parent
MAX_FILE_SIZE = 10 * 1024 * 1024
CATEGORIES = ("签收回执", "入职材料", "在职材料", "离职交接", "其他", "合同与协议", "个人填写资料", "个人附件")
LOG = logging.getLogger("uvicorn.error")


def create_app() -> FastAPI:
    mode = os.environ.get("HR_ARCHIVE_MODE", "local")
    auth_mode = os.environ.get("HR_WORKBENCH_AUTH", "mock")
    if auth_mode not in {"mock", "feishu"} or (auth_mode == "feishu" and mode != "local"):
        raise ValueError("HR_WORKBENCH_AUTH must be mock or feishu; Feishu login requires local storage mode")
    if os.environ.get('HR_FEISHU_OWNER_OPEN_IDS', '').strip() and auth_mode != 'feishu':
        raise ValueError('飞书业务角色管理员须使用 HR_WORKBENCH_AUTH=feishu')
    if os.environ.get('HR_FEISHU_HOST_KEY_FILE', '').strip() and auth_mode != 'feishu':
        raise ValueError('Harness 飞书授权须使用 HR_WORKBENCH_AUTH=feishu')
    feishu_config = FeishuConfig.from_env() if auth_mode == "feishu" else None
    ai_policy = ai_access_policy(feishu_config is not None)
    ai_review = review_enabled()
    ai_cloud = cloud_ai_enabled()
    if ai_review and ai_policy is None:
        raise ValueError("HR_AI_REVIEW requires HR_AI_ACCESS")
    if ai_cloud and not ai_review:
        raise ValueError('HR_AI_CLOUD requires HR_AI_REVIEW')
    categories = (*CATEGORIES, PROOF_CATEGORY, DEPARTURE_CATEGORY, PROTECTED_ONBOARDING_MATERIAL) if mode == "local" else CATEGORIES
    source = os.environ.get('HR_EHR_MODE', 'fixture' if auth_mode == 'mock' else 'disabled')
    if mode == 'local' and source != 'fixture':
        if source not in {'disabled', 'feishu'}:
            raise ValueError('HR_EHR_MODE must be fixture, disabled or feishu')
        if source == 'feishu' and feishu_config is None:
            raise ValueError('真实飞书来源需要飞书登录，不能使用模拟身份访问')
        directory = SimpleNamespace(source=source)
    else:
        directory = FeishuDirectory.from_env()

    local = None
    workbench = None
    if mode == "local" or (mode == "demo" and directory.source == "fixture"):
        path = Path(os.environ.get("HR_WORKBENCH_DB", ROOT.parents[1] / ".cache" / "hr-local" / "workbench.sqlite3"))
        local = LocalStore(path)
        bind_auth_mode(local, feishu_config is not None)
        seed_workbench(local, directory, sample_templates=auth_mode == "mock")
        workbench = LocalWorkbench(local, MAX_FILE_SIZE, ReminderRules.from_env() if mode == "local" else None, feishu_config)
        storage = local
    elif mode == "demo":
        storage = DemoStorage()
    elif mode == "feishu":
        from bitable import BitableStorage

        storage = BitableStorage.from_env()
    else:
        raise RuntimeError("HR_ARCHIVE_MODE must be local, demo or feishu")
    if ai_cloud and workbench is None:
        raise ValueError('HR_AI_CLOUD requires a local workbench')

    write_lock = Lock()
    last_synced_at = None
    roster_service = RosterService(workbench, source) if mode == 'local' else None
    access = workbench.feishu_login.access if workbench and workbench.feishu_login else None
    simulated = mode == "local" and auth_mode == "mock" and source == "fixture"
    remote_attachments = os.environ.get("HR_EHR_ATTACHMENTS", "0")
    if remote_attachments not in {"0", "1"} or (remote_attachments == "1" and (not roster_service or source != "feishu")):
        raise ValueError("HR_EHR_ATTACHMENTS must be 0, or 1 with real Feishu HR synchronization")

    @asynccontextmanager
    async def lifespan(_app):
        workers = []
        if workbench and documents is not None:
            stopped = Event()
            workers.append((stopped, Thread(target=_app.state.cloud_operations.run_notifier, args=(stopped,), name='hr-cloud-notices')))
        if access and access.refresh_seconds is not None:
            stopped = Event()
            workers.append((stopped, Thread(target=access.run_department_roles, args=(stopped,), name='hr-department-roles')))
        if roster_service and source == 'feishu':
            workers.append((roster_service.stop, Thread(target=run_scheduler, args=(roster_service,), name='hr-roster-sync')))
        if simulated:
            stopped = Event()
            workers.append((stopped, Thread(target=run_notice_scheduler, args=(workbench, stopped), name='hr-sample-notices')))
        if ai_cloud:
            stopped = Event()
            workers.append((stopped, Thread(target=_app.state.cloud_assistant.run, args=(stopped,), name='hr-cloud-sync')))
        report = getattr(_app.state, 'morning_report', None)
        if report is not None:
            stopped = Event()
            workers.append((stopped, Thread(target=report.run, args=(stopped,), name='hr-morning-report')))
        if workbench:
            stopped = Event()
            workers.append((stopped, Thread(target=run_document_cleanup, args=(workbench.store, stopped), name='hr-generated-documents')))
        try:
            for _, worker in workers:
                worker.start()
            yield
        finally:
            for stopped, _ in workers:
                stopped.set()
            await asyncio.gather(*(asyncio.to_thread(worker.join) for _, worker in workers if worker.ident is not None))

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.roster_service = roster_service
    trusted_hosts = ["127.0.0.1", "localhost"]
    if feishu_config is not None:
        trusted_hosts.append(feishu_config.host)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=trusted_hosts, www_redirect=False)
    app.mount("/assets", StaticFiles(directory=ROOT / "web"), name="assets")
    public_requests = {("GET", path) for path in (
        "/", "/employees", "/templates", "/library", "/activity", "/access", "/employee-imports", "/roster-sync", "/vue.js",
        "/api/workbench/session",
    )}
    if feishu_config is not None:
        if feishu_config.host_key is None:
            public_requests.update({("GET", LOGIN_PATH), ("GET", CALLBACK_PATH)})
        else:
            public_requests.add(("POST", HOST_SESSION_PATH))
    public_requests.update(("GET", "/assets/" + path.name) for path in (ROOT / "web").iterdir() if path.is_file())
    if auth_mode == "mock" and workbench:
        public_requests.add(("POST", "/api/workbench/session"))

    @app.middleware("http")
    async def restrict_browser_access(request: Request, call_next):
        origin = request.headers.get("origin")
        host = request.headers.get("host")
        if request.method not in {"GET", "HEAD", "OPTIONS"} and (
            request.headers.get("sec-fetch-site") == "cross-site"
            or (origin is not None and origin not in (f"http://{host}", f"https://{host}"))
        ):
            response = JSONResponse({"detail": "请从人事工作台提交操作"}, status_code=403)
        elif (request.method, request.url.path) not in public_requests and (
            workbench is None or not workbench.actor(request)
        ):
            response = JSONResponse({"detail": "请使用飞书账号登录" if feishu_config else "请选择一个模拟人事身份"}, status_code=401)
        else:
            response = await call_next(request)
        rejected = getattr(request.state, 'hr_document_fingerprint', None)
        if response.status_code == 428 and rejected and workbench and workbench.feishu_login:
            try:
                await run_in_threadpool(workbench.feishu_login.document_access_rejected, request, rejected)
            except StorageError as error:
                LOG.warning("Could not mark rejected Feishu credential: %s", error)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.exception_handler(StorageError)
    async def storage_failed(request: Request, error: StorageError):
        LOG.warning("Archive storage: %s", error)
        path = request.url.path
        if workbench:
            detail = "本地工作台暂时无法完成操作，请重试"
        elif path == "/api/roster/sync":
            detail = "花名册同步未完成。请核查飞书权限和档案表字段，再重新同步"
        elif "/ehr-attachments" in path:
            detail = "暂时无法读取飞书人事附件，请刷新重试"
        elif path == "/api/workbench/library":
            detail = "暂时无法读取资料库，请重试"
        elif request.method == "POST":
            detail = "暂时无法确认归档结果，请用同一份文件重试"
        else:
            detail = "暂时无法读取档案，请刷新重试"
        return JSONResponse({"detail": detail}, status_code=502)

    @app.exception_handler(RosterConflict)
    async def roster_conflict(_request: Request, error: RosterConflict):
        return JSONResponse({"detail": str(error)}, status_code=409)

    @app.exception_handler(MissingRecord)
    async def missing_record(_request: Request, _error: MissingRecord):
        return JSONResponse({"detail": "记录不存在或已作废"}, status_code=404)

    @app.exception_handler(StaleRecord)
    async def stale_record(_request: Request, error: StaleRecord):
        return JSONResponse({"detail": str(error)}, status_code=409)

    @app.exception_handler(AccessDenied)
    async def access_denied(_request: Request, _error: AccessDenied):
        return JSONResponse({"detail": "当前账号没有这份资料的操作权限"}, status_code=403)

    @app.exception_handler(InvalidCategory)
    async def invalid_category(_request: Request, _error: InvalidCategory):
        return JSONResponse({"detail": "请选择有效的资料分类"}, status_code=422)

    @app.exception_handler(InvalidRosterWorkbook)
    async def invalid_roster_workbook(_request: Request, error: InvalidRosterWorkbook):
        return JSONResponse({"detail": str(error)}, status_code=422)

    @app.exception_handler(InvalidProofTemplate)
    async def invalid_proof_template(_request: Request, error: InvalidProofTemplate):
        return JSONResponse({"detail": str(error)}, status_code=422)

    @app.get("/")
    @app.get("/employees")
    @app.get("/templates")
    @app.get("/library")
    @app.get("/activity")
    @app.get("/access")
    @app.get("/roster-sync")
    @app.get("/employee-imports")
    @app.get("/employees/{employee_id}")
    def page(employee_id: str | None = None):
        return FileResponse(ROOT / "index.html")

    @app.get("/vue.js")
    def vue():
        return FileResponse(
            ROOT.parents[1] / "website/node_modules/vue/dist/vue.esm-browser.prod.js",
            media_type="text/javascript",
        )

    @app.get("/api/employees")
    def employees(request: Request, archived: bool = False):
        actor = workbench.require_actor(request) if workbench else None
        if archived and (local is None or actor is None or not actor.review_employee_imports):
            raise HTTPException(403, "仅授权人事可查看已作废档案")
        options = EMPLOYEE_OPTIONS if mode == "local" else None
        if options and actor is not None and not actor.view_sensitive:
            groups = [{**group, "fields": [item for item in group["fields"] if item["key"] not in SENSITIVE_FIELDS]}
                      for group in options["detail_groups"]]
            options = {**options, "detail_groups": [group for group in groups if group["fields"]]}
        with write_lock:
            links = {}
            archived_info = {}
            if local:
                with local.connection() as db:
                    profiles = employee_rows(db, "voided" if archived else "active")
                    links = {row['employee_id']: row['synced_at'] for row in db.execute('SELECT employee_id,synced_at FROM roster_links')}
                    if archived:
                        archived_info = {row["id"]: dict(row) for row in db.execute(
                            "SELECT id, voided_at, voided_by, void_reason FROM employees WHERE voided_at IS NOT NULL")}
            else:
                profiles = archive_employees()
            return {
                "mode": mode, "directory_source": directory.source,
                "archive_scope": "voided" if archived else "active", "employees": [
                    {**local_employee_view(employee, actor, links), **archived_info.get(employee.id, {})} for employee in profiles],
                "categories": categories, "last_synced_at": local.last_synced_at() if local else last_synced_at,
                "employee_options": options,
            }

    @app.get("/api/workbench/session")
    def workbench_session(request: Request):
        if workbench is None:
            return {"available": False}
        actor = workbench.actor(request)
        def public_account(person):
            return {key: value for key, value in asdict(person).items() if key != "identity_id"}
        return {"available": True, "auth_mode": auth_mode,
                "feishu_quick_login": bool(feishu_config and feishu_config.host_key is not None),
                "feishu_document_reauth_required": bool(actor and workbench.feishu_login
                                                       and workbench.feishu_login.document_reauth_required(request)),
                "accounts": [public_account(person) for person in workbench.accounts()] if actor or auth_mode == "mock" else [],
                "actor": public_account(actor) if actor else None,
                "access_check_seconds": min(30, access.refresh_seconds or 30) if access and actor else None}

    def local_employee_view(employee, actor, links):
        item = employee_view(employee, actor)
        if local:
            item.update(source='feishu' if employee.id in links else 'local', synced_at=links.get(employee.id))
        return item

    def archive_employees() -> list[Employee]:
        if local:
            return storage.employees()
        return [employee for employee in storage.employees() if directory.accepts_employee(employee.number)]

    @app.post("/api/roster/sync")
    def sync_roster(request: Request):
        nonlocal last_synced_at
        if feishu_config is not None or source != "fixture":
            raise HTTPException(409, "请通过飞书同步页面读取差异并确认")
        with write_lock:
            snapshot = directory.snapshot(refresh=True)
            profiles = [entry.profile for entry in snapshot.entries.values()]
            if workbench:
                result = workbench.store.sync_roster(profiles, workbench.require_actor(request))
            else:
                result = storage.sync_roster(profiles) if profiles else RosterSync(0, 0, 0)
            if profiles:
                last_synced_at = datetime.now(UTC)
        LOG.info(
            "Roster sync: created=%s updated=%s unchanged=%s skipped=%s warnings=%s",
            result.created, result.updated, result.unchanged, snapshot.skipped, snapshot.warnings,
        )
        payload = asdict(result)
        if snapshot.warnings:
            payload.update(skipped=snapshot.skipped, warnings=snapshot.warnings)
        return payload

    def require_employee(employee_id: str, request: Request | None = None) -> Employee:
        employee = next((employee for employee in archive_employees() if employee.id == employee_id), None)
        if employee is None and local and request and workbench.require_actor(request).review_employee_imports:
            with local.connection() as db:
                employee = next((record for record in employee_rows(db, "voided") if record.id == employee_id), None)
        if employee is None:
            raise HTTPException(404, "未找到对应员工档案。")
        return employee

    def employee_source_for_attachments(request: Request, employee):
        if not local:
            return directory
        if remote_attachments == "1" and workbench.require_actor(request).view_sensitive:
            return roster_service.attachment_directory(employee)
        return None

    @app.get("/api/employees/{employee_id}/ehr-attachments")
    def ehr_attachments(request: Request, employee_id: str):
        employee = require_employee(employee_id, request)
        actor = workbench.require_actor(request) if workbench else None
        items = [material_view(item) for item in local.documents(employee_id)
                 if item.source == "档案原件" and can_read_employee_material(actor, item.category, sensitive=item.sensitive)] if local else []
        upstream = employee_source_for_attachments(request, employee)
        if upstream is None:
            return {"items": items, "incomplete": False}
        try:
            attachments = upstream.attachments(employee.number)
        except StorageError:
            if local:
                return {"items": items, "incomplete": True}
            raise
        return {
            "items": [*items, *(ehr_file_view(employee_id, item) for item in attachments.items)],
            "incomplete": attachments.incomplete,
        }

    @app.get("/api/employees/{employee_id}/ehr-attachments/{attachment_id}/file")
    def ehr_attachment(request: Request, employee_id: str, attachment_id: str, download: bool = False):
        employee = require_employee(employee_id, request)
        upstream = employee_source_for_attachments(request, employee)
        item = next((item for item in upstream.attachments(employee.number).items if item.id == attachment_id), None) if upstream else None
        if item is None:
            raise HTTPException(404, "当前员工档案下没有这份飞书人事附件。")
        content = upstream.read_attachment(item)
        if not content or (item.mime_type == "application/pdf" and not content.startswith(b"%PDF-")):
            raise StorageError("Feishu HR attachment did not match its file type")
        inline = item.mime_type in SAFE_INLINE_TYPES
        disposition = "inline" if inline and not download else "attachment"
        return Response(
            content, media_type=item.mime_type if inline else "application/octet-stream",
            headers={"Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(item.title, safe='')}"},
        )

    @app.get("/api/employees/{employee_id}/materials")
    def materials(request: Request, employee_id: str):
        require_employee(employee_id, request)
        if local:
            actor = workbench.require_actor(request)
            return [material_view(item) for item in local.documents(employee_id)
                    if item.source != "档案原件" and can_read_employee_material(actor, item.category, sensitive=item.sensitive)]
        items = sorted(storage.materials(employee_id), key=lambda item: item.saved_at, reverse=True)
        return [material_view(item) for item in items]

    @app.post("/api/employees/{employee_id}/materials/validate")
    def validate_material(employee_id: str, pdf: Annotated[UploadFile, File()]):
        require_employee(employee_id)
        read_upload(pdf, MAX_FILE_SIZE, pdf_only=workbench is None)
        return {"valid": True}

    @app.post("/api/employees/{employee_id}/materials")
    def upload(
        request: Request, employee_id: str, category: Annotated[str, Form()], pdf: Annotated[UploadFile, File()]
    ):
        require_employee(employee_id)
        if category not in categories:
            raise HTTPException(422, "请选择有效的材料分类。")
        filename, extension, contents = read_upload(pdf, MAX_FILE_SIZE, pdf_only=workbench is None)
        if workbench:
            draft = FileDraft(filename, category, FILE_TYPES[extension][1], contents, employee_id, "补充归档")
            item, duplicate = workbench.store.add_file(draft, workbench.require_actor(request))
        else:
            digest = sha256(employee_id.encode("utf-8") + b"\0" + contents).digest()
            archive_key = str(UUID(bytes=digest[:16], version=4))
            with write_lock:
                item, duplicate = storage.save(employee_id, archive_key, filename, category, contents)
        return JSONResponse(
            {"material": material_view(item), "duplicate": duplicate},
            status_code=200 if duplicate else 201,
        )

    @app.get("/api/employees/{employee_id}/materials/{material_id}/pdf")
    @app.get("/api/employees/{employee_id}/materials/{material_id}/file")
    def open_material(request: Request, employee_id: str, material_id: str, download: bool = False, preview_image: bool = False):
        require_employee(employee_id, request)
        if local:
            item, contents = local.file(employee_id, material_id, actor=workbench.require_actor(request))
        else:
            item = storage.get(employee_id, material_id)
            if item is None:
                raise MissingRecord
            contents = storage.read(item)
        if request.url.path.endswith("/pdf") and item.mime_type != "application/pdf":
            raise MissingRecord
        if len(contents) != item.size or (item.mime_type == "application/pdf" and not contents.startswith(b"%PDF-")):
            raise StorageError("Material readback did not match archived file metadata")
        return file_response(item, contents, download, preview_image=preview_image)

    if workbench:
        workbench.register(app, require_employee, validate_proof_template)
        documents = CloudDocuments.from_env(feishu_config)
        register_cloud_documents(app, workbench, documents)
        if ai_cloud:
            if documents is None:
                raise ValueError('HR_AI_CLOUD requires a configured Feishu cloud provider')
            app.state.cloud_assistant = CloudAssistant(workbench, app.state.cloud_operations)
        if ai_policy:
            register_ai_queries(app, workbench, ai_policy, roster_service, remote_attachments=remote_attachments == "1")
            if ai_review:
                register_ai_reviews(app, workbench, roster_service)
        register_library(app, workbench, categories)
        if mode == "local":
            if auth_mode == "mock":
                install_default_proof_template(workbench.store)
                install_departure_proof_template(workbench.store)
            register_employees(app, workbench)
            register_intake(app, workbench)
            register_employee_imports(app, workbench, feishu_available=source == "feishu")
            register_feishu_roster_imports(app, roster_service)
            register_employee_proofs(app, workbench)
            roster_service.register(app)
            register_cash(app, workbench)
            register_attendance(app, workbench)
            register_attendance_week(app, workbench)
            register_morning_report(app, workbench, categories)
            register_cash_import(app, workbench)
            register_material_migration(app, workbench, categories)
            register_assistant(app, workbench, simulated)
            register_notices(app, workbench, simulated)

            @app.get("/api/workbench/operations")
            def operations(request: Request):
                workbench.require_actor(request)
                return {"simulated": simulated}

    return app


def ehr_file_view(employee_id: str, item: EhrAttachment) -> dict:
    """Describe a source attachment through its employee-scoped read URL."""
    return {
        "id": item.id, "title": item.title, "category": item.category, "size": item.size, "source": "飞书人事",
        "previewable": item.mime_type in SAFE_INLINE_TYPES, "kind": file_label(item.mime_type),
        "file_url": f"/api/employees/{employee_id}/ehr-attachments/{item.id}/file",
    }
