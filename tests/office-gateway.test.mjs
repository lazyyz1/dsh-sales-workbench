import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  buildUserCordisPatch,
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
    assert.match(await loginPage.text(), /公司飞书扫码登录/);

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
