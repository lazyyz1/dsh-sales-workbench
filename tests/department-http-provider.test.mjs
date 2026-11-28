import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { bossBoardPath, bossSalesPath, createBossBoard } from '../sales-inbox/platform/boss-board.mjs';
import { createHttpDepartmentManifest, validateDepartmentSnapshot, verifyDepartmentSnapshotRequest } from '../sales-inbox/platform/department-http-provider.mjs';
import { createPlatformRegistry } from '../sales-inbox/platform/registry.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const at = Date.parse('2026-11-27T08:00:00.000Z');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const trust = { issuer: 'workbench-fixture', audience: 'hr-fixture', tenantId: 'tenant-a', department: 'hr',
  keyFor: kid => kid === 'current' ? publicKey : undefined };
const url = 'https://hr.example.test/internal/boss-board/v1/departments/hr/snapshot';
const act = (role = 'boss', tenantId = 'tenant-a') => actorContext('P-2', role, null, { tenantId });
const people = [{ personId: 'P-2', name: 'Second' }, { personId: 'P-1', name: 'First' }];
const salesMember = { personId: 'P-1', name: 'First', deviceOnline: true, lastSyncAt: '2026-11-27T07:00:00Z',
  businessActivity: { followed: 4, phoneCalls: 2, newCustomers: 1 } };

function sample(query, patch = {}) {
  return { schemaVersion: 1, department: 'hr', status: 'ok', watermark: query.asOf,
    coverage: { sampleSize: 1 }, metrics: [{ metricId: 'hr.present', value: 1, tone: 'good' }],
    members: [{ personId: 'P-1', attendance: 'present' }], ...patch };
}

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-department-v1-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let atNow = at;
  let transport = (query) => Response.json(sample(query));
  const calls = [];
  const warnings = [];
  const now = () => atNow;
  const options = { id: 'hr', url, issuer: trust.issuer, audience: trust.audience, kid: 'current', privateKey };
  const hr = createHttpDepartmentManifest(options, { now, logger: { warn: (...args) => warnings.push(args) },
    fetchImpl: (target, init) => {
      const { query } = verifyDepartmentSnapshotRequest({ ...trust, tenantId: JSON.parse(init.body).tenantId,
        authorization: init.headers.Authorization, body: init.body, now });
      calls.push({ target, init, query });
      return transport(query, init.signal);
    } });
  const sales = { ...hr, id: 'sales', name: 'sales', storageScope: 'sales', permissions: [],
    bossBoardProvider: { schemaVersion: 1, read: () => ({ members: [salesMember, { personId: 'P-2' }], metrics: [] }) } };
  const registry = createPlatformRegistry({ storage, manifests: [sales, hr], now });
  const handle = createBossBoard({ registry: () => registry, profile: () => ({ timezone: 'Asia/Shanghai' }), now,
    people: () => [...people, people[0]] });
  return { calls, warnings, now, advance: ms => { atNow += ms; }, setTransport: value => { transport = value; },
    async get(path = bossBoardPath, actor = act()) {
      const response = await handle(new Request('https://sales.example.test' + path, {
        headers: { cookie: 'private-browser-cookie', authorization: 'Bearer private-browser-token' },
      }), actor);
      return { status: response.status, body: await response.json() };
    } };
}

const card = (board, department) => board.body.departments.find(row => row.department === department);

