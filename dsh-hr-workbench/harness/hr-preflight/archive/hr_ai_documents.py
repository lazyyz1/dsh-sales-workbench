"""Preview and deliver approved Word templates without changing employee records."""

from base64 import b64decode, b64encode
from calendar import monthrange
from datetime import UTC, date, datetime
from hashlib import sha256
import json
import logging
from time import time
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import uuid4

from fastapi import HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from document_files import FILE_TYPES
from employment_proof import DOCUMENT_XML, PLACEHOLDER, InvalidProofTemplate, cn_date, render_proof
from hr_ai_onboarding import find_employee
from local_store import (EMPLOYEE_COLUMNS, FileDraft, MissingRecord, can_read_employee_material, employee_record, now_text, read_template_file,
                         record_audit, require_template)
from review_retention import purge_origins
from storage import StorageError
from template_fields import derived_value, validate_value
from template_word import checked_package, paragraphs
from workbench import LOCAL_TIME

WORD_MIME = FILE_TYPES["docx"][1]
DOWNLOAD_ROOT = "/api/workbench/generated-documents"
FIELD_LIMIT = 80
BATCH_LIMIT = 10
MAX_BATCH_PREVIEW_BYTES = 12 * 1024 * 1024
TEMPLATE_ID = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,120}$")]
FIELD_LABEL = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^{}\x00-\x1f]+$")]
FIELD_VALUE = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]


class DocumentPerson(BaseModel):
    """Identify the chosen subject and supply only non-sensitive conversation fields."""

    model_config = ConfigDict(extra="forbid")
    subject: Literal["employee", "candidate"]
    by: Literal["number", "feishu", "name"] | None = None
    identifier: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] | None = None
    provided_fields: dict[FIELD_LABEL, FIELD_VALUE] = Field(default_factory=dict, max_length=FIELD_LIMIT)

    @model_validator(mode="after")
    def match_subject(self):
        """Reject incomplete employee lookups and all candidate archive lookups."""
        if self.subject == "employee" and (self.by is None or self.identifier is None):
            raise ValueError("请提供现有员工的查找方式和标识")
        if self.subject == "candidate" and (self.by is not None or self.identifier is not None):
            raise ValueError("未入职人员请在字段中提供姓名")
        return self


class DocumentRequest(DocumentPerson):
    """Generate one document from a selected template."""

    template_id: TEMPLATE_ID


class DocumentBatchRequest(BaseModel):
    """Generate a single reviewed batch from one template and multiple selected subjects."""

    model_config = ConfigDict(extra="forbid")
    template_id: TEMPLATE_ID
    people: list[DocumentPerson] = Field(min_length=2, max_length=BATCH_LIMIT)


class DocumentForm(BaseModel):
    """Apply field edits directly from the review card and regenerate its Word preview."""

    model_config = ConfigDict(extra="forbid")
    values: dict[FIELD_LABEL, FIELD_VALUE] = Field(default_factory=dict, max_length=FIELD_LIMIT)
    include_images: bool = Field(default=False, strict=True)
    subject_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None
    index: int | None = Field(default=None, ge=0, lt=BATCH_LIMIT, strict=True)


def field_set(db, template_id, version):
    """Read the approved field definitions and fingerprint data for this template revision."""
    row = db.execute("SELECT fields,residue_hashes,has_images FROM template_field_sets WHERE template_id=? AND version=?",
                     (template_id, version)).fetchone()
    if row is None:
        raise HTTPException(422, "当前模板版本尚未审核字段，请先在模板库识别并发布")
    return json.loads(row["fields"]), json.loads(row["residue_hashes"]), bool(row["has_images"])


def month_expiry(created: datetime) -> int:
    """Return the matching clock time next month, clamped to that month's final day."""
    year, month = (created.year + 1, 1) if created.month == 12 else (created.year, created.month + 1)
    return int(created.replace(year=year, month=month, day=min(created.day, monthrange(year, month)[1])).timestamp())


