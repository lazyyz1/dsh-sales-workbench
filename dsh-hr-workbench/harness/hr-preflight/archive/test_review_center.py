"""Verify the pending-center listing and recheck of expired or invalidated conversation reviews."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from feishu_login import SESSION_COOKIE
from hr_ai_reviews import ROOT, register_ai_reviews
from attendance import CellSave, person, save_attendance_cell
from datetime import date
from local_store import Actor, LocalStore, Task, employee_rows, insert_employee, insert_task, now_text
from storage import RosterEntry
from review_retention import purge_origins

OWNER = Actor("maintainer", "测试人事", review_employee_imports=True, view_sensitive=True, identity_id="maintainer",
              view_attendance=True, manage_attendance=True)
OTHER = Actor("other", "另一位人事", review_employee_imports=True, identity_id="other")


def session():
    return f"session-{uuid4()}"


class ReviewTestBase(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        env = patch.dict("os.environ", {"HR_WORKBENCH_KEY_FILE": "", "HR_AI_CONTRACT_TEMPLATE_ID": "",
            "HR_AI_CONTRACT_TEMPLATE_VERSION": "", "HR_AI_CONTRACT_COMPANY": "", "HR_AI_CONTRACT_REQUIRED_FILES": "",
            "HR_AI_TEMPLATE_REVIEW": "0", "HR_AI_MAINTENANCE": "1", "HR_AI_REVIEW_RECHECK_DAYS": "3"})
        env.start()
        self.addCleanup(env.stop)
        self.store = LocalStore(Path(folder.name) / "workbench.sqlite3")
        self.actors = {"owner": OWNER, "owner-again": OWNER, "other": OTHER}

        def actor(cookie, _db=None):
            return self.actors.get(cookie)

        def require_actor(request):
            if not (person := actor(request.cookies.get(SESSION_COOKIE))):
                raise HTTPException(401)
            return person

        workbench = SimpleNamespace(store=self.store, max_file_size=1024, require_actor=require_actor,
                                    feishu_login=SimpleNamespace(access=SimpleNamespace(actor=actor)))
        app = FastAPI()
        register_ai_reviews(app, workbench, None)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.client.headers["x-hr-ai-access"] = "a" * 64
        self.login("owner")
        with self.store.connection(write=True) as db:
            for title in ("复核社保材料", "整理入职资料", "确认工位"):
                insert_task(db, Task(id=uuid4().hex, title=title, employee_id=None, owner_id=OWNER.id,
                                     due_date="2026-12-01", created_at=now_text(), created_by=OWNER.name))

    def login(self, cookie):
        self.client.cookies.set(SESSION_COOKIE, cookie)

    def open_tasks(self, sid, turn=1, titles=("复核社保材料",)):
        response = self.client.post(ROOT + "/preview", json={"session_id": sid, "turn": turn, "task_titles": list(titles)})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["id"]

    def pending(self):
        response = self.client.get(ROOT + "/pending")
        self.assertEqual(response.status_code, 200, response.text)
        return {item["id"]: item for item in response.json()["items"]}

    def queue(self, session_ids, page=1):
        response = self.client.post(ROOT + "/queue", json={"session_ids": session_ids, "page": page})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def dismiss(self, sid, *identifiers):
        return self.client.post(ROOT + "/dismiss", json={"cards": [{"session_id": sid, "id": identifier}
                                                                   for identifier in identifiers]})

    def expire(self, identifier):
        with self.store.connection(write=True) as db:
            db.execute("UPDATE hr_ai_reviews SET expires_at=? WHERE id=?", (int(time()) - 60, identifier))

    def row(self, identifier):
        with self.store.connection() as db:
            return db.execute("SELECT * FROM hr_ai_reviews WHERE id=?", (identifier,)).fetchone()


class ReviewCenterTest(ReviewTestBase):
    """Listing, grouping, recheck and cleanup of conversation cards."""

    def test_task_review_distinguishes_owner_linked_employee_and_initiator(self):
        with self.store.connection(write=True) as db:
            employee = insert_employee(db, RosterEntry(name="关联员工", number="REVIEW-01", department="测试部"), OWNER, {})
            insert_task(db, Task(id=uuid4().hex, title="核对关联员工资料", employee_id=employee.id, owner_id=OTHER.id,
                                 due_date="2026-12-01", created_at=now_text(), created_by=OWNER.name))
        sid = session()
        identifier = self.open_tasks(sid, titles=("核对关联员工资料", "复核社保材料"))
        read = lambda: self.client.post(ROOT + "/act", json={"session_id": sid, "id": identifier, "verb": "read"}).json()
        result = read()
        self.assertEqual(result["actor_name"], OWNER.name)
        self.assertEqual(result["items"][0]["task_context"], {"owner_id": OTHER.id,
            "employee": {"name": "关联员工", "number": "REVIEW-01"}})
        self.assertEqual(result["items"][1]["task_context"], {"owner_id": OWNER.id, "employee": None})
        with self.store.connection(write=True) as db:
            db.execute("UPDATE tasks SET revision=revision+1 WHERE id=?", (result["items"][0]["id"],))
        self.assertNotIn("task_context", read()["items"][0])

    def test_lists_only_own_open_cards_with_group(self):
        sid = session()
        mine = self.open_tasks(sid, titles=("复核社保材料", "整理入职资料"))
        self.login("other")
        theirs = self.open_tasks(session(), titles=("确认工位",))
        self.login("owner")
        items = self.pending()
        self.assertEqual(set(items), {mine})
        item = items[mine]
        self.assertEqual((item["session_id"], item["turn"], item["group"], item["status"]), (sid, 1, "tasks", "pending"))
        self.assertTrue(item["batchable"])
        self.assertFalse(item["can_recheck"])
        self.assertIn("复核社保材料", item["summary"])
        self.assertNotIn(theirs, items)

    def test_expired_card_is_rechecked_once_into_a_new_card(self):
        sid = session()
        original = self.open_tasks(sid, turn=3)
        self.expire(original)
        item = self.pending()[original]
        self.assertEqual(item["status"], "expired")
        self.assertTrue(item["can_recheck"])
        self.assertFalse(item["batchable"])

        response = self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": original})
        self.assertEqual(response.status_code, 200, response.text)
        fresh = response.json()["id"]
        old, new = self.row(original), self.row(fresh)
        self.assertEqual((old["status"], old["rechecked_by"]), ("expired", fresh))
        self.assertEqual((new["status"], new["recheck_of"], new["session_id"]), ("pending", original, sid))
        self.assertLess(new["turn"], 0)
        items = self.pending()
        self.assertNotIn(original, items)
        self.assertEqual((items[fresh]["turn"], items[fresh]["recheck_of"]), (3, original))

        again = self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": original})
        self.assertEqual(again.status_code, 409)
        read = self.client.post(ROOT + "/act", json={"session_id": sid, "id": original, "verb": "read"})
        self.assertEqual(read.json()["rechecked_by"], fresh)

        done = self.client.post(ROOT + "/act", json={"session_id": sid, "id": fresh, "verb": "confirm", "version": 1})
        self.assertEqual(done.json()["status"], "applied", done.text)
        self.assertNotIn(fresh, self.pending())

    def test_new_login_makes_card_stale_and_recheck_binds_current_login(self):
        sid = session()
        original = self.open_tasks(sid)
        self.login("owner-again")
        item = self.pending()[original]
        self.assertEqual(item["status"], "stale")
        self.assertTrue(item["can_recheck"])
        fresh = self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": original}).json()["id"]
        self.assertEqual(self.row(original)["status"], "stale")
        done = self.client.post(ROOT + "/act", json={"session_id": sid, "id": fresh, "verb": "confirm", "version": 1})
        self.assertEqual(done.json()["status"], "applied", done.text)

    def test_recheck_rejects_changed_target_and_keeps_original(self):
        sid = session()
        original = self.open_tasks(sid)
        with self.store.connection(write=True) as db:
            db.execute("UPDATE tasks SET completed_at=?, completed_by='x' WHERE title='复核社保材料'", (now_text(),))
        self.expire(original)
        response = self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": original})
        self.assertIn(response.status_code, (409, 422))
        self.assertIsNone(self.row(original)["rechecked_by"])
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM hr_ai_reviews").fetchone()[0], 1)

    def test_other_account_cannot_recheck(self):
        sid = session()
        original = self.open_tasks(sid)
        self.expire(original)
        self.login("other")
        response = self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": original})
        self.assertEqual(response.status_code, 404)

    def test_recovery_page_is_scoped_and_clamps_after_dismissal(self):
        sid = session()
        active = self.open_tasks(sid)
        hidden = self.open_tasks(session())
        self.expire(hidden)
        self.login("other")
        other = self.open_tasks(sid, turn=2)
        self.expire(other)
        self.login("owner")
        with self.store.connection(write=True) as db:
            db.executemany("""INSERT INTO hr_ai_reviews (id, session_id, turn, actor_id, actor_name, login_hash,
                               access_revision, version, status, expires_at, payload, kind, origin)
                               SELECT ?, session_id, ?, actor_id, actor_name, login_hash, access_revision,
                                      version, status, ?, payload, kind, origin FROM hr_ai_reviews WHERE id=?""",
                           [(uuid4().hex, turn, int(time()) - 60, active) for turn in range(3, 205)])
        listing = self.queue([sid])
        self.assertEqual([item["id"] for item in listing["items"]], [active])
        self.assertEqual((listing["recheck"]["page"], listing["recheck"]["total"]), (1, 202))
        self.assertEqual(len(listing["recheck"]["items"]), 10)
        last = self.queue([sid], 501)["recheck"]
        self.assertEqual((last["page"], len(last["items"])), (21, 2))
        identifiers = [item["id"] for item in last["items"]]

        for _ in range(2):
            removed = self.dismiss(sid, *identifiers)
            self.assertEqual(removed.status_code, 200, removed.text)
            self.assertEqual(removed.json()["dismissed"], identifiers)
        page = self.queue([sid], 21)["recheck"]
        self.assertEqual((page["page"], page["total"], len(page["items"])), (20, 200, 10))
        self.assertIsNotNone(self.row(identifiers[0])["origin"])
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM audit WHERE action='hr.review.dismissed'").fetchone()[0], 2)
        self.assertEqual(self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": identifiers[0]}).status_code, 409)

    def test_mixed_dismiss_selection_rolls_back_and_cannot_cross_accounts(self):
        sid = session()
        expired = self.open_tasks(sid)
        self.expire(expired)
        active = self.open_tasks(sid, turn=2)
        self.assertEqual(self.dismiss(sid, expired, active).status_code, 409)
        self.assertIsNone(self.row(expired)["dismissed_at"])
        self.login("other")
        self.assertEqual(self.dismiss(sid, expired).status_code, 404)
        self.login("owner-again")
        self.assertEqual(self.dismiss(sid, active).status_code, 200)
        self.assertEqual(self.row(active)["status"], "stale")
        self.login("owner")
        self.assertNotIn(active, self.pending())

    def test_maintenance_delete_is_grouped_for_item_review(self):
        sid = session()
        response = self.client.post(ROOT + "/maintenance", json={"session_id": sid, "turn": 1,
                                    "command": {"operation": "task_delete", "title": "确认工位"}})
        self.assertEqual(response.status_code, 200, response.text)
        item = self.pending()[response.json()["id"]]
        self.assertEqual((item["group"], item["operation"]), ("deletion", "task_delete"))
        self.assertFalse(item["batchable"])
        self.assertIn("删除待办", item["summary"])

    def test_cards_without_origin_or_past_window_are_not_offered(self):
        legacy = self.open_tasks(session())
        old = self.open_tasks(session())
        with self.store.connection(write=True) as db:
            db.execute("UPDATE hr_ai_reviews SET origin=NULL, expires_at=? WHERE id=?", (int(time()) - 60, legacy))
            db.execute("UPDATE hr_ai_reviews SET expires_at=? WHERE id=?", (int(time()) - 4 * 86400, old))
        items = self.pending()
        self.assertNotIn(legacy, items)
        self.assertNotIn(old, items)

    def test_purge_drops_origin_of_settled_cards(self):
        sid = session()
        applied = self.open_tasks(sid)
        open_card = self.open_tasks(session(), titles=("整理入职资料",))
        self.client.post(ROOT + "/act", json={"session_id": sid, "id": applied, "verb": "confirm", "version": 1})
        with self.store.connection(write=True) as db:
            purge_origins(db, int(time()))
        self.assertIsNone(self.row(applied)["origin"])
        self.assertIsNotNone(self.row(open_card)["origin"])


class AttendanceWeekCardTest(ReviewTestBase):
    """The weekly attendance card: stated changes, revision, all-or-nothing confirmation and recheck."""

    def setUp(self):
        super().setUp()
        clock = patch("attendance.today", return_value=date(2026, 11, 20))
        clock.start()
        self.addCleanup(clock.stop)
        with self.store.connection(write=True) as db:
            insert_employee(db, RosterEntry(name="周核对员工", number="WK-001", department="测试部", job="专员", status="在职",
                                            hire_date="2026-11-01", employment_type="全职"), OWNER, {})
            self.employee = next(row for row in employee_rows(db) if row.number == "WK-001")
        self.write("2026-11-17", "present")

    def write(self, day, status, revision=0):
        with self.store.connection(write=True) as db:
            save_attendance_cell(db, OWNER, person(self.employee), CellSave(
                employee_id=self.employee.id, work_date=day, status=status, expected_revision=revision))

    def open_week(self, sid, changes=()):
        response = self.client.post(ROOT + "/attendance-week", json={"session_id": sid, "turn": 1, "command": {
            "start_date": "2026-11-16", "end_date": "2026-11-20", "changes": list(changes)}})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def act(self, sid, identifier, **body):
        response = self.client.post(ROOT + "/act", json={"session_id": sid, "id": identifier, **body})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def rows(self, card):
        return {row["date"]: row for row in card["attendance_week"]["rows"] if row["number"] == "WK-001"}

    def test_stated_changes_revise_and_confirm(self):
        sid = session()
        opened = self.open_week(sid, [
            {"employee_number": "WK-001", "work_date": "2026-11-18", "status": "personal_leave"},
            {"employee_number": "WK-001", "work_date": "2026-11-17", "status": "absent"}])
        self.assertEqual(opened["ignored"], 1)
        card = self.act(sid, opened["id"], verb="read")
        rows = self.rows(card)
        self.assertEqual(sorted(rows), ["2026-11-16", "2026-11-18", "2026-11-19", "2026-11-20"])
        self.assertEqual((rows["2026-11-18"]["target"]["status"], rows["2026-11-18"]["selected"]), ("personal_leave", True))
        self.assertIsNone(rows["2026-11-16"]["target"])
        self.assertIn("单日考勤卡", card["attendance_week"]["ignored"][0]["reason"])
        form = [{"key": row["key"], "status": (row["target"] or {}).get("status"), "selected": row["selected"]}
                for row in card["attendance_week"]["rows"]]
        form = [{**item, "status": "present", "late": True, "selected": True} if item["key"].endswith("2026-11-16") else item
                for item in form]
        revised = self.act(sid, opened["id"], verb="revise", version=1, week_form={"rows": form})
        self.assertEqual(revised["version"], 2)
        self.assertEqual(self.rows(revised)["2026-11-16"]["target"], {"status": "present", "late": True, "early_leave": False})
        done = self.act(sid, opened["id"], verb="confirm", version=2)
        self.assertEqual((done["status"], done["receipt"]["count"]), ("applied", 2))
        with self.store.connection() as db:
            stored = dict(db.execute("SELECT work_date, status FROM attendance_records WHERE employee_id=?", (self.employee.id,)).fetchall())
        self.assertEqual(stored, {"2026-11-16": "present", "2026-11-17": "present", "2026-11-18": "personal_leave"})

    def test_conflict_refreshes_card_without_writing(self):
        sid = session()
        opened = self.open_week(sid, [
            {"employee_number": "WK-001", "work_date": "2026-11-18", "status": "personal_leave"},
            {"employee_number": "WK-001", "work_date": "2026-11-19", "status": "present"}])
        self.write("2026-11-18", "sick_leave")
        refreshed = self.act(sid, opened["id"], verb="confirm", version=1)
        self.assertEqual((refreshed["status"], refreshed["reason"], refreshed["version"]), ("pending", "conflict", 2))
        rows = self.rows(refreshed)
        self.assertNotIn("2026-11-18", rows)
        self.assertTrue(rows["2026-11-19"]["selected"])
        with self.store.connection() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM attendance_records WHERE employee_id=? AND work_date='2026-11-19'",
                                         (self.employee.id,)).fetchone())
        self.assertEqual(self.act(sid, opened["id"], verb="confirm", version=2)["receipt"]["count"], 1)

    def test_pending_center_and_recheck(self):
        sid = session()
        opened = self.open_week(sid, [{"employee_number": "WK-001", "work_date": "2026-11-19", "status": "present"}])
        item = self.pending()[opened["id"]]
        self.assertEqual((item["group"], item["batchable"]), ("attendance", False))
        self.assertIn("考勤周核对 · 11月16日–11月20日", item["summary"])
        self.expire(opened["id"])
        fresh = self.client.post(ROOT + "/recheck", json={"session_id": sid, "id": opened["id"]}).json()["id"]
        rows = self.rows(self.act(sid, fresh, verb="read"))
        self.assertEqual((rows["2026-11-19"]["target"]["status"], rows["2026-11-19"]["selected"]), ("present", True))

    def test_needs_attendance_management(self):
        self.login("other")
        response = self.client.post(ROOT + "/attendance-week", json={"session_id": session(), "turn": 1, "command": {}})
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
