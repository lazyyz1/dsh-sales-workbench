"""SQLite persistence for the independent workbench and its original files."""

from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
from typing import Literal
from uuid import uuid4

from data_crypto import DataCipher
from storage import Employee, FEISHU_DETAIL_FIELDS, Material, RosterEntry, RosterSync, StorageError, roster_changes


SCHEMA_VERSION = 36
PROTECTED_ONBOARDING_MATERIAL = "受限入职材料"
MIGRATIONS = {1: "local_schema.sql", 2: "local_schema_v2.sql", 3: "local_schema_v3.sql", 4: "local_schema_v4.sql",
              5: "local_schema_v5.sql", 6: "local_schema_v6.sql", 7: "local_schema_v7.sql", 8: "local_schema_v8.sql",
              9: "local_schema_v9.sql", 10: "local_schema_v10.sql", 11: "local_schema_v11.sql",
              12: "local_schema_v12.sql", 13: "local_schema_v13.sql", 14: "local_schema_v14.sql", 15: "local_schema_v15.sql",
              16: "local_schema_v16.sql", 17: "local_schema_v17.sql", 18: "local_schema_v18.sql", 19: "local_schema_v19.sql",
              20: "local_schema_v20.sql", 21: "local_schema_v21.sql", 22: "local_schema_v22.sql", 23: "local_schema_v23.sql",
              24: "local_schema_v24.sql", 25: "local_schema_v25.sql", 26: "local_schema_v26.sql",
              27: "local_schema_v27.sql", 28: "local_schema_v28.sql", 29: "local_schema_v29.sql", 30: "local_schema_v30.sql",
              31: "local_schema_v31.sql", 32: "local_schema_v32.sql",
              33: "local_schema_v33.sql", 34: "local_schema_v34.sql", 35: "local_schema_v35.sql",
              36: "local_schema_v36.sql"}
EMPLOYEE_COLUMNS = "id, profile, revision, hr_decrypt(details) AS details"
TASK_COLUMNS = ("id, title, employee_id, owner_id, due_date, created_at, created_by, "
                "completed_at, completed_by, revision, reminder_kind, due_time")
SQLITE_NOCASE = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
DOCUMENT_COLUMNS = ("id, employee_id, title, category, source, mime_type, saved_by, saved_at, revision, sensitive, "
                    "length(hr_decrypt(contents)) AS size")
TEMPLATE_COLUMNS = "t.id, t.title, t.category, t.usage, t.extension, v.version, v.updated_by, v.updated_at"
TEMPLATE_JOIN = "templates t JOIN template_versions v ON v.template_id = t.id"
LATEST_VERSION = "v.version = (SELECT max(version) FROM template_versions WHERE template_id = t.id)"


@dataclass(frozen=True)
class Actor:
    id: str
    name: str
    maintain_templates: bool = False
    review_employee_imports: bool = False
    view_sensitive: bool = False
    export_sensitive: bool = False
    identity_id: str | None = None
    manage_access: bool = False
    enabled: bool = True
    manage_sync: bool = False
    view_attendance: bool = False
    manage_attendance: bool = False


@dataclass(frozen=True)
class Task:
    id: str
    title: str
    employee_id: str | None
    owner_id: str
    due_date: str
    created_at: str
    created_by: str
    completed_at: str | None = None
    completed_by: str | None = None
    revision: int = 1
    reminder_kind: str | None = None
    due_time: str | None = None


@dataclass(frozen=True)
class Template:
    id: str
    title: str
    category: str
    usage: str
    extension: str
    updated_at: str
    updated_by: str
    version: int


@dataclass(frozen=True)
class FileDraft:
    title: str
    category: str
    mime_type: str
    contents: bytes
    employee_id: str | None = None
    source: str = "办公资料"
    sensitive: bool = False

    @property
    def dedupe_key(self) -> str:
        scope = f"employee\0{self.employee_id}" if self.employee_id else f"office\0{self.title}"
        if self.sensitive:
            scope += "\0sensitive"
        return sha256(scope.encode() + b"\0" + self.contents).hexdigest()


class MissingRecord(Exception):
    """The row is absent, inaccessible for this scope, or voided."""


class StaleRecord(Exception):
    """Another operation has changed the row since the caller read it."""


class AccessDenied(Exception):
    """The current account lacks permission for the requested document operation."""


def is_employee_contract(category: str) -> bool:
    """Recognize the contract category and historical contract attachment labels."""
    return "合同" in category


