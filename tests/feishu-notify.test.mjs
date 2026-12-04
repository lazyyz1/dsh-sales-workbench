import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createNotificationServices } from '../sales-inbox/core/notifications.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { buildFeishuNoticeCard, createFeishuNotify, feishuNoticeRecipient } from '../sales-inbox/feishu-notify.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { createFeishuCardCallback } from '../sales-inbox/feishu-card-callback.mjs';

test('Feishu confirmation cards switch between WS callbacks and workbench links with live bot status', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-notify-ws-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let state = 'off', mode = 'ws', legacyCallback;
  const { notices } = createNotificationServices({
    folder, readSyncConfig: () => ({ notify: { bot: { mode }, workbenchUrl: 'https://fixture.test', cardCallback: legacyCallback } }),
    accounts: {}, daily: {}, bot: () => ({ status: () => ({ state }) }),
  });
  const button = (type = 'first-response-5') => notices.callbackCard({ type, lead: 'C-1', body: 'fixture' }, { state: 'waiting' })
    .elements.find(element => element.tag === 'action').actions.find(action => action.text.content === '我已回复');
  for (const disconnected of ['off', 'connecting', 'backoff', 'disconnected']) {
    state = disconnected;
    assert.match(button().url, /^https:\/\/fixture\.test\//);
    assert.equal(button().value, undefined);
  }
  state = 'connected';
  assert.deepEqual(button().value, { action: 'first-response', customerId: 'C-1' });
  assert.equal(button().url, undefined);
  mode = 'https';
  assert.match(button().url, /^https:\/\/fixture\.test\//);
  legacyCallback = { enabled: true, encryptKey: 'fixture', verificationToken: 'fixture' };
  assert.deepEqual(button('assigned').value, { action: 'first-response', customerId: 'C-1' });
});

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
  assert.equal(JSON.parse(update.body.content).header.title.content, '新客已回复 · 用时 2.5 分钟');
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

test('group mentions prefer an app-scoped open ID, safely fall back by unique exact name and refresh cached membership', async () => {
  const people = new Map([
    ['bound', { ...person, name: '同名销售' }],
    ['pending', { name: '新销售', status: 'pending-login', wecom_corp_id: 'wwFixture' }],
    ['dismissed', { name: '新销售', status: 'dismissed', wecom_corp_id: 'wwFixture' }],
    ['outside-group', { ...person, name: '企微销售' }],
    ['unbound', { ...person, feishu_app_id: 'other-app', name: '另一应用销售', wecom_name: '企微销售' }],
    ['ambiguous', { ...person, name: '同名销售' }],
    ['absent', { ...person, name: '暂未进群' }],
    ['foreign', { ...person, name: '新销售', feishu_tenant: 'foreign' }],
  ]);
  let time = 1000;
  let pageCalls = 0;
  let joined = false;
  let denied = false;
  const writes = [];
  const notify = createFeishuNotify({ companyIdentity, now: () => time,
    readConfig: () => ({ corpId: 'wwFixture', notify: { feishu: { appId, appSecret: 'fixture' } } }),
    directory: { get: id => people.has(id) ? { ...people.get(id), id } : undefined,
      feishuOpenIdFor: id => ({ bound: 'ou_bound', 'outside-group': 'ou_missing' })[id] },
    async fetchImpl(url, init) {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
      if (pathname.endsWith('/members')) {
        assert.equal(searchParams.get('member_id_type'), 'open_id');
        assert.equal(searchParams.get('page_size'), '100');
        pageCalls++;
        if (denied) return Response.json({ code: 232011 });
        const member = (member_id, name) => ({ member_id, name });
        return Response.json({ code: 0, data: searchParams.has('page_token') ? { items: [member('ou_same', '同名销售'),
          member('ou_wecom', '企微销售'), ...(joined ? [member('ou_new', '暂未进群')] : [])] } : {
          items: [member('ou_bound', '同名销售'), member('ou_pending', '新销售')], has_more: true, page_token: 'two',
        } });
      }
      assert.ok(init.method === 'POST' || init.method === 'PATCH');
      writes.push({ pathname, receiveType: searchParams.get('receive_id_type'), payload: JSON.parse(init.body) });
      return Response.json({ code: 0, data: { message_id: 'om_test' } });
    } });
  const matches = await notify.resolveGroupMentions('oc_fixture', [...people.keys()]);
  assert.deepEqual(matches.get('bound'), { openId: 'ou_bound', inGroup: true, matchedBy: 'open_id' });
  assert.deepEqual(matches.get('pending'), { openId: 'ou_pending', inGroup: true, matchedBy: 'name' });
  assert.equal(matches.get('dismissed').reason, 'person-unavailable');
  assert.deepEqual(matches.get('outside-group'), { openId: null, inGroup: false, reason: 'not-in-group' });
  assert.deepEqual(matches.get('unbound'), { openId: 'ou_wecom', inGroup: true, matchedBy: 'name' });
  assert.equal(matches.get('ambiguous').reason, 'ambiguous-name');
  assert.equal(matches.get('absent').reason, 'not-in-group');
  assert.equal(matches.get('foreign').reason, 'person-unavailable');
  joined = true;
  assert.equal((await notify.resolveGroupMention('oc_fixture', 'absent')).inGroup, false);
  assert.equal(pageCalls, 2);
  time += 5 * 60000;
  assert.equal((await notify.resolveGroupMention('oc_fixture', 'absent')).openId, 'ou_new');
  assert.equal(pageCalls, 4);

  const drill = await notify.sendTestCard('oc_fixture', 'pending');
  assert.deepEqual(drill, { ok: true, messageId: 'om_test', patched: true, mentioned: true, mentionNote: '已识别当前操作人并 @' });
  assert.equal(writes.length, 2);
  assert.equal(writes[0].receiveType, 'chat_id');
  assert.equal(writes[0].payload.receive_id, 'oc_fixture');
  assert.match(writes[0].payload.content, /【演练】.*ou_pending/);
  assert.match(writes[1].pathname, /om_test$/);
  assert.equal(JSON.parse(writes[1].payload.content).header.template, 'green');
  denied = true;
  notify.invalidateGroupCache();
  assert.equal((await notify.resolveGroupMention('oc_fixture', 'pending')).reason, 'members-unavailable');
  assert.ok(!JSON.stringify(buildFeishuNoticeCard({ title: '提醒', body: '测试', mentions: ['all', 'ou_ok', 'ou_ok'] })).includes('<at id=all>'));
});

test('verified group event persists across reopen, rolls back failed confirms, and rejects conflicts and other members', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'feishu-card-events-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const encryptKey = 'card-event-encryption';
  const verificationToken = 'card-event-verification';
  const timestamp = '1795741200';
  const raw = (id, { actor = 'ou_owner', customerId = 'WECOM-fixture', nonce = 'unique' } = {}) => {
    const body = JSON.stringify({
      schema: '2.0',
      header: { event_id: id, token: verificationToken, app_id: appId, tenant_key: tenantKey, event_type: 'card.action.trigger' },
      event: { token: 'action-token-never-persist', operator: { tenant_key: tenantKey, open_id: actor },
        action: { value: { action: 'first-response', customerId } }, context: { open_message_id: 'om_group' } },
    });
    return new Request('https://sales.example/sales/callback/feishu-card', { body, method: 'POST', headers: {
      'x-lark-request-timestamp': timestamp, 'x-lark-request-nonce': nonce,
      'x-lark-signature': createHash('sha256').update(timestamp + nonce + encryptKey).update(body).digest('hex'),
    } });
  };
  let attempts = 0;
  let fail = true;
  const output = [];
  const handle = () => createFeishuCardCallback({
    readConfig: () => ({ notify: { cardCallback: { enabled: true, encryptKey, verificationToken } } }),
    directory: { resolvePerson: identity => identity.feishuOpenId === 'ou_owner' ? person :
      { ...person, id: 'P-other' } },
    companyIdentity, appId: () => appId, now: () => Number(timestamp) * 1000,
    processEvent: createFeishuCardEvents(storage, { warn: (...args) => output.push(args.join(' ')) }),
    receiptFor: () => ({ recipient: 'oc_group', owner_id: person.id, lead: 'WECOM-fixture',
      type: 'first-response-30', batch: 'takeover-fixture', card_app: appId }),
    confirm(customer, owner, options) {
      attempts++;
      assert.equal(owner, person.id);
      assert.deepEqual(options, { fastClick: true, batch: 'takeover-fixture' });
      const confirmations = storage.doc('fixture-confirmations');
      confirmations.set(customer, (confirmations.get(customer) || 0) + 1);
      return { state: 'replied' };
    },
    cardFor() {
      if (fail) throw new Error('fixture failure before commit');
      return { header: { title: 'replied' } };
    },
  });
  storage.open();
  await assert.rejects(handle()(raw('evt_foreign', { actor: 'ou_other' })), { status: 403 });
  await assert.rejects(handle()(raw('evt_test')), /before commit/);
  assert.equal(storage.doc('fixture-confirmations').get('WECOM-fixture'), undefined);
  assert.equal(storage.read(db => db.prepare('SELECT count(*) AS count FROM feishu_card_events').get().count), 0);
  fail = false;
  const committed = await (await handle()(raw('evt_test'))).json();
  storage.close();
  storage.open();
  assert.deepEqual(await (await handle()(raw('evt_test', { nonce: 'retry' }))).json(), committed);
  await assert.rejects(handle()(raw('evt_test', { customerId: 'WECOM-conflict' })), { status: 409 });
  assert.equal(storage.doc('fixture-confirmations').get('WECOM-fixture'), 1);
  assert.equal(attempts, 2);
  const stored = storage.read(db => db.prepare('SELECT * FROM feishu_card_events').all());
  assert.equal(stored.length, 1);
  assert.equal(stored[0].tenant_key, tenantKey);
  assert.equal(stored[0].app_id, appId);
  assert.match(stored[0].action_hash, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify([stored, output]), /card-event-verification|action-token-never-persist|WECOM-conflict/);
  assert.equal(output.length, 1);
  assert.doesNotMatch(output[0], /evt_test|tenant-fixture|cli_notice/);
});
