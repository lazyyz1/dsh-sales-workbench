import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverFeishuEndpoint, createFeishuWs } from '../sales-inbox/feishu-ws.mjs';
import { decodeFrame, encodeFrame } from '../sales-inbox/feishu-ws-frame.mjs';
import { discovered, fakeClock, fakeSockets } from './fixtures/feishu-bot-offline.mjs';

const app = { appId: 'cli_bot', appSecret: 'fake-secret' };
const base = { seqId: 2n ** 63n, logId: 42n, service: 42, logIdNew: 'new-log' };
const frame = (type, payload, method = 1) => encodeFrame({ ...base, method, headers: [{ key: 'type', value: type }],
  ...(payload && { payload: Buffer.from(JSON.stringify(payload)) }) });

function fixture(t, fetchImpl, options = {}) {
  const clock = fakeClock();
  const { sockets, WebSocketImpl } = fakeSockets();
  let allowed = true;
  const cfg = { ...app, mode: 'ws', tenant: 'tenant', botOpenId: 'ou_bot', chatIds: ['oc_alerts'] };
  const ws = createFeishuWs({ readConfig: () => cfg, allowed: () => allowed, ingest: () => {}, fetchImpl,
    WebSocketImpl, clock, now: clock.now, jitter: () => 0, ...options });
  t.after(() => ws.stop());
  return { ws, clock, sockets, cfg, allow: value => { allowed = value; ws.reconcile(); } };
}

test('discovery only accepts allowlisted secure hosts and a single valid service_id', async () => {
  const valid = await discoverFeishuEndpoint({ ...app, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://open.feishu.cn/callback/ws/endpoint');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    assert.deepEqual(JSON.parse(init.body), { AppID: app.appId, AppSecret: app.appSecret });
    return discovered();
  } });
  assert.equal(valid.service, 42);
  assert.equal(valid.interval, 1000);
  for (const url of ['ws://ws.feishu.cn/?service_id=1', 'wss://ws.feishu.cn.evil.test/?service_id=1',
    'wss://ws.feishu.cn:1234/?service_id=1', 'wss://anonymous@ws.feishu.cn/?service_id=1',
    'wss://ws.feishu.cn/?service_id=0', 'wss://ws.feishu.cn/?service_id=2147483648',
    'wss://ws.feishu.cn/?service_id=1&service_id=2', 'wss://ws.feishu.cn/?s=1']) {
    await assert.rejects(discoverFeishuEndpoint({ ...app, fetchImpl: async () => discovered(url) }),
      error => error.blocked && !error.message.includes(url));
  }
});

test('starts once, uses application ping/pong, synchronously ingests before ACK, then wakes the worker', async t => {
  const calls = [];
  const { ws, sockets, clock } = fixture(t, async () => discovered(), {
    ingest(payload, source) { calls.push(['ingest', payload, source]); },
    wake() { calls.push(['wake', sockets[0].sent.length]); },
  });
  assert.equal(ws.status().state, 'off');
  assert.equal(sockets.length, 0);
  ws.start();
  ws.start();
  await new Promise(setImmediate);
  assert.equal(sockets.length, 1);
  const socket = sockets[0];
  assert.equal(socket.binaryType, 'arraybuffer');
  socket.open();
  assert.deepEqual(decodeFrame(socket.sent[0]).headers, [{ key: 'type', value: 'ping' }]);
  assert.equal(decodeFrame(socket.sent[0]).method, 0);
  socket.message(frame('pong', {}, 0));
  await clock.advance(1000);
  socket.message(frame('event', { hello: 'world' }));
  assert.deepEqual(calls, [['ingest', { hello: 'world' }, 'ws'], ['wake', 3]]);
  const ack = decodeFrame(socket.sent.at(-1));
  assert.equal(ack.seqId, base.seqId);
  assert.equal(ack.logId, base.logId);
  assert.equal(ack.logIdNew, base.logIdNew);
  assert.equal(ack.headers.at(-1).key, 'biz_rt');
  assert.deepEqual(JSON.parse(ack.payload), { code: 200 });
  assert.equal(ws.status().lastAckAt, clock.now());
  await clock.advance(2000);
  assert.equal(ws.status().state, 'backoff');
  assert.equal(socket.closed, true);
});

