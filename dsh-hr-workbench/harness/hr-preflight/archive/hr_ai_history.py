"""Authorize saved Workbench conversations with the account's current permissions."""

from hashlib import sha256
import json
import re
from time import monotonic

from fastapi import HTTPException

from hr_knowledge import MAX_RESOURCES, RECHECK_SECONDS, check_view, doc_metadata
from storage import StorageError


TABLE_PATH = re.compile(r'/open-apis/bitable/v1/apps/[A-Za-z0-9_-]{1,128}/tables/[A-Za-z0-9_-]{1,128}')
MAX_HISTORY_ROWS = 100


def digest(value):
    """Hash permission metadata without publishing the underlying account identifiers."""
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


class WorkbenchHistory:
    """Store account and source proofs beside the existing Workbench settings."""

    def __init__(self, store, knowledge):
        self.store = store
        self.knowledge = knowledge

    @staticmethod
    def prefix(actor):
        return 'hr_ai_history:' + digest(actor.id) + ':'

    def record(self, request, actor, revision, policy, *, continuation=None):
        """Persist an append-only source proof before exposing the associated tool output."""
        grant = self.knowledge.login.document_grant(request)
        resources = set()
        rows = set()
        if grant is not None:
            with grant.lock:
                resources = set(grant.resources)
                rows = set(grant.history_rows)
        key = self.prefix(actor) + revision
        with self.store.connection() as db:
            existing = db.execute('SELECT hr_decrypt(value) FROM workbench_settings WHERE key=?', (key,)).fetchone()
        if continuation is None and existing is not None and self._covers(json.loads(existing[0]), policy, resources, rows):
            return
        with self.store.connection(write=True) as db:
            if continuation is not None:
                self._append(db, self.prefix(actor) + continuation, policy, resources, rows, required=True)
            self._append(db, key, policy, resources, rows)

    def _append(self, db, key, policy, resources, rows, *, required=False):
        latest = db.execute('SELECT hr_decrypt(value) FROM workbench_settings WHERE key=?', (key,)).fetchone()
        if latest is not None:
            previous = json.loads(latest[0])
            if previous['policy'] != policy:
                raise StorageError('Stored conversation permission proof does not match the active workspace')
            if self._covers(previous, policy, resources, rows):
                return
            resources = resources | set(map(tuple, previous['resources']))
            rows = rows | {(path, record, tuple(fields)) for path, record, fields in previous['rows']}
        elif required:
            raise HTTPException(409, '旧会话的资料权限已变化，请重新打开会话')
        data = json.dumps({'policy': policy, 'resources': sorted(resources), 'rows': sorted(rows)}, ensure_ascii=False)
        db.execute('INSERT INTO workbench_settings(key,value) VALUES (?,hr_encrypt(?)) '
                   'ON CONFLICT(key) DO UPDATE SET value=excluded.value', (key, data))

    @staticmethod
    def _covers(proof, policy, resources, rows):
        return (proof['policy'] == policy and resources <= set(map(tuple, proof['resources']))
                and rows <= {(path, record, tuple(fields)) for path, record, fields in proof['rows']})

    def allowed(self, request, actor, revision, policy, legacy, *, fresh=False):
        """Return viewable and continuable workspace keys; continuation requires a stored proof."""
        prefix = self.prefix(actor)
        with self.store.connection() as db:
            entries = db.execute('SELECT key,hr_decrypt(value) FROM workbench_settings '
                                 'WHERE key LIKE ? ORDER BY rowid DESC', (prefix + '%',)).fetchall()
        verified = set()
        restricted = {}
        resources, rows = set(), set()
        for key, raw in entries:
            candidate = key.removeprefix(prefix)
            if candidate == revision:
                continue
            proof = json.loads(raw)
            if proof['policy'] != policy:
                continue
            documents = set(map(tuple, proof['resources']))
            table_rows = {(path, record, tuple(fields)) for path, record, fields in proof['rows']}
            if not documents and not table_rows:
                verified.add(candidate)
                continue
            if len(resources | documents) > MAX_RESOURCES or len(rows | table_rows) > MAX_HISTORY_ROWS:
                continue
            resources.update(documents)
            rows.update(table_rows)
            restricted[candidate] = (documents, table_rows)
        grant = self.knowledge.login.document_grant(request)
        if grant is not None and restricted:
            visible_docs, visible_rows = self._verified(grant, resources, rows, fresh=fresh)
            verified.update(key for key, (docs, records) in restricted.items() if docs <= visible_docs and records <= visible_rows)
        return sorted((verified | set(legacy)) - {revision}), sorted(verified)

    def restore_current(self, grant, actor, revision, policy):
        """Revalidate the current workspace's saved sources before a restored grant exposes it."""
        with self.store.connection() as db:
            row = db.execute('SELECT hr_decrypt(value) FROM workbench_settings WHERE key=?',
                             (self.prefix(actor) + revision,)).fetchone()
        if row is None:
            return True
        proof = json.loads(row[0])
        if proof['policy'] != policy:
            return False
        resources = set(map(tuple, proof['resources']))
        rows = {(path, record, tuple(fields)) for path, record, fields in proof['rows']}
        if resources or rows:
            docs, visible_rows = self._verified(grant, resources, rows, fresh=True, restoring=True)
            if not resources <= docs or not rows <= visible_rows:
                return False
            with grant.lock:
                grant.resources.update(resources)
                grant.history_rows.update(rows)
                grant.checked_at = monotonic()
        return True

    def _verified(self, grant, resources, rows, *, fresh=False, restoring=False):
        def require_answer(error):
            if restoring and (isinstance(error, StorageError) or error.status_code >= 500):
                raise HTTPException(503, "暂时无法核对飞书历史来源权限") from error

        with grant.lock:
            key = digest([grant.epoch, sorted(resources), sorted(rows)])
            cached = grant.history_cache
            if not fresh and cached is not None and cached[0] == key and monotonic() - cached[1] < RECHECK_SECONDS:
                return cached[2], cached[3]
            docs = {item for item in resources if item[0] not in ('bitable', 'wiki')}
            tables = {item for item in resources if item[0] == 'bitable'}
            visible_docs, visible_rows = set(), set()
            api = None
            try:
                api = self.knowledge.transport(grant.token, seconds=3) if docs or any(kind == 'wiki' for kind, _ in resources) else None
                if docs:
                    visible_docs.update(doc_metadata(api, docs))
            except (HTTPException, StorageError) as error:
                require_answer(error)
                visible_docs.clear()
            for kind, token in sorted(resources):
                if kind != 'wiki' or api is None:
                    continue
                try:
                    check_view(api, kind, token)
                except (HTTPException, StorageError) as error:
                    require_answer(error)
                    continue
                visible_docs.add((kind, token))
            try:
                api = self.knowledge.delegated_http(grant.token, seconds=3)
                if tables:
                    visible_docs.update(doc_metadata(api, tables))
                batches = {}
                for path, record, fields in rows:
                    if TABLE_PATH.fullmatch(path):
                        batches.setdefault(path, {}).setdefault(record, set()).update(fields)
                for path, requested in batches.items():
                    send = api.send if hasattr(api, 'send') else api.request
                    body = send('POST', path + '/records/batch_get', data={'record_ids': sorted(requested)})
                    forbidden = set(body.get('forbidden_record_ids') or [])
                    actual = {item.get('record_id'): item.get('fields') for item in body.get('records') or [] if isinstance(item, dict)}
                    visible_rows.update((table, record, fields) for table, record, fields in rows
                                        if table == path and record not in forbidden and isinstance(actual.get(record), dict)
                                        and all(actual[record].get(field) is not None for field in fields))
            except (HTTPException, StorageError) as error:
                require_answer(error)
                visible_rows.clear()
            grant.history_cache = (key, monotonic(), visible_docs, visible_rows)
            return visible_docs, visible_rows
