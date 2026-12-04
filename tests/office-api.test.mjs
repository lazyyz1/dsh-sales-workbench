import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createFeishuOAuth } from '../sales-inbox/core/feishu-oauth.mjs';
import { createSalesFeishuLogin } from '../sales-inbox/sales-feishu-login.mjs';
import { createWeComLogin } from '../sales-inbox/sales-wecom-login.mjs';
import { createOfficeApi } from '../sales-inbox/core/office-api.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { createHrRoles } from '../integrations/hr-workbench/roles.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';

const office = 'https://office.example';
const sales = 'https://sales.example';
const tenantKey = 'tenant-office';
const appId = 'cli_office12345';
const corpId = 'wwOffice';
const cookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];
const companyIdentity = () => ({ tenantKey });

function hrDatabase(folder) {
  const database = join(folder, 'hr.sqlite');
  const db = new DatabaseSync(database);
  try {
    db.exec(readFileSync(new URL('../dsh-hr-workbench/harness/hr-preflight/archive/local_schema_v6.sql', import.meta.url), 'utf8'));
    db.exec("CREATE TABLE audit(id INTEGER PRIMARY KEY, action TEXT, entity_id TEXT, title TEXT, actor_id TEXT, actor_name TEXT, at TEXT, details TEXT); CREATE TABLE workbench_settings(key TEXT PRIMARY KEY,value TEXT);");
    db.prepare('INSERT INTO access_accounts VALUES(?,?,?,?,1,1)').run('ou_legacy', 'hr-original', 'hr', 'reviewer');
    db.prepare('INSERT INTO access_accounts VALUES(?,?,?,?,1,1)').run('ou_unmapped', 'hr-old-account', '历史名字', 'staff');
  } finally { db.close(); }
  return database;
}

function fixture(t, oauth = true, workPulseAvailable) {
  const folder = mkdtempSync(join(tmpdir(), 'office-api-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let at = Date.now();
  const now = () => at;
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now, office: true });
  let user = 'seller';
  const mockFeishu = async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/device_authorization')) {
      assert.equal(new URLSearchParams(init.body).get('scope'), 'contact:user.base:readonly contact:user.employee_id:readonly');
      return Response.json({ device_code: 'device', verification_uri_complete: 'https://accounts.feishu.cn/device?code=sample' });
    }
    if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'mock-app', expire: 7200 });
    if (path.endsWith('/tenant/query')) return Response.json({ code: 0, data: { tenant: { tenant_key: tenantKey } } });
    if (path.endsWith('/children')) return Response.json({ code: 0, data: { has_more: false, items: [] } });
    if (path.endsWith('/find_by_department')) return Response.json({ code: 0, data: { has_more: false,
      items: [{ name: 'hr', user_id: 'hr', status: { is_resigned: false } }] } });
    if (path.endsWith('/token')) return Response.json({ code: 0, access_token: 'fixture' });
    assert.ok(path.endsWith('/user_info'));
    return Response.json({ code: 0, data: { name: user, tenant_key: tenantKey, user_id: user, open_id: 'ou_' + user } });
  };
  const settings = { appId, appSecret: 'mock-company-credential', redirectUrl: sales + '/sales/feishu-return' };
  const options = { accounts, companyIdentity, fetchImpl: mockFeishu, now };
  const feishuLogin = oauth ? createFeishuOAuth({ ...options, settings, gatewayConfig: () => ({ origin: new URL(sales) }) })
    : { ...createSalesFeishuLogin({ ...options, getApp: () => ({ id: appId, secret: settings.appSecret }), renderQr: () => '' }), teamAppId: () => appId };
  const wxConfig = () => ({ enabled: true, corpId, agentId: '1000003', secret: 'test-secret',
    redirectUrl: sales + '/sales/wecom-return' });
  const wecomLogin = createWeComLogin({ accounts, getConfig: wxConfig, now, fetchImpl: async url => {
    const path = url.pathname.split('/').at(-1);
    if (path === 'gettoken') return Response.json({ errcode: 0, access_token: 'test', expires_in: 7200 });
    if (path === 'getuserinfo') return Response.json({ errcode: 0, userid: url.searchParams.get('code') });
    assert.equal(path, 'get');
    return Response.json({ errcode: 0, userid: url.searchParams.get('userid'), name: '工作账号' });
  } });
  const person = id => accounts.directory.resolvePerson({ feishuUserId: id, feishuTenant: tenantKey });
  const database = hrDatabase(folder);
  const hrRoles = createHrRoles({ database, tenant: () => tenantKey, getApp: () => ({ id: appId, secret: settings.appSecret }),
    currentPerson: id => accounts.directory.get(id), fetchImpl: mockFeishu, now });
  const api = createOfficeApi({ accounts, feishuLogin, wecomLogin, wecomLoginConfig: wxConfig,
    companyIdentity, storage, hrRoles, now, workPulseAvailable, officeConfig: { feishuRoles: { [tenantKey]: {
      seller: { sales: 'sales', ...(workPulseAvailable !== undefined && { 'work-pulse': 'employee' }) },
      admin: { sales: 'admin', company: 'admin' }, salesChief: { sales: 'admin' },
    } } } });
  const request = (path, body, cookies) => api.handle(new Request(office + '/office-api/' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { origin: office, cookie: cookies || '', 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }));
  async function signIn(id, plugin) {
    user = id;
    const start = await request('login/start', { plugin });
    const { flow, qr, url } = await start.json();
    assert.match(qr, /^data:image\/png;base64,iVBOR/);
    const proof = cookie(start, 'office_login');
    assert.equal((await (await request('login/poll', { flow })).json()).state, 'expired');
    assert.equal((await (await request('login/poll', { flow }, proof)).json()).state, 'waiting');
    if (oauth) {
      assert.equal(new URL(url).searchParams.get('scope'), 'contact:user.base:readonly contact:user.employee_id:readonly');
      const cb = new URL(settings.redirectUrl);
      cb.search = new URLSearchParams({ state: new URL(url).searchParams.get('state'), code: 'sample-code' });
      assert.equal((await feishuLogin.callback(new Request(cb))).status, 200);
    }
    at += 6000;
    const response = await request('login/poll', { flow }, proof);
    assert.equal((await (await request('login/poll', { flow }, proof)).json()).state, 'expired');
    return { data: await response.json(), session: cookie(response, 'sales_workbench') };
  }
  return { accounts, storage, request, signIn, person, api, wecomLogin };
}

