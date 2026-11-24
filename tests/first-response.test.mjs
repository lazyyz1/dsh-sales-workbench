import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFirstResponse, workingResponseClock } from '../sales-inbox/first-response.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const time = minutes => Date.parse('2026-11-24T09:30:00+08:00') + minutes * 60000;
const iso = minutes => new Date(time(minutes)).toISOString();
const seller = { id: 'P-sales', name: '销售甲' };
const wecom = { corpId: 'wwTest', externalId: 'external' };
const customer = (id, enteredAt = iso(0), fields = {}) => ({ id, name: id, owner: seller, wecom, enteredAt, ...fields });
const outgoing = (minutes, fields) => ({ direction: 'outgoing', at: iso(minutes), kind: 'text', ...fields });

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
    customer('local', iso(1), { wecom: { ...wecom, local: true } })),
  [{ state: 'unknown', reason: 'unmatched' }, ...Array(3).fill({ state: 'not-tracked' })]);
  unmatched.set(seller.id, [
    { id: 'old-claim', claim: true, firstAt: iso(-1), messages: [outgoing(4)] },
    { id: 'new-claim', claim: true, firstAt: iso(1), messages: [outgoing(3)] },
  ]);
  assert.deepEqual(states(live), [{ state: 'unknown', reason: 'possible-reply', claimIds: ['new-claim'] }]);
  unmatched.clear();
  const evidence = { matched: true, messages: [outgoing(-1), outgoing(1, { autoWelcome: true }), outgoing(2, { kind: 'system' }),
    outgoing(3, { kind: 'placeholder', raw_type: 1002 }), outgoing(11)] };
  byTarget.set(JSON.stringify([seller.id, live.id]), evidence);
  byTarget.set(JSON.stringify(['P-other', live.id]), { matched: true, messages: [outgoing(2)] });
  assert.deepEqual(states(live), [{ state: 'waiting' }]);
  lastSuccessAt = time(6);
  assert.deepEqual(states(live), [{ state: 'unknown', reason: 'collection-not-fresh' }]);
  evidence.messages.push(outgoing(7), outgoing(6, { kind: 'link' }));
  assert.deepEqual(states(live), [{ state: 'replied', at: iso(6), source: 'chat', minutes: 6, ownerId: seller.id }]);
  evidence.messages.push(outgoing(5, { kind: 'placeholder', raw_type: 573 }));
  assert.equal(states(live)[0].at, iso(5));
  const other = { id: 'P-other', name: '销售乙' };
  const transferred = { ...live, owner: other, events: [{ type: 'handoff', at: iso(8), fromOwner: seller, toOwner: other }] };
  assert.equal(states(transferred)[0].ownerId, seller.id);
});

test('working-time clock defers after-hours intake and carries minutes into the next work window', () => {
  const at = value => Date.parse('2026-11-' + value + '+08:00');
  const open = '09:00-21:00';
  assert.deepEqual(workingResponseClock(at('24T21:02:00'), at('25T08:59:00'), open), { working: false, elapsed: 0 });
  assert.deepEqual(workingResponseClock(at('24T21:02:00'), at('25T09:00:00'), open), { working: true, elapsed: 0 });
  assert.deepEqual(workingResponseClock(at('24T20:57:00'), at('25T09:02:00'), open), { working: true, elapsed: 300000 });
  assert.deepEqual(workingResponseClock(at('24T23:55:00'), at('25T00:05:00'), '22:00-02:00'), { working: true, elapsed: 600000 });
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
    config: { workerHome: folder, archiveHome: folder, env: {}, createFeishuLogin(args) {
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
  assert.deepEqual(report.firstResponse, [{ ...owner.person, replied: 1, averageMinutes: 10, medianMinutes: 10, overdue: 0, unknown: 0 }]);
});
