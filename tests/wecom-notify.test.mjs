import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { createFirstResponse } from '../sales-inbox/first-response.mjs';
import { prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';
import { weComOwnerId } from '../sales-inbox/sales-wecom-login.mjs';

test('queued top-tier first and follow-up timeouts move to the new Feishu group without duplicate sends', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-feishu-group-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const firstLead = { ...customer('first'), events: [] };
  const followLead = { ...customer('follow', { memberId: 'bob' }), events: [] };
  const leads = [firstLead, followLead];
  const notify = { enabled: true, enabledAt: at('09:00'), firstResponseAlerts: true, followupResponseAlerts: true, feishu: { chatId: 'oc_old' } };
  let time = Date.parse(at('10:15'));
  let switchOnLookup = true;
  const sent = [];
  const evidenceReads = [];
  const ledger = createNotifications({ folder, readConfig: () => ({ corpId, notify }), now: () => time,
    loadLeads: () => leads, peopleFor: () => leads.map(lead => lead.owner),
    firstResponse: createFirstResponse({ readConfig: () => ({ notify }), readLocalEvidence(owners) {
      evidenceReads.push(owners);
      return { byTarget: new Map(leads.filter(lead => !owners || owners.includes(lead.owner.id)).map(lead => [
        JSON.stringify([lead.owner.id, lead.id]), { matched: true, messages: lead === firstLead ? [] :
          [{ at: at('09:01'), direction: 'outgoing', kind: 'text' }] },
      ])), unmatched: new Map() };
    }, collectionEmployees: () => leads.map(lead => ({ ownerId: lead.owner.id, lastSuccessAt: time })) }),
    followupResponse: { snapshot: rows => new Map(rows.filter(lead => lead === followLead)
      .map(lead => [lead.id, { state: 'waiting', roundId: 'message-1', since: at('09:05') }])) },
    fetchImpl: () => assert.fail('unexpected network request'),
    feishu: { configured: () => true, appId: () => 'cli_fixture',
      async resolveGroupMentions() {
        if (switchOnLookup) { switchOnLookup = false; notify.feishu.chatId = 'oc_new'; }
        return new Map();
      },
      async send(row) { sent.push([row.type, row.recipient]); return 'om_' + sent.length; },
      update: () => assert.fail('unexpected card update'),
    } });
  await ledger.tick();
  assert.deepEqual(sent, []);
  const topTiers = ['first-response-30', 'followup-response-60'];
  for (const type of topTiers) {
    const entry = ledger.status().recent.find(row => row.type === type && row.recipient === 'oc_old');
    assert.equal(entry.status, 'skipped');
    assert.match(entry.reason, /群或通道已变化/);
  }
  assert.deepEqual(evidenceReads[0], undefined, 'planning uses the batch projection');
  assert.ok(evidenceReads.some(owners => owners?.length === 1 && owners[0] === firstLead.owner.id));
  assert.ok(evidenceReads.some(owners => owners?.length === 1 && owners[0] === followLead.owner.id));
  for (const chatId of ['oc_new', 'oc_new', 'oc_old', 'oc_third']) {
    time += 1000;
    notify.feishu.chatId = chatId;
    await ledger.tick();
  }
  assert.deepEqual(sent, topTiers.map(type => [type, 'oc_new']));
});

const day = '2026-11-24';
const corpId = 'wwFixture';
const at = clock => day + 'T' + clock + ':00+08:00';
const json = body => Response.json(body);
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function customer(name, options = {}) {
  const externalId = Buffer.from(name).toString('hex');
  return prepareWeComImport({ corpId, externalId, name, enteredAt: at('09:00'),
    memberId: 'alice', ownerName: '相同的显示名', ...options }, at('09:00'), null, RequestError);
}
function setup(t, overrides = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-notify-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const config = { corpId, secret: 'fixture', collector: { mode: 'realtime' }, notify: { enabled: true, channel: 'wecom', firstResponseAlerts: true, followupResponseAlerts: true, enabledAt: '2026-11-23T20:00:00+08:00', agentId: 100001, managerUserIds: ['boss'], ...overrides } };
  const leads = [];
  const messages = new Map();
  const matched = new Set();
  const calls = [];
  const requests = [];
  let time = Date.parse(at('09:00'));
  let tokens = 0;
  let onToken = () => {};
  let send = () => json({ errcode: 0 });
  const create = () => createNotifications({
    folder, now: () => time, readConfig: () => config, loadLeads: () => leads,
    firstResponse: createFirstResponse({ readConfig: () => config, now: () => time,
      readLocalEvidence: () => ({ byTarget: new Map(leads.filter(lead => matched.has(lead.id) || messages.has(lead.id))
        .map(lead => [JSON.stringify([lead.owner.id, lead.id]), { matched: true, messages: messages.has(lead.id)
          ? [{ direction: 'outgoing', at: messages.get(lead.id), kind: 'text' }] : [] }])), unmatched: new Map() }),
      collectionEmployees: () => leads.map(lead => ({ ownerId: lead.owner.id, lastSuccessAt: time })),
    }),
    peopleFor: values => [...new Map(values.map(lead => [lead.owner.id, lead.owner])).values()],
    knownMembers: () => ['alice', 'bob'],
    fetchImpl(url, options) {
      requests.push(url.pathname);
      if (url.pathname.endsWith('/gettoken')) {
        onToken();
        return json({ errcode: 0, access_token: 'token-' + ++tokens, expires_in: 600 });
      }
      assert.equal(url.pathname, '/cgi-bin/message/send');
      assert.equal(options.method, 'POST');
      const payload = JSON.parse(options.body);
      calls.push({ payload, token: url.searchParams.get('access_token') });
      return send(payload);
    },
  });
  const clock = value => { time = Date.parse(value); };
  return { create, leads, messages, matched, calls, requests, clock, config,
    onSend: fn => { send = fn; }, onToken: fn => { onToken = fn; } };
}

