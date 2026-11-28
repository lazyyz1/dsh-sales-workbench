"""Boss Board HR snapshot: request verification, attendance mapping, people-map import and the Sales contract.

The cross-language cases sign requests and validate responses with the Sales workbench's own
`boss-board/contract.mjs`. Point `HR_BOSS_BOARD_SALES_REPO` at a checkout of that repository to run them;
they are skipped otherwise.
"""
from base64 import urlsafe_b64encode
from contextlib import closing
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat, PublicFormat
from fastapi.testclient import TestClient

from app import create_app
from boss_board_contract import (
    InvalidSnapshot, Unauthorized, VerifierConfig, js_length, validate_query, validate_snapshot, verify_request,
)
from boss_board_links import import_people_map, parse_people_map
from boss_board_service import SNAPSHOT_PATH, VIEWER_PATH, create_boss_board_app
from feishu_login import SESSION_COOKIE
from local_store import LocalStore, employee_profile
from storage import Employee

ROOT = "/api/workbench/"
TODAY = date(2026, 11, 20)
TENANT = "tenant-test"
ISSUER, AUDIENCE, KID = "dsh-boss-board", "dsh-hr", "sales-bossboard-1"
NOW = 1_795_000_000  # 2026-11-18T08:26:40Z, a Wednesday in Asia/Shanghai
AS_OF = "2026-11-18T08:26:40.000Z"
SALES_REPO = os.environ.get("HR_BOSS_BOARD_SALES_REPO")


def b64(value: bytes) -> str:
    return urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def sign(body: bytes, key: Ed25519PrivateKey, *, now=NOW, kid=KID, **overrides) -> str:
    claims = {"iss": ISSUER, "aud": AUDIENCE, "iat": now, "exp": now + 60, "tenantId": TENANT,
              "permission": "boss-board:snapshot:read", "department": "hr", "bodySha256": sha256(body).hexdigest()}
    claims.update(overrides)
    head = b64(json.dumps({"alg": "EdDSA", "typ": "JWT", "kid": kid}).encode())
    data = head + "." + b64(json.dumps({k: v for k, v in claims.items() if v is not None}).encode())
    return "Bearer " + data + "." + b64(key.sign(data.encode()))


def query(person_ids, **fields) -> dict:
    return {"schemaVersion": 1, "tenantId": TENANT, "range": "week", "timezone": "Asia/Shanghai",
            "from": "2026-11-16", "to": "2026-11-18", "asOf": AS_OF, "scope": "ALL",
            "personIds": sorted(person_ids), **fields}


def node(script: str, payload: dict) -> dict:
    contract = Path(SALES_REPO, "boss-board", "contract.mjs").resolve().as_uri()
    source = (f"import * as c from {json.dumps(contract)};\nconst chunks = [];\n"
              "for await (const chunk of process.stdin) chunks.push(chunk);\n"
              f"const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));\n{script}")
    done = subprocess.run([shutil.which("node"), "--input-type=module", "-e", source], input=json.dumps(payload),
                          capture_output=True, text=True, encoding="utf-8", timeout=60, check=True)
    return json.loads(done.stdout)


class BossBoardTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        folder = Path(scratch.name)
        self.database = folder / "workbench.db"
        (folder / "workbench.key").write_bytes(Fernet.generate_key())
        self.key = Ed25519PrivateKey.generate()
        public = folder / "sales.pem"
        public.write_bytes(self.key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo))
        env = {"HR_WORKBENCH_DB": str(self.database), "HR_WORKBENCH_KEY_FILE": str(folder / "workbench.key"),
               "HR_WORKBENCH_AUTH": "mock", "HR_ARCHIVE_MODE": "local", "HR_EHR_MODE": "fixture",
               "HR_EHR_ATTACHMENTS": "0", "HR_FEISHU_DOCUMENTS": "", "HR_ATTENDANCE_WORKDAYS": "1-5"}
        for target in (patch.dict("os.environ", env), patch("attendance.today", return_value=TODAY)):
            target.start()
            self.addCleanup(target.stop)
        workbench = TestClient(create_app(), base_url="http://127.0.0.1")
        self.addCleanup(workbench.close)
        self.workbench = workbench
        self.assertEqual(workbench.post(ROOT + "session", json={"account": "hr-maintainer"}).status_code, 200)
        with LocalStore(self.database).connection(write=True) as db:
            for index in range(6):
                employee = Employee(f"测试{index}", f"BB-{index}", "运营部", status="在职", hire_date="2025-03-01",
                                    id=f"bb-employee-{index}")
                db.execute("INSERT INTO employees(id, number, profile) VALUES (?, ?, ?)",
                           (employee.id, employee.number, employee_profile(employee)))
            departed = Employee("离职测试", "BB-left", "运营部", status="离职", hire_date="2024-01-01",
                                last_day="2026-11-10", id="bb-left")
            db.execute("INSERT INTO employees(id, number, profile) VALUES (?, ?, ?)",
                       (departed.id, departed.number, employee_profile(departed)))
        month = workbench.get(ROOT + "attendance", params={"month": "2026-11"}).json()
        eligible = [item for item in month["items"] if item["number"].startswith("BB-") and item["number"] != "BB-left"]
        self.assertEqual(len(eligible), 6)
        self.headcount = sum(1 for item in month["items"] if item["number"] != "BB-left")
        cells = [("present", {"late": True}), ("business_trip", {}), ("sick_leave", {}), ("absent", {}),
                 ("present", {"early_leave": True})]
        for employee, (status, flags) in zip(eligible, cells):
            saved = workbench.post(ROOT + "attendance/save", json={
                "employee_id": employee["id"], "work_date": "2026-11-18", "status": status, "expected_revision": 0, **flags})
            self.assertEqual(saved.status_code, 200, saved.text)
        self.people = {f"P-{index:02d}": employee["id"] for index, employee in enumerate(eligible)}
        self.people["P-left"] = "bb-left"
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executemany("INSERT INTO boss_board_person_links VALUES (?, ?, ?, ?, ?)",
                           [(TENANT, person, employee, "u" + person, AS_OF) for person, employee in self.people.items()])
        self.config = VerifierConfig(issuer=ISSUER, audience=AUDIENCE, tenant_id=TENANT, department="hr",
                                     keys={KID: self.key.public_key()})
        self.service_env = {**env, "HR_BOSS_BOARD_TENANT_ID": TENANT, "HR_BOSS_BOARD_ISSUER": ISSUER,
                       "HR_BOSS_BOARD_AUDIENCE": AUDIENCE, "HR_BOSS_BOARD_PUBLIC_KEYS": json.dumps({KID: str(public)})}
        self.service = TestClient(create_boss_board_app(self.service_env, now=lambda: NOW + 0.5), base_url="http://127.0.0.1")
        self.addCleanup(self.service.close)
        self.private_pem = self.key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()

    def post(self, body: bytes, authorization: str | None = None):
        headers = {"Content-Type": "application/json", "X-Request-Id": "test"}
        if authorization is not None:
            headers["Authorization"] = authorization
        return self.service.post(SNAPSHOT_PATH, content=body, headers=headers)

    def request_body(self, **fields) -> bytes:
        return json.dumps(query([*self.people, "P-unlinked"], **fields), separators=(",", ":")).encode()

    def test_snapshot_maps_attendance_on_to_and_counts_the_company(self):
        body = self.request_body()
        response = self.post(body, sign(body, self.key))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["content-type"], "application/json")
        snapshot = response.json()
        self.assertEqual(sorted(snapshot), ["coverage", "department", "members", "metrics", "schemaVersion", "status", "watermark"])
        states = {row["personId"]: row["attendance"] for row in snapshot["members"]}
        self.assertEqual(states, {"P-00": "late", "P-01": "present", "P-02": "leave", "P-03": "absent",
                                  "P-04": "present", "P-05": "unknown", "P-left": "off-duty", "P-unlinked": "unknown"})
        metrics = {row["metricId"]: row["value"] for row in snapshot["metrics"]}
        self.assertEqual((metrics["hr.day.present"], metrics["hr.day.late"], metrics["hr.day.early_leave"],
                          metrics["hr.day.leave"], metrics["hr.day.business_trip"], metrics["hr.day.absent"]),
                         (3, 1, 1, 1, 1, 1))
        self.assertEqual(metrics["hr.headcount"], self.headcount)  # whole company, including non-Sales staff
        self.assertGreater(self.headcount, 6)
        self.assertEqual(metrics["hr.day.unregistered"], self.headcount - 5)
        self.assertIsNotNone(snapshot["watermark"])
        self.assertLessEqual(snapshot["watermark"], AS_OF)

    def test_days_outside_work_and_future_days(self):
        for to, expected in (("2026-11-21", "unknown"), ("2026-11-15", "off-duty")):
            body = json.dumps(query(["P-05"], **{"from": min(to, "2026-11-16"), "to": to,
                                                  "asOf": "2026-11-22T02:00:00Z" if to == "2026-11-15" else AS_OF})).encode()
            response = self.post(body, sign(body, self.key))
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["members"], [{"personId": "P-05", "attendance": expected}], to)

    def test_rejected_credentials_answer_401(self):
        body = self.request_body()
        other = Ed25519PrivateKey.generate()
        cases = {
            "missing": None,
            "tampered body": sign(body.replace(b'"week"', b'"month"'), self.key),
            "other key": sign(body, other),
            "unknown kid": sign(body, self.key, kid="retired"),
            "tenant": sign(body, self.key, tenantId="other"),
            "audience": sign(body, self.key, aud="other"),
            "permission": sign(body, self.key, permission="boss-board:write"),
            "department": sign(body, self.key, department="sales"),
            "expired": sign(body, self.key, now=NOW - 66),
            "far future": sign(body, self.key, now=NOW + 7),
            "long lifetime": sign(body, self.key, exp=NOW + 61),
            "boolean iat": sign(body, self.key, iat=True),
        }
        for name, authorization in cases.items():
            self.assertEqual(self.post(body, authorization).status_code, 401, name)
        wrong_tenant = json.dumps(query(["P-00"], tenantId="other")).encode()
        self.assertEqual(self.post(wrong_tenant, sign(wrong_tenant, self.key)).status_code, 401)
        unsorted = json.dumps({**query(["P-00"]), "personIds": ["P-01", "P-00"]}).encode()
        self.assertEqual(self.post(unsorted, sign(unsorted, self.key)).status_code, 401)
        huge = b" " * (512 * 1024 + 1)
        self.assertEqual(self.post(huge, sign(huge, self.key)).status_code, 401)

    def test_viewer_requires_current_feishu_session_and_explicit_owner(self):
        env = {**self.service_env, "HR_BOSS_BOARD_OWNER_OPEN_IDS": '["ou_boss", "ou_disabled"]'}
        owner_token, staff_token, disabled_token, expired_token = (letter * 43 for letter in "bsde")
        accounts = [("ou_boss", "boss", "staff", 1), ("ou_staff", "staff", "admin", 1),
                    ("ou_disabled", "disabled", "admin", 0)]
        sessions = [(owner_token, "ou_boss", NOW + 10), (staff_token, "ou_staff", NOW + 10),
                    (disabled_token, "ou_disabled", NOW + 10), (expired_token, "ou_boss", NOW - 1)]
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executemany("INSERT INTO access_accounts (open_id, actor_id, name, role, enabled) VALUES (?, ?, 'test', ?, ?)",
                           accounts)
            db.executemany("INSERT INTO auth_sessions (token_hash, open_id, expires_at) VALUES (?, ?, ?)",
                           [(sha256(token.encode()).hexdigest(), owner, expires) for token, owner, expires in sessions])
        with TestClient(create_boss_board_app(env, now=lambda: NOW), base_url="http://127.0.0.1") as client:
            self.assertEqual(client.get(VIEWER_PATH).status_code, 401)
            client.cookies.set(SESSION_COOKIE, owner_token)
            self.assertEqual(client.get(VIEWER_PATH).status_code, 403)
            with closing(sqlite3.connect(self.database)) as db, db:
                db.execute("INSERT OR REPLACE INTO workbench_settings VALUES ('login_provider', 'feishu')")
            for token, expected in [(owner_token, 204), (staff_token, 403), (disabled_token, 403),
                                    (expired_token, 401), ("x" * 43, 401)]:
                client.cookies.set(SESSION_COOKIE, token)
                response = client.get(VIEWER_PATH)
                self.assertEqual(response.status_code, expected)
                self.assertEqual(response.content, b"")
                self.assertEqual(response.headers["cache-control"], "no-store")

    def test_clock_skew_tolerance_is_five_seconds(self):
        body = self.request_body()
        self.assertEqual(self.post(body, sign(body, self.key, now=NOW + 4)).status_code, 200)
        self.assertEqual(self.post(body, sign(body, self.key, now=NOW - 63)).status_code, 200)
        self.assertEqual(verify_request(sign(body, self.key), body, self.config, lambda: NOW)["tenantId"], TENANT)

    def test_v11_query_fields_are_accepted_and_echoed(self):
        body = json.dumps(query(["P-00", "P-01"], schemaRevision="1.1", grants={"hr.attendance": ["P-00"]})).encode()
        response = self.post(body, sign(body, self.key))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["schemaRevision"], "1.1")
        with self.assertRaises(ValueError):
            validate_query(query(["P-00"], grants={"hr.attendance": ["P-99"]}))

    def test_outdated_schema_or_unreadable_database_answers_503(self):
        with closing(sqlite3.connect(self.database)) as db:
            db.execute("PRAGMA user_version = 35")
        body = self.request_body()
        self.assertEqual(self.post(body, sign(body, self.key)).status_code, 503)

    def test_schema_35_supports_company_summary_without_person_links(self):
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("DROP TABLE boss_board_person_links")
            db.execute("PRAGMA user_version=35")
        summary = self.request_body(personIds=[])
        result = self.post(summary, sign(summary, self.key))
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["members"], [])
        self.assertTrue(any(metric["metricId"] == "hr.headcount" for metric in result.json()["metrics"]))
        detail = self.request_body()
        self.assertEqual(self.post(detail, sign(detail, self.key)).status_code, 503)

    def add_task(self, task_id, employee_id, due_date, kind=None, completed=False):
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("""INSERT INTO tasks(id, title, employee_id, owner_id, due_date, created_by, created_at, revision,
                          reminder_kind, completed_at) VALUES (?, '机密标题', ?, 'hr-maintainer', ?, 'test', ?, 1, ?, ?)""",
                       (task_id, employee_id, due_date, AS_OF, kind, AS_OF if completed else None))

    def summary_snapshot(self, **fields) -> dict:
        body = self.request_body(schemaRevision="1.1", **fields)
        response = self.post(body, sign(body, self.key))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_v11_summary_metrics_sections_and_alerts(self):
        p0, p1 = self.people["P-00"], self.people["P-01"]
        for day in ("2026-11-16", "2026-11-17"):
            saved = self.workbench.post(ROOT + "attendance/save", json={
                "employee_id": p0, "work_date": day, "status": "present", "late": True, "expected_revision": 0})
            self.assertEqual(saved.status_code, 200, saved.text)
        self.add_task("t-contract", p0, "2026-11-22", "contract")
        self.add_task("t-probation", p1, "2026-12-10", "probation")
        self.add_task("t-overdue", p1, "2026-11-10")
        self.add_task("t-done", p1, "2026-11-01", completed=True)
        self.add_task("t-far", p1, "2027-03-01", "contract")
        with LocalStore(self.database).connection(write=True) as db:
            hire = Employee("新同事", "BB-new", "运营部", status="在职", hire_date="2026-11-25", id="bb-new")
            db.execute("INSERT INTO employees(id, number, profile) VALUES (?, ?, ?)",
                       (hire.id, hire.number, employee_profile(hire)))

        snapshot = self.summary_snapshot()
        self.assertEqual(snapshot["label"], "人事")
        metrics = {row["metricId"]: row for row in snapshot["metrics"]}
        self.assertEqual([row["metricId"] for row in snapshot["metrics"][:4]],
                         ["hr.headcount", "hr.range.attendance_rate", "hr.day.absent", "hr.tasks.open_due"])
        self.assertEqual(metrics["hr.tasks.open_due"]["value"], 1)
        self.assertEqual(metrics["hr.tasks.open_due"]["note"], "逾期 1 · 今日到期 0")
        self.assertEqual(metrics["hr.upcoming.contract_expiring"]["value"], 1)
        self.assertEqual(metrics["hr.upcoming.probation_due"]["value"], 1)
        self.assertEqual(metrics["hr.range.hires"]["value"], 0)
        self.assertEqual(metrics["hr.mapping.coverage"]["value"], round(100 * 7 / 8))
        unregistered = self.headcount - 5
        expected = 3 + 1 + unregistered  # present/late/trip + absent + unregistered on the 18th
        self.assertEqual(metrics["hr.day.attendance_rate"]["value"], round(100 * 3 / expected))
        self.assertNotIn("机密标题", json.dumps(snapshot, ensure_ascii=False))

        sections = {row["sectionId"]: row for row in snapshot["sections"]}
        self.assertEqual(sections["hr.kpi"]["metricIds"], [row["metricId"] for row in snapshot["metrics"][:4]])
        daily = sections["hr.attendance.daily"]["rows"]
        self.assertEqual([row["date"] for row in daily], ["2026-11-16", "2026-11-17", "2026-11-18"])
        last = {key: value for key, value in daily[-1].items() if key != "date"}
        self.assertEqual(last, {"present": 1, "late": 1, "trip": 1, "leave": 1, "absent": 1, "offDuty": 0,
                                "unregistered": unregistered})
        self.assertEqual(daily[0]["late"], 1)
        team = next(row for row in sections["hr.departments"]["rows"] if row["department"] == "运营部")
        self.assertEqual(team, {"department": "运营部", "headcount": 6, "present": 3, "late": 1, "leave": 1,
                                "absent": 1, "unregistered": 1})
        ours = [(row["kind"], row["name"], row["date"]) for row in sections["hr.milestones"]["rows"]
                if row["name"] in ("测试0", "测试1", "新同事")]  # the seeded sample staff have milestones too
        self.assertEqual(ours, [("contract", "测试0", "2026-11-22"), ("hire", "新同事", "2026-11-25"),
                                ("probation", "测试1", "2026-12-10")])
        dates = [row["date"] for row in sections["hr.milestones"]["rows"]]
        self.assertEqual(dates, sorted(dates))

        alerts = {row["code"]: row for row in snapshot["alerts"]}
        self.assertEqual(set(alerts), {"attendance.absent", "attendance.late_repeat", "attendance.unregistered",
                                       "tasks.contract", "tasks.probation", "tasks.overdue"})
        self.assertEqual(snapshot["alerts"][0]["severity"], "danger")
        self.assertEqual(alerts["attendance.absent"]["personId"], "P-03")
        self.assertEqual(alerts["attendance.absent"]["drilldown"], {"target": "hr.attendance", "ref": "2026-11-18"})
        self.assertEqual(alerts["attendance.late_repeat"]["count"], 3)
        self.assertEqual(alerts["tasks.contract"]["severity"], "danger")
        self.assertIn("4 天后", alerts["tasks.contract"]["label"])
        self.assertEqual(alerts["attendance.unregistered"]["count"], unregistered)
        members = {row["personId"]: row for row in snapshot["members"]}
        self.assertEqual(members["P-00"]["attributes"], {"department": "运营部"})
        self.assertNotIn("attributes", members["P-unlinked"])

    def test_v11_today_uses_the_day_rate_and_skips_repeat_lates(self):
        snapshot = self.summary_snapshot(range="today", **{"from": "2026-11-18"}, personIds=[])
        self.assertEqual(snapshot["metrics"][1]["metricId"], "hr.day.attendance_rate")
        self.assertNotIn("hr.mapping.coverage", {row["metricId"] for row in snapshot["metrics"]})
        self.assertNotIn("attendance.late_repeat", {row["code"] for row in snapshot["alerts"]})
        self.assertEqual(len(next(row for row in snapshot["sections"] if row["sectionId"] == "hr.attendance.daily")["rows"]), 1)

    def test_v11_department_table_falls_back_to_the_last_working_day(self):
        snapshot = self.summary_snapshot(**{"to": "2026-11-22", "asOf": "2026-11-22T02:00:00Z"}, personIds=[])
        departments = next(row for row in snapshot["sections"] if row["sectionId"] == "hr.departments")
        self.assertTrue(departments["subtitle"].startswith("2026-11-20"), departments["subtitle"])
        self.assertIn("最近一个工作日", departments["subtitle"])
        team = next(row for row in departments["rows"] if row["department"] == "运营部")
        self.assertEqual(team["unregistered"], 6)  # nothing was registered on Friday the 20th

    def test_v11_own_check_matches_the_board(self):
        q = query(["P-00"], schemaRevision="1.1")
        good = {"schemaVersion": 1, "schemaRevision": "1.1", "label": "人事", "department": "hr", "status": "ok",
                "watermark": None, "coverage": {"sampleSize": 0, "linkedPeople": 0},
                "metrics": [{"metricId": "hr.headcount", "value": 1}],
                "members": [{"personId": "P-00", "attendance": "present", "attributes": {"department": "运营部"}}],
                "sections": [{"sectionId": "hr.kpi", "type": "metricGroup", "metricIds": ["hr.headcount"]}],
                "alerts": [{"category": "attendance", "label": "x", "severity": "danger",
                            "drilldown": {"target": "hr.attendance", "ref": "2026-11-18"}}]}
        validate_snapshot(good, "hr", q)
        bad_cases = {
            "unknown metric in section": {**good, "sections": [{"sectionId": "hr.kpi", "type": "metricGroup",
                                                               "metricIds": ["hr.nope"]}]},
            "section type": {**good, "sections": [{"sectionId": "hr.kpi", "type": "chart"}]},
            "drilldown target": {**good, "alerts": [{"category": "a", "label": "x", "drilldown": {"target": "hr"}}]},
            "alert field": {**good, "alerts": [{"category": "a", "label": "x", "extra": 1}]},
            "long label": {**good, "alerts": [{"category": "a", "label": "x" * 161}]},
            "attribute key": {**good, "members": [{"personId": "P-00", "attendance": "present",
                                                    "attributes": {"Department": "x"}}]},
            "too many rows": {**good, "sections": [{"sectionId": "hr.rows", "type": "records", "rows": [{}] * 201}]},
        }
        for name, bad in bad_cases.items():
            with self.assertRaises(InvalidSnapshot, msg=name):
                validate_snapshot(bad, "hr", q)
        with self.assertRaises(InvalidSnapshot):
            validate_snapshot(good, "hr", query(["P-00"]))  # v1.0 request: no v1.1 fields

    def test_own_snapshot_check_refuses_fields_the_board_would_reject(self):
        q = query(["P-00"])
        good = {"schemaVersion": 1, "department": "hr", "status": "ok", "watermark": None, "coverage": {"sampleSize": 0},
                "metrics": [], "members": [{"personId": "P-00", "attendance": "present"}]}
        validate_snapshot(good, "hr", q)
        for bad in ({**good, "extra": 1}, {**good, "members": [{"personId": "P-99", "attendance": "present"}]},
                    {**good, "watermark": "2026-11-18T08:26:41Z"},
                    {**good, "metrics": [{"metricId": "hr.x", "value": float("nan")}]},
                    {**good, "members": [{"personId": "P-00", "attendance": "present", "name": "x"}]}):
            with self.assertRaises(InvalidSnapshot):
                validate_snapshot(bad, "hr", q)
        self.assertEqual(js_length("😀"), 2)

    def test_people_map_import_links_by_feishu_user_id(self):
        store = LocalStore(self.database)
        source_key = f"feishu:{TENANT}:cli_app"
        employees = [self.people[f"P-{index:02d}"] for index in range(6)]
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executemany("INSERT INTO roster_links(employee_id, source_key, source_user_id, synced_at) VALUES (?, ?, ?, ?)",
                           [(employee, source_key, f"ou_{index}", AS_OF) for index, employee in enumerate(employees)])
        resolved = {f"ou_{index}": f"user_{index}" for index in range(5)}  # ou_5 has no user_id visible
        payload = {"tenantId": TENANT, "people": [
            {"personId": "P-a", "feishuUserId": "user_0", "feishuUnionId": None, "status": "active"},
            {"personId": "P-b", "feishuUserId": "user_1", "status": "active"},
            {"personId": "P-c", "feishuUserId": "user_1", "status": "active"},
            {"personId": "P-d", "feishuUserId": None, "status": "active"},
            {"personId": "P-e", "feishuUserId": "user_stranger", "status": "active"},
        ]}
        result = import_people_map(store, payload, tenant_id=TENANT, source_key=source_key, resolve=lambda ids: resolved)
        self.assertEqual(result.summary(), {"received": 5, "linked": 2, "without_user_id": 1, "unmatched": 1,
                                            "hr_unresolved": 1, "duplicates": 1})
        with closing(sqlite3.connect(self.database)) as db:
            rows = db.execute("SELECT person_id, employee_id FROM boss_board_person_links WHERE tenant_id=? ORDER BY 1",
                              (TENANT,)).fetchall()
            audit = db.execute("SELECT count(*) FROM audit WHERE action='boss_board.links.import'").fetchone()[0]
        self.assertEqual(rows, [("P-a", employees[0]), ("P-b", employees[1])])
        self.assertEqual(audit, 1)
        with self.assertRaises(ValueError):
            import_people_map(store, payload, tenant_id=TENANT, source_key="feishu:other:cli_app", resolve=lambda ids: {})
        with self.assertRaises(ValueError):
            parse_people_map({**payload, "tenantId": "other"}, TENANT)

    @unittest.skipUnless(SALES_REPO and shutil.which("node"), "needs HR_BOSS_BOARD_SALES_REPO and node")
    def test_sales_contract_signs_requests_and_accepts_responses(self):
        for revision in ("1.0", "1.1"):
            signed = node("""
                const query = c.normalizeSnapshotQuery(input.query, { revision: input.revision, grants: input.grants });
                const body = Buffer.from(JSON.stringify(query));
                const token = c.signDepartmentSnapshotToken(body, { privateKey: input.key, kid: input.kid,
                  issuer: input.issuer, audience: input.audience, tenantId: query.tenantId, department: 'hr',
                  now: () => input.now * 1000 });
                console.log(JSON.stringify({ body: body.toString(), token, query }));
            """, {"query": query([*self.people, "P-unlinked"]), "revision": revision, "key": self.private_pem,
                  "kid": KID, "issuer": ISSUER, "audience": AUDIENCE, "now": NOW,
                  "grants": {"hr.attendance": ["P-00"]} if revision == "1.1" else None})
            body = signed["body"].encode()
            response = self.post(body, "Bearer " + signed["token"])
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(self.post(body + b" ", "Bearer " + signed["token"]).status_code, 401)
            checked = node("""
                try {
                  c.validateDepartmentSnapshot(input.snapshot, 'hr', input.query, { allowV11: input.v11 });
                  console.log(JSON.stringify({ ok: true }));
                } catch (error) { console.log(JSON.stringify({ ok: false, error: error.message })); }
            """, {"snapshot": response.json(), "query": signed["query"], "v11": revision == "1.1"})
            self.assertEqual(checked, {"ok": True}, revision)


if __name__ == "__main__":
    unittest.main()
