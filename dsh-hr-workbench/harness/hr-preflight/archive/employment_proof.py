"""Generate reviewed employee certificates from the current Word templates."""

from bisect import bisect_right
from collections.abc import Callable
from copy import copy
from dataclasses import dataclass
from datetime import date, datetime
from hashlib import sha256
import hmac
from io import BytesIO
import json
from pathlib import Path
import re
from secrets import token_bytes
import sqlite3
from typing import Annotated
from urllib.parse import quote
from xml.dom import Node, minidom
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field, StringConstraints

from document_files import FILE_TYPES
from library import material_view
from local_store import EMPLOYEE_COLUMNS, FileDraft, LocalStore, MissingRecord, StaleRecord, employee_record, now_text, require_template
from storage import ON_ROLL_STATUSES, Employee
from workbench import LOCAL_TIME, SEED_ACTOR, LocalWorkbench


TEMPLATE_ID = "employment"
PROOF_CATEGORY = "在职证明"
DEPARTURE_CATEGORY = "离职证明"
PROOF_SOURCE = "工作台生成"
FIXTURES = Path(__file__).parent / "fixtures"
DEFAULT_TEMPLATE = FIXTURES / "employment-proof.docx"
DEPARTURE_TEMPLATE = FIXTURES / "departure-proof.docx"
PREVIOUS_TEMPLATE = FIXTURES / "template-employment.docx"
DOCUMENT_XML = "word/document.xml"
WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_NS = "http://www.w3.org/XML/1998/namespace"
PLACEHOLDER = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")
REQUIRED_FIELDS = frozenset(("姓名", "出具单位", "出具日期"))
Company = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00-\x1f]+$")]


class InvalidProofTemplate(Exception):
    """The installed DOCX cannot be filled as an employee certificate."""


@dataclass(frozen=True)
class ProofKind:
    route: str
    category: str
    template_id: str
    template_path: Path
    statuses: frozenset[str]
    required_fields: frozenset[str]
    action: str
    values: Callable[[Employee, str, date], dict[str, str]]


class ProofPreview(BaseModel):
    company: Company


class ProofConfirmation(ProofPreview):
    employee_revision: int = Field(ge=1)
    template_version: int = Field(ge=1)
    issued_on: date
    confirmation: str = Field(pattern=r"^[0-9a-f]{64}$")


def cn_date(day: date) -> str:
    return f"{day.year}年{day.month}月{day.day}日"


def proof_values(employee: Employee, company: str, issued_on: date) -> dict[str, str]:
    """Use known employee facts and omit absent optional details from the default sentence."""
    hire = cn_date(date.fromisoformat(employee.hire_date)) if employee.hire_date else ""
    fragments = []
    if hire:
        fragments.append(f"于{hire}入职")
    if employee.department:
        fragments.append(f"现任职于{employee.department}")
    if employee.job:
        fragments.append(f"岗位为{employee.job}")
    return {"姓名": employee.name, "工号": employee.number, "部门": employee.department, "岗位": employee.job,
            "入职日期": hire, "任职说明": "，".join(fragments) + "。" if fragments else "",
            "出具单位": company, "出具日期": cn_date(issued_on)}


def departure_proof_values(employee: Employee, company: str, issued_on: date) -> dict[str, str]:
    """Read both effective dates and the recorded job before certifying departure."""
    missing = [label for label, value in (("岗位", employee.job), ("入职日期", employee.hire_date),
                                          ("离职日期", employee.last_day)) if not value.strip()]
    if missing:
        raise HTTPException(422, f"请先在员工档案补齐{'、'.join(missing)}")
    try:
        start = date.fromisoformat(employee.hire_date)
        end = date.fromisoformat(employee.last_day)
    except ValueError as error:
        raise HTTPException(422, "请在员工档案核对入职和离职日期") from error
    if not start <= end <= issued_on:
        raise HTTPException(422, "离职日期应在入职日期和出具日期之间，请核对员工档案")
    return {**proof_values(employee, company, issued_on), "离职日期": cn_date(end)}


PROOF_KINDS = (
    ProofKind("employment-proof", PROOF_CATEGORY, TEMPLATE_ID, DEFAULT_TEMPLATE, ON_ROLL_STATUSES,
              REQUIRED_FIELDS, "employment_proof.issue", proof_values),
    ProofKind("departure-proof", DEPARTURE_CATEGORY, "departure", DEPARTURE_TEMPLATE, frozenset(("离职",)),
              REQUIRED_FIELDS | {"岗位", "入职日期", "离职日期"}, "departure_proof.issue", departure_proof_values),
)


