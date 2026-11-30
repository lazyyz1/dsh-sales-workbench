"""Authorize conversation changes and background intake for linked Feishu resources."""

import json
import logging
import os
import re
from time import monotonic
from typing import Annotated, Literal
from urllib.parse import quote, urlencode
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, StringConstraints, model_validator

from cloud_content import ABSENT, digest, letters, packed, read_base_delete, record_pages, sheet_units, simple_value, table_path, validate_change
from cloud_links import list_metadata, named_item, parse_document, read_link
from cloud_review import Commit, baseline, scope, settings
from feishu_document_grant import RECRUITMENT_DELETE_SCOPE, RECRUITMENT_SCOPES
from hr_knowledge import Knowledge, SENSITIVE_TEXT, check_view, doc_target
from local_store import Actor, now_text
from storage import StorageError


ID = Annotated[str, StringConstraints(pattern=r'^[A-Za-z0-9_-]{1,128}$')]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
Cell = Annotated[str, StringConstraints(max_length=240)] | int | FiniteFloat | bool
FIELD_PRIVATE = re.compile(r'手机|电话|证件|身份证|银行卡|银行账号|薪资|薪酬|工资|住址|家庭地址|邮箱|mobile|salary|bank|email|phone|passport', re.I)
TABLE_ENDPOINT = r'/open-apis/bitable/v1/apps/[A-Za-z0-9_-]{1,128}/tables/[A-Za-z0-9_-]{1,128}'
TABLE_READ = re.compile(TABLE_ENDPOINT + r'/(?:fields|views|records/[A-Za-z0-9_-]{1,128})')
TABLE_SEARCH = re.compile(TABLE_ENDPOINT + r'/records/(?:search|batch_get)')
TABLE_RECORD = re.compile(TABLE_ENDPOINT + r'/records(?:/[A-Za-z0-9_-]{1,128})?')
PERMISSION = re.compile(r'/open-apis/drive/v1/permissions/[A-Za-z0-9_-]{1,128}/members/auth')
RECRUITMENT_NAME = '候选人姓名'
RECRUITMENT_POSITION = '应聘岗位'
LOG = logging.getLogger(__name__)


class Target(BaseModel):
    """Pin background sync and writes to an explicit workbench association and source."""

    model_config = ConfigDict(extra='forbid')
    link: ID
    source_type: Literal['bitable', 'docx', 'sheet'] = 'bitable'
    source_token: ID
    table_id: ID | None = None
    unit: ID = 'main'
    view: ID | None = None
    write_fields: list[ID] = Field(default_factory=list, max_length=40)
    operations: list[Literal['edit', 'add', 'delete']] = Field(default_factory=list, max_length=3)

    @model_validator(mode='after')
    def validate_target(self):
        if self.source_type == 'bitable' and (not self.table_id or not self.view or self.unit != 'main'):
            raise ValueError('Each Base target requires a concrete table and view')
        if self.operations and (self.source_type != 'bitable' or not self.write_fields):
            raise ValueError('Conversation writes require a Base target and explicit fields')
        return self

    def check(self, link):
        """Fail closed if the association has been redirected since approval."""
        if (link['source_type'], link['source_token'], link['table_id'] or None) != (self.source_type, self.source_token, self.table_id):
            raise HTTPException(409, '飞书关联已变化，请重新确认同步白名单')


class Config(BaseModel):
    """Validate the bounded set of sources polled by the sidecar."""

    model_config = ConfigDict(extra='forbid')
    poll_seconds: int = Field(default=60, ge=1, le=3600)
    targets: list[Target] = Field(min_length=1, max_length=20)
    recruitment_accounts: list[ID] = Field(default_factory=list, max_length=20)

    @model_validator(mode='after')
    def unique_targets(self):
        if len({(target.link, target.unit) for target in self.targets}) != len(self.targets):
            raise ValueError('Duplicate HR conversation sync target')
        return self