def purge_expired(db, timestamp: int):
    """Remove expired candidate files and encrypted review data within one transaction."""
    expired_links = {"/hr-archive" + DOWNLOAD_ROOT + "/" + row["id"] for row in
                     db.execute("SELECT id FROM hr_generated_documents WHERE expires_at <= ?", (timestamp,))}
    rows = db.execute("""SELECT id,hr_decrypt(receipt) AS receipt FROM hr_ai_reviews WHERE receipt IS NOT NULL AND id IN
                        (SELECT review_id FROM hr_generated_documents WHERE expires_at <= ?)""", (timestamp,)).fetchall()
    for row in rows:
        receipt = live_receipt(json.loads(row["receipt"]), timestamp, expired_links)
        receipt_json = json.dumps(receipt, ensure_ascii=False) if receipt is not None else None
        db.execute("UPDATE hr_ai_reviews SET receipt=CASE WHEN ? IS NULL THEN NULL ELSE hr_encrypt(?) END WHERE id=?",
                   (receipt_json, receipt_json, row["id"]))
    db.execute("DELETE FROM hr_generated_documents WHERE expires_at <= ?", (timestamp,))
    db.execute("DELETE FROM hr_word_drafts WHERE expires_at <= ?", (timestamp,))
    db.execute("DELETE FROM hr_word_archive_previews WHERE expires_at <= ?", (timestamp,))
    db.execute("""UPDATE hr_ai_reviews SET status='expired',payload=hr_encrypt('{}') WHERE kind IN ('document','contract_template','word_archive')
                  AND status='pending' AND expires_at <= ?""", (timestamp,))
    purge_origins(db, timestamp)


def run_document_cleanup(store, stopped):
    """Purge expired private data at startup and retry periodically while the workbench runs."""
    while not stopped.is_set():
        try:
            with store.connection(write=True) as db:
                purge_expired(db, int(time()))
        except StorageError:
            logging.getLogger(__name__).exception("Unable to purge expired generated Word files")
        stopped.wait(900)


def word_response(contents, filename):
    """Deliver a private DOCX as a UTF-8 named attachment."""
    return Response(contents, media_type=WORD_MIME, headers={
        "Cache-Control": "private, no-store",
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename, safe=""),
        "X-Content-Type-Options": "nosniff",
    })


def live_receipt(receipt, timestamp, expired_links=()):
    """Hide expired candidate links while preserving active files in a mixed batch."""
    if not receipt:
        return None
    links = [item for item in receipt["documents"]
             if item["href"] not in expired_links
             and (not (expires := item.get("expires_at", receipt.get("document_expires_at"))) or expires > timestamp)]
    return {**receipt, "documents": links} if links else None


def document_filename(title, ordinal=0):
    """Name one Word file or its numbered position within a batch."""
    return f"{title} - {ordinal:02}.docx" if ordinal else title + ".docx"


def archive_value(employee, field):
    """Read a field from the selected employee without exposing other profile attributes."""
    key = field["archive_key"]
    value = getattr(employee, key, None) if key in ("number", "name", "department", "job", "hire_date", "status", "employment_type", "manager") else employee.details.get(key)
    return str(value) if value is not None else ""


def normalized(field, value):
    """Report format errors beside the approved field name."""
    try:
        return validate_value(field, value)
    except ValueError as error:
        raise HTTPException(422, f"「{field['label']}」{error}") from error


def word_values(values):
    """Use the Chinese calendar notation of the offer document for reporting dates."""
    return {key: cn_date(date.fromisoformat(value)) if key == "报到日期" and value else value for key, value in values.items()}


def reject_residue(lines, residue, expected_values=()):
    """Reject remaining placeholders and recognized old values outside reviewed fixed content."""
    if any("{{" in text or "}}" in text for text in lines):
        raise HTTPException(422, "成品还有未处理的占位符，请检查模板版本")
    salt = residue.get("salt", "")
    known = residue.get("values", [])
    by_length = {}
    for item in known:
        by_length.setdefault(item["length"], {})[item["hash"]] = item["fixed"]
    for text in expected_values:
        for length, limits in by_length.items():
            for start in range(len(text) - length + 1):
                digest = sha256((salt + text[start:start + length]).encode()).hexdigest()
                if digest in limits:
                    limits[digest] += 1
    for length, limits in by_length.items():
        occurrences = {digest: 0 for digest in limits}
        for text in lines:
            for start in range(len(text) - length + 1):
                digest = sha256((salt + text[start:start + length]).encode()).hexdigest()
                if digest in limits:
                    occurrences[digest] += 1
                    if occurrences[digest] > limits[digest]:
                        raise HTTPException(422, "成品可能含有旧原件中的个人信息，请检查模板")


