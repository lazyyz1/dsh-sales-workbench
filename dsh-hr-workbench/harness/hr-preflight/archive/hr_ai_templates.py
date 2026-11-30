"""Approve general-purpose Word fields and publish a reusable template version."""

from base64 import b64decode, b64encode
from hashlib import sha256
import json
import re
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from contract_word import PRIVATE_TEXT
from employment_proof import PLACEHOLDER, InvalidProofTemplate, WORD_NS, WordParagraph
from hr_ai_contract_templates import ContractTemplates, existing_destination, source_word
from hr_ai_documents import TEMPLATE_ID, field_set, reject_residue
from local_store import EMPLOYEE_COLUMNS, employee_record, read_template_file, require_template
from template_fields import FIELD_DEFINITIONS
from template_model import TemplateModel
from template_recognition import apply_decisions, recognize
from template_word import checked_package, paragraphs
from workbench import TEMPLATE_CATEGORIES


EDIT_TEXT = Annotated[str, StringConstraints(max_length=250, pattern=r"^[^{}\x00-\x1f]*$")]


class TemplateTextEdit(BaseModel):
    """Replace the one occurrence of a fixed Word fragment."""

    model_config = ConfigDict(extra="forbid")
    previous: EDIT_TEXT = Field(min_length=1)
    replacement: EDIT_TEXT


class TemplateVersionChange(BaseModel):
    """Edit fixed text or republish the bytes and field set of an approved older version."""

    model_config = ConfigDict(extra="forbid")
    template_id: TEMPLATE_ID
    expected_version: int = Field(ge=1, strict=True)
    edits: list[TemplateTextEdit] = Field(default_factory=list, max_length=10)
    restore_version: int | None = Field(default=None, ge=1, strict=True)

    @model_validator(mode="after")
    def one_change(self):
        """Require precisely one source of changes for the proposed new version."""
        if bool(self.edits) == (self.restore_version is not None):
            raise ValueError("请选择修改固定内容或恢复历史版本")
        if self.restore_version is not None and self.restore_version >= self.expected_version:
            raise ValueError("请选择早于当前版本的历史模板")
        return self


def edit_fixed_text(contents, edits, keep_images):
    """Apply unique, nonoverlapping changes outside placeholders in the original Word."""
    locations = {}
    lines = list(paragraphs(contents))
    for edit in edits:
        if not edit.previous.strip() or edit.previous == edit.replacement:
            raise HTTPException(422, "请输入有变化的固定原文和替换文字")
        if PRIVATE_TEXT.search(edit.replacement):
            raise HTTPException(422, "固定文字中含有疑似个人信息，请用审核字段填写")
        matches = [(part, index, match.start(), match.end()) for part, index, text in lines
                   for match in re.finditer(re.escape(edit.previous), text)
                   if not any(match.start() < slot.end() and slot.start() < match.end() for slot in PLACEHOLDER.finditer(text))]
        if len(matches) != 1:
            raise HTTPException(422, "每段待修改的固定原文须在当前模板中出现一次")
        part, index, start, end = matches[0]
        changes = locations.setdefault((part, index), [])
        if any(start < other_end and other_start < end for other_start, other_end, _ in changes):
            raise HTTPException(422, "同一处固定文字只能修改一次")
        changes.append((start, end, edit.replacement))

    def replace_text(part, document):
        for index, element in enumerate(document.getElementsByTagNameNS(WORD_NS, "p")):
            if change := locations.get((part, index)):
                WordParagraph(element).replace(change)

    return checked_package(contents, keep_images=keep_images, edit=replace_text)[0]


