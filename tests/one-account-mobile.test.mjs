import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileWecomRoutes } from '../sales-inbox/modules/merge/wecom-routes.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { createSession } from '../mobile-client/src/session.js';
import { createApi } from '../mobile-client/src/api.js';

const origin = 'https://sales.example';
const root = '/sales/m-api/auth/';
const next = '/sales/m/c/fixture?q=1#tab';
const member = { corpId: 'wwCompany', userId: 'wxMember' };
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'single-mobile-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let clock = Date.parse('2026-12-24T00:00:00Z');
  const now = () => clock;
  const settings = { appId:'cli_app', appSecret:'fixture', mobileRedirect:origin + root + 'feishu/callback' };
  const config = { corpId: member.corpId, agentId: '123', agentSecret: 'synthetic' };
  const company = { tenantKey: 'local' };
  const office = { salesGovernance: { tenantKey: company.tenantKey }, employeeRoles: {},
    singleReception: { enabled: true, employeeIds: [] } };
  const accounts = createSalesAccounts({ storage, now, office, tenantKey: () => company.tenantKey });
  const add = userId => {
    const { id } = accounts.directory.login({ userId, appId: settings.appId, tenantKey: company.tenantKey,
      openId: 'ou_' + userId, name: userId }, null, { unassigned: true });
    office.employeeRoles[id] = { sales: 'sales' };
    office.singleReception.employeeIds.push(id);
    return id;
  };
  const id = add('seller'), other = add('other');
  const profile = { tenant_key: 'local', user_id: 'seller', open_id: 'ou_seller', name: 'seller' };
  const wxProfile = { errcode: 0, userid: member.userId, name: '接待号', status: 1 };
  async function fetchImpl(resource) {
    assert.equal(storage.read(db => db.isTransaction), false);
    const path = new URL(resource).pathname;
    const result = {
      '/open-apis/authen/v2/oauth/token': { code: 0, access_token: 'fake-token' },
      '/open-apis/authen/v1/user_info': { code: 0, data: profile },
      '/cgi-bin/gettoken': { access_token: 'fake' },
      '/cgi-bin/auth/getuserinfo': { userid: member.userId },
      '/cgi-bin/user/get': wxProfile,
    }[path];
    assert.ok(result, path);
    return Response.json(result);
  }
  const mobileLogin = createMobileAuthRoutes({ storage, accounts, now, settings, companyIdentity: () => company, fetchImpl });
  const handlers = new Map([...mobileLogin.handlers, ...createMobileWecomRoutes({ storage, mobileLogin,
    wecomLoginConfig: () => config, workbenchOrigin: () => origin, fetchImpl, now })]);
  const req = (path, { token, cookie, body } = {}) => new Request(origin + root + path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }), ...(cookie && { cookie }) },
  });
  async function http(path, options) {
    const request = req(path, options);
    const res = await handlers.get(new URL(request.url).pathname)(request);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res;
  }
  async function begin(provider, token, params = { next }) {
    const res = await http(provider + '/start?' + new URLSearchParams(params), token ? { token, body:{} } : {});
    assert.equal(res.status, token ? 200 : 302);
    const redirect = new URL(token ? (await res.json()).url : res.headers.get('location'));
    assert.equal(redirect.searchParams.get('redirect_uri'), origin + root + provider + '/callback');
    return { cookie: res.headers.get('set-cookie').split(';')[0], path: provider + '/callback?code=fake&state=' + redirect.searchParams.get('state') };
  }
  const callback = flow => http(flow.path, { cookie: flow.cookie });
  const login = async (params = { purpose: 'workbench', next }) => {
    const res = await callback(await begin('feishu', null, params));
    assert.equal(res.status, 303);
    const url = new URL(res.headers.get('location'), origin);
    const answer = await http('exchange', { body: { code: url.searchParams.get('code') } });
    assert.equal(answer.status, 200);
    return answer.json();
  };
  const ticket = async token => {
    const flow = await begin('wecom', token);
    const res = await callback(flow);
    assert.equal(res.status, 303);
    assert.equal((await callback(flow)).status, 400);
    const url = new URL(res.headers.get('location'), origin);
    assert.equal(url.pathname, '/sales/m/bind-feishu');
    assert.equal(url.searchParams.has('code'), false);
    return url.searchParams.get('verify');
  };
  return { id, other, office, accounts, storage, config, company, profile, wxProfile, advance: ms => clock += ms,
    begin, callback, login, ticket, http, mobileLogin, auth: (token, args) => mobileLogin.mobileAuth(req('', { token }), args),
    verify: (token, ticket) => http('wecom/verify', { token, body: { ticket } }) };
}

