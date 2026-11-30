"""Feishu browser OAuth, revocable local identities and delegated document grants."""

from base64 import urlsafe_b64encode
from dataclasses import dataclass, field
from hashlib import sha256
from hmac import compare_digest
import json
import logging
import os
from pathlib import Path
import re
from secrets import token_urlsafe
from threading import Lock
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request as OutboundRequest, build_opener
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from access_control import AccessControl
from access_directory import OPEN_ID_PATTERN
from feishu_document_grant import (OFFLINE_ACCESS, DocumentGrant, PersistentDocumentGrants,
                                  RenewalRequired, knowledge_scopes, provider_credentials, valid_document_token)
from local_store import Actor, LocalStore, record_audit


AUTH_PATH = "/api/workbench/auth/feishu"
LOGIN_PATH = f"{AUTH_PATH}/login"
CALLBACK_PATH = f"{AUTH_PATH}/callback"
# The Harness web server mounts this service under one fixed prefix; the browser-facing callback may carry it.
MOUNT_PREFIX = "/hr-archive"
LOGOUT_PATH = f"{AUTH_PATH}/logout"
HOST_SESSION_PATH = "/internal/workbench/feishu/session"
AUTHORIZE_URL = "https://accounts.feishu.cn/open-apis/authen/v1/authorize"
TOKEN_URL = "https://accounts.feishu.cn/oauth/v3/token"
TOKEN_V2_URL = "https://open.feishu.cn/open-apis/authen/v2/oauth/token"
USER_INFO_URL = "https://open.feishu.cn/open-apis/authen/v1/user_info"
SESSION_COOKIE = "hr_workbench_feishu"
STATE_COOKIE = "hr_workbench_oauth_state"
STATE_LIFETIME = 300
SESSION_LIFETIME = 8 * 60 * 60
REMEMBER_IDLE = 7 * 24 * 60 * 60
REMEMBER_MAX = 30 * 24 * 60 * 60
MAX_PENDING = 256
RESPONSE_LIMIT = 64 * 1024
ID = re.compile(r"[A-Za-z0-9_-]{1,120}")
HOST_PAYLOAD_LIMIT = 4096
HOST_DOCUMENT_PAYLOAD_LIMIT = 24576


class HostIdentity(BaseModel):
    """Identity verified by the Harness host against the configured Feishu application."""

    model_config = ConfigDict(extra="forbid")
    app_id: str = Field(max_length=120)
    tenant_key: str = Field(max_length=120)
    open_id: str = Field(pattern=OPEN_ID_PATTERN)
    name: str = Field(default="", max_length=100)
    document_token: str | None = Field(default=None, max_length=8192, repr=False)
    document_expires_in: int | None = Field(default=None, gt=0, strict=True)
    document_refresh_token: str | None = Field(default=None, max_length=8192, repr=False)
    document_refresh_expires_in: int | None = Field(default=None, gt=0, strict=True)
    remember: bool = False
    reauthorize: bool = False


class OAuthFailure(Exception):
    """An upstream response cannot establish a Feishu identity."""


class FeishuAccessDenied(OAuthFailure):
    """Feishu denied the user's use of the configured app."""


class FeishuOAuthRejected(OAuthFailure):
    """A classified provider refusal without provider response secrets."""

    def __init__(self, code):
        super().__init__("Feishu rejected the OAuth exchange")
        self.code = code


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """Keep app secrets and bearer credentials on the configured API host."""
        return None


def hide_oauth_query(record: logging.LogRecord) -> bool:
    args = record.args
    if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str) and args[2].startswith(f"{CALLBACK_PATH}?"):
        record.args = (*args[:2], CALLBACK_PATH, *args[3:])
    return True


