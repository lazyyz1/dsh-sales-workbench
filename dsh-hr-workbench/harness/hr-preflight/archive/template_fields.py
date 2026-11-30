"""Field definitions and value formatting for reviewed Word templates."""

from dataclasses import asdict, dataclass, replace
from datetime import date
from decimal import Decimal
from hashlib import sha256
import re
from typing import Literal

from contract_word import ALIASES, FIELDS, PRIVATE_LABELS
from employee_privacy import SENSITIVE_FIELDS
from employees import EmployeeDetails
from employment_proof import cn_date


@dataclass(frozen=True)
class TemplateField:
    """Store one placeholder's approved input and privacy classification."""

    key: str
    source: Literal["archive", "derived", "manual"] = "manual"
    archive_key: str | None = None
    format: Literal["text", "date", "amount"] = "text"
    sensitive: bool = False
    required: bool = True

    def view(self) -> dict:
        """Return the persistable field definition with a display label."""
        return {**asdict(self), "id": sha256(self.key.encode()).hexdigest()[:16], "label": self.key}


def definitions() -> dict[str, TemplateField]:
    """Build the shared dictionary from the employee schema and recognized document fields."""
    fields = {}
    for key, item in EmployeeDetails.model_fields.items():
        title = item.title
        extra = item.json_schema_extra
        fields[title] = TemplateField(title, "archive", key, "date" if extra and extra.get("input") == "date" else "text",
                                      key in SENSITIVE_FIELDS)
    for key, title in FIELDS.items():
        detail = {"company": "contract_company", "contract_start": "contract_start", "contract_end": "contract_end"}.get(key)
        fields[title] = TemplateField(title, "manual" if key == "salary" else "archive", detail or key,
                                      "date" if key in ("hire_date", "contract_start", "contract_end")
                                      else "amount" if key == "salary" else "text", key == "salary")
    for title, key in (("用工类型", "employment_type"), ("员工状态", "status"), ("报到日期", "hire_date")):
        fields[title] = TemplateField(title, "archive", key, "date" if title == "报到日期" else "text")
    for title in ("称谓", "报到星期", "中文日期", "金额大写"):
        fields[title] = TemplateField(title, "derived", sensitive=title == "金额大写")
    for title in ("报到时间", "报到地点", "试用期", "试用期薪资", "转正薪资", "绩效奖金", "薪资补贴",
                  "试用期基本薪资", "试用期绩效薪资", "转正基本薪资", "转正绩效薪资"):
        amount = bool(re.search(r"薪资|奖金|补贴", title))
        fields[title] = TemplateField(title, format="amount" if amount else "text", sensitive=amount)
    return fields


FIELD_DEFINITIONS = definitions()
FIELD_ALIASES = {**ALIASES, **{alias: label or "银行卡号" for alias, label in PRIVATE_LABELS.items()},
                 **{label: label for label in FIELD_DEFINITIONS}, "入职岗位": "岗位", "受聘人": "姓名", "入职时间": "报到时间"}
SENSITIVE_NAME = re.compile(r"证件|身份证|电话|手机号|银行卡|银行账号|地址|住址|邮箱|薪资|工资|薪酬|奖金|津贴|补贴|金额|账号")
AMOUNT = re.compile(r"(?:\d{1,10}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?")


def field_definition(label: str, *, required=True, sensitive=False) -> TemplateField:
    """Resolve a canonical field, protecting custom labels that name private data."""
    key = FIELD_ALIASES.get(label, label)
    field = FIELD_DEFINITIONS.get(key, TemplateField(key))
    return replace(field, required=required, sensitive=field.sensitive or sensitive or bool(SENSITIVE_NAME.search(key)))


def validate_value(field: dict, value: str) -> str:
    """Normalize dates and amounts before rendering the reviewed Word."""
    if not value:
        return ""
    if "{{" in value or "}}" in value:
        raise ValueError("字段不能包含模板占位符")
    if field["format"] == "date":
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            raise ValueError("请输入 YYYY-MM-DD 格式的日期")
        try:
            return date.fromisoformat(value).isoformat()
        except ValueError as error:
            raise ValueError("请输入有效日期") from error
    if field["format"] == "amount":
        if not AMOUNT.fullmatch(value):
            raise ValueError("请输入有效金额，最多两位小数")
        return format(Decimal(value.replace(",", "")), "f")
    return value


def uppercase_amount(value: str) -> str:
    """Render a validated non-negative decimal amount in uppercase RMB notation."""
    digits = "零壹贰叁肆伍陆柒捌玖"
    normalized = format(Decimal(value), ".2f")
    integer, fraction = normalized.split(".")
    units = ("", "拾", "佰", "仟", "万", "拾", "佰", "仟", "亿", "拾", "佰", "仟")
    parts = []
    zero = False
    for exponent, char in reversed(list(enumerate(reversed(integer)))):
        if char != "0":
            if zero and parts:
                parts.append("零")
            parts.extend((digits[int(char)], units[exponent]))
            zero = False
        else:
            if exponent in (4, 8) and parts and not parts[-1].endswith("亿"):
                parts.append(units[exponent])
            zero = True
    suffix = "".join(digits[int(item)] + unit for item, unit in zip(fraction, "角分", strict=True) if item != "0")
    if fraction[0] == "0" and fraction[1] != "0":
        suffix = "零" + suffix
    return ("".join(parts) or "零") + "元" + (suffix or "整")


def derived_value(key: str, values: dict[str, str], employee) -> str:
    """Calculate a field using the reviewed input or the selected employee's known values."""
    if key == "称谓":
        gender = values.get("性别") or (employee.details.get("gender") if employee else None)
        return {"男": "先生", "女": "女士"}.get(gender, "")
    if key == "金额大写":
        amount = values.get("薪资")
        return uppercase_amount(amount) if amount else ""
    raw_date = values.get("报到日期") or values.get("入职日期") or (employee.hire_date if employee else None)
    if not raw_date:
        return ""
    try:
        day = date.fromisoformat(raw_date)
    except ValueError:
        return ""
    return "星期" + "一二三四五六日"[day.weekday()] if key == "报到星期" else cn_date(day)