test('试点无号销售先进入，确认本人企微后换票，后续登录直达，重复回调与旧票均拒绝', async t => {
  const f = fixture(t);
  const first = await f.login();
  assert.equal(first.sessionKind, 'sales_feishu');
  assert.equal(first.receptionState, 'missing');
  assert.equal(f.auth(first.token).session.bindingId, null);
  assert.throws(() => f.auth(first.token, { sessionKind: 'boss_feishu' }), { status: 403 });
  assert.throws(() => f.auth(first.token, { sessionKind: 'sales_wecom' }), { status: 403 });
  const ticket = await f.ticket(first.token);
  assert.equal(f.accounts.directory.wecomAccounts(f.id).length, 0);
  const result = await f.verify(first.token, ticket);
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.next, next);
  assert.equal(data.session.receptionState, 'ready');
  assert.equal(data.session.sessionKind, 'sales_wecom');
  assert.equal(f.auth(data.session.token).session.userId, member.userId);
  assert.equal(f.accounts.directory.wecomAccounts(f.id)[0].name, '接待号');
  assert.throws(() => f.auth(first.token), { status: 401 });
  assert.equal((await f.verify(first.token, ticket)).status, 401);
  const daily = await f.login();
  assert.equal(daily.receptionState, 'ready');
  assert.equal(daily.sessionKind, 'sales_wecom');
  assert.equal(f.accounts.directory.wecomAccounts(f.id).length, 1);
});

test('核验固定发起会话，不因另一次登录、换员工或已有其他人的绑定而切换身份', async t => {
  const f = fixture(t);
  const { token } = await f.login();
  const ticket = await f.ticket(token);
  assert.equal((await f.verify((await f.login()).token, ticket)).status, 401);
  Object.assign(f.profile, { open_id: 'ou_other', user_id: 'other', name: 'other' });
  assert.equal((await f.verify((await f.login()).token, ticket)).status, 401);
  f.accounts.directory.bind(f.other, member);
  assert.equal((await f.verify(token, ticket)).status, 409);
  const refused = await f.callback(await f.begin('wecom', token));
  assert.equal(refused.status, 409);
  assert.equal(refused.headers.get('location'), null);
  assert.doesNotMatch(await refused.text(), /other|wxMember/);
  assert.deepEqual(f.accounts.directory.wecomAccounts(f.id), []);
});

for (const [scenario, change, status] of [
  ['过期', f => f.advance(60000), 401],
  ['应用变更', f => { f.config.agentId='999'; }, 401],
  ['跨公司', f => { f.company.tenantKey='other'; }, 409],
  ['撤销售资格', f => { f.office.employeeRoles[f.id].sales=null; }, 403],
  ['关闭试点', f => { f.office.singleReception.enabled=false; }, 403],
  ['绑定后又停号', f => { f.accounts.directory.bind(f.id, member); f.accounts.directory.removeDirectoryAccount(f.id, member.corpId, member.userId, 'event'); }, 401],
  ['退出登录', (f,token) => f.http('logout', { token, body:{} }), 401],
]) test('手机核验期间' + scenario + '不能提交旧结果', async t => {
  const f = fixture(t);
  const { token } = await f.login();
  const ticket = await f.ticket(token);
  await change(f,token);
  assert.equal((await f.verify(token, ticket)).status, status);
  assert.deepEqual(f.accounts.directory.wecomAccounts(f.id), []);
});

test('企微先入只确认飞书身份，未核验旧票不能直接绑号，缺 Cookie 或未激活不写入', async t => {
  const f = fixture(t);
  const old = f.mobileLogin.issueBindTicket({ ...member, next });
  const { token, sessionKind } = await f.login({ purpose:'bind', ticket:old });
  assert.equal(sessionKind, 'sales_feishu');
  const flow = await f.begin('wecom', token);
  assert.equal((await f.callback({ ...flow, cookie: '' })).status, 400);
  f.wxProfile.status = 2;
  const failed = await f.callback(flow);
  assert.notEqual(failed.status, 303);
  assert.match(await failed.text(), /电脑工作台/);
  assert.deepEqual(f.accounts.directory.wecomAccounts(f.id), []);
});

test('多号试点不选主号，未核验不得访问工作号能力，无号兼岗超管仍进入独立看板', async t => {
  const f = fixture(t);
  f.office.singleReception.enabled = false;
  f.accounts.directory.bind(f.id, member);
  f.accounts.directory.bind(f.id, { ...member, userId:'second' });
  const prior = await f.login();
  assert.equal(prior.sessionKind, 'sales_wecom');
  f.office.singleReception.enabled = true;
  assert.throws(() => f.auth(prior.token), { code: 'MOBILE_BINDING_REVOKED' });
  const conflict = await f.login();
  assert.equal(conflict.receptionState, 'conflict');
  assert.equal(conflict.sessionKind, 'sales_feishu');
  assert.equal((await f.http('wecom/start', { token: conflict.token, body:{} })).status, 409);
  Object.assign(f.profile, { open_id:'ou_other', user_id:'other', name:'other' });
  f.office.employeeRoles[f.other] = { sales:'admin', boss:'boss' };
  const boss = await f.login();
  assert.equal(boss.sessionKind, 'boss_feishu');
  assert.equal((await f.http('wecom/start', { token: boss.token, body:{} })).status, 403);
});

