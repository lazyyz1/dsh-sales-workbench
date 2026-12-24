import assert from 'node:assert/strict';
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

test('3B 原入口关闭浏览器后释放个人实例的事件流，不遗留上游订阅', async t => {
  const disconnected = Promise.withResolvers();
  const instance = http.createServer((_req, res) => {
    res.once('close', disconnected.resolve);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': connected\n\n');
  });
  const port = await listen(instance);
  const gateway = createOfficeGateway({
    coreUrl: 'http://127.0.0.1:3093', coreProxyToken: 'fixture',
    fetchImpl: async () => Response.json({ personId:'P-fixture', pluginRoles:{ sales:'sales' } }),
    pool: { ensure: async () => ({ port, authCookie:'fixture=local' }) },
  });
  const edge = await listen(gateway);
  t.after(() => {
    for (const server of [gateway, instance]) { server.closeAllConnections(); server.close(); }
  });
  const response = await fetch('http://127.0.0.1:' + edge + '/plugins/events', {
    headers: { cookie: 'sales_workbench=fixture' }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  await response.body.cancel();
  const timeout = setTimeout(() => disconnected.reject(Error('事件流仍在运行')), 2000);
  try { await disconnected.promise; } finally { clearTimeout(timeout); }
});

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
  assert.equal(sanitizeNextPath('/?panel=sales-archive'), '/?sales-entry=workbench');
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
    if (req.url === '/sales/team-api/logout' && req.method === 'POST') {
      sessions.delete('tok-alice');
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sales_workbench=; Path=/; Max-Age=0' });
      res.end('{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const makeMockHarness = label => http.createServer((req, res) => {
    if (req.url.startsWith('/sales/team-api/recording-media?')) {
      assert.equal(req.headers.range, 'bytes=0-2');
      res.writeHead(206, { 'content-range': 'bytes 0-2/9', 'content-type': 'audio/mp4' });
      return res.end('abc');
    }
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
    // 匿名根路径只保留登录页面跳转。
    const unauthHtml = await fetch(`http://127.0.0.1:${gwPort}/`, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    assert.equal(unauthHtml.status, 302);
    assert.equal(unauthHtml.headers.get('location'), '/office-login');

    // 2. Unauthenticated API call gets 401 JSON
    const unauthApi = await fetch(`http://127.0.0.1:${gwPort}/api/sessions`);
    assert.equal(unauthApi.status, 401);

    // 3. Login page renders cleanly and only the old scan endpoints are retired.
    const loginPage = await fetch(`http://127.0.0.1:${gwPort}/office-login`);
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.headers.get('content-type'), /text\/html/);

    const open = (path, { cookie, destination = 'document' } = {}) => fetch(`http://127.0.0.1:${gwPort}` + path, {
      redirect: 'manual', headers: { accept: 'text/html', 'sec-fetch-dest': destination, ...(cookie && { cookie: 'sales_workbench=' + cookie }) },
    });
    const old = '/sales/team?setup=1&customer=c&quality=q&collectorPair=p&collector=1&connect=1&device=d&firstResponse=followup&followupRound=r';
    const canonical = '/?sales-entry=setup&customer=c&quality=q';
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
    assert.equal((await open('/sales/team', { cookie: 'tok-pending', destination: 'iframe' })).status, 200);
    assert.equal((await open(old, { cookie: 'tok-pending' })).headers.get('location'), canonical);
    assert.equal((await open(canonical, { cookie: 'tok-pending' })).status, 200);
    const bind = '/?sales-entry=workbench&bind=1';
    assert.equal((await open('/sales/team?bind=1', { cookie: 'tok-alice' })).headers.get('location'),
      '/office-login?step=wecom&next=' + encodeURIComponent(bind));

    for (const endpoint of ['feishu-start', 'feishu-poll']) {
      const retired = await fetch(`http://127.0.0.1:${gwPort}/sales/team-api/${endpoint}`, { method: 'POST' });
      assert.equal(retired.status, 410);
      assert.deepEqual(await retired.json(), { code: 'LOGIN_RETIRED', error: '请从公司工作台登录', loginHref: '/office-login' });
    }
    const oldBoss = await fetch(`http://127.0.0.1:${gwPort}/api/boss-board/v1/board`);
    assert.equal(oldBoss.status, 401);
    assert.equal((await oldBoss.json()).loginHref, '/office-login?next=%2Fboss-board');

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
      { personId: 'P-pending', isAdmin: false },
      { personId: 'P-pending', isAdmin: false },
      { personId: 'P-alice', isAdmin: false },
      { personId: 'P-boss', isAdmin: true },
    ]);
    const media = await fetch(`http://127.0.0.1:${gwPort}/sales/team-api/recording-media?recording=sample`, {
      headers: { cookie: 'sales_workbench=tok-alice', range: 'bytes=0-2' },
    });
    assert.equal(media.status, 206);
    assert.equal(media.headers.get('content-range'), 'bytes 0-2/9');
    assert.equal(await media.text(), 'abc');
    const logout = await fetch(`http://127.0.0.1:${gwPort}/sales/team-api/logout`, {
      method: 'POST', headers: { cookie: 'sales_workbench=tok-alice' },
    });
    assert.equal(logout.status, 200);
    assert.ok(logout.headers.getSetCookie().some(value => value.startsWith('sales_workbench=;')));
    assert.equal((await open('/sales/team-api/customers', { cookie: 'tok-alice', destination: 'empty' })).status, 401);
  } finally {
    await Promise.all([close(gateway), close(coreServer), close(aliceHarness), close(bossHarness)]);
  }
});

