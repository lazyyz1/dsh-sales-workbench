"""Stage and correct employee Excel rows before committing approved changes."""

from collections.abc import Callable
from dataclasses import asdict
from decimal import InvalidOperation
import json
from pathlib import PurePath
import sqlite3
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import uuid4

from fastapi import FastAPI, File, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field, ValidationError

from employee_privacy import SENSITIVE_FIELDS
from employees import NewEmployee, roster_fields
from local_store import Actor, EMPLOYEE_COLUMNS, LocalStore, MissingRecord, StaleRecord, employee_number_key, employee_record, employee_rows, insert_employee, now_text, record_audit, update_employee
from roster_excel import COLUMNS, CORE_KEYS, DATE_BASE, LABELS, MIME, TEMPLATE, InvalidRosterWorkbook, RosterRow, read_roster, roster_value, write_roster
from storage import Employee, FEISHU_DETAIL_FIELDS, RosterEntry
from workbench import LocalWorkbench


IMPORT_COLUMNS = "id, filename, status, submitted_by, submitted_at, reviewed_by, reviewed_at, review_note, counts"
PAGE_SIZE = 20
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
RESTRICTED_LABELS = {LABELS[key] for key in SENSITIVE_FIELDS}
COLUMN_KEYS = {label: key for label, key in COLUMNS}


class ReviewDecision(BaseModel):
    decision: Literal["approved", "rejected"]
    note: str = Field(default="", max_length=160)
    revision: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    skip_invalid: bool = False


class ImportRowEdit(BaseModel):
    revision: str = Field(pattern=r"^[a-f0-9]{32}$")
    field: str = Field(max_length=64)
    value: str = Field(max_length=1000)


class DeleteImports(BaseModel):
    ids: list[Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]] = Field(min_length=1, max_length=400)


class SensitiveExport(BaseModel):
    confirmed: Literal[True]
    purpose: str = Field(default="", max_length=160)


def plan_import_row(row: RosterRow, current: Employee | None, duplicate_line: int | None, linked: bool) -> dict:
    """Record normalized changes or keep an invalid row's input for revision in place."""
    issues = dict(row.issues)
    number = str(row.values.get("number", "")).strip()
    if duplicate_line is not None:
        issues["number"] = f"与第 {duplicate_line} 行工号重复，请核对正确工号"
    before = {**asdict(current), **current.details} if current else {}
    if linked and current is not None:
        for key in row.values.keys() & ((CORE_KEYS | FEISHU_DETAIL_FIELDS) - {"number"}):
            if row.values[key] != before.get(key, ""):
                issues[key] = "此字段由飞书维护，请留空以保留档案原值"
    core = {name: getattr(current, name) for name in CORE_KEYS} if current else {}
    core.update({name: value for name, value in row.values.items() if name in CORE_KEYS})
    core["number"] = current.number if current else number
    extra = {name: value for name, value in row.values.items() if name not in CORE_KEYS}
    identity = {"line": row.line, "number": core["number"], "name": core.get("name", ""),
                "employee_id": current.id if current else None, "revision": current.revision if current else None}
    try:
        form = NewEmployee.model_validate({**core, "details": extra})
    except ValidationError as error:
        for item in error.errors(include_url=False, include_input=False):
            key = item["loc"][-1]
            reason = "内容无效，请核对该列的格式或下拉选项"
            if key == "number" and not number:
                reason = "请输入工号"
            if key == "name" and item["type"] == "missing":
                reason = "新员工需要填写姓名"
            issues.setdefault(key, reason)
    else:
        core = roster_fields(form, exclude_unset=False)
        details = form.details.model_dump(mode="json", exclude_unset=True, exclude_none=True) if form.details else {}
        values = {**core, **details}
        changed = {name for name in row.values if values.get(name) != before.get(name, "")}
        if current:
            changed.discard("number")
        if not issues:
            changes = [{"label": label, "before": before.get(key, ""), "after": values[key]}
                       for label, key in COLUMNS if key in changed]
            if current:
                core = {name: core[name] for name in changed if name in CORE_KEYS}
                details = {name: value for name, value in details.items() if name in changed}
            return {**identity, "number": form.number, "name": form.name,
                    "action": ("update" if changed else "unchanged") if current else "create",
                    "fields": core, "details": details, "changes": changes}
    return {**identity, "action": "invalid", "changes": [], "values": row.values, "cell_issues": row.issues,
            "invalid_values": row.invalid_values, "issues": issues}