def can_read_employee_material(actor: Actor | None, category: str, *, sensitive: bool = False) -> bool:
    """Use the sensitive-data grant for explicitly protected documents and restricted categories."""
    if sensitive:
        return actor is not None and actor.view_sensitive
    protected = is_employee_contract(category) or category == PROTECTED_ONBOARDING_MATERIAL
    return actor is None or actor.identity_id is None or actor.view_sensitive or not protected


class InvalidCategory(Exception):
    """The selected category does not belong to the document's scope."""


def now_text() -> str:
    return datetime.now(UTC).isoformat()


def record_audit(db: sqlite3.Connection, actor: Actor, action: str, entity_id: str, title: str, details: dict) -> None:
    db.execute("INSERT INTO audit(action, entity_id, title, actor_id, actor_name, at, details) VALUES (?, ?, ?, ?, ?, ?, ?)",
               (action, entity_id, title, actor.identity_id or actor.id, actor.name, now_text(), json.dumps(details, ensure_ascii=False)))


def material_record(row: sqlite3.Row) -> Material:
    fields = dict(row)
    fields["saved_at"] = datetime.fromisoformat(fields["saved_at"])
    fields["sensitive"] = bool(fields["sensitive"])
    return Material(**fields, file_token=fields["id"])


def employee_rows(db: sqlite3.Connection, scope: Literal["active", "voided", "all"] = "active") -> list[Employee]:
    """Read operational employees, or include archived identities for authorized queries and matching."""
    clause = {"active": "WHERE voided_at IS NULL", "voided": "WHERE voided_at IS NOT NULL", "all": ""}[scope]
    return [employee_record(row) for row in db.execute(f"SELECT {EMPLOYEE_COLUMNS} FROM employees {clause} ORDER BY number")]


def employee_record(row: sqlite3.Row) -> Employee:
    return Employee(**json.loads(row["profile"]), id=row["id"], revision=row["revision"], details=json.loads(row["details"]))


def employee_profile(employee: Employee) -> str:
    profile = asdict(employee)
    del profile["id"]
    del profile["revision"]
    del profile["details"]
    return json.dumps(profile, ensure_ascii=False)


def employee_number_key(number: str) -> str:
    """Match the employee table's SQLite NOCASE uniqueness rule."""
    return number.translate(SQLITE_NOCASE)


def merge_employee_details(current: dict[str, str | int], patch: dict[str, str | int | None]) -> dict[str, str | int]:
    """Apply supplied detail values and remove fields explicitly cleared."""
    return {key: value for key, value in {**current, **patch}.items() if value not in (None, "")}


def insert_employee(db: sqlite3.Connection, profile: RosterEntry, actor: Actor,
                    details: dict[str, str | int] | None = None) -> Employee:
    found = db.execute("SELECT voided_at FROM employees WHERE number = ? COLLATE NOCASE", (profile.number,)).fetchone()
    if found and found["voided_at"]:
        raise StaleRecord("该工号有已作废档案，请先核对并恢复原档案")
    if found:
        raise StaleRecord("该工号已存在，请在员工档案中查找")
    employee = Employee(**asdict(profile), id=uuid4().hex, details=details or {})
    db.execute("INSERT INTO employees(id, number, profile, details, managed_locally) VALUES (?, ?, ?, hr_encrypt(?), 1)",
               (employee.id, employee.number, employee_profile(employee), json.dumps(employee.details, ensure_ascii=False)))
    record_audit(db, actor, "employee.add", employee.id, employee.name,
                 {"number": employee.number, "department": employee.department, "job": employee.job, "status": employee.status})
    return employee


