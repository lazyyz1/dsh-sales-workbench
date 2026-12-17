import { scanFixture } from './fixtures/claim-m1.mjs';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createPeople } from '../sales-inbox/people.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const corpId = 'wwCloudFixture';
const externalId = 'contact';
const callback = { enabled: true, token: 'fixture', encodingAESKey: Buffer.alloc(32, 42).toString('base64').slice(0, -1) };

function newContactCallback(timestamp) {
  const xml = `<xml><ToUserName>${corpId}</ToUserName><CreateTime>${timestamp}</CreateTime><Event>change_external_contact</Event>` +
    `<ChangeType>add_external_contact</ChangeType><UserID>seller</UserID><ExternalUserID>${externalId}</ExternalUserID></xml>`;
  const key = Buffer.from(callback.encodingAESKey, 'base64');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(Buffer.byteLength(xml));
  const plain = Buffer.concat([Buffer.alloc(16), length, Buffer.from(xml + corpId)]);
  const pad = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64');
  const nonce = 'test';
  const signature = createHash('sha1').update([callback.token, String(timestamp), nonce, encrypted].sort().join('')).digest('hex');
  const query = new URLSearchParams({ timestamp, nonce, msg_signature: signature });
  return new Request('https://gateway.example/sales/callback/wecom?' + query,
    { method: 'POST', body: `<xml><Encrypt>${encrypted}</Encrypt></xml>` });
}

