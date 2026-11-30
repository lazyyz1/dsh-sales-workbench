"""Build and deliver Feishu cards for verified workbench writes."""

from base64 import b64encode
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html import escape
import hashlib
import hmac
import json
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import Request, build_opener

from cloud_content import simple_value
from feishu_login import NoRedirect
from storage import StorageError


@dataclass(frozen=True)
class WriteNotification:
    webhook: str = field(repr=False)
    secret: str = field(repr=False)

    @classmethod
    def parse(cls, config):
        """Enable delivery only for the explicitly configured write notification target."""
        if not isinstance(config, dict):
            raise ValueError("Invalid cloud configuration")
        if "write_notifications" not in config:
            return None
        target = config["write_notifications"]
        if not isinstance(target, dict):
            raise ValueError("Invalid write notification target")
        webhook, secret = target.get("webhook"), target.get("secret", "")
        if (not isinstance(webhook, str) or not re.fullmatch(
                r"https://open\.feishu\.cn/open-apis/bot/v2/hook/[A-Za-z0-9_-]{1,128}", webhook)
                or not isinstance(secret, str)):
            raise ValueError("Invalid write notification credentials")
        return cls(webhook, secret)


def change_url(provider, link, unit, key, operation):
    """Prefer a readable record link; use the source document for deleted records or restricted links."""
    source = link["source_url"]
    if link["source_type"] == "bitable":
        table = link["table_id"]
        if operation != "delete":
            try:
                data = provider.request("POST", f"/open-apis/base/v3/bases/{link['source_token']}/tables/{table}/records/share_links/batch",
                                        data={"record_ids": [key]})
                links = data.get("record_share_links")
                url = links.get(key) if isinstance(links, dict) else None
                if isinstance(url, str):
                    parts = urlsplit(url)
                    if parts.scheme == "https" and re.fullmatch(r"(?:[a-z0-9-]+\.)+(?:feishu\.cn|larksuite\.com)", parts.netloc):
                        return url
            except (StorageError, ValueError):
                return source + "?" + urlencode({"table": table})
        return source + "?" + urlencode({"table": table})
    if link["source_type"] == "sheet":
        return source + "?" + urlencode({"sheet": unit})
    return source


def short(value, limit=100):
    text = " ".join(str(value).split())
    return text if len(text) <= limit else text[:limit - 1] + "…"


def field_value(value, field):
    value = simple_value(value)
    if value is None or value == "" or (isinstance(value, dict) and "_feishu_absent" in value):
        return "空"
    if isinstance(value, bool):
        return "是" if value else "否"
    if field.get("type") == 5 and isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(value / 1000, timezone(timedelta(hours=8))).date().isoformat()
        except (OverflowError, OSError, ValueError):
            return "查看原文"
    if isinstance(value, (str, int, float)):
        return str(value)
    return "查看原文"


def record_subject(document, row, restricted):
    """Identify employee records by name and recruitment records by candidate and position."""
    columns = document["columns"]
    by_name = {definition["name"].strip(): field for field, definition in columns.items()}
    candidate = next((by_name[name] for name in ("候选人姓名", "候选人", "应聘者姓名") if name in by_name), "")
    position = next((by_name[name] for name in ("应聘岗位", "应聘职位", "招聘岗位") if name in by_name), "")
    if not candidate and position:
        candidate = by_name.get("姓名", "")

    def label(field):
        if field in restricted:
            return ""
        value = simple_value(row.get(field))
        return short(value) if isinstance(value, str) else ""

    if candidate or position:
        name = label(candidate)
        job = label(position or by_name.get("岗位", ""))
        subject = f"候选人 {name}" if name else "未填写候选人姓名"
        return f"{subject} · 岗位 {job}" if job else subject
    employee = by_name.get("姓名") or by_name.get("员工姓名")
    if employee:
        return label(employee) or "未填写姓名"
    first = next((field for field in document.get("column_order", columns)
                  if columns[field]["name"].strip() not in ("序号", "编号", "工号")), "")
    return label(first) or "未命名记录"


def restricted_fields(link):
    return {item["id"] for item in json.loads(link["binding"] or "{}").get("columns", []) if item.get("sensitive")}