class Documents:
    """Own preview binding, access checks, protected retention, and final Word delivery."""

    def __init__(self, workbench):
        self.store = workbench.store
        self.max_file_size = workbench.max_file_size

    def search(self, db, keyword, category, *, can_recognize=False, for_draft=False):
        """List approved Word templates and show catalog matches awaiting field review."""
        onboarding_contract = keyword in ("入职合同", "入职劳动合同")
        rows = db.execute("""SELECT t.id,t.title,t.category,t.usage,v.version,f.fields,f.has_images FROM templates t
            JOIN template_versions v ON v.template_id=t.id AND v.version=(
                SELECT max(version) FROM template_versions WHERE template_id=t.id)
            LEFT JOIN template_field_sets f ON f.template_id=t.id AND f.version=v.version
            WHERE t.extension='docx' AND (?='' OR t.category=?)
            AND (?='' OR instr(lower(t.title || ' ' || t.usage || ' ' || t.category),lower(?))>0
                 OR (? AND t.category='入职' AND instr(t.title,'劳动合同')>0 AND instr(t.title,'签收')=0))
            ORDER BY f.fields IS NULL,t.title,t.id LIMIT 25""", (category, category, keyword, keyword, onboarding_contract))
        ready, unreviewed = [], []
        for row in rows:
            item = {key: row[key] for key in ("id", "title", "category", "usage", "version")}
            if for_draft:
                ready.append(item)
                continue
            if row["fields"] is not None:
                ready.append({**item, "fields": [field["label"] for field in json.loads(row["fields"])],
                              "has_images": bool(row["has_images"])})
                continue
            if can_recognize:
                item["review_href"] = "/?panel=hr-workbench&templates=1&recognize=" + quote(row["id"], safe="")
            unreviewed.append(item)
        result = {"items": ready}
        if unreviewed:
            result["unreviewed_templates"] = unreviewed
            result["catalog_href"] = "/?panel=hr-workbench&templates=1"
        return result

    def create(self, db, request, actor):
        """Read one approved template and resolve the explicitly selected person type."""
        template = require_template(db, request.template_id)
        fields, _, has_images = field_set(db, template.id, template.version)
        sensitive = any(field["sensitive"] for field in fields)
        self.require_access(actor, sensitive, template.category if request.subject == "employee" else None)
        employee = None
        if request.subject == "employee":
            employee = find_employee(db, request.by, request.identifier)
            if employee is None:
                raise HTTPException(422, "未找到现有员工，请核对工号")
        field_map = {field["key"]: field for field in fields}
        for key in request.provided_fields:
            if key == "姓名" and request.subject == "candidate" and key not in field_map:
                continue
            if key not in field_map or field_map[key]["sensitive"] or field_map[key]["source"] == "derived":
                raise HTTPException(422, "只能提供本模板的非敏感输入字段")
        values, sources = {}, {}
        for key, field in field_map.items():
            archived = archive_value(employee, field) if employee and field["source"] == "archive" else ""
            if archived:
                values[key] = normalized(field, archived)
                sources[key] = "archive"
            elif key in request.provided_fields:
                values[key] = normalized(field, request.provided_fields[key])
                sources[key] = "conversation"
            else:
                values[key], sources[key] = "", "manual"
        draft = {"request": request.model_dump(), "template_id": template.id, "template_version": template.version,
                 "title": template.title, "category": template.category, "subject": request.subject,
                 "employee_id": employee.id if employee else None, "employee_revision": employee.revision if employee else None,
                 "employee_name": employee.name if employee else None, "fields": fields, "sensitive": sensitive,
                 "has_images": has_images, "values": values, "sources": sources,
                 "subject_name": request.provided_fields.get("姓名", "") if not employee else ""}
        return self.render(db, draft, employee, False)

    def create_batch(self, db, request, actor):
        """Prepare all candidate and employee previews under one reviewed template version."""
        children = [self.create(db, DocumentRequest(template_id=request.template_id, **person.model_dump()), actor)
                    for person in request.people]
        employee_ids = [child["employee_id"] for child in children if child["employee_id"]]
        if len(employee_ids) != len(set(employee_ids)):
            raise HTTPException(422, "同一员工只能在一个批次中出现一次")
        self.check_batch_size(children)
        return {"request": request.model_dump(), "batch": children, "sensitive": any(child["sensitive"] for child in children),
                "category": children[0]["category"] if any(child["employee_id"] for child in children) else None}

    @staticmethod
    def check_batch_size(children):
        """Bound the total size of encrypted previews for a single review."""
        if sum(len(child["word"]) for child in children) > 4 * ((MAX_BATCH_PREVIEW_BYTES + 2) // 3):
            raise HTTPException(413, "批量 Word 超过审核容量，请拆成较小批次")

    @staticmethod
    def require_access(actor, sensitive, category=None):
        """Check both field protection and the employee archive category, when applicable."""
        if sensitive and not actor.view_sensitive:
            raise HTTPException(403, "当前账号无权查看此文档的敏感字段")
        if category and not can_read_employee_material(actor, category, sensitive=sensitive):
            raise HTTPException(403, "当前账号无权向该材料分类归档")

    def conflict(self, db, draft):
        """Identify changes that invalidate the reviewed Word bytes."""
        try:
            template = require_template(db, draft["template_id"])
        except MissingRecord:
            return "template"
        if template.version != draft["template_version"]:
            return "template"
        if draft["employee_id"]:
            row = db.execute("SELECT revision,voided_at FROM employees WHERE id=?", (draft["employee_id"],)).fetchone()
            if row is None or row["voided_at"] or row["revision"] != draft["employee_revision"]:
                return "target"
        return None

    def revise(self, db, draft, form):
        """Apply the card's field edits and image selection to a new review version."""
        field_map = {field["key"]: field for field in draft["fields"]}
        values, sources = dict(draft["values"]), dict(draft["sources"])
        for key, value in form.values.items():
            field = field_map.get(key)
            if field is None or (key == "姓名" and draft["employee_id"]):
                raise HTTPException(422, "该字段不能在此处修改")
            values[key], sources[key] = normalized(field, value), "manual"
        employee = None
        subject_name = draft["subject_name"]
        if draft["employee_id"]:
            employee = employee_record(db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE id=?",
                                                  (draft["employee_id"],)).fetchone())
        elif form.subject_name is not None:
            subject_name = form.subject_name
        return self.render(db, {**draft, "values": values, "sources": sources, "subject_name": subject_name},
                           employee, form.include_images)

    def render(self, db, draft, employee, include_images):
        """Store the exact preview and return data for the protected card."""
        _, source = read_template_file(db, draft["template_id"], draft["template_version"])
        values = draft["values"]
        for field in draft["fields"]:
            if field["source"] == "derived":
                key = field["key"]
                if draft["sources"][key] != "manual" or not values[key]:
                    values[key], draft["sources"][key] = derived_value(key, values, employee), "derived"
        missing = [field["key"] for field in draft["fields"] if field["required"] and not values[field["key"]]]
        include_images = include_images and draft["has_images"]
        try:
            if not include_images and draft["has_images"]:
                source, _ = checked_package(source, keep_images=False)
            parts = tuple(dict.fromkeys(part for part, _, _ in paragraphs(source) if part != DOCUMENT_XML))
            lines, word = render_proof(source, word_values(values), required_fields=frozenset(values), extra_parts=parts, highlight_missing=True)
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        if len(word) > self.max_file_size:
            raise HTTPException(413, "生成的 Word 超过文件大小限制")
        subject_name = values.get("姓名", draft["subject_name"])
        if not draft["employee_id"] and not subject_name:
            missing = list(dict.fromkeys([*missing, "姓名"]))
        return {**draft, "subject_name": subject_name, "missing": missing, "include_images": include_images,
                "word": b64encode(word).decode("ascii"),
                "sha256": sha256(word).hexdigest(), "preview": [] if draft["sensitive"] else lines[:60]}

    def execute(self, db, row, draft, actor, *, ordinal=0):
        """Verify and deliver the reviewed bytes atomically with their audit and receipt."""
        if draft["missing"]:
            raise HTTPException(422, "请填写所有必填字段再确认")
        contents = b64decode(draft["word"])
        if sha256(contents).hexdigest() != draft["sha256"]:
            raise HTTPException(409, "Word 预览发生变化，请重新生成")
        _, residue, _ = field_set(db, draft["template_id"], draft["template_version"])
        if residue.get("values"):
            _, template = read_template_file(db, draft["template_id"], draft["template_version"])
            template_lines = [text for _, _, text in paragraphs(template)]
            reject_residue([PLACEHOLDER.sub("", text) for text in template_lines], residue)
            rendered = word_values(draft["values"])
            expected_values = [rendered[match[1]] for text in template_lines for match in PLACEHOLDER.finditer(text)]
        else:
            expected_values = ()
        reject_residue([text for _, _, text in paragraphs(contents)], residue, expected_values)
        document_id = uuid4().hex
        created = datetime.now(UTC)
        employee_id = draft["employee_id"]
        filename = document_filename(draft["title"], ordinal)
        archive = None
        expires_at = None
        if employee_id:
            material, _ = self.store.archive_file(
                db, FileDraft(filename, draft["category"], WORD_MIME, contents, employee_id, "AI 模板生成", draft["sensitive"]),
                actor, action="hr.document.archive", details={"review_id": row["id"]})
            archive = material.id
            href = f"/hr-archive/api/employees/{employee_id}/materials/{archive}/file?download=1"
        else:
            expires_at = month_expiry(created.astimezone(LOCAL_TIME))
            href = "/hr-archive" + DOWNLOAD_ROOT + "/" + document_id
        db.execute("""INSERT INTO hr_generated_documents
                (id,review_id,item_index,template_id,template_version,employee_id,archive_document_id,subject_name,contents,
                 sha256,sensitive,created_by,created_at,expires_at)
                VALUES (?,?,?,?,?,?,?,CASE WHEN ? IS NULL THEN NULL ELSE hr_encrypt(?) END,
                        CASE WHEN ? IS NULL THEN NULL ELSE hr_encrypt(?) END,?,?,?,?,?)""",
                   (document_id, row["id"], ordinal, draft["template_id"], draft["template_version"], employee_id, archive,
                    None if employee_id else draft["subject_name"], draft["subject_name"],
                    None if employee_id else contents, contents, draft["sha256"], draft["sensitive"], actor.id,
                    created.isoformat(), expires_at))
        record_audit(db, actor, "hr.document.generate", row["id"], draft["title"],
                     {"document_id": document_id, "employee_id": employee_id, "template_id": draft["template_id"],
                      "template_version": draft["template_version"], "sha256": draft["sha256"]})
        return {"count": 1, "executed_by": actor.name, "executed_at": now_text(),
                "audit_href": "/hr-archive/api/workbench/audit?q=" + row["id"],
                "workbench_href": "/?panel=hr-workbench&templates=1", "documents": [{"name": filename, "href": href, "expires_at": expires_at}],
                "document_expires_at": expires_at}

    def register_download(self, app, workbench):
        """Serve a retained candidate Word only to its creator with the current required grant."""
        @app.get(DOWNLOAD_ROOT + "/{document_id}")
        def download(document_id: str, request: Request):
            actor = workbench.require_actor(request)
            with self.store.connection() as db:
                row = db.execute("""SELECT g.sha256,g.sensitive,g.item_index,t.title FROM hr_generated_documents g
                    JOIN templates t ON t.id=g.template_id WHERE g.id=? AND g.created_by=? AND g.expires_at>?""",
                                 (document_id, actor.id, int(time()))).fetchone()
                if row is None:
                    raise MissingRecord
                self.require_access(actor, row["sensitive"])
                contents = db.execute("SELECT hr_decrypt(contents) FROM hr_generated_documents WHERE id=?", (document_id,)).fetchone()[0]
                if sha256(contents).hexdigest() != row["sha256"]:
                    raise StorageError("Generated Word content does not match its approved fingerprint")
                return word_response(contents, document_filename(row["title"], row["item_index"]))
