import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';

const appId = 'fixture-app';
const company = { tenantKey: 'fixture-tenant' };

function request(path, cookie, body) {
  return new Request('http://127.0.0.1:3097' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function core(folder, env, withFeishu) {
  let accounts;
  const instance = createWorkbenchCore({ dataDir: folder, fetch: async () => assert.fail('不应访问网络'),
    config: { env: { DSH_SALES_CONFIG_KEY: '21'.repeat(32), ...env }, prepareHost: false, syncDaemon: false, workerHome: folder, archiveHome: folder,
      ...(withFeishu ? { createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; } } : {}) } });
  return { accounts: () => accounts, team: (endpoint, cookie, body) =>
    instance.routes.get('/sales/team-api')(request('/sales/team-api/' + endpoint, cookie, body)) };
}

test('sandbox-login never issues a session on live, remote sandbox or local sandbox instances', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-sandbox-login-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(company));

  // 正式实例：先用飞书身份正常登录一次，建立人员；这里没有「选择身份登录」
  const live = core(folder, {}, true);
  const login = live.accounts().loginCompanyFeishu({ appId, tenantKey: company.tenantKey, openId: 'seller-open-id', name: '销售甲' }, company, false);
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const liveCookie = login.headers.get('set-cookie').split(';')[0];
  const { person } = await login.json();
  assert.ok(person.id);
  assert.equal((await live.team('onboarding', liveCookie)).status, 200);
  const remote = core(folder, { DSH_SALES_SANDBOX: '1' }, false);
  const sandbox = core(folder, { DSH_SALES_SANDBOX: '1', DSH_SALES_SANDBOX_LOCAL: '1' }, false);
  for (const [mode, app] of Object.entries({ live, remote, sandbox })) {
    for (const body of [undefined, { personId: person.id }, { personId: 'P-missing' }]) {
      const response = await app.team('sandbox-login', null, body);
      const label = mode + (body ? ' POST' : ' GET');
      assert.ok([401, 404].includes(response.status), label + ' status ' + response.status);
      assert.equal(response.headers.has('set-cookie'), false, label);
      assert.equal(Object.hasOwn(await response.json(), 'people'), false, label);
    }
  }
  // 正式实例签发的会话不会因为测试实例而放宽
  const isolated = await sandbox.team('onboarding', liveCookie);
  assert.equal(isolated.status, 401);
  assert.equal(isolated.headers.has('set-cookie'), false);
});
