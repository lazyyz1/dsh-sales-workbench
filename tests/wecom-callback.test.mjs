import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createWeComCallback } from '../sales-inbox/wecom-callback.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';

// Tencent's C++ Sample.cpp downloaded from the official callback library page.
// https://developer.work.weixin.qq.com/document/path/90307
const corpId = 'wx5823bf96d3bd56c7';
const callback = { enabled: true, token: 'QDG6eK', encodingAESKey: 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C' };
const timestamp = '1409659589';
const nonce = '263014780';
const origin = 'https://workbench.example/sales/callback/wecom';

function encryptedEvent(xml, recipient = corpId) {
  const key = Buffer.from(callback.encodingAESKey + '=', 'base64');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(Buffer.byteLength(xml));
  const plain = Buffer.concat([Buffer.alloc(16), length, Buffer.from(xml + recipient)]);
  const pad = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  const value = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64');
  const signature = createHash('sha1').update([callback.token, timestamp, nonce, value].sort().join('')).digest('hex');
  return new Request(origin + '?' + new URLSearchParams({ timestamp, nonce, msg_signature: signature }),
    { method: 'POST', body: '<xml><Encrypt><![CDATA[' + value + ']]></Encrypt></xml>' });
}

function receiver(events) {
  return createWeComCallback({ readConfig: () => ({ corpId, intake: { callback } }),
    enqueue: event => events.push(event), now: () => Number(timestamp) * 1000 });
}

test('official WeCom URL verification vector returns the exact decrypted echo', async () => {
  const query = new URLSearchParams({ timestamp, nonce, msg_signature: '5c45ff5e21c57e6ad56bac8758b79b1d9ac89fd3',
    echostr: 'P9nAzCzyDtyTWESHep1vC5X9xho/qYX3Zpb4yKa9SKld1DsH3Iyt3tP3zNdtp+4RPcs8TgAE7OaBO+FZXvnaqQ==' });
  const handle = receiver([]);
  assert.equal(await (await handle(new Request(origin + '?' + query))).text(), '1616140317555161061');
  query.set('nonce', 'changed');
  await assert.rejects(handle(new Request(origin + '?' + query)), { status: 403 });
});

test('gateway admits signed server callbacks independently of browser origin and LAN checks', async t => {
  const url = new URL(origin);
  const events = [];
  const handle = receiver(events);
  let enabled = true;
  const gateway = createSalesGateway({ readConfig: () => ({ origin: url, peers: { check: () => false } }),
    signedCallback: path => enabled && path === url.pathname ? { methods: ['POST'], fetch: handle } : undefined,
    fetchImpl: () => assert.fail('signed callbacks must enter the same process directly') });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  async function send(target, headers) {
    const xml = '<xml><ToUserName>' + corpId + '</ToUserName><CreateTime>' + timestamp +
      '</CreateTime><Event>change_external_contact</Event><ChangeType>transfer_fail</ChangeType>' +
      '<UserID>seller</UserID><ExternalUserID>contact</ExternalUserID></xml>';
    const req = encryptedEvent(xml);
    const body = await req.text();
    return new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: gateway.address().port, method: 'POST',
        path: target + new URL(req.url).search, headers: { host: url.host, ...headers } }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      request.on('error', reject);
      request.end(body);
    });
  }
  assert.equal(await send(url.pathname, { origin: url.origin }), 403);
  assert.equal(await send('/sales/team-api/people', {}), 403);
  assert.equal(await send(url.pathname, {}), 200);
  assert.equal(events.length, 1);
  enabled = false;
  assert.equal(await send(url.pathname, {}), 403);
  assert.equal(events.length, 1);
});

test('WeCom accepts five customer events and three directory events with stable replay keys', async () => {
  const events = [];
  const handle = receiver(events);
  for (const type of ['add_external_contact', 'edit_external_contact', 'del_external_contact', 'del_follow_user',
    'transfer_fail', 'create_user', 'update_user', 'delete_user']) {
    const kind = type.endsWith('_user') && type !== 'del_follow_user' ? 'change_contact' : 'change_external_contact';
    const xml = '<xml><ToUserName>' + corpId + '</ToUserName><CreateTime>' + timestamp + '</CreateTime><Event>' + kind +
      '</Event><ChangeType>' + type + '</ChangeType><UserID>sales</UserID><ExternalUserID>external</ExternalUserID></xml>';
    for (let run = 0; run < 2; run++) assert.equal(await (await handle(encryptedEvent(xml))).text(), 'success');
    assert.equal(events.at(-1).type, type);
    assert.equal(events.at(-1).id, events.at(-2).id);
    await assert.rejects(handle(encryptedEvent(xml, 'another-corp')), { status: 403 });
  }
});
