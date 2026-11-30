"""Prepare and publish a reviewed reusable contract template in one transaction."""

from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from hashlib import sha256
from io import BytesIO
import os
import re
from typing import Annotated
from uuid import uuid4

from fastapi import HTTPException, UploadFile
from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator

from contract_word import FIELDS, REQUIRED, normalize_contract
from document_files import FILE_TYPES, read_upload
from employment_proof import InvalidProofTemplate
from hr_ai_onboarding import Attachment
from local_store import (EMPLOYEE_COLUMNS, MissingRecord, Template, append_template_version, can_read_employee_material,
                         employee_record, is_employee_contract, now_text, read_template_file, record_audit, require_template)


CATEGORY = "入职"
FILE_REF = re.compile(r"/hr-archive/api/employees/([a-f0-9]{32})/materials/([a-f0-9]{32})/file(?:\?download=1)?")
TEMPLATE_REF = re.compile(r"/hr-archive/api/workbench/templates/([A-Za-z0-9_-]+)/file(?:\?version=([1-9][0-9]{0,8}))?")


class TemplateForm(BaseModel):
    """Choose one old Word source and describe where the new version will be published."""

    model_config = ConfigDict(extra="forbid")
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120, pattern=r'^[^<>:"/\\|?*\x00-\x1f]+$')]
    usage: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200, pattern=r"^[^\x00-\x1f]*$")]
    source_ref: Annotated[str, StringConstraints(max_length=400)] | None = None
    file: Attachment | None = None
    category: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)] | None = None

    @model_validator(mode="after")
    def one_source(self):
        """Require an upload or a protected workbench original link."""
        if bool(self.source_ref) == (self.file is not None):
            raise ValueError("请选择一个 Word 来源")
        return self


def template_review_enabled():
    """Read the deployment opt-in for conversation-based template publication."""
    setting = os.environ.get("HR_AI_TEMPLATE_REVIEW", "0")
    if setting not in ("0", "1"):
        raise ValueError("HR_AI_TEMPLATE_REVIEW must be 0 or 1")
    return setting == "1"


def existing_destination(db, title, category=CATEGORY):
    """Resolve a title in the selected template category."""
    row = db.execute("SELECT id FROM templates WHERE category=? AND title=? COLLATE NOCASE", (category, title)).fetchone()
    return require_template(db, row["id"]) if row else None


def archive_original(db, employee_id, document_id, actor, *, require_contract=True):
    """Load only an active authorized employee contract from the current archive."""
    row = db.execute("""SELECT d.id,d.employee_id,d.revision,d.category,d.title,d.mime_type,d.sensitive FROM documents d
                       JOIN employees e ON d.employee_id=e.id
                       WHERE d.id=? AND d.employee_id=? AND d.voided_at IS NULL AND e.voided_at IS NULL""",
                     (document_id, employee_id)).fetchone()
    if row is None or (require_contract and not is_employee_contract(row["category"])):
        raise HTTPException(404, "未找到有效的员工合同原件")
    if not can_read_employee_material(actor, row["category"], sensitive=row["sensitive"]):
        raise HTTPException(403, "当前账号不能读取该合同原件")
    if row["mime_type"] != FILE_TYPES['docx'][1]:
        raise HTTPException(415, "合同转模板需要可编辑的 DOCX 原件")
    return row