def plan_import(rows: list[RosterRow], employees: list[Employee], *, collect_issues: bool = False,
                linked_ids: frozenset[str] = frozenset()) -> list[dict]:
    """Match unique work numbers and optionally retain rows that need correction."""
    existing = {employee_number_key(employee.number): employee for employee in employees}
    lines_by_number: dict[str, list[int]] = {}
    for row in rows:
        if number := str(row.values.get("number", "")).strip():
            lines_by_number.setdefault(employee_number_key(number), []).append(row.line)
    plan = []
    issues = []
    for row in rows:
        number = str(row.values.get("number", "")).strip()
        key = employee_number_key(number)
        current = existing.get(key)
        duplicate = next((line for line in lines_by_number.get(key, ()) if line != row.line), None)
        item = plan_import_row(row, current, duplicate, current is not None and current.id in linked_ids)
        if item["action"] == "invalid" and not collect_issues:
            issues.extend(f"第 {row.line} 行 · {LABELS[field]}：{reason}" for field, reason in item["issues"].items())
        plan.append(item)
    if issues:
        extra = f"\n另有 {len(issues) - 10} 处需修正" if len(issues) > 10 else ""
        raise InvalidRosterWorkbook("\n".join(issues[:10]) + extra)
    return plan


def import_summary(row: sqlite3.Row) -> dict:
    result = {column: row[column] for column in IMPORT_COLUMNS.split(", ")}
    result["counts"] = json.loads(result["counts"])
    return result


def require_import(db: sqlite3.Connection, batch_id: str) -> sqlite3.Row:
    row = db.execute(f"SELECT {IMPORT_COLUMNS}, hr_decrypt(plan) AS plan FROM employee_imports WHERE id = ? AND deleted_at IS NULL", (batch_id,)).fetchone()
    if row is None:
        raise MissingRecord
    return row


def plan_revision(plan: list[dict], batch_id: str) -> str:
    return plan[0].get("review_revision", batch_id) if plan else batch_id


def plan_counts(plan: list[dict]) -> dict[str, int]:
    counts = {action: sum(row["action"] == action for row in plan) for action in ("create", "update", "unchanged", "invalid")}
    if not counts["invalid"]:
        del counts["invalid"]
    return counts


def require_local_changes(db: sqlite3.Connection, item: dict) -> None:
    if (item['employee_id'] and (item['fields'] or FEISHU_DETAIL_FIELDS.intersection(item['details']))
            and db.execute('SELECT 1 FROM roster_links WHERE employee_id=?', (item['employee_id'],)).fetchone()):
        raise InvalidRosterWorkbook(f"第 {item['line']} 行的员工基本信息由飞书维护，请保留原值，仅导入本地补充字段")


def save_import(db: sqlite3.Connection, filename: str, plan: list[dict], actor: Actor) -> dict:
    batch_id = uuid4().hex
    counts = plan_counts(plan)
    db.execute("INSERT INTO employee_imports(id, filename, status, submitted_by, submitted_at, counts, plan) VALUES (?, ?, 'pending', ?, ?, ?, hr_encrypt(?))",
               (batch_id, filename, actor.name, now_text(), json.dumps(counts), json.dumps(plan, ensure_ascii=False)))
    record_audit(db, actor, "employee_import.submit", batch_id, filename, counts)
    return import_summary(require_import(db, batch_id))


def submit_import(store: LocalStore, filename: str, plan: list[dict], actor: Actor) -> dict:
    """Save a previously validated plan after checking its field ownership."""
    with store.connection(write=True) as db:
        for item in plan:
            require_local_changes(db, item)
        return save_import(db, filename, plan, actor)


