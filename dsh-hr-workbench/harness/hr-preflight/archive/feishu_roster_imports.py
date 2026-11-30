"""Prepare Feishu roster workbooks and reconcile the same local employee records."""

from dataclasses import asdict
import json
import re
from typing import Annotated, Literal

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from employee_imports import MAX_UPLOAD_BYTES, excel_response, require_import
from feishu_roster_template import FIELDS, fill_new_roster
from local_store import EMPLOYEE_COLUMNS, MissingRecord, StaleRecord, employee_number_key, employee_record, now_text, record_audit
from roster_sync import RosterService
from storage import RosterConflict, StorageError


Scope = Literal["employee", "batch"]
Identifier = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
EXPORT_FIELDS = tuple(dict.fromkeys(FIELDS.values()))


class Selection(BaseModel):
    id: Identifier
    revision: int = Field(ge=1)


class CheckRequest(BaseModel):
    reconcile: bool = False


def scope_employees(db, scope: Scope, identifier: str):
    if scope == "employee":
        ids = [identifier]
    else:
        batch = require_import(db, identifier)
        if batch["status"] != "approved":
            raise StaleRecord("审核通过后才能准备飞书导入")
        ids = [item["created_employee_id"] for item in json.loads(batch["plan"]) if item.get("created_employee_id")]
    if not ids:
        raise MissingRecord
    employees = []
    for employee_id in ids:
        record = db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE id=? AND voided_at IS NULL", (employee_id,)).fetchone()
        if record is None:
            raise StaleRecord("部分档案已变更，请重新打开导入记录")
        employees.append(employee_record(record))
    return employees


def employee_values(employee, mobile):
    profile = {**asdict(employee), "mobile": mobile}
    return {field: str(profile[field] or "") for field in EXPORT_FIELDS}


def phone_key(value):
    digits = re.sub(r"[\s()+-]", "", value or "")
    return digits[2:] if len(digits) == 13 and digits.startswith("86") else digits


def comparable(field, value):
    if field == "mobile":
        return phone_key(value)
    if field == "department":
        return value.rsplit("/", 1)[-1].strip()
    if field == "email":
        return value.casefold()
    return value.strip()


def read_candidates(service, settings):
    if settings["scope"] != "all":
        raise HTTPException(409, "请先在飞书同步设置中确认读取应用获权范围内的全部员工")
    try:
        snapshot = service.directory_factory(settings).snapshot(refresh=True)
    except RosterConflict:
        raise
    except (StorageError, OSError, ValueError, RuntimeError) as error:
        raise HTTPException(502, "读取飞书花名册失败，请核对应用权限或网络后重试") from error
    if snapshot.skipped:
        raise StaleRecord("飞书花名册有无法识别的人员，请先在飞书同步中核对异常")
    by_number, by_phone, seen_users = {}, {}, set()
    for entry in snapshot.entries.values():
        key = employee_number_key(entry.profile.number)
        if key in by_number or entry.source_user_id in seen_users or not re.fullmatch(r"ou_[A-Za-z0-9_-]{1,117}", entry.source_user_id):
            raise StaleRecord("飞书花名册中存在重复工号或无效人员标识，请先核对源数据")
        by_number[key] = entry
        seen_users.add(entry.source_user_id)
        phone = phone_key(entry.mobile)
        if phone:
            by_phone.setdefault(phone, []).append(entry)
    return by_number, by_phone


def plan_rows(db, employees, source_key, candidates=None):
    source_number, source_phone = candidates if candidates is not None else ({}, {})
    local_phones = {}
    for employee in employees:
        if phone := phone_key(employee.details.get("mobile")):
            local_phones[phone] = local_phones.get(phone, 0) + 1
    for employee in employees:
        identifier = employee.id
        link = db.execute("SELECT source_key FROM roster_links WHERE employee_id=?", (identifier,)).fetchone()
        exported = db.execute("SELECT 1 FROM feishu_roster_exports WHERE employee_id=? AND source_key=? AND employee_revision=?",
                              (identifier, source_key, employee.revision)).fetchone()
        row = {"id": identifier, "revision": employee.revision, "name": employee.name, "number": employee.number,
               "status": "awaiting_check" if exported else "unchecked", "reason": "", "differences": []}
        match = None
        if link:
            row.update(status="linked" if link["source_key"] == source_key else "issue",
                       reason="" if link["source_key"] == source_key else "other_source")
        elif candidates is not None:
            found = source_number.get(employee_number_key(employee.number))
            phone = phone_key(employee.details.get("mobile"))
            phone_matches = source_phone.get(phone, [])
            occupied = found and db.execute("SELECT 1 FROM roster_links WHERE source_key=? AND source_user_id=?",
                                            (source_key, found.source_user_id)).fetchone()
            if occupied or found and found.profile.name != employee.name:
                row.update(status="issue", reason="identity")
            elif any(other != found for other in phone_matches) or local_phones.get(phone, 0) > 1:
                row.update(status="issue", reason="phone")
            elif found:
                local = employee_values(employee, employee.details.get("mobile"))
                remote = employee_values(found.profile, found.mobile)
                changes = [field for field in EXPORT_FIELDS if field not in {"name", "number"} and local[field]
                           and comparable(field, local[field]) != comparable(field, remote[field])]
                if changes:
                    row.update(status="issue", reason="differences", differences=changes)
                else:
                    row.update(status="match")
                    match = found.source_user_id
            else:
                row.update(status="awaiting_check" if exported else "new")
        yield employee, row, match


