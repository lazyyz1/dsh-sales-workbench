"""Feishu Bitable implementation of the employee archive storage."""

from datetime import UTC, datetime
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit
from uuid import UUID
from hashlib import sha256

from requests import RequestException

from storage import Employee, FeishuApiError, Material, RosterEntry, RosterSync, StorageError, roster_changes


UPLOAD_PATH = "/open-apis/drive/v1/medias/upload_all"
ATTACHMENT = "PDF 原件"
EMPLOYEE = "关联员工"
ARCHIVE_KEY = "归档键"
ROSTER_COLUMNS = {
    "name": "姓名", "number": "员工编号", "department": "部门", "job": "岗位",
    "status": "在职状态", "hire_date": "入职日期", "last_day": "离职日期", "manager": "直属上级",
    "employment_type": "用工类型", "work_location": "工作地点", "email": "工作邮箱",
}


def api_data(payload: bytes, operation: str) -> dict:
    try:
        reply = json.loads(payload)
    except (UnicodeError, ValueError) as error:
        raise StorageError(f"{operation}: malformed Feishu response") from error
    if not isinstance(reply, dict):
        raise StorageError(f"{operation}: expected Feishu object")
    if reply.get("ok") is False or reply.get("code", 0) != 0:
        details = reply.get("error") or reply
        code = details.get("code", details.get("subtype", "unknown"))
        raise FeishuApiError(operation, code)
    result = reply.get("data", {})
    if not isinstance(result, dict):
        raise StorageError(f"{operation}: expected Feishu data object")
    return result


class SdkTransport:
    """Use the application identity for a Base explicitly shared to that app."""

    def __init__(self, app_id: str, app_secret: str, *, timeout: int = 15) -> None:
        import lark_oapi as lark

        self.client = lark.Client.builder().app_id(app_id).app_secret(app_secret).timeout(timeout).build()

    def request(self, method: str, path: str, *, data=None, query=None, upload=None, binary=False):
        from lark_oapi.api.drive.v1 import DownloadFileRequest, DownloadMediaRequest, UploadAllMediaRequest, UploadAllMediaRequestBody
        from lark_oapi.core.enum import AccessTokenType, HttpMethod
        from lark_oapi.core.model import BaseRequest

        try:
            if upload is not None:
                body = (
                    UploadAllMediaRequestBody.builder()
                    .file_name(data["file_name"])
                    .parent_type(data["parent_type"])
                    .parent_node(data["parent_node"])
                    .size(data["size"])
                    .file(BytesIO(upload))
                    .build()
                )
                request = UploadAllMediaRequest.builder().request_body(body).build()
                response = self.client.drive.v1.media.upload_all(request)
            elif binary:
                if path.startswith("/open-apis/ehr/v1/attachments/"):
                    from lark_oapi.api.ehr.v1 import GetAttachmentRequest

                    attachment = GetAttachmentRequest.builder().token(path.rsplit("/", 1)[1]).build()
                    response = self.client.ehr.v1.attachment.get(attachment)
                elif path.startswith("/open-apis/drive/v1/files/"):
                    file = DownloadFileRequest.builder().file_token(path.split("/")[-2]).build()
                    response = self.client.drive.v1.file.download(file)
                else:
                    token = path.split("/")[-2]
                    builder = DownloadMediaRequest.builder().file_token(token)
                    if query and "extra" in query:
                        builder.extra(query["extra"])
                    response = self.client.drive.v1.media.download(builder.build())
                if response.success() and response.file is not None:
                    return response.file.read()
            else:
                request = (
                    BaseRequest.builder()
                    .uri(path)
                    .http_method(HttpMethod[method])
                    .token_types({AccessTokenType.TENANT})
                    .body(data)
                    .build()
                )
                for key, value in (query or {}).items():
                    request.add_query(key, value)
                response = self.client.request(request)
            if not response.success():
                raise FeishuApiError(f"{method} {path.split('/')[2]}", response.code)
            return api_data(response.raw.content, "Feishu SDK")
        except (RequestException, OSError, ValueError) as error:
            raise StorageError("Feishu SDK request could not be verified") from error