def update_employee(db: sqlite3.Connection, employee_id: str, revision: int, *, fields: dict[str, str],
                    details: dict[str, str | int | None], actor: Actor) -> Employee:
    row = db.execute(f"SELECT {EMPLOYEE_COLUMNS}, voided_at FROM employees WHERE id = ?", (employee_id,)).fetchone()
    if row is None:
        raise MissingRecord
    if row["voided_at"]:
        raise StaleRecord("请先恢复这份员工档案，再修改资料")
    employee = employee_record(row)
    if employee.revision != revision:
        raise StaleRecord("这份员工档案已更新，请刷新后重试")
    linked = db.execute('SELECT 1 FROM roster_links WHERE employee_id=?', (employee_id,)).fetchone()
    if linked and (
        any(getattr(employee, key) != value for key, value in fields.items())
        or any((details[key] or "") != employee.details.get(key, "") for key in FEISHU_DETAIL_FIELDS.intersection(details))
    ):
        raise StaleRecord('这位员工的基本信息由飞书维护，请在飞书修改后同步；可继续修改本地补充资料')
    changes = {key: {"before": getattr(employee, key), "after": value}
               for key, value in fields.items() if getattr(employee, key) != value}
    updated_details = merge_employee_details(employee.details, details)
    if updated_details != employee.details:
        changes["details"] = "已更新"
    if not changes:
        return employee
    updated = replace(employee, **fields, details=updated_details, revision=revision + 1)
    db.execute("UPDATE employees SET profile = ?, details = hr_encrypt(?), revision = ?, managed_locally = 1 WHERE id = ?",
               (employee_profile(updated), json.dumps(updated.details, ensure_ascii=False), updated.revision, employee_id))
    record_audit(db, actor, "employee.edit", employee_id, updated.name, {"number": updated.number, **changes})
    return updated


def apply_migration(db: sqlite3.Connection, script: str) -> None:
    statement = ""
    for line in script.splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            db.execute(statement)
            statement = ""
    if statement.strip():
        raise StorageError("Incomplete local workbench migration statement")


