"""Standalone, read-only Boss Board snapshot endpoint for the HR department.

Run it next to the workbench, on its own loopback port, behind an internal HTTPS proxy the Sales workbench trusts:

    python -m uvicorn --factory boss_board_service:create_boss_board_app --host 127.0.0.1 --port 3493

Configuration (all required; misconfiguration fails at start):

    HR_WORKBENCH_DB                 the workbench SQLite file, opened read-only
    HR_BOSS_BOARD_TENANT_ID         the company Feishu tenant the Sales workbench signs for
    HR_BOSS_BOARD_ISSUER            JWT `iss` configured on the Sales side (`issuer`)
    HR_BOSS_BOARD_AUDIENCE          JWT `aud` configured on the Sales side (`audience`)
    HR_BOSS_BOARD_PUBLIC_KEYS       JSON object of `kid` to Ed25519 public-key PEM file paths
    HR_BOSS_BOARD_ALLOWED_HOSTS     optional comma-separated Host names besides 127.0.0.1 and localhost
    HR_BOSS_BOARD_OWNER_OPEN_IDS    optional JSON array of approved Feishu Open IDs for viewer checks

The service holds no workbench encryption key and never issues a browser session. The viewer endpoint
checks an existing Feishu session against the deployment-specific owner list.
HTTP 401 means the caller failed verification; transient database problems answer 503 so the board keeps its
last snapshot as `delayed` instead of clearing it as `forbidden`.
"""
from __future__ import annotations

from contextlib import closing
from hashlib import sha256
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import time

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware

from access_directory import OPEN_ID_PATTERN
from boss_board_contract import (
    MAX_BODY_BYTES, InvalidSnapshot, Unauthorized, VerifierConfig, load_public_key, validate_snapshot, verify_request,
)
from boss_board_snapshot import DEPARTMENT, build_snapshot
from feishu_login import SESSION_COOKIE

SNAPSHOT_PATH = f"/internal/boss-board/v1/departments/{DEPARTMENT}/snapshot"
VIEWER_PATH = "/internal/boss-board/v1/viewer"
SUMMARY_SCHEMA = 35
PERSON_LINKS_SCHEMA = 36
LOG = logging.getLogger("uvicorn.error")


class Unavailable(Exception):
    """The workbench database cannot answer right now."""


def verifier_from_env(env=os.environ) -> VerifierConfig:
    try:
        key_files = json.loads(env["HR_BOSS_BOARD_PUBLIC_KEYS"])
        if not isinstance(key_files, dict) or not key_files:
            raise ValueError("HR_BOSS_BOARD_PUBLIC_KEYS must map at least one kid to a PEM file")
        keys = {kid: load_public_key(Path(path).read_bytes()) for kid, path in key_files.items()}
        return VerifierConfig(issuer=env["HR_BOSS_BOARD_ISSUER"], audience=env["HR_BOSS_BOARD_AUDIENCE"],
                              tenant_id=env["HR_BOSS_BOARD_TENANT_ID"], department=DEPARTMENT, keys=keys)
    except KeyError as error:
        raise ValueError(f"Boss Board snapshot service needs {error.args[0]}") from error


def read_snapshot(path: Path, query: dict, tenant_id: str) -> dict:
    try:
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.4)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            required_schema = PERSON_LINKS_SCHEMA if query["personIds"] else SUMMARY_SCHEMA
            if db.execute("PRAGMA user_version").fetchone()[0] < required_schema:
                raise Unavailable("workbench schema not migrated")
            return build_snapshot(db, query, tenant_id)
    except sqlite3.Error as error:
        raise Unavailable(type(error).__name__) from error


def viewer_status(path: Path, token: str, owners: frozenset[str], now: float) -> int:
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return 401
    if not owners:
        return 403
    try:
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.4)) as db:
            db.execute("BEGIN")
            provider = db.execute("SELECT value FROM workbench_settings WHERE key='login_provider'").fetchone()
            if provider != ("feishu",):
                return 403
            account = db.execute("""SELECT a.open_id, a.enabled FROM auth_sessions s
                                    JOIN access_accounts a USING(open_id)
                                    WHERE s.token_hash=? AND s.expires_at>?""",
                                 (sha256(token.encode()).hexdigest(), now)).fetchone()
    except sqlite3.Error:
        return 503
    if not account:
        return 401
    return 204 if account[1] and account[0] in owners else 403


async def read_body(request: Request) -> bytes | None:
    declared = request.headers.get("content-length")
    if declared is not None and (not declared.isdigit() or int(declared) > MAX_BODY_BYTES):
        return None
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


def create_boss_board_app(env=os.environ, now=time.time) -> FastAPI:
    config = verifier_from_env(env)
    owners = json.loads(env.get("HR_BOSS_BOARD_OWNER_OPEN_IDS") or "[]")
    if not isinstance(owners, list) or any(not isinstance(value, str) or not re.fullmatch(OPEN_ID_PATTERN, value)
                                           for value in owners):
        raise ValueError("HR_BOSS_BOARD_OWNER_OPEN_IDS must be a JSON array of Feishu Open IDs")
    owner_open_ids = frozenset(owners)
    database = Path(env.get("HR_WORKBENCH_DB", "")).expanduser()
    if not env.get("HR_WORKBENCH_DB") or not database.is_file():
        raise ValueError("HR_WORKBENCH_DB must point to the existing workbench database")
    hosts = ["127.0.0.1", "localhost", *filter(None, (item.strip() for item in env.get("HR_BOSS_BOARD_ALLOWED_HOSTS", "").split(",")))]

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts, www_redirect=False)

    def reply(status: int, body: dict) -> Response:
        return JSONResponse(body, status_code=status, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @app.get(VIEWER_PATH)
    async def viewer(request: Request):
        status = await run_in_threadpool(viewer_status, database, request.cookies.get(SESSION_COOKIE, ""),
                                         owner_open_ids, now())
        return Response(status_code=status, headers={"Cache-Control": "no-store"})

    @app.post(SNAPSHOT_PATH)
    async def snapshot(request: Request):
        request_id = request.headers.get("x-request-id", "")[:64]
        body = await read_body(request)
        if body is None:
            return reply(401, {"error": "请求体超过上限"})
        try:
            query = verify_request(request.headers.get("authorization"), body, config, now)
        except Unauthorized:
            LOG.warning("Boss Board snapshot rejected credentials request_id=%s", request_id)
            return reply(401, {"error": "调用方校验失败"})
        try:
            result = await run_in_threadpool(read_snapshot, database, query, config.tenant_id)
            return reply(200, validate_snapshot(result, DEPARTMENT, query))
        except Unavailable as error:
            LOG.warning("Boss Board snapshot unavailable request_id=%s: %s", request_id, error)
            return reply(503, {"error": "人事数据暂时不可读"})
        except InvalidSnapshot as error:
            LOG.error("Boss Board snapshot failed its own contract check request_id=%s: %s", request_id, error)
            return reply(503, {"error": "人事快照生成失败"})

    return app