class CliTransport:
    """Use the Feishu CLI's stored application or user credentials."""

    def __init__(self, executable: str, *, identity: str = "user", config_dir: str | None = None) -> None:
        if identity not in {"user", "bot"}:
            raise ValueError("Feishu CLI identity must be user or bot")
        self.executable = str(Path(executable).resolve(strict=True))
        self.identity = identity
        self.environment = (
            {**os.environ, "LARKSUITE_CLI_CONFIG_DIR": str(Path(config_dir).resolve(strict=True))}
            if config_dir else None
        )

    def request(self, method: str, path: str, *, data=None, query=None, upload=None, binary=False):
        operation = "upload PDF" if upload is not None else "download PDF" if binary else f"{method} records"
        args = [self.executable, "api", method, path, "--as", self.identity, "--format", "json"]
        if query is not None:
            args += ["--params", json.dumps(query)]
        if data is not None:
            args += ["--data", json.dumps(data)]
        try:
            with TemporaryDirectory(prefix="hr-archive-") as scratch:
                pdf = Path(scratch) / "document.pdf"
                if upload is not None:
                    pdf.write_bytes(upload)
                    args += ["--file", "file=document.pdf"]
                if binary:
                    args += ["--output", "document.pdf"]
                result = subprocess.run(args, cwd=scratch, env=self.environment, capture_output=True, timeout=25, check=False)
                if result.returncode != 0:
                    error_reply = result.stdout.strip() or result.stderr.strip()
                    if error_reply.startswith(b"{"):
                        api_data(error_reply, operation)
                    raise StorageError(f"{operation}: Feishu CLI exited with code {result.returncode}")
                return pdf.read_bytes() if binary else api_data(result.stdout, operation)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise StorageError("Feishu CLI request could not be verified") from error


