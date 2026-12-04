import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createCollectorDevices } from '../sales-inbox/collector-devices.mjs';
import { createIntake } from '../sales-inbox/core/intake.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';

const corpId = 'wwFixture';
const secret = 'fixture-secret-for-wecom';
const callback = { enabled: true, token: 'fixture', encodingAESKey: Buffer.alloc(32, 42).toString('base64').slice(0, -1) };
const cutoff = Date.parse('2026-11-24T10:00:00+08:00');
const stamp = Math.floor(cutoff / 1000);
const name = '客户样本';
const externalId = 'contact';
const leadId = weComCustomerId(corpId, externalId);

function event(type, timestamp, memberId = 'earliest') {
  const directory = ['create_user', 'update_user', 'delete_user'].includes(type);
  const xml = '<xml><ToUserName>' + corpId + '</ToUserName><CreateTime>' + timestamp +
    '</CreateTime><Event>' + (directory ? 'change_contact' : 'change_external_contact') + '</Event><ChangeType>' + type +
    '</ChangeType><UserID>' + memberId + '</UserID>' + (directory ? '<Name>新姓名</Name>' :
      '<ExternalUserID>contact</ExternalUserID><FailReason>customer_refused</FailReason>') + '</xml>';
  const key = Buffer.from(callback.encodingAESKey + '=', 'base64');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(Buffer.byteLength(xml));
  const plain = Buffer.concat([Buffer.alloc(16), length, Buffer.from(xml + corpId)]);
  const pad = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  const value = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64');
  const nonce = 'test';
  const signature = createHash('sha1').update([callback.token, String(timestamp), nonce, value].sort().join('')).digest('hex');
  return new Request('https://gateway.example/sales/callback/wecom?' +
    new URLSearchParams({ timestamp, nonce, msg_signature: signature }), {
    method: 'POST', body: '<xml><Encrypt>' + value + '</Encrypt></xml>',
  });
}

