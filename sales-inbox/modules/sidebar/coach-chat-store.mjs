import { randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { invalid, missing } from '../mobile-api/shared.mjs';
import { changed, fingerprint, owner, retention } from './coach-chat-scope.mjs';

const leaseMs = 90_000;
const busy = () => new RequestError(409, '本轮军师正在回答，请稍后重试', { code:'COACH_REQUEST_IN_PROGRESS' });
const mismatch = () => new RequestError(409, '请为当前客户或通用问答新建会话', { code:'COACH_CONVERSATION_MISMATCH' });

export function pruneChat(storage, now) {
  storage.transaction(() => storage.read(db => {
    db.prepare('DELETE FROM coach_chat_turns WHERE at <= ?').run(now - retention);
    db.prepare('DELETE FROM coach_chat_turns WHERE body IS NULL AND at <= ?').run(now - leaseMs);
  }));
}

function unpack(row) {
  const item = JSON.parse(row.body);
  return { ...item, batchVersions:new Map(item.batchVersions), at:new Date(row.at).toISOString() };
}

// 只把最近一段有效上下文送给模型。历史详情按保留期完整返回。
export function previousTurns(rows) {
  const history = [];
  let chars = 0;
  for (const { user, answer, products } of rows) {
    const turn = { question:user.text, answer:answer.text.slice(0, 3000),
      drafts:answer.drafts.map(item => item.text), products };
    chars += JSON.stringify(turn).length;
    if (chars > 24000) break;
    history.unshift(turn);
  }
  return history;
}

export const chatModeFor = (mode, customerId) => mode || (customerId ? 'reply' : 'knowledge');

export function beginChat(storage, now, identity, input) {
  const scope = owner(identity);
  const key = fingerprint([scope, input.requestId]);
  const hash = fingerprint(input);
  const customerId = input.customerId ?? null;
  const chatMode = chatModeFor(input.mode, customerId);
  const lease = randomUUID();
  const write = fn => storage.transaction(() => storage.read(fn));
  return write(db => {
    const at = now();
    pruneChat(storage, at);
    const request = db.prepare(`SELECT input_hash,conversation_id,lease FROM coach_chat_turns
      WHERE request_key=?`).get(key);
    if (request && request.input_hash !== hash) {
      throw new RequestError(409, '请求编号已经用于其他内容', { code:'IDEMPOTENCY_KEY_REUSED' });
    }
    if (request?.lease) throw busy();
    const conversationId = request?.conversation_id ?? input.conversationId ?? randomUUID();
    // 先核对归属，禁止无客户请求加载另一模式的任何正文。
    const head = db.prepare(`SELECT customer_id,lease,json_extract(body, '$.mode') AS mode FROM coach_chat_turns WHERE scope=? AND conversation_id=?
      ORDER BY id DESC LIMIT 1`).get(scope, conversationId);
    if (input.conversationId && (!head || head.customer_id !== customerId)) throw mismatch();
    // A leased row has no body yet. Never infer its mode from a null customer.
    if (head?.lease) throw busy();
    if (input.conversationId && chatModeFor(head.mode, head.customer_id) !== chatMode) throw mismatch();
    if (request) {
      const saved = unpack(db.prepare('SELECT body,at FROM coach_chat_turns WHERE request_key=?').get(key));
      return { conversationId, saved, release() {} };
    }
    const previousRows = head ? db.prepare(`SELECT body,at FROM coach_chat_turns WHERE scope=? AND conversation_id=?
      ORDER BY id DESC LIMIT 64`).all(scope, conversationId).map(unpack) : [];
    db.prepare(`INSERT INTO coach_chat_turns
      (scope,person_id,binding_id,customer_id,conversation_id,request_key,input_hash,lease,at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(scope, identity.person.id, identity.session.bindingId ?? null,
        customerId, conversationId, key, hash, lease, at);
    let completed = false;
    return {
      conversationId, previousRows,
      finish(record, check) {
        const body = JSON.stringify({ ...record, batchVersions:[...record.batchVersions] });
        write(db => {
          check();
          if (!db.prepare(`UPDATE coach_chat_turns SET body=?,at=?,lease=NULL WHERE lease=? AND request_key=?`)
            .run(body, now(), lease, key).changes) throw changed();
        });
        completed = true;
      },
      release() {
        if (!completed) write(db => db.prepare('DELETE FROM coach_chat_turns WHERE request_key=? AND lease=?').run(key, lease));
      },
    };
  });
}

function titleOf(text) {
  return [...text.replace(/\s+/g, ' ').trim()].slice(0, 36).join('') || '沟通材料分析';
}

export function listChats(db, now, identity, { customerId, cursor, limit }, visible) {
  if (limit && !/^(?:[1-9]|[1-4]\d|50)$/.test(limit)) throw invalid();
  const count = Number(limit || 20);
  if (cursor && !/^\d{1,16}-\d{1,16}$/.test(cursor)) throw invalid();
  const [time, id] = cursor ? cursor.split('-').map(Number) : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  if (![time,id].every(Number.isSafeInteger)) throw invalid();
  const items = [];
  let last = null;
  const rows = db.prepare(`WITH groups AS (
    SELECT conversation_id, customer_id, min(id) first, max(id) last FROM coach_chat_turns
    WHERE scope=? AND at>? AND body IS NOT NULL AND (? IS NULL OR customer_id=?)
    GROUP BY conversation_id
  ) SELECT g.conversation_id,g.customer_id,g.last,t.at,json_extract(t.body,'$.mode') AS mode,json_extract(f.body,'$.user.text') question
    FROM groups g JOIN coach_chat_turns f ON f.id=g.first JOIN coach_chat_turns t ON t.id=g.last
    WHERE (t.at,t.id)<(?,?) ORDER BY t.at DESC,t.id DESC`);
  for (const row of rows.iterate(owner(identity), now-retention, customerId || null, customerId || null, time, id)) {
    const lead = row.customer_id ? visible(row.customer_id) : null;
    if (row.customer_id && !lead) continue;
    if (items.length === count) return { items, nextCursor:last };
    items.push({ conversationId:row.conversation_id, mode:chatModeFor(row.mode, row.customer_id), title:titleOf(row.question), customerId:row.customer_id,
      customerName:lead?.name ?? null, updatedAt:new Date(row.at).toISOString() });
    last = row.at + '-' + row.last;
  }
  return { items, nextCursor:null };
}

export function readChat(db, now, identity, conversationId, visible) {
  const scope = owner(identity);
  const head = db.prepare(`SELECT customer_id,json_extract(body, '$.mode') AS mode FROM coach_chat_turns WHERE scope=? AND conversation_id=?
    AND body IS NOT NULL AND at>? LIMIT 1`).get(scope,conversationId,now-retention);
  if (!head) throw missing();
  const customerId = head.customer_id;
  const lead = customerId ? visible(customerId) : null;
  if (customerId && !lead) throw missing();
  const rows = db.prepare(`SELECT at,body FROM coach_chat_turns WHERE scope=? AND conversation_id=?
    AND body IS NOT NULL AND at>? ORDER BY id`).all(scope,conversationId,now-retention).map(unpack);
  return { conversationId, mode:chatModeFor(head.mode, customerId), title:titleOf(rows[0].user.text), customerId, customerName:lead?.name ?? null, rows, lead };
}
