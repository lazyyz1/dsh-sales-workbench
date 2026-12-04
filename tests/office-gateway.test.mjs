import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFeishuLogin } from '../plugins/dsh-hr-workbench/feishu-login.mjs';
import { publicPlugins, allowedPlugins, isOfficeAdmin, officePlugins, pluginRolesFor } from '../sales-inbox/plugins-registry.mjs';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { localRequest, trustedHarnessOrigins } from '../sales-inbox/node-http.mjs';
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
  assert.equal(sanitizeNextPath('/sales/team'), '/?sales-entry=workbench');
  assert.equal(sanitizeNextPath('//evil.com'), '/');
  assert.equal(sanitizeNextPath('https://evil.com'), '/');
  assert.equal(sanitizeNextPath('/office-login?x=1'), '/');
  assert.equal(sanitizeNextPath('/office-logout'), '/');
  assert.equal(sanitizeNextPath('/%2e%2e/sales/team'), '/');
  assert.equal(sanitizeNextPath('/sales/team?customer=A&next=%2F%2Fevil.com#sales-reports'),
    '/?sales-entry=workbench&customer=A#sales-reports');
});

test('人事来源是唯一办公来源时，销售子进程仍接受办公域的 iframe 和首个业务请求', async t => {
  const origin = 'https://office.example';
  const env = { HR_WORKBENCH_PUBLIC_ORIGIN: origin };
  let childEnv;
  const harness = http.createServer((req, res) => {
    if (req.url === '/?token=fixture') {
      res.setHeader('set-cookie', 'dsh-auth-fixture=internal; HttpOnly');
      return res.end();
    }
    try {
      const request = localRequest(req, 'http:', trustedHarnessOrigins(childEnv));
      const path = new URL(request.url).pathname;
      assert.equal(request.headers.get('cookie'), 'sales_workbench=fixture; dsh-auth-fixture=internal');
      if (path === '/sales/team') {
        assert.equal(request.headers.get('sec-fetch-dest'), 'iframe');
        res.setHeader('content-type', 'text/html');
        return res.end('<h1>销售工作台</h1>');
      }
      assert.equal(request.url, origin + '/sales/team-api/customers?view=bootstrap');
      return res.end(JSON.stringify({ person: { role: 'sales' }, customers: [] }));
    } catch (error) {
      res.writeHead(error.status || 500);
      return res.end(error.message);
    }
  });
  const port = await listen(harness);
  t.after(() => close(harness));
  const pool = createHarnessPool({
    coreUrl: 'http://127.0.0.1:3093', env, logger: { log() {} },
    prepareProfileImpl: () => ({ dshHome: 'test', workspace: 'test' }),
    spawnImpl(_node, _args, options) {
      childEnv = options.env;
      const child = new EventEmitter();
      child.exitCode = null;
      child.stdout = new EventEmitter();
      child.kill = () => child.emit('exit', 0);
      process.nextTick(() => child.stdout.emit('data', `http://127.0.0.1:${port}/?token=fixture`));
      return child;
    },
  });
  t.after(() => pool.shutdown());
  const gateway = createOfficeGateway({
    coreUrl: 'http://127.0.0.1:3093', coreProxyToken: 'proxy', publicHost: new URL(origin).host,
    pool, fetchImpl: async () => Response.json({ personId: 'P-sales', pluginRoles: { sales: 'sales' } }),
  });
  const base = 'http://127.0.0.1:' + await listen(gateway);
  t.after(() => close(gateway));
  const cookie = 'sales_workbench=fixture';
  const page = await fetch(base + '/sales/team', { headers: { cookie, 'sec-fetch-dest': 'iframe' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1>销售工作台/);
  assert.equal(childEnv.HR_WORKBENCH_PUBLIC_ORIGIN, undefined);
  assert.equal(childEnv.DSH_OFFICE_PUBLIC_ORIGIN, origin);
  assert.equal(env.DSH_OFFICE_PUBLIC_ORIGIN, undefined);
  const bootstrap = await fetch(base + '/sales/team-api/customers?view=bootstrap', { headers: { cookie, 'sec-fetch-dest': 'empty' } });
  assert.equal(bootstrap.status, 200);
  assert.equal((await bootstrap.json()).person.role, 'sales');
});

test('createOfficeGateway enforces Feishu login, routes users to isolated instances, and hides internal auth', async () => {
  const sessions = new Map([
    ['tok-alice', { personId: 'P-alice', pluginRoles: { sales: 'sales' }, roles: ['sales_rep'], isAdmin: false }],
    ['tok-boss', { personId: 'P-boss', pluginRoles: { sales: 'admin', boss: 'boss' }, roles: ['super_admin'], isAdmin: true }],
    ['tok-pending', { personId: 'P-pending', pluginRoles: { sales: 'sales' }, pendingSteps: ['wecom'] }],
    ['tok-hr', { personId: 'P-hr', pluginRoles: { hr: 'staff' } }],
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
    // 匿名根路径直接展示大厅。
    const unauthHtml = await fetch(`http://127.0.0.1:${gwPort}/`, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    assert.equal(unauthHtml.status, 200);
    assert.match(unauthHtml.headers.get('content-type'), /text\/html/);

    // 2. Unauthenticated API call gets 401 JSON
    const unauthApi = await fetch(`http://127.0.0.1:${gwPort}/api/sessions`);
    assert.equal(unauthApi.status, 401);

    // 3. Login page renders cleanly and feishu-start passes through to Core
    const loginPage = await fetch(`http://127.0.0.1:${gwPort}/office-login`);
    assert.equal(loginPage.status, 200);
    assert.equal(await loginPage.text(), await unauthHtml.text());

    const open = (path, { cookie, destination = 'document' } = {}) => fetch(`http://127.0.0.1:${gwPort}` + path, {
      redirect: 'manual', headers: { accept: 'text/html', 'sec-fetch-dest': destination, ...(cookie && { cookie: 'sales_workbench=' + cookie }) },
    });
    const old = '/sales/team?setup=1&customer=c&quality=q&collectorPair=p&collector=1&connect=1&device=d&firstResponse=followup&followupRound=r';
    const canonical = '/?sales-entry=setup&customer=c&quality=q&collectorPair=p&collector=1&connect=1&device=d&firstResponse=followup&followupRound=r';
    const loginTarget = '/office-login?next=' + encodeURIComponent(canonical);
    for (const path of [old, canonical]) {
      const response = await open(path);
      assert.equal(response.status, 302);
      assert.equal(response.headers.get('location'), loginTarget);
    }
    const hrLink = '/?panel=hr-workbench&attendance=week';
    assert.equal((await open(hrLink)).headers.get('location'), '/office-login?next=' + encodeURIComponent(hrLink));
    assert.equal((await open(old, { cookie: 'tok-alice' })).headers.get('location'), canonical);
    assert.equal((await open(old, { cookie: 'tok-hr' })).status, 403);
    assert.equal((await open('/sales/team', { destination: 'iframe' })).status, 401);
    assert.equal((await open('/sales/team', { cookie: 'tok-pending', destination: 'iframe' })).status, 403);
    for (const path of [old, canonical]) {
      assert.equal((await open(path, { cookie: 'tok-pending' })).headers.get('location'),
        '/office-login?step=wecom&next=' + encodeURIComponent(canonical));
    }
    const bind = '/?sales-entry=workbench&bind=1';
    assert.equal((await open('/sales/team?bind=1', { cookie: 'tok-alice' })).headers.get('location'),
      '/office-login?step=wecom&next=' + encodeURIComponent(bind));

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
    assert.equal(childEnv.HR_LOGIN_FEISHU_APP_SECRET, undefined);
    assert.equal(env.DEEPSEEK_API_KEY, 'model');
  } finally { pool.shutdown(); }
});

test('公司接口直接透传，管理页和独立人事实例按员工岗位放行，离职后关闭长连接', async t => {
  const auth = '/hr-archive/api/workbench/auth/feishu';
  const token = 'x'.repeat(43);
  const hrCookie = 'hr_harness_session=' + token;
  const sessions = new Map([
    ['employee', { personId: 'P-hr', employee: { name: '测试员工' }, tenantId: 'tenant1', feishuUserId: 'user1', pluginRoles: { hr: 'staff' } }],
    ['sales', { personId: 'P-sales', pluginRoles: { sales: 'sales' } }],
    ['admin', { personId: 'P-admin', pluginRoles: { company: 'admin' } }],
  ]);
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    received.push([req.method, req.url, req.headers]);
    res.setHeader('content-type', 'application/json');
    const session = sessions.get(req.headers.cookie?.match(/sales_workbench=(\w+)/)?.[1]);
    if (req.url === '/internal/office-session') {
      res.statusCode = session ? 200 : 401;
      return res.end(JSON.stringify(session || {}));
    }
    if (req.url.startsWith('/office-api/')) {
      if (req.url === '/office-api/me' && session) {
        return res.end(JSON.stringify({ employee: { id: session.personId }, roles: session.pluginRoles, pendingSteps: [] }));
      }
      if (req.url === '/office-api/login/poll') res.setHeader('set-cookie', 'sales_workbench=employee; Path=/; HttpOnly');
      if (req.url === '/office-api/admin/employees' && !session?.pluginRoles.company) res.statusCode = 403;
      if (req.url === '/office-api/me' && !session) res.statusCode = 401;
      if (req.url === '/office-api/logout') res.setHeader('set-cookie', 'sales_workbench=; Path=/; Max-Age=0');
    }
    if (req.url === '/office-api/plugins') return res.end(JSON.stringify({ plugins: publicPlugins() }));
    res.end('{}');
  });
  upstream.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('end', () => socket.end());
  });
  const port = await listen(upstream);
  const calls = [];
  const gateway = createOfficeGateway({ coreUrl: `http://127.0.0.1:${port}`, coreProxyToken: 'proxy-secret',
    publicHost: 'office.example.org', sessionCheckIntervalMs: 30,
    pool: { ensure: async identity => { calls.push(identity); return { port, authCookie: 'dsh-auth-mock=internal' }; } } });
  const base = 'http://127.0.0.1:' + await listen(gateway);
  t.after(() => Promise.all([close(upstream), close(gateway)]));
  const get = (path, cookie = '') => fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  const post = (path, cookie = '') => fetch(base + path, { method: 'POST', headers: { cookie } });
  const employee = 'sales_workbench=employee', sales = 'sales_workbench=sales', admin = 'sales_workbench=admin';
  assert.equal((await (await get('/office-api/plugins')).json()).plugins.some(p => p.id === 'hr'), true);
  assert.equal((await get('/office-api/me')).status, 401);
  const poll = await post('/office-api/login/poll');
  assert.match(poll.headers.getSetCookie()[0], /^sales_workbench=/);
  assert.equal((await get('/office-api/admin/employees', sales)).status, 403);
  assert.equal((await get('/office-api/admin/employees', admin)).status, 200);
  assert.equal((await post('/office-api/wecom/start', sales)).status, 200);
  assert.equal(received.at(-1)[2].host, 'office.example.org');
  assert.equal((await get('/office-admin')).status, 302);
  assert.equal((await get('/office-admin', sales)).status, 403);
  const management = await get('/office-admin', admin);
  assert.equal(management.status, 200);
  assert.match(management.headers.get('content-type'), /text\/html/);
  const next = '/sales/team?customer=a';
  const lobby = await (await get('/office-login?next=' + encodeURIComponent(next), employee)).text();
  assert.ok(lobby.includes(encodeURIComponent('/?sales-entry=workbench&customer=a')));
  assert.ok(!lobby.includes('__OFFICE_NEXT__'));
  assert.equal((await post(auth + '/start')).status, 401);
  assert.equal((await post(auth + '/start', sales)).status, 403);
  assert.equal((await get('/sales/team', employee)).status, 403);
  assert.equal((await get('/boss-board', employee)).status, 403);
  assert.deepEqual(calls, []);
  const entered = await get('/hr-workbench', employee);
  assert.equal(entered.status, 200);
  const cookies = entered.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  assert.equal(cookies, 'office_workspace=hr');
  assert.equal((await get('/hr-archive/api/workbench/data', employee)).status, 200);
  assert.ok(received.at(-1)[2]['x-office-hr-identity']);
  assert.deepEqual((await (await get('/office-api/me', employee)).json()).pendingSteps, []);
  assert.equal(calls.at(-1).personId, 'hr-P-hr');
  assert.equal(calls.at(-1).feishuIdentity.user, 'user1');
  assert.equal((await get('/hr-archive/api/workbench/data', hrCookie + '; ' + cookies)).status, 401);
  const socket = await new Promise((resolve, reject) => {
    const request = http.get(base + '/socket', { headers: { connection: 'Upgrade', upgrade: 'websocket', cookie: employee + '; ' + cookies } });
    request.once('error', reject);
    request.once('upgrade', (_res, socket) => resolve(socket));
  });
  sessions.delete('employee');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { socket.destroy(); reject(Error('已离职员工的连接没有关闭')); }, 6500);
    socket.on('close', () => { clearTimeout(timeout); resolve(); });
    socket.resume();
  });
  assert.equal((await get('/hr-workbench', employee + '; ' + cookies)).status, 401);
  assert.ok((await post('/office-api/logout', admin)).headers.getSetCookie().some(c => /^office_hr=;/.test(c)));
});