test('callback and worker converge on one customer and immediately try the master row, with durable retry', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'r2-intake-'));
  let core;
  t.after(async () => {
    await core?.stop();
    await (await import('node:fs/promises')).rm(folder, { recursive: true, force: true });
  });
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId, secret, callGapMs: 0, intake: { callback },
    notify: { enabled: false, enabledAt: new Date(cutoff - 1000).toISOString() } }));
  const timers = new Map();
  let now = cutoff;
  const clock = { now: () => now, setInterval: (task, interval) => (timers.set(interval, task), interval),
    clearInterval: interval => timers.delete(interval) };
  const env = { DSH_SALES_CONFIG_KEY: '5'.repeat(64), DSH_SALES_FEISHU_APP_ID: 'cli_fixture', DSH_SALES_FEISHU_APP_SECRET: 'fixture',
    DSH_SALES_FEISHU_BASE_TOKEN: 'base', DSH_SALES_FEISHU_MASTER_TABLE: 'master' };
  let followers = [{ userid: 'other', createtime: stamp + 1 }, { userid: 'earliest', createtime: stamp }];
  let remark = '原备注';
  let writes = 0;
  let fail = true;
  let row;
  let compete;
  const fields = ['客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像',
    '正式评级', '评级建议', '下一步', '计划日期', '最后同步时间'];
  const fakeFetch = async (url, init) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'qyapi.weixin.qq.com') {
      if (pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'wecom-test' });
      if (pathname.endsWith('/user/get')) return Response.json({ errcode: 0, name: '跟进员工' });
      assert.ok(pathname.endsWith('/externalcontact/get'));
      return Response.json({ errcode: 0, external_contact: { external_userid: externalId, name },
        follow_user: followers.map(item => ({ ...item, remark })) });
    }
    assert.equal(hostname, 'open.feishu.cn');
    if (pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'feishu-test', expire: 7200 });
    if (pathname.endsWith('/fields')) return Response.json({ code: 0, data: { has_more: false,
      items: fields.map((field_name, index) => ({ field_name, field_id: 'fld' + index, type: index >= 9 ? 5 : 1 })) } });
    if (pathname.endsWith('/records/search')) return Response.json({ code: 0, data: { has_more: false, items: row ? [row] : [] } });
    assert.ok(pathname.endsWith('/records'));
    writes++;
    if (compete) await compete();
    if (fail) throw Object.assign(new Error('fixture unavailable'), { code: 'ECONNREFUSED' });
    row = { record_id: 'recIntake', fields: JSON.parse(init.body).fields };
    return Response.json({ code: 0, data: { record: row } });
  };
  core = createWorkbenchCore({ dataDir: folder, clock, fetch: fakeFetch,
    config: { env, workerHome: folder, archiveHome: folder, syncDaemon: false, prepareHost: false } });
  core.start();
  const storage = workbenchFor(folder);
  const directory = createSalesAccounts({ storage, now: () => now }).directory;
  const seller = directory.login({ appId: 'cli_fixture', tenantKey: 'fixture', openId: 'ou_seller', userId: 'seller', name: '跟进员工' });
  directory.bind(seller.id, { corpId, userId: 'earliest' });
  const route = core.signedCallback('/sales/callback/wecom');
  const send = async (type, member) => assert.equal((await route.fetch(event(type, Math.floor(now / 1000), member))).status, 200);
  async function run() {
    timers.get(5000)();
    for (let i = 0; core.health().scheduler.inFlight && i < 100; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(core.health().scheduler.inFlight, 0);
  }
  compete = async () => {
    const body = { action: 'wecom-import', corpId, externalId, name, memberId: 'earliest', ownerName: '跟进员工',
      enteredAt: new Date(cutoff).toISOString() };
    const signed = createHash('sha256').update('sales-wecom-import:' + secret).digest('hex');
    const result = await core.routes.get('/sales/api/lead')(new Request('http://worker.example/sales/api/lead', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-sales-pilot': signed }, body: JSON.stringify(body),
    }));
    assert.equal(result.status, 200);
    assert.equal((await result.json()).created, false);
  };
  await send('add_external_contact', 'other');
  await send('add_external_contact', 'other');
  await run();
  assert.equal(writes, 1);
  assert.equal(storage.listCustomers().length, 1);
  assert.equal(storage.getCustomer(leadId).body.wecom.memberId, 'earliest');
  assert.equal(storage.getCustomer(leadId).owner_id, seller.id);
  assert.equal(storage.doc('intake-uploads').get(leadId).attempts, 1);
  assert.equal(storage.doc('wecom-callback-events').entries().length, 1);
  const ledger = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'), { readOnly: true });
  try {
    const rows = ledger.prepare("SELECT status, channel FROM wecom_notifications WHERE type = 'assigned' AND lead = ?").all(leadId);
    assert.deepEqual(rows.map(row => [row.status, row.channel]), [['dry-run', 'feishu']]);
  } finally { ledger.close(); }
  fail = false;
  compete = undefined;
  now += 60000;
  await run();
  assert.equal(writes, 2);
  assert.equal(row.fields['客户 ID'], leadId);
  assert.equal(storage.doc('intake-uploads').entries().length, 0);

  remark = '修改后';
  await send('edit_external_contact');
  await run();
  assert.equal(storage.getCustomer(leadId).body.wecom.remark, remark);
  await send('transfer_fail', 'other');
  await run();
  assert.equal(storage.getCustomer(leadId).body.events[0].type, 'wecom-transfer-failed');
  followers = followers.slice(0, 1);
  await send('del_follow_user');
  await run();
  assert.equal(storage.getCustomer(leadId).body.wecom.memberId, 'other');
  followers = [];
  await send('del_external_contact', 'other');
  await run();
  assert.equal(storage.getCustomer(leadId).body.wecom.removed, true);
  for (const type of ['create_user', 'update_user', 'delete_user']) await send(type, 'directory-user');
  await run();
  assert.equal(directory.list().length, 1);
  assert.equal(directory.unclaimed(corpId).some(a => a.userId === 'directory-user'), true);
});

