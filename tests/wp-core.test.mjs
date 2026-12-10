import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign, createHmac, createHash } from 'node:crypto';
import { createWorkPulseCore, startWorkPulseServer } from '../plugins/dsh-work-pulse/service/index.mjs';
import { createScheduler } from '../plugins/dsh-work-pulse/service/scheduler.mjs';
import { createWorkPulseRevoker } from '../sales-inbox/work-pulse-bridge/revoke.mjs';
import { verifyGatewayIdentity, verifyOfficeOffboarding } from '../integrations/work-pulse/adapter.mjs';
import { agentSignatureInput, MAX_JPEG_BYTES } from '../plugins/dsh-work-pulse/service/agent-api.mjs';
import { sliceHours } from '../plugins/dsh-work-pulse/service/analytics.mjs';
import { signDepartmentSnapshotToken } from '../boss-board/contract.mjs';
import {
  fixtureUsers,
  fixtureAgentBatch,
  fixtureOverviewResponse,
  FIXTURE_DATE as date,
  FIXTURE_TENANT as tenant,
} from '../plugins/dsh-work-pulse/contracts/fixtures.mjs';
import {
  REPORT_TEMPLATES,
  DEPARTMENT_BITABLE_BASE_FIELDS,
  WORK_PULSE_AGENT_PREFIX as agentPath,
  WORK_PULSE_API_PREFIX as browser,
} from '../plugins/dsh-work-pulse/contracts/protocol.mjs';

const editor = {
  ...fixtureUsers.editor,
  identities: [{ provider: 'feishu', appId: 'test-app', subject: 'editor-open' }],
};
const boss = fixtureUsers.boss,
  sales = fixtureUsers.salesRep;
const manager = { ...boss, role: 'manager', personId: 'manager', managedDepartments: ['production'] };
const hr = { ...editor, identities: [], personId: 'hr-person', departmentId: 'hr' };
const am = { ...hr, personId: 'am-person', departmentId: 'am' };
const foreign = { ...editor, tenantId: 'another-tenant', displayName: 'Another tenant' };
const persons = [boss, editor, sales, manager, hr, am, foreign];
const jsonHeaders = { 'Content-Type': 'application/json' };
const event = (start, end, appId, state = 'active') => ({
  kind: 'activity',
  eventId: randomUUID(),
  start,
  end,
  appId,
  state,
  displayId: 'display-1',
});
const batch = (events) => ({ v: 1, batchId: randomUUID(), policyVersion: 1, events });
const iso = (s) => new Date(s).toISOString();
const reason = (code) => (e) => e.code === code;
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-core-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return dir;
}
async function setup(t, options = {}) {
  let server;
  t.after(() => server?.close());
  const dir = temporary(t);
  let time = Date.parse(date + 'T12:00:00Z');
  const clock = { now: () => time };
  const config = {
    profiles: persons,
    scheduler: false,
    secureCookies: false,
    verifyGatewaySession: async (input) =>
      input.proof === 'verified-office-ticket' ? { tenantId: tenant, personId: editor.personId } : null,
    ...options.config,
  };
  server = await startWorkPulseServer({ ...options, dataDir: dir, port: 0, config, clock });
  const tokens = new Map();
  function token(user) {
    const key = JSON.stringify([user.tenantId, user.personId]);
    if (!tokens.has(key)) tokens.set(key, server.core.auth.issue(user.tenantId, user.personId).token);
    return tokens.get(key);
  }
  async function request(method, path, { user, body, headers = {} } = {}) {
    const raw = Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body);
    const r = await fetch(server.url + path, {
      method,
      redirect: 'manual',
      headers: { ...jsonHeaders, ...(user && { Authorization: 'Bearer ' + token(user) }), ...headers },
      body: raw,
    });
    const text = await r.text();
    return { status: r.status, headers: r.headers, data: text ? JSON.parse(text) : null };
  }
  async function call(method, path, opts, expected = 200) {
    const result = await request(method, path, opts);
    assert.equal(result.status, expected, method + ' ' + path + ' ' + JSON.stringify(result.data));
    return result.data;
  }
  return {
    dir,
    ...server,
    request,
    call,
    token,
    now: clock.now,
    setTime: (v) => {
      time = Date.parse(v);
    },
  };
}
async function device(s, user = editor, sessionToken) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pairing = await s.call('POST', agentPath + '/begin', {
    body: { deviceName: 'Station', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) },
  });
  assert.match(pairing.shortCode, /^[A-Z2-9]{6}$/);
  assert.equal(pairing.expiresAt - s.now(), 900000);
  await s.call('POST', browser + '/pairings/' + pairing.pairingId + '/approve', {
    user,
    ...(sessionToken && { headers: { Authorization: 'Bearer ' + sessionToken } }),
    body: { shortCode: pairing.shortCode },
  });
  const claim = {
    pairingId: pairing.pairingId,
    signature: sign(null, Buffer.from(pairing.challenge), privateKey).toString('base64url'),
  };
  const { deviceId, deviceToken } = await s.call('POST', agentPath + '/claim', { body: claim });
  async function send(action, body, status = 200, opts = {}) {
    const path = agentPath + '/' + action,
      bytes = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)),
      nonce = opts.nonce ?? randomUUID();
    const ts = opts.ts ?? s.now(),
      msg = agentSignatureInput('POST', path, ts, nonce, bytes);
    const sig = opts.hmac ? createHmac('sha256', deviceToken).update(msg).digest() : sign(null, msg, privateKey);
    return s.call(
      'POST',
      path,
      {
        body: bytes,
        headers: {
          Authorization: 'Bearer ' + deviceToken,
          'x-wp-device-id': deviceId,
          'x-wp-nonce': nonce,
          'x-wp-signature': sig.toString('base64url'),
          'x-wp-timestamp': String(ts),
          ...(opts.hmac && { 'x-wp-signature-alg': 'hmac-sha256' }),
          ...(action === 'vision-summarize' && { 'Content-Type': 'image/jpeg' }),
          ...opts.headers,
        },
      },
      status,
    );
  }
  return { deviceId, deviceToken, send, claim };
}
test('统一离职回调只接受指定租户的服务身份，并幂等撤销工作脉搏会话、设备与配对', async t => {
  const bridgeToken = 'a'.repeat(48), gatewayToken = 'b'.repeat(48);
  const s = await setup(t, { config: { verifyInternalRequest: verifyOfficeOffboarding(bridgeToken, tenant),
    verifyGatewaySession: verifyGatewayIdentity(gatewayToken) } });
  const first = await device(s), second = await device(s);
  const foreignSession = s.token(foreign);
  const { publicKey } = generateKeyPairSync('ed25519');
  const pairing = await s.call('POST', agentPath + '/begin', { body: { deviceName: '待绑定',
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }) } });
  await s.call('POST', browser + '/pairings/' + pairing.pairingId + '/approve', { user: editor, body: { shortCode: pairing.shortCode } });
  const body = { tenantId: tenant, personId: editor.personId, detectedAt: s.now(), employmentEpoch: 0 };
  const endpoint = '/internal/work-pulse/v1/offboard';
  await s.call('POST', endpoint, { body, headers: { authorization: 'Bearer wrong' } }, 401);
  await s.call('POST', endpoint, { body, headers: { authorization: 'Bearer ' + bridgeToken, cookie: 'wp_session=browser' } }, 401);
  await s.call('POST', endpoint, { body: { ...body, tenantId: foreign.tenantId }, headers: { authorization: 'Bearer ' + bridgeToken } }, 403);
  assert.equal(createWorkPulseRevoker({}), undefined);
  const revoke = createWorkPulseRevoker({ WORK_PULSE_CORE_URL: s.url, WORK_PULSE_SALES_BRIDGE_TOKEN: bridgeToken });
  const result = await revoke(body);
  assert.deepEqual(result, { disabled: true, sessions: 1, devices: 2, pairings: 1 });
  assert.deepEqual(await revoke(body), result);
  await first.send('heartbeat', {}, 401);
  await second.send('heartbeat', {}, 401);
  await s.call('GET', browser + '/me', { user: editor }, 401);
  assert.equal(s.core.auth.resolveBrowserSession(foreignSession).personId, foreign.personId);
  assert.throws(() => s.core.auth.provision(editor), reason('OFFBOARDED_EMPLOYEE'));

  const exchange = (personId, employmentEpoch, status = 200) => s.call('POST', '/internal/work-pulse/v1/session-exchange', {
    body: { tenantId: tenant, personId, employmentEpoch }, headers: { authorization: 'Bearer ' + gatewayToken } }, status);
  const rehired = await exchange(editor.personId, 8);
  await device(s, editor, rehired.token);
  assert.deepEqual(await revoke(body), result);
  const ignored = await revoke({ ...body, employmentEpoch: 4 });
  assert.deepEqual(ignored, { disabled: false, sessions: 0, devices: 0, pairings: 0 });
  assert.equal(s.core.auth.resolveBrowserSession(rehired.token).personId, editor.personId);
  await exchange(editor.personId, 4, 403);
  const secondExit = { ...body, employmentEpoch: 8, detectedAt: s.now() + 60000 };
  const secondResult = await revoke(secondExit);
  assert.deepEqual(secondResult, { disabled: true, sessions: 1, devices: 1, pairings: 0 });
  assert.deepEqual(await revoke(secondExit), secondResult);
  assert.deepEqual(await revoke(body), result);
  await exchange(editor.personId, 8, 403);
  s.core.auth.provision({ ...sales, status: 'disabled' });
  await revoke({ ...body, personId: sales.personId });
  await exchange(sales.personId, 12, 403);
});