for (const oauth of [true, false]) test((oauth ? '网页授权' : '设备码') + '统一登录按岗位发会话，兼容旧员工，拒绝未授权员工', async t => {
  const f = fixture(t, oauth);
  assert.equal((await f.request('me')).status, 401);
  assert.equal((await f.request('login/start', { plugin: 'finance' })).status, 400);
  const denied = await f.signIn('unknown', 'sales');
  assert.equal(denied.data.error, '你没有销售岗位权限，请联系管理员');
  assert.equal(denied.data.state, 'denied');
  assert.equal(denied.session, undefined);
  assert.deepEqual(f.accounts.rolesFor(f.person('unknown')), []);
  const hr = await f.signIn('hr', 'hr');
  assert.deepEqual(hr.data.next, { step: null, entry: '/?panel=hr-workbench' });
  assert.equal((await (await f.request('me', undefined, hr.session)).json()).roles.hr, 'reviewer');
  assert.equal((await f.request('wecom/start', {}, hr.session)).status, 403);
  const signed = await f.signIn('seller', 'sales');
  assert.equal(signed.data.next.step, 'wecom');
  const me = await (await f.request('me', undefined, signed.session)).json();
  assert.deepEqual(me.roles, { sales: 'sales' });
  assert.deepEqual(me.pendingSteps, ['wecom']);
  assert.equal((await f.request('admin/employees', undefined, signed.session)).status, 403);
  const internal = await (await f.api.internalSession(new Request(office, { headers: { cookie: signed.session } }))).json();
  assert.equal(internal.feishuUserId, 'seller');
  assert.equal(internal.personId, me.employee.id);
  const admin = await f.signIn('admin', 'sales');
  assert.ok((await (await f.request('admin/employees', undefined, admin.session)).json()).employees.some(row => row.id === me.employee.id));
  assert.equal((await f.request('logout', {}, signed.session)).status, 200);
  assert.equal((await f.request('me', undefined, signed.session)).status, 401);
});