def source_word(db, form, actor, upload_limit):
    """Read the source from an upload, the matching template version or the protected archive."""
    if form.file is not None:
        try:
            contents = b64decode(form.file.data, validate=True)
        except Base64Error as error:
            raise HTTPException(422, "无法读取旧合同，请重新选择文件") from error
        name, extension, data = read_upload(UploadFile(BytesIO(contents), filename=form.file.name), upload_limit)
        if extension != "docx":
            raise HTTPException(415, "请选择可编辑的 DOCX 旧合同")
        return data, {"kind": "upload", "name": name}, {}
    if match := TEMPLATE_REF.fullmatch(form.source_ref):
        version = int(match[2]) if match[2] else None
        template, contents = read_template_file(db, match[1], version)
        if template.extension != "docx":
            raise HTTPException(415, "请选择模板库里的 DOCX 原件")
        return contents, {"kind": "template", "name": template.title, "id": template.id, "revision": template.version,
                          "current": version is None}, {}
    if match := FILE_REF.fullmatch(form.source_ref):
        employee_id, document_id = match.groups()
        row = archive_original(db, employee_id, document_id, actor, require_contract=form.category is None)
        employee = employee_record(db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE id=?", (employee_id,)).fetchone())
        contents = db.execute("SELECT hr_decrypt(contents) FROM documents WHERE id=?", (document_id,)).fetchone()[0]
        known = {FIELDS[key]: {getattr(employee, key)} for key in ("name", "number", "department", "job", "hire_date")}
        known.update({FIELDS[key]: {employee.details.get(f"contract_{key}" if key == 'company' else key)}
                      for key in ("company", "contract_start", "contract_end")})
        private = [employee.name, employee.number, *[employee.details.get(key) for key in
                   ("identity_number", "mobile", "home_address", "bank_number", "personal_email")]]
        known[None] = {value for value in private if value and len(value) >= 2}
        source = {"kind": "document", "name": row['title'], "id": document_id, "revision": row['revision'],
                  "employee_id": employee_id, "employee_revision": employee.revision}
        return contents, source, known
    raise HTTPException(422, "请上传 DOCX，或粘贴工作台员工合同或空白模板的原件下载链接")


class ContractTemplates:
    """Build a private Word draft and make the approved bytes available in the template library."""

    def __init__(self, workbench):
        self.store = workbench.store
        self.upload_limit = workbench.max_file_size

    def revise(self, db, form, actor):
        """Normalize the chosen original and capture source and destination revisions."""
        original, source, known = source_word(db, form, actor, self.upload_limit)
        if len(original) > self.upload_limit:
            raise HTTPException(413, "旧合同超过可预览文件大小")
        target = existing_destination(db, form.title)
        if target and target.extension != "docx":
            raise HTTPException(409, "模板库已有同名非 Word 模板，请更换发布名称")
        if target and target.usage != form.usage:
            raise HTTPException(422, "发布新版本须沿用原模板用途。修改用途请使用新名称")
        try:
            word, variables, cleaned, regions = normalize_contract(original, known)
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        if len(word) > self.upload_limit:
            raise HTTPException(413, "生成的 Word 模板超过文件大小限制")
        return {"title": form.title, "usage": form.usage, "source": source, "source_sha256": sha256(original).hexdigest(),
                "word": b64encode(word).decode('ascii'), "sha256": sha256(word).hexdigest(), "variables": variables,
                "missing": [label for key, label in FIELDS.items() if key in REQUIRED and label not in variables],
                "cleaned": cleaned, "regions": regions, "target": [target.id, target.version] if target else None}

    def conflict(self, db, draft, actor):
        """Require the reviewed original and destination to remain current."""
        if not draft:
            return None
        target = existing_destination(db, draft['title'], draft.get('category', CATEGORY))
        if ([target.id, target.version] if target else None) != draft['target']:
            return "template"
        source = draft['source']
        try:
            if source['kind'] == 'template':
                item = require_template(db, source['id'], None if source['current'] else source['revision'])
                if item.version != source['revision']:
                    return "source"
            if source['kind'] == 'document':
                row = archive_original(db, source['employee_id'], source['id'], actor, require_contract='category' not in draft)
                employee = db.execute("SELECT revision FROM employees WHERE id=?", (source['employee_id'],)).fetchone()
                if row['revision'] != source['revision'] or employee['revision'] != source['employee_revision']:
                    return "source"
        except (MissingRecord, HTTPException):
            return "source"
        return None

    def execute(self, db, row, draft, actor):
        """Publish reviewed bytes, source provenance, and audit in the caller's transaction."""
        if not draft or draft['missing']:
            raise HTTPException(422, "请完整核对模板字段并重新生成预览")
        contents = b64decode(draft['word'])
        if sha256(contents).hexdigest() != draft['sha256']:
            raise HTTPException(409, "模板预览已变化，请重新生成审核卡")
        target = draft['target']
        if target:
            item = append_template_version(db, *target, contents, actor)
        else:
            item = self.store.add_template(db, Template(uuid4().hex, draft['title'], draft.get('category', CATEGORY), draft['usage'], 'docx',
                                                       now_text(), actor.name, 1), contents, actor)
        source = draft['source']
        db.execute("INSERT INTO hr_ai_template_publications VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                   (row['id'], item.id, item.version, source['kind'], source.get('id'), source.get('revision'),
                    draft['source_sha256'], draft['sha256']))
        record_audit(db, actor, "hr.template.publish", row['id'], "合同模板审核 " + row['id'],
                     {"template_id": item.id, "version": item.version, "source_kind": source['kind'], "source_id": source.get('id'),
                      "source_revision": source.get('revision'), "source_sha256": draft['source_sha256'],
                      "sha256": draft['sha256'], "initiator": row['actor_id']})
        href = f"/hr-archive/api/workbench/templates/{item.id}/file?version={item.version}"
        return {"count": 1, "executed_by": actor.name, "executed_at": item.updated_at, "workbench_href": "/?panel=hr-workbench&templates=1",
                "audit_href": "/hr-archive/api/workbench/audit?q=" + row['id'], "documents": [{"name": item.title + '.docx', "href": href}],
                "publication": {"title": item.title, "version": item.version, "source_kind": source['kind']}}
