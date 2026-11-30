"""Execute bounded HR assistant plans after a signed review."""
from datetime import datetime
import re
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field, StringConstraints, ValidationError

from employee_imports import excel_response
from employees import EmployeeDetails, NewEmployee, roster_fields
from local_store import employee_number_key, insert_employee, record_audit, update_employee
from operation_confirmation import Confirmation
from roster_excel import write_roster
from storage import ON_ROLL_STATUSES, RosterEntry
from workbench import LOCAL_TIME, LocalWorkbench


ROOT = "/api/workbench/assistant"
TEXT_FIELDS = {"备注": "remarks", "公司": "company", "职级": "job_level"}
FEISHU_FIELDS = {"部门": "department", "岗位": "job"}
PROTECTED = {"身份证", "证件", "银行卡", "手机号", "手机号码"}
Question = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=280)]


class Ask(BaseModel):
    text: Question


class ApplyPlan(BaseModel):
    plan: dict
    expires: int
    signature: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class SimulateResult(BaseModel):
    step: Literal["upload", "compare"]
    observed: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""


def resolve_person(people, needle: str):
    number = employee_number_key(needle)
    matches = [person for person in people if employee_number_key(person.number) == number or person.name == needle]
    if len(matches) != 1:
        raise HTTPException(422, "请使用唯一工号定位员工")
    return matches[0]


