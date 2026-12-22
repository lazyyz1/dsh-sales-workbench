import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARD_CONSTRAINTS, validateIntakeEvent } from '../sales-inbox/modules/shared/contracts.mjs';
import { createLegacyPublisherGuard } from '../sales-inbox/core/index.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';
import { createNewFriendNotices } from '../sales-inbox/wecom-new-friend-notices.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { immediate, openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeEventConsumer } from '../sales-inbox/modules/intake-master/consumer.mjs';
import { createIntakeMasterService } from '../sales-inbox/modules/intake-master/service.mjs';
import { createIntakeMasterHttpServer, createStandaloneIntakeService } from '../sales-inbox/modules/intake-master/server.mjs';
import { matchingClues } from '../sales-inbox/wecom-contact-api.mjs';
import { buildNoticeCard } from '../sales-inbox/modules/intake-master/publisher.mjs';
import { prepareWeComImport, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const start = Date.parse('2026-11-01T00:00:00Z');
const key = Buffer.alloc(32, 7);
const corp = { corp_id: 'wxFirst', callback_token_enc: 'testToken', aes_key_enc: key.toString('base64').slice(0, -1),
  feishu_app_id: 'app', feishu_app_secret_enc: 'secret', feishu_base: 'base', feishu_table: 'tbl',
  feishu_chat_id: 'oc_default', cutoff_at: new Date(start).toISOString() };

function signed(message, at, { recipient = corp.corp_id, token = corp.callback_token_enc, get = false } = {}) {
  const xml = Buffer.from(message);
  const prefix = Buffer.alloc(20);
  prefix.writeUInt32BE(xml.length, 16);
  const plain = Buffer.concat([prefix, xml, Buffer.from(recipient)]);
  const padding = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.update(Buffer.alloc(padding, padding)), cipher.final()]).toString('base64');
  const timestamp = String(Math.floor(at / 1000));
  const nonce = '123';
  const signature = createHash('sha1').update([token, timestamp, nonce, encrypted].sort().join('')).digest('hex');
  const query = new URLSearchParams({ timestamp, nonce, msg_signature: signature });
  if (get) query.set('echostr', encrypted);
  return { query, options: get ? {} : { method: 'POST', body: '<xml><Encrypt>' + encrypted + '</Encrypt></xml>' } };
}

function callback(type, at, options = {}) {
  const { user = 'seller', external = 'contact', to = options.recipient || corp.corp_id, extra = '' } = options;
  const event = type === 'delete_user' ? 'change_contact' : 'change_external_contact';
  return signed(`<xml><ToUserName>${to}</ToUserName><Event>${event}</Event><ChangeType>${type}</ChangeType>
    <CreateTime>${Math.floor(at / 1000)}</CreateTime><UserID>${user}</UserID><ExternalUserID>${external}</ExternalUserID>${extra}</xml>`, at, options);
}

function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-master-test-'));
  const dbFile = join(dir, 'intake-master.sqlite');
  let at = start;
  const now = () => at;
  const calls = [], notices = [], records = [], columns = ['客户'];
  const controls = { unique: true, unknownCreate: false, unknownNotice: false };
  const ok = data => Response.json({ code: 0, data });
  async function fetchImpl(input, init) {
    const url = new URL(input);
    const path = url.pathname;
    const body = init.body && JSON.parse(init.body);
    calls.push({ path, method: init.method, body, query: url.searchParams });
    await controls.beforeResponse?.(path, init);
    if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'token', expire: 7200 });
    if (path.endsWith('/fields') && init.method === 'GET') {
      return ok({ has_more: false, items: columns.map(field_name => ({ field_name })) });
    }
    if (path.endsWith('/fields') && init.method === 'POST') {
      assert.ok(!columns.includes(body.field_name));
      columns.push(body.field_name);
      return ok({ field: body });
    }
    if (path.endsWith('/records/search')) {
      if (controls.searchResponse) return ok(controls.searchResponse(body, url.searchParams));
      if (!body?.filter && url.searchParams.get('page_size') === '1') {
        return ok({ has_more: false, total: records.length, items: records.slice(0, 1) });
      }
      const cond = body.filter.conditions[0];
      assert.equal(cond.field_name, '客户编号');
      assert.equal(cond.operator, 'is');
      const matched = records.filter(r => r.fields.客户编号 === cond.value[0]);
      return ok({ has_more: false, items: matched });
    }
    if (path.endsWith('/records') && init.method === 'POST') {
      assert.match(url.searchParams.get('client_token'), /^[\da-f-]{36}$/);
      const record = { fields: body.fields, record_id: 'rec' + (records.length + 1) };
      records.push(record);
      if (controls.unknownCreate) throw new Error('lost response');
      return ok({ record });
    }
    if (path.includes('/records/') && init.method === 'PUT') {
      const record = records.find(r => path.endsWith('/' + r.record_id));
      Object.assign(record.fields, body.fields);
      await controls.afterUpdate?.(body.fields);
      if (controls.loseUpdateReceipt?.(body.fields)) throw new Error('lost update receipt');
      return ok({ record });
    }
    if (path.endsWith('/im/v1/messages')) {
      const parsed = JSON.parse(body.content);
      notices.push({
        ...body,
        ...(body.msg_type === 'interactive' && { card: parsed }),
        text: body.msg_type === 'interactive' ? body.content : parsed.text,
      });
      if (controls.unknownNotice) throw new Error('lost message receipt');
      return ok({ message_id: 'om_' + notices.length });
    }
    throw new Error('Unexpected offline API ' + path);
  }
  const wecomCalls = [];
  const api = {
    async get(path, query) {
      wecomCalls.push({ path, query });
      if (path === '/user/get') return { name: '小陈', main_department: 10 };
      if (path === '/department/get') return { department: { name: '销售一部' } };
      throw new Error('Unexpected WeCom API ' + path);
    },
    async detail(externalId) { return { name: '林女士', follows: [{ userid: ({ bossCustomer: 'boss', deptContact: 'sellerB' })[externalId] ?? 'seller', createtime: at / 1000, add_way: 1, state: 'detail-state' }] }; },
  };
  const make = () => (options.serviceFactory ?? createIntakeMasterService)({ dbFile, fetchImpl, now, requestIntervalMs: 0, logger: {}, decryptSecret: v => v,
    createWeComApi: () => api, isUniquePublisher: () => controls.unique, ...options });
  let service = make();
  service.store.upsertCorp(corp);
  const db = openIntakeDatabase(dbFile);
  t.after(async () => {
    await service.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const f = { dir, make, enrich: () => service.enrichPending(corp.corp_id), get s() { return service; }, db, now, advance: ms => { at += ms; }, api, calls, controls, wecomCalls,
    records, notices, columns, async restart() { await service.close(); service = make(); },
    async send(type, fields) {
      const { query, options } = callback(type, at, fields);
      const ack = await service.handleWeComCallback(new Request('http://localhost/?' + query, options));
      assert.equal(await ack.text(), 'success');
    },
    record(eventKey, type = 'added', extra = {}) {
      return service.store.recordRelationEvent({ eventKey, corpId: corp.corp_id, externalId: 'contact', followUserId: 'seller',
        type, occurredAt: at, ...extra });
    },
    rows: () => db.prepare('SELECT * FROM publish_receipts ORDER BY rowid').all(),
    drain: () => service.publisher.drain(),
  };
  return f;
}

test('independent schema, atomic sync writes, append-only stream and replay', t => {
  const f = fixture(t);
  assert.equal(f.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(f.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(f.db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n, 10);
  assert.throws(() => immediate(f.db, async () => {}), /synchronous/);
  assert.throws(() => immediate(f.db, () => {
    f.db.exec("INSERT INTO master_meta VALUES ('rollback','1')");
    return Promise.resolve();
  }), /Promise/);
  assert.equal(f.db.prepare("SELECT * FROM master_meta WHERE key='rollback'").get(), undefined);
  assert.throws(() => f.record('bad-id', 'added', { followUserId: 'a:b' }));
  assert.throws(() => f.record(' ', 'added'), /Invalid intake event/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM intake_ledger').get().n, 0);
  const first = f.record('e1');
  assert.deepEqual(f.record('e1'), { duplicated: true, event: first.event });
  assert.equal(f.rows().length, 2);
  assert.throws(() => f.db.exec("UPDATE intake_events SET type='re_added'"), /append-only/);
  assert.throws(() => f.db.exec('DELETE FROM intake_events'), /append-only/);
});

test('unbound WeCom account creates standard columns and routes new friend with state and record link', async t => {
  const f = fixture(t);
  f.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: {
    followUserId: { seller: 'oc_seller' }, deptName: { 销售一部: 'oc_dept' },
  } });
  await f.send('add_external_contact', { extra: '<State>channel42</State>' });
  await f.enrich();
  await f.drain();
  assert.deepEqual(new Set(f.columns), new Set(['客户编号', '客户', '负责销售', '从哪来', '渠道来源', '加好友时间', '好友状态', '流失时间']));
  assert.equal(f.records[0].fields.渠道来源, 'channel42');
  assert.equal(f.notices[0].receive_id, 'oc_seller');
  const notice = f.notices[0].text;
  for (const text of ['新客', '08:00:00', '小陈', '销售一部', '林女士', '扫描二维码', 'channel42', 'table=tbl&record=rec1']) {
    assert.ok(notice.includes(text), notice);
  }
  assert.equal(f.notices[0].uuid, f.rows()[1].idempotency_uuid);
  f.s.store.addIgnoredMember(corp.corp_id, 'boss', '老板');
  await f.send('add_external_contact', { user: 'boss', external: 'bossCustomer' });
  await f.enrich();
  assert.equal(f.s.store.getRelation(corp.corp_id, 'bossCustomer', 'boss').friend_status, 'active');
  await f.drain();
  assert.equal(f.rows().length, 3);
  assert.ok(f.rows().every(row => row.external_userid !== 'bossCustomer'));
  f.advance(1000);
  await f.send('add_external_contact', { external: 'otherContact' });
  await f.enrich();
  assert.equal(f.wecomCalls.filter(r => r.path === '/user/get' && r.query.userid === 'seller').length, 1);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'otherContact', 'seller').state_code, 'detail-state');
  f.advance(30 * 60_000);
  await f.send('add_external_contact', { external: 'anotherContact' });
  await f.enrich();
  assert.equal(f.wecomCalls.filter(r => r.path === '/user/get' && r.query.userid === 'seller').length, 2);
  await f.send('add_external_contact', { external: 'deptContact', user: 'sellerB' });
  await f.enrich();
  assert.equal(f.rows().find(row => row.external_userid === 'deptContact' && row.kind === 'group_notice').target_key, 'oc_dept');
});

