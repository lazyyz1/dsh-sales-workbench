import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { createMobileSessions, revokeMobilePerson } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRedlineService } from '../sales-inbox/modules/evidence-guard/redline.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const origin = 'https://office.example';
const exchange = '/sales/team-api/pc-mobile-session';
const customers = '/sales/m-api/customers';
const identity = { appId: 'app', tenantKey: 'tenant', openId: 'ou_seller', userId: 'seller', name: '销售甲' };
const hour = 3600_000;

function fixture(t, office = false) {
  const folder = mkdtempSync(join(tmpdir(), 'pc-mobile-session-'));
  let time = Date.UTC(2026, 11, 9);
  const now = () => time;
  let accounts;
  const core = createWorkbenchCore({ dataDir: folder, clock: { now }, fetch: () => assert.fail('unexpected fetch'),
    config: { company: { tenantKey: identity.tenantKey }, workerHome: folder, syncDaemon: false, office,
      env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) }, createFeishuLogin(context) {
        accounts = context.accounts;
        return { teamAppId: () => identity.appId };
      } } });
  const storage = initializeWorkbench(folder);
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const records = storage.doc('sales-accounts');
  const mobile = createMobileSessions({ storage, accounts, now });
  const login = () => accounts.loginCompanyFeishu(identity, identity).headers.get('set-cookie').split(';')[0];
  const cookie = login();
  const pc = accounts.teamSession(cookie, identity.appId, identity.tenantKey);
  const id = pc.person.id;
  const bind = (userId = 'wx', bindingStatus = 'verified') =>
    accounts.directory.bind(id, { corpId: 'corp', userId }, { bindingStatus });
  const phone = () => mobile.issue(id, { sessionKind: 'sales_wecom', corpId: 'corp', userId: 'wx' }).token;
  const dispatch = request => core.routes.get(routeFor(new URL(request.url).pathname).path)(request);
  const proxy = createWorkbenchProxy('http://127.0.0.1:3093', 'x'.repeat(32),
    (url, init) => dispatch(new Request(url, init)));
  function request(path = exchange, { headers, body = '{}', method = 'POST', viaProxy } = {}) {
    const req = new Request(origin + path, { method, headers: { cookie, origin, 'content-type': 'application/json', ...headers },
      ...(method === 'POST' && { body }) });
    return viaProxy ? proxy(routeFor(path), req) : dispatch(req);
  }
  async function issue(options) {
    const res = await request(exchange, options);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.json();
  }
  const list = token => request(customers, { method: 'GET', viaProxy: true,
    headers: { cookie: '', authorization: 'Bearer ' + token } });
  function stream(token) {
    const handle = activeStreamsFor(storage, now).register({ personId: id, ...mobile.verify(token).session });
    t.after(handle.release);
    return handle.signal;
  }
  return { id, pc, cookie, accounts, storage, records, mobile, now, login, bind, phone, request, issue, list, stream,
    advance: ms => { time += ms; } };
}

async function reject(response, status, code) {
  const res = await response;
  assert.equal(res.status, status);
  if (code) assert.equal((await res.json()).code, code);
}

test('the Harness team prefix exchanges a real PC cookie and the mobile proxy reads customers', async t => {
  const f = fixture(t);
  f.bind();
  f.accounts.directory.manage(f.id, f.id, 'role', 'admin');
  const adminCookie = f.login();
  const admin = f.accounts.teamSession(adminCookie, identity.appId, identity.tenantKey);
  f.accounts.setSalesView(admin, true);
  const data = await f.issue({ viaProxy: true, headers: { cookie: adminCookie } });
  assert.deepEqual(Object.keys(data).sort(), ['expiresAt', 'sessionKind', 'token']);
  assert.equal(data.sessionKind, 'sales_wecom');
  assert.match(data.token, /^dsh_m_[A-Za-z0-9_-]{43}$/);
  const { session, actor } = f.mobile.verify(data.token);
  assert.equal(actor.realActorId, f.id);
  assert.equal(session.origin, 'pc');
  assert.equal(session.pcSessionKey, admin.key);
  assert.equal(session.sessionKind, data.sessionKind);
  const res = await f.list(data.token);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).items, []);
});

