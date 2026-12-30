import { scanFixture } from './fixtures/claim-m1.mjs';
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
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { createHrRoles } from '../integrations/hr-workbench/roles.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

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

function fixture(t, oauth = true, workPulseAvailable, employee, followup, wecom, claim, otherRoles, env) {
  const folder = mkdtempSync(join(tmpdir(), 'office-api-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let at = Date.now();
  const now = () => at;
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now, office: true,
    claimDatabase: () => claim ? scanFixture(folder, corpId, claim.members, claim.now, claim.skipped) : scanFixture(folder, corpId, { unused:['one','two'], old:['first','next'], shared:['history'] }, now) });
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
  const offboarding = employee && createOffboarding({ storage, accounts, settings:{get:()=>null}, rolesFor: p => accounts.officeRolesFor(p),
    tenant: () => tenantKey, appId: () => appId, now, platforms: { employee, wecom, department: async () => '同名部门' } });
  const api = createOfficeApi({ env, accounts, feishuLogin, wecomLogin, wecomLoginConfig: wxConfig, offboarding,
    claimFetch:claim?.fetch, readSyncConfig:wxConfig, followup, customerAccess:createCustomerAccess({storage,now,configuredCorps:()=>[corpId]}),
    companyIdentity, storage, hrRoles:otherRoles ?? hrRoles, now, workPulseAvailable, officeConfig: { feishuRoles: { [tenantKey]: {
      seller: { sales: 'sales', ...(workPulseAvailable !== undefined && { 'work-pulse': 'employee' }) },
      admin: { sales: 'admin', company: 'admin' }, salesChief: { sales: 'admin' }, operator: {company:'admin'},
    } } } });
  const request = (path, body, cookies, headers = {}) => api.handle(new Request(office + '/office-api/' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { origin: office, cookie: cookies || '', 'content-type': 'application/json', ...headers },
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
  return { accounts, storage, request, signIn, person, api, wecomLogin, offboarding, now, advance: ms => { at += ms; } };
}

test('销售登录、选岗和专用会话不触碰人事，两个在用工作号保持有效', async t => {
  const reads = [];
  const broken = { role() { reads.push('role'); throw Error('offline'); },
    async migrate() { reads.push('migrate'); throw Error('offline'); } };
  const f = fixture(t,true,undefined,undefined,undefined,undefined,undefined,broken);
  const {data,session} = await f.signIn('seller','sales');
  assert.equal(data.state,'ok');
  const person = f.person('seller');
  for (const userId of ['wx01','wx02']) f.accounts.directory.bind(person.id,{corpId,userId,name:userId});
  assert.equal((await f.request('enter',{plugin:'sales'},session)).status,200);
  const me = await f.request('me',undefined,session,{'x-office-view':'sales'});
  assert.equal(me.status,200);
  assert.equal((await me.json()).wecomAccounts.length,2);
  assert.deepEqual(reads,[]);
  const lobby = await f.request('me',undefined,session);
  assert.equal(lobby.status,200);
  assert.equal((await lobby.json()).roles.hr,undefined);
  assert.equal((await f.request('enter',{plugin:'hr'},session)).status,503);
});

async function activePair(t) {
  let follows = ['wxA','wxB'], result = 1, takeoverAt;
  const f = fixture(t,true,false,async () => ({}),null, () => ({
    detail: async () => ({ follows: follows.map(userid => ({ userid })) }),
    post: async path => {
      assert.equal(path,'/externalcontact/transfer_result');
      return { customer:[{external_userid:'shared',status:result,takeover_time:takeoverAt}] };
    },
  }));
  const admin = (await f.signIn('admin','company')).session;
  const a = (await f.signIn('seller','sales')).session;
  await f.signIn('next','sales');
  const source = f.person('seller'), receiver = f.person('next');
  const permission = action => f.request('admin/sales-access',{ employeeId:receiver.id, action },admin);
  assert.ok((await permission('grant')).ok);
  const b = (await f.signIn('next','sales')).session;
  for (const [p,userId] of [[source,'wxA'],[receiver,'wxB']]) f.accounts.directory.bind(p.id,{corpId,userId,name:userId});
  f.advance(3000);
  takeoverAt = Math.floor(f.now()/1000);
  const id = weComCustomerId(corpId,'shared');
  f.storage.insertCustomer({ id, name:'星河', tenantKey, owner:{id:source.id,name:source.name}, nextStep:'周五回访',
    wecom:{corpId,externalId:'shared',memberId:'wxA',state:'first'},crmV2:{contactRestricted:true},events:[] });
  const card = () => f.storage.getCustomer(id);
  const send = (actor,action,extra={}) => f.request('wecom/transfers',{customerId:id,action,...extra},actor);
  const offer = () => send(a,'offer',{to:'wxB',version:card().version,receiverId:receiver.id});
  return {...f, a,b,admin,permission,source,receiver,id,card,send,offer,
    followers: v => { follows=v; },result: v => {result=v;}};
}

test('双方保留好友时只允许本人发起、指定销售接手，重复确认不重复交接',async t=>{
  const f=await activePair(t);
  const choices=await (await f.send(f.a,'lookup')).json();
  assert.equal(choices.options[0].userId,'wxB');
  assert.equal((await f.send(f.b,'lookup')).status,403);
  const offer=await (await f.offer()).json();
  assert.ok(offer.id);
  assert.equal(f.card().owner_id,f.source.id);
  const accept = who=>f.send(who,'accept',{id:offer.id});
  assert.equal((await accept(f.admin)).status,403);
  const inbox=await (await f.send(f.b,'list')).json();
  assert.equal(inbox.pending[0].id,offer.id);
  f.followers(['wxB']);
  assert.equal((await accept(f.b)).status,409);
  f.followers(['wxA','wxB']);
  assert.equal((await accept(f.b)).status,200);
  assert.equal((await accept(f.b)).status,200);
  const card=f.card().body;
  assert.deepEqual([card.owner.id,card.wecom.memberId,card.wecom.addedMemberId,card.initialOwnerId,card.events.length],
    [f.receiver.id,'wxB','wxA',f.source.id,1]);
  assert.equal(card.nextStep,'周五回访');
  assert.equal(card.crmV2.contactRestricted,true);
  assert.equal(card.wecom.state,'first');
  assert.equal(card.archiveReview.claimEventId,card.events[0].id);
});

test('交接可退回和撤销，停岗后旧请求及旧授权页面均失效',async t=>{
  const f=await activePair(t);
  const {employees,salesSetup}=await (await f.request('admin/employees',undefined,f.admin)).json();
  assert.equal(salesSetup.binding.enabled,true);
  assert.ok(salesSetup.companyAdmins>0);
  assert.doesNotMatch(JSON.stringify(salesSetup),/test-secret/);
  const version=employees.find(p=>p.id===f.receiver.id).salesAccessVersion;
  for (const [action,who] of [['decline',f.b],['cancel',f.a],['return',f.admin]]) {
    const {id}=await (await f.offer()).json();
    assert.equal((await f.send(who,action,{id})).status,200);
    assert.equal((await f.send(f.b,'accept',{id})).status,409);
  }
  const {id}=await (await f.offer()).json();
  assert.ok((await f.permission('deny')).ok);
  assert.equal((await f.request('admin/sales-access',{employeeId:f.receiver.id,action:'grant',version},f.admin)).status,409);
  assert.equal((await f.send(f.b,'accept',{id})).status,403);
  await f.permission('grant');
  const fresh=(await f.signIn('next','sales')).session;
  assert.equal((await f.send(fresh,'accept',{id})).status,409);
  assert.equal(f.card().owner_id,f.source.id);
});

test('存量认领可指定部分，排除多人和移交中客户，错选、重复和遗漏选择均不扩大范围',async t=>{
  const f=await activePair(t), userId='unused', employeeId=f.receiver.id;
  const slot=f.accounts.directory.leadOwner(corpId,userId,'历史号');
  const add=(externalId,extra={})=>{
    const id=weComCustomerId(corpId,externalId);
    f.storage.insertCustomer({id,owner:slot,name:'不返回客户姓名',events:[],wecom:{corpId,externalId,memberId:userId,...extra}});
    return id;
  };
  const first=add('one'),second=add('two');
  add('multiple',{relations:[{memberId:userId},{memberId:'wxA'}]});
  add('inflight',{pendingInheritance:{to:'wxA'}});
  f.accounts.directory.bind(employeeId,{corpId,userId});
  const p=await (await f.request('admin/unclaimed/preview',{employeeId,userId,selective:true},f.admin)).json();
  assert.deepEqual([p.eligible,p.excluded],[2,2]);
  assert.doesNotMatch(JSON.stringify(p),/不返回客户姓名/);
  const submit=selected=>f.request('admin/unclaimed/assign',{employeeId,userId,preview:p.preview,selected},f.admin);
  assert.equal((await submit()).status,409);
  assert.equal((await submit([])).status,400);
  assert.equal((await submit(['0'.repeat(24)])).status,409);
  const choice=p.choices.find(c=>c.suffix===first.slice(-8)).key;
  assert.equal((await submit([choice,choice])).status,400);
  assert.equal((await (await submit([choice])).json()).transferred,1);
  assert.equal((await submit([choice])).status,200);
  assert.equal((await submit(p.choices.map(r=>r.key))).status,409);
  assert.equal(f.storage.getCustomer(first).owner_id,employeeId);
  assert.equal(f.storage.getCustomer(second).owner_id,slot.id);
});

test('在职企微回执只读查询，逐户确认前重查真实接待和最新版本',async t=>{
  const f=await activePair(t);
  const pair={corpId,mode:'active',from:'wxA',to:'wxB'};
  const read=async()=> (await (await f.request('admin/transfer/check',pair,f.admin)).json()).rows[0];
  assert.equal((await read()).confirmation,undefined);
  f.followers(['wxB']);
  const first=await read();
  assert.ok(first.confirmation);
  const confirm=(row,who=f.admin)=>f.request('admin/transfer/confirm',{...pair,customerId:f.id,confirmation:row.confirmation},who);
  assert.equal((await confirm(first,f.a)).status,403);
  f.result(3);
  assert.equal((await confirm(first)).status,409);
  f.result(1);
  f.storage.updateCustomer(f.id,c=>({...c,note:'新增跟进'}));
  assert.equal((await confirm(first)).status,409);
  assert.equal(f.card().owner_id,f.source.id);
  const fresh=await read();
  assert.equal((await confirm(fresh)).status,200);
  assert.equal(f.card().owner_id,f.receiver.id);
  assert.equal(f.card().body.note,'新增跟进');
  assert.equal(f.card().body.wecom.addedMemberId,'wxA');
});

test('管理员目录准备独立于客户迁档，员工汇总排除异租户，岗位变化使旧操作失效', async t=>{
  const writes=[];
  const f=fixture(t,true,false,null,{
    employeeFolder:()=>({state:'missing'}),
    archiveState:id=>({status:id==='old'?'acl-review-needed':'unbound'}),
    autoArchiveEligible:()=>true,
    async prepareEmployeeFolder(id,check,operator){ check();writes.push([id,operator]);return {state:'configured'}; },
    retryAcl:()=>assert.fail('准备目录不能迁档'),
  });
  const admin=(await f.signIn('admin','company')).session, sales=(await f.signIn('seller','sales')).session;
  const owner=f.person('seller'),actor=f.person('admin');
  for(const id of ['old','new','other']) f.storage.insertCustomer({id,name:id,tenantKey:id==='other'?'outside':tenantKey,
    owner:{id:owner.id},wecom:{corpId,memberId:'seller'},events:[]});
  const query=who=>f.request('admin/archive/overview',undefined,who);
  assert.equal((await query(sales)).status,403);
  const info=await (await query(admin)).json();
  const row=info.rows.find(r=>r.employeeId===owner.id);
  assert.deepEqual([row.customers,row.archived,row.review,row.eligible,row.folder],[2,1,1,1,'missing']);
  const prepare=(who,version)=>f.request('admin/archive/folder',{employeeId:owner.id,version},who);
  assert.equal((await prepare(sales,row.version)).status,403);
  assert.equal((await prepare(admin,'old')).status,409);
  assert.equal((await prepare(admin,row.version)).status,200);
  await f.request('admin/sales-access',{employeeId:owner.id,action:'deny'},admin);
  assert.equal((await prepare(admin,row.version)).status,409);
  assert.deepEqual(writes,[[owner.id,actor.id]]);
});

test('V4 一户一档管理隔离公司和岗位，单户权限复核不触发企微转接', async t => {
  const calls = [];
  const f = fixture(t,true,false,null,{archiveState:()=>({status:'acl-review-needed',issues:['旧链接待核']}),
    async retryAcl(id,check) { check(); calls.push(id); }});
  const admin = await f.signIn('admin','company'), seller = await f.signIn('seller','sales');
  const owner = f.person('seller');
  for (const [id,company] of [['mine',tenantKey],['foreign','other']])
    f.storage.insertCustomer({id,name:id,tenantKey:company,owner:{id:owner.id},wecom:{corpId,memberId:'wx-seller'},events:[]});
  assert.equal((await f.request('admin/archive',undefined,seller.session)).status,403);
  const res = await (await f.request('admin/archive',undefined,admin.session)).json();
  assert.deepEqual(res.rows.map(row=>row.customerId),['mine']);
  const retry = (id,session) => f.request('admin/archive/retry',{customerId:id},session);
  assert.equal((await retry('mine',seller.session)).status,403);
  assert.equal((await retry('foreign',admin.session)).status,404);
  assert.equal((await retry('mine',admin.session)).status,200);
  assert.deepEqual(calls,['mine']);
});

test('V4 部门查询后发结果优先，缺激活信息或调出后迟到的响应不能新开权限', async t => {
  let result = {department_ids:['od_sales'],status:{is_resigned:false}};
  const f = fixture(t,true,false,async()=>result);
  const admin = (await f.signIn('admin','company')).session;
  assert.equal((await f.request('admin/sales-policy',{departments:['od_sales'],version:0},admin)).status,200);
  assert.equal((await f.signIn('newbie','sales')).data.state,'denied');
  const p = f.person('newbie'), old = Promise.withResolvers();
  const refresh = ()=>f.offboarding.refreshProfile(p,{force:true});
  result = old.promise;
  const slow = refresh();
  const status = {is_activated:true,is_resigned:false};
  result = {department_ids:['od_ops'],status};
  await refresh();
  old.resolve({department_ids:['od_sales'],status});
  await slow;
  assert.equal(f.accounts.officeRolesFor(f.person('newbie')).sales,undefined);
  result = {department_ids:['od_sales'],status};
  await refresh();
  assert.equal(f.accounts.officeRolesFor(f.person('newbie')).sales,'sales');
});

test('V4 公司单岗禁止逐户查询，销售管理员按租户过滤并在五分钟内只记录一次', async t => {
  const f = fixture(t,true,false,async()=>({}));
  const admin = (await f.signIn('admin','company')).session;
  const operator = (await f.signIn('operator','company')).session;
  await f.signIn('seller','sales');
  const owner = {id:f.person('seller').id,name:'模拟销售'};
  const ids = ['inside','outside'].map(k=>weComCustomerId(corpId,k));
  ids.forEach((id,i)=>f.storage.insertCustomer({id,owner,tenantKey:i?'other':tenantKey,wecom:{corpId,memberId:'m'}}));
  f.offboarding.details = ()=>({rows:ids.map(customerId=>({customerId,ownerId:owner.id}))});
  const get = cookie=>f.request('admin/offboarding/details?employeeId='+owner.id,undefined,cookie);
  assert.equal((await get(operator)).status,403);
  for(let i=0;i<2;i++) assert.deepEqual((await (await get(admin)).json()).rows.map(r=>r.customerId),[ids[0]]);
  const views = ()=>f.storage.read(db=>db.prepare('SELECT count(*) n FROM customer_view_audit WHERE viewer_id=? AND customer_id=?')
    .get(f.person('admin').id,ids[0]).n);
  assert.equal(views(),1);
  f.advance(300001);
  await get(admin);
  assert.equal(views(),2);
});

test('V4 企微改名保留历史和同步时间，解绑预览排除外租户并校验范围', async t => {
  const f = fixture(t);
  const {session} = await f.signIn('seller','sales');
  const d = f.accounts.directory, owner = {id:f.person('seller').id,name:'销售'};
  for (const userId of ['primary','renamed']) d.bind(owner.id,{corpId,userId,name:'原工作号'});
  d.forWeCom(corpId,'renamed','新工作号');
  d.forWeCom(corpId,'renamed','renamed');
  const id = weComCustomerId(corpId,'abc'), wecom = {corpId,memberId:'renamed'};
  f.storage.insertCustomer({id,owner,tenantKey,wecom});
  f.storage.insertCustomer({id:'outside',owner,tenantKey:'other',wecom});
  f.storage.doc('a-followup-plans-v1').set(JSON.stringify([tenantKey,corpId,id]),[{state:'open'},{state:'done'}]);
  f.storage.doc('customer-followup-bindings').set(id+'|test',{owner:owner.id});
  const view = async ()=>(await (await f.request('me',undefined,session)).json()).wecomAccounts.find(a=>a.userId==='renamed');
  const row = await view();
  assert.equal(row.name,'新工作号');
  assert.deepEqual(row.previousNames,['原工作号']);
  assert.ok(Date.parse(row.lastSyncedAt));
  assert.deepEqual([row.ownedCustomers,row.unbindImpact.tasks,row.unbindImpact.files],[1,1,1]);
  const unbind = version=>f.request('wecom/unbind',{userId:'renamed',corpId,version},session);
  f.storage.doc('customer-followup-tasks').set('t',{customerId:id,state:'queued'});
  assert.equal((await unbind(row.unbindImpact.version)).status,409);
  const next = await view();
  assert.equal(next.unbindImpact.tasks,2);
  assert.equal((await unbind(next.unbindImpact.version)).status,200);
  assert.equal(f.storage.getCustomer(id).owner_id,owner.id);
});

test('V4 主部门开通普通销售，员工调岗撤销旧票，人工停用优先且不影响其他岗位', async t => {
  let primary = 'od_sales';
  const f = fixture(t, true, false, async id => {
    if (id === 'unavailable') throw new Error('通讯录不可用');
    return { status: { is_resigned: false, is_activated: true }, department_ids: ['od_other', 'od_sales'],
      orders: [{ department_id: primary, is_primary_dept: true }] };
  });
  const admin = (await f.signIn('admin','company')).session;
  const policy = { departments: ['od_sales'], version: 0 };
  const request = (path, data, session = admin) => f.request('admin/' + path, data, session);
  assert.equal((await request('sales-policy', policy)).status, 200);
  const first = await f.signIn('newbie','sales');
  assert.equal(first.data.state, 'ok');
  const person = f.person('newbie');
  assert.deepEqual(f.accounts.rolesFor(person), ['sales_rep']);
  assert.equal(f.accounts.officeRolesFor(person).boss, undefined);
  assert.equal((await request('sales-policy', policy, first.session)).status, 403);
  assert.equal((await f.signIn('unavailable','sales')).data.state, 'denied');
  primary = 'od_other';
  assert.equal((await f.signIn('newbie','sales')).data.state, 'denied');
  assert.equal((await (await f.request('me', undefined, first.session)).json()).roles.sales, undefined);
  const override = action => request('sales-access', { employeeId: person.id, action });
  assert.equal((await override('grant')).status, 200);
  assert.equal((await f.signIn('newbie','sales')).data.state, 'ok');
  assert.equal((await override('deny')).status, 200);
  primary = 'od_sales';
  assert.equal((await f.signIn('newbie','sales')).data.state, 'denied');
  assert.equal((await override('inherit')).status, 200);
  assert.equal((await f.signIn('newbie','sales')).data.state, 'ok');
  assert.equal((await (await request('employees')).json()).employees.find(p => p.id === person.id).salesSource, 'department');
});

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
  assert.equal(signed.data.next.step, null);
  const me = await (await f.request('me', undefined, signed.session)).json();
  assert.deepEqual(me.roles, { sales: 'sales' });
  assert.deepEqual(me.pendingSteps, []);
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
  const salesRoster = await (await f.request('admin/employees',undefined,chief.session)).json();
  const salesRow = salesRoster.employees.find(row=>row.id===employeeId);
  assert.equal(salesRow.roles.hr,undefined);
  assert.equal(salesRow.pluginStates.hr,undefined);
  assert.deepEqual(salesRoster.unboundHrAccounts,[]);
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
  assert.deepEqual(data.next, { step: null, entry: '/?sales-entry=workbench' });
  const me = await (await f.request('me', undefined, session)).json();
  assert.equal(me.roles['work-pulse'], 'employee');
  assert.equal(me.plugins.some(plugin => plugin.id === 'work-pulse'), available);
  assert.equal((await f.request('enter', { plugin: 'work-pulse' }, session)).status, available ? 200 : 400);
  assert.equal((await f.request('login/start', { plugin: 'work-pulse' })).status, available ? 200 : 400);
});

