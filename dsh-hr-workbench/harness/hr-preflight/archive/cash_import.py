"""Read and review the nine-column petty-cash workbook before applying changes."""
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
import json
import posixpath
import re
from typing import Annotated
from uuid import uuid4
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile
from zlib import error as DeflateError

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from pydantic import ValidationError

from local_store import now_text, record_audit
from operation_confirmation import Confirmation
from petty_cash import (CASH_COLUMNS, EXTRA_COLUMNS, ROOT, EntryDraft, account_view, check_open, entry_values, infer_category,
                        insert_entry, invoice_status_from_text, link_reimbursements, require_account, save_entry, today, value_cents,
                        void_entry)
from roster_excel import DATE_BASE, MAX_EXPANDED_BYTES, MAX_ROWS, REL, REL_ID, XLS, InvalidRosterWorkbook, cell_text, column_index, entry_text, header_key, read_xml
from workbench import LocalWorkbench


HEADERS = tuple(map(header_key, CASH_COLUMNS))
CATEGORY_HEADER = header_key(EXTRA_COLUMNS[0])
DIRECTION_WORDS = {"收入", "支出", "收", "支", ""}
FIELD_LABELS = {
    "occurred_on": CASH_COLUMNS[0], "invoice": CASH_COLUMNS[1], "summary": CASH_COLUMNS[2], "category": CASH_COLUMNS[3],
    "income": CASH_COLUMNS[4], "spent": CASH_COLUMNS[5], "handler": CASH_COLUMNS[7], "memo": CASH_COLUMNS[8],
    "invoice_status": EXTRA_COLUMNS[3],
}


def cells(row) -> dict[int, object]:
    result = {}
    index = 0
    for cell in row.findall(f"{XLS}c"):
        address = cell.get("r")
        if address:
            match = re.fullmatch(r"([A-Z]{1,3})[1-9]\d*", address)
            if not match:
                raise ValueError("单元格地址无效")
            index = column_index(match[1])
        if index in result:
            raise ValueError("单元格地址重复")
        result[index] = cell
        index += 1
    return result


def value(cell, strings: list[str]) -> tuple[str, str]:
    return cell_text(cell, strings) if cell is not None else ("", "text")


def amount(raw: str) -> Decimal:
    if not raw:
        return Decimal(0)
    normalized = raw.replace("，", ",")
    if not re.fullmatch(r"(?:[0-9]{1,9}|[0-9]{1,3}(?:,[0-9]{3}){1,2})(?:\.[0-9]{1,2})?", normalized):
        raise ValueError("金额应为非负数，最多两位小数")
    amount = Decimal(normalized.replace(",", ""))
    return amount


def ledger_date(raw: str, kind: str, base: date) -> date:
    if kind == "n":
        number = Decimal(raw)
        if not number.is_finite() or not 0 <= number < 100000 or number != int(number):
            raise ValueError("日期序号无效")
        days = int(number)
        if base == DATE_BASE and days == 60:
            raise ValueError("日期序号无效")
        return base + timedelta(days=days + int(base == DATE_BASE and days < 60))
    match = re.fullmatch(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})(?:日|T00:00:00)?", raw)
    if not match:
        raise ValueError("日期请填写 Excel 日期或年月日")
    return date(*map(int, match.groups()))


