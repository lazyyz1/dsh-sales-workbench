"""Fill identifiable Word slots and deliver private drafts without a review card."""

from datetime import date, datetime
from hashlib import sha256
from html import escape
from io import BytesIO
import json
import re
from time import time
from uuid import uuid4
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

from fastapi import File, Form, HTTPException, Request, UploadFile
from fastapi.responses import HTMLResponse

from contract_word import BLANK
from document_files import read_upload
from employment_proof import PLACEHOLDER, WORD_NS, InvalidProofTemplate, WordParagraph, cn_date
from hr_ai_documents import (WORD_MIME, archive_value, document_filename, month_expiry, reject_residue, word_response, word_values)
from hr_ai_onboarding import find_employee
from local_store import FileDraft, MissingRecord, can_read_employee_material, read_template_file, record_audit, require_active_employee
from storage import StorageError
from template_fields import FIELD_ALIASES, TemplateField, derived_value, field_definition, validate_value
from template_word import checked_package, paragraphs
from workbench import LOCAL_TIME

DRAFT_PATH = "/api/workbench/word-drafts"
ALIASES = {**FIELD_ALIASES, "乙方姓名": "姓名", "乙方岗位": "岗位", "住址": "现居住地址",
           "紧急联系人": "主要紧急联系人姓名", "所属部门/业务方向": "部门"}
CONTACT = TemplateField("电话/邮箱", "archive", "mobile", sensitive=True)
MANAGER = TemplateField("直属汇报人", "archive", "manager")
PROBATION = TemplateField("试用期", "archive", "probation_months")
EXTRA_FIELDS = {field.key: field for field in (CONTACT, MANAGER, PROBATION)}
LABELS = "|".join(map(re.escape, sorted(ALIASES.keys() | EXTRA_FIELDS.keys(), key=len, reverse=True)))
BLANK_SLOT = re.compile(r"[_＿﹏]{2,}|[.．·…]{3,}|【[ \t]*】")
INLINE_SLOT = re.compile(rf"(?:^|[\s，,。；;、（(])(?P<label>{LABELS})[ \t]*(?:[:：]|为)[ \t]*(?P<blank>{BLANK_SLOT.pattern})")
DATE_BLANK = r"[_＿]{2,}\s*年\s*[_＿]{2,}\s*月\s*[_＿]{2,}\s*日"
CONTRACT_RANGE = re.compile(rf"(?P<start>{DATE_BLANK})\s*(?:起\s*)?至\s*(?P<end>{DATE_BLANK})")
PROBATION_MONTHS = re.compile(r"^\s*([_＿]{2,})\s*个月")
PERSON_LABELS = "姓名|乙方姓名|身份证号码|证件号|手机号码|个人邮箱|家庭住址|住址|银行卡号"
PERSON_VALUE = re.compile(r"(?:[A-Za-z0-9_.%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?<![0-9A-Za-z])(?:1[3-9]\d{9}|\d{17}[\dXx]|\d{15,19})(?![0-9A-Za-z]))")
FILLED_GREETING = re.compile(r"尊敬的\s*[\u3400-\u9fff·]{1,12}(?:先生|女士)\s*(?:[:：]|$)")
FILLED_PERSON = re.compile(rf"^\s*(?:{PERSON_LABELS})\s*[:：]\s*([^_＿﹏\s]+)\s*$")


def word_children(element, tag):
    """Find direct Word children without crossing nested rows."""
    return [child for child in element.childNodes if child.namespaceURI == WORD_NS and child.localName == tag]


def is_blank(text):
    """Identify an editor-visible unfilled field."""
    return not text.strip() or bool(re.fullmatch(BLANK, text.strip()))


def word_lines(word):
    """Read bounded Word text for the archive preview."""
    with ZipFile(BytesIO(word)) as package:
        entries = package.infolist()
        if len(entries) > 200 or sum(entry.file_size for entry in entries) > 40 * 1024 * 1024:
            raise InvalidProofTemplate("Word 内容过大，请精简后重试")
    return [text for _, _, text in paragraphs(word) if text.strip()]