function remote() {
  const docs = new Map(),
    nodes = [],
    tables = new Map(),
    pubs = [];
  const api = {
    docs,
    nodes,
    tables,
    pubs,
    children: async (space, parent) => nodes.filter((n) => n.space_id === space && n.parent_node_token === parent),
    async create(space, parent, title) {
      const id = randomUUID();
      const n = {
        obj_type: 'docx',
        obj_token: id,
        node_token: 'node-' + id,
        title,
        space_id: space,
        parent_node_token: parent,
      };
      nodes.push(n);
      docs.set(id, { revision: 1, blocks: [] });
      return n;
    },
    readDoc: async (id) => structuredClone(docs.get(id)),
    async append(id, rev, token, lines, index) {
      const d = docs.get(id);
      assert.equal(rev, d.revision);
      const blocks = lines.map((text) => ({ text, id: randomUUID(), parent: id }));
      d.blocks.splice(index, 0, ...blocks);
      d.revision++;
      if (api.loseReply) {
        api.loseReply = false;
        throw Error('stream closed after write');
      }
      return { children: blocks.map((b) => ({ block_id: b.id })) };
    },
    async patch(id, rev, token, changes) {
      const d = docs.get(id);
      assert.equal(rev, d.revision);
      for (const c of changes) d.blocks.find((b) => b.id === c.id).text = c.text;
      d.revision++;
    },
    async provisionTable({ departmentId, tableId, fields }) {
      assert.deepEqual(fields, DEPARTMENT_BITABLE_BASE_FIELDS);
      const id = tableId || 'table-' + departmentId;
      if (!tables.has(id)) tables.set(id, new Map());
      return { tableId: id };
    },
    async upsertRow(input) {
      assert.deepEqual(Object.keys(input.fields), Object.keys(DEPARTMENT_BITABLE_BASE_FIELDS));
      pubs.push(input);
      if (api.rowFailure) throw Error('table temporarily unavailable');
      const table = tables.get(input.tableId),
        recordId = table.get(input.syncKey)?.recordId ?? randomUUID();
      table.set(input.syncKey, { ...input, recordId });
      return { recordId };
    },
  };
  return api;
}
const provision = (s, person) =>
  s.call('POST', browser + '/departments/' + person.departmentId + '/provision', {
    user: boss,
    body: {
      wikiSpaceId: 'space',
      wikiParentNode: 'dept-' + person.departmentId,
      ...(person.departmentId !== 'sales' && { bitableAppToken: 'base' }),
    },
  });
const generate = async (s, user, day = date, extra = {}) =>
  (await s.call('POST', browser + '/reports/generate?sync=true', { user, body: { date: day, ...extra } })).result;
const publish = (s, user, id, status = 200) =>
  s.call('POST', browser + '/reports/' + id + '/publish', { user, body: {} }, status);

test('frozen schema migrates atomically, WAL and FK enabled, second OS process cannot take lease, reopen retains data', async (t) => {
  const dir = temporary(t),
    core = createWorkPulseCore({ dataDir: dir, config: { scheduler: false, profiles: [editor] } });
  try {
    const { one } = core.store;
    assert.equal(one('PRAGMA journal_mode').journal_mode, 'wal');
    assert.equal(one('PRAGMA foreign_keys').foreign_keys, 1);
    assert.equal(one('PRAGMA busy_timeout').timeout, 5000);
    assert.equal(one("SELECT value FROM wp_schema_meta WHERE key='schema_version'").value, '1');
    const module = new URL('../plugins/dsh-work-pulse/service/db.mjs', import.meta.url).href;
    const js =
      'import {openDatabase} from ' +
      JSON.stringify(module) +
      ';try { openDatabase(process.argv[1]).close(); } catch(e){process.exitCode=e.code==="WORK_PULSE_ALREADY_RUNNING"?17:1;}';
    const other = spawnSync(process.execPath, ['--input-type=module', '-e', js, dir], {
      stdio: 'inherit',
      timeout: 8000,
    });
    assert.equal(other.status, 17, other.error?.message);
    assert.throws(
      () =>
        core.store.transaction(() => {
          core.store.run('DELETE FROM wp_profiles');
          throw Error('abort');
        }),
      /abort/,
    );
  } finally {
    await core.close();
  }
  const again = createWorkPulseCore({ dataDir: dir, config: { scheduler: false } });
  try {
    assert.equal(again.auth.person(tenant, editor.personId).role, 'employee');
  } finally {
    await again.close();
  }
});