test('手机只保存核验状态，唯有主动核验发起请求允许同源流程 Cookie', async () => {
  const store = new Map();
  const session = createSession({ getItem:key=>store.get(key), setItem:(k,v)=>store.set(k,v), removeItem:k=>store.delete(k) });
  session.save({ sessionKind:'sales_feishu', receptionState:'missing', person:{id:'P-test',name:'测试'}, token:'fixture', expiresAt:Date.now()+60000, ticket:'secret' });
  assert.equal(session.read().receptionState, 'missing');
  assert.equal(session.read().ticket, undefined);
  const request = createApi({ session, fetchImpl:async (path,options)=>Response.json({ credentials:options.credentials }) });
  assert.equal((await request('/auth/wecom/start?next=abc',{method:'POST',json:{}})).credentials,'same-origin');
  assert.equal((await request('/auth/wecom/verify',{method:'POST',json:{}})).credentials,'omit');
  assert.equal((await request('/customers')).credentials,'omit');
});

test('保护性回退不放开旧版手机自助绑号，未完成的核验也不得写入', async t => {
  const f = fixture(t);
  const { token } = await f.login();
  const ticket = await f.ticket(token);
  Object.assign(f.office.singleReception, { enabled:false, guardOnly:true });
  assert.equal((await f.verify(token, ticket)).status, 403);
  const old = f.mobileLogin.issueBindTicket({ ...member, next });
  const bind = await f.begin('feishu', null, { purpose:'bind', ticket:old });
  assert.equal((await f.callback(bind)).status, 403);
  assert.deepEqual(f.accounts.directory.wecomAccounts(f.id), []);
});

test('仅有看板资格的名单成员仍进入看板，不能凭试点改为销售身份', async t => {
  const f = fixture(t);
  f.office.employeeRoles[f.id] = { boss:'boss' };
  const session = await f.login();
  assert.equal(session.sessionKind, 'boss_feishu');
  assert.throws(() => f.auth(session.token, { customer:true }), { status:403 });
  assert.equal((await f.http('wecom/start', { token:session.token, body:{} })).status, 403);
});

test('飞书销售票沿用客户权限和审计，不开放截图、看板或异租户资源', async t => {
  const f = fixture(t);
  const { token } = await f.login();
  const identity = f.auth(token, { customer:true });
  const policy = createCustomerAccess({ storage:f.storage, configuredCorps:()=>[member.corpId] });
  const lead = { id:'first', wecom:{ corpId:member.corpId }, owner:{ id:f.id }, tenantKey:'local', crmV2:{} };
  const other = { ...lead, id:'second', owner:{ id:f.other } };
  const scope = policy.snapshot(identity);
  const mine = scope.access(lead);
  assert.equal(mine.canEdit, true);
  assert.equal(mine.access.actions.quickNote, true);
  assert.equal(mine.access.actions.uploadScreenshot, false);
  assert.equal(mine.access.actions.confirmScreenshot, false);
  assert.equal(scope.access({ ...lead, tenantKey:'elsewhere' }), null);
  assert.throws(() => policy.authorize(other, identity), { status:403, code:'READ_ONLY' });
  f.storage.transaction(() => { scope.viewed(other, ''); scope.viewed(other, ''); });
  const views = f.storage.read(db => db.prepare('SELECT session_kind FROM customer_view_audit').all());
  assert.deepEqual(views.map(row => row.session_kind), ['sales_feishu']);
  assert.throws(() => f.auth(token, { wecomRequired:true }), { code:'WECOM_BINDING_REQUIRED' });
});

test('保护性回退仍拒绝历史多号主号票，不将无号或冲突销售自动转成老板', async t => {
  const f = fixture(t);
  f.office.singleReception.enabled = false;
  f.accounts.directory.bind(f.id, member);
  f.accounts.directory.bind(f.id, { ...member, userId:'second' });
  const prior = await f.login();
  f.office.singleReception.guardOnly = true;
  f.office.employeeRoles[f.id].boss = 'boss';
  f.office.employeeRoles[f.other].boss = 'boss';
  assert.throws(() => f.auth(prior.token), { code: 'MOBILE_BINDING_REVOKED' });
  assert.throws(() => f.mobileLogin.issueExchangeCode({ personId:f.id, sessionKind:'sales_wecom', ...member }),
    { code:'MOBILE_BINDING_REVOKED' });
  const enter = async () => f.callback(await f.begin('feishu', null, { purpose:'workbench', next }));
  assert.equal((await enter()).status, 403);
  Object.assign(f.profile, { open_id:'ou_other', user_id:'other', name:'other' });
  assert.equal((await enter()).status, 403);
  assert.equal((await f.login({ purpose:'boss', next })).sessionKind, 'boss_feishu');
});
