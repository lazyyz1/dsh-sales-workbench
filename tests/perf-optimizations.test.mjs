import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { createOfficeGateway, prepareUserProfile } from '../deploy/linux/office-gateway.mjs';
import { createChatGrading } from '../sales-inbox/chat-grading.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createLeadServices } from '../sales-inbox/core/leads.mjs';
import { openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { salesBoardProjection } from '../sales-inbox/platform/boss-board.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { buildClient } from '../scripts/build-client.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-web-perf-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const auth = { cookie: 'sales_workbench=session' };

test('office caches only successful fingerprinted asset GETs without cookies', async t => {
  const port = await listen(t, http.createServer((req, res) => {
    const { searchParams } = new URL(req.url, 'http://localhost');
    const headers = { 'cache-control': 'no-store', 'content-type': searchParams.get('type') || 'application/javascript' };
    if (searchParams.has('cookie')) headers['set-cookie'] = searchParams.get('cookie') + '=test';
    res.writeHead(Number(searchParams.get('status')) || 200, headers);
    res.end('asset');
  }));
  const gateway = createOfficeGateway({ coreUrl: 'http://localhost', coreProxyToken: 'test',
    pool: { ensure: () => ({ port }) }, fetchImpl: () => Response.json({ personId: 'P-rep', pluginRoles: { sales: 'sales' } }) });
  const origin = 'http://127.0.0.1:' + await listen(t, gateway);
  const asset = '/assets/index-CN7NIWNw.js';
  for (const [path, method, immutable] of [
    [asset + '?v=2', 'GET', true], ['/', 'GET'], ['/api/foo', 'GET'], ['/assets/index.js', 'GET'],
    [asset + '?cookie=session', 'GET'], [asset + '?cookie=dsh-auth-internal', 'GET'],
    [asset + '?type=text/html', 'GET'], [asset + '?status=404', 'GET'], [asset, 'HEAD'], [asset, 'POST'],
  ]) {
    const response = await fetch(origin + path, { method, headers: auth });
    assert.equal(response.headers.get('cache-control'), immutable ? 'public, max-age=31536000, immutable' : 'no-store', path);
    await response.text();
  }
});

test('office coalesces eight concurrent checks for an exact cookie and rechecks immediately on revocation', async t => {
  const allArrived = Promise.withResolvers();
  let received = 0, calls = 0, revoked = false;
  const gateway = createOfficeGateway({ coreUrl: 'http://localhost', coreProxyToken: 'test', pool: { stats: () => ({}) },
    async fetchImpl(_url, { headers }) {
      calls++;
      await allArrived.promise;
      return revoked || headers.cookie !== auth.cookie ? new Response(null, { status: 401 }) :
        Response.json({ personId: 'P-rep', pluginRoles: { sales: 'admin' } });
    } });
  gateway.on('request', () => { if (++received === 9) allArrived.resolve(); });
  const url = 'http://127.0.0.1:' + await listen(t, gateway) + '/office-healthz';
  const status = async headers => {
    const res = await fetch(url, { headers });
    await res.text();
    return res.status;
  };
  const statuses = await Promise.all([...Array.from({ length: 8 }, () => status(auth)), status({ cookie: auth.cookie + '; other=1' })]);
  assert.deepEqual(statuses, [...Array(8).fill(200), 401]);
  assert.equal(calls, 2);
  revoked = true;
  assert.equal(await status(auth), 401);
  assert.equal(calls, 3);
});

test('profile preparation is asynchronous and its stamp skips only a current, valid profile', async t => {
  const root = temporary(t);
  const linux = join(root, 'deploy/linux');
  mkdirSync(join(linux, 'harness'), { recursive: true });
  const template = join(linux, 'harness/package.json');
  writeFileSync(template, JSON.stringify({ dsh: { profile: { bundles: [] } } }));
  const script = join(linux, 'prepare-profile.mjs');
  writeFileSync(script, readFileSync(new URL('../deploy/linux/prepare-profile.mjs', import.meta.url), 'utf8') +
    "\nawait new Promise(resolve => setTimeout(resolve, 40));\nwriteFileSync(join(process.argv[2], 'ran'), 'x', { flag: 'a' });\n");
  const opts = { personId: 'P-employee', isAdmin: false, usersRoot: join(root, 'users'), workspacesRoot: join(root, 'work'),
    repoRoot: root, env: process.env };
  const profile = join(opts.usersRoot, 'P-employee/profiles/web');
  const runs = join(profile, 'ran');
  const first = prepareUserProfile(opts);
  assert.equal(existsSync(runs), false);
  assert.equal((await first).profile, profile);
  const stamp = readFileSync(join(profile, '.profile-stamp'), 'utf8');
  await prepareUserProfile(opts);
  assert.equal(readFileSync(runs, 'utf8'), 'x');
  unlinkSync(join(profile, 'package.json'));
  await prepareUserProfile(opts);
  opts.isAdmin = true;
  await prepareUserProfile(opts);
  assert.notEqual(readFileSync(join(profile, '.profile-stamp'), 'utf8'), stamp);
  appendFileSync(script, '\n');
  await prepareUserProfile(opts);
  appendFileSync(template, '\n');
  await prepareUserProfile(opts);
  assert.equal(readFileSync(runs, 'utf8'), 'xxxxx');
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['unexpected'] } } }));
  await assert.rejects(prepareUserProfile(opts), /bundle list differs/);
});