test('verified session exchange ignores asserted identity, scopes teams and self writes, revokes by token and authz version', async (t) => {
  const s = await setup(t);
  const exchange = '/internal/work-pulse/v1/session-exchange';
  await s.call('POST', exchange, { body: { tenantId: tenant, personId: boss.personId } }, 401);
  const { token } = await s.call('POST', exchange, {
    body: { proof: 'verified-office-ticket', personId: boss.personId, role: 'boss' },
  });
  const headers = { Authorization: 'Bearer ' + token };
  assert.equal((await s.call('GET', browser + '/me', { headers })).personId, editor.personId);
  assert.equal(
    s.core.store.one('SELECT token_hash FROM wp_sessions').token_hash,
    createHash('sha256').update(token).digest('hex'),
  );
  for (const url of ['/team/heatmap', '/team/people', '/heatmap?mode=team', '/overview?personId=' + sales.personId])
    await s.call('GET', browser + url, { user: editor }, 403);
  await s.call('GET', browser + '/overview?personId=' + sales.personId, { user: manager }, 403);
  await s.call(
    'POST',
    browser + '/timeline',
    { user: manager, body: { personId: editor.personId, summary: 'deny' } },
    403,
  );
  assert.deepEqual(
    (await s.call('GET', browser + '/team/people', { user: manager })).people.map((p) => p.personId),
    [editor.personId],
  );
  await s.call('GET', browser + '/team/people?departmentId=hr', { user: manager }, 403);
  await s.call('GET', browser + '/overview?personId=' + editor.personId, { user: manager });
  await s.call('GET', browser + '/overview?tenantId=another-tenant', { user: boss }, 403);
  await s.call('POST', browser + '/timeline', { user: foreign, body: { summary: 'foreign secret' } }, 201);
  assert.deepEqual((await s.call('GET', browser + '/timeline', { headers })).entries, []);
  await s.call('POST', browser + '/logout', { headers, body: {} });
  await s.call('GET', browser + '/me', { headers }, 401);
  s.token(editor);
  s.core.auth.provision({ ...editor, role: 'employee' });
  await s.call('GET', browser + '/me', { user: editor }, 401);
});

test('OAuth binds browser state to PKCE, consumes it once, and rejects inactive or foreign Feishu identities', async (t) => {
  let verifier,
    identity = { tenantId: tenant, subject: 'editor-open' };
  const s = await setup(t, {
    config: {
      tenantId: tenant,
      profiles: [editor],
      oauth: { appId: 'test-app', redirectUri: 'https://example.test/work-pulse/auth/callback' },
    },
    feishuApi: {
      async exchangeOAuth(input) {
        verifier = input.codeVerifier;
        return identity;
      },
    },
  });
  const flow = async () => {
    const r = await s.request('GET', '/work-pulse/auth/start?next=//outside.test');
    const url = new URL(r.headers.get('location')),
      state = url.searchParams.get('state');
    return {
      path: '/work-pulse/auth/callback?state=' + state + '&code=code',
      cookie: r.headers.getSetCookie()[0].split(';')[0],
      url,
    };
  };
  const f = await flow();
  assert.equal(f.url.searchParams.get('code_challenge_method'), 'S256');
  await s.call('GET', f.path, {}, 401);
  const success = await s.request('GET', f.path, { headers: { Cookie: f.cookie } });
  assert.equal(success.status, 302);
  assert.equal(success.headers.get('location'), '/work-pulse');
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), f.url.searchParams.get('code_challenge'));
  const session = success.headers
    .getSetCookie()
    .find((x) => x.startsWith('wp_session='))
    .split(';')[0];
  assert.equal((await s.call('GET', browser + '/me', { headers: { Cookie: session } })).personId, editor.personId);
  await s.call('GET', f.path, { headers: { Cookie: f.cookie } }, 401);
  for (const invalid of [
    { tenantId: 'other', subject: 'editor-open' },
    { tenantId: tenant, subject: 'unknown' },
    { ...identity, active: false },
  ]) {
    identity = invalid;
    const next = await flow();
    await s.call('GET', next.path, { headers: { Cookie: next.cookie } }, 403);
  }
  s.core.auth.provision({ ...editor, status: 'disabled' });
  await s.call('GET', browser + '/me', { headers: { Cookie: session } }, 401);
});

test('pairing, signed Ed25519 and HMAC requests, replay, schema and byte limits, idempotent receipts and device revocation', async (t) => {
  const s = await setup(t),
    d = await device(s);
  await s.call('POST', agentPath + '/begin', { body: { publicKey: 'invalid', deviceName: 'test' } }, 400);
  await s.call('POST', agentPath + '/claim', { body: d.claim }, 409);
  const body = {
    displays: [{ id: 'display-1', width: 1920, height: 1080, scale: 100, primary: true, enabled: true, label: 'Main' }],
    l2Enabled: false,
    l2Status: 'disabled',
    paused: false,
    appliedPolicyVersion: 1,
  };
  const nonce = randomUUID();
  await d.send('heartbeat', body, 200, { nonce, hmac: true });
  await d.send('heartbeat', body, 409, { nonce, hmac: true });
  await d.send('heartbeat', body, 401, { ts: s.now() - 300001 });
  await d.send('heartbeat', body, 401, { headers: { 'x-wp-signature': 'AAAA' } });
  const first = await d.send('batches', fixtureAgentBatch);
  assert.equal(first.accepted, 3);
  assert.equal(first.quota.used, 0);
  assert.deepEqual(await d.send('batches', fixtureAgentBatch), first);
  await d.send('batches', { ...fixtureAgentBatch, policyVersion: 2 }, 409);
  const again = await d.send('batches', { ...fixtureAgentBatch, batchId: randomUUID() });
  assert.equal(again.accepted, 0);
  assert.equal(again.duplicates, 3);
  await d.send('batches', { ...fixtureAgentBatch, url: 'not accepted' }, 400);
  await d.send('batches', Buffer.alloc(65537, 32), 413);
  const overview = await s.call('GET', browser + '/overview?date=' + date, { user: editor });
  assert.deepEqual(Object.keys(overview).sort(), Object.keys(fixtureOverviewResponse).sort());
  assert.deepEqual(overview.stats, {
    entryCount: 2,
    activeSeconds: 1800,
    idleSeconds: 600,
    primaryCategory: 'editing',
  });
  assert.equal(overview.days[2].hours[9], 30);
  assert.equal(overview.devices[0].displays[0].width, 1920);
  const timeline = (await s.call('GET', browser + '/timeline', { user: editor })).entries;
  assert.deepEqual(
    timeline.map((x) => x.source),
    ['auto_l1', 'vision_l2'],
  );
  const summary = { ...fixtureAgentBatch.events[1], eventId: randomUUID(), summary: '联系 13812345678' };
  await d.send('batches', batch([summary]));
  assert.match(
    s.core.store.one('SELECT summary FROM wp_timeline_entries WHERE source_id LIKE ?', '%' + summary.eventId).summary,
    /手机号已脱敏/,
  );
  await s.call('DELETE', browser + '/devices/' + d.deviceId, { user: editor });
  await d.send('batches', fixtureAgentBatch, 401);
  assert.doesNotMatch(JSON.stringify(s.core.store.all('SELECT * FROM wp_devices')), new RegExp(d.deviceToken));
});

