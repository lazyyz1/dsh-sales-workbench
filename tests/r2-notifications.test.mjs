import assert from 'node:assert/strict';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { createEmployeeCollectionStatus } from '../sales-inbox/employee-collection-status.mjs';
import { prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { createFeishuNotify } from '../sales-inbox/feishu-notify.mjs';

const day = '2026-11-24';
const start = Date.parse(day + 'T09:00:00+08:00');
const iso = epoch => new Date(epoch).toISOString();
const tenantKey = 'tenant-test';
const corpId = 'wwFixture';
const appId = 'cli_test';
const env = { DSH_SALES_FEISHU_APP_ID: appId, DSH_SALES_FEISHU_APP_SECRET: 'fake-app-secret' };
const workbenchUrl = 'https://workbench.example';

function folderFor(t, stop = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'r2-notify-'));
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
function platform() {
  const requests = [];
  const outgoing = [];
  const edits = [];
  let patchFailures = 0;
  return { requests, outgoing, edits, failNextPatch: () => patchFailures++, async fetch(url, init) {
    const { pathname, origin, searchParams } = new URL(url);
    assert.equal(origin, 'https://open.feishu.cn');
    requests.push(pathname);
    if (pathname.endsWith('/tenant_access_token/internal')) {
      return Response.json({ code: 0, tenant_access_token: 'fake-tenant', expire: 7200 });
    }
    assert.equal(init.headers.authorization, 'Bearer fake-tenant');
    if (pathname.endsWith('/im/v1/chats')) {
      return Response.json({ code: 0, data: { items: [{ chat_id: 'oc_first_response', name: '销售首响播报' }], has_more: false } });
    }
    const body = JSON.parse(init.body);
    const card = JSON.parse(body.content);
    if (init.method === 'PATCH') {
      if (patchFailures > 0) {
        patchFailures--;
        throw Object.assign(new Error('连接中断'), { code: 'ECONNREFUSED' });
      }
      edits.push({ id: pathname.split('/').at(-1), card });
      return Response.json({ code: 0 });
    }
    assert.equal(pathname, '/open-apis/im/v1/messages');
    const id = 'om_' + (outgoing.length + 1);
    outgoing.push({ id, to: body.receive_id, type: searchParams.get('receive_id_type'), card, uuid: body.uuid });
    return Response.json({ code: 0, data: { message_id: id } });
  } };
}

async function setup(t) {
  let core;
  const folder = folderFor(t, () => core?.stop());
  const fake = platform();
  let now = start - 12 * 3600000;
  const timers = new Map();
  const clock = { now: () => now, setInterval: (fn, ms) => (timers.set(ms, fn), ms),
    clearInterval: ms => timers.delete(ms) };
  const configPath = join(folder, 'wecom-sync.config.json');
  writeFileSync(configPath, JSON.stringify({ corpId, notify: { enabled: false, workbenchUrl, workHours: '09:00-21:00' } }));
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  let accounts;
  core = createWorkbenchCore({ dataDir: folder, clock, fetch: fake.fetch, config: {
    workerHome: folder, archiveHome: folder, env, prepareHost: false, syncDaemon: false,
    createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; },
  } });
  const storage = workbenchFor(folder);
  async function login(name) {
    const openId = 'ou_' + name;
    const company = { tenantKey };
    const result = accounts.loginCompanyFeishu({ ...company, appId, openId, name }, company, false);
    const { person } = await result.json();
    const cookie = result.headers.get('set-cookie').split(';')[0];
    const session = () => accounts.teamSession(cookie, appId, tenantKey);
    accounts.linkWeCom(session(), { corpId, userId: name });
    return { ...person, cookie, session };
  }
  const alice = await login('alice');
  const adminA = await login('adminA');
  const adminB = await login('adminB');
  const inactive = await login('inactive');
  accounts.setTeamOwner(adminA.id, appId, tenantKey);
  accounts.manage(adminA.session(), adminB.id, 'role', 'admin');
  accounts.manage(adminA.session(), inactive.id, 'role', 'admin');
  accounts.manage(adminA.session(), inactive.id, 'disable');
  core.start();
  const team = (user, path, body) => core.routes.get('/sales/team-api')(new Request(workbenchUrl + '/sales/team-api/' + path, {
    headers: { cookie: user.cookie, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }));
  async function tick(epoch) {
    now = epoch;
    timers.get(15000)();
    for (let i = 0; core.health().scheduler.inFlight && i < 150; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(core.health().scheduler.inFlight, 0);
  }
  const collection = createEmployeeCollectionStatus(folder, { now: () => now });
  async function fresh(minutes) {
    now = start + minutes * 60000;
    const response = await collection.receive(new Request(workbenchUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'success', reason: '', workHours: '08:30-21:30', uploaded: 0, pendingClaim: 0, evidenceCutoffAt: now }) }),
    { tenant: tenantKey, employee: alice.id, owner: alice.id, name: alice.name });
    assert.equal(response.status, 200);
  }
  function add(name, entered, { backfill = false, matched = false } = {}) {
    const lead = prepareWeComImport({ corpId, externalId: name, name, memberId: 'alice', ownerName: 'Alice',
      enteredAt: iso(entered), addWay: 1, backfill }, iso(now), null, RequestError, () => ({ id: alice.id, name: alice.name }));
    storage.insertCustomer(lead);
    if (matched) {
      const db = openLocalWeComDatabase(storage.filename);
      try { db.prepare("INSERT INTO local_chats VALUES (?, ?, ?)").run(alice.id, lead.id, 'source-' + name); }
      finally { db.close(); }
    }
    return lead;
  }
  return { ...fake, folder, core, storage, configPath, alice, adminA, login, team, tick, fresh, add,
    setNow: at => { now = at; } };
}