class WordParagraph:
    """Read and replace paragraph text across formatted runs without flattening the runs."""

    def __init__(self, paragraph):
        self.nodes = []
        self.runs = []
        self.offsets = []
        offset = 0
        for element in paragraph.getElementsByTagNameNS(WORD_NS, "t"):
            value = "".join(node.data for node in element.childNodes if node.nodeType == Node.TEXT_NODE)
            if value:
                self.nodes.append(element)
                self.runs.append(value)
                self.offsets.append(offset)
                offset += len(value)
        self.text = "".join(self.runs)

    def replace(self, replacements):
        """Apply non-overlapping replacements expressed as offsets into the original paragraph."""
        for start, end, value in sorted(replacements, reverse=True):
            left = bisect_right(self.offsets, start) - 1
            right = bisect_right(self.offsets, end - 1) - 1
            prefix = self.runs[left][:start - self.offsets[left]]
            suffix = self.runs[right][end - self.offsets[right]:]
            if left == right:
                self.runs[left] = prefix + value + suffix
            else:
                self.runs[left] = prefix + value
                self.runs[left + 1:right] = [""] * (right - left - 1)
                self.runs[right] = suffix
        if replacements:
            for node, value in zip(self.nodes, self.runs, strict=True):
                while node.firstChild:
                    node.removeChild(node.firstChild)
                node.appendChild(node.ownerDocument.createTextNode(value))
                if value != value.strip():
                    node.setAttributeNS(XML_NS, "xml:space", "preserve")
            self.text = "".join(self.runs)


def parse_word_xml(raw: bytes):
    """Load Word XML without accepting a document type or entity declaration."""
    if re.search(rb"<!\s*(?:DOCTYPE|ENTITY)", raw.replace(b"\0", b""), re.IGNORECASE):
        raise InvalidProofTemplate("模板包含不支持的 XML 声明")
    return minidom.parseString(raw)


