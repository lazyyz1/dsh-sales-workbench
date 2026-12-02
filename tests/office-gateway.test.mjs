import assert from 'node:assert/strict';
import { createHmac, hkdfSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import {
  buildUserCordisPatch,
  createHarnessPool,
  createOfficeGateway,
  mergeAuthCookie,
  sanitizeNextPath,
  stripUpstreamAuthCookies,
} from '../deploy/linux/office-gateway.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise(resolve => server.close(() => resolve()));
}

test('buildUserCordisPatch disables shell/plugin-manager for employees and configures unified DeepSeek key', () => {
  const emp = buildUserCordisPatch({ isAdmin: false, hasDeepSeekKey: true });
  assert.match(emp, /id: llm-pi-ai[\s\S]*apiKeyEnv: 'DEEPSEEK_API_KEY'/);
  assert.match(emp, /id: agent-default-model[\s\S]*provider: deepseek/);
  assert.match(emp, /model: "deepseek-flash"/);
  assert.doesNotMatch(emp, /- id: ui-workspace\b|office-personal-workspace/);
  assert.match(buildUserCordisPatch({ hasDeepSeekKey: true, defaultModel: 'deepseek-chat' }), /model: "deepseek-flash"/);
  assert.match(buildUserCordisPatch({ hasDeepSeekKey: true, defaultModel: 'deepseek-v4-pro' }), /model: "deepseek-v4-pro"/);
  for (const id of ['tool-bash', 'tool-pwsh', 'bash-sandbox', 'pwsh-sandbox', 'tool-jobs', 'plugin-manager', 'config-editor', 'deepseek-account']) {
    assert.match(emp, new RegExp(`- id: ${id}\\n  disabled: true`), `expected ${id} disabled for employee`);
  }

  const admin = buildUserCordisPatch({ isAdmin: true, hasDeepSeekKey: true });
  assert.match(admin, /apiKeyEnv: 'DEEPSEEK_API_KEY'/);
  assert.doesNotMatch(admin, /- id: tool-bash\n  disabled: true/);
  assert.doesNotMatch(admin, /- id: plugin-manager\n  disabled: true/);
});

test('cookie helpers strip forged/leaked dsh-auth cookies and preserve sales_workbench', () => {
  const merged = mergeAuthCookie('sales_workbench=abc123; dsh-auth-3083=forged; theme=light', 'dsh-auth-9999=real');
  assert.equal(merged, 'sales_workbench=abc123; theme=light; dsh-auth-9999=real');

  const stripped = stripUpstreamAuthCookies([
    'dsh-auth-9999=secret; HttpOnly',
    'sales_workbench=newtoken; Path=/; HttpOnly',
  ]);
  assert.deepEqual(stripped, ['sales_workbench=newtoken; Path=/; HttpOnly']);
  assert.equal(stripUpstreamAuthCookies(['dsh-auth-9999=secret']), undefined);
});

test('sanitizeNextPath prevents open redirects', () => {
  assert.equal(sanitizeNextPath('/sales/team'), '/sales/team');
  assert.equal(sanitizeNextPath('//evil.com'), '/');
  assert.equal(sanitizeNextPath('https://evil.com'), '/');
  assert.equal(sanitizeNextPath('/office-login?x=1'), '/');
});

