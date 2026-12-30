import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFeishuBot } from '../sales-inbox/core/feishu-bot.mjs';
import { validBotOpenId } from '../sales-inbox/core/feishu-bot-config.mjs';
import { validOpenId, validMessageId } from '../sales-inbox/modules/shared/feishu-identifiers.mjs';
import * as card from '../sales-inbox/modules/directives/notifications/feishu-card.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { dateInTimezone, instantForDate } from '../sales-inbox/business-clock.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createPeople } from '../sales-inbox/people.mjs';
import { dailyAccountDirectory } from '../sales-inbox/daily-accounts.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { offlineDailyUpload } from './fixtures/daily-upload-offline.mjs';
import { actorContext, can } from '../sales-inbox/platform/authorization.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { botEvent, discovered, fakeClock, fakeSockets, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

test('飞书机器人和交办卡片复用严格 ID 校验，保持原导出和后缀长度边界', () => {
  assert.equal(validBotOpenId, validOpenId);
  assert.equal(card.validOpenId, validOpenId);
  assert.equal(card.validMessageId, validMessageId);
  for (const [prefix, validate] of [['ou_', validOpenId], ['om_', validMessageId]]) {
    assert.equal(validate(prefix + 'a'), true);
    assert.equal(validate(prefix + 'Az0_-'.repeat(25)), true);
    for (const value of [null, undefined, 1, true, [prefix + 'a'], { toString: () => prefix + 'a' },
      prefix, prefix + 'a'.repeat(126), prefix + 'a.b', prefix + 'a/b', prefix + 'a ', prefix + '中文',
      prefix === 'ou_' ? 'om_a' : 'ou_a']) assert.equal(validate(value), false);
  }
});

const timezone = () => 'Asia/Shanghai';
const dateFor = Object.assign(dateInTimezone, { instant: instantForDate });