test('a persisted profile stamp survives a gateway restart and still rejects manifest edits', async t => {
  const root = temporary(t);
  const opts = { personId: 'P-employee', isAdmin: false, repoRoot: root, usersRoot: join(root, 'users'),
    workspacesRoot: join(root, 'work'), env: {}, nodePath: join(root, 'must-not-run') };
  const { profile } = await prepareUserProfile(opts);
  const linux = join(root, 'deploy/linux');
  mkdirSync(join(linux, 'harness'), { recursive: true });
  const template = join(linux, 'harness/package.json'), script = join(linux, 'prepare-profile.mjs');
  const manifest = JSON.stringify({ dsh: { profile: { bundles: [] } } });
  writeFileSync(template, manifest);
  writeFileSync(join(profile, 'package.json'), manifest);
  writeFileSync(script, '');
  const stat = path => {
    const { size, mtimeMs, ctimeMs } = statSync(path);
    return [size, mtimeMs, ctimeMs];
  };
  writeFileSync(join(profile, '.profile-stamp'), JSON.stringify({ isAdmin: false, repoRoot: root,
    patchHash: createHash('sha256').update(readFileSync(join(profile, 'cordis.patch.yml'))).digest('hex'),
    prepareScriptStat: stat(script), harnessPkgStat: stat(template) }));
  assert.equal((await prepareUserProfile(opts)).profile, profile);
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ ...JSON.parse(manifest), unexpected: true }));
  await assert.rejects(prepareUserProfile(opts), /differs from the Linux template/);
});

