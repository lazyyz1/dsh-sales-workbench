"""Read the Feishu HR Standard directory and its original attachments."""

from collections import Counter
from dataclasses import dataclass, field
from hashlib import sha256
import json
from mimetypes import guess_type
import os
import re
from threading import Lock
from time import monotonic

from storage import FeishuApiError, RosterConflict, RosterEntry, StorageError


DIRECTORY_PATH = "/open-apis/ehr/v1/employees"
ATTACHMENT_PATH = "/open-apis/ehr/v1/attachments/"
DEPARTMENT_PATH = "/open-apis/contact/v3/departments/"
STATUSES = {1: "待入职", 2: "在职", 3: "取消入职", 4: "待离职", 5: "离职"}
ACTIVE_CODES = (2, 4)
EMPLOYMENT_TYPES = {1: "全职", 2: "实习", 3: "顾问", 4: "外包", 5: "承包商"}
ATTACHMENT_FIELDS = {
    "id_photo_po_side": "证件正面", "id_photo_em_side": "证件反面", "id_photo": "证件照",
    "diploma_photo": "学历证书", "graduation_cert": "毕业证书", "cert_of_merit": "荣誉证书",
    "offboarding_file": "离职材料",
}
SAFE_INLINE_TYPES = {"application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"}


@dataclass(frozen=True)
class EhrAttachment:
    id: str
    token: str
    title: str
    category: str
    mime_type: str
    size: int


@dataclass(frozen=True)
class DirectoryAttachments:
    items: tuple[EhrAttachment, ...] = ()
    incomplete: bool = False


@dataclass(frozen=True)
class DirectoryEmployee:
    profile: RosterEntry
    attachments: DirectoryAttachments
    source_user_id: str = ""
    present_fields: frozenset[str] = frozenset()
    mobile: str | None = None


@dataclass(frozen=True)
class DirectorySnapshot:
    entries: dict[str, DirectoryEmployee] = field(default_factory=dict)
    warnings: dict[str, int] = field(default_factory=dict)
    skipped_people: frozenset[str] = field(default_factory=frozenset)
    skipped: int = 0