class Query(BaseModel):
    """Read a page of permitted fields from a linked or user-authorized Base."""

    model_config = ConfigDict(extra='forbid')
    target: Annotated[str, StringConstraints(min_length=1, max_length=512)]
    fields: list[Text] = Field(default_factory=list, max_length=8)
    keyword: Annotated[str, StringConstraints(max_length=90)] = ''
    page: int = Field(default=1, ge=1, le=1000, strict=True)
    worksheet: Text | None = None


class Change(BaseModel):
    """Describe one linked Base mutation without allocating a provider write."""

    model_config = ConfigDict(extra='forbid')
    target: Annotated[str, StringConstraints(min_length=1, max_length=512)]
    op: Literal['edit', 'add', 'delete']
    record: ID | None = None
    candidate: Text | None = None
    fields: dict[Text, Cell] = Field(default_factory=dict, max_length=12)

    @model_validator(mode='after')
    def validate_change_fields(self):
        if (self.op == 'add') == (self.record is not None) or (self.op == 'delete') == bool(self.fields):
            raise ValueError('Please specify the Base record and changed fields for this action')
        if self.op == 'edit' and len(self.fields) != 1:
            raise ValueError('Edit one field per reviewed change')
        return self


def enabled():
    """Read the opt-in shared with the Harness profile."""
    flag = os.environ.get('HR_AI_CLOUD', '0')
    if flag not in ('0', '1'):
        raise ValueError('HR_AI_CLOUD must be 0 or 1')
    return flag == '1'


class UserBase:
    """Limit a delegated bearer to exact Base operations and current permission checks."""

    def __init__(self, transport):
        self.transport = transport

    def request(self, method, path, *, data=None, query=None):
        valid = (method == 'GET' and (TABLE_READ.fullmatch(path) or PERMISSION.fullmatch(path))
                 or method == 'POST' and TABLE_SEARCH.fullmatch(path))
        if valid:
            if hasattr(self.transport, 'send'):
                return self.transport.send(method, path, data=data, query=query)
            return self.transport.request(method, path, data=data, query=query)
        if method in ('POST', 'PUT', 'DELETE') and TABLE_RECORD.fullmatch(path):
            if hasattr(self.transport, 'send'):
                return self.transport.send(method, path, data=data, query=query, mutation=True)
            return self.transport.request(method, path, data=data, query=query)
        raise ValueError('Unsupported delegated Base request')


def resolve_fields(meta, requested, sensitive):
    """Resolve field names or IDs without opening excluded or sensitive columns."""
    resolved = {}
    for name in requested:
        matches = [item for item in meta if name in (item['field_id'], item['field_name'])]
        if len(matches) != 1:
            raise HTTPException(422, '请核对当前数据表中的字段名称')
        field = matches[0]
        identifier = field['field_id']
        if identifier in sensitive or FIELD_PRIVATE.search(field['field_name']) or field.get('type') not in (1, 2, 3, 5, 7):
            raise HTTPException(403, '此字段属于受限字段或不支持会话处理')
        if identifier in resolved.values():
            raise HTTPException(422, '同一字段只能选择一次')
        resolved[name] = identifier
    return resolved


def public_cell(value):
    """Return a bounded scalar without retaining sensitive text or attachments in Harness."""
    value = simple_value(value)
    if isinstance(value, str):
        return '[受限内容]' if SENSITIVE_TEXT.search(value) else value[:240]
    return value if type(value) in (int, float, bool) else None


def source_href(link, view=None):
    """Address an authorized Feishu table and its selected view."""
    return parse_document(link['source_url'])[0] + '?table=' + link['table_id'] + ('&view=' + view if view else '')