def read_cash_workbook(file: UploadFile, limit: int, account_id: str) -> tuple[str, int | None, list[tuple[int, EntryDraft]]]:
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(415, "请选择 Excel .xlsx 台账")
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, "Excel 最大支持 10 MB")
    try:
        with ZipFile(BytesIO(data)) as archive:
            if sum(info.file_size for info in archive.infolist()) > MAX_EXPANDED_BYTES:
                raise ValueError("Excel 解压后过大")
            workbook = read_xml(archive, "xl/workbook.xml")
            settings = workbook.find(f"{XLS}workbookPr")
            base = date(1904, 1, 1) if settings is not None and settings.get("date1904") in {"1", "true"} else DATE_BASE
            relations = {element.get("Id"): element for element in read_xml(archive, "xl/_rels/workbook.xml.rels").iter(REL)}
            strings = [entry_text(item) for item in read_xml(archive, "xl/sharedStrings.xml")] if "xl/sharedStrings.xml" in archive.namelist() else []
            found = []
            for sheet in workbook.findall(f"{XLS}sheets/{XLS}sheet"):
                link = relations.get(sheet.get(REL_ID))
                if link is None or link.get("TargetMode") == "External" or not link.get("Type", "").endswith("/worksheet"):
                    continue
                target = link.attrib["Target"]
                path = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join("xl", target))
                if not path.startswith("xl/"):
                    raise ValueError("工作表路径无效")
                rows = read_xml(archive, path).findall(f"{XLS}sheetData/{XLS}row")
                for index, row in enumerate(rows[:30]):
                    row_cells = cells(row)
                    labels = {col: header_key(value(cell, strings)[0]) for col, cell in row_cells.items()
                              if cell.find(f"{XLS}f") is None and cell.get("t") != "e"}
                    for offset, label in labels.items():
                        if label == HEADERS[0] and tuple(labels.get(offset + step) for step in range(len(HEADERS))) == HEADERS:
                            found.append((rows, index, offset, labels.get(offset + len(HEADERS)) == CATEGORY_HEADER))
            if len(found) != 1:
                raise ValueError("请保留一张含日期、单据编号、摘要及收支余额等九列表头的备用金台账")
            rows, head, offset, has_category = found[0]
            opening, items = parse_rows(rows, head, offset, strings, base, account_id, has_category)
    except HTTPException:
        raise
    except (BadZipFile, DeflateError, KeyError, ParseError, ValueError, InvalidOperation, RuntimeError,
            OverflowError, InvalidRosterWorkbook) as error:
        message = str(error) if type(error) is ValueError or isinstance(error, InvalidRosterWorkbook) else "文件结构无效，请用 Excel 另存为 .xlsx"
        raise HTTPException(422, message) from error
    return sha256(data).hexdigest(), opening, items


def parse_rows(rows: list, head: int, offset: int, strings: list[str], base: date, account_id: str, has_category: bool = False):
    opening = None
    for row in rows[:head]:
        row_cells = cells(row)
        for col, cell in row_cells.items():
            if cell.get("t") not in {"inlineStr", "s", "str"}:
                continue
            if header_key(value(cell, strings)[0]) not in {"期初余额(元)", "期初余额"}:
                continue
            raw, _ = value(row_cells.get(col + 1), strings)
            if raw:
                if opening is not None:
                    raise ValueError("请保留一个期初余额")
                opening = int(amount(raw) * 100)
    items = []
    numbered = set()
    data_rows = rows[head + 1:]
    if len(data_rows) > MAX_ROWS:
        raise ValueError("单次导入最多支持 5000 行")
    for index, row in enumerate(data_rows, head + 2):
        line = int(row.get("r", index))
        try:
            row_cells = cells(row)
            vals = [value(row_cells.get(offset + col), strings) if col != 6 else ("", "text") for col in range(13)]
            raw = [item[0] for item in vals]
            if not has_category:
                raw[9] = ""
                raw[12] = ""
            if not any(raw):
                continue
            income, spent = amount(raw[4]), amount(raw[5])
            if bool(income) == bool(spent):
                raise ValueError("收入、支出只填一列正金额")
            if vals[1][1] == "n" and raw[1]:
                number = Decimal(raw[1])
                if not number.is_finite() or abs(number) >= 10**15 or number != int(number):
                    raise ValueError("单据编号请使用文本格式")
                raw[1] = str(int(number))
            if raw[1]:
                if raw[1] in numbered:
                    raise ValueError("单据编号在文件内重复")
                numbered.add(raw[1])
            category = raw[9] or (infer_category(raw[2]) if raw[3] in DIRECTION_WORDS else raw[3])
            kind = "expense" if spent else ("reimburse" if "报销" in raw[2] + raw[8] else "topup")
            draft = EntryDraft(account_id=account_id, occurred_on=ledger_date(*vals[0], base), kind=kind,
                               amount=format(income or spent, ".2f"),
                               invoice=raw[1], summary=raw[2], category=category, handler=raw[7], memo=raw[8],
                               invoice_status=invoice_status_from_text(raw[12], raw[8]))
            if not draft.summary:
                raise ValueError("请填写摘要")
            if draft.occurred_on > today():
                raise ValueError("请选择截至今日的记账日期")
        except (ValueError, InvalidOperation, ValidationError, InvalidRosterWorkbook, HTTPException) as error:
            detail = error.detail if isinstance(error, HTTPException) else (
                "请核对日期、摘要、收支类别、金额和文本长度" if isinstance(error, ValidationError) else str(error)
            )
            raise HTTPException(422, f"第 {line} 行 · {detail}") from error
        items.append((line, draft))
    if opening is None and not items:
        raise ValueError("台账没有可导入的内容")
    return opening, items


