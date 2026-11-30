"""Read one approved shared wiki using the Workbench application's Feishu credentials."""

from collections import deque
from dataclasses import dataclass
from io import BytesIO
import os
import re
from threading import Lock
from time import monotonic
from urllib.parse import urlencode, urlsplit
from uuid import uuid4
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

from fastapi import HTTPException

from bitable import SdkTransport
from cloud_content import document_content
from cloud_links import HOST, ID, parse_document
from employment_proof import DOCUMENT_XML, WORD_NS, InvalidProofTemplate, WordParagraph, parse_word_xml
from hr_knowledge import CITATION_PATH, MAX_RESOURCES, RECHECK_SECONDS, SENSITIVE_TEXT, doc_metadata, excerpts, updated_time
from local_store import now_text
from storage import FeishuApiError, StorageError


SPACE = re.compile(r'[1-9][0-9]{0,23}')
WIKI = '/open-apis/wiki/v2/spaces'
MAX_NODES = 240
MAX_PAGES = 24
MAX_PROFILE_FILE_BYTES = 10 * 1024 * 1024
MAX_PROFILE_XML_BYTES = 4 * 1024 * 1024
PROFILE_TITLES = frozenset(('公司简介', '企业简介', '公司概况', '企业概况', '公司全称'))
LEGAL_NAME = re.compile(r'(?:公司全称|企业全称|注册名称|法定名称|企业名称|公司名称)\s*[：:]\s*([^\r\n。；;<>]{2,90}?(?:有限责任公司|股份有限公司|有限公司))')


@dataclass(frozen=True)
class WikiNode:
    """Known original, with its document identity and parent verified in the selected wiki."""

    space: str
    node: str
    resource: str
    kind: str
    title: str
    children: bool


class ReadBudget:
    """Bound app-identity reads during a native query or history revalidation."""

    def __init__(self, api, seconds):
        self.api = api
        self.deadline = monotonic() + seconds

    def request(self, method, path, **options):
        if monotonic() >= self.deadline:
            raise StorageError('Company wiki exceeded its read budget')
        return self.api.request(method, path, **options)


def word_profile_text(api, resource):
    """Read only the body XML of the approved company profile attachment."""
    contents = api.request('GET', f'/open-apis/drive/v1/files/{resource}/download', binary=True)
    if not isinstance(contents, bytes) or len(contents) > MAX_PROFILE_FILE_BYTES:
        raise StorageError('Company profile attachment exceeds its read limit')
    try:
        with ZipFile(BytesIO(contents)) as package:
            part = package.getinfo(DOCUMENT_XML)
            if part.file_size > MAX_PROFILE_XML_BYTES or '[Content_Types].xml' not in package.namelist():
                raise StorageError('Company profile attachment is not a readable Word file')
            body = parse_word_xml(package.read(part))
        return '\n'.join(WordParagraph(item).text for item in body.getElementsByTagNameNS(WORD_NS, 'p'))
    except (BadZipFile, KeyError, ExpatError, InvalidProofTemplate, RuntimeError, OSError) as error:
        raise StorageError('Company profile attachment is not a readable Word file') from error


