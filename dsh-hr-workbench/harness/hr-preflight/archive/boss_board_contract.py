"""Boss Board v1/v1.1 department snapshot contract, ported from the Sales workbench `boss-board/contract.mjs`.

The Sales workbench signs each snapshot request with an Ed25519 JWT bound to the raw request bytes. This module
verifies that request and checks the snapshot we return against the same closed schema the workbench enforces,
so a response the workbench would reject never leaves this service.

JavaScript semantics are reproduced where they differ from Python: string lengths count UTF-16 code units,
`personIds` order is UTF-16 code-unit order, booleans are not integers, and JSON `NaN`/`Infinity` are invalid.
"""
from __future__ import annotations

from base64 import urlsafe_b64decode, urlsafe_b64encode
from dataclasses import dataclass
from datetime import date, datetime
from hashlib import sha256
import json
import math
import re
from typing import Callable, Mapping

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

PERMISSION = "boss-board:snapshot:read"
MAX_PEOPLE = 5000
MAX_BODY_BYTES = 512 * 1024
MAX_TOKEN_LIFETIME = 60
ATTENDANCE_STATES = ("present", "late", "absent", "leave", "off-duty", "unknown")
BOARD_STATUSES = ("ok", "delayed", "unconfigured", "forbidden")
TONES = ("neutral", "good", "warning", "danger")
REVISIONS = ("1.0", "1.1")
DEPARTMENT_ID = re.compile(r"[a-z][a-z0-9-]{0,59}")
METRIC_ID = re.compile(r"[a-z][a-z0-9_.-]{0,59}")
BEARER = re.compile(r"Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)")
INSTANT = re.compile(r"(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)")
BUSINESS_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
QUERY_FIELDS = ("schemaVersion", "tenantId", "range", "timezone", "from", "to", "asOf", "scope", "personIds")
SNAPSHOT_FIELDS = ("schemaVersion", "department", "status", "watermark", "coverage", "metrics", "members")
METRIC_TEXT = ("label", "unit", "definition", "note")
SECTION_TYPES = ("metricGroup", "funnel", "distribution", "records")
ALERT_SEVERITIES = ("info", "warning", "danger", "low", "medium", "high")
ALERT_OPTIONAL = ("id", "alertId", "code", "severity", "personId", "count", "at", "riskCategory", "source", "verdict",
                  "drilldown")
MEMBER_OPTIONAL = ("name", "department", "deviceOnline", "lastSyncAt", "businessActivity", "daily", "attributes")
DRILLDOWN_TARGET = re.compile(r"[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9._-]{0,47}")
PARAM_KEY = re.compile(r"[a-zA-Z0-9_-]{1,32}")


class Unauthorized(Exception):
    """Credentials, signature, tenant or body failed verification: the workbench must see HTTP 401."""


class InvalidSnapshot(Exception):
    """A snapshot we built would be rejected by the workbench; never send it."""


def js_length(value: str) -> int:
    """`String.prototype.length`: UTF-16 code units."""
    return len(value.encode("utf-16-le")) // 2


def bounded(value, limit: int) -> bool:
    return isinstance(value, str) and 0 < js_length(value) <= limit


