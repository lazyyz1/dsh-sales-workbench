// Run "node tests/phase3c-load.mjs" with or without --rollout-file. Identities, cards
// and clocks are synthetic. Only the fixture's two loopback servers are used.
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readStandaloneRollout } from '../deploy/linux/standalone-rollout-file.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';

const customers = '/sales/m-api/customers';
const issuePath = '/sales/team-api/pc-mobile-session';
const bootstrap = '/sales/team-api/customers?view=bootstrap';
const sales = '/?sales-entry=workbench';
const tenantKey = 'synthetic-sales', corpId = 'wwSynthetic';
const initial = Date.parse('2026-12-24T08:00:00+08:00');
const denied = [401, 403];

function createUser(f, index) {
  const userId = 'load' + index;
  const identity = { tenantKey, appId: 'cli_synthetic', userId, openId: 'ou_' + userId, name: '业务员' + index };
  const { id } = f.accounts.directory.login(identity);
  f.accounts.directory.bind(id, { corpId, userId, name: '接待' + index });
  const externalId = 'client' + index;
  const lead = {
    id: weComCustomerId(corpId, externalId), tenantKey, name: '合成客户' + index, source: '企业微信',
    enteredAt: new Date(f.now()).toISOString(), stage: '待首联', events: [], owner: { id, name: identity.name },
    wecom: { corpId, userId, externalId, memberId: userId, memberName: '接待' + index },
  };
  lead.crmV2 = legacyToCrmV2({ lead, today: '2026-12-24' }).crmV2;
  f.storage.insertCustomer(lead);
  const login = () => {
    const response = f.accounts.loginCompanyFeishu(identity, { tenantKey });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie').split(';')[0], employeeId: id };
  };
  return { index, id, lead: lead.id, path: customers + '/' + lead.id, login, primary: login(), second: login() };
}

