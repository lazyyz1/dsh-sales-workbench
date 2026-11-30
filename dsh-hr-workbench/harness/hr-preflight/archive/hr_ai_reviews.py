"""Durable review of workbench changes proposed in a Harness conversation."""

from base64 import b64decode
from hashlib import sha256
import json
import os
from time import time
from types import SimpleNamespace
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter, ValidationError

from attendance import require_attendance_manager
from attendance_week import RowsConflict
from contract_word import PRIVATE_FIELDS
from feishu_login import SESSION_COOKIE
from hr_ai_cloud import Change as CloudChange, Query as CloudQuery
from hr_ai_contract_templates import ContractTemplates, TemplateForm, template_review_enabled
from hr_ai_attendance_week import WeekCommand, WeekForm, build as build_week, card as week_card, execute as execute_week
from hr_ai_attendance_week import revise as revise_week, summary as week_summary
from hr_ai_documents import BATCH_LIMIT, TEMPLATE_ID, DocumentBatchRequest, DocumentForm, DocumentRequest, Documents, live_receipt, word_response
from hr_ai_templates import DocumentTemplates, TemplateVersionChange
from hr_word_drafts import WordDrafts
from hr_ai_maintenance import (ATTENDANCE_OPERATIONS, AttendanceCommand, Maintenance, MaintenanceRevision,
                               ReviewCommand, maintenance_enabled)
from hr_ai_onboarding import FIELDS, REQUIRED, ContractForm, Onboarding, link_for
from document_files import FILE_TYPES
from local_store import (AccessDenied, MissingRecord, StaleRecord, complete_task_rows, now_text, record_audit,
                         require_template, task_rows)
from review_retention import recheck_seconds
from storage import StorageError
from template_recognition import TemplateDecisions


ROOT = "/internal/workbench/ai/reviews"
SessionId = Annotated[str, StringConstraints(pattern=r"^session-[0-9a-f-]{36}$")]
RecordId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class Proposal(BaseModel):
    """Create one task-completion review per Harness turn."""

    model_config = ConfigDict(extra="forbid")
    session_id: SessionId
    turn: int = Field(ge=1, strict=True)
    task_titles: list[Title] = Field(min_length=1, max_length=10)


class OnboardingProposal(BaseModel):
    """Open a contract review using an employee lookup without private contract fields."""

    model_config = ConfigDict(extra="forbid")
    session_id: SessionId
    turn: int = Field(ge=1, strict=True)
    by: Literal["number", "feishu", "name"]
    identifier: Title
    template_title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] | None = None


class TemplateProposal(BaseModel):
    """Start a protected template review without logging contract contents in Harness."""

    model_config = ConfigDict(extra="forbid")
    session_id: SessionId
    turn: int = Field(ge=1, strict=True)


class TemplateOpen(TemplateProposal):
    """Carry optional non-sensitive template metadata into the review form."""

    category: Annotated[str, StringConstraints(max_length=40)] | None = None
    usage: Annotated[str, StringConstraints(max_length=200)] | None = None
    generic: bool = Field(default=False, strict=True)


class MaintenanceProposal(TemplateProposal):
    """Submit a single maintenance proposal from the active native turn."""

    command: ReviewCommand


class AttendanceWeekProposal(TemplateProposal):
    """Open one weekly attendance review from the active native turn."""

    command: WeekCommand


class CloudProposal(TemplateProposal):
    """Stage one linked table change for explicit confirmation."""

    command: CloudChange


class DocumentProposal(TemplateProposal):
    """Open a Word review from the active workbench conversation."""

    document: DocumentRequest


class DocumentBatchProposal(TemplateProposal):
    """Open one review for all requested Word files."""

    batch: DocumentBatchRequest


class WordDraftRequest(DocumentRequest):
    """Select one Word template and optional approved artwork."""

    include_images: bool = Field(default=False, strict=True)


class WordDraftBatchRequest(DocumentBatchRequest):
    """Select one Word template for all draft recipients."""

    include_images: bool = Field(default=False, strict=True)


class WordDraftProposal(TemplateProposal):
    """Generate one downloadable draft on this Harness turn."""

    document: WordDraftRequest


class WordDraftBatchProposal(TemplateProposal):
    """Generate downloadable drafts for a group on this Harness turn."""

    batch: WordDraftBatchRequest


class WordDraftArchiveProposal(TemplateProposal):
    """Save an existing Word draft from the same conversation."""

    draft_id: RecordId | None = None


class TemplateSearch(BaseModel):
    """Restrict an approved-template search to a limited keyword and category."""

    model_config = ConfigDict(extra="forbid")
    keyword: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    category: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)] = ""


class TemplateVersions(BaseModel):
    """Address a template in the catalog by its identifier."""

    model_config = ConfigDict(extra="forbid")
    template_id: TEMPLATE_ID


class TemplateChangeProposal(TemplateProposal):
    """Open approval for a fixed-text or restore operation."""

    change: TemplateVersionChange


class Action(BaseModel):
    """Read or act on the exact version the user reviewed."""

    model_config = ConfigDict(extra="forbid")
    session_id: SessionId
    id: RecordId
    verb: Literal["read", "confirm", "cancel", "revise", "word", "document_form", "retry_notification", "select_word"]
    version: int | None = Field(default=None, ge=1, strict=True)
    selection: list[RecordId] | None = Field(default=None, min_length=1, max_length=10)
    contract: ContractForm | None = None
    template_form: TemplateForm | None = None
    acknowledged: bool = Field(default=False, strict=True)
    maintenance_form: MaintenanceRevision | None = None
    document_form: DocumentForm | None = None
    template_decisions: TemplateDecisions | None = None
    word_index: int | None = Field(default=None, ge=0, lt=BATCH_LIMIT, strict=True)
    word_draft_id: RecordId | None = None
    week_form: WeekForm | None = None


class Recheck(BaseModel):
    """Address one expired or invalidated card of the caller's session."""

    model_config = ConfigDict(extra="forbid")
    session_id: SessionId
    id: RecordId


RECHECK_PAGE_SIZE = 10


class ReviewQueue(BaseModel):
    """Read a review page within the sessions authorized by the Harness host."""

    model_config = ConfigDict(extra="forbid")
    session_ids: list[SessionId]
    page: int = Field(ge=1, strict=True)


class DismissRechecks(BaseModel):
    """Remove the selected expired or invalidated cards from the recovery queue."""

    model_config = ConfigDict(extra="forbid")
    cards: list[Recheck] = Field(min_length=1, max_length=RECHECK_PAGE_SIZE)


RECHECKABLE = frozenset(("tasks", "maintenance", "onboarding", "document", "attendance_week"))
REVIEW_COMMAND = TypeAdapter(ReviewCommand)
BATCH_GROUPS = frozenset(("attendance", "tasks"))
GROUP_OF_OPERATION = {
    "task_delete": "deletion", "file_void": "deletion", "attendance_clear": "deletion",
    "employee_edit": "employee", "attendance_add": "attendance", "attendance_edit": "attendance",
}
GROUP_OF_KIND = {"onboarding": "contract", "contract_template": "contract", "tasks": "tasks",
                 "document": "documents", "word_archive": "documents", "cloud": "cloud", "attendance_week": "attendance"}
OPERATION_LABELS = {
    "employee_edit": "修改员工字段", "file_void": "作废资料", "file_restore": "恢复资料", "task_add": "新增待办",
    "task_edit": "修改待办", "task_complete": "完成待办", "task_reopen": "重开待办", "task_delete": "删除待办",
    "attendance_add": "登记考勤", "attendance_edit": "修改考勤", "attendance_clear": "清除考勤",
}
KIND_LABELS = {"tasks": "完成待办", "onboarding": "入职合同", "contract_template": "发布合同模板", "document": "生成文档",
               "word_archive": "保存 Word 文档", "cloud": "飞书云文档变更", "maintenance": "工作台维护",
               "attendance_week": "考勤周核对"}


def review_group(kind, operation):
    """Place a card in the pending-center group that decides how it may be confirmed."""
    if kind == "maintenance":
        return GROUP_OF_OPERATION.get(operation, "tasks")
    return GROUP_OF_KIND[kind]


def review_summary(kind, operation, draft, origin):
    """Describe a card in one line without opening its protected contents."""
    if kind == "maintenance":
        title = draft.get("title") if isinstance(draft, dict) else None
        label = OPERATION_LABELS.get(operation, KIND_LABELS[kind])
        return f"{label} · {title}" if title else label
    if kind == "tasks":
        titles = [item["title"] for item in draft] if isinstance(draft, list) else origin.get("task_titles", [])
        shown = "、".join(titles[:3]) + (f" 等 {len(titles)} 项" if len(titles) > 3 else "")
        return f"{KIND_LABELS[kind]} · {shown}" if shown else KIND_LABELS[kind]
    if kind == "document" and isinstance(draft, dict):
        title = draft.get("title") or (f"{len(draft['batch'])} 份文档" if "batch" in draft else None)
        return f"{KIND_LABELS[kind]} · {title}" if title else KIND_LABELS[kind]
    if kind == "attendance_week":
        return week_summary(draft if isinstance(draft, dict) else {}, origin)
    if kind == "cloud" and isinstance(draft, dict) and draft.get("name"):
        return f"{KIND_LABELS[kind]} · {draft['name']}"
    return KIND_LABELS[kind]


