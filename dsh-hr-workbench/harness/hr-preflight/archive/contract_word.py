"""Normalize editable contract Word files and preserve formatted text runs."""

from collections import Counter
from copy import copy
from io import BytesIO
import posixpath
import re
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

from employment_proof import DOCUMENT_XML, PLACEHOLDER, WORD_NS, InvalidProofTemplate, WordParagraph, parse_word_xml


FIELDS = {"name": "姓名", "number": "工号", "company": "签约主体", "department": "部门", "job": "岗位",
          "hire_date": "入职日期", "contract_start": "合同开始日期", "contract_end": "合同到期日期", "salary": "薪资"}
REQUIRED = frozenset(FIELDS) - {"department"}
PRIVATE_FIELDS = {"identity_number": "证件号", "mobile": "手机号码", "home_address": "通讯地址", "personal_email": "个人邮箱"}
CONTRACT_FIELDS = {**FIELDS, **PRIVATE_FIELDS}
ALIASES = {**{label: label for label in FIELDS.values()}, "乙方": "姓名", "乙方姓名": "姓名", "员工姓名": "姓名", "员工工号": "工号",
           "甲方": "签约主体", "甲方名称": "签约主体", "用人单位": "签约主体", "工作岗位": "岗位", "职务": "岗位",
           "合同起始日期": "合同开始日期", "合同终止日期": "合同到期日期", "工资": "薪资", "基本工资": "薪资"}
PRIVATE_LABELS = {**{label: label for label in PRIVATE_FIELDS.values()}, "居民身份证号码": "证件号", "身份证号码": "证件号",
                  "身份证号": "证件号", "证件号码": "证件号", "联系电话": "手机号码", "手机号": "手机号码",
                  "家庭住址": "通讯地址", "银行卡号": None, "银行账号": None}
WORD_HEADER_FOOTER = re.compile(r"word/(?:header|footer)[0-9]+\.xml")
EXTRA_TEXT = re.compile(r"word/(?:header[0-9]+|footer[0-9]+|footnotes|endnotes)\.xml")
BLANK = r"(?:[_＿﹏]{2,}|[.．·…]{3,}|[ \u00a0\u3000]{3,}|【\s*】)"
LABELS = "|".join(re.escape(label) for label in sorted((*ALIASES, *PRIVATE_LABELS), key=len, reverse=True))
SLOT = re.compile(rf"(?P<label>{LABELS})[ \t]*[:：][ \t]*(?P<blank>{BLANK})")
LABELED_VALUE = re.compile(rf"^\s*(?P<label>{LABELS})\s*[:：]\s*(?P<value>.+?)\s*$")
PRIVATE_TEXT = re.compile(r"[A-Za-z0-9_.%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?<!\d)(?:1[3-9]\d{9}|\d{15,19}|\d{17}[Xx])(?!\d)")
UNSUPPORTED = frozenset(("altChunk", "drawing", "pict", "object", "txbxContent", "ins", "del", "moveFrom", "moveTo",
                         "fldSimple", "fldChar", "instrText", "dataBinding", "documentProtection"))
COMMENT_MARKS = frozenset(("commentRangeStart", "commentRangeEnd", "commentReference"))
WORD_LAYOUT_PARTS = re.compile(r"word/(?:document|styles(?:WithEffects)?|settings|webSettings|fontTable|numbering|theme/theme[0-9]+)\.xml")
WORD_REL_PARTS = re.compile(r"word/_rels/(?:document|header[0-9]+|footer[0-9]+|footnotes|endnotes|numbering|settings)\.xml\.rels")


def contract_parts(package: ZipFile) -> tuple[str, ...]:
    """Locate the ordinary Word headers and footers eligible for contract fields."""
    return tuple(name for name in package.namelist() if WORD_HEADER_FOOTER.fullmatch(name))