test('baseline uses entered time, and detail or directory failures preserve signed add', async t => {
  const f = fixture(t);
  f.record('historical', 'added', { enteredAt: start - 1000 });
  assert.deepEqual(f.rows().map(r => r.kind), ['bitable_create']);
  f.api.get = f.api.detail = async () => { throw new Error('not visible'); };
  await f.send('add_external_contact', { external: 'fallback' });
  const row = f.s.store.getRelation(corp.corp_id, 'fallback', 'seller');
  assert.equal(row.follow_name_snapshot, 'seller');
  assert.equal(row.friend_status, 'active');
});

test('add, signed customer deletion and re-add update one row and advance the relationship epoch', async t => {
  const f = fixture(t);
  await f.send('add_external_contact');
  await f.drain();
  assert.equal(f.notices.length, 0);
  await f.enrich();
  await f.drain();
  f.advance(17_000);
  await f.send('del_follow_user');
  await f.drain();
  assert.equal(f.records[0].fields.好友状态, '客户单删');
  assert.equal(f.records[0].fields.流失时间, start + 17_000);
  f.advance(1000);
  await f.send('add_external_contact');
  await f.enrich();
  await f.drain();
  const { events } = f.s.store.listEventsSince();
  assert.deepEqual(events.map(e => [e.seq, e.type, e.relationEpoch]), [[1, 'added', 1], [3, 'deleted_by_customer', 1], [4, 're_added', 2]]);
  assert.ok(events.every(validateIntakeEvent));
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].fields.好友状态, '正常');
  assert.equal(f.records[0].fields.流失时间, null);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').deleted_by, null);
  assert.match(f.notices[1].text, /老客重加/);
  assert.notEqual(f.notices[0].uuid, f.notices[1].uuid);
});

test('a second active follower keeps the customer card open, transfer and staff deletion stay distinct', async t => {
  const f = fixture(t);
  f.record('a');
  f.advance(1000);
  const second = f.record('b', 'added', { followUserId: 'B' });
  assert.equal(second.otherActiveFollowers, 1);
  assert.equal(JSON.parse(f.rows().at(-1).payload_json).otherActiveFollowers, 1);
  await f.drain();
  f.records[0].fields.负责销售 = '人工指定';
  const deletion = f.record('del', 'deleted_by_customer');
  assert.equal(deletion.otherActiveFollowers, 1);
  const change = f.s.store.listEventsAfter().events.at(-1);
  assert.deepEqual([change.type, change.previousOwnerUserid, change.ownerUserid, change.stateChanged],
    ['owner_changed', 'seller', 'B', true]);
  assert.equal(JSON.parse(f.rows().at(-1).payload_json).ownerUserid, 'B');
  await f.drain();
  assert.equal(f.records[0].fields.负责销售, '人工指定');
  assert.equal(f.records[0].fields.好友状态, '正常');
  f.advance(3000);
  await f.send('del_external_contact', { user: 'B', extra: '<Source><![CDATA[DELETE_BY_TRANSFER]]></Source>' });
  await f.drain();
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'B').deleted_by, 'transfer');
  assert.equal(f.records[0].fields.好友状态, '已转接');
  assert.equal(f.s.store.listEventsSince().events.at(-1).type, 'transfer_deleted');
  await f.send('transfer_fail', { user: 'B' });
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'B').friend_status, 'transferred');
  await f.send('del_external_contact', { external: 'other' });
  assert.equal(f.s.store.getRelation(corp.corp_id, 'other', 'seller').deleted_by, 'staff');
});

test('unknown create reconciles against remote after restart, link waits 10 seconds and survives restart', async t => {
  const f = fixture(t);
  f.record('a');
  f.controls.unknownCreate = true;
  await f.drain();
  const [create, notice] = f.rows();
  assert.equal(create.status, 'pending');
  assert.equal(create.next_attempt_at, start + 15_000);
  assert.equal(notice.next_attempt_at, start + 10_000);
  assert.equal(f.notices.length, 0);
  const epoch = f.s.health().instanceEpoch;
  await f.restart();
  f.advance(15_000);
  await f.drain(); // notice is due first, row receipt is still absent
  assert.equal(f.rows()[0].feishu_record_id, 'rec1');
  await f.restart();
  assert.equal(f.s.store.getCustomerRecordId(corp.corp_id, create.customer_id, create.target_key), 'rec1');
  assert.equal(f.s.health().instanceEpoch, epoch);
  f.advance(10_000);
  await f.drain();
  assert.equal(f.notices[0].uuid, notice.idempotency_uuid);
  assert.equal(f.calls.filter(c => c.path.endsWith('/records/search') && c.body?.filter).length, 2);
  assert.equal(f.calls.filter(c => c.path.endsWith('/records/search') && !c.body?.filter).length, 1);
  assert.equal(f.records.length, 1);
  assert.ok(f.rows().every(row => row.status === 'sent'));
});

test('unknown group receipt retries with the same UUID and stops at the 55 minute deadline even after a crash', async t => {
  const f = fixture(t);
  f.record('a');
  f.controls.unknownNotice = true;
  await f.drain();
  f.advance(15_000);
  await f.drain();
  assert.equal(f.notices.length, 2);
  assert.equal(f.notices[0].uuid, f.notices[1].uuid);
  f.advance(30_000);
  assert.equal(f.s.store.claimDuePublishes(1)[0].status, 'sending');
  await f.restart();
  f.advance(HARD_CONSTRAINTS.feishuIdempotencyWindowMs - 45_000);
  await f.drain();
  assert.equal(f.rows()[1].status, 'needs-review');
  assert.equal(f.s.health().needsReview, 1);
  assert.equal(f.notices.length, 2);
});

test('an unresolved notice does not block another target and direct retries respect the deadline', async t => {
  const f = fixture(t);
  f.s.store.upsertCorp({ ...corp, corp_id: 'wxNoTable', feishu_table: null });
  f.record('waiting', 'added', { corpId: 'wxNoTable' });
  f.record('ready');
  await f.drain();
  const waiting = f.rows()[0];
  assert.equal(waiting.next_attempt_at, start + 10_000);
  assert.equal(f.notices.length, 1);
  f.advance(10_000);
  const claim = f.s.store.claimNextReceipt(f.now());
  assert.equal(claim.op_key, waiting.op_key);
  f.advance(HARD_CONSTRAINTS.feishuIdempotencyWindowMs);
  await f.drain();
  assert.equal(f.rows()[0].status, 'pending');
  assert.equal(f.rows()[0].first_attempt_at, null);
  assert.equal(f.rows()[0].attempts, 0);
});

test('status updates wait for the create receipt and old retries cannot close a reopened card', async t => {
  const f = fixture(t);
  f.record('lost', 'deleted_by_customer');
  await f.drain();
  assert.deepEqual([f.rows()[0].status, f.rows()[0].first_attempt_at, f.calls.length], ['pending', null, 0]);
  f.record('first-return');
  await f.drain();
  f.advance(10_000);
  await f.drain();
  assert.equal(f.rows()[0].feishu_record_id, 'rec1');
  f.record('staff', 'deleted_by_staff');
  const [delayed] = f.s.store.claimDuePublishes(1);
  f.s.store.markRetry(delayed.op_key, delayed.leaseGeneration, '暂时无法更新');
  f.advance(1000);
  f.record('returned');
  await f.drain();
  f.advance(15_000);
  await f.drain();
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].fields.好友状态, '正常');
  assert.equal(f.records[0].fields.流失时间, null);
});

test('publisher authority is checked before the first call and again between individual API requests', async t => {
  const f = fixture(t);
  f.record('a');
  f.controls.unique = false;
  await f.drain();
  assert.equal(f.calls.length, 0);
  assert.equal(f.rows()[0].status, 'pending');
  let allowed = true;
  const checked = [];
  const g = fixture(t, { isUniquePublisher: (corpId, target, kind) => {
    checked.push([corpId, target, kind]);
    return allowed;
  }, fetchImpl: async input => {
    assert.ok(allowed);
    allowed = false;
    assert.match(String(input), /tenant_access_token/);
    return Response.json({ code: 0, tenant_access_token: 'token', expire: 7200 });
  } });
  g.record('b');
  await g.drain();
  assert.ok(checked.length >= 3);
  assert.ok(checked.every(([c, target, kind]) => c === corp.corp_id && target === g.rows()[0].target_key && kind === 'bitable_create'));
  assert.equal(g.rows()[0].status, 'pending');
});

test('directory callback ACK persists exactly one host event, retries across restart', async t => {
  const delivered = [];
  const f = fixture(t, { forwardDirectoryEvent: async e => {
    delivered.push(e);
    if (delivered.length === 1) throw new Error('host offline');
    return { ok: true, eventId: e.eventId };
  } });
  await f.send('delete_user');
  await f.send('delete_user');
  assert.equal(f.s.health().pendingDirectory, 1);
  assert.equal(delivered.length, 1);
  await f.s.drainDirectoryQueue();
  await f.restart();
  f.advance(14_999);
  await f.s.drainDirectoryQueue();
  assert.equal(delivered.length, 1);
  f.advance(1);
  await Promise.all([f.s.drainDirectoryQueue(), f.s.drainDirectoryQueue()]);
  assert.equal(delivered.length, 2);
  assert.deepEqual(delivered[0], delivered[1]);
  assert.equal(delivered[1].memberId, 'seller');
  assert.equal(delivered[1].occurred, start / 1000);
  assert.equal(f.s.health().pendingDirectory, 0);
  assert.equal(f.s.health().eventCount, 0);
});

