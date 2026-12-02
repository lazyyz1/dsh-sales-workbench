import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { updateNotificationSettings } from '../sales-inbox/core/notifications.mjs';
import { createFeishuNotify } from '../sales-inbox/feishu-notify.mjs';
import { createFirstBackfill } from '../sales-inbox/first-backfill.mjs';
import { createFirstResponse } from '../sales-inbox/first-response.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createNotificationMutes, TIMEOUT_MUTED, TIMEOUT_PRE_RESUME } from '../sales-inbox/store/notification-mutes.mjs';
import { prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { fakeClock, memoryStorage } from './fixtures/feishu-bot-offline.mjs';

const minute = 60000;
const tenant = 'tenant';
const at = (time = '10:00') => Date.parse('2026-11-28T' + time + ':00+08:00');
const iso = time => new Date(at(time)).toISOString();
const key = (scope, targetKey, layer = 'tenant', ownerFence) => ({ tenant, scope, layer, targetKey, ownerFence });
const global = key('global', '*');
const corpId = 'ww_fixture';

function directoryFor(t) {
  const folder = mkdtempSync(join(tmpdir(), 'notification-mutes-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('global, owner and customer rules overlap across tenant/team layers and follow owner fences', t => {
  const clock = fakeClock(at());
  const mutes = createNotificationMutes(memoryStorage(t), { now: clock.now });
  const begin = clock.now();
  const mute = (target, duration) => mutes.mute(target, { actorId: 'boss', until: begin + duration * minute });
  mute(global, 5);
  mute(key('global', 'east', 'team'), 10);
  mute(key('owner', 'p1'), 15);
  mute(key('customer', 'a'), 20);
  mute(key('customer', 'a', 'team', 'p1'), 30);
  const original = { tenant, customerId: 'a', ownerId: 'p1', teamIds: ['east'] };
  const moved = { ...original, ownerId: 'p2', teamIds: ['west'] };
  assert.equal(mutes.issue(original, begin), TIMEOUT_MUTED);
  clock.jump(21 * minute);
  assert.equal(mutes.issue(original, begin), TIMEOUT_MUTED);
  assert.equal(mutes.issue(moved, begin), TIMEOUT_PRE_RESUME);
  assert.deepEqual(mutes.effective(moved), { muted: false, resumeFloorAt: begin + 20 * minute });
  clock.jump(9 * minute);
  assert.equal(mutes.issue(original, begin + 29 * minute), TIMEOUT_PRE_RESUME);
  assert.equal(mutes.issue(original, begin + 30 * minute), '');
  assert.equal(mutes.issue({ ...original, tenant: 'other' }, begin), '');
});

test('fresh and upgraded databases persist expiry boundaries, early CAS resume and historical fences across restart', t => {
  const folder = directoryFor(t);
  const initial = initializeWorkbench(folder);
  assert.equal(initial.sqlite, true);
  initial.read(db => db.prepare('SELECT * FROM notification_mutes').all());
  initial.transaction(() => initial.read(db => db.exec(`DROP TABLE notification_mutes; DROP TABLE notification_mute_floors;
    DROP TABLE feishu_bot_audit; DROP TABLE feishu_bot_events; DROP TABLE feishu_bot_confirmations; DROP TABLE feishu_bot_replies;`)));
  initial.close();
  const upgraded = initializeWorkbench(folder, { requirePeople: true });
  assert.equal(upgraded.readOnly, false);
  upgraded.read(db => db.prepare('SELECT * FROM feishu_bot_events').all());
  const clock = fakeClock(at());
  const now = clock.now;
  const mute = createNotificationMutes(upgraded, { now });
  const originalSince = now();
  const rule = mute.mute(global, { until: now() + 40 * minute, actorId: 'owner' });
  const fenceA = key('customer', 'x', 'team', 'first-owner');
  mute.mute(fenceA, { until: now() + 5 * minute, actorId: 'owner' });
  clock.jump(15 * minute);
  assert.equal(mute.resume(global, { expectedRevision: rule.revision + 1 }), null);
  const resumed = mute.resume(global, { expectedRevision: rule.revision });
  assert.equal(resumed.resume_floor_at, now());
  assert.equal(resumed.revision, rule.revision + 1);
  assert.equal(resumed.end_kind, 'manual');
  const fenceB = key('customer', 'x', 'team', 'second-owner');
  const second = mute.mute(fenceB, { until: now() + 8 * minute, actorId: 'owner' });
  upgraded.close();

  clock.jump(20 * minute);
  const reopened = initializeWorkbench(folder, { requirePeople: true });
  const restored = createNotificationMutes(reopened, { now });
  assert.equal(restored.get(fenceB).ended_at, second.muted_until);
  assert.equal(restored.get(fenceB).end_kind, 'expired');
  restored.expire(tenant);
  const historical = restored.effective({ tenant, customerId: 'x', ownerId: 'first-owner' });
  assert.equal(historical.resumeFloorAt, resumed.ended_at);
  assert.equal(restored.effective({ tenant, customerId: 'x', ownerId: 'second-owner' }).resumeFloorAt, second.muted_until);
  assert.equal(restored.issue({ tenant }, originalSince), TIMEOUT_PRE_RESUME);
  assert.equal(restored.issue({ tenant }, resumed.ended_at), '');
  reopened.close();
});

function deliveryFixture(t, channel = 'feishu') {
  const folder = directoryFor(t);
  const clock = fakeClock(at());
  const now = clock.now;
  const mutes = createNotificationMutes(memoryStorage(t), { now });
  const config = { corpId, secret: 'wecom-mock-secret', daily: { reviewAt: '09:00' }, notify: { enabled: true, channel,
    enabledAt: iso('08:00'), deliveryEnabledAt: iso('08:00'), agentId: 1001, managerUserIds: ['manager'],
    feishu: { chatId: 'oc_alerts', appId: 'cli_mutes', appSecret: 'mock-feishu-secret' } } };
  const owner = { id: 'p1', name: 'Alice', status: 'active', feishu_tenant: tenant, wecom_user_id: 'alice' };
  const leads = [];
  const posts = [];
  const edits = [];
  const evidence = new Map();
  const followups = new Map();
  let hooks = {};
  const add = (id, entered, assigned = false) => {
    const lead = prepareWeComImport({ corpId, externalId: id, name: id, memberId: 'alice', ownerName: owner.name,
      enteredAt: iso(entered), addWay: 1 }, iso(entered), null, Error, () => owner);
    if (!assigned) delete lead.events[0].wecomNotice;
    leads.push(lead);
    evidence.set(lead.id, []);
    return lead;
  };
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/gettoken')) {
      await hooks.token?.();
      return Response.json({ errcode: 0, access_token: 'fake-wecom-token', expires_in: 3600 });
    }
    if (path.endsWith('/tenant_access_token/internal')) {
      await hooks.token?.();
      return Response.json({ code: 0, tenant_access_token: 'fake-feishu-token', expire: 3600 });
    }
    if (path.endsWith('/members')) {
      await hooks.members?.();
      return Response.json({ code: 0, data: { items: [{ name: owner.name, member_id: 'ou_p1' }] } });
    }
    const body = JSON.parse(init.body);
    if (init.method === 'PATCH') {
      edits.push({ path, card: JSON.parse(body.content) });
      return Response.json({ code: 0 });
    }
    assert.equal(init.method, 'POST');
    if (channel === 'wecom') {
      assert.equal(path, '/cgi-bin/message/send');
      posts.push(body);
      return hooks.post?.() ?? Response.json({ errcode: 0 });
    }
    assert.equal(path, '/open-apis/im/v1/messages');
    posts.push({ ...body, card: JSON.parse(body.content) });
    return hooks.post?.() ?? Response.json({ code: 0, data: { message_id: 'om_card_' + posts.length,
      chat_id: body.receive_id === 'oc_alerts' ? 'oc_alerts' : 'oc_dm' } });
  };
  const firstResponse = createFirstResponse({ readConfig: () => config, now, readLocalEvidence: () => ({
    byTarget: new Map(leads.map(lead => [JSON.stringify([owner.id, lead.id]), { matched: true, messages: evidence.get(lead.id) }])),
    unmatched: new Map(),
  }), collectionEmployees: () => [{ ownerId: owner.id, lastSuccessAt: now() }] });
  const feishu = createFeishuNotify({ readConfig: () => config, env: {}, now, fetchImpl, companyIdentity: () => ({ tenantKey: tenant }),
    directory: { get: () => owner, feishuOpenIdFor: () => 'ou_p1' } });
  const create = (overrides = {}) => createNotifications({ folder, readConfig: () => config, now, loadLeads: () => leads,
    peopleFor: () => [owner], firstResponse, feishu, fetchImpl,
    collectionEmployees: () => [{ ownerId: owner.id, corpId, wecomUserId: 'alice', lastSuccessAt: now() }],
    followupResponse: {
      snapshot: rows => new Map(rows.filter(row => followups.has(row.id)).map(row => [row.id, followups.get(row.id)])),
      responseForRound: () => undefined,
    },
    recipients: { admins: () => [], byWeCom: (_corp, id) => id,
      canReceiveCustomer: () => true, forLead: lead => lead.owner?.id, toWeCom: id => id === owner.id ? 'alice' : id },
    timeoutMuteIssue: (lead, since, when) => mutes.issue({ tenant, customerId: lead.id, ownerId: lead.owner.id }, since, when),
    ...overrides,
  });
  const move = time => clock.jump(at(time) - now());
  const mute = (end = '10:30') => mutes.mute(global, { actorId: 'boss', until: at(end) });
  const rows = () => {
    const db = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'), { readOnly: true });
    try { return db.prepare('SELECT * FROM wecom_notifications ORDER BY rowid').all(); }
    finally { db.close(); }
  };
  return { config, add, posts, edits, evidence, followups, create, move, mute, mutes, rows, feishu, setHooks: value => { hooks = value; } };
}