def fill_word(source, get_value, *, has_field_set, include_images, residue):
    """Fill placeholders and clear blank slots while preserving the original formatting."""
    before, used = [], set()
    labels = ALIASES.keys() | EXTRA_FIELDS.keys()

    def value(label):
        field = ALIASES.get(label, label)
        result = get_value(field)
        if result:
            used.add(field)
        return result

    def put_blank(element, text):
        document = element.ownerDocument
        prefix = f"{element.prefix}:" if element.prefix else ""
        run = document.createElementNS(WORD_NS, prefix + "r")
        contents = document.createElementNS(WORD_NS, prefix + "t")
        contents.appendChild(document.createTextNode(text))
        run.appendChild(contents)
        element.appendChild(run)

    def edit(part, document):
        table_slots = {}
        table_ranges = set()
        table_probation = set()
        for row in document.getElementsByTagNameNS(WORD_NS, "tr"):
            cells = word_children(row, "tc")
            for label_cell, value_cell in zip(cells, cells[1:]):
                label_parts, parts = word_children(label_cell, "p"), word_children(value_cell, "p")
                if len(label_parts) != 1 or len(parts) != 1:
                    continue
                label = WordParagraph(label_parts[0]).text.strip().rstrip("：:").strip()
                if label == "合同期限":
                    table_ranges.add(id(parts[0]))
                if label == "试用期":
                    table_probation.add(id(parts[0]))
                if label not in labels:
                    continue
                text = WordParagraph(parts[0]).text
                if (not has_field_set and re.fullmatch(PERSON_LABELS, label)
                    and not is_blank(text) and not PLACEHOLDER.search(text)):
                    raise InvalidProofTemplate("模板的个人资料栏已有内容，请换用空白 Word 原件")
                if is_blank(text):
                    table_slots[id(parts[0])] = label
        for element in document.getElementsByTagNameNS(WORD_NS, "p"):
            paragraph = WordParagraph(element)
            text = paragraph.text
            explicit = list(PLACEHOLDER.finditer(text))
            before.append(PLACEHOLDER.sub("", text))
            if not has_field_set:
                remaining = PLACEHOLDER.sub("", text)
                if PERSON_VALUE.search(remaining) or FILLED_GREETING.search(remaining) or FILLED_PERSON.fullmatch(remaining):
                    raise InvalidProofTemplate("模板包含已填写的个人资料，请换用空白 Word 原件")
            edits = [(*match.span(), value(match[1])) for match in explicit]
            for match in INLINE_SLOT.finditer(text):
                if filled := value(match["label"]):
                    edits.append((*match.span("blank"), filled))
            if id(element) in table_ranges or re.search(r"本合同(?:为|期限|自)", text):
                if period := CONTRACT_RANGE.search(text):
                    for slot, field in (("start", "合同开始日期"), ("end", "合同到期日期")):
                        if filled := value(field):
                            edits.append((*period.span(slot), cn_date(date.fromisoformat(filled))))
            if id(element) in table_probation and (months := PROBATION_MONTHS.match(text)):
                if filled := value("试用期"):
                    edits.append((*months.span(1), filled))
            if label := table_slots.get(id(element)):
                if filled := value(label):
                    if text:
                        start = len(text) - len(text.lstrip())
                        span = (start, len(text.rstrip())) if text.strip() else (0, len(text))
                        edits.append((*span, filled))
                    else:
                        put_blank(element, filled)
            paragraph.replace(edits)

    word, _ = checked_package(source, keep_images=include_images, edit=edit, preserve_pagination=True)
    reject_residue(before, residue)
    return word, used