def stage_workbook(store: LocalStore, filename: str, contents: bytes, actor: Actor) -> dict:
    """Parse the workbook and stage its valid changes and recoverable row issues together."""
    rows = read_roster(contents, collect_issues=True)
    with store.connection(write=True) as db:
        linked = frozenset(row["employee_id"] for row in db.execute("SELECT employee_id FROM roster_links"))
        return save_import(db, filename, plan_import(rows, employee_rows(db), collect_issues=True, linked_ids=linked), actor)


def employee_match(db: sqlite3.Connection, number: str) -> tuple[Employee | None, bool]:
    record = db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE number = ? COLLATE NOCASE", (number,)).fetchone()
    if record is None:
        return None, False
    employee = employee_record(record)
    linked = db.execute("SELECT 1 FROM roster_links WHERE employee_id = ?", (employee.id,)).fetchone() is not None
    return employee, linked


def match_is_current(entry: dict, employee: Employee | None) -> bool:
    return (entry["employee_id"], entry["revision"]) == ((employee.id, employee.revision) if employee else (None, None))


def edit_import_row(store: LocalStore, batch_id: str, line: int, edit: ImportRowEdit, actor: Actor) -> None:
    """Save a corrected value to a pending review without updating the roster."""
    if edit.field not in LABELS:
        raise InvalidRosterWorkbook("请选择可修改的导入字段")
    if edit.field in SENSITIVE_FIELDS and not actor.view_sensitive:
        raise HTTPException(403, "当前人事账号没有查看或修改该受限字段的权限")
    with store.connection(write=True) as db:
        batch = require_import(db, batch_id)
        plan = json.loads(batch["plan"])
        if batch["status"] != "pending" or plan_revision(plan, batch_id) != edit.revision:
            raise StaleRecord("审核单已更新，请重新打开后核对")
        position = next((position for position, entry in enumerate(plan) if entry["line"] == line), None)
        if position is None:
            raise MissingRecord
        entry = plan[position]
        invalid = entry["action"] == "invalid"
        if edit.field == "number" and "number" not in entry.get("issues", {}):
            raise InvalidRosterWorkbook("已核对的工号用于档案匹配，请通过员工档案管理工号")
        values = dict(entry["values"]) if invalid else {
            key: value for key, value in {**entry["fields"], **entry["details"], "number": entry["number"]}.items()
            if key in LABELS and value not in (None, "")
        }
        value = edit.value.strip()
        if value:
            if any((ord(char) < 32 and char not in "\t\n\r") or char in "\ufffe\uffff" for char in value):
                raise InvalidRosterWorkbook(f"第 {line} 行 · {LABELS[edit.field]}：请移除文本中的控制字符")
            try:
                values[edit.field] = roster_value(edit.field, value, "inlineStr", DATE_BASE)
            except (ValueError, InvalidOperation, OverflowError) as error:
                raise InvalidRosterWorkbook(f"第 {line} 行 · {LABELS[edit.field]}：{error}") from error
        else:
            values.pop(edit.field, None)
        number = str(values.get("number", ""))
        employee, linked = employee_match(db, number)
        key = employee_number_key(number)
        previous_key = employee_number_key(entry["number"])
        match_changed = edit.field == "number" and key != previous_key
        if not match_changed and not match_is_current(entry, employee):
            raise StaleRecord(f"第 {line} 行的员工档案已变更，请重新上传生成审核单")
        duplicate = next((item["line"] for item in plan if item["line"] != line and number
                          and employee_number_key(item["number"]) == key), None)
        cell_issues = dict(entry.get("cell_issues", {}))
        cell_issues.pop(edit.field, None)
        invalid_values = dict(entry.get("invalid_values", {}))
        invalid_values.pop(edit.field, None)
        changed = plan_import_row(RosterRow(line, values, cell_issues, invalid_values), employee, duplicate, linked)
        if changed["action"] == "invalid" and (not invalid or edit.field in changed["issues"]):
            issues = changed["issues"]
            reason = issues.get(edit.field) or next(iter(issues.values()))
            raise InvalidRosterWorkbook(f"第 {line} 行 · {LABELS[edit.field]}：{reason}")
        plan[position] = changed
        if match_changed and previous_key:
            related = [(index, item) for index, item in enumerate(plan)
                       if item["action"] == "invalid" and employee_number_key(item["number"]) == previous_key]
            if related:
                previous, previous_linked = employee_match(db, entry["number"])
                for index, item in related:
                    if match_is_current(item, previous):
                        duplicate_line = next((other["line"] for _, other in related if other["line"] != item["line"]), None)
                        source = RosterRow(item["line"], item["values"], item["cell_issues"], item["invalid_values"])
                        plan[index] = plan_import_row(source, previous, duplicate_line, previous_linked)
        plan[0]["review_revision"] = uuid4().hex
        db.execute("UPDATE employee_imports SET counts = ?, plan = hr_encrypt(?) WHERE id = ?",
                   (json.dumps(plan_counts(plan)), json.dumps(plan, ensure_ascii=False), batch_id))
        record_audit(db, actor, "employee_import.edit", batch_id, batch["filename"], {"line": line, "field": edit.field})


