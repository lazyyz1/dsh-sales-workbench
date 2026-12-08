import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createArchiveServices } from '../sales-inbox/core/archive.mjs';
import { createCollectorAssistant } from '../sales-inbox/collector/assistant.mjs';
import { createEmployeeCollectionStatus } from '../sales-inbox/employee-collection-status.mjs';
import { createCipheriv, createHash } from 'node:crypto';
import { createWeComCallback } from '../sales-inbox/wecom-callback.mjs';
import { contactImport } from '../sales-inbox/wecom-contact-api.mjs';
import { collectorDeviceProtocolVersion, collectorProtocolVersion, disabledCollector, normalInterval, normalizeCollectorSettings } from '../sales-inbox/collector/protocol.mjs';
import { createCollectionSchedule } from '../sales-inbox/collector/schedule.mjs';
import { createCollectorRoutes } from '../sales-inbox/core/collector-routes.mjs';

const corpId = 'wx123';
const occurred = 1700000000;
const key = Buffer.alloc(32, 1);
const callback = { enabled: true, token: 'test', encodingAESKey: key.toString('base64').slice(0, -1) };

function signedEvent(type, fields) {
  const xml = Buffer.from(`<xml><ToUserName>${corpId}</ToUserName><CreateTime>${occurred}</CreateTime>` +
    `<Event>change_external_contact</Event><ChangeType>${type}</ChangeType>` +
    `<UserID>seller</UserID><ExternalUserID>customer</ExternalUserID>${fields}</xml>`);
  const prefix = Buffer.alloc(20);
  prefix.writeUInt32BE(xml.length, 16);
  const plain = Buffer.concat([prefix, xml, Buffer.from(corpId)]);
  const pad = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.update(Buffer.alloc(pad, pad)), cipher.final()]).toString('base64');
  const timestamp = String(occurred);
  const nonce = '123';
  const signature = createHash('sha1').update([callback.token, timestamp, nonce, encrypted].sort().join('')).digest('hex');
  const query = new URLSearchParams({ timestamp, nonce, msg_signature: signature });
  return new Request('https://workbench.example/callback?' + query, { method: 'POST', body: `<xml><Encrypt>${encrypted}</Encrypt></xml>` });
}

test('signed callbacks preserve the legacy event and replay key, and carry Source and State when present', async () => {
  const events = [];
  const receive = createWeComCallback({ readConfig: () => ({ corpId, intake: { callback } }),
    now: () => occurred * 1000, enqueue: event => events.push(event) });
  async function deliver(type, fields = '') {
    assert.equal(await (await receive(signedEvent(type, fields))).text(), 'success');
    return events.at(-1);
  }
  const type = 'add_external_contact';
  const id = createHash('sha256').update(JSON.stringify([corpId, type, occurred, 'seller', 'customer', null, null, null])).digest('hex');
  assert.deepEqual(await deliver(type), { id, corpId, type, occurred, externalId: 'customer', memberId: 'seller',
    newMemberId: undefined, name: undefined, reason: undefined });
  const add = await deliver(type, '<State>campaign</State>');
  assert.equal(add.state, 'campaign');
  assert.equal(Object.hasOwn(add, 'source'), false);
  assert.notEqual(add.id, id);
  assert.equal((await deliver(type, '<State>campaign</State>')).id, add.id);
  assert.notEqual((await deliver(type, '<State>other</State>')).id, add.id);
  const del = await deliver('del_external_contact', '<Source><![CDATA[DELETE_BY_TRANSFER]]></Source>');
  assert.equal(del.source, 'DELETE_BY_TRANSFER');
  assert.equal(Object.hasOwn(del, 'state'), false);
});

