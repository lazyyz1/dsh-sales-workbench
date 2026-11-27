import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFirstResponse, humanOutgoing, workingResponseClock } from '../sales-inbox/first-response.mjs';
import { systemArchiveTypes } from '../sales-inbox/collector/archive-messages.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createLocalWeComChats, openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';

const time = minutes => Date.parse('2026-11-24T09:30:00+08:00') + minutes * 60000;
const iso = minutes => new Date(time(minutes)).toISOString();
const seller = { id: 'P-sales', name: '销售甲' };
const wecom = { corpId: 'wwTest', externalId: 'external' };
const customer = (id, enteredAt = iso(0), fields = {}) => ({ id, name: id, owner: seller, wecom, enteredAt, ...fields });
const outgoing = (minutes, fields) => ({ direction: 'outgoing', at: iso(minutes), kind: 'text', ...fields });

test('pre-send local evidence only loads the requested owners and keeps their linked and unmatched chats', t => {
  const folder = mkdtempSync(join(tmpdir(), 'scoped-response-evidence-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const chats = createLocalWeComChats(folder);
  const db = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  try {
    const message = db.prepare('INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [owner, lead] of [[seller.id, 'linked'], [seller.id, 'pending'], ['other', 'unrelated']]) {
      message.run(owner, lead, 'reply', iso(2), 'outgoing', 'fixture');
    }
    db.prepare('INSERT INTO employee_chat_claims (id, tenant, source, conversation, name, owner, owner_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('pending', 'tenant', 'source', 'chat', 'Pending', seller.id, seller.name);
  } finally { db.close(); }
  const scoped = chats.firstResponseEvidence([seller.id]);
  assert.ok(scoped.byTarget.has(JSON.stringify([seller.id, 'linked'])));
  assert.ok(!scoped.byTarget.has(JSON.stringify(['other', 'unrelated'])));
  assert.deepEqual(scoped.unmatched.get(seller.id).map(row => row.id), ['pending']);
  assert.equal(chats.firstResponseEvidence().byTarget.size, 3);
  const response = createFirstResponse({ readConfig: () => ({ notify: { enabledAt: iso(0) } }), readLocalEvidence: chats.firstResponseEvidence,
    legacyLinks: { entries: () => [['linked', { customerId: 'live', ownerId: seller.id, conversationId: 'linked' }]] },
    collectionEmployees: () => [], now: () => time(8) });
  const read = options => response.snapshot([customer('live')], time(8), options).get('live');
  assert.equal(read({ scopeLocalEvidence: true }).repliedAt, iso(2));
  assert.deepEqual(read({ scopeLocalEvidence: true }), read());
});

test('first response separates unmatched, stale, matched waiting, valid human replies and the historical cutoff', () => {
  const byTarget = new Map();
  const unmatched = new Map();
  let lastSuccessAt = time(9);
  const response = createFirstResponse({ readConfig: () => ({ notify: { enabledAt: iso(0) } }),
    readLocalEvidence: () => ({ byTarget, unmatched }),
    collectionEmployees: () => [{ ownerId: seller.id, lastSuccessAt }], now: () => time(10) });
  const live = customer('live');
  const states = (...rows) => rows.map(lead => response.snapshot(rows).get(lead.id));
  assert.deepEqual(states(live, customer('past', iso(-1)), customer('backfill', iso(1), { wecom: { ...wecom, backfill: true } }),
    customer('local', iso(1), { wecom: { ...wecom, local: true } })).map(row => row.state),
  ['unknown', 'not-tracked', 'not-tracked', 'not-tracked']);
  assert.equal(states(live)[0].reason, 'unmatched');
  unmatched.set(seller.id, [
    { id: 'old-claim', claim: true, firstAt: iso(-1), messages: [outgoing(4)] },
    { id: 'new-claim', claim: true, firstAt: iso(1), messages: [outgoing(3)] },
  ]);
  assert.equal(states(live)[0].reason, 'possible-reply');
  assert.deepEqual(states(live)[0].claimIds, ['new-claim']);
  unmatched.clear();
  const evidence = { matched: true, messages: [outgoing(-1), outgoing(1, { autoWelcome: true }), outgoing(2, { kind: 'system' }),
    outgoing(3, { kind: 'placeholder', raw_type: 1002 }), outgoing(11)] };
  byTarget.set(JSON.stringify([seller.id, live.id]), evidence);
  byTarget.set(JSON.stringify(['P-other', live.id]), { matched: true, messages: [outgoing(2)] });
  assert.equal(states(live)[0].state, 'waiting');
  lastSuccessAt = time(6);
  assert.equal(states(live)[0].reason, 'collection-not-fresh');
  evidence.messages.push(outgoing(7), outgoing(6, { kind: 'link' }));
  const reply = states(live)[0];
  assert.deepEqual([reply.state, reply.enteredAt, reply.repliedAt, reply.source, reply.naturalMinutes, reply.workingMinutes, reply.ownerId],
    ['replied', iso(0), iso(6), 'chat', 6, 6, seller.id]);
  evidence.messages.push(outgoing(5, { kind: 'placeholder', raw_type: 573 }));
  assert.equal(states(live)[0].at, iso(6));
  const other = { id: 'P-other', name: '销售乙' };
  const transferred = { ...live, owner: other, events: [{ type: 'handoff', at: iso(8), fromOwner: seller, toOwner: other }] };
  assert.equal(states(transferred)[0].ownerId, other.id);
  assert.equal(states(transferred)[0].enteredAt, iso(8));
  const batches = response.snapshotBatches([transferred]).get(live.id);
  assert.deepEqual(batches.map(row => [row.ownerId, row.repliedAt]), [[seller.id, iso(6)], [other.id, null]]);
});

test('18 raw system types and an unknown outgoing placeholder never establish a human response', () => {
  assert.equal(new Set(systemArchiveTypes).size, 18);
  for (const code of systemArchiveTypes) assert.equal(humanOutgoing(outgoing(1, { raw_type: code })), false, String(code));
  const lead = customer('unknown');
  const response = createFirstResponse({ readConfig: () => ({ notify: { enabledAt: iso(0) } }),
    readLocalEvidence: () => ({ byTarget: new Map([[JSON.stringify([seller.id, lead.id]),
      { matched: true, messages: [outgoing(2, { kind: 'placeholder', raw_type: 573 })] }]]), unmatched: new Map() }),
    collectionEmployees: () => [{ ownerId: seller.id, lastSuccessAt: time(3) }], now: () => time(3) });
  assert.equal(response.snapshot([lead]).get(lead.id).reason, 'unverified-message-type');
});

test('working-time clock defers after-hours intake and carries minutes into the next work window', () => {
  const at = value => Date.parse('2026-11-' + value + '+08:00');
  const open = '09:00-21:00';
  assert.deepEqual(workingResponseClock(at('24T21:02:00'), at('25T08:59:00'), open), { working: false, elapsed: 0 });
  assert.deepEqual(workingResponseClock(at('24T21:02:00'), at('25T09:00:00'), open), { working: true, elapsed: 0 });
  assert.deepEqual(workingResponseClock(at('24T20:57:00'), at('25T09:02:00'), open), { working: true, elapsed: 300000 });
  assert.deepEqual(workingResponseClock(at('24T23:55:00'), at('25T00:05:00'), '22:00-02:00'), { working: true, elapsed: 600000 });
  assert.deepEqual(workingResponseClock(at('24T21:00:00'), at('25T21:00:00'), open), { working: false, elapsed: 43200000 });
  assert.deepEqual(workingResponseClock(at('24T23:55:00'), at('25T02:00:00'), '22:00-02:00'), { working: false, elapsed: 7500000 });
  assert.deepEqual(workingResponseClock(at('25T01:59:00'), at('25T22:01:00'), '22:00-02:00'), { working: true, elapsed: 120000 });
});

test('intake and takeover SLA stay on their start dates while timeouts count on the trigger date', () => {
  const before = '2026-11-24T20:57:00+08:00';
  const takeover = '2026-11-25T09:12:00+08:00';
  const next = { id: 'P-next', name: '接管人' };
  const lead = customer('overnight', before, { owner: next,
    events: [{ type: 'handoff', fromOwner: seller, toOwner: next, handoffAt: takeover, at: '2026-11-25T09:15:00+08:00' }] });
  const byTarget = new Map([
    [JSON.stringify([seller.id, lead.id]), { matched: true, messages: [{ from: '我', at: '2026-11-25T09:02:00+08:00' }] }],
    [JSON.stringify([next.id, lead.id]), { matched: true, messages: [{ from: '我', at: '2026-11-25T09:13:00+08:00' }] }],
  ]);
  const response = createFirstResponse({ readConfig: () => ({ notify: { enabledAt: '2026-11-24T09:00:00+08:00' } }),
    readLocalEvidence: () => ({ byTarget, unmatched: new Map() }), collectionEmployees: () => [],
    now: () => Date.parse('2026-11-25T10:00:00+08:00'),
    timeoutsFor: date => date === '2026-11-25' ? [{ owner: seller.id, lead: 'another-previous-intake' }] : [] });
  const initial = response.snapshotBatches([lead]).get(lead.id)[0];
  assert.deepEqual([initial.naturalMinutes, initial.workingMinutes, initial.ownerId], [725, 5, seller.id]);
  const [prior] = response.stats([lead], [seller, next], '2026-11-24');
  assert.deepEqual([prior.replied, prior.averageMinutes, prior.medianMinutes, prior.overdue, prior.cohort.intake], [1, 5, 5, 0, 1]);
  const [former, newOwner] = response.stats([lead], [seller, next], '2026-11-25');
  assert.deepEqual([former.replied, former.overdue, newOwner.cohort.handoff, newOwner.averageMinutes, newOwner.overdue], [0, 1, 1, 1, 0]);
});

test('workbench reply link records one authenticated owner confirmation and daily stats use that evidence', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'r2-reply-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const company = { tenantKey: 'tenant-test' };
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(company));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId: wecom.corpId,
    notify: { enabled: false, enabledAt: iso(-1) } }));
  let accounts;
  const core = createWorkbenchCore({ dataDir: folder, clock: { now: () => time(10) }, fetch: () => assert.fail('unexpected fetch'),
    config: { workerHome: folder, archiveHome: folder, env: { DSH_SALES_CONFIG_KEY: '21'.repeat(32) }, createFeishuLogin(args) {
      accounts = args.accounts;
      return { teamAppId: () => 'cli_test' };
    } } });
  function login(openId) {
    const result = accounts.loginCompanyFeishu({ appId: 'cli_test', openId, name: openId, ...company }, company, false);
    const cookie = result.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, 'cli_test', company.tenantKey);
    accounts.linkWeCom(session, { corpId: wecom.corpId, userId: openId });
    return { cookie, person: session.person };
  }
  const owner = login('ou_owner');
  const other = login('ou_other');
  const storage = workbenchFor(folder);
  const id = weComCustomerId(wecom.corpId, wecom.externalId);
  storage.insertCustomer(customer(id, iso(0), { owner: owner.person }));
  const route = (endpoint, user, body) => core.routes.get('/sales/team-api')(new Request('https://fixture.example/sales/team-api/' + endpoint,
    { headers: { ...(user ? { cookie: user.cookie } : {}), 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }));
  const link = new URL('https://fixture.example/sales/team?' + new URLSearchParams({ customer: id, firstResponse: 'confirm' }));
  assert.equal((await core.routes.get('/sales/team')(new Request(link))).status, 200);
  const body = { customerId: link.searchParams.get('customer') };
  assert.equal((await route('first-response', null, body)).status, 401);
  assert.equal((await route('first-response', other, body)).status, 404);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await route('first-response', owner, body);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).firstResponse.source, 'manual');
  }
  const events = storage.getCustomer(id).body.events;
  assert.equal(events.length, 1);
  assert.equal(events[0].employeeId, owner.person.id);
  const report = await (await route('daily?view=personnel-preview', owner)).json();
  assert.deepEqual(report.firstResponse, [{ ...owner.person, replied: 1, averageMinutes: 10, medianMinutes: 10, overdue: 0, unknown: 0,
    cohort: { intake: 1, handoff: 0, withinSla: 1, missed: 0, lateReply: 0 } }]);
  assert.equal((await route('first-response', owner, { ...body, repliedAt: iso(2) })).status, 400);
  const corrected = await route('first-response', owner, { ...body, repliedAt: iso(2), evidence: '企微消息凭据 #fixture-2' });
  assert.equal(corrected.status, 200);
  const actual = (await corrected.json()).firstResponse;
  assert.deepEqual([actual.source, actual.confirmedByClick, actual.confirmedAt, actual.repliedAt], ['backfill', true, iso(10), iso(2)]);
  const [audit] = storage.getCustomer(id).body.events;
  assert.equal(audit.previousRepliedAt, iso(10));
  assert.equal(audit.realActorId, owner.person.id);
});
