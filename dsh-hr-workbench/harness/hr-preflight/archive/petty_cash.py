"""Imprest petty-cash accounts: reviewed entries, reimbursement links, month closing and spreadsheet export."""
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
import re
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, StringConstraints, field_validator, model_validator

from employee_imports import excel_response
from local_store import Actor, now_text, record_audit
from operation_confirmation import Confirmation
from workbook import CalculatedCell, write_book
from workbench import LOCAL_TIME, LocalWorkbench


ROOT = "/api/workbench/cash"
MAX_ROWS = 1000
CASH_COLUMNS = ("日期", "单据编号", "摘要", "收支类别", "收入（元）", "支出（元）", "账户余额（元）", "经手人", "备注")
EXTRA_COLUMNS = ("费用类别", "流水号", "报销状态", "开票状态")
CATEGORIES = ("通讯费", "饮用水", "药品", "办公用品", "员工福利", "快递物流", "交通", "其他")
CATEGORY_HINTS = (
    ("通讯费", ("话费", "流量", "宽带", "电话")),
    ("饮用水", ("桶装水", "水票", "饮用水", "矿泉水")),
    ("药品", ("药",)),
    ("办公用品", ("碎纸机", "打印", "纸", "墨盒", "文具", "办公")),
    ("员工福利", ("蛋糕", "生日", "福利", "团建", "下午茶", "水果")),
    ("快递物流", ("运费", "快递", "物流", "寄")),
    ("交通", ("打车", "交通", "停车", "油费", "车费")),
)
Money = Annotated[str, StringConstraints(pattern=r"^\d{1,9}(?:\.\d{1,2})?$")]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Month = Annotated[str, StringConstraints(pattern=r"^\d{4}-(?:0[1-9]|1[0-2])$")]
Identifier = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
Kind = Literal["expense", "topup", "reimburse", "adjust"]
KIND_DIRECTION = {"expense": "debit", "topup": "credit", "reimburse": "credit"}
InvoiceStatus = Literal["", "issued", "pending", "none"]
INVOICE_LABELS = {"issued": "已开票", "pending": "待开票", "none": "未开票"}


def invoice_status_from_text(*texts: str) -> str:
    """Read an invoice state from spreadsheet words such as 待开票 or 未开票; empty when none is named."""
    joined = " ".join(texts)
    for status, label in INVOICE_LABELS.items():
        if label in joined:
            return status
    return ""


def infer_category(summary: str) -> str:
    """Guess a spending category from a free-text summary; unknown text falls back to 其他."""
    for category, words in CATEGORY_HINTS:
        if any(word in summary for word in words):
            return category
    return "其他"


def today() -> date:
    return datetime.now(LOCAL_TIME).date()


class AccountDraft(BaseModel):
    name: Text
    owner_id: Text
    opened_on: date | None = None
    opening: Money
    threshold: Money
    quota: Money | None = None


class AccountEdit(BaseModel):
    name: Text
    owner_id: Text
    opened_on: date
    opening: Money
    threshold: Money
    quota: Money


class EntryDraft(BaseModel):
    account_id: Text
    direction: Literal["credit", "debit"] | None = None
    kind: Kind | None = None
    amount: Money
    occurred_on: date
    category: Text
    summary: Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)] = ""
    counterparty: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    handler: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    memo: Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)] = ""
    invoice: Annotated[str, StringConstraints(strip_whitespace=True, max_length=64)] = ""
    invoice_status: InvoiceStatus = ""

    @field_validator("amount")
    @classmethod
    def positive(cls, value: str) -> str:
        if not Decimal(value):
            raise ValueError("金额必须大于零")
        return f"{Decimal(value):.2f}"

    @model_validator(mode="after")
    def consistent(self):
        """Derive the direction from the entry type, or the type from a legacy direction."""
        if self.kind is None:
            if self.direction is None:
                raise ValueError("请选择收支类型")
            self.kind = "expense" if self.direction == "debit" else "topup"
        expected = KIND_DIRECTION.get(self.kind)
        if expected is None and self.direction is None:
            raise ValueError("调整流水请选择调增或调减")
        if expected and self.direction not in (None, expected):
            raise ValueError("收支类型与方向不一致")
        self.direction = self.direction or expected
        if self.kind != "expense":
            self.invoice_status = ""
        elif self.invoice:
            self.invoice_status = "issued"
        elif self.invoice_status in ("", "issued"):
            self.invoice_status = "none"
        return self


