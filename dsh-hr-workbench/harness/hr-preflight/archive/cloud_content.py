"""Read complete typed Feishu content and write one reviewed change against its source."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import re
from urllib.parse import quote

from fastapi import HTTPException

from cloud_links import ID, list_metadata
from storage import StorageError

ABSENT = {"_feishu_absent": True}
VIEW_READ_BATCH = 3


def packed(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value):
    return hashlib.sha256(packed(value).encode()).hexdigest()


def stop(message):
    raise HTTPException(409, message)


def snapshot(title, kind):
    return {"title": title, "kind": kind, "columns": {}, "rows": {}, "order": [], "views": {}, "guard": {}}


def distinct(items, key):
    ids = [item.get(key) for item in items]
    if not all(isinstance(v, str) and ID.fullmatch(v) for v in ids) or len(ids) != len(set(ids)):
        raise StorageError("Incomplete or duplicate Feishu identifiers")
    return ids


def record_pages(api, path, body):
    seen = set()
    rows = []
    query = {"page_size": 500}
    for _ in range(40):
        page = api.request("POST", path + "/records/search", query=query, data=body)
        if "items" not in page and page.get("has_more") is False and page.get("total") == 0:
            page["items"] = []
        if not isinstance(page.get("items"), list):
            raise StorageError("Missing record page")
        rows.extend(page["items"])
        if page.get("has_more") is False:
            if isinstance(page.get("total"), int) and page["total"] != len(rows):
                stop("读取期间记录数量变化，请重新检查")
            distinct(rows, "record_id")
            return rows
        token = page.get("page_token")
        if not token or token in seen:
            raise StorageError("Invalid Feishu page cursor")
        seen.add(token)
        query = {"page_size": 500, "page_token": token}
    stop("单次审核超过 20000 条记录，请缩小来源范围")


def table_path(link):
    return f"/open-apis/bitable/v1/apps/{link['source_token']}/tables/{link['table_id']}"


def select_options(field):
    """Read named options from the Feishu single- or multi-select field metadata."""
    properties = field.get("property")
    if field.get("type") not in (3, 4) or not isinstance(properties, dict):
        return []
    options = properties.get("options")
    if not isinstance(options, list):
        return []
    return [option for option in options if isinstance(option, dict) and isinstance(option.get("name"), str)]


def single_select_options(field):
    """Return single-select option names in source order."""
    return [option["name"] for option in select_options(field)] if field.get("type") == 3 else []


def base_columns(api, link):
    """Resolve the bound field IDs and current option metadata without reading rows."""
    binding = json.loads(link["binding"] or "{}")
    meta = {f["field_id"]: f for f in list_metadata(api, table_path(link) + "/fields")}
    fields = [c["id"] for c in binding.get("columns", [])]
    if not fields or not set(fields) <= meta.keys():
        stop("请先配置可读取的显示字段并核对字段映射")
    doc = {"columns": {}, "allow_delete": set(fields) == meta.keys(), "column_order": fields}
    for key in fields:
        field = meta[key]
        if field.get("type") == 3:
            doc.setdefault("select_options", {})[key] = single_select_options(field)
        colors = {option["name"]: color for option in select_options(field)
                  if type(color := option.get("color")) is int and 0 <= color <= 54}
        if colors:
            doc.setdefault("select_option_colors", {})[key] = colors
        doc["columns"][key] = {
            "name": field["field_name"],
            "type": field.get("type"),
            "edit": field.get("type") in (1, 2, 3, 5, 7),
        }
    return doc


def base_record(api, link, key, *, automatic_fields=False):
    """Read one record in the same field format as the table search response."""
    path = table_path(link) + "/records/batch_get"
    result = api.request("POST", path, data={"record_ids": [key], "automatic_fields": automatic_fields})
    if key in (result.get("absent_record_ids") or []):
        stop("飞书中的记录已移除，请先同步")
    if key in (result.get("forbidden_record_ids") or []):
        raise HTTPException(403, "飞书应用无权读取这条记录，无法核对")
    records = result.get("records")
    if not isinstance(records, list) or len(records) != 1 or not isinstance(records[0], dict):
        raise StorageError("Feishu did not return the requested record")
    record = records[0]
    if record.get("record_id") != key or not isinstance(record.get("fields"), dict):
        raise StorageError("Feishu returned incomplete record fields")
    return record


def base_row(api, link, columns, key):
    """Project the requested record onto the associated fields."""
    values = base_record(api, link, key)["fields"]
    return {field: values.get(definition["name"], ABSENT) for field, definition in columns.items()}


def base_content(api, link, *, parallel_views=False):
    """Read an associated Base and merge its views in binding order."""
    binding = json.loads(link["binding"] or "{}")
    path = table_path(link)
    doc = {**snapshot(link["source_title"], "bitable"), **base_columns(api, link)}
    columns = doc["columns"]
    names = [columns[f]["name"] for f in doc["column_order"]]

    def include(rows):
        for item in rows:
            key = item["record_id"]
            values = item.get("fields")
            if not isinstance(values, dict):
                raise StorageError("Missing record fields")
            cells = {f: values.get(definition["name"], ABSENT) for f, definition in columns.items()}
            if key in doc["rows"] and doc["rows"][key] != cells:
                stop("读取视图期间记录发生变化，请重新检查")
            if key not in doc["rows"]:
                doc["order"].append(key)
            doc["rows"][key] = cells

    view_ids = [view["id"] for view in binding.get("views", [])]
    if not view_ids:
        include(record_pages(api, path, {"field_names": names}))
    views = {v["view_id"]: v for v in list_metadata(api, path + "/views")}
    if not set(view_ids) <= views.keys():
        stop("来源视图已失效，请先编辑关联")

    def read_view(key):
        return record_pages(api, path, {"field_names": names, "view_id": key})

    def include_view(key, rows):
        include(rows)
        members = distinct(rows, "record_id")
        doc["views"][key] = {"name": views[key]["view_name"], "keys": members}

    if parallel_views and len(view_ids) > 1:
        with ThreadPoolExecutor(max_workers=min(len(view_ids), VIEW_READ_BATCH)) as pool:
            for offset in range(0, len(view_ids), VIEW_READ_BATCH):
                batch = view_ids[offset:offset + VIEW_READ_BATCH]
                pending = [(key, pool.submit(read_view, key)) for key in batch]
                for key, result in pending:
                    include_view(key, result.result())
    else:
        for key in view_ids:
            include_view(key, read_view(key))
    return doc


def read_base_delete(api, link, doc, key):
    """Read the full record for deletion without adding fields to the workbench snapshot."""
    path = table_path(link)
    fields = list_metadata(api, path + "/fields")
    distinct(fields, "field_id")
    schema = {item["field_id"]: (item["field_name"], item.get("type")) for item in fields}
    for field, definition in doc["columns"].items():
        if schema.get(field) != (definition["name"], definition["type"]):
            stop("飞书字段已变化，请先同步并重新核对删除记录")
    record = base_record(api, link, key, automatic_fields=True)
    values, modified = record.get("fields"), record.get("last_modified_time")
    if type(modified) is not int:
        raise StorageError("Incomplete Feishu record for deletion")

    def stable(value, field_type):
        if field_type != 17 or not isinstance(value, list):
            return value
        # Transfer URLs can carry a Base revision unrelated to the attachment.
        return [{k: v for k, v in item.items() if k not in ("url", "tmp_url")} if isinstance(item, dict) else item
                for item in value]

    for field, definition in doc["columns"].items():
        expected = doc["rows"][key][field]
        observed = values.get(definition["name"], ABSENT)
        if packed(stable(expected, definition["type"])) != packed(stable(observed, definition["type"])):
            stop("飞书中这一行已被修改，请先同步后重新核对")
    types = dict(schema.values())
    checked = {name: stable(value, types.get(name)) for name, value in values.items()}
    return digest([schema, modified, checked]), len(schema.keys() - doc["columns"].keys())


BLOCKS = {
    2: "text",
    **{i: "heading" + str(i - 2) for i in range(3, 12)},
    12: "bullet",
    13: "ordered",
    15: "quote",
    17: "todo",
}


def document_content(api, link):
    token = link["source_token"]
    path = f"/open-apis/docx/v1/documents/{token}"
    meta = api.request("GET", path)["document"]
    rev = meta["revision_id"]
    # Every page uses the same native document revision.
    blocks, cursor, seen = [], None, set()
    for _ in range(100):
        params = {"page_size": 500, "document_revision_id": rev}
        if cursor:
            params["page_token"] = cursor
        page = api.request("GET", path + "/blocks", query=params)
        blocks.extend(page["items"])
        if page.get("has_more") is False:
            break
        cursor = page.get("page_token")
        if not cursor or cursor in seen:
            raise StorageError("Invalid block pagination")
        seen.add(cursor)
    else:
        stop("文档过大，无法生成完整差异")
    distinct(blocks, "block_id")
    index = {b["block_id"]: b for b in blocks}
    doc = snapshot(meta["title"], "docx")
    doc.update(rev=rev, columns={"content": {"name": "正文", "edit": True, "type": 1}})
    todo = list(reversed(index[token].get("children", [])))
    visited = set()
    while todo:
        key = todo.pop()
        if key in visited or key not in index:
            raise StorageError("Incomplete block tree")
        visited.add(key)
        block = index[key]
        name = BLOCKS.get(block["block_type"], "")
        obj = block.get(name, {})
        elements = obj.get("elements", [])
        text = "".join(
            e.get("text_run", {}).get("content", "") if "text_run" in e else "〔嵌入内容〕" for e in elements
        )
        plain = (
            name == "text"
            and block.get("parent_id") == token
            and not block.get("children")
            and all(
                set(e) == {"text_run"} and not any(e["text_run"].get("text_element_style", {}).values())
                for e in elements
            )
        )
        doc["rows"][key] = {"content": text if name else "〔嵌入内容，请查看飞书原文〕"}
        doc["guard"][key] = {"hash": digest(block), "type": name, "edit": plain, "index": len(doc["order"])}
        if plain:
            doc["guard"][key]["index"] = index[token]["children"].index(key)
        doc["order"].append(key)
        todo.extend(reversed(block.get("children", [])))
    if len(visited) != len(index) - 1:
        raise StorageError("Incomplete block traversal")
    return doc


def letters(n):
    result = ""
    while n:
        n, r = divmod(n - 1, 26)
        result = chr(65 + r) + result
    return result


def sheet_units(api, link):
    result = api.request("GET", f"/open-apis/sheets/v3/spreadsheets/{link['source_token']}/sheets/query")
    sheets = result["sheets"]
    distinct(sheets, "sheet_id")
    return sheets


def sheet_content(api, link, unit):
    sheet = next((s for s in sheet_units(api, link) if s["sheet_id"] == unit), None)
    if not sheet:
        stop("工作表已移除，请重新选择")
    grid = sheet["grid_properties"]
    rows, cols = grid["row_count"], grid["column_count"]
    if rows * cols > 500000 or cols > 1000 or rows <= 0 or cols <= 0:
        stop("工作表超出完整读取范围，请拆分测试工作表")
    doc = snapshot(sheet["title"], "sheet")
    doc.update(
        columns={"value": {"name": "单元格值", "edit": True, "type": 1}},
        grid=[rows, cols],
        merges=sheet.get("merges") or [],
    )
    base = f"/open-apis/sheets/v2/spreadsheets/{link['source_token']}/values/"
    revision = None
    for first in range(1, rows + 1, 100):
        for left in range(1, cols + 1, 50):
            span = f"{unit}!{letters(left)}{first}:{letters(min(cols,left+49))}{min(rows, first+99)}"
            data = api.request(
                "GET",
                base + quote(span, safe="!:"),
                query={"valueRenderOption": "Formula"},
            )
            vr = data["valueRange"]
            current = data.get("revision", vr.get("revision"))
            if current is None or (revision is not None and current != revision):
                stop("工作表版本不稳定，请重新检查")
            revision = current
            for r, line in enumerate(vr.get("values") or [], first):
                for c, val in enumerate(line or [], left):
                    if val is not None and val != "":
                        pos = letters(c) + str(r)
                        doc["rows"][pos] = {"value": val}
                        doc["order"].append(pos)
    doc["rev"] = revision
    return doc


def read_content(api, link, unit, *, parallel_views=False):
    if link["source_type"] == "bitable" and unit == "main":
        return base_content(api, link, parallel_views=parallel_views)
    if link["source_type"] == "docx" and unit == "main":
        return document_content(api, link)
    if link["source_type"] == "sheet":
        return sheet_content(api, link, unit)
    raise HTTPException(422, "此类型可在飞书打开，当前无可审核的内容范围")


def simple_value(value):
    if isinstance(value, list) and all(
        isinstance(x, dict) and x.get("type") == "text" and isinstance(x.get("text"), str) for x in value
    ):
        return "".join(x["text"] for x in value)
    return value


def validate_change(doc, op, key, field, value, *, fields=None):
    """Reject changes whose target or values are invalid for this content snapshot."""
    if fields is not None and (op not in ("add", "edit") or doc["kind"] != "bitable" or not fields):
        stop("只有多维表格的新增或修改记录可以一次填写多个字段")
    if op != "add" and key not in doc["rows"]:
        stop("目标内容已移除")
    if op == "add" and key and key in doc["rows"]:
        stop("目标位置已有内容")
    if doc["kind"] == "docx" and op != "add" and not doc["guard"][key]["edit"]:
        stop("此块包含结构或富文本，须在飞书中编辑")
    if doc["kind"] == "sheet":
        if doc.get("merges"):
            stop("此工作表含合并区域，请在飞书编辑，工作台可审核导入")
        if not key or not re.fullmatch(r"[A-Z]{1,3}[1-9][0-9]{0,5}", key):
            stop("请输入有效单元格坐标")
        col, row = re.fullmatch(r"([A-Z]+)([0-9]+)", key).groups()
        n = 0
        for ch in col:
            n = n * 26 + ord(ch) - 64
        if int(row) > doc["grid"][0] or n > doc["grid"][1]:
            stop("单元格超出工作表范围")
        old = doc["rows"].get(key, {}).get("value")
        if isinstance(old, (dict, list)) or isinstance(old, str) and old.startswith("="):
            stop("公式及富文本单元格只读")
    if op == "delete":
        return
    values = fields if fields is not None else {field: value}
    for field_id, field_value in values.items():
        validate_field_change(doc, key, field_id, field_value)
        column = doc["columns"][field_id]
        if (op == "add" and doc["kind"] == "bitable" and column["type"] in (1, 3)
                and column["name"] in ("是否已面试", "是否面试") and field_value not in ("是", "否")):
            stop("是否面试只能填写「是」或「否」")


def validate_field_change(doc, key, field, value):
    """Reject values that the target field cannot accept as a plain edit."""
    column = doc["columns"].get(field)
    if not column or not column["edit"]:
        stop("该字段只读")
    original = doc["rows"].get(key, {}).get(field)
    if (
        doc["kind"] == "bitable"
        and key
        and original != ABSENT
        and isinstance(simple_value(original), (dict, list))
    ):
        stop("复杂字段不能用普通文本覆盖")
    if value is None:
        stop("请填写拟写入的值")
    if column["type"] in (2, 5) and type(value) not in (float, int):
        stop("此字段需要数值或毫秒时间戳")
    if column["type"] == 7 and type(value) is not bool:
        stop("此字段需要布尔值")
    if doc["kind"] != "sheet" and column["type"] in (1, 3) and not isinstance(value, str):
        stop("此字段需要文本")
    if doc["kind"] == "sheet" and isinstance(value, str) and (value.startswith("=") or not value):
        stop("请通过清空操作删除值，公式只读")


def write_change(api, link, unit, doc, change, operation_id):
    """Write a change validated against doc and return the affected key."""
    op, key, field, value = (change[k] for k in ("op", "key", "field", "value"))
    if doc["kind"] == "bitable":
        path = table_path(link) + "/records"
        if op == "delete":
            api.request("DELETE", path + "/" + key)
            return key
        values = change.get("fields", {field: value})
        body = {"fields": {doc["columns"][fid]["name"]: val for fid, val in values.items()}}
        if op == "add":
            return api.request("POST", path, data=body, query={"client_token": operation_id})["record"][
                "record_id"
            ]
        api.request("PUT", path + "/" + key, data=body)
        return key
    if doc["kind"] == "docx":
        token = link["source_token"]
        path = f"/open-apis/docx/v1/documents/{token}/blocks/"
        query = {"document_revision_id": doc["rev"], "client_token": operation_id}
        elements = [{"text_run": {"content": value}}]
        if op == "add":
            result = api.request(
                "POST",
                path + token + "/children",
                data={"index": -1, "children": [{"block_type": 2, "text": {"elements": elements}}]},
                query=query,
            )
            return result["children"][0]["block_id"]
        if op == "delete":
            i = doc["guard"][key]["index"]
            api.request(
                "DELETE",
                path + token + "/children/batch_delete",
                data={"start_index": i, "end_index": i + 1},
                query=query,
            )
        else:
            api.request("PATCH", path + key, data={"update_text_elements": {"elements": elements}}, query=query)
        return key
    api.request(
        "PUT",
        f"/open-apis/sheets/v2/spreadsheets/{link['source_token']}/values",
        data={"valueRange": {"range": f"{unit}!{key}:{key}", "values": [["" if op == "delete" else value]]}},
    )
    return key
