"""Read configured Feishu Base views without copying their records into the local database."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import os
import re
from typing import Annotated, Callable, Collection, Literal

from fastapi import FastAPI, HTTPException, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from bitable import SdkTransport
from cloud_links import LinkCatalog, link_summary, read_link, register_link_management
from cloud_review import register_reviews
from employee_imports import plan_import, submit_import
from employee_privacy import SENSITIVE_FIELDS
from employees import EmployeeDetails
from feishu_login import FeishuConfig
from local_store import employee_number_key, record_audit
from local_store import now_text
from roster_excel import LABELS, RosterRow
from storage import FeishuApiError, StorageError
from workbench import LocalWorkbench


IDENTIFIER = r"^[A-Za-z0-9_-]{1,128}$"
SUPPORTED_DOCUMENTS = ("employee-ledger", "recruitment")
PAGE_SIZE = 20
MAX_FIELD_PAGES = 20
SINGAPORE = timezone(timedelta(hours=8))
Identifier = Annotated[str, StringConstraints(pattern=IDENTIFIER)]
FeishuDocumentUrl = Annotated[str, StringConstraints(
    pattern=r"^https://(?:[A-Za-z0-9-]+\.)*feishu\.cn/(?:base|wiki)/[A-Za-z0-9_-]{1,128}$",
)]


class BaseColumn(BaseModel):
    """Map a native field ID to a display label and classify it for archive workflows."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    id: Identifier
    label: str = Field(min_length=1, max_length=100)
    format: Literal["text", "date", "files"] = "text"
    sensitive: bool
    local_field: str | None = None


class BaseView(BaseModel):
    """Expose a named Feishu view on the configured recruitment table."""

    model_config = ConfigDict(extra="forbid")
    id: Identifier
    label: str = Field(min_length=1, max_length=100)


class BaseBinding(BaseModel):
    """Fix which Base table, columns and views this deployment may read."""

    model_config = ConfigDict(extra="forbid")
    base_token: Identifier
    table_id: Identifier
    columns: list[BaseColumn] = Field(min_length=1, max_length=40)
    hire_status_field: Identifier | None = None
    views: list[BaseView] = Field(default_factory=list, max_length=200)
    source_url: FeishuDocumentUrl | None = None

    def intake_fields(self) -> dict[str, str]:
        return {column.id: column.local_field for column in self.columns if column.local_field is not None}


class LedgerPage(BaseModel):
    """Cursor of the document page selected for review."""

    cursor: str | None = Field(default=None, max_length=512)


class CandidateLink(BaseModel):
    """Link an eligible candidate to an existing archive at the displayed revision."""

    number: str = Field(min_length=1, max_length=80)
    revision: int = Field(ge=0)


@dataclass(frozen=True)
class BoundColumn:
    column: BaseColumn
    provider_name: str


def display_value(value, format: str) -> str | bool | int | float | None:
    """Render native field values as bounded content for the workbench."""
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if format == "date" and isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(value / 1000, tz=SINGAPORE).date().isoformat()
        except (ValueError, OverflowError, OSError) as error:
            raise StorageError("Unexpected Feishu date value") from error
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        return value[:1000]
    if isinstance(value, list):
        parts = [display_value(item, format) for item in value[:20]]
        strings = [str(part) for part in parts if part is not None]
        return (", " if format == "files" else " ").join(strings)[:1000] if strings else None
    if isinstance(value, dict):
        keys = ("name",) if format == "files" else ("text", "name")
        return next((value[key][:1000] for key in keys if isinstance(value.get(key), str)), None)
    return None


