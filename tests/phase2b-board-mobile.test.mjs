import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createMobileBossRoutes } from '../sales-inbox/modules/mobile-api/boss-radar.mjs';
import { bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import { createSession } from '../mobile-client/src/session.js';
import { fixture as coreFixture } from './fixtures/b1-mobile.mjs';
import { createBossBoardPluginService } from '../boss-board/service.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';

const origin = 'https://phase2b.example', root = '/sales/m-api/auth/', mobileBoard = '/sales/m-api/boss/board';
const tenantKey = 'fixture-tenant', appId = 'cli_board';
const identity = { appId, tenantKey, userId:'seller', openId:'ou_seller', name:'甲' };
const member = { corpId:'wwSynthetic', userId:'first' };
function fixture(t, pilot = true) {
  const folder = mkdtempSync(join(tmpdir(), 'phase2b-board-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, {recursive:true,force:true}); });
  const now = () => Date.parse('2026-12-24T01:00:00Z');
  const company = { tenantKey };
  const office = { employeeRoles:{}, salesGovernance:{ tenantKey }, singleReception: { enabled:pilot, employeeIds:[] } };
  const accounts = createSalesAccounts({storage,now,office,tenantKey:()=>company.tenantKey});
  const directory = accounts.directory;
  const {id} = directory.login(identity,null,{unassigned:true});
  const admin = directory.login({...identity,userId:'admin',openId:'ou_admin',name:'乙'},null,{unassigned:true});
  office.employeeRoles[id] = { sales:'sales', boss:'boss' };
  office.employeeRoles[admin.id] = { sales:'admin' };
  office.singleReception.employeeIds.push(id);
  const sessions = createMobileSessions({storage,accounts,now});
  const profile = { open_id:identity.openId, user_id:identity.userId, name:identity.name, tenant_key:tenantKey };
  const mobile = createMobileAuthRoutes({storage,accounts,now,companyIdentity:()=>company,
    settings:{appId,appSecret:'synthetic',mobileRedirect:origin+root+'feishu/callback'},
    refreshSalesProfile: async candidate => assert.equal(candidate.id,id),
    fetchImpl: async url => {
      assert.equal(storage.read(db=>db.isTransaction),false);
      if (url.endsWith('/oauth/token')) return Response.json({code:0,access_token:'fixture'});
      if (url.endsWith('/user_info')) return Response.json({code:0,data:profile});
      throw new Error('No external calls in fixture');
    }});
  const routes = new Map([...mobile.handlers,...createMobileBossRoutes({storage,mobileAuth:mobile.mobileAuth,
    explicitBoss:i=>office.employeeRoles[i]?.boss==='boss',now,readBoard:()=>({
      status:'ok', metrics:[{metricId:'sales.newLeads',value:9,label:'secret-name',note:'secret-note'}],
      acquisitions:{daily:2,details:['secret']}, alerts:[{id:'alert',label:'secret-alert'}], members:[{personId:'secret-employee'}],
      sections:[{name:'secret'}],v2Summary:{saOverdue:4,byWecomAccount:[{name:'secret-person'}]}
    })})]);
  const request = (path, token, body, cookie) => new Request(origin+path,{method:body?'POST':'GET',
    headers:{...(token&&{authorization:'Bearer '+token}),...(cookie&&{cookie}),'content-type':'application/json'},
    ...(body&&{body:JSON.stringify(body)})});
  const http = (path, token, body, cookie) => routes.get(new URL(path,origin).pathname)(request(path, token, body, cookie));
  const begin = async (purpose='boss', extra={}) => {
    const res=await http(root+'feishu/start?'+new URLSearchParams({purpose,next:'/sales/m/c/original?from=boss',...extra}));
    assert.equal(res.status,302);
    return {state:new URL(res.headers.get('location')).searchParams.get('state'),cookie:res.headers.get('set-cookie').split(';')[0]};
  };
  const finish = ({state,cookie})=>http(root+'feishu/callback?'+new URLSearchParams({state,code:'fixture'}),null,null,cookie);
  const code = async (purpose='boss') => {
    const res=await finish(await begin(purpose));
    assert.equal(res.status,303);
    const u=new URL(res.headers.get('location'),origin);
    if(directory.get(id).sales_removed) assert.equal(u.pathname,'/sales/m/boss');
    return u.searchParams.get('code');
  };
  const exchange=code=>http(root+'exchange',null,{code});
  const login=async purpose=>{
    const res=await exchange(await code(purpose));
    assert.equal(res.status,200);
    return res.json();
  };
  const pc=()=>{
    const cookie=accounts.loginCompanyFeishu(identity,company).headers.get('set-cookie').split(';')[0];
    const session=accounts.teamSession(cookie,appId,tenantKey);
    return { session, issue:()=>mobile.issuePcSession(session,cookie.split('=')[1]) };
  };
  const remove=()=>directory.manage(id,admin.id,'disable');
  const restore=()=>directory.manage(id,admin.id,'enable');
  const auth=(token,path=bossSalesPath,body)=>mobile.mobileAuth(request(path,token,body));
  return {now,storage,accounts,directory,admin,office,id,company,profile,sessions,mobile,begin,finish,code,exchange,login,pc,remove,restore,auth,http};
}

for (const pilot of [false,true]) test('2B-1 双岗移出销售，全部旧票失效，重登只能查看汇总，试点 '+pilot, async t=>{
  const f=fixture(t,pilot);
  f.directory.bind(f.id,member);
  const sales=await f.login('workbench');
  assert.equal(sales.sessionKind,'sales_wecom');
  const original=await f.login(), pending=await f.code(), flow=await f.begin();
  const pc=f.pc(), derived=pc.issue();
  f.remove();
  for(const {token} of [sales,original,derived]) assert.throws(()=>f.auth(token),e=>[401,403].includes(e.status));
  assert.throws(()=>pc.issue(),e=>[401,403].includes(e.status));
  assert.equal((await f.exchange(pending)).status,403);
  assert.equal((await f.exchange(pending)).status,401);
  assert.equal((await f.finish(flow)).status,403);
  f.storage.doc('office-sales-departments').set(tenantKey,{version:1,departments:['od-fixture']});
  for(const grant of [await f.login('workbench'), await f.login('boss'),f.pc().issue()]){
    assert.equal(grant.sessionKind,'boss_feishu');
    assert.equal(grant.boardSummaryOnly,true);
    const {actor,session}=f.auth(grant.token);
    assert.equal(session.bindingId,null);
    assert.deepEqual(actor.permissions.slice().sort(),['boss:board','sales:board:read']);
    assert.equal(actor.boardSummaryOnly,true);
    assert.equal(actor.scopeOf('customers:read'),undefined);
    assert.equal(actor.assertCurrent(),f.id);
    for(const [path,body] of [
      ['/sales/m-api/customers?scope=all'],['/sales/m-api/customers?focus=saPipeline'],
      ['/sales/m-api/customers/test'],['/sales/m-api/customers/test/evidence'],
      ['/sales/m-api/customers/test/screenshot-media'],['/sales/m-api/customers/test/recording-media'],
      ['/sales/m-api/customers/test/quick-note',{}],['/sales/m-api/coach/chat',{}],
      ['/sales/m-api/redline/alerts'],['/sales/m-api/wecom-accounts'],['/sales/m-api/boss/radar',{}],
      [bossSalesPath+'?focus=saPipeline'],[bossSalesPath,{}],
    ])assert.throws(()=>f.auth(grant.token,path,body),{status:403,code:'MOBILE_SCOPE_FORBIDDEN'});
    const report=await f.http(mobileBoard+'?range=week',grant.token);
    assert.equal(report.status,200);
    const data=await report.json();
    assert.equal(data.boardSummaryOnly,true);
    assert.equal(data.range,'week');
    assert.equal(data.metrics[0].value,9);
    assert.equal(data.acquisitions.daily,2);
    assert.equal(data.v2Summary.saOverdue,4);
    assert.equal(data.handled,undefined);
    assert.doesNotMatch(JSON.stringify(data),/secret/);
    await assert.rejects(f.http('/sales/m-api/boss/radar',grant.token,{action:'mark',id:'alert'}), {status:403});
    assert.equal(f.storage.doc('boss-radar-handled').get(tenantKey),undefined);
  }
});

test('2B-1 卸下老板、变更租户、确认离职后重新复核，不能续用或兑换', async t=>{
  const f=fixture(t);
  f.remove();
  const {token}=await f.login(), {actor}=f.auth(token), code=await f.code();
  f.company.tenantKey='other';
  assert.throws(()=>f.auth(token),{status:403});
  f.company.tenantKey=tenantKey;
  delete f.office.employeeRoles[f.id].boss;
  assert.throws(()=>f.auth(token),{status:403});
  assert.throws(()=>actor.assertCurrent(),{status:403});
  assert.equal((await f.exchange(code)).status,403);
  assert.equal((await f.finish(await f.begin())).status,403);
  f.office.employeeRoles[f.id].boss='boss';
  const fresh=await f.login();
  f.directory.offboard(f.id,null,'offboarding-revoke',{source:'feishu-event'});
  assert.throws(()=>f.auth(fresh.token),e=>[401,403].includes(e.status));
  assert.equal((await f.finish(await f.begin())).status,403);
});

test('2B-1 电脑派生票随父会话登出失效，恢复销售岗位不能把汇总票升级为普通看板票',async t=>{
  const f=fixture(t);
  f.remove();
  const parent=f.pc(), pc=parent.issue(), {token}=await f.login(), next=await f.code();
  f.accounts.logout(parent.session);
  assert.throws(()=>f.auth(pc.token),{status:401});
  assert.equal(f.auth(token).actor.boardSummaryOnly,true);
  f.restore();
  assert.throws(()=>f.auth(token),{status:403});
  assert.equal((await f.exchange(next)).status,403);
  const normal=await f.login();
  assert.equal(normal.boardSummaryOnly,undefined);
  assert.ok(f.auth(normal.token,'/sales/m-api/customers?focus=saPipeline').actor.permissions.includes('customers:read'));
});

test('2B-1 仅人事、旧主管、旧 admin、普通销售及兼容映射不得获得移岗后的老板汇总',async t=>{
  const f=fixture(t);
  f.remove();
  for(const trial of [{boss:'hr'},{sales:'manager'},{sales:'admin'},{sales:'sales'},{}]){
    f.office.employeeRoles[f.id]=trial;
    assert.equal((await f.finish(await f.begin('boss'))).status,403);
    assert.equal((await f.finish(await f.begin('workbench'))).status,403);
    assert.throws(()=>f.sessions.issue(f.id,{sessionKind:'boss_feishu'}),{status:403});
  }
  f.office.feishuRoles={ [tenantKey]:{seller:{boss:'boss'}} };
  delete f.office.salesGovernance;
  assert.equal((await f.finish(await f.begin())).status,403);
  const ticket=f.mobile.issueBindTicket({...member,next:'/sales/m/'});
  assert.equal((await f.finish(await f.begin('bind',{ticket}))).status,403);
  assert.deepEqual(f.directory.wecomAccounts(f.id),[]);
});

test('2B-1 纯老板保持原专用下钻，移出后的只读标记由服务端换票，前端续存该范围',async t=>{
  const f=fixture(t);
  f.office.employeeRoles[f.id]={boss:'boss'};
  const regular=await f.login();
  assert.equal(regular.boardSummaryOnly,undefined);
  assert.equal(f.auth(regular.token,'/sales/m-api/customers?focus=saPipeline').person.id,f.id);
  f.remove();
  const restricted=await f.login();
  const values=new Map();
  let clock = f.now();
  const cache=createSession({getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}, () => clock);
  cache.save(restricted);
  assert.equal(cache.read().boardSummaryOnly,true);
  cache.save(regular);
  assert.equal(cache.read().boardSummaryOnly,undefined);
  clock = regular.expiresAt - 1;
  assert.equal(cache.read().token,regular.token);
  clock++;
  assert.equal(cache.read(),null);
  assert.equal(values.size,0);
  assert.throws(()=>cache.save(regular),/已到期/);
});

test('2B-1 核心接入和独立看板均只返回经营数字，真实路由拦截明细、媒体、军师和写入', async t=>{
  const f=coreFixture(t);
  f.customer('privateCustomer',f.seller,{ name:'仅用于断言的客户姓名' });
  const original=f.sessions.issue(f.boss.id,{sessionKind:'boss_feishu'});
  f.directory.manage(f.boss.id,f.admin.id,'disable');
  const current=f.sessions.issue(f.boss.id,{sessionKind:'boss_feishu'});
  const board=createBossBoardPluginService({getHost:()=>f.core.bossBoardHost,now:f.now});
  const request=(path,token,body)=>new Request(origin+path,{method:body?'POST':'GET',
    headers:{ authorization:'Bearer '+token, 'content-type':'application/json' }, ...(body&&{body:JSON.stringify(body)})});
  assert.equal((await board.handleWeb(request(bossSalesPath,original.token))).status,403);
  const call=async(path,body)=>{
    const req=request('/sales/m-api/'+path,current.token,body);
    return f.core.routes.get(routeFor(new URL(req.url).pathname).path)(req);
  };
  for(const res of [await board.handleWeb(request(bossSalesPath+'?range=week',current.token)), await call('boss/board?range=week')]){
    assert.equal(res.status,200);
    const report=await res.json();
    assert.equal(report.boardSummaryOnly,true);
    assert.equal(report.range,'week');
    assert.deepEqual(report.members,[]);
    assert.deepEqual(report.alerts,[]);
    assert.ok(report.metrics.length>0);
    assert.doesNotMatch(JSON.stringify(report),/privateCustomer|仅用于断言的客户姓名|ownerId|personId|byWecomAccount|externalId/);
  }
  for (const [path,body] of [
    ['customers?focus=saPipeline'],['customers?scope=all'],['customers/privateCustomer'],
    ['customers/privateCustomer/evidence'],['customers/privateCustomer/recording-media'],
    ['customers/privateCustomer/screenshot-media'],['customers/privateCustomer/quick-note',{}],
    ['coach/chat',{}],['coach/conversations'],['redline/alerts'],['wecom-accounts'],['boss/radar',{action:'mark',id:'test'}],
  ]) {
    const status=await call(path,body).then(r=>r.status,e=>e.status);
    assert.equal(status,403,path);
  }
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM customer_view_audit').get().n),0);
});
