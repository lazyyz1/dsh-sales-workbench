"""Read and search the Feishu departments configured for full HR access."""

import json
import os
import re
from typing import TypedDict

from bitable import SdkTransport
from storage import StorageError


OPEN_ID_PATTERN = r'^ou_[A-Za-z0-9_-]{1,117}$'
DEPARTMENT_ID = re.compile(r'od[-_][A-Za-z0-9_-]{1,117}')
MEMBERS_PATH = '/open-apis/contact/v3/users/find_by_department'
CONFIG = 'HR_FEISHU_ACCESS_DEPARTMENTS'


class AccessCandidate(TypedDict):
    open_id: str
    name: str
    departments: list[str]


class AccessDirectory:
    """Read current direct department members within the Feishu application's scopes."""

    def __init__(self, transport, departments: dict[str, str]):
        self.transport = transport
        self.departments = departments

    @classmethod
    def from_env(cls, app_id: str, app_secret: str) -> "AccessDirectory | None":
        """Bind an optional department scope to the app used for login."""
        raw = os.environ.get(CONFIG, '').strip()
        if not raw:
            return None
        error = f'{CONFIG} 必须是部门 Open ID 到部门名称的 JSON 对象'
        try:
            departments = json.loads(raw)
        except ValueError:
            raise ValueError(error) from None
        if not isinstance(departments, dict) or not departments or any(
            not DEPARTMENT_ID.fullmatch(identifier) or not isinstance(name, str) or not name.strip() or len(name.strip()) > 100
            for identifier, name in departments.items()
        ):
            raise ValueError(error)
        return cls(SdkTransport(app_id, app_secret), {identifier: name.strip() for identifier, name in departments.items()})

    def _members(self, department: str):
        query = {'department_id': department, 'department_id_type': 'open_department_id', 'user_id_type': 'open_id', 'page_size': 50}
        cursors: set[str] = set()
        while True:
            page = self.transport.request('GET', MEMBERS_PATH, query=query)
            items = page.get('items')
            more = page.get('has_more')
            if not isinstance(items, list) or not all(isinstance(item, dict) for item in items) or not isinstance(more, bool):
                raise StorageError('Invalid Feishu department member page')
            yield from items
            if not more:
                return
            cursor = page.get('page_token')
            if not isinstance(cursor, str) or not cursor or cursor in cursors:
                raise StorageError('Invalid Feishu department member cursor')
            cursors.add(cursor)
            query = {**query, 'page_token': cursor}

    @staticmethod
    def _active(member: dict) -> bool:
        status = member.get('status')
        if status is None:
            return True
        if not isinstance(status, dict):
            raise StorageError('Invalid Feishu member status')
        return not (status.get('is_resigned') is True or status.get('is_frozen') is True or status.get('is_activated') is False)

    def active_open_ids(self) -> frozenset[str]:
        """Return a complete set of eligible members from every configured department."""
        members: set[str] = set()
        for department in self.departments:
            for member in self._members(department):
                open_id = member.get('open_id')
                if not isinstance(open_id, str) or not re.fullmatch(OPEN_ID_PATTERN, open_id):
                    raise StorageError('Missing Feishu department member Open ID')
                if self._active(member):
                    members.add(open_id)
        return frozenset(members)

    def search(self, query: str) -> list[AccessCandidate]:
        """Find by name across the configured departments, merging multiple memberships."""
        needle = query.casefold()
        matches: dict[str, AccessCandidate] = {}
        for department, label in self.departments.items():
            for member in self._members(department):
                name, identifier = member.get('name'), member.get('open_id')
                if not isinstance(name, str) or not isinstance(identifier, str) or not re.fullmatch(OPEN_ID_PATTERN, identifier):
                    continue
                name = name.strip()
                if not name or len(name) > 100 or needle not in name.casefold():
                    continue
                if not self._active(member):
                    continue
                match = matches.setdefault(identifier, {'open_id': identifier, 'name': name, 'departments': []})
                if label not in match['departments']:
                    match['departments'].append(label)
        return sorted(matches.values(), key=lambda entry: (entry['name'].casefold(), entry['departments'], entry['open_id']))