test('V4 多部门缺主部门不授权，明确冻结时暂停自动资格，独立角色与人工停用保持有效', async t => {
  let data = { department_ids:['od_sales','od_support'], status:{is_resigned:false,is_activated:true} };
  const f = fixture(t, true, false, async () => data);
  const admin = (await f.signIn('admin','company')).session;
  const change = (employeeId,action) => f.request('admin/sales-access',{ employeeId,action },admin);
  const departments = ['od_sales'];
  assert.equal((await f.request('admin/sales-policy',{departments,version:0},admin)).status,200);
  assert.equal((await f.request('admin/sales-policy',{departments,version:0},admin)).status,409);
  assert.equal((await f.signIn('new','sales')).data.state,'denied');
  data.orders = [{department_id:'od_sales',is_primary_dept:true}];
  assert.equal((await f.signIn('new','sales')).data.state,'ok');
  data.status.is_frozen = true;
  assert.equal((await f.signIn('new','sales')).data.state,'denied');
  data.status.is_frozen = false;
  data.department_ids = ['od_support'];
  data.orders = [];
  assert.equal((await f.signIn('seller','sales')).data.state,'ok');
  assert.equal((await change(f.person('seller').id,'deny')).status,200);
  assert.equal((await f.signIn('seller','sales')).data.state,'denied');
  assert.equal((await change(f.person('seller').id,'inherit')).status,200);
  assert.equal((await f.signIn('seller','sales')).data.state,'ok');
});