def review_import(store: LocalStore, batch_id: str, form: ReviewDecision, actor: Actor, *,
                  sync_reminders: Callable[[sqlite3.Connection], None] | None = None) -> dict:
    with store.connection(write=True) as db:
        row = require_import(db, batch_id)
        if row["status"] == form.decision:
            return import_summary(row)
        if row["status"] != "pending":
            raise StaleRecord("审核单已处理，请刷新后查看")
        plan = json.loads(row["plan"])
        revision = plan_revision(plan, batch_id)
        if form.revision != revision and (form.revision is not None or revision != batch_id):
            raise StaleRecord("审核数据已修改，请重新核对后再提交审核")
        if form.decision == "approved":
            counts = json.loads(row["counts"])
            if counts.get("invalid") and (not form.skip_invalid or form.revision != revision):
                raise InvalidRosterWorkbook("请先修正错误行，或确认跳过错误行后再审核通过")
            if counts.get("invalid") and counts["invalid"] == len(plan):
                raise InvalidRosterWorkbook("没有通过校验的行，请先修正后再审核通过")
            for entry in plan:
                try:
                    if entry["action"] == "create":
                        employee = insert_employee(db, RosterEntry(**entry["fields"]), actor, entry["details"])
                        entry["created_employee_id"] = employee.id
                    elif entry["action"] == "update":
                        update_employee(db, entry["employee_id"], entry["revision"], fields=entry["fields"], details=entry["details"], actor=actor)
                except (MissingRecord, StaleRecord) as error:
                    raise StaleRecord(f"第 {entry['line']} 行（工号 {entry['number']}）的档案已变更，请重新上传生成审核单") from error
            if sync_reminders is not None:
                sync_reminders(db)
            db.execute("UPDATE employee_imports SET plan = hr_encrypt(?) WHERE id = ?",
                       (json.dumps(plan, ensure_ascii=False), batch_id))
        note = form.note.strip()
        db.execute("UPDATE employee_imports SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?",
                   (form.decision, actor.name, now_text(), note, batch_id))
        details = {**json.loads(row["counts"]), **({"reason": note} if note else {})}
        record_audit(db, actor, f"employee_import.{form.decision}", batch_id, row["filename"], details)
        return import_summary(require_import(db, batch_id))