test('only complete scans count absences, observed relations reset counts and second miss survives restart', async t => {
  const f = fixture(t);
  let present = true, fail = false;
  f.api.detail = async () => ({ name: '客户', follows: [{ userid: 'seller', createtime: start / 1000 }] });
  f.api.get = async (path, q) => {
    if (path.endsWith('/get_follow_user_list')) return { follow_user: ['seller', 'B'] };
    if (path.endsWith('/list')) {
      if (q.userid === 'B' && fail) throw new Error('partial scan');
      return { external_userid: present && q.userid === 'seller' ? ['contact'] : [] };
    }
    return { name: '销售' };
  };
  const poll = () => f.s.pollCorp(corp.corp_id);
  const status = () => f.s.store.getRelation(corp.corp_id, 'contact', 'seller').friend_status;
  await poll();
  assert.equal(f.s.health().eventCount, 1);
  present = false;
  fail = true;
  await assert.rejects(poll(), /partial/);
  fail = false;
  assert.deepEqual(await poll(), { deferred: true });
  f.advance(1000);
  await poll();
  assert.equal(status(), 'active');
  present = true;
  await poll();
  present = false;
  await poll();
  assert.equal(status(), 'active');
  await f.restart();
  await poll();
  assert.equal(status(), 'unknown_missing');
  assert.equal(f.s.health().eventCount, 1);
  assert.equal(f.rows().some(row => row.kind === 'bitable_update'), false);
  present = true;
  await poll();
  assert.equal(status(), 'active');
  assert.equal(f.s.health().eventCount, 1);
  assert.equal(f.rows().filter(row => row.kind === 'group_notice').length, 1);
});

test('HTTP loopback token, ascending feed, default and named signed routes, health', async t => {
  const f = fixture(t);
  const second = 'wxSecond';
  f.s.store.upsertCorp({ ...corp, corp_id: second, callback_token_enc: 'secondToken' });
  const server = createIntakeMasterHttpServer({ service: f.s, internalToken: 'local-secret', allowNoForwarder: true });
  const { port } = await server.start();
  const origin = 'http://127.0.0.1:' + port;
  const route = origin + '/sales/callback/wecom';
  const call = (path, packet) => fetch(path + '?' + packet.query, packet.options);
  try {
    const secondCfg = { recipient: second, token: 'secondToken' };
    assert.equal(await (await call(route, signed('first-echo', start, { get: true }))).text(), 'first-echo');
    assert.equal(await (await call(route + '/' + second, signed('second-echo', start, { ...secondCfg, get: true }))).text(), 'second-echo');
    assert.equal((await call(route, callback('add_external_contact', start, secondCfg))).status, 403);
    assert.equal((await call(route + '/' + second, callback('add_external_contact', start, { ...secondCfg, to: corp.corp_id }))).status, 403);
    assert.equal((await call(route + '/' + second, callback('add_external_contact', start, secondCfg))).status, 200);
    assert.equal((await call(route, callback('add_external_contact', start))).status, 200);
    const feed = origin + '/internal/intake/events';
    assert.equal((await fetch(feed)).status, 403);
    assert.equal((await fetch(feed, { headers: { 'x-intake-token': 'wrong' } })).status, 403);
    const auth = { headers: { 'x-intake-token': 'local-secret' } };
    const page = await (await fetch(feed + '?limit=1', auth)).json();
    const next = await (await fetch(feed + '?cursor=' + page.nextCursor, auth)).json();
    assert.deepEqual([page.nextCursor, next.nextCursor, next.watermark], [1, 2, 2]);
    const checked = await (await fetch(feed + '?after_seq=2&checkpoint_seq=1', auth)).json();
    assert.deepEqual([checked.checkpointSeq, checked.checkpointEventKey, checked.events.length], [1, page.events[0].eventKey, 0]);
    assert.equal(next.checkpointEventKey, page.events[0].eventKey);
    assert.equal(checked.checkpointPrefixHash, page.events[0].prefixHash);
    assert.match(checked.checkpointPrefixHash, /^[0-9a-f]{64}$/);
    assert.equal((await fetch(feed + '?checkpoint_seq=-1', auth)).status, 400);
    assert.equal(page.events[0].corpId, second);
    assert.equal(next.events[0].corpId, corp.corp_id);
    assert.notEqual(page.events[0].customerId, next.events[0].customerId);
    for (const e of [...page.events, ...next.events]) assert.match(e.customerId, /^WECOM-[0-9a-f]{24}$/);
    assert.equal((await fetch(feed + '?cursor=-1', auth)).status, 400);
    const health = await (await fetch(origin + '/health')).json();
    assert.equal(health.instanceEpoch, page.instanceEpoch);
    assert.equal(health.eventCount, 2);
    assert.equal(health.corps.length, 2);
    assert.ok(!JSON.stringify(health).includes('secondToken'));
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('default shadow authority defers beyond 55 minutes without attempts or network traffic', async t => {
  const f = fixture(t, { isUniquePublisher: undefined });
  f.record('shadow');
  await f.drain();
  f.advance(HARD_CONSTRAINTS.feishuIdempotencyWindowMs + 1);
  await f.drain();
  assert.equal(f.calls.length, 0);
  assert.ok(f.rows().every(r => r.status === 'pending' && r.attempts === 0 && r.first_attempt_at === null));
});

test('a reclaimed lease rejects every stale writeback and the stalled publisher sends nothing', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const writes = [];
  const f = fixture(t, { createFeishuClient: async () => {
    entered.resolve();
    await release.promise;
    return { authorized(...args) { writes.push(args); } };
  } });
  f.record('leased');
  const work = f.s.publisher.runOnce();
  await entered.promise;
  try {
    const [old] = f.rows();
    f.advance(60_001);
    const reclaimed = f.s.store.claimDuePublishes(2).find(r => r.op_key === old.op_key);
    assert.equal(reclaimed.leaseGeneration, old.lease_generation + 1);
    assert.equal(reclaimed.claimed_at, f.now());
    const oldLease = [old.op_key, old.lease_generation];
    assert.equal(f.s.store.markAttemptStarted(...oldLease, f.now()), false);
    assert.equal(f.s.store.markPublished(...oldLease, { recordId: 'recStale' }), false);
    assert.equal(f.s.store.deferReceipt(...oldLease, 'wait'), false);
    assert.equal(f.s.store.markRetry(...oldLease, 'retry'), false);
    assert.equal(f.s.store.markNeedsReview(...oldLease), false);
    assert.equal(f.s.store.markAttemptStarted(old.op_key, reclaimed.leaseGeneration, f.now()), true);
  } finally { release.resolve(); await work; }
  assert.equal(writes.length, 0);
  assert.equal(f.rows()[0].attempts, 1);
  assert.equal(f.rows()[0].status, 'sending');
});

test('poll then signed add is one transition and a late deletion is audit-only', async t => {
  const f = fixture(t);
  f.api.get = async path => path.endsWith('follow_user_list') ? { follow_user: ['seller'] }
    : path.endsWith('/list') ? { external_userid: ['contact'] } : { name: '销售员' };
  await f.s.pollCorp(corp.corp_id);
  await f.send('add_external_contact', { extra: '<State>signed</State>' });
  await f.send('add_external_contact', { extra: '<State>signed</State>' });
  assert.deepEqual(f.rows().map(r => r.kind), ['bitable_create', 'group_notice']);
  assert.equal(f.db.prepare('SELECT count(*) n FROM intake_deliveries').get().n, 1);
  f.record('late', 'deleted_by_customer', { occurredAt: start - 1000 });
  const events = f.s.store.listEventsAfter().events;
  assert.deepEqual(events.map(e => [e.type, e.stateChanged]), [['added', true], ['deleted_by_customer', false]]);
  assert.equal(f.rows().length, 2);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').friend_status, 'active');
});

test('signed add ACK persists immediately, enrichment coalesces and a signed edit refreshes profile and remark', async t => {
  const f = fixture(t);
  const started = Promise.withResolvers(), remote = Promise.withResolvers();
  let calls = 0;
  f.api.detail = async () => { calls++; started.resolve(); return remote.promise; };
  const relation = () => f.s.store.getRelation(corp.corp_id, 'contact', 'seller');
  const detail = name => ({ name, follows: [{ userid: 'seller', createtime: start / 1000, add_way: 16, remark: name + '备注' }] });
  try {
    const timeout = AbortSignal.timeout(1000);
    await Promise.race([f.send('add_external_contact'), new Promise((_, reject) =>
      timeout.addEventListener('abort', () => reject(new Error('ACK waited for remote details')), { once: true }))]);
    assert.equal(relation().needs_enrichment, 1);
    assert.equal(f.s.store.watermark(), 1);
    assert.equal(f.rows().length, 2);
    const first = f.enrich(), second = f.enrich();
    await started.promise;
    assert.equal(calls, 1);
    remote.resolve(detail('初始'));
    await Promise.all([first, second]);
    assert.equal(relation().needs_enrichment, 0);
    assert.equal(relation().remark, '初始备注');
  } finally { remote.resolve(detail('初始')); }
  f.advance(1000);
  await f.send('edit_external_contact');
  f.api.detail = async () => detail('已改');
  f.api.get = async path => path.endsWith('follow_user_list') ? { follow_user: ['seller'] } : { external_userid: ['contact'] };
  await f.s.pollCorp(corp.corp_id);
  assert.equal(relation().remark, '已改备注');
  assert.deepEqual(f.s.store.listEventsAfter(0, 200, { includeProfileUpdates: true }).events.map(e => [e.type, e.customerName]),
    [['added', null], ['profile_updated', '初始'], ['profile_updated', '已改']]);
  await f.drain();
  assert.equal(f.records[0].fields.客户, '已改');
  assert.equal(f.notices.length, 1);
});

test('legacy table fill, basics and group notices skip a corporation managed by M1', async t => {
  const f = fixture(t);
  const at = new Date(start).toISOString();
  const lead = { id: f.record('identity').event.customerId, wecom: { corpId: corp.corp_id, externalId: 'contact' },
    enteredAt: at, owner: { name: '销售' }, feishuSync: '已同步', events: [{ type: 'import', at, wecomNotice: { type: 'assigned' } }] };
  const isManagedByIntakeMaster = item => item.wecom.corpId === corp.corp_id;
  const remote = { authorized: () => assert.fail('managed lead reached the old table') };
  const table = createAiTableFill({ folder: f.dir, isManagedByIntakeMaster, load: () => [lead], feishu: () => remote,
    settings: () => ({ base: 'base', table: 'tbl' }), now: f.now, dateFor: () => at.slice(0, 10), logger: {} });
  assert.equal((await table.run()).skipped, 1);
  await table.basics();
  const sent = [];
  const notices = createNewFriendNotices({ storage: { doc: () => new Map(), transaction: fn => fn() }, isManagedByIntakeMaster,
    loadLeads: () => [lead], readConfig: () => ({ enabled: true, enabledAt: at, chatId: 'oc_default' }),
    recordLink: () => 'https://example.test/record', send: args => { sent.push(args); return 'om_1'; } });
  await notices.tick();
  assert.equal(sent.length, 0);
});

test('M1 takeover requires forwarding and a signed delete reaches the authenticated host transaction', async t => {
  const f = fixture(t);
  assert.throws(() => createIntakeMasterHttpServer({ service: f.s }), /forwarder/);
  assert.throws(() => createIntakeMasterHttpServer({ service: f.s, takeoverMode: true }), /forwarder/);
  const secret = 'fixture-intake-secret';
  const dir = join(f.dir, 'host');
  const host = await startWorkbenchServer({ dataDir: dir, config: { port: 0, cloud: true, syncDaemon: false,
    intakeMaster: { internalSecret: secret }, env: { DSH_SALES_CONFIG_KEY: '11'.repeat(32) }, company: { tenantKey: 'fixture' } },
    clock: { now: f.now, setInterval: () => 0, clearInterval() {} }, logger: { log() {}, warn() {}, error() {} } });
  const url = host.origin + '/internal/intake/directory-event';
  const server = createIntakeMasterHttpServer({ service: f.s, hostForwardUrl: url, internalSecret: secret });
  const storage = initializeWorkbench(dir);
  try {
    const { directory } = createSalesAccounts({ storage, now: f.now });
    const person = directory.login({ tenantKey: 'fixture', appId: 'cli_fixture', openId: 'ou_sales', userId: 'sales', name: '销售' });
    directory.bind(person.id, { corpId: corp.corp_id, userId: 'seller', name: '销售' });
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '127.0.0.1' } })).status, 403);
    const { port } = await server.start();
    const packet = callback('delete_user', f.now());
    const arrival = await fetch('http://127.0.0.1:' + port + '/sales/callback/wecom?' + packet.query, packet.options);
    assert.equal(await arrival.text(), 'success');
    await f.s.drainHostForwardQueue();
    const row = f.db.prepare('SELECT * FROM host_forward_queue').get();
    assert.equal(row.status, 'sent', row.last_error);
    assert.ok(storage.doc('office-directory-state').get('wecom-delete:' + row.event_id));
    assert.equal(storage.read(db => db.prepare("SELECT count(*) n FROM employee_wecom_accounts WHERE user_id='seller' AND status='active'").get().n), 0);
    const replay = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-intake-secret': secret },
      body: JSON.stringify({ eventId: row.event_id, corpId: corp.corp_id, userid: 'seller', eventType: 'delete_user', occurredAt: row.occurred }) });
    assert.deepEqual(await replay.json(), { ok: true, eventId: row.event_id });
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    storage.close();
    await host.stop();
  }
});