class EntryConfirmation(EntryDraft):
    id: Identifier
    expires: int
    signature: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class SaveEntry(EntryDraft):
    id: Identifier
    summary: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class ReimburseDraft(BaseModel):
    id: Identifier
    account_id: Text
    occurred_on: date
    expense_ids: list[Identifier]
    handler: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    memo: Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)] = ""

    @field_validator("expense_ids")
    @classmethod
    def some(cls, value: list[str]) -> list[str]:
        if not value or len(value) > 200 or len(set(value)) != len(value):
            raise ValueError("请选择 1–200 笔不重复的待报销支出")
        return value


class InvoiceUpdate(BaseModel):
    status: InvoiceStatus = ""
    invoice: Annotated[str, StringConstraints(strip_whitespace=True, max_length=64)] | None = None


class LinkExpenses(BaseModel):
    expense_ids: list[Identifier]

    @field_validator("expense_ids")
    @classmethod
    def some(cls, value: list[str]) -> list[str]:
        if not value or len(value) > 200 or len(set(value)) != len(value):
            raise ValueError("请选择 1–200 笔不重复的待报销支出")
        return value


class VoidEntry(BaseModel):
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class Closing(BaseModel):
    month: Month
    action: Literal["close", "reopen"] = "close"


def value_cents(value: str) -> int:
    return int(Decimal(value) * 100)


def signed(row) -> int:
    return row["cents"] if row["direction"] == "credit" else -row["cents"]


def balance_for(db, account) -> int:
    return account_view(db, account)["balance_cents"]


def closed_through(db, account_id: str) -> str | None:
    return db.execute("SELECT MAX(month) FROM cash_closings WHERE account_id = ?", (account_id,)).fetchone()[0]


def account_view(db, account) -> dict:
    income, spent, pending, count = db.execute(
        """SELECT COALESCE(SUM(cents) FILTER(WHERE direction='credit'), 0),
                  COALESCE(SUM(cents) FILTER(WHERE direction='debit'), 0),
                  COALESCE(SUM(cents) FILTER(WHERE kind='expense' AND reimbursed_by IS NULL), 0),
                  (SELECT COUNT(*) FROM cash_entries WHERE account_id = :id)
           FROM cash_entries WHERE account_id = :id AND voided_at IS NULL""", {"id": account["id"]}).fetchone()
    balance = account["opening_cents"] + income - spent
    return {**dict(account), "income_cents": income, "spent_cents": spent, "pending_cents": pending,
            "balance_cents": balance, "low": balance < account["threshold_cents"], "has_entries": count > 0,
            "closed_through": closed_through(db, account["id"])}


def require_account(db, account_id: str, actor: Actor):
    row = db.execute("SELECT * FROM cash_accounts WHERE id = ?", (account_id,)).fetchone()
    if row is None or (row["owner_id"] != actor.id and not actor.review_employee_imports):
        raise HTTPException(404, "未找到可访问的备用金账户")
    return row


def existing_invoice(db, invoice: str) -> bool:
    return bool(invoice and db.execute("SELECT 1 FROM cash_entries WHERE invoice = ? AND voided_at IS NULL",
                                       (invoice,)).fetchone())


def check_open(db, account, occurred_on: date | str) -> None:
    """Refuse dates before the opening date, after today, or inside a closed month."""
    day = occurred_on if isinstance(occurred_on, str) else occurred_on.isoformat()
    if day > today().isoformat():
        raise HTTPException(422, "请选择截至今日的记账日期")
    if account["opened_on"] and day < account["opened_on"]:
        raise HTTPException(422, f"记账日期不能早于期初日期 {account['opened_on']}")
    closed = closed_through(db, account["id"])
    if closed and day[:7] <= closed:
        raise HTTPException(409, f"已月结至 {closed}，不能再改动该月及之前的流水")


def next_serial(db, account_id: str, occurred_on: str) -> str:
    prefix = "BYJ-" + occurred_on[:7].replace("-", "") + "-"
    last = db.execute("SELECT MAX(serial) FROM cash_entries WHERE account_id = ? AND serial LIKE ?",
                      (account_id, prefix + "%")).fetchone()[0]
    number = int(last.rsplit("-", 1)[1]) + 1 if last else 1
    return f"{prefix}{number:03d}"


