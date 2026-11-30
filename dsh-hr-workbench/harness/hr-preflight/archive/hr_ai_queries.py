"""Workbench-authorized, model-safe HR lookup results."""

from hashlib import sha256
import json
import os
import re
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from access_directory import OPEN_ID_PATTERN
from attendance import AttendanceLookup, lookup_attendance
from directory import ACTIVE_CODES, STATUSES
from feishu_login import SESSION_COOKIE
from hr_knowledge import CITATION_PATH, Knowledge, SENSITIVE_TEXT
from hr_company_knowledge import CompanyKnowledge
from hr_ai_history import WorkbenchHistory, digest as history_digest
from library import material_view
from local_store import Actor, now_text, task_rows, is_employee_contract, can_read_employee_material
from storage import Employee, ON_ROLL_STATUSES, RosterConflict, StorageError
from workbench import LocalWorkbench


EMPLOYEE_QUERIES = {"employee", "archived_employee", "employee_contracts"}
KNOWLEDGE_QUERIES = {"knowledge_search", "knowledge_link", "company_profile"}
PERSONAL_KNOWLEDGE_QUERIES = {"knowledge_my_documents", "knowledge_my_assignments", "knowledge_my_tables"}
MAX_CONTRACTS = 10
EMPLOYEE_SUMMARY = ("number", "name", "department", "job", "status", "hire_date", "employment_type")


class Lookup(BaseModel):
    """A bounded lookup submitted by the Harness tool."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    query: Literal["employee", "archived_employee", "employee_contracts", "open_tasks",
                   "on_roll_count", "synced_count", "feishu_count", "current_user", "knowledge_search",
                   "knowledge_link", "company_profile", "knowledge_my_documents", "knowledge_my_assignments",
                   "knowledge_table_search", "knowledge_my_tables"]
    number: str | None = Field(default=None, min_length=1, max_length=40)
    name: str | None = Field(default=None, min_length=1, max_length=80)
    feishu_id: str | None = Field(default=None, pattern=OPEN_ID_PATTERN)
    keyword: str | None = Field(default=None, min_length=1, max_length=50)
    url: str | None = Field(default=None, min_length=1, max_length=512)

    @model_validator(mode="after")
    def verify_args(self):
        identifiers = sum(value is not None for value in (self.number, self.name, self.feishu_id))
        if self.number and not all(char.isalnum() or char in "._-" for char in self.number):
            raise ValueError("请使用准确的员工工号")
        if self.query in EMPLOYEE_QUERIES:
            valid = identifiers == 1 and self.keyword is None and self.url is None
        elif self.query == "open_tasks":
            valid = identifiers <= 1 and self.keyword is None and self.url is None
        elif self.query in PERSONAL_KNOWLEDGE_QUERIES:
            valid = identifiers == 0 and self.url is None
        else:
            valid = (identifiers == 0 and (self.keyword is not None) == (self.query in ("knowledge_search", "knowledge_table_search"))
                     and (self.url is not None) == (self.query == "knowledge_link"))
        if not valid:
            raise ValueError("查询员工时提供一个员工标识，检索文档时提供关键词或链接")
        return self


def ai_access_policy(feishu_enabled: bool) -> Literal["privileged", "workbench"] | None:
    """Read the opt-in AI policy for a Feishu-authenticated sidecar."""
    policy = os.environ.get("HR_AI_ACCESS", "").strip()
    if not policy:
        return None
    if not feishu_enabled or policy not in {"privileged", "workbench"}:
        raise ValueError("HR_AI_ACCESS requires Feishu login and must be privileged or workbench")
    return policy


def can_use_ai(actor: Actor | None, policy: str | None) -> bool:
    """Admit current workbench actors according to this deployment's AI policy."""
    return bool(actor and (policy == "workbench" or
                           (policy == "privileged" and actor.review_employee_imports)))


def identify_employee(db, lookup, source_key):
    archived = lookup.query == "archived_employee"
    scope = "IS NOT NULL" if archived else "IS NULL"
    if lookup.number is not None:
        match, params = "e.number = ? COLLATE NOCASE", (lookup.number,)
    elif lookup.name is not None:
        match, params = "json_extract(e.profile, '$.name') = ?", (lookup.name,)
    else:
        match, params = "r.source_user_id = ?", (lookup.feishu_id,)
    rows = db.execute(f"""SELECT e.id, e.profile, r.synced_at FROM employees e
                         LEFT JOIN roster_links r ON e.id=r.employee_id AND r.source_key=?
                         WHERE e.voided_at {scope} AND {match} ORDER BY e.number LIMIT 2""",
                      (source_key, *params)).fetchall()
    if len(rows) > 1:
        return "ambiguous", None
    return ("found", rows[0]) if rows else ("not_found", None)


