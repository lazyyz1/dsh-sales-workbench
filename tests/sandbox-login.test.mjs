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
    config: { env, prepareHost: false, syncDaemon: false, workerHome: folder, archiveHome: folder,
      ...(withFeishu ? { createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; } } : {}) } });
  return { accounts: () => accounts, team: (endpoint, cookie, body) =>
    instance.routes.get('/sales/team-api')(request('/sales/team-api/' + endpoint, cookie, body)) };
}

test('identity login exists only on a local sandbox instance and issues a working session', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-sandbox-login-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(company));

  // 正式实例：先用飞书身份正常登录一次，建立人员；这里没有「选择身份登录」
  const live = core(folder, {}, true);
  const login = live.accounts().loginCompanyFeishu({ appId, tenantKey: company.tenantKey, openId: 'seller-open-id', name: '销售甲' }, company, false);
  assert.equal(login.status, 200);
  const liveCookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await live.team('sandbox-login')).status, 401);
  assert.equal((await live.team('sandbox-login', null, { personId: 'anything' })).status, 401);

  // 只开测试实例、不是本机测试实例：仍然没有
  const remote = core(folder, { DSH_SALES_SANDBOX: '1' }, false);
  assert.equal((await remote.team('sandbox-login')).status, 401);

  // 本机测试实例：能列出有飞书身份的人员并以其身份登录
  const sandbox = core(folder, { DSH_SALES_SANDBOX: '1', DSH_SALES_SANDBOX_LOCAL: '1' }, false);
  const listed = await sandbox.team('sandbox-login');
  assert.equal(listed.status, 200);
  const { people } = await listed.json();
  assert.equal(people.length, 1);
  assert.equal(people[0].name, '销售甲');
  assert.equal((await sandbox.team('sandbox-login', null, { personId: 'P-missing' })).status, 404);
  const entered = await sandbox.team('sandbox-login', null, { personId: people[0].id });
  assert.equal(entered.status, 200);
  const cookie = entered.headers.get('set-cookie').split(';')[0];
  assert.match(entered.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await sandbox.team('onboarding', cookie)).status, 200);
  // 正式实例签发的会话不会因为测试实例而放宽
  assert.equal((await sandbox.team('onboarding', liveCookie)).status, 401);
});