test('cloud intake retries until the new table row exists, then sends its link to the new-friend group', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'intake-new-table-'));
  let core;
  t.after(async () => { await core?.stop(); rmSync(folder, { recursive: true, force: true }); });
  const tenantKey = 'fixture-tenant';
  const chatId = 'oc_newFriends';
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({
    corpId, secret: 'fixture-secret-for-wecom', callGapMs: 0, intake: { callback }, notify: { enabled: false },
  }));
  let now = Date.parse('2026-11-24T10:00:00+08:00');
  const timers = new Set();
  const clock = { now: () => now, setInterval(fn) { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn) };
  const recordsPath = '/open-apis/bitable/v1/apps/newBase/tables/tblFollowup';
  const rows = [];
  const messages = [];
  let searches = 0, rejectCreate = false;
  async function fakeFetch(url, init) {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'qyapi.weixin.qq.com') {
      if (pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
      if (pathname.endsWith('/user/get')) return Response.json({ errcode: 0, name: '跟进员工' });
      assert.ok(pathname.endsWith('/externalcontact/get'), pathname);
      return Response.json({ errcode: 0, external_contact: { external_userid: externalId, name: '新客户' },
        follow_user: [{ userid: 'seller', createtime: now / 1000 }] });
    }
    assert.equal(hostname, 'open.feishu.cn');
    if (pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
    if (pathname === recordsPath + '/records/search') {
      searches++;
      if (searches === 1) return Response.json({ code: 1, msg: 'fixture unavailable' }, { status: 503 });
      return Response.json({ code: 0, data: { items: rows, has_more: false } });
    }
    if (pathname === recordsPath + '/fields') return Response.json({ code: 0, data: { has_more: false,
      items: ['客户编号', '客户'].map(field_name => ({ field_name })) } });
    if (pathname === recordsPath + '/records/batch_create') {
      assert.equal(init.method, 'POST');
      if (rejectCreate) return Response.json({ code: 1254302, msg: 'permission denied' });
      const records = JSON.parse(init.body).records.map(({ fields }) => ({ record_id: rows.length ? 'recSecond' : 'recNewCustomer', fields }));
      rows.push(...records);
      return Response.json({ code: 0, data: { records } });
    }
    assert.equal(pathname, '/open-apis/im/v1/messages');
    messages.push(JSON.parse(init.body));
    return Response.json({ code: 0, data: { message_id: 'om_newFriend', chat_id: chatId } });
  }
  core = createWorkbenchCore({ dataDir: folder, fetch: fakeFetch, clock, config: { cloud: true, workerHome: folder,
    env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32), DSH_SALES_FEISHU_APP_ID: 'cli_fixture', DSH_SALES_FEISHU_APP_SECRET: 'fixture' },
    feishuTargets: { tenantKey, groups: { newFriend: chatId }, aiTable: { enabled: true, base: 'newBase', table: 'tblFollowup', at: '18:30' } },
  } });
  await core.start();
  const storage = workbenchFor(folder);
  const id = weComCustomerId(corpId, externalId);
  const uploads = storage.doc('intake-uploads');
  async function tick(name) {
    const index = core.health().scheduler.timers.indexOf(name);
    assert.notEqual(index, -1, name);
    [...timers][index]();
    for (let i = 0; i < 100 && core.health().scheduler.inFlight; i++) await new Promise(setImmediate);
    assert.equal(core.health().scheduler.inFlight, 0);
  }

  await tick('wecom-new-friend'); // Establish the group cutoff before the customer arrives.
  now += 1000;
  const route = core.signedCallback('/sales/callback/wecom');
  assert.equal((await route.fetch(newContactCallback(now / 1000))).status, 200);
  await tick('intake');
  assert.equal(searches, 1);
  assert.equal(uploads.get(id).attempts, 1);
  assert.equal(uploads.get(id).next, now + 60000);

  now += 60000;
  await tick('intake'); // The intake retry is due while basics() is still backing off.
  assert.equal(searches, 1);
  assert.equal(uploads.get(id).attempts, 2);
  assert.equal(uploads.get(id).next, now + 120000);
  assert.notEqual(storage.getCustomer(id).body.feishuSync, '已同步');
  await tick('wecom-new-friend');
  assert.deepEqual(rows, []);
  assert.deepEqual(messages, []);

  now += 120000;
  await tick('intake');
  assert.deepEqual(rows, [{ record_id: 'recNewCustomer', fields: { 客户编号: id, 客户: '新客户' } }]);
  assert.equal(storage.getCustomer(id).body.feishuSync, '已同步');
  assert.equal(uploads.entries().length, 0);
  // 原表已有这条客资。账号未认领时没有可通知的销售，认领后才发送一次。
  await tick('wecom-new-friend');
  assert.equal(messages.length, 0);
  const directory = createPeople(storage, clock.now, undefined, undefined, undefined,
    () => scanFixture(folder, corpId, { seller:[externalId] }, clock.now));
  const employee = directory.login({ tenantKey, appId: 'cli_fixture', openId: 'ou_seller', userId: 'fs-seller', name: '销售' });
  assert.equal(directory.unclaimed(corpId)[0].customerCount, 1);
  assert.throws(()=>directory.previewClaim(corpId,'seller',employee.id,employee.id),{status:409});
  directory.bind(employee.id,{corpId,userId:'seller'});
  const claim = directory.previewClaim(corpId, 'seller', employee.id, employee.id);
  directory.assignUnclaimed(corpId, 'seller', employee.id, employee.id, claim.preview);
  assert.equal(storage.getCustomer(id).body.owner.id, employee.id);
  await tick('wecom-new-friend');
  await tick('wecom-new-friend');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].receive_id, chatId);
  assert.equal(JSON.parse(messages[0].content).text.split('\n').at(-1),
    '查看客资　https://feishu.cn/base/newBase?table=tblFollowup&record=recNewCustomer');
  assert.equal(storage.doc('wecom-new-friend-notices').get(id).status, 'sent');

  const owner = storage.getCustomer(id).body.owner;
  const secondId = weComCustomerId(corpId, 'second');
  storage.insertCustomer({ id: secondId, wecom: { corpId, externalId: 'second' }, name: '第二位客户', owner, events: [] });
  const call = async (path, body) => {
    const response = await core.routes.get(path.split('?')[0])(new Request('http://localhost' + path,
      body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}));
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  rejectCreate = true;
  const pending = await call('/api/sales/wecom-follow', { action: 'sync', id: secondId, actor: owner.id });
  assert.equal(pending.lead.feishuSync, '同步中');
  assert.ok(uploads.get(secondId).next > now);
  rejectCreate = false;
  const detail = await call('/api/sales/daily', { action: 'master-upload', id: secondId });
  assert.equal(detail.configured, true);
  assert.equal(detail.receipt.url, 'https://feishu.cn/base/newBase?table=tblFollowup&record=recSecond');
  const preview = await call('/api/sales/daily?view=customer-fill-preview&id=' + secondId);
  assert.equal(preview.url, detail.receipt.url);
  const followed = await call('/api/sales/wecom-follow', { action: 'sync', id: secondId, actor: owner.id });
  assert.equal(followed.lead.feishuSync, '已同步');
  now += 60000;
  await tick('intake');
  assert.equal(uploads.get(secondId), undefined);
  assert.equal(rows.length, 2);
  assert.equal(messages.length, 1);
});