test('multi-device interval union takes precedence over idle across midnight and hours, scopes leaderboard, preserves DST totals', async (t) => {
  const s = await setup(t),
    a = await device(s),
    b = await device(s);
  await a.send(
    'batches',
    batch([
      event('2026-12-02T15:30Z', '2026-12-02T16:40Z', 'Code'),
      event('2026-12-02T16:40Z', '2026-12-02T17:10Z', 'Code', 'idle'),
    ]),
  );
  await b.send('batches', batch([event('2026-12-02T15:50Z', '2026-12-02T17:00Z', 'Feishu')]));
  const { measure, getAppActivity } = s.core.analytics;
  const m = measure(tenant, editor.personId, '2026-12-02', date);
  assert.deepEqual(
    m.days.map((d) => [d.activeSeconds, d.idleSeconds]),
    [
      [1800, 0],
      [3600, 600],
    ],
  );
  assert.equal(m.days[0].hours[23], 1800);
  assert.equal(m.days[1].hours[0], 3600);
  const app = getAppActivity(tenant, editor.personId, '2026-12-02', date);
  assert.equal(app.kpis.activeSeconds, 5400);
  assert.equal(
    app.table.reduce((n, a) => n + a.activeSeconds, 0),
    5400,
  );
  assert.equal(app.kpis.idleSeconds, 600);
  assert.equal(app.kpis.totalApps, 2);
  assert.equal(app.kpis.dailyAvgSeconds, 2700);
  assert.equal(app.kpis.appSwitchCount, 1);
  assert.equal(app.kpis.longestFocusSeconds, 4200);
  const heat = await s.call('GET', browser + '/team/heatmap?from=2026-12-02&to=' + date, { user: manager });
  assert.equal(heat.days[1].hours.length, 24);
  assert.equal(heat.yearly.length, 365);
  assert.equal(heat.kpis.activeSeconds, 5400);
  assert.deepEqual(
    heat.leaderboard.map((r) => r.personId),
    [editor.personId],
  );
  for (const [from, to, zone, hours] of [
    ['2026-03-08T05:00Z', '2026-03-09T04:00Z', 'America/New_York', 23],
    ['2026-11-01T04:00Z', '2026-11-02T05:00Z', 'America/New_York', 25],
    ['2026-10-03T13:30Z', '2026-10-04T13:00Z', 'Australia/Lord_Howe', 23.5],
  ]) {
    const slices = [...sliceHours(Date.parse(from), Date.parse(to), zone)];
    assert.equal(
      slices.reduce((n, r) => n + r.end - r.start, 0),
      hours * 3600000,
    );
    assert.equal(new Set(slices.map((r) => r.date)).size, 1);
    for (const r of slices) assert.ok(r.start < r.end && r.end - r.start <= 3600000);
    const hourSeconds = (h) => slices.filter((r) => r.hour === h).reduce((n, r) => n + (r.end - r.start) / 1000, 0);
    if (hours === 23) assert.equal(hourSeconds(2), 0);
    if (hours === 25) assert.equal(hourSeconds(1), 7200);
    if (hours === 23.5) assert.equal(hourSeconds(2), 1800);
  }
});

test('JPEG proxy clears buffers on success, failure and quota rejection, shares budget across devices, never persists bytes', async (t) => {
  const held = [],
    marker = 'UNIQUE_PRIVATE_FRAME_359178401',
    jpeg = () => Buffer.concat([Buffer.from([255, 216]), Buffer.from(marker), Buffer.from([255, 217])]);
  let success = false;
  const s = await setup(t, {
    config: { devicePolicy: { l2DailyQuotaPerPerson: 2 } },
    visionClient: {
      async summarize({ jpeg: frame }) {
        held.push(frame);
        assert.ok(frame.includes(marker));
        if (!success) throw Error(marker);
        return { summary: '联系 13812345678', category: 'customer', project: '服务', extra: 'discard' };
      },
    },
  });
  const a = await device(s),
    b = await device(s);
  for (const d of [a, b])
    await s.call('PATCH', browser + '/devices/' + d.deviceId + '/policy', { user: editor, body: { l2Enabled: true } });
  const error = await a.send('vision-summarize', jpeg(), 502);
  assert.equal(error.error, 'VISION_PROVIDER_FAILED');
  assert.ok(held[0].every((v) => v === 0));
  success = true;
  assert.deepEqual(await b.send('vision-summarize', jpeg()), {
    summary: '联系 [手机号已脱敏]',
    category: 'customer',
    project: '服务',
  });
  assert.ok(held[1].every((v) => v === 0));
  const raw = jpeg(),
    deviceRow = s.core.store.one('SELECT * FROM wp_devices WHERE device_id=?', a.deviceId);
  await assert.rejects(s.core.agent.vision(deviceRow, raw), reason('VISION_QUOTA_EXHAUSTED'));
  assert.ok(raw.every((v) => v === 0));
  await a.send('vision-summarize', jpeg(), 429);
  await a.send('vision-summarize', Buffer.alloc(MAX_JPEG_BYTES + 1), 413);
  const hb = await b.send('heartbeat', {});
  assert.equal(hb.quota.remaining, 0);
  assert.equal(hb.quota.used, 2);
  for (const file of readdirSync(s.dir)) assert.ok(!readFileSync(join(s.dir, file)).includes(marker));
});

test('manual timeline CRUD, single task_done entry and version CAS including transaction rollback, AI review and extraction', async (t) => {
  const s = await setup(t, {
    aiClient: {
      async reviewTimeline({ entries, question }) {
        return { answer: question + ' ' + entries[0].summary };
      },
      async extractTasks({ entries }) {
        return { candidates: entries.map((e) => ({ title: e.summary })) };
      },
    },
  });
  const user = editor,
    base = browser + '/timeline';
  const entry = await s.call('POST', base, { user, body: { summary: 'Prepare delivery', tags: ['review'] } }, 201);
  const changed = await s.call('PATCH', base + '/' + entry.id, {
    user,
    body: { summary: 'Review delivery', category: 'editing' },
  });
  assert.equal(changed.summary, 'Review delivery');
  await s.call('DELETE', base + '/' + entry.id, { user: foreign }, 404);
  assert.deepEqual(await s.call('POST', base + '/review', { user, body: { date, question: 'Today?' } }), {
    answer: 'Today? Review delivery',
  });
  assert.equal(
    (await s.call('POST', browser + '/tasks/extract', { user, body: { date } })).candidates[0].title,
    'Review delivery',
  );
  assert.equal((await s.call('GET', browser + '/tasks', { user })).tasks.length, 0);
  const task = await s.call(
    'POST',
    browser + '/tasks',
    { user, body: { title: 'Ship video', subtasks: ['Encode'] } },
    201,
  );
  const path = browser + '/tasks/' + task.taskId;
  s.core.store.db.exec(
    "CREATE TRIGGER fail_task_entry BEFORE INSERT ON wp_timeline_entries WHEN NEW.source='task_done' BEGIN SELECT RAISE(ABORT,'rollback'); END",
  );
  await s.call('PATCH', path, { user, body: { version: 1, status: 'done' } }, 500);
  assert.equal((await s.call('GET', browser + '/tasks', { user })).tasks[0].version, 1);
  s.core.store.db.exec('DROP TRIGGER fail_task_entry');
  const simultaneous = await Promise.all(
    [0, 1].map(() => s.request('PATCH', path, { user, body: { version: 1, status: 'done' } })),
  );
  assert.deepEqual(simultaneous.map((r) => r.status).sort(), [200, 409]);
  await s.call('PATCH', path, { user, body: { version: 2, status: 'doing' } });
  await s.call('PATCH', path, { user, body: { version: 3, status: 'done' } });
  await s.call('DELETE', base + '/' + entry.id, { user });
  const entries = (await s.call('GET', base, { user })).entries;
  assert.deepEqual(
    entries.map((e) => e.source),
    ['task_done'],
  );
  await s.call('DELETE', base + '/' + entries[0].id, { user }, 403);
});