test('static proxy reuses gzip bytes per path and ETag, evicts old entries and preserves HEAD and 304', async () => {
  let etag = 'W/"1"', reads = 0;
  const proxy = createWorkbenchProxy('http://localhost:3093', 'x'.repeat(32), async (url, { method, headers }) => {
    assert.equal(headers.get('accept-encoding'), 'identity');
    const init = { headers: { ...(etag && { etag }), vary: 'Accept-Encoding' } };
    if (etag && headers.get('if-none-match') === etag) return new Response(null, { ...init, status: 304 });
    const response = new Response(method === 'HEAD' ? null : url.pathname + etag, init);
    const read = response.arrayBuffer.bind(response);
    response.arrayBuffer = () => { reads++; return read(); };
    return response;
  });
  const path = '/sales/team-static/workbench.js';
  const get = (name = path, method = 'GET', headers = {}) => proxy({ path: name }, new Request('http://localhost' + name,
    { method, headers: { 'accept-encoding': 'gzip', ...headers } }));
  const bytes = async (name = path) => {
    const res = await get(name);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('etag'), etag || null);
    assert.equal(res.headers.get('vary'), 'Accept-Encoding');
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    return gunzipSync(await res.arrayBuffer()).toString();
  };
  assert.equal(await bytes(), path + etag);
  assert.equal(await bytes(), path + etag);
  const head = await get(path, 'HEAD');
  assert.equal(head.body, null);
  assert.equal(head.headers.get('content-encoding'), 'gzip');
  const matched = await get(path, 'GET', { 'if-none-match': etag });
  assert.equal(matched.status, 304);
  assert.equal(matched.body, null);
  assert.equal(matched.headers.get('etag'), etag);
  assert.equal(matched.headers.get('vary'), 'Accept-Encoding');
  assert.equal(matched.headers.get('content-encoding'), null);
  assert.equal(reads, 1);
  for (let i = 0; i < 24; i++) await bytes('/sales/team-static/' + i + '.js');
  await bytes();
  assert.equal(reads, 26);
  etag = 'W/"2"';
  assert.equal(await bytes(), path + etag);
  etag = '';
  await bytes();
  await bytes();
  assert.equal(reads, 29);
});

test('boss board uses the scoped yesterday report in the date range, with a fallback for today only', () => {
  const yesterday = '2026-12-02', today = '2026-12-03';
  const calls = [];
  const scoped = id => id === 'P-rep';
  const daily = { aggregate(dates, scope) {
    assert.equal(scope, scoped);
    calls.push(dates);
    return { focus: [], people: [{ id: 'P-rep', name: '销售' }], reports: dates.map(date => ({
      firstResponseSamples: [], preview: { totals: {} }, activity: [{ id: 'P-rep', hasBusiness: date === yesterday }],
    })) };
  } };
  for (const dates of [[yesterday, today], [today]]) {
    calls.length = 0;
    const board = salesBoardProjection({ daily, dates, scoped, collection: () => [],
      profile: { timezone: 'Asia/Shanghai' }, at: Date.parse(today + 'T02:00:00Z') });
    assert.deepEqual(calls, dates.includes(yesterday) ? [dates] : [dates, [yesterday]]);
    assert.ok(board.alerts.some(item => item.id === 'radar:daily:P-rep:' + yesterday));
  }
});