test('createOfficeGateway enforces Feishu login, routes users to isolated instances, and hides internal auth', async () => {
  const sessions = new Map([
    ['tok-alice', { personId: 'P-alice', roles: ['sales_rep'], isAdmin: false }],
    ['tok-boss', { personId: 'P-boss', roles: ['super_admin'], isAdmin: true }],
  ]);

  const coreServer = http.createServer((req, res) => {
    if (req.url === '/internal/office-session') {
      assert.equal(req.headers.authorization, 'Bearer test-proxy-token');
      const m = String(req.headers.cookie || '').match(/sales_workbench=([^;]+)/);
      const user = m && sessions.get(m[1]);
      if (!user) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(user));
      return;
    }
    if (req.url === '/sales/team-api/feishu-start' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ qr: 'data:image/png;base64,AAA', interval: 3 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const makeMockHarness = label => http.createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': [`dsh-auth-${label}=internal-secret; HttpOnly`, 'other=ok; Path=/'],
    });
    res.end(JSON.stringify({ instance: label, cookie: req.headers.cookie, host: req.headers.host }));
  });

  const aliceHarness = makeMockHarness('alice');
  const bossHarness = makeMockHarness('boss');

  const corePort = await listen(coreServer);
  const alicePort = await listen(aliceHarness);
  const bossPort = await listen(bossHarness);

  const poolCalls = [];
  const pool = {
    async ensure({ personId, isAdmin }) {
      poolCalls.push({ personId, isAdmin });
      if (personId === 'P-alice') return { personId, isAdmin, port: alicePort, authCookie: 'dsh-auth-alice=tokA' };
      return { personId, isAdmin, port: bossPort, authCookie: 'dsh-auth-boss=tokB' };
    },
    stats: () => ({ active: 2, starting: 0, users: ['P-alice', 'P-boss'] }),
  };

  const gateway = createOfficeGateway({
    coreUrl: `http://127.0.0.1:${corePort}`,
    coreProxyToken: 'test-proxy-token',
    publicHost: 'office.ipcontenthub.com',
    pool,
  });
  const gwPort = await listen(gateway);

  try {
    // 1. Unauthenticated browser navigation redirects to /office-login
    const unauthHtml = await fetch(`http://127.0.0.1:${gwPort}/`, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    assert.equal(unauthHtml.status, 302);
    assert.equal(unauthHtml.headers.get('location'), '/office-login?next=%2F');

    // 2. Unauthenticated API call gets 401 JSON
    const unauthApi = await fetch(`http://127.0.0.1:${gwPort}/api/sessions`);
    assert.equal(unauthApi.status, 401);

    // 3. Login page renders cleanly and feishu-start passes through to Core
    const loginPage = await fetch(`http://127.0.0.1:${gwPort}/office-login`);
    assert.equal(loginPage.status, 200);
    const html = await loginPage.text();
    for (const label of ['销售工作台', '人事工作台', '老板看板', '选择你的岗位，扫码解锁']) assert.ok(html.includes(label));

    const feishuStart = await fetch(`http://127.0.0.1:${gwPort}/sales/team-api/feishu-start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(feishuStart.status, 200);
    assert.equal((await feishuStart.json()).interval, 3);

    // 4. Alice and Boss route to distinct isolated Harness instances with forged dsh-auth stripped
    const aliceRes = await fetch(`http://127.0.0.1:${gwPort}/whoami`, {
      headers: { cookie: 'sales_workbench=tok-alice; dsh-auth-boss=forged' },
    });
    assert.equal(aliceRes.status, 200);
    const aliceBody = await aliceRes.json();
    assert.equal(aliceBody.instance, 'alice');
    assert.equal(aliceBody.cookie, 'sales_workbench=tok-alice; dsh-auth-alice=tokA');
    assert.equal(aliceBody.host, 'office.ipcontenthub.com');
    const aliceSetCookies = aliceRes.headers.getSetCookie();
    assert.ok(aliceSetCookies.every(c => !c.startsWith('dsh-auth-')), 'must never leak internal dsh-auth cookie');
    assert.ok(aliceSetCookies.some(c => c.startsWith('other=ok')));

    const bossRes = await fetch(`http://127.0.0.1:${gwPort}/whoami`, {
      headers: { cookie: 'sales_workbench=tok-boss' },
    });
    assert.equal(bossRes.status, 200);
    const bossBody = await bossRes.json();
    assert.equal(bossBody.instance, 'boss');
    assert.equal(bossBody.cookie, 'sales_workbench=tok-boss; dsh-auth-boss=tokB');
    assert.deepEqual(poolCalls, [
      { personId: 'P-alice', isAdmin: false },
      { personId: 'P-boss', isAdmin: true },
    ]);
  } finally {
    await Promise.all([close(gateway), close(coreServer), close(aliceHarness), close(bossHarness)]);
  }
});

