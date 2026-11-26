import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { buildFeishuNoticeCard, createFeishuNotify, feishuNoticeRecipient } from '../sales-inbox/feishu-notify.mjs';
import { createFeishuCardCallback } from '../sales-inbox/feishu-card-callback.mjs';

const tenantKey = 'tenant-fixture';
const appId = 'cli_notice';
const companyIdentity = () => ({ tenantKey });
const person = { id: 'P-test', status: 'active', feishu_tenant: tenantKey, feishu_app_id: 'cli_login',
  feishu_open_id: 'ou_login', feishu_union_id: 'on_union', feishu_user_id: 'u-fixture', wecom_user_id: 'wecom-fixture' };

test('verified login retains union and tenant user IDs and resolves a second same-provider application', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'r2-union-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const accounts = createSalesAccounts({ file: join(dir, 'sales-accounts.json') });
  const company = companyIdentity();
  async function login(appId, openId, extra) {
    const result = accounts.loginCompanyFeishu({ ...company, appId, openId, name: '合成销售', ...extra }, company, false);
    return (await result.json()).person.id;
  }
  const id = await login('cli_login', 'ou_login');
  assert.equal(await login('cli_login', 'ou_login', { unionId: 'on_union', userId: 'u-fixture' }), id);
  assert.equal(await login(appId, 'ou_notify', { unionId: 'on_union' }), id);
  const directory = accounts.directory;
  assert.equal(directory.get(id).feishu_union_id, 'on_union');
  assert.equal(directory.get(id).feishu_user_id, 'u-fixture');
  const lookup = directory.feishuOpenIdFor;
  assert.deepEqual(feishuNoticeRecipient(directory.get(id), appId, tenantKey, lookup), { type: 'open_id', id: 'ou_notify' });
  assert.deepEqual(feishuNoticeRecipient(directory.get(id), 'cli_other', tenantKey, lookup), { type: 'union_id', id: 'on_union' });
  assert.deepEqual(feishuNoticeRecipient(directory.get(id), 'cli_other', tenantKey, lookup, true), { type: 'user_id', id: 'u-fixture' });
  assert.equal(feishuNoticeRecipient(directory.get(id), appId, 'elsewhere', lookup), null);
});

test('Feishu sends and patches interactive cards, lists bot groups and resolves a cross-app mention with the tenant token', async () => {
  const calls = [];
  const readConfig = () => ({ notify: { feishu: { appId, appSecret: 'app-secret' } } });
  const notify = createFeishuNotify({ readConfig, companyIdentity, directory: { get: () => person, feishuOpenIdFor: () => undefined },
    async fetchImpl(url, init) {
      const path = new URL(url);
      const body = init.body && JSON.parse(init.body);
      calls.push({ path, method: init.method, body });
      if (path.pathname.endsWith('/tenant_access_token/internal')) {
        assert.deepEqual(body, { app_id: appId, app_secret: 'app-secret' });
        return Response.json({ code: 0, tenant_access_token: 't-notify', expire: 7200 });
      }
      assert.equal(init.headers.authorization, 'Bearer t-notify');
      if (path.pathname.endsWith('/contact/v3/users/on_union')) {
        assert.equal(path.searchParams.get('user_id_type'), 'union_id');
        return Response.json({ code: 0, data: { user: { open_id: 'ou_mention' } } });
      }
      if (path.pathname.endsWith('/im/v1/chats')) return Response.json({ code: 0, data: path.searchParams.has('page_token')
        ? { items: [{ chat_id: 'oc_second', name: '测试二' }], has_more: false } :
          { items: [{ chat_id: 'oc_first', name: '销售首响播报' }], has_more: true, page_token: 'next' } });
      return Response.json({ code: 0, ...(init.method === 'POST' ? { data: { message_id: 'om_fixture' } } : {}) });
    },
  });
  assert.equal(await notify.mentionFor(person.id), 'ou_mention');
  assert.deepEqual((await notify.groups()).map(row => row.id), ['oc_first', 'oc_second']);
  const leadId = 'WECOM-example';
  const base = 'https://office.example';
  const card = buildFeishuNoticeCard({ title: '新客分配', body: '客户样本 · 客户联系', base, leadId, allowReply: true,
    response: { state: 'unknown', reason: 'possible-reply' } });
  const links = card.elements.at(-1).actions;
  assert.equal(links.length, 3);
  assert.equal(new URL(links[1].url).searchParams.get('firstResponse'), 'confirm');
  assert.equal(new URL(links[2].url).searchParams.get('firstResponse'), 'match');
  const message = await notify.send({ type: 'assigned', lead: leadId, batch: 'at', recipient: person.id }, card);
  assert.equal(message, 'om_fixture');
  const send = calls.at(-1);
  assert.equal(send.path.searchParams.get('receive_id_type'), 'union_id');
  assert.equal(send.body.receive_id, 'on_union');
  assert.equal(send.body.msg_type, 'interactive');
  assert.deepEqual(JSON.parse(send.body.content), card);
  assert.equal(send.body.uuid.length, 48);
  const replied = buildFeishuNoticeCard({ title: '新客分配', body: '客户样本', base, leadId,
    response: { state: 'replied', minutes: 2.5, source: 'chat', at: '2026-11-24T12:00:00+08:00' } });
  await notify.update(message, replied);
  const update = calls.at(-1);
  assert.equal(update.path.pathname, '/open-apis/im/v1/messages/om_fixture');
  assert.equal(update.method, 'PATCH');
  assert.equal(JSON.parse(update.body.content).header.title.content, '已首响 · 用时 2.5 分钟');
  assert.equal(JSON.parse(update.body.content).config.update_multi, true);
});