function fixture(t, gradeOf, { createDaily, storage = memoryStorage(t), collection = null } = {}) {
  const clock = fakeClock();
  const now = clock.now;
  const directory = createPeople(storage, now);
  const people = {};
  function addPerson(key, role, team, { appId = 'cli_bot', tenantKey = 'tenant', name = key } = {}) {
    const person = directory.login({ appId, tenantKey, openId: 'ou_' + key, name });
    storage.transaction(() => storage.read(db => db.prepare('INSERT INTO people_access VALUES (?, ?, ?)')
      .run(person.id, JSON.stringify([role]), JSON.stringify([team]))));
    directory.bind(person.id, { corpId: 'ww_fixture', userId: key });
    people[key] = directory.get(person.id);
  }
  addPerson('boss', 'boss', 'east', { name: '林主管' });
  addPerson('admin', 'boss', 'west');
  addPerson('manager', 'sales_manager', 'east');
  addPerson('rep', 'sales_rep', 'east', { name: '周销售' });
  addPerson('other', 'sales_rep', 'west', { name: '王销售' });
  addPerson('hr', 'hr_admin', 'east');
  addPerson('otherapp', 'boss', 'east', { appId: 'cli_other' });
  addPerson('othertenant', 'boss', 'east', { tenantKey: 'other' });
  const leads = [
    { id: 'customerA', name: '客户甲', owner: people.rep, enteredAt: new Date(now()).toISOString(), wecom: { corpId: 'ww_fixture' } },
    { id: 'customerB', name: '客户乙', owner: people.other, enteredAt: new Date(now()).toISOString(), wecom: { corpId: 'ww_fixture' } },
  ];
  const cfg = { mode: 'callback', aiMode: 'rules', botOpenId: 'ou_bot', enabledAt: now() - 10000, tenant: 'tenant', appId: 'cli_bot',
    appSecret: 'mock-secret', corpId: 'ww_fixture', encryptKey: 'callback-key', verificationToken: 'verify',
    chatIds: ['oc_alerts'], allowDm: false };
  const posts = [];
  const confirmations = [];
  const receipts = new Map();
  let incoming = 0;
  let sandbox = false;
  let model = () => { throw new Error('Unexpected model call'); };
  let tokenHook;
  let failReply = false;
  const noticeApi = createFeishuApi({ ...cfg, now, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      await tokenHook?.();
      return Response.json({ code: 0, tenant_access_token: 'stub-token', expire: 3600 });
    }
    assert.match(path, /^\/open-apis\/im\/v1\/messages\/om_[a-z_0-9]+\/reply$/);
    const payload = JSON.parse(init.body);
    const id = 'om_reply_' + (posts.length + 1);
    posts.push({ id, path, uuid: payload.uuid, text: JSON.parse(payload.content).text, inThread: payload.reply_in_thread });
    if (failReply) {
      failReply = false;
      throw new Error('Lost response after POST');
    }
    return Response.json({ code: 0, data: { message_id: id } });
  } });
  const ai = createAiShadow({ storage, now });
  const bot = createFeishuBot({ gradeOf, storage, accounts: { directory, members: directory.list, rolesFor: person => directory.access(person.id).roles },
    load: () => leads, getLead: id => leads.find(lead => lead.id === id), readConfig: () => cfg, now, clock, timezone, dateFor,
    daily: createDaily?.({ people, directory, leads, now }), collection,
    isSandbox: () => sandbox, editable: () => !sandbox, ai, apiKey: () => 'mock-model-key',
    modelFetch: (...args) => model(...args), fetchImpl: () => { throw new Error('Unexpected WS discovery'); },
    replyMessage: noticeApi.replyMessage, firstResponse: { confirm: (...args) => confirmations.push(args) },
    followupResponse: { confirm: (...args) => confirmations.push(args) },
  });
  t.after(() => bot.stop());
  bot.start();
  function make(text, options) {
    const id = ++incoming;
    return botEvent(now(), text, { eventId: 'event-' + id, msg: 'om_input_' + id, ...options });
  }
  async function send(text, options) {
    const event = make(text, options);
    const accepted = bot.ingest(event, 'callback');
    await clock.advance(1000);
    return { accepted, event, reply: posts.findLast(post => post.path.includes('/' + event.event.message.message_id + '/')) };
  }
  const rows = table => storage.read(db => db.prepare('SELECT * FROM ' + table).all());
  return { bot, cfg, people, directory, storage, leads, receipts, posts, confirmations, clock, now, make, send, rows,
    setSandbox(value) { sandbox = value; bot.reconcile(); },
    setModel(value) { model = value; cfg.aiMode = 'deepseek'; }, setTokenHook(value) { tokenHook = value; },
    failNextReply() { failReply = true; } };
}

test('inbound gate enforces trusted mention, whitelist, DM policy, app/tenant/open_id and freshness', async t => {
  const f = fixture(t);
  const rejected = [
    f.make('/今日汇总', { chatId: 'oc_other' }), f.make('/今日汇总', { bot: 'ou_wrong' }), f.make('@机器人 /今日汇总', { bot: null }),
    f.make('/今日汇总', { type: 'p2p' }), f.make('/今日汇总', { tenant: 'other' }), f.make('/今日汇总', { app: 'cli_other' }),
    f.make('/今日汇总', { openId: 'ou_otherapp' }), f.make('/今日汇总', { openId: 'ou_othertenant' }),
  ];
  const old = f.make('/今日汇总');
  old.event.message.create_time = String(f.now() - 400000);
  const enabled = f.make('/今日汇总');
  enabled.event.message.create_time = String(f.cfg.enabledAt);
  const botSender = f.make('/今日汇总');
  botSender.event.sender.sender_type = 'app';
  for (const payload of [...rejected, old, enabled, botSender]) assert.equal(f.bot.ingest(payload, 'callback'), false);
  assert.equal(f.bot.ingest(f.make('/今日汇总'), 'ws'), false);
  assert.equal(f.rows('feishu_bot_events').length, 0);
  const group = await f.send('/今日汇总');
  assert.equal(group.accepted, true);
  assert.equal(group.reply.inThread, true);
  assert.match(group.reply.uuid, /^[a-f0-9]{48}$/);
  f.cfg.allowDm = true;
  f.bot.reconcile();
  const dm = await f.send('/今日汇总', { type: 'p2p', bot: null });
  assert.equal(dm.reply.inThread, false);
  assert.equal(f.rows('feishu_bot_events').every(row => row.input === null), true);
});

