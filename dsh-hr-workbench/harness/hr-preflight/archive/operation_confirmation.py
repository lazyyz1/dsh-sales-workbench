"""Short-lived, actor-bound confirmation for reviewed workbench plans."""

from hashlib import sha256
from hmac import compare_digest, digest
import json
from secrets import token_bytes
from time import time

from fastapi import HTTPException

from local_store import Actor


class Confirmation:
    """Sign exactly the proposed inputs and reject expired or modified plans."""

    def __init__(self):
        self.key = token_bytes(32)

    def _signature(self, actor: Actor, operation: str, expires: int, proposed: dict) -> str:
        payload = json.dumps([actor.identity_id or actor.id, operation, expires, proposed],
                             ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        return digest(self.key, payload, sha256).hex()

    def issue(self, actor: Actor, operation: str, proposed: dict) -> dict:
        """Return confirmed-action fields along with a ten-minute validity window."""
        expires = int(time()) + 600
        return {"expires": expires, "signature": self._signature(actor, operation, expires, proposed)}

    def verify(self, actor: Actor, operation: str, proposed: dict, expires: int, signature: str) -> None:
        """Require the same actor, operation and proposal used in preview."""
        if expires <= time() or not compare_digest(signature, self._signature(actor, operation, expires, proposed)):
            raise HTTPException(409, "预览已过期或内容已变化，请重新预览")
