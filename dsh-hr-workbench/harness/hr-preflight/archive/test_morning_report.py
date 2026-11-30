"""The daily HR morning report: configuration, what it counts, what the group sees, and once-only scheduled delivery."""
from contextlib import closing
from dataclasses import replace
from datetime import date, datetime, timedelta
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from unittest.mock import patch
from uuid import uuid4

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import create_app
from morning_report import material_gaps, previous_workday, summary, sync_problems
from workbench import ACTORS, LOCAL_TIME

ROOT = "/api/workbench/"
WEBHOOK = "https://open.feishu.cn/open-apis/bot/v2/hook/abcDEF123"
MONDAY = datetime(2026, 11, 23, 9, 5, tzinfo=LOCAL_TIME)
ADMIN = replace(ACTORS[0], manage_access=True)


class MorningReportTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        folder = Path(scratch.name)
        self.database = folder / "archive.db"
        self.config_file = folder / "morning-report.json"
        (folder / "archive.key").write_bytes(Fernet.generate_key())
        for target in (patch.dict("os.environ", {
            "HR_WORKBENCH_DB": str(self.database), "HR_WORKBENCH_KEY_FILE": str(folder / "archive.key"),
            "HR_WORKBENCH_AUTH": "mock", "HR_ARCHIVE_MODE": "local", "HR_EHR_MODE": "fixture", "HR_EHR_ATTACHMENTS": "0",
            "HR_FEISHU_DOCUMENTS": "", "HR_ATTENDANCE_WORKDAYS": "1-5", "HR_MORNING_REPORT_CONFIG": str(self.config_file),
        }), patch("attendance.today", return_value=date(2026, 11, 23))):
            target.start()
            self.addCleanup(target.stop)
        self.app = create_app()
        self.client = TestClient(self.app, base_url="http://127.0.0.1")
        self.addCleanup(self.client.close)
        self.assertEqual(self.client.post(ROOT + "session", json={"account": "hr-maintainer"}).status_code, 200)
        self.service = self.app.state.morning_report
        self.sent = []
        self.outcome = "sent"
        self.service.deliver = lambda destination, card: self.sent.append((destination, card)) or self.outcome
        self.configure()

    def configure(self, **changes):
        settings = {"webhook": WEBHOOK, "secret": "fixture-secret", "workbench_url": "https://hr.example.test/",
                    "send_at": "09:00", "latest_at": "11:00", "weekdays": "1-5",
                    "required_materials": {"在职": ["合同与协议", "个人填写资料"]}, **changes}
        self.config_file.write_text(json.dumps(settings, ensure_ascii=False), encoding="utf-8")

    def config(self):
        config, reason = self.service.config()
        self.assertIsNotNone(config, reason)
        return config

    def db(self):
        return closing(sqlite3.connect(self.database))

    def add_task(self, title, due):
        response = self.client.post(ROOT + "tasks", json={"id": str(uuid4()), "title": title, "owner_id": "hr-maintainer",
                                                          "due_date": due})
        self.assertEqual(response.status_code, 201, response.text)

    def card_text(self, card):
        return json.dumps(card, ensure_ascii=False)

    def test_configuration_is_validated_without_leaking_secrets(self):
        self.config_file.unlink()
        self.assertEqual(self.service.config(), (None, "未配置"))
        for changes in ({"webhook": "https://example.com/hook"}, {"workbench_url": "http://hr.example.test/"},
                        {"send_at": "9:00"}, {"latest_at": "08:00"}, {"weekdays": "0-5"}, {"detail": "all"},
                        {"required_materials": {"在职": ["工资条"]}}):
            self.configure(**changes)
            config, reason = self.service.config()
            self.assertIsNone(config, changes)
            self.assertNotIn("abcDEF123", reason)
            self.assertNotIn("fixture-secret", reason)
        self.configure()
        self.assertEqual(self.config().workbench_url, "https://hr.example.test/")

    def test_previous_workday_skips_weekends(self):
        workdays = frozenset(range(1, 6))
        self.assertEqual(previous_workday(date(2026, 11, 23), workdays), date(2026, 11, 20))
        self.assertEqual(previous_workday(date(2026, 11, 25), workdays), date(2026, 11, 24))

    def test_attendance_lookback_observes_makeup_day_without_changing_send_schedule(self):
        response = self.client.post(ROOT + "attendance/calendar/override", json={
            "revision": 0, "day": "2026-11-22", "working": True,
        })
        self.assertEqual(response.status_code, 200, response.text)
        report, _ = self.service.build(MONDAY.date(), self.config())
        self.assertEqual(report["attendance"]["date"], "2026-11-22")
        self.assertIsNone(self.service.tick(MONDAY.replace(day=22)))

    def test_report_counts_tasks_cash_and_attendance(self):
        self.add_task("联系 13812345678 补交材料", "2026-11-20")
        self.add_task("今日核对社保", "2026-11-23")
        self.add_task("下周的事", "2026-11-30")
        response = self.client.post(ROOT + "cash/accounts", json={"name": "晨报低余额账户", "owner_id": "hr-maintainer",
                                                                    "opening": "10.00", "threshold": "500.00"})
        self.assertEqual(response.status_code, 201, response.text)
        report, card = self.service.build(date(2026, 11, 23), self.config())
        titles = [task["title"] for task in report["tasks"]["overdue"]]
        self.assertIn("联系 〔已脱敏〕 补交材料", titles)
        self.assertIn("今日核对社保", [task["title"] for task in report["tasks"]["today"]])
        self.assertNotIn("下周的事", self.card_text(card))
        self.assertIn("晨报低余额账户", report["cash"])
        self.assertEqual(report["attendance"]["date"], "2026-11-20")
        text = self.card_text(card)
        self.assertNotIn("13812345678", text)
        self.assertNotIn("10.00", text)
        self.assertIn("考勤 · 11月20日 周五", text)
        self.assertIn("https://hr.example.test/?panel=hr-workbench&attendance=week", text)
        self.assertEqual(card["card"]["header"]["template"], "orange")
        self.assertEqual(summary(report)["overdue"], len(report["tasks"]["overdue"]))

    def test_counts_detail_and_name_limit(self):
        for index in range(8):
            self.add_task(f"逾期样例{index}", "2026-11-19")
        _, card = self.service.build(date(2026, 11, 23), self.config())
        text = self.card_text(card)
        self.assertEqual(text.count("逾期 · 逾期样例"), 5)
        self.assertIn("等 8 条", text)
        self.assertRegex(text, r"生成于 \d+月\d+日 \d\d:\d\d")
        self.configure(detail="counts")
        _, card = self.service.build(date(2026, 11, 23), self.config())
        self.assertNotIn("逾期样例0", self.card_text(card))
        self.assertIn("已逾期 ", self.card_text(card))

    def test_sync_problems_and_material_gaps(self):
        with self.db() as db:
            employee = db.execute("SELECT id FROM employees WHERE voided_at IS NULL LIMIT 1").fetchone()[0]
            db.execute("""INSERT INTO roster_runs(id, status, kind, actor_id, created_at, config_revision, payload, message)
                          VALUES ('run-1', 'failed', 'scheduled', 'system', '2026-11-23T01:00:00', 1, x'00', '读取中断')""")
            db.execute("""INSERT INTO roster_field_reviews(id, employee_id, source_key, source_user_id, field, values_json, status,
                          observed_at) VALUES ('review-1', ?, 'feishu', 'ou_x', 'status', x'00', 'pending', '2026-11-23')""", (employee,))
            db.commit()
        with self.service.store.connection() as db:
            problems = {item["key"]: item["count"] for item in sync_problems(db, date(2026, 11, 23))}
            gaps = material_gaps(db, {"在职": ("合同与协议",)})
            held = {row[0] for row in db.execute(
                "SELECT employee_id FROM documents WHERE voided_at IS NULL AND category='合同与协议'")}
        self.assertEqual(problems, {"roster_failed": 1, "roster_fields": 1})
        self.assertTrue(gaps["employees"])
        self.assertTrue(all(item["status"] == "在职" and item["missing"] == ["合同与协议"] for item in gaps["employees"]))
        self.assertFalse({item["employee_id"] for item in gaps["employees"]} & held)
        self.assertEqual(gaps["categories"]["合同与协议"], len(gaps["employees"]))

    def test_schedule_sends_once_inside_the_window(self):
        self.assertIsNone(self.service.tick(MONDAY.replace(hour=8, minute=59)))
        self.assertIsNone(self.service.tick(MONDAY.replace(day=22)))  # Sunday
        self.assertEqual(self.service.tick(MONDAY)["status"], "sent")
        self.assertIsNone(self.service.tick(MONDAY.replace(minute=30)))
        self.assertEqual(len(self.sent), 1)
        destination, card = self.sent[0]
        self.assertEqual(destination.webhook, WEBHOOK)
        self.assertIn("人事晨报 · 11月23日 周一", card["card"]["header"]["title"]["content"])
        history = self.service.history()
        self.assertEqual((history[0]["status"], history[0]["trigger"]), ("sent", "schedule"))
        self.assertIn("overdue", history[0]["summary"])

    def test_late_start_is_missed_and_stale_sending_becomes_unknown(self):
        self.assertEqual(self.service.tick(MONDAY.replace(hour=11, minute=1))["status"], "missed")
        self.assertEqual(self.sent, [])
        with self.db() as db:
            db.execute("""INSERT INTO hr_morning_reports(day, status, trigger, created_at)
                          VALUES ('2026-11-24', 'sending', 'schedule', ?)""", (MONDAY.replace(day=24, hour=9, minute=0).isoformat(),))
            db.commit()
        self.service.tick(MONDAY.replace(day=24, hour=9, minute=10))
        self.assertEqual(self.service.history()[0]["status"], "unknown")
        self.assertEqual(self.sent, [])

    def test_delivery_outcomes_are_recorded_without_retry(self):
        self.outcome = "unknown"
        self.assertEqual(self.service.tick(MONDAY)["status"], "unknown")
        self.outcome = "sent"
        self.assertIsNone(self.service.tick(MONDAY.replace(minute=20)))
        self.assertEqual(len(self.sent), 1)
        self.assertIn("核对", self.service.history()[0]["error"])

    def test_schedule_updates_are_authorized_validated_and_take_effect_on_the_next_due_day(self):
        url = ROOT + "morning-report/schedule"
        change = {"revision": 0, "automatic": True, "days_mode": "fixed", "send_at": "11:00", "latest_at": "12:30", "weekdays": [1, 3]}
        self.assertEqual(self.client.post(url, json=change).status_code, 403)
        self.assertEqual(self.service.tick(MONDAY.replace(hour=11))["status"], "missed")
        with patch.object(self.service.workbench, "require_actor", return_value=ADMIN):
            self.assertEqual(self.client.post(url, json={**change, "latest_at": "10:00"}).status_code, 422)
            self.assertEqual(self.client.post(url, json={**change, "weekdays": []}).status_code, 422)
            response = self.client.post(url, json=change)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual((response.json()["revision"], response.json()["send_at"]), (1, "11:00"))
            self.assertEqual(self.client.post(url, json=change).status_code, 409)
            self.assertNotIn("abcDEF123", json.dumps(self.client.get(ROOT + "morning-report").json()))
        self.assertIsNone(self.service.tick(MONDAY.replace(hour=11)))
        self.assertIsNone(self.service.tick(MONDAY.replace(day=24, hour=11)))
        with patch("attendance.today", return_value=date(2026, 11, 25)):
            self.assertIsNone(self.service.tick(MONDAY.replace(day=25, hour=10, minute=59)))
            self.assertEqual(self.service.tick(MONDAY.replace(day=25, hour=11))["status"], "sent")
            self.assertIsNone(self.service.tick(MONDAY.replace(day=25, hour=11, minute=15)))
        self.assertEqual(len(self.sent), 1)

    def test_schedule_follows_attendance_exceptions_and_can_be_paused(self):
        url = ROOT + "morning-report/schedule"
        schedule = {"revision": 0, "automatic": True, "days_mode": "attendance", "send_at": "09:00", "latest_at": "11:00", "weekdays": [1]}
        with patch.object(self.service.workbench, "require_actor", return_value=ADMIN):
            for revision, day, working in [(0, "2026-11-22", True), (1, "2026-11-23", False)]:
                answer = self.client.post(ROOT + "attendance/calendar/override", json={"revision": revision, "day": day, "working": working})
                self.assertEqual(answer.status_code, 200, answer.text)
            self.assertEqual(self.client.post(url, json=schedule).status_code, 200)
            self.assertEqual(self.service.tick(MONDAY.replace(day=22))["status"], "sent")
            self.assertIsNone(self.service.tick(MONDAY))
            self.assertEqual(self.client.post(url, json={**schedule, "revision": 1, "automatic": False}).status_code, 200)
            self.assertIsNone(self.service.tick(MONDAY.replace(day=24)))
        self.assertEqual([item["day"] for item in self.service.history()], ["2026-11-22"])

    def test_admin_endpoints_and_manual_resend(self):
        self.assertEqual(self.client.get(ROOT + "morning-report").status_code, 403)
        with (patch.object(self.service.workbench, "require_actor", return_value=ADMIN),
              patch("attendance.today", return_value=datetime.now(LOCAL_TIME).date())):
            state = self.client.get(ROOT + "morning-report").json()
            self.assertEqual(state["state"], "ready")
            self.assertNotIn("abcDEF123", json.dumps(state))
            preview = self.client.get(ROOT + "morning-report/preview").json()
            self.assertIn("header", preview["card"])
            self.assertEqual(self.sent, [])
            today = datetime.now(LOCAL_TIME).date().isoformat()
            self.assertEqual(self.client.post(ROOT + "morning-report/send", json={"day": "2026-01-01"}).status_code, 422)
            self.outcome = "unknown"
            self.assertEqual(self.client.post(ROOT + "morning-report/send", json={"day": today}).json()["status"], "unknown")
            self.assertEqual(self.client.post(ROOT + "morning-report/send", json={"day": today}).status_code, 409)
            self.outcome = "sent"
            resent = self.client.post(ROOT + "morning-report/send", json={"day": today, "confirm_resend": True}).json()
            self.assertEqual(resent["status"], "sent")
            self.assertEqual(self.client.post(ROOT + "morning-report/send", json={"day": today, "confirm_resend": True}).status_code, 409)
        self.assertEqual(len(self.sent), 2)

    def test_preview_without_delivery_configuration(self):
        self.config_file.unlink()
        url = ROOT + "morning-report"
        today = datetime.now(LOCAL_TIME).date()
        self.add_task("核对晨报预览", (today - timedelta(days=1)).isoformat())
        self.assertEqual(self.client.get(url + "/preview").status_code, 403)
        with (patch.object(self.service.workbench, "require_actor", return_value=ADMIN),
              patch("attendance.today", return_value=today)):
            self.assertEqual(self.client.get(url).json()["state"], "unconfigured")
            response = self.client.get(url + "/preview")
            self.assertEqual(response.status_code, 200, response.text)
            report = response.json()
            self.assertGreaterEqual(report["summary"]["overdue"], 1)
            text = self.card_text(report["card"])
            self.assertIn("核对晨报预览", text)
            self.assertIn('"url": "/?panel=hr-workbench&tasks=all"', text)
            self.assertEqual(self.client.post(url + "/send", json={"day": today.isoformat()}).status_code, 409)
        self.assertEqual(self.sent, [])

    def test_deleted_history_keeps_the_scheduled_claim_and_requires_access_admin(self):
        self.assertEqual(self.service.tick(MONDAY)["status"], "sent")
        attempt = self.service.history()[0]
        url = ROOT + "morning-report/history/delete"
        form = {key: attempt[key] for key in ("day", "created_at")}
        self.assertEqual(self.client.post(url, json=form).status_code, 403)
        with patch.object(self.service.workbench, "require_actor", return_value=ADMIN):
            self.assertEqual(self.client.post(url, json={**form, "created_at": "older attempt"}).status_code, 409)
            self.assertEqual(len(self.service.history()), 1)
            self.assertEqual(self.client.post(url, json=form).status_code, 200)
            self.assertEqual(self.client.post(url, json=form).status_code, 200)
        self.assertEqual(self.service.history(), [])
        self.assertIsNone(self.service.tick(MONDAY.replace(minute=20)))
        self.assertEqual(len(self.sent), 1)

    def test_deleted_uncertain_attempt_keeps_confirmation_and_new_attempt_appears(self):
        url = ROOT + "morning-report"
        with (patch.object(self.service.workbench, "require_actor", return_value=ADMIN),
              patch("attendance.today", return_value=datetime.now(LOCAL_TIME).date())):
            today = self.client.get(url).json()["today"]
            self.outcome = "unknown"
            self.assertEqual(self.client.post(url + "/send", json={"day": today}).json()["status"], "unknown")
            first = self.service.history()[0]
            form = {"day": today, "created_at": first["created_at"]}
            self.assertEqual(self.client.post(url + "/history/delete", json=form).status_code, 200)
            state = self.client.get(url).json()
            self.assertEqual(state["history"], [])
            self.assertEqual(state["today_status"], "unknown")
            self.assertEqual(self.client.post(url + "/send", json={"day": today}).status_code, 409)
            self.outcome = "sent"
            self.assertEqual(self.client.post(url + "/send", json={"day": today, "confirm_resend": True}).json()["status"], "sent")
            self.assertEqual(self.client.post(url + "/history/delete", json=form).status_code, 409)
            updated = self.service.history()[0]
            self.assertEqual(updated["status"], "sent")
            self.assertEqual(self.client.post(url + "/history/delete", json={**form, "created_at": updated["created_at"]}).status_code, 200)
            self.assertEqual(self.client.get(url).json()["today_status"], "sent")
            self.assertEqual(self.client.post(url + "/send", json={"day": today, "confirm_resend": True}).status_code, 409)
        self.assertEqual(len(self.sent), 2)

    def test_gaps_endpoint(self):
        response = self.client.get(ROOT + "materials/gaps")
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertTrue(body["configured"])
        self.assertEqual(body["rules"], {"在职": ["合同与协议", "个人填写资料"]})


if __name__ == "__main__":
    unittest.main()