def render_proof(template: bytes, values: dict[str, str], *, required_fields: frozenset[str] = REQUIRED_FIELDS,
                 extra_parts: tuple[str, ...] = (), highlight_missing: bool = False) -> tuple[list[str], bytes]:
    """Fill Word runs in the body and explicitly listed parts, preserving the rest of the package."""
    output = BytesIO()
    if any(re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", text) for text in values.values()):
        raise InvalidProofTemplate("档案信息中含有 Word 无法使用的字符，请核对后重试")
    try:
        with ZipFile(BytesIO(template)) as source:
            if sum(item.file_size for item in source.infolist()) > 40 * 1024 * 1024:
                raise InvalidProofTemplate("模板过大，请在模板库使用精简的 Word 模板")
            paragraphs = []
            used = set()
            generated = {}
            for part in (DOCUMENT_XML, *extra_parts):
                document = parse_word_xml(source.read(part))
                for element in document.getElementsByTagNameNS(WORD_NS, "p"):
                    paragraph = WordParagraph(element)
                    replacements = []
                    for match in PLACEHOLDER.finditer(paragraph.text):
                        key = match[1]
                        if key not in values:
                            raise InvalidProofTemplate(f"Word 模板有未知占位符「{key}」")
                        used.add(key)
                        if highlight_missing and not values[key]:
                            node_index = bisect_right(paragraph.offsets, match.start()) - 1
                            run = paragraph.nodes[node_index].parentNode
                            properties = next((node for node in run.childNodes if node.namespaceURI == WORD_NS
                                               and node.localName == "rPr"), None)
                            prefix = f"{run.prefix}:" if run.prefix else ""
                            if properties is None:
                                properties = document.createElementNS(WORD_NS, prefix + "rPr")
                                run.insertBefore(properties, run.firstChild)
                            highlight = document.createElementNS(WORD_NS, prefix + "highlight")
                            highlight.setAttributeNS(WORD_NS, prefix + "val", "yellow")
                            for existing in list(properties.getElementsByTagNameNS(WORD_NS, "highlight")):
                                existing.parentNode.removeChild(existing)
                            properties.appendChild(highlight)
                            replacements.append((*match.span(), "\u00a0\u00a0\u00a0\u00a0"))
                            continue
                        replacements.append((*match.span(), values[key]))
                    paragraph.replace(replacements)
                    if paragraph.text.strip():
                        paragraphs.append(paragraph.text)
                generated[part] = document.toxml(encoding="utf-8")

            missing = required_fields - used
            if missing:
                labels = "、".join(sorted(missing))
                raise InvalidProofTemplate(f"当前模板缺少占位符「{labels}」，请使用支持自动填充的模板")
            with ZipFile(output, "w") as result:
                for item in source.infolist():
                    contents = generated[item.filename] if item.filename in generated else source.read(item)
                    result.writestr(copy(item), contents)
    except (BadZipFile, KeyError, ExpatError, RuntimeError, EOFError) as error:
        raise InvalidProofTemplate("无法读取 Word 模板，请在模板库重新上传") from error
    return paragraphs, output.getvalue()


def load_context(db: sqlite3.Connection, employee_id: str, kind: ProofKind):
    row = db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE id = ? AND voided_at IS NULL", (employee_id,)).fetchone()
    if row is None:
        raise MissingRecord
    employee = employee_record(row)
    if employee.status not in kind.statuses:
        raise StaleRecord(f"当前员工状态无法开具{kind.category}")
    try:
        template = require_template(db, kind.template_id)
    except MissingRecord as error:
        raise StaleRecord(f"请先在「空白模板」中添加用于自动填充的{kind.category}模板") from error
    contents = db.execute("SELECT hr_decrypt(contents) FROM template_versions WHERE template_id = ? AND version = ?",
                          (template.id, template.version)).fetchone()[0]
    return employee, template, contents


def validate_proof_template(template_id: str, contents: bytes) -> None:
    """Reject proof replacements that cannot be filled before they become current."""
    for kind in PROOF_KINDS:
        if template_id == kind.template_id:
            sample = Employee("样例员工", "MOCK-001", "样例部门", id="sample", job="样例岗位",
                              hire_date="2000-01-01", last_day="2001-01-01")
            render_proof(contents, kind.values(sample, "样例单位", date(2001, 1, 2)), required_fields=kind.required_fields)
            return


def install_default_proof_template(store: LocalStore) -> None:
    """Upgrade the unchanged sample version and preserve customized templates."""
    template, contents = store.template_file(TEMPLATE_ID, None)
    if contents == PREVIOUS_TEMPLATE.read_bytes():
        try:
            store.replace_template(TEMPLATE_ID, template.version, DEFAULT_TEMPLATE.read_bytes(), SEED_ACTOR)
        except StaleRecord:
            # Another instance updated this template after the read. Its version owns the result.
            return


def install_departure_proof_template(store: LocalStore) -> None:
    """Add the departure template to existing and new local template libraries."""
    with store.connection(write=True) as db:
        added = db.execute("INSERT OR IGNORE INTO templates VALUES (?, ?, ?, ?, ?)",
                           ("departure", "离职证明模板", "日常证明", "按需出具员工离职证明", "docx"))
        if added.rowcount:
            db.execute("INSERT INTO template_versions VALUES (?, ?, ?, ?, hr_encrypt(?))",
                       ("departure", 1, SEED_ACTOR.name, now_text(), DEPARTURE_TEMPLATE.read_bytes()))


def register_employee_proofs(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Provide template downloads and reviewed generation for each proof kind."""
    for kind in PROOF_KINDS:
        register_proof(app, workbench, kind)


def register_proof(app: FastAPI, workbench: LocalWorkbench, kind: ProofKind) -> None:
    store = workbench.store
    signing_key = token_bytes(32)

    def sign(actor_id: str, employee_id: str, revision: int, version: int, company: str, issued_on: date) -> str:
        fields = [kind.route, actor_id, employee_id, revision, version, company, issued_on.isoformat()]
        return hmac.new(signing_key, json.dumps(fields, ensure_ascii=False).encode("utf-8"), sha256).hexdigest()

    @app.get(f"/api/workbench/{kind.route}/template")
    def default_proof_template(request: Request):
        workbench.require_actor(request)
        name = quote(f"{kind.category}自动填充模板.docx", safe="")
        return Response(kind.template_path.read_bytes(), media_type=FILE_TYPES["docx"][1],
                        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{name}"})

    @app.post(f"/api/employees/{{employee_id}}/{kind.route}/preview")
    def preview(request: Request, employee_id: str, form: ProofPreview):
        actor = workbench.require_actor(request)
        issued_on = datetime.now(LOCAL_TIME).date()
        with store.connection() as db:
            employee, template, contents = load_context(db, employee_id, kind)
        paragraphs, _ = render_proof(contents, kind.values(employee, form.company, issued_on), required_fields=kind.required_fields)
        confirmation = sign(actor.id, employee.id, employee.revision, template.version, form.company, issued_on)
        return {"paragraphs": paragraphs, "company": form.company, "issued_on": issued_on, "employee_revision": employee.revision,
                "template_version": template.version, "confirmation": confirmation}

    @app.post(f"/api/employees/{{employee_id}}/{kind.route}/confirm")
    def confirm(request: Request, employee_id: str, form: ProofConfirmation):
        actor = workbench.require_actor(request)
        expected = sign(actor.id, employee_id, form.employee_revision, form.template_version, form.company, form.issued_on)
        if not hmac.compare_digest(form.confirmation, expected):
            raise HTTPException(409, "预览信息已失效，请重新预览并确认")
        with store.connection(write=True) as db:
            employee, template, contents = load_context(db, employee_id, kind)
            if (employee.revision, template.version) != (form.employee_revision, form.template_version):
                raise StaleRecord("员工档案或证明模板已更新，请重新预览")
            _, output = render_proof(contents, kind.values(employee, form.company, form.issued_on), required_fields=kind.required_fields)
            safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", employee.name)
            title = f"{safe_name}-{kind.category}-{form.issued_on.isoformat()}.docx"
            draft = FileDraft(title, kind.category, FILE_TYPES["docx"][1], output, employee.id, PROOF_SOURCE)
            item, duplicate = store.archive_file(db, draft, actor, action=kind.action,
                                                 details={"version": template.version, "issued_on": form.issued_on.isoformat()})
            return {"document": material_view(item), "duplicate": duplicate}
