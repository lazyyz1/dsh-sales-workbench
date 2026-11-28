"""Versioned, encrypted document snapshots and verified workbench writes."""

import hmac
import json
import logging
import os
import re
import secrets
from urllib.parse import urlencode, urlsplit
import sqlite3
import threading
import time
from concurrent.futures import Future
from contextlib import contextmanager, nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from cloud_content import (
    base_columns,
    base_row,
    digest,
    packed,
    read_base_delete,
    read_content,
    sheet_units,
    simple_value,
    single_select_options,
    stop,
    table_path,
    validate_change,
    write_change,
)
from cloud_links import list_metadata, parse_document, read_link
from cloud_notification import (WriteNotification, batch_card, change_card, change_fields, change_url,
                                deliver_write_notification, inbound_card, record_subject, record_type, restricted_fields)
from local_store import now_text, record_audit
from storage import FeishuApiError, StorageError


class Unit(BaseModel):
    unit: str = Field(default="main", pattern=r"^[A-Za-z0-9_-]{1,128}$")


class RowKey(Unit):
    key: str = Field(default="", max_length=128)


class DeletePreview(RowKey):
    base: dict[str, Any]


class WriteRequest(Unit):
    op: Literal["add", "edit", "delete"]
    key: str = Field(default="", max_length=128)
    field: str = Field(default="", max_length=128)
    value: str | int | float | bool | None = None
    base: Any = None
    fields: dict[str, str | int | float | bool] | None = Field(default=None, max_length=40)
    delete_confirmation: str | None = Field(default=None, pattern=r"^[0-9]{1,12}\.[0-9a-f]{64}$", max_length=77)


class Commit(WriteRequest):
    request_id: UUID


class BatchCommit(Unit):
    request_id: UUID
    items: list[WriteRequest] = Field(min_length=2, max_length=100)


class Decision(Unit):
    review: UUID
    action: Literal["approve", "reject", "reconcile"]


LOCK_SECONDS = 120
SYNC_INTERVAL = 20
ROW_OPS = ('add', 'edit', 'delete', 'left_view')
logger = logging.getLogger(__name__)


def settings(store):
    path = Path(os.environ.get("HR_CLOUD_SYNC_CONFIG") or store.path.with_name("cloud-sync.json"))
    return json.loads(path.read_text(encoding="utf-8-sig")) if path.is_file() else {}


def identity(link, unit):
    return link["source_type"] + ":" + link["source_token"] + "/" + (link["table_id"] or unit)


def scope(link):
    return digest([link[k] for k in ("source_type", "source_token", "table_id", "binding")])


def signature(doc):
    return digest({k: v for k, v in doc.items() if k != "rev"})


def outgoing_conflict(old, fresh, change):
    if old["kind"] == "sheet":
        return signature(old) != signature(fresh)
    if old["columns"] != fresh["columns"] or old.get("allow_delete") != fresh.get("allow_delete"):
        return True
    if change["op"] == "add":
        return False
    key = change["key"]
    return packed(old["rows"].get(key)) != packed(fresh["rows"].get(key)) or old["guard"].get(key) != fresh[
        "guard"
    ].get(key)


def row_diff(key, op, before, after):
    values = before or after or {}
    name = next((simple_value(v) for v in values.values() if isinstance(simple_value(v), str)), "")
    if op == "edit" and before is not None and after is not None:
        fields = [f for f in dict.fromkeys([*before, *after]) if packed(before.get(f)) != packed(after.get(f))]
        if fields:
            before = {f: before.get(f) for f in fields}
            after = {f: after.get(f) for f in fields}
    return {"key": key, "label": name[:80], "op": op, "before": before, "after": after}


def changes(old, new):
    old = old or {"rows": {}, "views": {}, "columns": {}, "guard": {}, "order": []}
    output = []
    for key in dict.fromkeys([*old["order"], *new["order"]]):
        a, b = old["rows"].get(key), new["rows"].get(key)
        if packed(a) == packed(b) and old["guard"].get(key) == new["guard"].get(key):
            continue
        output.append(
            row_diff(key, "add" if a is None else "delete" if b is None else "edit", a, b)
        )
    for key in sorted(old["views"].keys() | new["views"].keys()):
        a, b = old["views"].get(key), new["views"].get(key)
        if a != b:
            output.append({"key": key, "op": "view", "before": a, "after": b})
    if old["columns"] != new["columns"]:
        output.append({"key": "columns", "op": "structure", "before": old["columns"], "after": new["columns"]})
    if old["order"] != new["order"] and set(old["order"]) == set(new["order"]):
        output.append({"key": "order", "op": "structure", "before": old["order"], "after": new["order"]})
    for key in ("title", "grid", "merges", "column_order", "select_options", "select_option_colors"):
        if old.get(key) != new.get(key):
            output.append({"key": key, "op": "structure", "before": old.get(key), "after": new.get(key)})
    return output


BRIEF_ROWS = 50
BRIEF_FIELDS = 6
BRIEF_TEXT = 80


def _short(value):
    """One cell as short display text for the history list."""
    value = simple_value(value)
    if value is None or value == "":
        return None
    if isinstance(value, list):
        value = " ".join(str(simple_value(item.get("text") or item.get("name") or item) if isinstance(item, dict) else item)
                         for item in value)
    elif isinstance(value, dict):
        value = value.get("text") or value.get("name") or json.dumps(value, ensure_ascii=False)
    text = str(value)
    return text if len(text) <= BRIEF_TEXT else text[:BRIEF_TEXT - 1] + "…"


def brief(diff):
    """What a sync changed, small enough to keep: per record the operation, its label and up to a few field edits."""
    items, structure = [], 0
    for item in diff:
        if item.get("op") not in ROW_OPS:
            structure += 1
            continue
        if len(items) >= BRIEF_ROWS:
            continue
        before, after = item.get("before") or {}, item.get("after") or {}
        fields = []
        if item["op"] == "edit" and isinstance(before, dict) and isinstance(after, dict):
            for field in list(dict.fromkeys([*before, *after]))[:BRIEF_FIELDS]:
                fields.append({"field": field, "before": _short(before.get(field)), "after": _short(after.get(field))})
        items.append({"op": item["op"], "key": item.get("key"), "label": item.get("label", ""), "fields": fields})
    return {"items": items, "structure": structure}


def summarize(direction, data):
    """Describe one history entry without exposing whole rows."""
    try:
        payload = json.loads(data)
    except (TypeError, ValueError):
        return None
    if direction == "out":
        if "batch" in payload:
            batch = payload["batch"]
            return {"batch": True, "count": len(batch["items"]), "op": batch["op"],
                    "items": [{"op": item["op"], "label": item["label"]} for item in batch["items"]]}
        change = payload.get("change") or {}
        first = (payload.get("changes") or [{}])[0]
        if change.get("op") == "edit" and change.get("fields"):
            row = {**first, "op": "edit"}
            return {"key": change.get("key"), "label": first.get("label", ""), **brief([row])}
        before = (change.get("before") or {}).get(change.get("field")) if change.get("op") == "edit" else None
        return {"op": change.get("op"), "key": change.get("key"), "label": first.get("label", ""),
                "field": change.get("field"), "before": before, "value": change.get("value"),
                "fields": change.get("fields")}
    detail = payload.get("brief") or (brief(payload["changes"]) if payload.get("changes") else None)
    return {"count": payload.get("count", len(payload.get("changes") or [])), **(detail or {})}


def baseline(db, key, unit, fingerprint):
    row = db.execute(
        "SELECT version,hr_decrypt(contents) AS data FROM cloud_approved WHERE link_id=? AND unit=? AND scope=?",
        (key, unit, fingerprint),
    ).fetchone()
    return (row["version"], json.loads(row["data"])) if row else (0, None)


