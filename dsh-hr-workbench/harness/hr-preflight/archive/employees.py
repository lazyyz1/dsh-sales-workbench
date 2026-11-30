"""Manual employee registration and profile updates for the independent workbench."""

from datetime import date
from hashlib import sha256
import json
from typing import Annotated, Literal, get_args

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, NonNegativeInt, StringConstraints, field_validator

from employee_privacy import SENSITIVE_FIELDS, employee_view
from local_store import Actor, MissingRecord, StaleRecord, insert_employee, now_text, record_audit, update_employee
from storage import FEISHU_DETAIL_FIELDS, RosterEntry
from workbench import LocalWorkbench


EmployeeStatus = Literal["待入职", "试用期", "在职", "待离职", "离职", "取消入职"]
EmploymentType = Literal["正式", "全职", "兼职", "实习", "外包", "劳务", "顾问", "承包商", "其他"]
Gender = Literal["男", "女", "保密", "其他"]
ConversionStatus = Literal["无需转正", "待转正", "已转正"]
EducationLevel = Literal["小学", "初中", "高中", "职业高级中学", "中等专业学校", "大专", "本科", "硕士", "博士"]
Degree = Literal["学士", "硕士", "博士", "其他"]
ContactRelation = Literal["父母", "配偶", "子女", "兄弟姐妹", "朋友", "其他"]
ContractType = Literal["固定期限劳动合同", "无固定期限劳动合同", "实习协议", "外包协议", "劳务派遣合同", "返聘协议", "其他"]
RequiredText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
WorkNumber = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
OptionalText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]


def choices(values) -> dict:
    return {"input": "select", "options": get_args(values)}


DATE = {"input": "date"}
NUMBER = {"input": "number"}
PHONE = {"input": "tel"}
EMAIL = {"input": "email"}
NOTES = {"input": "textarea", "max_length": 1000}


