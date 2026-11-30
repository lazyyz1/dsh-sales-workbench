"""Synthetic responses following the same paginated Feishu HR schema."""

import json
from pathlib import Path

from directory import ATTACHMENT_PATH, DEPARTMENT_PATH, DIRECTORY_PATH
from storage import StorageError


DOCUMENT = Path(__file__).parent / "fixtures" / "ehr-training-sample.pdf"
DEPARTMENTS = {"od-demo-admin": "行政部", "od-demo-operations": "运营部", "od-demo-product": "产品部"}


def _employee(number, name, department, job, status, hire_date, **fields):
    return {"system_fields": {
        "employee_no": number, "name": name, "department_id": department,
        "job": {"name": job}, "status": status, "hire_date": hire_date, **fields,
    }}


class FixtureDirectoryTransport:
    def __init__(self):
        self.document = DOCUMENT.read_bytes()
        self.contract = DOCUMENT.with_name("template-contract.pdf").read_bytes()
        self.filled_form = DOCUMENT.with_name("employee-filled-form.docx").read_bytes()
        self.items = [
            _employee(
                "TEST-001", "林晨", "od-demo-admin", "行政主管", 2, "2024-03-18",
                employee_type=1, manager={"name": "周宁"}, work_location={"name": "总部"}, email="test001@example.com",
                diploma_photo=[{
                    "id": "demo-diploma-test001", "name": "学历证明（测试样例）.pdf", "mime_type": "application/pdf", "size": len(self.document),
                }],
            ),
            _employee("TEST-002", "林晨", "od-demo-operations", "运营专员", 5, "2023-06-12", employee_type=1, last_day="2026-10-30"),
            _employee("TEST-003", "周宁", "od-demo-product", "产品经理", 2, "2023-02-13", employee_type=1, work_location={"name": "总部"}),
            _employee("TEST-004", "陈可", "od-demo-operations", "运营实习生", 1, "2026-12-01", employee_type=2),
        ]
        self.items[2]["custom_fields"] = [
            {"type": "file", "label": label, "value": json.dumps({"id": token, "name": name, "size": size})}
            for label, token, name, size in (
                ("历史合同", "demo-contract-test003", "劳动合同（模拟历史原件）.pdf", len(self.contract)),
                ("个人填写资料", "demo-form-test003", "员工信息登记表（已填写）.docx", len(self.filled_form)),
            )
        ]

    def request(self, method, path, *, query=None, binary=False):
        if method != "GET":
            raise StorageError("Fixture directory is read-only")
        if path == DIRECTORY_PATH:
            if query and query.get("page_token") == "page-two":
                return {"items": self.items[2:], "has_more": False}
            return {"items": self.items[:2], "has_more": True, "page_token": "page-two"}
        if path.startswith(DEPARTMENT_PATH):
            return {"department": {"name": DEPARTMENTS[path.rsplit("/", 1)[1]]}}
        if binary and path == ATTACHMENT_PATH + "demo-diploma-test001":
            return self.document
        if binary and path == ATTACHMENT_PATH + "demo-contract-test003":
            return self.contract
        if binary and path == ATTACHMENT_PATH + "demo-form-test003":
            return self.filled_form
        raise StorageError("No matching synthetic Feishu HR resource")