def register_feishu_roster_imports(app: FastAPI, service: RosterService) -> None:
    """Allow reviewers to prepare explicit downloads and associate verified records."""
    store = service.store

    def reviewer(request):
        actor = service.workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "当前人事账号没有飞书人事导入权限")
        if service.source != "feishu":
            raise HTTPException(409, "请先配置工作台的飞书人事连接")
        return actor

    def context(scope, identifier):
        with store.connection() as db:
            settings = service.settings(db)
            scope_employees(db, scope, identifier)
        return settings

    def current_plan(db, scope, identifier, settings, candidates):
        if service.settings(db)["revision"] != settings["revision"]:
            raise StaleRecord("飞书同步设置已更新，请重新核对")
        return plan_rows(db, scope_employees(db, scope, identifier), service.source_key, candidates)

    @app.get("/api/feishu-roster-import/{scope}/{identifier}")
    def read(request: Request, scope: Scope, identifier: Identifier):
        reviewer(request)
        with store.connection() as db:
            return {"rows": [row for _, row, _ in plan_rows(db, scope_employees(db, scope, identifier), service.source_key)]}

    @app.post("/api/feishu-roster-import/{scope}/{identifier}/check")
    def check(request: Request, scope: Scope, identifier: Identifier, form: CheckRequest):
        actor = reviewer(request)
        settings = context(scope, identifier)
        candidates = read_candidates(service, settings)
        with store.connection(write=form.reconcile) as db:
            rows = []
            for employee, row, match in current_plan(db, scope, identifier, settings, candidates):
                if form.reconcile and match:
                    db.execute("INSERT INTO roster_links VALUES (?,?,?,?)", (employee.id, service.source_key, match, now_text()))
                    record_audit(db, actor, "employee.feishu_link", employee.id, "关联飞书人事档案", {"number": employee.number})
                    row["status"] = "linked"
                rows.append(row)
        return {"rows": rows}

    @app.post("/api/feishu-roster-import/{scope}/{identifier}/file")
    def download(request: Request, scope: Scope, identifier: Identifier, file: Annotated[UploadFile, File()],
                 selection: Annotated[str, Form(max_length=500_000)]):
        actor = reviewer(request)
        if not actor.export_sensitive:
            raise HTTPException(403, "请由具有敏感字段导出权限的人事生成飞书导入文件")
        if not (file.filename or "").lower().endswith(".xlsx"):
            raise HTTPException(422, "请选择飞书下载的 .xlsx 模板")
        contents = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(contents) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Excel 文件最大支持 10 MB")
        try:
            selected = TypeAdapter(Annotated[list[Selection], Field(min_length=1, max_length=5000)]).validate_json(selection)
        except ValidationError as error:
            raise HTTPException(422, "请选择要导入飞书的员工") from error
        revisions = {item.id: item.revision for item in selected}
        if len(revisions) != len(selected):
            raise HTTPException(422, "同一员工只能选择一次")
        settings = context(scope, identifier)
        candidates = read_candidates(service, settings)
        with store.connection(write=True) as db:
            approved = []
            for employee, row, _ in current_plan(db, scope, identifier, settings, candidates):
                if employee.id not in revisions:
                    continue
                if row["status"] not in {"new", "awaiting_check"} or employee.revision != revisions[employee.id]:
                    raise StaleRecord(f"工号 {employee.number} 的档案或飞书匹配结果有变，请重新核对后生成文件")
                approved.append(employee)
            if len(approved) != len(revisions):
                raise StaleRecord("所选档案已变更，请重新核对")
            workbook = fill_new_roster(contents, [employee_values(employee, employee.details.get("mobile")) for employee in approved])
            exported_at = now_text()
            db.executemany("""INSERT INTO feishu_roster_exports VALUES (?,?,?,?)
                              ON CONFLICT(employee_id, source_key) DO UPDATE SET
                              employee_revision=excluded.employee_revision, exported_at=excluded.exported_at""",
                           [(employee.id, service.source_key, employee.revision, exported_at) for employee in approved])
            record_audit(db, actor, "employee.feishu_export", identifier, "生成飞书新增人员导入文件", {"rows": len(approved)})
        return excel_response(workbook, "飞书-批量添加人员.xlsx")