test('公司管理员可给明确的员工分配原人事账号，角色撤销后已有会话立即反映', async t => {
  const f = fixture(t);
  const admin = await f.signIn('admin', 'company');
  const seller = await f.signIn('seller', 'sales');
  const employeeId = seller.data.employee.id;
  const values = { employeeId, plugin: 'hr', role: 'staff', actorId: 'hr-old-account' };
  assert.equal((await f.request('admin/roles', values, seller.session)).status, 403);
  const chief = await f.signIn('salesChief', 'company');
  assert.equal((await f.request('admin/employees', undefined, chief.session)).status, 200);
  assert.equal((await f.request('admin/roles', values, chief.session)).status, 403);
  assert.deepEqual(await (await f.request('admin/roles', values, admin.session)).json(), values);
  assert.equal((await f.signIn('seller', 'hr')).data.next.step, null);
  assert.equal((await f.request('admin/roles', { ...values, role: 'reviewer' }, admin.session)).status, 200);
  assert.equal((await (await f.request('me', undefined, seller.session)).json()).roles.hr, 'reviewer');
  f.accounts.directory.manage(employeeId, admin.data.employee.id, 'disable');
  const entered = await f.request('enter', { plugin: 'hr' }, seller.session);
  assert.equal(entered.status, 200);
  assert.deepEqual((await entered.json()).next, { step: null, entry: '/?panel=hr-workbench' });
  assert.equal((await f.request('enter', { plugin: 'sales' }, seller.session)).status, 403);
  const { employees } = await (await f.request('admin/employees', undefined, admin.session)).json();
  const employee = employees.find(row => row.id === employeeId);
  assert.equal(employee.status, 'active');
  assert.deepEqual(employee.pluginStates.hr, { status: 'active', role: 'reviewer' });
  assert.deepEqual(employee.pluginStates.sales, { status: 'removed', role: null });
  assert.equal((await f.request('admin/roles', { ...values, role: null }, admin.session)).status, 200);
  assert.equal((await (await f.request('me', undefined, seller.session)).json()).roles.hr, undefined);
  assert.equal((await f.signIn('seller', 'hr')).data.state, 'denied');
  assert.equal((await f.request('admin/roles', values, admin.session)).status, 200);
  const offboarding = createOffboarding({ accounts: f.accounts, storage: f.storage, settings: { get: () => ({}) },
    rolesFor: person => f.accounts.officeRolesFor(person), tenant: () => tenantKey, appId: () => appId, platforms: {} });
  offboarding.feishuEvent({ schema: '2.0', header: { tenant_key: tenantKey, app_id: appId, event_type: 'contact.user.deleted_v3',
    event_id: 'left-company' }, event: { object: { user_id: 'seller' } } });
  assert.equal((await f.request('me', undefined, seller.session)).status, 401);
  assert.equal((await f.request('enter', { plugin: 'hr' }, seller.session)).status, 401);
  assert.equal((await f.signIn('seller', 'hr')).data.state, 'denied');
});

for (const available of [false, true]) test(`工作脉搏${available ? '已配置' : '未配置'}时岗位可用性独立于角色`, async t => {
  const f = fixture(t, true, available);
  const cards = (await (await f.request('plugins')).json()).plugins;
  assert.equal(cards.find(card => card.id === 'work-pulse').status, available ? 'ready' : 'soon');
  const { data, session } = await f.signIn('seller', 'sales');
  assert.deepEqual(data.next, { step: 'wecom', entry: '/?sales-entry=workbench' });
  const me = await (await f.request('me', undefined, session)).json();
  assert.equal(me.roles['work-pulse'], 'employee');
  assert.equal(me.plugins.some(plugin => plugin.id === 'work-pulse'), available);
  assert.equal((await f.request('enter', { plugin: 'work-pulse' }, session)).status, available ? 200 : 400);
  assert.equal((await f.request('login/start', { plugin: 'work-pulse' })).status, available ? 200 : 400);
});

test('跨域企微回跳只允许发起扫码的浏览器完成，多个账号可切主号和解绑', async t => {
  const f = fixture(t);
  const { session } = await f.signIn('seller', 'sales');
  const admin = await f.signIn('admin', 'sales');
  for (const userId of ['wx1', 'wx2']) {
    const start = await f.request('wecom/start', {}, session);
    const url = new URL((await start.json()).url);
    const cb = new URL(url.searchParams.get('redirect_uri'));
    cb.search = new URLSearchParams({ state: url.searchParams.get('state'), code: userId });
    const location = (await f.wecomLogin.officeCallback(cb)).headers.get('location');
    const finish = new URL(location);
    assert.equal(finish.origin, office);
    const path = 'wecom/finish' + finish.search;
    assert.equal(new URL((await f.request(path)).headers.get('location')).searchParams.get('result'), 'error');
    assert.equal(new URL((await f.request(path, undefined, cookie(start, 'office_wecom_browser'))).headers.get('location')).searchParams.get('result'), 'ok');
  }
  assert.equal((await f.request('wecom/primary', { userId: 'wx2' }, session)).status, 200);
  assert.equal((await f.request('wecom/unbind', { userId: 'wx1' }, admin.session)).status, 404);
  const me = await (await f.request('me', undefined, session)).json();
  assert.equal(me.wecomAccounts.find(row => row.primary).userId, 'wx2');
  assert.deepEqual(me.pendingSteps, []);
  assert.equal((await f.request('wecom/unbind', { userId: 'wx1' }, session)).status, 200);
  assert.equal((await f.request('wecom/unbind', { userId: 'wx2' }, session)).status, 409);
  const employeeId = me.employee.id;
  f.accounts.directory.forWeCom(corpId, 'pending', '待认领');
  const run = action => f.request('admin/unclaimed/' + action, { userId: 'pending', employeeId }, admin.session);
  assert.equal((await run('ignore')).status, 200);
  assert.deepEqual((await (await f.request('admin/unclaimed', undefined, admin.session)).json()).accounts, []);
  assert.equal((await run('restore')).status, 200);
  assert.equal((await run('assign')).status, 200);
  assert.equal(f.accounts.directory.bindingOwner(corpId, 'pending').id, employeeId);
});

