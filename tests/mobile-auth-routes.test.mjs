import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { mobileExchangeLocation, safeMobileNext } from '../sales-inbox/modules/auth/one-time.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const origin = 'https://mobile.example';
const root = '/sales/m-api/auth/';
const redirect = origin + root + 'feishu/callback';
const app = { appId: 'cli_testmobile', appSecret: 'fixture-secret-only', mobileRedirect: redirect };
const company = { tenantKey: 'tenant' };
const identity = { appId: app.appId, tenantKey: 'tenant', userId: 'seller', openId: 'ou_seller', name: '销售甲' };
const wecom = { corpId: 'corp1', userId: 'member1' };
const sha = (s, encoding) => createHash('sha256').update(s).digest(encoding);
const authRequest = token => new Request(origin, { headers: { authorization: 'Bearer ' + token } });

function fixture(t, settings = app) {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-auth-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let time = Date.UTC(2026, 11, 8);
  const now = () => time;
  const office = { employeeRoles: {} };
  const accounts = createSalesAccounts({ storage, now, office });
  const { id } = accounts.directory.login(identity);
  const profile = { open_id: identity.openId, user_id: identity.userId, tenant_key: identity.tenantKey, name: identity.name };
  const calls = [];
  let userInfoDelay = 0;
  const routes = createMobileAuthRoutes({ storage, accounts, now, settings, companyIdentity: () => company,
    async fetchImpl(url, options) {
      calls.push({ url, options, inTransaction: storage.read(db => db.isTransaction) });
      if (url.endsWith('/oauth/token')) return Response.json({ code: 0, access_token: 'fake-user-token' });
      if (url.endsWith('/user_info')) {
        time += userInfoDelay;
        return Response.json({ code: 0, data: profile });
      }
      throw new Error('未定义的测试端点');
    } });
  const handlers = new Map(routes.handlers);
  async function http(path, { headers, body, method = body ? 'POST' : 'GET' } = {}) {
    const url = new URL(root + path, origin);
    const res = await handlers.get(routeFor(url.pathname).path)(new Request(url, { method, headers, body: body && JSON.stringify(body) }));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res;
  }
  async function start(params) {
    const res = await http('feishu/start?' + new URLSearchParams(params));
    assert.equal(res.status, 302);
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /; Path=\/sales\/m-api\/auth\/feishu; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/);
    const url = new URL(res.headers.get('location'));
    return { state: url.searchParams.get('state'), cookie: cookie.split(';')[0], url };
  }
  function finish({ state, cookie }) {
    return http('feishu/callback?' + new URLSearchParams({ state, code: 'good-code' }), { headers: cookie ? { cookie } : {} });
  }
  const issue = (next = '/sales/m/') => routes.issueExchangeCode({ personId: id, sessionKind: 'sales_wecom', ...wecom, next });
  const ticket = (next = '/sales/m/') => routes.issueBindTicket({ ...wecom, next });
  const exchange = code => http('exchange', { body: { code } });
  const write = (sql, ...args) => storage.transaction(() => storage.read(db => db.prepare(sql).run(...args)));
  return { folder, routes, storage, accounts, office, id, calls, profile, http, start, finish, issue, exchange, ticket, write,
    delayUserInfo: ms => { userInfoDelay = ms; }, bind: () => accounts.directory.bind(id, wecom), advance: ms => { time += ms; } };
}

async function jsonError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal((await response.json()).code, code);
}
async function htmlError(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
  const page = await response.text();
  assert.match(page, /返回工作台/);
  assert.doesNotMatch(page, /销售甲|ou_seller|fake-user-token|member1|SQLite|stack/);
}
function redirectCode(response, expectedNext) {
  assert.equal(response.status, 303);
  const url = new URL(response.headers.get('location'), origin);
  const code = url.searchParams.get('code');
  assert.match(code, /^[\w-]{43}$/);
  assert.equal(url.href, new URL(mobileExchangeLocation(expectedNext, code), origin).href);
  return code;
}