for (const channel of ['feishu', 'wecom']) {
  test(`${channel} marks future retry rows while muted, preserves timeout facts and resumes with zero backlog`, async t => {
    const f = deliveryFixture(t, channel);
    const retry = f.add('retry', '09:53');
    f.setHooks({ post: () => channel === 'wecom' ? Response.json({ errcode: 45009 }) : new Response(null, { status: 503 }) });
    // Feishu only retries failures confirmed unsent; a failed token request provides that guarantee.
    if (channel === 'feishu') f.setHooks({ token: () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }); } });
    const notices = f.create();
    await notices.tick();
    assert.equal(f.rows().find(row => row.lead === retry.id).status, 'failed');
    f.setHooks({});
    f.move('10:01');
    f.mute('10:35');
    const assigned = f.add('assigned', '10:00', true);
    for (let i = 0; i < 24; i++) f.add('older-' + i, '09:15');
    await notices.tick();
    const oldRetry = f.rows().find(row => row.lead === retry.id);
    assert.equal(oldRetry.status, 'skipped');
    assert.equal(oldRetry.reason, TIMEOUT_MUTED);
    assert.equal(f.rows().find(row => row.lead === assigned.id).status, 'sent');
    assert.equal(notices.timeouts('2026-11-28').length, 24);
    const delivered = f.posts.length;
    f.move('10:36');
    await f.create().tick();
    assert.equal(f.posts.length, delivered);
    const startsAtFloor = f.add('boundary', '10:35');
    f.move('10:41');
    await f.create().tick();
    assert.deepEqual(f.rows().filter(row => row.lead === startsAtFloor.id).map(row => [row.type, row.status]), [['first-response-5', 'sent']]);
    assert.equal(f.config.notify.deliveryEnabledAt, iso('08:00'));
  });
}

