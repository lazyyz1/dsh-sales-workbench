"""Synthetic, paginated Feishu department members for access acceptance."""

from pathlib import Path

from access_directory import AccessDirectory, MEMBERS_PATH


DIRECTORY_CANDIDATE = 'ou_fixture_access_candidate'
HR_PEER = 'ou_fixture_hr_peer'
DEPARTMENTS = {'od-fixture-hr': '人事部', 'od-fixture-recruiting': '招聘组'}


class FixtureMembers:
    def __init__(self, departed: Path | None = None):
        self.departed = departed

    def request(self, method, path, *, query):
        assert (method, path) == ('GET', MEMBERS_PATH)
        assert query['department_id_type'] == 'open_department_id'
        assert query['user_id_type'] == 'open_id'
        if query['department_id'] == 'od-fixture-hr':
            if query.get('page_token') == 'hr-second-page':
                if self.departed and self.departed.exists():
                    return {'items': [], 'has_more': False}
                return {'items': [{'name': '许敏', 'open_id': DIRECTORY_CANDIDATE, 'mobile': 'fixture-private'}], 'has_more': False}
            assert 'page_token' not in query
            return {
                'items': [
                    {'name': '许敏', 'open_id': 'ou_fixture_resigned', 'status': {'is_resigned': True}},
                    {'name': '周宁', 'open_id': HR_PEER},
                ],
                'has_more': True,
                'page_token': 'hr-second-page',
            }
        assert query['department_id'] == 'od-fixture-recruiting'
        assert 'page_token' not in query
        return {'items': [{'name': '许敏', 'open_id': 'ou_fixture_recruiting_candidate'}], 'has_more': False}


def make_access_directory(departed: Path | None = None):
    """Return an isolated directory backed by two approved sample departments."""
    return AccessDirectory(FixtureMembers(departed), DEPARTMENTS)
