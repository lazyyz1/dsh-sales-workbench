"""Index completed employee and office records by their filing destination."""

from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field

from directory import SAFE_INLINE_TYPES
from document_files import FILE_TYPES, file_label, image_preview_pdf, read_upload
from local_store import Actor, FileDraft, can_read_employee_material, employee_rows, library_document_rows
from storage import Material
from workbench import LocalWorkbench


OFFICE_CATEGORIES = ("制度与流程", "办公指南", "办公表单", "参考资料")
LIBRARY_PAGE_SIZE = 20


class CategoryChange(BaseModel):
    revision: int = Field(ge=1)
    category: str


class VoidDocument(BaseModel):
    revision: int = Field(ge=1)
    reason: str = Field(default="", max_length=160)


class VoidedDocumentRevision(BaseModel):
    """Identify the reviewed revision of a voided document."""

    revision: int = Field(ge=1)


def can_list_document(actor: Actor, archived: bool, employee_document: bool, category: str, sensitive: bool) -> bool:
    """Apply employee material grants and voided office permissions to lists and counts."""
    if archived and (not actor.review_employee_imports or (not employee_document and not actor.maintain_templates)):
        return False
    return not employee_document or can_read_employee_material(actor, category, sensitive=sensitive)


def library_tab_counts(db, actor: Actor) -> dict[str, int]:
    """Count the three visible views without reading other views' file contents."""
    totals = {"employee": 0, "office": 0, "archived": 0}
    rows = db.execute("""SELECT d.employee_id IS NOT NULL AS employee_document,
                                d.voided_at IS NOT NULL AS archived,d.category,d.sensitive,count(*) AS total
                         FROM documents d
                         WHERE d.employee_id IS NULL OR EXISTS (
                             SELECT 1 FROM employees e WHERE e.id=d.employee_id AND e.voided_at IS NULL)
                         GROUP BY employee_document,archived,d.category,d.sensitive""")
    for row in rows:
        if can_list_document(actor, row["archived"], row["employee_document"], row["category"], row["sensitive"]):
            tab = "archived" if row["archived"] else "employee" if row["employee_document"] else "office"
            totals[tab] += row["total"]
    return totals


