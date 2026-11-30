"""Read and write the employee roster's 64-column Excel template."""

from dataclasses import dataclass, field
from copy import copy
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from io import BytesIO
from pathlib import Path
import posixpath
import re
from unicodedata import normalize
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape
from zipfile import BadZipFile, ZipFile


TEMPLATE = Path(__file__).parent / "fixtures" / "employee-roster-template.xlsx"
MAX_ROWS = 5000
MAX_EXPANDED_BYTES = 40 * 1024 * 1024
MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SHEET = "在职人员"
XLS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
DATE_BASE = date(1899, 12, 30)
CELL = re.compile(r"([A-Z]{1,3})([1-9][0-9]*)\Z")
COLUMNS = (
    ("姓名（中文）", "name"), ("姓名（英文）", "english_name"), ("别名", "alias"), ("性别", "gender"),
    ("手机号码", "mobile"), ("个人邮箱", "personal_email"), ("出生日期", "birth_date"), ("国籍（地区）", "nationality"),
    ("民族", "ethnicity"), ("户口类型", "hukou_type"), ("户口所在地", "hukou_place"), ("籍贯", "native_place"),
    ("现居住地址", "home_address"), ("政治面貌", "political_status"), ("婚姻状况", "marital_status"), ("首次参加工作日期", "first_work_date"),
    ("社保账号", "social_account"), ("公积金账号", "fund_account"), ("工号", "number"), ("工作邮箱", "email"),
    ("职务", "job"), ("职级", "job_level"), ("序列", "job_family"), ("部门 (全路径)", "department"),
    ("直属上级", "manager"), ("虚线上级", "dotted_manager"), ("人员类型", "employment_type"), ("分机号", "extension"),
    ("国家 / 地区", "work_country"), ("工作地点", "work_location"), ("工位", "workplace_seat"), ("入职日期", "hire_date"),
    ("试用期（月）", "probation_months"), ("转正日期", "conversion_date"), ("转正状态", "conversion_status"), ("公司", "company"),
    ("用户 ID", "source_user_id"), ("备注", "remarks"), ("开户行", "bank_name"), ("开户人姓名", "bank_holder"),
    ("银行卡号", "bank_number"), ("证件类型", "identity_type"), ("证件号", "identity_number"), ("有效期至", "identity_end"),
    ("最高学历", "education_level"), ("最高学历学校", "school"), ("最高学历开始日期", "education_start"), ("最高学历结束日期", "education_end"),
    ("最高学历专业", "major"), ("最高学位", "degree"), ("前工作公司", "previous_company"), ("前工作部门", "previous_department"),
    ("前工作职位", "previous_job"), ("前工作开始日期", "previous_start"), ("前工作结束日期", "previous_end"), ("前工作描述", "previous_description"),
    ("主要紧急联系人姓名", "emergency_name"), ("主要紧急联系人关系", "emergency_relation"), ("主要紧急联系人电话", "emergency_phone"),
    ("最新合同公司", "contract_company"), ("最新合同类型", "contract_type"), ("最新合同开始日期", "contract_start"),
    ("最新合同到期日期", "contract_end"), ("劳动合同签订次数", "contract_sign_count"),
)
LABELS = {key: label for label, key in COLUMNS}
CORE_KEYS = {"name", "number", "email", "job", "department", "manager", "employment_type", "work_location", "hire_date"}
DATES = {
    "birth_date", "first_work_date", "hire_date", "conversion_date", "identity_end", "education_start", "education_end",
    "previous_start", "previous_end", "contract_start", "contract_end",
}
COUNTS = {"probation_months", "contract_sign_count"}
IDENTIFIERS = {"number", "mobile", "social_account", "fund_account", "source_user_id", "extension", "bank_number", "identity_number", "emergency_phone"}


class InvalidRosterWorkbook(Exception):
    """An Excel file cannot be interpreted as a complete roster upload."""


class InvalidRosterCell(InvalidRosterWorkbook):
    """A formula or Excel error must be replaced with an actual value."""


@dataclass(frozen=True)
class RosterRow:
    """One Excel row with normalized values and any cell errors keyed by field."""

    line: int
    values: dict[str, str | int]
    issues: dict[str, str] = field(default_factory=dict)
    invalid_values: dict[str, str] = field(default_factory=dict)


def read_xml(archive: ZipFile, name: str) -> ET.Element:
    raw = archive.read(name)
    if re.search(rb"<!\s*(?:DOCTYPE|ENTITY)", raw, re.IGNORECASE):
        raise InvalidRosterWorkbook("Excel 文件包含不支持的 XML 声明")
    return ET.fromstring(raw)