test('V4 验证企微身份不转移存量，范围变更后须重新预览，确认可重试且排除其他分配', async t => {
  const f = fixture(t);
  const seller = await f.signIn('seller','sales'), admin = await f.signIn('admin','company');
  const employeeId = f.person('seller').id, userId = 'old';
  const slot = f.accounts.directory.leadOwner(corpId, userId, '老账号');
  const add = (externalId, memberId = userId) => {
    const id = weComCustomerId(corpId, externalId);
    f.storage.insertCustomer({ id, owner: slot, wecom: { corpId, externalId, memberId }, events: [] });
    return id;
  };
  const id = add('first');
  add('mismatch','elsewhere');
  f.accounts.directory.bind(employeeId, { corpId, userId });
  assert.equal(f.storage.getCustomer(id).body.owner.id, slot.id);
  const send = (action, preview, session = admin.session) =>
    f.request('admin/unclaimed/' + action, { employeeId, userId, preview }, session);
  assert.equal((await send('preview', null, seller.session)).status, 403);
  const first = await (await send('preview')).json();
  assert.equal(first.eligible, 1);
  assert.equal(first.excluded, 1);
  assert.equal((await send('assign')).status, 409);
  add('next');
  assert.equal((await send('assign', first.preview)).status, 409);
  assert.equal(f.storage.getCustomer(id).body.owner.id, slot.id);
  const next = await (await send('preview')).json();
  assert.equal(next.eligible, 2);
  assert.equal((await send('assign', next.preview)).status, 200);
  assert.equal((await send('assign', next.preview)).status, 200);
  const card = f.storage.getCustomer(id).body;
  assert.equal(card.owner.id, employeeId);
  assert.equal(card.events.length, 1);
  assert.equal(f.storage.getCustomer(weComCustomerId(corpId, 'mismatch')).body.owner.id, slot.id);
});