test('岗位卡按既有角色或显式人员授权，空岗位、停用和即将开放的岗位均拒绝', () => {
  const person = { id: 'P-one', role: 'sales', status: 'active', feishu_tenant: 'tenant', feishu_user_id: 'u1' };
  assert.equal(pluginRolesFor(person, null).sales, 'sales');
  assert.deepEqual(pluginRolesFor(person, []), {});
  assert.equal(pluginRolesFor(person, ['sales_manager']).sales, 'manager');
  assert.equal(pluginRolesFor(person, ['boss']).sales, 'manager');
  assert.ok(!isOfficeAdmin(pluginRolesFor(person, ['boss'])));
  assert.deepEqual(pluginRolesFor(person, [], { employeeRoles: { 'P-one': { boss: 'boss' } } }), { boss: 'boss' });
  const config = { feishuRoles: { tenant: { u1: { hr: 'admin', company: 'admin' } } } };
  assert.equal(pluginRolesFor(person, ['hr_admin'], config).hr, undefined);
  const roles = pluginRolesFor(person, ['hr_admin'], config, 'reviewer');
  assert.equal(roles.hr, 'reviewer');
  assert.deepEqual(allowedPlugins(roles).map(p => p.id), ['hr', 'boss', 'work-pulse', 'company']);
  assert.ok(isOfficeAdmin(roles));
  assert.deepEqual(allowedPlugins(pluginRolesFor(person, ['platform_admin'])).map(p => p.entry), ['/office-admin']);
  assert.equal(pluginRolesFor(person, ['admin']).company, 'sales_admin');
  assert.equal(pluginRolesFor(person, ['hr_admin']).company, undefined);
  assert.deepEqual(pluginRolesFor({ ...person, status: 'disabled' }, ['admin']), {});
  assert.ok(officePlugins.every(p => p.entry !== undefined && Array.isArray(p.offboard) && Array.isArray(p.roles)));
  assert.ok(!allowedPlugins({ finance: 'admin' }).length);
});

