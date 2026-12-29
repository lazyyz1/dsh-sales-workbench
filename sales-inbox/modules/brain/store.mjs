import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { forbidden } from '../read-tools/scope.mjs';

const retention = 30 * 86400000;
const leaseMs = 45000; // Leaves time to settle a 35s timeout and persist verified cards.
const busy = () => new RequestError(409, '上一条提问还在处理中，请稍后再试', { code:'BOSS_BRAIN_BUSY' });
const conflict = () => new RequestError(409, '该请求标识已用于其他提问', { code:'IDEMPOTENCY_CONFLICT' });
const owner = 'tenant_key=? AND person_id=? AND sales_epoch=? AND auth_version=? AND expires_at>? AND channel=? AND channel_app_id=?';
function channelKey(actor) {
  if (actor.channel === 'feishu_dm' && actor.appId) return ['feishu_dm',actor.appId];
  if (actor.channel === undefined || actor.channel === 'web') return ['web',''];
  throw forbidden();
}
const identity = (actor, at) => [actor.tenantKey, actor.personId, actor.salesEpoch, actor.authVersion, at, ...channelKey(actor)];

function requireConversation(db, actor, at, id, chatId = null) {
  const row = db.prepare(`SELECT id,title,created_at AS createdAt,updated_at AS updatedAt
    FROM brain_conversations WHERE id=? AND ${owner} AND (? IS NULL OR channel_chat_id=?)`)
    .get(id, ...identity(actor, at), chatId, chatId);
  if (!row) throw new RequestError(404, '找不到此会话', { code:'NOT_FOUND' });
  return row;
}

function discardDrafts(db, conversationId, ids) {
  for (const id of ids) {
    const deleted = db.prepare(`DELETE FROM directives WHERE id=? AND conversation_id=?
      AND status='draft' AND confirmed_at IS NULL`).run(id, conversationId);
    if (!deleted.changes) continue;
    db.prepare('DELETE FROM directive_idempotency WHERE directive_id=?').run(id);
    db.prepare('DELETE FROM directive_events WHERE directive_id=?').run(id);
  }
}

function reclaim(db, at) {
  const expired = db.prepare(`UPDATE brain_requests SET status='aborted',lease_token=NULL,lease_until=NULL,updated_at=?
    WHERE status='running' AND (lease_until<=? OR lease_until IS NULL)
    RETURNING id,tenant_key,person_id,conversation_id,channel`).all(at, at);
  // Recover interrupted processes before a retry reuses the same request keys.
  for (const row of expired) {
    if (row.channel === 'feishu_dm') continue;
    const prefix = 'brain-draft:' + row.id + ':';
    const ids = db.prepare(`SELECT directive_id FROM directive_idempotency WHERE tenant_key=? AND department='sales'
      AND actor_person_id=? AND op_type='draft' AND request_key IN (?,?)`)
      .all(row.tenant_key, row.person_id, prefix + '1', prefix + '2');
    discardDrafts(db, row.conversation_id, ids.map(r => r.directive_id));
  }
}