test('Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh', async t => {
  const lookup = deliveryFixture(t);
  lookup.add('member-race', '09:50');
  lookup.setHooks({ members: () => lookup.mute() });
  await lookup.create().tick();
  assert.equal(lookup.posts.length, 0);
  assert.equal(lookup.rows()[0].reason, TIMEOUT_MUTED);

  for (const channel of ['feishu', 'wecom']) {
    const f = deliveryFixture(t, channel);
    f.add('token-race', '09:50');
    f.setHooks({ token: () => f.mute() });
    // Supply a fresh member result so that Feishu's token lookup occurs inside send(), before its POST.
    await f.create({ feishu: { ...f.feishu, resolveGroupMentions: async () => new Map() } }).tick();
    assert.equal(f.posts.length, 0);
    assert.equal(f.rows()[0].reason, TIMEOUT_MUTED);
  }
});

test('manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor', async t => {
  const f = deliveryFixture(t);
  const lead = f.add('following', '09:00');
  f.evidence.set(lead.id, [{ direction: 'outgoing', kind: 'text', at: iso('09:05') }]);
  f.followups.set(lead.id, { state: 'waiting', roundId: 'old-round', since: iso('09:20') });
  f.setHooks({ token: () => {
    const mute = f.mute();
    f.mutes.resume(global, { expectedRevision: mute.revision });
  } });
  await f.create({ feishu: { ...f.feishu, resolveGroupMentions: async () => new Map() } }).tick();
  assert.equal(f.posts.length, 0);
  assert.equal(f.rows()[0].type, 'followup-response-30');
  assert.equal(f.rows()[0].reason, TIMEOUT_PRE_RESUME);
  f.setHooks({});
  f.move('10:40');
  await f.create().tick();
  assert.equal(f.posts.length, 0);
  f.followups.set(lead.id, { state: 'waiting', roundId: 'new-round', since: iso('10:00') });
  await f.create().tick();
  assert.equal(f.posts.length, 1);
});

