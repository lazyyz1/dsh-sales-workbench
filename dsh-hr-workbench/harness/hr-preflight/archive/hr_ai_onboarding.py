"""Prepare and commit onboarding contracts within the workbench review transaction."""

from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from datetime import date
from hashlib import sha256
from io import BytesIO
import os
from typing import Annotated, Literal
from zipfile import BadZipFile, ZipFile

from fastapi import HTTPException, UploadFile
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from contract_word import CONTRACT_FIELDS, FIELDS, PRIVATE_FIELDS, REQUIRED, contract_parts, private_placeholders
from document_files import FILE_TYPES, read_upload
from employees import NewEmployee, roster_fields
from employment_proof import DOCUMENT_XML, InvalidProofTemplate, render_proof
from library import material_view
from local_store import (EMPLOYEE_COLUMNS, PROTECTED_ONBOARDING_MATERIAL, FileDraft, MissingRecord, employee_record, insert_employee,
                         now_text, read_template_file, record_audit, require_template, update_employee)
from storage import RosterEntry


CORE = ("department", "job", "hire_date")
MAX_MATERIAL_BYTES = 10 * 1024 * 1024
CONTRACT_CATEGORY = "合同与协议"
Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120, pattern=r"^[^\x00-\x1f]*$")]


class Attachment(BaseModel):
    """One file staged by the reviewer in the protected card."""

    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=150)
    data: str = Field(max_length=4 * ((MAX_MATERIAL_BYTES + 2) // 3))


class ContractForm(BaseModel):
    """Private card inputs sent directly to the workbench."""

    model_config = ConfigDict(extra="forbid")
    fields: dict[Literal['name', 'department', 'job', 'hire_date', 'contract_start', 'contract_end', 'salary',
                         'identity_number', 'mobile', 'home_address', 'personal_email'], Text]
    files: list[Attachment] | None = Field(default=None, max_length=3)


def find_employee(db, by, value):
    """Resolve an exact employee number, linked Feishu identifier, or unique name."""
    query = f"SELECT {EMPLOYEE_COLUMNS},voided_at FROM employees"
    if by == "number":
        rows = db.execute(query + " WHERE number = ? COLLATE NOCASE", (value,)).fetchall()
    elif by == "feishu":
        rows = db.execute(query + " WHERE id IN (SELECT employee_id FROM roster_links WHERE source_user_id=?)", (value,)).fetchall()
    else:
        rows = db.execute(query + " WHERE json_extract(profile, '$.name') = ?", (value,)).fetchall()
    if len(rows) > 1:
        raise HTTPException(422, "员工标识对应多个档案，请提供准确工号")
    if rows and rows[0]["voided_at"]:
        raise HTTPException(422, "该员工档案已作废，请核对工号或恢复原档案")
    if not rows and by != "number":
        raise HTTPException(422, "没有找到该员工，请核对飞书关联或提供准确工号")
    return employee_record(rows[0]) if rows else None


def link_for(db, employee_id):
    """Return the current Feishu association, including when it was verified."""
    return db.execute("SELECT * FROM roster_links WHERE employee_id=?", (employee_id,)).fetchone()


class Onboarding:
    """Generate contracts from one approved Word template and signing entity per deployment."""

    def __init__(self, workbench, template_id, version, company, required_materials):
        self.workbench = workbench
        self.template_id = template_id
        self.version = version
        self.company = company
        self.required_materials = required_materials

    @classmethod
    def configured(cls, workbench):
        """Read the deployment's approved template, legal entity and required upload names."""
        template_id = os.environ.get("HR_AI_CONTRACT_TEMPLATE_ID", "").strip()
        version = os.environ.get("HR_AI_CONTRACT_TEMPLATE_VERSION", "").strip()
        company = os.environ.get("HR_AI_CONTRACT_COMPANY", "").strip()
        material_names = tuple(name.strip() for name in os.environ.get("HR_AI_CONTRACT_REQUIRED_FILES", "").split("|") if name.strip())
        if not any((template_id, version, company, material_names)):
            return None
        if not template_id or not version.isdecimal() or int(version) < 1 or not company or len(company) > 120:
            raise ValueError("Onboarding requires HR_AI_CONTRACT_TEMPLATE_ID, HR_AI_CONTRACT_TEMPLATE_VERSION and HR_AI_CONTRACT_COMPANY")
        if len(material_names) > 3 or len(set(material_names)) != len(material_names):
            raise ValueError("HR_AI_CONTRACT_REQUIRED_FILES supports up to three unique filenames")
        with workbench.store.connection() as db:
            approved = require_template(db, template_id, int(version))
            if approved.extension.lower().lstrip('.') != 'docx':
                raise ValueError("The approved onboarding template must be an editable DOCX")
        return cls(workbench, template_id, int(version), company, material_names)

    def approved_template(self, db, title=None):
        """Resolve either the configured version or a specifically selected reviewed publication."""
        if title is None:
            try:
                template = require_template(db, self.template_id)
            except MissingRecord as error:
                raise HTTPException(503, "请在模板库核对已批准的入职合同模板") from error
            if template.version == self.version:
                return template
            raise HTTPException(422, "合同模板已有新版本，请核对并批准最新版本")
        row = db.execute("""SELECT t.id FROM templates t JOIN hr_ai_template_publications p ON p.template_id=t.id
                            WHERE t.category='入职' AND t.title=? COLLATE NOCASE AND p.template_version=(
                                SELECT max(version) FROM template_versions WHERE template_id=t.id)
                            AND NOT EXISTS (SELECT 1 FROM template_field_sets f WHERE f.template_id=t.id
                                            AND f.version=p.template_version)""", (title,)).fetchone()
        if not row:
            raise HTTPException(422, "未找到该名称的已审核发布合同模板，请核对模板名称和版本")
        return require_template(db, row['id'])

    def create(self, db, by, identifier, template_title=None):
        """Capture employee and approved template versions without modifying business records."""
        employee = find_employee(db, by, identifier)
        template = self.approved_template(db, template_title)
        _, word = read_template_file(db, template.id, template.version)
        try:
            private = private_placeholders(word)
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        fields = dict.fromkeys((*FIELDS, *private), "")
        fields.update(number=employee.number if employee else identifier, company=self.company)
        sources = {"number": "archive" if employee else "request", "company": "policy"}
        if employee:
            for key in ("name", *CORE):
                fields[key] = getattr(employee, key) or ""
                if fields[key]:
                    sources[key] = "archive"
            for key in ("contract_start", "contract_end", *private):
                fields[key] = str(employee.details.get(key, ""))
                if fields[key]:
                    sources[key] = "archive"
        else:
            self.employee_form({**fields, "name": "待核对"})
        link = link_for(db, employee.id) if employee else None
        return {"lookup": [by, identifier], "employee_id": employee.id if employee else None,
                "employee_revision": employee.revision if employee else None,
                "link": [link["source_key"], link["source_user_id"]] if link else None,
                "template": {"id": template.id, "title": template.title, "version": template.version}, "requested_template": template_title,
                "required_materials": list(self.required_materials), "before": fields.copy(), "fields": fields,
                "sources": sources, "files": [], "word": None}

    def conflict(self, db, draft):
        """Identify changes that invalidate the reviewed target, policy or template."""
        try:
            template = self.approved_template(db, draft.get("requested_template"))
            if (template.id, template.version) != (draft["template"]["id"], draft["template"]["version"]):
                return "template"
        except (MissingRecord, HTTPException):
            return "template"
        if draft["required_materials"] != list(self.required_materials) or draft["fields"]["company"] != self.company:
            return "template"
        try:
            employee = find_employee(db, "number", draft["fields"]["number"])
        except HTTPException:
            return "target"
        if employee is None:
            return "target" if draft["employee_id"] else None
        link = link_for(db, employee.id)
        association = [link["source_key"], link["source_user_id"]] if link else None
        if (employee.id, employee.revision, association) != (draft["employee_id"], draft["employee_revision"], draft["link"]):
            return "target"
        return None

    @staticmethod
    def employee_form(fields):
        """Apply the archive's existing work number and employee field validation."""
        try:
            return NewEmployee.model_validate({**{key: fields[key] for key in ("name", "number", *CORE)}, "status": "待入职"})
        except ValidationError as error:
            labels = "、".join(FIELDS[item['loc'][0]] for item in error.errors(include_input=False))
            raise HTTPException(422, f"请核对员工档案字段：{labels}") from error

    def revise(self, db, draft, form):
        """Validate reviewed sources and stage the exact editable Word bytes."""
        if form.fields.keys() - draft['fields'].keys():
            raise HTTPException(422, "合同审批只接受当前模板中列出的字段")
        fields = {**draft["fields"], **form.fields}
        locked = (("name", *CORE) if draft["link"] else ("name",)) if draft["employee_id"] else ()
        private = PRIVATE_FIELDS.keys() & draft['fields'].keys()
        archived_private = tuple(key for key in private if draft['before'][key] and draft['employee_id'])
        for key in (*locked, *archived_private):
            if fields[key] != draft["before"][key]:
                raise HTTPException(422, f"{CONTRACT_FIELDS[key]}与已有档案冲突，请核对工号或先更正源档案")
        required = REQUIRED | private
        missing = [CONTRACT_FIELDS[key] for key, value in fields.items() if key in required and not value]
        if missing:
            raise HTTPException(422, "请填写：" + "、".join(missing))
        for key in ("hire_date", "contract_start", "contract_end"):
            try:
                fields[key] = date.fromisoformat(fields[key]).isoformat()
            except ValueError as error:
                raise HTTPException(422, f"请核对{FIELDS[key]}，使用 YYYY-MM-DD") from error
        if fields["contract_end"] < fields["contract_start"]:
            raise HTTPException(422, "合同到期日期不能早于开始日期")
        self.employee_form(fields)
        files = draft["files"] if form.files is None else self.prepare_files(form.files)
        absent = set(self.required_materials) - {file["name"] for file in files}
        if absent:
            raise HTTPException(422, "请补齐入职资料：" + "、".join(sorted(absent)))
        _, contents = read_template_file(db, draft["template"]["id"], draft["template"]["version"])
        values = {CONTRACT_FIELDS[key]: value for key, value in fields.items()}
        try:
            with ZipFile(BytesIO(contents)) as package:
                extra_parts = contract_parts(package)
            _, word = render_proof(contents, values, required_fields=frozenset(CONTRACT_FIELDS[key] for key in required), extra_parts=extra_parts)
            with ZipFile(BytesIO(word)) as package:
                if any(b"{{" in package.read(part) for part in package.namelist()
                       if part.startswith("word/") and part.endswith(".xml") and part not in (DOCUMENT_XML, *extra_parts)):
                    raise InvalidProofTemplate("请将合同占位符放在正文、页眉或页脚")
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        except BadZipFile as error:
            raise HTTPException(422, "无法读取已批准的 Word 模板") from error
        sources = {**draft["sources"], **{key: "archive" if fields[key] and fields[key] == draft["before"][key] else "reviewer"
                                        for key in form.fields}}
        return {**draft, "fields": fields, "sources": sources, "files": files,
                "word": b64encode(word).decode('ascii'), "sha256": sha256(word).hexdigest()}

    @staticmethod
    def prepare_files(attachments):
        """Check archive content types and enforce the combined upload limit before staging."""
        result = []
        remaining = MAX_MATERIAL_BYTES
        for attachment in attachments:
            try:
                raw = b64decode(attachment.data, validate=True)
            except Base64Error as error:
                raise HTTPException(422, "入职附件无法读取，请重新选择文件") from error
            name, extension, contents = read_upload(UploadFile(BytesIO(raw), filename=attachment.name), remaining)
            remaining -= len(contents)
            if any(file['name'] == name for file in result):
                raise HTTPException(422, "入职附件文件名重复，请重新选择")
            result.append({"name": name, "mime": FILE_TYPES[extension][1], "data": attachment.data})
        return result

    def execute(self, db, row, draft, actor):
        """Commit the employee, reviewed Word, attachments, signature state and audit together."""
        fields = draft["fields"]
        if not draft["word"]:
            raise HTTPException(422, "请先生成并核对 Word 预览")
        word = b64decode(draft["word"])
        if sha256(word).hexdigest() != draft["sha256"]:
            raise HTTPException(409, "Word 预览版本已变化，请重新生成审核单")
        profile = self.employee_form(fields)
        details = {key: fields[key] for key in ("contract_start", "contract_end")}
        details["contract_company"] = fields["company"]
        if draft["employee_id"]:
            employee = update_employee(db, draft["employee_id"], draft["employee_revision"],
                                       fields={key: fields[key] for key in CORE}, details=details, actor=actor)
        else:
            employee = insert_employee(db, RosterEntry(**roster_fields(profile, exclude_unset=False)), actor, details)
        identifier = row["id"]
        document, duplicate = self.workbench.store.archive_file(
            db, FileDraft(f"{employee.name}劳动合同.docx", CONTRACT_CATEGORY, FILE_TYPES['docx'][1], word, employee.id, "会话确认归档"),
            actor, action="contract.onboarding.archive", details={"review_id": identifier, "template_version": draft["template"]["version"]})
        if duplicate:
            raise HTTPException(409, "该员工已有相同合同，请到员工档案核对原件")
        extras = []
        for file in draft["files"]:
            item, _ = self.workbench.store.archive_file(
                db, FileDraft(file["name"], PROTECTED_ONBOARDING_MATERIAL, file["mime"], b64decode(file["data"]), employee.id, "会话确认归档"),
                actor, action="contract.onboarding.material", details={"review_id": identifier})
            if item.category != PROTECTED_ONBOARDING_MATERIAL:
                raise HTTPException(409, "有相同配套资料已归档到其他分类，请先在资料库核对权限和分类")
            extras.append(item)
        executed_at = now_text()
        db.execute("INSERT INTO hr_ai_onboarding_contracts VALUES (?, ?, ?, ?, ?, 'pending_signature', ?)",
                   (identifier, employee.id, document.id, draft["template"]["id"], draft["template"]["version"], executed_at))
        self.workbench.sync_reminders(db)
        record_audit(db, actor, "hr.onboarding.applied", identifier, "入职合同审核 " + identifier,
                     {"employee_id": employee.id, "document_id": document.id, "material_ids": [item.id for item in extras],
                      "version": row["version"], "template_id": draft["template"]["id"], "template_version": draft["template"]["version"],
                      "sha256": draft["sha256"], "initiator": row["actor_id"], "signature": "pending_signature"})
        return {"count": 1, "executed_by": actor.name, "executed_at": executed_at, "employee_id": employee.id,
                "audit_href": "/hr-archive/api/workbench/audit?q=" + identifier,
                "workbench_href": "/?panel=hr-workbench&employee=" + employee.id, "signature": "pending_signature",
                "documents": [{"name": item.title, "href": "/hr-archive" + material_view(item)["file_url"]}
                              for item in (document, *extras)]}