export function createBrainStore({ storage, now, businessDate }) {
  const write = work => storage.transaction(() => storage.read(work));
  function cleanup() {
    write(db => {
      const at = now();
      reclaim(db, at);
      db.prepare(`DELETE FROM brain_conversations WHERE id IN
        (SELECT id FROM brain_conversations WHERE expires_at<=? ORDER BY expires_at LIMIT 100)`).run(at);
    });
  }
  function list(actor) {
    return storage.read(db => db.prepare(`SELECT id,title,updated_at AS updatedAt,
      (SELECT count(*) FROM brain_turns t WHERE t.conversation_id=c.id) AS turnCount
      FROM brain_conversations c WHERE ${owner} AND EXISTS
        (SELECT 1 FROM brain_turns t WHERE t.conversation_id=c.id)
      ORDER BY updated_at DESC,rowid DESC LIMIT 20`).all(...identity(actor, now())));
  }
  function findChannelConversation(actor, chatId) {
    if (actor.channel !== 'feishu_dm' || !chatId) throw forbidden();
    return storage.read(db => {
      actor.reverify({ snapshot:true });
      const at = now();
      const row = db.prepare(`SELECT id,created_at FROM brain_conversations c WHERE ${owner}
        AND channel_chat_id=? AND EXISTS (SELECT 1 FROM brain_turns t WHERE t.conversation_id=c.id)
        ORDER BY updated_at DESC,rowid DESC LIMIT 1`).get(...identity(actor,at),chatId);
      return row && businessDate(row.created_at) === businessDate(at) ? row.id : null;
    });
  }
  function detail(actor, id) {
    return storage.read(db => {
      const conversation = requireConversation(db, actor, now(), id);
      const rows = db.prepare(`SELECT id,request_id AS requestId,role,content,payload_json,created_at AS createdAt
        FROM brain_turns WHERE conversation_id=? AND tenant_key=? AND person_id=? ORDER BY id`)
        .all(id, actor.tenantKey, actor.personId);
      return { conversation, turns:rows.map(({ payload_json, ...turn }) =>
        ({ ...turn, payload:JSON.parse(payload_json) })) };
    });
  }
  function remove(actor, id) {
    write(db => {
      actor.reverify({ snapshot:true });
      requireConversation(db, actor, now(), id);
      db.prepare('DELETE FROM brain_conversations WHERE id=?').run(id);
      actor.reverify({ snapshot:true });
    });
  }

  function claim(actor, input, checkBudget) {
    const { message, conversationId, idempotencyKey } = input;
    const [channel, appId] = channelKey(actor);
    const chatId = channel === 'feishu_dm' ? input.chatId : null;
    if (channel === 'feishu_dm' && (typeof chatId !== 'string' || !chatId)) throw forbidden();
    // A restarted first turn may now have a conversation. Its original chat remains stable.
    const hash = createHash('sha256').update(JSON.stringify([chatId ?? conversationId ?? null, message])).digest('hex');
    return write(db => {
      actor.reverify({ snapshot:true });
      const at = now(), who = [actor.tenantKey, actor.personId];
      reclaim(db, at);
      const prior = db.prepare(`SELECT * FROM brain_requests WHERE tenant_key=? AND person_id=? AND request_key=?
        AND channel=? AND channel_app_id=?`).get(...who, idempotencyKey,channel,appId);
      if (prior) {
        requireConversation(db, actor, at, prior.conversation_id,chatId);
        if (prior.input_hash !== hash) throw conflict();
        if (prior.status === 'running') throw busy();
        if (businessDate(prior.created_at) !== businessDate(at)) throw forbidden();
        if (prior.status === 'succeeded') return { replay:JSON.parse(prior.response_json) };
      }
      if (conversationId && !prior) {
        const row = requireConversation(db, actor, at, conversationId,chatId);
        if (chatId && businessDate(row.createdAt) !== businessDate(at)) throw forbidden();
      }
      if (db.prepare(`SELECT 1 FROM brain_requests WHERE tenant_key=? AND person_id=? AND status='running'`)
        .get(...who)) throw busy();

      checkBudget(actor, at, prior?.id);
      const id = prior?.conversation_id ?? conversationId ?? randomUUID();
      if (!prior && !conversationId) {
        db.prepare(`INSERT INTO brain_conversations
          (id,tenant_key,person_id,sales_epoch,auth_version,title,created_at,updated_at,expires_at,channel,channel_app_id,channel_chat_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, ...who, actor.salesEpoch, actor.authVersion,
          [...message.trim()].slice(0, 48).join(''), at, at, at + retention,channel,appId,chatId);
      }
      const requestId = prior?.id ?? randomUUID(), token = randomUUID();
      db.prepare(`INSERT INTO brain_requests
        (id,tenant_key,person_id,conversation_id,request_key,input_hash,status,lease_token,lease_until,created_at,updated_at,channel,channel_app_id)
        VALUES (?,?,?,?,?,?,'running',?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status='running',
        lease_token=excluded.lease_token,lease_until=excluded.lease_until,updated_at=excluded.updated_at
        WHERE status IN ('aborted','failed')`)
        .run(requestId, ...who, id, idempotencyKey, hash, token, at + leaseMs, at, at,channel,appId);
      const history = db.prepare(`SELECT role,content,created_at FROM brain_turns
        WHERE conversation_id=? AND tenant_key=? AND person_id=? ORDER BY id DESC LIMIT 6`)
        .all(id, ...who).reverse().filter(row => businessDate(row.created_at) === businessDate(at))
        .map(({ role, content }) => ({ role, content }));
      return { requestId, conversationId:id, token, history };
    });
  }

  function release(db, lease, status, at, response = null) {
    return db.prepare(`UPDATE brain_requests SET status=?,lease_token=NULL,lease_until=NULL,response_json=?,updated_at=?
      WHERE id=? AND lease_token=? AND status='running' AND (lease_until>? OR ?='aborted')`)
      .run(status, response, at, lease.requestId, lease.token, at, status).changes;
  }
  function fail(lease, aborted, createdDraftIds = []) {
    write(db => {
      const at = now();
      discardDrafts(db, lease.conversationId, createdDraftIds);
      reclaim(db, at);
      release(db, lease, aborted ? 'aborted' : 'failed', at);
    });
  }
  function complete(actor, lease, message, result) {
    return write(db => {
      actor.reverify({ snapshot:true });
      const at = now(), { conversationId, requestId } = lease;
      requireConversation(db, actor, at, conversationId);
      const insert = db.prepare(`INSERT INTO brain_turns
        (conversation_id,tenant_key,person_id,request_id,role,content,created_at) VALUES (?,?,?,?,?,?,?)`);
      const args = [conversationId, actor.tenantKey, actor.personId, requestId];
      insert.run(...args, 'user', message, at);
      const turnId = insert.run(...args, 'assistant', result.answer, at).lastInsertRowid;
      const response = { schemaVersion:1, conversationId, turnId, requestId, ...result };
      const json = JSON.stringify(response);
      // Lost leases roll back both turns. A deleted conversation is never recreated.
      if (!release(db, lease, 'succeeded', at, json)) throw busy();
      db.prepare('UPDATE brain_turns SET payload_json=? WHERE id=?').run(json, turnId);
      db.prepare('UPDATE brain_conversations SET updated_at=?,expires_at=? WHERE id=?')
        .run(at, at + retention, conversationId);
      actor.reverify({ snapshot:true });
      return response;
    });
  }
  return { list, detail, remove, findChannelConversation, claim, complete, fail, cleanup };
}