def request_json(url: str, *, form: dict[str, str] | None = None, authorization: str | None = None) -> dict:
    """Read bounded JSON from a fixed Feishu endpoint, using JSON requests for OAuth v2."""
    headers = {"Accept": "application/json"}
    data = None
    if form is not None and url == TOKEN_V2_URL:
        data = json.dumps(form).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    elif form is not None:
        data = urlencode(form).encode("utf-8")
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    if authorization is not None:
        headers["Authorization"] = f"Bearer {authorization}"
    try:
        request = OutboundRequest(url, data=data, headers=headers)
        successful = True
        try:
            response = build_opener(NoRedirect()).open(request, timeout=10)
        except HTTPError as error:
            if error.code != 400:
                error.close()
                raise
            response = error
            successful = False
        with response:
            raw = response.read(RESPONSE_LIMIT + 1)
        if len(raw) > RESPONSE_LIMIT:
            raise OAuthFailure("Feishu response is too large")
        result = json.loads(raw)
    except (URLError, OSError, ValueError) as error:
        raise OAuthFailure("Feishu request failed") from error
    if isinstance(result, dict) and result.get("code") == 20010:
        raise FeishuAccessDenied("Feishu app is unavailable to the user")
    if not successful or not isinstance(result, dict) or result.get("code") != 0:
        raise FeishuOAuthRejected(result.get("code") if isinstance(result, dict) else None)
    return result