test('the forwarding queue retries both a rejected HTTP request and an unmatched event receipt', async t => {
  const f = fixture(t);
  let calls = 0;
  const sink = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const event = JSON.parse(Buffer.concat(chunks));
    assert.equal(req.headers['x-dsh-intake-secret'], 'fixture');
    assert.deepEqual(Object.keys(event).sort(), ['corpId', 'eventId', 'eventType', 'occurredAt', 'userid']);
    calls++;
    res.writeHead(calls === 1 ? 503 : 200);
    res.end(JSON.stringify({ ok: true, eventId: calls === 2 ? 'wrong' : event.eventId }));
  });
  await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve));
  try {
    createIntakeMasterHttpServer({ service: f.s, hostForwardUrl: 'http://127.0.0.1:' + sink.address().port,
      internalSecret: 'fixture' });
    await f.send('delete_user');
    await f.s.drainHostForwardQueue();
    assert.equal(f.s.health().pendingDirectory, 1);
    f.advance(15_000);
    await f.s.drainHostForwardQueue();
    assert.equal(f.s.health().pendingDirectory, 1);
    f.advance(30_000);
    await f.s.drainHostForwardQueue();
    assert.equal(f.s.health().pendingDirectory, 0);
    assert.equal(calls, 3);
  } finally { await new Promise(resolve => sink.close(resolve)); }
});

test('failed enrichment backs off exponentially per corporation and resets after recovery', async t => {
  const f = fixture(t);
  const other = 'wxOther';
  f.s.store.upsertCorp({ ...corp, corp_id: other });
  f.record('mine', 'added', { needsEnrichment: true });
  f.record('other', 'added', { corpId: other, externalId: 'other', needsEnrichment: true });
  let failures = 2;
  f.api.detail = async externalId => {
    if (externalId === 'contact' && failures-- > 0) throw new Error('unavailable');
    return { name: externalId, follows: [{ userid: 'seller', createtime: start / 1000, add_way:16 }] };
  };
  await assert.rejects(f.enrich(), /unavailable/);
  await f.s.enrichPending(other);
  assert.equal(f.s.store.getRelation(other, 'other', 'seller').needs_enrichment, 0);
  f.advance(999);
  assert.deepEqual(await f.enrich(), { deferred: true });
  f.advance(1);
  await assert.rejects(f.enrich(), /unavailable/);
  f.advance(1999);
  assert.deepEqual(await f.enrich(), { deferred: true });
  f.advance(1);
  await f.enrich();
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').needs_enrichment, 0);
  f.record('change', 'profile_edit', { needsEnrichment: true });
  failures = 1;
  await assert.rejects(f.enrich(), /unavailable/);
  f.advance(1000);
  await f.enrich();
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').needs_enrichment, 0);
});

test('an edit that corrects entry time reselects the primary owner, breaking ties by userid', async t => {
  const f = fixture(t);
  f.record('b', 'added', { followUserId: 'B' });
  f.record('a', 'added', { followUserId: 'A' });
  const ownerEvents = () => f.s.store.listEventsAfter().events.filter(e => e.type === 'owner_changed');
  assert.deepEqual(ownerEvents().map(e => [e.previousOwnerUserid, e.ownerUserid]), [['B', 'A']]);
  f.advance(2000);
  await f.send('edit_external_contact', { user: 'A' });
  f.api.detail = async () => ({ name: '客户', follows: [{ userid: 'A', createtime: start / 1000 + 1, remark: '已核实' }] });
  await f.enrich();
  assert.deepEqual(ownerEvents().map(e => [e.previousOwnerUserid, e.ownerUserid]), [['B', 'A'], ['A', 'B']]);
  assert.equal(f.rows().filter(row => JSON.parse(row.payload_json).type === 'owner_changed').length, 2);
  await f.drain();
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].fields.负责销售, 'B');
});

test('existing M1 ledger, stream and pending receipts survive repeated schema upgrades', async t => {
  const f = fixture(t);
  f.record('legacy');
  f.db.exec(`DROP TABLE intake_customer_state;
    DROP TABLE publisher_authority;
    ALTER TABLE intake_events DROP COLUMN prefix_hash;
    ALTER TABLE intake_events DROP COLUMN event_version;
    ALTER TABLE intake_events DROP COLUMN add_way;
    ALTER TABLE intake_events DROP COLUMN time_provisional;
    ALTER TABLE publish_receipts DROP COLUMN awaiting_enrichment;
    ALTER TABLE publish_receipts DROP COLUMN ledger_version;
    ALTER TABLE publish_receipts DROP COLUMN lease_generation;
    ALTER TABLE publish_receipts DROP COLUMN claimed_at;
    ALTER TABLE intake_ledger DROP COLUMN needs_enrichment;
    ALTER TABLE intake_ledger DROP COLUMN profile_version;
    ALTER TABLE intake_ledger DROP COLUMN remark;
    ALTER TABLE intake_events DROP COLUMN state_changed;
    DROP TABLE intake_deliveries;`);
  await f.restart();
  await f.restart();
  assert.equal(f.s.store.listEventsAfter().events[0].stateChanged, true);
  assert.equal(f.s.store.listEventsAfter().events[0].eventVersion, 1);
  assert.equal(f.s.store.listEventsAfter().events[0].addWay, null);
  assert.equal(f.s.store.listEventsAfter().events[0].prefixHash, createHash('sha256').update('GENESIS|1|legacy').digest('hex'));
  assert.equal(f.db.prepare('SELECT primary_owner FROM intake_customer_state').get().primary_owner, 'seller');
  assert.throws(() => f.db.exec("UPDATE intake_events SET prefix_hash=''"), /append-only/);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').needs_enrichment, 0);
  const leases = f.db.prepare('SELECT lease_generation,claimed_at FROM publish_receipts ORDER BY rowid').all();
  assert.deepEqual(leases.map(row => [row.lease_generation, row.claimed_at]), [[0, null], [0, null]]);
  await f.drain();
  assert.equal(f.records.length, 1);
  assert.equal(f.notices.length, 1);
});

test('department notice stays unclaimed until enrichment commits its destination', async t => {
  const f = fixture(t);
  f.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: { deptName: { 销售一部: 'oc_department' } } });
  await f.send('add_external_contact');
  await f.drain();
  const notice = () => f.rows().find(r => r.kind === 'group_notice');
  const pending = notice();
  assert.deepEqual([f.notices.length, pending.awaiting_enrichment, pending.lease_generation, pending.first_attempt_at], [0, 1, 0, null]);
  await f.enrich();
  assert.equal(notice().idempotency_uuid, '3083-' + createHash('sha256').update('oc_department|' + pending.customer_id).digest('hex').slice(0, 32));
  assert.equal(notice().awaiting_enrichment, 0);
  await f.drain();
  assert.deepEqual(f.notices.map(r => r.receive_id), ['oc_department']);
});

test('five failed directory lookups explicitly degrade routing while profile retries continue', async t => {
  const f = fixture(t);
  f.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: { deptName: { sales: 'oc_sales' } } });
  await f.send('add_external_contact');
  f.api.get = async () => { throw Object.assign(new Error('directory denied'), { code: 48002 }); };
  for (let retry = 0; retry < 5; retry++) {
    await assert.rejects(f.enrich(), /directory denied/);
    await f.drain();
    assert.equal(f.notices.length, retry === 4 ? 1 : 0);
    f.advance(1000 * 2 ** retry);
  }
  assert.equal(f.notices[0].receive_id, 'oc_default');
  assert.equal(JSON.parse(f.rows().find(r => r.kind === 'group_notice').payload_json).routingDegraded, true);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').needs_enrichment, 1);
});