test('企微删除成员仅撤该号与其设备，员工的公司会话保留且事件幂等', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'r2-intake-offboard-'));
  t.after(() => import('node:fs/promises').then(fs => fs.rm(folder, { recursive: true, force: true })));
  const storage = initializeWorkbench(folder);
  const now = () => cutoff;
  const tenantKey = 'test-tenant';
  const appId = 'cli_fixture';
  const accounts = createSalesAccounts({ storage, now });
  const identity = { appId, tenantKey, openId: 'ou_leaving', name: 'Leaving' };
  const signin = () => accounts.loginCompanyFeishu(identity, { tenantKey }, true);
  const cookie = signin().headers.get('set-cookie').split(';')[0];
  const session = () => accounts.teamSession(cookie, appId, tenantKey);
  const personId = session().person.id;
  accounts.linkWeCom(session(), { corpId, userId: 'leaving' });
  const devices = createCollectorDevices({ storage, directory: accounts.directory, tenant: () => tenantKey,
    corpId: () => corpId, releaseDir: folder, now });
  const makeCode = () => devices.issue(accounts.directory.get(personId));
  const proof = randomBytes(32).toString('base64url');
  const { id } = devices.begin({ code: makeCode(), nonce: proof, name: 'Worker' });
  devices.pairing(id, personId, true);
  const bearer = 'Bearer ' + devices.claim({ id, nonce: proof }).token;
  const unused = makeCode();
  const offboarding = createOffboarding({ storage, accounts, now, tenant: () => tenantKey, appId: () => appId,
    rolesFor: p => ({ sales: p.role }), settings: { get() {} } });
  const intake = createIntake({ storage, now, directory: accounts.directory, offboarding, readSyncConfig: () => ({ corpId, secret, intake: { callback } }),
    fetchImpl: () => assert.fail('directory deletion requires no outbound calls') });
  const route = intake.route('/sales/callback/wecom');
  assert.equal((await route.fetch(event('delete_user', stamp, 'leaving'))).status, 200);
  await intake.tick(() => false);
  assert.equal(accounts.directory.get(personId).status, 'active');
  assert.equal(accounts.directory.wecomAccounts(personId).length, 0);
  assert.equal(session().person.id, personId);
  assert.ok(signin()?.ok);
  assert.deepEqual(offboarding.list().items, []);
  assert.throws(() => devices.authenticate(bearer), { status: 401 });
  assert.throws(() => devices.begin({ code: unused, nonce: proof, name: 'Worker' }), { status: 410 });
  assert.equal((await route.fetch(event('delete_user', stamp, 'leaving'))).status, 200);
  await intake.tick(() => false);
  assert.equal(intake.status().pending, 0);
  const rows = storage.read(db => db.prepare("SELECT * FROM people_events WHERE type = 'wecom-directory-unbind'").all());
  assert.deepEqual(rows.map(row => [row.person_id, JSON.parse(row.detail).userId]), [[personId, 'leaving']]);
});

test('已忽略的企微账号在重复同步后仍隐藏，恢复后保留待认领客户', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'r2-roster-'));
  t.after(() => import('node:fs/promises').then(fs => fs.rm(folder, { recursive: true, force: true })));
  const storage = initializeWorkbench(folder);
  const now = () => cutoff;
  const accounts = createSalesAccounts({ storage, now });
  const directory = accounts.directory;
  const offboarding = createOffboarding({ storage, accounts, now, tenant: () => 'fixture', appId: () => 'cli_fixture' });
  const intake = createIntake({ storage, now, directory, offboarding,
    readSyncConfig: () => ({ corpId, secret, intake: { callback } }),
    fetchImpl: () => assert.fail('通讯录回调不需要访问外部服务') });
  async function sync(type, offset = 0) {
    const response = await intake.route('/sales/callback/wecom').fetch(event(type, stamp + offset, 'roster-user'));
    assert.equal(response.status, 200);
    await intake.tick(() => false);
    assert.equal(intake.status().pending, 0);
  }
  await sync('create_user');
  const original = directory.leadOwner(corpId, 'roster-user', '新姓名');
  storage.insertCustomer({ id: leadId, name, owner: { id: original.id, name: original.name } });
  directory.ignoreUnclaimed(corpId, 'roster-user', 'P-admin');
  await sync('update_user', 1);
  await sync('create_user', 2);
  const reopened = createSalesAccounts({ storage, now });
  assert.deepEqual(reopened.members(), []);
  assert.deepEqual(reopened.mappedMembers(), []);
  assert.deepEqual(reopened.directory.unclaimed(corpId), []);
  assert.equal(directory.bindingOwner(corpId, 'roster-user'), undefined);
  assert.equal(storage.getCustomer(leadId).owner_id, original.id);
  directory.restoreUnclaimed(corpId, 'roster-user', 'P-admin');
  assert.deepEqual(directory.unclaimed(corpId).map(a => [a.userId, a.customerCount]), [['roster-user', 1]]);
  const events = storage.read(db => db.prepare(`SELECT type, actor_id FROM people_events
    WHERE type IN ('wecom-ignore','wecom-restore') ORDER BY id`).all());
  assert.deepEqual(events.map(row => [row.type, row.actor_id]), [['wecom-ignore','P-admin'], ['wecom-restore','P-admin']]);
  await sync('delete_user', 3);
  assert.deepEqual(accounts.members(), []);
});
