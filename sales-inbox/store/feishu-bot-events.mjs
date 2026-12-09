import { createHash, randomUUID } from 'node:crypto';

import { retiredResponseAction } from './notification-mutes.mjs';

const leaseMs = 60000;
const retiredActions = ['mute_timeout', 'resume_timeout', 'confirm_reply', 'confirm_token', 'get_alert_status'];
const activeReply = `NOT EXISTS (SELECT 1 FROM feishu_bot_events e JOIN feishu_bot_audit a
  ON a.tenant_key = e.tenant_key AND a.app_id = e.app_id AND a.event_id = e.event_id
  WHERE e.tenant_key = feishu_bot_replies.tenant_key AND e.app_id = feishu_bot_replies.app_id
    AND e.message_id = feishu_bot_replies.message_id AND a.action IN (${retiredActions.map(() => '?').join(',')}))`;

// Older bot clients still format this sentence, including in pending replies.
export const visibleBotReply = text => text.replace(/(新增客户 \d+ 位)，首响超时 \d+ 次。/g, '$1。');

export const botHash = value => createHash('sha256').update(value).digest('hex');
export const replyUuid = (tenant, app, message, kind) => botHash(JSON.stringify([tenant, app, message, kind])).slice(0, 48);

export function ensureFeishuBotEvents(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS feishu_bot_events (
    tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT NOT NULL, message_id TEXT NOT NULL,
    input_hash TEXT NOT NULL, chat_id TEXT NOT NULL, parent_id TEXT, person_id TEXT NOT NULL, open_id TEXT NOT NULL,
    in_group INTEGER NOT NULL, created_at INTEGER NOT NULL, received_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    input TEXT, state TEXT NOT NULL DEFAULT 'pending', claim_id TEXT, claim_until INTEGER, result TEXT,
    PRIMARY KEY (tenant_key, app_id, event_id), UNIQUE (tenant_key, app_id, message_id)
  );
  CREATE INDEX IF NOT EXISTS feishu_bot_events_work ON feishu_bot_events (tenant_key, app_id, received_at)
    WHERE state IN ('pending','running');
  CREATE TABLE IF NOT EXISTS feishu_bot_audit (
    id INTEGER PRIMARY KEY, tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT,
    person_id TEXT NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS feishu_bot_audit_no_update BEFORE UPDATE ON feishu_bot_audit
    BEGIN SELECT RAISE(ABORT, 'Feishu bot audit is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS feishu_bot_audit_no_delete BEFORE DELETE ON feishu_bot_audit
    BEGIN SELECT RAISE(ABORT, 'Feishu bot audit is append-only'); END;
  CREATE TABLE IF NOT EXISTS feishu_bot_confirmations (
    token_hash TEXT NOT NULL UNIQUE, tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, person_id TEXT NOT NULL,
    chat_id TEXT NOT NULL, preview_uuid TEXT NOT NULL UNIQUE, preview_reply_id TEXT,
    action TEXT NOT NULL CHECK (json_valid(action)), expected_revision INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS feishu_bot_replies (
    uuid TEXT PRIMARY KEY CHECK (length(uuid) = 48), tenant_key TEXT NOT NULL, app_id TEXT NOT NULL,
    message_id TEXT NOT NULL, in_group INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT, state TEXT NOT NULL DEFAULT 'pending',
    claim_id TEXT, claim_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, reply_id TEXT
  );
  CREATE INDEX IF NOT EXISTS feishu_bot_replies_work ON feishu_bot_replies (tenant_key, app_id, next_at)
    WHERE state IN ('pending','running');`);
}

export function createFeishuBotEvents(storage, { now = Date.now } = {}) {
  const write = (work, options) => storage.transaction(() => storage.read(work), options);
  function ingest(event) {
    return write(db => Boolean(db.prepare(`INSERT INTO feishu_bot_events
      (tenant_key, app_id, event_id, message_id, input_hash, chat_id, parent_id, person_id, open_id,
        in_group, created_at, received_at, expires_at, input) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING`).run(event.tenant, event.app, event.eventId, event.messageId, event.hash, event.chatId, event.parentId,
      event.personId, event.openId, Number(event.inGroup), event.createdAt, now(), event.createdAt + 300000, event.text).changes), { busyTimeoutMs: 500 });
  }

  function claimEvent(tenant, app) {
    const at = now();
    return write(db => {
      db.prepare(`UPDATE feishu_bot_events SET state = 'expired', input = NULL, claim_id = NULL, claim_until = NULL
        WHERE state IN ('pending','running') AND expires_at < ?`).run(at);
      const claimId = randomUUID();
      return db.prepare(`UPDATE feishu_bot_events SET state = 'running', claim_id = ?, claim_until = ?
        WHERE rowid = (SELECT rowid FROM feishu_bot_events WHERE tenant_key = ? AND app_id = ?
          AND state IN ('pending','running') AND (claim_until IS NULL OR claim_until <= ?)
          ORDER BY received_at, rowid LIMIT 1) RETURNING *`).get(claimId, at + leaseMs, tenant, app, at);
    });
  }

  function finishEvent(event, decide) {
    return write(db => {
      const current = db.prepare('SELECT 1 FROM feishu_bot_events WHERE tenant_key = ? AND app_id = ? AND event_id = ? AND claim_id = ?')
        .get(event.tenant_key, event.app_id, event.event_id, event.claim_id);
      if (!current) return;
      let result;
      try { result = decide(); }
      catch (error) {
        if (error.code !== 'RESPONSE_RETIRED') throw error;
        queueReply(event, 'result', error.message);
        result = 'retired';
      }
      db.prepare(`UPDATE feishu_bot_events SET state = 'done', result = ?, input = NULL, claim_id = NULL, claim_until = NULL
        WHERE tenant_key = ? AND app_id = ? AND event_id = ?`).run(result, event.tenant_key, event.app_id, event.event_id);
    });
  }

  function audit(tenant, app, eventId, personId, action, outcome) {
    if (retiredActions.includes(action)) retiredResponseAction();
    write(db => db.prepare('INSERT INTO feishu_bot_audit (tenant_key, app_id, event_id, person_id, action, outcome, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(tenant, app, eventId, personId, action, outcome, now()));
  }

  function queueReply(event, kind, text) {
    const uuid = replyUuid(event.tenant_key, event.app_id, event.message_id, kind);
    const at = now();
    write(db => db.prepare(`INSERT INTO feishu_bot_replies
      (uuid, tenant_key, app_id, message_id, in_group, kind, text, next_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING`).run(uuid, event.tenant_key, event.app_id, event.message_id, event.in_group, kind, visibleBotReply(text),
      at, at + (kind === 'preview' ? 300000 : 1800000)));
    return uuid;
  }

  function claimReply(tenant, app) {
    const at = now();
    return write(db => {
      db.prepare(`UPDATE feishu_bot_replies SET state = 'expired', text = NULL, claim_id = NULL, claim_until = NULL
        WHERE state IN ('pending','running') AND expires_at <= ? AND ${activeReply}`).run(at, ...retiredActions);
      return db.prepare(`UPDATE feishu_bot_replies SET state = 'running', claim_id = ?, claim_until = ?, attempts = attempts + 1
        WHERE uuid = (SELECT uuid FROM feishu_bot_replies WHERE tenant_key = ? AND app_id = ?
          AND state IN ('pending','running') AND next_at <= ? AND (claim_until IS NULL OR claim_until <= ?)
          AND ${activeReply} ORDER BY next_at, rowid LIMIT 1) RETURNING *`).get(randomUUID(), at + leaseMs, tenant, app, at, at, ...retiredActions);
    });
  }

  function finishReply(reply, state, replyId = null) {
    write(db => {
      const retry = state === 'retry' && reply.attempts < 5;
      const changed = db.prepare(`UPDATE feishu_bot_replies SET state = ?, reply_id = ?, next_at = ?,
        claim_id = NULL, claim_until = NULL, text = CASE WHEN ? THEN text ELSE NULL END WHERE uuid = ? AND claim_id = ?`)
        .run(retry ? 'pending' : state === 'retry' ? 'failed' : state, replyId, now() + (retry ? 1000 * 2 ** reply.attempts : 0),
          Number(retry), reply.uuid, reply.claim_id);
      if (changed.changes && state === 'sent' && reply.kind === 'preview') {
        db.prepare('UPDATE feishu_bot_confirmations SET preview_reply_id = ? WHERE preview_uuid = ? AND expires_at > ?')
          .run(replyId, reply.uuid, now());
      }
    });
  }
  function replyOrigin(reply) {
    return storage.read(db => db.prepare(`SELECT person_id, open_id, chat_id, created_at FROM feishu_bot_events
      WHERE tenant_key = ? AND app_id = ? AND message_id = ?`).get(reply.tenant_key, reply.app_id, reply.message_id));
  }

  const confirmPreview = retiredResponseAction;
  const consumeConfirmation = retiredResponseAction;
  function suppress(tenant, app) {
    write(db => {
      db.prepare(`UPDATE feishu_bot_events SET state = 'done', result = 'suppressed_sandbox', input = NULL, claim_id = NULL, claim_until = NULL
        WHERE tenant_key = ? AND app_id = ? AND state IN ('pending','running')`).run(tenant, app);
      db.prepare(`UPDATE feishu_bot_replies SET state = 'suppressed_sandbox', text = NULL, claim_id = NULL, claim_until = NULL
        WHERE tenant_key = ? AND app_id = ? AND state IN ('pending','running')`).run(tenant, app);
    });
  }
  function pendingReplies(tenant, app) {
    if (!tenant || !app || storage.readOnly) return 0;
    return storage.read(db => db.prepare(`SELECT count(*) count FROM feishu_bot_replies WHERE tenant_key = ? AND app_id = ?
      AND state IN ('pending','running') AND expires_at > ? AND ${activeReply}`).get(tenant, app, now(), ...retiredActions).count);
  }
  return { ingest, claimEvent, finishEvent, audit, queueReply, claimReply, finishReply, replyOrigin, confirmPreview, consumeConfirmation, pendingReplies, suppress };
}
