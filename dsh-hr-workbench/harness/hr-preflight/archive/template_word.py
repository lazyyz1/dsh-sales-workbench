"""Inspect and rewrite eligible Word template parts and optional static pictures."""

from copy import copy
from io import BytesIO
import posixpath
import re
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

from contract_word import COMMENT_MARKS, EXTRA_TEXT, UNSUPPORTED, WORD_LAYOUT_PARTS, WORD_REL_PARTS, dropped
from employment_proof import DOCUMENT_XML, InvalidProofTemplate, WORD_NS, WordParagraph, parse_word_xml

MEDIA = re.compile(r"word/media/[A-Za-z0-9_-]+\.(?:png|jpe?g)", re.IGNORECASE)
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
DRAW_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
PICTURE_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture"
SAFE_PICTURE = {WP_NS, DRAW_NS, PICTURE_NS, WORD_NS}
PACKAGE_PARTS = frozenset(("[Content_Types].xml", "_rels/.rels"))
MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"
PAGE_FIELD = re.compile(r"PAGE(?:\s+\\\*\s+MERGEFORMAT)?", re.IGNORECASE)
PAGE_WORD_NODES = {"drawing", "pict", "txbxContent", "p", "pPr", "pStyle", "r", "rPr", "noProof", "t", "fldChar", "instrText",
                   "jc", "rFonts", "sz", "szCs", "color", "lang", "b", "i", "spacing", "tabs", "tab", "pBdr"}


def text_content(element):
    """Return a Word element's direct text."""
    return "".join(node.data for node in element.childNodes if node.nodeType == node.TEXT_NODE)


def detach_page_numbers(document):
    """Set aside footer-only PAGE decorations so drafting can retain Word pagination."""
    held = []
    for box in document.getElementsByTagNameNS(MC_NS, "AlternateContent"):
        fields = list(box.getElementsByTagNameNS(WORD_NS, "instrText"))
        if not fields or not all(PAGE_FIELD.fullmatch(text_content(node).strip()) for node in fields):
            continue
        descendants = list(box.getElementsByTagName("*"))
        if any(node.namespaceURI == WORD_NS and node.localName not in PAGE_WORD_NODES
               or any(attribute.namespaceURI == REL_NS or attribute.localName in ("src", "href", "relid", "link", "embed")
                      for attribute in node.attributes.values())
               or node.localName in ("OLEObject", "script", "blip")
               or (node.localName == "imagedata" and (node.childNodes or any(
                   attribute.localName != "title" or attribute.value for attribute in node.attributes.values())))
               for node in descendants):
            continue
        if any(not re.fullmatch(r"\s*[0-9]*\s*", text_content(node)) for node in box.getElementsByTagNameNS(WORD_NS, "t")):
            continue
        parent = box.parentNode
        marker = document.createComment("workbench-page-number")
        parent.replaceChild(marker, box)
        held.append((parent, marker, box))
    return held


def paragraphs(contents):
    """Yield stable part names, paragraph positions and visible text in a reviewed Word."""
    with ZipFile(BytesIO(contents)) as package:
        for part in text_parts(package):
            document = parse_word_xml(package.read(part))
            for index, element in enumerate(document.getElementsByTagNameNS(WORD_NS, "p")):
                yield part, index, WordParagraph(element).text


def text_parts(package):
    """List the body followed by headers, footers, footnotes and endnotes."""
    return (DOCUMENT_XML, *sorted(name for name in package.namelist() if EXTRA_TEXT.fullmatch(name)))


def check_images(document, relationships, strip):
    """Validate image references and return the embedded IDs used by a text part."""
    used = set()
    for drawing in list(document.getElementsByTagNameNS(WORD_NS, "drawing")):
        elements = list(drawing.getElementsByTagName("*"))
        images = drawing.getElementsByTagNameNS(DRAW_NS, "blip")
        if (len(images) != 1 or len(drawing.getElementsByTagNameNS(PICTURE_NS, "pic")) != 1
            or any(node.namespaceURI not in SAFE_PICTURE or node.localName in UNSUPPORTED for node in elements)
            or any(node.hasAttributeNS(REL_NS, "link") for node in elements)
            or images[0].getAttributeNS(REL_NS, "embed") not in relationships):
            raise InvalidProofTemplate("Word 仅支持内嵌 PNG 或 JPEG 固定图片")
        if strip:
            drawing.parentNode.removeChild(drawing)
        else:
            used.add(images[0].getAttributeNS(REL_NS, "embed"))
            for node in elements:
                for attribute in ("title", "descr"):
                    if node.hasAttribute(attribute):
                        node.removeAttribute(attribute)
    return used