def private_placeholders(contents):
    """Find optional private fields requested by the approved template's visible parts."""
    try:
        with ZipFile(BytesIO(contents)) as package:
            if sum(item.file_size for item in package.infolist()) > 40 * 1024 * 1024:
                raise InvalidProofTemplate("合同模板过大，请重新批准精简后的版本")
            labels = set()
            for part in (DOCUMENT_XML, *contract_parts(package)):
                document = parse_word_xml(package.read(part))
                for paragraph in document.getElementsByTagNameNS(WORD_NS, "p"):
                    labels.update(match[1] for match in PLACEHOLDER.finditer(WordParagraph(paragraph).text))
    except (BadZipFile, KeyError, ExpatError, RuntimeError) as error:
        raise InvalidProofTemplate("无法读取获批的 Word 模板") from error
    return [key for key, label in PRIVATE_FIELDS.items() if label in labels]


def dropped(name):
    """Identify privacy metadata and annotation parts removed before publication."""
    return name.startswith(("docProps/", "customXml/", "word/comments", "word/people", "word/_rels/comments", "word/_rels/people"))


def slot_content(label):
    """Translate a legacy label to a reusable placeholder or blank protected value."""
    canonical = slot_label(label)
    return "________" if canonical is None else "{{" + canonical + "}}"


def slot_label(label):
    """Find the canonical supported field for a recognized label."""
    return PRIVATE_LABELS[label] if label in PRIVATE_LABELS else ALIASES[label]


def normalize_paragraph(element, known, fields):
    """Replace recognizable slots and matching employee values without rewriting the clauses."""
    paragraph = WordParagraph(element)
    replacements = []
    cleared = 0
    for match in PLACEHOLDER.finditer(paragraph.text):
        label = match[1].strip()
        if label not in ALIASES and label not in PRIVATE_LABELS:
            raise InvalidProofTemplate("存在无法识别的占位符，请按审核卡中的字段名称修正文档")
        replacements.append((*match.span(), slot_content(label)))
        if canonical := slot_label(label):
            fields[canonical] += 1
    for match in SLOT.finditer(paragraph.text):
        label = match['label']
        replacements.append((*match.span('blank'), slot_content(label)))
        if canonical := slot_label(label):
            fields[canonical] += 1
    labeled = LABELED_VALUE.fullmatch(paragraph.text)
    if not replacements and labeled:
        label, value = labeled['label'], labeled['value']
        if label in PRIVATE_LABELS or value in known.get(ALIASES.get(label), ()):
            replacements.append((*labeled.span('value'), slot_content(label)))
            if canonical := slot_label(label):
                fields[canonical] += 1
            if label in PRIVATE_LABELS:
                cleared += 1
        else:
            raise InvalidProofTemplate("有字段已填值且无法与档案安全匹配，请把该值改为空位或明确的占位符后重试")
    paragraph.replace(replacements)
    if PRIVATE_TEXT.search(paragraph.text) or any(value in paragraph.text for value in known.get(None, ())):
        raise InvalidProofTemplate("仍检测到可能的个人信息，请先脱敏该段再重新上传")
    return cleared


def fill_table_cells(document):
    """Convert a field label followed by an empty table cell to an explicit labeled slot."""
    for row in document.getElementsByTagNameNS(WORD_NS, "tr"):
        cells = [child for child in row.childNodes if child.namespaceURI == WORD_NS and child.localName == 'tc']
        for label_cell, value_cell in zip(cells, cells[1:]):
            labels = label_cell.getElementsByTagNameNS(WORD_NS, "p")
            values = value_cell.getElementsByTagNameNS(WORD_NS, "p")
            if len(labels) != 1 or len(values) != 1:
                continue
            label = WordParagraph(labels[0]).text.strip().rstrip("：:").strip()
            value = WordParagraph(values[0])
            if label not in ALIASES and label not in PRIVATE_LABELS:
                continue
            if value.text.strip() and not re.fullmatch(BLANK, value.text):
                continue
            if value.text:
                value.replace([(0, len(value.text), slot_content(label))])
                continue
            prefix = values[0].prefix
            run = document.createElementNS(WORD_NS, f"{prefix}:r" if prefix else "r")
            text = document.createElementNS(WORD_NS, f"{prefix}:t" if prefix else "t")
            text.appendChild(document.createTextNode(slot_content(label)))
            run.appendChild(text)
            values[0].appendChild(run)


