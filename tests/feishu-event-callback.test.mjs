import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import test from 'node:test';
import { createFeishuEventCallback, feishuEventBodyLimit } from '../sales-inbox/feishu-event-callback.mjs';
import { createFeishuWs } from '../sales-inbox/feishu-ws.mjs';
import { encodeFrame, decodeFrame } from '../sales-inbox/feishu-ws-frame.mjs';
import { botHash, createFeishuBotEvents } from '../sales-inbox/store/feishu-bot-events.mjs';
import { botEvent, discovered, fakeClock, fakeSockets, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

const encryptKey = 'mock-callback-key';
const at = Date.parse('2026-11-28T02:00:00Z');
const cfg = { mode: 'callback', tenant: 'tenant', appId: 'cli_bot', encryptKey, verificationToken: 'verify' };
const signed = (value, options) => signedEventRequest(typeof value === 'string' ? Buffer.from(value) : Buffer.from(JSON.stringify(value)),
  { at, encryptKey, ...options });
const setup = (options = {}) => createFeishuEventCallback({ readConfig: () => cfg, now: () => at, allowed: () => true, ingest() {}, ...options });

function encrypted(value) {
  const iv = Buffer.alloc(16, 51);
  const key = createHash('sha256').update(encryptKey).digest();
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  return { encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final()]).toString('base64') };
}

test('signature authenticates exact raw bytes and rejects tampering, stale/future timestamps, missing nonce and limits', async () => {
  const accepted = [];
  const handle = setup({ ingest: value => accepted.push(value) });
  const event = botEvent(at, '测试中 暂时不用发提醒');
  const raw = ' \n' + JSON.stringify(event, null, 1) + '\n';
  assert.deepEqual(await (await handle(signed(raw))).json(), { code: 200 });
  assert.deepEqual(accepted, [event]);
  const original = signed(raw);
  const tampered = signed(raw.replace('测试', '篡改'), { signature: original.headers.get('x-lark-signature') });
  const reject = (request, status) => assert.rejects(handle(request), { status });
  await reject(tampered, 403);
  await reject(signed(raw, { at: at - 301000 }), 403);
  await reject(signed(raw, { at: at + 301000 }), 403);
  await reject(signed(raw, { nonce: '' }), 403);
  await reject(signed(' '.repeat(feishuEventBodyLimit + 1)), 413);
  assert.equal(accepted.length, 1);
});

test('decrypts AES-256-CBC, verifies URL challenge/token and prevents cross-tenant or cross-app events', async () => {
  const accepted = [];
  const handle = setup({ ingest: event => accepted.push(event) });
  const event = botEvent(at, '/状态');
  await handle(signed(encrypted(event)));
  assert.deepEqual(accepted, [event]);
  const challenge = { type: 'url_verification', token: 'verify', challenge: 'mock-challenge' };
  assert.deepEqual(await (await handle(signed(encrypted(challenge)))).json(), { challenge: 'mock-challenge' });
  await assert.rejects(handle(signed({ ...challenge, token: 'wrong' })), { status: 403 });
  await assert.rejects(handle(signed(botEvent(at, '/状态', { tenant: 'other' }))), { status: 403 });
  await assert.rejects(handle(signed(botEvent(at, '/状态', { app: 'cli_other' }))), { status: 403 });
  await assert.rejects(handle(signed(botEvent(at, '/状态', { token: 'wrong' }))), { status: 403 });
  await assert.rejects(handle(signed({ encrypt: Buffer.alloc(32, 3).toString('base64') })), { status: 400 });
  await assert.rejects(setup({ readConfig: () => ({ ...cfg, mode: 'ws' }) })(signed(event)), { status: 404 });
});

test('WS and HTTPS callback share SQLite event and message deduplication across a mode change', async t => {
  const clock = fakeClock(at);
  const store = memoryStorage(t);
  const events = createFeishuBotEvents(store, { now: clock.now });
  const current = { ...cfg, mode: 'ws', appSecret: 'fake', allowDm: true };
  const ingest = body => {
    const msg = body.event.message;
    return events.ingest({ tenant: body.header.tenant_key, app: body.header.app_id, eventId: body.header.event_id, messageId: msg.message_id,
      chatId: msg.chat_id, personId: 'person', openId: 'ou_boss', parentId: null, createdAt: at, text: msg.content, inGroup: true, hash: botHash(msg.content) });
  };
  const { sockets, WebSocketImpl } = fakeSockets();
  const ws = createFeishuWs({ readConfig: () => current, allowed: () => true, ingest, WebSocketImpl, fetchImpl: async () => discovered(),
    clock, now: clock.now });
  t.after(() => ws.stop());
  const payload = botEvent(at, '/状态');
  ws.start();
  await new Promise(setImmediate);
  sockets[0].open();
  sockets[0].message(encodeFrame({ seqId: 1n, logId: 1n, service: 42, method: 1, headers: [{ key: 'type', value: 'event' }],
    payload: Buffer.from(JSON.stringify(payload)) }));
  assert.equal(JSON.parse(decodeFrame(sockets[0].sent.at(-1)).payload).code, 200);
  current.mode = 'callback';
  ws.reconcile();
  assert.equal(sockets[0].closed, true);
  const handle = setup({ readConfig: () => current, ingest });
  assert.equal((await handle(signed(payload))).status, 200);
  assert.equal((await handle(signed(botEvent(at, '/恢复', { eventId: 'duplicate-message' })))).status, 200);
  assert.equal(store.read(db => db.prepare('SELECT count(*) count FROM feishu_bot_events').get().count), 1);
});