test('RBAC denies non-sales roles from reading bot summary', () => {
  for (const role of ['hr_admin', 'platform_admin', 'am_rep', 'production_rep']) {
    assert.equal(can(actorContext('id', role), 'bot:summary:read'), false);
  }
});

test('retired response commands and confirmation tokens reply cleanly with no model calls or mutations', async t => {
  const f = fixture(t);
  for (const text of [
    '测试中 无信息接入 暂时不用发提醒', '恢复提醒', '今天暂停超时提醒',
    '/静默', '/恢复', '/状态', '我已回复', '确认 ' + 'a'.repeat(24),
  ]) {
    const res = await f.send(text, { openId: 'ou_boss', parentId: 'om_card' });
    assert.match(res.reply.text, /首响与超时提醒考核已下线/u, text);
  }
  assert.equal(f.confirmations.length, 0);
  assert.deepEqual(f.bot.viewMutes(), { active: [], globalUntil: null });
  const audits = f.rows('feishu_bot_audit');
  assert.equal(audits.length, 8);
  assert.equal(audits.every(row => row.action === 'retired_response' && row.outcome === 'ignored'), true);
  assert.doesNotMatch(JSON.stringify(audits), /测试中|mock-secret|林主管|ou_boss/u);
});

test('unmute stub preserves RBAC and validation while returning empty mutes', async t => {
  const f = fixture(t);
  assert.throws(() => f.bot.unmute({ all: true }, f.people.hr.id), { status: 403 });
  assert.throws(() => f.bot.unmute({ all: true }, f.people.rep.id), { status: 403 });
  assert.throws(() => f.bot.unmute({ layer: 'bad', scope: 'global', targetKey: '*' }, f.people.boss.id), { status: 400 });
  assert.deepEqual(f.bot.unmute({ layer: 'team', scope: 'customer', targetKey: 'customerA' }, f.people.manager.id),
    { updated: 0, mutes: { active: [], globalUntil: null } });
  assert.deepEqual(f.bot.unmute({ all: true }, f.people.boss.id),
    { updated: 0, mutes: { active: [], globalUntil: null } });
});

test('today summary is read-only, scoped by role/team, and uses customerLifecycle activePlan overdue', async t => {
  const f = fixture(t, lead => lead.id === 'customerA' ? 'S' : 'A');
  // customerLifecycle reads lead.nextAt (via activePlan.nextAt); today in fixture clock is 2026-11-28 (Asia/Shanghai)
  f.leads[0].grade = 'C'; // gradeOf overrides to S
  f.leads[0].nextAt = '2026-11-27'; // overdue (< 2026-11-28)
  f.leads[1].nextAt = '2026-11-28'; // due today, NOT overdue
  const repSummary = (await f.send('/今日汇总', { openId: 'ou_rep' })).reply.text;
  assert.match(repSummary, /新增客户 1 位，S\/A 级重点客户 1 位（逾期 1 位）/u);
  assert.doesNotMatch(repSummary, /首响超时/);
  const mgrSummary = (await f.send('/今日汇总', { openId: 'ou_manager' })).reply.text;
  assert.match(mgrSummary, /新增客户 1 位，S\/A 级重点客户 1 位（逾期 1 位）/u);
  const bossSummary = (await f.send('/今日汇总')).reply.text;
  assert.match(bossSummary, /新增客户 2 位，S\/A 级重点客户 2 位（逾期 1 位）/u);
  assert.match((await f.send('/今日汇总', { openId: 'ou_hr' })).reply.text, /无权/u);
});