def normalize_contract(contents, known):
    """Generate a reviewable DOCX with canonical placeholders and stripped personal metadata."""
    fields = Counter()
    cleaned = Counter()
    regions = set()
    output = BytesIO()
    try:
        with ZipFile(BytesIO(contents)) as source, ZipFile(output, "w") as target:
            entries = [entry for entry in source.infolist() if not entry.is_dir()]
            names = [entry.filename for entry in entries]
            if (len(names) != len(set(names)) or len(names) > 200 or DOCUMENT_XML not in names
                or "_rels/.rels" not in names or "[Content_Types].xml" not in names
                or sum(entry.file_size for entry in entries) > 40 * 1024 * 1024):
                raise InvalidProofTemplate("Word 文档结构不完整或超过可预览的大小")
            for entry in entries:
                name = entry.filename
                if name.startswith('/') or '\\' in name or '..' in name.split('/'):
                    raise InvalidProofTemplate("Word 文档含无效的部件路径")
                if dropped(name):
                    cleaned["annotations" if name.startswith('word/') else "metadata"] += 1
                    continue
                if not name.endswith((".xml", ".rels")):
                    raise InvalidProofTemplate("请移除合同中的图片、扫描签名或嵌入文件后重新上传")
                if (name not in ('[Content_Types].xml', '_rels/.rels') and not WORD_LAYOUT_PARTS.fullmatch(name)
                    and not EXTRA_TEXT.fullmatch(name) and not WORD_REL_PARTS.fullmatch(name)):
                    raise InvalidProofTemplate("Word 含无法安全处理的附加部件，请另存为标准 DOCX 后重新上传")
                document = parse_word_xml(source.read(entry))
                if name.endswith('.rels') or name == '[Content_Types].xml':
                    for node in list(document.documentElement.childNodes):
                        if node.nodeType != node.ELEMENT_NODE:
                            continue
                        if node.getAttribute('TargetMode') == 'External':
                            raise InvalidProofTemplate("请移除合同中的外部链接或嵌入内容后重新上传")
                        if name == '[Content_Types].xml':
                            reference = node.getAttribute('PartName').lstrip('/')
                        else:
                            directory = name.partition('/_rels/')[0] if '/_rels/' in name else ''
                            target_path = node.getAttribute('Target')
                            reference = posixpath.normpath(posixpath.join(directory, target_path)).lstrip('/')
                        if dropped(reference):
                            node.parentNode.removeChild(node)
                else:
                    for node in list(document.getElementsByTagNameNS(WORD_NS, '*')):
                        if node.localName in UNSUPPORTED:
                            raise InvalidProofTemplate("请先接受修订并移除文本框、域或受保护内容，再上传可编辑 DOCX")
                        if node.localName in COMMENT_MARKS:
                            node.parentNode.removeChild(node)
                    if name == DOCUMENT_XML or EXTRA_TEXT.fullmatch(name):
                        regions.add("body" if name == DOCUMENT_XML else "header" if "header" in name else "footer" if "footer" in name else "notes")
                        can_fill = name == DOCUMENT_XML or WORD_HEADER_FOOTER.fullmatch(name)
                        if can_fill:
                            fill_table_cells(document)
                        for element in document.getElementsByTagNameNS(WORD_NS, "p"):
                            if can_fill:
                                cleaned['private'] += normalize_paragraph(element, known, fields)
                            else:
                                text = WordParagraph(element).text
                                if PLACEHOLDER.search(text) or PRIVATE_TEXT.search(text) or any(value in text for value in known.get(None, ())):
                                    raise InvalidProofTemplate("脚注或尾注仍包含变量或个人信息，请修正文档再上传")
                target.writestr(copy(entry), document.toxml(encoding='utf-8'))
    except (BadZipFile, ExpatError, EOFError, RuntimeError, OSError, NotImplementedError) as error:
        raise InvalidProofTemplate("无法读取旧合同，请上传未加密的可编辑 DOCX") from error
    return output.getvalue(), dict(fields), dict(cleaned), sorted(regions)