test('default Feishu escalation defers off-hours, uses the selected group and both active admins, then patches every card', async t => {
  const test = await setup(t);
  let { alice, adminA } = test;
  const { team, tick, fresh, add, outgoing, edits } = test;
  const save = { enabled: true, channel: 'feishu', chatId: 'oc_first_response' };
  assert.equal((await team(alice, 'notify-settings', save)).status, 403);
  assert.equal((await (await team(adminA, 'notify-settings')).json()).channel, 'feishu');
  assert.deepEqual((await (await team(adminA, 'notify-settings?view=groups')).json()).groups,
    [{ id: 'oc_first_response', name: '销售首响播报' }]);
  const result = await team(adminA, 'notify-settings', save);
  assert.equal(result.status, 200);
  const enabledAt = (await result.json()).enabledAt;
  const overnight = add('overnight', start - 9 * 3600000, { matched: true });
  add('historical', start - 48 * 3600000, { matched: true });
  add('backfill', start - 8 * 3600000, { backfill: true, matched: true });
  await tick(start - 1);
  assert.equal(outgoing.length, 0);
  for (const [minute, receivers] of [[0, ['ou_alice']], [4, []], [5, ['ou_alice']], [15, ['oc_first_response']],
    [30, ['ou_adminA', 'ou_adminB']], [31, []]]) {
    const previous = outgoing.length;
    await fresh(minute);
    await tick(start + minute * 60000);
    const delivered = outgoing.slice(previous);
    assert.deepEqual(delivered.map(row => row.to), receivers);
    if ([5, 15, 30].includes(minute)) for (const row of delivered) {
      assert.match(row.card.header.title.content, new RegExp('首响.*' + minute + ' 分钟'));
      assert.match(row.card.elements[0].text.content, new RegExp('已达 ' + minute + ' 个工作分钟'));
      assert.ok(!JSON.stringify(row.card).includes('undefined'));
    }
  }
  assert.equal(new Set(outgoing.map(item => item.uuid)).size, 5);
  const group = outgoing.find(row => row.type === 'chat_id');
  assert.equal(group.card.elements.find(row => row.tag === 'markdown').content, '<at id=ou_alice></at>');
  const link = outgoing[0].card.elements.at(-1).actions[1].url;
  assert.equal(new URL(link).searchParams.get('customer'), overnight.id);
  assert.match(outgoing[0].card.elements[0].text.content, /overnight.*企微扫码/);
  alice = await test.login('alice');
  adminA = await test.login('adminA');
  const confirm = await team(alice, 'first-response', { customerId: overnight.id });
  assert.equal(confirm.status, 200, await confirm.clone().text());
  assert.equal((await confirm.json()).firstResponse.source, 'manual');
  test.failNextPatch();
  await tick(start + 31 * 60000);
  assert.equal(edits.length, 4);
  await tick(start + 32 * 60000);
  await tick(start + 35 * 60000);
  assert.deepEqual(edits.map(item => item.id).sort(), outgoing.map(item => item.id).sort());
  assert.ok(edits.every(item => item.card.header.title.content === '已首响 · 用时 31 工作分钟'));
  assert.equal(outgoing.length, 5);
  const ledger = await (await team(adminA, 'notification-status')).json();
  assert.equal(ledger.notifications.recent.filter(row => row.channel === 'feishu' && row.status === 'sent').length, 5);
  assert.deepEqual(ledger.intake.uploads, { pending: 0, recent: [] });
  const confirmed = await (await team(alice, 'daily?view=personnel-preview')).json();
  assert.equal(confirmed.firstResponse[0].overdue, 1);
  assert.equal((await (await team(adminA, 'notify-settings', { ...save, enabled: false })).json()).enabledAt, enabledAt);
  assert.equal((await (await team(adminA, 'notify-settings', save)).json()).enabledAt, enabledAt);
  assert.equal(createWorkbenchConfig(test.folder, { readOnly: true }).get('worker').notify.enabledAt, enabledAt);
});