test('contact import and matching clues only add a nonblank string state', () => {
  const contact = { name: '客户', corpName: '公司' };
  const first = { userid: 'seller', remark: '备注', createtime: occurred, add_way: 3 };
  const expected = { action: 'wecom-import', corpId, externalId: 'external', name: contact.name, memberId: first.userid,
    ownerName: '销售', enteredAt: '2023-11-14T22:13:20.000Z', addWay: 3, backfill: false,
    matchingClues: { name: contact.name, corpName: contact.corpName, remark: first.remark, description: undefined,
      remark_corp_name: undefined, remark_mobiles: undefined, createtime: occurred } };
  for (const fields of [{}, { state: '  ' }, { state: 42 }]) {
    assert.deepEqual(contactImport(corpId, 'external', contact, { ...first, ...fields }, '销售'), expected);
  }
  assert.deepEqual(contactImport(corpId, 'external', contact, { ...first, state: '  campaign  ' }, '销售', true),
    { ...expected, backfill: true, state: 'campaign', matchingClues: { ...expected.matchingClues, state: 'campaign' } });
});

test('only explicit false disables desktop collection', () => {
  assert.equal(normalizeCollectorSettings().enabled, true);
  assert.equal(normalizeCollectorSettings({ collector: { enabled: false } }).enabled, false);
  assert.equal(normalizeCollectorSettings({ collector: { enabled: 0 } }).enabled, true);
});

const person = { id: 'seller' };
const row = { tenant: 'tenant', manualCollection: { id: 'pending' } };
const auth = { row, person };
const deviceUrl = 'https://workbench.example/sales/team-api/collector-device';
function post(action, fields = {}, url = deviceUrl) {
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
    body: JSON.stringify({ collectorProtocolVersion: collectorDeviceProtocolVersion, action, ...fields }) });
}
function fixture(collector, devices = {}) {
  return createCollectorRoutes({ readSyncConfig: () => ({ collector }), ownedLeadsFor: () => [],
    devices: { authenticate(header) { assert.equal(header, 'Bearer test'); return auth; },
      manualSyncRequested: () => true, accountSyncRequested: () => false, ...devices } });
}
async function expectDisabled(response) {
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: 'COLLECTOR_DISABLED', error: '公司已停用桌面采集' });
}

test('disabled v4 devices can pair, check for updates and heartbeat while their scheduler stays idle', async () => {
  let heartbeats = 0;
  const routes = fixture({ enabled: false }, {
    begin: () => ({ id: 'paired' }), claim: () => ({ token: 'paired-token' }),
    update: (version, release) => Response.json({ version, release }),
    heartbeat(device, interval, supported) {
      assert.equal(device, auth);
      assert.equal(interval, normalInterval);
      assert.equal(supported, true);
      heartbeats++;
      return row;
    },
  });
  const update = await routes.deviceRoute(new Request(deviceUrl + '?version=4.0.0&release=stable', { headers: { authorization: 'Bearer test' } }));
  assert.deepEqual(await update.json(), { version: '4.0.0', release: 'stable' });
  assert.deepEqual(await (await routes.deviceRoute(post('begin'))).json(), { id: 'paired' });
  assert.deepEqual(await (await routes.deviceRoute(post('claim'))).json(), { token: 'paired-token' });
  const schedule = createCollectionSchedule({
    async policy() {
      const response = await routes.deviceRoute(post('policy'));
      assert.equal(response.status, 200);
      const policy = await response.json();
      assert.equal(policy.enabled, false);
      assert.equal(policy.backfill, false);
      assert.equal(policy.circuitOpen, true);
      assert.equal(policy.circuitScope, 'company');
      assert.equal(policy.circuitReason, disabledCollector.error);
      assert.equal(Object.hasOwn(policy, 'syncNow'), false);
      assert.equal(Object.hasOwn(policy, 'manualRunId'), false);
      return policy;
    },
    collect: () => assert.fail('disabled v4 scheduler started collection'),
    unavailable: error => { throw error; },
  });
  await schedule.run();
  await schedule.run(true);
  assert.equal(heartbeats, 2);
});

