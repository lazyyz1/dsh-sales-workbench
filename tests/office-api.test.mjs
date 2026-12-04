import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createFeishuOAuth } from '../sales-inbox/core/feishu-oauth.mjs';
import { createSalesFeishuLogin } from '../sales-inbox/sales-feishu-login.mjs';
import { createWeComLogin } from '../sales-inbox/sales-wecom-login.mjs';
import { createOfficeApi } from '../sales-inbox/core/office-api.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';

const office = 'https://office.example';
const sales = 'https://sales.example';
const tenantKey = 'tenant-office';
const appId = 'cli_office12345';
const corpId = 'wwOffice';
const cookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];
const companyIdentity = () => ({ tenantKey });

function fixture(t, oauth = true) {
  const folder = mkdtempSync(join(tmpdir(), 'office-api-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let at = Date.now();
  const now = () => at;
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now, office: true });
  let user = 'seller';
  const mockFeishu = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/device_authorization')) return Response.json({ device_code: 'device', verification_uri_complete: 'https://accounts.feishu.cn/device?code=sample' });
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
  const api = createOfficeApi({ accounts, feishuLogin, wecomLogin, wecomLoginConfig: wxConfig,
    companyIdentity, storage, now, officeConfig: { feishuRoles: { [tenantKey]: {
      seller: { sales: 'sales' }, admin: { sales: 'admin' }, hr: { hr: 'reviewer' },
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
  assert.equal(hr.data.next.step, 'hr-scan');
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
      env: { DSH_SALES_CONFIG_KEY: '3c'.repeat(32), DSH_OFFICE_PUBLIC_ORIGIN: office },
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
  const settings = await send('/office-api/admin/settings', { wecomInherit: 'auto' }, token);
  assert.equal(settings.status, 200);
  assert.equal((await send('/office-api/admin/offboarding', null, token)).json().settings.wecomInherit, 'auto');
  assert.equal((await send('/office-api/logout', {}, token)).status, 200);
  assert.equal((await send('/office-api/me', null, token)).status, 401);
});