def review_enabled():
    """Read the opt-in for assistant-initiated workbench reviews."""
    setting = os.environ.get("HR_AI_REVIEW", "0")
    if setting not in ("0", "1"):
        raise ValueError("HR_AI_REVIEW must be 0 or 1")
    return setting == "1"


def snapshot_task(task):
    """Capture the target and displayed revision while the database is locked."""
    return {"id": task.id, "title": task.title, "revision": task.revision}


def task_snapshots(db, titles):
    """Resolve each title to exactly one open manual task and capture its revision."""
    tasks = task_rows(db)
    rows = []
    for title in titles:
        matches = [task for task in tasks if task.title == title and not task.completed_at and not task.reminder_kind]
        if len(matches) != 1:
            raise HTTPException(422, "请提供能唯一定位的未完成手动待办名称")
        rows.append(snapshot_task(matches[0]))
    return rows


def view(row, items, *, status=None, reason=None):
    """Produce the reviewed state including any previously committed receipt."""
    return {**{key: row[key] for key in ("id", "version", "expires_at", "actor_name")},
            "status": status or row["status"], "reason": reason, "items": items,
            "receipt": json.loads(row["decoded_receipt"]) if row["decoded_receipt"] else None,
            "rechecked_by": row["rechecked_by"]}


def task_view(db, row, items):
    """Add current task people only while the stored proposal still matches that task's revision."""
    people = {(task['id'], task['revision']): task for task in db.execute("""
        SELECT t.id, t.revision, t.owner_id, e.number, json_extract(e.profile, '$.name') AS name
        FROM tasks t LEFT JOIN employees e ON e.id=t.employee_id AND e.voided_at IS NULL
        WHERE t.deleted_at IS NULL AND (t.employee_id IS NULL OR e.id IS NOT NULL)
          AND t.id IN (SELECT value FROM json_each(?))
        """, (json.dumps([item['id'] for item in items]),))}
    shown = []
    for item in items:
        if task := people.get((item['id'], item['revision'])):
            employee = {"name": task['name'], "number": task['number']} if task['number'] is not None else None
            item = {**item, "task_context": {"owner_id": task['owner_id'], "employee": employee}}
        shown.append(item)
    return view(row, shown)