def shown(row: dict) -> dict:
    return {"occurred_on": row["occurred_on"], "invoice": row["invoice"], "summary": row["summary"], "category": row["category"],
            "income": row["cents"] if row["direction"] == "credit" else None,
            "spent": row["cents"] if row["direction"] == "debit" else None, "handler": row["actor_name"], "memo": row["memo"],
            "invoice_status": row["invoice_status"]}


def difference(db, account, actor, opening, imported):
    account_id = account["id"]
    rows = [dict(row) for row in db.execute("""SELECT * FROM cash_entries WHERE account_id = ? AND voided_at IS NULL
                                               ORDER BY occurred_on, recorded_at, id""", (account_id,))]
    first_fill = not db.execute("SELECT 1 FROM cash_entries WHERE account_id = ? LIMIT 1", (account_id,)).fetchone()
    earliest = min((draft.occurred_on.isoformat() for _, draft in imported), default=None)
    opened_change = None
    if first_fill and earliest and earliest < account["opened_on"]:
        opened_change = {"before": account["opened_on"], "after": earliest}
        account = {**dict(account), "opened_on": earliest}
    by_invoice = {row["invoice"]: row for row in rows if row["invoice"]}
    blank_rows = [row for row in rows if not row["invoice"]]
    used, updates, changes = set(), [], []
    unchanged = 0
    for line, draft in imported:
        target = {**draft.model_dump(mode="json"), "cents": value_cents(draft.amount), "actor_name": draft.handler or actor.name}
        next_values = shown(target)
        match = by_invoice.get(draft.invoice) if draft.invoice else None
        if draft.invoice and match is None and db.execute(
            "SELECT 1 FROM cash_entries WHERE account_id<>? AND invoice=? AND voided_at IS NULL", (account_id, draft.invoice)
        ).fetchone():
            raise HTTPException(409, f"第 {line} 行单据编号已用于其他账户")
        if not draft.invoice:
            exact = next((row for row in blank_rows if row["id"] not in used and shown(row) == next_values), None)
            candidates = [row for row in blank_rows if row["id"] not in used
                          and (row["occurred_on"], row["summary"]) == (target["occurred_on"], target["summary"])
                          and (not draft.handler or row["actor_name"] == draft.handler)]
            if exact is None and len(candidates) > 1:
                raise HTTPException(409, f"第 {line} 行有多笔同日同摘要流水，请补单据编号后核对")
            match = exact or (candidates[0] if len(candidates) == 1 else None)
        before = shown(match) if match else None
        if match:
            used.add(match["id"])
            if not draft.handler:
                draft = draft.model_copy(update={"handler": match["actor_name"]})
                next_values["handler"] = match["actor_name"]
        if before == next_values:
            unchanged += 1
            continue
        try:
            check_open(db, account, draft.occurred_on)
            if match:
                check_open(db, account, match["occurred_on"])
        except HTTPException as error:
            raise HTTPException(error.status_code, f"第 {line} 行 · {error.detail}") from error
        changes.append({"line": line, "action": "update" if match else "add", "before": before, "after": next_values,
                        "fields": [label for key, label in FIELD_LABELS.items() if before is None or before[key] != next_values[key]]})
        updates.append((match["id"] if match else None, draft))
    ledger = json.dumps([account["opening_cents"], rows], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    start = account["opening_cents"]
    opening_change = ({"before": start, "after": opening, "applied": first_fill}
                      if opening is not None and start != opening else None)
    return {"changes": changes, "unchanged": unchanged, "opening": opening_change, "opened_on": opened_change}, updates, sha256(ledger.encode()).hexdigest()


def replace_entry(db, actor, old_id: str, draft: EntryDraft) -> None:
    """Supersede a changed entry: void the old row and insert the new values with the same serial and links."""
    old = db.execute("SELECT * FROM cash_entries WHERE id = ?", (old_id,)).fetchone()
    identifier = uuid4().hex
    db.execute("UPDATE cash_entries SET voided_at = ?, void_reason = ? WHERE id = ?", (now_text(), "Excel 导入更新", old_id))
    values = entry_values(draft, actor)
    insert_entry(db, values, identifier, serial=old["serial"],
                 reimbursed_by=old["reimbursed_by"] if values["kind"] == "expense" else None)
    db.execute("UPDATE cash_entries SET reimbursed_by = ? WHERE reimbursed_by = ?", (identifier, old_id))
    record_audit(db, actor, "cash.import.replace", identifier, "导入更新备用金流水", {"replaces": old_id})


def register_cash_import(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Issue an actor-bound preview and atomically apply it only against the same ledger."""
    confirmation = Confirmation()

    def load(request: Request, file: UploadFile, account_id: str):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "目前仅审核人事可以导入备用金台账")
        return actor, read_cash_workbook(file, workbench.max_file_size, account_id)

    @app.post(ROOT + "/import/preview")
    def preview(request: Request, file: Annotated[UploadFile, File()], account_id: Annotated[str, Form(max_length=100)]):
        actor, (digest, opening, imported) = load(request, file, account_id)
        with workbench.store.connection() as db:
            account = require_account(db, account_id, actor)
            preview, _, ledger = difference(db, account, actor, opening, imported)
        return {**preview, **confirmation.issue(actor, "cash-import", {"account": account_id, "file": digest, "ledger": ledger})}

    @app.post(ROOT + "/import/confirm")
    def apply(request: Request, file: Annotated[UploadFile, File()], account_id: Annotated[str, Form(max_length=100)],
              expires: Annotated[int, Form()], signature: Annotated[str, Form(pattern=r"^[0-9a-f]{64}$")]):
        actor, (digest, opening, imported) = load(request, file, account_id)
        with workbench.store.connection(write=True) as db:
            account = require_account(db, account_id, actor)
            preview, updates, ledger = difference(db, account, actor, opening, imported)
            confirmation.verify(actor, "cash-import", {"account": account_id, "file": digest, "ledger": ledger}, expires, signature)
            applied_opening = bool(preview["opening"] and preview["opening"]["applied"])
            if applied_opening:
                db.execute("UPDATE cash_accounts SET opening_cents=? WHERE id=?", (opening, account_id))
            if preview["opened_on"]:
                db.execute("UPDATE cash_accounts SET opened_on=? WHERE id=?", (preview["opened_on"]["after"], account_id))
            for identifier, draft in updates:
                if identifier is None:
                    save_entry(db, draft, uuid4().hex, actor, guard_balance=False)
                else:
                    replace_entry(db, actor, identifier, draft)
            linked = link_reimbursements(db, account_id, loose=True)
            if updates or applied_opening or preview["opened_on"]:
                record_audit(db, actor, "cash.import", account_id, "确认导入备用金台账", {
                    "changed": len(updates), "lines": [change["line"] for change in preview["changes"]], "linked": linked,
                    **({"opening": preview["opening"]} if applied_opening else {}),
                    **({"opened_on": preview["opened_on"]} if preview["opened_on"] else {}),
                })
            return {"changed": len(updates), "account": account_view(db, require_account(db, account_id, actor))}