def checked_package(contents, *, keep_images, edit=None, preserve_pagination=False):
    """Validate the supported DOCX subset, sanitize metadata and rewrite the selected parts."""
    output = BytesIO()
    try:
        with ZipFile(BytesIO(contents)) as source, ZipFile(output, "w") as target:
            entries = [entry for entry in source.infolist() if not entry.is_dir()]
            names = [entry.filename for entry in entries]
            media = {name for name in names if MEDIA.fullmatch(name)}
            if (len(names) != len(set(names)) or len(names) > 200 or not PACKAGE_PARTS | {DOCUMENT_XML} <= set(names)
                or sum(entry.file_size for entry in entries) > 40 * 1024 * 1024):
                raise InvalidProofTemplate("Word 文档结构不完整或超过可预览的大小")
            relationships = {}
            parsed = {}
            media_entries = {}
            for entry in entries:
                name = entry.filename
                if name.startswith("/") or "\\" in name or ".." in name.split("/"):
                    raise InvalidProofTemplate("Word 文档含无效的部件路径")
                if dropped(name):
                    continue
                if name in media:
                    data = source.read(entry)
                    signature = b"\x89PNG\r\n\x1a\n" if name.lower().endswith(".png") else b"\xff\xd8\xff"
                    if not data.startswith(signature):
                        raise InvalidProofTemplate("Word 包含无法验证格式的图片")
                    media_entries[name] = (entry, data)
                    continue
                if (name not in PACKAGE_PARTS and not WORD_LAYOUT_PARTS.fullmatch(name)
                    and not EXTRA_TEXT.fullmatch(name) and not WORD_REL_PARTS.fullmatch(name)):
                    raise InvalidProofTemplate("Word 含无法安全处理的附加部件，请另存为标准 DOCX")
                document = parse_word_xml(source.read(entry))
                parsed[name] = (entry, document)
                if name.endswith(".rels") or name == "[Content_Types].xml":
                    for node in list(document.documentElement.childNodes):
                        if node.nodeType != node.ELEMENT_NODE:
                            continue
                        if node.getAttribute("TargetMode").lower() == "external":
                            raise InvalidProofTemplate("请移除 Word 中的外部链接")
                        if name == "[Content_Types].xml":
                            reference = node.getAttribute("PartName").lstrip("/")
                            image = node.getAttribute("ContentType").startswith("image/")
                        else:
                            directory = name.partition("/_rels/")[0]
                            link = node.getAttribute("Target")
                            reference = posixpath.normpath(posixpath.join(directory, link)).lstrip("/")
                            image = node.getAttribute("Type") == REL_NS + "/image"
                            if image:
                                if reference not in media:
                                    raise InvalidProofTemplate("Word 图片的引用无效")
                                image_id = node.getAttribute("Id")
                                if not image_id or image_id in relationships.setdefault(name, {}):
                                    raise InvalidProofTemplate("Word 图片的引用重复或无效")
                                relationships[name][image_id] = reference
                            elif reference in media:
                                raise InvalidProofTemplate("Word 使用了不支持的图片引用")
                        if dropped(reference) or (not keep_images and image):
                            node.parentNode.removeChild(node)
            used_relationships = {}
            used_media = set()
            for name, (_, document) in parsed.items():
                page_numbers = detach_page_numbers(document) if preserve_pagination and name.startswith("word/footer") else ()
                for node in list(document.getElementsByTagNameNS(WORD_NS, "*")):
                    if (name == "word/settings.xml" and node.localName == "documentProtection"
                        and node.getAttributeNS(WORD_NS, "enforcement").lower() in ("0", "false", "off")):
                        node.parentNode.removeChild(node)
                        continue
                    if node.localName in UNSUPPORTED - {"drawing"}:
                        if name.startswith("word/footer") and node.localName in ("txbxContent", "fldChar", "instrText", "fldSimple"):
                            raise InvalidProofTemplate("Word 页脚含有文本框或域。请另存副本，去掉该组件，再从会话上传副本审核")
                        raise InvalidProofTemplate("请移除 Word 中的修订、文本框、域或嵌入对象")
                    if node.localName == "drawing" and name != DOCUMENT_XML and not EXTRA_TEXT.fullmatch(name):
                        raise InvalidProofTemplate("Word 在不支持的部件中含有图片")
                    if node.localName in COMMENT_MARKS:
                        node.parentNode.removeChild(node)
                if name == DOCUMENT_XML or EXTRA_TEXT.fullmatch(name):
                    relation = "word/_rels/" + posixpath.basename(name) + ".rels"
                    picture_refs = relationships.get(relation, {})
                    used = check_images(document, picture_refs, not keep_images)
                    used_relationships[relation] = used
                    used_media.update(picture_refs[item] for item in used)
                    if edit:
                        edit(name, document)
                for parent, marker, box in page_numbers:
                    parent.replaceChild(box, marker)
            for name, (entry, document) in parsed.items():
                if keep_images and name in relationships:
                    allowed = used_relationships.get(name, set())
                    for node in list(document.documentElement.childNodes):
                        if (node.nodeType == node.ELEMENT_NODE and node.getAttribute("Type") == REL_NS + "/image"
                            and node.getAttribute("Id") not in allowed):
                            node.parentNode.removeChild(node)
                if keep_images and name == "[Content_Types].xml":
                    for node in list(document.documentElement.childNodes):
                        if node.nodeType == node.ELEMENT_NODE:
                            reference = node.getAttribute("PartName").lstrip("/")
                            if reference in media and reference not in used_media:
                                node.parentNode.removeChild(node)
                target.writestr(copy(entry), document.toxml(encoding="utf-8"))
            for name in sorted(used_media):
                entry, data = media_entries[name]
                target.writestr(copy(entry), data)
    except (BadZipFile, ExpatError, EOFError, RuntimeError, OSError, NotImplementedError) as error:
        raise InvalidProofTemplate("无法读取 Word，请上传未加密的可编辑 DOCX") from error
    return output.getvalue(), len(used_media)