test('failed list scan still enriches and missing follow user remains pending', async t => {
  const f = fixture(t);
  await f.send('add_external_contact');
  const get = f.api.get;
  f.api.get = (path, q) => {
    if (path.endsWith('follow_user_list')) throw new Error('list unavailable');
    return get(path, q);
  };
  const detail = f.api.detail;
  f.api.detail = async () => ({ name: 'wrong', follows: [{ userid: 'another' }] });
  await assert.rejects(f.s.pollCorp(corp.corp_id), /list unavailable/);
  const relation = () => f.s.store.getRelation(corp.corp_id, 'contact', 'seller');
  assert.equal(relation().needs_enrichment, 1);
  assert.equal(relation().customer_name, null);
  assert.equal((await f.enrich()).deferred, true);
  f.advance(1000);
  f.api.detail = detail;
  await assert.rejects(f.s.pollCorp(corp.corp_id), /list unavailable/);
  assert.equal(relation().needs_enrichment, 0);
  const e = f.s.store.listEventsAfter(0, 200, { includeProfileUpdates: true }).events.at(-1);
  assert.deepEqual([e.type, e.customerName, e.memberName, e.department, e.state, e.stateChanged],
    ['profile_updated', '林女士', '小陈', '销售一部', 'detail-state', false]);
  assert.ok(validateIntakeEvent(e));
});

test('two complete absences switch persisted primary owner and update the existing remote row', async t => {
  const f = fixture(t);
  f.record('A', 'added', { followUserId: 'A' });
  f.advance(1000);
  f.record('B', 'added', { followUserId: 'B' });
  await f.drain();
  // Both members must be visible before an empty customer list can constitute an absence.
  f.api.get = async (path, q) => path.endsWith('follow_user_list') ? { follow_user: ['A', 'B'] } :
    { external_userid: q.userid === 'B' ? ['contact'] : [] };
  const owner = () => f.db.prepare('SELECT primary_owner FROM intake_customer_state').get().primary_owner;
  await f.s.pollCorp(corp.corp_id);
  assert.equal(owner(), 'A');
  await f.restart();
  await f.s.pollCorp(corp.corp_id);
  assert.equal(owner(), 'B');
  const events = f.s.store.listEventsAfter().events.filter(e => e.type === 'owner_changed');
  assert.deepEqual(events.map(e => [e.previousOwnerUserid, e.ownerUserid, e.stateChanged]), [['A', 'B', true]]);
  assert.ok(f.rows().some(r => r.kind === 'bitable_update' && JSON.parse(r.payload_json).eventKey === events[0].eventKey));
  await f.drain();
  assert.deepEqual(f.records.map(r => r.fields.负责销售), ['A']);
});

test('late add and repeated same-direction deletions remain audit-only', t => {
  const f = fixture(t);
  f.record('first');
  f.advance(2000);
  f.record('loss', 'deleted_by_customer');
  const before = f.rows().length;
  assert.equal(f.record('late', 'added', { occurredAt: start + 1 }).event.stateChanged, false);
  f.advance(1000);
  assert.equal(f.record('loss-again', 'deleted_by_customer').event.stateChanged, false);
  assert.equal(f.rows().length, before);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').deleted_at, new Date(start + 2000).toISOString());
});

test('custom directory forwarder must acknowledge the exact event before dequeue', async t => {
  const f = fixture(t, { forwardDirectoryEvent: async () => ({ ok: true, eventId: 'wrong-id' }) });
  await f.send('delete_user');
  await f.s.drainHostForwardQueue();
  assert.equal(f.s.health().pendingDirectory, 1);
  f.advance(15_000);
  f.s.setForwarder(async () => undefined);
  await f.s.drainHostForwardQueue();
  assert.equal(f.s.health().pendingDirectory, 1);
  f.advance(30_000);
  f.s.setForwarder(async ({ eventId }) => ({ ok: true, eventId }));
  await f.s.drainHostForwardQueue();
  assert.equal(f.s.health().pendingDirectory, 0);
});

test('column creation failures consume no business window and recover after 55 minutes', async t => {
  const f = fixture(t);
  f.record('metadata');
  f.controls.beforeResponse = (path, init) => {
    if (path.endsWith('/fields') && init.method === 'POST') throw Object.assign(new Error('metadata unavailable'), { code: 'ECONNREFUSED' });
  };
  await f.drain();
  f.advance(HARD_CONSTRAINTS.feishuIdempotencyWindowMs + 1);
  await f.drain();
  assert.equal(f.calls.filter(c => c.path.endsWith('/records')).length, 0);
  assert.deepEqual(f.rows().map(r => [r.status, r.first_attempt_at, r.attempts]), [['pending', null, 0], ['pending', null, 0]]);
  delete f.controls.beforeResponse;
  f.advance(15_000);
  await f.drain();
  assert.equal(f.records.length, 1);
  assert.equal(f.rows()[0].first_attempt_at, f.now());
});

test('expired but unreclaimed lease cannot start a business write', async t => {
  const f = fixture(t);
  f.record('expire');
  f.controls.beforeResponse = (path, init) => {
    const body = init.body && JSON.parse(init.body);
    if (path.endsWith('/records/search') && body?.filter) f.advance(60_000);
  };
  await f.s.publisher.runOnce();
  assert.equal(f.calls.filter(c => c.path.endsWith('/records')).length, 0);
  assert.equal(f.rows()[0].first_attempt_at, null);
  assert.equal(f.s.store.markAttemptStarted(f.rows()[0].op_key, f.rows()[0].lease_generation, f.now()), false);
});

for (const [expired, lostAck] of [[false, false], [true, false], [true, true]]) {
  test('delayed loss and concurrent re-add converge to active, expired lease=' + expired + ', lost ACK=' + lostAck, async t => {
    const f = fixture(t);
    f.record('friend');
    await f.drain();
    const second = f.make();
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    let delay = true;
    f.controls.beforeResponse = async (path, init) => {
      if (delay && init.method === 'PUT') { delay = false; entered.resolve(); await resume.promise; }
    };
    f.advance(1000);
    f.record('lost', 'deleted_by_customer');
    const stalled = f.s.publisher.runOnce();
    try {
      await Promise.race([entered.promise, stalled.then(() => assert.fail('no update in flight'))]);
      f.advance(expired ? 60_001 : 1000);
      f.record('again');
      await second.publisher.drain();
      assert.equal(f.calls.filter(c => c.method === 'PUT').length === 1, !expired);
      if (lostAck) {
        assert.ok(f.rows().filter(r => r.kind === 'bitable_update').every(r => r.status === 'sent'));
        f.controls.loseUpdateReceipt = fields => fields.好友状态 === '客户单删';
      }
      resume.resolve();
      await stalled;
      if (expired) assert.equal(f.records[0].fields.好友状态, '客户单删');
      if (lostAck) {
        const corrections = f.rows().filter(r => r.kind === 'bitable_update' && r.status === 'pending');
        assert.equal(corrections.length, 1);
        assert.equal(corrections[0].ledger_version, f.db.prepare('SELECT ledger_version FROM intake_customer_state').get().ledger_version);
      }
      await second.publisher.drain();
      assert.deepEqual(f.records.map(r => [r.fields.好友状态, r.fields.流失时间]), [['正常', null]]);
      assert.ok(f.rows().filter(r => r.kind === 'bitable_update').every(r => r.status === 'sent' && r.ledger_version > 0));
    } finally { resume.resolve(); await stalled; await second.close(); }
  });
}

test('a newer PUT waiting for its ACK is requeued once if an older write lands behind it', async t => {
  const f = fixture(t);
  f.record('friend');
  await f.drain();
  f.advance(1000);
  f.record('loss', 'deleted_by_customer');
  const oldWrite = Promise.withResolvers(), releaseOld = Promise.withResolvers();
  const freshWrite = Promise.withResolvers(), releaseFresh = Promise.withResolvers();
  f.controls.beforeResponse = async (path, init) => {
    if (init.method === 'PUT' && JSON.parse(init.body).fields.好友状态 === '客户单删') {
      oldWrite.resolve();
      await releaseOld.promise;
    }
  };
  f.controls.loseUpdateReceipt = fields => fields.好友状态 === '客户单删';
  const old = f.s.publisher.runOnce(), second = f.make();
  let fresh;
  try {
    await Promise.race([oldWrite.promise, old.then(() => assert.fail('missing loss PUT'))]);
    f.advance(60_001);
    f.record('return');
    // The second worker first reclaims the old receipt, then sends the latest version.
    const latest = f.rows().filter(r => r.kind === 'bitable_update').at(-1);
    f.controls.afterUpdate = async fields => {
      if (fields.好友状态 === '正常' && f.rows().find(r => r.op_key === latest.op_key).status === 'sending') {
        freshWrite.resolve();
        await releaseFresh.promise;
      }
    };
    fresh = second.publisher.drain();
    await Promise.race([freshWrite.promise, fresh.then(() => assert.fail('missing latest PUT'))]);
    releaseOld.resolve();
    await old;
    assert.equal(f.records[0].fields.好友状态, '客户单删');
    assert.deepEqual(f.rows().filter(r => r.kind === 'bitable_update' && r.status === 'pending').map(r => r.op_key), [latest.op_key]);
    releaseFresh.resolve();
    await fresh;
    assert.equal(f.records[0].fields.好友状态, '正常');
  } finally { releaseOld.resolve(); releaseFresh.resolve(); await Promise.all([old, fresh]); await second.close(); }
});

test('standalone CLI and environment seed shared authority with per-target overrides', async t => {
  for (const options of [{ args: ['--owned-corps', corp.corp_id] }, { args: [], env: { DSH_SALES_INTAKE_OWNED_CORPS: corp.corp_id } }]) {
    const f = fixture(t, { ...options, serviceFactory: createStandaloneIntakeService, isUniquePublisher: undefined });
    f.record('authorized');
    const table = f.rows()[0].target_key;
    f.s.store.setPublisherOwner(corp.corp_id, table, 'legacy');
    assert.equal(f.s.store.isM1UniquePublisher(corp.corp_id, table), false);
    assert.equal(f.s.store.isM1UniquePublisher('other', table), false);
    assert.equal(f.s.store.isM1UniquePublisher(corp.corp_id, 'oc_default'), true);
    await f.drain();
    assert.equal(f.calls.length, 0);
    f.s.store.setPublisherOwner(corp.corp_id, table, 'm1');
    f.advance(10_000);
    await f.drain();
    assert.equal(f.records.length, 1);
    assert.equal(f.notices.length, 1);
    f.s.store.setPublisherOwner(corp.corp_id, '*', 'legacy');
    await f.restart();
    assert.equal(f.s.store.isM1UniquePublisher(corp.corp_id, 'oc_default'), false);
  }
});