class FeishuDirectory:
    """Keep a short-lived allowlisted source view separate from the Bitable archive."""

    def __init__(self, transport, source: str, cache_seconds: int = 300, *, pilot_employees: dict[str, str] | None = None, scope: str = "pilot"):
        self.transport = transport
        self.source = source
        self.cache_seconds = cache_seconds
        if scope not in {"pilot", "all"}:
            raise ValueError("Invalid employee source scope")
        self.scope = scope
        self._pilot = _pilot_employee_map(pilot_employees) if source == "feishu" and scope == "pilot" else {}
        self._pilot_numbers = frozenset(self._pilot.values())
        self._lock = Lock()
        self._expires = 0.0
        self._snapshot = DirectorySnapshot()

    @classmethod
    def from_env(cls, *, scope: str | None = None, pilot_employees: dict[str, str] | None = None):
        source = os.environ.get("HR_EHR_MODE", "fixture")
        if source == "fixture":
            from directory_fixture import FixtureDirectoryTransport

            return cls(FixtureDirectoryTransport(), source)
        if source == "feishu":
            try:
                pilot = json.loads(os.environ.get("HR_EHR_PILOT_EMPLOYEES", "null"))
            except ValueError as error:
                raise RuntimeError("HR_EHR_PILOT_EMPLOYEES must be a JSON object") from error
            scope = scope or os.environ.get("HR_EHR_SCOPE", "pilot")
            pilot = _pilot_employee_map(pilot_employees if pilot_employees is not None else pilot) if scope == "pilot" else {}
            from bitable import CliTransport, SdkTransport

            cli = os.environ.get("HR_EHR_LARK_CLI")
            if cli:
                transport = CliTransport(cli, identity="bot", config_dir=os.environ.get("HR_EHR_LARK_CONFIG_DIR"))
            else:
                transport = SdkTransport(os.environ.get("HR_EHR_APP_ID") or os.environ["HR_FEISHU_APP_ID"], os.environ.get("HR_EHR_APP_SECRET") or os.environ["HR_FEISHU_APP_SECRET"])
            return cls(transport, source, pilot_employees=pilot, scope=scope)
        raise RuntimeError("HR_EHR_MODE must be fixture or feishu")

    def snapshot(self, *, refresh: bool = False) -> DirectorySnapshot:
        with self._lock:
            if refresh or monotonic() >= self._expires:
                self._expires = 0
                self._snapshot = self._read_directory()
                self._expires = monotonic() + self.cache_seconds
            return self._snapshot

    def attachments(self, number: str) -> DirectoryAttachments:
        if not self.accepts_employee(number):
            return DirectoryAttachments()
        snapshot = self.snapshot()
        entry = snapshot.entries.get(number)
        return entry.attachments if entry else DirectoryAttachments(incomplete=number in snapshot.skipped_people)

    def accepts_employee(self, number: str) -> bool:
        """Limit the visible archive to the same staff numbers requested in the pilot."""
        return not self._pilot or number in self._pilot_numbers

    def read_attachment(self, attachment: EhrAttachment) -> bytes:
        return self.transport.request("GET", ATTACHMENT_PATH + attachment.token, binary=True)

    def _pages(self):
        query = {"view": "full", "page_size": 100, "user_id_type": "open_id"}
        if self._pilot:
            query["user_ids"] = list(self._pilot)
        seen = set()
        while True:
            data = self.transport.request("GET", DIRECTORY_PATH, query=query.copy())
            if not isinstance(data.get("items"), list) or not isinstance(data.get("has_more"), bool):
                raise StorageError("Feishu HR returned an incomplete employee page")
            yield data["items"]
            if not data["has_more"]:
                return
            cursor = _text(data.get("page_token"))
            if not cursor or cursor in seen:
                raise StorageError("Feishu HR pagination did not advance")
            seen.add(cursor)
            query["page_token"] = cursor

    def active_headcount(self) -> dict:
        """Count distinct staff numbers across the configured Feishu data scope."""
        by_number, pilot_seen, unknown = {}, set(), 0
        for page in self._pages():
            for item in page:
                if not isinstance(item, dict) or not isinstance(item.get("system_fields"), dict):
                    raise StorageError("Feishu HR returned an invalid employee record")
                fields = item["system_fields"]
                number = _text(fields.get("employee_no"))
                if self._pilot:
                    uid = _text(item.get("user_id"))
                    if uid not in self._pilot or (number and number != self._pilot[uid]):
                        raise RosterConflict("飞书返回的人员与试点名单不符")
                    pilot_seen.add(uid)
                status = fields.get("status")
                if not number or type(status) is not int or status not in STATUSES:
                    unknown += 1
                    continue
                by_number.setdefault(number.casefold(), set()).add(status)
        conflicts = sum(len(states) > 1 for states in by_number.values())
        missing = len(self._pilot.keys() - pilot_seen)
        return {
            "count": sum(len(states) == 1 and bool(states.intersection(ACTIVE_CODES)) for states in by_number.values()),
            "complete": not (unknown or conflicts or missing),
            "missing_status_or_number": unknown, "conflicting_numbers": conflicts, "pilot_missing": missing,
        }

    def _read_directory(self) -> DirectorySnapshot:
        entries = {}
        warnings: Counter[str] = Counter()
        skipped_people = set()
        skipped = 0
        department_names: dict[str, str | None] = {"": None}
        seen_users = set()
        seen_numbers = set()
        for page in self._pages():
            for item in page:
                if not isinstance(item, dict) or not isinstance(item.get("system_fields"), dict):
                    raise StorageError("Feishu HR returned an invalid employee record")
                fields = item["system_fields"]
                number = _text(fields.get("employee_no"))
                name = _text(fields.get("name"))
                expected = number
                if self._pilot:
                    user_id = _text(item.get("user_id"))
                    expected = self._pilot.get(user_id)
                    if not expected or user_id in seen_users or (number and number != expected):
                        raise RosterConflict("飞书返回的人员与试点名单不符，请核对联调应用、员工及工号")
                    seen_users.add(user_id)
                if number:
                    if number in seen_numbers:
                        raise RosterConflict("飞书人事存在重复工号，请核对后重试")
                    seen_numbers.add(number)
                if not number or not name:
                    issue = "missing_work_number" if not number else "missing_name"
                    warnings[issue] += 1
                    skipped += 1
                    if expected:
                        skipped_people.add(expected)
                    continue
                field_map = {"name": "name", "number": "employee_no", "department": "department_id",
                             "job": "job", "status": "status", "hire_date": "hire_date", "last_day": "last_day",
                             "manager": "manager", "employment_type": "employee_type", "work_location": "work_location", "email": "email"}
                present = {key for key, source in field_map.items() if source in fields and fields[source] is not None}
                status = fields.get("status")
                if "status" in present:
                    if type(status) is not int or (status != 0 and status not in STATUSES):
                        raise RosterConflict("飞书返回了无法识别的人员状态，请核对源数据")
                    if status == 0:
                        present.remove("status")
                if not isinstance(fields.get("last_day"), str):
                    present.discard("last_day")
                if 'employment_type' in present and fields['employee_type'] not in EMPLOYMENT_TYPES:
                    present.discard('employment_type')
                    warnings['employment_type_unavailable'] += 1
                department_id = _text(fields.get("department_id"))
                if department_id not in department_names:
                    department_names[department_id] = self._department_name(department_id)
                if department_names[department_id] is None:
                    warnings["department_unavailable"] += 1
                    present.discard("department")
                profile = RosterEntry(
                    name=name, number=number, department=department_names[department_id],
                    job=_named(fields.get("job")), status=STATUSES[status] if "status" in present else "",
                    hire_date=_text(fields.get("hire_date")), last_day=_text(fields.get("last_day")),
                    manager=_named(fields.get("manager")),
                    employment_type=EMPLOYMENT_TYPES.get(fields.get("employee_type"), ""),
                    work_location=_named(fields.get("work_location")), email=_text(fields.get("email")),
                )
                attachments = _attachments(number, fields, item.get("custom_fields") or [])
                if attachments.incomplete:
                    warnings["attachments_unavailable"] += 1
                mobile = fields.get("mobile")
                entries[number] = DirectoryEmployee(
                    profile, attachments, _text(item.get("user_id")), frozenset(present),
                    mobile=mobile.strip() if isinstance(mobile, str) else None,
                )
        for user_id in self._pilot.keys() - seen_users:
            skipped_people.add(self._pilot[user_id])
            warnings["employee_not_returned"] += 1
            skipped += 1
        return DirectorySnapshot(entries, dict(warnings), frozenset(skipped_people), skipped)

    def _department_name(self, department_id: str) -> str | None:
        if not re.fullmatch(r"[A-Za-z0-9_-]+", department_id):
            raise StorageError("Feishu HR returned an invalid department ID")
        try:
            department = self.transport.request(
                "GET", DEPARTMENT_PATH + department_id, query={"department_id_type": "open_department_id"},
            )
        except FeishuApiError as error:
            if str(error.feishu_code) == "40004":
                return None
            raise
        return _text((department.get("department") or {}).get("name")) or None


