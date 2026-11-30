"""Attendance registration, conflicts, batch entry, statistics, permissions and export against an isolated workbench."""
from contextlib import closing
from datetime import date
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import create_app
from attendance import AttendanceLookup, lookup_attendance
from local_store import SCHEMA_VERSION


ROOT = "/api/workbench/"
TODAY = date(2026, 11, 20)


class AttendanceTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        destination = Path(scratch.name)
        self.database = destination / "archive.db"
        (destination / "archive.key").write_bytes(Fernet.generate_key())
        for target in (patch.dict("os.environ", {
            "HR_WORKBENCH_DB": str(self.database), "HR_WORKBENCH_KEY_FILE": str(destination / "archive.key"),
            "HR_WORKBENCH_AUTH": "mock", "HR_ARCHIVE_MODE": "local", "HR_EHR_MODE": "fixture",
            "HR_EHR_ATTACHMENTS": "0", "HR_FEISHU_DOCUMENTS": "", "HR_ATTENDANCE_WORKDAYS": "1-5",
        }), patch("attendance.today", return_value=TODAY)):
            target.start()
            self.addCleanup(target.stop)
        self.app = create_app()
        self.client = TestClient(self.app, base_url="http://127.0.0.1")
        self.staff = TestClient(self.app, base_url="http://127.0.0.1")
        self.addCleanup(self.client.close)
        self.addCleanup(self.staff.close)
        for client, account in ((self.client, "hr-maintainer"), (self.staff, "hr-staff")):
            self.assertEqual(client.post(ROOT + "session", json={"account": account}).status_code, 200)
        self.month = self.client.get(ROOT + "attendance", params={"month": "2026-11"}).json()
        eligible = [item for item in self.month["items"]
                    if item["hire_date"] and item["hire_date"] <= "2026-11-01" and not item["last_day"]]
        self.employee, *self.others = eligible

    def save(self, day="2026-11-18", status="present", revision=0, **fields):
        return self.client.post(ROOT + "attendance/save", json={
            "employee_id": self.employee["id"], "work_date": day, "status": status, "expected_revision": revision, **fields})

    def cell(self, day):
        month = self.client.get(ROOT + "attendance", params={"month": day[:7], "q": self.employee["number"]}).json()
        return month["items"][0]["cells"].get(day)

    def test_schema_and_permissions(self):
        self.assertGreaterEqual(SCHEMA_VERSION, 16)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
        self.assertEqual(self.staff.get(ROOT + "attendance", params={"month": "2026-11"}).status_code, 403)
        self.assertEqual(self.staff.post(ROOT + "attendance/save", json={
            "employee_id": self.employee["id"], "work_date": "2026-11-18", "status": "present", "expected_revision": 0}).status_code, 403)
        self.assertTrue(self.month["can_manage"])
        self.assertEqual(self.month["today"], "2026-11-20")
        self.assertEqual(self.month["days"], 30)

    def test_save_conflict_clear_and_reregister(self):
        saved = self.save(late=True, early_leave=True, note="已收到说明").json()["record"]
        self.assertEqual((saved["status"], saved["late"], saved["early_leave"], saved["revision"]), ("present", True, True, 1))
        self.assertEqual(self.save(status="absent", revision=0).status_code, 409)
        record = self.client.get(ROOT + "attendance/record",
                                 params={"employee_id": self.employee["id"], "work_date": "2026-11-18"}).json()["record"]
        self.assertEqual(record["note"], "已收到说明")
        leave = self.save(status="sick_leave", revision=1, late=True).json()["record"]
        self.assertEqual((leave["late"], leave["revision"]), (False, 2))
        cleared = self.save(status=None, revision=2).json()["record"]
        self.assertEqual((cleared["status"], cleared["revision"]), (None, 3))
        self.assertEqual(self.save(status=None, revision=3).status_code, 422)
        self.assertEqual(self.save(revision=0).status_code, 409)
        self.assertEqual(self.save(revision=3).json()["record"]["revision"], 4)
        audit = self.client.get(ROOT + "audit", params={"q": self.employee["name"]}).json()
        actions = [item["action"] for item in audit["items"]]
        self.assertIn("attendance.clear", actions)
        self.assertNotIn("已收到说明", str(audit))

    def test_dates_are_validated(self):
        self.assertEqual(self.save(day="2026-11-21").status_code, 422)
        self.assertEqual(self.save(day="2026-11-31").status_code, 422)
        self.assertEqual(self.save(status="holiday").status_code, 422)
        self.assertEqual(self.save(note="x" * 241).status_code, 422)

    def test_batch_skips_existing_and_rejects_whole_batch_on_conflict(self):
        ids = [self.employee["id"], self.others[0]["id"]]
        self.save(day="2026-11-19", status="rest")
        targets = [{"employee_id": identifier, "expected_revision": 1 if identifier == ids[0] else 0} for identifier in ids]
        batch = {"work_date": "2026-11-19", "status": "present", "targets": targets}
        result = self.client.post(ROOT + "attendance/batch", json=batch).json()
        self.assertEqual((result["saved"], result["skipped"]), (1, 1))
        self.assertEqual(self.cell("2026-11-19")["status"], "rest")
        stale = self.client.post(ROOT + "attendance/batch", json={**batch, "overwrite": True})
        self.assertEqual(stale.status_code, 409)
        fresh = [{"employee_id": identifier, "expected_revision": 1} for identifier in ids]
        result = self.client.post(ROOT + "attendance/batch", json={**batch, "overwrite": True, "targets": fresh}).json()
        self.assertEqual((result["saved"], result["overwritten"]), (2, 2))
        self.assertEqual(self.cell("2026-11-19")["status"], "present")
        self.assertEqual(self.client.post(ROOT + "attendance/batch", json={**batch, "work_date": "2026-11-21"}).status_code, 422)

    def test_statistics_filters_and_export(self):
        self.save(day="2026-11-02", status="present", late=True)
        self.save(day="2026-11-03", status="absent")
        self.save(day="2026-11-04", status="personal_leave")
        mine = self.client.get(ROOT + "attendance", params={"month": "2026-11", "q": self.employee["number"]}).json()
        counts = mine["items"][0]["stats"]
        self.assertEqual((counts["present"], counts["abnormal"], counts["leave"], counts["registered"]), (1, 2, 1, 3))
        self.assertEqual(counts["missing"], 15 - 3)
        self.assertEqual(mine["summary"]["abnormal"], 2)
        abnormal = self.client.get(ROOT + "attendance", params={"month": "2026-11", "scope": "abnormal"}).json()
        self.assertEqual([item["id"] for item in abnormal["items"]], [self.employee["id"]])
        future = self.client.get(ROOT + "attendance", params={"month": "2026-12", "scope": "missing"}).json()
        self.assertEqual(future["total"], 0)
        exported = self.client.get(ROOT + "attendance/export", params={"month": "2026-11", "q": self.employee["number"]})
        self.assertEqual(exported.status_code, 200)
        with ZipFile(BytesIO(exported.content)) as workbook:
            grid = workbook.read("xl/worksheets/sheet1.xml").decode()
            totals = workbook.read("xl/worksheets/sheet2.xml").decode()
        self.assertIn(self.employee["number"], grid)
        self.assertIn("迟", grid)
        self.assertIn("统计口径", totals)
        self.assertEqual(self.staff.get(ROOT + "attendance/export", params={"month": "2026-11"}).status_code, 403)

    def test_alternating_calendar_and_date_overrides_drive_attendance(self):
        url = ROOT + "attendance/calendar"
        initial = self.client.get(url).json()
        self.assertEqual(initial["mode"], "double_weekend")
        self.assertEqual(self.staff.get(url).status_code, 403)
        self.assertEqual(self.staff.post(url + "/override", json={"revision": 0, "day": "2026-11-22", "working": True}).status_code, 403)
        pattern = {"revision": initial["revision"], "mode": "alternating_saturday", "working_saturday": "2026-11-21"}
        self.assertEqual(self.client.post(url, json={**pattern, "working_saturday": "2026-11-22"}).status_code, 422)
        changed = self.client.post(url, json=pattern)
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual([day["working"] for day in changed.json()["saturdays"]], [True, False, True, False])
        revision = changed.json()["revision"]

        def adjust(day, working):
            nonlocal revision
            response = self.client.post(url + "/override", json={"revision": revision, "day": day, "working": working})
            self.assertEqual(response.status_code, 200, response.text)
            revision = response.json()["revision"]
            return response.json()

        self.assertEqual(self.client.post(url, json=pattern).status_code, 409)
        adjust("2026-11-21", False)
        adjust("2026-11-22", True)
        with patch("attendance.today", return_value=date(2026, 11, 29)):
            month = self.client.get(ROOT + "attendance", params={"month": "2026-11", "q": self.employee["number"]}).json()
            self.assertNotIn("2026-11-21", month["work_dates"])
            self.assertIn("2026-11-22", month["work_dates"])
            week = self.client.get(ROOT + "attendance/week", params={"start": "2026-11-21", "end": "2026-11-22"}).json()
            self.assertEqual([row["date"] for row in week["missing"] if row["employee_id"] == self.employee["id"]], ["2026-11-22"])
            with self.app.state.morning_report.store.connection() as db:
                lookup = lookup_attendance(db, AttendanceLookup(employee=self.employee["number"], scope="missing",
                    start_date="2026-11-21", end_date="2026-11-22"))
            self.assertEqual([row["date"] for row in lookup["records"]], ["2026-11-22"])
            self.assertEqual(self.save(day="2026-11-21", status="absent").status_code, 200)
            recorded = self.client.get(ROOT + "attendance/week", params={"start": "2026-11-21", "end": "2026-11-21"}).json()
            self.assertIn(self.employee["id"], {row["employee_id"] for row in recorded["abnormal"]})
            workbook = self.client.get(ROOT + "attendance/export", params={"month": "2026-11", "q": self.employee["number"]})
            with ZipFile(BytesIO(workbook.content)) as exported:
                grid = exported.read("xl/worksheets/sheet1.xml").decode()
            self.assertIn("21日 周六（休息日）", grid)
            self.assertIn("22日 周日</t>", grid)
            double = self.client.post(url, json={"revision": revision, "mode": "double_weekend"}).json()
            revision = double["revision"]
            self.assertEqual(len(double["overrides"]), 2)
            adjust("2026-11-21", None)
            restored = self.client.get(ROOT + "attendance", params={"month": "2026-11"}).json()
            self.assertIn("2026-11-21", restored["work_dates"])
            december = self.client.get(ROOT + "attendance", params={"month": "2026-12"}).json()
            self.assertNotIn("2026-12-05", december["work_dates"])


if __name__ == "__main__":
    unittest.main()