test('new assignment sends once across restart and backfill never sends assignment or first response', async t => {
  const env = setup(t, { workbenchUrl: 'https://workbench.example.test/' });
  env.leads.push(customer('新客户'), customer('存量客户', { backfill: true }));
  assert.equal(env.leads[1].source, '企微存量导入');
  assert.equal(env.leads[0].wecom.memberId, 'alice');
  await env.create().tick();
  await env.create().tick();
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].payload.textcard.title, '新客分配');
  env.clock(at('10:00'));
  await env.create().tick();
  assert.equal(env.create().status().recent.filter(row => row.lead === env.leads[1].id).length, 0);
});

test('first response counts working time, defers after hours, suppresses outgoing, and copies managers', async t => {
  const env = setup(t);
  const overnight = customer('昨夜', { enteredAt: '2026-11-23T21:01:00+08:00' });
  const replied = customer('已回复', { enteredAt: at('09:00') });
  for (const lead of [overnight, replied]) delete lead.events[0].wecomNotice;
  env.leads.push(overnight, replied);
  env.matched.add(overnight.id);
  env.messages.set(replied.id, at('09:01'));
  const notices = env.create();
  env.clock(at('08:59'));
  await notices.tick();
  assert.equal(env.calls.length, 0);
  env.clock(at('09:04'));
  await notices.tick();
  assert.equal(env.calls.length, 0);
  for (const [clock, count] of [['09:05', 1], ['09:15', 2], ['09:30', 3]]) {
    env.clock(at(clock));
    await notices.tick();
    assert.equal(env.calls.length, count);
  }
  assert.deepEqual(env.calls.map(row => row.payload.touser), ['alice', 'boss', 'boss']);
  assert.ok(env.calls.every(row => row.payload.text.content.includes('昨夜')));
  env.clock('2026-11-25T09:41:00+08:00');
  await env.create().tick();
  assert.equal(env.calls.length, 3);
});

test('daily digest groups by owner ID, uses report pending and sends once per business day', async t => {
  const env = setup(t);
  const plan = (name, nextAt, options = {}) => ({ ...customer(name, { backfill: true, ...options }), nextAt });
  env.leads.push(plan('甲今日', day), plan('甲昨日', '2026-11-23'), plan('乙昨日', '2026-11-23', { memberId: 'bob' }),
    { ...plan('已结束', day), queueOverride: 'closed' });
  env.clock(at('09:29'));
  await env.create().tick();
  assert.equal(env.calls.length, 0);
  env.clock(at('09:30'));
  await env.create().tick();
  await env.create().tick();
  const byUser = Object.fromEntries(env.calls.map(({ payload }) => [payload.touser, payload.text.content]));
  assert.equal(env.calls.length, 3);
  assert.match(byUser.alice, /甲今日[\s\S]*甲昨日|甲昨日[\s\S]*甲今日/);
  assert.doesNotMatch(byUser.alice, /乙昨日|已结束/);
  assert.match(byUser.bob, /乙昨日/);
  assert.match(byUser.boss, /甲昨日[\s\S]*乙昨日/);
  assert.doesNotMatch(byUser.boss, /甲今日/);
});

test('dry run records without any request and unknown recipient is skipped while known hashes resolve', async t => {
  const env = setup(t, { enabled: false });
  const unknown = customer('无法解析');
  delete unknown.events[0].wecomNotice;
  unknown.owner.id = weComOwnerId(corpId, 'not-listed');
  delete unknown.wecom.memberId;
  unknown.nextAt = day;
  const known = customer('旧客户', { backfill: true, memberId: 'bob' });
  delete known.wecom.memberId;
  known.wecomOwnerId = known.owner.id;
  known.owner.id = 'linked-account';
  known.nextAt = day;
  env.leads.push(customer('新客'), unknown, known);
  env.clock(at('09:31'));
  await env.create().tick();
  assert.equal(env.calls.length, 0);
  const rows = env.create().status().recent;
  assert.deepEqual(env.requests, []);
  assert.ok(rows.some(row => row.type === 'assigned' && row.status === 'dry-run'));
  assert.ok(rows.some(row => row.type === 'due' && row.recipient === 'bob' && row.status === 'dry-run'));
  assert.ok(rows.some(row => row.status === 'skipped' && row.reason === '无法确定收件人'));
});

