import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeishuBot } from '../sales-inbox/core/feishu-bot.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createFeishuCardCallback } from '../sales-inbox/feishu-card-callback.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { encodeFrame, decodeFrame } from '../sales-inbox/feishu-ws-frame.mjs';
import { fakeClock, fakeSockets, discovered, memoryStorage } from './fixtures/feishu-bot-offline.mjs';

const turn = () => new Promise(setImmediate);
const header = { app_id: 'cli_bot', tenant_key: 'company', event_id: 'evt_1' };
const frame = (event_type, event = {}, type = 'event') => encodeFrame({
  seqId: 1n, logId: 3n, service: 42, method: 1, headers: [{ key: 'type', value: type }],
  payload: Buffer.from(JSON.stringify({ schema: '2.0', header: { ...header, event_type }, event })),
});
async function connect(t, options) {
  const clock = fakeClock();
  const { sockets, WebSocketImpl } = fakeSockets();
  const config = { mode: 'ws', aiMode: 'off', appId: header.app_id, appSecret: 'fixture', tenant: header.tenant_key,
    chatIds: [], allowDm: false };
  const bot = createFeishuBot({ storage: memoryStorage(t), accounts: { directory: {} }, readConfig: () => config, editable: () => true,
    isSandbox: () => false, now: clock.now, clock, WebSocketImpl, fetchImpl: async () => discovered(),
    apiKey: () => '', modelFetch: assert.fail, ...options });
  t.after(() => bot.stop());
  bot.start();
  await turn();
  const [socket] = sockets;
  socket.open();
  return { config, bot, socket, ack: () => JSON.parse(decodeFrame(socket.sent.at(-1)).payload) };
}

test('关闭 AI 且无聊天目标仍连接，通讯录异步提交后才 ACK，失败不确认', async t => {
  let pending;
  const seen = [];
  const { bot, socket, ack, config } = await connect(t, { onDirectory(payload) {
    seen.push(payload.header.event_type);
    pending = Promise.withResolvers();
    return pending.promise;
  } });
  socket.message(frame('contact.user.created_v3'));
  assert.equal(socket.sent.length, 1);
  pending.reject(new Error('write failed'));
  await turn();
  assert.equal(ack().code, 500);
  assert.equal(bot.status().lastAckAt, null);
  config.aiMode = 'deepseek';
  bot.reconcile();
  socket.message(frame('contact.user.deleted_v3'));
  assert.equal(socket.sent.length, 2);
  pending.resolve(true);
  await turn();
  assert.equal(ack().code, 200);
  assert.deepEqual(seen, ['contact.user.created_v3', 'contact.user.deleted_v3']);
  socket.message(frame('contact.user.updated_v3'));
  await bot.stop();
  pending.resolve(true);
  await turn();
  assert.equal(socket.sent.length, 3);
});

test('event 和 card 共用红线卡片校验和事务回执，异步失败可重投，跨租户拒绝', async t => {
  const storage = memoryStorage(t);
  let count = 0, fail = true;
  const handle = createFeishuCardCallback({ readConfig: () => ({}), appId: () => header.app_id,
    companyIdentity: () => ({ tenantKey: header.tenant_key }), processEvent: createFeishuCardEvents(storage),
    onRedlineResolve() { count++; } });
  const { socket, ack } = await connect(t, { onCard: async data => {
    if (fail) throw new Error('unavailable');
    return handle.handleWs(data);
  } });
  const event = { operator: { tenant_key: header.tenant_key, open_id: 'ou_operator' },
    context: { open_message_id: 'om_red' }, action: { value: { action: 'redline-resolve', alertId: 'A1',
      decision: 'confirm', expectedVersion: 1, expectedEvidenceVersion: 1 } } };
  const send = async type => {
    socket.message(frame('card.action.trigger', event, type));
    await turn();
    if (ack().data) return JSON.parse(Buffer.from(ack().data, 'base64')).toast.type;
  };
  await send('event');
  assert.equal(ack().code, 500);
  fail = false;
  assert.equal(await send('event'), 'success');
  assert.equal(await send('card'), 'success');
  assert.equal(await send('card.action.trigger'), 'success');
  event.operator.tenant_key = 'other';
  assert.equal(await send('event'), 'warning');
  assert.equal(count, 1);
});

test('入职通知先持久排队，通讯录核验成功后建无岗位员工，离职先到则取消待办', async t => {
  const f = fixture(t);
  let verified = false;
  const directory = createOffboarding({ storage: f.storage, accounts: f.accounts, settings: { get() {} },
    tenant: () => 'tenant', appId: () => 'app', now: f.now, initialReconcileAt: '23:59', logger: {},
    platforms: { employee: async user_id => {
      if (!verified) throw Error('offline');
      return { open_id: 'ou_' + user_id, user_id, name: '入职测试', status: { is_resigned: false, is_activated: true } };
    } } });
  const send = (id, type = 'created') => directory.feishuEvent({ schema: '2.0',
    header: { event_id: type + id, tenant_key: 'tenant', app_id: 'app', event_type: 'contact.user.' + type + '_v3' },
    event: { object: { user_id: id, open_id: 'ou_' + id } } });
  const jobs = f.storage.doc('office-pending-joins');
  send('new');
  send('new');
  send('revoked');
  send('revoked', 'deleted');
  await directory.tick();
  assert.equal(jobs.entries().length, 1);
  verified = true;
  await directory.tick();
  assert.equal(jobs.entries().length, 0);
  const find = id => f.directory.resolvePerson({ feishuTenant: 'tenant', feishuUserId: id });
  assert.equal(find('revoked'), undefined);
  assert.deepEqual(f.accounts.rolesFor(find('new')), []);
  assert.deepEqual(f.accounts.boardRolesFor(find('new')), []);
});