def entry_values(draft: EntryDraft, actor: Actor) -> dict:
    return {
        "account_id": draft.account_id, "direction": draft.direction, "kind": draft.kind, "cents": value_cents(draft.amount),
        "occurred_on": draft.occurred_on.isoformat(), "category": draft.category,
        "summary": draft.summary or draft.memo or draft.category, "counterparty": draft.counterparty, "memo": draft.memo,
        "invoice": draft.invoice, "invoice_status": draft.invoice_status, "actor_id": actor.id, "actor_name": draft.handler or actor.name,
    }


def insert_entry(db, values: dict, identifier: str, serial: str | None = None, reimbursed_by: str | None = None) -> None:
    db.execute("""INSERT INTO cash_entries
                    (id, account_id, direction, kind, cents, occurred_on, category, summary, counterparty, memo, invoice,
                     invoice_status, actor_id, actor_name, recorded_at, serial, reimbursed_by)
                  VALUES (:id, :account_id, :direction, :kind, :cents, :occurred_on, :category, :summary, :counterparty, :memo,
                          :invoice, :invoice_status, :actor_id, :actor_name, :recorded_at, :serial, :reimbursed_by)""",
               {"invoice_status": "", **values, "id": identifier, "recorded_at": now_text(),
                "serial": serial or next_serial(db, values["account_id"], values["occurred_on"]), "reimbursed_by": reimbursed_by})


def save_entry(db, draft: EntryDraft, identifier: str, actor: Actor, *, guard_balance: bool = True) -> None:
    """Record once for the operator and the exact reviewed or submitted payload."""
    values = entry_values(draft, actor)
    saved = db.execute("SELECT * FROM cash_entries WHERE id = ?", (identifier,)).fetchone()
    if saved:
        if saved["voided_at"] or any(saved[key] != value for key, value in values.items()):
            raise HTTPException(409, "流水已变化，请重新录入")
        return
    account = db.execute("SELECT * FROM cash_accounts WHERE id = ?", (draft.account_id,)).fetchone()
    check_open(db, account, draft.occurred_on)
    if existing_invoice(db, draft.invoice):
        raise HTTPException(409, "此发票号已入账")
    if guard_balance and draft.direction == "debit" and balance_for(db, account) < values["cents"]:
        raise HTTPException(422, "备用金余额不足，请先登记补充或报销回款")
    insert_entry(db, values, identifier)
    record_audit(db, actor, "cash.record", identifier, "登记备用金流水",
                 {"kind": draft.kind, "cents": values["cents"], "occurred_on": values["occurred_on"]})


def void_entry(db, actor: Actor, row, reason: str) -> None:
    """Void one active entry, keeping reimbursement links consistent."""
    if row["kind"] == "expense" and row["reimbursed_by"]:
        raise HTTPException(409, "这笔支出已报销回款，请先作废对应的报销回款")
    db.execute("UPDATE cash_entries SET voided_at = ?, void_reason = ? WHERE id = ?", (now_text(), reason, row["id"]))
    if row["kind"] == "reimburse":
        db.execute("UPDATE cash_entries SET reimbursed_by = NULL WHERE reimbursed_by = ?", (row["id"],))
    record_audit(db, actor, "cash.void", row["id"], "作废备用金流水",
                 {"reason": reason, "cents": row["cents"], "summary": row["summary"]})


def reimbursement_key(summary: str) -> str:
    """The wording of a reimbursement summary without its trailing 报销/报销款, spaces and punctuation."""
    return re.sub(r"[\s，,。.、:：;；()（）\-_/]+", "", re.sub(r"报销(款)?$", "", summary.strip()))