class CloudDocuments:
    """Resolve field IDs and page through the configured Feishu tables."""

    def __init__(self, transport, bindings: dict[str, BaseBinding]):
        self.transport = transport
        self.bindings = bindings

    @classmethod
    def from_env(cls, config: FeishuConfig | None):
        setting = os.environ.get("HR_FEISHU_DOCUMENTS", "")
        if not setting:
            return cls(SdkTransport(config.app_id, config.app_secret), {}) if config else None
        if config is None:
            raise ValueError("HR_FEISHU_DOCUMENTS requires Feishu workbench authentication")
        mapping = json.loads(setting)
        if not isinstance(mapping, dict) or not mapping or any(key not in SUPPORTED_DOCUMENTS for key in mapping):
            raise ValueError("HR_FEISHU_DOCUMENTS must bind employee-ledger or recruitment")
        bindings = {key: BaseBinding.model_validate(value)
                    for key, value in mapping.items()}
        for key, binding in bindings.items():
            view_ids = {view.id for view in binding.views}
            if (len(view_ids) != len(binding.views) or (binding.views and key != "recruitment")
                    or (binding.source_url and not binding.views)):
                raise ValueError("Only recruitment may bind distinct views, with an optional Feishu document URL")
            column_ids = [column.id for column in binding.columns]
            if len(set(column_ids)) != len(column_ids):
                raise ValueError(f"{key} requires distinct field IDs")
            fields = binding.intake_fields()
            if fields:
                allowed = {"number"} | (set(EmployeeDetails.model_fields) & set(LABELS) - SENSITIVE_FIELDS)
                if (key != "employee-ledger" or "number" not in fields.values()
                        or len(set(fields.values())) != len(fields) or not set(fields.values()) <= allowed
                        or any(column.sensitive or column.format == "files" for column in binding.columns if column.local_field)):
                    raise ValueError("Only distinct ordinary ledger fields and the employee number may enter import review")
            if binding.hire_status_field and (key != "recruitment" or not any(
                column.id == binding.hire_status_field and not column.sensitive for column in binding.columns
            )):
                raise ValueError("Candidate linking requires an ordinary recruitment status field")
        return cls(SdkTransport(config.app_id, config.app_secret), bindings)

    def binding(self, kind: str) -> BaseBinding:
        if kind not in self.bindings:
            raise HTTPException(404, "当前工作台未配置这份飞书文档")
        return self.bindings[kind]

    @staticmethod
    def endpoint(binding: BaseBinding) -> str:
        return f"/open-apis/bitable/v1/apps/{binding.base_token}/tables/{binding.table_id}"

    def recruitment_views(self) -> list[dict]:
        """Return workspace-approved view labels and links for signed-in users."""
        binding = self.bindings.get("recruitment")
        if binding is None:
            return []
        return [{"id": view.id, "label": view.label,
                 "url": f"{binding.source_url}?table={binding.table_id}&view={view.id}" if binding.source_url else None}
                for view in binding.views]

    @staticmethod
    def candidate_is_eligible(binding: BaseBinding, row: dict) -> bool:
        return bool(binding.hire_status_field and row["cells"].get(binding.hire_status_field) == "已入职")

    def verify_hire(self, record: str) -> None:
        binding = self.binding("recruitment")
        if not binding.hire_status_field:
            raise HTTPException(409, "尚未配置招聘表的入职状态")
        columns = [column for column in self.resolve_columns(binding) if column.column.id == binding.hire_status_field]
        data = self.transport.request("GET", self.endpoint(binding) + f"/records/{record}")
        row = self.serialize_record(data.get("record"), columns)
        if row["id"] != record or not self.candidate_is_eligible(binding, row):
            raise HTTPException(409, "仅可关联招聘表中已入职的候选人")

    def resolve_columns(self, binding: BaseBinding) -> list[BoundColumn]:
        wanted = {column.id for column in binding.columns}
        names, seen = {}, set()
        page = None
        for _ in range(MAX_FIELD_PAGES):
            query = {"page_size": 100}
            if page is not None:
                query["page_token"] = page
            result = self.transport.request("GET", self.endpoint(binding) + "/fields", query=query)
            items = result.get("items")
            if not isinstance(items, list):
                raise StorageError("Feishu field response did not contain items")
            for item in items:
                if not isinstance(item, dict) or not isinstance(item.get("field_id"), str):
                    raise StorageError("Feishu field metadata is invalid")
                if item["field_id"] in wanted and isinstance(item.get("field_name"), str):
                    names[item["field_id"]] = item["field_name"]
            if wanted <= names.keys():
                return [BoundColumn(column, names[column.id]) for column in binding.columns]
            page = self.next_page(result)
            if page is None or page in seen:
                break
            seen.add(page)
        raise HTTPException(409, "飞书表字段已变动，请核对字段映射后重试")

    @staticmethod
    def next_page(result: dict) -> str | None:
        if result.get("has_more") is False:
            return None
        token = result.get("page_token")
        if result.get("has_more") is not True or not isinstance(token, str) or not 1 <= len(token) <= 512:
            raise StorageError("Feishu pagination did not return a valid cursor")
        return token

    @staticmethod
    def serialize_record(raw, columns: list[BoundColumn]) -> dict:
        if (not isinstance(raw, dict) or not isinstance(raw.get("fields"), dict)
                or not isinstance(raw.get("record_id"), str) or not re.fullmatch(IDENTIFIER, raw["record_id"])):
            raise StorageError("Feishu record response is invalid")
        return {"id": raw["record_id"], "cells": {
            column.column.id: display_value(raw["fields"].get(column.provider_name), column.column.format)
            for column in columns
        }}

    def read_page(self, kind: str, cursor: str | None, view_id: str | None = None,
                  *, field_ids: Collection[str] | None = None) -> dict:
        """Read associated fields in the Feishu view order, or just the fields selected for import."""
        binding = self.binding(kind)
        if view_id is not None and all(view.id != view_id for view in binding.views):
            raise HTTPException(404, "当前工作台未配置此飞书视图")
        columns = self.resolve_columns(binding)
        if field_ids is not None:
            columns = [column for column in columns if column.column.id in field_ids]
        query = {"page_size": PAGE_SIZE}
        if cursor:
            query["page_token"] = cursor
        data: dict[str, str | list[str]] = {"field_names": [column.provider_name for column in columns]}
        if binding.views:
            data["view_id"] = view_id or binding.views[0].id
        result = self.transport.request("POST", self.endpoint(binding) + "/records/search", query=query, data=data)
        items = result.get("items", [])
        if not isinstance(items, list):
            raise StorageError("Feishu record page has no item list")
        following = self.next_page(result)
        if following is not None and following == cursor:
            raise StorageError("Feishu record page repeated its cursor")
        return {"items": [self.serialize_record(item, columns) for item in items],
                "next": following,
                "columns": [{"id": column.column.id, "label": column.column.label} for column in columns]}