test('team customer list and single detail retain full projection semantics and enforce owner scope', async t => {
  const folder = temporary(t);
  const appId = 'cli_perf', corpId = 'wwperf', tenant = { tenantKey: 'tenant-perf' };
  const now = Date.parse('2026-12-03T02:00:00Z');
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(tenant));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId }));
  let accounts;
  const core = createWorkbenchCore({ dataDir: folder, clock: { now: () => now }, fetch: assert.fail,
    config: { cloud: true, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '19'.repeat(32) },
      createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; } } });
  const storage = workbenchFor(folder);
  function person(name) {
    const identity = { appId, tenantKey: tenant.tenantKey, openId: 'ou_' + name, userId: name, name };
    const cookie = accounts.loginCompanyFeishu(identity, tenant, true).headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, appId, tenant.tenantKey);
    accounts.directory.bind(session.person.id, { corpId, userId: name });
    storage.transaction(() => storage.read(db => db.prepare('INSERT OR REPLACE INTO people_access VALUES (?, ?, ?)')
      .run(session.person.id, '["sales_rep"]', '[]')));
    return { owner: { id: session.person.id, name }, cookie };
  }
  const rep = person('seller'), other = person('other');
  const at = i => new Date(now - (60 - i) * 60000).toISOString();
  function customer(name, extra = {}) {
    const lead = { id: weComCustomerId(corpId, name), name, owner: rep.owner, wecom: { corpId, externalId: name },
      enteredAt: at(0), grade: 'A', stage: '跟进中', source: '企微', events: [
        { type: 'grade', actor: 'seller', decision: 'manual', toGrade: 'A', at: at(45) },
        { type: 'follow', actor: 'seller', text: '跟进历史', at: at(40) },
      ], ...extra };
    storage.insertCustomer(lead);
    return lead;
  }
  const lead = customer('current');
  const legacy = customer('legacy', { profile: { chats: [
    { at: at(1), from: '我', text: '先了解一下' }, { at: at(2), from: '客户', text: '历史消息' },
  ] } });
  const excluded = customer('pilot', { feishuPilot: true });
  const db = openLocalWeComDatabase(storage.filename);
  try {
    const add = db.prepare('INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, ?, ?)');
    for (let i = 1; i <= 30; i++) add.run(rep.owner.id, lead.id, 'm' + i, at(i), i % 2 ? 'outgoing' : 'incoming', '消息' + i);
    // The same ID was revised under the former owner. Full mode prefers the current owner's copy.
    add.run(other.owner.id, lead.id, 'm30', at(35), 'outgoing', '旧版镜像');
    add.run(other.owner.id, lead.id, 'historical', at(0), 'incoming', '移交前');
  } finally { db.close(); }
  const get = (query, user = rep) => core.routes.get('/sales/team-api')(new Request(
    'https://perf.test/sales/team-api/customers' + query, { headers: { cookie: user.cookie } }));
  const json = async query => {
    const res = await get(query);
    assert.equal(res.status, 200);
    return res.json();
  };
  try {
    const full = await json('');
    assert.deepEqual(await json('?view=full'), full);
    const list = await json('?view=list');
    const row = list.leads.find(item => item.id === lead.id), card = full.leads.find(item => item.id === lead.id);
    assert.deepEqual(list.leads.map(item => item.id), full.leads.map(item => item.id));
    assert.equal(row._compact, true);
    assert.deepEqual(row.events, []);
    assert.equal(card.events.length, 2);
    assert.equal(card._compact, undefined);
    assert.equal(row.effectiveGrade, 'A');
    assert.ok(row.queueStatus);
    assert.deepEqual(row.chatGrade, card.chatGrade);
    assert.deepEqual(row, { ...card, _compact: true, events: [],
      chatFacts: { ...card.chatFacts, version: '', recent: card.chatFacts.recent.slice(-1) } });
    assert.equal(row.chatFacts.count, 31);
    assert.equal(row.chatFacts.recent[0].text, '消息30');
    assert.equal(card.chatFacts.recent.length, 24);
    assert.deepEqual(await json('?id=' + lead.id), { lead: card });
    const old = list.leads.find(item => item.id === legacy.id);
    assert.deepEqual(old.profile.chats, []);
    assert.equal(old.chatFacts.count, 2);
    assert.deepEqual(old.chatFacts.recent.map(item => item.text), ['历史消息']);
    assert.equal((await json('?id=' + legacy.id)).lead.profile.chats.length, 2);
    const hidden = await get('?id=' + lead.id, other);
    assert.equal(hidden.status, 404);
    const missing = await get('?id=missing', other);
    assert.equal(missing.status, 404);
    assert.deepEqual(await hidden.json(), await missing.json());
    assert.equal((await get('?id=' + excluded.id)).status, 404);
  } finally { await core.stop(); }
});