class DocumentTemplates(ContractTemplates):
    """Keep generic Word preparation and publication in the existing review lifecycle."""

    def __init__(self, workbench):
        super().__init__(workbench)
        self.model = TemplateModel()

    def prepare(self, db, form, actor):
        """Capture authorized source data and the destination version before recognition."""
        if form.category not in TEMPLATE_CATEGORIES:
            raise HTTPException(422, "请选择模板库中的分类")
        original, source, known = source_word(db, form, actor, self.upload_limit)
        if len(original) > self.upload_limit:
            raise HTTPException(413, "Word 原件超过可预览文件大小")
        target = existing_destination(db, form.title, form.category)
        if target and target.extension != "docx":
            raise HTTPException(409, "模板库已有同名非 Word 模板，请更换发布名称")
        if target and form.usage != target.usage:
            raise HTTPException(422, "发布新版本须沿用原模板用途")
        if source["kind"] == "document":
            employee = employee_record(db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE id=?",
                                                  (source["employee_id"],)).fetchone())
            for field in FIELD_DEFINITIONS.values():
                if field.source == "archive" and field.archive_key:
                    key = field.archive_key
                    value = employee.details.get(key) or getattr(employee, key, None)
                    if isinstance(value, str) and len(value) >= 2:
                        known.setdefault(field.key, set()).add(value)
        try:
            clean, images = checked_package(original, keep_images=True)
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        draft = {"title": form.title, "category": form.category, "usage": form.usage, "source": source,
                 "target": [target.id, target.version] if target else None, "source_sha256": sha256(original).hexdigest(),
                 "original": b64encode(clean).decode("ascii"), "image_count": images,
                 "word": None, "variables": {}, "missing": [], "cleaned": {}, "regions": []}
        return draft, known

    def recognize(self, draft, known):
        """Populate candidates without holding the workbench write transaction."""
        try:
            rows, candidates, model_status = recognize(b64decode(draft["original"]), known, self.model)
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        return {**draft, "paragraphs": rows, "candidates": candidates, "model_status": model_status}

    def approve(self, draft, decisions):
        """Bind choices to the exact original and render the approved template preview."""
        if not draft:
            raise HTTPException(422, "请先识别 Word 原件")
        try:
            word, fields, residue, has_images = apply_decisions(b64decode(draft["original"]), draft, decisions)
        except InvalidProofTemplate as error:
            raise HTTPException(422, str(error)) from error
        if len(word) > self.upload_limit:
            raise HTTPException(413, "生成的 Word 模板超过文件大小限制")
        return {**draft, "word": b64encode(word).decode("ascii"), "sha256": sha256(word).hexdigest(),
                "fields": fields, "residue": residue, "has_images": has_images,
                "variables": {field["key"]: 1 for field in fields},
                "decisions": decisions.model_dump(exclude_none=True)}

    def versions(self, db, template_id):
        """Return at most twenty versions with their Word generation approval states."""
        current = require_template(db, template_id)
        rows = db.execute("""SELECT v.version,v.updated_at,v.updated_by,f.fields IS NOT NULL AS approved
            FROM template_versions v LEFT JOIN template_field_sets f ON f.template_id=v.template_id AND f.version=v.version
            WHERE v.template_id=? ORDER BY v.version DESC LIMIT 20""", (template_id,))
        return {"id": current.id, "title": current.title, "current_version": current.version,
                "versions": [{**dict(row), "approved": bool(row["approved"])} for row in rows]}

    def propose_change(self, db, command):
        """Create a versioned preview without writing the selected template."""
        current = require_template(db, command.template_id)
        if current.version != command.expected_version:
            raise HTTPException(409, "模板版本已变化，请重新查询历史版本")
        source, original = read_template_file(db, current.id, command.restore_version)
        fields, residue, images = field_set(db, source.id, source.version)
        if command.edits:
            try:
                word = edit_fixed_text(original, command.edits, images)
            except InvalidProofTemplate as error:
                raise HTTPException(422, str(error)) from error
        else:
            word = original
        reject_residue([PLACEHOLDER.sub("", text) for _, _, text in paragraphs(word)], residue)
        if len(word) > self.upload_limit:
            raise HTTPException(413, "模板预览超过文件大小限制")
        edits = [item.model_dump() for item in command.edits]
        return {"title": current.title, "usage": current.usage, "category": current.category, "target": [current.id, current.version],
                "source": {"kind": "template", "name": source.title, "id": source.id, "revision": source.version,
                           "current": command.restore_version is None}, "source_sha256": sha256(original).hexdigest(),
                "word": b64encode(word).decode("ascii"), "sha256": sha256(word).hexdigest(), "fields": fields,
                "residue": residue, "has_images": images, "missing": [], "variables": {field["key"]: 1 for field in fields},
                "cleaned": {}, "regions": [], "version_change": {"from_version": source.version, "edits": edits},
                "command": command.model_dump()}

    def execute(self, db, row, draft, actor):
        """Publish the Word and its enrolled field set in the same transaction."""
        if not draft.get("word"):
            raise HTTPException(422, "请核对字段并生成模板预览后再发布")
        receipt = super().execute(db, row, draft, actor)
        item = existing_destination(db, draft["title"], draft["category"])
        db.execute("INSERT INTO template_field_sets(template_id,version,fields,residue_hashes,has_images) VALUES (?,?,?,?,?)",
                   (item.id, item.version, json.dumps(draft["fields"], ensure_ascii=False),
                    json.dumps(draft["residue"]), draft["has_images"]))
        receipt["publication"]["mode"] = "version" if "version_change" in draft else "recognition"
        return receipt