test('大厅实例禁用模型、命令和工具，并从子进程环境移除接口密钥', async () => {
  const patch = buildUserCordisPatch({ lobby: true, isAdmin: true, hasDeepSeekKey: true });
  for (const id of ['llm-pi-ai', 'deepseek-account', 'agent-default-model', 'agent-loop', 'ui-chat',
    'tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-plugin-manager', 'plugin-manager', 'config-editor', 'commands']) {
    assert.ok(patch.includes(`- id: ${id}\n  disabled: true\n`), id);
  }
  assert.doesNotMatch(patch, /providers?:|apiKeyEnv:/);
  assert.doesNotMatch(patch, /office-personal-workspace/);
  const env = { DEEPSEEK_API_KEY: 'model', DSH_SALES_ASR_API_KEY: 'voice', OTHER_API_KEY: 'other', DSH_SALES_CORE_PROXY_TOKEN: 'proxy',
    DSH_OFFICE_COOKIE_SECRET: 'office', HR_LOGIN_FEISHU_APP_SECRET: 'feishu' };
  let childEnv;
  const pool = createHarnessPool({
    coreUrl: 'http://localhost', env, logger: { log() {} },
    prepareProfileImpl: () => ({ dshHome: 'lobby', workspace: 'lobby' }),
    spawnImpl(_node, _args, options) {
      childEnv = options.env;
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0));
      return child;
    },
  });
  try {
    await assert.rejects(pool.ensure({ personId: 'lobby', isAdmin: false }), /exited before ready/);
    assert.deepEqual(Object.keys(childEnv).filter(k => /_API_KEY$/.test(k)), []);
    assert.equal(childEnv.DSH_OFFICE_COOKIE_SECRET, undefined);
    assert.equal(childEnv.DSH_SALES_CORE_PROXY_TOKEN, undefined);
    assert.equal(childEnv.HR_LOGIN_FEISHU_APP_SECRET, 'feishu');
    assert.equal(env.DEEPSEEK_API_KEY, 'model');
  } finally { pool.shutdown(); }
});

