import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFeishuBot } from '../sales-inbox/core/feishu-bot.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { dateInTimezone, instantForDate } from '../sales-inbox/business-clock.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createPeople } from '../sales-inbox/people.mjs';
import { actorContext, can } from '../sales-inbox/platform/authorization.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createNotificationMutes } from '../sales-inbox/store/notification-mutes.mjs';
import { botEvent, discovered, fakeClock, fakeSockets, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

const global = { tenant: 'tenant', scope: 'global', layer: 'tenant', targetKey: '*' };
const timezone = () => 'Asia/Shanghai';
const dateFor = Object.assign(dateInTimezone, { instant: instantForDate });

function fixture(t, gradeOf) {
  const clock = fakeClock();
  const now = clock.now;
  const storage = memoryStorage(t);
  const directory = createPeople(storage, now);
  const people = {};
  function addPerson(key, role, team, { appId = 'cli_bot', tenantKey = 'tenant', name = key } = {}) {
    const person = directory.login({ appId, tenantKey, openId: 'ou_' + key, name });
    storage.read(db => db.prepare('INSERT INTO people_access VALUES (?, ?, ?)').run(person.id, JSON.stringify([role]), JSON.stringify([team])));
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
  const mutes = createNotificationMutes(storage, { now });
  const cfg = { mode: 'callback', aiMode: 'rules', botOpenId: 'ou_bot', enabledAt: now() - 10000, tenant: 'tenant', appId: 'cli_bot',
    appSecret: 'mock-secret', corpId: 'ww_fixture', encryptKey: 'callback-key', verificationToken: 'verify',
    chatIds: ['oc_alerts'], allowDm: false, requireGlobalConfirmation: false };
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
  const notices = { uniqueCardReceipt: id => receipts.get(id),
    timeouts: () => [{ lead: 'customerA', owner: people.rep.id }, { lead: 'customerB', owner: people.other.id }] };
  const ai = createAiShadow({ storage, now });
  const bot = createFeishuBot({ gradeOf, storage, mutes, accounts: { directory, members: directory.list, rolesFor: person => directory.access(person.id).roles },
    load: () => leads, getLead: id => leads.find(lead => lead.id === id), readConfig: () => cfg, now, clock, timezone, dateFor,
    isSandbox: () => sandbox, editable: () => !sandbox, notices, ai, apiKey: () => 'mock-model-key',
    modelFetch: (...args) => model(...args), fetchImpl: () => { throw new Error('Unexpected WS discovery'); },
    replyMessage: noticeApi.replyMessage, firstResponse: { confirm: (...args) => confirmations.push(args) },
    followupResponse: { confirm(id, owner, round, { expectedSince }) {
      if (round !== 'round-current' || expectedSince !== '2026-11-28T01:45:00Z') throw new RequestError(409, 'stale');
      confirmations.push([id, owner, round, expectedSince]);
    } },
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
  return { bot, cfg, mutes, people, directory, storage, leads, receipts, posts, confirmations, clock, now, make, send, rows,
    setSandbox(value) { sandbox = value; bot.reconcile(); },
    setModel(value) { model = value; cfg.aiMode = 'deepseek'; }, setTokenHook(value) { tokenHook = value; },
    failNextReply() { failReply = true; } };
}

test('inbound gate enforces trusted mention, whitelist, DM policy, app/tenant/open_id and freshness', async t => {
  const f = fixture(t);
  const rejected = [
    f.make('/状态', { chatId: 'oc_other' }), f.make('/状态', { bot: 'ou_wrong' }), f.make('@机器人 /状态', { bot: null }),
    f.make('/状态', { type: 'p2p' }), f.make('/状态', { tenant: 'other' }), f.make('/状态', { app: 'cli_other' }),
    f.make('/状态', { openId: 'ou_otherapp' }), f.make('/状态', { openId: 'ou_othertenant' }),
  ];
  const old = f.make('/状态');
  old.event.message.create_time = String(f.now() - 400000);
  const enabled = f.make('/状态');
  enabled.event.message.create_time = String(f.cfg.enabledAt);
  const botSender = f.make('/状态');
  botSender.event.sender.sender_type = 'app';
  for (const payload of [...rejected, old, enabled, botSender]) assert.equal(f.bot.ingest(payload, 'callback'), false);
  assert.equal(f.bot.ingest(f.make('/状态'), 'ws'), false);
  assert.equal(f.rows('feishu_bot_events').length, 0);
  const group = await f.send('/状态');
  assert.equal(group.accepted, true);
  assert.equal(group.reply.inThread, true);
  assert.match(group.reply.uuid, /^[a-f0-9]{48}$/);
  f.cfg.allowDm = true;
  f.bot.reconcile();
  const dm = await f.send('/状态', { type: 'p2p', bot: null });
  assert.equal(dm.reply.inThread, false);
  assert.equal(f.rows('feishu_bot_events').every(row => row.input === null), true);
});

test('Option A applies verified boss pause/resume immediately and records redacted receipts', async t => {
  const f = fixture(t);
  const start = f.now();
  const boss = await f.send('测试中 无信息接入 暂时不用发提醒');
  const rule = f.mutes.get(global);
  assert.equal(rule.muted_by, f.people.boss.id);
  assert.equal(rule.muted_until, start + 3600000);
  assert.match(boss.reply.text, /林主管.*全局.*11:00.*随时 @我 说「恢复提醒」即可取消/u);
  assert.equal(f.rows('feishu_bot_confirmations').length, 0);
  assert.equal(f.bot.ingest(boss.event, 'callback'), false);
  const resume = await f.send('恢复提醒');
  assert.match(resume.reply.text, /林主管已恢复全局/u);
  assert.equal(f.mutes.get(global).end_kind, 'manual');
  assert.equal(f.rows('feishu_bot_audit').length, 2);
  assert.doesNotMatch(JSON.stringify(f.rows('feishu_bot_audit')), /测试中|mock-secret|林主管|ou_boss/u);
  await f.send('今天暂停超时提醒');
  assert.equal(f.mutes.get(global).muted_until, Date.parse('2026-11-28T16:00:00Z'));
});

test('RBAC denies sales and HR mutations, denies cross-team targets and clarifies ambiguous matches', async t => {
  const f = fixture(t);
  for (const openId of ['ou_rep', 'ou_hr', 'ou_manager']) {
    assert.match((await f.send('/静默', { openId })).reply.text, /无权/u);
  }
  assert.match((await f.send('/静默 负责人 王销售 30分钟', { openId: 'ou_manager' })).reply.text, /无权/u);
  assert.equal(f.mutes.list('tenant').length, 0);
  assert.match((await f.send('/静默 客户 客户甲 30分钟', { openId: 'ou_manager' })).reply.text, /已静默/u);
  const scoped = f.mutes.list('tenant')[0];
  assert.equal(scoped.layer, 'team');
  assert.equal(scoped.owner_fence, f.people.rep.id);
  f.leads[1].name = '客户甲';
  assert.match((await f.send('/静默 客户 客户甲 30分钟')).reply.text, /请明确/u);
  assert.equal(f.mutes.list('tenant').length, 1);
  assert.throws(() => f.bot.unmute({ all: true }, f.people.hr.id), { status: 403 });
  assert.equal(f.bot.unmute({ layer: 'team', scope: 'customer', targetKey: 'customerA' }, f.people.manager.id).updated, 1);
  for (const role of ['hr_admin', 'platform_admin', 'am_rep', 'production_rep']) {
    assert.equal(can(actorContext('id', role), 'bot:summary:read'), false);
    assert.equal(can(actorContext('id', role), 'bot:mute:scoped'), false);
  }
  assert.equal(actorContext('id', 'sales_manager').scopeOf('bot:reply:confirm-own'), 'SELF');
});

test('optional confirmation binds the token to app, initiator, chat and sent preview, with expiry, CAS and replay protection', async t => {
  const f = fixture(t);
  f.cfg.chatIds.push('oc_secondary');
  f.cfg.requireGlobalConfirmation = true;
  const preview = (await f.send('/静默')).reply;
  const token = /确认 ([a-f0-9]{24})/.exec(preview.text)[1];
  const row = f.rows('feishu_bot_confirmations')[0];
  assert.equal(row.preview_reply_id, preview.id);
  assert.equal(row.token_hash.length, 64);
  assert.equal(f.mutes.get(global), undefined);
  assert.match((await f.send('确认 ' + token, { openId: 'ou_admin' })).reply.text, /无效/u);
  assert.match((await f.send('确认 ' + token, { chatId: 'oc_secondary' })).reply.text, /无效/u);
  assert.match((await f.send('确认 ' + token, { parentId: 'om_unrelated' })).reply.text, /无效/u);
  assert.match((await f.send('确认 ' + token, { parentId: preview.id })).reply.text, /已静默/u);
  assert.match((await f.send('确认 ' + token)).reply.text, /无效/u);
  const stale = /确认 ([a-f0-9]{24})/.exec((await f.send('/恢复')).reply.text)[1];
  assert.equal(f.bot.unmute({ all: true }, f.people.boss.id).updated, 1);
  assert.match((await f.send('确认 ' + stale)).reply.text, /已变化/u);
  const expired = /确认 ([a-f0-9]{24})/.exec((await f.send('/静默')).reply.text)[1];
  f.clock.jump(300001);
  assert.match((await f.send('确认 ' + expired)).reply.text, /无效/u);
  assert.equal(f.mutes.list('tenant').length, 0);
});

test('medium confidence proposes confirmation and low confidence asks, with a stable single-task model request', async t => {
  const f = fixture(t);
  let confidence = 0.82;
  f.setModel(async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'deepseek-flash');
    assert.equal(body.messages.length, 2);
    assert.deepEqual(JSON.parse(body.messages[1].content), { text: '先让超时广播歇一会' });
    assert.ok(init.signal);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      intent: 'mute_timeout', scope: 'global', durationMinutes: null, ref: null, confidence,
    }) } }] });
  });
  assert.match((await f.send('先让超时广播歇一会')).reply.text, /确认 [a-f0-9]{24}/u);
  confidence = 0.74;
  assert.match((await f.send('先让超时广播歇一会')).reply.text, /请明确/u);
  assert.equal(f.mutes.list('tenant').length, 0);
});