def authorization_url(app_id: str, redirect_uri: str, state: str, verifier: str, *, scopes: str = "") -> str:
    challenge = urlsafe_b64encode(sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    fields = {"client_id": app_id, "response_type": "code", "redirect_uri": redirect_uri,
              "state": state, "code_challenge": challenge, "code_challenge_method": "S256"}
    if scopes:
        fields["scope"] = scopes
    return AUTHORIZE_URL + "?" + urlencode(fields)


def token_url_from_env() -> str:
    """Resolve one fixed token endpoint for the login process."""
    version = os.environ.get("HR_FEISHU_OAUTH_TOKEN_VERSION", "v3").strip()
    if version == "v2":
        return TOKEN_V2_URL
    if version == "v3":
        return TOKEN_URL
    raise ValueError("HR_FEISHU_OAUTH_TOKEN_VERSION must be v2 or v3")


def exchange_user_info(app_id: str, app_secret: str, redirect_uri: str, code: str, verifier: str, *,
                       token_url: str = TOKEN_URL, retain_document_token: bool = False) -> dict:
    """Exchange a PKCE authorization code for the user's app-scoped profile."""
    exchange = request_json(token_url, form={"grant_type": "authorization_code", "client_id": app_id,
                                            "client_secret": app_secret, "code": code, "code_verifier": verifier,
                                            "redirect_uri": redirect_uri})
    nested = exchange.get("data")
    grant = nested if token_url == TOKEN_V2_URL and isinstance(nested, dict) else exchange
    token = grant.get("access_token")
    if not isinstance(token, str) or not token or re.search(r"\s", token):
        raise OAuthFailure("Missing Feishu user token")
    user = request_json(USER_INFO_URL, authorization=token).get("data")
    if not isinstance(user, dict):
        raise OAuthFailure("Missing Feishu user information")
    if retain_document_token and valid_document_token(token, grant.get("expires_in")):
        result = {**user, "document_token": token, "document_expires_in": grant["expires_in"]}
        renewal_expiry = grant.get("refresh_token_expires_in", grant.get("refresh_expires_in"))
        if valid_document_token(grant.get("refresh_token"), renewal_expiry):
            result.update(document_refresh_token=grant["refresh_token"], document_refresh_expires_in=renewal_expiry)
        return result
    return user


@dataclass(frozen=True)
class FeishuConfig:
    app_id: str
    app_secret: str = field(repr=False)
    redirect_uri: str
    tenant_key: str
    reviewer_open_id: str | None = None
    staff_open_id: str | None = None
    token_url: str = TOKEN_URL
    owner_open_ids: tuple[str, ...] | None = None
    host_key: bytes | None = field(default=None, repr=False)
    document_scopes: str = ""

    @classmethod
    def from_env(cls) -> "FeishuConfig":
        names = ("APP_ID", "APP_SECRET", "REDIRECT_URI", "TENANT_KEY")
        values = [os.environ.get(f"HR_FEISHU_{name}", "").strip() for name in names]
        missing = [f"HR_FEISHU_{name}" for name, value in zip(names, values, strict=True) if not value]
        if missing:
            raise ValueError("Feishu login missing: " + ", ".join(missing))
        owners = None
        owner_setting = os.environ.get("HR_FEISHU_OWNER_OPEN_IDS", "").strip()
        if owner_setting:
            error = 'HR_FEISHU_OWNER_OPEN_IDS 必须是至少含一个老板 Open ID 的 JSON 数组'
            try:
                parsed = json.loads(owner_setting)
            except ValueError:
                raise ValueError(error) from None
            if not isinstance(parsed, list) or not parsed or any(
                not isinstance(value, str) or not re.fullmatch(OPEN_ID_PATTERN, value) for value in parsed
            ) or len(set(parsed)) != len(parsed):
                raise ValueError(error)
            owners = tuple(parsed)
        reviewer = os.environ.get("HR_FEISHU_REVIEWER_OPEN_ID", "").strip() or None
        staff_open_id = os.environ.get("HR_FEISHU_STAFF_OPEN_ID", "").strip() or None
        key_file = os.environ.get("HR_FEISHU_HOST_KEY_FILE", "").strip()
        host_key = None
        if key_file:
            with Path(key_file).open("rb") as source:
                host_key = source.read(33)
            if len(host_key) != 32:
                raise ValueError("HR_FEISHU_HOST_KEY_FILE must contain exactly 32 random bytes")
        config = cls(*values, reviewer, staff_open_id=staff_open_id, token_url=token_url_from_env(),
                     owner_open_ids=owners, host_key=host_key, document_scopes=knowledge_scopes())
        uri = urlsplit(config.redirect_uri)
        if (not uri.hostname or uri.port == 0 or uri.username is not None or uri.password is not None or uri.query or uri.fragment
            or uri.path not in (CALLBACK_PATH, MOUNT_PREFIX + CALLBACK_PATH) or not (uri.scheme == "https" or (
                uri.scheme == "http" and uri.hostname in ("127.0.0.1", "localhost")
            ))):
            raise ValueError(f"HR_FEISHU_REDIRECT_URI must be HTTPS or loopback HTTP and end with {CALLBACK_PATH}")
        if config.host_key is not None and uri.path != MOUNT_PREFIX + CALLBACK_PATH:
            raise ValueError("Harness-managed Feishu login requires the /hr-archive callback URL")
        role_ids = (identifier for identifier in (reviewer, staff_open_id) if identifier is not None)
        if (not all(ID.fullmatch(value) for value in (config.app_id, config.tenant_key))
                or not all(re.fullmatch(OPEN_ID_PATTERN, identifier) for identifier in role_ids)
                or (reviewer is not None and reviewer == staff_open_id)):
            raise ValueError("Feishu login requires valid identifiers and distinct Open IDs for different roles")
        return config

    @property
    def origin(self) -> str:
        uri = urlsplit(self.redirect_uri)
        return f"{uri.scheme}://{uri.netloc}"

    @property
    def login_url(self) -> str:
        """The browser-facing sign-in address, under the Harness mount when the callback is registered there."""
        prefix = MOUNT_PREFIX if urlsplit(self.redirect_uri).path.startswith(MOUNT_PREFIX) else ""
        return self.origin + prefix + LOGIN_PATH

    @property
    def host(self) -> str:
        return urlsplit(self.redirect_uri).hostname or ""

    @property
    def secure(self) -> bool:
        return self.origin.startswith("https://")


class FeishuLogin:
    """Authorize app-scoped identities and issue revocable workbench sessions."""

    def __init__(self, config: FeishuConfig, store: LocalStore) -> None:
        self.config = config
        self.store = store
        self.access = AccessControl(store, config)
        self.pending: dict[str, tuple[str, float, bool, bool]] = {}
        self.document_grants: dict[str, DocumentGrant] = {}
        self.lock = Lock()
        self.scope_key = sha256(" ".join(sorted(config.document_scopes.split())).encode()).hexdigest()
        self.saved_grants = (PersistentDocumentGrants(store, self._renew_document_token)
                             if OFFLINE_ACCESS in config.document_scopes.split() else None)

    def accounts(self) -> list[Actor]:
        return self.access.accounts()

    def actor(self, request: Request) -> Actor | None:
        return self.access.actor(request.cookies.get(SESSION_COOKIE, ''))

    def document_grant(self, request: Request) -> DocumentGrant | None:
        """Get a current document grant after the caller has verified the workbench session."""
        cookie = request.cookies.get(SESSION_COOKIE, "")
        if self.saved_grants is not None:
            key = self._document_identity(cookie)
            if key is None:
                return None
            persisted = self.saved_grants.get(key, self.scope_key)
            if persisted is not None:
                return persisted
        key = sha256(cookie.encode()).hexdigest()
        with self.lock:
            grant = self.document_grants.get(key)
            if grant and grant.deadline <= monotonic():
                self.document_grants.pop(key, None)
                return None
            return grant

    def _document_key(self, open_id):
        return sha256(f"{self.config.tenant_key}:{self.config.app_id}:{open_id}".encode()).hexdigest()

    def _document_identity(self, cookie):
        actor = self.access.actor(cookie)
        return self._document_key(actor.identity_id.rsplit(":", 1)[-1]) if actor and actor.enabled and actor.identity_id else None

    def _renew_document_token(self, refresh_token):
        try:
            grant = request_json(TOKEN_URL, form={"grant_type": "refresh_token", "client_id": self.config.app_id,
                                                  "client_secret": self.config.app_secret, "refresh_token": refresh_token})
        except FeishuAccessDenied as error:
            raise RenewalRequired() from error
        except FeishuOAuthRejected as error:
            if error.code in (20037, 20073):
                raise RenewalRequired() from error
            raise HTTPException(503, "飞书暂时无法续期，请稍后重试") from error
        except OAuthFailure as error:
            raise HTTPException(503, "飞书暂时无法续期，请稍后重试") from error
        credentials = provider_credentials(grant)
        if credentials is None:
            raise RenewalRequired()
        return credentials

    def invalidate_document_history(self, request, grant, expected_epoch):
        """Withdraw the old workspace identity after a source access change."""
        key = self._document_identity(request.cookies.get(SESSION_COOKIE, "")) if self.saved_grants is not None else None
        if key is not None and self.saved_grants is not None and self.saved_grants.available(key, self.scope_key):
            return self.saved_grants.invalidate_epoch(key, grant, expected_epoch)
        with grant.lock:
            if grant.epoch == expected_epoch:
                grant.epoch = uuid4().hex
                grant.resources.clear()
                grant.history_rows.clear()
                grant.history_cache = None
                grant.restored = False
            return grant.epoch

    def document_reauth_required(self, request):
        if not self.config.document_scopes:
            return False
        cookie = request.cookies.get(SESSION_COOKIE, "")
        if self.saved_grants is not None:
            key = self._document_identity(cookie)
            if key is not None and self.saved_grants.available(key, self.scope_key):
                return False
        with self.lock:
            grant = self.document_grants.get(sha256(cookie.encode()).hexdigest())
            return grant is None or grant.deadline <= monotonic()

    def document_access_rejected(self, request, fingerprint):
        """Discard a provider-rejected access token without touching a newer credential."""
        cookie = request.cookies.get(SESSION_COOKIE, "")
        if self.saved_grants is not None:
            key = self._document_identity(cookie)
            if key is not None:
                self.saved_grants.reject_access(key, fingerprint)
        ephemeral_key = sha256(cookie.encode()).hexdigest()
        with self.lock:
            grant = self.document_grants.get(ephemeral_key)
            if grant is not None and sha256(grant.token.encode()).hexdigest() == fingerprint:
                self.document_grants.pop(ephemeral_key)

    def audit(self, actor: Actor, action: str, title: str) -> None:
        with self.store.connection(write=True) as db:
            record_audit(db, actor, action, actor.identity_id or actor.id, title, {})

    def register(self, app: FastAPI) -> None:
        """Mount exactly one sign-in mode and the shared access and logout routes."""
        self.access.register(app, SESSION_COOKIE)
        secure = self.config.secure

        @app.post(LOGOUT_PATH, status_code=204)
        def logout(request: Request):
            session = request.cookies.get(SESSION_COOKIE, '')
            self.access.logout(session)
            with self.lock:
                self.document_grants.pop(sha256(session.encode()).hexdigest(), None)
            response = Response(status_code=204)
            response.delete_cookie(SESSION_COOKIE, secure=secure, httponly=True, samesite="lax")
            return response

        @app.post(f"{AUTH_PATH}/activity", status_code=204)
        def activity(request: Request):
            session = request.cookies.get(SESSION_COOKIE, '')
            if self.access.actor(session) is None:
                raise HTTPException(401, "请重新登录人事工作台")
            self.access.remember_activity(session, REMEMBER_IDLE)
            return Response(status_code=204)

        if self.config.host_key is None:
            self.register_browser_oauth(app)
        else:
            self.register_host_exchange(app, b"Bearer " + self.config.host_key.hex().encode("ascii"))

    def issue_session(self, request: Request, response: Response, tenant_key, open_id, name,
                      *, document_token=None, document_expires_in=None, document_refresh_token=None,
                      document_refresh_expires_in=None, remember=False, reauthorize=False) -> bool:
        """Issue a session after the provider verifies the app-scoped identity."""
        if tenant_key != self.config.tenant_key or not isinstance(open_id, str) or not re.fullmatch(OPEN_ID_PATTERN, open_id):
            return False
        safe_name = "".join(char for char in name.strip() if ord(char) >= 32)[:100] if isinstance(name, str) else ""
        previous = request.cookies.get(SESSION_COOKIE, '')
        if reauthorize:
            cookie_age = self.access.cookie_age(previous, open_id)
            if cookie_age is None:
                return False
            session = previous
        else:
            session = token_urlsafe(32)
            cookie_age = REMEMBER_MAX if remember else SESSION_LIFETIME
        credentials = provider_credentials({"access_token": document_token, "expires_in": document_expires_in,
                                            "refresh_token": document_refresh_token,
                                            "refresh_token_expires_in": document_refresh_expires_in})
        if self.saved_grants is not None and credentials is not None:
            self.saved_grants.save(self._document_key(open_id), credentials, self.scope_key)
        if not reauthorize:
            self.access.issue(open_id, safe_name, session, previous, REMEMBER_IDLE if remember else SESSION_LIFETIME,
                              remember_seconds=REMEMBER_MAX if remember else None)
        if self.config.document_scopes:
            now = monotonic()
            with self.lock:
                self.document_grants.pop(sha256(previous.encode()).hexdigest(), None)
                self.document_grants = {key: value for key, value in self.document_grants.items() if value.deadline > now}
                if (self.saved_grants is None or credentials is None) and valid_document_token(document_token, document_expires_in):
                    self.document_grants[sha256(session.encode()).hexdigest()] = DocumentGrant(
                        document_token, now + document_expires_in)
        response.set_cookie(SESSION_COOKIE, session, max_age=cookie_age, httponly=True,
                            secure=self.config.secure, samesite="lax")
        return True

    def register_host_exchange(self, app: FastAPI, credential: bytes) -> None:
        """Issue a session for a verified identity sent by the authenticated Harness host."""

        @app.post(HOST_SESSION_PATH, status_code=204)
        async def host_session(request: Request):
            presented = request.headers.get("authorization", "").encode("latin-1")
            if not compare_digest(presented, credential):
                raise HTTPException(401, "工作台主机认证失败")
            body = bytearray()
            limit = HOST_DOCUMENT_PAYLOAD_LIMIT if self.config.document_scopes else HOST_PAYLOAD_LIMIT
            async for chunk in request.stream():
                if len(body) + len(chunk) > limit:
                    raise HTTPException(413, "飞书身份信息超过大小限制")
                body.extend(chunk)
            try:
                identity = HostIdentity.model_validate_json(body)
            except ValidationError:
                raise HTTPException(422, "无效的飞书身份信息") from None
            return await run_in_threadpool(self.issue_host_session, request, identity)

    def issue_host_session(self, request: Request, identity: HostIdentity) -> Response:
        if identity.app_id != self.config.app_id:
            raise HTTPException(403, "飞书应用与工作台配置不一致")
        response = Response(status_code=204)
        if not self.issue_session(request, response, identity.tenant_key, identity.open_id, identity.name,
                                  document_token=identity.document_token, document_expires_in=identity.document_expires_in,
                                  document_refresh_token=identity.document_refresh_token,
                                  document_refresh_expires_in=identity.document_refresh_expires_in,
                                  remember=identity.remember, reauthorize=identity.reauthorize):
            raise HTTPException(403, "飞书账号与工作台租户不一致")
        return response

    def register_browser_oauth(self, app: FastAPI) -> None:
        """Mount browser OAuth for a sidecar configured without the Harness plugin."""
        secure = self.config.secure
        logger = logging.getLogger("uvicorn.access")
        if hide_oauth_query not in logger.filters:
            logger.addFilter(hide_oauth_query)

        def finish(result: str) -> RedirectResponse:
            response = RedirectResponse("/" if result == "ok" else f"/?login={result}", status_code=303)
            response.delete_cookie(STATE_COOKIE, path=AUTH_PATH, secure=secure, httponly=True, samesite="lax")
            response.headers["Referrer-Policy"] = "no-referrer"
            return response

        @app.get(LOGIN_PATH)
        def login(request: Request):
            if request.headers.get("host", "").lower() != urlsplit(self.config.redirect_uri).netloc.lower():
                return RedirectResponse(self.config.login_url, status_code=303)
            state, verifier = token_urlsafe(32), token_urlsafe(48)
            now = monotonic()
            with self.lock:
                self.pending = {key: entry for key, entry in self.pending.items() if entry[1] > now}
                if len(self.pending) >= MAX_PENDING:
                    raise HTTPException(429, "登录请求较多，请稍后重试")
                self.pending.pop(request.cookies.get(STATE_COOKIE, ""), None)
                reauthorize = request.query_params.get("reauthorize") == "1"
                self.pending[state] = (verifier, now + STATE_LIFETIME, request.query_params.get("remember") == "1", reauthorize)
            url = authorization_url(self.config.app_id, self.config.redirect_uri, state, verifier,
                                    scopes=self.config.document_scopes)
            if reauthorize:
                url += "&prompt=consent"
            response = RedirectResponse(url, status_code=303, headers={"Referrer-Policy": "no-referrer"})
            response.set_cookie(STATE_COOKIE, state, path=AUTH_PATH, max_age=STATE_LIFETIME,
                                httponly=True, secure=secure, samesite="lax")
            return response

        @app.get(CALLBACK_PATH)
        def callback(request: Request, state: str = "", code: str = "", error: str = ""):
            cookie = request.cookies.get(STATE_COOKIE, "")
            if not ID.fullmatch(state) or not ID.fullmatch(cookie) or not compare_digest(state, cookie):
                return finish("state")
            with self.lock:
                pending = self.pending.pop(state, None)
            if pending is None or pending[1] <= monotonic():
                return finish("state")
            if error or not code or len(code) > 1024:
                return finish("cancelled")
            try:
                user = exchange_user_info(self.config.app_id, self.config.app_secret, self.config.redirect_uri, code,
                                          pending[0], token_url=self.config.token_url,
                                          retain_document_token=bool(self.config.document_scopes))
            except FeishuAccessDenied:
                return finish("denied")
            except OAuthFailure:
                return finish("provider")
            response = finish("ok")
            if not self.issue_session(request, response, user.get("tenant_key"), user.get("open_id"), user.get("name"),
                                      document_token=user.get("document_token"), document_expires_in=user.get("document_expires_in"),
                                      document_refresh_token=user.get("document_refresh_token"),
                                      document_refresh_expires_in=user.get("document_refresh_expires_in"),
                                      remember=pending[2], reauthorize=pending[3]):
                return finish("denied")
            return response


def bind_auth_mode(store: LocalStore, feishu_enabled: bool) -> None:
    """Prevent a database previously protected by Feishu from reopening with mock login."""
    with store.connection(write=True) as db:
        bound = db.execute("SELECT value FROM workbench_settings WHERE key = 'login_provider'").fetchone()
        if bound is not None and bound["value"] == "feishu" and not feishu_enabled:
            raise ValueError("This workbench database requires HR_WORKBENCH_AUTH=feishu")
        if feishu_enabled and bound is None:
            db.execute("INSERT INTO workbench_settings(key, value) VALUES ('login_provider', 'feishu')")