test('legacy retry hands its text, UUID and original deadline to M1 across a live cutover', async t => {
  const f = fixture(t, { isUniquePublisher: undefined });
  const cfg = { intakeMaster: { ownedCorpIds: [] } };
  const guard = createLegacyPublisherGuard(() => cfg, {}, join(f.dir, 'intake-master.sqlite'));
  const customer = f.record('intake').event;
  const at = new Date(f.now()).toISOString();
  const lead = { id: customer.customerId, wecom: { corpId: corp.corp_id, externalId: 'contact' },
    enteredAt: at, owner: { name: '销售' }, feishuSync: '已同步', events: [{ type: 'import', at, wecomNotice: { type: 'assigned' } }] };
  const host = initializeWorkbench(f.dir);
  const attempts = [];
  const old = createNewFriendNotices({ storage: host, now: f.now, isManagedByIntakeMaster: guard,
    loadLeads: () => [lead], readConfig: () => ({ enabled: true, enabledAt: at, chatId: 'oc_default' }),
    recordLink: () => 'https://example.test/record', send(args) { attempts.push(args); throw new Error('lost acknowledgement'); } });
  try {
    await old.tick();
    assert.match(attempts[0].idempotencyKey, /^3083-/);
    cfg.intakeMaster.ownedCorpIds = [corp.corp_id];
    f.advance(60_000);
    await old.tick();
    assert.equal(attempts.length, 1);
    cfg.intakeMaster.ownedCorpIds = [];
    f.s.store.setPublisherOwner(corp.corp_id, '*', 'm1');
    await old.tick();
    assert.equal(attempts.length, 1);
    f.controls.unknownNotice = true;
    await f.drain();
    const receipt = () => f.rows().find(r => r.kind === 'group_notice');
    assert.equal(receipt().first_attempt_at, start);
    assert.equal(receipt().attempts, 2);
    assert.deepEqual(f.notices.map(r => [r.uuid, r.text]), [[attempts[0].idempotencyKey, attempts[0].text]]);
    await f.restart();
    f.advance(HARD_CONSTRAINTS.feishuIdempotencyWindowMs - 60_000);
    await f.drain();
    assert.equal(receipt().status, 'needs-review');
    assert.equal(f.notices.length, 1);
  } finally { host.close(); }
});

test('a verified empty employee department reroutes a re-add from North to the default group', async t => {
  const f = fixture(t);
  let department = [10];
  f.api.get = async path => path === '/user/get' ? { name: '员工', department } : { department: { name: 'North' } };
  f.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: { deptName: { North: 'oc_north' } } });
  await f.send('add_external_contact');
  await f.enrich();
  await f.drain();
  department = '';
  f.advance(1000);
  await f.send('del_follow_user');
  f.advance(1000);
  await f.send('add_external_contact');
  await f.enrich();
  await f.drain();
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').dept_name, '');
  assert.deepEqual(f.notices.map(n => n.receive_id), ['oc_north', 'oc_default']);
});

test('two absences preserve A across migration until B takes over the existing row', async t => {
  const f = fixture(t);
  f.record('first-owner', 'added', { followUserId: 'A' });
  await f.drain();
  assert.deepEqual(f.records.map(r => r.fields.负责销售), ['A']);
  f.api.get = async path => path.endsWith('follow_user_list') ? { follow_user: ['A'] } : { external_userid: [] };
  await f.s.pollCorp(corp.corp_id);
  await f.s.pollCorp(corp.corp_id);
  const state = () => f.db.prepare('SELECT primary_owner,last_published_owner FROM intake_customer_state').get();
  assert.deepEqual({ ...state() }, { primary_owner: '', last_published_owner: 'A' });
  f.db.exec('ALTER TABLE intake_customer_state DROP COLUMN last_published_owner');
  await f.restart();
  assert.equal(state().last_published_owner, 'A');
  f.record('next-owner', 'added', { followUserId: 'B' });
  const changes = f.s.store.listEventsAfter().events.filter(e => e.type === 'owner_changed');
  assert.deepEqual(changes.map(e => [e.previousOwnerUserid, e.ownerUserid]), [['A','B']]);
  assert.deepEqual({ ...state() }, { primary_owner: 'B', last_published_owner: 'B' });
  await f.drain();
  assert.deepEqual(f.records.map(r => [r.record_id, r.fields.负责销售]), [['rec1','A']]);
});

test('receipt CHECK migration preserves attempted identities and closes previously stranded notices', async t => {
  const f = fixture(t);
  f.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: { deptName: { North: 'oc_north' } } });
  await f.send('add_external_contact');
  f.record('older-in-flight', 'added', { externalId: 'other' });
  const oldSchema = f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='publish_receipts'").get().sql.replace("'cancelled',", '');
  f.db.exec(`ALTER TABLE publish_receipts RENAME TO test_saved_receipts;
    ${oldSchema};
    INSERT INTO publish_receipts SELECT * FROM test_saved_receipts;
    DROP TABLE test_saved_receipts;
    UPDATE intake_ledger SET friend_status='deleted_by_customer' WHERE external_userid='contact';
    UPDATE publish_receipts SET status='sending',attempts=1,first_attempt_at=${start},idempotency_uuid='pre-upgrade-key'
      WHERE kind='group_notice' AND external_userid='other';`);
  assert.throws(() => f.db.exec("UPDATE publish_receipts SET status='cancelled'"), /CHECK/);
  const keys = f.rows().map(r => r.op_key);
  await f.restart();
  await f.restart();
  assert.deepEqual(f.rows().map(r => r.op_key), keys);
  const notices = f.rows().filter(r => r.kind === 'group_notice');
  assert.deepEqual(notices.map(r => [r.status,r.awaiting_enrichment,r.last_error]),
    [['cancelled',0,'relation_ended_before_enrichment'],['sending',0,null]]);
  assert.deepEqual([notices[1].idempotency_uuid, notices[1].first_attempt_at, notices[1].attempts], ['pre-upgrade-key',start,1]);
});

test('ending a relationship cancels only the notice waiting on that addition', async t => {
  const f = fixture(t);
  f.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: { deptName: { North: 'oc_north' } } });
  await f.send('add_external_contact');
  await f.send('add_external_contact', { user: 'colleague' });
  f.advance(1000);
  await f.send('del_follow_user');
  await f.drain();
  const notices = f.rows().filter(r => r.kind === 'group_notice');
  assert.deepEqual(notices.map(r => [r.status, r.awaiting_enrichment, r.last_error, r.attempts]),
    [['cancelled',0,'relation_ended_before_enrichment',0], ['pending',1,null,0]]);
  assert.deepEqual(f.notices, []);
});

test('signed add fills a polled name and v1 and v2 HTTP readers advance across it', async t => {
  const f = fixture(t);
  f.api.get = async path => path.endsWith('follow_user_list') ? { follow_user: ['seller'] }
    : path.endsWith('/list') ? { external_userid: ['contact'] } : { name: '销售员' };
  f.api.detail = async () => ({ follows: [{ userid: 'seller', createtime: start / 1000 }] });
  await f.s.pollCorp(corp.corp_id);
  await f.send('add_external_contact', { extra: '<Name>王总</Name>' });
  await f.send('add_external_contact', { extra: '<Name>王总</Name>' });
  const server = createIntakeMasterHttpServer({ service: f.s, internalToken: 'local-secret', allowNoForwarder: true });
  const { port } = await server.start();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const fetchPage = async (seq, v2 = false) => {
    const url = new URL('/internal/intake/events', 'http://127.0.0.1:' + port);
    url.search = new URLSearchParams({ after_seq: seq, limit: 1, ...(v2 && { include_profile_updates: 1 }) });
    return (await fetch(url, { headers: { 'x-intake-token': 'local-secret' } })).json();
  };
  const tail = await fetchPage(1);
  assert.deepEqual([tail.events, tail.watermark, tail.nextCursorSeq], [[],1,2]);
  f.advance(1000);
  await f.send('del_follow_user');
  const legacyTypes = ['added','re_added','deleted_by_customer','deleted_by_staff','transfer_deleted','owner_changed','transfer_fail'];
  let cursor = 0;
  const v1 = [];
  for (;;) {
    const page = await fetchPage(cursor);
    if (page.events.length) {
      const [event] = page.events;
      assert.ok(event.seq > cursor && legacyTypes.includes(event.type));
      cursor = event.seq;
      v1.push(event.type);
    }
    if (cursor === page.watermark) break;
    assert.ok(page.events.length);
  }
  assert.deepEqual(v1, ['added','deleted_by_customer']);
  const v2 = [];
  const reader = createIntakeEventConsumer({ db: f.db, applyEvent: e => v2.push(e),
    fetchEvents: ({ afterSeq, includeProfileUpdates }) => fetchPage(afterSeq, includeProfileUpdates) });
  await reader.syncOnce();
  assert.deepEqual(v2.map(e => [e.type,e.customerName,e.stateChanged]),
    [['added',null,true], ['profile_updated','王总',false], ['deleted_by_customer','王总',true]]);
  const checkpoint = await fetchPage(2);
  assert.deepEqual([checkpoint.checkpointEventKey, checkpoint.checkpointPrefixHash], [v2[1].eventKey, v2[1].prefixHash]);
});

test('handoff preserves a pre-existing non-default notice key through publication and export', async t => {
  const f = fixture(t);
  const { event } = f.record('import');
  const legacy = { corpId: event.corpId, externalId: event.externalId, chatId: 'oc_default',
    idempotencyKey: 'original-legacy-key', firstAttemptAt: start - 60_000, attempts: 3, text: '原通知', payload: event };
  const opKey = f.s.store.handoffNoticeReceipt(legacy);
  assert.equal(f.s.store.handoffNoticeReceipt(legacy), opKey);
  await f.drain();
  assert.deepEqual(f.notices.map(n => [n.uuid,n.text]), [[legacy.idempotencyKey,legacy.text]]);
  const [exported] = f.s.store.exportNoticeReceipts();
  assert.deepEqual([exported.status,exported.idempotencyKey,exported.firstAttemptAt,exported.attempts],
    ['sent',legacy.idempotencyKey,legacy.firstAttemptAt,4]);
});