test('quoted card confirms its current owner and round, and blocks transfers, stale rounds and text IDs', async t => {
  const f = fixture(t);
  const card = { lead: 'customerA', card_app: 'cli_bot', card_tenant: 'tenant', card_chat_id: 'oc_alerts',
    type: 'followup-response-30', owner_id: f.people.rep.id, batch: 'round-current', round_since: '2026-11-28T01:45:00Z' };
  f.receipts.set('om_card', card);
  assert.match((await f.send('我已回复', { openId: 'ou_rep', parentId: 'om_card' })).reply.text, /已记录/u);
  assert.equal(f.confirmations.length, 1);
  assert.match((await f.send('已回复 om_card', { openId: 'ou_rep' })).reply.text, /请明确/u);
  assert.match((await f.send('已回复', { openId: 'ou_rep' })).reply.text, /请引用/u);
  f.receipts.set('om_stale', { ...card, round_since: '2026-11-28T01:40:00Z' });
  assert.match((await f.send('已回复', { openId: 'ou_rep', parentId: 'om_stale' })).reply.text, /请引用/u);
  f.receipts.set('om_otherchat', { ...card, card_chat_id: 'oc_other' });
  assert.match((await f.send('已回复', { openId: 'ou_rep', parentId: 'om_otherchat' })).reply.text, /请引用/u);
  f.leads[0].owner = f.people.other;
  assert.match((await f.send('已回复', { openId: 'ou_rep', parentId: 'om_card' })).reply.text, /请引用/u);
  assert.equal(f.confirmations.length, 1);
});

