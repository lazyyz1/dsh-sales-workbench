"""Exercise Feishu offboarding sync with a synthetic directory and temporary SQLite."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet

from directory import FeishuDirectory
from directory_fixture import FixtureDirectoryTransport
from local_store import Actor, LocalStore, StaleRecord
from roster_field_reviews import observe_conflicts
from roster_sync import RosterService
from workbench import LocalWorkbench


class OffboardingSyncTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        key = folder / 'test.key'
        key.write_bytes(Fernet.generate_key())
        self.actor = Actor('test-reviewer', '模拟审核人', review_employee_imports=True)
        self.transport = FixtureDirectoryTransport()
        for index, item in enumerate(self.transport.items):
            item['user_id'] = f'ou_sync_{index}'
        with patch.dict(os.environ, {'HR_WORKBENCH_KEY_FILE': str(key), 'HR_EHR_PILOT_EMPLOYEES': '{}'}):
            self.store = LocalStore(folder / 'workbench.sqlite3')
            self.service = RosterService(
                LocalWorkbench(self.store, 1024), 'fixture',
                directory_factory=lambda settings: FeishuDirectory(self.transport, 'fixture'),
            )
        self.fields = self.transport.items[0]['system_fields']
        self.sync()

    def employee(self):
        return next(person for person in self.store.employees() if person.number == 'TEST-001')

    def sync(self):
        preview = self.service.prepare(self.actor)
        return self.service.confirm(preview['id'], self.actor)

    def test_confirm_updates_departure_status_and_last_day_together(self):
        before = self.employee()
        self.fields.update(status=5, last_day='2026-11-27')

        preview = self.service.prepare(self.actor)
        self.assertEqual(self.employee(), before)
        self.service.confirm(preview['id'], self.actor)
        after = self.employee()
        self.assertEqual((after.id, after.status, after.last_day), (before.id, '离职', '2026-11-27'))
        self.assertEqual(self.service.prepare(self.actor)['counts']['update'], 0)

    def test_date_without_departure_status_keeps_the_existing_employee(self):
        before = self.employee()
        for status in (None, 0, 2):
            with self.subTest(status=status):
                self.fields.update(status=status, last_day='2026-11-27')
                result = self.sync()
                self.assertEqual(result['warnings']['last_day_without_offboarding_status'], 1)
                self.assertEqual(self.employee(), before)

    def test_departure_date_is_retained_until_feishu_explicitly_clears_it(self):
        self.fields.update(status=4, last_day='2026-11-27')
        self.sync()
        self.assertEqual(self.employee().status, '待离职')

        self.fields.update(status=5, last_day=None)
        self.assertEqual(self.sync()['warnings']['offboarding_last_day_unavailable'], 1)
        employee = self.employee()
        self.assertEqual((employee.status, employee.last_day), ('离职', '2026-11-27'))

        self.fields.update(status=2, last_day=None)
        self.assertEqual(self.sync()['warnings']['offboarding_last_day_unavailable'], 1)
        self.assertEqual(self.employee(), employee)

        self.fields['last_day'] = ''
        self.sync()
        employee = self.employee()
        self.assertEqual((employee.status, employee.last_day), ('在职', ''))

    def test_legacy_preview_and_review_cannot_apply_offboarding_independently(self):
        employee = self.employee()
        preview = self.service.prepare(self.actor)
        self.fields.update(status=5, last_day='2026-11-27')
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE roster_runs SET payload=hr_encrypt(
                          json_remove(hr_decrypt(payload), '$.employment_fields_checked')) WHERE id=?""", (preview['id'],))
            observe_conflicts(db, self.service.source_key, 'ou_sync_0', employee.id,
                              {'status': {'local': '在职', 'feishu': '离职'}})
            review = db.execute("SELECT id FROM roster_field_reviews WHERE field='status'").fetchone()[0]
        with self.assertRaises(StaleRecord):
            self.service.confirm(preview['id'], self.actor)
        with self.assertRaises(StaleRecord):
            self.service.decide_field(review, 'feishu', self.actor)
        self.assertEqual(self.employee(), employee)
        self.sync()
        self.assertEqual(self.employee().status, '离职')