def sample_rows() -> list[dict]:
    """Provide a complete, conspicuously synthetic row for each import action."""
    sample = {
        "name": "模拟员工甲", "english_name": "Demo Employee", "alias": "模拟别名", "gender": "保密", "mobile": "00000000001",
        "personal_email": "roster-demo@example.com", "birth_date": "2000-01-02", "nationality": "中国", "ethnicity": "汉族",
        "hukou_type": "城镇户口", "hukou_place": "模拟区", "native_place": "广东", "home_address": "模拟地址 1 号", "political_status": "群众",
        "marital_status": "未婚", "first_work_date": "2020-07-01", "social_account": "MOCK-SOCIAL-001", "fund_account": "MOCK-FUND-001",
        "number": "TEST-001", "email": "employee-demo@example.com", "job": "模拟档案专员", "job_level": "模拟 P1", "job_family": "行政",
        "department": "模拟公司/综合服务部", "manager": "模拟上级", "dotted_manager": "模拟协作负责人", "employment_type": "正式",
        "extension": "0012", "work_country": "中国", "work_location": "模拟办公点", "workplace_seat": "模拟 A-12",
        "hire_date": "2024-03-18", "probation_months": 0, "conversion_date": "2024-03-18", "conversion_status": "无需转正",
        "company": "模拟公司", "source_user_id": "MOCK-USER-001", "remarks": "仅用于审核验收的虚构数据", "bank_name": "模拟银行",
        "bank_holder": "模拟员工甲", "bank_number": "0000000000000000001", "identity_type": "身份证", "identity_number": "MOCK-ID-001",
        "identity_end": "2035-12-31", "education_level": "本科", "school": "模拟大学", "education_start": "2016-09-01",
        "education_end": "2020-06-30", "major": "行政管理", "degree": "学士", "previous_company": "模拟前公司", "previous_department": "支持部",
        "previous_job": "助理", "previous_start": "2020-07-01", "previous_end": "2024-03-01", "previous_description": "模拟交接和文档管理",
        "emergency_name": "模拟联系人", "emergency_relation": "朋友", "emergency_phone": "00000000002", "contract_company": "模拟公司",
        "contract_type": "固定期限劳动合同", "contract_start": "2024-03-18", "contract_end": "2030-03-17", "contract_sign_count": 1,
    }
    return [sample, {**sample, "number": "MOCK-XLSX-001", "name": "模拟新员工乙", "bank_holder": "模拟新员工乙",
                     "source_user_id": "MOCK-USER-002", "identity_number": "MOCK-ID-002"}]


def excel_response(contents: bytes, name: str) -> Response:
    return Response(contents, media_type=MIME, headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}"})


