"""Exercise employee updates against the preceding on-disk database generation."""

from contextlib import closing
from dataclasses import asdict, replace
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from local_store import SCHEMA_VERSION, AccessDenied, Actor, FileDraft, LocalStore, MissingRecord, StaleRecord, Template
from storage import RosterEntry, RosterSync


class LocalEmployeeTests(unittest.TestCase):
    def test_v22_template_publication_survives_maintenance_migration(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'workbench.sqlite3'
            with patch('local_store.SCHEMA_VERSION', 22):
                legacy = LocalStore(path)
            actor = Actor('reviewer', '隔离审核人')
            with legacy.connection(write=True) as db:
                legacy.add_template(db, Template('fixture', '隔离模板', '入职', '', 'docx', 'now', actor.name, 1), b'fixture', actor)
                db.execute("""INSERT INTO hr_ai_reviews VALUES ('legacy-review','legacy-session',1,'actor','审核人',
                           'login','revision',1,'applied',0,hr_encrypt('{}'),hr_encrypt('{}'),'contract_template')""")
                db.execute("INSERT INTO hr_ai_template_publications VALUES ('legacy-review','fixture',1,'upload',NULL,NULL,'source','result')")
            with LocalStore(path).connection() as db:
                self.assertEqual(db.execute('SELECT kind FROM hr_ai_reviews').fetchone()[0], 'contract_template')
                self.assertEqual(db.execute('SELECT template_id, template_version FROM hr_ai_template_publications').fetchone()[:], ('fixture', 1))
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_restore_keeps_original_and_refuses_an_active_duplicate(self):
        with TemporaryDirectory() as folder:
            store = LocalStore(Path(folder) / 'workbench.sqlite3')
            actor = Actor('reviewer', '隔离审核人')
            employee = store.add_employee(RosterEntry('隔离员工', 'AI-320', '隔离部'), actor)
            draft = FileDraft('隔离文件.pdf', '入职材料', 'application/pdf', b'%PDF-synthetic', employee.id)
            original, _ = store.add_file(draft, actor)
            store.void_file(original.id, original.revision, actor, '隔离作废')
            copy, _ = store.add_file(draft, actor)
            with self.assertRaisesRegex(StaleRecord, '同一份有效原件'):
                store.restore_file(original.id, original.revision + 1, actor)
            self.assertEqual([item.id for item in store.library_documents(archived=True)], [original.id])
            store.void_file(copy.id, copy.revision, actor, '撤回重复归档')
            store.restore_file(original.id, original.revision + 1, actor)
            record, original_bytes = store.file(employee.id, original.id, actor=actor)
            self.assertEqual((record.id, record.revision, original_bytes), (original.id, original.revision + 2, draft.contents))

    def test_delete_removes_only_the_voided_revision_and_keeps_the_onboarding_history(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "workbench.sqlite3"
            reviewer = Actor("reviewer", "隔离审核人", review_employee_imports=True, view_sensitive=True, identity_id="test")
            with patch("local_store.SCHEMA_VERSION", 29):
                legacy = LocalStore(path)
            employee = legacy.add_employee(RosterEntry("隔离员工", "AI-321", "隔离部"), reviewer)
            draft = FileDraft("隔离合同.pdf", "合同与协议", "application/pdf", b"%PDF-voided-test", employee.id)
            item, _ = legacy.add_file(draft, reviewer)
            with legacy.connection(write=True) as db:
                db.execute("""INSERT INTO hr_ai_reviews VALUES ('legacy-review','legacy-session',1,'reviewer','审核人',
                           'login','revision',1,'applied',0,hr_encrypt('{}'),hr_encrypt('{}'),'onboarding')""")
                db.execute("INSERT INTO hr_ai_onboarding_contracts VALUES ('legacy-review',?,?,'fixture',1,'pending_signature','now')",
                           (employee.id, item.id))
            store = LocalStore(path)
            with self.assertRaises(MissingRecord):
                store.delete_voided_file(item.id, item.revision, reviewer)
            store.void_file(item.id, item.revision, reviewer, "隔离作废")
            with self.assertRaises(AccessDenied):
                store.delete_voided_file(item.id, item.revision + 1, replace(reviewer, review_employee_imports=False))
            with self.assertRaises(AccessDenied):
                store.delete_voided_file(item.id, item.revision + 1, replace(reviewer, view_sensitive=False))
            with self.assertRaises(StaleRecord):
                store.delete_voided_file(item.id, item.revision, reviewer)
            store.delete_voided_file(item.id, item.revision + 1, reviewer)
            with self.assertRaises(MissingRecord):
                store.restore_file(item.id, item.revision + 1, reviewer)
            with store.connection() as db:
                self.assertIsNone(db.execute("SELECT 1 FROM documents WHERE id=?", (item.id,)).fetchone())
                self.assertEqual(db.execute("SELECT employee_id,document_id FROM hr_ai_onboarding_contracts").fetchone()[:],
                                 (employee.id, None))
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
                self.assertEqual(db.execute("SELECT action FROM audit WHERE entity_id=? ORDER BY rowid", (item.id,)).fetchall()[-1][0],
                                 "file.delete")

    def test_v21_onboarding_receipts_and_contract_links_survive_template_migration(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "workbench.sqlite3"
            with patch("local_store.SCHEMA_VERSION", 21):
                legacy = LocalStore(path)
            actor = Actor('reviewer', '隔离审核人')
            employee = legacy.add_employee(RosterEntry('隔离员工', 'AI-230', '隔离部'), actor)
            file_id = "legacy-file"
            with legacy.connection(write=True) as db:
                db.execute("""INSERT INTO documents(id,employee_id,dedupe_key,title,category,source,mime_type,saved_by,saved_at,contents)
                              VALUES (?,?,?,'隔离记录.pdf','合同与协议','补充归档','application/pdf',?,'now',hr_encrypt(?))""",
                           (file_id, employee.id, "legacy-dedupe", actor.name, b"%PDF-sample"))
                db.execute("""INSERT INTO hr_ai_reviews VALUES ('legacy-review','legacy-session',1,'actor','审核人',
                           'login','revision',1,'applied',0,hr_encrypt('{}'),hr_encrypt('{}'),'onboarding')""")
                db.execute("INSERT INTO hr_ai_onboarding_contracts VALUES ('legacy-review',?,?,'fixture',1,'pending_signature','now')",
                           (employee.id, file_id))
            with LocalStore(path).connection() as db:
                self.assertEqual(db.execute('SELECT kind FROM hr_ai_reviews').fetchone()[0], 'onboarding')
                self.assertEqual(db.execute('SELECT employee_id,document_id FROM hr_ai_onboarding_contracts').fetchone()[:],
                                 (employee.id, file_id))
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_v20_review_payload_and_receipt_survive_the_onboarding_migration(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "workbench.sqlite3"
            with patch("local_store.SCHEMA_VERSION", 20):
                legacy = LocalStore(path)
            payload = json.dumps([{"id": "example-task", "revision": 1}])
            receipt = json.dumps({"count": 1, "executed_by": "隔离审核人"})
            with legacy.connection(write=True) as db:
                db.execute("""INSERT INTO hr_ai_reviews VALUES ('legacy-review','legacy-session',1,'actor','审核人',
                           'login','revision',1,'applied',0,hr_encrypt(?),hr_encrypt(?))""", (payload, receipt))
            with LocalStore(path).connection() as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
                row = db.execute("SELECT kind,status,hr_decrypt(payload),hr_decrypt(receipt) FROM hr_ai_reviews").fetchone()
                self.assertEqual(tuple(row), ("tasks", "applied", payload, receipt))
                self.assertEqual(db.execute("SELECT count(*) FROM hr_ai_onboarding_contracts").fetchone()[0], 0)

    def test_v1_workbench_keeps_references_and_local_edits(self):
        profile = RosterEntry("样例员工", "SEED-01", "行政部", job="行政助理", status="在职")
        data = b"%PDF-synthetic-migration"
        timestamp = "2026-11-16T00:00:00+00:00"
        actor = Actor("hr-staff", "模拟人事 B")
        with TemporaryDirectory() as folder:
            path = Path(folder) / "workbench.sqlite3"
            with closing(sqlite3.connect(path)) as old:
                old.executescript(Path(__file__).with_name("local_schema.sql").read_text(encoding="utf-8"))
                old.execute("INSERT INTO employees VALUES (?, ?, ?)", ("legacy-id", profile.number, json.dumps(asdict(profile))))
                old.execute("""INSERT INTO documents(id, employee_id, dedupe_key, title, category, source, mime_type, saved_by, saved_at, contents)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            ("legacy-file", "legacy-id", "legacy-dedupe", "原有资料.pdf", "在职材料", "补充归档", "application/pdf", actor.name, timestamp, data))
                old.execute("INSERT INTO tasks(id, title, employee_id, owner_id, due_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                            ("legacy-task", "原有待办", "legacy-id", actor.id, timestamp[:10], actor.name, timestamp))
                old.execute("PRAGMA user_version = 1")
                old.commit()

            store = LocalStore(path)
            employee = store.employees()[0]
            self.assertEqual((employee.id, employee.revision), ("legacy-id", 1))
            edited = store.edit_employee(employee.id, employee.revision, fields={"department": "服务部", "job": "服务主管", "status": "离职"},
                                         details={"probation_months": 0, "personal_email": "fixture@example.com"}, actor=actor)
            self.assertEqual((edited.id, edited.revision), (employee.id, 2))
            with self.assertRaises(StaleRecord):
                store.edit_employee(employee.id, employee.revision, fields={"department": "行政部", "job": "前台", "status": "在职"}, details={}, actor=actor)
            with self.assertRaises(StaleRecord):
                store.add_employee(replace(profile, number="seed-01"), actor)

            self.assertEqual(store.sync_roster([profile], actor), RosterSync(0, 0, 1))
            reopened = LocalStore(path)
            self.assertEqual(reopened.employees(), [edited])
            self.assertEqual(reopened.file(edited.id, "legacy-file")[1], data)
            self.assertEqual(reopened.tasks()[0].employee_id, edited.id)
            events = reopened.audit()
            self.assertEqual([event["action"] for event in events], ["roster.sync", "employee.edit"])
            self.assertEqual(events[1]["details"]["department"], {"before": "行政部", "after": "服务部"})
            self.assertEqual(events[1]["details"]["details"], "已更新")
            self.assertNotIn("fixture@example.com", str(events))
            self.assertEqual(edited.details["probation_months"], 0)
            with closing(sqlite3.connect(path)) as upgraded:
                self.assertEqual(upgraded.execute("PRAGMA foreign_key_check").fetchall(), [])
                self.assertEqual(upgraded.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
                self.assertIsNone(reopened.tasks()[0].due_time)