def snapshot_version(db, key, unit, fingerprint):
    """Read the revision of an approved snapshot without decrypting the document."""
    row = db.execute("SELECT version FROM cloud_approved WHERE link_id=? AND unit=? AND scope=?",
                     (key, unit, fingerprint)).fetchone()
    return row['version'] if row else 0


def store_snapshot(db, key, unit, fingerprint, version, data):
    db.execute(
        """INSERT INTO cloud_approved VALUES(?,?,?,?,hr_encrypt(?)) ON CONFLICT(link_id,unit) DO UPDATE SET
               scope=excluded.scope,version=excluded.version,contents=excluded.contents""",
        (key, unit, fingerprint, version + 1, packed(data)),
    )


def active(db, key, unit):
    return db.execute(
        """SELECT *,hr_decrypt(payload) AS data FROM cloud_reviews WHERE link_id=? AND unit=?
                      AND status IN ('pending','executing','uncertain')""",
        (key, unit),
    ).fetchone()


@contextmanager
def approval_lane(store, wait=0.0):
    """Serialize writes to Feishu, waiting up to `wait` seconds for the current writer to finish."""
    lease = sqlite3.connect(str(store.path) + ".cloud-executor.sqlite3", timeout=wait, isolation_level=None)
    try:
        try:
            lease.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as error:
            raise HTTPException(409, "另一位同事正在保存，请稍后重试") from error
        yield
    finally:
        lease.close()


SCAN_FOLDERS = 150
SCAN_DOCUMENTS = 2000
SCAN_DEPTH = 6
FOLDER_LINK = re.compile(r"^https://(?:[A-Za-z0-9-]+\.)*feishu\.cn/drive/folder/([A-Za-z0-9]{10,64})/?(?:[?#].*)?$")


def scan_folder(api, token, name, add, warnings, budget):
    """Walk a Drive folder and every folder inside it, adding each document found."""
    queue, seen = [(token, name, 0)], {token}
    while queue:
        if budget["folders"] >= SCAN_FOLDERS:
            warnings.append(name + "：文件夹太多，只扫描了一部分")
            return
        folder, label, depth = queue.pop(0)
        budget["folders"] += 1
        cursor, pages = None, set()
        try:
            for _ in range(100):
                query = {"folder_token": folder, "page_size": 200}
                if cursor:
                    query["page_token"] = cursor
                result = api.request("GET", "/open-apis/drive/v1/files", query=query)
                for item in result.get("files", []):
                    if item.get("type") == "folder":
                        sub_token = item.get("token")
                        if isinstance(sub_token, str) and sub_token not in seen and depth < SCAN_DEPTH:
                            seen.add(sub_token)
                            queue.append((sub_token, label + " / " + str(item.get("name", "")), depth + 1))
                    elif budget["documents"] < SCAN_DOCUMENTS:
                        add(item.get("name"), item.get("url"), label)
                if not result.get("has_more"):
                    break
                cursor = result.get("next_page_token") or result.get("page_token")
                if not cursor or cursor in pages:
                    raise StorageError("Invalid folder cursor")
                pages.add(cursor)
        except (StorageError, KeyError, TypeError):
            warnings.append(label + "：无法完整读取，请确认已把这个文件夹共享给应用")


def scan_wiki(api, host, add, warnings, budget):
    """List the documents in every wiki space the application is a member of."""
    try:
        spaces, cursor = [], None
        for _ in range(20):
            query = {"page_size": 50, **({"page_token": cursor} if cursor else {})}
            result = api.request("GET", "/open-apis/wiki/v2/spaces", query=query)
            spaces += [s for s in result.get("items", []) if isinstance(s.get("space_id"), str)]
            cursor = result.get("page_token") if result.get("has_more") else None
            if not cursor:
                break
        if not spaces:
            warnings.append("知识库：应用还没有加入任何知识库。需要的话，请在飞书里把应用添加为知识库成员")
            return
    except FeishuApiError:
        warnings.append("知识库：无法读取，请确认应用已开通知识库权限并被加入知识库")
        return
    except (StorageError, KeyError, TypeError):
        warnings.append("知识库：暂时无法读取")
        return
    for space in spaces[:30]:
        budget["spaces"] += 1
        place = "知识库 · " + str(space.get("name", ""))
        queue, nodes = [None], 0
        try:
            while queue and nodes < 1500:
                parent, cursor = queue.pop(0), None
                for _ in range(40):
                    query = {"page_size": 50, **({"parent_node_token": parent} if parent else {}), **({"page_token": cursor} if cursor else {})}
                    result = api.request("GET", f"/open-apis/wiki/v2/spaces/{space['space_id']}/nodes", query=query)
                    for node in result.get("items", []):
                        nodes += 1
                        if node.get("obj_type") in ("docx", "sheet", "bitable") and isinstance(node.get("node_token"), str) and budget["documents"] < SCAN_DOCUMENTS:
                            add(node.get("title") or "未命名", f"https://{host}/wiki/{node['node_token']}", place)
                        if node.get("has_child") and isinstance(node.get("node_token"), str):
                            queue.append(node["node_token"])
                    cursor = result.get("page_token") if result.get("has_more") else None
                    if not cursor:
                        break
        except (StorageError, FeishuApiError, KeyError, TypeError):
            warnings.append(place + "：无法完整读取")