test('V4 本人核验后才可认领，过期预览无效，竞争提交不重复交接', async t => {
  const f = fixture(t);
  await f.signIn('seller','sales');
  await f.signIn('salesChief','sales');
  const { session } = await f.signIn('admin','company');
  const userId = 'shared', externalId = 'history';
  const owner = f.accounts.directory.leadOwner(corpId, userId, '工作号');
  const id = weComCustomerId(corpId, externalId);
  f.storage.insertCustomer({id,owner,wecom:{corpId,userId,externalId,memberId:userId},events:[]});
  const post = (action, who, preview) => f.request('admin/unclaimed/' + action,
    {employeeId:f.person(who).id,userId,preview},session);
  const preview = async who => (await (await post('preview',who)).json()).preview;
  assert.equal((await post('preview','seller')).status,409);
  assert.equal(f.accounts.directory.bindingOwner(corpId,userId),undefined);
  f.accounts.directory.bind(f.person('seller').id,{corpId,userId});
  assert.equal((await post('preview','salesChief')).status,409);
  const old = await preview('seller');
  assert.ok(old);
  f.advance(300001);
  assert.equal((await post('assign','seller',old)).status,409);
  const one = await preview('seller');
  f.advance(1);
  const two = await preview('seller');
  assert.equal((await post('assign','salesChief',one)).status,409);
  const results = await Promise.all([post('assign','seller',one),post('assign','seller',two)]);
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal((await post('assign','seller',results[0].ok ? one : two)).status,200);
  assert.equal(f.storage.getCustomer(id).body.owner.id,f.person('seller').id);
  assert.equal(f.storage.getCustomer(id).body.events.length,1);
});