def register_library(app: FastAPI, workbench: LocalWorkbench, employee_categories: tuple[str, ...]) -> None:
    """Expose the local library and document maintenance routes."""
    store = workbench.store

    @app.get("/api/workbench/library")
    def library(request: Request, q: Annotated[str, Query(max_length=150)] = "",
                category: Annotated[str, Query(max_length=150)] = "",
                employee_id: Annotated[str, Query(max_length=100)] = "",
                section: Literal["employee", "office"] | None = None,
                archived: bool = False,
                page: Annotated[int | None, Query(ge=1)] = None):
        actor = workbench.require_actor(request)
        if archived and not actor.review_employee_imports:
            raise HTTPException(403, '当前账号无权查看已作废资料')
        with store.connection() as db:
            employees = {employee.id: employee for employee in employee_rows(db)}
            documents = library_document_rows(db, archived=archived)
            tab_counts = library_tab_counts(db, actor)
        items = []
        for document in documents:
            if not can_list_document(actor, archived, document.employee_id is not None, document.category, document.sensitive):
                continue
            item = {**material_view(document), "can_manage": actor.maintain_templates or document.employee_id is not None}
            if document.employee_id is not None:
                employee = employees.get(document.employee_id)
                if employee is None:
                    continue
                item.update(employee_id=employee.id, employee_name=employee.name, employee_number=employee.number)
            items.append(item)
        counts = {"employee": sum("employee_id" in item for item in items),
                  "office": sum("employee_id" not in item for item in items)}
        if section:
            items = [item for item in items if ("employee_id" in item) == (section == "employee")]
        categories = sorted({item["category"] for item in items})
        needle = q.strip().casefold()
        matched = [item for item in items
                   if (not category or item["category"] == category)
                   and (not employee_id or item.get("employee_id") == employee_id)
                   and (not needle or any(needle in item.get(key, "").casefold()
                                          for key in ("title", "employee_name", "employee_number", "category")))]
        result = {"items": matched, "office_categories": OFFICE_CATEGORIES, "incomplete": False, "counts": counts,
                  "tab_counts": tab_counts}
        if page is None:
            return result
        last_page = max(1, (len(matched) + LIBRARY_PAGE_SIZE - 1) // LIBRARY_PAGE_SIZE)
        current = min(page, last_page)
        start = (current - 1) * LIBRARY_PAGE_SIZE
        return {**result, "items": matched[start:start + LIBRARY_PAGE_SIZE], "total": len(matched),
                "categories": categories, "page": current, "pages": last_page,
                "employee_categories": employee_categories,
                "employees": [{"id": entry.id, "name": entry.name, "number": entry.number}
                              for entry in employees.values()]}

    @app.post("/api/workbench/library/office", status_code=201)
    def add_office_file(request: Request, category: Annotated[str, Form()], file: Annotated[UploadFile, File()]):
        actor = workbench.require_maintainer(request)
        if category not in OFFICE_CATEGORIES:
            raise HTTPException(422, "请选择有效的办公资料分类")
        name, extension, contents = read_upload(file, workbench.max_file_size)
        item, duplicate = store.add_file(FileDraft(name, category, FILE_TYPES[extension][1], contents), actor)
        return {"item": material_view(item), "duplicate": duplicate}

    @app.get("/api/workbench/library/office/{file_id}/file")
    def office_download(request: Request, file_id: str, download: bool = False, preview_image: bool = False):
        workbench.require_actor(request)
        item, contents = store.file(None, file_id)
        return file_response(item, contents, download, preview_image=preview_image)

    @app.post("/api/workbench/library/documents/{document_id}/category", status_code=204)
    def change_category(request: Request, document_id: str, change: CategoryChange):
        actor = workbench.require_actor(request)
        store.file_category(document_id, change.revision, actor, change.category, employee_categories, OFFICE_CATEGORIES)
        return Response(status_code=204)

    @app.post("/api/workbench/library/documents/{document_id}/void", status_code=204)
    def void_document(request: Request, document_id: str, change: VoidDocument):
        actor = workbench.require_actor(request)
        store.void_file(document_id, change.revision, actor, change.reason.strip())
        return Response(status_code=204)

    @app.post('/api/workbench/library/documents/{document_id}/restore', status_code=204)
    def restore_document(request: Request, document_id: str, change: VoidedDocumentRevision):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, '当前账号无权恢复已作废资料')
        store.restore_file(document_id, change.revision, actor)
        return Response(status_code=204)

    @app.post("/api/workbench/library/documents/{document_id}/delete", status_code=204)
    def delete_document(request: Request, document_id: str, change: VoidedDocumentRevision):
        store.delete_voided_file(document_id, change.revision, workbench.require_actor(request))
        return Response(status_code=204)


def material_view(item: Material) -> dict:
    """Return file metadata with the original PDF URL for employee archives."""
    pdf = item.mime_type == "application/pdf"
    if item.employee_id is None:
        file_url = f"/api/workbench/library/office/{item.id}/file"
    else:
        suffix = "pdf" if pdf else "file"
        file_url = f"/api/employees/{item.employee_id}/materials/{item.id}/{suffix}"
    return {
        "id": item.id, "title": item.title, "category": item.category, "source": item.source,
        "saved_at": item.saved_at.isoformat(), "saved_by": item.saved_by, "size": item.size,
        "revision": item.revision, "file_url": file_url, "pdf_url": file_url if pdf and item.employee_id else None,
        "kind": file_label(item.mime_type), "previewable": item.mime_type in SAFE_INLINE_TYPES,
    }


def file_response(item: Material, contents: bytes, download: bool, *, preview_image: bool = False) -> Response:
    """Send the original or a printable PDF of an authorized image."""
    if preview_image and item.mime_type in SAFE_INLINE_TYPES and item.mime_type.startswith("image/"):
        return Response(image_preview_pdf(contents), media_type="application/pdf", headers={
            "Content-Disposition": f"inline; filename*=UTF-8''{quote(item.title, safe='')}",
            "Cache-Control": "no-store",
        })
    disposition = "inline" if item.mime_type in SAFE_INLINE_TYPES and not download else "attachment"
    return Response(contents, media_type=item.mime_type, headers={
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(item.title, safe='')}",
    })