def link_reimbursements(db, account_id: str, *, loose: bool = False) -> int:
    """Pair unlinked reimbursement credits with earlier unreimbursed expenses of the same amount.

    Strict matching needs the same summary. With `loose`, a credit may also match an expense whose summary contains
    or is contained in the credit's wording, and a credit whose amount matches exactly one open expense is paired with it.
    """
    linked = 0
    credits = db.execute("""SELECT * FROM cash_entries r WHERE account_id = ? AND kind = 'reimburse' AND voided_at IS NULL
                            AND NOT EXISTS(SELECT 1 FROM cash_entries e WHERE e.reimbursed_by = r.id)
                            ORDER BY occurred_on, recorded_at, id""", (account_id,)).fetchall()
    for credit in credits:
        key = re.sub(r"报销(款)?$", "", credit["summary"]).strip()
        match = db.execute("""SELECT id FROM cash_entries WHERE account_id = ? AND kind = 'expense' AND voided_at IS NULL
                              AND reimbursed_by IS NULL AND cents = ? AND occurred_on <= ? AND (summary = ? OR summary = ?)
                              ORDER BY occurred_on, recorded_at, id LIMIT 1""",
                           (account_id, credit["cents"], credit["occurred_on"], key, credit["summary"])).fetchone()
        if match is None and loose:
            open_expenses = db.execute("""SELECT id, summary FROM cash_entries WHERE account_id = ? AND kind = 'expense'
                                          AND voided_at IS NULL AND reimbursed_by IS NULL AND cents = ? AND occurred_on <= ?
                                          ORDER BY occurred_on, recorded_at, id""",
                                       (account_id, credit["cents"], credit["occurred_on"])).fetchall()
            wording = reimbursement_key(credit["summary"])
            similar = [row for row in open_expenses if wording and (
                wording in reimbursement_key(row["summary"]) or reimbursement_key(row["summary"]) in wording)]
            match = similar[0] if similar else (open_expenses[0] if len(open_expenses) == 1 else None)
        if match:
            db.execute("UPDATE cash_entries SET reimbursed_by = ? WHERE id = ?", (credit["id"], match["id"]))
            linked += 1
    return linked


def month_of(value: str) -> str:
    return value[:7]


