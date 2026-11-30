"""Permission-checked Feishu document excerpts and original-source links."""

from datetime import UTC, datetime
from functools import partial
from hashlib import sha256
import json
import logging
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener

from fastapi import HTTPException

from bitable import api_data
from cloud_content import document_content
from cloud_links import HOST, ID, LinkCatalog, parse_document
from feishu_login import NoRedirect
from local_store import now_text
from storage import FeishuApiError, StorageError


SEARCH = "/open-apis/search/v2/doc_wiki/search"
METADATA = "/open-apis/drive/v1/metas/batch_query"
CITATION_PATH = "/api/workbench/knowledge/open"
DENIED_CODES = {91402, 91403, 95007, 95008, 95009, 1063005, 1770002, 1770003, 1770032, 970003, 970005, 131006, 131005}
TOKEN_CODES = {1069701, 99991663, 99991668, 99991677, 91404}
CLI_REQUIRED_SCOPES = frozenset({"search:docs:read", "wiki:wiki:readonly", "docx:document:readonly",
                                 "drive:drive.metadata:readonly", "docs:permission.member:auth"})
MAX_BODY = 2 * 1024 * 1024
RECHECK_SECONDS = 15
MAX_RESOURCES = 160  # Leave space in Feishu's 200-item batch metadata request.
KNOWLEDGE_LOGGER = logging.getLogger("uvicorn.error")
SENSITIVE_TEXT = re.compile(r"(?<!\d)\d{15,20}[Xx]?(?!\d)|(?<!\d)1[3-9]\d{9}(?!\d)|"
                            r"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}")


def validate_read_request(method, path):
    if not path.startswith("/open-apis/") or (method != "GET" and (method != "POST" or path not in (METADATA, SEARCH))):
        raise ValueError("Unsupported delegated document request")