def register_ai_reviews(app: FastAPI, workbench, roster) -> None:
    """Register review operations reachable through the authenticated Harness session."""
    ttl = int(os.environ.get("HR_AI_REVIEW_TTL_SECONDS", "600"))
    if not 1 <= ttl <= 86400:
        raise ValueError("HR_AI_REVIEW_TTL_SECONDS must be between 1 and 86400")
    access = workbench.feishu_login.access
    onboarding = Onboarding.configured(workbench)
    templates = ContractTemplates(workbench) if template_review_enabled() else None
    generic_templates = DocumentTemplates(workbench) if templates is not None else None
    maintenance = Maintenance(workbench) if maintenance_enabled() else None
    documents = Documents(workbench)
    documents.register_download(app, workbench)
    drafts = WordDrafts(workbench)
    drafts.register_download(app, workbench)
    cloud = getattr(app.state, 'cloud_assistant', None)
    select_row = """SELECT *, hr_decrypt(payload) AS decoded,
                    CASE WHEN receipt IS NOT NULL THEN hr_decrypt(receipt) END AS decoded_receipt
                    FROM hr_ai_reviews"""

    def authority(db, request, *, cloud_review=False, basic=False, standalone=False):
        cookie = request.cookies.get(SESSION_COOKIE, "")
        actor = access.actor(cookie, db)
        if actor is None:
            raise HTTPException(401, "请重新登录人事工作台")
        if not basic and not actor.review_employee_imports and not (cloud_review and cloud is not None and cloud.can_review(actor)):
            raise HTTPException(403, "当前账号无权审核这类人事变更")
        revision = sha256(("template-library\0" + cookie).encode()).hexdigest() if standalone else request.headers.get("x-hr-ai-access", "")
        if len(revision) != 64 or any(char not in "0123456789abcdef" for char in revision):
            raise HTTPException(403, "缺少已验证的人事会话权限")
        return actor, sha256(cookie.encode()).hexdigest(), revision

    def create_review(db, proposal, actor, login, revision, kind, payload, *, expires_at=None, origin=None, recheck_of=None):
        """Insert a pending card; `origin` keeps the request that a later recheck replays."""
        identifier = uuid4().hex
        stored = None if origin is None else json.dumps(origin, ensure_ascii=False)
        db.execute("""INSERT INTO hr_ai_reviews(id, session_id, turn, actor_id, actor_name, login_hash, access_revision,
                      version, status, expires_at, payload, kind, origin, recheck_of)
                      VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, hr_encrypt(?), ?, CASE WHEN ? IS NULL THEN NULL ELSE hr_encrypt(?) END, ?)""",
                   (identifier, proposal.session_id, proposal.turn, actor.id, actor.name, login, revision,
                    int(time()) + ttl if expires_at is None else expires_at, json.dumps(payload, ensure_ascii=False), kind,
                    stored, stored, recheck_of))
        return identifier

    def require_contract_access(actor):
        if onboarding is None or not actor.view_sensitive:
            raise HTTPException(403, "当前账号无权访问入职合同审核")

    def require_template_access(actor):
        if templates is None or not actor.maintain_templates or not actor.view_sensitive:
            raise HTTPException(403, "当前账号无权从旧合同发布模板")

    def require_cloud():
        if cloud is None:
            raise HTTPException(403, '当前工作台未启用会话飞书同步')

    @app.post(ROOT + "/templates/search")
    def search_templates(request: Request, search: TemplateSearch):
        with workbench.store.connection() as db:
            actor, _, _ = authority(db, request, basic=True)
            can_recognize = templates is not None and actor.review_employee_imports and actor.maintain_templates and actor.view_sensitive
            return documents.search(db, search.keyword, search.category, can_recognize=can_recognize)

    @app.post(ROOT + "/templates/draft-search")
    def search_draft_templates(request: Request, search: TemplateSearch):
        with workbench.store.connection() as db:
            authority(db, request, basic=True)
            return documents.search(db, search.keyword, search.category, for_draft=True)

    def generate_word_card(request, proposal, command, people):
        """Generate the drafts and publish their card on the originating turn."""
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request, basic=True)
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?", (proposal.session_id, proposal.turn)).fetchone()
            if previous and (previous["kind"] != "word_archive" or previous["actor_id"] != actor.id):
                raise HTTPException(409, "当前轮次已有其他审核卡，请另发一条生成请求")
            generated = drafts.generate(db, proposal, command, actor, people)
            if previous:
                return {**generated, "review_id": previous["id"]}
            files = generated["documents"]
            expires = db.execute("SELECT MIN(expires_at) FROM hr_word_drafts WHERE session_id=? AND turn=?",
                                 (proposal.session_id, proposal.turn)).fetchone()[0]
            payload = {"documents": files, "saved": {}}
            if len(files) == 1 and files[0]["can_archive"]:
                payload.update(drafts.prepare_archive(db, actor, files[0]["id"]))
            review_id = create_review(db, proposal, actor, login, revision, "word_archive", payload, expires_at=expires)
            return {**generated, "review_id": review_id}

    @app.post(ROOT + "/document/generate")
    def generate_word(request: Request, proposal: WordDraftProposal):
        return generate_word_card(request, proposal, proposal.document, [proposal.document])

    @app.post(ROOT + "/document/generate-batch")
    def generate_word_batch(request: Request, proposal: WordDraftBatchProposal):
        return generate_word_card(request, proposal, proposal.batch, proposal.batch.people)

    @app.post(ROOT + "/document/archive")
    def archive_word(request: Request, proposal: WordDraftArchiveProposal):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request, basic=True)
            draft = drafts.archive_from_session(db, actor, proposal.session_id, proposal.draft_id)
            draft_id = draft["id"]
            target = TemplateProposal(session_id=proposal.session_id, turn=draft["turn"])
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?", (target.session_id, target.turn)).fetchone()
            if previous is None:
                previous = db.execute(select_row + """ WHERE session_id=? AND actor_id=? AND kind='word_archive'
                    AND json_extract(hr_decrypt(payload),'$.draft_id')=? ORDER BY turn LIMIT 1""",
                                      (target.session_id, actor.id, draft_id)).fetchone()
                if previous:
                    db.execute("UPDATE hr_ai_reviews SET turn=? WHERE id=?", (target.turn, previous["id"]))
            if previous:
                if previous["kind"] != "word_archive" or previous["actor_id"] != actor.id:
                    raise HTTPException(409, "生成回复已有其他审核事项")
                prior = json.loads(previous["decoded"])
                same_document = prior.get("draft_id") == draft_id
                same_login = (previous["login_hash"], previous["access_revision"]) == (login, revision)
                if "documents" in prior:
                    if not same_login:
                        raise HTTPException(409, "原文档卡片的登录已变化，请重新生成")
                    if not same_document and draft_id not in prior["saved"]:
                        select_generated_word(db, previous, prior, actor, draft_id)
                    return {"id": previous["id"], "turn": target.turn}
                if same_document and same_login and previous["status"] == "applied":
                    return {"id": previous["id"], "turn": target.turn}
                if previous["status"] == "pending" and previous["expires_at"] > time():
                    if not same_document:
                        raise HTTPException(409, "请先处理同一张卡上待确认的文件")
                    if same_login:
                        return {"id": previous["id"], "turn": target.turn}
            preview = drafts.prepare_archive(db, actor, draft_id)
            if previous:
                db.execute("""UPDATE hr_ai_reviews SET login_hash=?,access_revision=?,version=version+1,
                              status='pending',expires_at=?,payload=hr_encrypt(?),receipt=NULL WHERE id=?""",
                           (login, revision, preview["expires_at"], json.dumps(preview, ensure_ascii=False), previous["id"]))
                return {"id": previous["id"], "turn": target.turn}
            return {"id": create_review(db, target, actor, login, revision, "word_archive", preview,
                                        expires_at=preview["expires_at"]), "turn": target.turn}

    def select_generated_word(db, row, state, actor, draft_id):
        if not any(item["id"] == draft_id and item["can_archive"] for item in state["documents"]):
            raise HTTPException(403, "当前账号无法保存这份 Word")
        if state.get("draft_id") or draft_id in state["saved"]:
            raise HTTPException(409, "请先处理卡片上当前的保存事项")
        state.update(drafts.prepare_archive(db, actor, draft_id))
        update_generated_card(db, row, state)

    def update_generated_card(db, row, state):
        db.execute("UPDATE hr_ai_reviews SET version=version+1,payload=hr_encrypt(?) WHERE id=?",
                   (json.dumps(state, ensure_ascii=False), row["id"]))

    def generated_card(result, state):
        result["word_documents"] = [
            {**file, "saved": state["saved"].get(file["id"])} for file in state["documents"]
        ]
        if state.get("id"):
            result["word_archive"] = {key: state[key] for key in
                                      ("id", "draft_id", "name", "employee", "category", "preview_href")}
        return result

    def act_on_generated_card(db, row, action, actor, result, state):
        if row["expires_at"] <= time():
            return {**result, "status": "expired"}
        if action.verb == "read":
            return generated_card(result, state)
        if action.version != row["version"]:
            return generated_card({**result, "reason": "version"}, state)
        if action.verb == "select_word":
            if action.word_draft_id is None:
                raise HTTPException(422, "请选择要保存的 Word")
            select_generated_word(db, row, state, actor, action.word_draft_id)
            return generated_card({**result, "version": row["version"] + 1}, state)
        if not state.get("id"):
            return generated_card(result, state)
        saved = state["saved"]
        if action.verb == "confirm":
            receipt = drafts.confirm_archive(db, actor, state["draft_id"], state["id"])
            saved[state["draft_id"]] = {**receipt, "preview_href": state["preview_href"]}
        else:
            drafts.cancel_archive(db, actor, state["draft_id"], state["id"])
        remaining = {"documents": state["documents"], "saved": saved}
        update_generated_card(db, row, remaining)
        return generated_card({**result, "version": row["version"] + 1}, remaining)

    def act_on_word_archive(db, row, action, actor, login, revision):
        if (action.verb not in ("read", "confirm", "cancel", "select_word") or action.selection is not None or action.contract is not None
            or action.template_form is not None or action.maintenance_form is not None or action.document_form is not None
            or action.template_decisions is not None or action.word_index is not None or action.acknowledged
            or (action.verb != "select_word" and action.word_draft_id is not None)):
            raise HTTPException(422, "请选择确认保存或取消")
        result = view(row, [])
        result["kind"] = "word_archive"
        result["receipt"] = None
        if (login, revision) != (row["login_hash"], row["access_revision"]):
            return {**result, "status": "stale", "reason": "authority"}
        preview = json.loads(row["decoded"])
        if "documents" in preview:
            return act_on_generated_card(db, row, action, actor, result, preview)
        if action.verb == "select_word":
            raise HTTPException(422, "当前审核卡只包含一份 Word")
        if row["status"] == "applied":
            result["word_archive_receipt"] = json.loads(row["decoded_receipt"])
            return result
        if row["status"] != "pending":
            return result
        if row["expires_at"] <= time():
            return {**result, "status": "expired"}
        try:
            drafts.preview_record(db, actor, preview["draft_id"], preview["id"])
        except (MissingRecord, HTTPException) as error:
            if isinstance(error, HTTPException) and error.status_code != 404:
                raise
            return {**result, "status": "expired"}
        result["word_archive"] = {key: value for key, value in preview.items() if key != "entered_fields"}
        if action.verb == "read":
            return result
        if action.version != row["version"]:
            return {**result, "reason": "version"}
        if action.verb == "cancel":
            drafts.cancel_archive(db, actor, preview["draft_id"], preview["id"])
            db.execute("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=?", (row["id"],))
            return {**result, "status": "cancelled", "word_archive": None}
        receipt = drafts.confirm_archive(db, actor, preview["draft_id"], preview["id"])
        db.execute("UPDATE hr_ai_reviews SET status='applied',receipt=hr_encrypt(?) WHERE id=?",
                   (json.dumps(receipt, ensure_ascii=False), row["id"]))
        return {**result, "status": "applied", "word_archive": None, "word_archive_receipt": receipt}

    def open_documents(request, proposal, command):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request, basic=True)
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?",
                                  (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous["kind"] == "document" and previous["status"] == "pending" and previous["expires_at"] > time()
                    and (previous["actor_id"], previous["login_hash"], previous["access_revision"]) == (actor.id, login, revision)
                    and json.loads(previous["decoded"])["request"] == command.model_dump()):
                    return {"id": previous["id"]}
                raise HTTPException(409, "当前轮次已有审核卡，请重新提问或在卡片上修改")
            draft = documents.create_batch(db, command, actor) if isinstance(command, DocumentBatchRequest) else documents.create(db, command, actor)
            origin = {"turn": proposal.turn, ("batch" if isinstance(command, DocumentBatchRequest) else "document"): command.model_dump()}
            return {"id": create_review(db, proposal, actor, login, revision, "document", draft, origin=origin)}

    @app.post(ROOT + "/document")
    def open_document(request: Request, proposal: DocumentProposal):
        return open_documents(request, proposal, proposal.document)

    @app.post(ROOT + "/document/batch")
    def open_document_batch(request: Request, proposal: DocumentBatchProposal):
        return open_documents(request, proposal, proposal.batch)

    @app.post(ROOT + "/templates/versions")
    def list_template_versions(request: Request, selection: TemplateVersions):
        with workbench.store.connection() as db:
            authority(db, request, basic=True)
            if generic_templates is None:
                raise HTTPException(403, "当前工作台未启用会话模板管理")
            return generic_templates.versions(db, selection.template_id)

    @app.post(ROOT + "/template/change")
    def open_template_change(request: Request, proposal: TemplateChangeProposal):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request)
            require_template_access(actor)
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?",
                                  (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous["kind"] == "contract_template" and previous["status"] == "pending" and previous["expires_at"] > time()
                    and (previous["actor_id"], previous["login_hash"], previous["access_revision"]) == (actor.id, login, revision)
                    and json.loads(previous["decoded"]).get("command") == proposal.change.model_dump()):
                    return {"id": previous["id"]}
                raise HTTPException(409, "当前轮次已有审核卡，请重新提问")
            draft = generic_templates.propose_change(db, proposal.change)
            return {"id": create_review(db, proposal, actor, login, revision, "contract_template", draft)}

    @app.post(ROOT + '/cloud/query')
    def read_cloud(request: Request, query: CloudQuery):
        require_cloud()
        with workbench.store.connection() as db:
            authority(db, request, cloud_review=True)
        result = cloud.query(request, query)
        app.state.record_ai_history(request)
        return result

    @app.post(ROOT + '/cloud/preview')
    def open_cloud(request: Request, proposal: CloudProposal):
        require_cloud()
        with workbench.store.connection() as db:
            original = authority(db, request, cloud_review=True)
        draft = cloud.preview(request, proposal.command, original[0])
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request, cloud_review=True)
            if (actor.id, login, revision) != (original[0].id, original[1], original[2]):
                raise HTTPException(403, '预览期间审核权限已变化')
            previous = db.execute(select_row + ' WHERE session_id=? AND turn=?', (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous['kind'] == 'cloud' and previous['status'] == 'pending' and previous['expires_at'] > time()
                    and (previous['actor_id'], previous['login_hash'], previous['access_revision']) == (actor.id, login, revision)
                    and json.loads(previous['decoded']) == draft):
                    return {'id': previous['id']}
                raise HTTPException(409, '当前轮次已有审核卡，请重新提问')
            return {'id': create_review(db, proposal, actor, login, revision, 'cloud', draft)}

    @app.post(ROOT + "/maintenance")
    def open_maintenance(request: Request, proposal: MaintenanceProposal):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request)
            if maintenance is None:
                raise HTTPException(403, '当前工作台未启用会话维护审核')
            command = proposal.command
            if isinstance(command, AttendanceCommand):
                require_attendance_manager(actor)
                command = command.on_absolute_date()
            previous = db.execute(select_row + ' WHERE session_id=? AND turn=?', (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous['kind'] == 'maintenance' and previous['status'] == 'pending' and previous['expires_at'] > time()
                    and (previous['actor_id'], previous['login_hash'], previous['access_revision']) == (actor.id, login, revision)
                    and json.loads(previous['decoded'])['command'] == command.model_dump(exclude_none=True)):
                    return {'id': previous['id']}
                raise HTTPException(409, '当前轮次已有审核卡，请重新提问或修改已有预览')
            draft = maintenance.propose(db, command, actor)
            origin = {'turn': proposal.turn, 'command': command.model_dump(exclude_none=True)}
            return {'id': create_review(db, proposal, actor, login, revision, 'maintenance', draft, origin=origin)}

    @app.post(ROOT + "/attendance-week")
    def open_attendance_week(request: Request, proposal: AttendanceWeekProposal):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request)
            require_attendance_manager(actor)
            week = proposal.command.on_absolute_dates()
            previous = db.execute(select_row + ' WHERE session_id=? AND turn=?', (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous['kind'] == 'attendance_week' and previous['status'] == 'pending' and previous['expires_at'] > time()
                    and (previous['actor_id'], previous['login_hash'], previous['access_revision']) == (actor.id, login, revision)
                    and json.loads(previous['decoded']).get('request') == week):
                    return {'id': previous['id']}
                raise HTTPException(409, '当前轮次已有审核卡，请重新提问或在卡片上修改')
            draft = build_week(db, week)
            origin = {'turn': proposal.turn, **week}
            return {'id': create_review(db, proposal, actor, login, revision, 'attendance_week', draft, origin=origin),
                    'counts': draft['counts'], 'ignored': len(draft['ignored'])}

    @app.post(ROOT + "/template")
    def open_template(request: Request, proposal: TemplateOpen):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request)
            require_template_access(actor)
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?",
                                  (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous['kind'] == 'contract_template' and previous['status'] == 'pending' and previous['expires_at'] > time()
                    and (previous['actor_id'], previous['login_hash'], previous['access_revision']) == (actor.id, login, revision)):
                    return {'id': previous['id']}
                raise HTTPException(409, "当前轮次已有审核卡，请重新提问或在卡片上修改")
            hints = proposal.model_dump(include={"category", "usage"}, exclude_none=True)
            if proposal.generic:
                hints.setdefault("category", "入职")
            draft = {"hints": hints} if hints else {}
            return {'id': create_review(db, proposal, actor, login, revision, 'contract_template', draft)}

    @app.post("/api/workbench/templates/{template_id}/recognition")
    def open_library_recognition(request: Request, template_id: str):
        with workbench.store.connection() as db:
            actor, login, revision = authority(db, request, standalone=True)
            require_template_access(actor)
            item = require_template(db, template_id)
            form = TemplateForm(title=item.title, usage=item.usage, category=item.category,
                                source_ref=f"/hr-archive/api/workbench/templates/{item.id}/file")
            draft, known = generic_templates.prepare(db, form, actor)
        prepared = generic_templates.recognize(draft, known)
        with workbench.store.connection(write=True) as db:
            current = authority(db, request, standalone=True)
            require_template_access(current[0])
            if (current[0].id, *current[1:]) != (actor.id, login, revision) or generic_templates.conflict(db, prepared, actor):
                raise HTTPException(409, "模板或权限已变化，请重新识别")
            proposal = TemplateProposal(session_id=f"session-{uuid4()}", turn=1)
            identifier = create_review(db, proposal, actor, login, revision, "contract_template", prepared)
            row = db.execute(select_row + " WHERE id=?", (identifier,)).fetchone()
            return {"session_id": proposal.session_id, "review": render_template(row, prepared)}

    @app.post(ROOT + "/onboarding")
    def open_contract(request: Request, proposal: OnboardingProposal):
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request)
            require_contract_access(actor)
            if proposal.template_title is not None and templates is None:
                raise HTTPException(403, "当前工作台未启用选择已发布合同模板")
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?",
                                  (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                if (previous["kind"] == "onboarding" and previous["status"] == "pending" and previous["expires_at"] > time()
                    and (previous["actor_id"], previous["login_hash"], previous["access_revision"]) == (actor.id, login, revision)
                    and json.loads(previous["decoded"])["lookup"] == [proposal.by, proposal.identifier]
                    and json.loads(previous["decoded"]).get('requested_template') == proposal.template_title):
                    return {"id": previous["id"]}
                raise HTTPException(409, "当前轮次已有审核卡，请重新提问或在卡片上修改")
            draft = onboarding.create(db, proposal.by, proposal.identifier, proposal.template_title)
            origin = {"turn": proposal.turn, "by": proposal.by, "identifier": proposal.identifier,
                      "template_title": proposal.template_title}
            return {"id": create_review(db, proposal, actor, login, revision, "onboarding", draft, origin=origin)}

    @app.post(ROOT + "/preview")
    def preview(request: Request, proposal: Proposal):
        titles = list(dict.fromkeys(proposal.task_titles))
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request)
            previous = db.execute(select_row + " WHERE session_id=? AND turn=?",
                                  (proposal.session_id, proposal.turn)).fetchone()
            if previous is not None:
                rows = json.loads(previous["decoded"])
                if (previous["kind"] == "tasks" and (previous["actor_id"], previous["login_hash"], previous["access_revision"]) == (actor.id, login, revision)
                    and titles == [row["title"] for row in rows] and previous["status"] == "pending"):
                    return {"id": previous["id"], "count": len(rows)}
                raise HTTPException(409, "当前轮次已有审核卡，请重新提问或在卡片上修改")
            rows = task_snapshots(db, titles)
            identifier = create_review(db, proposal, actor, login, revision, "tasks", rows,
                                       origin={"turn": proposal.turn, "task_titles": titles})
        return {"id": identifier, "count": len(rows)}

    def render_contract(db, row, draft, *, status=None, reason=None):
        result = view(row, [], status=status, reason=reason)
        result["kind"] = "onboarding"
        if result["status"] == "pending":
            locked = {"number", "company"}
            if draft["employee_id"]:
                locked.add("name")
                locked.update(key for key in PRIVATE_FIELDS if draft['before'].get(key))
            if draft["link"]:
                locked.update(("department", "job", "hire_date"))
            result["contract"] = {"existing": bool(draft["employee_id"]), "template": draft["template"],
                                  "fields": [{"key": key, "value": draft["fields"][key], "before": draft["before"][key],
                                              "source": draft["sources"].get(key, "reviewer"), "locked": key in locked,
                                              "required": key in REQUIRED or key in PRIVATE_FIELDS} for key in draft['fields']],
                                  "files": [item["name"] for item in draft["files"]],
                                  "required_files": draft["required_materials"], "ready": bool(draft["word"])}
        if result["receipt"] and result["status"] == "applied":
            employee_id = result["receipt"]["employee_id"]
            link = link_for(db, employee_id)
            exported = db.execute("""SELECT 1 FROM feishu_roster_exports x JOIN employees e ON e.id=x.employee_id
                                     WHERE x.employee_id=? AND x.source_key=? AND x.employee_revision=e.revision""",
                                  (employee_id, roster.source_key)).fetchone()
            if roster.source != "feishu":
                progress = {"status": "unconfigured"}
            elif link:
                progress = {"status": "linked", "checked_at": link["synced_at"]} if link["source_key"] == roster.source_key else {"status": "other_source"}
            else:
                progress = {"status": "awaiting_check" if exported else "manual_upload"}
            result["receipt"]["feishu"] = progress
        elif result["status"] != "applied":
            result["receipt"] = None
        return result

    def act_on_contract(db, row, draft, action, actor):
        if action.verb == "cancel":
            db.execute("UPDATE hr_ai_reviews SET status='cancelled', payload=hr_encrypt('{}') WHERE id=?", (row["id"],))
            return render_contract(db, row, draft, status="cancelled")
        conflict = onboarding.conflict(db, draft)
        if conflict:
            if action.verb == "word":
                raise HTTPException(409, "员工档案或模板已变化，请重新发起审核")
            if action.verb != "read":
                db.execute("UPDATE hr_ai_reviews SET status='stale', payload=hr_encrypt('{}') WHERE id=?", (row["id"],))
            return render_contract(db, row, draft, status="stale", reason=conflict)
        if action.verb == "read":
            return render_contract(db, row, draft)
        if action.verb == "word":
            if not draft["word"]:
                raise HTTPException(422, "请先生成 Word 预览")
            return Response(b64decode(draft["word"]), media_type=FILE_TYPES['docx'][1], headers={
                "Content-Disposition": 'attachment; filename="onboarding-preview.docx"',
            })
        if action.verb == "revise":
            updated = onboarding.revise(db, draft, action.contract)
            db.execute("""UPDATE hr_ai_reviews SET version=version+1, expires_at=?, payload=hr_encrypt(?) WHERE id=?""",
                       (int(time()) + ttl, json.dumps(updated, ensure_ascii=False), row["id"]))
            return render_contract(db, db.execute(select_row + " WHERE id=?", (row["id"],)).fetchone(), updated)
        receipt = onboarding.execute(db, row, draft, actor)
        db.execute("""UPDATE hr_ai_reviews SET status='applied', receipt=hr_encrypt(?), payload=hr_encrypt('{}') WHERE id=?""",
                   (json.dumps(receipt, ensure_ascii=False), row["id"]))
        return render_contract(db, db.execute(select_row + " WHERE id=?", (row["id"],)).fetchone(), {})

    def render_template(row, draft, *, status=None, reason=None):
        result = view(row, [], status=status, reason=reason)
        result['kind'] = 'contract_template'
        if result['status'] == 'pending':
            summary = {key: draft[key] for key in ('title', 'usage', 'variables', 'missing', 'cleaned', 'regions')} if "source" in draft else {}
            if "hints" in draft:
                summary["hints"] = draft["hints"]
            if "source" in draft:
                summary['source'] = {key: draft['source'][key] for key in ('kind', 'name')}
                summary['publish_version'] = draft['target'][1] + 1 if draft['target'] else 1
                if "category" in draft:
                    summary["category"] = draft["category"]
                if "version_change" in draft:
                    summary["version_change"] = draft["version_change"]
                elif "category" in draft:
                    summary.update({key: draft[key] for key in ("paragraphs", "candidates", "image_count", "model_status")})
                    summary["ready"] = bool(draft["word"])
                    summary["decisions"] = draft.get("decisions")
                else:
                    summary['required'] = [label for key, label in FIELDS.items() if key in REQUIRED] + [
                        label for label in PRIVATE_FIELDS.values() if label in draft['variables']]
            result['template_draft'] = summary
        if result['status'] != 'applied':
            result['receipt'] = None
        return result

    def act_on_template(db, row, draft, action, actor, recognized):
        if action.verb == 'cancel':
            db.execute("UPDATE hr_ai_reviews SET status='cancelled', payload=hr_encrypt('{}') WHERE id=?", (row['id'],))
            return render_template(row, draft, status='cancelled')
        conflict = templates.conflict(db, draft, actor) if "source" in draft else None
        if conflict:
            if action.verb == 'word':
                raise HTTPException(409, "旧合同或目标版本已变化，请重新发起审核")
            if action.verb != 'read':
                db.execute("UPDATE hr_ai_reviews SET status='stale', payload=hr_encrypt('{}') WHERE id=?", (row['id'],))
            return render_template(row, draft, status='stale', reason=conflict)
        if action.verb == 'read':
            return render_template(row, draft)
        if action.verb == 'word':
            if not draft.get("word"):
                raise HTTPException(422, "请先生成模板预览")
            return Response(b64decode(draft['word']), media_type=FILE_TYPES['docx'][1], headers={
                'Content-Disposition': 'attachment; filename="contract-template-preview.docx"',
            })
        if action.verb == 'revise':
            if "version_change" in draft:
                raise HTTPException(422, "请取消当前预览后重新发起模板修改")
            if recognized is not None:
                if generic_templates.conflict(db, recognized, actor):
                    raise HTTPException(409, "原件或目标模板已变化，请重新识别")
                updated = recognized
            elif action.template_decisions is not None:
                if "category" not in draft:
                    raise HTTPException(422, "请先选择分类并识别原件")
                updated = generic_templates.approve(draft, action.template_decisions)
            else:
                updated = templates.revise(db, action.template_form, actor)
            db.execute("UPDATE hr_ai_reviews SET version=version+1, expires_at=?, payload=hr_encrypt(?) WHERE id=?",
                       (int(time()) + ttl, json.dumps(updated, ensure_ascii=False), row['id']))
            return render_template(db.execute(select_row + " WHERE id=?", (row['id'],)).fetchone(), updated)
        if not action.acknowledged:
            raise HTTPException(422, "请下载 Word 核对条款、版式和个人信息后确认发布")
        publisher = generic_templates if "category" in draft else templates
        receipt = publisher.execute(db, row, draft if "source" in draft else {}, actor)
        db.execute("UPDATE hr_ai_reviews SET status='applied', receipt=hr_encrypt(?), payload=hr_encrypt('{}') WHERE id=?",
                   (json.dumps(receipt, ensure_ascii=False), row['id']))
        return render_template(db.execute(select_row + " WHERE id=?", (row['id'],)).fetchone(), {})

    def render_maintenance(row, draft, *, status=None, reason=None):
        result = view(row, [], status=status, reason=reason)
        result['kind'] = 'maintenance'
        valid = result['status'] not in ('stale', 'expired', 'cancelled')
        if valid and draft:
            result['maintenance_draft'] = {key: draft.get(key) for key in ('operation', 'title', 'employee', 'category', 'changes')}
        if result['status'] != 'applied':
            result['receipt'] = None
        return result

    def act_on_maintenance(db, row, draft, action, actor):
        if action.verb == 'cancel':
            db.execute("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=?", (row['id'],))
            return render_maintenance(row, draft, status='cancelled')
        if not maintenance.current(db, draft, actor):
            if action.verb != 'read':
                db.execute("UPDATE hr_ai_reviews SET status='stale' WHERE id=?", (row['id'],))
            return render_maintenance(row, draft, status='stale', reason='target')
        if action.verb == 'read':
            return render_maintenance(row, draft)
        if action.verb == 'revise':
            updated = maintenance.revise(db, draft, action.maintenance_form, actor)
            db.execute("UPDATE hr_ai_reviews SET version=version+1,expires_at=?,payload=hr_encrypt(?) WHERE id=?",
                       (int(time()) + ttl, json.dumps(updated, ensure_ascii=False), row['id']))
            return render_maintenance(db.execute(select_row + ' WHERE id=?', (row['id'],)).fetchone(), updated)
        if not action.acknowledged:
            raise HTTPException(422, '请打开审核卡核对内容，并确认修改')
        receipt = maintenance.execute(db, row, draft, actor)
        db.execute("UPDATE hr_ai_reviews SET status='applied',receipt=hr_encrypt(?) WHERE id=?",
                   (json.dumps(receipt, ensure_ascii=False), row['id']))
        return render_maintenance(db.execute(select_row + ' WHERE id=?', (row['id'],)).fetchone(), draft)

    def cloud_card(row, draft, outcome=None, *, status=None, reason=None):
        result = view(row, [], status=status, reason=reason)
        result['kind'] = 'cloud'
        result['receipt'] = None
        if outcome is not None or result['status'] in ('pending', 'applied', 'executing', 'uncertain', 'failed'):
            result['cloud_draft'] = {'title': draft['name'], 'source_href': draft['href'], 'operation': draft['command']['op'],
                                     'record': draft['command']['record'], 'changes': draft['checks'] if outcome is None else []}
            if 'hidden_fields' in draft:
                result['cloud_draft']['hidden_fields'] = draft['hidden_fields']
        if outcome is not None:
            state = {'applied': 'applied', 'failed': 'failed', 'reconciled': 'uncertain', 'uncertain': 'uncertain', 'executing': 'executing'}
            result['status'] = state[outcome['status']]
            result['cloud_draft']['record'] = json.loads(outcome['data']).get('actual_key', result['cloud_draft']['record'])
            result['cloud_draft']['workbench_href'] = '/?panel=hr-workbench&cloud=' + draft['target']
            result['cloud_draft']['audit_href'] = '/hr-archive/api/workbench/audit?q=' + outcome['id']
            result['cloud_draft']['notification'] = outcome['notification']
        return result

    def act_on_cloud(request, action):
        require_cloud()
        if (action.verb not in ('read', 'confirm', 'cancel', 'retry_notification') or action.selection is not None or action.contract is not None
            or action.maintenance_form is not None or action.template_form is not None or action.document_form is not None
            or action.template_decisions is not None or action.word_index is not None):
            raise HTTPException(422, '请选择有效的飞书审核操作')
        with workbench.store.connection(write=action.verb == 'cancel') as db:
            actor, login, revision = authority(db, request, cloud_review=True)
            row = db.execute(select_row + ' WHERE id=? AND session_id=? AND actor_id=? AND kind=\'cloud\'',
                             (action.id, action.session_id, actor.id)).fetchone()
            if row is None:
                raise HTTPException(404, '未找到当前会话的飞书审核单')
            draft = json.loads(row['decoded'])
            if (login, revision) != (row['login_hash'], row['access_revision']):
                return cloud_card(row, draft, status='stale', reason='authority')
            outcome = cloud.outcome(db, action.id)
            if (action.verb == 'cancel' and not outcome and row['status'] == 'pending'
                and action.version == row['version'] and row['expires_at'] > time()):
                db.execute("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=?", (action.id,))
                return cloud_card(row, draft, status='cancelled')
        if outcome:
            cloud.user(request, draft['token'])
            if action.verb == 'retry_notification' and action.version == row['version']:
                cloud.retry_notice(actor, action.id, draft)
                with workbench.store.connection() as db:
                    outcome = cloud.outcome(db, action.id)
            return cloud_card(row, draft, outcome)
        if action.verb == 'retry_notification':
            raise HTTPException(409, '尚未保存飞书结果，无法重发通知')
        if row['status'] != 'pending' or row['expires_at'] <= time():
            return cloud_card(row, draft, status='expired' if row['status'] == 'pending' else row['status'])
        if action.verb == 'read' or action.version != row['version']:
            try:
                current = cloud.preview(request, CloudChange.model_validate(draft['command']), actor, refresh_baseline=False)
            except HTTPException as error:
                if error.status_code == 409:
                    return cloud_card(row, draft, status='stale', reason='target')
                raise
            if current != draft:
                return cloud_card(row, draft, status='stale', reason='target')
            return cloud_card(row, draft, reason='version' if action.verb != 'read' else None)
        if not action.acknowledged:
            raise HTTPException(422, '请核对工作台和飞书的修改范围后确认')

        def claim(db):
            person, current_login, current_revision = authority(db, request, cloud_review=True)
            state = db.execute('SELECT status,version,expires_at FROM hr_ai_reviews WHERE id=?', (action.id,)).fetchone()
            if (person.id, current_login, current_revision) != (actor.id, login, revision):
                raise HTTPException(403, '审核权限已变化')
            if (state['status'], state['version']) != ('pending', action.version) or state['expires_at'] <= time():
                raise HTTPException(409, '审核卡已取消、过期或变化')

        try:
            cloud.execute(request, actor, action.id, draft, claim)
        except (HTTPException, StorageError) as error:
            denied = isinstance(error, HTTPException) and error.status_code in (403, 428)
            with workbench.store.connection(write=denied) as db:
                outcome = cloud.outcome(db, action.id)
                if denied and outcome is None:
                    db.execute("UPDATE hr_ai_reviews SET status='stale' WHERE id=? AND status='pending'", (action.id,))
            if outcome:
                return cloud_card(row, draft, outcome)
            if isinstance(error, HTTPException) and error.status_code == 409:
                # A busy writer or missing configuration leaves a recoverable pending card.
                return {**cloud_card(row, draft, reason='conflict'), 'detail': error.detail}
            raise
        with workbench.store.connection(write=True) as db:
            outcome = cloud.outcome(db, action.id)
            db.execute("UPDATE hr_ai_reviews SET status='applied' WHERE id=? AND status='pending'", (action.id,))
        return cloud_card(row, draft, outcome, status='applied')

    def document_summary(draft):
        result = {key: draft[key] for key in (
            "title", "template_version", "subject", "employee_name", "subject_name", "has_images", "include_images", "preview", "missing", "sha256")}
        result["fields"] = [
            {**field, "value": "" if field["sensitive"] else draft["values"][field["key"]],
             "filled": bool(draft["values"][field["key"]]), "value_source": draft["sources"][field["key"]],
             "locked": field["key"] == "姓名" and bool(draft["employee_id"])} for field in draft["fields"]
        ]
        return result

    def render_document(row, draft, *, status=None, reason=None):
        result = view(row, [], status=status, reason=reason)
        result["kind"] = "document"
        if result["status"] == "pending":
            if "batch" in draft:
                result["document_batch"] = [document_summary(child) for child in draft["batch"]]
            else:
                result["document"] = document_summary(draft)
        result["receipt"] = live_receipt(result["receipt"], time()) if result["status"] == "applied" else None
        return result

    def act_on_document(db, row, draft, action, actor):
        def save(updated):
            db.execute("UPDATE hr_ai_reviews SET version=version+1,expires_at=?,payload=hr_encrypt(?) WHERE id=?",
                       (int(time()) + ttl, json.dumps(updated, ensure_ascii=False), row["id"]))
            return render_document(db.execute(select_row + " WHERE id=?", (row["id"],)).fetchone(), updated)

        if action.verb == "cancel":
            db.execute("UPDATE hr_ai_reviews SET status='cancelled',payload=hr_encrypt('{}') WHERE id=?", (row["id"],))
            return render_document(row, draft, status="cancelled")
        batch = draft.get("batch")
        children = batch if batch is not None else [draft]
        conflict = next((reason for child in children if (reason := documents.conflict(db, child))), None)
        if conflict:
            if action.verb == "word":
                raise HTTPException(409, "员工档案或模板已变化，请重新发起审核")
            if action.verb not in ("read",):
                db.execute("UPDATE hr_ai_reviews SET status='stale',payload=hr_encrypt('{}') WHERE id=?", (row["id"],))
            return render_document(row, draft, status="stale", reason=conflict)
        if action.verb == "read":
            return render_document(row, draft)
        if action.verb == "word":
            if batch is not None:
                if action.word_index is None or action.word_index >= len(batch):
                    raise HTTPException(422, "请选择要下载预览的批量文档")
                return word_response(b64decode(batch[action.word_index]["word"]), "document-preview.docx")
            return word_response(b64decode(draft["word"]), "document-preview.docx")
        if action.verb in ("revise", "document_form"):
            if batch is not None:
                index = action.document_form.index
                if index is None or index >= len(batch):
                    raise HTTPException(422, "请选择要更新预览的批量文档")
                updated = list(batch)
                updated[index] = documents.revise(db, batch[index], action.document_form)
                documents.check_batch_size(updated)
                return save({**draft, "batch": updated})
            return save(documents.revise(db, draft, action.document_form))
        if batch is not None:
            if any(child["missing"] for child in batch):
                raise HTTPException(422, "请先填写本批次所有文档的必填字段")
            receipts = [documents.execute(db, row, child, actor, ordinal=index) for index, child in enumerate(batch, 1)]
            receipt = {**receipts[0], "count": len(receipts), "document_expires_at": None,
                       "documents": [item for part in receipts for item in part["documents"]]}
        else:
            receipt = documents.execute(db, row, draft, actor)
        retained = {"sensitive": draft["sensitive"],
                    "category": draft["category"] if batch is not None or draft["employee_id"] else None}
        db.execute("UPDATE hr_ai_reviews SET status='applied',receipt=hr_encrypt(?),payload=hr_encrypt(?) WHERE id=?",
                   (json.dumps(receipt, ensure_ascii=False), json.dumps(retained), row["id"]))
        return render_document(db.execute(select_row + " WHERE id=?", (row["id"],)).fetchone(), {})

    def pending_state(row, login, revision, now):
        """Return the effective state a card would report if it were acted on now."""
        if row["status"] != "pending":
            return row["status"]
        if row["expires_at"] <= now:
            return "expired"
        if (row["login_hash"], row["access_revision"]) != (login, revision):
            return "stale"
        return "pending"

    def can_recheck(row, state, now):
        return (row["kind"] in RECHECKABLE and state in ("expired", "stale") and row["origin"] is not None
                and row["dismissed_at"] is None and row["rechecked_by"] is None and row["expires_at"] > now - recheck_seconds())

    def pending_item(row, state, rechecks):
        draft = json.loads(row["decoded"]) if row["decoded"] else {}
        origin = json.loads(row["decoded_origin"]) if row["decoded_origin"] else {}
        operation = None
        if row["kind"] == "maintenance":
            operation = (draft.get("operation") if isinstance(draft, dict) else None) or (origin.get("command") or {}).get("operation")
        group = review_group(row["kind"], operation)
        return {"id": row["id"], "session_id": row["session_id"], "turn": origin.get("turn", row["turn"]),
                "kind": row["kind"], "operation": operation, "group": group, "status": state,
                "expires_at": row["expires_at"], "version": row["version"],
                "summary": review_summary(row["kind"], operation, draft, origin),
                "batchable": state == "pending" and group in BATCH_GROUPS and row["kind"] != "attendance_week",
                "can_recheck": rechecks,
                "recheck_of": row["recheck_of"]}

    select_queue_rows = """SELECT *, hr_decrypt(payload) AS decoded,
                          CASE WHEN origin IS NOT NULL THEN hr_decrypt(origin) END AS decoded_origin
                          FROM hr_ai_reviews"""

    @app.get(ROOT + "/pending")
    def list_pending(request: Request):
        """List the caller's open cards and the expired or invalidated ones that can still be rechecked."""
        now = int(time())
        with workbench.store.connection() as db:
            actor, login, revision = authority(db, request, basic=True)
            rows = db.execute(select_queue_rows + """ WHERE actor_id=? AND dismissed_at IS NULL AND (status='pending'
                                 OR (status IN ('expired','stale') AND rechecked_by IS NULL AND origin IS NOT NULL AND expires_at > ?))
                                 ORDER BY expires_at, id LIMIT 200""", (actor.id, now - recheck_seconds())).fetchall()
        items = []
        for row in rows:
            state = pending_state(row, login, revision, now)
            rechecks = can_recheck(row, state, now)
            if state == "pending" or rechecks:
                items.append(pending_item(row, state, rechecks))
        return {"items": items, "now": now, "recheck_seconds": recheck_seconds()}

    @app.post(ROOT + "/queue")
    def review_queue(request: Request, query: ReviewQueue):
        """Return open cards and a recovery page after applying account and session scope."""
        now = int(time())
        retention = recheck_seconds()
        with workbench.store.connection() as db:
            actor, login, revision = authority(db, request, basic=True)
            rows = db.execute("""SELECT id, kind, status, expires_at, login_hash, access_revision,
                                 dismissed_at, rechecked_by, CASE WHEN origin IS NOT NULL THEN 1 END AS origin
                                 FROM hr_ai_reviews WHERE actor_id=? AND dismissed_at IS NULL
                                 AND session_id IN (SELECT value FROM json_each(?))
                                 AND (status='pending' OR (status IN ('expired','stale') AND rechecked_by IS NULL
                                      AND origin IS NOT NULL AND expires_at > ?))
                                 ORDER BY expires_at, id""", (actor.id, json.dumps(query.session_ids), now - retention))
            active, recovery = {}, {}
            for row in rows:
                state = pending_state(row, login, revision, now)
                if state == "pending" and len(active) < 200:
                    active[row["id"]] = state
                elif can_recheck(row, state, now):
                    recovery[row["id"]] = state
            total = len(recovery)
            page = min(query.page, max(1, (total + RECHECK_PAGE_SIZE - 1) // RECHECK_PAGE_SIZE))
            start = (page - 1) * RECHECK_PAGE_SIZE
            rechecks = dict(list(recovery.items())[start:start + RECHECK_PAGE_SIZE])
            chosen = db.execute(select_queue_rows + " WHERE id IN (SELECT value FROM json_each(?))",
                                (json.dumps([*active, *rechecks]),)).fetchall()
        items = {row["id"]: pending_item(row, active.get(row["id"]) or rechecks[row["id"]], row["id"] in rechecks)
                 for row in chosen}
        return {"items": [items[key] for key in active], "now": now, "recheck_seconds": retention,
                "recheck": {"items": [items[key] for key in rechecks], "total": total,
                            "page": page, "page_size": RECHECK_PAGE_SIZE}}

    @app.post(ROOT + "/dismiss")
    def dismiss_rechecks(request: Request, form: DismissRechecks):
        """Remove the whole selection in one transaction; an identical retry is safe."""
        now = int(time())
        with workbench.store.connection(write=True) as db:
            actor, login, revision = authority(db, request, basic=True)
            for session_id, identifier in dict.fromkeys((card.session_id, card.id) for card in form.cards):
                row = db.execute("SELECT * FROM hr_ai_reviews WHERE id=? AND session_id=? AND actor_id=?",
                                 (identifier, session_id, actor.id)).fetchone()
                if row is None:
                    raise HTTPException(404, "未找到当前会话的审核单")
                if row["dismissed_at"] is not None:
                    continue
                state = pending_state(row, login, revision, now)
                if not can_recheck(row, state, now):
                    raise HTTPException(409, "所选审核记录已变化，请刷新后重新选择")
                db.execute("UPDATE hr_ai_reviews SET status=?, dismissed_at=? WHERE id=?", (state, now_text(), identifier))
                record_audit(db, actor, "hr.review.dismissed", identifier, "删除待重新核对审核单", {"status": state})
        return {"dismissed": list(dict.fromkeys(card.id for card in form.cards))}

    def regenerate(db, row, origin, actor):
        """Rebuild a card's draft from its original request against the current data and permissions."""
        kind = row["kind"]
        if kind != "document" and not actor.review_employee_imports:
            raise HTTPException(403, "当前账号无权审核这类人事变更")
        if kind == "tasks":
            return task_snapshots(db, origin["task_titles"])
        if kind == "maintenance":
            if maintenance is None:
                raise HTTPException(403, "当前工作台未启用会话维护审核")
            command = REVIEW_COMMAND.validate_python(origin["command"])
            if isinstance(command, AttendanceCommand):
                require_attendance_manager(actor)
            return maintenance.propose(db, command, actor)
        if kind == "attendance_week":
            require_attendance_manager(actor)
            return build_week(db, {key: origin.get(key) for key in ("start", "end", "department", "changes")})
        if kind == "onboarding":
            require_contract_access(actor)
            if origin.get("template_title") is not None and templates is None:
                raise HTTPException(403, "当前工作台未启用选择已发布合同模板")
            return onboarding.create(db, origin["by"], origin["identifier"], origin.get("template_title"))
        if "batch" in origin:
            return documents.create_batch(db, DocumentBatchRequest.model_validate(origin["batch"]), actor)
        return documents.create(db, DocumentRequest.model_validate(origin["document"]), actor)

    @app.post(ROOT + "/recheck")
    def recheck(request: Request, target: Recheck):
        """Replace an expired or invalidated card with a new one built from the same request."""
        now = int(time())
        try:
            with workbench.store.connection(write=True) as db:
                actor, login, revision = authority(db, request, basic=True)
                row = db.execute("""SELECT *, CASE WHEN origin IS NOT NULL THEN hr_decrypt(origin) END AS decoded_origin
                                    FROM hr_ai_reviews WHERE id=? AND session_id=? AND actor_id=?""",
                                 (target.id, target.session_id, actor.id)).fetchone()
                if row is None:
                    raise HTTPException(404, "未找到当前会话的审核单")
                state = pending_state(row, login, revision, now)
                if row["rechecked_by"] is not None:
                    raise HTTPException(409, "该审核卡已重新核对，请处理新的审核卡")
                if not can_recheck(row, state, now):
                    raise HTTPException(409, "该审核卡不能重新核对，请回到原会话重新发起")
                origin = json.loads(row["decoded_origin"])
                draft = regenerate(db, row, origin, actor)
                turn = min(0, db.execute("SELECT MIN(turn) FROM hr_ai_reviews WHERE session_id=?",
                                         (row["session_id"],)).fetchone()[0]) - 1
                placement = SimpleNamespace(session_id=row["session_id"], turn=turn)
                identifier = create_review(db, placement, actor, login, revision, row["kind"], draft,
                                           origin=origin, recheck_of=row["id"])
                wiped = "hr_encrypt('{}')" if row["kind"] == "document" else "payload"
                db.execute(f"UPDATE hr_ai_reviews SET status=?, rechecked_by=?, payload={wiped} WHERE id=?",
                           (state, identifier, row["id"]))
                record_audit(db, actor, "hr.review.rechecked", identifier, "重新核对审核单 " + row["id"],
                             {"kind": row["kind"], "previous": row["id"], "previous_status": state})
        except (MissingRecord, StaleRecord, AccessDenied, ValidationError, KeyError) as error:
            raise HTTPException(409, "按当前数据无法重新生成该审核卡，请回到原会话重新发起") from error
        return {"id": identifier, "session_id": row["session_id"]}

    @app.post("/api/workbench/templates/recognition/act")
    def act_library_recognition(request: Request, action: Action):
        return act(request, action, standalone=True)

    @app.post(ROOT + "/act")
    def act_chat_review(request: Request, action: Action):
        return act(request, action)

    def render_week(row, draft, *, status=None, reason=None):
        result = view(row, [], status=status, reason=reason)
        result["kind"] = "attendance_week"
        if result["status"] == "pending" and draft.get("rows") is not None:
            result["attendance_week"] = week_card(draft)
        return result

    def act_on_week(db, row, action, actor, login, revision):
        """Read, revise, cancel or confirm a weekly attendance card; a stale row refreshes the card without writing."""
        require_attendance_manager(actor)
        if (action.verb not in ("read", "cancel", "revise", "confirm") or (action.verb == "revise") != (action.week_form is not None)
                or action.selection is not None or action.contract is not None or action.template_form is not None
                or action.maintenance_form is not None or action.document_form is not None or action.template_decisions is not None
                or action.word_index is not None or action.acknowledged):
            raise HTTPException(422, "请选择有效的考勤周核对操作")
        draft = json.loads(row["decoded"])
        if (login, revision) != (row["login_hash"], row["access_revision"]):
            if action.verb != "read" and row["status"] == "pending":
                db.execute("UPDATE hr_ai_reviews SET status='stale' WHERE id=?", (row["id"],))
            return render_week(row, draft, status="stale", reason="authority")
        if row["status"] != "pending":
            return render_week(row, draft)
        if row["expires_at"] <= time():
            if action.verb != "read":
                db.execute("UPDATE hr_ai_reviews SET status='expired' WHERE id=?", (row["id"],))
            return render_week(row, draft, status="expired")
        if action.version is not None and action.version != row["version"]:
            return render_week(row, draft, reason="version")
        if action.verb == "read":
            return render_week(row, draft)
        if action.verb == "cancel":
            db.execute("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=?", (row["id"],))
            return render_week(row, draft, status="cancelled")

        def store(updated, reason=None):
            db.execute("UPDATE hr_ai_reviews SET version=version+1, expires_at=?, payload=hr_encrypt(?) WHERE id=?",
                       (int(time()) + ttl, json.dumps(updated, ensure_ascii=False), row["id"]))
            return render_week(db.execute(select_row + " WHERE id=?", (row["id"],)).fetchone(), updated, reason=reason)

        if action.verb == "revise":
            return store(revise_week(draft, action.week_form))
        try:
            receipt = execute_week(db, row, draft, actor)
        except RowsConflict as error:
            stale = frozenset(f"{item['employee_id']}:{item['work_date']}" for item in error.conflicts)
            return store(build_week(db, draft["request"], previous=draft, conflicts=stale), reason="conflict")
        db.execute("UPDATE hr_ai_reviews SET status='applied', receipt=hr_encrypt(?) WHERE id=?",
                   (json.dumps(receipt, ensure_ascii=False), row["id"]))
        return {**render_week(row, draft, status="applied"), "receipt": receipt}

    def act(request, action, *, standalone=False):
        if action.verb != "read" and action.version is None:
            raise HTTPException(422, "缺少审核版本")
        if cloud is not None and not standalone:
            with workbench.store.connection() as db:
                kind = db.execute('SELECT kind FROM hr_ai_reviews WHERE id=?', (action.id,)).fetchone()
            if kind and kind['kind'] == 'cloud':
                return act_on_cloud(request, action)
        recognized = None
        if action.verb == "revise" and action.template_form is not None and action.template_form.category is not None:
            with workbench.store.connection() as db:
                actor, login, revision = authority(db, request, standalone=standalone)
                require_template_access(actor)
                eligible = db.execute("""SELECT 1 FROM hr_ai_reviews WHERE id=? AND session_id=? AND actor_id=?
                    AND login_hash=? AND access_revision=? AND kind='contract_template' AND status='pending'
                    AND version=? AND expires_at>?""",
                                      (action.id, action.session_id, actor.id, login, revision, action.version, time())).fetchone()
                if eligible is not None:
                    draft, known = generic_templates.prepare(db, action.template_form, actor)
            if eligible is not None:
                recognized = generic_templates.recognize(draft, known)
        with workbench.store.connection(write=action.verb not in ("read", "word")) as db:
            actor, login, revision = authority(db, request, basic=True, standalone=standalone)
            row = db.execute(select_row + " WHERE id=? AND session_id=? AND actor_id=?",
                             (action.id, action.session_id, actor.id)).fetchone()
            if row is None:
                raise HTTPException(404, "未找到当前会话的审核单")
            if standalone and (row["kind"] != "contract_template" or row["access_revision"] != revision):
                raise HTTPException(404, "未找到模板库审核单")
            if row["kind"] == "word_archive":
                return act_on_word_archive(db, row, action, actor, login, revision)
            if action.week_form is not None and row["kind"] != "attendance_week":
                raise HTTPException(422, "当前审核卡没有考勤周核对操作")
            if row["kind"] == "attendance_week":
                if not actor.review_employee_imports:
                    raise HTTPException(403, "当前账号无权审核这类人事变更")
                return act_on_week(db, row, action, actor, login, revision)
            if action.verb == "select_word" or action.word_draft_id is not None:
                raise HTTPException(422, "当前审核卡没有可选择的 Word 文档")
            is_document = row["kind"] == "document"
            if not is_document and not actor.review_employee_imports:
                raise HTTPException(403, "当前账号无权审核这类人事变更")
            if row['kind'] == 'cloud':
                require_cloud()
            if action.verb == 'retry_notification':
                raise HTTPException(422, '当前审核卡没有机器人通知')
            items = json.loads(row["decoded"])
            is_contract = row["kind"] == "onboarding"
            is_template = row["kind"] == "contract_template"
            is_maintenance = row['kind'] == 'maintenance'
            if is_document:
                if (action.selection is not None or action.contract is not None or action.template_form is not None
                    or action.maintenance_form is not None or action.acknowledged
                    or action.template_decisions is not None
                    or (action.word_index is not None and (action.verb != "word" or "batch" not in items))
                    or (action.document_form is not None and action.document_form.index is not None and "batch" not in items)
                    or (action.verb in ("revise", "document_form")) != (action.document_form is not None)):
                    raise HTTPException(422, "请选择有效的文档审核操作")
                documents.require_access(actor, items.get("sensitive"), items.get("category") if "batch" in items or items.get("employee_id")
                                         or row["status"] == "applied" else None)
            elif (action.document_form is not None or action.verb == "document_form" or action.word_index is not None
                  or (action.template_decisions is not None and not is_template)):
                raise HTTPException(422, "当前审核卡没有文档操作")
            elif is_maintenance:
                if maintenance is None:
                    raise HTTPException(403, '当前工作台未启用会话维护审核')
                if items['operation'] in ATTENDANCE_OPERATIONS:
                    require_attendance_manager(actor)
                if (action.selection is not None or action.contract is not None or action.template_form is not None or action.verb == 'word'
                    or (action.verb == 'revise') != (action.maintenance_form is not None)):
                    raise HTTPException(422, '请选择有效的维护审核操作')
            elif action.maintenance_form is not None:
                raise HTTPException(422, '当前审核卡没有维护操作')
            elif is_template:
                require_template_access(actor)
                if (action.selection is not None or action.contract is not None
                    or (action.template_form is not None and action.template_decisions is not None)
                    or (action.verb == 'revise') != (action.template_form is not None or action.template_decisions is not None)):
                    raise HTTPException(422, "请选择有效的模板审核操作")
            elif action.template_form is not None or action.acknowledged:
                raise HTTPException(422, "当前审核卡没有模板发布操作")
            elif is_contract:
                require_contract_access(actor)
                if action.selection is not None or (action.verb == "revise") != (action.contract is not None):
                    raise HTTPException(422, "请核对合同审核字段")
            elif action.verb == "word" or action.contract is not None or (action.verb == "revise") != (action.selection is not None):
                raise HTTPException(422, "请选择要保留的待办")

            def render(**options):
                if is_document:
                    return render_document(row, items, **options)
                if is_maintenance:
                    return render_maintenance(row, items, **options)
                if is_template:
                    return render_template(row, items, **options)
                return render_contract(db, row, items, **options) if is_contract else view(row, items, **options)

            if login != row["login_hash"] or revision != row["access_revision"]:
                if action.verb == "word":
                    raise HTTPException(403, "该合同预览已失效")
                if action.verb != "read" and row["status"] == "pending":
                    db.execute("UPDATE hr_ai_reviews SET status='stale',payload=CASE WHEN kind='document' THEN hr_encrypt('{}') ELSE payload END WHERE id=?",
                               (action.id,))
                return render(status="stale", reason="authority")
            if action.verb == "word" and (action.version != row["version"] or row["status"] != "pending" or row["expires_at"] <= time()):
                raise HTTPException(409, "该 Word 预览已失效，请重新核对审核卡")
            if action.version is not None and action.version != row["version"] and not (is_contract or is_template or is_maintenance or is_document):
                return render(reason="version")
            if row["status"] != "pending":
                return render()
            if row["expires_at"] <= time():
                if action.verb != "read":
                    db.execute("UPDATE hr_ai_reviews SET status='expired',payload=CASE WHEN kind='document' THEN hr_encrypt('{}') ELSE payload END WHERE id=?",
                               (action.id,))
                return render(status="expired")
            if action.version is not None and action.version != row["version"]:
                return render(reason="version")
            if is_contract:
                return act_on_contract(db, row, items, action, actor)
            if is_document:
                return act_on_document(db, row, items, action, actor)
            if is_template:
                return act_on_template(db, row, items, action, actor, recognized)
            if is_maintenance:
                return act_on_maintenance(db, row, items, action, actor)
            if action.verb == "read":
                return task_view(db, row, items)
            if action.verb == "cancel":
                db.execute("UPDATE hr_ai_reviews SET status='cancelled' WHERE id=?", (action.id,))
                return view(row, items, status="cancelled")
            if action.verb == "revise":
                selected = set(action.selection)
                rows = [item for item in items if item["id"] in selected]
                if len(rows) != len(selected):
                    raise HTTPException(422, "请在原审核卡内选择待办")
            else:
                rows = items
            current = {task.id: task for task in task_rows(db)}
            if any(item["id"] not in current or current[item["id"]].revision != item["revision"]
                   or current[item["id"]].completed_at or current[item["id"]].reminder_kind for item in rows):
                db.execute("UPDATE hr_ai_reviews SET status='stale' WHERE id=?", (action.id,))
                return view(row, items, status="stale", reason="target")
            if action.verb == "revise":
                db.execute("""UPDATE hr_ai_reviews SET version=version+1, expires_at=?, payload=hr_encrypt(?) WHERE id=?""",
                           (int(time()) + ttl, json.dumps(rows, ensure_ascii=False), action.id))
                updated = db.execute(select_row + " WHERE id=?", (action.id,)).fetchone()
                return task_view(db, updated, rows)
            completed = complete_task_rows(db, [current[item["id"]] for item in items], actor, review_id=action.id)
            receipt = {"count": len(completed), "executed_by": actor.name, "executed_at": now_text(),
                       "audit_href": "/hr-archive/api/workbench/audit?q=" + action.id,
                       "workbench_href": "/hr-archive/"}
            record_audit(db, actor, "hr.review.applied", action.id, "会话审核 " + action.id,
                         {"count": len(completed), "version": row["version"], "initiator": row["actor_id"],
                          "task_ids": [task.id for task in completed]})
            db.execute("""UPDATE hr_ai_reviews SET status='applied', receipt=hr_encrypt(?) WHERE id=?""",
                       (json.dumps(receipt, ensure_ascii=False), action.id))
            return {**view(row, items, status="applied"), "receipt": receipt}
