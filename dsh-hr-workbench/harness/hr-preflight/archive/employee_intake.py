"""Prefill an employee record from an editable Word registration form."""
from datetime import date
from io import BytesIO
import re
from typing import Annotated
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from pydantic import ValidationError

from document_files import FILE_TYPES, read_upload
from employee_privacy import employee_view
from employees import NewEmployee, roster_fields, verify_profile_permissions
from hr_scan import DocumentReader, INVOICE_FIELDS, REGISTRATION_FIELDS
from local_store import FileDraft, insert_employee
from storage import RosterEntry
from workbench import LocalWorkbench


WORD_FIELDS = REGISTRATION_FIELDS
WORD_XML = "word/document.xml"
MAX_DOCUMENT_XML = 1024 * 1024
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
REGISTRATION_CATEGORY = "个人填写资料"


def registration_fields(contents: bytes) -> dict[str, str]:
    """Extract unambiguous labels from paragraphs and adjacent table cells."""
    try:
        with ZipFile(BytesIO(contents)) as archive:
            entry = archive.getinfo(WORD_XML)
            if entry.file_size > MAX_DOCUMENT_XML:
                raise HTTPException(422, "登记表正文过长，请使用简化版登记表")
            root = ElementTree.fromstring(archive.read(entry))
    except (BadZipFile, KeyError, ElementTree.ParseError, RuntimeError) as error:
        raise HTTPException(422, "无法读取 Word 登记表，请另存为 .docx 后重试") from error

    def text(node):
        return "".join(part.text or "" for part in node.iter(WORD + "t")).strip()

    pairs = []
    for paragraph in root.iter(WORD + "p"):
        label, separator, value = text(paragraph).replace("：", ":").partition(":")
        if separator and label.strip() in WORD_FIELDS:
            pairs.append((label.strip(), value.strip()))
    for row in root.iter(WORD + "tr"):
        cells = [text(cell) for cell in row.findall(WORD + "tc")]
        for index, value in enumerate(cells[:-1]):
            label = value.rstrip(":：").strip()
            if label in WORD_FIELDS:
                pairs.append((label, cells[index + 1]))

    fields, ambiguous = {}, set()
    for label, value in pairs:
        field = WORD_FIELDS[label]
        if not value or re.fullmatch(r"[_＿\s\-]+", value) or value.rstrip(":：").strip() in WORD_FIELDS:
            continue
        if field == "hire_date":
            parts = re.fullmatch(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?", value)
            if not parts:
                continue
            try:
                value = date(*(int(part) for part in parts.groups())).isoformat()
            except ValueError:
                continue
        if field in fields and fields[field] != value:
            ambiguous.add(field)
        fields[field] = value[:240]
    return {field: value for field, value in fields.items() if field not in ambiguous}


def read_registration(file: UploadFile, limit: int) -> tuple[str, str, bytes]:
    name, extension, contents = read_upload(file, limit)
    if extension == "xlsx":
        raise HTTPException(415, "请选择 Word 登记表、照片或 PDF 扫描件")
    return name, extension, contents


def register_intake(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Prefill without saving, then archive the original in the employee creation transaction."""
    reader = DocumentReader()

    @app.post("/api/employees/onboarding/preview")
    def preview(request: Request, file: Annotated[UploadFile, File()]):
        workbench.require_actor(request)
        _, extension, contents = read_registration(file, workbench.max_file_size)
        if extension == "docx":
            return {"fields": registration_fields(contents), "uncertain": [], "method": "word"}
        return reader.read(contents, extension, REGISTRATION_FIELDS)

    @app.post("/api/workbench/cash/scan")
    def scan_invoice(request: Request, file: Annotated[UploadFile, File()]):
        workbench.require_actor(request)
        _, extension, contents = read_registration(file, workbench.max_file_size)
        if extension == "docx":
            raise HTTPException(415, "请选择发票照片或 PDF")
        return reader.read(contents, extension, INVOICE_FIELDS)

    @app.post("/api/employees/onboarding/confirm", status_code=201)
    def confirm(request: Request, file: Annotated[UploadFile, File()], fields: Annotated[str, Form(max_length=16000)]):
        actor = workbench.require_actor(request)
        name, extension, contents = read_registration(file, workbench.max_file_size)
        if extension == "docx":
            registration_fields(contents)
        try:
            form = NewEmployee.model_validate_json(fields)
        except ValidationError as error:
            raise HTTPException(422, "员工信息格式有误，请检查姓名、工号和日期") from error
        details = form.details.model_dump(mode="json", exclude_none=True) if form.details else {}
        verify_profile_permissions(actor, details)
        with workbench.store.connection(write=True) as db:
            employee = insert_employee(db, RosterEntry(**roster_fields(form, exclude_unset=False)), actor,
                                       {key: value for key, value in details.items() if value != ""})
            draft = FileDraft(name, REGISTRATION_CATEGORY, FILE_TYPES[extension][1], contents, employee.id, "补充归档")
            workbench.store.archive_file(db, draft, actor, action="file.upload")
            workbench.sync_reminders(db)
        return employee_view(employee, actor)