def roster_sheet(archive: ZipFile, workbook: ET.Element, sheet_name: str = SHEET) -> str:
    sheets = workbook.find(f"{XLS}sheets")
    target = next((item for item in sheets if item.get("name") == sheet_name), None) if sheets is not None else None
    if target is None:
        raise InvalidRosterWorkbook("找不到「在职人员」工作表，请使用员工信息模板")
    relationships = read_xml(archive, "xl/_rels/workbook.xml.rels")
    link = next((item for item in relationships.iter(REL) if item.get("Id") == target.get(REL_ID)), None)
    if link is None or link.get("TargetMode") == "External":
        raise InvalidRosterWorkbook("在职人员工作表的地址无效")
    path = link.attrib["Target"]
    return posixpath.normpath(path.lstrip("/") if path.startswith("/") else posixpath.join("xl", path))


def entry_text(element: ET.Element) -> str:
    return "".join(node.text or "" for node in (*element.findall(f"{XLS}t"), *element.findall(f"{XLS}r/{XLS}t")))


def column_index(letters: str) -> int:
    index = 0
    for letter in letters:
        index = index * 26 + ord(letter) - 64
    return index - 1


def column_name(index: int) -> str:
    value = index + 1
    letters = ""
    while value:
        value, digit = divmod(value - 1, 26)
        letters = chr(65 + digit) + letters
    return letters


def cell_text(cell: ET.Element, strings: list[str]) -> tuple[str, str]:
    if cell.find(f"{XLS}f") is not None or cell.get("t") == "e":
        raise InvalidRosterCell(f"单元格 {cell.get('r', '')} 含公式或错误，请填写实际值")
    kind = cell.get("t", "n")
    text = cell.findtext(f"{XLS}v", "")
    if kind == "inlineStr":
        inline = cell.find(f"{XLS}is")
        return (entry_text(inline) if inline is not None else "").strip(), "text"
    if kind == "s":
        index = int(text)
        if not 0 <= index < len(strings):
            raise InvalidRosterWorkbook("Excel 的文本索引无效")
        return strings[index].strip(), "text"
    return text.strip(), kind


def roster_value(key: str, value: str, kind: str, date_base: date) -> str | int:
    if key in DATES and kind == "n":
        number = Decimal(value)
        days = int(number)
        if days < 0 or (date_base == DATE_BASE and days == 60):
            raise ValueError("日期序号无效")
        if date_base == DATE_BASE and days < 60:
            days += 1
        return (date_base + timedelta(days=days)).isoformat()
    if key in DATES and not (key == "identity_end" and value == "长期"):
        match = re.fullmatch(r"(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日|T\d\d:.*)?", normalize("NFKC", value))
        if not match:
            raise ValueError("请填写有效日期，如 2026.11.16 或 2026-11-16")
        try:
            return date(*(int(part) for part in match.groups())).isoformat()
        except ValueError as error:
            raise ValueError("日期不存在，请核对年月日") from error
    if key in COUNTS or kind == "n":
        number = Decimal(value)
        if not number.is_finite() or abs(number) >= Decimal("1e16"):
            raise ValueError("数值超出 Excel 精度，请改用文本填写编号")
        integer = number == number.to_integral_value()
        if key in COUNTS:
            if not integer or number < 0:
                raise ValueError("请填写非负整数")
            return int(number)
        if key in IDENTIFIERS and (not integer or abs(number) >= Decimal("1e15")):
            raise ValueError("编号请使用文本，避免 Excel 截断")
        return str(int(number)) if integer else format(number, "f")
    return value


def header_key(value: str) -> str:
    return re.sub(r"\s+", "", normalize("NFKC", value))