class CloudAssistant:
    """Coordinate verified user writes, durable receipts and inbound mirror updates."""

    def __init__(self, workbench, operations):
        self.workbench = workbench
        self.store = workbench.store
        self.operations = operations
        self.knowledge = Knowledge(workbench)
        config = Config.model_validate(settings(self.store).get('conversation_sync'))
        self.poll_seconds = config.poll_seconds
        self.targets = {target.link: target for target in config.targets if target.source_type == 'bitable'}
        self.recruitment_link = os.environ.get('HR_AI_RECRUITMENT_LINK', '').strip()
        self.recruitment_accounts = frozenset(config.recruitment_accounts)
        if self.recruitment_link:
            target = self.targets.get(self.recruitment_link)
            if len(config.targets) != 1 or target is None or not {'add', 'edit'} <= set(target.operations):
                raise ValueError('HR_AI_RECRUITMENT_LINK requires a single linked Base target with add and edit')
            required_scopes = RECRUITMENT_SCOPES | ({RECRUITMENT_DELETE_SCOPE} if 'delete' in target.operations else set())
            if not required_scopes.issubset(self.knowledge.login.config.document_scopes.split()):
                raise ValueError('HR_AI_RECRUITMENT_LINK requires delegated Base scopes for its configured operations')
        elif self.recruitment_accounts:
            raise ValueError('Recruitment accounts require HR_AI_RECRUITMENT_LINK')
        self.poll_targets = [] if self.recruitment_link else config.targets
        operations.inbound_targets.update({(target.link, target.unit): target for target in self.poll_targets})

    def can_review(self, actor):
        """Admit normal reviewers and the selected recruitment accounts."""
        open_id = actor.identity_id.rsplit(':', 1)[-1] if actor.identity_id else ''
        return actor.review_employee_imports or open_id in self.recruitment_accounts

    def user(self, request, token, *, edit=False, remember=False):
        grant = self.knowledge.grant(request)
        api = UserBase(self.knowledge.delegated_http(grant.token, seconds=30))
        check_view(api, 'bitable', token)
        if edit:
            result = api.request('GET', f'/open-apis/drive/v1/permissions/{token}/members/auth', query={'type': 'bitable', 'action': 'edit'})
            if result.get('auth_result') is not True:
                raise HTTPException(403, '当前飞书账号无权编辑该数据表')
        if remember:
            with grant.lock:
                if not grant.resources:
                    grant.checked_at = monotonic()
                if len(grant.resources) >= 160 and ('bitable', token) not in grant.resources:
                    raise HTTPException(422, '此登录关联的文档过多，请重新登录')
                grant.resources.add(('bitable', token))
        return api

    def find(self, value, *, write=False):
        if write and self.recruitment_link and value != self.recruitment_link:
            raise HTTPException(403, '当前人事会话仅可访问指定招聘记录表')
        table = view = token = None
        if value.startswith('https://'):
            location, kind, token, table, view = parse_document(value)
            if kind != 'bitable' or not table or not view:
                raise HTTPException(422, '请粘贴带数据表和视图的飞书多维表格链接')
        links = [link for link in self.operations.catalog.listing() if link['source_type'] == 'bitable' and (
            (link['source_token'], link['table_id']) == (token, table) if token
            else value in (link['id'], link['label'], link['source_title'], link['table_title']))]
        if len(links) > 1 or (not links and not token):
            raise HTTPException(422, '请提供唯一的工作台关联或飞书视图链接')
        if not links:
            if write:
                raise HTTPException(403, '会话仅可写回已关联且明确授权的测试表')
            return {'source_type': 'bitable', 'source_url': location, 'source_token': token,
                    'table_id': table, 'source_title': '飞书多维表格'}, None, view
        link = links[0]
        target = self.targets.get(link['id'])
        if write:
            if target is None or not target.operations:
                raise HTTPException(403, '此关联未开通会话写回')
            target.check(link)
            if view and view != target.view:
                raise HTTPException(403, '当前视图不在会话可写范围')
        binding = json.loads(link['binding'] or '{}')
        allowed_views = [item['id'] for item in binding.get('views', [])]
        selected = view or (target.view if target else allowed_views[0] if len(allowed_views) == 1 else None)
        if selected not in allowed_views:
            raise HTTPException(422, '请提供关联范围内的明确视图')
        return link, target, selected

    def material(self, link, view, api, requested):
        path = table_path(link)
        meta = list_metadata(api, path + '/fields')
        views = {item['view_id'] for item in list_metadata(api, path + '/views')}
        if view not in views:
            raise HTTPException(403, '当前账号无权读取指定视图，或视图已移除')
        restricted = set()
        if 'binding' in link:
            bound = {item['id']: item for item in json.loads(link['binding'] or '{}').get('columns', [])}
            restricted = {item['field_id'] for item in meta if item['field_id'] not in bound or bound[item['field_id']].get('sensitive')}
        if not requested:
            requested = [item['field_id'] for item in meta if item['field_id'] not in restricted
                         and not FIELD_PRIVATE.search(item['field_name']) and item.get('type') in (1, 2, 3, 5, 7)][:8]
            if not requested:
                raise HTTPException(403, '当前数据表没有可在会话展示的字段')
        chosen = resolve_fields(meta, requested, restricted)
        names = {item['field_id']: item['field_name'] for item in meta if item['field_id'] in chosen.values()}
        return chosen, names, meta

    def query_target(self, request, target):
        if self.recruitment_link and target in ('招聘表', '招聘邀约表'):
            target = self.recruitment_link
        catalog = self.operations.catalog.listing()
        if not target.startswith('https://'):
            matches = [link for link in catalog if link['source_type'] in ('bitable', 'sheet')
                       and target in (link['id'], link['label'], link['source_title'], link['table_title'])]
            if len(matches) != 1:
                raise HTTPException(422, '请提供唯一的工作台表格名称或飞书链接')
            link = matches[0]
            if link['source_type'] == 'sheet':
                return self.query_target(request, link['source_url'])
            selected, _, view = self.find(link['id'])
            return selected, view, set()

        canonical, _, _, table, view = parse_document(target)
        grant = self.knowledge.grant(request)
        delegated = self.knowledge.transport(grant.token)
        _, kind, token, resources = doc_target(delegated, canonical, kinds=('bitable', 'sheet'))
        for resource_kind, resource_id in sorted(resources):
            check_view(delegated, resource_kind, resource_id)
        if kind == 'sheet':
            return {'source_type': 'sheet', 'source_token': token, 'source_url': canonical}, None, resources
        matches = [link for link in catalog if link['source_type'] == 'bitable' and link['source_token'] == token
                   and (not table or table == link['table_id'])]
        if len(matches) == 1 and not view:
            link, _, selected = self.find(matches[0]['id'])
            return {**link, 'source_url': canonical}, selected, resources
        base = f'/open-apis/bitable/v1/apps/{token}/tables'
        if not table:
            choices = [named_item(item, 'table_id', 'name') for item in list_metadata(delegated, base)]
            if len(choices) != 1:
                raise HTTPException(422, '请提供带指定数据表的飞书链接')
            table = choices[0]['id']
        if not view:
            choices = [named_item(item, 'view_id', 'view_name') for item in list_metadata(delegated, f'{base}/{table}/views')]
            if len(choices) != 1:
                raise HTTPException(422, '请提供带指定视图的飞书链接')
            view = choices[0]['id']
        direct = f"https://{canonical.split('/')[2]}/base/{token}?" + urlencode({'table': table, 'view': view})
        link, _, selected = self.find(direct)
        return {**link, 'source_url': canonical}, selected, resources

    def query_sheet(self, request, form, link, resources):
        if form.fields or form.keyword:
            raise HTTPException(422, '电子表格请指定工作表和页码')
        grant = self.knowledge.grant(request)
        api = self.knowledge.transport(grant.token)
        sheets = sheet_units(api, link)
        available = [named_item(item, 'sheet_id', 'title') for item in sheets]
        matches = [item for item in available if form.worksheet in (item['id'], item['label'])] if form.worksheet else available
        source = {'name': '飞书电子表格', 'href': link['source_url'], 'read_at': now_text()}
        if len(matches) != 1:
            self.knowledge.remember(grant, resources)
            return {'worksheets': available[:20], 'items': [], 'source': source}
        selected = matches[0]
        sheet = next(item for item in sheets if item['sheet_id'] == selected['id'])
        grid = sheet.get('grid_properties', {})
        cols, rows = grid.get('column_count'), grid.get('row_count')
        if type(cols) is not int or type(rows) is not int or cols < 1 or rows < 1:
            raise StorageError('Invalid Feishu worksheet dimensions')
        width = min(cols, 8)
        base = f"/open-apis/sheets/v2/spreadsheets/{link['source_token']}/values/"

        def values(first, last):
            span = f"{selected['id']}!A{first}:{letters(width)}{last}"
            result = api.request('GET', base + quote(span, safe='!:')).get('valueRange', {}).get('values') or []
            if not isinstance(result, list) or any(not isinstance(line, list) for line in result):
                raise StorageError('Invalid Feishu worksheet cells')
            return result

        headings = (values(1, 1) or [[]])[0]
        columns = {index: f'{letters(index + 1)} · {public_cell(name)}' for index, name in enumerate(headings[:width])
                   if isinstance(name, str) and name.strip() and not FIELD_PRIVATE.search(name) and not SENSITIVE_TEXT.search(name)}
        if not columns:
            raise HTTPException(422, '电子表格首行需要可展示的列名')
        first = (form.page - 1) * 20 + 2
        cells = values(first, min(first + 19, rows)) if first <= rows else []
        items = [{'row': number, 'fields': {name: public_cell(line[index]) if index < len(line) else None
                  for index, name in columns.items()}} for number, line in enumerate(cells, first)]
        self.knowledge.remember(grant, resources)
        return {'worksheet': selected['label'], 'items': items, 'columns': list(columns.values()), 'page': form.page,
                'next_page': form.page + 1 if len(cells) == 20 and first + 19 < rows else None, 'source': source}

    def query(self, request, form):
        link, view, resources = self.query_target(request, form.target.strip())
        if link['source_type'] == 'sheet':
            return self.query_sheet(request, form, link, resources)
        if form.worksheet:
            raise HTTPException(422, '多维表格请使用带数据表和视图的链接')
        api = self.user(request, link['source_token'], remember=True)
        recruitment = bool(self.recruitment_link and link.get('id') == self.recruitment_link)
        requested = form.fields or ([RECRUITMENT_NAME, RECRUITMENT_POSITION] if recruitment else [])
        keyword = form.keyword.strip()
        if recruitment and keyword and RECRUITMENT_NAME not in requested:
            raise HTTPException(422, '按候选人姓名查询时请包含候选人姓名字段')
        chosen, names, _ = self.material(link, view, api, requested)
        columns = [names[field] for field in chosen.values()]
        rows = record_pages(api, table_path(link), {'view_id': view, 'field_names': columns})
        items = []
        for row in rows:
            cells = {names[field]: public_cell(row['fields'].get(names[field])) for field in chosen.values()}
            matches = not keyword or (cells.get(RECRUITMENT_NAME) == keyword if recruitment
                       else keyword.casefold() in ' '.join(str(value) for value in cells.values() if value is not None).casefold())
            if matches:
                items.append({'record': row['record_id'], 'fields': cells})
        start = (form.page - 1) * 20
        visible = items[start:start + 20]
        grant = self.knowledge.grant(request)
        self.knowledge.remember(grant, resources)
        with grant.lock:
            grant.history_rows.update((table_path(link), item['record'], tuple(sorted(name for name, value in item['fields'].items() if value is not None)))
                                      for item in visible)
        return {'items': visible, 'total': len(items), 'columns': columns, 'page': form.page,
                'next_page': form.page + 1 if start + 20 < len(items) else None,
                'source': {'name': link['source_title'], 'href': source_href(link, view), 'read_at': now_text()}}

    def inspect(self, request, command, link, target, view, current, *, api=None):
        """Use the user's visible view and verify the complete row before destructive edits."""
        if command.op not in target.operations:
            raise HTTPException(403, '此目标未开放该变更操作')
        if api is None:
            api = self.user(request, link['source_token'], edit=True)
        recruitment_delete = bool(self.recruitment_link and command.op == 'delete')
        requested = list(command.fields)
        if command.op == 'delete':
            requested = [RECRUITMENT_NAME, RECRUITMENT_POSITION] if recruitment_delete else target.write_fields
        verify_name = self.recruitment_link and command.op in ('edit', 'delete')
        if verify_name and not command.candidate:
            raise HTTPException(422, '修改或删除招聘记录时请给出候选人的原姓名')
        requested_fields = list(dict.fromkeys([*requested, RECRUITMENT_NAME] if verify_name else requested))
        chosen, names, meta = self.material(link, view, api, requested_fields)
        proposed = {chosen[name]: value for name, value in command.fields.items()}
        if not set(proposed) <= set(target.write_fields):
            raise HTTPException(403, '其中有字段不在会话可写范围')
        if self.recruitment_link and command.op == 'add':
            supplied = {names[key] for key, value in proposed.items() if isinstance(value, str) and value.strip()}
            if not {RECRUITMENT_NAME, RECRUITMENT_POSITION} <= supplied:
                raise HTTPException(422, '新增候选人需填写候选人姓名和应聘岗位')
        if command.op == 'delete' and not recruitment_delete and (not current.get('allow_delete') or set(names) != {item['field_id'] for item in meta}):
            raise HTTPException(403, '整行删除要求能在卡片核对全部字段')
        row = None
        if command.record:
            if command.record not in current.get('views', {}).get(view, {}).get('keys', []):
                raise HTTPException(409, '记录已移出审核视图，请重新预览')
            rows = record_pages(api, table_path(link), {'view_id': view, 'field_names': list(names.values())})
            visible = [value for value in rows if value['record_id'] == command.record]
            if len(visible) != 1:
                raise HTTPException(403, '当前飞书账号无权读取目标记录或记录已变化')
            row = {field: visible[0]['fields'].get(name, ABSENT) for field, name in names.items()}
            if verify_name and simple_value(row[chosen[RECRUITMENT_NAME]]) != command.candidate:
                raise HTTPException(409, '候选人姓名与目标记录不符，请重新查询招聘记录')
            if any(packed(row[field]) != packed(current['rows'][command.record].get(field, ABSENT)) for field in names):
                raise HTTPException(409, '飞书值或权限已变化，请重新核对')
        if any(isinstance(value, str) and SENSITIVE_TEXT.search(value) for value in proposed.values()):
            raise HTTPException(422, '请在关联工作台表单处理受限值')
        field, value = next(iter(proposed.items())) if command.op == 'edit' else ('', None)
        validate_change(current, command.op, command.record or '', field, value, fields=proposed if command.op == 'add' else None)
        if command.op == 'edit' and packed(simple_value(row[field])) == packed(value):
            raise HTTPException(422, '该字段已经是这个值')
        checks = [{'label': names[key], 'before': public_cell(row[key]) if row is not None else None,
                   'after': public_cell(proposed[key]) if key in proposed else public_cell(row[key]) if verify_name and not recruitment_delete else None}
                  for key in names]
        if row is not None and any(public_cell(row[key]) == '[受限内容]' or (
            row[key] != ABSENT and row[key] is not None and public_cell(row[key]) is None) for key in names):
            raise HTTPException(403, '变更包含不可安全预览的原值，请使用原表处理')
        if row is not None and any(isinstance(old_value, str) and len(old_value) > 240 for old_value in map(simple_value, row.values())):
            raise HTTPException(422, '原值过长，无法完整展示审核范围，请在飞书原表处理')
        deletion = read_base_delete(api, link, current, command.record)[0] if command.op == 'delete' else None
        hidden_fields = len(meta) - len(names) if recruitment_delete else None
        args = dict(field=field, value=value, fields=proposed if command.op == 'add' else None)
        return api, args, checks, digest([row, deletion]), deletion, hidden_fields

    def preview(self, request, command, actor, *, refresh_baseline=True):
        """Build a review from the user's current view; only new proposals synchronize the mirror."""
        link, target, view = self.find(command.target, write=True)
        api = None
        if self.recruitment_link:
            if command.op not in target.operations:
                raise HTTPException(403, '此目标未开放该变更操作')
            api = self.user(request, link['source_token'], edit=True)
            if refresh_baseline:
                self.operations.pull(actor, link['id'], target.unit, force=True, target=target, send_notice=False)
        with self.store.connection() as db:
            version, approved = baseline(db, link['id'], target.unit, scope(link))
        if not approved:
            raise HTTPException(409, '请先同步关联表并建立工作台基线')
        _, args, checks, fingerprint, deletion, hidden_fields = self.inspect(request, command, link, target, view, approved, api=api)
        deletion_card = {}
        if hidden_fields is not None:
            if refresh_baseline:
                self.operations.check_full_delete(link, approved, command.record, deletion)
            deletion_card = {'delete_fingerprint': deletion, 'hidden_fields': hidden_fields}
        return {'target': link['id'], 'unit': target.unit, 'view': view, 'revision': link['revision'], 'version': version,
                'command': command.model_dump(exclude={'candidate'} if command.candidate is None else None),
                'name': link['source_title'], 'href': source_href(link, view),
                'args': args, 'checks': checks, 'fingerprint': fingerprint, 'token': link['source_token'], **deletion_card}

    def execute(self, request, actor, identifier, draft, claim):
        command = Change.model_validate(draft['command'])
        target = self.targets[draft['target']]

        def recheck(link, fresh):
            target.check(link)
            api, args, _, fingerprint, _, _ = self.inspect(request, command, link, target, draft['view'], fresh)
            if fingerprint != draft['fingerprint'] or args != draft['args']:
                raise HTTPException(409, '飞书预览内容已变化，请重新发起审核')
            return api

        form = Commit(request_id=UUID(hex=identifier), unit=draft['unit'], op=command.op, key=command.record or '', **draft['args'])
        return self.operations.execute(actor, draft['target'], form, expected=(draft['revision'], draft['version']),
                                       recheck=recheck, claim=claim, require_notice=not self.recruitment_link,
                                       reviewed_delete=draft.get('delete_fingerprint'))

    def outcome(self, db, identifier):
        return db.execute('SELECT *,hr_decrypt(payload) AS data FROM cloud_reviews WHERE id=?', (str(UUID(hex=identifier)),)).fetchone()

    def retry_notice(self, actor, identifier, draft):
        self.operations.retry_notice(actor, draft['target'], str(UUID(hex=identifier)), self.targets[draft['target']])

    def run(self, stopped):
        """Pull configured sources independently of open browser pages."""
        if not self.poll_targets:
            return
        actor = Actor('hr-cloud-sync', '飞书后台同步')
        while not stopped.is_set():
            for target in self.poll_targets:
                if stopped.is_set():
                    return
                try:
                    self.operations.pull(actor, target.link, target.unit, force=True, target=target)
                except (HTTPException, StorageError, OSError) as error:
                    LOG.warning('Cloud sync skipped for %s (%s)', target.link, type(error).__name__)
            stopped.wait(self.poll_seconds)