test('生产 core 挂载四个精确路由，并向企微回调和后续 API 提供同一工作台的服务', async t => {
  const f = fixture(t);
  const core = createWorkbenchCore({ dataDir: f.folder, config: { workerHome: f.folder, platform: 'linux', syncDaemon: false,
    env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) } }, fetch: () => { throw new Error('装配测试禁止联网'); } });
  try {
    for (const path of ['exchange', 'logout', 'feishu/start', 'feishu/callback']) assert.ok(core.routes.has(root + path));
    f.bind();
    const code = core.mobileLogin.issueExchangeCode({ personId: f.id, sessionKind: 'sales_wecom', ...wecom });
    const res = await core.routes.get(root + 'exchange')(new Request(origin + root + 'exchange', { method: 'POST', body: JSON.stringify({ code }) }));
    assert.equal(res.status, 200);
    assert.equal(core.mobileAuth(authRequest((await res.json()).token)).person.id, f.id);
    const start = root + 'feishu/start';
    await htmlError(await core.routes.get(start)(new Request(origin + start + '?purpose=boss')), 503);
  } finally { await core.stop(); }
});

test('交换码只存哈希，竞相兑换只有一次成功，登出后只中断本 token 的流', async t => {
  const f = fixture(t);
  f.bind();
  const code = f.issue();
  const row = f.storage.read(db => db.prepare('SELECT * FROM mobile_one_time').get());
  assert.equal(row.digest, sha(code, 'hex'));
  assert.equal(JSON.stringify(row).includes(code), false);
  const results = await Promise.all([f.exchange(code), f.exchange(code)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  await jsonError(results.find(r => r.status === 401), 401, 'EXCHANGE_CODE_INVALID');
  const session = await results.find(r => r.status === 200).json();
  assert.deepEqual(Object.keys(session).sort(), ['expiresAt', 'person', 'sessionKind', 'token']);
  assert.deepEqual(session.person, { id: f.id, name: identity.name });
  assert.equal(session.sessionKind, 'sales_wecom');
  assert.ok(Number.isSafeInteger(session.expiresAt));
  const register = token => {
    const current = f.routes.mobileAuth(authRequest(token));
    const stream = activeStreamsFor(f.storage, () => Date.UTC(2026, 11, 8)).register({ personId: f.id, ...current.session });
    t.after(stream.release);
    return stream.signal;
  };
  const first = register(session.token);
  const second = register((await (await f.exchange(f.issue())).json()).token);
  const out = await f.http('logout', { method: 'POST', headers: authRequest(session.token).headers });
  assert.equal(out.status, 204);
  assert.equal(await out.text(), '');
  assert.equal(first.reason, 'MOBILE_LOGOUT');
  assert.equal(second.aborted, false);
  assert.throws(() => f.routes.mobileAuth(authRequest(session.token)), { status: 401, code: 'MOBILE_SESSION_INVALID' });
});

test('撤掉销售插件岗位后，历史绑定不能发码、换码、续验或重新绑定', async t => {
  const f = fixture(t);
  f.bind();
  const code = f.issue();
  const { token } = await (await f.exchange(f.issue())).json();
  const ticket = f.routes.issueBindTicket({ ...wecom, userId: 'second' });
  f.write('INSERT OR REPLACE INTO people_access VALUES (?,?,?)', f.id, '["hr_admin"]', '[]');
  const error = { status: 403, code: 'MOBILE_SALES_REVOKED' };
  assert.throws(f.issue, error);
  await jsonError(await f.exchange(code), error.status, error.code);
  assert.throws(() => f.routes.mobileAuth(authRequest(token)), error);
  await htmlError(await f.finish(await f.start({ purpose: 'bind', ticket })), 403);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM employee_wecom_accounts WHERE user_id=?').get('second').n), 0);
});

test('过期、错误类型或不存在的交换码均返回 401', async t => {
  const f = fixture(t);
  f.bind();
  const code = f.issue();
  f.advance(60_000);
  for (const invalid of [code, null, {}, 'bad', f.ticket()]) await jsonError(await f.exchange(invalid), 401, 'EXCHANGE_CODE_INVALID');
});

for (const [label, sql, reason] of [
  ['员工停用', "UPDATE people SET status='disabled' WHERE id=?", 'MOBILE_PERSON_INACTIVE'],
  ['销售代次变化', 'UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?', 'MOBILE_SALES_REVOKED'],
  ['凭据代次变化', "INSERT INTO people_events(person_id,type,at,detail) VALUES (?,'role','now','{\"credentialsRevoked\":true}')", 'MOBILE_CREDENTIAL_REVOKED'],
]) {
  test('换码再次核验' + label, async t => {
    const f = fixture(t);
    f.bind();
    const code = f.issue();
    f.write(sql, f.id);
    await jsonError(await f.exchange(code), 403, reason);
    await jsonError(await f.exchange(code), 401, 'EXCHANGE_CODE_INVALID');
  });
}

test('同一企微号解绑重绑后，原交换码无法获得新绑定的权限', async t => {
  const f = fixture(t);
  f.bind();
  const code = f.issue();
  f.accounts.directory.removeDirectoryAccount(f.id, wecom.corpId, wecom.userId, 'event');
  f.bind();
  await jsonError(await f.exchange(code), 403, 'MOBILE_BINDING_REVOKED');
});

test('原岗位恢复也不能重新使用撤权之前的待换码', async t => {
  const f = fixture(t);
  f.bind();
  const code = f.issue();
  f.accounts.directory.manage(f.id, f.id, 'role', 'manager');
  f.accounts.directory.manage(f.id, f.id, 'role', 'sales');
  await jsonError(await f.exchange(code), 403, 'MOBILE_ACCESS_REVOKED');
});

test('next 只跳站内手机路径，保留查询和片段并替换旧 code', () => {
  for (const path of ['//evil.com', '/\\evil', 'https://evil.test', '%2F%2Fevil', '/sales/team', '/sales/m',
    '/sales/m/../team', '/sales/m/%252e%252e/team', '/sales/m/%252F%252Fevil', '/sales/m/%5cevil', '/sales/m/\nfoo']) {
    assert.equal(safeMobileNext(path), '/sales/m/', path);
    assert.equal(mobileExchangeLocation(path, 'ok'), '/sales/m/?code=ok');
  }
  assert.equal(mobileExchangeLocation('/sales/m/customer?q=1&code=old#details', 'ok'), '/sales/m/customer?q=1&code=ok#details');
});

test('飞书校验 state 与流程 Cookie，PKCE 成功回跳后可换看板会话', async t => {
  const f = fixture(t);
  f.accounts.directory.manage(f.id, f.id, 'role', 'manager');
  f.office.employeeRoles[f.id] = { boss: 'boss' };
  const next = '/sales/m/board?view=team#today';
  const flow = await f.start({ purpose: 'boss', next });
  const other = await f.start({ purpose: 'boss' });
  for (const bad of [{ ...flow, state: 'wrong' }, { ...flow, cookie: other.cookie }, { ...flow, cookie: '' }]) {
    await htmlError(await f.finish(bad), 400);
  }
  assert.deepEqual(f.calls, []);
  const callbacks = await Promise.all([f.finish(flow), f.finish(flow)]);
  assert.deepEqual(callbacks.map(r => r.status).sort(), [303, 400]);
  assert.equal(flow.url.origin, 'https://accounts.feishu.cn');
  assert.equal(flow.url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(flow.url.searchParams.get('redirect_uri'), redirect);
  const [token, info] = f.calls;
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls.some(call => call.inTransaction), false);
  assert.equal(token.url, 'https://open.feishu.cn/open-apis/authen/v2/oauth/token');
  const { code_verifier, ...payload } = JSON.parse(token.options.body);
  assert.deepEqual(payload, { client_id: app.appId, client_secret: app.appSecret, grant_type: 'authorization_code',
    code: 'good-code', redirect_uri: redirect });
  assert.equal(sha(code_verifier, 'base64url'), flow.url.searchParams.get('code_challenge'));
  assert.equal(info.options.headers.authorization, 'Bearer fake-user-token');
  const success = callbacks.find(r => r.status === 303);
  assert.match(success.headers.get('set-cookie'), /Max-Age=0/);
  const signed = await (await f.exchange(redirectCode(success, next))).json();
  assert.equal(signed.sessionKind, 'boss_feishu');
  assert.equal(f.routes.mobileAuth(authRequest(signed.token), { sessionKind: 'boss_feishu' }).actor.realActorId, f.id);
  assert.equal(f.storage.doc('sales-accounts').get(f.id).sessions, undefined);
});

test('飞书租户不符、无看板权限及未登记员工均返回通用拒绝页', async t => {
  const f = fixture(t);
  f.profile.tenant_key = 'another';
  await htmlError(await f.finish(await f.start({ purpose: 'boss' })), 403);
  f.profile.tenant_key = company.tenantKey;
  await htmlError(await f.finish(await f.start({ purpose: 'boss' })), 403);
  f.profile.open_id = 'ou_unknown';
  f.profile.user_id = 'unknown';
  await htmlError(await f.finish(await f.start({ purpose: 'bind', ticket: f.ticket() })), 403);
  assert.equal(f.accounts.members().length, 1);
});

test('绑定以票内身份和 next 为准，签发的会话关联确切绑定行，另一个流程无法再次消费', async t => {
  const f = fixture(t);
  const next = '/sales/m/inbox?tab=open';
  const ticket = f.ticket(next);
  const row = f.storage.read(db => db.prepare('SELECT digest FROM mobile_one_time').get());
  assert.equal(row.digest, sha(ticket, 'hex'));
  const params = { purpose: 'bind', ticket, next: '/sales/m/ignored' };
  const flow = await f.start(params);
  const other = await f.start(params);
  const code = redirectCode(await f.finish(flow), next);
  const response = await f.exchange(code);
  assert.equal(response.status, 200);
  const signed = await response.json();
  const binding = f.storage.read(db => db.prepare('SELECT * FROM employee_wecom_accounts WHERE employee_id=?').get(f.id));
  assert.equal(binding.status, 'active');
  assert.equal(binding.binding_status, 'verified');
  const { session } = f.routes.mobileAuth(authRequest(signed.token), { sessionKind: 'sales_wecom' });
  assert.equal(session.bindingId, binding.id);
  assert.equal(session.corpId, wecom.corpId);
  assert.equal(session.userId, wecom.userId);
  await htmlError(await f.finish(other), 401);
  await htmlError(await f.http('feishu/start?' + new URLSearchParams(params)), 401);
});

test('绑定票在 start 和 callback 都检查 60 秒期限', async t => {
  const f = fixture(t);
  const params = { purpose: 'bind', ticket: f.ticket() };
  const flow = await f.start(params);
  f.advance(60_000);
  await htmlError(await f.finish(flow), 401);
  await htmlError(await f.http('feishu/start?' + new URLSearchParams(params)), 401);
  await htmlError(await f.http('feishu/start?purpose=bind'), 401);
  assert.equal(f.calls.length, 0);
});

test('飞书返回身份时票已到期，写事务拒绝创建绑定和交换码', async t => {
  const f = fixture(t);
  const flow = await f.start({ purpose: 'bind', ticket: f.ticket() });
  f.delayUserInfo(60_000);
  await htmlError(await f.finish(flow), 401);
  assert.equal(f.accounts.directory.get(f.id).wecomAccounts.length, 0);
  assert.equal(f.storage.read(db => db.prepare("SELECT count(*) AS n FROM mobile_one_time WHERE kind='exchange'").get().n), 0);
});

test('企微号已属于另一名员工时 409，回滚保留 ticket，冲突解除后原票可绑定', async t => {
  const f = fixture(t);
  const other = f.accounts.directory.login({ ...identity, openId: 'ou_other', userId: 'other' });
  f.accounts.directory.bind(other.id, wecom);
  const params = { purpose: 'bind', ticket: f.ticket() };
  await htmlError(await f.finish(await f.start(params)), 409);
  assert.equal(f.accounts.directory.get(f.id).wecomAccounts.length, 0);
  f.accounts.directory.removeDirectoryAccount(other.id, wecom.corpId, wecom.userId, 'event');
  redirectCode(await f.finish(await f.start(params)), '/sales/m/');
});

test('中间件拒绝空头、错误格式、纯 Cookie 及错误的会话种类', async t => {
  const f = fixture(t);
  f.bind();
  const { token } = await (await f.exchange(f.issue())).json();
  for (const headers of [{}, { cookie: 'sales_workbench=' + token }, { authorization: token }, { authorization: 'Basic ' + token },
    { authorization: 'Bearer dsh_m_bad' }]) {
    assert.throws(() => f.routes.mobileAuth(new Request(origin, { headers })), { status: 401, code: 'MOBILE_SESSION_INVALID' });
  }
  assert.throws(() => f.routes.mobileAuth(authRequest(token), { sessionKind: 'boss_feishu' }),
    { status: 403, code: 'MOBILE_SESSION_KIND_FORBIDDEN' });
  assert.equal(f.routes.mobileAuth(authRequest(token), { sessionKind: 'sales_wecom' }).person.id, f.id);
});

test('无效移动回调不能启动，过期流程释放 64 个名额', async t => {
  for (const mobileRedirect of [undefined, redirect.replace('https:', 'http:'), redirect + '?extra=1', redirect + '/wrong']) {
    const f = fixture(t, { ...app, mobileRedirect });
    await htmlError(await f.http('feishu/start?purpose=boss'), 503);
  }
  const f = fixture(t);
  const first = await f.start({ purpose: 'boss' });
  for (let i = 1; i < 64; i++) await f.start({ purpose: 'boss' });
  await htmlError(await f.http('feishu/start?purpose=boss'), 429);
  f.advance(300_000);
  await htmlError(await f.finish(first), 400);
  await f.start({ purpose: 'boss' });
});

test('飞书 workbench 按已核验销售、看板、无授权分流，安全回跳且失败可退出', async t => {
  const f = fixture(t);
  const next = '/sales/m/c/C01?tab=crm#summary';
  const visit = destination => f.start({ purpose: 'workbench', next: destination }).then(f.finish);
  const denied = await visit(next);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('location'), null);
  assert.match(await denied.text(), /href="\/sales\/m\/login\?logged_out=1"/);
  f.accounts.directory.manage(f.id, f.id, 'role', 'manager');
  f.accounts.directory.bind(f.id, wecom, { bindingStatus: 'pending-verify' });
  assert.equal((await visit(next)).status, 403);
  f.office.employeeRoles[f.id] = { boss: 'boss' };
  const redeem = async (destination, expected) => (await f.exchange(redirectCode(await visit(destination), expected))).json();
  assert.equal((await redeem(next, '/sales/m/?notice=boss-only')).sessionKind, 'boss_feishu');
  f.accounts.directory.setBindingStatus(f.id, f.id, 'verified');
  const sales = await redeem(next, next);
  assert.equal(sales.sessionKind, 'sales_wecom');
  assert.equal(f.routes.mobileAuth(authRequest(sales.token)).session.userId, wecom.userId);
  assert.equal((await redeem('https://other.example/', '/sales/m/')).sessionKind, 'sales_wecom');
});