test('未绑企微的管理员换取销售电脑令牌，允许查看客户、待办和处理自己的红线', async t => {
  const f = fixture(t);
  f.accounts.directory.manage(f.id, f.id, 'role', 'admin');
  const cookie = f.login();
  const pc = f.accounts.teamSession(cookie, identity.appId, identity.tenantKey);
  const { token, sessionKind, expiresAt } = await f.issue({ headers: { cookie } });
  const { session } = f.mobile.verify(token);
  assert.equal(sessionKind, 'sales_pc');
  assert.deepEqual([session.sessionKind, session.bindingId, session.corpId, session.userId, session.origin, session.pcSessionKey],
    [sessionKind, null, null, null, 'pc', pc.key]);
  assert.equal(expiresAt, f.now() + 2 * hour);
  const headers = { cookie: '', authorization: 'Bearer ' + token };
  assert.equal((await f.list(token)).status, 200);
  assert.equal((await f.request(customers + '?bucket=P1_DUE', { method: 'GET', headers })).status, 200);

  const db = f.storage.open();
  const evidenceStore = createEvidenceStore(db);
  const scope = { tenantKey: identity.tenantKey, corpId: 'corp', customerId: weComCustomerId('corp', 'customer'), ownerId: f.id };
  f.bind();
  f.storage.insertCustomer({ id: scope.customerId, tenantKey: scope.tenantKey, wecom: { corpId: scope.corpId },
    owner: { id: f.id }, crmV2: { stage: 'contacting' }, events: [] });
  const evidence = { ...scope, id: 'e1', direction: 'outgoing', source: 'wecom_archive', content: '包过' };
  evidenceStore.insertMessage(evidence);
  const [alert] = createRedlineService(db, { evidenceStore }).scanAndCreate({ ...scope, evidence });
  const path = '/sales/m-api/redline/alerts';
  const listed = await f.request(path, { method: 'GET', headers });
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).map(row => row.id), [alert.id]);
  const resolved = await f.request(path + '/' + alert.id + '/resolve', { headers,
    body: JSON.stringify({ expectedVersion: alert.version, expectedEvidenceVersion: alert.evidenceVersion, action: 'confirm' }) });
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).resolvedBy, f.id);
  f.accounts.logout(pc);
  await reject(f.list(token), 401, 'MOBILE_SESSION_INVALID');
});

test('无销售岗位但有看板权限时，已核验的企微绑定也只签发老板令牌', async t => {
  const office = { feishuRoles: { tenant: { seller: { boss: 'boss', sales: null } } } };
  const f = fixture(t, office);
  f.bind();
  const { sessionKind, token } = await f.issue();
  assert.equal(sessionKind, 'boss_feishu');
  await reject(f.list(token), 403, 'MOBILE_SALES_REVOKED');
});

test('exchange enforces PC authentication, browser origin, POST and an empty JSON object', async t => {
  const f = fixture(t);
  await reject(f.request(exchange, { headers: { cookie: '' } }), 401, 'LOGIN_REQUIRED');
  await reject(f.request(exchange, { headers: { origin: 'https://other.example' } }), 403);
  await reject(f.request(exchange, { headers: { 'sec-fetch-site': 'cross-site' } }), 403);
  await reject(f.request(exchange, { method: 'GET' }), 405);
  await reject(f.request(exchange, { headers: { 'content-type': 'text/plain' } }), 415);
  for (const body of ['', '[', '[]', 'null', '{"personId":"other"}']) await reject(f.request(exchange, { body }), 400);
  assert.equal((await f.issue()).sessionKind, 'sales_pc');
  f.bind('wx', 'pending-verify');
  assert.equal((await f.issue()).sessionKind, 'sales_pc');
  f.storage.transaction(() => f.storage.read(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)')
    .run(f.id, '["hr_admin"]', '[]')));
  await reject(f.request(), 403, 'MOBILE_SALES_REVOKED');
  f.bind('wx');
  await reject(f.request(), 403, 'MOBILE_SALES_REVOKED');
  assert.ok(f.records.get(f.id).mobileSessions.every(s => s.sessionKind === 'sales_pc'));
});

test('exchange prefers the verified primary, falls back to a unique verified account and rejects ambiguity', async t => {
  const f = fixture(t);
  f.bind('first');
  f.bind('second');
  assert.equal(f.mobile.verify((await f.issue()).token).session.userId, 'first');
  const setStatus = (user, status) => f.storage.transaction(() => f.storage.read(db => db.prepare(
    'UPDATE employee_wecom_accounts SET binding_status=? WHERE employee_id=? AND user_id=?').run(status, f.id, user)));
  f.bind('third');
  setStatus('first', 'mismatch');
  await reject(f.request(), 409, 'WECOM_BINDING_AMBIGUOUS');
  setStatus('second', 'pending-verify');
  assert.equal(f.mobile.verify((await f.issue()).token).session.userId, 'third');
});