test('five transient discovery failures open a five-minute circuit followed by a probe', async t => {
  let calls = 0;
  const { ws, clock, sockets } = fixture(t, async () => {
    calls++;
    if (calls === 1) return new Promise(() => {});
    if (calls <= 5) return new Response(null, { status: calls === 2 ? 429 : 503 });
    return discovered();
  });
  ws.start();
  await clock.advance(4999);
  assert.equal(ws.status().state, 'discovering');
  await clock.advance(1);
  for (const delay of [1000, 2000, 4000, 8000]) {
    assert.equal(ws.status().state, 'backoff');
    assert.equal(ws.status().nextReconnectAt - clock.now(), delay);
    await clock.advance(delay);
  }
  assert.equal(ws.status().failures, 5);
  assert.equal(ws.status().state, 'circuit_open');
  await clock.advance(299999);
  assert.equal(calls, 5);
  await clock.advance(1);
  assert.equal(calls, 6);
  sockets[0].open();
  sockets[0].message(frame('pong', null, 0));
  assert.equal(ws.status().failures, 0);
});

test('handshake times out, configuration/protocol errors block, and sandbox/stop detach immediately', async t => {
  let calls = 0;
  const { ws, clock, sockets, allow, cfg } = fixture(t, async () =>
    ++calls === 1 ? new Response(null, { status: 403 }) : discovered());
  ws.start();
  await new Promise(setImmediate);
  assert.equal(ws.status().state, 'blocked_config');
  await clock.advance(300000);
  assert.equal(calls, 1);
  cfg.appSecret = 'updated';
  ws.reconcile();
  await new Promise(setImmediate);
  await clock.advance(10000);
  assert.equal(sockets[0].closed, true);
  assert.equal(ws.status().state, 'backoff');
  await clock.advance(1000);
  sockets[1].open();
  sockets[1].message(Buffer.from([0xff]));
  assert.equal(ws.status().state, 'blocked_config');
  allow(false);
  allow(true);
  await new Promise(setImmediate);
  sockets[2].open();
  allow(false);
  assert.equal(sockets[2].closed, true);
  assert.equal(ws.status().state, 'suspended');
  assert.equal(clock.pending(), 0);
  ws.stop();
  allow(true);
  await clock.advance(300000);
  assert.equal(sockets.length, 3);
});

test('stopping aborts discovery and prevents a late discovery from opening a socket', async t => {
  let resolveFetch, signal;
  const { ws, sockets, clock } = fixture(t, (_url, init) => {
    signal = init.signal;
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  ws.start();
  ws.stop();
  assert.equal(signal.aborted, true);
  resolveFetch(discovered());
  await clock.advance(10000);
  await new Promise(setImmediate);
  assert.equal(sockets.length, 0);
  assert.equal(clock.pending(), 0);
});

test('handles WS card action frames with base64 card response ACK and turns 4xx errors into warning toasts', async t => {
  let nextMode = 'ok';
  const received = [];
  const { ws, sockets } = fixture(t, async () => discovered(), {
    onCard(payload) {
      received.push(payload);
      if (nextMode === 'denied') throw Object.assign(new Error('请使用当前负责人的飞书账号操作'), { status: 403 });
      return { toast: { type: 'success', content: '已记录首响' }, card: { type: 'raw', data: { header: { template: 'green' } } } };
    },
  });
  ws.start();
  await new Promise(setImmediate);
  const socket = sockets[0];
  socket.open();
  socket.message(frame('card', { schema: '2.0', header: { event_type: 'card.action.trigger' } }));
  assert.equal(received.length, 1);
  const okAck = JSON.parse(decodeFrame(socket.sent.at(-1)).payload.toString('utf8'));
  assert.equal(okAck.code, 200);
  assert.deepEqual(JSON.parse(Buffer.from(okAck.data, 'base64').toString('utf8')),
    { toast: { type: 'success', content: '已记录首响' }, card: { type: 'raw', data: { header: { template: 'green' } } } });
  nextMode = 'denied';
  socket.message(frame('card', { schema: '2.0', header: { event_type: 'card.action.trigger' } }));
  const warnAck = JSON.parse(decodeFrame(socket.sent.at(-1)).payload.toString('utf8'));
  assert.equal(warnAck.code, 200);
  assert.deepEqual(JSON.parse(Buffer.from(warnAck.data, 'base64').toString('utf8')),
    { toast: { type: 'warning', content: '请使用当前负责人的飞书账号操作' } });
  assert.equal(ws.status().state, 'connected');
});