test('sales-only aliases short-circuit remote work and fuse authorized to-date cache across ranges', async t => {
  const f = fixture(t);
  assert.equal((await f.get(bossBoardPath, act('sales_rep'))).status, 403);
  assert.equal((await f.get(bossSalesPath)).body.members[0].attendance, 'unknown');
  assert.equal((await f.get('/sales/team-api/boss-board-sales')).body.members[0].attendance, 'unknown');
  assert.equal(f.calls.length, 0);
  const week = await f.get(bossBoardPath + '?range=week');
  assert.equal(week.status, 200);
  assert.equal(card(week, 'hr').status, 'ok');
  assert.deepEqual(f.calls[0].query, {
    schemaVersion: 1, tenantId: 'tenant-a', range: 'week', timezone: 'Asia/Shanghai', from: '2026-11-23',
    to: '2026-11-27', asOf: new Date(at).toISOString(), scope: 'ALL', personIds: ['P-1', 'P-2'],
  });
  const { init, target } = f.calls[0];
  assert.equal(target, url);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Authorization', 'Content-Type', 'X-Request-Id']);
  const month = await f.get(bossSalesPath + '?range=month');
  assert.deepEqual(month.body.members[0], { ...salesMember, attendance: 'present' });
  assert.equal(month.body.members[1].attendance, 'unknown');
  assert.equal((await f.get(bossSalesPath, act('boss', 'tenant-b'))).body.members[0].attendance, 'unknown');
  const hrSales = await f.get(bossSalesPath, act('hr_admin'));
  assert.equal(hrSales.body.status, 'forbidden');
  assert.deepEqual(hrSales.body.members, []);
  assert.equal((await f.get(bossBoardPath + '?range=week')).status, 200);
  assert.equal(f.calls.length, 1);
  const fullMonth = await f.get(bossBoardPath + '?range=month');
  assert.equal(f.calls.at(-1).query.from, '2026-11-01');
  assert.equal(f.calls.at(-1).query.to, '2026-11-27');
  assert.deepEqual(card(fullMonth, 'sales').members[0], { ...salesMember, attendance: 'present' });
  f.advance(24 * 60 * 60 * 1000);
  assert.equal((await f.get(bossSalesPath)).body.members[0].attendance, 'unknown');
  assert.equal(f.calls.length, 2);
});

test('HTTP reads coalesce and timeout or a 5xx uses stale data inside the permitted window', async t => {
  const f = fixture(t);
  f.setTransport(async query => { await delay(10); return Response.json(sample(query)); });
  const [first, second] = await Promise.all([f.get(), f.get()]);
  assert.deepEqual(first, second);
  assert.equal(f.calls.length, 1);
  const watermark = card(first, 'hr').watermark;
  f.advance(30_001);
  let aborted = false;
  f.setTransport((_query, signal) => {
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    return new Promise(() => {});
  });
  const started = performance.now();
  const timedOut = await f.get();
  assert.equal(aborted, true);
  assert.ok(performance.now() - started < 1500);
  assert.equal(timedOut.status, 200);
  assert.equal(card(timedOut, 'hr').status, 'delayed');
  assert.equal(card(timedOut, 'hr').watermark, watermark);
  assert.deepEqual(card(timedOut, 'sales').members[0], { ...salesMember, attendance: 'present' });
  f.setTransport(() => new Response(null, { status: 503 }));
  assert.equal(card(await f.get(), 'hr').watermark, watermark);
  f.advance(270_000);
  const expired = await f.get();
  assert.equal(expired.status, 200);
  assert.equal(card(expired, 'hr').status, 'delayed');
  assert.equal(card(expired, 'hr').watermark, null);
  assert.deepEqual(card(expired, 'hr').members, []);
});

test('401 and 403 invalidate prior data, including the sales attendance lookup', async t => {
  const f = fixture(t);
  for (const status of [401, 403]) {
    f.setTransport(query => Response.json(sample(query)));
    assert.equal(card(await f.get(), 'hr').status, 'ok');
    f.advance(30_001);
    f.setTransport(() => new Response(null, { status }));
    const denied = await f.get();
    assert.equal(card(denied, 'hr').status, 'forbidden');
    assert.equal(denied.status, 200);
    assert.deepEqual(card(denied, 'hr').metrics, []);
    assert.equal((await f.get(bossSalesPath)).body.members[0].attendance, 'unknown');
    f.setTransport(() => new Response(null, { status: 503 }));
    assert.deepEqual(card(await f.get(), 'hr').members, []);
  }
  assert.deepEqual(f.warnings.map(args => args[2]), [401, 403]);
});

