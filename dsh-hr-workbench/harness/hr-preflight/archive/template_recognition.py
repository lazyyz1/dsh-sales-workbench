"""Review template substitutions at specific Word paragraph offsets."""

from hashlib import sha256
import re
from secrets import token_hex
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from contract_word import BLANK
from employment_proof import PLACEHOLDER, WORD_NS, WordParagraph
from hr_ai_documents import FIELD_LABEL, FIELD_LIMIT
from template_fields import FIELD_ALIASES, FIELD_DEFINITIONS, field_definition
from template_word import checked_package, paragraphs

MAX_CANDIDATES = 200
MAX_TEXT = 150_000
LABELS = "|".join(map(re.escape, sorted(FIELD_ALIASES, key=len, reverse=True)))
LABELED_VALUE = re.compile(rf"^\s*(?P<label>{LABELS})[ \t]*[:：][ \t]*(?P<value>.*?)\s*$")
SALUTATION = re.compile(r"尊敬的\s*([\u3400-\u9fff·]{1,12}?)(先生|女士)\s*(?:[:：]|$)")
REPORT_DATE = re.compile(r"\d{4}年\s*\d{1,2}月\s*\d{1,2}日|\d{4}-\d{1,2}-\d{1,2}")
REPORT_DAY = re.compile(r"星期[一二三四五六日天]")
REPORT_CLOCK = re.compile(r"(?:(?:上午|下午|早上|晚上|中午|凌晨)\s*)?\d{1,2}[:：]\d{2}")
PAY_PART = re.compile(r"(基本|绩效)(?:薪资|工资)\s*(?:人民币|[¥￥])?\s*(\d[\d,，]*(?:\.\d{1,2})?)")
FORMATS = (
    ("个人邮箱", re.compile(r"[A-Za-z0-9_.%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    ("证件号", re.compile(r"(?<!\d)(?:\d{17}[\dXx]|\d{15})(?!\d)")),
    ("手机号码", re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)")),
    ("银行卡号", re.compile(r"(?<!\d)\d{16,19}(?!\d)")),
)


class Decision(BaseModel):
    """Choose the meaning of one detected candidate at its exact location."""

    model_config = ConfigDict(extra="forbid")
    id: int = Field(ge=0, strict=True)
    mode: Literal["field", "fixed", "remove"]
    field: FIELD_LABEL | None = None
    required: bool = Field(default=True, strict=True)
    sensitive: bool = Field(default=False, strict=True)


class ManualField(BaseModel):
    """Mark a fragment the rules and model did not classify."""

    model_config = ConfigDict(extra="forbid")
    paragraph: int = Field(ge=0, strict=True)
    text: Annotated[str, Field(min_length=1, max_length=120)]
    field: FIELD_LABEL
    required: bool = Field(default=True, strict=True)
    sensitive: bool = Field(default=False, strict=True)


class TemplateDecisions(BaseModel):
    """Record candidate decisions and approval of original fixed pictures."""

    model_config = ConfigDict(extra="forbid")
    choices: list[Decision] = Field(max_length=MAX_CANDIDATES)
    manual: list[ManualField] = Field(default_factory=list, max_length=FIELD_LIMIT)
    approve_images: bool = Field(default=False, strict=True)


def text_paragraphs(document):
    """Index the same paragraphs used for both extraction and replacement."""
    return list(document.getElementsByTagNameNS(WORD_NS, "p"))


def rule_candidates(source, known):
    """Find placeholders, labeled slots and previously known values across Word parts."""
    rows = [{"part": part, "index": index, "text": text, "id": key}
            for key, (part, index, text) in enumerate(paragraphs(source))]
    if len(rows) > 1000 or sum(len(row["text"]) for row in rows) > MAX_TEXT:
        raise HTTPException(413, "Word 正文过长，请拆分原件后分别识别")
    by_location = {(row["part"], row["index"]): row for row in rows}
    positions = {}

    def add(row, start, end, field, *, blank=False, source="rule"):
        if not field or not 1 <= len(field) <= 80 or re.search(r"[{}\x00-\x1f]", field):
            return
        if not blank and start == end:
            return
        found = positions.setdefault(row["id"], [])
        if any(start < item["end"] and item["start"] < end or start == item["start"] and end == item["end"]
               for item in found):
            return
        found.append({"paragraph": row["id"], "start": start, "end": end,
                      "field": FIELD_ALIASES.get(field, field), "text": row["text"][start:end],
                      "blank": blank, "source": source})

    def add_labeled(row, label, start, end):
        value = row["text"][start:end]
        field = FIELD_ALIASES[label]
        if field == "报到时间" and (date := REPORT_DATE.search(value)):
            add(row, start + date.start(), start + date.end(), "报到日期")
            for pattern, key in ((REPORT_DAY, "报到星期"), (REPORT_CLOCK, "报到时间")):
                if match := pattern.search(value):
                    add(row, start + match.start(), start + match.end(), key)
            return
        if field in ("试用期薪资", "转正薪资") and (pay := list(PAY_PART.finditer(value))):
            for match in pay:
                add(row, start + match.start(2), start + match.end(2), field[:-2] + match[1] + "薪资")
            return
        add(row, start, end, field, blank=not value.strip() or bool(re.fullmatch(BLANK, value.strip())))

    def table(part, document):
        indices = {id(element): index for index, element in enumerate(text_paragraphs(document))}
        for table_number, tbl in enumerate(document.getElementsByTagNameNS(WORD_NS, "tbl"), 1):
            table_rows = [node for node in tbl.childNodes if node.namespaceURI == WORD_NS and node.localName == "tr"]
            for row_number, tr in enumerate(table_rows, 1):
                cells = [cell for cell in tr.childNodes if cell.namespaceURI == WORD_NS and cell.localName == "tc"]
                for column, cell in enumerate(cells, 1):
                    for element in text_paragraphs(cell):
                        by_location[part, indices[id(element)]]["cell"] = {"table": table_number, "row": row_number, "column": column}
                for label, value in zip(cells, cells[1:]):
                    first, second = text_paragraphs(label), text_paragraphs(value)
                    if len(first) != 1 or len(second) != 1:
                        continue
                    name = WordParagraph(first[0]).text.strip().rstrip("：:").strip()
                    row = by_location[part, indices[id(second[0])]]
                    text = row["text"].strip()
                    if name in FIELD_ALIASES and not PLACEHOLDER.search(text) and text not in FIELD_ALIASES:
                        add_labeled(row, name, 0, len(row["text"]))

    checked_package(source, keep_images=True, edit=table)
    for row in rows:
        text = row["text"]
        for match in PLACEHOLDER.finditer(text):
            add(row, *match.span(), match[1].strip(), blank=True)
        if match := LABELED_VALUE.fullmatch(text):
            if not PLACEHOLDER.search(match["value"]):
                add_labeled(row, match["label"], *match.span("value"))
        for match in SALUTATION.finditer(text):
            add(row, *match.span(1), "姓名")
            add(row, *match.span(2), "称谓")
        for field, pattern in FORMATS:
            for match in pattern.finditer(text):
                add(row, *match.span(), field)
        for field, values in known.items():
            if not field:
                continue
            for value in values:
                if isinstance(value, str) and len(value) >= 2:
                    for match in re.finditer(re.escape(value), text):
                        add(row, *match.span(), field)
    return rows, positions, add


def masked_excerpt(row, global_values, classified):
    """Build a model-visible excerpt and map only unmasked characters to source offsets."""
    text = row["text"][:1200]
    matches = [(item["start"], min(item["end"], len(text)), item["field"])
               for item in classified if item["start"] < len(text)]
    occupied = {index for start, end, _ in matches for index in range(start, end)}
    for value, field in global_values:
        for match in re.finditer(re.escape(value), text):
            if not any(index in occupied for index in range(*match.span())):
                matches.append((*match.span(), field))
                occupied.update(range(*match.span()))
    segments = {start: (end, field) for start, end, field in matches if start < end}
    masked, offsets = [], []
    index = 0
    while index < len(text):
        if index in segments:
            future, field = segments[index]
            token = "[" + (field if field in FIELD_DEFINITIONS else "字段") + "]"
            masked.append(token)
            offsets.extend([None] * len(token))
            index = future
        else:
            hidden = text[index].isdigit() or text[index] in "#[]"
            masked.append("#" if hidden else text[index])
            offsets.append(None if hidden else index)
            index += 1
    return "".join(masked), offsets


def recognize(source, known, model):
    """Propose only exact positions and keep model excerpts outside the conversation log."""
    rows, positions, add = rule_candidates(source, known)
    rule_values = {(item["text"].strip(), item["field"]) for group in positions.values()
                   for item in group if not item["blank"] and len(item["text"].strip()) >= 2}
    for value, field in sorted(rule_values, key=lambda item: (-len(item[0]), item)):
        for row in rows:
            for match in re.finditer(re.escape(value), row["text"]):
                add(row, *match.span(), field)
    rule_values.update((value, "字段") for value in known.get(None, ()) if isinstance(value, str) and len(value) >= 2)
    values = sorted(rule_values, key=lambda item: (-len(item[0]), item))
    excerpts, maps = [], {}
    budget = 12_000
    for row in rows:
        fragment, offsets = masked_excerpt(row, values, positions.get(row["id"], ()))
        if not any(offset is not None and row["text"][offset].isalnum() for offset in offsets):
            continue
        if len(fragment) > budget:
            break
        budget -= len(fragment)
        maps[row["id"]] = (fragment, offsets)
        excerpts.append({"paragraph": row["id"], "text": fragment})
    suggestions, status = model.suggest(excerpts)
    for item in suggestions:
        if item.paragraph not in maps:
            continue
        fragment, mapping = maps[item.paragraph]
        start = fragment.find(item.fragment)
        if start < 0 or fragment.find(item.fragment, start + 1) >= 0:
            continue
        span = mapping[start:start + len(item.fragment)]
        if span[0] is not None and span == list(range(span[0], span[0] + len(span))):
            add(rows[item.paragraph], span[0], span[-1] + 1, item.field, source="assistant")
    candidates = [item for row in rows for item in sorted(positions.get(row["id"], []), key=lambda item: item["start"])]
    if len(candidates) > MAX_CANDIDATES:
        raise HTTPException(413, "待核对字段过多，请缩小原件范围")
    for index, item in enumerate(candidates):
        item["id"] = index
    return rows, candidates, status


def apply_decisions(source, draft, decisions):
    """Produce sanitized Word bytes, approved field definitions and salted residue fingerprints."""
    rows = draft["paragraphs"]
    by_paragraph = {}
    original_values = set()
    approved_fixed = []
    fields = {}
    choices = {choice.id: choice for choice in decisions.choices}
    expected = {item["id"] for item in draft["candidates"]}
    if set(choices) != expected or len(choices) != len(decisions.choices):
        raise HTTPException(422, "请逐项确认所有候选字段")

    def replace(paragraph, span, original, label, required, sensitive, *, blank=False):
        edits = by_paragraph.setdefault(paragraph, [])
        start, end = span
        if any(start < other_end and other_start < end or start == other_start and end == other_end
               for other_start, other_end, _ in edits):
            raise HTTPException(422, "同一处文本只能标记一次")
        if not blank and len(original.strip()) >= 2:
            original_values.add(original.strip())
        replacement = ""
        if label:
            field = field_definition(label, required=required, sensitive=sensitive).view()
            key = field["key"]
            if key in fields and fields[key] != field:
                raise HTTPException(422, f"「{key}」各处的必填和敏感设置须一致")
            fields[key] = field
            replacement = "{{" + key + "}}"
        edits.append((start, end, replacement))

    for item in draft["candidates"]:
        choice = choices[item["id"]]
        if choice.mode == "fixed":
            approved_fixed.append(item["text"])
            continue
        replace(item["paragraph"], (item["start"], item["end"]), item["text"],
                (choice.field or item["field"]) if choice.mode == "field" else None,
                choice.required, choice.sensitive, blank=item["blank"])
    for manual in decisions.manual:
        if manual.paragraph >= len(rows):
            raise HTTPException(422, "请从当前预览选择手动标记的段落")
        text = rows[manual.paragraph]["text"]
        start = text.find(manual.text)
        if start < 0 or text.find(manual.text, start + 1) >= 0:
            raise HTTPException(422, "手动标记须对应段落内唯一的原文片段")
        replace(manual.paragraph, (start, start + len(manual.text)), manual.text, manual.field, manual.required, manual.sensitive)
    if not 1 <= len(fields) <= FIELD_LIMIT:
        raise HTTPException(422, "模板须有 1 至 80 个审核过的字段")
    locations = {(row["part"], row["index"]): row["id"] for row in rows}

    def edit(part, document):
        for index, element in enumerate(text_paragraphs(document)):
            edits = by_paragraph.get(locations[part, index], ())
            paragraph = WordParagraph(element)
            for start, end, value in sorted(edits, reverse=True):
                if start != end:
                    paragraph.replace([(start, end, value)])
                    paragraph = WordParagraph(element)
                elif value:
                    prefix = f"{element.prefix}:" if element.prefix else ""
                    run = document.createElementNS(WORD_NS, prefix + "r")
                    text = document.createElementNS(WORD_NS, prefix + "t")
                    text.appendChild(document.createTextNode(value))
                    run.appendChild(text)
                    element.appendChild(run)

    word, media_count = checked_package(source, keep_images=decisions.approve_images, edit=edit)
    for _, _, text in paragraphs(word):
        for match in PLACEHOLDER.finditer(text):
            if match[1] not in fields:
                raise HTTPException(422, "预览仍有未审核的占位符")
        literal = PLACEHOLDER.sub("", text)
        if "{{" in literal or "}}" in literal:
            raise HTTPException(422, "预览仍有未审核的占位符")
    salt = token_hex(32)
    residue = [{"length": len(value), "hash": sha256((salt + value).encode()).hexdigest(),
                "fixed": sum(sum(1 for _ in re.finditer(r"(?=" + re.escape(value) + r")", text)) for text in approved_fixed)}
               for value in sorted(original_values)]
    return word, list(fields.values()), {"salt": salt, "values": residue}, bool(media_count and decisions.approve_images)
