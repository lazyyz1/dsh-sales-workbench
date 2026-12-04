import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { ensureSchema, immediate } from '../../sales-inbox/store/schema.mjs';

export function fakeClock(instant = Date.parse('2026-11-28T02:00:00Z')) {
  let next = 0;
  const timers = new Map();
  return {
    now: () => instant,
    setTimeout(work, delay) { timers.set(++next, { at: instant + delay, work }); return next; },
    clearTimeout(id) { timers.delete(id); },
    jump(ms) { instant += ms; },
    async advance(ms = 0) {
      const end = instant + ms;
      for (;;) {
        const ready = [...timers].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!ready) break;
        const [id, { at, work }] = ready;
        instant = Math.max(instant, at);
        timers.delete(id);
        work();
        await new Promise(setImmediate);
      }
      instant = end;
    },
    pending: () => timers.size,
  };
}

export function memoryStorage(t) {
  const db = new DatabaseSync(':memory:');
  ensureSchema(db);
  t.after(() => db.close());
  const storage = {
    read: work => work(db),
    transaction: work => db.isTransaction ? work() : immediate(db, work),
    sqlite: true, readOnly: false,
    doc(namespace) {
      return {
        entries() {
          return db.prepare('SELECT key, body FROM documents WHERE namespace = ? ORDER BY rowid').all(namespace)
            .map(row => [row.key, JSON.parse(row.body)]);
        },
        get(key) { const row = db.prepare('SELECT body FROM documents WHERE namespace = ? AND key = ?').get(namespace, key); return row && JSON.parse(row.body); },
        set(key, value) {
          db.prepare(`INSERT INTO documents VALUES (?, ?, ?, 1, '') ON CONFLICT DO UPDATE SET body = excluded.body`)
            .run(namespace, key, JSON.stringify(value));
        },
        update(key, mutate) { this.set(key, mutate(this.get(key))); },
      };
    },
  };
  return storage;
}

export function fakeSockets() {
  const sockets = [];
  return { sockets, WebSocketImpl: class extends EventTarget {
    constructor(url) { super(); this.url = url; this.sent = []; this.closed = false; sockets.push(this); }
    send(frame) { this.sent.push(frame); }
    close() { this.closed = true; this.dispatchEvent(new CloseEvent('close', { code: 1000 })); }
    open() { this.dispatchEvent(new Event('open')); }
    message(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
  } };
}

export const discovered = (url = 'wss://msg-frontier.feishu.cn/ws/v2?service_id=42&ticket=fake') =>
  Response.json({ code: 0, data: { URL: url, ClientConfig: { PingInterval: 1 } } });

export function signedEventRequest(raw, { at, encryptKey, nonce = 'mock-nonce', signature, stamp = String(Math.floor(at / 1000)) }) {
  return new Request('https://local.invalid/sales/callback/feishu-event', {
    method: 'POST', body: raw,
    headers: { 'x-lark-request-timestamp': stamp, 'x-lark-request-nonce': nonce, 'x-lark-signature': signature ??
      createHash('sha256').update(stamp + nonce + encryptKey).update(raw).digest('hex') },
  });
}

export function botEvent(at, text, { eventId = 'event-1', msg = 'om_inbound', chatId = 'oc_alerts', openId = 'ou_boss',
  app = 'cli_bot', tenant = 'tenant', parentId, type = 'group', bot = 'ou_bot', token = 'verify' } = {}) {
  return { schema: '2.0', header: { app_id: app, tenant_key: tenant, event_id: eventId, event_type: 'im.message.receive_v1', token },
    event: { sender: { sender_type: 'user', tenant_key: tenant, sender_id: { open_id: openId } },
      message: { chat_type: type, chat_id: chatId, message_type: 'text', message_id: msg, create_time: String(at),
        ...(parentId && { parent_id: parentId }), content: JSON.stringify({ text: type === 'group' && bot ? '@_user_1 ' + text : text }),
        mentions: bot ? [{ key: '@_user_1', id: { open_id: bot } }] : [] } } };
}
