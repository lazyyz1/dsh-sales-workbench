import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createHash } from 'node:crypto';
import { createWeComCallback } from '../sales-inbox/wecom-callback.mjs';
import { contactImport } from '../sales-inbox/wecom-contact-api.mjs';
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


test('installed devices always get the company circuit and retired downloads return 410', async () => {
  const routes = createCollectorRoutes();
  const url = 'https://fixture.test/sales/team-api/collector-device';
  const post = body => new Request(url, { method: 'POST', body: JSON.stringify(body) });
  for (const version of [undefined, 2, 4, 5]) {
    const policy = await routes.deviceRoute(post({ action: 'policy', collectorProtocolVersion: version, circuitOpen: true }));
    assert.equal(policy.status, 200);
    const body = await policy.json();
    assert.match(body.circuitReason, /上传聊天截图/);
    assert.equal(body.circuitScope, 'company');
    assert.equal(body.circuitAcknowledged, true);
    assert.equal(body.circuitOpen, true);
    assert.equal(body.enabled, false);
  }
  for (const action of ['begin', 'claim', 'report', 'onboard', 'verify', 'heartbeat']) {
    const res = await routes.deviceRoute(post({ action }));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, 'COLLECTOR_DISABLED');
  }
  assert.equal((await routes.deviceRoute(new Request(url))).status, 410);
  assert.equal((await routes.browserRoute(new Request(url + '?download=1'))).status, 410);
});