for (const outcome of ['sent','sending','pending','needs-review']) {
  test('legacy host takes over M1 notice with original identity and window: ' + outcome, async t => {
    const f = fixture(t);
    const { customerId } = f.record('m1-first').event;
    const chatId = corp.feishu_chat_id;
    const expected = '3083-' + createHash('sha256').update(chatId + '|' + customerId).digest('hex').slice(0,32);
    const at = new Date(start).toISOString();
    const lead = { id: customerId, wecom: { corpId: corp.corp_id, externalId: 'contact' }, owner: { name: '销售' },
      enteredAt: at, feishuSync: '已同步', events: [{ type: 'import', at, wecomNotice: { type: 'assigned' } }] };
    const ledger = new Map(), sends = [];
    const old = createNewFriendNotices({ storage: { doc: () => ledger, transaction: fn => fn() }, now: f.now,
      readConfig: () => ({ enabled: true, enabledAt: at, chatId }), loadLeads: () => [lead],
      recordLink: () => 'https://example.test/rec1',
      readExternalNoticeReceipt: (l, chat) => f.s.store.hasNoticeReceiptFor(l.wecom.corpId, l.wecom.externalId, chat),
      send(args) { sends.push(args); throw new Error('lost retry response'); } });
    const arrived = Promise.withResolvers(), resume = Promise.withResolvers();
    f.controls.beforeResponse = async path => {
      if (outcome === 'sending' && path.endsWith('/messages')) { arrived.resolve(); await resume.promise; }
    };
    f.controls.unknownNotice = ['pending','needs-review'].includes(outcome);
    const draining = f.drain();
    if (outcome === 'sending') {
      try {
        await Promise.race([arrived.promise, draining.then(() => assert.fail('no send in flight'))]);
        await old.tick();
        assert.equal(sends.length, 0);
      } finally { resume.resolve(); }
    }
    await draining;
    if (outcome === 'needs-review') { f.advance(55 * 60_000); await f.drain(); }
    const [exported] = f.s.store.exportNoticeReceipts();
    assert.deepEqual([exported.idempotencyKey,exported.firstAttemptAt,exported.attempts], [expected,start,1]);
    assert.equal(f.notices[0].uuid, expected);
    if (outcome === 'pending') f.advance(54 * 60_000);
    await old.tick();
    if (outcome === 'pending') {
      assert.deepEqual(sends.map(s => s.idempotencyKey), [expected]);
      assert.equal(ledger.get(customerId).attempts, 2);
      f.advance(60_000);
      await old.tick();
      assert.equal(ledger.get(customerId).status, 'needs-review');
      assert.equal(sends.length, 1);
    } else {
      await old.tick();
      assert.equal(f.notices.length + sends.length, 1);
      assert.equal(ledger.get(customerId).status, outcome === 'needs-review' ? outcome : 'sent');
    }
    assert.equal(ledger.get(customerId).firstAttemptAt, start);
  });
}

test('legacy basics rechecks live ownership after awaiting the remote table index', async t => {
  const f = fixture(t);
  const live = { intakeMaster: { ownedCorpIds: [] } };
  const guard = createLegacyPublisherGuard(() => live, {});
  const events = [];
  const lead = { id: 'legacy', wecom: { corpId: corp.corp_id }, owner: { name: '销售' } };
  const remote = { async authorized(path) {
    events.push(path);
    if (path.includes('/records/search')) {
      live.intakeMaster.ownedCorpIds = [corp.corp_id];
      return { data: { has_more: false, items: [] } };
    }
    return { data: { has_more: false, items: [{ field_name: '客户编号' }] } };
  } };
  const table = createAiTableFill({ folder: f.dir, load: () => [lead], feishu: () => remote,
    isManagedByIntakeMaster: guard, settings: () => ({ base: 'base', table: 'tbl' }), now: f.now, logger: {} });
  await table.basics();
  assert.ok(events.some(path => path.includes('/records/search')));
  assert.ok(events.every(path => !path.includes('/records/batch_')));
  assert.equal((await table.run({ reason: 'manual' })).skipped, 1);
});

test('add_way=16 获客链接与 wechat_channels 视频号归因完整透传并保留 state 优先级', async t => {
  const f = fixture(t);
  const originalDetail = f.api.detail;
  f.api.detail = async externalId => {
    if (externalId === 'acqCustomer') {
      return {
        name: '获客客户',
        follows: [{ userid: 'seller', createtime: f.now() / 1000, add_way: 16, state: 'dy_v20261208_01' }],
      };
    }
    if (externalId === 'channelCustomerNoState') {
      return {
        name: '视频号客户A',
        follows: [{ userid: 'seller', createtime: f.now() / 1000, add_way: 10, wechat_channels: { nickname: '大树视频号', source: 1 } }],
      };
    }
    if (externalId === 'channelCustomerWithState') {
      return {
        name: '视频号客户B',
        follows: [{ userid: 'seller', createtime: f.now() / 1000, add_way: 10, state: 'sph_explicit_02', wechat_channels: { nickname: '大树视频号', source: 1 } }],
      };
    }
    return originalDetail(externalId);
  };

  f.s.store.recordRelationEvent({
    eventKey: 'evt-acq-1', corpId: corp.corp_id, externalId: 'acqCustomer', followUserId: 'seller',
    type: 'added', stateCode: 'dy_v20261208_01', occurredAt: f.now(), needsEnrichment: true,
  });
  await f.enrich();
  await f.drain();

  assert.equal(f.records[0].fields.从哪来, '获客链接');
  assert.equal(f.records[0].fields.渠道来源, 'dy_v20261208_01');
  assert.equal(f.notices[0].card.schema, '2.0');
  assert.match(f.notices[0].text, /获客链接/);
  assert.match(f.notices[0].text, /dy_v20261208_01/);

  f.s.store.recordRelationEvent({
    eventKey: 'evt-sph-1', corpId: corp.corp_id, externalId: 'channelCustomerNoState', followUserId: 'seller',
    type: 'added', occurredAt: f.now(), needsEnrichment: true,
  });
  f.s.store.recordRelationEvent({
    eventKey: 'evt-sph-2', corpId: corp.corp_id, externalId: 'channelCustomerWithState', followUserId: 'seller',
    type: 'added', stateCode: 'sph_explicit_02', occurredAt: f.now(), needsEnrichment: true,
  });
  await f.enrich();
  await f.drain();

  assert.equal(f.s.store.getRelation(corp.corp_id, 'channelCustomerNoState', 'seller').state_code, '视频号:大树视频号');
  assert.equal(f.s.store.getRelation(corp.corp_id, 'channelCustomerWithState', 'seller').state_code, 'sph_explicit_02');
  assert.equal(f.records[1].fields.从哪来, '视频号添加');
  assert.equal(f.records[1].fields.渠道来源, '视频号:大树视频号');
  assert.equal(f.records[2].fields.渠道来源, 'sph_explicit_02');

  const clues = matchingClues({ name: '陈先生' }, {
    createtime: 1700000000, state: '  dy_acc1  ', wechat_channels: { nickname: ' 大树视频号 ', source: 1 },
  });
  assert.equal(clues.state, 'dy_acc1');
  assert.deepEqual(clues.wechatChannels, { nickname: '大树视频号', source: 1 });

  const lead = prepareWeComImport({
    corpId: corp.corp_id, externalId: 'acqLead', name: '陈先生', memberId: 'seller', ownerName: '小陈',
    enteredAt: new Date(f.now()).toISOString(), addWay: 16, state: 'dy_v20261208_01',
  }, new Date(f.now()).toISOString(), null, Error);
  assert.equal(lead.source, '获客链接');
});

test('pollCorp 遇到个别成员返回 84061 时按成员跳过且不误判 unknown_missing，非 84061 仍中止扫描', async t => {
  const f = fixture(t);
  let noPermReturns84061 = false;
  let failOther = false;
  f.api.detail = async externalId => ({
    name: externalId === 'cPerm' ? '授权客户' : '历史客户',
    follows: [{ userid: externalId === 'cPerm' ? 'seller' : 'noPerm', createtime: f.now() / 1000, add_way: 1 }],
  });
  f.api.get = async (path, q) => {
    if (path.endsWith('/get_follow_user_list')) return { follow_user: ['seller', 'noPerm'] };
    if (path.endsWith('/list')) {
      if (q.userid === 'noPerm' && failOther) throw Object.assign(new Error('other err'), { code: 50001 });
      if (q.userid === 'noPerm' && noPermReturns84061) throw Object.assign(new Error('not external contact'), { code: 84061 });
      return { external_userid: q.userid === 'seller' ? ['cPerm'] : ['cNoPerm'] };
    }
    return { name: q?.userid || '销售' };
  };

  await f.s.pollCorp(corp.corp_id);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'cNoPerm', 'noPerm').friend_status, 'active');

  noPermReturns84061 = true;
  for (let i = 0; i < 3; i++) {
    f.advance(1000);
    const res = await f.s.pollCorp(corp.corp_id);
    assert.deepEqual(res, { observed: 1, skippedUsers: ['noPerm'] });
  }
  assert.equal(f.s.store.getRelation(corp.corp_id, 'cPerm', 'seller').friend_status, 'active');
  assert.equal(f.s.store.getRelation(corp.corp_id, 'cNoPerm', 'noPerm').friend_status, 'active');

  failOther = true;
  f.advance(1000);
  await assert.rejects(f.s.pollCorp(corp.corp_id), /other err/);
});

test('无部门分流的回调先核验添加方式，内部转接和暂不可见的成员不误发新客通知', async t => {
  const f = fixture(t);
  await f.send('add_external_contact');
  await f.drain();
  assert.equal(f.notices.length, 0);
  f.api.detail = async () => ({ name: '转接', follows: [{ userid: 'seller', createtime: start / 1000, add_way: 202 }] });
  await f.enrich();
  await f.drain();
  assert.equal(f.notices.length, 0);
  assert.equal(f.rows().filter(r => r.kind === 'group_notice').length, 0);
  f.api.get = async () => ({ follow_user: [] });
  await f.s.pollCorp(corp.corp_id);
  await f.s.pollCorp(corp.corp_id);
  assert.equal(f.s.store.getRelation(corp.corp_id, 'contact', 'seller').friend_status, 'active');
});

