"""Delegated Feishu credentials and account-scoped renewal."""

from dataclasses import dataclass, field
from hashlib import sha256
import json
import os
import re
from threading import Lock
from time import monotonic, time
from uuid import uuid4


RECRUITMENT_SCOPES = frozenset({"bitable:app:readonly", "base:record:create", "base:record:update"})
RECRUITMENT_DELETE_SCOPE = "base:record:delete"
OFFLINE_ACCESS = "offline_access"
DOCUMENT_SCOPES = RECRUITMENT_SCOPES | {
    "docx:document:readonly", "docs:document.content:read", "wiki:wiki:readonly",
    "drive:drive.metadata:readonly", "search:docs:read", "docs:permission.member:auth",
    "bitable:app:readonly", "bitable:app",
    RECRUITMENT_DELETE_SCOPE, OFFLINE_ACCESS,
}


def knowledge_scopes() -> str:
    """Read the explicitly enabled Feishu document permissions for OAuth."""
    scopes = os.environ.get("HR_AI_KNOWLEDGE_SCOPES", "").split()
    if set(scopes) - DOCUMENT_SCOPES:
        raise ValueError("HR_AI_KNOWLEDGE_SCOPES must contain supported Feishu document permissions")
    return " ".join(dict.fromkeys(scopes))


def valid_document_token(token, lifetime) -> bool:
    """Validate the provider's bearer token and its lifetime before retaining either."""
    return (isinstance(token, str) and re.fullmatch(r"[!-~]{1,8192}", token) is not None
            and type(lifetime) is int and lifetime > 0)


@dataclass
class DocumentGrant:
    """Retain a user token and the cited resources whose access protects native history."""

    token: str = field(repr=False)
    deadline: float
    epoch: str = field(default_factory=lambda: uuid4().hex)
    resources: set[tuple[str, str]] = field(default_factory=set)
    history_rows: set[tuple[str, str, tuple[str, ...]]] = field(default_factory=set)
    history_cache: tuple | None = field(default=None, repr=False)
    checked_at: float = 0
    restored: bool = False
    lock: Lock = field(default_factory=Lock, repr=False)


class RenewalRequired(Exception):
    """The provider requires a fresh grant for this account."""


def provider_credentials(payload):
    """Validate a complete OAuth token rotation before any credential is replaced."""
    access, refresh = payload.get("access_token"), payload.get("refresh_token")
    access_lifetime = payload.get("expires_in")
    refresh_lifetime = payload.get("refresh_token_expires_in", payload.get("refresh_expires_in"))
    if not valid_document_token(access, access_lifetime) or not valid_document_token(refresh, refresh_lifetime):
        return None
    now = time()
    return {"access": access, "access_until": now + access_lifetime,
            "refresh": refresh, "refresh_until": now + refresh_lifetime}


class PersistentDocumentGrants:
    """Own encrypted credentials for a verified application, tenant and account."""

    def __init__(self, store, renew):
        self.store = store
        self.renew = renew
        self.lock = Lock()
        self.account_locks = {}
        self.cache = {}

    def _lock(self, key):
        with self.lock:
            return self.account_locks.setdefault(key, Lock())

    def _read(self, key):
        with self.store.connection() as db:
            row = db.execute("SELECT hr_decrypt(credentials), version FROM feishu_document_grants WHERE identity_key=?",
                             (key,)).fetchone()
        return (json.loads(row[0]), row[1]) if row else (None, None)

    def _replace(self, key, entry, version=None):
        new_version = uuid4().hex
        with self.store.connection(write=True) as db:
            data = json.dumps(entry)
            if version is None:
                db.execute("INSERT INTO feishu_document_grants VALUES (?,hr_encrypt(?),?) "
                           "ON CONFLICT(identity_key) DO UPDATE SET credentials=excluded.credentials, version=excluded.version",
                           (key, data, new_version))
            else:
                result = db.execute("UPDATE feishu_document_grants SET credentials=hr_encrypt(?),version=? "
                                    "WHERE identity_key=? AND version=?", (data, new_version, key, version))
                if not result.rowcount:
                    return None
        return new_version

    def save(self, key, credentials, scope_key):
        with self._lock(key):
            previous, _ = self._read(key)
            epoch = previous["epoch"] if previous and previous["scope_key"] == scope_key else uuid4().hex
            self._replace(key, {**credentials, "epoch": epoch, "scope_key": scope_key})
            self.cache.pop(key, None)

    def available(self, key, scope_key):
        entry, _ = self._read(key)
        return bool(entry and entry["scope_key"] == scope_key
                    and max(entry["access_until"], entry["refresh_until"]) > time())

    def get(self, key, scope_key):
        with self._lock(key):
            entry, version = self._read(key)
            if entry is None or entry["scope_key"] != scope_key:
                return None
            now = time()
            if entry["access_until"] <= now:
                if entry["refresh_until"] <= now:
                    return None
                try:
                    renewed = self.renew(entry["refresh"])
                except RenewalRequired:
                    self._replace(key, {**entry, "access": "", "refresh": "", "access_until": 0, "refresh_until": 0}, version)
                    return None
                entry = {**entry, **renewed}
                version = self._replace(key, entry, version)
                if version is None:
                    return None
            cached = self.cache.get(key)
            epoch = entry["epoch"]
            deadline = monotonic() + max(0, entry["access_until"] - time())
            if cached is None or cached.epoch != epoch:
                cached = DocumentGrant(entry["access"], deadline, epoch, restored=True)
                self.cache[key] = cached
            else:
                with cached.lock:
                    cached.token = entry["access"]
                    cached.deadline = deadline
            return cached

    def invalidate_epoch(self, key, grant, expected_epoch):
        with self._lock(key):
            entry, version = self._read(key)
            if entry is None or entry["epoch"] != expected_epoch or grant.epoch != expected_epoch:
                return grant.epoch
            epoch = uuid4().hex
            if self._replace(key, {**entry, "epoch": epoch}, version) is None:
                raise RuntimeError("Feishu document grant changed during permission verification")
            with grant.lock:
                grant.resources.clear()
                grant.history_rows.clear()
                grant.history_cache = None
                grant.epoch = epoch
                grant.restored = False
            return epoch

    def reject_access(self, key, fingerprint):
        """Expire only the rejected access token while keeping renewal available."""
        with self._lock(key):
            entry, version = self._read(key)
            if entry and sha256(entry["access"].encode()).hexdigest() == fingerprint and entry["access_until"] > 0:
                self._replace(key, {**entry, "access_until": 0}, version)