def local_count(db):
    marks = ",".join("?" for _ in ON_ROLL_STATUSES)
    count = db.execute(f"""SELECT COUNT(*) FROM employees
        WHERE voided_at IS NULL AND json_extract(profile, '$.status') IN ({marks})""",
                       tuple(sorted(ON_ROLL_STATUSES))).fetchone()[0]
    sync = db.execute("SELECT value FROM workbench_settings WHERE key='last_synced_at'").fetchone()
    return {
        "count": count, "statuses": sorted(ON_ROLL_STATUSES), "complete": True,
        "source": {"name": "人事工作台当前档案", "read_at": now_text(),
                   "synced_at": (sync[0] or None) if sync else None, "scope": "当前工作台非作废档案",
                   "href": "/hr-archive/employees?status=on-roll"},
    }


def roster_scope(settings):
    if settings["scope"] == "pilot":
        return f"飞书同步试点范围（配置 {len(settings['pilot_employees'])} 人）"
    return "飞书应用获权且当前配置允许的人员范围"


def synced_count(db, roster, settings, *, fallback_reason=None):
    latest = db.execute("SELECT value FROM workbench_settings WHERE key='last_synced_at'").fetchone()
    scope = roster_scope(settings)
    query = """SELECT r.source_user_id, hr_decrypt(b.confirmed_value) AS status
               FROM roster_links r JOIN employees e ON e.id=r.employee_id
               LEFT JOIN roster_field_baselines b ON b.source_key=r.source_key
                 AND b.source_user_id=r.source_user_id AND b.field='status'
               WHERE e.voided_at IS NULL AND r.source_key=?"""
    rows = [row for row in db.execute(query, (roster.source_key,)) if settings["scope"] != "pilot"
            or row["source_user_id"] in settings["pilot_employees"]]
    statuses = [json.loads(row["status"]) if row["status"] is not None else None for row in rows]
    known = [status for status in statuses if status in STATUSES.values() or status == "试用期"]
    return {
        "count": sum(status in ON_ROLL_STATUSES for status in known) if known else None,
        "complete": False, "covered_employees": len(known), "linked_employees": len(rows),
        "statuses": sorted(ON_ROLL_STATUSES), "fallback_reason": fallback_reason,
        "source": {"name": "工作台已同步档案", "read_at": now_text(), "synced_at": (latest[0] or None) if latest else None,
                   "scope": scope + "内已关联且有已确认同步状态的档案", "href": "/hr-archive/roster-sync"},
    }


def employee_contracts(workbench, roster, row, profile, *, remote_attachments):
    employee = Employee(id=row["id"], **profile)
    originals = [
        {"title": "工作台合同原件", "saved_at": item.saved_at.isoformat(), "href": "/hr-archive" + material_view(item)["file_url"]}
        for item in workbench.store.documents(employee.id) if is_employee_contract(item.category)
    ]
    remote_incomplete = False
    if remote_attachments:
        try:
            directory = roster.attachment_directory(employee)
            if directory:
                attachments = directory.attachments(employee.number)
                remote_incomplete = attachments.incomplete
                originals += [
                    {"title": "飞书人事合同原件",
                     "href": f"/hr-archive/api/employees/{employee.id}/ehr-attachments/{item.id}/file"}
                    for item in attachments.items if is_employee_contract(item.category)
                ]
        except (StorageError, RosterConflict, OSError, RuntimeError, ValueError):
            remote_incomplete = True
    return {"documents": originals[:MAX_CONTRACTS], "total": len(originals),
            "complete": len(originals) <= MAX_CONTRACTS and not remote_incomplete,
            "feishu_attachments_enabled": remote_attachments,
            "warning": "飞书附件读取不完整，本次仅展示已确认原件" if remote_incomplete else None}