test('verified bot notes deduplicate; bridge pages update and revoke facts atomically with the tenant cursor', async (t) => {
  let page = { events: [], nextCursor: '' };
  const seen = [];
  const s = await setup(t, {
    config: {
      verifyInternalRequest: async ({ headers }) =>
        headers.authorization === 'Bearer trusted'
          ? { tenantId: tenant, permissions: ['bot-notes', 'bridge/sync'] }
          : null,
    },
    salesBridge: {
      async readChanges({ tenantId, cursor }) {
        assert.equal(tenantId, tenant);
        seen.push(cursor);
        return page;
      },
    },
    hrBridge: {
      readChanges: async () => ({
        events: [{ eventId: 'hr1', personId: hr.personId, summary: '面试完成' }],
        nextCursor: 'hr-next',
      }),
    },
  });
  const path = '/internal/work-pulse/v1',
    headers = { Authorization: 'Bearer trusted' };
  const note = { personId: editor.personId, summary: 'Feishu standup', sourceId: 'message-1' };
  await s.call('POST', path + '/bot-notes', { body: note }, 401);
  const first = await s.call('POST', path + '/bot-notes', { headers, body: note });
  assert.equal((await s.call('POST', path + '/bot-notes', { headers, body: note })).id, first.id);
  const fact = { eventId: 'e1', personId: sales.personId, summary: '销售跟进', version: '1' };
  const sync = (status = 200) => s.call('POST', path + '/bridge/sync', { headers, body: { source: 'sales' } }, status);
  page = { events: [fact, fact], nextCursor: 'one' };
  assert.equal((await sync()).accepted, 1);
  page = {
    events: [
      { ...fact, version: '2', summary: '销售成交' },
      { ...fact, eventId: 'bad', tenantId: 'foreign' },
    ],
    nextCursor: 'bad',
  };
  await sync(403);
  page = { events: [{ ...fact, version: '2', summary: '销售成交' }], nextCursor: 'two' };
  await sync();
  assert.deepEqual(
    s.core.timelineTasks.timeline(tenant, sales.personId, date, date).map((e) => e.summary),
    ['销售成交'],
  );
  page = { events: [{ ...fact, version: '3', revoked: true }], nextCursor: 'three' };
  await sync();
  assert.deepEqual(s.core.timelineTasks.timeline(tenant, sales.personId, date, date), []);
  assert.deepEqual(seen, ['', 'one', 'one', 'two']);
  await s.call('POST', path + '/bridge/sync', { headers, body: { source: 'hr' } });
  assert.equal(s.core.timelineTasks.timeline(tenant, hr.personId, date, date)[0].source, 'hr_fact');
});

test('async idempotency, all nine templates, custom and period reports, deterministic metrics, revision CAS, lock and withdrawal', async (t) => {
  const prompts = [];
  const s = await setup(t, {
    aiClient: {
      async generateReport(prompt) {
        prompts.push(prompt);
        return {
          markdown: 'invented 9999 hours',
          sections: prompt.template.sections.map(() => ({
            entryIds: ['invented 9999 hours', ...prompt.entries.slice(0, 1).map((r) => r.id)],
          })),
        };
      },
    },
    salesBridge: {
      readFacts: async () => ({ tenantId: tenant, personId: sales.personId, metrics: { closedSales: 7 } }),
    },
  });
  await s.call('POST', browser + '/timeline', { user: sales, body: { summary: '订单确认 13812345678' } }, 201);
  const url = browser + '/reports/generate',
    headers = { 'Idempotency-Key': 'report-one' },
    body = { date };
  const r = await s.call('POST', url, { user: sales, headers, body }, 202);
  const retry = await s.call('POST', url, { user: sales, headers, body }, 202);
  assert.equal(retry.jobId, r.jobId);
  const job = await s.call('GET', browser + '/jobs/' + r.jobId, { user: sales });
  assert.equal(job.status, 'completed');
  assert.equal(job.result.metrics.sales.closedSales, 7);
  assert.doesNotMatch(job.result.markdown, /9999|13812345678/);
  assert.match(job.result.markdown, /closedSales 7/);
  await s.call('POST', url, { user: editor, headers, body }, 409);
  await s.call('POST', url, { user: sales, headers, body: { date: '2026-12-02' } }, 409);
  await s.call('GET', browser + '/jobs/' + r.jobId, { user: editor }, 404);
  const custom = await s.call(
    'POST',
    browser + '/templates',
    { user: sales, body: { name: '客户简讯', sections: ['待推进事项'] } },
    201,
  );
  for (const template of [...REPORT_TEMPLATES, custom]) {
    const report = await generate(s, sales, date, { templateId: template.id, instructions: '优先列出订单' });
    for (const section of template.sections) assert.ok(report.markdown.includes('## ' + section));
  }
  assert.equal(prompts.at(-1).instructions, '优先列出订单');
  const weekly = await generate(s, sales, date, { reportType: 'weekly' }),
    monthly = await generate(s, sales, date, { reportType: 'monthly' });
  assert.deepEqual([weekly.from, monthly.from], ['2026-11-30', '2026-12-01']);
  let official = s.core.reports.list(tenant, sales.personId).filter((r) => r.officialDaily);
  assert.equal(official.length, 1);
  const current = official[0],
    path = browser + '/reports/' + current.id;
  await s.call('PATCH', path, { user: sales, body: { markdown: 'Reviewed' } }, 428);
  await s.call('PATCH', path, { user: sales, headers: { 'If-Match': '"0"' }, body: { markdown: 'Reviewed' } }, 409);
  const edited = await s.call('PATCH', path, {
    user: sales,
    headers: { 'If-Match': '"' + current.revision + '"' },
    body: { markdown: 'Reviewed\n\nShipped' },
  });
  assert.ok(edited.manualLocked);
  assert.equal(edited.revision, current.revision + 1);
  await s.call('POST', url + '?sync=true', { user: sales, body: { date } }, 409);
  const revisions = (await s.call('GET', path + '/versions', { user: sales })).versions;
  assert.equal(revisions[0].markdown, 'Reviewed\n\nShipped');
  await s.call('POST', path + '/withdraw', { user: sales, headers: { 'If-Match': String(edited.revision) }, body: {} });
  await publish(s, sales, current.id, 409);
  await s.call('POST', url + '?sync=true', { user: sales, body: { date, templateId: custom.id } }, 409);
});