test('PC logout aborts only streams linked to that login and only after commit', async t => {
  const f = fixture(t);
  f.bind();
  const { token } = await f.issue();
  const other = (await f.issue({ headers: { cookie: f.login() } })).token;
  const phone = f.phone();
  const [stream, otherStream, phoneStream] = [token, other, phone].map(f.stream);
  assert.throws(() => f.storage.transaction(() => {
    f.accounts.logout(f.pc);
    assert.equal(stream.aborted, false);
    throw Error('rollback');
  }), /rollback/);
  assert.equal((await f.list(token)).status, 200);
  assert.equal((await f.request('/sales/team-api/logout')).status, 200);
  assert.equal(stream.reason, 'MOBILE_LOGOUT');
  await reject(f.list(token), 401, 'MOBILE_SESSION_INVALID');
  for (const live of [other, phone]) assert.equal((await f.list(live)).status, 200);
  assert.equal(otherStream.aborted || phoneStream.aborted, false);
});

for (const cause of ['removed', 'expired', 'absolute limit', 'method changed', 'identity changed']) {
  test('parent team login ' + cause + ' invalidates the token and existing actor', async t => {
    const f = fixture(t);
    f.bind();
    const { token } = await f.issue();
    const { actor } = f.mobile.verify(token);
    if (cause === 'absolute limit') f.storage.doc('sales-session-limits').set(f.id, { [f.pc.key]: f.now() });
    else f.records.update(f.id, row => ({ ...row, sessions: cause === 'removed' ? [] : row.sessions.map(s => {
      if (cause === 'expired') return { ...s, until: f.now() };
      if (cause === 'method changed') return { ...s, method: 'other' };
      return { ...s, identity: { ...s.identity, userId: 'other' } };
    }) }));
    await reject(f.list(token), 401, 'MOBILE_SESSION_INVALID');
    assert.throws(actor.assertCurrent, { status: 401, code: 'MOBILE_SESSION_INVALID' });
  });
}

test('PC and phone eviction retain the newest two and eight sessions independently', async t => {
  const f = fixture(t);
  f.bind();
  const phones = Array.from({ length: 8 }, f.phone);
  const first = (await f.issue()).token;
  const evicted = f.stream(first);
  const second = (await f.issue({ headers: { cookie: f.login() } })).token;
  const third = (await f.issue({ headers: { cookie: f.login() } })).token;
  await reject(f.list(first), 401, 'MOBILE_SESSION_INVALID');
  assert.equal(evicted.reason, 'MOBILE_SESSION_EVICTED');
  for (const token of phones) assert.equal(f.mobile.verify(token).person.id, f.id);
  const ninth = f.phone();
  assert.throws(() => f.mobile.verify(phones[0]), { status: 401 });
  for (const token of [second, third, ninth, ...phones.slice(1)]) assert.equal(f.mobile.verify(token).person.id, f.id);
  assert.equal(f.records.get(f.id).mobileSessions.length, 10);
});

test('PC tokens expire at two hours while phone tokens keep their twelve-hour TTL', async t => {
  const f = fixture(t);
  f.bind();
  const phone = f.phone();
  const { token, expiresAt } = await f.issue();
  assert.equal(expiresAt, f.now() + 2 * hour);
  assert.equal(f.mobile.verify(phone).session.expiresAt, f.now() + 12 * hour);
  f.advance(2 * hour - 1);
  assert.equal((await f.list(token)).status, 200);
  f.advance(1);
  await reject(f.list(token), 401, 'MOBILE_SESSION_EXPIRED');
  assert.equal((await f.list(phone)).status, 200);
});

test('person revocation denies PC and phone tokens with the same 403', async t => {
  const f = fixture(t);
  f.bind();
  const tokens = [(await f.issue()).token, f.phone()];
  revokeMobilePerson(f.storage, f.id);
  for (const token of tokens) await reject(f.list(token), 403, 'MOBILE_ACCESS_REVOKED');
});

test('a PC login predating sales reauthorization cannot issue a new mobile grant', async t => {
  const f = fixture(t);
  f.bind();
  f.storage.transaction(() => f.storage.read(db => db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(f.id)));
  await reject(f.request(), 403, 'MOBILE_SALES_REVOKED');
  await f.issue({ headers: { cookie: f.login() } });
});