test('employee child keeps core proxy credentials and excludes gateway-only credentials', async () => {
  const env = { DEEPSEEK_API_KEY: 'model', DSH_SALES_ASR_API_KEY: 'voice', OTHER_API_KEY: 'other', DSH_SALES_CORE_PROXY_TOKEN: 'proxy',
    DSH_OFFICE_COOKIE_SECRET: 'office', HR_LOGIN_FEISHU_APP_SECRET: 'feishu', HR_AI_WORKSPACE: '/var/lib/dsh-sales/hr-ai',
    WORK_PULSE_PROXY_TOKEN: 'pulse' };
  let childEnv;
  let restrictedWorkspace;
  const pool = createHarnessPool({
    coreUrl: 'http://localhost', env, logger: { log() {} },
    prepareProfileImpl(options) {
      restrictedWorkspace = options.restrictedWorkspace;
      return { dshHome: 'employee', workspace: 'employee' };
    },
    spawnImpl(_node, _args, options) {
      childEnv = options.env;
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0));
      return child;
    },
  });
  try {
    await assert.rejects(pool.ensure({ personId: 'P-sales', isAdmin: false, plugins: ['sales'] }), /exited before ready/);
    assert.equal(childEnv.WORK_PULSE_PROXY_TOKEN, undefined);
    assert.equal(childEnv.DSH_OFFICE_COOKIE_SECRET, undefined);
    assert.equal(childEnv.DSH_SALES_CORE_PROXY_TOKEN, 'proxy');
    assert.equal(childEnv.HR_LOGIN_FEISHU_APP_SECRET, undefined);
    assert.equal(childEnv.HR_AI_WORKSPACE, undefined);
    assert.equal(restrictedWorkspace, env.HR_AI_WORKSPACE);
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
  const post = (path, cookie = '', origin = 'https://office.example.org') => fetch(base + path, { method: 'POST', headers: { cookie, origin } });
  const employee = 'sales_workbench=employee', sales = 'sales_workbench=sales', admin = 'sales_workbench=admin';
  assert.equal((await (await get('/office-api/plugins')).json()).plugins.some(p => p.id === 'hr'), true);
  assert.equal((await get('/office-api/me')).status, 401);
  const poll = await post('/office-api/login/poll');
  assert.match(poll.headers.getSetCookie()[0], /^sales_workbench=/);
  for (const path of ['/sales/wecom-return?state=fixture', '/office-api/wecom/finish?ticket=fixture']) {
    assert.equal((await get(path)).status, 200);
    assert.equal(received.at(-1)[1], path);
  }
  const documents = await fetch(base + '/hr-archive/api/hr-documents/authorize/callback?state=fixture', {
    headers: { 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(documents.status, 200);
  assert.match(await documents.text(), /location\.replace\(location\.href\)/);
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
  assert.equal((await get(auth + '/login')).headers.get('location'), '/office-login?next=%2F%3Fpanel%3Dhr-workbench');
  for (const action of ['start', 'poll', 'activity']) assert.equal((await post(auth + '/' + action, employee)).status, 410);
  assert.equal((await post(auth + '/logout', employee, 'https://other.example')).status, 403);
  const oldHrLogout = await post(auth + '/logout', employee);
  assert.equal(oldHrLogout.status, 204);
  assert.ok(oldHrLogout.headers.getSetCookie().some(value => value.startsWith('sales_workbench=;')));
  assert.equal((await get('/sales/team', employee)).status, 403);
  assert.equal((await get('/boss-board', employee)).status, 403);
  assert.equal((await get('/?panel=boss-board', sales)).status, 403);
  assert.equal((await get('/?panel=hr-workbench', sales + '; office_workspace=hr')).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await get('/', sales + '; office_workspace=hr')).status, 200);
  assert.deepEqual(calls.at(-1).plugins, ['sales']);
  assert.equal((await get('/', employee)).status, 200);
  assert.deepEqual(calls.at(-1).plugins, ['hr']);
  assert.equal((await get('/', admin)).headers.get('location'), '/office-admin');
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
  assert.deepEqual(allowedPlugins(roles).map(p => p.id), ['hr', 'work-pulse', 'company']);
  assert.ok(isOfficeAdmin(roles));
  assert.deepEqual(allowedPlugins(pluginRolesFor(person, ['platform_admin'])).map(p => p.entry), ['/office-admin']);
  assert.equal(pluginRolesFor(person, ['admin']).company, 'sales_admin');
  assert.equal(pluginRolesFor(person, ['hr_admin']).company, undefined);
  assert.deepEqual(pluginRolesFor({ ...person, status: 'disabled' }, ['admin']), {});
  assert.ok(officePlugins.every(p => p.entry !== undefined && Array.isArray(p.offboard) && Array.isArray(p.roles)));
  assert.ok(!allowedPlugins({ finance: 'admin' }).length);
});

test('核心短暂卡顿时沿用最近一次有效会话，明确失效、超出宽限或退出后仍要求重新登录', async t => {
  let mode = 'ok';
  let clockMs = 1_000_000;
  const upstream = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/internal/office-session') {
      if (mode === 'busy') { res.statusCode = 503; return res.end('{}'); }
      if (mode === 'gone') { res.statusCode = 401; return res.end('{}'); }
      return res.end(JSON.stringify({ personId: 'P-sales', pluginRoles: { sales: 'sales' } }));
    }
    if (req.url === '/office-api/logout') res.setHeader('set-cookie', 'sales_workbench=; Path=/; Max-Age=0');
    res.end('{}');
  });
  const port = await listen(upstream);
  const fetchImpl = async (url, init) => {
    if (mode === 'hang' && String(url).endsWith('/internal/office-session')) {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    return fetch(url, init);
  };
  const gateway = createOfficeGateway({ coreUrl: `http://127.0.0.1:${port}`, coreProxyToken: 'proxy-secret',
    publicHost: 'office.example.org', fetchImpl, now: () => clockMs, sessionGraceMs: 60_000,
    logger: { warn() {}, log() {}, error() {} },
    pool: { ensure: async () => ({ port, authCookie: 'dsh-auth-mock=internal' }) } });
  const base = 'http://127.0.0.1:' + await listen(gateway);
  t.after(() => Promise.all([close(upstream), close(gateway)]));
  const status = async (cookie = 'sales_workbench=sales') =>
    (await fetch(base + '/sales/team-api/customers?view=bootstrap', { headers: { cookie, 'sec-fetch-dest': 'empty' } })).status;

  assert.equal(await status(), 200);
  for (const failure of ['hang', 'busy']) {
    mode = failure;
    assert.equal(await status(), 200, failure + ' 时不应把已登录员工踢出');
  }
  assert.equal(await status('sales_workbench=stranger'), 401, '没有成功记录的会话不能借宽限放行');
  clockMs += 61_000;
  mode = 'hang';
  assert.equal(await status(), 401, '超出宽限时间后不再沿用');

  mode = 'ok';
  assert.equal(await status(), 200);
  mode = 'gone';
  assert.equal(await status(), 401);
  mode = 'hang';
  assert.equal(await status(), 401, '核心明确判定失效后不能被宽限复活');

  mode = 'ok';
  assert.equal(await status(), 200);
  const logout = await fetch(base + '/office-api/logout', { method: 'POST',
    headers: { cookie: 'sales_workbench=sales', origin: 'https://office.example.org' } });
  assert.equal(logout.status, 200);
  mode = 'hang';
  assert.equal(await status(), 401, '退出后不能被宽限复活');
});
