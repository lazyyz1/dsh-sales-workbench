"""Link Sales workbench `personId`s to HR employees for the Boss Board.

The Sales workbench exports `GET /sales/team-api/hr-people-map` to `hr_admin` accounts: the active people of the
company tenant with their Feishu `user_id`. HR employees are linked to Feishu by app-scoped `open_id` through the
roster synchronization, so the import first resolves those open_ids to tenant-wide user_ids with the Feishu contact
API, then replaces the tenant's links in one transaction. Employees added by hand have no roster link and stay
unmapped; their Boss Board attendance is `unknown`.

Operators run it on the workbench host with the workbench environment (database, key file and Feishu app):

    python boss_board_links.py import hr-people-map.json --tenant "$HR_BOSS_BOARD_TENANT_ID"
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from typing import Callable, Iterable

from local_store import Actor, LocalStore, now_text, record_audit
from storage import StorageError

CONTACT_BATCH_PATH = "/open-apis/contact/v3/users/batch"
CONTACT_BATCH_SIZE = 50
OPERATOR = Actor("boss-board-import", "老板看板人员映射导入")

Resolver = Callable[[list[str]], dict[str, str]]


@dataclass(frozen=True)
class ImportResult:
    received: int
    linked: int
    without_user_id: int
    unmatched: int
    hr_unresolved: int
    duplicates: int

    def summary(self) -> dict:
        return {"received": self.received, "linked": self.linked, "without_user_id": self.without_user_id,
                "unmatched": self.unmatched, "hr_unresolved": self.hr_unresolved, "duplicates": self.duplicates}


def parse_people_map(payload, tenant_id: str) -> list[tuple[str, str | None]]:
    """Validate the Sales export and return `(personId, feishuUserId)` for its active people."""
    if not isinstance(payload, dict) or payload.get("tenantId") != tenant_id or not isinstance(payload.get("people"), list):
        raise ValueError("人员映射文件的租户与配置不一致，或格式不正确")
    rows = []
    for item in payload["people"]:
        if not isinstance(item, dict) or not isinstance(item.get("personId"), str) or not 0 < len(item["personId"]) <= 128:
            raise ValueError("人员映射文件包含无效的 personId")
        user = item.get("feishuUserId")
        if user is not None and (not isinstance(user, str) or not 0 < len(user) <= 128):
            raise ValueError("人员映射文件包含无效的 feishuUserId")
        if item.get("status", "active") == "active":
            rows.append((item["personId"], user))
    return rows


def feishu_resolver(transport) -> Resolver:
    """Resolve open_ids to user_ids; the app needs the Feishu scope that exposes `user_id`."""
    def resolve(open_ids: list[str]) -> dict[str, str]:
        found = {}
        for start in range(0, len(open_ids), CONTACT_BATCH_SIZE):
            batch = open_ids[start:start + CONTACT_BATCH_SIZE]
            data = transport.request("GET", CONTACT_BATCH_PATH, query={"user_ids": batch, "user_id_type": "open_id"})
            items = data.get("items") if isinstance(data, dict) else None
            if not isinstance(items, list):
                raise StorageError("飞书通讯录返回了不完整的人员列表")
            for item in items:
                if not isinstance(item, dict):
                    continue
                open_id, user_id = item.get("open_id"), item.get("user_id")
                if isinstance(open_id, str) and open_id in batch:
                    if not isinstance(user_id, str) or not user_id:
                        raise StorageError("飞书应用缺少读取用户 user_id 的权限（contact:user.employee_id:readonly）")
                    found[open_id] = user_id
        return found
    return resolve


def employee_open_ids(db, source_key: str) -> dict[str, str]:
    """Active employees' roster open_ids for the configured Feishu tenant and app."""
    return dict(db.execute("""SELECT l.source_user_id, l.employee_id FROM roster_links l
                              JOIN employees e ON e.id = l.employee_id
                              WHERE l.source_key = ? AND e.voided_at IS NULL""", (source_key,)).fetchall())


def import_people_map(store: LocalStore, payload, *, tenant_id: str, source_key: str, resolve: Resolver,
                      actor: Actor = OPERATOR) -> ImportResult:
    if not source_key.startswith(f"feishu:{tenant_id}:"):
        raise ValueError("人事工作台的飞书租户与老板看板租户不一致，拒绝导入")
    people = parse_people_map(payload, tenant_id)
    with store.connection() as db:
        by_open_id = employee_open_ids(db, source_key)
    user_ids = resolve(sorted(by_open_id))
    employee_by_user: dict[str, str] = {}
    for open_id, employee_id in by_open_id.items():
        user_id = user_ids.get(open_id)
        if user_id is not None:
            employee_by_user[user_id] = employee_id

    links, used, duplicates, without_user, unmatched = [], set(), 0, 0, 0
    for person_id, user_id in people:
        if user_id is None:
            without_user += 1
            continue
        employee_id = employee_by_user.get(user_id)
        if employee_id is None:
            unmatched += 1
        elif employee_id in used:
            duplicates += 1
        else:
            used.add(employee_id)
            links.append((tenant_id, person_id, employee_id, user_id))
    result = ImportResult(len(people), len(links), without_user, unmatched, len(by_open_id) - len(employee_by_user),
                          duplicates)
    at = now_text()
    with store.connection(write=True) as db:
        db.execute("DELETE FROM boss_board_person_links WHERE tenant_id = ?", (tenant_id,))
        db.executemany("""INSERT INTO boss_board_person_links(tenant_id, person_id, employee_id, feishu_user_id, linked_at)
                          VALUES (?, ?, ?, ?, ?)""", [(*row, at) for row in links])
        record_audit(db, actor, "boss_board.links.import", tenant_id, "导入老板看板人员映射", result.summary())
    return result


def _main(argv: Iterable[str] | None = None) -> None:
    import argparse
    import os
    from pathlib import Path

    from directory import FeishuDirectory

    parser = argparse.ArgumentParser(description="导入销售工作台导出的老板看板人员映射")
    commands = parser.add_subparsers(dest="command", required=True)
    command = commands.add_parser("import")
    command.add_argument("file", type=Path)
    command.add_argument("--tenant", required=True)
    args = parser.parse_args(argv)
    app_id = os.environ.get("HR_EHR_APP_ID") or os.environ["HR_FEISHU_APP_ID"]
    store = LocalStore(Path(os.environ["HR_WORKBENCH_DB"]))
    directory = FeishuDirectory.from_env()
    if directory.source != "feishu":
        raise SystemExit("请使用真实飞书来源（HR_EHR_MODE=feishu）")
    result = import_people_map(store, json.loads(args.file.read_text(encoding="utf-8-sig")), tenant_id=args.tenant,
                               source_key=f"feishu:{args.tenant}:{app_id}", resolve=feishu_resolver(directory.transport))
    print(json.dumps(result.summary(), ensure_ascii=False))


if __name__ == "__main__":
    _main()