def register_ai_queries(app: FastAPI, workbench: LocalWorkbench, policy: str, roster, *, remote_attachments: bool) -> None:
    """Register workbench-scoped business queries and the protected original-source link."""
    access = workbench.feishu_login.access
    delegated_knowledge = Knowledge(workbench)
    company_knowledge = CompanyKnowledge.configured(workbench)
    if delegated_knowledge.uses_cli and company_knowledge:
        raise ValueError("HR_AI_KNOWLEDGE_LARK_CLI and HR_AI_COMPANY_WIKI_URL select different Feishu identities")
    knowledge = company_knowledge or delegated_knowledge
    cloud = getattr(app.state, 'cloud_assistant', None)
    archives = None if company_knowledge else WorkbenchHistory(workbench.store, delegated_knowledge)
    cloud_scope = [target.model_dump() for target in cloud.targets.values()] if cloud else []

    def context(request):
        with workbench.store.connection() as db:
            actor = access.actor(request.cookies.get(SESSION_COOKIE, ""), db)
            if actor is None:
                raise HTTPException(401, "请重新登录人事工作台")
            if not can_use_ai(actor, policy):
                raise HTTPException(403, "当前账号没有人事 AI 查询权限")
            settings = roster.settings(db)
        grant = delegated_knowledge.login.document_grant(request)
        history = delegated_knowledge.history_epoch(request, grant)
        if company_knowledge:
            if grant is not None and grant.restored:
                # The shared-knowledge assembly does not retain delegated source proofs.
                history = delegated_knowledge.login.invalidate_document_history(request, grant, grant.epoch)
            history = (history, company_knowledge.history_epoch(request))
        flags = (actor.id, actor.review_employee_imports, actor.view_sensitive, actor.export_sensitive,
                 actor.maintain_templates, actor.manage_access, actor.manage_sync, actor.view_attendance,
                 actor.manage_attendance, settings["scope"], sorted(settings["pilot_employees"].items()))
        cloud_review = bool(cloud and cloud.can_review(actor))
        policy_key = history_digest([flags, cloud_review, cloud_scope])
        revision = sha256(json.dumps((*flags, history, cloud_review)).encode()).hexdigest()
        if archives and grant is not None and grant.restored:
            expected = history
            if archives.restore_current(grant, actor, revision, policy_key):
                with grant.lock:
                    grant.restored = False
                history = grant.epoch
            else:
                history = delegated_knowledge.login.invalidate_document_history(request, grant, expected)
            revision = sha256(json.dumps((*flags, history, cloud_review)).encode()).hexdigest()
        legacy = sha256(json.dumps((*flags, "", cloud_review)).encode()).hexdigest()
        return actor, revision, settings, policy_key, legacy

    def record_history(request):
        actor, revision, _, policy_key, legacy = context(request)
        if request.headers.get("x-hr-ai-access") != revision:
            raise HTTPException(409, "账号或来源权限已变化，请重新查询")
        continuation = request.headers.get("x-hr-ai-history")
        if continuation is not None:
            if not archives or continuation not in archives.allowed(request, actor, revision, policy_key, [legacy])[1]:
                raise HTTPException(409, "旧会话的资料权限已变化，请重新打开会话")
        if archives:
            archives.record(request, actor, revision, policy_key, continuation=continuation)

    app.state.record_ai_history = record_history

    @app.get("/internal/workbench/ai/context")
    def current_context(request: Request):
        actor, revision, _, policy_key, legacy = context(request)
        continuation = request.headers.get("x-hr-ai-history")
        history, continuable = [], []
        if archives:
            archives.record(request, actor, revision, policy_key)
            history, continuable = archives.allowed(request, actor, revision, policy_key, [legacy], fresh=continuation is not None)
        if continuation is not None and continuation not in continuable:
            raise HTTPException(409, "旧会话的资料权限已变化，请重新打开会话")
        return {"revision": revision, "can_review": actor.review_employee_imports,
                "history_revisions": history, "continuable_history_revisions": continuable,
                "can_review_cloud": bool(cloud and cloud.can_review(actor)),
                "can_onboard": actor.review_employee_imports and actor.view_sensitive,
                "can_view_attendance": actor.view_attendance,
                "can_manage_attendance": actor.manage_attendance,
                "can_manage_host": actor.manage_access,
                "can_publish_template": actor.review_employee_imports and actor.view_sensitive and actor.maintain_templates}

    @app.get(CITATION_PATH)
    def open_citation(request: Request, url: Annotated[str, Query(min_length=1, max_length=512)]):
        _, revision, _, _, _ = context(request)
        try:
            redirect = knowledge.open_reference(request, url)
        except StorageError as error:
            if delegated_knowledge.uses_cli:
                raise HTTPException(503, "飞书知识库暂时无法核对原文权限") from error
            raise
        if context(request)[1] != revision:
            raise HTTPException(409, "账号或来源权限已变化，请重新查询")
        return RedirectResponse(redirect, status_code=303, headers={"Referrer-Policy": "no-referrer"})

    def read(request, lookup, actor, settings):
        operation = lookup.query
        identity = {"name": SENSITIVE_TEXT.sub("〔已脱敏〕", actor.name), "source": "当前飞书登录"}
        if operation == "current_user":
            return {"identity": identity, "source": {"name": "当前飞书登录", "read_at": now_text()}}
        if operation in KNOWLEDGE_QUERIES | PERSONAL_KNOWLEDGE_QUERIES | {"knowledge_table_search"}:
            try:
                if operation in PERSONAL_KNOWLEDGE_QUERIES:
                    if company_knowledge:
                        raise HTTPException(503, {"code": "HR_AI_PERSONAL_KNOWLEDGE_UNAVAILABLE"})
                    open_id = (actor.identity_id or "").rsplit(":", 1)[-1]
                    if not re.fullmatch(OPEN_ID_PATTERN, open_id):
                        raise HTTPException(428, "请重新用飞书登录工作台")
                    result = delegated_knowledge.lookup(request, operation=operation, keyword=lookup.keyword or "",
                                                        user_id=open_id, user_name=actor.name)
                    return {**result, "identity": identity}
                source = delegated_knowledge if operation == "knowledge_table_search" else knowledge
                return source.lookup(request, operation=operation, keyword=lookup.keyword or "", url=lookup.url or "")
            except HTTPException as error:
                if delegated_knowledge.uses_cli and error.status_code == 403:
                    raise HTTPException(403, {"code": "HR_AI_KNOWLEDGE_ACCESS_DENIED"}) from error
                raise
            except StorageError as error:
                if delegated_knowledge.uses_cli:
                    raise HTTPException(503, {"code": "HR_AI_KNOWLEDGE_CLI_UNAVAILABLE"}) from error
                raise
        if operation == "feishu_count":
            if not actor.review_employee_imports:
                raise HTTPException(403, "当前账号没有读取飞书人事花名册的权限")
            try:
                result = roster.active_headcount(settings)
            except (StorageError, RosterConflict, ValueError, RuntimeError, OSError):
                with workbench.store.connection() as db:
                    return synced_count(db, roster, settings, fallback_reason="飞书人事实时读取失败或分页不完整")
            return {**result, "statuses": [STATUSES[code] for code in ACTIVE_CODES],
                    "source": {"name": "飞书人事实时花名册", "read_at": now_text(),
                               "scope": roster_scope(settings), "href": "/hr-archive/roster-sync"}}
        if operation == "archived_employee" and not actor.review_employee_imports:
            raise HTTPException(403, "当前账号没有已作废档案的查看权限")
        if operation == "employee_contracts" and not can_read_employee_material(actor, "合同与协议"):
            raise HTTPException(403, "当前账号没有查看合同原件的权限")
        source = {"name": "人事工作台", "read_at": now_text()}
        with workbench.store.connection() as db:
            if operation == "on_roll_count":
                return local_count(db)
            if operation == "synced_count":
                return synced_count(db, roster, settings)
            filtered = any((lookup.number, lookup.name, lookup.feishu_id))
            status, row = identify_employee(db, lookup, roster.source_key) if filtered else ("all", None)
            if operation == "open_tasks":
                tasks = [] if filtered and row is None else [
                    task for task in task_rows(db) if not task.completed_at and (row is None or task.employee_id == row["id"])
                ]
                return {"status": status, "total": len(tasks),
                        "tasks": [{"title": SENSITIVE_TEXT.sub("〔已脱敏〕", task.title)[:100], "due_date": task.due_date}
                                  for task in tasks[:10]],
                        "source": {**source, "href": "/hr-archive/"}, "complete": len(tasks) <= 10}
        if row is None:
            return {"status": status, "employee": None, "source": source}
        profile = json.loads(row["profile"])
        summary = {key: profile.get(key) for key in EMPLOYEE_SUMMARY}
        href = (f"/hr-archive/api/employees/{row['id']}/archive-impact" if operation == "archived_employee"
                else f"/hr-archive/employees/{row['id']}")
        response = {"status": status, "employee": summary, "source": {**source, "href": href, "synced_at": row["synced_at"]}}
        if operation == "employee_contracts":
            response.update(employee_contracts(workbench, roster, row, profile, remote_attachments=remote_attachments))
        return response

    @app.post("/internal/workbench/ai/query")
    def read_query(request: Request, lookup: Lookup):
        actor, revision, settings, _, _ = context(request)
        if request.headers.get("x-hr-ai-access") != revision:
            raise HTTPException(409, "账号权限已变化，请重新开始对话")
        result = read(request, lookup, actor, settings)
        record_history(request)
        return result

    @app.post("/internal/workbench/ai/attendance")
    def read_attendance(request: Request, lookup: AttendanceLookup):
        actor, revision, _, _, _ = context(request)
        if not actor.view_attendance:
            raise HTTPException(403, "当前账号没有查看考勤的权限")
        if request.headers.get("x-hr-ai-access") != revision:
            raise HTTPException(409, "账号权限已变化，请重新开始对话")
        with workbench.store.connection() as db:
            result = lookup_attendance(db, lookup)
        record_history(request)
        return {**result, "source": {"name": "人事工作台考勤表", "read_at": now_text(), "timezone": "Asia/Singapore"}}