test('人事插件核对扫码双方的飞书租户和 user_id 后才签发本地会话', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE access_accounts(actor_id, name, open_id, enabled);
    INSERT INTO access_accounts VALUES ('hr-a','人事甲','ou_hr_a',1);
    CREATE TABLE auth_sessions(token_hash, open_id, expires_at);
    CREATE TABLE audit(action, entity_id, title, actor_id, actor_name, at, details);`);
  const previous = [process.env.DSH_OFFICE_HR_TENANT, process.env.DSH_OFFICE_HR_USER];
  t.after(() => {
    for (const [index, key] of ['DSH_OFFICE_HR_TENANT', 'DSH_OFFICE_HR_USER'].entries()) {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }
  });
  process.env.DSH_OFFICE_HR_TENANT = 'tenant1';
  process.env.DSH_OFFICE_HR_USER = 'u1';
  let profile, now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/device_authorization')) return Response.json({ verification_uri_complete: 'https://accounts.feishu.cn/auth',
      device_code: 'device', expires_in: 300, interval: 5 });
    if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'access' });
    return Response.json({ code: 0, data: profile });
  });
  const login = createFeishuLogin(db, { tenantId: 'tenant1', appId: 'cli_hr' }, 'mock-secret-12345', new AbortController().signal);
  for (const [tenant, user, status] of [['tenant1', 'other', 403], ['other', 'u1', 403], ['tenant1', 'u1', 200]]) {
    profile = { tenant_key: tenant, user_id: user, open_id: 'ou_hr_a' };
    const scan = await login.route('start', '', true);
    const cookie = scan.headers['Set-Cookie'].split(';')[0];
    now += 5500;
    const result = await login.route('poll', cookie, true);
    assert.equal(result.status || 200, status);
    assert.equal(result.headers['Set-Cookie'].some(value => value.startsWith('hr_harness_session=')), status === 200);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM auth_sessions').get().n, 1);
});