test('人事扫码只通过大厅授权端点，核验插件会话后签发独立办公身份', async t => {
  const auth = '/hr-archive/api/workbench/auth/feishu';
  const pluginCookie = 'hr_harness_session=confirmed; Path=/hr-archive/api; HttpOnly; SameSite=Strict; Secure';
  const scanCookie = `hr_feishu_scan=; Path=${auth}; HttpOnly; Max-Age=0`;
  let actor = { id: 'employee_1', name: '张敏', manage_access: true };
  const received = [];
  const upstream = http.createServer((req, res) => {
    received.push([req.method, req.url, req.headers.cookie]);
    res.setHeader('content-type', 'application/json');
    if (req.url === auth + '/poll') {
      res.setHeader('set-cookie', [scanCookie, pluginCookie, 'dsh-auth-lobby=hidden']);
      res.end(JSON.stringify({ phase: 'signed-in' }));
    } else if (req.url === '/hr-archive/api/workbench/session') {
      res.end(JSON.stringify({ accounts: [{ id: 'different' }], actor }));
    } else if (req.url === '/internal/office-session') {
      if (!req.headers.cookie.includes('sales_workbench=sales')) res.statusCode = 401;
      res.end(JSON.stringify({ personId: 'P-sales', isAdmin: true }));
    } else {
      res.end('{}');
    }
  });
  upstream.on('upgrade', (req, socket) => {
    received.push([req.method, req.url, req.headers.cookie]);
    socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  });
  const port = await listen(upstream);
  const calls = [];
  const pool = { ensure: async identity => {
    calls.push(identity);
    return { port, authCookie: 'dsh-auth-local=internal' };
  } };
  const token = 'proxy-secret';
  const gateway = createOfficeGateway({ coreUrl: `http://127.0.0.1:${port}`, coreProxyToken: token,
    cookieSecret: '', publicHost: 'office.example.org', pool });
  const base = `http://127.0.0.1:${await listen(gateway)}`;
  t.after(() => Promise.all([close(upstream), close(gateway)]));
  const get = (path, cookie, accept = 'application/json') =>
    fetch(base + path, { headers: { cookie, accept }, redirect: 'manual' });
  const post = (path, cookie = '') => fetch(base + path, { method: 'POST', headers: { cookie } });
  const upgrade = cookie => new Promise((resolve, reject) => {
    const req = http.get(base + '/socket', { headers: { connection: 'Upgrade', upgrade: 'websocket', cookie } });
    req.once('error', reject);
    req.once('response', res => { res.resume(); resolve(res.statusCode); });
    req.once('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
  });

  for (const path of ['/hr-archive/api/workbench/session', auth + '/start', '/api/chat', '/office-healthz']) {
    assert.equal((await get(path, '')).status, 401, path);
  }
  assert.equal((await post(auth + '/poll/extra')).status, 401);
  assert.equal((await post('/api/commands')).status, 401);
  assert.equal(await upgrade(''), 401);
  assert.deepEqual(calls, []);
  assert.equal((await post(auth + '/start')).status, 200);
  const poll = await post(auth + '/poll', 'hr_feishu_scan=pending; hr_harness_session=old; theme=blue');
  assert.equal(poll.status, 200);
  assert.deepEqual(await poll.json(), { phase: 'signed-in' });
  assert.deepEqual(poll.headers.getSetCookie().slice(0, 2), [scanCookie, pluginCookie]);
  assert.equal(poll.headers.getSetCookie().length, 3);
  const [office, ...flags] = poll.headers.getSetCookie()[2].split('; ');
  assert.deepEqual(flags.sort(), ['HttpOnly', 'Max-Age=43200', 'Path=/', 'SameSite=Lax', 'Secure']);
  const [payload, signature] = office.slice('office_hr='.length).split('.');
  const key = hkdfSync('sha256', token, 'dsh-office', 'office_hr:v1', 32);
  const sign = data => createHmac('sha256', key).update(data).digest('base64url');
  assert.equal(signature, sign(payload));
  const { id, exp } = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.equal(id, actor.id);
  assert.ok(Math.abs(exp - Date.now() / 1000 - 43200) < 5);
  assert.deepEqual(calls, Array(2).fill({ personId: 'lobby', isAdmin: false }));
  assert.deepEqual(received.slice(-2), [
    ['POST', auth + '/poll', 'hr_feishu_scan=pending; hr_harness_session=old; dsh-auth-local=internal'],
    ['GET', '/hr-archive/api/workbench/session', 'hr_harness_session=confirmed; dsh-auth-local=internal'],
  ]);

  const login = await get('/office-login?next=%2Fdashboard', office);
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/dashboard');
  assert.equal((await get('/hr-archive/api/workbench/data', office + '; hr_harness_session=confirmed')).status, 200);
  assert.deepEqual(calls.at(-1), { personId: 'hr-employee_1', isAdmin: false });
  assert.equal(received.at(-1)[2], 'hr_harness_session=confirmed; dsh-auth-local=internal');
  assert.equal(await upgrade(office + '; sales_workbench=expired'), 101);
  assert.deepEqual(calls.at(-1), { personId: 'hr-employee_1', isAdmin: false });
  assert.equal((await get('/', office + '; sales_workbench=sales')).status, 200);
  assert.deepEqual(calls.at(-1), { personId: 'P-sales', isAdmin: true });

  const expired = Buffer.from(JSON.stringify({ id, exp: Math.floor(Date.now() / 1000) - 1 })).toString('base64url');
  for (const cookie of [`office_hr=${expired}.${sign(expired)}`, office.replace(signature, 'x'.repeat(43))]) {
    assert.equal((await get('/', cookie)).status, 401);
    assert.equal((await get('/', cookie, 'text/html')).status, 302);
  }
  const logout = await get('/office-logout', office);
  assert.equal(logout.status, 302);
  assert.equal(logout.headers.get('location'), '/office-login');
  assert.match(logout.headers.get('set-cookie'), /^office_hr=;.*Path=\/;.*Max-Age=0$/);

  for (actor of [null, { id: '../other' }, { id: 'a'.repeat(78) }]) {
    const denied = await post(auth + '/poll');
    assert.equal(denied.status, 502);
    assert.deepEqual(denied.headers.getSetCookie(), [scanCookie, pluginCookie]);
  }
});