def safe_integer(value) -> bool:
    """`Number.isSafeInteger(value) && value >= 0`, where JSON `1.0` is the number 1 and `true` is not a number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return (isinstance(value, int) or value.is_integer()) and 0 <= value <= 2 ** 53 - 1


def finite_number(value) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def shape(value, required: tuple[str, ...], optional: tuple[str, ...] = ()) -> bool:
    return isinstance(value, dict) and all(key in value for key in required) and all(
        key in required or key in optional for key in value)


def valid_business_date(value) -> bool:
    if not isinstance(value, str) or not BUSINESS_DATE.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def instant_ns(value) -> int | None:
    """Nanoseconds since the epoch for an ISO instant with an explicit zone, as `parseInstantNs` reads it."""
    parts = INSTANT.fullmatch(value) if isinstance(value, str) else None
    if not parts or not valid_business_date(value[:10]):
        return None
    zone = "+00:00" if parts[3] == "Z" else parts[3]
    seconds = int(datetime.fromisoformat(parts[1] + zone).timestamp())
    return seconds * 1_000_000_000 + int((parts[2] or "").ljust(9, "0"))


def _reject_constant(name: str):
    raise ValueError(f"JSON does not allow {name}")


def parse_json(raw: bytes):
    return json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)


def _decode_part(part: str):
    padded = part + "=" * (-len(part) % 4)
    raw = urlsafe_b64decode(padded)
    if urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") != part:
        raise ValueError("non-canonical base64url")
    return raw


def _utf16_ordered(ids: list) -> bool:
    keys = [item.encode("utf-16-be") for item in ids]
    return all(keys[i - 1] < keys[i] for i in range(1, len(keys)))


def validate_query(query) -> dict:
    """`validateSnapshotQuery`: v1.0 fields plus the optional v1.1 `schemaRevision` and `grants`."""
    if not shape(query, QUERY_FIELDS, ("schemaRevision", "grants")) or not _schema_one(query["schemaVersion"]) \
            or not bounded(query["tenantId"], 128) or not bounded(query["timezone"], 80) \
            or query["range"] not in ("today", "week", "month") or query["scope"] not in ("SELF", "TEAM", "ALL") \
            or not valid_business_date(query["from"]) or not valid_business_date(query["to"]) \
            or query["from"] > query["to"] or instant_ns(query["asOf"]) is None \
            or not isinstance(query["personIds"], list) or len(query["personIds"]) > MAX_PEOPLE \
            or not all(bounded(item, 128) for item in query["personIds"]) or not _utf16_ordered(query["personIds"]):
        raise ValueError("Invalid Boss Board v1 query")
    if "schemaRevision" in query and query["schemaRevision"] not in REVISIONS:
        raise ValueError("Unsupported Boss Board schemaRevision")
    if "grants" in query:
        grants = query["grants"]
        if not isinstance(grants, dict):
            raise ValueError("Invalid Boss Board grants")
        allowed = set(query["personIds"])
        for grant, ids in grants.items():
            if not METRIC_ID.fullmatch(grant) or not isinstance(ids, list) or len(ids) > MAX_PEOPLE \
                    or not all(isinstance(item, str) and item in allowed for item in ids) or not _utf16_ordered(ids):
                raise ValueError("Invalid Boss Board grant entry")
    return query


def _schema_one(value) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and value == 1


@dataclass(frozen=True)
class VerifierConfig:
    """Trusted values fixed by deployment; nothing here comes from the request."""
    issuer: str
    audience: str
    tenant_id: str
    department: str
    keys: Mapping[str, Ed25519PublicKey]
    clock_skew_seconds: int = 5

    def __post_init__(self):
        if not bounded(self.issuer, 200) or not bounded(self.audience, 200) or not bounded(self.tenant_id, 128) \
                or not DEPARTMENT_ID.fullmatch(self.department) or not self.keys \
                or not all(bounded(kid, 128) and isinstance(key, Ed25519PublicKey) for kid, key in self.keys.items()) \
                or not 0 <= self.clock_skew_seconds <= 30:
            raise ValueError("Invalid Boss Board verifier configuration")


def load_public_key(pem: bytes) -> Ed25519PublicKey:
    key = load_pem_public_key(pem)
    if not isinstance(key, Ed25519PublicKey):
        raise ValueError("Boss Board trusted keys must be Ed25519 public keys")
    return key


def verify_request(authorization: str | None, body: bytes, config: VerifierConfig, now: Callable[[], float]) -> dict:
    """`verifyDepartmentSnapshotRequest` with a symmetric clock tolerance; returns the verified query.

    The tolerance applies to `iat` in the future and `exp` in the past only. The token lifetime itself stays at
    most 60 seconds, and the signature, claims, body digest and tenant are checked exactly as the workbench does.
    """
    try:
        if not isinstance(authorization, str) or js_length(authorization) > 4096 \
                or not isinstance(body, bytes) or len(body) > MAX_BODY_BYTES:
            raise ValueError("request envelope")
        bearer = BEARER.fullmatch(authorization)
        if not bearer:
            raise ValueError("bearer")
        header, payload, signature = bearer.groups()
        metadata = parse_json(_decode_part(header))
        if not shape(metadata, ("alg", "kid"), ("typ",)) or metadata["alg"] != "EdDSA" \
                or ("typ" in metadata and metadata["typ"] != "JWT") or not bounded(metadata["kid"], 128):
            raise ValueError("header")
        key = config.keys.get(metadata["kid"])
        if key is None:
            raise ValueError("unknown kid")
        sig = _decode_part(signature)
        if len(sig) != 64:
            raise ValueError("signature length")
        key.verify(sig, (header + "." + payload).encode("ascii"))
        claims = parse_json(_decode_part(payload))
        at = math.floor(now())
        skew = config.clock_skew_seconds
        if not shape(claims, ("iss", "aud", "iat", "exp", "tenantId", "permission", "department", "bodySha256")) \
                or claims["iss"] != config.issuer or claims["aud"] != config.audience \
                or claims["tenantId"] != config.tenant_id or claims["department"] != config.department \
                or claims["permission"] != PERMISSION or not safe_integer(claims["iat"]) or not safe_integer(claims["exp"]) \
                or claims["iat"] > at + skew or claims["exp"] <= at - skew or claims["exp"] <= claims["iat"] \
                or claims["exp"] - claims["iat"] > MAX_TOKEN_LIFETIME or claims["bodySha256"] != sha256(body).hexdigest():
            raise ValueError("claims")
        query = validate_query(parse_json(body))
        if query["tenantId"] != config.tenant_id:
            raise ValueError("tenant")
        return query
    except (ValueError, TypeError, UnicodeError, InvalidSignature, RecursionError) as error:
        raise Unauthorized("Invalid department snapshot credentials or body") from error


def empty_snapshot(department: str, status: str) -> dict:
    return {"schemaVersion": 1, "department": department, "status": status, "watermark": None,
            "coverage": {"sampleSize": 0}, "metrics": [], "members": []}


def _optional_text(value, limit: int) -> bool:
    return value is None or (isinstance(value, str) and js_length(value) <= limit)


def _valid_drilldown(drilldown) -> bool:
    """`validateDrilldown` of contract.mjs; absent (or null) is valid."""
    if drilldown is None:
        return True
    if not shape(drilldown, ("target",), ("ref", "params")) or not isinstance(drilldown["target"], str) \
            or not DRILLDOWN_TARGET.fullmatch(drilldown["target"]):
        return False
    if "ref" in drilldown and not bounded(drilldown["ref"], 128):
        return False
    params = drilldown.get("params")
    if "params" in drilldown:
        if not isinstance(params, dict) or len(params) > 8:
            return False
        for key, item in params.items():
            if not PARAM_KEY.fullmatch(key) or not bounded(_js_string(item), 128):
                return False
    return True


def _js_string(value) -> str:
    """`String(v)` for the JSON scalars a param can hold."""
    if value is True or value is False:
        return "true" if value else "false"
    if value is None:
        return "null"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def _validate_v11(value, metric_ids: set[str]) -> None:
    """The v1.1 parts of `validateDepartmentSnapshot`: label, sections, alerts."""
    if not _optional_text(value.get("label"), 80):
        raise InvalidSnapshot("label")
    sections = value.get("sections")
    if "sections" in value:
        if not isinstance(sections, list) or len(sections) > 20:
            raise InvalidSnapshot("sections")
        for section in sections:
            if not shape(section, ("sectionId", "type"), ("title", "subtitle", "metricIds", "rowType", "rows")) \
                    or not isinstance(section["sectionId"], str) or not METRIC_ID.fullmatch(section["sectionId"]) \
                    or section["type"] not in SECTION_TYPES or not _optional_text(section.get("title"), 80) \
                    or not _optional_text(section.get("subtitle"), 160):
                raise InvalidSnapshot(f"section {section.get('sectionId') if isinstance(section, dict) else section!r}")
            if "metricIds" in section and (not isinstance(section["metricIds"], list) or len(section["metricIds"]) > 40
                                           or not all(item in metric_ids for item in section["metricIds"])):
                raise InvalidSnapshot(f"section {section['sectionId']} metricIds")
            if "rows" in section:
                rows = section["rows"]
                if not isinstance(rows, list) or len(rows) > 200 \
                        or not all(isinstance(row, dict) and _valid_drilldown(row.get("drilldown")) for row in rows):
                    raise InvalidSnapshot(f"section {section['sectionId']} rows")
    if "alerts" in value:
        alerts = value["alerts"]
        if not isinstance(alerts, list) or len(alerts) > 200:
            raise InvalidSnapshot("alerts")
        for alert in alerts:
            if not shape(alert, ("category", "label"), ALERT_OPTIONAL) or not _optional_text(alert["label"], 160) \
                    or not _valid_drilldown(alert.get("drilldown")) \
                    or ("severity" in alert and alert["severity"] not in ALERT_SEVERITIES):
                raise InvalidSnapshot(f"alert {alert.get('id') if isinstance(alert, dict) else alert!r}")


def _valid_attributes(attributes) -> bool:
    if not isinstance(attributes, dict) or len(attributes) > 24:
        return False
    for key, item in attributes.items():
        if not METRIC_ID.fullmatch(key):
            return False
        if item is not None and not isinstance(item, (str, int, float, bool)):
            return False
        if isinstance(item, float) and not math.isfinite(item):
            return False
        if isinstance(item, str) and js_length(item) > 120:
            return False
    return True


def validate_snapshot(value, department: str, query: dict) -> dict:
    """`validateDepartmentSnapshot` of the Sales workbench, for the revision the request asked for.

    A v1.0 request gets the closed v1.0 shape. A v1.1 request may also carry `label`, `sections`, `alerts` and member
    `name`/`department`/`attributes`, checked as the workbench checks them with `allowV11`.
    """
    v11 = query.get("schemaRevision") == "1.1"
    optional = ("schemaRevision", "label", "sections", "alerts", "focus") if v11 else ()
    coverage = value.get("coverage") if isinstance(value, dict) else None
    coverage_ok = (isinstance(coverage, dict) and ("sampleSize" not in coverage or safe_integer(coverage["sampleSize"]))) \
        if v11 else (shape(coverage, ("sampleSize",)) and safe_integer(coverage["sampleSize"]))
    if not shape(value, SNAPSHOT_FIELDS, optional) or value["schemaVersion"] != 1 or value["department"] != department \
            or value["status"] not in BOARD_STATUSES \
            or (value["watermark"] is not None and not _at_or_before(value["watermark"], query["asOf"])) \
            or not coverage_ok \
            or not isinstance(value["metrics"], list) or len(value["metrics"]) > 100 \
            or not isinstance(value["members"], list) or len(value["members"]) > MAX_PEOPLE \
            or value.get("schemaRevision", "1.1") not in REVISIONS:
        raise InvalidSnapshot("snapshot envelope")
    seen = set()
    for metric in value["metrics"]:
        if not shape(metric, ("metricId", "value"), METRIC_TEXT + ("sampleSize", "tone")) \
                or not isinstance(metric["metricId"], str) or not METRIC_ID.fullmatch(metric["metricId"]) \
                or metric["metricId"] in seen or (metric["value"] is not None and not finite_number(metric["value"])) \
                or any(field in metric and (not isinstance(metric[field], str) or js_length(metric[field]) > 120)
                       for field in METRIC_TEXT) \
                or ("sampleSize" in metric and not safe_integer(metric["sampleSize"])) \
                or ("tone" in metric and metric["tone"] not in TONES):
            raise InvalidSnapshot(f"metric {metric.get('metricId') if isinstance(metric, dict) else metric!r}")
        seen.add(metric["metricId"])
    allowed = set(query["personIds"])
    member_optional = MEMBER_OPTIONAL if v11 else ()
    for member in value["members"]:
        if not shape(member, ("personId", "attendance"), member_optional) or member["personId"] not in allowed \
                or member["attendance"] not in ATTENDANCE_STATES \
                or ("attributes" in member and not _valid_attributes(member["attributes"])):
            raise InvalidSnapshot("member")
        allowed.discard(member["personId"])
    if v11:
        _validate_v11(value, seen)
    return value


def _at_or_before(value, limit) -> bool:
    left, right = instant_ns(value), instant_ns(limit)
    return left is not None and right is not None and left <= right