def register_reviews(app: FastAPI, workbench, catalog, documents, remote):
    store = workbench.store
    delete_secret = secrets.token_bytes(32)
    locks: dict[tuple[str, str, str], dict] = {}
    locks_guard = threading.Lock()
    checked: dict[tuple[str, str], tuple[float, str, str]] = {}
    sync_guard = threading.Lock()
    sync_flights: dict[tuple[str, str, str, int, bool], Future[dict]] = {}
    inbound_targets = {}

    def provider():
        if not documents:
            raise HTTPException(409, "飞书应用尚未配置")
        return documents.transport

    def permitted(link, unit):
        return documents is not None

    def live_locks(key, unit):
        """Return unexpired row locks for one sheet, dropping expired ones."""
        now = time.time()
        with locks_guard:
            for lock_key in [k for k, v in locks.items() if v["until"] <= now]:
                del locks[lock_key]
            return {k[2]: v for k, v in locks.items() if k[0] == key and k[1] == unit}

    def fetch(link, unit, *, parallel_views=False):
        doc = remote(lambda: read_content(provider(), link, unit, parallel_views=parallel_views))
        if len(packed(doc).encode()) > 8 * 1024 * 1024:
            stop("内容超过单次完整审核容量，请缩小范围")
        return doc

    def delete_signature(actor, link, unit, row, expires, fingerprint):
        context = packed([actor.id, link["id"], scope(link), unit, row, expires, fingerprint]).encode()
        return hmac.digest(delete_secret, context, "sha256").hex()

    @app.post("/api/hr-documents/{key}/delete-preview")
    def delete_preview(request: Request, key: str, form: DeletePreview):
        """Confirm the row still matches Feishu and issue a short-lived confirmation for one person and row."""
        actor = workbench.require_actor(request)
        link = catalog.get(key)
        if not permitted(link, form.unit) or link["source_type"] != "bitable" or form.unit != "main":
            raise HTTPException(422, "此内容无法预览整行删除")
        held = live_locks(key, form.unit).get(form.key)
        if held and held["actor"] != actor.id:
            stop("此记录正在被其他人编辑，请稍后再试")
        with store.connection() as db:
            link = dict(read_link(db, key))
            _, doc = baseline(db, key, form.unit, scope(link))
            if not doc:
                stop("请先同步当前数据表")
            if active(db, key, form.unit):
                stop("此文档有未处理的同步单或写入结果，请先处理")
        validate_change(doc, "delete", form.key, "", None)
        if packed(doc["rows"][form.key]) != packed(form.base):
            stop("这一行刚被更新，请刷新后重新核对")
        fingerprint, hidden_fields = remote(lambda: read_base_delete(provider(), link, doc, form.key))
        expires = int(time.time()) + LOCK_SECONDS
        signature = delete_signature(actor, link, form.unit, form.key, expires, fingerprint)
        return {"confirmation": f"{expires}.{signature}", "hidden_fields": hidden_fields}

    @app.get("/api/hr-documents/reviews/pending")
    def pending_reviews(request: Request):
        """List the open Feishu imports and unsettled write results the caller may act on, without their contents."""
        actor = workbench.require_actor(request)
        with store.connection() as db:
            rows = db.execute(
                """SELECT r.id,r.link_id,r.unit,r.scope,r.direction,r.status,r.author,r.created_at,
                          l.label,l.source_title,l.source_type,l.source_token,l.table_id,l.binding,
                          (SELECT a.actor_name FROM audit a WHERE a.entity_id=r.id ORDER BY a.id LIMIT 1) AS actor
                   FROM cloud_reviews r JOIN feishu_document_links l ON l.id=r.link_id AND l.removed=0
                   WHERE (r.direction='in' AND r.status='pending') OR r.status='uncertain'
                   ORDER BY r.created_at, r.id LIMIT 200"""
            ).fetchall()
        items = [{"id": row["id"], "link_id": row["link_id"], "unit": row["unit"], "direction": row["direction"],
                  "status": row["status"], "created_at": row["created_at"], "submitted_by": row["actor"],
                  "title": row["label"] or row["source_title"],
                  "href": "/?panel=hr-workbench&cloud=" + row["link_id"]}
                 for row in rows
                 if row["scope"] == scope(row) and (actor.review_employee_imports or row["author"] == actor.id)]
        return {"items": items}

    @app.get("/api/hr-documents/catalog")
    def discover(request: Request, q: str = "", search: bool = False, page_token: str = "", scan: bool = False, folder_url: str = ""):
        actor = workbench.require_actor(request)
        if not actor.manage_sync:
            raise HTTPException(403, "需要文档关联管理权限")
        found = {}
        budget = {"folders": 0, "spaces": 0, "documents": 0}

        def add(title, url, location):
            if isinstance(title, str) and isinstance(url, str):
                try:
                    canonical, kind, *_ = parse_document(url)
                except HTTPException:
                    return
                if canonical not in found:
                    budget["documents"] += 1
                found.setdefault(canonical, {"title": title, "url": canonical, "kind": kind, "location": location})

        for row in catalog.listing():
            add(row["source_title"], row["source_url"], "已关联")
        warnings = []
        directory_config = settings(store)
        searching = search and q.strip() != ""
        if not searching:
            for original in directory_config.get("documents", []):
                url, kind, token, _, _ = parse_document(original["url"])
                try:
                    if kind == "docx":
                        title = provider().request("GET", f"/open-apis/docx/v1/documents/{token}")["document"]["title"]
                    elif kind == "bitable":
                        title = provider().request("GET", f"/open-apis/bitable/v1/apps/{token}")["app"]["name"]
                    else:
                        from cloud_links import InspectDocument, inspect_document

                        title = inspect_document(provider(), InspectDocument(url=url))["source_title"]
                    add(title, url, original.get("location", "已授权来源"))
                except (StorageError, KeyError, HTTPException):
                    warnings.append("已登记的来源暂时无法读取标题")
            for folder in directory_config.get("folders", []):
                scan_folder(provider(), folder["token"], folder["name"], add, warnings, budget)
            if folder_url.strip():
                match = FOLDER_LINK.fullmatch(folder_url.strip())
                if not match:
                    raise HTTPException(422, "请粘贴飞书云空间的文件夹链接（形如 https://…feishu.cn/drive/folder/…）")
                scan_folder(provider(), match.group(1), "指定的文件夹", add, warnings, budget)
            if scan:
                hosts = {urlsplit(u).netloc for u in found} or ({directory_config["domain"]} if directory_config.get("domain") else set())
                if hosts:
                    scan_wiki(provider(), sorted(hosts)[0], add, warnings, budget)
                else:
                    warnings.append("知识库：还不知道飞书的域名，请先关联一份文档，或在私有配置里填写 domain")
        next_page = None
        if searching:
            body = {"query": q.strip()[:80], "page_size": 20}
            if page_token:
                body["page_token"] = page_token
            result = remote(lambda: provider().request("POST", "/open-apis/search/v2/doc_wiki/search", data=body))
            for item in result.get("res_units", []):
                meta = item.get("result_meta") or {}
                add(re.sub("<[^>]+>", "", item.get("title_highlighted") or ""), meta.get("url"), "飞书搜索")
            next_page = result.get("page_token") if result.get("has_more") else None
        items = [v for v in found.values() if q.casefold() in v["title"].casefold()]
        return {
            "items": items,
            "warnings": warnings,
            "next": next_page,
            "stats": {"documents": len(items), "places": len({v["location"] for v in items}), "folders": budget["folders"], "spaces": budget["spaces"]},
        }

    @app.get("/api/hr-documents/{key}/units")
    def units(request: Request, key: str):
        workbench.require_actor(request)
        link = catalog.get(key)
        if link["source_type"] == "sheet":
            return {
                "units": [
                    {"id": s["sheet_id"], "name": s["title"]}
                    for s in remote(lambda: sheet_units(provider(), link))
                ]
            }
        return {"units": [{"id": "main", "name": link["table_title"] or link["source_title"]}]}

    @app.get("/api/hr-documents/{key}/fields")
    def table_fields(request: Request, key: str, unit: str = "main"):
        """List Base field metadata and the option names of synchronized single-select fields."""
        workbench.require_actor(request)
        link = catalog.get(key)
        if link["source_type"] != "bitable":
            return {"fields": []}
        meta = remote(lambda: list_metadata(provider(), table_path(link) + "/fields"))
        chosen = {c["id"] for c in json.loads(link["binding"] or "{}").get("columns", [])}
        return {"fields": [
            {"id": f["field_id"], "name": f["field_name"], "type": f.get("type"),
             "selected": f["field_id"] in chosen, "editable": f.get("type") in (1, 2, 3, 5, 7),
             "options": single_select_options(f) if f["field_id"] in chosen else []}
            for f in meta if isinstance(f.get("field_id"), str) and isinstance(f.get("field_name"), str)
        ]}

    @app.get("/api/hr-documents/{key}/workspace")
    def workspace(request: Request, key: str, unit: str = "main"):
        actor = workbench.require_actor(request)
        with store.connection() as db:
            link = read_link(db, key)
            sc = scope(link)
            version, doc = baseline(db, key, unit, sc)
            synced = db.execute(
                """SELECT a.at FROM audit a JOIN cloud_reviews r ON r.id=a.entity_id
                   WHERE r.link_id=? AND r.unit=? AND r.scope=? AND r.status='applied'
                   AND a.action IN ('cloud.review.import','cloud.review.write') ORDER BY a.id DESC LIMIT 1""",
                (key, unit, sc),
            ).fetchone()
            plan = active(db, key, unit)
            summary = None
            if plan:
                payload = json.loads(plan["data"]) if plan["scope"] == sc else {}
                summary = {k: plan[k] for k in ("id", "direction", "status", "author", "notification")}
                summary.update(
                    columns=(payload.get("snapshot") or doc or {}).get("columns", {}),
                    changes=payload.get("changes", []),
                    can_approve=bool(
                        actor.review_employee_imports and plan["direction"] == "in" and plan["scope"] == sc
                    ),
                )
            history = [
                {**{k: r[k] for k in ("id", "direction", "status", "created_at", "notification", "result", "actor")},
                 "summary": summarize(r["direction"], r["data"])}
                for r in db.execute(
                    """SELECT r.id,r.direction,r.status,r.created_at,r.notification,r.result,hr_decrypt(r.payload) AS data,
                              (SELECT a.actor_name FROM audit a WHERE a.entity_id=r.id ORDER BY a.id LIMIT 1) AS actor
                       FROM cloud_reviews r WHERE r.link_id=? AND r.unit=? AND r.scope=? AND r.notification!='batched'
                       ORDER BY r.rowid DESC LIMIT 30""",
                    (key, unit, sc),
                )
            ]
            conflict = None
            if history and history[0]["status"] == "conflict":
                conflict = json.loads(
                    db.execute(
                        "SELECT hr_decrypt(payload) FROM cloud_reviews WHERE id=?", (history[0]["id"],)
                    ).fetchone()[0]
                ).get("conflict")
        with sync_guard:
            last_check = checked.get((key, unit))
        return {
            "version": version,
            "snapshot_scope": sc,
            "document": doc,
            "last_synced_at": last_check[1] if last_check and last_check[2] == sc else (synced["at"] if synced else None),
            "pending": summary,
            "history": history,
            "writable": permitted(link, unit),
            "can_review": actor.review_employee_imports,
            "conflict": conflict,
            "locks": [
                {"key": row, "by": lock["name"], "mine": lock["actor"] == actor.id}
                for row, lock in live_locks(key, unit).items()
            ],
        }

    @app.get("/api/hr-documents/{key}/notification-status")
    def notification_status(request: Request, key: str, unit: str = "main"):
        """Report delivery outcomes for the recent history without reading document contents."""
        workbench.require_actor(request)
        with store.connection() as db:
            link = read_link(db, key)
            rows = db.execute("""SELECT id,notification FROM cloud_reviews WHERE link_id=? AND unit=? AND scope=?
                                 AND notification!='batched' ORDER BY rowid DESC LIMIT 30""", (key, unit, scope(link)))
            return {row['id']: row['notification'] for row in rows}

    def queue(key, unit, link, version, actor, rid, payload):
        """Record an incoming snapshot awaiting approval."""
        with store.connection(write=True) as db:
            if scope(read_link(db, key)) != scope(link) or baseline(db, key, unit, scope(link))[0] != version:
                stop("本地基线已变更，请重新检查")
            if active(db, key, unit):
                stop("请先处理当前待审单")
            if db.execute("SELECT 1 FROM cloud_reviews WHERE id=?", (rid,)).fetchone():
                stop("本次提交已受理，请刷新审核记录")
            db.execute(
                """INSERT INTO cloud_reviews(id,link_id,unit,scope,version,direction,status,author,created_at,payload,notification)
                       VALUES(?,?,?,?,?,'in','pending',?,?,hr_encrypt(?),'none')""",
                (rid, key, unit, scope(link), version, actor.id, now_text(), packed(payload)),
            )
            record_audit(db, actor, "cloud.review.submit", rid, link["source_title"], {"direction": "in"})

    @app.get("/api/hr-documents/{key}/remote-status")
    def remote_status(request: Request, key: str, unit: str = "main"):
        """Check the selected approved snapshot without opening a review or importing data."""
        workbench.require_actor(request)
        link = catalog.get(key)
        with store.connection() as db:
            version, approved = baseline(db, key, unit, scope(link))
        if approved is None:
            return {"version": version, "changed": None}
        fresh = fetch(link, unit)
        return {"version": version, "changed": bool(changes(approved, fresh))}

    @app.post("/api/hr-documents/{key}/compare")
    def compare(request: Request, key: str, form: Unit):
        actor = workbench.require_actor(request)
        link = catalog.get(key)
        if not actor.review_employee_imports:
            raise HTTPException(403, "需要人事审核权限")
        with store.connection() as db:
            version, old = baseline(db, key, form.unit, scope(link))
        new = fetch(link, form.unit)
        with store.connection(write=True) as db:
            read_link(db, key, link["revision"])
            db.execute("UPDATE feishu_document_links SET synced_at=? WHERE id=?", (now_text(), key))
        diff = changes(old, new)
        if old and not diff and old["title"] == new["title"]:
            return {"count": 0}
        if link["source_type"] == "bitable" and old:
            for missing in old["rows"].keys() - new["rows"].keys():
                try:
                    provider().request("GET", table_path(link) + "/records/" + missing)
                except FeishuApiError as error:
                    if str(error.feishu_code) == "1254043":
                        continue
                    stop("缺失记录的删除状态无法确认，请核对飞书行权限")
                if not new["views"]:
                    stop("可见范围变化，无法确认删除")
                for item in diff:
                    if item["key"] == missing and item["op"] == "delete":
                        item["op"] = "left_view"
        rid = str(uuid4())
        queue(key, form.unit, link, version, actor, rid, {"snapshot": new, "changes": diff})
        return {"id": rid, "count": len(diff)}

    @app.post("/api/hr-documents/{key}/sync")
    def sync(request: Request, key: str, form: Unit, force: bool = False):
        """Return the approved snapshot revision after a shared or throttled Feishu read."""
        return pull(workbench.require_actor(request), key, form.unit, force=force, target=inbound_targets.get((key, form.unit)))

    def pull(actor, key, unit, *, force=False, target=None, send_notice=True):
        with store.connection() as db:
            source_scope = scope(read_link(db, key))
        flight_key = (key, unit, source_scope, id(target), send_notice)
        with sync_guard:
            flight = sync_flights.get(flight_key)
            last_check = checked.get((key, unit))
            throttled = (not force and last_check is not None and last_check[2] == source_scope
                         and time.monotonic() - last_check[0] < SYNC_INTERVAL)
            leader = flight is None and not throttled
            if leader:
                flight = sync_flights[flight_key] = Future()
        if flight is None:
            with store.connection() as db:
                sc = scope(read_link(db, key))
                version = snapshot_version(db, key, unit, sc)
            return {"changed": 0, "keys": [], "skipped": True, "version": version, "snapshot_scope": sc}
        if not leader:
            return flight.result()
        try:
            result = pull_once(actor, key, unit, source_scope, target=target, send_notice=send_notice)
        except BaseException as error:
            flight.set_exception(error)
            raise
        else:
            flight.set_result(result)
            return result
        finally:
            with sync_guard:
                del sync_flights[flight_key]

    def mark_checked(key, unit, sc):
        with sync_guard:
            checked[(key, unit)] = (time.monotonic(), now_text(), sc)

    def pull_once(actor, key, unit, source_scope, *, target, send_notice):
        with approval_lane(store, wait=10):
            with store.connection() as db:
                link = dict(read_link(db, key))
                sc = scope(link)
                if sc != source_scope:
                    stop("飞书来源已变化，请重新同步")
                version, old = baseline(db, key, unit, sc)
                if target is not None:
                    target.check(link)
                plan = active(db, key, unit)
            if plan and plan["status"] in ("executing", "uncertain"):
                stop("有未核对的写入结果，请先处理")
            fresh = fetch(link, unit)
            diff = changes(old, fresh)
            if old and not diff and old["title"] == fresh["title"]:
                mark_checked(key, unit, sc)
                return {"changed": 0, "keys": [], "version": version, "snapshot_scope": sc}
            rid = str(uuid4())
            keys = [item["key"] for item in diff if item["op"] in ROW_OPS]
            destination, notification = configured_notification() if send_notice and target is not None and old is not None else (None, 'none')
            with store.connection(write=True) as db:
                if scope(read_link(db, key)) != sc or snapshot_version(db, key, unit, sc) != version:
                    stop("来源或基线已变化，请重试")
                db.execute(
                    """UPDATE cloud_reviews SET status='superseded',result='已由自动同步取代'
                           WHERE link_id=? AND unit=? AND status='pending' AND direction='in'""",
                    (key, unit),
                )
                db.execute(
                    """INSERT INTO cloud_reviews(id,link_id,unit,scope,version,direction,status,author,reviewer,
                              created_at,payload,notification) VALUES(?,?,?,?,?,'in','applied',?,?,?,hr_encrypt(?),?)""",
                    (rid, key, unit, sc, version, actor.id, actor.id, now_text(), packed({"keys": keys[:500], "count": len(diff), "brief": brief(diff)}), notification),
                )
                store_snapshot(db, key, unit, sc, version, fresh)
                db.execute("UPDATE feishu_document_links SET synced_at=? WHERE id=?", (now_text(), key))
                record_audit(db, actor, "cloud.review.import", rid, link["source_title"], {"auto": True, "changes": len(diff)})
            mark_checked(key, unit, sc)
        if destination is not None:
            notify(rid, destination, lambda: inbound_card(link, len(diff), change_url(provider(), link, unit, '', 'delete')))
        return {"changed": len(diff), "keys": keys[:200], "version": version + 1, "snapshot_scope": sc}

    @app.post("/api/hr-documents/{key}/lock")
    def lock_row(request: Request, key: str, form: RowKey):
        """Claim one row for editing; a claim lapses after two minutes unless renewed."""
        actor = workbench.require_actor(request)
        link = catalog.get(key)
        if not permitted(link, form.unit) or not form.key:
            raise HTTPException(422, "无法锁定此内容")
        lock_key = (key, form.unit, form.key)
        with locks_guard:
            now = time.time()
            held = locks.get(lock_key)
            if held and held["until"] > now and held["actor"] != actor.id:
                raise HTTPException(409, held["name"] + "正在编辑这一行，请稍后再试")
            until = now + LOCK_SECONDS
            locks[lock_key] = {"actor": actor.id, "name": actor.name, "until": until}
        return {"until": until}

    @app.post("/api/hr-documents/{key}/unlock")
    def unlock_row(request: Request, key: str, form: RowKey):
        actor = workbench.require_actor(request)
        with locks_guard:
            held = locks.get((key, form.unit, form.key))
            if held and held["actor"] == actor.id:
                del locks[(key, form.unit, form.key)]
        return {}

    def mark_uncertain(rid):
        with store.connection(write=True) as db:
            db.execute("UPDATE cloud_reviews SET status='uncertain',result=? WHERE id=?", ("写回结果需人工核对", rid))

    def verify_base_edit(link, fresh, old, key, expected):
        """Verify every changed cell of the target record and retain the last synced view membership."""
        metadata = remote(lambda: base_columns(provider(), link))
        if metadata["columns"] != fresh["columns"]:
            stop("飞书字段已变化，请重新核对写入结果")
        actual = remote(lambda: base_row(provider(), link, metadata["columns"], key))
        for field, value in expected.items():
            if packed(simple_value(actual[field])) != packed(value):
                stop("写入值与回读不一致")
        accepted_row = {**old["rows"][key], **{field: actual[field] for field in expected}}
        accepted = {**old, "rows": {**old["rows"], key: accepted_row}}
        for property_name in ("select_options", "select_option_colors"):
            if property_name in metadata:
                accepted[property_name] = metadata[property_name]
            else:
                accepted.pop(property_name, None)
        return accepted

    def verify_and_advance(link, unit, fresh, ch, actual_key, old, *, parallel_views, record_only):
        """Confirm the write and advance the affected row and observed single-select options."""
        if record_only:
            return verify_base_edit(link, fresh, old, actual_key, ch.get("fields") or {ch["field"]: ch["value"]})
        after = fetch(link, unit, parallel_views=parallel_views)
        actual = after["rows"].get(actual_key)
        if ch["op"] == "delete":
            if actual is not None:
                stop("回读仍有目标内容")
            if fresh["kind"] == "bitable":
                try:
                    provider().request("GET", table_path(link) + "/records/" + actual_key)
                except FeishuApiError as exc:
                    if str(exc.feishu_code) != "1254043":
                        raise
                else:
                    stop("记录仍然存在")
        else:
            expected = ch.get("fields") or {ch["field"]: ch["value"]}
            rec = None
            if actual is None and fresh["kind"] == "bitable":
                rec = provider().request("GET", table_path(link) + "/records/" + actual_key)["record"]
                if rec.get("record_id") != actual_key:
                    stop("回读记录标识不符")
            for fid, want in expected.items():
                value = actual.get(fid) if actual is not None else None
                if rec is not None:
                    value = rec["fields"].get(fresh["columns"][fid]["name"])
                if packed(simple_value(value)) != packed(want):
                    stop("写入值与回读不一致")
        # Unrelated row changes still need a sync.
        accepted = json.loads(packed(old))
        if actual is None:
            accepted["rows"].pop(actual_key, None)
            accepted["guard"].pop(actual_key, None)
            accepted["order"] = [k for k in accepted["order"] if k != actual_key]
        else:
            if ch["op"] == "edit":
                accepted["rows"][actual_key].update({fid: actual[fid] for fid in expected})
            else:
                accepted["rows"][actual_key] = actual
            if actual_key in after["guard"]:
                accepted["guard"][actual_key] = after["guard"][actual_key]
            if actual_key not in accepted["order"]:
                accepted["order"].append(actual_key)
        for v, view in accepted["views"].items():
            keys = view["keys"]
            if actual_key not in after["views"][v]["keys"]:
                view["keys"] = [k for k in keys if k != actual_key]
            elif actual_key not in keys:
                keys.append(actual_key)
        if "rev" in after:
            accepted["rev"] = after["rev"]
        if accepted["columns"] == after["columns"]:
            for option_property in ("select_options", "select_option_colors"):
                if option_property in after:
                    accepted[option_property] = after[option_property]
                else:
                    accepted.pop(option_property, None)
        return accepted

    def configured_notification():
        try:
            target = WriteNotification.parse(settings(store))
            return target, 'sending' if target is not None else 'none'
        except (OSError, ValueError):
            logger.warning('Invalid Feishu write notification configuration')
            return None, 'failed'

    def notify(rid, destination, card):
        try:
            outcome = deliver_write_notification(destination, card())
        except Exception as error:
            outcome = 'unknown'
            logger.warning('Could not determine Feishu notification result for %s (%s)', rid, type(error).__name__)
        try:
            with store.connection(write=True) as db:
                db.execute('UPDATE cloud_reviews SET notification=? WHERE id=?', (outcome, rid))
        except StorageError as error:
            logger.warning('Could not persist Feishu notification result for %s (%s)', rid, type(error).__name__)

    def dispatch_queued_notice():
        """Deliver one persisted notice. A sender interrupted in flight is never replayed automatically."""
        with store.connection() as db:
            if not db.execute("SELECT 1 FROM cloud_reviews WHERE notification IN ('queued','dispatching') LIMIT 1").fetchone():
                return False
        lease = sqlite3.connect(str(store.path) + '.cloud-notice-executor.sqlite3', timeout=0, isolation_level=None)
        try:
            try:
                lease.execute('BEGIN IMMEDIATE')
            except sqlite3.OperationalError as error:
                if error.sqlite_errorcode in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                    return False
                raise
            with store.connection(write=True) as db:
                db.execute("UPDATE cloud_reviews SET notification='unknown' WHERE notification='dispatching'")
                row = db.execute("""SELECT id,link_id,unit,scope,hr_decrypt(payload) AS data FROM cloud_reviews
                                    WHERE notification='queued' AND status IN ('applied','batch_done') ORDER BY rowid LIMIT 1""").fetchone()
                if row is None:
                    return False
                try:
                    link = dict(read_link(db, row['link_id']))
                except HTTPException as error:
                    if error.status_code != 404:
                        raise
                    link = None
                rid = row['id']
                try:
                    payload = json.loads(row['data'])
                    queued = payload['notice']
                    fingerprint = queued['destination']
                    actor_name = queued['actor']
                    batch = payload.get('batch')
                    if batch is None:
                        document = queued['document']
                        change, actual = payload['change'], payload['actual_key']
                except (ValueError, KeyError, TypeError) as error:
                    logger.warning('Invalid queued Feishu notification %s (%s)', rid, type(error).__name__)
                    db.execute("UPDATE cloud_reviews SET notification='failed' WHERE id=?", (rid,))
                    return True
                destination, _ = configured_notification()
                if (link is None or scope(link) != row['scope'] or destination is None
                        or digest([destination.webhook, destination.secret]) != fingerprint):
                    db.execute("UPDATE cloud_reviews SET notification='failed' WHERE id=?", (rid,))
                    return True
                db.execute("UPDATE cloud_reviews SET notification='dispatching' WHERE id=?", (rid,))
            def card():
                if batch is not None:
                    return batch_card(link, batch, actor_name, change_url(provider(), link, row['unit'], '', 'delete'))
                return change_card(link, document, change, actual, actor_name,
                                   change_url(provider(), link, row['unit'], actual, change['op']))
            notify(rid, destination, card)
            return True
        finally:
            lease.close()

    def run_notifier(stopped):
        """Resume queued workbench notifications until the archive service stops."""
        while not stopped.is_set():
            try:
                recover_batches()
                if dispatch_queued_notice():
                    continue
            except (StorageError, sqlite3.Error) as error:
                logger.warning('Could not process queued Feishu notifications (%s)', type(error).__name__)
            stopped.wait(1)

    def retry_notice(actor, key, rid, target=None):
        """Resend a definitely failed notification without repeating any business write."""
        destination, _ = configured_notification()
        if destination is None:
            stop('请先配置此工作台的飞书通知机器人')
        with store.connection(write=True) as db:
            link = dict(read_link(db, key))
            if target:
                target.check(link)
            row = db.execute('SELECT *,hr_decrypt(payload) AS data FROM cloud_reviews WHERE id=? AND link_id=?', (rid, key)).fetchone()
            if not row or (row['author'] != actor.id and not actor.review_employee_imports):
                raise HTTPException(404, '未找到可处理的通知')
            if row['status'] not in ('applied', 'batch_done') or row['notification'] != 'failed' or row['scope'] != scope(link):
                stop('只有明确投递失败且来源一致的已保存变更可以重发')
            payload = json.loads(row['data'])
            _, doc = baseline(db, key, row['unit'], row['scope'])
            if row['direction'] == 'out' and 'batch' not in payload and (not doc or 'actual_key' not in payload):
                stop('缺少可安全重发的已核对内容')
            db.execute("UPDATE cloud_reviews SET notification='sending' WHERE id=?", (rid,))
        def card():
            if 'batch' in payload:
                return batch_card(link, payload['batch'], payload['actor_name'], change_url(provider(), link, row['unit'], '', 'delete'))
            if row['direction'] == 'in':
                return inbound_card(link, payload['count'], change_url(provider(), link, row['unit'], '', 'delete'))
            ch, actual = payload['change'], payload['actual_key']
            return change_card(link, doc, ch, actual, actor.name, change_url(provider(), link, row['unit'], actual, ch['op']))
        notify(rid, destination, card)

    @app.post("/api/hr-documents/{key}/commit")
    def commit(request: Request, key: str, form: Commit):
        """Write one confirmed change to Feishu and verify the row and field options after writing."""
        return execute(workbench.require_actor(request), key, form, queue_notice=True)

    def batch_result(payload, status):
        batch = payload['batch']
        return {"status": status, "op": batch['op'], "items": [
            {field: item[field] for field in ('label', 'op', 'status', 'reason', 'fields')}
            for item in batch['items']
        ]}

    def finish_batch(db, rid, payload):
        """Settle a batch from its saved row outcomes while the writer's lease is held."""
        for item in payload['batch']['items']:
            if item['status'] != 'pending':
                continue
            child = db.execute("SELECT status,result,hr_decrypt(payload) AS data FROM cloud_reviews WHERE id=?", (item['id'],)).fetchone()
            if child is None:
                item.update(status='skipped', reason='没有执行，请重新核对后提交')
            elif child['status'] == 'applied':
                change = json.loads(child['data'])['change']
                item.update(status='applied', fields=change_fields(payload['document'], change, set(payload['restricted'])))
                if item['op'] != 'delete' and payload['document']['kind'] == 'bitable':
                    item['label'] = record_subject(payload['document'], change['after'], set(payload['restricted']))
            elif child['status'] == 'failed':
                item.update(status='failed', reason=item['reason'] or child['result'])
            else:
                if child['status'] == 'executing':
                    db.execute("UPDATE cloud_reviews SET status='uncertain',result=? WHERE id=?",
                               ('上次执行中断，请核对飞书原件', item['id']))
                item.update(status='uncertain', reason='写入结果待核对，请查看飞书原件')
        notification = 'queued' if 'notice' in payload else payload['notification']
        db.execute("UPDATE cloud_reviews SET status='batch_done',notification=?,payload=hr_encrypt(?) WHERE id=?",
                   (notification, packed(payload), rid))
        return batch_result(payload, 'batch_done')

    def recover_batches():
        with store.connection() as db:
            if not db.execute("SELECT 1 FROM cloud_reviews WHERE status='batch_running' LIMIT 1").fetchone():
                return
        try:
            with approval_lane(store), store.connection(write=True) as db:
                rows = db.execute("SELECT id,hr_decrypt(payload) AS data FROM cloud_reviews WHERE status='batch_running'").fetchall()
                for row in rows:
                    finish_batch(db, row['id'], json.loads(row['data']))
        except HTTPException as error:
            if error.status_code != 409:
                raise

    @app.get("/api/hr-documents/{key}/batches/{batch_id}")
    def read_batch(request: Request, key: str, batch_id: UUID):
        """Read the batch's recorded outcomes under the document's current association."""
        workbench.require_actor(request)
        with store.connection() as db:
            link = read_link(db, key)
            batch = db.execute("""SELECT status,hr_decrypt(payload) AS data FROM cloud_reviews WHERE id=? AND link_id=?
                                  AND scope=? AND status IN ('batch_running','batch_done')""", (str(batch_id), key, scope(link))).fetchone()
            if batch is None:
                raise HTTPException(404, '未找到本次操作')
        return batch_result(json.loads(batch['data']), batch['status'])

    @app.post("/api/hr-documents/{key}/commit-batch")
    def commit_batch(request: Request, key: str, form: BatchCommit):
        """Confirm one batch, keep each row's verified outcome, and queue one group notice."""
        actor = workbench.require_actor(request)
        rid, unit = str(form.request_id), form.unit
        fingerprint = digest(form.model_dump(mode='json', exclude_unset=True))
        targets = [item.key for item in form.items if item.key]
        if any(item.unit != unit for item in form.items) or len(targets) != len(set(targets)):
            raise HTTPException(422, '每个批次只能确认同一文档中互不重复的记录')
        with approval_lane(store, wait=10):
            with store.connection(write=True) as db:
                link = dict(read_link(db, key))
                sc = scope(link)
                prior = db.execute("SELECT *,hr_decrypt(payload) AS data FROM cloud_reviews WHERE id=?", (rid,)).fetchone()
                if prior is not None:
                    previous = json.loads(prior['data'])
                    if (prior['link_id'], prior['unit'], prior['scope'], prior['author'], previous.get('request')) != (key, unit, sc, actor.id, fingerprint):
                        stop('本次提交已受理，请刷新')
                    if prior['status'] == 'batch_running':
                        return finish_batch(db, rid, previous)
                    return batch_result(previous, prior['status'])
                if not permitted(link, unit):
                    raise HTTPException(403, '飞书应用尚未配置')
                if active(db, key, unit):
                    stop('此文档有未处理的同步单或写入结果，请先处理')
                version, doc = baseline(db, key, unit, sc)
                if not doc:
                    stop('请先导入基线或刷新工作区')
                if doc['kind'] == 'bitable' and any(item.op == 'delete' and not item.delete_confirmation for item in form.items):
                    raise HTTPException(422, '请逐条核对待删除记录，再确认本次删除')
                restricted = restricted_fields(link)
                operations = {item.op for item in form.items}
                items = []
                for index, item in enumerate(form.items):
                    row = doc['rows'].get(item.key, {})
                    label = (record_subject(doc, row, restricted) if doc['kind'] == 'bitable' else
                             item.key if doc['kind'] == 'sheet' else f'正文段落 {index + 1}')
                    items.append({'id': str(uuid5(form.request_id, str(index))), 'label': label, 'op': item.op,
                                  'status': 'pending', 'reason': None, 'fields': []})
                batch = {'op': operations.pop() if len(operations) == 1 else 'mixed', 'items': items,
                         'record_type': record_type(link, doc), 'kind': doc['kind'], 'document_title': doc['title']}
                advertised = urlsplit(request.headers.get('x-hr-workbench-origin', ''))
                if advertised.scheme in ('http', 'https') and advertised.hostname and advertised.username is None and advertised.password is None:
                    batch['details_url'] = advertised._replace(path='/', query=urlencode({'panel': 'hr-workbench', 'cloud': key, 'cloudBatch': rid}), fragment='').geturl()
                destination, notification = configured_notification()
                payload = {'batch': batch, 'request': fingerprint, 'actor_name': actor.name, 'notification': notification,
                           'restricted': sorted(restricted), 'document': {k: doc[k] for k in ('kind', 'columns', 'column_order') if k in doc}}
                if destination is not None:
                    payload['notice'] = {'destination': digest([destination.webhook, destination.secret]), 'actor': actor.name}
                db.execute("""INSERT INTO cloud_reviews(id,link_id,unit,scope,version,direction,status,author,reviewer,created_at,payload,notification)
                              VALUES(?,?,?,?,?,'out','batch_running',?,?,?,hr_encrypt(?),'none')""",
                           (rid, key, unit, sc, version, actor.id, actor.id, now_text(), packed(payload)))
                record_audit(db, actor, 'cloud.review.batch', rid, link['source_title'], {'count': len(items), 'operation': batch['op']})
            for item, command in zip(items, form.items):
                try:
                    execute(actor, key, Commit(request_id=UUID(item['id']), **command.model_dump(exclude_unset=True)),
                            batch_scope=sc)
                except HTTPException as error:
                    with store.connection(write=True) as db:
                        child = db.execute('SELECT status FROM cloud_reviews WHERE id=?', (item['id'],)).fetchone()
                        item['reason'] = str(error.detail)
                        if child is None:
                            item['status'] = 'failed'
                        db.execute('UPDATE cloud_reviews SET payload=hr_encrypt(?) WHERE id=?', (packed(payload), rid))
                    if child is not None and child['status'] in ('uncertain', 'executing'):
                        break
            with store.connection(write=True) as db:
                return finish_batch(db, rid, payload)

    def check_full_delete(link, doc, key, fingerprint):
        """Verify the user-reviewed record against the application's full-record read."""
        actual, _ = remote(lambda: read_base_delete(provider(), link, doc, key))
        if actual != fingerprint:
            stop('飞书整条记录或字段权限已变化，请重新核对删除')

    def execute(actor, key, form, *, expected=None, recheck=None, claim=None, require_notice=True, reviewed_delete=None,
                queue_notice=False, batch_scope=None):
        link = catalog.get(key)
        unit, rid = form.unit, str(form.request_id)
        if not permitted(link, unit):
            raise HTTPException(403, "飞书应用尚未配置")
        other = live_locks(key, unit).get(form.key) if form.key else None
        if other and other["actor"] != actor.id:
            raise HTTPException(409, other["name"] + "正在编辑这一行，请稍后再试")
        with (approval_lane(store, wait=10) if batch_scope is None else nullcontext()):
            with store.connection(write=True) as db:
                link = dict(read_link(db, key))
                sc = scope(link)
                if batch_scope is not None and sc != batch_scope:
                    stop('来源关联已变化，请刷新')
                version, old = baseline(db, key, unit, sc)
                if expected is not None and expected != (link['revision'], version):
                    stop('工作台关联或同步版本已更新，请重新预览')
                if not old:
                    stop("请先导入基线或刷新工作区")
                if active(db, key, unit):
                    stop("此文档有未处理的同步单或写入结果，请先处理")
                if db.execute("SELECT 1 FROM cloud_reviews WHERE id=?", (rid,)).fetchone():
                    stop("本次提交已受理，请刷新")
            validate_change(old, form.op, form.key, form.field, form.value, fields=form.fields)
            old_row = old["rows"].get(form.key)
            if form.op == "edit" and form.fields is not None:
                if (form.field or "value" in form.model_fields_set or not isinstance(form.base, dict)
                        or form.base.keys() != form.fields.keys()):
                    stop("请提供这条记录每个修改字段的原值")
                if packed({fid: old_row[fid] for fid in form.fields}) != packed(form.base):
                    stop("这一行刚被其他人更新，请刷新后重新修改")
            elif "base" in form.model_fields_set and form.op != "add":
                seen = old_row.get(form.field) if form.op == "edit" and old_row else old_row
                if packed(seen) != packed(form.base):
                    stop("这一行刚被其他人更新，请刷新后重新修改")
            deletion = old["kind"] == "bitable" and form.op == "delete"
            if deletion and not old.get("allow_delete") and not form.delete_confirmation and reviewed_delete is None:
                stop("请先通过工作台核对飞书整条记录，再确认删除")
            after = None if form.op == "delete" else {**(old_row or {}), **(form.fields or {form.field: form.value})}
            if packed(old_row) == packed(after):
                stop("没有内容变更")
            destination, notification = configured_notification() if batch_scope is None else (None, 'batched')
            if require_notice and expected is not None and destination is None:
                stop('请先配置此工作台的飞书通知机器人')
            change = {"op": form.op, "key": form.key, "field": form.field, "value": form.value,
                      "before": old_row, "after": after}
            if form.fields is not None:
                change["fields"] = form.fields
            record_only = old["kind"] == "bitable" and form.op == "edit" and recheck is None
            parallel_views = old["kind"] == "bitable" and form.op in ("add", "delete")
            if record_only:
                metadata = remote(lambda: base_columns(provider(), link))
                row = remote(lambda: base_row(provider(), link, metadata["columns"], form.key))
                fresh = {"kind": "bitable", "rows": {form.key: row}, "guard": {}, **metadata}
            else:
                fresh = fetch(link, unit, parallel_views=parallel_views)
            if outgoing_conflict(old, fresh, change):
                stop("飞书中这一行已被修改，请先刷新同步后再改")
            validate_change(fresh, form.op, form.key, form.field, form.value, fields=form.fields)
            if deletion and reviewed_delete is not None:
                if recheck is None or claim is None:
                    stop('请从原审核卡确认删除')
                check_full_delete(link, fresh, form.key, reviewed_delete)
            if deletion and form.delete_confirmation:
                expiry, proof = form.delete_confirmation.split(".", 1)
                expires = int(expiry)
                if expires <= time.time():
                    stop("删除确认已过期，请关闭窗口后重新核对")
                fingerprint, _ = remote(lambda: read_base_delete(provider(), link, fresh, form.key))
                expected = delete_signature(actor, link, unit, form.key, expires, fingerprint)
                if expires <= time.time():
                    stop("删除确认已过期，请关闭窗口后重新核对")
                if not hmac.compare_digest(proof, expected):
                    stop("飞书记录或字段已变化，请关闭窗口后重新核对删除")
            writer = recheck(link, fresh) if recheck else provider()
            with store.connection(write=True) as db:
                if scope(read_link(db, key, link['revision'])) != sc or baseline(db, key, unit, sc)[0] != version:
                    stop("来源关联已变化，请刷新")
                if claim:
                    claim(db)
                db.execute(
                    """INSERT INTO cloud_reviews(id,link_id,unit,scope,version,direction,status,author,reviewer,
                              created_at,payload,notification) VALUES(?,?,?,?,?,'out','executing',?,?,?,hr_encrypt(?),?)""",
                    (rid, key, unit, sc, version, actor.id, actor.id, now_text(),
                     packed({"change": change, "changes": [row_diff(form.key, form.op, old_row, after)]}),
                     'batched' if batch_scope is not None else 'none'),
                )
            try:
                actual_key = write_change(writer, link, unit, fresh, change, rid)
            except FeishuApiError as error:
                with store.connection(write=True) as db:
                    db.execute("UPDATE cloud_reviews SET status='failed',result=? WHERE id=?",
                               ("飞书拒绝写入（错误码 " + str(error.feishu_code) + "）", rid))
                code = str(error.feishu_code)
                if code in ("91403", "1254302"):
                    reason = "飞书应用没有这份文档的编辑权限，请让文档管理员在飞书里给应用开通「可编辑」权限"
                else:
                    reason = "飞书拒绝了这次修改"
                raise HTTPException(502, reason + "（错误码 " + code + "），内容未写入") from error
            except Exception:
                mark_uncertain(rid)
                raise HTTPException(502, "写入结果待核对，请检查飞书原件；该操作不会自动重试") from None
            try:
                accepted = verify_and_advance(link, unit, fresh, change, actual_key, old,
                                              parallel_views=parallel_views, record_only=record_only)
                payload = {'change': change, 'changes': [row_diff(form.key, form.op, old_row, after)],
                           'actual_key': actual_key}
                if queue_notice and destination is not None:
                    notification = 'queued'
                    payload['notice'] = {'destination': digest([destination.webhook, destination.secret]), 'actor': actor.name,
                                         'document': {k: fresh[k] for k in ('kind', 'columns', 'column_order') if k in fresh}}
                with store.connection(write=True) as db:
                    if scope(read_link(db, key)) != sc:
                        stop("回读期间来源关联已变化")
                    store_snapshot(db, key, unit, sc, version, accepted)
                    db.execute("UPDATE cloud_reviews SET status='applied',result=?,notification=?,payload=hr_encrypt(?) WHERE id=?",
                               ("已回读核对", notification, packed(payload), rid))
                    db.execute('UPDATE feishu_document_links SET synced_at=? WHERE id=?', (now_text(), key))
                    record_audit(db, actor, "cloud.review.write", rid, link["source_title"], {})
            except Exception:
                mark_uncertain(rid)
                raise HTTPException(502, "写入结果待核对，请检查飞书原件；该操作不会自动重试") from None
        with locks_guard:
            held = locks.get((key, unit, form.key))
            if held and held["actor"] == actor.id:
                del locks[(key, unit, form.key)]
        if destination is not None and not queue_notice:
            notify(rid, destination, lambda: change_card(link, fresh, change, actual_key, actor.name,
                                                          change_url(provider(), link, unit, actual_key, form.op)))
        return {"status": "applied", "key": actual_key}

    @app.post("/api/hr-documents/{key}/decision")
    def decision_route(request: Request, key: str, form: Decision):
        """Import, reject or reconcile; writing to Feishu no longer needs a second person."""
        actor = workbench.require_actor(request)
        if form.action != "reject":
            with approval_lane(store):
                with store.connection(write=True) as db:
                    db.execute(
                        """UPDATE cloud_reviews SET status='uncertain', result='上次执行中断，请核对飞书原件'
                               WHERE id=? AND link_id=? AND unit=? AND status='executing'""",
                        (str(form.review), key, form.unit),
                    )
                return decide(actor, key, form)
        return decide(actor, key, form)

    def decide(actor, key, form: Decision):
        unit = form.unit
        rid = str(form.review)
        with store.connection(write=True) as db:
            link = dict(read_link(db, key))
            sc = scope(link)
            plan = active(db, key, unit)
            if not plan or plan["id"] != rid:
                stop("该单已处理或正在核对结果")
            if form.action == "reconcile":
                if not actor.review_employee_imports and actor.id != plan["author"]:
                    raise HTTPException(403, "需要人事审核权限")
                if plan["status"] != "uncertain":
                    stop("当前状态不能人工核对")
                db.execute(
                    "UPDATE cloud_reviews SET status='reconciled',reviewer=?,result=? WHERE id=?",
                    (actor.id, "已人工检查原件；下次导入需重新比对", rid),
                )
                record_audit(db, actor, "cloud.review.reconcile", rid, link["source_title"], {})
                return {"status": "reconciled"}
            if plan["status"] != "pending":
                stop("该单已处理或正在核对结果")
            if not actor.review_employee_imports:
                raise HTTPException(403, "需要人事审核权限")
            if form.action == "reject":
                db.execute("UPDATE cloud_reviews SET status='rejected',reviewer=? WHERE id=?", (actor.id, rid))
                record_audit(db, actor, "cloud.review.reject", rid, link["source_title"], {})
                return {"status": "rejected"}
            if plan["direction"] != "in":
                stop("旧的写回审批单已停用，请驳回；现在可直接保存修改")
            version, old = baseline(db, key, unit, sc)
            if plan["scope"] != sc or version != plan["version"]:
                stop("来源或已审核基线已变化")
            payload = json.loads(plan["data"])
        fresh = fetch(link, unit)
        expected = payload["snapshot"]
        if signature(fresh) != signature(expected) or fresh.get("rev") != expected.get("rev"):
            payload["conflict"] = changes(expected, fresh)
            with store.connection(write=True) as db:
                db.execute(
                    "UPDATE cloud_reviews SET status='conflict',reviewer=?,payload=hr_encrypt(?) WHERE id=? AND status='pending'",
                    (actor.id, packed(payload), rid),
                )
            stop("飞书内容已变化，旧单已标记冲突，请重新检查差异")
        with store.connection(write=True) as db:
            if scope(read_link(db, key)) != sc or baseline(db, key, unit, sc)[0] != version:
                stop("来源或基线已变化")
            claimed = db.execute(
                "UPDATE cloud_reviews SET status='applied',reviewer=? WHERE id=? AND status='pending'",
                (actor.id, rid),
            )
            if not claimed.rowcount:
                stop("审核单已处理")
            store_snapshot(db, key, unit, sc, version, fresh)
            record_audit(db, actor, "cloud.review.import", rid, link["source_title"], {})
        return {"status": "applied"}

    return SimpleNamespace(execute=execute, pull=pull, catalog=catalog, inbound_targets=inbound_targets,
                           retry_notice=retry_notice, check_full_delete=check_full_delete,
                           run_notifier=run_notifier, dispatch_queued_notice=dispatch_queued_notice)