def register_cash(app: FastAPI, workbench: LocalWorkbench) -> None:
    """Attach cash operations to the authenticated HR workbench."""
    confirmation = Confirmation()
    with workbench.store.connection(write=True) as db:
        for (account_id,) in db.execute("SELECT id FROM cash_accounts").fetchall():
            link_reimbursements(db, account_id)

    def enabled_owner(owner_id: str) -> None:
        if not any(account.id == owner_id and account.enabled for account in workbench.accounts()):
            raise HTTPException(422, "请选择已启用的账户保管人")

    @app.get(ROOT)
    def accounts(request: Request):
        actor = workbench.require_actor(request)
        with workbench.store.connection() as db:
            rows = db.execute("SELECT * FROM cash_accounts WHERE owner_id = ? OR ? ORDER BY name",
                              (actor.id, actor.review_employee_imports)).fetchall()
            return {"items": [account_view(db, row) for row in rows], "today": today(), "categories": CATEGORIES}

    @app.post(ROOT + "/accounts", status_code=201)
    def create_account(request: Request, draft: AccountDraft):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅审核人事可以设立备用金账户")
        enabled_owner(draft.owner_id)
        opened_on = draft.opened_on or today()
        if opened_on > today():
            raise HTTPException(422, "期初日期不能晚于今天")
        account_id = uuid4().hex
        with workbench.store.connection(write=True) as db:
            if db.execute("SELECT 1 FROM cash_accounts WHERE name = ?", (draft.name,)).fetchone():
                raise HTTPException(409, "已存在同名备用金账户")
            db.execute("""INSERT INTO cash_accounts (id, name, owner_id, opening_cents, threshold_cents, opened_on, quota_cents)
                          VALUES (?, ?, ?, ?, ?, ?, ?)""",
                       (account_id, draft.name, draft.owner_id, value_cents(draft.opening), value_cents(draft.threshold),
                        opened_on.isoformat(), value_cents(draft.quota or draft.opening)))
            record_audit(db, actor, "cash.account", account_id, "设立备用金账户",
                         {"opening_cents": value_cents(draft.opening), "opened_on": opened_on.isoformat()})
            return account_view(db, require_account(db, account_id, actor))

    @app.post(ROOT + "/accounts/{account_id}")
    def edit_account(request: Request, account_id: str, form: AccountEdit):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅审核人事可以修改备用金账户")
        enabled_owner(form.owner_id)
        if form.opened_on > today():
            raise HTTPException(422, "期初日期不能晚于今天")
        with workbench.store.connection(write=True) as db:
            account = require_account(db, account_id, actor)
            after = {"name": form.name, "owner_id": form.owner_id, "opened_on": form.opened_on.isoformat(),
                     "opening_cents": value_cents(form.opening), "threshold_cents": value_cents(form.threshold),
                     "quota_cents": value_cents(form.quota)}
            changes = {key: {"before": account[key], "after": value} for key, value in after.items() if account[key] != value}
            if not changes:
                return account_view(db, account)
            if {"opening_cents", "opened_on"} & changes.keys() and db.execute(
                    "SELECT 1 FROM cash_entries WHERE account_id = ? LIMIT 1", (account_id,)).fetchone():
                raise HTTPException(409, "账户已有流水，期初余额和日期不能再改；请登记一笔「调整」流水")
            if "name" in changes and db.execute("SELECT 1 FROM cash_accounts WHERE name = ? AND id <> ?",
                                                (form.name, account_id)).fetchone():
                raise HTTPException(409, "已存在同名备用金账户")
            db.execute("""UPDATE cash_accounts SET name=:name, owner_id=:owner_id, opened_on=:opened_on, opening_cents=:opening_cents,
                          threshold_cents=:threshold_cents, quota_cents=:quota_cents WHERE id=:id""", {**after, "id": account_id})
            record_audit(db, actor, "cash.account.edit", account_id, "修改备用金账户", changes)
            return account_view(db, require_account(db, account_id, actor))

    @app.get(ROOT + "/accounts/{account_id}/entries")
    def entries(request: Request, account_id: str, month: Annotated[str, Query(pattern=r"^(?:\d{4}-\d{2})?$")] = "",
                handler: Annotated[str, Query(max_length=100)] = "", category: Annotated[str, Query(max_length=100)] = "",
                status: Literal["", "pending", "reimbursed"] = "", invoice_status: InvoiceStatus = "",
                show_voided: bool = False):
        actor = workbench.require_actor(request)
        with workbench.store.connection() as db:
            account = require_account(db, account_id, actor)
            rows = [dict(row) for row in db.execute(
                "SELECT * FROM cash_entries WHERE account_id = ? ORDER BY occurred_on, recorded_at, id", (account_id,))]
            balance = account["opening_cents"]
            carried = None
            months = sorted({month_of(row["occurred_on"]) for row in rows if row["voided_at"] is None}
                            | {month_of(today().isoformat())}, reverse=True)
            linked = defaultdict(lambda: [0, 0])
            for row in rows:
                if row["reimbursed_by"] and row["voided_at"] is None:
                    linked[row["reimbursed_by"]][0] += 1
                    linked[row["reimbursed_by"]][1] += row["cents"]
            for row in rows:
                if month and carried is None and month_of(row["occurred_on"]) >= month:
                    carried = balance
                if row["voided_at"] is None:
                    balance += signed(row)
                row["running_balance_cents"] = balance
                row["status"] = (("reimbursed" if row["reimbursed_by"] else "pending") if row["kind"] == "expense" else "")
                if row["kind"] == "reimburse":
                    row["linked_count"], row["linked_cents"] = linked[row["id"]]
            if carried is None:
                carried = balance
            scoped = [row for row in rows if not month or month_of(row["occurred_on"]) == month]
            active = [row for row in scoped if row["voided_at"] is None]
            by_category = defaultdict(int)
            for row in active:
                if row["kind"] == "expense":
                    by_category[row["category"]] += row["cents"]
            visible = [row for row in scoped if (show_voided or row["voided_at"] is None)
                       and (not handler or row["actor_name"] == handler) and (not category or row["category"] == category)
                       and (not status or row["status"] == status)
                       and (not invoice_status or row["invoice_status"] == invoice_status)]
            totals = {"income_cents": sum(row["cents"] for row in active if row["direction"] == "credit"),
                      "spent_cents": sum(row["cents"] for row in active if row["direction"] == "debit")}
            closed = closed_through(db, account_id)
            invoice_counts = {key: sum(1 for row in active if row["kind"] == "expense" and row["invoice_status"] == key)
                              for key in INVOICE_LABELS}
            return {
                "invoice_counts": invoice_counts,
                "items": visible[-MAX_ROWS:], "total": len(visible), "month": month, "months": months,
                "opening_cents": carried if month else account["opening_cents"],
                "closing_cents": carried + totals["income_cents"] - totals["spent_cents"] if month else balance,
                **totals, "by_category": [{"category": key, "cents": value} for key, value in
                                          sorted(by_category.items(), key=lambda item: -item[1])],
                "handlers": sorted({row["actor_name"] for row in rows if row["voided_at"] is None}),
                "categories": sorted({*CATEGORIES, *(row["category"] for row in rows)}, key=lambda name: (
                    CATEGORIES.index(name) if name in CATEGORIES else len(CATEGORIES), name)),
                "closed": bool(month and closed and month <= closed), "closed_through": closed,
            }

    @app.post(ROOT + "/entries")
    def direct_entry(request: Request, draft: SaveEntry):
        actor = workbench.require_actor(request)
        if draft.kind == "reimburse":
            raise HTTPException(422, "报销回款请选择对应的待报销支出")
        with workbench.store.connection(write=True) as db:
            account = require_account(db, draft.account_id, actor)
            save_entry(db, draft, draft.id, actor)
            return account_view(db, account)

    @app.post(ROOT + "/reimburse")
    def reimburse(request: Request, draft: ReimburseDraft):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=True) as db:
            account = require_account(db, draft.account_id, actor)
            if db.execute("SELECT 1 FROM cash_entries WHERE id = ?", (draft.id,)).fetchone():
                if {row[0] for row in db.execute("SELECT id FROM cash_entries WHERE reimbursed_by = ?", (draft.id,))} \
                        != set(draft.expense_ids):
                    raise HTTPException(409, "报销回款已变化，请重新选择")
                return account_view(db, account)
            marks = ",".join("?" * len(draft.expense_ids))
            expenses = db.execute(f"""SELECT * FROM cash_entries WHERE id IN ({marks}) AND account_id = ? AND kind = 'expense'
                                      AND voided_at IS NULL AND reimbursed_by IS NULL""",
                                  (*draft.expense_ids, draft.account_id)).fetchall()
            if len(expenses) != len(draft.expense_ids):
                raise HTTPException(409, "所选支出已报销或已作废，请刷新后重选")
            if any(row["occurred_on"] > draft.occurred_on.isoformat() for row in expenses):
                raise HTTPException(422, "回款日期不能早于所选支出的日期")
            check_open(db, account, draft.occurred_on)
            cents = sum(row["cents"] for row in expenses)
            summary = (expenses[0]["summary"] + "报销") if len(expenses) == 1 else f"报销回款（{len(expenses)} 笔）"
            insert_entry(db, {
                "account_id": draft.account_id, "direction": "credit", "kind": "reimburse", "cents": cents,
                "occurred_on": draft.occurred_on.isoformat(), "category": expenses[0]["category"] if len(expenses) == 1 else "报销回款",
                "summary": summary, "counterparty": "", "memo": draft.memo or "报销款", "invoice": "", "invoice_status": "",
                "actor_id": actor.id, "actor_name": draft.handler or actor.name,
            }, draft.id)
            db.execute(f"UPDATE cash_entries SET reimbursed_by = ? WHERE id IN ({marks})", (draft.id, *draft.expense_ids))
            record_audit(db, actor, "cash.reimburse", draft.id, "登记报销回款", {"cents": cents, "expenses": draft.expense_ids})
            return account_view(db, account)

    @app.post(ROOT + "/preview")
    def preview(request: Request, draft: EntryDraft):
        actor = workbench.require_actor(request)
        if draft.kind == "reimburse":
            raise HTTPException(422, "报销回款请选择对应的待报销支出")
        with workbench.store.connection() as db:
            account = require_account(db, draft.account_id, actor)
            check_open(db, account, draft.occurred_on)
            if existing_invoice(db, draft.invoice):
                raise HTTPException(409, "此发票号已入账")
            proposed = {**draft.model_dump(mode="json"), "id": uuid4().hex}
            projected = balance_for(db, account) + (1 if draft.direction == "credit" else -1) * value_cents(draft.amount)
            return {"entry": {**proposed, **confirmation.issue(actor, "cash-entry", proposed)}, "balance_cents": projected}

    @app.post(ROOT + "/confirm")
    def confirm(request: Request, draft: EntryConfirmation):
        actor = workbench.require_actor(request)
        proposed = draft.model_dump(mode="json", exclude={"expires", "signature"})
        confirmation.verify(actor, "cash-entry", proposed, draft.expires, draft.signature)
        with workbench.store.connection(write=True) as db:
            account = require_account(db, draft.account_id, actor)
            save_entry(db, draft, draft.id, actor)
            return account_view(db, account)

    @app.post(ROOT + "/entries/{entry_id}/void")
    def void(request: Request, entry_id: str, form: VoidEntry):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=True) as db:
            row = db.execute("SELECT * FROM cash_entries WHERE id = ?", (entry_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "未找到可访问的备用金流水")
            account = require_account(db, row["account_id"], actor)
            if row["voided_at"] is None:
                if row["actor_id"] != actor.id and not actor.review_employee_imports:
                    raise HTTPException(403, "只能作废自己登记的流水，其他流水请联系审核人事")
                check_open(db, account, row["occurred_on"])
                void_entry(db, actor, row, form.reason)
            return account_view(db, account)

    @app.post(ROOT + "/entries/{entry_id}/invoice")
    def set_invoice(request: Request, entry_id: str, form: InvoiceUpdate):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=True) as db:
            row = db.execute("SELECT * FROM cash_entries WHERE id = ?", (entry_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "未找到可访问的备用金流水")
            account = require_account(db, row["account_id"], actor)
            if row["kind"] != "expense" or row["voided_at"]:
                raise HTTPException(409, "只有未作废的支出可以登记开票状态")
            if row["actor_id"] != actor.id and not actor.review_employee_imports:
                raise HTTPException(403, "只能修改自己登记的流水，其他流水请联系审核人事")
            check_open(db, account, row["occurred_on"])
            invoice = form.invoice if form.invoice is not None else row["invoice"]
            status = "issued" if invoice else ("none" if form.status in ("", "issued") else form.status)
            if invoice != row["invoice"] and existing_invoice(db, invoice):
                raise HTTPException(409, "此发票号已入账")
            if (invoice, status) != (row["invoice"], row["invoice_status"]):
                db.execute("UPDATE cash_entries SET invoice = ?, invoice_status = ? WHERE id = ?", (invoice, status, entry_id))
                record_audit(db, actor, "cash.invoice", entry_id, "更新备用金开票状态",
                             {"before": row["invoice_status"], "after": status, "invoice": invoice})
            return account_view(db, account)

    @app.post(ROOT + "/entries/{entry_id}/link")
    def link_entry(request: Request, entry_id: str, form: LinkExpenses):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=True) as db:
            credit = db.execute("SELECT * FROM cash_entries WHERE id = ?", (entry_id,)).fetchone()
            if credit is None:
                raise HTTPException(404, "未找到可访问的备用金流水")
            account = require_account(db, credit["account_id"], actor)
            if credit["kind"] != "reimburse" or credit["voided_at"]:
                raise HTTPException(409, "只有未作废的报销回款可以对应支出")
            if db.execute("SELECT 1 FROM cash_entries WHERE reimbursed_by = ?", (entry_id,)).fetchone():
                raise HTTPException(409, "这笔回款已对应支出，请先作废后重新登记")
            check_open(db, account, credit["occurred_on"])
            marks = ",".join("?" * len(form.expense_ids))
            expenses = db.execute(f"""SELECT * FROM cash_entries WHERE id IN ({marks}) AND account_id = ? AND kind = 'expense'
                                      AND voided_at IS NULL AND reimbursed_by IS NULL""",
                                  (*form.expense_ids, credit["account_id"])).fetchall()
            if len(expenses) != len(form.expense_ids):
                raise HTTPException(409, "所选支出已报销或已作废，请刷新后重选")
            if any(row["occurred_on"] > credit["occurred_on"] for row in expenses):
                raise HTTPException(422, "回款日期不能早于所选支出的日期")
            total = sum(row["cents"] for row in expenses)
            if total != credit["cents"]:
                raise HTTPException(422, f"所选支出合计 {total / 100:.2f} 元，与回款 {credit['cents'] / 100:.2f} 元不一致")
            db.execute(f"UPDATE cash_entries SET reimbursed_by = ? WHERE id IN ({marks})", (entry_id, *form.expense_ids))
            record_audit(db, actor, "cash.link", entry_id, "对应报销回款与支出", {"cents": total, "expenses": form.expense_ids})
            return account_view(db, account)

    @app.post(ROOT + "/accounts/{account_id}/auto-link")
    def auto_link(request: Request, account_id: str):
        actor = workbench.require_actor(request)
        if not actor.review_employee_imports:
            raise HTTPException(403, "仅审核人事可以自动对应报销回款")
        with workbench.store.connection(write=True) as db:
            account = require_account(db, account_id, actor)
            linked = link_reimbursements(db, account_id, loose=True)
            if linked:
                record_audit(db, actor, "cash.auto_link", account_id, "自动对应报销回款", {"linked": linked})
            return {"linked": linked, "account": account_view(db, account)}

    @app.post(ROOT + "/accounts/{account_id}/closings")
    def close_month(request: Request, account_id: str, form: Closing):
        actor = workbench.require_actor(request)
        with workbench.store.connection(write=True) as db:
            account = require_account(db, account_id, actor)
            closed = closed_through(db, account_id)
            if form.action == "reopen":
                if not actor.review_employee_imports:
                    raise HTTPException(403, "仅审核人事可以取消月结")
                if form.month != closed:
                    raise HTTPException(409, "只能取消最近一次月结")
                db.execute("DELETE FROM cash_closings WHERE account_id = ? AND month = ?", (account_id, form.month))
                record_audit(db, actor, "cash.reopen", account_id, "取消备用金月结", {"month": form.month})
                return account_view(db, account)
            if form.month > month_of(today().isoformat()) or form.month < month_of(account["opened_on"]):
                raise HTTPException(422, "只能月结期初日期之后、截至本月的月份")
            if closed and form.month <= closed:
                raise HTTPException(409, f"已月结至 {closed}")
            balance = account["opening_cents"] + (db.execute(
                """SELECT COALESCE(SUM(CASE WHEN direction='credit' THEN cents ELSE -cents END), 0) FROM cash_entries
                   WHERE account_id = ? AND voided_at IS NULL AND substr(occurred_on, 1, 7) <= ?""",
                (account_id, form.month)).fetchone()[0])
            db.execute("INSERT INTO cash_closings VALUES (?, ?, ?, ?, ?)", (account_id, form.month, balance, actor.id, now_text()))
            record_audit(db, actor, "cash.close", account_id, "备用金月结", {"month": form.month, "balance_cents": balance})
            return account_view(db, account)

    @app.get(ROOT + "/accounts/{account_id}/export")
    def export(request: Request, account_id: str):
        actor = workbench.require_actor(request)
        with workbench.store.connection() as db:
            account = require_account(db, account_id, actor)
            rows = db.execute("""SELECT * FROM cash_entries WHERE account_id = ? AND voided_at IS NULL
                                 ORDER BY occurred_on, recorded_at, id""", (account_id,)).fetchall()
            closings = {row["month"] for row in db.execute("SELECT month FROM cash_closings WHERE account_id = ?", (account_id,))}
        return excel_response(write_book(ledger_sheets(account, rows, closings)), "备用金收支台账.xlsx")