test('原号换人办公端从管理员指定到接手人扫码确认，普通绑定不能绕过', async t => {
  const f=fixture(t,true,false,async()=>({}));
  const {session:admin}=await f.signIn('admin','company');
  const {session:seller}=await f.signIn('seller','sales');
  await f.signIn('former','sales');
  await f.signIn('candidate','sales');
  const old=f.person('former'), next=f.person('candidate'), userId='corporate';
  assert.ok((await f.request('admin/sales-access',{employeeId:next.id,action:'grant'},admin)).ok);
  const {session:receiver}=await f.signIn('candidate','sales');
  f.accounts.directory.bind(old.id,{corpId,userId});
  const id=weComCustomerId(corpId,'client');
  f.storage.insertCustomer({id,owner:{id:old.id},tenantKey,wecom:{corpId,memberId:userId,externalId:'client'},events:[]});
  f.offboarding.feishuEvent({header:{tenant_key:tenantKey,app_id:appId,event_type:'contact.user.deleted_v3',
    event_id:'depart'},event:{object:{user_id:'former'}}});
  const job=(await (await f.request('admin/offboarding',undefined,admin)).json()).items[0];
  const {id:account,version}=job.accounts[0];
  const change={employeeId:old.id,id:account,version,mode:'reuse',successorId:next.id};
  assert.equal((await f.request('admin/offboarding/account',change,seller)).status,403);
  assert.equal((await f.request('admin/offboarding/account',change,admin)).status,200);
  const list=async session=>(await (await f.request('me',undefined,session)).json()).takeovers;
  assert.deepEqual(await list(seller),[]);
  const [task]=await list(receiver);
  assert.equal(task.verified,false);
  assert.equal((await f.request('wecom/accept',task,receiver)).status,409);
  const scan=async (body,code)=>{
    const start=await f.request('wecom/start',body,receiver);
    const url=new URL((await start.json()).url), cb=new URL(url.searchParams.get('redirect_uri'));
    cb.search=new URLSearchParams({state:url.searchParams.get('state'),code});
    const ticket=new URL((await f.wecomLogin.officeCallback(cb)).headers.get('location'));
    const finish=await f.request('wecom/finish'+ticket.search,undefined,cookie(start,'office_wecom_browser'));
    return new URL(finish.headers.get('location')).searchParams.get('result');
  };
  assert.equal(await scan({},userId),'error');
  assert.equal(await scan({takeover:task},'wrong'),'error');
  assert.equal(await scan({takeover:task},userId),'ok');
  const [verified]=await list(receiver);
  assert.equal(verified.verified,true);
  assert.equal(f.storage.getCustomer(id).owner_id,old.id);
  assert.equal((await f.request('wecom/accept',verified,seller)).status,409);
  assert.equal((await f.request('wecom/accept',verified,receiver)).status,200);
  assert.equal(f.storage.getCustomer(id).owner_id,next.id);
  assert.deepEqual(await list(receiver),[]);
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
  assert.equal((await run('assign')).status, 409);
  assert.equal((await run('preview')).status,409);
  assert.equal(f.accounts.directory.bindingOwner(corpId,'pending'),undefined);
  f.accounts.directory.bind(employeeId,{corpId,userId:'pending'});
  assert.deepEqual((await (await f.request('admin/unclaimed',undefined,admin.session)).json()).accounts,[]);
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

test('M1 轮询遇到 84061 时仅凭完整详情补证，提交再查，跨页多人、错误时间、无效数据均不放行', async t => {
  let changed = false, calls = 0;
  const created = Math.floor(Date.now()/1000) - 60;
  const claim = { members:{old:['one','two','multi','stale','invalid','mismatch','missing','error']},
    now:()=>created*1000, skipped:new Set(Array.from({length:16},(_,i)=>'blocked'+i)),
    async fetch(url, opts) {
      assert.equal(opts?.method ?? 'GET','GET');
      const u=new URL(url);
      assert.equal(u.origin,'https://qyapi.weixin.qq.com');
      if(u.pathname.endsWith('/gettoken'))return Response.json({errcode:0,access_token:'local',expires_in:7200});
      assert.equal(u.pathname,'/cgi-bin/externalcontact/get');
      calls++;
      const id=u.searchParams.get('external_userid');
      if(id==='error')return Response.json({errcode:40003});
      const more=id==='multi' || id==='two' && changed;
      const second=u.searchParams.has('cursor');
      const one={userid:second?'else':'old',createtime:id==='stale'?created-1:created};
      return Response.json({errcode:0,external_contact:{external_userid:id==='mismatch'?'other':id},
        follow_user:id==='invalid'?[one,{}]:id==='missing'?[]:[one],...(more&&!second&&{next_cursor:'page2'})});
    }};
  const f=fixture(t,true,undefined,undefined,undefined,undefined,claim);
  const admin=(await f.signIn('admin','company')).session;
  await f.signIn('seller','sales');
  const employeeId=f.person('seller').id,userId='old';
  const d=f.accounts.directory,owner=d.leadOwner(corpId,userId,'历史号');
  const key=id=>weComCustomerId(corpId,id);
  for(const externalId of claim.members.old) f.storage.insertCustomer({id:key(externalId),owner,
    wecom:{corpId,externalId,memberId:userId},events:[]});
  d.bind(employeeId,{corpId,userId});
  const post=(action,extra={})=>f.request('admin/unclaimed/'+action,{userId,employeeId,...extra},admin);
  const p=await (await post('preview',{selective:true})).json();
  assert.deepEqual([p.eligible,p.excluded],[2,6]);
  assert.equal(JSON.stringify(p).includes('external_userid'),false);
  const chosen={preview:p.preview,selected:p.choices.map(r=>r.key)};
  changed=true;
  assert.equal((await post('assign',chosen)).status,409);
  for(const id of ['one','two'])assert.equal(f.storage.getCustomer(key(id)).owner_id,owner.id);
  const p2=await (await post('preview',{selective:true})).json();
  assert.equal(p2.eligible,1);
  const next={preview:p2.preview,selected:[p2.choices[0].key]};
  assert.equal((await post('assign',next)).status,200);
  const before=calls;
  assert.equal((await post('assign',next)).status,200);
  assert.equal(calls,before);
  assert.equal(f.storage.getCustomer(key('one')).owner_id,employeeId);
  assert.equal(f.storage.getCustomer(key('two')).owner_id,owner.id);
});

test('部门调岗事件只触发查证，任务跨重启、失败重试，撤销旧会话且不误办离职', async t=>{
  let department='od_sales',reads=0,unavailable=false;
  const employee=async()=>{
    reads++;
    if(unavailable)throw Error('offline');
    return {department_ids:[department],status:{is_activated:true,is_resigned:false}};
  };
  const f=fixture(t,true,false,employee);
  const admin=(await f.signIn('admin','company')).session;
  await f.request('admin/sales-policy',{departments:['od_sales'],version:0},admin);
  const {session}=await f.signIn('rep','sales');
  const me=async()=> (await (await f.request('me',undefined,session)).json()).roles.sales;
  assert.equal(await me(),'sales');
  const day=new Date(f.now()+8*3600000).toISOString().slice(0,10);
  f.storage.doc('office-directory-state').set('reconciled:'+tenantKey,{day,status:'ok'});
  const event=id=>({header:{tenant_key:tenantKey,app_id:appId,event_type:'contact.user.updated_v3',event_id:id},
    event:{object:{user_id:'rep',department_ids:['od_other'],status:{is_resigned:false}}}});
  const reboot=()=>createOffboarding({accounts:f.accounts,storage:f.storage,settings:{get:()=>null},now:f.now,
    rolesFor:p=>f.accounts.officeRolesFor(p),tenant:()=>tenantKey,appId:()=>appId,
    platforms:{employee,department:async()=> '测试部门'},logger:{warn(){}}});
  reads=0;
  const bad=event('bad');bad.header.tenant_key='another';
  f.offboarding.feishuEvent(bad);
  await reboot().tick();
  assert.equal(reads,0);
  f.offboarding.feishuEvent(event('first'));
  f.offboarding.feishuEvent(event('first'));
  assert.equal(await me(),'sales');
  await reboot().tick();
  assert.equal(reads,1);
  assert.equal(await me(),'sales');
  department='od_ops';unavailable=true;
  f.offboarding.feishuEvent(event('second'));
  await reboot().tick();
  assert.equal(reads,2);
  assert.equal(await me(),'sales');
  unavailable=false;
  f.advance(61000);
  await reboot().tick();
  assert.equal(reads,3);
  assert.equal(await me(),undefined);
  assert.equal(f.person('rep').status,'active');
  assert.equal(f.offboarding.list().items.length,0);
  department='od_sales';
  f.offboarding.feishuEvent(event('back'));
  await reboot().tick();
  assert.equal(f.accounts.officeRolesFor(f.person('rep')).sales,'sales');
  assert.equal(await me(),undefined);
  assert.equal((await f.signIn('rep','sales')).data.state,'ok');
});

test('在途的旧部门响应不能越过后到的调岗通知，员工主部门复核完成后不重复查询',async t=>{
  const old=Promise.withResolvers();
  let response={department_ids:['od_support'],status:{is_activated:true,is_resigned:false}},calls=0;
  const f=fixture(t,true,false,async()=>{calls++;return response});
  const admin=(await f.signIn('admin','company')).session;
  await f.request('admin/sales-policy',{departments:['od_sales'],version:0},admin);
  assert.equal((await f.signIn('joiner','sales')).data.state,'denied');
  const today=new Date(f.now()+8*3600000).toISOString().slice(0,10);
  f.storage.doc('office-directory-state').set('reconciled:'+tenantKey,{day:today,status:'ok'});
  const p=f.person('joiner');
  response=old.promise;
  const slow=f.offboarding.refreshProfile(p,{force:true});
  const event={header:{tenant_key:tenantKey,app_id:appId,event_type:'contact.user.updated_v3',event_id:'moved'},
    event:{object:{user_id:'joiner',department_ids:['od_sales']}}};
  f.offboarding.feishuEvent(event);
  old.resolve({department_ids:['od_sales'],status:{is_activated:true,is_resigned:false}});
  await slow;
  assert.equal(f.accounts.officeRolesFor(f.person('joiner')).sales,undefined);
  response={department_ids:['od_support'],status:{is_activated:true,is_resigned:false}};
  calls=0;
  await f.offboarding.tick();
  f.offboarding.feishuEvent(event);
  await f.offboarding.tick();
  assert.equal(calls,1);
  assert.equal(f.accounts.officeRolesFor(f.person('joiner')).sales,undefined);
});

test('迁档按原件和负责人版本一次授权，重复请求只返回进度，失效版本不能登记',async t=>{
  let f;
  const count=()=>f.storage.read(db=>db.prepare("SELECT count(*) n FROM people_events WHERE type='archive-claim-approval'").get().n);
  const service={automatic:()=>true,archiveState:()=>({status:'acl-review-needed',claimVersion:'v1',authorized:count()>0}),
    retryAcl:()=>assert.fail('自动模式由调度器处理')};
  f=fixture(t,true,false,null,service);
  const admin=(await f.signIn('admin','company')).session;
  await f.signIn('seller','sales');
  const owner=f.person('seller');
  f.storage.insertCustomer({id:'recover',name:'测试',tenantKey,owner:{id:owner.id},wecom:{corpId,memberId:'wx-seller'},events:[]});
  const approve=v=>f.request('admin/archive/retry',{customerId:'recover',approveMigration:true,claimVersion:v},admin);
  assert.equal((await approve('old')).status,409);
  assert.equal(count(),0);
  for(let i=0;i<2;i++)assert.equal((await (await approve('v1')).json()).archive.authorized,true);
  assert.equal(count(),1);
});

test('work account directory and retirement use sales super-admin session and independent switches', async t => {
  const env = {};
  const claim = { fetch: async url => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({errcode:0,access_token:'mock'});
    if (url.pathname.endsWith('/get_follow_user_list')) return Response.json({errcode:0,follow_user:['retire','unbound']});
    return Response.json({errcode:0,userid:url.searchParams.get('userid'),status:1,name:'企微姓名',alias:'企微别名'});
  } };
  const f = fixture(t,true,undefined,undefined,undefined,undefined,claim,undefined,env);
  const admin = (await f.signIn('admin','company')).session;
  const operator = (await f.signIn('operator','company')).session;
  await f.signIn('seller','sales');
  const employeeId = f.person('seller').id;
  const input = { corpId,userId:'retire',employeeId,reason:'voluntary_deprecated',note:'已核实' };
  f.accounts.directory.bind(employeeId,{corpId,userId:input.userId,name:'工作号'});
  const get = who => f.request('admin/wecom-directory',undefined,who);
  assert.equal((await get(admin)).status,404);
  env.DSH_SALES_WECOM_ACCOUNT_RETIRE='1';
  assert.equal((await get(operator)).status,403);
  const directory = await (await get(admin)).json();
  assert.equal(directory.syncEnabled,false);
  assert.ok(directory.items.some(r=>r.employeeId===employeeId));
  assert.equal((await f.request('admin/wecom-directory/sync',{},admin)).status,404);
  env.DSH_SALES_WECOM_DIRECTORY_SYNC='1';
  assert.equal((await f.request('admin/wecom-directory/sync',{},admin)).status,200);
  const row = (await (await get(admin)).json()).items.find(r=>r.userId==='unbound');
  assert.deepEqual([row.employeeId,row.liveName,row.liveAlias,row.directoryStatus],[null,'企微姓名','企微别名','active']);
  const path='admin/wecom-retirement/';
  assert.equal((await f.request(path+'preview',input,operator)).status,403);
  const p=await (await f.request(path+'preview',input,admin)).json();
  assert.ok(p.preview);
  assert.equal((await f.request(path+'confirm',{...input,preview:p.preview,acceptLastAccount:true},admin)).status,200);
  assert.equal(f.accounts.directory.bindingOwner(corpId,input.userId),undefined);
});