def change_fields(document, change, restricted):
    """Return only changed display fields, with restricted values omitted."""
    if change["op"] == "delete":
        return []
    before, after = change.get("before") or {}, change.get("after") or {}
    columns = document["columns"]
    priority = {name: i for i, name in enumerate(("部门", "岗位", "在职状态", "员工状态", "应聘岗位", "应聘职位", "面试状态"))}
    fields = []
    for field in change.get("fields") or {change["field"]: None}:
        if change["op"] == "edit" and type(before.get(field)) is type(after.get(field)) and before.get(field) == after.get(field):
            continue
        definition = columns.get(field, {})
        name = short(definition.get("name", field))
        hidden = field in restricted
        fields.append({"id": field, "name": name, "restricted": hidden,
                       "before": None if hidden or change["op"] == "add" else field_value(before.get(field), definition),
                       "after": None if hidden else field_value(after.get(field), definition)})
    return sorted(fields, key=lambda item: priority.get(item["name"], len(priority)))


def md(value):
    """Keep document text literal in Feishu Markdown, including mentions and links."""
    return re.sub(r"([\\`*_{}\[\]()#+.!|~>-])", r"\\\1", escape(value, quote=False))


def field_line(field):
    name = md(field["name"])
    if field["restricted"]:
        return f"{name}　受限字段，请在原文查看"
    value = f"**{md(short(field['after']))}**"
    if field["before"] is not None:
        value = f"{md(short(field['before']))} → {value}"
    return f"{name}　{value}"


def styled_card(link, document, title, color, content, actor_name, url, button):
    source = short(link["source_title"])
    table = link["table_title"] if document["kind"] == "bitable" else document.get("title") if document["kind"] == "sheet" else ""
    if table:
        source += " / " + short(table)
    detail = [{"tag": "div", "text": {"tag": "lark_md", "content": "\n".join(content)}}, {"tag": "hr"}] if content else []
    return {"msg_type": "interactive", "card": {
        "header": {"title": {"tag": "plain_text", "content": title}, "template": color},
        "elements": [
            *detail,
            {"tag": "note", "elements": [{"tag": "plain_text", "content": source + "\n确认人 " + short(actor_name)}]},
            {"tag": "action", "actions": [
                {"tag": "button", "text": {"tag": "plain_text", "content": button}, "type": "primary", "url": url}
            ]},
        ],
    }}


def record_type(link, document):
    if document["kind"] != "bitable":
        return {"sheet": "单元格", "docx": "正文段落"}[document["kind"]]
    names = {column["name"].strip() for column in document["columns"].values()}
    if link.get("id") == "recruitment" or names & {"候选人姓名", "候选人", "应聘者姓名", "应聘岗位", "应聘职位", "招聘岗位"}:
        return "招聘记录"
    return "员工记录" if link.get("id") == "employee-ledger" or names & {"姓名", "员工姓名"} else "记录"


def change_card(link, document, change, key, actor_name, url):
    """Build a verified write notice with the subject and changes above the source."""
    op, kind = change["op"], document["kind"]
    restricted = restricted_fields(link)
    record = record_type(link, document)
    action = {"add": "新增", "edit": "更新", "delete": "清空" if kind == "sheet" else "删除"}[op]
    title = f"{'员工资料' if record == '员工记录' and op == 'edit' else record}已{action}"
    target = record_subject(document, change.get("after") or change.get("before") or {}, restricted) if kind == "bitable" else key
    fields = change_fields(document, change, restricted)
    content = [f"**{md(short(target, 120))}**"] if kind != "docx" else []
    if fields:
        if content:
            content[0] += f"　{'修改' if op == 'edit' else '新增'} {len(fields)} 项"
        content.extend(field_line(field) for field in fields[:6])
        if len(fields) > 6:
            content.append(f"另有 {len(fields) - 6} 项，请在原文查看")
    button = ({"sheet": "打开工作表", "docx": "查看原文"}[kind] if kind != "bitable" else
              "打开数据表" if op == "delete" or "table" in dict(parse_qsl(urlsplit(url).query)) else "查看飞书记录")
    return styled_card(link, document, title, "orange" if op == "delete" else "blue", content, actor_name, url, button)