class EmployeeDetails(BaseModel):
    """Validate optional personnel details, including the phone stored for the roster."""

    model_config = ConfigDict(extra="forbid")

    english_name: OptionalText | None = Field(None, title="姓名（英文）")
    alias: OptionalText | None = Field(None, title="别名")
    gender: Gender | None = Field(None, title="性别", json_schema_extra=choices(Gender))
    mobile: OptionalText | None = Field(None, title="手机号码", json_schema_extra=PHONE)
    personal_email: OptionalText | None = Field(None, title="个人邮箱", json_schema_extra=EMAIL)
    birth_date: date | None = Field(None, title="出生日期", json_schema_extra=DATE)
    job_level: OptionalText | None = Field(None, title="职级")
    job_family: OptionalText | None = Field(None, title="序列")
    dotted_manager: OptionalText | None = Field(None, title="虚线上级")
    extension: OptionalText | None = Field(None, title="分机号")
    work_country: OptionalText | None = Field(None, title="工作国家 / 地区")
    workplace_seat: OptionalText | None = Field(None, title="工位")
    company: OptionalText | None = Field(None, title="公司")
    remarks: Notes | None = Field(None, title="备注", json_schema_extra=NOTES)
    first_work_date: date | None = Field(None, title="首次参加工作日期", json_schema_extra=DATE)
    probation_months: NonNegativeInt | None = Field(None, title="试用期（月）", json_schema_extra=NUMBER)
    conversion_date: date | None = Field(None, title="转正日期", json_schema_extra=DATE)
    conversion_status: ConversionStatus | None = Field(None, title="转正状态", json_schema_extra=choices(ConversionStatus))
    education_level: EducationLevel | None = Field(None, title="最高学历", json_schema_extra=choices(EducationLevel))
    school: OptionalText | None = Field(None, title="最高学历学校")
    education_start: date | None = Field(None, title="最高学历开始日期", json_schema_extra=DATE)
    education_end: date | None = Field(None, title="最高学历结束日期", json_schema_extra=DATE)
    major: OptionalText | None = Field(None, title="最高学历专业")
    degree: Degree | None = Field(None, title="最高学位", json_schema_extra=choices(Degree))
    emergency_name: OptionalText | None = Field(None, title="主要紧急联系人姓名")
    emergency_relation: ContactRelation | None = Field(None, title="主要紧急联系人关系", json_schema_extra=choices(ContactRelation))
    emergency_phone: OptionalText | None = Field(None, title="主要紧急联系人电话", json_schema_extra=PHONE)
    contract_company: OptionalText | None = Field(None, title="最新合同公司")
    contract_type: ContractType | None = Field(None, title="最新合同类型", json_schema_extra=choices(ContractType))
    contract_start: date | None = Field(None, title="最新合同开始日期", json_schema_extra=DATE)
    contract_end: date | None = Field(None, title="最新合同到期日期", json_schema_extra=DATE)
    contract_sign_count: NonNegativeInt | None = Field(None, title="劳动合同签订次数", json_schema_extra=NUMBER)
    nationality: OptionalText | None = Field(None, title="国籍（地区）")
    ethnicity: OptionalText | None = Field(None, title="民族")
    hukou_type: OptionalText | None = Field(None, title="户口类型")
    hukou_place: OptionalText | None = Field(None, title="户口所在地")
    native_place: OptionalText | None = Field(None, title="籍贯")
    home_address: OptionalText | None = Field(None, title="现居住地址")
    political_status: OptionalText | None = Field(None, title="政治面貌")
    marital_status: OptionalText | None = Field(None, title="婚姻状况")
    social_account: OptionalText | None = Field(None, title="社保账号")
    fund_account: OptionalText | None = Field(None, title="公积金账号")
    source_user_id: OptionalText | None = Field(None, title="用户 ID")
    bank_name: OptionalText | None = Field(None, title="开户行")
    bank_holder: OptionalText | None = Field(None, title="开户人姓名")
    bank_number: OptionalText | None = Field(None, title="银行卡号")
    identity_type: OptionalText | None = Field(None, title="证件类型")
    identity_number: OptionalText | None = Field(None, title="证件号")
    identity_end: OptionalText | None = Field(None, title="有效期至")
    previous_company: OptionalText | None = Field(None, title="前工作公司")
    previous_department: OptionalText | None = Field(None, title="前工作部门")
    previous_job: OptionalText | None = Field(None, title="前工作职位")
    previous_start: date | None = Field(None, title="前工作开始日期", json_schema_extra=DATE)
    previous_end: date | None = Field(None, title="前工作结束日期", json_schema_extra=DATE)
    previous_description: Notes | None = Field(None, title="前工作描述", json_schema_extra=NOTES)

    @field_validator("identity_end")
    @classmethod
    def validate_identity_end(cls, value: str | None) -> str | None:
        if not value or value == "长期":
            return value
        return date.fromisoformat(value).isoformat()


DETAIL_GROUPS = (
    ("personal", "个人与联系信息", ("english_name", "alias", "gender", "mobile", "personal_email", "birth_date")),
    ("work", "任职补充信息", ("job_level", "job_family", "dotted_manager", "extension", "work_country", "workplace_seat", "company", "remarks")),
    ("onboarding", "入职与转正", ("first_work_date", "probation_months", "conversion_date", "conversion_status")),
    ("education", "学历", ("education_level", "school", "education_start", "education_end", "major", "degree")),
    ("emergency", "紧急联系人", ("emergency_name", "emergency_relation", "emergency_phone")),
    ("contract", "合同摘要", ("contract_company", "contract_type", "contract_start", "contract_end", "contract_sign_count")),
    ("identity", "身份与居住信息", ("nationality", "ethnicity", "hukou_type", "hukou_place", "native_place", "home_address", "political_status", "marital_status", "identity_type", "identity_number", "identity_end")),
    ("accounts", "证件与账户补充", ("social_account", "fund_account", "bank_name", "bank_holder", "bank_number", "source_user_id")),
    ("experience", "前工作经历", ("previous_company", "previous_department", "previous_job", "previous_start", "previous_end", "previous_description")),
)