test('outbox retries the same UUID after an unknown result and sandbox suppresses an in-flight token lookup', async t => {
  const f = fixture(t);
  f.failNextReply();
  await f.send('/今日汇总');
  await f.clock.advance(3000);
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[0].uuid, f.posts[1].uuid);
  assert.equal(f.rows('feishu_bot_replies')[0].state, 'sent');
  assert.equal(f.rows('feishu_bot_replies')[0].text, null);

  const other = fixture(t);
  other.setTokenHook(() => other.setSandbox(true));
  await other.send('/今日汇总');
  assert.equal(other.posts.length, 0);
  assert.equal(other.rows('feishu_bot_replies')[0].state, 'suppressed_sandbox');
  assert.equal(other.bot.ingest(other.make('/今日汇总'), 'callback'), false);
});

test('the real core owns WS lifecycle and shares HTTPS ingestion with the authenticated notification settings API', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'feishu-bot-core-'));
  const timer = fakeClock();
  const clock = { ...timer, setInterval: () => 0, clearInterval() {} };
  const env = { DSH_SALES_CONFIG_KEY: '1a'.repeat(32), DSH_SALES_FEISHU_APP_ID: 'cli_bot', DSH_SALES_FEISHU_APP_SECRET: 'mock',
    DSH_SALES_FEISHU_EVENT_ENCRYPT_KEY: 'fake-event-key', DSH_SALES_FEISHU_EVENT_VERIFICATION_TOKEN: 'verify' };
  const { sockets, WebSocketImpl } = fakeSockets();
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ notify: { feishu: { chatId: 'oc_alerts' },
    bot: { mode: 'ws', botOpenId: 'ou_bot', enabledAt: new Date(clock.now() - 1000).toISOString() } } }));
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey: 'tenant' }));
  let calls = 0;
  let accounts;
  const replies = [];
  const core = createWorkbenchCore({ dataDir: folder, clock, fetch: async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/callback/ws/endpoint') { calls++; return discovered(); }
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      return Response.json({ code: 0, tenant_access_token: 'offline', expire: 3600 });
    }
    assert.equal(path, '/open-apis/im/v1/messages/om_inbound/reply');
    replies.push(JSON.parse(JSON.parse(init.body).content).text);
    return Response.json({ code: 0, data: { message_id: 'om_reply' } });
  }, config: { cloud: true, workerHome: folder, env, feishuWebSocket: WebSocketImpl,
    feishuTargets: { tenantKey: 'tenant', groups: { notifications: 'oc_alerts' } },
    createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => 'cli_bot' }; } } });
  t.after(async () => { await core.stop(); rmSync(folder, { recursive: true, force: true }); });
  assert.equal(core.health().feishuBot.state, 'off');
  assert.equal(calls, 0);
  await core.start();
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  sockets[0].open();
  assert.equal(core.health().feishuBot.state, 'connected');
  env.DSH_SALES_SANDBOX = '1';
  await clock.advance(0);
  assert.equal(sockets[0].closed, true);
  assert.equal(core.health().feishuBot.state, 'suspended');
  delete env.DSH_SALES_SANDBOX;
  const company = { tenantKey: 'tenant' };
  const login = accounts.loginCompanyFeishu({ ...company, appId: 'cli_bot', openId: 'ou_boss', userId: 'boss', name: '林主管' }, company);
  const { person } = await login.json();
  accounts.directory.bind(person.id, { corpId: 'wwFixture', userId: 'boss' });
  const db = workbenchFor(folder);
  db.transaction(() => db.read(sql => sql.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)').run(person.id, '["boss"]', '[]')));
  const request = body => core.routes.get('/sales/team-api')(new Request('https://local.invalid/sales/team-api/notify-settings', {
    headers: { cookie: login.headers.get('set-cookie').split(';')[0], 'content-type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  }));
  const changed = await request({ action: 'save-notify', botMode: 'callback', botRequireGlobalConfirmation: false });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).bot.status.state, 'listening');
  assert.equal(core.health().feishuBot.state, 'listening');
  assert.equal(calls, 1);
  const signed = core.signedCallback('/sales/callback/feishu-event');
  const raw = Buffer.from(JSON.stringify({ type: 'url_verification', token: 'verify', challenge: 'hello' }));
  assert.deepEqual(await (await signed.fetch(signedEventRequest(raw, { at: clock.now(), encryptKey: 'fake-event-key' }))).json(),
    { challenge: 'hello' });
  const event = Buffer.from(JSON.stringify(botEvent(clock.now(), '/今日汇总')));
  assert.equal((await signed.fetch(signedEventRequest(event, { at: clock.now(), encryptKey: 'fake-event-key' }))).status, 200);
  assert.equal(replies.length, 0);
  await clock.advance(0);
  assert.match(replies[0], /销售汇总/u);
  assert.doesNotMatch(replies[0], /首响/);
  const view = await (await request()).json();
  assert.equal(Object.hasOwn(view, 'mutes'), false);
  const resumed = await request({ action: 'unmute', layer: 'tenant', scope: 'global', targetKey: '*' });
  assert.equal(resumed.status, 400);
  await core.stop();
  assert.equal(core.health().feishuBot.state, 'off');
  assert.equal(clock.pending(), 0);
});

test('multi-turn thread memory resolves follow-ups and qaFacts reads real preview.totals funnel, activePlan overdue, and dailyReports', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'bot-daily-'));
  const storage = workbenchFor(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const dailyUpload = offlineDailyUpload(folder);
  const corpId = 'ww_fixture';
  let collectionCalls = 0;
  const f = fixture(t, lead => lead.id === 'customerA' ? 'S' : 'A', {
    storage,
    createDaily({ people, directory, leads, now }) {
      // Yesterday's receipt belongs to a tenure that was already active yesterday.
      storage.transaction(() => storage.read(db => db.prepare('UPDATE employee_wecom_accounts SET bound_at=? WHERE employee_id=?')
        .run('2026-11-27T08:00:00+08:00',people.rep.id)));
      directory.bind(people.rep.id, { corpId, userId: 'second', name: '二号' });
      for (const [i, memberId] of ['rep', 'second'].entries()) {
        leads[i].owner = people.rep;
        leads[i].wecom.memberId = memberId;
        leads[i].events = [{ at: leads[i].enteredAt, employeeId: people.rep.id, quickTags: ['已接通'] }];
      }
      return createSalesDaily({ now, loadLeads: () => leads, peopleFor: () => [people.rep, people.other],
        dailyPeople: () => storage.read(db => dailyAccountDirectory(db, 'tenant', corpId)), dailyUpload,
        deals: { all: () => [{ customerId: leads[0].id, ownerId: people.rep.id, status: 'confirmed',
          confirmedAt: leads[0].enteredAt, amount: 100 }] } });
    },
    collection() {
      collectionCalls++;
      return [{ ownerId: f.people.rep.id, name: '周销售', freshness: 'stale', paired: false }];
    },
  });
  const submit = (member, name, day, metrics) => dailyUpload.upload({ id: 'WA-' + corpId + '-' + member, name },
    day, () => ({ metrics, activity: {} }), { mode: 'automatic' });
  const metrics = { wechatAdded: 1, communicationConfirmed: 1 };
  await submit('rep', 'rep', '2026-11-27', {});
  await submit('rep', 'rep', '2026-11-28', { ...metrics, sales: 1, saleAmount: 100 });
  const timeout = t.mock.method(AbortSignal, 'timeout');
  f.leads[0].grade = 'C';
  f.leads[0].nextAt = '2026-11-27'; // overdue (< 2026-11-28)
  f.leads[1].grade = '';
  f.leads[1].nextAt = '2026-11-29'; // future, not overdue
  const modelCalls = [];
  const reports = [];
  f.setModel(async (_url, init) => {
    const body = JSON.parse(init.body);
    modelCalls.push(body.messages);
    const userPayload = JSON.parse(body.messages.at(-1).content);
    if (userPayload.question) {
      assert.equal(body.messages[0].content.includes('activeMutes'), false);
      assert.equal(body.messages[0].content.includes('collection'), false);
      assert.equal(collectionCalls, 0);
      assert.equal(userPayload.facts.collection, undefined);
      assert.equal(userPayload.facts.focus.totalSA, 2);
      assert.equal(userPayload.facts.focus.overdueSA, 1);
      assert.equal(userPayload.facts.today.enteredLeads, 2);
      assert.deepEqual(userPayload.facts.today.funnel, {
        wechatAdded: 2, communicationConfirmed: 2, appointmentConfirmed: 0, diagnosisConfirmed: 0, sales: 1,
      });
      assert.equal(userPayload.facts.activeMutes, undefined);
      assert.equal(userPayload.facts.today.timeoutCount, undefined);
      reports.push(userPayload.facts.dailyReports);
      return Response.json({ choices: [{ message: { content: '今日新增 2 位客户，成交 1 单，周销售的重点客户已逾期 1 位。' } }] });
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      intent: 'ask', scope: null, durationMinutes: null, ref: null, confidence: 0.92,
    }) } }] });
  });
  const first = await f.send('今天重点客户和成交情况怎么样');
  assert.match(first.reply.text, /成交 1 单/u);
  await submit('second', '二号', '2026-11-28', metrics);
  const followup = await f.send('她今天日报交了吗', { parentId: first.reply.id });
  assert.match(followup.reply.text, /周销售/u);
  assert.deepEqual(reports, ['待上传', '已上传'].map(today => [
    { name: '周销售', today, yesterday: '已上传' },
    { name: '王销售', today: '今天没业务', yesterday: '今天没业务' },
  ]));
  // 4 calls = 2x classifyBotIntent + 2x requestBotReply, verifying recentThread carried across turns
  assert.equal(modelCalls.length, 4);
  const thirdPayload = JSON.parse(modelCalls[2].at(-1).content);
  assert.ok(Array.isArray(thirdPayload.recentThread) && thirdPayload.recentThread.length >= 2);
  assert.equal(timeout.mock.calls.filter(call => call.arguments[0] === 12000).length, modelCalls.length);
});