def batch_card(link, batch, actor_name, fallback_url):
    """Summarize one confirmed batch, including rows that require follow-up."""
    items = batch["items"]
    done = [item for item in items if item["status"] == "applied"]
    problem_labels = {"failed": "失败", "uncertain": "待核对", "skipped": "未执行"}
    counts = {status: sum(item["status"] == status for item in items) for status in problem_labels}
    op = batch["op"]
    action = {"edit": "修改", "delete": "清空" if batch.get("kind") == "sheet" else "删除", "add": "新增", "mixed": "处理"}[op]
    problems = [f"{count} 条{problem_labels[status]}" for status, count in counts.items() if count]
    title = f"已{action} {len(done)} 条{batch['record_type']}" if done else f"批量{action}需要处理"
    content = [f"已{action} {len(done)} 条 · " + " · ".join(problems)] if problems else []
    if done and op == "delete":
        content.append(f"**{action}对象**　" + "、".join(md(item["label"]) for item in done[:3]))
    uniform = [item["fields"][0] for item in done if len(item["fields"]) == 1]
    same = len(done) > 1 and len(uniform) == len(done) and uniform[0]["after"] not in (None, "查看原文") and all(
        (field["id"], field["after"]) == (uniform[0]["id"], uniform[0]["after"]) for field in uniform)
    if op == "edit" and same:
        content.append(f"{md(uniform[0]['name'])}统一改为 **{md(short(uniform[0]['after']))}**")
        content.append("**涉及**　" + "、".join(md(item["label"]) for item in done[:3]))
    elif done and op != "delete":
        if op == "edit":
            content.append(f"共 {sum(len(item['fields']) for item in done)} 项字段变更")
        for item in done[:3]:
            label = f"**{md(item['label'])}**"
            if op == "mixed":
                label += "　" + {"add": "新增", "edit": "修改", "delete": "删除"}[item["op"]]
            content.append(label)
            content.extend(field_line(field) for field in item["fields"][:2])
            if len(item["fields"]) > 2:
                content.append(f"另有 {len(item['fields']) - 2} 项字段变更")
    if len(done) > 3:
        content.append(f"另有 {len(done) - 3} 条记录")
    url = batch.get("details_url")
    document = {"kind": batch.get("kind", "bitable"), "title": batch.get("document_title", "")}
    return styled_card(link, document, title, "orange" if problems or op == "delete" else "blue", content, actor_name,
                       url or fallback_url, f"查看本次{action}明细" if url else "打开飞书原文")


def deliver_write_notification(destination, card):
    """Send once. An ambiguous response leaves the write applied and needs manual delivery verification."""
    if destination.secret:
        timestamp = str(int(time.time()))
        signature = hmac.new(f"{timestamp}\n{destination.secret}".encode(), b"", hashlib.sha256).digest()
        card = {**card, "timestamp": timestamp, "sign": b64encode(signature).decode("ascii")}
    request = Request(destination.webhook, data=json.dumps(card, ensure_ascii=False).encode("utf-8"),
                      headers={"Content-Type": "application/json; charset=utf-8"}, method="POST")
    try:
        with build_opener(NoRedirect()).open(request, timeout=5) as response:
            raw = response.read(8193)
        result = json.loads(raw) if len(raw) <= 8192 else None
    except HTTPError as error:
        error.close()
        return "failed" if 400 <= error.code < 500 else "unknown"
    except (URLError, OSError, ValueError):
        return "unknown"
    code = result.get("code", result.get("StatusCode")) if isinstance(result, dict) else None
    if type(code) is not int:
        return "unknown"
    return "sent" if code == 0 else "failed"


# Any Feishu card to a configured custom bot, with the same once-only result semantics.
deliver_card = deliver_write_notification


def inbound_card(link, count, url):
    """Describe a verified inbound sync without publishing row values."""
    return {"msg_type": "interactive", "card": {
        "header": {"title": {"tag": "plain_text", "content": "人事工作台 · 已同步飞书变更"}, "template": "blue"},
        "elements": [{"tag": "div", "text": {"tag": "plain_text", "content": f"{short(link['source_title'])}\n已同步 {count} 项变更"}},
                     {"tag": "action", "actions": [{"tag": "button", "text": {"tag": "plain_text", "content": "查看飞书原文"},
                                                     "type": "primary", "url": url}]}],
    }}