test('strict remote schema rejects unauthorized members, unknown fields and future watermarks', async t => {
  const f = fixture(t);
  for (const patch of [
    { tenantId: 'other' }, { department: 'am' }, { schemaVersion: 2 }, { watermark: '2026-11-28T07:00:00Z' },
    { watermark: '2026-11-27T08:00:00.000001Z' },
    { members: [{ personId: 'P-other', attendance: 'present' }] },
    { members: [{ personId: 'P-1', attendance: 'present', salary: 99 }] },
    { members: [{ personId: 'P-1', attendance: 'present' }, { personId: 'P-1', attendance: 'late' }] },
    { coverage: { sampleSize: -1 } }, { metrics: [{ metricId: 'hr.a', value: 1, tone: 'bad' }] },
    { metrics: [{ metricId: 'hr.a', value: 1 }, { metricId: 'hr.a', value: 2 }] },
  ]) {
    f.setTransport(query => Response.json(sample(query, patch)));
    assert.equal(card(await f.get(), 'hr').status, 'delayed');
  }
  f.setTransport(() => new Response(null, { status: 302, headers: { location: 'https://other.example.test/' } }));
  assert.equal(card(await f.get(), 'hr').status, 'delayed');
  f.setTransport(query => Response.json(sample(query, { status: 'unconfigured' })));
  const unconfigured = card(await f.get(), 'hr');
  assert.equal(unconfigured.status, 'unconfigured');
  assert.deepEqual(unconfigured.members, []);
  assert.deepEqual(unconfigured.metrics, []);
  assert.equal(unconfigured.watermark, null);
  const query = f.calls[0].query;
  assert.throws(() => validateDepartmentSnapshot(sample(query, { metrics: [{ metricId: 'hr.a', value: Infinity }] }), 'hr', query));
});

test('snapshot verifier binds the JWT to raw bytes, audience, department, trusted key and tenant', async t => {
  const f = fixture(t);
  await f.get();
  const { init, query } = f.calls[0];
  const verify = patch => verifyDepartmentSnapshotRequest({ ...trust, now: f.now,
    authorization: init.headers.Authorization, body: init.body, ...patch });
  const result = verify();
  assert.deepEqual(result.query, query);
  assert.equal(result.claims.exp - result.claims.iat, 60);
  for (const patch of [
    { body: Buffer.concat([init.body, Buffer.from(' ')]) }, { tenantId: 'tenant-b' }, { department: 'am' },
    { audience: 'other' }, { issuer: 'other' }, { keyFor: () => generateKeyPairSync('ed25519').publicKey },
    { now: () => at + 60_000 }, { now: () => at - 1000 },
  ]) assert.throws(() => verify(patch), { status: 401 });
});

test('real loopback POST verifies raw HTTP bytes and does not follow a redirect', async t => {
  let redirect = false;
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ url: request.url, method: request.method, headers: request.headers });
    if (redirect) {
      response.writeHead(302, { location: '/unexpected' }).end();
      return;
    }
    try {
      const { query } = verifyDepartmentSnapshotRequest({ ...trust, now: () => at,
        authorization: request.headers.authorization, body: Buffer.concat(chunks) });
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(sample(query)));
    } catch {
      response.writeHead(401).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const endpoint = 'http://127.0.0.1:' + server.address().port + new URL(url).pathname;
  const options = { id: 'hr', url: endpoint, issuer: trust.issuer, audience: trust.audience, kid: 'current', privateKey };
  assert.throws(() => createHttpDepartmentManifest(options));
  const { bossBoardProvider } = createHttpDepartmentManifest({ ...options, allowLoopbackHttp: true }, { now: () => at });
  const query = { schemaVersion: 1, tenantId: trust.tenantId, range: 'today', timezone: 'Asia/Shanghai',
    from: '2026-11-27', to: '2026-11-27', asOf: new Date(at).toISOString(), scope: 'ALL', personIds: ['P-1'] };
  const first = await bossBoardProvider.read(query, null, null, { permissionVersion: 'fixture' });
  assert.equal(first.status, 'ok');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers.cookie, undefined);
  assert.match(requests[0].headers['x-request-id'], /^[a-f0-9-]{36}$/);
  redirect = true;
  const redirected = await bossBoardProvider.read(query, null, null, { permissionVersion: 'redirect-test' });
  assert.equal(redirected.status, 'delayed');
  assert.deepEqual(requests.map(row => row.url), [new URL(url).pathname, new URL(url).pathname]);
});