test('one monthly archive, reverse date ordering with backfill, scoped in-place refresh and manual conflict blocks Bitable', async (t) => {
  const api = remote(),
    s = await setup(t, { feishuApi: api });
  await provision(s, editor);
  const docs = [];
  for (const day of ['2026-12-01', '2026-12-03', '2026-12-02']) {
    const r = await generate(s, editor, day);
    docs.push(r);
    const receipt = await publish(s, editor, r.id);
    assert.equal(receipt.docStatus, 'doc_verified');
  }
  assert.equal(api.docs.size, 1);
  const doc = [...api.docs.values()][0];
  assert.deepEqual(
    doc.blocks.filter((b) => /^2026-/.test(b.text)).map((b) => b.text),
    ['2026-12-03', '2026-12-02', '2026-12-01'],
  );
  const day = docs[2],
    bodyIndex = doc.blocks.findIndex((b) => b.text === day.from) + 1,
    owned = doc.blocks[bodyIndex].id;
  const manual = { parent: doc.blocks[0].parent, id: 'user-note', text: 'Keep this private note' };
  doc.blocks.splice(bodyIndex, 0, manual);
  doc.revision++;
  const frozen = structuredClone(doc.blocks.filter((b) => b.id !== owned));
  const update = await s.call('PATCH', browser + '/reports/' + day.id, {
    user: editor,
    headers: { 'If-Match': '1' },
    body: { markdown: 'Approved replacement' },
  });
  await publish(s, editor, day.id);
  await publish(s, editor, day.id);
  assert.equal(update.revision, 2);
  assert.deepEqual(
    doc.blocks.filter((b) => b.id !== owned),
    frozen,
  );
  assert.equal(doc.blocks.find((b) => b.id === owned).text, 'Approved replacement');
  assert.equal(api.pubs.length, 4);
  doc.blocks.find((b) => b.id === owned).text = 'Manual edit inside owned block';
  doc.revision++;
  await publish(s, editor, day.id, 409);
  assert.equal(api.pubs.length, 4);
  assert.equal(s.core.reports.get(tenant, editor.personId, day.id).docStatus, 'needs_review');
  assert.equal(
    s.core.store.one('SELECT status FROM wp_day_sections WHERE business_date=?', day.from).status,
    'needs_review',
  );
});

test('continuation root index, retry after lost append response, verified docs survive Bitable failure; four distinct department tables and Sales delegation', async (t) => {
  const api = remote(),
    attachments = [];
  const s = await setup(t, {
    feishuApi: api,
    config: { archiveBlockLimit: 5 },
    salesBridge: {
      async attachDaily(input) {
        attachments.push(input);
        return { ok: true, recordId: 'sales-existing' };
      },
    },
  });
  for (const person of [hr, am, editor, boss, sales]) await provision(s, person);
  assert.deepEqual([...api.tables.keys()].sort(), ['table-am', 'table-general', 'table-hr', 'table-production']);
  await s.call(
    'POST',
    browser + '/departments/hr/provision',
    { user: boss, body: { bitableTableId: 'table-general' } },
    409,
  );
  await s.call('POST', browser + '/departments/am/provision', { user: manager, body: {} }, 403);
  for (const person of [hr, am, boss, sales]) {
    const report = await generate(s, person);
    await publish(s, person, report.id);
  }
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].personId, sales.personId);
  assert.ok(api.pubs.every((p) => p.departmentId !== 'sales'));
  const first = await generate(s, editor, '2026-12-01');
  api.loseReply = true;
  await publish(s, editor, first.id, 500);
  assert.equal(api.pubs.length, 3);
  api.rowFailure = true;
  await publish(s, editor, first.id, 500);
  const pending = s.core.reports.get(tenant, editor.personId, first.id);
  assert.equal(pending.docStatus, 'doc_verified');
  assert.equal(pending.rowStatus, 'row_pending');
  api.rowFailure = false;
  await publish(s, editor, first.id);
  for (const day of ['2026-12-03', '2026-12-02', '2026-12-04']) {
    const r = await generate(s, editor, day);
    await publish(s, editor, r.id);
  }
  const archive = s.core.store.one('SELECT * FROM wp_archives WHERE person_id=?', editor.personId);
  const parts = s.core.store.all(
    'SELECT * FROM wp_archive_parts WHERE archive_id=? ORDER BY part_no',
    archive.archive_id,
  );
  assert.equal(parts.length, 2);
  assert.equal(api.tables.get('table-production').size, 4);
  for (const row of api.tables.get('table-production').values())
    assert.equal(row.fields['日期'], Date.parse(row.businessDate + 'T00:00:00+08:00'));
  const index = api.docs.get(archive.root_document_id).blocks[0].text.split('\n').slice(1);
  assert.deepEqual(
    index.map((line) => line.slice(0, 10)),
    ['2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01'],
  );
  assert.ok(index.some((s) => s.includes(parts[1].node_token)));
  assert.equal(api.nodes.find((n) => n.obj_token === parts[1].document_id).parent_node_token, archive.root_node_token);
});

test('nightly scheduler honors local cutoff, catches up across restart, recomputes late days and preserves locked or withdrawn reports', async (t) => {
  const api = remote(),
    s = await setup(t, { feishuApi: api, config: { profiles: [editor] } });
  await s.core.archive.provision(tenant, editor.departmentId, {
    wikiSpaceId: 'space',
    wikiParentNode: 'production',
    bitableAppToken: 'base',
  });
  s.setTime(date + 'T13:29:59Z');
  await s.core.scheduler.tick();
  assert.equal(api.pubs.length, 0);
  s.setTime(date + 'T13:30:00Z');
  await Promise.all([s.core.scheduler.tick(), s.core.scheduler.tick()]);
  assert.equal(api.pubs.length, 1);
  const report = s.core.reports.list(tenant, editor.personId)[0];
  assert.equal(report.revision, 1);
  const d = await device(s);
  await d.send('batches', fixtureAgentBatch);
  await s.core.scheduler.tick();
  assert.equal(api.pubs.length, 2);
  const late = s.core.reports.get(tenant, editor.personId, report.id);
  assert.equal(late.revision, 2);
  assert.equal(late.metrics.activeSeconds, 1800);
  s.core.reports.edit(tenant, editor.personId, report.id, { markdown: 'Human review' }, 2);
  await d.send('batches', batch([event(date + 'T10:01Z', date + 'T10:09Z', 'Word')]));
  await s.core.scheduler.tick();
  assert.equal(api.pubs.length, 2);
  assert.equal(s.core.reports.get(tenant, editor.personId, report.id).markdown, 'Human review');
  await s.close();
  s.setTime('2026-12-06T12:00:00Z');
  const restarted = createWorkPulseCore({
    dataDir: s.dir,
    config: { schedulerIntervalMs: 60000 },
    clock: { now: s.now },
    feishuApi: api,
  });
  try {
    await restarted.scheduler.tick();
    assert.deepEqual(
      api.pubs.map((r) => r.businessDate),
      [date, date, '2026-12-04', '2026-12-05'],
    );
    assert.equal(restarted.store.one("SELECT count(*) AS n FROM wp_jobs WHERE job_kind='nightly_daily_publish'").n, 3);
    await restarted.scheduler.tick();
    assert.equal(api.pubs.length, 4);
    const latest = restarted.reports.list(tenant, editor.personId)[0];
    restarted.reports.edit(tenant, editor.personId, latest.id, { withdraw: true }, latest.revision);
    restarted.timelineTasks.add(tenant, editor.personId, { occurredAt: '2026-12-05T07:00Z', summary: 'late' });
    await restarted.scheduler.tick();
    assert.equal(api.pubs.length, 4);
  } finally {
    await restarted.close();
  }
});

test('shutdown drains pending model work and holds the OS lease until its job and revision have committed', async (t) => {
  let release, started;
  const begun = new Promise((resolve) => {
    started = resolve;
  });
  const s = await setup(t, {
    aiClient: {
      async generateReport() {
        started();
        await new Promise((resolve) => {
          release = resolve;
        });
        return { sections: [] };
      },
    },
  });
  const job = await s.core.reports.submit(tenant, editor.personId, { date }, 'drain');
  await begun;
  const closing = s.close();
  try {
    assert.throws(
      () => createWorkPulseCore({ dataDir: s.dir, config: { scheduler: false } }),
      reason('WORK_PULSE_ALREADY_RUNNING'),
    );
  } finally {
    release();
    await closing;
  }
  const resumed = createWorkPulseCore({ dataDir: s.dir, config: { scheduler: false } });
  try {
    assert.equal(resumed.reports.job(tenant, editor.personId, job.jobId).status, 'completed');
    assert.equal(resumed.store.one('SELECT COUNT(*) AS n FROM wp_report_versions').n, 1);
  } finally {
    await resumed.close();
  }
});