class LocalStore:
    """Commit record changes, file contents and their audit entries together."""

    def __init__(self, path: Path):
        self.path = path
        self.cipher = DataCipher(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection(write=True) as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if not 0 <= version <= SCHEMA_VERSION:
                raise StorageError(f"Unsupported local workbench schema version: {version}")
            for next_version in range(version + 1, SCHEMA_VERSION + 1):
                script = Path(__file__).with_name(MIGRATIONS[next_version]).read_text(encoding="utf-8")
                apply_migration(db, script)
                db.execute(f"PRAGMA user_version = {next_version}")
            marker = db.execute("SELECT value FROM workbench_settings WHERE key = 'encryption_check'").fetchone()
            if marker:
                if self.cipher.decrypt(marker[0]) != 'hr-workbench':
                    raise StorageError('Invalid encryption key check')
            else:
                self._encrypt_existing(db)
                db.execute("INSERT INTO workbench_settings VALUES ('encryption_check', ?)", (self.cipher.encrypt('hr-workbench'),))
        if not marker:
            with closing(sqlite3.connect(self.path)) as compact:
                compact.execute('PRAGMA secure_delete = ON')
                compact.execute('VACUUM')

    def _encrypt_existing(self, db: sqlite3.Connection) -> None:
        """Encrypt existing payloads and enforce encryption on every subsequent write."""
        for table, column in (('employees', 'details'), ('employee_imports', 'plan'),
                              ('documents', 'contents'), ('template_versions', 'contents')):
            db.execute(f'UPDATE {table} SET {column} = hr_encrypt({column})')
            for event in ('INSERT', 'UPDATE OF ' + column):
                suffix = 'insert' if event == 'INSERT' else 'update'
                db.execute(f"""CREATE TRIGGER encrypt_{table}_{suffix} AFTER {event} ON {table}
                    WHEN typeof(NEW.{column}) != 'blob' OR substr(NEW.{column}, 1, 9) != X'48524352595054313a'
                    BEGIN UPDATE {table} SET {column} = hr_encrypt(NEW.{column}) WHERE rowid = NEW.rowid; END""")

    @contextmanager
    def connection(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        db = None
        try:
            db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
            db.row_factory = sqlite3.Row
            self.cipher.install(db)
            db.execute('PRAGMA secure_delete = ON')
            db.execute('PRAGMA temp_store = MEMORY')
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
            db.commit()
        except sqlite3.Error as error:
            raise StorageError(f"SQLite workbench operation failed: {type(error).__name__}") from error
        finally:
            if db is not None:
                db.close()

    def seed(self, employees: list[Employee], files: list[FileDraft], tasks: list[Task],
             templates: list[tuple[Template, bytes]], actor: Actor) -> None:
        with self.connection(write=True) as db:
            if db.execute("SELECT 1 FROM workbench_settings WHERE key = 'seeded'").fetchone():
                return
            for employee in employees:
                db.execute("INSERT INTO employees(id, number, profile) VALUES (?, ?, ?)",
                           (employee.id, employee.number, employee_profile(employee)))
            for file in files:
                self._insert_file(db, file, actor)
            for task in tasks:
                insert_task(db, task)
            for template, contents in templates:
                db.execute("INSERT INTO templates VALUES (?, ?, ?, ?, ?)",
                           (template.id, template.title, template.category, template.usage, template.extension))
                db.execute("INSERT INTO template_versions VALUES (?, ?, ?, ?, hr_encrypt(?))",
                           (template.id, template.version, template.updated_by, template.updated_at, contents))
            db.execute("INSERT INTO workbench_settings VALUES ('seeded', ?), ('last_synced_at', ?)", (now_text(), now_text()))

    def is_seeded(self) -> bool:
        with self.connection() as db:
            return db.execute("SELECT 1 FROM workbench_settings WHERE key = 'seeded'").fetchone() is not None

    def employees(self) -> list[Employee]:
        with self.connection() as db:
            return employee_rows(db)

    def add_employee(self, profile: RosterEntry, actor: Actor, details: dict[str, str | int] | None = None) -> Employee:
        with self.connection(write=True) as db:
            return insert_employee(db, profile, actor, details)

    def edit_employee(self, employee_id: str, revision: int, *, fields: dict[str, str],
                      details: dict[str, str | int | None], actor: Actor) -> Employee:
        with self.connection(write=True) as db:
            return update_employee(db, employee_id, revision, fields=fields, details=details, actor=actor)

    def sync_roster(self, roster: list[RosterEntry], actor: Actor) -> RosterSync:
        with self.connection(write=True) as db:
            employees = {employee.id: employee for employee in employee_rows(db, "all")}
            managed = {employee_number_key(row["number"]) for row in db.execute("SELECT number FROM employees WHERE managed_locally = 1")}
            source_roster = [entry for entry in roster if employee_number_key(entry.number) not in managed]
            changes, unchanged = roster_changes(list(employees.values()), source_roster)
            unchanged += len(roster) - len(source_roster)
            created = 0
            for record_id, fields in changes:
                if record_id is None:
                    db.execute("INSERT INTO employees(id, number, profile) VALUES (?, ?, ?)",
                               (uuid4().hex, fields["number"], json.dumps(fields, ensure_ascii=False)))
                    created += 1
                else:
                    updated = replace(employees[record_id], **fields)
                    db.execute("UPDATE employees SET profile = ?, revision = revision + 1 WHERE id = ?", (employee_profile(updated), record_id))
            result = RosterSync(created, len(changes) - created, unchanged)
            if roster:
                db.execute("UPDATE workbench_settings SET value = ? WHERE key = 'last_synced_at'", (now_text(),))
                record_audit(db, actor, "roster.sync", "roster", "同步样例花名册", asdict(result))
            return result

    def last_synced_at(self) -> str:
        with self.connection() as db:
            return db.execute("SELECT value FROM workbench_settings WHERE key = 'last_synced_at'").fetchone()[0]

    def documents(self, employee_id: str | None) -> list[Material]:
        with self.connection() as db:
            return [material_record(row) for row in db.execute(
                f"SELECT {DOCUMENT_COLUMNS} FROM documents WHERE employee_id IS ? AND voided_at IS NULL ORDER BY saved_at DESC, id",
                (employee_id,),
            )]

    def library_documents(self, *, archived: bool = False) -> list[Material]:
        """Read originals in the requested library view."""
        with self.connection() as db:
            return library_document_rows(db, archived=archived)

    def file(self, employee_id: str | None, document_id: str, *, actor: Actor | None = None) -> tuple[Material, bytes]:
        """Read an original under the same document revision as its access check."""
        with self.connection() as db:
            row = db.execute("""SELECT category,sensitive FROM documents
                                WHERE id = ? AND employee_id IS ? AND voided_at IS NULL""",
                             (document_id, employee_id)).fetchone()
            if row is None:
                raise MissingRecord
            if employee_id is not None and not can_read_employee_material(actor, row["category"], sensitive=row["sensitive"]):
                raise AccessDenied
            row = db.execute(f"SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id = ?", (document_id,)).fetchone()
            contents = db.execute("SELECT hr_decrypt(contents) FROM documents WHERE id = ?", (document_id,)).fetchone()[0]
            return material_record(row), contents

    def _insert_file(self, db: sqlite3.Connection, draft: FileDraft, actor: Actor) -> Material:
        document_id = uuid4().hex
        db.execute("""INSERT INTO documents(id, employee_id, dedupe_key, title, category, source, mime_type, saved_by, saved_at, contents, sensitive)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, hr_encrypt(?), ?)""",
                   (document_id, draft.employee_id, draft.dedupe_key, draft.title, draft.category, draft.source, draft.mime_type,
                    actor.name, now_text(), draft.contents, draft.sensitive))
        return material_record(db.execute(f"SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id = ?", (document_id,)).fetchone())

    def add_file(self, draft: FileDraft, actor: Actor) -> tuple[Material, bool]:
        with self.connection(write=True) as db:
            return self.archive_file(db, draft, actor, action="file.upload")

    def archive_file(self, db: sqlite3.Connection, draft: FileDraft, actor: Actor, *, action: str,
                     details: dict | None = None) -> tuple[Material, bool]:
        """Archive original bytes and audit within the caller's write transaction."""
        require_active_employee(db, draft.employee_id)
        if draft.employee_id is not None and not can_read_employee_material(actor, draft.category, sensitive=draft.sensitive):
            raise AccessDenied
        row = db.execute(f"SELECT {DOCUMENT_COLUMNS} FROM documents WHERE dedupe_key = ? AND voided_at IS NULL", (draft.dedupe_key,)).fetchone()
        if row is not None:
            if draft.employee_id is not None and not can_read_employee_material(actor, row["category"], sensitive=row["sensitive"]):
                raise AccessDenied
            return material_record(row), True
        item = self._insert_file(db, draft, actor)
        record_audit(db, actor, action, item.id, item.title,
                     {"category": item.category, "employee_id": item.employee_id, **(details or {})})
        return item, False

    def file_category(self, document_id: str, revision: int, actor: Actor, category: str,
                      employee_categories: tuple[str, ...], office_categories: tuple[str, ...]) -> None:
        with self.connection(write=True) as db:
            item = editable_file(db, document_id, revision, actor)
            if category not in (employee_categories if item.employee_id else office_categories):
                raise InvalidCategory
            if item.employee_id is not None and not can_read_employee_material(actor, category):
                raise AccessDenied
            if item.category != category:
                db.execute("UPDATE documents SET category = ?, revision = revision + 1 WHERE id = ?", (category, item.id))
                record_audit(db, actor, "file.category", item.id, item.title,
                             {"category": {"before": item.category, "after": category}, "employee_id": item.employee_id})

    def void_file(self, document_id: str, revision: int, actor: Actor, reason: str) -> None:
        with self.connection(write=True) as db:
            change_file_void_state(db, document_id, revision, actor, reason, restore=False)

    def restore_file(self, document_id: str, revision: int, actor: Actor) -> None:
        """Restore an archived original at its reviewed revision."""
        with self.connection(write=True) as db:
            change_file_void_state(db, document_id, revision, actor, "", restore=True)

    def delete_voided_file(self, document_id: str, revision: int, actor: Actor) -> None:
        """Permanently remove the selected voided revision and retain its audit history."""
        if not actor.review_employee_imports:
            raise AccessDenied
        with self.connection(write=True) as db:
            item = editable_file(db, document_id, revision, actor, voided=True)
            db.execute("DELETE FROM documents WHERE id=?", (item.id,))
            record_audit(db, actor, "file.delete", item.id, item.title, {
                "employee_id": item.employee_id, "category": item.category,
                "status": {"before": "已作废", "after": "已删除"},
            })

    def tasks(self) -> list[Task]:
        with self.connection() as db:
            return task_rows(db)

    def add_task(self, task: Task, actor: Actor) -> Task:
        with self.connection(write=True) as db:
            return add_task_row(db, task, actor)

    def edit_task(self, task_id: str, revision: int, actor: Actor, fields: dict) -> Task:
        with self.connection(write=True) as db:
            return edit_task_row(db, task_id, revision, actor, fields)

    def delete_task(self, task_id: str, revision: int, actor: Actor) -> None:
        """Hide a manual task at its confirmed revision and record the deletion once."""
        with self.connection(write=True) as db:
            delete_task_row(db, task_id, revision, actor)

    def complete_task(self, task_id: str, actor: Actor) -> Task:
        return self.complete_tasks([task_id], actor)[0]

    def reopen_task(self, task_id: str, revision: int, actor: Actor) -> Task:
        with self.connection(write=True) as db:
            return reopen_task_row(db, task_id, revision, actor)

    def complete_tasks(self, task_ids: list[str], actor: Actor) -> list[Task]:
        """Complete manual tasks together and keep retries idempotent."""
        with self.connection(write=True) as db:
            tasks = [require_task(db, task_id) for task_id in dict.fromkeys(task_ids)]
            return complete_task_rows(db, tasks, actor)

    def templates(self) -> list[Template]:
        with self.connection() as db:
            return [Template(**row) for row in db.execute(f"SELECT {TEMPLATE_COLUMNS} FROM {TEMPLATE_JOIN} WHERE {LATEST_VERSION} ORDER BY t.rowid")]

    def template_versions(self, template_id: str) -> list[Template]:
        with self.connection() as db:
            rows = db.execute(f"SELECT {TEMPLATE_COLUMNS} FROM {TEMPLATE_JOIN} WHERE t.id = ? ORDER BY v.version DESC", (template_id,)).fetchall()
            if not rows:
                raise MissingRecord
            return [Template(**row) for row in rows]

    def template_file(self, template_id: str, version: int | None) -> tuple[Template, bytes]:
        with self.connection() as db:
            return read_template_file(db, template_id, version)

    def add_template(self, db: sqlite3.Connection, item: Template, contents: bytes, actor: Actor) -> Template:
        """Register the first version and its audit entry within the caller's write transaction."""
        if db.execute("SELECT 1 FROM templates WHERE id = ? OR (category = ? AND title = ? COLLATE NOCASE)",
                      (item.id, item.category, item.title)).fetchone():
            raise StaleRecord("同分类已有同名模板，或该证明已配置。请在模板卡片中上传新版本。")
        db.execute("INSERT INTO templates VALUES (?, ?, ?, ?, ?)",
                   (item.id, item.title, item.category, item.usage, item.extension))
        db.execute("INSERT INTO template_versions VALUES (?, ?, ?, ?, hr_encrypt(?))",
                   (item.id, item.version, item.updated_by, item.updated_at, contents))
        record_audit(db, actor, "template.add", item.id, item.title, {"category": item.category, "version": item.version})
        return item

    def replace_template(self, template_id: str, version: int, contents: bytes, actor: Actor) -> Template:
        with self.connection(write=True) as db:
            return append_template_version(db, template_id, version, contents, actor)

    def audit(self, query: str = "", employee_id: str | None = None, offset: int = 0, limit: int = 200) -> list[dict]:
        """Read the latest matching events, optionally scoped to an employee, newest first."""
        where, arguments = audit_filter(query, employee_id)
        with self.connection() as db:
            rows = db.execute(f"SELECT * FROM audit WHERE {where} ORDER BY id DESC LIMIT ? OFFSET ?", (*arguments, limit, offset))
            return [{**row, "details": json.loads(row["details"])} for row in rows]

    def audit_count(self, query: str = "", employee_id: str | None = None) -> int:
        """Count the events `audit` would page through."""
        where, arguments = audit_filter(query, employee_id)
        with self.connection() as db:
            return db.execute(f"SELECT count(*) AS total FROM audit WHERE {where}", arguments).fetchone()["total"]


def library_document_rows(db: sqlite3.Connection, *, archived: bool) -> list[Material]:
    """Read a library view in the caller's transaction."""
    return [material_record(row) for row in db.execute(
        f"SELECT {DOCUMENT_COLUMNS} FROM documents WHERE (voided_at IS NOT NULL)=? ORDER BY saved_at DESC, id", (archived,),
    )]


def audit_filter(query: str, employee_id: str | None) -> tuple[str, tuple]:
    """The shared WHERE clause of the history reads: text in the title or person, and optionally one employee."""
    employees = """
          AND (entity_id = ? OR json_extract(details, '$.employee_id') = ?
               OR json_extract(details, '$.employee_id.before') = ? OR json_extract(details, '$.employee_id.after') = ?
               OR entity_id IN (SELECT id FROM tasks WHERE employee_id = ?))
    """ if employee_id is not None else ""
    arguments = (query, query, *((employee_id,) * 5 if employee_id is not None else ()))
    return f"(instr(lower(title), lower(?)) > 0 OR instr(lower(actor_name), lower(?)) > 0) {employees}", arguments


def editable_file(db: sqlite3.Connection, document_id: str, revision: int, actor: Actor, *, voided: bool = False) -> Material:
    row = db.execute(f"SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id = ? AND (voided_at IS NOT NULL) = ?",
                     (document_id, voided)).fetchone()
    if row is None:
        raise MissingRecord
    item = material_record(row)
    require_active_employee(db, item.employee_id)
    if item.employee_id is None and not actor.maintain_templates:
        raise AccessDenied
    if item.employee_id is not None and not can_read_employee_material(actor, item.category, sensitive=item.sensitive):
        raise AccessDenied
    if item.revision != revision:
        raise StaleRecord("这份资料已更新，请刷新资料库后重试")
    return item


def change_file_void_state(db: sqlite3.Connection, document_id: str, revision: int, actor: Actor, reason: str, *, restore: bool) -> Material:
    """Change visibility of the same original and audit within the caller's transaction."""
    item = editable_file(db, document_id, revision, actor, voided=restore)
    if restore and db.execute("""SELECT 1 FROM documents WHERE voided_at IS NULL
                               AND dedupe_key=(SELECT dedupe_key FROM documents WHERE id=?)""", (item.id,)).fetchone():
        raise StaleRecord("已有同一份有效原件，请先在资料库核对重复资料")
    before, after = ('已作废', '有效') if restore else ('有效', '已作废')
    db.execute("UPDATE documents SET voided_at = ?, revision = revision + 1 WHERE id = ?",
               (None if restore else now_text(), item.id))
    details = {"employee_id": item.employee_id, "status": {"before": before, "after": after}}
    if reason:
        details["reason"] = reason
    record_audit(db, actor, "file.restore" if restore else "file.void", item.id, item.title, details)
    return item


def insert_task(db: sqlite3.Connection, task: Task) -> None:
    db.execute("""INSERT INTO tasks(id, title, employee_id, owner_id, due_date, created_at, created_by,
                                    completed_at, completed_by, revision, reminder_kind, due_time)
                  VALUES (:id, :title, :employee_id, :owner_id, :due_date, :created_at, :created_by,
                          :completed_at, :completed_by, :revision, :reminder_kind, :due_time)""", asdict(task))


def task_rows(db: sqlite3.Connection) -> list[Task]:
    return [Task(**row) for row in db.execute(f"""SELECT {TASK_COLUMNS} FROM tasks WHERE deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM employees WHERE id=tasks.employee_id AND voided_at IS NOT NULL)
        ORDER BY due_date, id""")]


def add_task_row(db: sqlite3.Connection, task: Task, actor: Actor) -> Task:
    """Apply add task and its audit in the caller's transaction."""
    require_active_employee(db, task.employee_id)
    row = db.execute(f"SELECT {TASK_COLUMNS}, deleted_at FROM tasks WHERE id = ?", (task.id,)).fetchone()
    if row is not None:
        values = dict(row)
        if values.pop("deleted_at") is not None:
            raise StaleRecord("这条待办已删除")
        existing = Task(**values)
        if replace(existing, created_at=task.created_at, completed_at=None, completed_by=None, revision=1) != task:
            raise StaleRecord("本次待办已保存，请刷新后查看")
        return existing
    insert_task(db, task)
    record_audit(db, actor, "task.add", task.id, task.title, {"owner_id": task.owner_id, "due_date": task.due_date, "employee_id": task.employee_id})
    return task


def edit_task_row(db: sqlite3.Connection, task_id: str, revision: int, actor: Actor, fields: dict) -> Task:
    """Apply edit task and its audit in the caller's transaction."""
    task = require_task(db, task_id)
    if task.reminder_kind:
        raise StaleRecord("请在员工档案更新合同或转正信息，系统会更新这条提醒")
    if task.completed_at:
        raise StaleRecord("该事项已完成，请刷新待办")
    if task.revision != revision:
        raise StaleRecord("这条待办已更新，请刷新后重试")
    differences = {field: {"before": getattr(task, field), "after": value} for field, value in fields.items()
                   if getattr(task, field) != value}
    if not differences:
        return task
    updated = replace(task, **fields, revision=revision + 1)
    require_active_employee(db, updated.employee_id)
    db.execute("UPDATE tasks SET title = ?, employee_id = ?, owner_id = ?, due_date = ?, due_time = ?, revision = ? WHERE id = ?",
               (updated.title, updated.employee_id, updated.owner_id, updated.due_date, updated.due_time,
                updated.revision, task.id))
    record_audit(db, actor, "task.edit", task.id, updated.title, differences)
    return updated


def delete_task_row(db: sqlite3.Connection, task_id: str, revision: int, actor: Actor) -> None:
    """Apply delete task and its audit in the caller's transaction."""
    row = db.execute("SELECT title, reminder_kind, revision, deleted_at, employee_id FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if row is None:
        raise MissingRecord
    require_active_employee(db, row["employee_id"])
    if row["reminder_kind"]:
        raise StaleRecord("自动提醒由员工档案维护")
    if row["deleted_at"] is not None:
        if row["revision"] == revision + 1:
            return
        raise MissingRecord
    if row["revision"] != revision:
        raise StaleRecord("这条待办已更新，请刷新后重试")
    db.execute("UPDATE tasks SET deleted_at = ?, revision = revision + 1 WHERE id = ?", (now_text(), task_id))
    record_audit(db, actor, "task.delete", task_id, row["title"], {})


def reopen_task_row(db: sqlite3.Connection, task_id: str, revision: int, actor: Actor) -> Task:
    """Apply reopen task and its audit in the caller's transaction."""
    task = require_task(db, task_id)
    if task.reminder_kind:
        raise StaleRecord("自动提醒由员工档案维护")
    if task.revision != revision:
        raise StaleRecord("这条安排已更新，请刷新后核对")
    if task.completed_at is None:
        return task
    db.execute("UPDATE tasks SET completed_at=NULL, completed_by=NULL, revision=revision+1 WHERE id=?", (task_id,))
    record_audit(db, actor, "task.reopen", task.id, task.title, {})
    return require_task(db, task_id)


def complete_task_rows(db: sqlite3.Connection, tasks: list[Task], actor: Actor, *, review_id: str | None = None) -> list[Task]:
    """Complete and audit manual tasks in the caller's transaction."""
    if any(task.reminder_kind for task in tasks):
        raise StaleRecord("请在员工档案更新合同或转正信息，系统会解除这条提醒")
    completed = []
    timestamp = now_text()
    details = {} if review_id is None else {"review_id": review_id}
    for task in tasks:
        if task.completed_at:
            completed.append(task)
            continue
        item = replace(task, completed_at=timestamp, completed_by=actor.name, revision=task.revision + 1)
        db.execute("UPDATE tasks SET completed_at = ?, completed_by = ?, revision = ? WHERE id = ?",
                   (item.completed_at, item.completed_by, item.revision, item.id))
        record_audit(db, actor, "task.complete", item.id, item.title, details)
        completed.append(item)
    return completed


def require_task(db: sqlite3.Connection, task_id: str) -> Task:
    row = db.execute(f"SELECT {TASK_COLUMNS} FROM tasks WHERE id = ? AND deleted_at IS NULL", (task_id,)).fetchone()
    if row is None:
        raise MissingRecord
    require_active_employee(db, row["employee_id"])
    return Task(**row)


def require_active_employee(db: sqlite3.Connection, employee_id: str | None) -> None:
    if employee_id and not db.execute("SELECT 1 FROM employees WHERE id=? AND voided_at IS NULL", (employee_id,)).fetchone():
        raise StaleRecord("员工档案已作废或无法访问，请核对档案状态")


def require_template(db: sqlite3.Connection, template_id: str, version: int | None = None) -> Template:
    query = f"SELECT {TEMPLATE_COLUMNS} FROM {TEMPLATE_JOIN} WHERE t.id = ?"
    row = db.execute(f"{query} ORDER BY v.version DESC LIMIT 1", (template_id,)).fetchone() if version is None else db.execute(
        f"{query} AND v.version = ?", (template_id, version),
    ).fetchone()
    if row is None:
        raise MissingRecord
    return Template(**row)


def append_template_version(db: sqlite3.Connection, template_id: str, version: int, contents: bytes, actor: Actor) -> Template:
    """Append to the exact reviewed template within the caller's write transaction."""
    item = require_template(db, template_id)
    if item.version != version:
        raise StaleRecord("模板已更新，请刷新模板库后重新选择")
    updated = replace(item, version=version + 1, updated_by=actor.name, updated_at=now_text())
    db.execute("INSERT INTO template_versions VALUES (?, ?, ?, ?, hr_encrypt(?))",
               (template_id, updated.version, updated.updated_by, updated.updated_at, contents))
    record_audit(db, actor, "template.replace", template_id, item.title, {"version": {"before": version, "after": updated.version}})
    return updated


def read_template_file(db: sqlite3.Connection, template_id: str, version: int | None = None) -> tuple[Template, bytes]:
    """Read metadata and original bytes from the caller's SQLite snapshot."""
    item = require_template(db, template_id, version)
    contents = db.execute("SELECT hr_decrypt(contents) FROM template_versions WHERE template_id = ? AND version = ?",
                          (item.id, item.version)).fetchone()[0]
    return item, contents