def register_employee_imports(app: FastAPI, workbench: LocalWorkbench, *, feishu_available: bool = False) -> None:
    """Register local imports, reviews and exact-template exports."""
    store = workbench.store

    def export_archive(actor: Actor, include_sensitive: bool, purpose: str = "") -> Response:
        rows = [{**asdict(employee), **employee.details} for employee in store.employees()]
        if not include_sensitive:
            rows = [{key: value for key, value in row.items() if key not in SENSITIVE_FIELDS} for row in rows]
        contents = write_roster(rows)
        classification = "含敏感字段" if include_sensitive else "已隐藏敏感字段"
        with store.connection(write=True) as db:
            record_audit(db, actor, "employee.export_sensitive" if include_sensitive else "employee.export",
                         "employee-roster", "员工档案导出", {"classification": classification, "rows": len(rows),
                                                            **({"purpose": purpose} if purpose else {})})
        return excel_response(contents, "员工档案导出.xlsx" if not include_sensitive or workbench.feishu_login is None else "员工档案导出-含敏感字段.xlsx")

    @app.get("/api/employees/excel/template")
    def template(request: Request):
        workbench.require_actor(request)
        return excel_response(TEMPLATE.read_bytes(), "批量修改员工信息.xlsx")

    @app.get("/api/employees/excel/sample")
    def sample(request: Request):
        workbench.require_actor(request)
        return excel_response(write_roster(sample_rows()), "员工档案全字段模拟样表.xlsx")

    @app.get("/api/employees/excel/export")
    def export_employees(request: Request):
        actor = workbench.require_actor(request)
        return export_archive(actor, include_sensitive=workbench.feishu_login is None)

    @app.post("/api/employees/excel/export-sensitive")
    def export_sensitive(request: Request, form: SensitiveExport):
        actor = workbench.require_actor(request)
        if not actor.export_sensitive:
            raise HTTPException(403, "当前人事账号没有敏感字段导出权限")
        return export_archive(actor, include_sensitive=True, purpose=form.purpose.strip())

    @app.get("/api/employees/imports")
    def imports(request: Request):
        workbench.require_actor(request)
        with store.connection() as db:
            return {"feishu_available": feishu_available, "items": [import_summary(row) for row in db.execute(
                f"SELECT {IMPORT_COLUMNS} FROM employee_imports WHERE deleted_at IS NULL ORDER BY submitted_at DESC, id DESC")]}

    @app.post("/api/employees/imports/delete")
    def delete_imports(request: Request, form: DeleteImports):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "当前人事账号没有删除导入记录的权限")
        with store.connection(write=True) as db:
            deleted = 0
            for batch_id in dict.fromkeys(form.ids):
                row = db.execute("SELECT filename FROM employee_imports WHERE id=? AND deleted_at IS NULL", (batch_id,)).fetchone()
                if row is None:
                    continue
                db.execute("UPDATE employee_imports SET deleted_at=? WHERE id=?", (now_text(), batch_id))
                record_audit(db, actor, "employee_import.delete", batch_id, row["filename"], {})
                deleted += 1
        return {"deleted": deleted}

    @app.post("/api/employees/imports", status_code=201)
    def upload_excel(request: Request, file: Annotated[UploadFile, File()]):
        actor = workbench.require_actor(request)
        filename = PurePath((file.filename or "").replace("\\", "/")).name.strip()
        if not filename.lower().endswith(".xlsx") or len(filename) > 150:
            raise HTTPException(422, "请选择有效的 .xlsx 文件")
        contents = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(contents) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Excel 文件最大支持 10 MB")
        return stage_workbook(store, filename, contents, actor)

    @app.get("/api/employees/imports/{batch_id}")
    def import_details(request: Request, batch_id: str, page: Annotated[int, Query(ge=1)] = 1):
        actor = workbench.require_actor(request)
        with store.connection() as db:
            row = require_import(db, batch_id)
            plan = json.loads(row["plan"])
            start = (page - 1) * PAGE_SIZE
            rows = []
            ordered = sorted(plan, key=lambda item: item["action"] != "invalid")
            for item in ordered[start:start + PAGE_SIZE]:
                changes = item["changes"] if actor.view_sensitive else [change for change in item["changes"] if change["label"] not in RESTRICTED_LABELS]
                issues = item.get("issues", {})
                visible_issues = [{"field": key, "label": label, "reason": issues[key],
                                   "value": str(item.get("invalid_values", {}).get(key, item["values"].get(key, "")))[:1000]}
                                  for label, key in COLUMNS if key in issues and (actor.view_sensitive or key not in SENSITIVE_FIELDS)]
                rows.append({**{key: item[key] for key in ("line", "number", "name", "action")},
                             "changes": [{**change, "field": COLUMN_KEYS[change["label"]]} for change in changes],
                             "issues": visible_issues,
                             "restricted_changes": len(item["changes"]) - len(changes) + len(issues) - len(visible_issues)})
            editable = [{"key": key, "label": label} for label, key in COLUMNS if key != "number"
                        and (actor.view_sensitive or key not in SENSITIVE_FIELDS)] if actor.review_employee_imports and row["status"] == "pending" else []
            return {**import_summary(row), "total": len(plan), "page_size": PAGE_SIZE,
                    "rows": rows, "revision": plan_revision(plan, batch_id), "editable_fields": editable,
                    "feishu_count": sum(bool(item.get("created_employee_id")) for item in plan)}

    @app.post("/api/employees/imports/{batch_id}/rows/{line}/edit")
    def edit_row(request: Request, batch_id: str, line: int, edit: ImportRowEdit):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "当前人事账号没有员工导入审核权限")
        edit_import_row(store, batch_id, line, edit, actor)
        return {"saved": True}

    @app.post("/api/employees/imports/{batch_id}/review")
    def review(request: Request, batch_id: str, form: ReviewDecision):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "当前人事账号没有员工导入审核权限")
        return review_import(store, batch_id, form, actor, sync_reminders=workbench.sync_reminders)