test('disabled routes reject device uploads, legacy reads and manual retries before dispatch', async () => {
  const routes = fixture({ enabled: false });
  for (const action of ['onboard', 'verify', 'report']) {
    for (const collectorProtocolVersion of [3, 4]) {
      await expectDisabled(await routes.deviceRoute(post(action, { collectorProtocolVersion, payload: { action: 'batch' } })));
    }
  }
  for (const version of [null, '3', '4']) await expectDisabled(routes.legacyReadRejection('tenant', version));
  for (const action of ['request-sync', 'trust-device-account', 'approve-wecom-version', 'reset-circuit']) {
    const request = post(action, { id: 'pc', retry: true }, 'https://workbench.example/sales/team-api/collector');
    await expectDisabled(await routes.browserRoute(request, person, 'session', undefined, true));
  }
});

test('default and explicitly enabled policies preserve the v4 response and deliver pending manual work', async () => {
  const collector = {};
  const routes = fixture(collector, { heartbeat: () => row, circuitStatus: () => ({ circuitOpen: false }),
    globalBreakerFor: () => null, report: () => Response.json({ ok: true }) });
  for (const enabled of [undefined, false, true]) {
    collector.enabled = enabled;
    const policy = await (await routes.deviceRoute(post('policy'))).json();
    if (enabled === false) {
      assert.equal(policy.circuitOpen, true);
      continue;
    }
    assert.deepEqual(policy, { interval: normalInterval, mode: 'daily_once', dailyAt: '18:30', catchupMissedDay: true,
      circuitBreakerEnabled: true, backfill: true, circuitOpen: false, syncNow: true, manualRunId: 'pending' });
    assert.equal(routes.legacyReadRejection('tenant', '4'), undefined);
    assert.deepEqual(await (await routes.deviceRoute(post('report'))).json(), { ok: true });
  }
});

test('an onboard batch rechecks company policy before writing', async () => {
  const config = { collector: {} };
  const device = { person, row: { ...row, verifiedState: true, verifiedUntil: 100, verifiedSource: 'pc' },
    actor: { assertCurrent: () => device } };
  const payload = { action: 'batch', source: 'pc', collectorProtocolVersion };
  let writes = 0;
  let disableBeforeWrite = false;
  const routes = createCollectorRoutes({ devices: { authenticate: () => device }, readSyncConfig: () => config,
    now: () => 1, localWeCom: { async onboard(request, actor) {
      assert.deepEqual(await request.json(), payload);
      if (disableBeforeWrite) config.collector.enabled = false;
      actor.assertCurrent();
      writes++;
      return Response.json({ ok: true });
    } } });
  assert.equal((await routes.deviceRoute(post('onboard', { payload }))).status, 200);
  disableBeforeWrite = true;
  await assert.rejects(routes.deviceRoute(post('onboard', { payload })),
    { status: 409, code: disabledCollector.code, message: disabledCollector.error });
  assert.equal(writes, 1);
});

test('disabled legacy cookie reads, imports, collection reports and archive actions refuse collection', async t => {
  const root = mkdtempSync(join(tmpdir(), 'collector-disabled-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const isCollectorEnabled = () => false;
  const expected = { code: 'COLLECTOR_DISABLED', error: '本机企微采集已停用' };
  const local = createLocalWeComChats(root, { isCollectorEnabled });
  const actor = { tenant: 'company', employee: 'seller', owner: 'seller' };
  const confirm = () => post('confirm', { source: 'a'.repeat(64) });
  const status = createEmployeeCollectionStatus(root, { isCollectorEnabled });
  const archive = createArchiveServices({ isCollectorEnabled, fetchImpl: () => assert.fail('collection started') });
  for (const response of [await local.onboard(confirm(), actor), await local.onboard(new Request(deviceUrl), actor),
    await local.receive(confirm(), actor), await status.receive(confirm(), actor),
    await archive.handleAction({ action: 'archive-collect' })]) {
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), expected);
  }
  assert.deepEqual(await archive.collectLeadChanges([]), { disabled: true, status: 409, ...expected });
  let checks = 0;
  const race = createLocalWeComChats(root, { isCollectorEnabled: () => ++checks === 1 });
  assert.equal((await race.onboard(confirm(), actor)).status, 409);
  const enabled = createLocalWeComChats(root);
  assert.deepEqual(await (await enabled.onboard(new Request(deviceUrl), actor)).json(), { source: null });
});