def register_cloud_documents(app: FastAPI, workbench: LocalWorkbench, documents: CloudDocuments | None) -> None:
    """Expose paged Feishu views with the fields selected in each association."""

    catalog = LinkCatalog(workbench.store, documents.bindings if documents else {})

    def available(kind: str) -> tuple[CloudDocuments, int]:
        if documents is None:
            raise HTTPException(404, "当前工作台没有配置飞书云文档")
        row = catalog.get(kind)
        if not row["binding"]:
            raise HTTPException(422, "此文档可通过飞书打开")
        return CloudDocuments(documents.transport, {kind: BaseBinding.model_validate_json(row["binding"])}), row["revision"]

    def read_remote(operation: Callable):
        try:
            return operation()
        except FeishuApiError as error:
            code = str(error.feishu_code)
            if code == "99991672":
                reason = "飞书应用没有开通这个功能需要的权限，请在飞书开放平台的应用后台开通对应权限并发布新版本"
            elif code in ("91403", "1254302"):
                reason = "飞书应用没有这份文档的访问权限，请让文档管理员把应用添加为协作者"
            else:
                reason = "飞书文档读取被拒绝，请核对文档和应用权限"
            raise HTTPException(502, f"{reason}（错误码 {code}）") from error
        except StorageError as error:
            raise HTTPException(502, "未能读取飞书文档，请稍后重试") from error

    register_link_management(app, workbench, catalog, documents, read_remote)
    app.state.cloud_operations = register_reviews(app, workbench, catalog, documents, read_remote)

    @app.get("/api/hr-documents")
    def sources(request: Request):
        actor = workbench.require_actor(request)
        links = [link_summary(row, actor.manage_sync) for row in catalog.listing()]
        return {"sources": [link["id"] for link in links if link["id"] in SUPPORTED_DOCUMENTS and link["can_preview"]],
                "links": links, "can_manage": actor.manage_sync, "can_review": actor.review_employee_imports, "configured": documents is not None,
                "recruitment_views": next((link["views"] for link in links if link["id"] == "recruitment"), []),
                "ledger_intake": any(link["ledger_intake"] for link in links)}

    @app.get("/api/hr-documents/{kind}/records")
    def records(request: Request, kind: str, cursor: Annotated[str | None, Query(max_length=512)] = None,
                view_id: Annotated[str | None, Query(pattern=IDENTIFIER)] = None):
        actor = workbench.require_actor(request)
        provider, revision = available(kind)
        page = read_remote(lambda: provider.read_page(kind, cursor, view_id))
        binding = provider.binding(kind)
        with workbench.store.connection(write=True) as db:
            read_link(db, kind, revision)
            page["synced_at"] = now_text()
            db.execute("UPDATE feishu_document_links SET synced_at=? WHERE id=?", (page["synced_at"], kind))
            if kind == "recruitment":
                for row in page["items"]:
                    existing = db.execute(
                        """SELECT employees.number, recruitment_links.revision FROM recruitment_links
                           JOIN employees ON employees.id = recruitment_links.employee_id
                           WHERE recruitment_links.source = ? AND recruitment_links.record_id = ?""",
                        (provider.endpoint(binding), row["id"]),
                    ).fetchone()
                    row.update(link=dict(existing) if existing else None,
                               can_link=actor.review_employee_imports and provider.candidate_is_eligible(binding, row))
        return page

    @app.post("/api/hr-documents/recruitment/records/{record}/link")
    def link_candidate(request: Request, record: Annotated[str, Path(pattern=IDENTIFIER)], change: CandidateLink):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅审核人事或管理员可以确认入职关联")
        provider, link_revision = available("recruitment")
        read_remote(lambda: provider.verify_hire(record))
        source = provider.endpoint(provider.binding("recruitment"))
        with workbench.store.connection(write=True) as db:
            read_link(db, "recruitment", link_revision)
            employee = db.execute("SELECT id, number FROM employees WHERE number = ? COLLATE NOCASE AND voided_at IS NULL",
                                  (employee_number_key(change.number.strip()),)).fetchone()
            if employee is None:
                raise HTTPException(404, "没有找到这个工号，请先在员工档案核对")
            old = db.execute("SELECT employee_id, revision FROM recruitment_links WHERE source = ? AND record_id = ?",
                             (source, record)).fetchone()
            revision = old["revision"] if old else 0
            if old and old["employee_id"] == employee["id"]:
                return {"number": employee["number"], "revision": revision}
            if revision != change.revision:
                raise HTTPException(409, "候选人关联已更新，请刷新后核对")
            db.execute("""INSERT INTO recruitment_links VALUES (?, ?, ?, ?)
                          ON CONFLICT(source, record_id) DO UPDATE SET employee_id = excluded.employee_id,
                          revision = excluded.revision""", (source, record, employee["id"], revision + 1))
            record_audit(db, actor, "recruitment.link", record, "确认候选人入职关联",
                         {"employee_id": employee["id"], "number": employee["number"]})
        return {"number": employee["number"], "revision": revision + 1}

    @app.get("/api/hr-documents/recruitment/employee")
    def match_employee(request: Request, number: Annotated[str, Query(min_length=1, max_length=80)]):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅审核人事或管理员可以确认入职关联")
        with workbench.store.connection() as db:
            employee = db.execute("SELECT number, json_extract(profile, '$.name') AS name FROM employees WHERE number = ? COLLATE NOCASE AND voided_at IS NULL",
                                  (employee_number_key(number.strip()),)).fetchone()
            if employee is None:
                raise HTTPException(404, "没有找到这个工号，请先在员工档案核对")
        return dict(employee)

    @app.post("/api/hr-documents/employee-ledger/prepare-import")
    def prepare_import(request: Request, form: LedgerPage):
        actor = workbench.require_actor(request)
        provider, revision = available("employee-ledger")
        fields = provider.binding("employee-ledger").intake_fields()
        if len(fields) < 2 or "number" not in fields.values():
            raise HTTPException(409, "请先配置工号和可导入的台账字段")
        page = read_remote(lambda: provider.read_page("employee-ledger", form.cursor, field_ids=fields.keys()))
        with workbench.store.connection() as db:
            read_link(db, "employee-ledger", revision)
        employees = workbench.store.employees()
        numbers = {employee_number_key(item.number) for item in employees}
        rows = []
        for line, record in enumerate(page["items"], start=1):
            values = {target: record["cells"].get(source) for source, target in fields.items()}
            number = values.get("number")
            if not isinstance(number, str) or employee_number_key(number) not in numbers:
                raise HTTPException(422, f"本页第 {line} 条台账记录的工号未匹配，请先核对员工档案")
            rows.append(RosterRow(line, {key: value for key, value in values.items()
                                        if value not in (None, "")}))
        changes = [entry for entry in plan_import(rows, employees) if entry["action"] == "update"]
        if not changes:
            return {"batch_id": None, "changes": 0}
        batch = submit_import(workbench.store, "飞书员工台账", changes, actor)
        return {"batch_id": batch["id"], "changes": len(changes)}