class CompanyKnowledge:
    """Serve only original text documents under the explicitly selected space or root node."""

    def __init__(self, selection, company_url, api):
        parsed = urlsplit(selection)
        scope = re.fullmatch(r'/wiki/(space/)?([A-Za-z0-9_-]{1,128})/?', parsed.path)
        if (not scope or parsed.scheme != 'https' or not HOST.fullmatch(parsed.netloc.lower())
            or parsed.fragment or (scope[1] and not SPACE.fullmatch(scope[2]))):
            raise ValueError('HR_AI_COMPANY_WIKI_URL must designate a Feishu Wiki space or an original root node')
        self.origin = 'https://' + parsed.netloc.lower()
        self.space = scope[2] if scope[1] else None
        self.root = None if scope[1] else scope[2]
        self.company_url = ''
        if company_url:
            self.company_url, kind, *_ = parse_document(company_url)
            if kind not in ('doc', 'docx', 'wiki'):
                raise ValueError('HR_AI_COMPANY_PROFILE_URL must reference a Feishu document in the company wiki')
        self.api = api
        self.lock = Lock()
        self.epoch = 'company-' + uuid4().hex
        self.checked_at = 0.0
        self.watched = {}

    @classmethod
    def configured(cls, workbench):
        """Select app-based company knowledge only for an explicit deployment scope."""
        selection = os.environ.get('HR_AI_COMPANY_WIKI_URL', '').strip()
        if not selection:
            return None
        config = workbench.feishu_login.config
        return cls(selection, os.environ.get('HR_AI_COMPANY_PROFILE_URL', '').strip(),
                   SdkTransport(config.app_id, config.app_secret, timeout=2))

    @staticmethod
    def node(raw):
        if not isinstance(raw, dict):
            raise StorageError('Feishu Wiki did not return a node')
        if raw.get('node_type') != 'origin':
            return None
        space = str(raw.get('space_id', ''))
        if not SPACE.fullmatch(space) or str(raw.get('origin_space_id', space)) != space:
            return None
        token, resource, kind, title = (raw.get(key) for key in ('node_token', 'obj_token', 'obj_type', 'title'))
        if (not isinstance(token, str) or not ID.fullmatch(token) or not isinstance(resource, str)
            or not ID.fullmatch(resource) or not isinstance(kind, str) or not isinstance(title, str)):
            raise StorageError('Feishu Wiki returned an invalid original node')
        return WikiNode(space, token, resource, kind, title, raw.get('has_child') is True)

    def catalog(self, api):
        """Enumerate a bounded graph of originals using only the configured Wiki parent."""
        root = self.node(api.request('GET', WIKI + '/get_node', query={'token': self.root}).get('node')) if self.root else None
        if self.root and (root is None or root.node != self.root):
            raise HTTPException(403, '指定的公司知识库入口失效或是快捷方式')
        space = root.space if root else self.space
        if not root:
            actual = api.request('GET', f'{WIKI}/{space}').get('space')
            if not isinstance(actual, dict) or str(actual.get('space_id')) != space:
                raise StorageError('Feishu Wiki did not confirm the configured space')
        nodes = {root.node: root} if root else {}
        queue = deque([root.node] if root else [None])
        pages = 0
        observed = 0
        while queue:
            parent = queue.popleft()
            cursor, cursors = None, set()
            while True:
                if pages == MAX_PAGES or observed == MAX_NODES:
                    return nodes, False
                params = {'page_size': 50}
                if parent:
                    params['parent_node_token'] = parent
                if cursor:
                    params['page_token'] = cursor
                page = api.request('GET', f'{WIKI}/{space}/nodes', query=params)
                pages += 1
                if not isinstance(page.get('items'), list):
                    raise StorageError('Feishu Wiki did not return its child nodes')
                for raw in page['items']:
                    if observed == MAX_NODES:
                        return nodes, False
                    observed += 1
                    child = self.node(raw)
                    if not child or child.space != space or child.node in nodes:
                        continue
                    if str(raw.get('parent_node_token') or '') != (parent or ''):
                        raise StorageError('Feishu Wiki returned an unexpected parent node')
                    nodes[child.node] = child
                    if child.children:
                        queue.append(child.node)
                if page.get('has_more') is False:
                    break
                cursor = page.get('page_token')
                if not isinstance(cursor, str) or not cursor or cursor in cursors:
                    raise StorageError('Feishu Wiki pagination did not complete')
                cursors.add(cursor)
        return nodes, True

    def select(self, nodes, url):
        _, kind, token, *_ = parse_document(url)
        found = [node for node in nodes.values() if (node.kind in ('doc', 'docx') or self.profile_attachment(node)) and (
            node.node == token if kind == 'wiki' else (node.kind, node.resource) == (kind, token))]
        if len(found) != 1:
            raise HTTPException(403, '此文档不在指定公司知识库的原文范围内')
        return found[0]

    def profile_attachment(self, node):
        """Expose a Word attachment only when its original Wiki link was selected as the profile."""
        return node.kind == 'file' and node.title.lower().endswith('.docx') and self.href(node) == self.company_url

    @staticmethod
    def metadata(api, node):
        metadata = doc_metadata(api, {(node.kind, node.resource)}).get((node.kind, node.resource))
        if not metadata or not isinstance(metadata.get('title'), str):
            raise HTTPException(403, '工作台应用无权读取此知识库原文')
        return metadata

    def href(self, node):
        return f'{self.origin}/wiki/{node.node}'

    def record(self, node):
        with self.lock:
            if not self.watched:
                self.checked_at = monotonic()
            if len(self.watched) >= MAX_RESOURCES and node.node not in self.watched:
                self.watched.clear()
                self.epoch = 'company-' + uuid4().hex
                raise HTTPException(409, '本次知识库引用较多，请重新开始会话')
            self.watched[node.node] = (node.kind, node.resource)

    def history_epoch(self, _request):
        """Invalidate old native sessions after an original is removed or app access is lost."""
        with self.lock:
            if self.watched and monotonic() - self.checked_at >= RECHECK_SECONDS:
                try:
                    api = ReadBudget(self.api, 5)
                    nodes, _ = self.catalog(api)
                    current = {node.node: (node.kind, node.resource) for node in nodes.values()}
                    resources = set(self.watched.values())
                    valid = all(current.get(key) == value for key, value in self.watched.items()) and resources <= doc_metadata(api, resources).keys()
                    if valid:
                        for kind, resource in resources:
                            if kind == 'file':
                                word_profile_text(api, resource)
                except (StorageError, HTTPException):
                    valid = False
                if not valid:
                    self.watched.clear()
                    self.epoch = 'company-' + uuid4().hex
                self.checked_at = monotonic()
            return self.epoch

    def open_reference(self, _request, url):
        """Revalidate app access to an original before returning its Feishu link."""
        api = ReadBudget(self.api, 14)
        try:
            nodes, _ = self.catalog(api)
            node = self.select(nodes, url)
            self.metadata(api, node)
            if node.kind == 'file':
                word_profile_text(api, node.resource)
            return self.href(node)
        except StorageError as error:
            raise HTTPException(403, '工作台应用无法再读取指定公司知识库原文') from error

    def document(self, api, node, keyword, *, company=False):
        metadata = self.metadata(api, node)
        if node.kind == 'docx':
            content = document_content(api, {'source_token': node.resource})
            text = '\n'.join(content['rows'][key]['content'] for key in content['order']
                             if not content['rows'][key]['content'].startswith('〔嵌入'))
            version = content['rev']
        elif node.kind == 'file':
            text = word_profile_text(api, node.resource)
            version = metadata.get('latest_modify_time')
        else:
            text = api.request('GET', f'/open-apis/doc/v2/{node.resource}/raw_content').get('content')
            if not isinstance(text, str):
                raise StorageError('Feishu did not return company document text')
            version = metadata.get('latest_modify_time')
        matches = excerpts(text, '公司全称 企业全称 注册名称 公司名称' if company else keyword)
        if company and not matches:
            matches = excerpts(text, '')
        if not matches:
            return None
        self.record(node)
        data = {'title': SENSITIVE_TEXT.sub('〔已脱敏〕', metadata['title'])[:140], 'excerpts': matches, 'version': version,
                'source': {'name': '指定公司简介' if company else '公司知识库', 'updated_at': updated_time(metadata.get('latest_modify_time')),
                           'read_at': now_text(), 'href': '/hr-archive' + CITATION_PATH + '?' + urlencode({'url': self.href(node)})}}
        if company:
            names = {name.strip() for name in LEGAL_NAME.findall(text) if not SENSITIVE_TEXT.search(name)}
            if len(names) == 1:
                data['company_name'] = names.pop()
        return data

    def lookup(self, _request, *, operation, keyword='', url=''):
        """Read live excerpts without a personal Feishu document grant."""
        api = ReadBudget(self.api, 14)
        try:
            nodes, complete = self.catalog(api)
            if operation == 'company_profile':
                if self.company_url:
                    node = self.select(nodes, self.company_url)
                else:
                    candidates = [node for node in nodes.values() if node.kind in ('doc', 'docx') and node.title.strip() in PROFILE_TITLES]
                    if not complete or len(candidates) != 1:
                        raise HTTPException(503, {'code': 'HR_AI_COMPANY_PROFILE_NOT_CONFIGURED',
                                                  'message': '指定知识库中无法唯一定位公司简介'})
                    node = candidates[0]
                item = self.document(api, node, '', company=True)
                return {'documents': [item] if item else [], 'complete': True}
            if operation == 'knowledge_link':
                item = self.document(api, self.select(nodes, url), '')
                return {'documents': [item] if item else [], 'complete': True}
            ranked = sorted((node for node in nodes.values() if node.kind in ('doc', 'docx') or self.profile_attachment(node)),
                            key=lambda node: (not excerpts(node.title, keyword), node.title))
            found = []
            attempted = 0
            for node in ranked[:6]:
                attempted += 1
                try:
                    candidate = self.document(api, node, keyword)
                except (StorageError, HTTPException):
                    complete = False
                    continue
                if candidate:
                    found.append(candidate)
                if len(found) == 3:
                    break
            complete = complete and attempted == len(ranked)
            return {'documents': found, 'complete': complete,
                    'warning': None if complete else '本次只核对了部分公司知识库文档，可缩小关键词或指定文档'}
        except FeishuApiError as error:
            raise HTTPException(503, {'code': 'HR_AI_KNOWLEDGE_APP_UNAVAILABLE',
                                      'message': '工作台应用无法读取指定公司知识库'}) from error
        except StorageError as error:
            raise HTTPException(503, {'code': 'HR_AI_KNOWLEDGE_APP_UNAVAILABLE',
                                      'message': '工作台无法验证指定公司知识库的读取结果'}) from error