class BitableStorage:
    """Write and read a dedicated employee and materials table within one test Base."""

    def __init__(self, transport, base_token: str, employee_table: str, material_table: str) -> None:
        for value in (base_token, employee_table, material_table):
            if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
                raise ValueError("Invalid Bitable identifier")
        if employee_table == material_table:
            raise ValueError("Select separate employee and materials tables")
        self.transport = transport
        self.base_token = base_token
        self.list_root = f"/open-apis/base/v3/bases/{base_token}/tables"
        self.employee_table = employee_table
        self.material_table = material_table
        self.employee_records = f"/open-apis/bitable/v1/apps/{base_token}/tables/{employee_table}/records"
        self.material_records = f"/open-apis/bitable/v1/apps/{base_token}/tables/{material_table}/records"

    @classmethod
    def from_env(cls):
        cli = os.environ.get("HR_ARCHIVE_LARK_CLI")
        transport = CliTransport(cli) if cli else SdkTransport(
            os.environ["HR_ARCHIVE_APP_ID"], os.environ["HR_ARCHIVE_APP_SECRET"]
        )
        return cls(
            transport,
            os.environ["HR_ARCHIVE_BASE_TOKEN"],
            os.environ["HR_ARCHIVE_EMPLOYEE_TABLE"],
            os.environ["HR_ARCHIVE_MATERIAL_TABLE"],
        )

    def _records(self, table_id: str):
        offset = 0
        path = f"{self.list_root}/{table_id}/records"
        while True:
            result = self.transport.request("GET", path, query={"limit": 100, "offset": offset})
            names = result["fields"] or []
            ids = result["record_id_list"] or []
            rows = result["data"] or []
            for record_id, values in zip(ids, rows, strict=True):
                yield {"record_id": record_id, "fields": dict(zip(names, values, strict=True))}
            if not result.get("has_more"):
                break
            if not ids:
                raise StorageError("Feishu pagination did not advance")
            offset += len(ids)

    def employees(self) -> list[Employee]:
        employees = [
            Employee(
                **{key: (row["fields"].get(column) or "").strip() for key, column in ROSTER_COLUMNS.items()},
                id=row["record_id"],
            )
            for row in self._records(self.employee_table)
        ]
        return sorted(employees, key=lambda employee: employee.number)

    def sync_roster(self, roster: list[RosterEntry]) -> RosterSync:
        changes, unchanged = roster_changes(self.employees(), roster)
        created = 0
        for record_id, patch in changes:
            fields = {ROSTER_COLUMNS[key]: value for key, value in patch.items()}
            if record_id is None:
                digest = sha256(f"{self.employee_records}:{patch['number']}".encode()).digest()
                key = str(UUID(bytes=digest[:16], version=4))
                self.transport.request("POST", self.employee_records, data={"fields": fields}, query={"client_token": key})
                created += 1
            else:
                self.transport.request("PUT", f"{self.employee_records}/{record_id}", data={"fields": fields})
        return RosterSync(created, len(changes) - created, unchanged)

    def materials(self, employee_id: str) -> list[Material]:
        return [item for row in self._records(self.material_table) if (item := self._material(row, employee_id))]

    def get(self, employee_id: str, material_id: str) -> Material | None:
        if not re.fullmatch(r"rec[A-Za-z0-9_-]+", material_id):
            return None
        if not any(row["record_id"] == material_id for row in self._records(self.material_table)):
            return None
        result = self.transport.request("GET", f"{self.material_records}/{material_id}")
        return self._material(result["record"], employee_id)

    def save(self, employee_id: str, archive_key: str, title: str, category: str, contents: bytes):
        def find_existing():
            for row in self._records(self.material_table):
                if row["fields"].get(ARCHIVE_KEY) == archive_key:
                    return self._material(row, employee_id)
            return None
        if existing := find_existing():
            return existing, True
        upload = self.transport.request(
            "POST",
            UPLOAD_PATH,
            data={"file_name": title, "parent_type": "bitable_file", "parent_node": self.base_token, "size": len(contents)},
            upload=contents,
        )
        if not upload.get("file_token"):
            raise StorageError("Feishu did not return an upload token")
        fields = {
            "材料名称": title,
            "分类": category,
            EMPLOYEE: [employee_id],
            ARCHIVE_KEY: archive_key,
            "归档时间": datetime.now(UTC).isoformat(),
            ATTACHMENT: [{"file_token": upload["file_token"]}],
        }
        created = self.transport.request("POST", self.material_records, data={"fields": fields}, query={"client_token": archive_key})
        record_id = created.get("record", {}).get("record_id")
        if record_id:
            actual = self.transport.request("GET", f"{self.material_records}/{record_id}")
            saved = self._material(actual["record"], employee_id)
        else:
            saved = find_existing()
        if saved:
            return saved, False
        raise StorageError("The new Feishu record could not be read back with its attachment")

    def read(self, material: Material) -> bytes:
        return self.transport.request(
            "GET",
            f"/open-apis/drive/v1/medias/{material.file_token}/download",
            query={"extra": material.download_extra} if material.download_extra else None,
            binary=True,
        )

    @staticmethod
    def _material(record: dict, employee_id: str) -> Material | None:
        fields = record["fields"]
        linked = fields.get(EMPLOYEE)
        if isinstance(linked, list):
            links = [record_id for group in linked for record_id in (group.get("record_ids") or [group.get("id")])]
        elif isinstance(linked, dict):
            links = linked.get("link_record_ids") or linked.get("record_ids") or []
        else:
            links = []
        files = fields.get(ATTACHMENT) or []
        if links != [employee_id] or len(files) != 1:
            return None
        file = files[0]
        file_token = file.get("file_token") or file.get("token")
        if not file_token or not re.fullmatch(r"[A-Za-z0-9_-]+", file_token):
            raise StorageError("Feishu returned an invalid attachment token")
        extra = parse_qs(urlsplit(file.get("url") or "").query).get("extra", [None])[0]
        return Material(
            record["record_id"], employee_id, fields["材料名称"], fields["分类"],
            datetime.fromisoformat(fields["归档时间"]), int(file["size"]), file_token, extra,
        )
