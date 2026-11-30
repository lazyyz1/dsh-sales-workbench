"""Persist workbench associations and verify their targets with read-only Feishu APIs."""
import json
import hashlib
import re
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from local_store import now_text, record_audit
from storage import StorageError


ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
HOST = re.compile(r"(?:[a-z0-9-]+\.)*feishu\.cn")
TYPES = {"base": "bitable", "wiki": "wiki", "docx": "docx", "docs": "doc", "sheets": "sheet", "file": "file"}
SEED_LABELS = {"employee-ledger": "员工信息台账管理系统", "recruitment": "招聘邀约统计与每日任务"}
PROTECTED = re.compile(r"手机|电话|证件号|身份证|银行卡|薪资|薪酬|住址|家庭地址|邮箱|简历|面试意见|画像|沟通记录", re.I)


class InspectDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=1, max_length=2048)
    table_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,128}$")


class SelectedField(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    sensitive: bool = False


class DocumentTarget(InspectDocument):
    columns: list[SelectedField] = Field(default_factory=list, max_length=40)


class NewLink(BaseModel):
    id: UUID
    label: str = Field(min_length=1, max_length=100)
    target: DocumentTarget


class LinkRevision(BaseModel):
    revision: int = Field(ge=1)


class EditLink(LinkRevision):
    label: str = Field(min_length=1, max_length=100)
    target: DocumentTarget | None = None


def parse_document(url: str) -> tuple[str, str, str, str | None, str | None]:
    try:
        parts = urlsplit(url.strip())
        match = re.fullmatch(r"/(wiki|base|docx|docs|sheets|file)/([A-Za-z0-9_-]{1,128})/?", parts.path)
        valid = parts.scheme == "https" and HOST.fullmatch(parts.netloc.lower()) and match
        query = parse_qs(parts.query, max_num_fields=40)
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(422, "请粘贴飞书知识库、多维表格、文档、电子表格或文件的 HTTPS 链接")
    route, token = match.groups()
    location = f"https://{parts.netloc.lower()}/{route}/{token}"
    hints = []
    for key in ("table", "view"):
        values = query.get(key, [])
        if len(values) > 1 or any(not ID.fullmatch(value) for value in values):
            raise HTTPException(422, "链接的表或视图标识无效，请重新复制")
        hints.append(values[0] if values else None)
    return location, TYPES[route], token, *hints


def list_metadata(transport, path: str) -> list[dict]:
    items, cursors = [], set()
    query = {"page_size": 100}
    for _ in range(40):
        result = transport.request("GET", path, query=query)
        page = result.get("items", [])
        if not isinstance(page, list) or not all(isinstance(item, dict) for item in page):
            raise StorageError("Invalid Feishu metadata")
        items.extend(page)
        if result.get("has_more") is False:
            return items
        cursor = result.get("page_token")
        if not isinstance(cursor, str) or not cursor or cursor in cursors:
            raise StorageError("Invalid Feishu metadata cursor")
        cursors.add(cursor)
        query = {"page_size": 100, "page_token": cursor}
    raise HTTPException(422, "文档结构过大，请选择较小的数据表")


def named_item(item: dict, id_key: str, name_key: str) -> dict:
    key, name = item.get(id_key), item.get(name_key)
    if not isinstance(key, str) or not ID.fullmatch(key) or not isinstance(name, str) or not name.strip():
        raise StorageError("Invalid Feishu resource metadata")
    return {"id": key, "label": name.strip()[:100]}


def inspect_document(transport, draft: InspectDocument) -> dict:
    url, kind, token, table_hint, view_hint = parse_document(draft.url)
    title = None
    if kind == "wiki":
        node = transport.request("GET", "/open-apis/wiki/v2/spaces/get_node", query={"token": token}).get("node") or {}
        token, kind, title = node.get("obj_token"), node.get("obj_type"), node.get("title")
        if not isinstance(token, str) or not ID.fullmatch(token) or not isinstance(kind, str):
            raise StorageError("Invalid Feishu wiki node")
    if kind not in {"bitable", "docx", "doc", "sheet", "file"}:
        raise HTTPException(422, "此知识库节点类型暂不支持关联")
    base_path = f"/open-apis/bitable/v1/apps/{token}"
    if not title:
        if kind == "bitable":
            title = (transport.request("GET", base_path).get("app") or {}).get("name")
        else:
            data = transport.request("POST", "/open-apis/drive/v1/metas/batch_query",
                                     data={"request_docs": [{"doc_token": token, "doc_type": kind}]})
            meta = next((item for item in data.get("metas", []) if item.get("doc_token") == token), {})
            title = meta.get("title")
            if not title and data.get("failed_list"):
                raise HTTPException(422, "飞书未允许读取该文件，请核对文件链接和文档应用权限")
    if not isinstance(title, str) or not title.strip():
        raise StorageError("Feishu returned no document title")
    info = {"source_url": url, "source_type": kind, "source_token": token, "source_title": title,
            "tables": [], "table_id": "", "table_title": "", "views": [], "columns": []}
    if kind != "bitable":
        return info
    tables = [named_item(item, "table_id", "name") for item in list_metadata(transport, base_path + "/tables")]
    if not tables:
        raise HTTPException(422, "应用没有可读取的数据表，请核对飞书高级权限")
    table_id = draft.table_id or table_hint or tables[0]["id"]
    if table_id not in {table["id"] for table in tables}:
        raise HTTPException(422, "所选数据表已移除或不可读取，请重新选择")
    table_path = f"{base_path}/tables/{table_id}"
    views = [named_item(item, "view_id", "view_name") for item in list_metadata(transport, table_path + "/views")]
    if view_hint and (not table_hint or table_hint == table_id) and view_hint in {v["id"] for v in views}:
        views.sort(key=lambda item: item["id"] != view_hint)
    columns = []
    for item in list_metadata(transport, table_path + "/fields"):
        column = named_item(item, "field_id", "field_name")
        columns.append({**column, "format": "date" if item.get("type") == 5 else "files" if item.get("type") == 17 else "text",
                        "sensitive": bool(PROTECTED.search(column["label"])) or item.get("type") in {11, 13, 17}})
    return {**info, "table_id": table_id, "table_title": next(t["label"] for t in tables if t["id"] == table_id),
            "tables": tables, "views": views, "columns": columns}


def make_binding(info: dict, selected: list[SelectedField], previous: dict | None = None) -> dict | None:
    if info["source_type"] != "bitable" or not selected:
        return None
    if len(info["views"]) > 200:
        raise HTTPException(422, "此数据表超过 200 个视图")
    columns = {item["id"]: item for item in info["columns"]}
    ids = {field.id for field in selected}
    if len(ids) != len(selected) or not ids <= columns.keys():
        raise HTTPException(422, "请选择当前表中要显示的字段")
    same_table = previous and (previous["base_token"], previous["table_id"]) == (info["source_token"], info["table_id"])
    old = {item["id"]: item for item in previous["columns"]} if same_table else {}
    mapped = []
    for field in selected:
        column = dict(columns[field.id])
        column["sensitive"] = column["sensitive"] or field.sensitive or bool(old.get(field.id, {}).get("sensitive"))
        if old.get(field.id, {}).get("local_field") and not column["sensitive"]:
            column["local_field"] = old[field.id]["local_field"]
        mapped.append(column)
    if any(column.get("local_field") for column in mapped) and not any(column.get("local_field") == "number" for column in mapped):
        raise HTTPException(422, "保留台账导入字段时，请同时保留工号")
    hire = previous.get("hire_status_field") if same_table else None
    return {"base_token": info["source_token"], "table_id": info["table_id"], "source_url": info["source_url"],
            "views": info["views"], "columns": mapped,
            "hire_status_field": hire if any(col["id"] == hire and not col["sensitive"] for col in mapped) else None}


def read_link(db, key: str, revision: int | None = None):
    row = db.execute("SELECT * FROM feishu_document_links WHERE id=? AND removed=0", (key,)).fetchone()
    if row is None:
        raise HTTPException(404, "该工作台关联已移除或不存在")
    if revision is not None and row["revision"] != revision:
        raise HTTPException(409, "该关联已更新，请重新打开后操作")
    return row


def require_idle_link(db,key):
    if db.execute("SELECT 1 FROM cloud_reviews WHERE link_id=? AND status IN ('pending','executing','uncertain') LIMIT 1",(key,)).fetchone():
        raise HTTPException(409,"请先处理该关联的审核单，再修改或移除来源")


class LinkCatalog:
    def __init__(self, store, defaults):
        self.store = store
        if not defaults:
            return
        with store.connection(write=True) as db:
            for key, binding in defaults.items():
                managed = db.execute("""SELECT id FROM feishu_document_links WHERE source_type='bitable' AND
                                     source_token=? AND table_id=? AND id<>? AND removed=0 AND customized=1""",
                                     (binding.base_token, binding.table_id, key)).fetchone()
                if managed:
                    continue
                label = SEED_LABELS[key]
                url = binding.source_url or f"https://feishu.cn/base/{binding.base_token}"
                settings = binding.model_dump_json()
                db.execute("""INSERT INTO feishu_document_links
                           (id, source_type, source_token, table_id, source_url, source_title, label, binding)
                           VALUES (?, 'bitable', ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(id) DO UPDATE SET source_token=excluded.source_token, table_id=excluded.table_id,
                           source_url=excluded.source_url, binding=excluded.binding, revision=revision+1
                           WHERE customized=0 AND removed=0 AND binding<>excluded.binding""",
                           (key, binding.base_token, binding.table_id, url, label, label, settings))

    def get(self, key: str):
        with self.store.connection() as db:
            return dict(read_link(db, key))

    def listing(self) -> list[dict]:
        with self.store.connection() as db:
            return [dict(row) for row in db.execute("SELECT * FROM feishu_document_links WHERE removed=0 ORDER BY rowid")]

    def store_link(self, key, label, actor, target=None, revision=None) -> None:
        label = label.strip()
        if not label:
            raise HTTPException(422, "请填写工作台显示名称")
        with self.store.connection(write=True) as db:
            if revision is not None:
                read_link(db, key, revision)
                require_idle_link(db,key)
            if target is None:
                db.execute("UPDATE feishu_document_links SET label=?, revision=revision+1, customized=1 WHERE id=?", (label, key))
            else:
                info, binding = target
                identity = (info["source_type"], info["source_token"], info["table_id"])
                clash = db.execute("""SELECT id FROM feishu_document_links WHERE source_type=? AND source_token=?
                                   AND table_id=? AND removed=0 AND id<>?""", (*identity, key)).fetchone()
                if clash:
                    raise HTTPException(409, "该文档或数据表已关联，可在已有条目中修改")
                serialized = json.dumps(binding, ensure_ascii=False, separators=(",", ":")) if binding else None
                existing = db.execute("SELECT * FROM feishu_document_links WHERE id=?", (key,)).fetchone()
                if existing and revision is None:
                    if not existing["removed"] and existing["label"] == label and existing["binding"] == serialized and (
                            existing["source_type"], existing["source_token"], existing["table_id"]) == identity:
                        return
                    raise HTTPException(409, "关联请求已处理，请刷新列表")
                db.execute("""INSERT INTO feishu_document_links
                           (id, source_type, source_token, table_id, table_title, source_url, source_title, label, binding, synced_at, customized)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                           ON CONFLICT(id) DO UPDATE SET source_type=excluded.source_type,source_token=excluded.source_token,
                           table_id=excluded.table_id,table_title=excluded.table_title,source_url=excluded.source_url,source_title=excluded.source_title,
                           label=excluded.label,binding=excluded.binding,synced_at=excluded.synced_at,customized=1,revision=revision+1""",
                           (key, *identity, info["table_title"], info["source_url"], info["source_title"], label, serialized, now_text()))
            record_audit(db, actor, "cloud.link.add" if revision is None else "cloud.link.edit", key, label, {})


def link_summary(row: dict, can_manage: bool) -> dict:
    binding = json.loads(row["binding"]) if row["binding"] else {}
    views = binding.get("views", [])
    table = row["table_id"]
    url = row["source_url"]
    return {"id": row["id"], "label": row["label"], "source_type": row["source_type"], "source_title": row["source_title"],
            "document_group": hashlib.sha256((row["source_type"] + ":" + row["source_token"]).encode()).hexdigest(),
            "can_preview": bool(binding), "table_title": row["table_title"],
            "source_url": url, "url": f"{url}?table={table}" if table else url, "table_id": table, "revision": row["revision"],
            "synced_at": row["synced_at"], "views": [{**v, "url": f"{url}?table={table}&view={v['id']}"} for v in views],
            "columns": binding.get("columns", []) if can_manage else [],
            "ledger_intake": row["id"] == "employee-ledger" and len([c for c in binding.get("columns", []) if c.get("local_field")]) > 1,
            "candidate_linking": bool(row["id"] == "recruitment" and binding.get("hire_status_field"))}


def register_link_management(app: FastAPI, workbench, catalog: LinkCatalog, documents, remote) -> None:
    def manager(request):
        actor = workbench.require_actor(request)
        if not actor.manage_sync:
            raise HTTPException(403, "只有具备同步管理权限的人事可以维护文档关联")
        return actor

    def inspect(draft):
        if documents is None:
            raise HTTPException(409, "此工作台尚未配置飞书应用")
        return remote(lambda: inspect_document(documents.transport, draft))

    @app.post("/api/hr-documents/inspect")
    def inspect_source(request: Request, draft: InspectDocument):
        manager(request)
        info = inspect(draft)
        return {key: value for key, value in info.items() if key != "source_token"}

    @app.post("/api/hr-documents/links", status_code=201)
    def create(request: Request, draft: NewLink):
        actor = manager(request)
        info = inspect(draft.target)
        catalog.store_link(draft.id.hex, draft.label, actor, (info, make_binding(info, draft.target.columns)))
        return {"id": draft.id.hex}

    @app.post("/api/hr-documents/links/{key}/edit")
    def edit(request: Request, key: str, change: EditLink):
        actor = manager(request)
        row = catalog.get(key)
        target = None
        if change.target:
            info = inspect(change.target)
            previous = json.loads(row["binding"]) if row["binding"] else None
            target = info, make_binding(info, change.target.columns, previous)
        catalog.store_link(key, change.label, actor, target, change.revision)
        return {"id": key}

    @app.post("/api/hr-documents/links/{key}/remove")
    def remove(request: Request, key: str, change: LinkRevision):
        actor = manager(request)
        with catalog.store.connection(write=True) as db:
            row = read_link(db, key, change.revision)
            require_idle_link(db,key)
            db.execute("UPDATE feishu_document_links SET removed=1, customized=1, revision=revision+1 WHERE id=?", (key,))
            record_audit(db, actor, "cloud.link.remove", key, row["label"], {})
        return {"id": key}

    @app.post("/api/hr-documents/links/{key}/refresh")
    def refresh(request: Request, key: str, change: LinkRevision):
        workbench.require_actor(request)
        row = catalog.get(key)
        info = inspect(InspectDocument(url=row["source_url"], table_id=row["table_id"] or None))
        if (info["source_type"], info["source_token"], info["table_id"]) != (row["source_type"], row["source_token"], row["table_id"]):
            raise HTTPException(409, "文档指向已变更，请重新核对关联")
        binding = json.loads(row["binding"]) if row["binding"] else {}
        for selection in ("columns", "views"):
            if {entry["id"] for entry in binding.get(selection, [])} - {entry["id"] for entry in info[selection]}:
                raise HTTPException(409, "已关联的字段或视图发生变更，请编辑关联并重新读取结构")
        names = {view["id"]: view["label"] for view in info["views"]}
        renamed = False
        for view in binding.get("views", []):
            if view["label"] != names[view["id"]]:
                view["label"] = names[view["id"]]
                renamed = True
        with catalog.store.connection(write=True) as db:
            read_link(db, key, change.revision)
            db.execute("UPDATE feishu_document_links SET source_title=? WHERE source_type=? AND source_token=? AND removed=0",
                       (info["source_title"], info["source_type"], info["source_token"]))
            if renamed:
                db.execute("UPDATE feishu_document_links SET binding=?, customized=1, revision=revision+1 WHERE id=?",
                           (json.dumps(binding, ensure_ascii=False), key))
            db.execute("UPDATE feishu_document_links SET source_title=?, table_title=?, synced_at=? WHERE id=?",
                       (info["source_title"], info["table_title"], now_text(), key))
        return {"id": key}
