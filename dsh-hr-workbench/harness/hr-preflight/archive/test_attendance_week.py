"""Weekly attendance exceptions: period rules, workdays, listing and the all-or-nothing reviewed multi-row save."""
from contextlib import closing
from datetime import date
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import create_app


ROOT = "/api/workbench/"
TODAY = date(2026, 11, 20)  # A Friday.


class AttendanceWeekTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        destination = Path(scratch.name)
        self.database = destination / "archive.db"
        (destination / "archive.key").write_bytes(Fernet.generate_key())
        self.today = patch("attendance.today", return_value=TODAY)
        for target in (patch.dict("os.environ", {
            "HR_WORKBENCH_DB": str(self.database), "HR_WORKBENCH_KEY_FILE": str(destination / "archive.key"),
            "HR_WORKBENCH_AUTH": "mock", "HR_ARCHIVE_MODE": "local", "HR_EHR_MODE": "fixture",
            "HR_EHR_ATTACHMENTS": "0", "HR_FEISHU_DOCUMENTS": "", "HR_ATTENDANCE_WORKDAYS": "1-5",
        }), self.today):
            target.start()
            self.addCleanup(target.stop)
        self.app = create_app()
        self.client = TestClient(self.app, base_url="http://127.0.0.1")
        self.staff = TestClient(self.app, base_url="http://127.0.0.1")
        self.addCleanup(self.client.close)
        self.addCleanup(self.staff.close)
        for client, account in ((self.client, "hr-maintainer"), (self.staff, "hr-staff")):
            self.assertEqual(client.post(ROOT + "session", json={"account": account}).status_code, 200)
        month = self.client.get(ROOT + "attendance", params={"month": "2026-11"}).json()
        eligible = [item for item in month["items"]
                    if item["hire_date"] and item["hire_date"] <= "2026-11-01" and not item["last_day"]]
        self.employee, self.other = eligible[0], eligible[1]

    def save(self, day, status, revision=0, employee=None, **fields):
        response = self.client.post(ROOT + "attendance/save", json={
            "employee_id": (employee or self.employee)["id"], "work_date": day, "status": status,
            "expected_revision": revision, **fields})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["record"]

    def week(self, **params):
        response = self.client.get(ROOT + "attendance/week", params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def mine(self, rows, employee=None):
        return {row["date"]: row for row in rows if row["employee_id"] == (employee or self.employee)["id"]}

    def rows(self, *rows, expected=200):
        response = self.client.post(ROOT + "attendance/rows", json={"rows": list(rows)})
        self.assertEqual(response.status_code, expected, response.text)
        return response.json()

    def test_default_period_and_workdays(self):
        sheet = self.week()
        self.assertEqual((sheet["start"], sheet["end"], sheet["workdays"]), ("2026-11-16", "2026-11-20", [1, 2, 3, 4, 5]))
        self.assertEqual(sorted(self.mine(sheet["missing"])), [f"2026-11-{day}" for day in range(16, 21)])
        with_weekend = self.week(start="2026-11-14", end="2026-11-20")
        self.assertNotIn("2026-11-14", self.mine(with_weekend["missing"]))
        self.assertNotIn("2026-11-15", self.mine(with_weekend["missing"]))
        with patch.dict("os.environ", {"HR_ATTENDANCE_WORKDAYS": "1-7"}):
            self.assertIn("2026-11-15", self.mine(self.week(start="2026-11-14", end="2026-11-20")["missing"]))
        self.today.stop()
        with patch("attendance.today", return_value=date(2026, 11, 23)):
            monday = self.week()
        self.today.start()
        self.assertEqual((monday["start"], monday["end"]), ("2026-11-16", "2026-11-22"))

    def test_period_is_validated(self):
        for params in ({"start": "2026-11-18", "end": "2026-11-21"}, {"start": "2026-11-01", "end": "2026-11-20"},
                       {"start": "2026-11-19", "end": "2026-11-18"}):
            self.assertEqual(self.client.get(ROOT + "attendance/week", params=params).status_code, 422, params)
        self.assertEqual(self.staff.get(ROOT + "attendance/week").status_code, 403)

    def test_lists_abnormal_and_keeps_notes_private(self):
        self.save("2026-11-17", "present", late=True)
        self.save("2026-11-18", "absent", note="未请假")
        self.save("2026-11-19", "present")
        weekend = self.save("2026-11-14", "absent")
        sheet = self.week(start="2026-11-14", end="2026-11-20")
        abnormal = self.mine(sheet["abnormal"])
        self.assertEqual(sorted(abnormal), ["2026-11-14", "2026-11-17", "2026-11-18"])
        self.assertTrue(abnormal["2026-11-18"]["has_note"])
        self.assertFalse(abnormal["2026-11-17"]["has_note"])
        self.assertNotIn("note", abnormal["2026-11-18"])
        self.assertNotIn("未请假", json.dumps(sheet, ensure_ascii=False))
        self.assertEqual(abnormal["2026-11-14"]["revision"], weekend["revision"])
        self.assertEqual(sorted(self.mine(sheet["missing"])), ["2026-11-16", "2026-11-20"])

    def test_cleared_cell_is_missing_with_its_revision(self):
        saved = self.save("2026-11-18", "present")
        self.assertEqual(self.client.post(ROOT + "attendance/save", json={
            "employee_id": self.employee["id"], "work_date": "2026-11-18", "status": None,
            "expected_revision": saved["revision"]}).status_code, 200)
        self.assertEqual(self.mine(self.week()["missing"])["2026-11-18"]["revision"], saved["revision"] + 1)

    def test_rows_save_many_dates_statuses_and_notes(self):
        absent = self.save("2026-11-18", "absent", note="原备注")
        late = self.save("2026-11-17", "present", late=True)
        result = self.rows(
            {"employee_id": self.employee["id"], "work_date": "2026-11-18", "expected_revision": absent["revision"],
             "status": "personal_leave", "note": "补假条"},
            {"employee_id": self.employee["id"], "work_date": "2026-11-17", "expected_revision": late["revision"],
             "status": "present"},
            {"employee_id": self.other["id"], "work_date": "2026-11-16", "expected_revision": 0,
             "status": "present", "late": True})
        self.assertEqual(result["saved"], 3)
        self.assertEqual(result["changes"], {"缺勤→事假": 1, "出勤（迟到）→出勤": 1, "未登记→出勤（迟到）": 1})
        sheet = self.week()
        self.assertEqual(self.mine(sheet["abnormal"]), {})
        self.assertEqual(self.mine(sheet["abnormal"], self.other)["2026-11-16"]["late"], True)
        note = self.client.get(ROOT + "attendance/record", params={
            "employee_id": self.employee["id"], "work_date": "2026-11-18"}).json()["record"]["note"]
        self.assertEqual(note, "补假条")
        kept = self.client.get(ROOT + "attendance/record", params={
            "employee_id": self.employee["id"], "work_date": "2026-11-17"}).json()["record"]
        self.assertEqual((kept["late"], kept["revision"]), (False, late["revision"] + 1))
        with closing(sqlite3.connect(self.database)) as db:
            actions = [row[0] for row in db.execute("SELECT action FROM audit WHERE action LIKE 'attendance.%' ORDER BY id")]
        self.assertEqual(actions[-4:], ["attendance.save", "attendance.save", "attendance.save", "attendance.rows"])

    def test_one_conflict_writes_nothing_and_returns_latest_values(self):
        stale = self.save("2026-11-18", "absent")
        newer = self.client.post(ROOT + "attendance/save", json={
            "employee_id": self.employee["id"], "work_date": "2026-11-18", "status": "sick_leave",
            "expected_revision": stale["revision"]}).json()["record"]
        body = self.rows(
            {"employee_id": self.other["id"], "work_date": "2026-11-16", "expected_revision": 0, "status": "present"},
            {"employee_id": self.employee["id"], "work_date": "2026-11-18", "expected_revision": stale["revision"],
             "status": "personal_leave"}, expected=409)
        self.assertEqual(len(body["conflicts"]), 1)
        self.assertEqual(body["conflicts"][0]["current"]["status"], "sick_leave")
        self.assertEqual(body["conflicts"][0]["current"]["revision"], newer["revision"])
        self.assertIn("2026-11-16", self.mine(self.week()["missing"], self.other))

    def test_rows_are_validated(self):
        present = self.save("2026-11-18", "present")
        unchanged = {"employee_id": self.employee["id"], "work_date": "2026-11-18",
                     "expected_revision": present["revision"], "status": "present"}
        self.assertIn("没有变化", self.rows(unchanged, expected=422)["detail"])
        self.rows({**unchanged, "status": "rest", "late": True}, expected=422)
        self.rows({**unchanged, "status": "rest"}, {**unchanged, "status": "absent"}, expected=422)
        self.rows({**unchanged, "work_date": "2026-11-21", "expected_revision": 0}, expected=422)
        self.assertEqual(self.staff.post(ROOT + "attendance/rows", json={"rows": [{**unchanged, "status": "rest"}]}).status_code, 403)


if __name__ == "__main__":
    unittest.main()