test('customer projection collects first and follow-up responses once using the computed automatic statuses', () => {
  const leads = ['open', 'closed'].map(id => ({ id, owner: { id: 'rep' }, events: [] }));
  const first = new Map(leads.map(lead => [lead.id, { state: 'replied' }]));
  let firstCalls = 0, followupCalls = 0;
  const services = createLeadServices({
    storage: { doc: () => new Map() },
    chatWorkspace: { customerFactsCompact: () => ({ recent: [], count: 0 }) },
    followStatusOf: lead => lead.id === 'closed' ? { queueStatus: 'closed' } : null,
    firstResponse: { snapshot(batch) { assert.equal(batch, leads); firstCalls++; return first; } },
    followupResponse: { snapshot(batch, at, responses, statuses) {
      assert.equal(batch, leads);
      assert.equal(at, undefined);
      assert.equal(responses, first);
      assert.deepEqual([...statuses], [['open', undefined], ['closed', 'closed']]);
      followupCalls++;
      return new Map([['open', { state: 'waiting' }]]);
    } },
    gradeSuggestions: { automatic() {}, inspect: () => ({}) },
  });
  const [open, closed] = services.projectCustomers(leads, 'manager', { compact: true });
  assert.deepEqual([firstCalls, followupCalls], [1, 1]);
  assert.equal(open.followupResponse.state, 'waiting');
  assert.equal(closed.followupResponse, undefined);
});

test('background grading yields after ten customers while explicit scans remain synchronous', async () => {
  const leads = Array.from({ length: 25 }, (_, i) => ({ id: 'lead-' + i }));
  const records = new Map();
  let inspected = 0;
  const grading = createChatGrading({ load: () => leads, storage: { doc: () => records, transaction: fn => fn() },
    hasModel: () => false, readMessages() { inspected++; return []; } });
  const checkpoints = [];
  setImmediate(() => {
    checkpoints.push(inspected);
    setImmediate(() => checkpoints.push(inspected));
  });
  await grading.tick();
  assert.deepEqual(checkpoints, [10, 20]);
  assert.equal(inspected, 25);
  grading.scan();
  assert.equal(inspected, 50);
});

test('team detail hydrates the selected compact row and refreshes its open card after a save', async () => {
  const id = 'test/a&b';
  const compact = { id, _compact: true, owner: { id: 'rep' }, queueStatus: 'following', events: [] };
  const full = { id, owner: compact.owner, events: [{ id: 'old' }] };
  let data = { person: { id: 'rep', role: 'sales' }, wecomBindingStatus: 'verified', leads: [compact], chatWorkspaceReady: true };
  let factory, detail, effects;
  const calls = [];
  const window = { location: new URL('https://work.test/?firstResponse=confirm&customer=' + encodeURIComponent(id)),
    [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } };
  const fetch = path => {
    const deferred = Promise.withResolvers();
    calls.push({ path, reply: value => deferred.resolve(Response.json(value)) });
    return deferred.promise;
  };
  const react = { useRef: current => ({ current }), useEffect: (fn, deps) => effects.push({ fn, deps }),
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial;
      return [value, value === data ? update => { data = update(data); } : () => {}];
    },
    createElement(tag, props, ...children) {
      if (tag?.name === 'CustomerDetail') detail = props;
      return { tag, props, children };
    } };
  runInNewContext(buildClient().replace('if (teamMode) return { SalesPanel };', 'if (teamMode) return { SalesWorkbench };'),
    { window, URL, URLSearchParams, AbortController, AbortSignal, fetch });
  const { SalesWorkbench } = factory(() => react, { team: true });
  const render = () => { effects = []; detail = null; SalesWorkbench({ initialData: data }); };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  render();
  assert.equal(detail, null);
  const abort = effects.find(effect => effect.deps?.[0] === compact).fn();
  const endpoint = '/sales/team-api/customers?id=' + encodeURIComponent(id);
  assert.equal(calls[0].path, endpoint);
  calls[0].reply({ lead: full });
  await settle();
  abort();
  render();
  assert.equal(detail.lead.events[0].id, 'old');
  const saving = detail.onDealSaved({ lead: { ...full, events: [{ id: 'saved' }] } });
  assert.equal(calls[1].path, '/sales/team-api/customers?view=list');
  calls[1].reply({ leads: [compact], person: data.person });
  await settle();
  assert.equal(calls[2].path, endpoint);
  assert.equal(data.leads[0].events[0].id, 'saved');
  calls[2].reply({ lead: { ...full, events: [{ id: 'refreshed' }] } });
  await saving;
  assert.equal(data.leads[0].events[0].id, 'refreshed');
});