test('unknown possible reply gets only the first card and a reply before escalation cancels all later tiers', async t => {
  const test = await setup(t);
  const { folder, team, adminA, alice, storage, add, tick, fresh, outgoing, edits } = test;
  assert.equal((await team(adminA, 'notify-settings', { enabled: true, channel: 'feishu', chatId: 'oc_first_response' })).status, 200);
  const unknown = add('unmatched', start);
  const waiting = add('quick', start, { matched: true });
  const db = openLocalWeComDatabase(storage.filename);
  try {
    db.prepare("INSERT INTO employee_chat_claims (id, tenant, source, conversation, name, owner, owner_name, external_id, participant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run('claim-' + 'a'.repeat(64), tenantKey, 'source', 'conversation', '合成会话', alice.id, 'Alice', '', '');
    db.prepare("INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, 'outgoing', ?)")
      .run(alice.id, 'claim-' + 'a'.repeat(64), 'message', iso(start), '您好');
  } finally { db.close(); }
  await fresh(0);
  await tick(start);
  assert.equal(outgoing.length, 2);
  const mayHaveReplied = outgoing.find(item => item.card.elements[0].text.content.startsWith(unknown.name));
  assert.ok(mayHaveReplied.card.elements[0].text.content.includes('可能已回复（待匹配）'));
  assert.equal(new URL(mayHaveReplied.card.elements.at(-1).actions[2].url).searchParams.get('firstResponse'), 'match');
  await fresh(3);
  const confirmation = await team(await test.login('alice'), 'first-response', { customerId: waiting.id });
  assert.equal(confirmation.status, 200, await confirmation.text());
  await fresh(35);
  await tick(start + 35 * 60000);
  assert.equal(outgoing.length, 2);
  assert.equal(edits.length, 1);
  const read = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'), { readOnly: true });
  try { assert.equal(read.prepare('SELECT count(*) count FROM first_response_timeouts').get().count, 0); }
  finally { read.close(); }
});

test('due, overdue, daily-review, collection and handoff use Feishu by default and dry-run never fetches', async t => {
  const folder = folderFor(t);
  const fake = platform();
  const seller = { id: 'P-alice', name: 'Alice' };
  const admin = { id: 'P-admin', name: 'Admin' };
  const people = new Map([seller, admin].map(person => [person.id, { ...person, status: 'active', feishu_tenant: tenantKey,
    feishu_app_id: appId, feishu_open_id: 'ou_' + person.name }]));
  const lead = { id: 'WECOM-fixture', owner: seller, name: '合成客户', enteredAt: iso(start), wecom: { externalId: 'test' },
    events: [{ id: 'handoff', type: 'handoff', toOwner: seller }], nextAt: '2026-11-23' };
  const now = () => start + 11 * 3600000 + 45 * 60000;
  let config = { notify: { enabled: false, workbenchUrl }, daily: { autoUpload: true } };
  const feishu = createFeishuNotify({ readConfig: () => config, env, companyIdentity: () => ({ tenantKey }), now,
    fetchImpl: fake.fetch, directory: { get: id => people.get(id), feishuOpenIdFor: () => null } });
  const create = () => createNotifications({ folder, readConfig: () => config, loadLeads: () => [lead], feishu, now,
    fetchImpl: () => assert.fail('optional WeCom transport was called'), peopleFor: () => [seller, admin],
    recipients: { admins: () => [admin.id] },
    collectionEmployees: () => [{ tenant: tenantKey, employeeId: seller.id, ownerId: seller.id, freshness: 'stale' }],
    dailyReviewRows: () => [{ id: seller.id, hasBusiness: true, automaticallyCounted: 1, needsConfirmation: 1 }],
    overdueDailyRows: () => [{ name: seller.name, needsConfirmation: 1 }] });
  await create().tick();
  assert.deepEqual(fake.requests, []);
  assert.ok(create().status().recent.every(row => row.status === 'dry-run' && row.channel === 'feishu'));
  rmSync(join(folder, 'wecom-notifications.sqlite'));
  config = { ...config, notify: { ...config.notify, enabled: true } };
  await create().tick();
  await create().tick();
  assert.deepEqual(fake.outgoing.map(row => row.card.header.title.content).sort(),
    ['今日到期汇总', '逾期汇总', '昨日日报逾期汇总', '日报待提交', '本机企微采集超时', '客户转交'].sort());
  assert.ok(create().status().recent.every(row => row.status === 'sent' && row.channel === 'feishu'));
});

test('WeCom sends 5, 15 and 30 minute reminders with distinct titles when no purchase is selected', async t => {
  const folder = folderFor(t);
  const seller = { id: 'sales', name: '合成销售' };
  const owner = 'boss';
  const corpId = 'wwFixture';
  const lead = { id: 'WECOM-fixture', name: '合成客户', owner: seller, enteredAt: iso(start),
    wecom: { corpId, externalId: 'fixture', memberId: seller.id } };
  const payloads = [];
  let clock = start;
  const service = createNotifications({ folder, now: () => clock, loadLeads: () => [lead], peopleFor: () => [seller],
    readConfig: () => ({ corpId, secret: 'fixture', notify: { enabled: true, channel: 'wecom', enabledAt: iso(start),
      agentId: 7, workbenchUrl, managerUserIds: [owner] } }),
    readRating: () => ({ canProactiveOutreach: false, canReplyOrConfirmFirstResponse: true, canRecordInternalWork: true }),
    firstResponse: { snapshot: () => new Map([[lead.id, { state: 'waiting', enteredAt: lead.enteredAt, batch: lead.enteredAt }]]) },
    async fetchImpl(url, options) {
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
      assert.equal(url.pathname, '/cgi-bin/message/send');
      payloads.push(JSON.parse(options.body));
      return Response.json({ errcode: 0 });
    },
  });
  for (const [minute, recipient] of [[5, seller.id], [15, owner], [30, owner]]) {
    clock = start + minute * 60000;
    await service.tick();
    assert.equal(payloads.length, [5, 15, 30].indexOf(minute) + 1);
    const payload = payloads.at(-1);
    assert.equal(payload.touser, recipient);
    assert.match(payload.textcard.title, new RegExp('首响.*' + minute + ' 分钟'));
    assert.match(payload.textcard.description, new RegExp('已达 ' + minute + ' 个工作分钟'));
    assert.ok(!JSON.stringify(payload).includes('undefined'));
  }
});

test('yesterday daily digest is revalidated independently of rated customer plans', async t => {
  for (const remaining of [[], [{ name: '乙', needsConfirmation: 2 }]]) {
    const folder = folderFor(t);
    const sent = [];
    let queries = 0;
    const service = createNotifications({ folder, now: () => start + 11 * 3600000, loadLeads: () => [], peopleFor: () => [],
      readConfig: () => ({ corpId: 'wwFixture', secret: 'fixture',
        notify: { enabled: true, channel: 'wecom', agentId: 7, managerUserIds: ['boss'] }, daily: { autoUpload: true } }),
      readRating: () => assert.fail('no customers in this digest'),
      overdueDailyRows: () => queries++ === 0 ? [{ name: '甲', needsConfirmation: 3 }] : remaining,
      async fetchImpl(url, options) {
        if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
        sent.push(JSON.parse(options.body).text.content);
        return Response.json({ errcode: 0 });
      },
    });
    await service.tick();
    assert.equal(queries, 2);
    const digest = service.status().recent.find(row => row.type === 'daily-overdue');
    assert.equal(digest.status, remaining.length ? 'sent' : 'skipped');
    assert.equal(sent.length, Boolean(remaining.length) ? 1 : 0);
    if (remaining.length) {
      assert.match(sent[0], /昨日日报逾期汇总.*\n.*\n乙昨日日报待确认 2 项/);
      assert.doesNotMatch(sent[0], /甲/);
    }
  }
});

test('confirmed legacy conversation preserves both customer cards and supplies the real outgoing time exactly once', async t => {
  const { team, adminA, alice, storage, add, fresh, login } = await setup(t);
  assert.equal((await team(adminA, 'notify-settings', { enabled: true, channel: 'feishu', chatId: 'oc_first_response' })).status, 200);
  const lead = add('linked', start);
  const other = add('other', start);
  const conversationId = 'local-wecom-fixture';
  storage.insertCustomer({ id: conversationId, name: '本机会话', owner: { id: alice.id, name: alice.name } });
  const db = openLocalWeComDatabase(storage.filename);
  try {
    db.prepare("INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, 'outgoing', ?)")
      .run(alice.id, conversationId, 'legacy-message', iso(start + 60000), '您好');
  } finally { db.close(); }
  await fresh(3);
  const owner = await login('alice');
  const customers = await (await team(owner, 'customers')).json();
  assert.deepEqual(customers.leads.find(row => row.id === lead.id).firstResponse.legacyIds, [conversationId]);
  assert.equal(customers.firstResponseToday[0].unknown, 2);
  const match = await team(owner, 'first-response', { customerId: lead.id, conversationId });
  assert.equal(match.status, 200, await match.clone().text());
  assert.equal((await match.json()).firstResponse.at, iso(start + 60000));
  assert.equal((await team(owner, 'first-response', { customerId: lead.id, conversationId })).status, 200);
  assert.equal((await team(owner, 'first-response', { customerId: other.id, conversationId })).status, 409);
  assert.equal(storage.listCustomers().length, 3);
  assert.equal(storage.getCustomer(lead.id).body.events.filter(event => event.type === 'first-response-matched').length, 1);
});

test('enabled Feishu card callback records the reply against the actual sent card while old pending timeouts are blocked', async t => {
  const { core, folder, team, adminA, storage, add, tick, fresh, outgoing, configPath } = await setup(t);
  const path = '/sales/callback/feishu-card';
  assert.equal(core.signedCallback(path), undefined);
  assert.equal((await team(adminA, 'notify-settings', { enabled: true, channel: 'feishu', chatId: 'oc_first_response' })).status, 200);
  const settings = createWorkbenchConfig(folder);
  const config = settings.get('worker');
  const cardCallback = { enabled: true, encryptKey: 'fixture-encryption', verificationToken: 'fixture-token' };
  settings.setMany({ worker: { ...config, notify: { ...config.notify, cardCallback } } });
  const historical = add('old', start - 48 * 3600000, { matched: true });
  const lead = add('live', start, { matched: true });
  await fresh(0);
  await tick(start);
  const db = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'));
  try {
    db.prepare(`INSERT INTO wecom_notifications (type,lead,batch,recipient,body,status,reason,next_at,updated)
      VALUES ('first-response', ?, ?, ?, 'Legacy body', 'pending', '', ?, ?)`)
      .run(historical.id, historical.enteredAt, historical.owner.id, start, start);
  } finally { db.close(); }
  assert.equal(outgoing.length, 1);
  const sent = outgoing[0];
  const button = sent.card.elements.at(-1).actions.find(action => action.value);
  assert.deepEqual(button.value, { action: 'first-response', customerId: lead.id });
  const body = JSON.stringify({ schema: '2.0', header: { app_id: appId, tenant_key: tenantKey,
    token: cardCallback.verificationToken, event_type: 'card.action.trigger' },
  event: { operator: { tenant_key: tenantKey, open_id: 'ou_alice' }, context: { open_message_id: sent.id },
    action: { value: button.value } } });
  const stamp = String(start / 1000);
  const nonce = 'fixture';
  const signature = createHash('sha256').update(stamp + nonce + cardCallback.encryptKey).update(body).digest('hex');
  for (let repeat = 0; repeat < 2; repeat++) {
    const started = performance.now();
    const result = await core.signedCallback(path).fetch(new Request(workbenchUrl + path, {
      method: 'POST', body, headers: { 'x-lark-signature': signature, 'x-lark-request-timestamp': stamp, 'x-lark-request-nonce': nonce },
    }));
    assert.equal(result.status, 200, await result.clone().text());
    assert.ok(performance.now() - started < 3000);
    const { card, toast } = await result.json();
    assert.equal(toast.type, 'success');
    assert.equal(card.type, 'raw');
    assert.match(card.data.header.title.content, /已首响/);
    assert.ok(card.data.elements.every(node => !node.actions?.some(action => action.value?.action === 'first-response')));
  }
  await fresh(31);
  await tick(start + 31 * 60000);
  assert.equal(outgoing.length, 1);
  assert.equal(storage.getCustomer(lead.id).body.events.filter(event => event.type === 'first-response-confirmed').length, 1);
  const ledger = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'), { readOnly: true });
  try {
    assert.equal(ledger.prepare("SELECT status FROM wecom_notifications WHERE type = 'first-response'").get().status, 'skipped');
    assert.equal(ledger.prepare('SELECT count(*) n FROM first_response_timeouts').get().n, 0);
  } finally { ledger.close(); }
});