test('manual archive collection and chat sync stop during service readiness before any collection POST', async () => {
  for (const action of ['archive-collect', 'sync']) {
    let enabled = true;
    const requests = [];
    const archive = createArchiveServices({ isCollectorEnabled: () => enabled, localChatSources: () => [],
      async fetchImpl(url, init) {
        requests.push([url, init.method ?? 'GET']);
        enabled = false;
        return Response.json({});
      } });
    if (action === 'sync') {
      const res = await archive.collectLeadChanges([]);
      assert.deepEqual([res.status, res.code], [409, 'COLLECTOR_DISABLED']);
    } else {
      const res = await archive.handleAction({ action });
      assert.deepEqual([res.status, (await res.json()).code], [409, 'COLLECTOR_DISABLED']);
    }
    assert.deepEqual(requests, [['http://127.0.0.1:9812/api/v1/health', 'GET']]);
  }
});

test('unupgraded v4 persists the circuit receipt once and disabled business reports stay rejected', async () => {
  const routes = fixture({ enabled: false }, { heartbeat: () => row });
  let reported = false, reports = 0;
  const body = { state: 'circuit-open', circuitBreaker: { tripped: true, reported: false, resetSeq: 0 },
    uploaded: 0, pendingClaim: 0, pendingRepair: 0, reviewRequired: false };
  for (let heartbeat = 0; heartbeat < 2; heartbeat++) {
    const policy = await (await routes.deviceRoute(post('policy'))).json();
    if (policy.circuitOpen && !reported) {
      reports++;
      const res = await routes.deviceRoute(post('report', body));
      assert.equal(res.status, 200);
      const receipt = await res.json();
      assert.deepEqual(receipt, { ok: true, enabled: false, circuitOpen: true, circuitAcknowledged: true, disabled: true });
      reported = receipt.ok;
    }
  }
  assert.equal(reports, 1);
  for (const invalid of [{ state: 'ok' }, { state: 'busy' }, { state: 'idle' }, { state: 'archive-start-failed' },
    { uploaded: 1 }, { firstBackfill: {} }, { messages: [] }, { payload: {} }, { circuitBreaker: { tripped: false } },
    { circuitBreaker: { tripped: true, messages: [] } }]) {
    await expectDisabled(await routes.deviceRoute(post('report', { ...body, ...invalid })));
  }
});

test('real tripped assistant heartbeats acknowledge a disabled v4 policy without sending reports', async t => {
  const root = mkdtempSync(join(tmpdir(), 'collector-heartbeat-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const routes = fixture({ enabled: false }, { heartbeat: () => row });
  const actions = [];
  const device = { origin: 'https://workbench.example', token: 'test', circuitBreaker: { tripped: true, reported: false } };
  const assistant = createCollectorAssistant({ root, archiveHome: root, device, storage: { async write() {} },
    async fetchImpl(url, init) {
      const body = JSON.parse(init.body);
      actions.push(body.action);
      const response = await routes.deviceRoute(new Request(url, init));
      const policy = await response.clone().json();
      assert.equal(body.circuitOpen, true);
      assert.equal(policy.circuitAcknowledged, true);
      assert.equal(policy.syncNow, undefined);
      return response;
    },
  });
  await assistant.heartbeat();
  await assistant.heartbeat();
  assert.deepEqual(actions, ['policy', 'policy']);
  assert.equal(assistant.status, 'circuit-open');
});