test('PC issuance is limited per person across logins and the window resets after one hour', async t => {
  const f = fixture(t);
  f.bind();
  let cookie;
  for (let i = 0; i < 30; i++) {
    cookie = f.login();
    await f.issue({ headers: { cookie } });
  }
  await f.issue({ headers: { cookie } });
  await reject(f.request(exchange, { headers: { cookie: f.login() } }), 429, 'RATE_LIMITED');
  f.advance(hour);
  await f.issue({ headers: { cookie: f.login() } });
});

test('同一电脑会话并发及多标签复用凭证，过期后才重新签发', async t => {
  const f = fixture(t);
  f.bind();
  const [first, second] = await Promise.all([f.issue(), f.issue()]);
  assert.deepEqual(second, first);
  const stream = f.stream(first.token);
  const freshRoutes = createMobileAuthRoutes({ storage: f.storage, accounts: f.accounts, now: f.now });
  assert.deepEqual(freshRoutes.issuePcSession(f.pc, f.cookie.split('=')[1]), first);
  f.advance(60_000);
  for (let i = 0; i < 35; i++) assert.deepEqual(await f.issue(), first);
  assert.equal(stream.aborted, false);
  assert.equal(f.records.get(f.id).mobileSessions.length, 1);
  assert.equal(f.storage.doc('pc-mobile-issuance').get(f.id).count, 1);
  assert.ok(!JSON.stringify(f.records.get(f.id)).includes(first.token));
  // 剩余不足 10 分钟时换新票，旧票还在有效期内，正在进行的流不被打断
  f.advance(2 * hour - 5 * 60_000 - 60_000);
  const renewed = await f.issue();
  assert.notEqual(renewed.token, first.token);
  assert.equal(stream.aborted, false);
  assert.deepEqual(await f.issue(), renewed);
});

test('切视角提交后仅作废同一父会话的凭证和流，新销售视角限制到本人', async t => {
  const f = fixture(t);
  f.bind();
  f.accounts.directory.manage(f.id, f.id, 'role', 'admin');
  const cookie = f.login();
  const admin = f.accounts.teamSession(cookie, identity.appId, identity.tenantKey);
  const options = { headers: { cookie } };
  const { token } = await f.issue(options);
  const other = (await f.issue({ headers: { cookie: f.login() } })).token;
  const phone = f.phone();
  const stream = f.stream(token);
  assert.throws(() => f.storage.transaction(() => {
    f.accounts.setSalesView(admin, true);
    assert.equal(stream.aborted, false);
    throw Error('rollback');
  }), /rollback/);
  assert.equal((await f.issue(options)).token, token);
  const switchMode = mode => f.request('/sales/team-api/view-mode', { headers: { cookie }, body: JSON.stringify({ mode }) });
  assert.equal((await switchMode('sales')).status, 200);
  assert.equal(stream.reason, 'MOBILE_SESSION_VIEW_CHANGED');
  await reject(f.list(token), 401, 'MOBILE_SESSION_INVALID');
  const sales = await f.issue(options);
  assert.notEqual(sales.token, token);
  assert.equal(f.mobile.verify(sales.token).actor.dataScope, 'SELF');
  assert.equal((await switchMode('sales')).status, 200);
  assert.deepEqual(await f.issue(options), sales);
  assert.equal((await switchMode('admin')).status, 200);
  await reject(f.list(sales.token), 401, 'MOBILE_SESSION_INVALID');
  assert.equal(f.mobile.verify((await f.issue(options)).token).actor.dataScope, 'ALL');
  for (const live of [other, phone]) assert.equal(f.mobile.verify(live).actor.dataScope, 'ALL');
});

test('未绑企微的质检主管可进入红线，企微身份仅在对应模块提示绑定', async t => {
  const f = fixture(t);
  f.storage.transaction(() => f.storage.read(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)')
    .run(f.id, '["sales_manager"]', '["east"]')));
  const { token, sessionKind } = await f.issue();
  assert.equal(sessionKind, 'sales_pc');
  const headers = { authorization: 'Bearer ' + token, cookie: '' };
  const get = path => f.request(path, { method: 'GET', headers });
  assert.equal((await get('/sales/m-api/redline/alerts')).status, 200);
  await reject(get(customers + '/by-external?corpId=wrong&externalId=x'), 404, 'CUSTOMER_NOT_FOUND');
  await reject(get('/sales/m-api/wecom/jssdk-sign'), 409, 'WECOM_BINDING_REQUIRED');
});