test('办公网关连真实本机核心完成扫码、岗位复验和退出，全程无需启动 Harness', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'office-core-'));
  const proxyToken = 'o'.repeat(48);
  const host = new URL(office).host;
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  let current = Date.now();
  const service = await startWorkbenchServer({ dataDir: folder, clock: { now: () => current, setInterval, clearInterval },
    fetch: async url => {
      const path = new URL(url).pathname;
      if (path.endsWith('device_authorization')) return Response.json({ device_code: 'sample', verification_uri_complete: 'https://accounts.feishu.cn/device/sample' });
      if (path.endsWith('/oauth/token')) return Response.json({ access_token: 'fixture' });
      if (path.endsWith('/user_info')) return Response.json({ code: 0, data: { tenant_key: tenantKey, open_id: 'ou_boss', user_id: 'boss', name: '老板' } });
      throw new Error('未配置此模拟请求');
    }, config: { port: 0, proxyToken, prepareHost: false, syncDaemon: false, cloud: true,
      office: { feishuRoles: { [tenantKey]: { boss: { boss: 'boss', company: 'admin' } } } },
      env: { DSH_SALES_CONFIG_KEY: '3c'.repeat(32), DSH_OFFICE_PUBLIC_ORIGIN: office, HR_WORKBENCH_NODE_DB: hrDatabase(folder) },
      createFeishuLogin: options => ({ ...createSalesFeishuLogin({ ...options,
        getApp: () => ({ id: appId, secret: 'test-company-secret' }), renderQr: () => '' }), teamAppId: () => appId }) } });
  const gateway = createOfficeGateway({ coreUrl: service.origin, coreProxyToken: proxyToken, publicHost: host,
    pool: { ensure: () => assert.fail('办公接口不应启动个人实例') } });
  t.after(async () => {
    await new Promise(resolve => gateway.close(resolve));
    await service.stop();
    rmSync(folder, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { gateway.once('error', reject); gateway.listen(0, '127.0.0.1', resolve); });
  const send = (path, body, cookies = '') => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: gateway.address().port, path, method: body ? 'POST' : 'GET',
      headers: { host, origin: office, cookie: cookies, 'content-type': 'application/json' } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', bytes => { text += bytes; });
      res.on('end', () => resolve({ status: res.statusCode, cookies: res.headers['set-cookie'] || [],
        json: () => JSON.parse(text) }));
    });
    req.once('error', reject);
    req.end(body && JSON.stringify(body));
  });
  const start = await send('/office-api/login/start', { plugin: 'boss' });
  assert.equal(start.status, 200);
  current += 6000;
  const poll = await send('/office-api/login/poll', { flow: start.json().flow }, start.cookies[0].split(';')[0]);
  assert.deepEqual(poll.json().next, { step: null, entry: '/boss-board' });
  const token = poll.cookies.find(value => value.startsWith('sales_workbench=')).split(';')[0];
  assert.equal((await send('/office-api/me', null, token)).json().roles.boss, 'boss');
  const headers = { cookie: token };
  assert.equal((await fetch(service.origin + '/api/boss-board/v1?range=today', { headers })).status, 200);
  assert.equal((await fetch(service.origin + '/sales/team-api/customers', { headers })).status, 403);
  assert.equal((await send('/office-admin', null, token)).status, 200);
  const target = poll.json().employee.id;
  assert.deepEqual((await send('/office-api/admin/roles', { employeeId: target, plugin: 'hr', role: 'reviewer', actorId: 'hr-old-account' }, token)).json(),
    { employeeId: target, plugin: 'hr', role: 'reviewer', actorId: 'hr-old-account' });
  assert.deepEqual((await send('/office-api/enter', { plugin: 'hr' }, token)).json().next, { step: null, entry: '/?panel=hr-workbench' });
  const signedEmployee = await fetch(service.origin + '/internal/office-session', { headers: { cookie: token, authorization: 'Bearer ' + proxyToken } });
  assert.equal((await signedEmployee.json()).pluginRoles.hr, 'reviewer');
  const settings = await send('/office-api/admin/settings', { wecomInherit: 'auto' }, token);
  assert.equal(settings.status, 200);
  assert.equal((await send('/office-api/admin/offboarding', null, token)).json().settings.wecomInherit, 'auto');
  assert.equal((await send('/hr-archive/api/workbench/auth/feishu/logout', {}, token)).status, 204);
  assert.equal((await send('/office-api/me', null, token)).status, 401);
});