def ledger_sheets(account, rows, closings: set[str]) -> list[tuple[str, list]]:
    """Build the ledger sheet in the paper layout and the monthly summary beside it."""
    balance = Decimal(account["opening_cents"]) / 100
    data = [["备用金收支台账"], ["期初余额（元）", balance, "", "当前余额（元）"], [*CASH_COLUMNS, *EXTRA_COLUMNS]]
    monthly = {}
    categories = defaultdict(lambda: defaultdict(Decimal))
    for line, row in enumerate(rows, 4):
        amount = Decimal(row["cents"]) / 100
        income = row["direction"] == "credit"
        month = month_of(row["occurred_on"])
        totals = monthly.setdefault(month, {"start": balance, "income": Decimal(0), "spent": Decimal(0), "pending": Decimal(0)})
        balance += amount if income else -amount
        totals["income" if income else "spent"] += amount
        if row["kind"] == "expense":
            categories[row["category"]][month] += amount
            if not row["reimbursed_by"]:
                totals["pending"] += amount
        status = ("已回款" if row["reimbursed_by"] else "待报销") if row["kind"] == "expense" else ""
        data.append([row["occurred_on"], row["invoice"], row["summary"], "收入" if income else "支出",
                     amount if income else "", "" if income else amount,
                     CalculatedCell(f"$B$2+SUM(E$4:E{line})-SUM(F$4:F{line})", balance),
                     row["actor_name"], row["memo"], row["category"], row["serial"], status,
                     INVOICE_LABELS.get(row["invoice_status"], "")])
    data[1].append(CalculatedCell(f"G{len(data)}" if rows else "B2", balance))
    months = sorted(monthly)
    summary = [["月度汇总"], ["月份", "月初余额（元）", "本月收入（元）", "本月支出（元）", "月末余额（元）", "待报销（元）", "状态"]]
    for month in months:
        item = monthly[month]
        summary.append([month, item["start"], item["income"], item["spent"],
                        item["start"] + item["income"] - item["spent"], item["pending"], "已月结" if month in closings else "未月结"])
    summary += [[], ["支出按类别（元）", *months, "合计"]]
    for category in sorted(categories, key=lambda name: CATEGORIES.index(name) if name in CATEGORIES else len(CATEGORIES)):
        values = [categories[category][month] for month in months]
        summary.append([category, *values, sum(values, Decimal(0))])
    return [("台账", data), ("月度汇总", summary)]
