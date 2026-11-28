"""Structured personnel fields restricted in the Feishu-authenticated workbench."""

from dataclasses import asdict

from local_store import Actor
from storage import Employee


SENSITIVE_FIELDS = frozenset((
    "mobile", "personal_email", "birth_date", "nationality", "ethnicity", "hukou_type", "hukou_place", "native_place",
    "home_address", "political_status", "marital_status", "social_account", "fund_account", "source_user_id",
    "bank_name", "bank_holder", "bank_number", "identity_type", "identity_number", "identity_end",
    "emergency_name", "emergency_relation", "emergency_phone",
))


def employee_view(employee: Employee, actor: Actor | None) -> dict:
    """Exclude protected values from both roster and mutation replies."""
    data = asdict(employee)
    if actor is not None and not actor.view_sensitive:
        data["details"] = {key: value for key, value in employee.details.items() if key not in SENSITIVE_FIELDS}
    return data
