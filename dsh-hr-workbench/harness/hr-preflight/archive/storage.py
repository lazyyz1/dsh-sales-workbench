"""Storage for employee archive records and their original PDFs."""

from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime
from typing import Protocol
from uuid import uuid4


ON_ROLL_STATUSES = frozenset(("在职", "试用期", "待离职"))
FEISHU_DETAIL_FIELDS = frozenset(("mobile",))


@dataclass(frozen=True)
class RosterEntry:
    name: str
    number: str
    department: str | None
    job: str = ""
    status: str = ""
    hire_date: str = ""
    last_day: str = ""
    manager: str = ""
    employment_type: str = ""
    work_location: str = ""
    email: str = ""


@dataclass(frozen=True)
class Employee(RosterEntry):
    department: str
    id: str = field(kw_only=True)
    revision: int = field(default=1, kw_only=True)
    details: dict[str, str | int] = field(default_factory=dict, kw_only=True)


@dataclass(frozen=True)
class RosterSync:
    created: int
    updated: int
    unchanged: int


@dataclass(frozen=True)
class Material:
    id: str
    employee_id: str | None
    title: str
    category: str
    saved_at: datetime
    size: int
    file_token: str
    download_extra: str | None = None
    saved_by: str = ""
    mime_type: str = "application/pdf"
    revision: int = 1
    source: str = "补充归档"
    sensitive: bool = False


class StorageError(Exception):
    """The operation could not be verified against the selected archive."""


class FeishuApiError(StorageError):
    """An OpenAPI error whose Feishu code can be handled by its caller."""

    def __init__(self, operation: str, code: int | str | None):
        self.feishu_code = code
        super().__init__(f"{operation}: Feishu rejected the request ({code})")


class RosterConflict(Exception):
    """The roster has missing or ambiguous employee numbers."""


def roster_changes(employees: list[Employee], roster: list[RosterEntry]) -> tuple[list[tuple[str | None, dict[str, str]]], int]:
    """Resolve all matches before any write. An absent employee never implies departure."""
    def index(rows):
        result = {}
        for row in rows:
            if not row.number or row.number in result:
                raise RosterConflict("花名册有空白或重复工号，请核对后再同步")
            result[row.number] = row
        return result

    existing = index(employees)
    changes = []
    unchanged = 0
    for number, entry in index(roster).items():
        employee = existing.get(number)
        values = {key: value for key, value in asdict(entry).items() if value is not None}
        if employee is None:
            changes.append((None, {"department": "", **values}))
            continue
        patch = {key: value for key, value in values.items() if getattr(employee, key) != value}
        if patch:
            changes.append((employee.id, patch))
            continue
        unchanged += 1
    return changes, unchanged


class ArchiveStorage(Protocol):
    """Only returns committed materials with an available attachment."""

    def employees(self) -> list[Employee]: ...

    def sync_roster(self, roster: list[RosterEntry]) -> RosterSync: ...

    def materials(self, employee_id: str) -> list[Material]: ...

    def get(self, employee_id: str, material_id: str) -> Material | None: ...

    def save(
        self, employee_id: str, archive_key: str, title: str, category: str, contents: bytes
    ) -> tuple[Material, bool]: ...

    def read(self, material: Material) -> bytes: ...


class DemoStorage:
    """In-memory archive for synthetic data on a loopback preview."""

    def __init__(self) -> None:
        self._employees = [
            Employee("林晨", "TEST-001", "行政部", id="recDemoA"),
            Employee("林晨", "TEST-002", "运营部", id="recDemoB"),
        ]
        self._materials: dict[str, Material] = {}
        self._contents: dict[str, bytes] = {}

    def employees(self) -> list[Employee]:
        return sorted(self._employees, key=lambda employee: employee.number)

    def sync_roster(self, roster: list[RosterEntry]) -> RosterSync:
        changes, unchanged = roster_changes(self._employees, roster)
        created = sum(record_id is None for record_id, _ in changes)
        employees = {entry.id: entry for entry in self._employees}
        for record_id, fields in changes:
            if record_id is None:
                record_id = f"recDemo{uuid4().hex}"
                employees[record_id] = Employee(**fields, id=record_id)
            else:
                employees[record_id] = replace(employees[record_id], **fields)
        self._employees = list(employees.values())
        return RosterSync(created, len(changes) - created, unchanged)

    def materials(self, employee_id: str) -> list[Material]:
        return [item for item in self._materials.values() if item.employee_id == employee_id]

    def get(self, employee_id: str, material_id: str) -> Material | None:
        item = self._materials.get(material_id)
        return item if item and item.employee_id == employee_id else None

    def save(
        self, employee_id: str, archive_key: str, title: str, category: str, contents: bytes, *,
        saved_by: str = "", mime_type: str = "application/pdf",
    ) -> tuple[Material, bool]:
        existing = self.get(employee_id, archive_key)
        if existing:
            return existing, True
        item = Material(archive_key, employee_id, title, category, datetime.now(UTC), len(contents), archive_key,
                        saved_by=saved_by, mime_type=mime_type)
        self._contents[item.id] = contents
        self._materials[item.id] = item
        return item, False

    def read(self, material: Material) -> bytes:
        return self._contents[material.id]