def detail_fields(keys: tuple[str, ...]) -> list[dict]:
    fields = []
    for key in keys:
        field = EmployeeDetails.model_fields[key]
        spec = field.json_schema_extra or {}
        fields.append({"key": key, "label": field.title, "input": "text", "max_length": 240, **spec})
    return fields


EMPLOYEE_OPTIONS = {
    "statuses": get_args(EmployeeStatus),
    "employment_types": get_args(EmploymentType),
    "feishu_detail_fields": sorted(FEISHU_DETAIL_FIELDS),
    "detail_groups": [{"key": key, "label": label, "fields": detail_fields(fields)} for key, label, fields in DETAIL_GROUPS],
}


class EmployeeFields(BaseModel):
    department: OptionalText = ""
    job: OptionalText = ""
    status: EmployeeStatus = "在职"
    hire_date: date | None = None
    last_day: date | None = None
    employment_type: EmploymentType | Literal[""] = ""
    manager: OptionalText = ""
    email: OptionalText = ""
    work_location: OptionalText = ""
    details: EmployeeDetails | None = None

    @field_validator("hire_date", "last_day", mode="before")
    @classmethod
    def blank_date(cls, value):
        """Accept empty date strings from previously stored employee records."""
        return None if isinstance(value, str) and not value.strip() else value


class NewEmployee(EmployeeFields):
    name: RequiredText
    number: WorkNumber


class EmployeeEdit(EmployeeFields):
    revision: int = Field(ge=1)


class ArchiveDecision(BaseModel):
    revision: int = Field(ge=1)
    impact: str = Field(pattern=r"^[a-f0-9]{64}$")
    reason: Annotated[str, StringConstraints(strip_whitespace=True, max_length=160)] = ""


def archive_impact(db, employee_id):
    """Bind confirmation to the employee and its current local historical records."""
    row = db.execute("""SELECT revision, voided_at, number, json_extract(profile, '$.name') AS name
                        FROM employees WHERE id=?""", (employee_id,)).fetchone()
    if row is None:
        raise MissingRecord
    records = {
        "attendance": [tuple(item) for item in db.execute("""SELECT work_date, revision FROM attendance_records
                      WHERE employee_id=? AND status IS NOT NULL ORDER BY work_date""", (employee_id,))],
        "tasks": [tuple(item) for item in db.execute("""SELECT id, revision FROM tasks
                  WHERE employee_id=? AND deleted_at IS NULL ORDER BY id""", (employee_id,))],
        "documents": [tuple(item) for item in db.execute("""SELECT id, revision, category FROM documents
                      WHERE employee_id=? AND voided_at IS NULL ORDER BY id""", (employee_id,))],
    }
    proofs = sum(item[2] in {"在职证明", "离职证明"} for item in records["documents"])
    counts = {key: len(items) for key, items in records.items()}
    counts["documents"] -= proofs
    counts["proofs"] = proofs
    linked = bool(db.execute("SELECT 1 FROM roster_links WHERE employee_id=?", (employee_id,)).fetchone())
    digest = sha256(json.dumps([dict(row), linked, records], ensure_ascii=False).encode()).hexdigest()
    return {**dict(row), "source": "feishu" if linked else "local", "impact": digest, "counts": counts}


def roster_fields(form: EmployeeFields, *, exclude_unset: bool) -> dict:
    fields = form.model_dump(mode="json", exclude_unset=exclude_unset, exclude={"revision", "details"})
    for name in ("hire_date", "last_day"):
        if name in fields and fields[name] is None:
            fields[name] = ""
    return fields