test('today summary and status are read-only and scoped by role and team', async t => {
  const f = fixture(t);
  await f.send('/静默 负责人 王销售 30分钟');
  await f.send('/静默 客户 客户甲 30分钟', { openId: 'ou_manager' });
  assert.match((await f.send('/状态', { openId: 'ou_rep' })).reply.text, /1 条/u);
  assert.match((await f.send('/状态')).reply.text, /2 条/u);
  const dm = (await f.send('/今日汇总', { openId: 'ou_rep' })).reply.text;
  assert.match(dm, /新增客户 1 位，首响超时 1 次/u);
  assert.match((await f.send('/今日汇总', { openId: 'ou_manager' })).reply.text, /新增客户 1 位，首响超时 1 次/u);
  assert.match((await f.send('/今日汇总')).reply.text, /新增客户 2 位，首响超时 2 次/u);
  assert.match((await f.send('/今日汇总', { openId: 'ou_hr' })).reply.text, /无权/u);
  assert.equal(f.mutes.list('tenant').length, 2);
});

test('outbox retries the same UUID after an unknown result and sandbox suppresses an in-flight token lookup', async t => {
  const f = fixture(t);
  f.failNextReply();
  await f.send('/状态');
  await f.clock.advance(3000);
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[0].uuid, f.posts[1].uuid);
  assert.equal(f.rows('feishu_bot_replies')[0].state, 'sent');
  assert.equal(f.rows('feishu_bot_replies')[0].text, null);

  const other = fixture(t);
  other.setTokenHook(() => other.setSandbox(true));
  await other.send('/状态');
  assert.equal(other.posts.length, 0);
  assert.equal(other.rows('feishu_bot_replies')[0].state, 'suppressed_sandbox');
  assert.equal(other.bot.ingest(other.make('/静默'), 'callback'), false);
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
  const event = Buffer.from(JSON.stringify(botEvent(clock.now(), '/静默')));
  assert.equal((await signed.fetch(signedEventRequest(event, { at: clock.now(), encryptKey: 'fake-event-key' }))).status, 200);
  assert.equal(replies.length, 0);
  await clock.advance(0);
  assert.match(replies[0], /林主管已静默全局/u);
  const view = await (await request()).json();
  assert.equal(view.mutes.active.length, 1);
  assert.equal(view.mutes.active[0].targetLabel, '全公司超时提醒');
  assert.equal(view.mutes.active[0].mutedUntil, view.mutes.globalUntil);
  const resumed = await request({ action: 'unmute', layer: 'tenant', scope: 'global', targetKey: '*', revision: view.mutes.active[0].revision });
  assert.equal(resumed.status, 200);
  assert.deepEqual(await resumed.json(), { updated: 1, mutes: { active: [], globalUntil: null } });
  await core.stop();
  assert.equal(core.health().feishuBot.state, 'off');
  assert.equal(clock.pending(), 0);
});