test('Boss Board verifies signed raw requests, as-of, department, tenant and explicit person IDs for all three providers', async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const s = await setup(t, {
    config: {
      bossBoard: { tenants: { [tenant]: { issuer: 'office', audience: 'wp', publicKeys: { key: publicKey } } } },
    },
  });
  const query = {
    schemaVersion: 1,
    schemaRevision: '1.1',
    tenantId: tenant,
    range: 'today',
    timezone: 'Asia/Shanghai',
    from: date,
    to: date,
    asOf: iso(s.now()),
    scope: 'ALL',
    personIds: [am.personId, editor.personId, boss.personId].sort(),
  };
  const d = await device(s);
  await d.send('batches', fixtureAgentBatch);
  const r = await generate(s, editor);
  const signQuery = (dep, bytes) => ({
    Authorization:
      'Bearer ' +
      signDepartmentSnapshotToken(bytes, {
        privateKey,
        kid: 'key',
        issuer: 'office',
        audience: 'wp',
        tenantId: tenant,
        department: dep,
        now: s.now,
      }),
  });
  const path = (dep) => '/internal/boss-board/v1/departments/' + dep + '/snapshot';
  async function read(dep, q) {
    const body = Buffer.from(JSON.stringify(q));
    return s.call('POST', path(dep), { body, headers: signQuery(dep, body) });
  }
  const prod = await read('production', query);
  assert.deepEqual(
    prod.members.map((m) => m.personId),
    [editor.personId],
  );
  assert.deepEqual(prod.members[0].attributes, {
    'wp.active_seconds': 1800,
    'wp.headline': r.headline,
    'wp.report_ref': r.id,
  });
  assert.deepEqual(
    (await read('am', query)).members.map((m) => m.personId),
    [am.personId],
  );
  assert.deepEqual(
    (await read('work-pulse', query)).members.map((m) => m.personId),
    [boss.personId],
  );
  assert.deepEqual((await read('production', { ...query, personIds: [] })).members, []);
  const bytes = Buffer.from(JSON.stringify(query));
  await s.call('POST', path('production'), { body: bytes, headers: signQuery('am', bytes) }, 401);
  await s.call(
    'POST',
    path('production'),
    { body: Buffer.concat([bytes, Buffer.from(' ')]), headers: signQuery('production', bytes) },
    401,
  );
  await s.call(
    'POST',
    path('production'),
    { body: { ...query, tenantId: 'another-tenant' }, headers: signQuery('production', bytes) },
    401,
  );
  const old = await read('production', { ...query, asOf: '2026-12-02T06:00:00Z' });
  assert.deepEqual(old.members, []);
});

test('pairing rejects wrong code, foreign key proof, repeated approval and expiry without issuing a device token', async (t) => {
  const s = await setup(t);
  const keys = generateKeyPairSync('ed25519');
  const begin = () =>
    s.call('POST', agentPath + '/begin', {
      body: { deviceName: 'Pairing test', publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }) },
    });
  const p = await begin(),
    path = browser + '/pairings/' + p.pairingId + '/approve';
  const claim = (key, status) =>
    s.call(
      'POST',
      agentPath + '/claim',
      { body: { pairingId: p.pairingId, signature: sign(null, Buffer.from(p.challenge), key).toString('base64url') } },
      status,
    );
  await claim(keys.privateKey, 409);
  await s.call('POST', path, { user: editor, body: { shortCode: 'wrong' } }, 409);
  await s.call('POST', path, { user: editor, body: { shortCode: p.shortCode } });
  await s.call('POST', path, { user: foreign, body: { shortCode: p.shortCode } }, 409);
  await claim(generateKeyPairSync('ed25519').privateKey, 401);
  s.setTime(iso(p.expiresAt));
  await claim(keys.privateKey, 409);
  assert.equal(s.core.store.one('SELECT COUNT(*) AS n FROM wp_devices').n, 0);
});

test('lost response on the last free section resumes on the reserved part and verifies ordered block IDs before publishing', async (t) => {
  const api = remote(),
    s = await setup(t, { feishuApi: api, config: { archiveBlockLimit: 5 } });
  await provision(s, editor);
  const first = await generate(s, editor, '2026-12-01');
  await publish(s, editor, first.id);
  const second = await generate(s, editor, '2026-12-02');
  api.loseReply = true;
  await publish(s, editor, second.id, 500);
  await publish(s, editor, second.id);
  assert.equal(api.docs.size, 1);
  const doc = [...api.docs.values()][0];
  assert.equal(doc.blocks.filter((b) => b.text === '2026-12-02').length, 1);
  const third = await generate(s, editor, '2026-12-03'),
    append = api.append.bind(api);
  api.append = async (...args) => {
    const result = await append(...args);
    const [id, , , lines] = args;
    if (lines[0] === '2026-12-03') api.docs.get(id).blocks.reverse();
    return result;
  };
  await publish(s, editor, third.id, 409);
  assert.equal(api.pubs.length, 2);
  assert.equal(s.core.reports.get(tenant, editor.personId, third.id).docStatus, 'needs_review');
});

test('simultaneous report generation cannot overwrite a manual revision written while the model is running', async (t) => {
  const s = await setup(t);
  const report = await generate(s, editor);
  let release, started;
  const gate = new Promise((r) => {
      release = r;
    }),
    begin = new Promise((r) => {
      started = r;
    });
  const ctx = s.core;
  // A second engine uses the same store to exercise an async provider and the existing report.
  const { createReportEngine } = await import('../plugins/dsh-work-pulse/service/report-engine.mjs');
  const engine = createReportEngine({
    ...ctx,
    aiClient: {
      async generateReport() {
        started();
        await gate;
        return { sections: [] };
      },
    },
  });
  const pending = engine.generate(tenant, editor.personId, { date });
  await begin;
  ctx.reports.edit(tenant, editor.personId, report.id, { markdown: 'Human-authored result' }, 1);
  release();
  await assert.rejects(pending, reason('REPORT_PROTECTED'));
  assert.equal(engine.get(tenant, editor.personId, report.id).markdown, 'Human-authored result');
});