class WordDrafts:
    """Store directly generated Word files with account-scoped downloads."""

    def __init__(self, workbench):
        self.store = workbench.store
        self.max_file_size = workbench.max_file_size

    def produce(self, db, source, person, actor, approved, include_images):
        """Prepare one document from known employee values and leave the remaining places blank."""
        employee = None
        if person.subject == "employee":
            employee = find_employee(db, person.by, person.identifier)
            if employee is None:
                raise HTTPException(422, "未找到员工，请核对姓名或工号")
        fields = {field["key"]: field for field in json.loads(approved["fields"])} if approved else {}
        known = {}
        sensitive_fields = set()
        available_fields = {}

        def field_for(key):
            if key in fields:
                return fields[key]
            return (EXTRA_FIELDS.get(key) or field_definition(key)).view()

        def get_value(key):
            field = field_for(key)
            if field["sensitive"]:
                sensitive_fields.add(key)
                if not actor.view_sensitive:
                    return ""
            if key in known:
                return known[key]
            raw = ""
            if employee and field["source"] == "archive":
                raw = archive_value(employee, field)
            if not raw and not field["sensitive"]:
                raw = person.provided_fields.get(key, "")
            if field["source"] == "derived":
                inputs = {name: get_value(name) for name in ("性别", "报到日期", "入职日期", "薪资")}
                derived_employee = employee if actor.view_sensitive or key != "称谓" else None
                raw = derived_value(key, inputs, derived_employee)
            try:
                normalized = validate_value(field, raw.strip())
            except ValueError:
                normalized = ""
            known[key] = normalized if not re.search(r"[\x00-\x1f\ufffe\uffff]", normalized) else ""
            return known[key]

        def display_value(key):
            field = field_for(key)
            if not field["sensitive"] or actor.view_sensitive:
                available_fields[key] = field
            return word_values({key: get_value(key)})[key]

        try:
            word, used = fill_word(source, display_value, has_field_set=bool(approved), include_images=include_images,
                                   residue=json.loads(approved["residue_hashes"]) if approved else {})
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        if len(word) > self.max_file_size:
            raise HTTPException(413, "生成的 Word 超过文件大小限制")
        edits = {"values": {key: known[key] for key in used},
                 "fields": [available_fields[key] for key in available_fields if key not in used],
                 "include_images": include_images}
        return word, bool(used & sensitive_fields), employee.id if employee else None, edits

    def generate(self, db, proposal, command, actor, people):
        """Generate the selected batch once and keep its files ready for download."""
        request_hash = sha256(json.dumps(command.model_dump(), sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        rows = db.execute("""SELECT g.*,t.title,t.category FROM hr_word_drafts g JOIN templates t ON t.id=g.template_id
                             WHERE session_id=? AND turn=? ORDER BY item_index""", (proposal.session_id, proposal.turn)).fetchall()
        if rows:
            if any(row["actor_id"] != actor.id or row["request_hash"] != request_hash for row in rows):
                raise HTTPException(409, "当前轮次已生成另一批 Word，请另发一条生成请求")
            if any(row["expires_at"] <= time() for row in rows):
                raise HTTPException(409, "Word 下载已过期，请重新生成")
            if any(row["sensitive"] for row in rows) and not actor.view_sensitive:
                raise HTTPException(403, "当前账号无权下载此草稿")
            return {"documents": [draft_link(row["id"], row["title"], row["item_index"], self.can_archive(db, actor,
                row["employee_id"], row["title"], row["category"], row["sensitive"])) for row in rows]}
        template, source = read_template_file(db, command.template_id, None)
        if template.extension != "docx":
            raise HTTPException(422, "请从模板库选择可编辑的 Word 文件")
        approved = db.execute("""SELECT fields,residue_hashes,has_images FROM template_field_sets
                                WHERE template_id=? AND version=?""", (template.id, template.version)).fetchone()
        include_images = bool(command.include_images and approved and approved["has_images"])
        expires = month_expiry(datetime.now(LOCAL_TIME))
        links = []
        for index, person in enumerate(people, 1):
            item = index if len(people) > 1 else 0
            word, sensitive, employee, edits = self.produce(db, source, person, actor, approved, include_images)
            identifier = uuid4().hex
            fingerprint = sha256(word).hexdigest()
            db.execute("""INSERT INTO hr_word_drafts
                (id,session_id,turn,item_index,request_hash,actor_id,template_id,template_version,contents,sha256,sensitive,expires_at,employee_id,edit_state)
                VALUES (?,?,?,?,?,?,?,?,hr_encrypt(?),?,?,?,?,hr_encrypt(?))""",
                       (identifier, proposal.session_id, proposal.turn, item, request_hash, actor.id, template.id,
                        template.version, word, fingerprint, sensitive, expires, employee, json.dumps(edits, ensure_ascii=False)))
            record_audit(db, actor, "hr.document.draft", identifier, template.title,
                         {"employee_id": employee, "template_id": template.id, "template_version": template.version, "sha256": fingerprint})
            links.append(draft_link(identifier, template.title, item,
                                    self.can_archive(db, actor, employee, template.title, template.category, sensitive)))
        return {"documents": links}

    @staticmethod
    def can_archive(db, actor, employee, title, category, sensitive):
        """Expose archive controls only for an active employee the recipient can archive to."""
        return bool(employee and can_read_employee_material(actor, draft_category(title, category), sensitive=bool(sensitive))
                    and db.execute("SELECT 1 FROM employees WHERE id=? AND voided_at IS NULL", (employee,)).fetchone())

    def read_draft(self, db, actor, draft_id):
        """Read the private draft and verify ownership, grants and stored bytes."""
        row = db.execute("""SELECT g.sha256,g.sensitive,g.item_index,t.title FROM hr_word_drafts g
                             JOIN templates t ON t.id=g.template_id WHERE g.id=? AND actor_id=? AND expires_at>?""",
                         (draft_id, actor.id, int(time()))).fetchone()
        if row is None:
            raise MissingRecord
        if row["sensitive"] and not actor.view_sensitive:
            raise HTTPException(403, "当前账号无权下载此草稿")
        contents = db.execute("SELECT hr_decrypt(contents) FROM hr_word_drafts WHERE id=?", (draft_id,)).fetchone()[0]
        if sha256(contents).hexdigest() != row["sha256"]:
            raise StorageError("Word draft does not match its saved fingerprint")
        return document_filename(row["title"], row["item_index"]), contents

    def register_download(self, app, workbench):
        """Send draft bytes only to their creator under the current account's grants."""
        @app.get(DRAFT_PATH + "/{draft_id}")
        def download(draft_id: str, request: Request):
            actor = workbench.require_actor(request)
            with self.store.connection() as db:
                name, contents = self.read_draft(db, actor, draft_id)
            return word_response(contents, name)

        @app.get(DRAFT_PATH + "/{draft_id}/preview")
        def draft_preview(draft_id: str, request: Request, download: bool = False):
            with self.store.connection() as db:
                name, word = self.read_draft(db, workbench.require_actor(request), draft_id)
            return word_response(word, name) if download else document_preview(word, name)

        @app.get(DRAFT_PATH + "/{draft_id}/archive")
        def archive_form(draft_id: str, request: Request):
            actor = workbench.require_actor(request)
            with self.store.connection() as db:
                row, category = self.archive_target(db, actor, draft_id)
                edit_state = self.edit_state(db, draft_id)
                employee = db.execute("SELECT json_extract(profile,'$.name') FROM employees WHERE id=?", (row["employee_id"],)).fetchone()[0]
                fields = [{key: item[key] for key in ("key", "label", "format", "sensitive")} for item in edit_state.get("fields", [])
                          if actor.view_sensitive or not item["sensitive"]]
                return {"name": document_filename(row["title"], row["item_index"]), "employee": employee, "category": category,
                        "fields": fields, "download_href": draft_link(draft_id, row["title"], row["item_index"])["href"]}

        @app.post(DRAFT_PATH + "/{draft_id}/archive")
        def archive_from_form(draft_id: str, request: Request, preview_id: str = Form(), version: int = Form(),
                              values: str = Form("{}"), file: UploadFile | None = File(None)):
            actor = workbench.require_actor(request)
            try:
                fields = json.loads(values)
            except ValueError as error:
                raise HTTPException(422, "请重新提交录入内容") from error
            if not isinstance(fields, dict) or len(fields) > 200 or any(not isinstance(value, str) or len(value) > 1000 for value in fields.values()):
                raise HTTPException(422, "请核对录入内容")
            uploaded = None
            if file and file.filename:
                if fields:
                    raise HTTPException(422, "请选择网页补填或上传补填版 Word")
                _, extension, uploaded = read_upload(file, self.max_file_size)
                if extension != "docx":
                    raise HTTPException(415, "请上传 DOCX 文件")
            with self.store.connection(write=True) as db:
                current_actor = workbench.require_actor(request)
                if current_actor.id != actor.id:
                    raise HTTPException(403, "当前登录账号已变化")
                self.preview_record(db, current_actor, draft_id, preview_id)
                review = db.execute("""SELECT id,version,hr_decrypt(payload) AS payload FROM hr_ai_reviews
                    WHERE actor_id=? AND kind='word_archive' AND status='pending' AND expires_at>?
                    AND json_extract(hr_decrypt(payload),'$.id')=?""", (actor.id, time(), preview_id)).fetchone()
                if review is None or review["version"] != version:
                    raise HTTPException(409, "审核卡已更新，请重新查看")
                previous = json.loads(review["payload"])
                entered = {} if uploaded is not None else {**previous.get("entered_fields", {}), **fields}
                updated = self.prepare_archive(db, current_actor, draft_id, fields=entered, uploaded=uploaded)
                db.execute("UPDATE hr_ai_reviews SET version=version+1,payload=hr_encrypt(?) WHERE id=?",
                           (json.dumps({**previous, **updated, "entered_fields": entered}, ensure_ascii=False), review["id"]))
                self.cancel_archive(db, current_actor, draft_id, preview_id)
                return updated

        @app.get(DRAFT_PATH + "/{draft_id}/archive/{preview_id}/preview")
        def archive_preview(draft_id: str, preview_id: str, request: Request, download: bool = False):
            with self.store.connection() as db:
                row, preview = self.preview_record(db, workbench.require_actor(request), draft_id, preview_id)
                word = self.preview_bytes(db, preview)
                name = document_filename(row["title"], row["item_index"])
            return word_response(word, name) if download else document_preview(word, name)

    def archive_target(self, db, actor, identifier):
        """Resolve a draft held by the signed-in recipient and its original employee."""
        row = db.execute("""SELECT g.*,t.title,t.category FROM hr_word_drafts g JOIN templates t ON t.id=g.template_id
                             WHERE g.id=? AND g.actor_id=? AND g.expires_at>?""", (identifier, actor.id, int(time()))).fetchone()
        if row is None:
            raise MissingRecord
        if not row["employee_id"]:
            raise HTTPException(422, "这份草稿未关联员工档案，可先下载留存")
        require_active_employee(db, row["employee_id"])
        category = draft_category(row["title"], row["category"])
        if not can_read_employee_material(actor, category, sensitive=bool(row["sensitive"])):
            raise HTTPException(403, "当前账号无权保存这类员工资料")
        return row, category

    def edit_state(self, db, identifier):
        """Read the encrypted field snapshot when the draft supports in-page entry."""
        row = db.execute("SELECT hr_decrypt(edit_state) FROM hr_word_drafts WHERE id=? AND edit_state IS NOT NULL", (identifier,)).fetchone()
        return json.loads(row[0]) if row else {}

    def prepare_archive(self, db, actor, identifier, *, fields=None, uploaded=None):
        """Freeze the selected document for review before any archive write."""
        row, category = self.archive_target(db, actor, identifier)
        mode = "draft"
        sensitive = bool(row["sensitive"])
        if uploaded is not None:
            word, mode = uploaded, "uploaded"
        elif fields:
            state = self.edit_state(db, identifier)
            editable = {item["key"]: item for item in state.get("fields", []) if actor.view_sensitive or not item["sensitive"]}
            if not fields.keys() <= editable.keys():
                raise HTTPException(422, "只能填写此草稿显示的空白字段")
            values = dict(state["values"])
            for key, entered in fields.items():
                try:
                    cleaned = validate_value(editable[key], entered.strip())
                    if re.search(r"[\x00-\x1f\ufffe\uffff]", cleaned):
                        raise ValueError("请输入单行文字")
                except ValueError as error:
                    raise HTTPException(422, f"「{key}」{error}") from error
                values[key] = cleaned
                sensitive = sensitive or bool(cleaned and editable[key]["sensitive"])
            _, source = read_template_file(db, row["template_id"], row["template_version"])
            approved = db.execute("SELECT residue_hashes FROM template_field_sets WHERE template_id=? AND version=?",
                                  (row["template_id"], row["template_version"])).fetchone()
            try:
                word, _ = fill_word(source, lambda key: word_values({key: values.get(key, "")})[key],
                                    has_field_set=bool(approved), include_images=state["include_images"],
                                    residue=json.loads(approved[0]) if approved else {})
            except InvalidProofTemplate as error:
                raise HTTPException(422, str(error)) from error
            mode = "entered"
        else:
            word = db.execute("SELECT hr_decrypt(contents) FROM hr_word_drafts WHERE id=?", (identifier,)).fetchone()[0]
            if sha256(word).hexdigest() != row["sha256"]:
                raise StorageError("Word draft does not match its saved fingerprint")
        if len(word) > self.max_file_size:
            raise HTTPException(413, "Word 超过文件大小限制")
        try:
            lines = word_lines(word)
        except (InvalidProofTemplate, BadZipFile, ExpatError, KeyError) as error:
            raise HTTPException(422, "无法读取 Word 内容，请另存为 DOCX 再上传") from error
        if uploaded is not None:
            sensitive = sensitive or any(PERSON_VALUE.search(text) for text in lines)
            if not can_read_employee_material(actor, category, sensitive=sensitive):
                raise HTTPException(403, "当前账号无权保存此补填文件")
        preview = uuid4().hex
        db.execute("""INSERT INTO hr_word_archive_previews (id,draft_id,contents,sha256,sensitive,mode,expires_at)
                      VALUES (?,?,hr_encrypt(?),?,?,?,?)""",
                   (preview, identifier, word, sha256(word).hexdigest(), sensitive, mode, row["expires_at"]))
        return self.archive_preview_view(db, row, preview, category)

    def archive_preview_view(self, db, draft, preview, category):
        """Name the employee and expose the protected preview for this exact document."""
        employee = db.execute("SELECT json_extract(profile,'$.name') FROM employees WHERE id=?", (draft["employee_id"],)).fetchone()[0]
        return {"id": preview, "draft_id": draft["id"], "employee": employee, "category": category,
                "name": document_filename(draft["title"], draft["item_index"]), "expires_at": draft["expires_at"],
                "preview_href": f"/hr-archive{DRAFT_PATH}/{draft['id']}/archive/{preview}/preview"}

    def preview_record(self, db, actor, identifier, preview_id):
        """Verify draft ownership and permission to view the frozen Word."""
        row, category = self.archive_target(db, actor, identifier)
        preview = db.execute("SELECT * FROM hr_word_archive_previews WHERE id=? AND draft_id=? AND expires_at>?",
                             (preview_id, identifier, int(time()))).fetchone()
        if preview is None:
            raise HTTPException(404, "保存审核已失效，请重新发起")
        if not can_read_employee_material(actor, category, sensitive=bool(preview["sensitive"])):
            raise HTTPException(403, "当前账号无权查看待保存的文件")
        return row, preview

    def preview_bytes(self, db, preview):
        """Return exactly the document covered by the review fingerprint."""
        word = db.execute("SELECT hr_decrypt(contents) FROM hr_word_archive_previews WHERE id=?", (preview["id"],)).fetchone()[0]
        if sha256(word).hexdigest() != preview["sha256"]:
            raise StorageError("Word archive preview does not match its saved fingerprint")
        return word

    def cancel_archive(self, db, actor, identifier, preview_id):
        """Discard an unapplied approval preview."""
        _, preview = self.preview_record(db, actor, identifier, preview_id)
        if not preview["receipt"]:
            db.execute("DELETE FROM hr_word_archive_previews WHERE id=?", (preview_id,))

    def confirm_archive(self, db, actor, identifier, preview_id):
        """Archive the reviewed bytes and store their reusable receipt."""
        row, preview = self.preview_record(db, actor, identifier, preview_id)
        if preview["receipt"]:
            return json.loads(db.execute("SELECT hr_decrypt(receipt) FROM hr_word_archive_previews WHERE id=?",
                                         (preview_id,)).fetchone()[0])
        word = self.preview_bytes(db, preview)
        category = draft_category(row["title"], row["category"])
        filename = document_filename(row["title"], row["item_index"])
        material, duplicate = self.store.archive_file(db, FileDraft(filename, category, WORD_MIME, word,
            row["employee_id"], "AI 模板生成", bool(preview["sensitive"])), actor, action="hr.document.draft.archive",
            details={"draft_id": identifier, "mode": preview["mode"], "template_id": row["template_id"], "template_version": row["template_version"]})
        receipt = {"name": material.title, "category": material.category, "duplicate": duplicate,
                "href": f"/hr-archive/api/employees/{material.employee_id}/materials/{material.id}/file?download=1",
                "employee_href": f"/?panel=hr-workbench&library=active&employee={material.employee_id}"}
        db.execute("UPDATE hr_word_archive_previews SET receipt=hr_encrypt(?) WHERE id=?",
                   (json.dumps(receipt, ensure_ascii=False), preview_id))
        return receipt

    def archive_from_session(self, db, actor, session_id, identifier):
        """Resolve an explicit draft or the single file from the latest generation turn."""
        if identifier is not None:
            rows = db.execute("SELECT id,turn FROM hr_word_drafts WHERE session_id=? AND actor_id=? AND id=? AND expires_at>?",
                              (session_id, actor.id, identifier, int(time()))).fetchall()
        else:
            rows = db.execute("""SELECT id,turn FROM hr_word_drafts WHERE session_id=? AND actor_id=? AND expires_at>?
                AND turn=(SELECT MAX(turn) FROM hr_word_drafts WHERE session_id=? AND actor_id=? AND expires_at>?)""",
                              (session_id, actor.id, int(time()), session_id, actor.id, int(time()))).fetchall()
        if len(rows) != 1:
            raise HTTPException(409 if rows else 404,
                                "当前批次有多份草稿，请指定要保存的文件" if rows else "当前会话没有可保存的 Word 草稿")
        return rows[0]


def draft_category(title, category):
    """Route generated documents to existing employee materials categories."""
    if "合同" in title or "协议" in title:
        return "合同与协议"
    return {"入职": "入职材料", "离职": "离职交接", "日常证明": "在职材料"}.get(category, "其他")


def document_preview(word, name):
    """Display escaped Word text and offer the exact file for download."""
    filename = escape(name)
    try:
        blocks = "".join(f"<p>{escape(text)}</p>" for text in word_lines(word))
    except (InvalidProofTemplate, BadZipFile, ExpatError, KeyError) as error:
        raise HTTPException(422, "无法读取此 Word 文档") from error
    return HTMLResponse(f'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>{filename}</title>'
                        f'<meta name="viewport" content="width=device-width,initial-scale=1">'
                        f'<style>body{{font:1rem/1.6 system-ui;margin:2rem auto;max-width:52rem;padding:0 1rem;overflow-wrap:anywhere}}'
                        f'p{{white-space:pre-wrap}}</style><main><h1>{filename}</h1>'
                        f'<a href="?download=1">下载 Word</a>{blocks}</main></html>',
                        headers={"Cache-Control": "private, no-store"})


def draft_link(identifier, title, ordinal, can_archive=False):
    """Return a display name and protected relative URL for a saved Word draft."""
    href = "/hr-archive" + DRAFT_PATH + "/" + identifier
    return {"id": identifier, "name": document_filename(title, ordinal), "href": href,
            "preview_href": href + "/preview", "can_archive": can_archive}