test('multi-turn thread memory resolves pronoun follow-ups and qaFacts exposes RBAC-scoped funnel, focus, collection and daily reports', async t => {
  const f = fixture(t, lead => lead.id === 'customerA' ? 'S' : 'A');
  const timeout = t.mock.method(AbortSignal, 'timeout');
  f.leads[0].grade = 'C';
  f.leads[0].nextFollowUpAt = '2026-11-27T10:00:00Z';
  f.leads[1].grade = '';
  f.leads[1].nextFollowUpAt = '2026-11-29T10:00:00Z';
  const modelCalls = [];
  f.setModel(async (_url, init) => {
    const body = JSON.parse(init.body);
    modelCalls.push(body.messages);
    const userPayload = JSON.parse(body.messages.at(-1).content);
    if (userPayload.question) {
      assert.equal(userPayload.facts.focus.totalSA, 2);
      assert.equal(userPayload.facts.focus.overdueSA, 1);
      return Response.json({ choices: [{ message: { content: '今天超时最多的是周销售（1次）和王销售（1次）。' } }] });
    }
    if (userPayload.text === '今天谁超时了') {
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        intent: 'ask', scope: null, durationMinutes: null, ref: null, confidence: 0.92,
      }) } }] });
    }
    assert.ok(Array.isArray(userPayload.recentThread) && userPayload.recentThread.length >= 2, 'follow-up turn should include recentThread');
    assert.match(userPayload.recentThread[1].content, /周销售/u);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      intent: 'mute_timeout', scope: 'owner', durationMinutes: 120, ref: '周销售', confidence: 0.95,
    }) } }] });
  });
  const first = await f.send('今天谁超时了');
  assert.match(first.reply.text, /周销售/u);
  const followup = await f.send('把她静音2小时', { parentId: first.reply.id });
  assert.match(followup.reply.text, /已静默负责人 周销售超时提醒/u);
  const view = f.bot.viewMutes();
  assert.equal(view.active.length, 1);
  assert.equal(view.active[0].targetLabel, '负责人 · 周销售');
  assert.equal(modelCalls.length, 3);
  assert.equal(timeout.mock.calls.filter(call => call.arguments[0] === 12000).length, modelCalls.length);
});

test('resolves cross-app staff via union_id/user_id fallback and sends cooldown-gated onboarding hint to unregistered colleagues', async t => {
  const f = fixture(t);
  const cross = f.directory.login({ appId: 'cli_other', tenantKey: 'tenant', openId: 'ou_cross_old', unionId: 'on_cross_shared', name: '跨应用销售' });
  f.storage.read(db => db.prepare('INSERT INTO people_access VALUES (?, ?, ?)').run(cross.id, '["sales_rep"]', '["east"]'));
  const crossEvent = f.make('/状态', { openId: 'ou_cross_newapp' });
  crossEvent.event.sender.sender_id.union_id = 'on_cross_shared';
  assert.equal(f.bot.ingest(crossEvent, 'callback'), true);
  // Simulate restart clearing in-memory senderIds cache between ingest and processing
  await f.bot.stop();
  f.bot.start();
  await f.clock.advance(1000);
  const crossReply = f.posts.findLast(p => p.path.includes('/' + crossEvent.event.message.message_id + '/'));
  assert.match(crossReply.text, /0 条生效静默/u);

  const unreg1 = f.make('今天谁超时了', { openId: 'ou_unregistered_colleague' });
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