def _pilot_employee_map(value) -> dict[str, str]:
    if not isinstance(value, dict) or not 1 <= len(value) <= 2:
        raise RuntimeError("HR_EHR_PILOT_EMPLOYEES must contain one or two open IDs and their work numbers")
    pilot = {}
    for open_id, number in value.items():
        if not isinstance(open_id, str) or not re.fullmatch(r"ou_[A-Za-z0-9_-]+", open_id) or not _text(number):
            raise RuntimeError("HR_EHR_PILOT_EMPLOYEES requires valid open IDs and nonempty work numbers")
        pilot[open_id] = number.strip()
    if len(set(pilot.values())) != len(pilot):
        raise RuntimeError("HR_EHR_PILOT_EMPLOYEES contains duplicate work numbers")
    return pilot


def _text(value) -> str:
    return value.strip() if isinstance(value, str) else ""


def _named(value) -> str:
    return _text(value.get("name")) if isinstance(value, dict) else ""


def _attachments(number: str, fields: dict, custom_fields: list) -> DirectoryAttachments:
    groups = [(label, fields.get(key) or []) for key, label in ATTACHMENT_FIELDS.items()]
    incomplete = not isinstance(custom_fields, list)
    if incomplete:
        custom_fields = []
    for field in custom_fields:
        if not isinstance(field, dict):
            incomplete = True
            continue
        if field.get("type") != "file" or not field.get("value"):
            continue
        try:
            files = json.loads(field["value"])
        except (TypeError, ValueError):
            incomplete = True
            continue
        groups.append((_text(field.get("label")) or "自定义附件", [files] if isinstance(files, dict) else files))

    attachments = {}
    for label, files in groups:
        if not isinstance(files, list):
            incomplete = True
            continue
        for file in files:
            if not isinstance(file, dict):
                incomplete = True
                continue
            token = _text(file.get("id"))
            if not re.fullmatch(r"[A-Za-z0-9_-]+", token):
                incomplete = True
                continue
            key = sha256(f"{number}\0{token}".encode()).hexdigest()
            title = _text(file.get("name")) or label
            media_type = _text(file.get("mime_type")).lower()
            if media_type not in SAFE_INLINE_TYPES:
                media_type = guess_type(title)[0] or "application/octet-stream"
            size = file.get("size")
            attachments.setdefault(key, EhrAttachment(key, token, title, label, media_type, size if isinstance(size, int) else 0))
    return DirectoryAttachments(tuple(attachments.values()), incomplete)