test('resolves cross-app staff via union_id/user_id fallback and sends cooldown-gated onboarding hint to unregistered colleagues', async t => {
  const f = fixture(t);
  const cross = f.directory.login({ appId: 'cli_other', tenantKey: 'tenant', openId: 'ou_cross_old', unionId: 'on_cross_shared', name: '跨应用销售' });
  f.storage.read(db => db.prepare('INSERT INTO people_access VALUES (?, ?, ?)').run(cross.id, '["sales_rep"]', '["east"]'));
  const crossEvent = f.make('/今日汇总', { openId: 'ou_cross_newapp' });
  crossEvent.event.sender.sender_id.union_id = 'on_cross_shared';
  assert.equal(f.bot.ingest(crossEvent, 'callback'), true);
  // Simulate restart clearing in-memory senderIds cache between ingest and processing
  await f.bot.stop();
  f.bot.start();
  await f.clock.advance(1000);
  const crossReply = f.posts.findLast(p => p.path.includes('/' + crossEvent.event.message.message_id + '/'));
  assert.match(crossReply.text, /新增客户 0 位/u);

  const unreg1 = f.make('今天新增多少客户', { openId: 'ou_unregistered_colleague' });
  assert.equal(f.bot.ingest(unreg1, 'callback'), false);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  const hintPosts = f.posts.filter(p => p.path.includes('/' + unreg1.event.message.message_id + '/'));
  assert.equal(hintPosts.length, 1);
  assert.match(hintPosts[0].text, /飞书扫码登录一次销售工作台完成账号绑定/u);
  assert.equal(f.rows('feishu_bot_events').length, 1);
  // Cooldown prevents duplicate hints within 10 minutes
  const unreg2 = f.make('再问一次', { openId: 'ou_unregistered_colleague' });
  assert.equal(f.bot.ingest(unreg2, 'callback'), false);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.equal(f.posts.filter(p => p.path.includes('/' + unreg2.event.message.message_id + '/')).length, 0);
});