def read_roster(contents: bytes, *, collect_issues: bool = False) -> list[RosterRow]:
    """Validate the template and optionally retain row errors for correction in review."""
    try:
        with ZipFile(BytesIO(contents)) as archive:
            if sum(item.file_size for item in archive.infolist()) > MAX_EXPANDED_BYTES:
                raise InvalidRosterWorkbook("Excel 解压后过大，请拆分文件")
            workbook = read_xml(archive, "xl/workbook.xml")
            sheet = read_xml(archive, roster_sheet(archive, workbook))
            settings = workbook.find(f"{XLS}workbookPr")
            date_base = date(1904, 1, 1) if settings is not None and settings.get("date1904") in {"1", "true"} else DATE_BASE
            strings = [entry_text(item) for item in read_xml(archive, "xl/sharedStrings.xml")] if "xl/sharedStrings.xml" in archive.namelist() else []
            header = None
            rows = []
            seen_lines = set()
            for row in sheet.findall(f"{XLS}sheetData/{XLS}row"):
                line = int(row.attrib["r"])
                if line < 1 or line in seen_lines:
                    raise InvalidRosterWorkbook("Excel 的行号无效或重复")
                seen_lines.add(line)
                values = {}
                issues = {}
                seen_columns = set()
                for cell in row.findall(f"{XLS}c"):
                    match = CELL.fullmatch(cell.attrib["r"])
                    if not match or int(match[2]) != line:
                        raise InvalidRosterWorkbook("Excel 的单元格地址无效")
                    index = column_index(match[1])
                    if index in seen_columns:
                        raise InvalidRosterWorkbook("Excel 的单元格地址重复")
                    seen_columns.add(index)
                    try:
                        value, kind = cell_text(cell, strings)
                    except InvalidRosterCell as error:
                        if not collect_issues or line == 1 or index >= len(COLUMNS):
                            raise
                        issues[COLUMNS[index][1]] = str(error)
                        continue
                    if value:
                        if index >= len(COLUMNS):
                            raise InvalidRosterWorkbook(f"第 {line} 行包含模板之外的列")
                        values[index] = (value, kind)
                if line == 1:
                    header = [header_key(values.get(index, ("", ""))[0]) for index in range(len(COLUMNS))]
                    if header != [header_key(label) for label, _ in COLUMNS]:
                        raise InvalidRosterWorkbook("表头与员工信息模板不一致，请保留原有 64 列及顺序")
                    continue
                if not values and not issues:
                    continue
                if line > MAX_ROWS + 1:
                    raise InvalidRosterWorkbook(f"每批最多导入 {MAX_ROWS} 行")
                result = {}
                invalid_values = {}
                for index, (value, kind) in values.items():
                    label, key = COLUMNS[index]
                    try:
                        result[key] = roster_value(key, value, kind, date_base)
                    except (InvalidOperation, OverflowError, ValueError) as error:
                        detail = str(error) if isinstance(error, ValueError) else "数值或日期无效"
                        if not collect_issues:
                            raise InvalidRosterWorkbook(f"第 {line} 行 · {label}：{detail}") from error
                        issues[key] = detail
                        invalid_values[key] = value[:1000]
                rows.append(RosterRow(line, result, issues, invalid_values))
            if header is None or not rows:
                raise InvalidRosterWorkbook("请在员工信息模板中填写至少一行员工资料")
            return rows
    except (BadZipFile, ET.ParseError, KeyError, TypeError, ValueError, RuntimeError, EOFError) as error:
        raise InvalidRosterWorkbook("无法读取文件，请上传有效的员工信息 .xlsx 文件") from error


def write_roster(rows: list[dict[str, str | int]]) -> bytes:
    """Keep the original worksheet layout, styles and hidden validation sheet."""
    if len(rows) > MAX_ROWS:
        raise InvalidRosterWorkbook(f"原模板最多容纳 {MAX_ROWS} 行")
    output = BytesIO()
    with ZipFile(TEMPLATE) as template, ZipFile(output, "w") as book:
        path = roster_sheet(template, read_xml(template, "xl/workbook.xml"))
        model = read_xml(template, path)
        styles = {index: interval.get("style", "0") for interval in model.findall(f"{XLS}cols/{XLS}col")
                  for index in range(int(interval.attrib["min"]) - 1, int(interval.attrib["max"]))}
        serialized = []
        for number, row in enumerate(rows, 2):
            cells = []
            for index, (_, key) in enumerate(COLUMNS):
                value = row.get(key)
                if value in (None, ""):
                    continue
                reference = f'{column_name(index)}{number}'
                style = styles.get(index, "0")
                day = date.fromisoformat(str(value)) if key in DATES and value != "长期" else None
                if day and day >= date(1900, 1, 1):
                    serial = (day - DATE_BASE).days - int(day < date(1900, 3, 1))
                    cells.append(f'<c r="{reference}" s="{style}"><v>{serial}</v></c>')
                elif key in COUNTS:
                    cells.append(f'<c r="{reference}" s="{style}"><v>{value}</v></c>')
                else:
                    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", str(value)):
                        raise InvalidRosterWorkbook(f"第 {number} 行 · {LABELS[key]}：请移除文本中的控制字符")
                    cells.append(f'<c r="{reference}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{escape(str(value))}</t></is></c>')
            serialized.append(f'<row r="{number}">{"".join(cells)}</row>')
        for item in template.infolist():
            content = template.read(item)
            if item.filename == path:
                xml = content.decode("utf-8")
                xml = re.sub(r'<dimension ref="[^"]+"', f'<dimension ref="A1:BL{len(rows) + 1}"', xml, count=1)
                xml = xml.replace("</sheetData>", "".join(serialized) + "</sheetData>", 1)
                content = xml.encode("utf-8")
            book.writestr(copy(item), content)
    return output.getvalue()