class UserDocuments:
    """Use only the current user's bearer for fixed Feishu read endpoints."""

    def __init__(self, token: str, *, seconds: float = 14):
        self.token = token
        self.deadline = monotonic() + seconds

    def request(self, method: str, path: str, *, data=None, query=None):
        validate_read_request(method, path)
        return self.send(method, path, data=data, query=query)

    def send(self, method, path, *, data=None, query=None, mutation=False):
        """Send the authorized method and preserve provider errors for reviewed writes."""
        timeout = min(4.0, self.deadline - monotonic())
        if timeout <= 0:
            raise StorageError("Feishu document query exceeded its read budget")
        url = "https://open.feishu.cn" + path + ("?" + urlencode(query, doseq=True) if query else "")
        request = Request(url, method=method, data=json.dumps(data).encode() if data is not None else None,
                          headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        try:
            with build_opener(NoRedirect()).open(request, timeout=timeout) as response:
                raw = response.read(MAX_BODY + 1)
        except HTTPError as error:
            with error:
                if mutation and error.code in (401, 403, 404, 422, 429):
                    raise FeishuApiError('Feishu refused the user write', error.code) from None
                if error.code == 401:
                    raise HTTPException(428, "飞书文档授权已失效，请重新登录工作台") from None
                if error.code in (403, 404):
                    raise HTTPException(403, "当前飞书账号无权读取该来源，或资源已移除") from None
                if error.code != 400:
                    raise StorageError("Feishu document service did not answer successfully") from None
                raw = error.read(MAX_BODY + 1)
        except (URLError, OSError, ValueError) as error:
            raise StorageError("Feishu document service is unavailable") from error
        if len(raw) > MAX_BODY or monotonic() > self.deadline:
            raise StorageError("Feishu document response exceeded its read budget")
        try:
            return api_data(raw, "Feishu document read")
        except FeishuApiError as error:
            if mutation:
                raise
            if error.feishu_code in TOKEN_CODES:
                raise HTTPException(428, "飞书文档授权已失效，请重新登录工作台") from None
            if error.feishu_code in DENIED_CODES or error.feishu_code == 99991672:
                raise HTTPException(403, "当前飞书账号或应用无权读取该来源") from None
            raise


class CliUserDocuments:
    """Read Feishu documents with the request's user token in an isolated CLI process."""

    def __init__(self, executable, app_id, token, *, seconds=14):
        self.executable = executable
        self.app_id = app_id
        self.token = token
        self.deadline = monotonic() + seconds

    def request(self, method, path, *, data=None, query=None):
        """Call a read endpoint and classify the CLI's JSON response without exposing credentials."""
        validate_read_request(method, path)
        operation = "metadata" if path == METADATA else "permission" if path.endswith("/members/auth") else path.split("/")[2]
        timeout = min(5.0, self.deadline - monotonic())
        if timeout <= 0:
            raise StorageError("Feishu document query exceeded its read budget")
        args = [self.executable, "api", method, path, "--as", "user", "--format", "json"]
        if query is not None:
            args += ["--params", json.dumps(query, ensure_ascii=False)]
        if data is not None:
            args += ["--data", json.dumps(data, ensure_ascii=False)]
        env = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG") if key in os.environ}
        env.update(LARKSUITE_CLI_APP_ID=self.app_id, LARKSUITE_CLI_BRAND="feishu",
                   LARKSUITE_CLI_USER_ACCESS_TOKEN=self.token, LARKSUITE_CLI_NO_UPDATE_NOTIFIER="1",
                   LARKSUITE_CLI_NO_SKILLS_NOTIFIER="1")
        try:
            with TemporaryDirectory(prefix="hr-feishu-user-") as scratch:
                env["LARKSUITE_CLI_CONFIG_DIR"] = scratch
                reply = subprocess.run(args, cwd=scratch, env=env, stdin=subprocess.DEVNULL,
                                       capture_output=True, timeout=timeout, check=False)
            raw = reply.stderr if reply.returncode else reply.stdout
            if len(raw) > MAX_BODY or monotonic() > self.deadline:
                KNOWLEDGE_LOGGER.warning("Feishu knowledge CLI exceeded its response budget for %s", operation)
                raise StorageError("Feishu CLI document response exceeded its read budget")
            envelope = json.loads(raw)
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            KNOWLEDGE_LOGGER.warning("Feishu knowledge CLI failed for %s: %s", operation, type(error).__name__)
            raise StorageError("Feishu CLI document request could not be verified") from None
        if isinstance(envelope, dict):
            identity = envelope.get("identity")
            payload = envelope.get("data")
            if not reply.returncode and envelope.get("ok") is True and identity == "user" and isinstance(payload, dict):
                return payload
            error = envelope.get("error")
            if reply.returncode and envelope.get("ok") is False and identity in (None, "user") and isinstance(error, dict):
                category, subtype, code = error.get("type"), error.get("subtype"), error.get("code")
                category_label = category if isinstance(category, str) and re.fullmatch(r"[a-z_]{1,32}", category) else "unknown"
                subtype_label = subtype if isinstance(subtype, str) and re.fullmatch(r"[a-z_]{1,48}", subtype) else "unknown"
                KNOWLEDGE_LOGGER.info("Feishu knowledge CLI rejected %s: %s/%s, provider code %s",
                                      operation, category_label, subtype_label, code if type(code) is int else "unavailable")
                if category == "authorization" or (category, subtype) == ("policy", "access_denied") or (
                    type(code) is int and code in DENIED_CODES | {99991672}
                ):
                    raise HTTPException(403, "当前飞书账号或应用无权读取该来源")
                if category == "authentication" or type(code) is int and code in TOKEN_CODES:
                    raise HTTPException(428, "飞书文档授权已失效，请重新登录工作台")
        KNOWLEDGE_LOGGER.warning("Feishu knowledge CLI returned no usable user data for %s", operation)
        raise StorageError("Feishu CLI returned an invalid or unsuccessful user response")


def doc_metadata(api, resources):
    result = api.request("POST", METADATA,
                         data={"request_docs": [{"doc_type": kind, "doc_token": token} for kind, token in sorted(resources)]})
    if not isinstance(result.get("metas"), list):
        if result.get("failed_list"):
            return {}
        raise StorageError("Invalid Feishu document metadata")
    visible = {}
    for row in result["metas"]:
        if not isinstance(row, dict):
            continue
        original = row.get("request_doc_info") or row
        key = (str(original.get("doc_type", "")).lower(), original.get("doc_token"))
        if key in resources:
            visible[key] = row
    return visible


def check_view(api, kind, token):
    result = api.request("GET", f"/open-apis/drive/v1/permissions/{token}/members/auth",
                         query={"type": kind, "action": "view"})
    if result.get("auth_result") is not True:
        if isinstance(api, CliUserDocuments):
            KNOWLEDGE_LOGGER.info("Feishu knowledge CLI did not confirm view access for resource type %s", kind)
        raise HTTPException(403, "当前飞书账号无权查看该文档")


def doc_target(api, url, *, kinds=('doc', 'docx')):
    canonical, kind, token, _, _ = parse_document(url)
    resources = {(kind, token)}
    if kind == "wiki":
        node = api.request("GET", "/open-apis/wiki/v2/spaces/get_node", query={"token": token}).get("node")
        if not isinstance(node, dict):
            raise StorageError("Invalid Feishu wiki node")
        kind, token = node.get("obj_type"), node.get("obj_token")
        if not isinstance(token, str) or not ID.fullmatch(token):
            raise StorageError("Invalid Feishu document token")
    if kind not in kinds:
        raise HTTPException(422, "当前飞书链接指向的资源类型不适用于这项查询")
    resources.add((kind, token))
    return canonical, kind, token, resources


def excerpts(text, keyword):
    terms = re.findall(r"[\u4e00-\u9fff]{2,}|[\w-]{2,}", keyword.casefold())
    tokens = {token for term in terms for token in (
        [term, *(term[i:i+2] for i in range(len(term)-1))] if re.search(r"[\u4e00-\u9fff]", term) else [term])}
    pieces = [part.strip() for part in re.split(r"[\r\n]+|(?<=。|！|？)", text) if part.strip()]
    if not tokens:
        return [SENSITIVE_TEXT.sub("〔已脱敏〕", part)[:350] for part in pieces[:4]]
    ranked = []
    for index, part in enumerate(pieces):
        score = sum(len(token) for token in tokens if token in part.casefold())
        if score:
            ranked.append((-score, index))
    selected = sorted(index for _, index in sorted(ranked)[:3])
    return [SENSITIVE_TEXT.sub("〔已脱敏〕", pieces[index])[:350] for index in selected]


def updated_time(value):
    try:
        return datetime.fromtimestamp(int(value), UTC).isoformat()
    except (ValueError, TypeError, OSError, OverflowError):
        return None


def assignment_evidence(text, title, name):
    """Recognize a named document or an explicit assignment, separate from file ownership."""
    if re.match(re.escape(name) + r"\s*[|｜]", title):
        return excerpts(text, name) or excerpts(text, ""), "按本人姓名命名"
    match = re.compile(r"(?:文档负责人|负责人|责任人)\s*[：:]\s*" + re.escape(name) + r"(?=$|[\s，。；、/）])"
                       + r"|(?:^|由|[\s，。；、：:])" + re.escape(name) + r"\s*(?:负责|维护|填写、更新本人负责)")
    evidence = [SENSITIVE_TEXT.sub("〔已脱敏〕", part.strip())[:350]
                for part in re.split(r"[\r\n]+|(?<=。|！|？)", text) if match.search(part)]
    return evidence[:3], "正文明确提到本人分工"


class Knowledge:
    """Read live Feishu documents and protect retained excerpts when authorization changes."""

    def __init__(self, workbench):
        self.login = workbench.feishu_login
        self.catalog = LinkCatalog(workbench.store, {})
        self.delegated_http = UserDocuments
        self.transport = self.delegated_http
        cli = os.environ.get("HR_AI_KNOWLEDGE_LARK_CLI", "").strip()
        self.uses_cli = bool(cli)
        if cli:
            executable = Path(cli)
            if not executable.is_absolute() or not executable.is_file() or executable.suffix.lower() in (".cmd", ".bat"):
                raise ValueError("HR_AI_KNOWLEDGE_LARK_CLI must be the absolute path to the lark-cli binary")
            if not CLI_REQUIRED_SCOPES.issubset(self.login.config.document_scopes.split()):
                raise ValueError("HR_AI_KNOWLEDGE_LARK_CLI requires the Feishu user document scopes")
            self.transport = partial(CliUserDocuments, str(executable.resolve()), self.login.config.app_id)
        self.company_url = os.environ.get("HR_AI_COMPANY_PROFILE_URL", "").strip()
        if self.company_url:
            try:
                self.company_url, kind, *_ = parse_document(self.company_url)
            except HTTPException as error:
                raise ValueError("HR_AI_COMPANY_PROFILE_URL must be a Feishu document link") from error
            if kind not in ("doc", "docx", "wiki"):
                raise ValueError("HR_AI_COMPANY_PROFILE_URL must point to a Feishu text document")

    def grant(self, request):
        if not self.login.config.document_scopes:
            raise HTTPException(503, {"code": "HR_AI_KNOWLEDGE_NOT_CONFIGURED", "message": "工作台尚未配置飞书知识检索权限"})
        grant = self.login.document_grant(request)
        if grant is None:
            raise HTTPException(428, "请在当前页面重新授权飞书")
        request.state.hr_document_fingerprint = sha256(grant.token.encode()).hexdigest()
        return grant

    def history_epoch(self, request, grant) -> str:
        """Check watched document metadata in one bounded request per interval."""
        if grant is None:
            return ""
        invalid = None
        with grant.lock:
            if grant.resources and monotonic() - grant.checked_at >= RECHECK_SECONDS:
                try:
                    # Drive metadata confirms the underlying document that owns the retained text.
                    tables = {resource for resource in grant.resources if resource[0] == "bitable"} if self.uses_cli else set()
                    resources = ({resource for resource in grant.resources if resource[0] not in ("wiki", "bitable")}
                                 if self.uses_cli else grant.resources)
                    permitted = not resources or resources <= doc_metadata(self.transport(grant.token, seconds=3), resources).keys()
                    if permitted and tables:
                        permitted = tables <= doc_metadata(self.delegated_http(grant.token, seconds=3), tables).keys()
                except StorageError as error:
                    raise HTTPException(503, "暂时无法核对飞书历史来源权限") from error
                except HTTPException as error:
                    if error.status_code >= 500:
                        raise
                    permitted = False
                if not permitted:
                    invalid = grant.epoch
                grant.checked_at = monotonic()
        return self.login.invalidate_document_history(request, grant, invalid) if invalid else grant.epoch

    def _forget(self, request, grant, resources):
        with grant.lock:
            invalid = grant.epoch if grant.resources.intersection(resources) else None
        if invalid:
            self.login.invalidate_document_history(request, grant, invalid)

    def remember(self, request, grant, resources):
        """Retain resource permission checks for answers containing Feishu data."""
        with grant.lock:
            if not grant.resources:
                grant.checked_at = monotonic()
            if len(grant.resources | resources) <= MAX_RESOURCES:
                grant.resources.update(resources)
                return
            invalid = grant.epoch
        self.login.invalidate_document_history(request, grant, invalid)
        raise HTTPException(409, "本次登录引用较多，请重新打开会话后查询")

    def _read(self, request, api, grant, url, keyword, label, *, original=False, assignment=""):
        _, original_kind, original_token, _, _ = parse_document(url)
        resources = {(original_kind, original_token)}
        try:
            canonical, kind, token, resources = doc_target(api, url)
            for resource_kind, resource_id in sorted(resources):
                check_view(api, resource_kind, resource_id)
            if original:
                return canonical
            metadata = doc_metadata(api, {(kind, token)}).get((kind, token))
            if metadata is None or not isinstance(metadata.get("title"), str):
                if self.uses_cli:
                    KNOWLEDGE_LOGGER.info("Feishu knowledge CLI did not return metadata for resource type %s", kind)
                raise HTTPException(403, "当前飞书账号无权读取文档元数据")
            if kind == "docx" and not self.uses_cli:
                doc = document_content(api, {"source_token": token})
                text = "\n".join(doc["rows"][key]["content"] for key in doc["order"]
                                 if not doc["rows"][key]["content"].startswith("〔嵌入"))
                version = doc["rev"]
            else:
                path = f"/open-apis/docx/v1/documents/{token}" if kind == "docx" else f"/open-apis/doc/v2/{token}"
                raw = api.request("GET", path + "/raw_content")
                text = raw.get("content")
                if not isinstance(text, str):
                    raise StorageError("Invalid Feishu document text")
                version = metadata.get("latest_modify_time")
            updated = updated_time(metadata.get("latest_modify_time"))
            relation = None
            if assignment:
                matches, relation = assignment_evidence(text, metadata["title"], assignment)
            else:
                matches = excerpts(text, keyword)
                if not matches and keyword and excerpts(metadata["title"], keyword):
                    matches = excerpts(text, "")
            if not matches:
                return None
            self.remember(request, grant, resources)
            return {
                "title": SENSITIVE_TEXT.sub("〔已脱敏〕", metadata["title"])[:140],
                "excerpts": matches, "version": version,
                **({"relation": relation} if relation else {}),
                "source": {"name": label, "updated_at": updated, "read_at": now_text(),
                           "href": "/hr-archive" + CITATION_PATH + "?" + urlencode({"url": canonical})},
            }
        except HTTPException as error:
            if error.status_code in (403, 428):
                self._forget(request, grant, resources)
            raise

    def open_reference(self, request, url):
        grant = self.grant(request)
        return self._read(request, self.transport(grant.token), grant, url, "", "飞书文档", original=True)

    def _space(self, request, api, grant, url):
        """Read a bounded set of first-level documents from a supplied Feishu space URL."""
        try:
            parts = urlsplit(url)
        except ValueError:
            return None
        match = re.fullmatch(r"/wiki/space/([1-9][0-9]{0,23})/?", parts.path)
        if not match or parts.scheme != "https" or not HOST.fullmatch(parts.netloc.lower()):
            return None
        page = api.request("GET", f"/open-apis/wiki/v2/spaces/{match[1]}/nodes", query={"page_size": 20})
        nodes = page.get("items")
        if not isinstance(nodes, list) or not all(isinstance(node, dict) for node in nodes):
            raise StorageError("Invalid Feishu knowledge space nodes")
        targets = {}
        for node in nodes:
            token = node.get("node_token")
            if (str(node.get("space_id")) == match[1] and node.get("node_type") == "origin"
                and node.get("obj_type") in ("doc", "docx") and isinstance(token, str) and ID.fullmatch(token)):
                targets[f"https://{parts.netloc.lower()}/wiki/{token}"] = "指定飞书知识空间"
        warning = None
        if page.get("has_more") is not False or any(node.get("has_child") for node in nodes) or len(targets) != len(nodes):
            warning = "本次仅读取知识空间首页的部分在线文档，可按关键词继续检索"
        return self._read_candidates(request, api, grant, targets, "", warning)

    def _read_candidates(self, request, api, grant, candidates, keyword, warning, *, assignment=""):
        documents, denied = [], False
        if len(candidates) > 5:
            warning = warning or "匹配来源较多，本次只读取部分文档。可使用更具体的关键词或粘贴链接"
        for index, (target, label) in enumerate(list(candidates.items())[:5], start=1):
            try:
                item = self._read(request, api, grant, target, keyword, label, assignment=assignment)
            except HTTPException as error:
                if error.status_code == 403:
                    denied = True
                    continue
                if error.status_code == 422:
                    continue
                raise
            except StorageError:
                warning = "部分来源未能读取，请缩小搜索范围或粘贴飞书链接"
                break
            if item:
                documents.append(item)
            if len(documents) >= 3:
                if index < len(candidates):
                    warning = warning or "本次只读取部分匹配文档，可缩小关键词或指定原文"
                break
        if denied:
            warning = ((warning + "。") if warning else "") + "当前飞书账号无权读取部分匹配来源"
        return {"documents": documents, "complete": warning is None, "warning": warning}

    def table_search(self, request, api, grant, keyword, owner):
        """Return authorized table resources with owner evidence when requested."""
        filters = {"doc_types": ["BITABLE", "SHEET"]}
        if owner:
            filters["creator_ids"] = [owner]
        response = api.request("POST", SEARCH, data={"query": keyword[:50], "page_size": 12,
                               "doc_filter": filters, "wiki_filter": filters})
        matches = response.get("res_units", []) if response.get("has_more") is False else response.get("res_units")
        if not isinstance(matches, list):
            raise StorageError("Feishu table search did not return results")
        tables = []
        seen = set()
        warning = "本次只核对部分匹配表格，可缩小关键词" if len(matches) > 5 or response.get("has_more") else None
        for hit in matches[:5]:
            meta = hit.get("result_meta") if isinstance(hit, dict) else None
            if not isinstance(meta, dict) or not isinstance(meta.get("url"), str) or meta.get("is_cross_tenant") is True:
                continue
            try:
                url, kind, token, resources = doc_target(api, meta["url"], kinds=("bitable", "sheet"))
                if (kind, token) in seen:
                    continue
                for resource_kind, resource_id in sorted(resources):
                    check_view(api, resource_kind, resource_id)
                detail = doc_metadata(api, {(kind, token)}).get((kind, token), {})
                title = detail.get("title")
                if not isinstance(title, str) or not title.strip():
                    warning = warning or "部分表格的名称或读取权限暂时无法核对"
                    continue
                _, _, _, table, view = parse_document(meta["url"])
                if kind == "bitable" and table:
                    url += "?" + urlencode({"table": table, **({"view": view} if view else {})})
                self.remember(request, grant, resources)
                seen.add((kind, token))
                tables.append({"title": SENSITIVE_TEXT.sub("〔已脱敏〕", title)[:140], "kind": kind, "url": url,
                               "relation": "飞书登记归本人所有" if owner else "当前飞书账号可查看",
                               "updated_at": updated_time(detail.get("latest_modify_time"))})
            except HTTPException as error:
                if error.status_code == 403:
                    warning = warning or "当前飞书账号无权读取部分匹配表格"
                elif error.status_code != 422:
                    raise
            except StorageError:
                warning = warning or "部分表格暂时无法核对"
                break
        return {"tables": tables, "complete": warning is None, "warning": warning}

    def lookup(self, request, *, operation, keyword="", url="", user_id="", user_name=""):
        if operation == "company_profile" and not self.company_url:
            raise HTTPException(503, {"code": "HR_AI_COMPANY_PROFILE_NOT_CONFIGURED", "message": "工作台还未关联指定的飞书公司简介"})
        grant = self.grant(request)
        api = self.transport(grant.token)
        if operation in ("knowledge_table_search", "knowledge_my_tables"):
            return self.table_search(request, api, grant, keyword, user_id if operation == "knowledge_my_tables" else "")
        if operation in ("knowledge_link", "company_profile"):
            if self.uses_cli and operation == "knowledge_link":
                space = self._space(request, api, grant, url)
                if space is not None:
                    return space
            target = self.company_url if operation == "company_profile" else url
            item = self._read(request, api, grant, target, "", "指定公司简介" if operation == "company_profile" else "用户提供的飞书文档")
            return {"documents": [item] if item else [], "complete": True}

        owned = operation == "knowledge_my_documents"
        assignment = user_name if operation == "knowledge_my_assignments" else ""
        if operation == "knowledge_my_assignments" and assignment in ("", "飞书用户"):
            return {"documents": [], "complete": False, "warning": "当前飞书账号没有可用于核对分工的显示姓名"}
        personal = owned or bool(assignment)
        linked, found, warning = {}, {}, None
        if not personal:
            try:
                linked = {row["source_url"]: row["source_title"] for row in self.catalog.listing()
                          if row["source_type"] in ("doc", "docx")}
            except StorageError:
                if not self.uses_cli:
                    raise
                warning = "暂无法核对工作台已关联文档，本次使用飞书检索"
        filters = {"doc_types": ["DOC", "DOCX"]}
        if owned:
            filters["creator_ids"] = [user_id]  # Search v2 uses creator_ids for the current file owner.
        effective_keyword = (f"{assignment} {keyword}" if assignment else keyword)[:30].strip()
        try:
            result = api.request("POST", SEARCH, data={
                "query": effective_keyword, "page_size": 12,
                "doc_filter": filters, "wiki_filter": filters,
            })
            rows = result.get("res_units")
            if rows is None and result.get("has_more") is False:
                rows = []
            if not isinstance(rows, list):
                raise StorageError("Feishu search did not return results")
            for row in rows:
                meta = row.get("result_meta") if isinstance(row, dict) else None
                if not isinstance(meta, dict) or not isinstance(meta.get("url"), str) or meta.get("is_cross_tenant") is True:
                    continue
                try:
                    canonical, kind, *_ = parse_document(meta["url"])
                except HTTPException:
                    continue
                if kind in ("doc", "docx", "wiki"):
                    found[canonical] = ("飞书登记归本人所有" if owned else "本人分工线索" if assignment
                                        else "已关联飞书文档" if canonical in linked else "飞书授权目录检索")
            if result.get("has_more"):
                warning = "飞书匹配项较多，本次只检索前一页。可缩小关键词后查询"
        except HTTPException as error:
            if error.status_code != 403 or self.uses_cli or personal:
                raise
            warning = "当前飞书账号或应用未获云文档搜索权限，本次核对已关联文档"
        except StorageError:
            if self.uses_cli or personal:
                raise
            warning = "飞书云文档搜索暂不可用，本次尝试核对已关联文档"

        if personal:
            result = self._read_candidates(request, api, grant, found, effective_keyword, warning, assignment=assignment)
            return {**result, "scope": "飞书登记的本人归属文档" if owned else "可见文档中的本人姓名与明确分工线索"}

        # Feishu hits come first. Linked title matches also cover manually associated sources.
        ranked = sorted(linked, key=lambda link: (keyword.casefold() not in linked[link].casefold(), link))
        if self.uses_cli:
            ranked = [link for link in ranked if link not in found and excerpts(linked[link], effective_keyword)]
            candidates = {**found, **dict.fromkeys(ranked[:3], "已关联飞书文档")}
        else:
            candidates = {**dict.fromkeys(ranked[:3], "已关联飞书文档"), **found}
        if len(ranked) > 3:
            warning = warning or "匹配来源较多，本次只读取部分文档。可使用更具体的关键词或粘贴链接"
        return self._read_candidates(request, api, grant, candidates, effective_keyword, warning)