test('Feishu callback verifies encrypted raw bytes, URL challenge, tenant and its original card receipt', async () => {
  const encryptKey = 'fixture-encryption';
  const verificationToken = 'fixture-verification';
  const timestamp = '1795482000';
  const key = createHash('sha256').update(encryptKey).digest();
  const iv = Buffer.alloc(16, 7);
  const encrypt = body => {
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    return JSON.stringify({ encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(body)), cipher.final()]).toString('base64') });
  };
  const lid = 'WECOM-fixture';
  const calls = [];
  const handle = createFeishuCardCallback({
    readConfig: () => ({ notify: { cardCallback: { enabled: true, encryptKey, verificationToken } } }), appId: () => appId,
    companyIdentity, directory: { resolvePerson: options => options.feishuUnionId === 'on_union' ? person : undefined },
    receiptFor: mid => mid === 'om_fixture' ? { lead: lid, type: 'assigned', card_app: appId, recipient: person.id } : undefined,
    confirm: (...args) => calls.push(args), now: () => Number(timestamp) * 1000,
  });
  const data = { schema: '2.0', header: { token: verificationToken, app_id: appId, tenant_key: tenantKey,
    event_type: 'card.action.trigger' }, event: { operator: { tenant_key: tenantKey, open_id: 'ou_in_notify', union_id: 'on_union' },
    action: { value: { action: 'first-response', customerId: lid } }, context: { open_message_id: 'om_fixture' } } };
  function request(body, mode = 'valid') {
    const nonce = 'fixture';
    const signature = createHash('sha256').update(timestamp + nonce + encryptKey).update(body).digest('hex');
    return new Request('https://office.example/sales/callback/feishu-card', { method: 'POST', body,
      headers: mode === 'unsigned' ? {} : { 'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce, 'x-lark-signature': mode === 'valid' ? signature : 'bad' } });
  }
  const challenge = encrypt({ type: 'url_verification', token: verificationToken, challenge: 'echo' });
  assert.deepEqual(await (await handle(request(challenge, 'unsigned'))).json(), { challenge: 'echo' });
  await assert.rejects(handle(request(encrypt(data), 'bad')), { status: 403 });
  await assert.rejects(handle(request(encrypt(data), 'unsigned')), { status: 403 });
  assert.equal((await (await handle(request(encrypt(data)))).json()).toast.type, 'success');
  const bad = structuredClone(data);
  bad.event.context.open_message_id = 'om_other';
  await assert.rejects(handle(request(encrypt(bad))), { status: 403 });
  assert.deepEqual(calls, [[lid, person.id, { intakeOnly: true, fastClick: true }]]);
});
