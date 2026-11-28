"""Fill an empty tenant-provided Feishu new-employee workbook with approved fields."""

from copy import copy
from io import BytesIO
import re
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

from roster_excel import (
    MAX_EXPANDED_BYTES, MAX_ROWS, XLS, InvalidRosterWorkbook, cell_text, column_index,
    column_name, entry_text, header_key, read_xml, roster_sheet,
)


FIELDS = {
    "姓名": "name", "姓名(中文)": "name", "员工姓名": "name", "工号": "number", "员工工号": "number", "员工编号": "number",
    "手机号码": "mobile", "手机号": "mobile", "手机": "mobile", "部门": "department", "所属部门": "department",
    "部门(全路径)": "department", "岗位": "job", "职务": "job", "职位": "job", "入职日期": "hire_date", "入职时间": "hire_date",
    "雇员类型": "employment_type", "人员类型": "employment_type", "员工类型": "employment_type",
    "工作邮箱": "email", "企业邮箱": "email", "邮箱": "email",
    "工作地点": "work_location", "办公地点": "work_location",
}
REQUIRED = {"name", "number"}
MAX_HEADER_ROWS = 20


def inspect_sheet(sheet, strings):
    for row in sheet.findall(f"{XLS}sheetData/{XLS}row")[:MAX_HEADER_ROWS]:
        columns, required, unsupported = {}, set(), []
        for cell in row.findall(f"{XLS}c"):
            if cell.find(f"{XLS}f") is not None:
                continue
            raw = header_key(cell_text(cell, strings)[0])
            label = re.sub(r"[*(（]?必填[)）]?", "", raw).strip("*")
            key = FIELDS.get(label)
            if key:
                index = column_index(re.match(r"[A-Z]+", cell.attrib["r"])[0])
                columns[index] = key
                if raw != label:
                    required.add(key)
            elif raw != label:
                unsupported.append(label)
        if REQUIRED <= set(columns.values()):
            if unsupported:
                raise InvalidRosterWorkbook("飞书模板包含工作台无法填写的必填列：" + "、".join(unsupported))
            if len(set(columns.values())) != len(columns):
                raise InvalidRosterWorkbook("飞书模板含重复的人员字段，请检查表头")
            return row, columns, required | REQUIRED
    return None


def fill_new_roster(template: bytes, employees: list[dict[str, str]]) -> bytes:
    """Keep the uploaded workbook and fill only the recognized, blank personnel sheet."""
    if not 1 <= len(employees) <= MAX_ROWS:
        raise InvalidRosterWorkbook(f"每个飞书文件支持 1 至 {MAX_ROWS} 人")
    output = BytesIO()
    try:
        with ZipFile(BytesIO(template)) as archive, ZipFile(output, "w") as result:
            entries = archive.infolist()
            if sum(item.file_size for item in entries) > MAX_EXPANDED_BYTES:
                raise InvalidRosterWorkbook("飞书模板解压后过大")
            workbook = read_xml(archive, "xl/workbook.xml")
            strings = [entry_text(item) for item in read_xml(archive, "xl/sharedStrings.xml")] if "xl/sharedStrings.xml" in archive.namelist() else []
            candidates = []
            for tab in workbook.findall(f"{XLS}sheets/{XLS}sheet"):
                if tab.get("state", "visible") != "visible":
                    continue
                path = roster_sheet(archive, workbook, tab.attrib["name"])
                sheet = read_xml(archive, path)
                match = inspect_sheet(sheet, strings)
                if match:
                    candidates.append((path, sheet, match))
            if len(candidates) != 1:
                raise InvalidRosterWorkbook("请选择飞书「批量添加人员」空白模板，填写表需包含姓名和工号列")
            path, sheet, (header, columns, required) = candidates[0]
            data = fill_rows(sheet, header, columns, required, employees)
            for entry in entries:
                content = archive.read(entry)
                if entry.filename == path:
                    content = replace_sheet_data(content, data)
                result.writestr(copy(entry), content)
    except (BadZipFile, ET.ParseError, KeyError, TypeError, ValueError, RuntimeError, EOFError, IndexError) as error:
        raise InvalidRosterWorkbook("无法读取飞书模板，请重新下载空白 .xlsx 模板") from error
    return output.getvalue()


def fill_rows(sheet, header, columns, required, employees):
    data = sheet.find(f"{XLS}sheetData")
    first = int(header.attrib["r"]) + 1
    existing = {int(row.attrib["r"]): row for row in data if int(row.attrib["r"]) >= first}
    if any(cell.get("t") == "s" or cell.find(f"{XLS}f") is not None or cell_text(cell, [])[0]
           for row in existing.values() for cell in row):
        raise InvalidRosterWorkbook("模板已有数据，请使用飞书下载的空白模板")
    labels = {key: label for label, key in reversed(tuple(FIELDS.items()))}
    styles = {col: entry.get("style") for entry in sheet.findall(f"{XLS}cols/{XLS}col")
              for col in columns if int(entry.attrib["min"]) - 1 <= col < int(entry.attrib["max"])}
    for number, person in enumerate(employees, first):
        missing = sorted(key for key in required if not person.get(key))
        if missing:
            raise InvalidRosterWorkbook(f"工号 {person['number']} 缺少飞书必填字段：" + "、".join(labels[key] for key in missing))
        row = existing.get(number)
        if row is None:
            row = ET.SubElement(data, f"{XLS}row", {"r": str(number)})
        for index, key in sorted(columns.items()):
            value = person.get(key)
            if not value:
                continue
            if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", value):
                raise InvalidRosterWorkbook(f"工号 {person['number']} 的{labels[key]}含有无效字符")
            ref = f"{column_name(index)}{number}"
            cell = next((item for item in row if item.get("r") == ref), None)
            if cell is None:
                cell = ET.SubElement(row, f"{XLS}c", {"r": ref})
                if styles.get(index):
                    cell.set("s", styles[index])
            cell[:] = []
            cell.set("t", "inlineStr")
            ET.SubElement(ET.SubElement(cell, f"{XLS}is"), f"{XLS}t").text = value
        row[:] = sorted(row, key=lambda cell: column_index(re.match(r"[A-Z]+", cell.attrib["r"])[0]))
    data[:] = sorted(data, key=lambda row: int(row.attrib["r"]))
    return data


def replace_sheet_data(content, data):
    # Keep the original root and extension namespaces used by Excel compatibility attributes.
    prefix = rb"(?:[\w.-]+:)?"
    body = rb"<" + prefix + rb"sheetData(?:\s[^>]*)?>.*?</" + prefix + rb"sheetData\s*>"
    serialized = ET.tostring(data, encoding="utf-8")
    updated, count = re.subn(body, lambda _match: serialized, content, count=1, flags=re.DOTALL)
    if count != 1:
        raise InvalidRosterWorkbook("无法写入飞书模板的人员工作表")
    return re.sub(rb"<" + prefix + rb"dimension\b[^>]*/>", b"", updated, count=1)
