"""Write workbooks with literal text and decimal values."""
from decimal import Decimal
from dataclasses import dataclass
from io import BytesIO
import re
from xml.etree.ElementTree import Element, SubElement, tostring
from zipfile import ZIP_DEFLATED, ZipFile


NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"


@dataclass(frozen=True)
class CalculatedCell:
    """A trusted app formula with a cached numeric result."""
    formula: str
    cached: Decimal


def write_sheet(name: str, rows: list) -> bytes:
    """Write literal inline cells so user text such as '=' is never a formula."""
    return write_book([(name, rows)])


def sheet_xml(rows: list) -> bytes:
    sheet = Element("worksheet", xmlns=NS)
    data = SubElement(sheet, "sheetData")
    for index, values in enumerate(rows, 1):
        row = SubElement(data, "row", r=str(index))
        for value in values:
            if isinstance(value, CalculatedCell):
                cell = SubElement(row, "c")
                SubElement(cell, "f").text = value.formula
                SubElement(cell, "v").text = str(value.cached)
            elif isinstance(value, (int, Decimal)):
                SubElement(SubElement(row, "c"), "v").text = str(value)
            else:
                SubElement(SubElement(SubElement(row, "c", t="inlineStr"), "is"),
                           "t", attrib={"{http://www.w3.org/XML/1998/namespace}space": "preserve"}).text = re.sub(
                               r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(value))
    return tostring(sheet, encoding="utf-8")


def write_book(sheets: list[tuple[str, list]]) -> bytes:
    """Write one or more sheets in order; the first sheet is opened by default."""
    workbook = Element("workbook", xmlns=NS, attrib={"xmlns:r": REL})
    listed = SubElement(workbook, "sheets")
    workbook_rels = Element("Relationships", xmlns=PACKAGE_REL)
    overrides = ""
    for number, (name, _) in enumerate(sheets, 1):
        SubElement(listed, "sheet", name=name, sheetId=str(number), attrib={"r:id": f"rId{number}"})
        SubElement(workbook_rels, "Relationship", Id=f"rId{number}", Type=f"{REL}/worksheet", Target=f"worksheets/sheet{number}.xml")
        overrides += (f'<Override PartName="/xl/worksheets/sheet{number}.xml" '
                      'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>')
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml",
                         '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                         '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                         '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                         + overrides + '</Types>')
        relationships = Element("Relationships", xmlns=PACKAGE_REL)
        SubElement(relationships, "Relationship", Id="rId1", Type=f"{REL}/officeDocument", Target="xl/workbook.xml")
        archive.writestr("_rels/.rels", tostring(relationships, encoding="utf-8"))
        archive.writestr("xl/_rels/workbook.xml.rels", tostring(workbook_rels, encoding="utf-8"))
        archive.writestr("xl/workbook.xml", tostring(workbook, encoding="utf-8"))
        for number, (_, rows) in enumerate(sheets, 1):
            archive.writestr(f"xl/worksheets/sheet{number}.xml", sheet_xml(rows))
    return output.getvalue()