async function batch(items, operation) {
  const results = await Promise.allSettled(items.map(operation));
  const failed = results.find(item => item.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map(item => item.value);
}

function percentiles(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const at = p => +ordered[Math.ceil(p * ordered.length) - 1].toFixed(1);
  return { requests: ordered.length, p50: at(.5), p95: at(.95), p99: at(.99), max: at(1) };
}

export async function runConcurrency({ employees = 16, rounds = 24, fileRollout = false, pauseMs = 0 } = {}) {
  assert.ok(Number.isInteger(employees) && employees >= 2 && employees <= 32);
  assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 60);
  assert.ok(Number.isInteger(pauseMs) && pauseMs >= 0 && pauseMs <= 5000);
  let readRollout, rolloutReads = 0;
  const f = await createSalesFixture(null, {
    standaloneSales: true, startAt: initial,
    standaloneRollout: fileRollout ? () => { rolloutReads++; return readRollout(); } : undefined,
  });
  const latency = {}, statuses = {}, spans = [];
  let active = 0, peak = 0, unexpectedResponses = 0, duplicateReceipts = 0, optimisticConflicts = 0, guardedRequests = 0;
  const request = async (name, session, path, body, expected = [200]) => {
    const started = performance.now();
    peak = Math.max(peak, ++active);
    try {
      // Match sales-team.js after the shell handshake. The page and its
      // initial bootstrap have no employee marker; Core still authenticates both.
      const guarded = session.employeeId && /^\/sales\/(team-api|m-api)\//.test(path);
      if (guarded) guardedRequests++;
      const response = await f.send(path, session.cookie, body, {
        token: path.startsWith('/sales/m-api/') ? session.token : undefined,
        headers: guarded ? { 'x-sales-employee-id': session.employeeId } : {},
      });
      const raw = await response.text();
      const { status } = response;
      statuses[status] = (statuses[status] || 0) + 1;
      assert.ok(expected.includes(status), name + ' expected ' + expected + ', got ' + status);
      return { status, data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw };
    } catch (error) {
      unexpectedResponses++;
      throw error;
    } finally {
      (latency[name] ??= []).push(performance.now() - started);
      active--;
    }
  };
  const issue = async session => {
    const { data } = await request('issue', session, issuePath, {});
    assert.equal(data.sessionKind, 'sales_wecom');
    assert.ok(data.token);
    return { ...session, token: data.token };
  };
  const identity = async (u, session) => {
    const { data } = await request('bootstrap', session, bootstrap);
    assert.equal(data.person.id, u.id);
  };
  const own = async (u, session) => {
    const { data } = await request('own', session, u.path);
    assert.equal(data.customer.id, u.lead);
    assert.equal(data.canEdit, true);
    return data;
  };
  const all = async u => {
    const { data } = await request('all', u.primary, customers + '?scope=all&limit=100');
    const ids = data.items.map(row => row.id);
    assert.equal(ids.includes(f.ids.foreign), false);
    assert.equal(ids.includes(u.lead), true);
    assert.equal(new Set(ids).size, ids.length);
    for (const row of data.items) assert.equal(row.canEdit, row.id === u.lead);
  };
  try {
    const users = Array.from({ length: employees }, (_, i) => createUser(f, i));
    if (fileRollout) {
      const path = join(dirname(f.storage.filename), 'rollout.json');
      readRollout = readStandaloneRollout({ DSH_OFFICE_STANDALONE_ROLLOUT_FILE: path });
      writeFileSync(path + '.next', JSON.stringify({ tenantId: tenantKey, sales: users.map(u => u.id), boss: [] }));
      renameSync(path + '.next', path);
    }
    const start = performance.now();
    const next = u => users[(u.index + 1) % users.length];
    await batch(users, async u => {
      const { data } = await request('page', u.primary, sales);
      assert.match(data, /standalone\.js/);
      await identity(u, { cookie: u.primary.cookie });
      // Two windows share one browser cookie; the second browser has its own parent session.
      const [left, right, second] = await batch([u.primary, u.primary, u.second], issue);
      assert.ok(left.token === right.token, 'same parent must reuse its PC credential');
      assert.ok(left.token !== second.token, 'separate parents need distinct credentials');
      Object.assign(u, { primary: left, right, second });
    });
    await batch(users, async u => {
      const peer = next(u);
      const { data } = await request('mine', u.primary, customers);
      assert.deepEqual(data.items.map(row => row.id), [u.lead]);
      await all(u);
      await request('foreign', u.primary, customers + '/' + f.ids.foreign, undefined, [404]);
      await request('wrongParent', { ...u.second, token: u.primary.token }, u.path, undefined, denied);
      await request('wrongPerson', { ...peer.primary, token: u.primary.token }, u.path, undefined, denied);
      const { data: refusal } = await request('readOnly', u.primary, peer.path + '/quick-note',
        { version: 1, text: '不得写入' }, [403]);
      assert.equal(refusal.code, 'READ_ONLY');
    });
    const steadyStart = performance.now();
    for (let n = 0; n < rounds; n++) {
      const started = performance.now();
      await batch(users, async u => {
        const current = await own(u, u.primary);
        const note = { version: current.version, text: '跟进-' + u.index + '-' + n, idempotencyKey: 'retry-' + n };
        const [a, b, read] = await batch([u.primary, u.right, u.second], (session, i) =>
          i === 2 ? request('peer', session, next(u).path) : request('write', session, u.path + '/quick-note', note));
        assert.equal(a.data.version, current.version + 1);
        assert.deepEqual(a.data, b.data);
        assert.equal(read.data.customer.id, next(u).lead);
        assert.equal(read.data.readOnly, true);
        duplicateReceipts++;
      });
      // Five consecutive rounds fit inside the 5-minute audit interval.
      f.advance(61_000);
      spans.push(+(performance.now() - started).toFixed(1));
      if (pauseMs && n + 1 < rounds) await pause(pauseMs);
    }
    const steadyEnd = performance.now();
    const auditCount = (u, peer) => f.storage.read(db => db.prepare(
      "SELECT count(*) AS n FROM customer_view_audit WHERE tenant_key=? AND viewer_id=? AND customer_id=? AND resource_type='detail'"
    ).get(tenantKey, u.id, peer.lead).n);
    let uniqueNotes = 0;
    for (const u of users) {
      const events = f.storage.getCustomer(u.lead).body.events;
      const notes = events.filter(event => event.source === 'note');
      assert.equal(notes.length, rounds);
      assert.equal(new Set(notes.map(note => note.text)).size, rounds);
      assert.ok(notes.every(note => note.employeeId === u.id && note.text.startsWith('跟进-' + u.index + '-')));
      assert.equal(auditCount(u, next(u)), Math.ceil(rounds / 5));
      assert.equal(auditCount(u, u), 0);
      uniqueNotes += notes.length;
    }
    await batch(users, async u => {
      const card = await own(u, u.second);
      const attempts = await batch([u.primary, u.second], (session, i) =>
        request('race', session, u.path + '/quick-note',
          { version: card.version, text: '竞争-' + i, idempotencyKey: 'race-' + i }, [200,409]));
      assert.deepEqual(attempts.map(r => r.status).sort(), [200,409]);
      assert.equal(attempts.find(r => r.status === 409).data.code, 'VERSION_CONFLICT');
      const winners = f.storage.getCustomer(u.lead).body.events.filter(event => event.text?.startsWith('竞争-'));
      assert.equal(winners.length, 1);
      assert.equal(winners[0].text, '竞争-' + attempts.findIndex(r => r.status === 200));
      optimisticConflicts++;
    });
    const [u, revoked] = users;
    await request('logout', u.primary, '/office-logout', undefined, [302]);
    await request('stale', u.right, u.path, undefined, denied);
    await own(u, u.second);
    const admin = { cookie: f.cookies.admin };
    const access = action => request('access', admin, '/office-api/admin/sales-access', { employeeId: revoked.id, action });
    const before = f.storage.getCustomer(revoked.lead);
    await access('deny');
    await batch(users.slice(1), async activeUser => {
      if (activeUser !== revoked) return own(activeUser, activeUser.primary);
      for (const session of [revoked.primary, revoked.right, revoked.second]) {
        await request('stale', session, revoked.path, undefined, denied);
        await request('staleWrite', session, revoked.path + '/quick-note', { version:before.version, text:'失权后禁止写' }, denied);
      }
    });
    await access('inherit');
    await request('stale', revoked.primary, revoked.path, undefined, denied);
    const fresh = await issue(revoked.login());
    await own(revoked, fresh);
    assert.deepEqual(f.storage.getCustomer(revoked.lead), before);
    // Cross two-hour PC ticket expiry without expiring the eight-hour office login.
    f.advance(2 * 60 * 60_000 + 1000);
    await batch(users, async user => {
      const current = user === u ? user.second : user === revoked ? fresh : user.primary;
      await request('expired', current, user.path, undefined, denied);
      await own(user, await issue(current));
    });
    f.offline(true);
    await batch(users, user => request('outage', user === revoked ? fresh : user.second, bootstrap, undefined, [503]));
    f.offline(false);
    await batch(users, user => identity(user, user === revoked ? fresh : user.second));
    assert.equal(f.stats.harness, 0);
    assert.equal(f.stats.external, 0);
    // Unmarked: page and initial bootstrap per user, two admin requests and one logout.
    assert.equal(guardedRequests + 2 * employees + 3, Object.values(statuses).reduce((a, b) => a + b, 0));
    if (fileRollout) assert.ok(rolloutReads >= employees * rounds * 4);
    return {
      employees, rounds, pauseMs, fileRollout, rolloutReads, guardedRequests, peakInFlight: peak,
      uniqueNotes, duplicateReceipts, optimisticConflicts,
      personalInstances: f.stats.harness, externalCalls: f.stats.external, unexpectedResponses,
      sessionChecks: f.stats.checks, syntheticModelCalls: f.stats.model,
      elapsedMs: Math.round(performance.now() - start), roundsMs: Math.round(steadyEnd - steadyStart),
      roundDurationsMs: spans,
      simulatedMinutes: (f.now() - initial) / 60_000,
      statuses, timingsMs: Object.fromEntries(Object.entries(latency).map(([k,v]) => [k, percentiles(v)])),
      overallMs: percentiles(Object.values(latency).flat()),
    };
  } finally {
    await f.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await runConcurrency({
    fileRollout: process.argv.includes('--rollout-file'),
    pauseMs: process.argv.includes('--paced') ? 3000 : 0,
  }), null, 2));
}