test('confirmed failures retry after 1, 5 and 30 minutes then stop; ambiguous delivery never retries', async t => {
  const env = setup(t);
  env.leads.push(customer('新客'));
  env.onSend(() => { throw Object.assign(new Error('fixture failure'), { cause: { code: 'ECONNREFUSED' } }); });
  for (const [clock, count] of [['09:00', 1], ['09:01', 2], ['09:05', 2], ['09:06', 3], ['09:35', 3], ['09:36', 4], ['10:40', 4]]) {
    env.clock(at(clock));
    env.leads[0].firstFollowAt = at('09:00');
    await env.create().tick();
    assert.equal(env.calls.length, count);
  }
  assert.equal(env.create().status().recent[0].attempts, 4);
  const fresh = customer('断线', { enteredAt: at('10:40') });
  fresh.firstFollowAt = at('10:40');
  env.leads.push(fresh);
  env.onSend(() => { throw Object.assign(new Error('fixture failure'), { cause: { code: 'ECONNRESET' } }); });
  await env.create().tick();
  env.clock(at('12:00'));
  await env.create().tick();
  assert.equal(env.calls.length, 5);
  assert.match(env.create().status().recent[0].reason, /送达结果待核对/);
});

test('expired token refreshes once and permanent errcode stops immediately', async t => {
  const env = setup(t);
  env.leads.push(customer('新客'));
  env.leads[0].firstFollowAt = at('09:00');
  env.onSend(() => json({ errcode: env.calls.length === 1 ? 42001 : 48002 }));
  const notify = env.create();
  await notify.tick();
  env.clock(at('12:00'));
  await notify.tick();
  assert.deepEqual(env.calls.map(row => row.token), ['token-1', 'token-2']);
  assert.match(notify.status().recent[0].reason, /48002/);
});

test('first-response retries stop after an outgoing message is recorded', async t => {
  const env = setup(t);
  const lead = customer('重试前回复');
  delete lead.events[0].wecomNotice;
  env.leads.push(lead);
  env.matched.add(lead.id);
  env.clock(at('09:05'));
  env.onSend(() => json({ errcode: 45009 }));
  await env.create().tick();
  assert.equal(env.calls.length, 1);
  env.messages.set(lead.id, at('09:06'));
  env.clock(at('09:06'));
  await env.create().tick();
  assert.equal(env.calls.length, 1);
  assert.ok(env.create().status().recent.every(row => row.status === 'skipped'));
});

test('disabling first-response cancels queued retries without canceling new assignments', async t => {
  const env = setup(t);
  const lead = customer('旧首响重试');
  delete lead.events[0].wecomNotice;
  env.leads.push(lead);
  env.matched.add(lead.id);
  env.clock(at('09:05'));
  env.onSend(() => json({ errcode: 45009 }));
  const notifier = env.create();
  await notifier.tick();
  assert.equal(env.calls.length, 1);
  assert.equal(notifier.status().recent[0].status, 'failed');
  env.config.notify.firstResponseAlerts = false;
  env.config.notify.followupResponseAlerts = false;
  env.leads.push(customer('新客仍通知'));
  env.onSend(() => json({ errcode: 0 }));
  await notifier.tick();
  const recent = notifier.status().recent;
  assert.equal(recent.find(row => row.type === 'first-response-5').reason, '首响超时提醒已关闭');
  assert.equal(recent.find(row => row.type === 'assigned').status, 'sent');
  env.clock(at('09:07'));
  await notifier.tick();
  assert.equal(env.calls.length, 2);
});

test('a first-response switch flipped during token acquisition also prevents sending', async t => {
  const env = setup(t);
  const lead = customer('投递前关闭');
  delete lead.events[0].wecomNotice;
  env.leads.push(lead);
  env.matched.add(lead.id);
  env.clock(at('09:05'));
  env.onToken(() => { env.config.notify.firstResponseAlerts = false; });
  const notifier = env.create();
  await notifier.tick();
  assert.deepEqual(env.requests, ['/cgi-bin/gettoken']);
  assert.equal(notifier.status().recent[0].status, 'skipped');
  assert.equal(notifier.status().recent[0].reason, '首响超时提醒已关闭');
});

test('an enabled notifier records an unresolved owner as skipped without fetching a token', async t => {
  const env = setup(t, { managerUserIds: [] });
  const lead = customer('旧记录');
  delete lead.events[0].wecomNotice;
  delete lead.wecom.memberId;
  lead.owner.id = weComOwnerId(corpId, 'unknown-user');
  env.leads.push(lead);
  env.matched.add(lead.id);
  env.clock(at('09:31'));
  await env.create().tick();
  assert.deepEqual(env.requests, []);
  const [entry] = env.create().status().recent;
  assert.equal(entry.status, 'skipped');
  assert.equal(entry.reason, '无法确定收件人');
});
