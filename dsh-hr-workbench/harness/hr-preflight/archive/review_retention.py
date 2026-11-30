"""How long expired or invalidated assistant review cards stay available for a recheck."""

import os


def recheck_seconds() -> int:
    """Read `HR_AI_REVIEW_RECHECK_DAYS` (default 3, 0 disables rechecks) as seconds."""
    setting = os.environ.get("HR_AI_REVIEW_RECHECK_DAYS", "3")
    if not setting.isdigit() or not 0 <= int(setting) <= 30:
        raise ValueError("HR_AI_REVIEW_RECHECK_DAYS must be an integer between 0 and 30")
    return int(setting) * 86400


def purge_origins(db, timestamp: int) -> None:
    """Drop replayable requests once the card is settled, rechecked or past the recheck window."""
    db.execute("""UPDATE hr_ai_reviews SET origin=NULL WHERE origin IS NOT NULL
                  AND (status IN ('applied', 'cancelled') OR rechecked_by IS NOT NULL OR expires_at <= ?)""",
               (timestamp - recheck_seconds(),))