def verify_profile_permissions(actor: Actor, details: dict) -> None:
    if not actor.view_sensitive and SENSITIVE_FIELDS.intersection(details):
        raise HTTPException(403, "当前人事账号不能直接修改受限字段，请提交 Excel 审核")


def register_employees(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Register employee mutations backed by the same archive used by files and tasks."""

    def archivist(request: Request):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅授权人事可作废或恢复员工档案")
        return actor

    @app.get("/api/employees/{employee_id}/archive-impact")
    def preview_archive(request: Request, employee_id: str):
        archivist(request)
        with workbench.store.connection() as db:
            return archive_impact(db, employee_id)

    def archive(request: Request, employee_id: str, form: ArchiveDecision, *, restore: bool):
        actor = archivist(request)
        if not restore and not form.reason:
            raise HTTPException(422, "请填写作废原因")
        with workbench.store.connection(write=True) as db:
            current = archive_impact(db, employee_id)
            if current["revision"] != form.revision or current["impact"] != form.impact or bool(current["voided_at"]) != restore:
                raise StaleRecord("档案或关联记录已变化，请重新打开确认")
            db.execute("""UPDATE employees SET voided_at=?, voided_by=?, void_reason=?, revision=revision+1
                          WHERE id=?""", (None, None, None, employee_id) if restore
                       else (now_text(), actor.name, form.reason, employee_id))
            record_audit(db, actor, "employee.restore" if restore else "employee.void", employee_id, current["name"],
                         {"number": current["number"], **({"reason": form.reason} if not restore else {})})
            workbench.sync_reminders(db)
        return {"saved": True}

    @app.post("/api/employees/{employee_id}/void")
    def void_employee(request: Request, employee_id: str, form: ArchiveDecision):
        return archive(request, employee_id, form, restore=False)

    @app.post("/api/employees/{employee_id}/restore")
    def restore_employee(request: Request, employee_id: str, form: ArchiveDecision):
        return archive(request, employee_id, form, restore=True)

    @app.get("/api/employees/{employee_id}/history")
    def employee_history(request: Request, employee_id: str):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=workbench.reminders is not None) as db:
            row = db.execute("SELECT voided_at FROM employees WHERE id = ?", (employee_id,)).fetchone()
            if row is None or (row["voided_at"] and not actor.review_employee_imports):
                raise HTTPException(404, "未找到对应员工档案")
            workbench.sync_reminders(db)
            tasks = [dict(row) for row in db.execute(
                "SELECT id, title, due_date, completed_at FROM tasks WHERE employee_id = ? AND deleted_at IS NULL ORDER BY due_date, id", (employee_id,),
            )]
        events = [{"id": entry["id"], "title": entry["title"], "actor_name": entry["actor_name"], "at": entry["at"]}
                  for entry in workbench.store.audit(employee_id=employee_id)]
        return {"tasks": tasks, "events": events}

    @app.post("/api/employees", status_code=201)
    def add_employee(request: Request, form: NewEmployee):
        actor = workbench.require_actor(request)
        details = form.details.model_dump(mode="json", exclude_none=True) if form.details else {}
        verify_profile_permissions(actor, details)
        profile = RosterEntry(**roster_fields(form, exclude_unset=False))
        with workbench.store.connection(write=True) as db:
            employee = insert_employee(db, profile, actor, {key: value for key, value in details.items() if value != ""})
            workbench.sync_reminders(db)
            return employee_view(employee, actor)

    @app.post("/api/employees/{employee_id}/edit")
    def edit_employee(request: Request, employee_id: str, form: EmployeeEdit):
        actor = workbench.require_actor(request)
        details = form.details.model_dump(mode="json", exclude_unset=True) if form.details else {}
        verify_profile_permissions(actor, details)
        with workbench.store.connection(write=True) as db:
            employee = update_employee(db, employee_id, form.revision, actor=actor,
                                       fields=roster_fields(form, exclude_unset=True), details=details)
            workbench.sync_reminders(db)
            return employee_view(employee, actor)