test('configured JSON AI and JPEG transports send the intended evidence and model and validate provider replies', async (t) => {
  const settings = { model: 'test-model', apiKey: 'test-key' };
  const s = await setup(t, {
    config: {
      ai: { ...settings, endpoint: 'https://model.test/report' },
      vision: { ...settings, endpoint: 'https://model.test/vision' },
      devicePolicy: { l2DailyQuotaPerPerson: 2 },
    },
  });
  const d = await device(s);
  await s.call('PATCH', browser + '/devices/' + d.deviceId + '/policy', { user: editor, body: { l2Enabled: true } });
  const note = await s.call('POST', browser + '/timeline', { user: editor, body: { summary: '视频已交付' } }, 201);
  const original = globalThis.fetch,
    calls = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (!String(url).startsWith('https://model.test/')) return original(url, init);
    assert.equal(init.headers.Authorization, 'Bearer test-key');
    const request = JSON.parse(init.body);
    assert.equal(request.model, 'test-model');
    calls.push(url);
    let content;
    if (String(url).endsWith('report')) {
      const prompt = JSON.parse(request.messages[1].content);
      assert.equal(prompt.instructions, '交付优先');
      assert.equal(prompt.entries[0].id, note.id);
      assert.equal(prompt.metrics.activeSeconds, 0);
      content = { sections: [{ entryIds: [note.id] }] };
    } else {
      assert.equal(request.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,/9j/2Q==');
      content =
        calls.length === 3 ? { category: 'invented' } : { summary: '交付', category: 'editing', project: 'test' };
    }
    return Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] }));
  });
  const report = await generate(s, editor, date, { instructions: '交付优先' });
  assert.match(report.markdown, /视频已交付/);
  await d.send('vision-summarize', Buffer.from([255, 216, 255, 217]));
  await d.send('vision-summarize', Buffer.from([255, 216, 255, 217]), 502);
  assert.equal(calls.length, 3);
});

test('native Feishu adapter paginates fields, validates bindings before modifying tables and reads back the unique row', async (t) => {
  const { createFeishuClient } = await import('../plugins/dsh-work-pulse/service/feishu-client.mjs');
  const api = createFeishuClient({ tenantId: tenant, feishu: { appId: 'app', appSecret: 'secret' } }).forTenant(tenant);
  const types = { text: 1, number: 2, datetime: 5, url: 15 },
    fields = Object.entries(DEPARTMENT_BITABLE_BASE_FIELDS).map(([field_name, type]) => ({
      field_name,
      type: types[type],
    }));
  let authCalls = 0,
    bound = false,
    rows = 0,
    fieldWrites = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const p = new URL(url),
      payload = init.body && JSON.parse(init.body);
    if (p.pathname.endsWith('tenant_access_token/internal')) {
      authCalls++;
      assert.equal(payload.app_id, 'app');
      return Response.json({ code: 0, tenant_access_token: 'tenant-only', expire: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer tenant-only');
    let data;
    if (p.pathname.endsWith('/tables')) data = { items: [{ name: '人事', table_id: 'hr' }], has_more: false };
    else if (p.pathname.endsWith('/fields')) {
      assert.ok(bound);
      if (init.method === 'POST') {
        fieldWrites++;
        assert.equal(payload.field_name, fields.at(-1).field_name);
        data = {};
      } else
        data = p.searchParams.has('page_token')
          ? { items: fields.slice(5, -1), has_more: false }
          : { items: fields.slice(0, 5), has_more: true, page_token: 'page2' };
    } else if (p.pathname.endsWith('/search')) {
      assert.equal(payload.filter.conditions[0].value[0], 'row-key');
      data = { items: rows ? [{ record_id: 'rec1' }] : [], has_more: false };
    } else if (p.pathname.endsWith('/records') || p.pathname.endsWith('/rec1')) {
      assert.equal(init.method, rows ? 'PUT' : 'POST');
      rows++;
      data = { record: { record_id: 'rec1' } };
    } else assert.fail('Unexpected Feishu path ' + p.pathname);
    return Response.json({ code: 0, data });
  });
  const input = {
    appToken: 'base',
    name: '人事',
    fields: DEPARTMENT_BITABLE_BASE_FIELDS,
    checkBinding: (id) => {
      assert.equal(id, 'hr');
      bound = true;
    },
  };
  await assert.rejects(
    api.provisionTable({
      ...input,
      checkBinding: () => {
        throw Error('bound elsewhere');
      },
    }),
    /bound elsewhere/,
  );
  assert.equal(fieldWrites, 0);
  assert.deepEqual(await api.provisionTable(input), { tableId: 'hr' });
  assert.equal(fieldWrites, 1);
  const row = { appToken: 'base', tableId: 'hr', syncKey: 'row-key', fields: { 同步键: 'row-key' } };
  assert.equal((await api.upsertRow(row)).recordId, 'rec1');
  assert.equal((await api.upsertRow(row)).recordId, 'rec1');
  assert.equal(rows, 2);
  assert.equal(authCalls, 1);
});

test('nightly scheduler normalizes HTTP errors without code, backs off failed job, and completes healthy peers in same tick', async (t) => {
  let bridgeCalls = 0;
  const api = remote();
  const s = await setup(t, {
    feishuApi: api,
    config: { profiles: [sales, editor], schedulerRetryMs: 300000 },
    salesBridge: {
      async attachDaily() {
        bridgeCalls++;
        throw Object.assign(new Error('upstream HTTP 503'), { status: 503 });
      },
    },
  });
  await s.core.archive.provision(tenant, sales.departmentId, {
    wikiSpaceId: 'space',
    wikiParentNode: 'sales',
  });
  await s.core.archive.provision(tenant, editor.departmentId, {
    wikiSpaceId: 'space',
    wikiParentNode: 'production',
    bitableAppToken: 'base',
  });
  s.setTime(date + 'T13:30:00Z');
  await s.core.scheduler.tick();
  assert.equal(bridgeCalls, 1);
  const salesJob = s.core.store.one(
    "SELECT status, error FROM wp_jobs WHERE person_id=? AND job_kind='nightly_daily_publish'",
    sales.personId,
  );
  assert.equal(salesJob.status, 'failed');
  assert.equal(salesJob.error, 'NIGHTLY_PUBLISH_FAILED');
  const editorJob = s.core.store.one(
    "SELECT status, error FROM wp_jobs WHERE person_id=? AND job_kind='nightly_daily_publish'",
    editor.personId,
  );
  assert.equal(editorJob.status, 'completed');
  assert.equal(api.pubs.filter((p) => p.personId === editor.personId).length, 1);
  s.setTime(date + 'T13:31:00Z');
  await s.core.scheduler.tick();
  assert.equal(bridgeCalls, 1);
  s.setTime(date + 'T13:35:01Z');
  await s.core.scheduler.tick();
  assert.equal(bridgeCalls, 2);
});

test('scheduler.start logs stage and safe error code without leaking error message or PII when tick fails', async () => {
  const warnings = [];
  const logger = { warn: (...args) => warnings.push(args) };
  const store = {
    held: true,
    one: () => null,
    run: () => {},
    transaction: (fn) => fn(),
    all: (sql) => {
      if (sql.includes('DISTINCT tenant_id')) return [];
      if (sql.includes('FROM wp_profiles')) {
        throw Object.assign(new Error('sensitive phone 13800138000 token=secret-xyz'), { code: 'SQLITE_BUSY' });
      }
      return [];
    },
  };
  const sched = createScheduler({
    store,
    reports: {},
    archive: {},
    now: () => Date.parse(date + 'T13:30:00Z'),
    config: { schedulerIntervalMs: 60000 },
    logger,
  });
  sched.start();
  await new Promise((r) => setTimeout(r, 20));
  await sched.stop();
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], 'Work Pulse scheduler tick failed');
  assert.deepEqual(warnings[0][1], { stage: 'schedule', error: 'SQLITE_BUSY' });
  const serialized = JSON.stringify(warnings);
  assert.ok(!serialized.includes('13800138000'));
  assert.ok(!serialized.includes('secret-xyz'));
});
