"""Preview and atomically archive historical files grouped by employee number."""
from hashlib import sha256
from io import BytesIO
from pathlib import PurePosixPath
from typing import Annotated
from zipfile import BadZipFile, ZipFile

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile

from document_files import FILE_TYPES, matches_type
from local_store import FileDraft, employee_number_key, record_audit
from operation_confirmation import Confirmation
from workbench import LocalWorkbench


MAX_MEMBERS = 100
MAX_UNCOMPRESSED_BYTES = 30 * 1024 * 1024


def read_batch(file: UploadFile, max_bytes: int, categories: tuple[str, ...]) -> tuple[str, list]:
    if PurePosixPath(file.filename or "").suffix.lower() != ".zip":
        raise HTTPException(415, "请选择历史资料 ZIP 包")
    contents = file.file.read(max_bytes + 1)
    if len(contents) > max_bytes:
        raise HTTPException(413, "ZIP 包最大支持 10 MB")
    items = []
    try:
        with ZipFile(BytesIO(contents)) as archive:
            entries = [entry for entry in archive.infolist() if not entry.is_dir()]
            if not 1 <= len(entries) <= MAX_MEMBERS or sum(entry.file_size for entry in entries) > MAX_UNCOMPRESSED_BYTES:
                raise HTTPException(422, "每批支持 1–100 份资料，解压后合计最多 30 MB")
            used = set()
            for entry in entries:
                path = entry.filename.split("/")
                if (len(path) != 3 or any(part in {"", ".", ".."} for part in path)
                        or "\\" in entry.filename or ":" in entry.filename or entry.filename in used):
                    raise HTTPException(422, "请使用 工号/材料分类/文件名 的三层目录，文件路径不能重复")
                number, category, title = path
                extension = PurePosixPath(title).suffix.lower().lstrip(".")
                if (category not in categories or extension not in FILE_TYPES or len(title) > 150
                        or any(ord(char) < 32 for char in entry.filename)):
                    raise HTTPException(422, f"第 {len(items) + 1} 份资料的分类或文件类型无效")
                if not 1 <= entry.file_size <= max_bytes:
                    raise HTTPException(413, f"第 {len(items) + 1} 份资料超过单文件限制或为空")
                with archive.open(entry) as stream:
                    data = stream.read(max_bytes + 1)
                if len(data) != entry.file_size or not matches_type(data, extension):
                    raise HTTPException(422, f"第 {len(items) + 1} 份资料的文件内容无法核对")
                used.add(entry.filename)
                items.append((number, category, title, FILE_TYPES[extension][1], data))
    except (BadZipFile, RuntimeError, NotImplementedError, OSError) as error:
        raise HTTPException(422, "无法读取 ZIP 内容，请重新打包") from error
    return sha256(contents).hexdigest(), items


def build_plan(db, items: list) -> tuple[list[FileDraft], list[dict]]:
    employees = {employee_number_key(row["number"]): row for row in db.execute(
        "SELECT id, number, json_extract(profile, '$.name') AS name FROM employees WHERE voided_at IS NULL"
    )}
    drafts, entries, unresolved = [], [], []
    seen = set()
    for number, category, title, mime_type, data in items:
        employee = employees.get(employee_number_key(number.strip()))
        if employee is None:
            if number not in unresolved:
                unresolved.append(number)
            continue
        draft = FileDraft(title=title, category=category, mime_type=mime_type, contents=data,
                          employee_id=employee["id"], source="历史资料迁移")
        digest = draft.dedupe_key
        duplicate = digest in seen or db.execute("SELECT 1 FROM documents WHERE dedupe_key = ? AND voided_at IS NULL",
                                                (digest,)).fetchone() is not None
        seen.add(digest)
        drafts.append(draft)
        entries.append({"employee_id": employee["id"], "number": employee["number"], "name": employee["name"],
                        "title": title, "category": category, "duplicate": duplicate})
    if unresolved:
        raise HTTPException(422, "未匹配员工工号，请先核对档案：" + "、".join(unresolved[:10]))
    return drafts, entries


def signed_batch(digest: str, entries: list[dict]) -> dict:
    return {"zip": digest, "employees": [entry["employee_id"] for entry in entries]}


def register_material_migration(app: FastAPI, workbench: LocalWorkbench, categories: tuple[str, ...]) -> None:
    """Keep the uploaded ZIP transient, and require preview before any archive write."""
    confirmation = Confirmation()

    @app.post("/api/workbench/migration/preview")
    def preview(request: Request, file: Annotated[UploadFile, File()]):
        actor = workbench.require_actor(request)
        digest, items = read_batch(file, workbench.max_file_size, categories)
        with workbench.store.connection() as db:
            _, entries = build_plan(db, items)
        return {"entries": entries, **confirmation.issue(actor, "history-zip", signed_batch(digest, entries))}

    @app.post("/api/workbench/migration/confirm")
    def apply(request: Request, file: Annotated[UploadFile, File()], expires: Annotated[int, Form()],
              signature: Annotated[str, Form(pattern=r"^[0-9a-f]{64}$")]):
        actor = workbench.require_actor(request)
        digest, items = read_batch(file, workbench.max_file_size, categories)
        with workbench.store.connection(write=True) as db:
            drafts, entries = build_plan(db, items)
            confirmation.verify(actor, "history-zip", signed_batch(digest, entries), expires, signature)
            duplicates = 0
            for draft in drafts:
                _, duplicate = workbench.store.archive_file(db, draft, actor, action="file.upload")
                duplicates += int(duplicate)
            count = len(drafts) - duplicates
            if count:
                record_audit(db, actor, "migration.apply", digest, "批量归档历史资料", {"count": count})
            return {"archived": count, "duplicates": duplicates}