test('assigned and daily cards still send and a sent timeout card still patches green during mute', async t => {
  const f = deliveryFixture(t);
  const first = f.add('old', '09:50');
  const notices = f.create();
  await notices.tick();
  const id = f.rows()[0].message_id;
  assert.equal(f.rows()[0].card_tenant, tenant);
  assert.equal(f.rows()[0].card_chat_id, 'oc_alerts');
  f.move('10:01');
  f.mute();
  f.add('new-assignment', '10:01', true);
  f.evidence.set(first.id, [{ direction: 'outgoing', kind: 'text', at: iso('10:01') }]);
  await f.create({ dailyReviewRows: () => [{ id: 'p1', hasBusiness: true, automaticallyCounted: 1 }] }).tick();
  assert.deepEqual(f.rows().map(row => [row.type, row.status]), [
    ['first-response-5', 'sent'], ['assigned', 'sent'], ['daily-review', 'sent'],
  ]);
  assert.ok(f.edits.some(edit => edit.path.endsWith('/' + id) && edit.card.header.template === 'green'));
});

test('first collection suppresses historical first-response and follow-up cards, then admits a new round', async t => {
  const f = deliveryFixture(t);
  f.config.collector = { mode: 'realtime' };
  Object.assign(f.config.notify, { firstResponseAlerts: true, followupResponseAlerts: true });
  const owner = { id: 'p1', name: '销售' };
  const service = createFirstBackfill({ storage: memoryStorage(t), now: () => at('10:00') });
  const token = service.start({ id: 'pc', row: { tenant }, person: owner }, 'archive', []);
  const allowed = (id, since) => service.timeoutAllowed(tenant, id, since, false);
  const notices = f.create({ timeoutAllowed: allowed, timeoutMuteIssue: (lead, since) => allowed(lead.owner.id, since) ? '' : '历史会话' });
  const lead = f.add('old-round', '09:30');
  lead.enteredAt = '2026-11-27T09:30:00+08:00';
  f.followups.set(lead.id, { state: 'waiting', roundId: 'historical', since: '2026-11-27T09:40:00+08:00' });
  await notices.tick();
  assert.deepEqual(f.posts, []);
  service.manage(tenant, owner.id, token.id, 'accept', 'admin');
  await notices.tick();
  assert.deepEqual(f.posts, []);
  f.add('current-round', '09:58');
  f.move('10:08');
  await notices.tick();
  assert.ok(f.rows().some(row => row.type === 'first-response-5' && row.status === 'sent'));
  assert.ok(f.rows().every(row => row.lead !== lead.id));
});

test('settings save validates bot configuration without taking mute rows or changing deliveryEnabledAt', () => {
  const prior = { notify: { enabled: true, channel: 'feishu', enabledAt: iso('08:00'), deliveryEnabledAt: iso('08:30'),
    feishu: { chatId: 'oc_alerts' } } };
  const next = updateNotificationSettings(prior, { botMode: 'ws', botAiMode: 'deepseek', botOpenId: 'ou_bot',
    botAllowDm: true, botRequireGlobalConfirmation: true, mutes: [{ mutedUntil: iso('10:00') }] }, at());
  assert.equal(next.notify.deliveryEnabledAt, iso('08:30'));
  assert.deepEqual(next.notify.bot, { mode: 'ws', aiMode: 'deepseek', botOpenId: 'ou_bot', allowDm: true,
    requireGlobalConfirmation: true, enabledAt: iso('10:00') });
  assert.equal(next.notify.mutes, undefined);
  assert.throws(() => updateNotificationSettings(prior, { botAllowDm: 'true' }, at()), { code: 'INVALID_NOTIFY' });
});