def register_assistant(app: FastAPI, workbench: LocalWorkbench, simulated: bool) -> None:
    """Keep fixture planning and EHR simulation out of company sessions."""
    if not simulated:
        return
    confirmation = Confirmation()

    def today() -> str:
        return datetime.now(LOCAL_TIME).date().isoformat()

    @app.post(ROOT + "/ask")
    def ask(request: Request, question: Ask):
        actor = workbench.require_actor(request)
        asked = question.text.rstrip("？?")
        query = re.fullmatch(r"(?:查档案|查工号)\s+(.+)", asked)
        edit = re.fullmatch(r"修改\s+(\S+)\s+(备注|公司|职级|部门|岗位)\s*[=＝]\s*(.{1,120})", asked)
        addition = re.fullmatch(r"新增档案\s+(\S+)\s+(\S+)", asked)
        void = re.fullmatch(r"作废资料\s+([0-9a-f]{32})\s+(.{1,100})", asked)
        date_filter = {"查待办": "open", "今日待办": "today", "逾期待办": "overdue"}.get(asked)
        if any(word in asked for word in PROTECTED) and not (edit or addition or void):
            result = {"kind": "answer", "message": "受限字段请在员工档案按权限查看。", "items": []}
        elif query:
            person = resolve_person(workbench.store.employees(), query[1].strip())
            result = {"kind": "answer", "message": "已定位员工档案", "items": [{
                "id": person.id, "title": f"{person.name} · {person.number}",
                "summary": " · ".join(filter(None, (person.department, person.job, person.status))),
            }]}
        elif asked == "在册人数":
            count = sum(person.status in ON_ROLL_STATUSES for person in workbench.store.employees())
            result = {"kind": "answer", "message": f"在册员工 {count} 人", "items": []}
        elif date_filter:
            date = today()
            with workbench.store.connection(write=True) as db:
                workbench.sync_reminders(db)
                rows = db.execute("""SELECT title, employee_id, due_date FROM tasks
                                     WHERE completed_at IS NULL AND deleted_at IS NULL
                                     AND (? = 'open' OR (? = 'today' AND due_date = ?) OR (? = 'overdue' AND due_date < ?))
                                     ORDER BY due_date, id LIMIT 20""", (date_filter, date_filter, date, date_filter, date)).fetchall()
            result = {"kind": "answer", "message": "待办事项（最多 20 条）", "items": [
                {"id": row["employee_id"], "title": row["title"], "summary": row["due_date"]} for row in rows
            ]}
        elif edit:
            person = resolve_person(workbench.store.employees(), edit[1])
            label, new_value = edit[2], edit[3].strip()
            if not new_value:
                raise HTTPException(422, "请填写新值")
            field = TEXT_FIELDS.get(label) or FEISHU_FIELDS[label]
            action = "details" if label in TEXT_FIELDS else "ehr"
            before = person.details.get(field, "") if action == "details" else getattr(person, field)
            plan = {"action": action, "employee_id": person.id, "revision": person.revision, "field": field,
                    "value": new_value, "operation_id": uuid4().hex}
            result = draft(actor, plan, person.name, label, before, new_value)
        elif addition:
            try:
                form = NewEmployee(name=addition[1], number=addition[2])
            except ValidationError as error:
                raise HTTPException(422, "请输入有效的姓名和工号") from error
            plan = {"action": "create", "name": form.name, "number": form.number}
            result = draft(actor, plan, form.name, "新增本地档案", "", form.number)
        elif void:
            with workbench.store.connection() as db:
                row = db.execute("""SELECT title, employee_id, revision FROM documents
                                    WHERE id = ? AND voided_at IS NULL""", (void[1],)).fetchone()
            if row is None or (row["employee_id"] is None and not actor.maintain_templates):
                raise HTTPException(404, "未找到可维护的资料")
            plan = {"action": "void", "document_id": void[1], "revision": row["revision"], "reason": void[2].strip()}
            result = draft(actor, plan, row["title"], "资料状态", "归档", "作废")
        else:
            result = {"kind": "answer", "message": "可查工号、在册人数、今日待办，或提交员工字段变更。删除员工请到飞书人事处理。", "items": []}
        with workbench.store.connection(write=True) as db:
            record_audit(db, actor, "assistant.query", "assistant", "使用人事助手", {"kind": result["kind"]})
        return result

    def draft(actor, plan, title, label, before, after):
        return {"kind": "review", "plan": plan, "title": title, "label": label, "before": before, "after": after,
                **confirmation.issue(actor, "assistant-plan", plan)}

    @app.post(ROOT + "/confirm")
    def apply(request: Request, reviewed: ApplyPlan):
        actor = workbench.require_actor(request)
        plan = reviewed.plan
        confirmation.verify(actor, "assistant-plan", plan, reviewed.expires, reviewed.signature)
        if plan["action"] == "void":
            workbench.store.void_file(plan["document_id"], plan["revision"], actor, plan["reason"])
            return {"status": "applied"}
        with workbench.store.connection(write=True) as db:
            if plan["action"] == "create":
                form = NewEmployee(name=plan["name"], number=plan["number"])
                saved = insert_employee(db, RosterEntry(**roster_fields(form, exclude_unset=False)), actor)
                workbench.sync_reminders(db)
                return {"status": "applied", "employee_id": saved.id}
            if plan["action"] == "details":
                details = EmployeeDetails.model_validate({plan["field"]: plan["value"]}).model_dump(exclude_unset=True)
                saved = update_employee(db, plan["employee_id"], plan["revision"], fields={}, details=details, actor=actor)
                workbench.sync_reminders(db)
                return {"status": "applied", "employee_id": saved.id}
            if db.execute("SELECT 1 FROM hr_outbound_changes WHERE id = ?", (plan["operation_id"],)).fetchone():
                return {"status": "pending", "file_id": plan["operation_id"]}
            employee = db.execute("SELECT revision FROM employees WHERE id = ?", (plan["employee_id"],)).fetchone()
            if not employee or employee["revision"] != plan["revision"]:
                raise HTTPException(409, "员工档案已有更新，请重新生成变更预览")
            db.execute("INSERT INTO hr_outbound_changes VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')",
                       (plan["operation_id"], plan["employee_id"], plan["revision"], plan["field"], plan["value"], actor.id, today()))
            record_audit(db, actor, "assistant.ehr_draft", plan["operation_id"], "生成飞书人事变更文件", {"field": plan["field"]})
            return {"status": "pending", "file_id": plan["operation_id"]}

    def find_change(db, identifier, actor):
        row = db.execute("""SELECT c.*, e.number, json_extract(e.profile, '$.name') AS name
                            FROM hr_outbound_changes c JOIN employees e ON e.id=c.employee_id
                            WHERE c.id=? AND (c.actor_id=? OR ?)""",
                         (identifier, actor.id, actor.review_employee_imports)).fetchone()
        if row is None:
            raise HTTPException(404, "未找到可访问的模拟导入记录")
        return row

    @app.get(ROOT + "/outbound")
    def outbound(request: Request):
        actor = workbench.require_actor(request)
        with workbench.store.connection() as db:
            rows = db.execute("""SELECT c.id, c.field, c.desired, c.status, c.created_on, e.number, c.actor_id
                                 FROM hr_outbound_changes c JOIN employees e ON e.id=c.employee_id
                                 WHERE c.actor_id=? OR ? ORDER BY c.created_on DESC, c.rowid DESC LIMIT 100""",
                              (actor.id, actor.review_employee_imports)).fetchall()
            return {"items": list(map(dict, rows))}

    @app.get(ROOT + "/outbound/{identifier}/file")
    def download(request: Request, identifier: str):
        actor = workbench.require_actor(request)
        with workbench.store.connection() as db:
            row = find_change(db, identifier, actor)
            return excel_response(write_roster([{"number": row["number"], "name": row["name"],
                                                 row["field"]: row["desired"]}]), "模拟飞书人事变更.xlsx")

    @app.post(ROOT + "/outbound/{identifier}/simulate")
    def simulate(request: Request, identifier: str, result: SimulateResult):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅审核人事可以运行模拟回写")
        with workbench.store.connection(write=True) as db:
            row = find_change(db, identifier, actor)
            if result.step == "upload":
                if row["status"] != "pending":
                    return {"status": row["status"]}
                status = "uploaded"
            else:
                if row["status"] == "pending":
                    raise HTTPException(409, "请先标记模拟上传")
                status = "matched" if result.observed == row["desired"] else "mismatch"
            if row["status"] != status:
                db.execute("UPDATE hr_outbound_changes SET status=? WHERE id=?", (status, identifier))
                record_audit(db, actor, "assistant.ehr_reconcile", identifier, "核对模拟飞书回写", {"status": status})
            return {"status": status}