test('add_way=201/202 内部共享与管理员分配仍同步多维表，但抑制新客进线群通知', async t => {
  // Case 1: pollCorp 扫描到 add_way=202, 201, 16 三个新客户
  const f1 = fixture(t);
  f1.api.get = async path => {
    if (path.endsWith('/get_follow_user_list')) return { follow_user: ['seller'] };
    if (path.endsWith('/list')) return { external_userid: ['ext202', 'ext201', 'ext16'] };
    if (path === '/user/get') return { name: '小陈', main_department: 10 };
    if (path === '/department/get') return { department: { name: '销售一部' } };
    throw new Error('Unexpected WeCom API ' + path);
  };
  f1.api.detail = async externalId => ({
    name: '客户-' + externalId,
    follows: [{
      userid: 'seller',
      createtime: f1.now() / 1000,
      add_way: externalId === 'ext202' ? 202 : externalId === 'ext201' ? 201 : 16,
    }],
  });

  await f1.s.pollCorp(corp.corp_id);
  await f1.drain();

  assert.equal(f1.records.length, 3);
  assert.deepEqual(
    f1.records.map(r => [r.fields.客户, r.fields.从哪来]),
    [
      ['客户-ext202', '管理员/负责人分配'],
      ['客户-ext201', '内部成员共享'],
      ['客户-ext16', '获客链接'],
    ],
  );
  assert.equal(f1.notices.length, 1);
  assert.match(f1.notices[0].text, /客户-ext16/);

  // Case 2: 带部门路由的回调 (needsEnrichment=true) 先挂起等待通知，enrich 后发现 add_way=202 时删除等待通知
  const f2 = fixture(t);
  f2.s.store.upsertCorp({ corpId: corp.corp_id, businessLineRoutesJson: { deptName: { 销售一部: 'oc_department' } } });
  f2.api.detail = async externalId => ({
    name: '转接客户',
    follows: [{ userid: 'seller', createtime: f2.now() / 1000, add_way: 202 }],
  });
  f2.s.store.recordRelationEvent({
    eventKey: 'evt-cb-202', corpId: corp.corp_id, externalId: 'cb202', followUserId: 'seller',
    type: 'added', occurredAt: f2.now(), needsEnrichment: true, hasDepartmentRouting: true,
  });
  assert.equal(f2.rows().filter(r => r.kind === 'group_notice').length, 1);
  await f2.enrich();
  assert.equal(f2.rows().filter(r => r.kind === 'group_notice').length, 0);
  await f2.drain();
  assert.equal(f2.notices.length, 0);
  assert.equal(f2.records.length, 1);
  assert.equal(f2.records[0].fields.从哪来, '管理员/负责人分配');

  // Case 3: 防御兜底 - 已在队列中的未发 group_notice，若账本/payload 为 add_way=202，drain 时取消且不调用飞书发消息
  const f3 = fixture(t);
  f3.record('evt-queued-202', 'added', { externalId: 'legacy202', addWay: 1 });
  f3.db.prepare("UPDATE intake_ledger SET add_way=202 WHERE corp_id=? AND external_userid='legacy202' AND follow_userid='seller'")
    .run(corp.corp_id);
  const msgCallsBefore = f3.calls.filter(c => c.path.endsWith('/im/v1/messages')).length;
  await f3.drain();
  const msgCallsAfter = f3.calls.filter(c => c.path.endsWith('/im/v1/messages')).length;
  assert.equal(msgCallsAfter, msgCallsBefore);
  assert.equal(f3.notices.length, 0);
  const queuedNotice = f3.rows().find(r => r.kind === 'group_notice' && r.external_userid === 'legacy202');
  assert.equal(queuedNotice.status, 'cancelled');
  assert.equal(queuedNotice.last_error, 'suppressed_internal_transfer_add_way');
});

test('Card 2.0 通知卡片与 2026年客户总表 字段别名自适应无重复建列', async t => {
  const prevWorkbenchUrl = process.env.DSH_SALES_WORKBENCH_URL;
  delete process.env.DSH_SALES_WORKBENCH_URL;
  t.after(() => {
    if (prevWorkbenchUrl === undefined) delete process.env.DSH_SALES_WORKBENCH_URL;
    else process.env.DSH_SALES_WORKBENCH_URL = prevWorkbenchUrl;
  });

  // Case 1: 2026年客户总表列名 (客户编号/客户称呼/负责销售/客户来源/渠道活码/加微时间/好友状态/流失时间) 零新建列
  const f = fixture(t);
  f.columns.splice(0, f.columns.length,
    '客户编号', '客户称呼', '负责销售', '接待企微账号', '客户来源', '渠道活码', '加微时间', '好友状态', '流失时间', '备注其他列');
  await f.send('add_external_contact', { extra: '<State>dy_card_01</State>' });
  await f.enrich();
  await f.drain();

  assert.equal(f.calls.filter(c => c.path.endsWith('/fields') && c.method === 'POST').length, 0);
  assert.equal(f.records.length, 1);
  assert.deepEqual(
    [f.records[0].fields.客户称呼, f.records[0].fields.负责销售, f.records[0].fields.接待企微账号,
      f.records[0].fields.客户来源, f.records[0].fields.渠道活码, f.records[0].fields.好友状态],
    ['林女士', 'seller', '小陈', '扫描二维码', 'dy_card_01', '正常'],
  );

  // Case 1b: Card 2.0 added (blue) 结构校验（无首响文案 + 跳转具体客户详情）
  const expectedCustomerId = weComCustomerId(corp.corp_id, 'contact');
  assert.equal(f.records[0].fields.客户编号, expectedCustomerId);
  const addMsg = f.notices[0];
  assert.equal(addMsg.msg_type, 'interactive');
  assert.equal(addMsg.card.schema, '2.0');
  assert.equal(addMsg.card.header.template, 'blue');
  assert.equal(addMsg.card.header.subtitle.content, '按企微接待账号播报 · 请对应账号值班同事及时跟进');
  assert.doesNotMatch(addMsg.card.header.subtitle.content, /首响/);
  assert.match(addMsg.text, /<at id=all><\/at>/);
  assert.match(addMsg.text, /及时跟进/);
  assert.doesNotMatch(addMsg.text, /首响/);
  const buttons = addMsg.card.body.elements.at(-1).columns.map(c => c.elements[0]);
  assert.equal(buttons[0].behaviors[0].default_url, 'https://feishu.cn/base/base?table=tbl&record=rec1');
  assert.match(buttons[0].behaviors[0].default_url, /table=tbl&record=rec1/);
  assert.equal(buttons[1].behaviors[0].default_url, `https://sales.ipcontenthub.com/sales/m/c/${expectedCustomerId}`);

  // Direct buildNoticeCard without customerId or with invalid ID falls back to /sales/m/
  const fallbackCard = buildNoticeCard({ base: 'base', table: 'tbl', externalId: 'ext', enteredAt: f.now() }, 'rec_fallback');
  assert.equal(fallbackCard.body.elements.at(-1).columns[1].elements[0].behaviors[0].default_url, 'https://sales.ipcontenthub.com/sales/m/');
  const invalidIdCard = buildNoticeCard({ base: 'base', table: 'tbl', externalId: 'ext', enteredAt: f.now(), customerId: '..' }, 'rec_invalid');
  assert.equal(invalidIdCard.body.elements.at(-1).columns[1].elements[0].behaviors[0].default_url, 'https://sales.ipcontenthub.com/sales/m/');

  // Case 1c: 删好友后再重加 (re_added -> orange, 企微老客重加) & 更新接待企微账号但保留人工负责销售人名
  f.records[0].fields.负责销售 = '王硕（真实员工名）';
  f.advance(10_000);
  await f.send('del_follow_user');
  await f.drain();
  assert.equal(f.records[0].fields.好友状态, '客户单删');
  assert.equal(f.records[0].fields.流失时间, f.now());
  assert.equal(f.records[0].fields.负责销售, '王硕（真实员工名）');
  assert.equal(f.records[0].fields.接待企微账号, '小陈');

  f.advance(5_000);
  await f.send('add_external_contact', { extra: '<State>dy_card_02</State>' });
  await f.enrich();
  await f.drain();
  const reMsg = f.notices[1];
  assert.equal(reMsg.msg_type, 'interactive');
  assert.equal(reMsg.card.header.template, 'orange');
  assert.equal(reMsg.card.header.title.content, '企微老客重加');

  // Case 2: 历史移交 p.text 仍按 msg_type=text 发送
  f.db.prepare(`INSERT INTO publish_receipts
    (op_key,kind,corp_id,customer_id,external_userid,target_key,idempotency_uuid,next_attempt_at,status,payload_json,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('legacy-handoff-op', 'group_notice', corp.corp_id, 'WECOM-legacy-text', 'legacyExt', 'oc_default',
      'uuid-legacy-handoff', f.now(), 'pending', JSON.stringify({ text: '旧格式保留文本', customerId: 'WECOM-legacy-text' }),
      new Date(f.now()).toISOString());
  await f.drain();
  const legacyMsg = f.notices[2];
  assert.equal(legacyMsg.msg_type, 'text');
  assert.equal(legacyMsg.text, '旧格式保留文本');
});

test('non-empty table without customerId column refuses creating new columns or duplicate rows, and findRecord rejects contradictory total', async t => {
  // Case 1: non-empty table missing 客户编号 column
  const f1 = fixture(t);
  f1.columns.splice(0, f1.columns.length, '客户'); // renamed 客户编号 away
  f1.records.push({ record_id: 'rec_existing', fields: { 客户: '已有老客', 客户ID: 'old-1' } });
  await f1.send('add_external_contact');
  await f1.drain();
  assert.equal(f1.calls.filter(c => c.path.endsWith('/fields') && c.method === 'POST').length, 0);
  assert.equal(f1.calls.filter(c => c.path.endsWith('/records') && c.method === 'POST').length, 0);
  const createRow1 = f1.rows().find(r => r.kind === 'bitable_create');
  assert.match(createRow1.last_error, /缺少客户编号列/);

  // Case 2: empty table missing 客户编号 column probes once, creates columns, and searches/creates normally
  const f2 = fixture(t);
  assert.deepEqual(f2.columns, ['客户']);
  assert.equal(f2.records.length, 0);
  await f2.send('add_external_contact');
  await f2.drain();
  const searchCalls2 = f2.calls.filter(c => c.path.endsWith('/records/search'));
  assert.equal(searchCalls2.some(c => !c.body?.filter && c.query.get('page_size') === '1'), true);
  assert.equal(f2.records.length, 1);

  // Case 3: findRecord rejects contradictory total ({ total: 1, items: [] } and { total: 2, items: [1 item] })
  for (const badSearch of [
    { has_more: false, total: 1, items: [] },
    { has_more: false, total: 2, items: [{ record_id: 'rec_dup', fields: { 客户编号: weComCustomerId(corp.corp_id, 'contact') } }] },
  ]) {
    const f3 = fixture(t);
    f3.columns.push('客户编号');
    f3.controls.searchResponse = () => badSearch;
    await f3.send('add_external_contact');
    await f3.drain();
    assert.equal(f3.records.length, 0);
    assert.equal(f3.calls.filter(c => c.path.endsWith('/records') && c.method === 'POST').length, 0);
    assert.match(f3.rows().find(r => r.kind === 'bitable_create').last_error, /不唯一或不完整/);
  }
});
