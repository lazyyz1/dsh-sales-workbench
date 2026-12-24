import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesFeishuLogin } from '../sales-inbox/sales-feishu-login.mjs';
import { createBossBoardPluginService } from '../boss-board/service.mjs';
import { summaryDepartment } from '../boss-board/summary.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';

const tenantKey = 'tenant-summary', appId = 'cli_summary', proxyToken = 'p'.repeat(48);
const clientPath = '/api/boss-board/v1/summary';
const identity = userId => ({ tenantKey, appId, openId:'ou_'+userId, userId, name:'fixture-'+userId });
async function listen(server) {
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return 'http://127.0.0.1:' + server.address().port;
}
function close(server) {
  return new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); });
}

test('独立看板通过真实本机办公网关与 Core，模拟飞书登录、移岗、重登、撤权、退出全程不启动个人实例', async t => {
  const folder = mkdtempSync(join(tmpdir(),'local-office-summary-'));
  writeFileSync(join(folder,'sales-feishu-company.json'),JSON.stringify({tenantKey}));
  const storage = initializeWorkbench(folder);
  const office = { employeeRoles:{}, salesGovernance:{tenantKey} };
  const accounts = createSalesAccounts({ storage, office, tenantKey:()=>tenantKey });
  const add = (name,roles) => {
    const row = accounts.directory.login(identity(name),null,{unassigned:true});
    office.employeeRoles[row.id] = roles;
    return row.id;
  };
  const admin = add('chief',{sales:'admin'}), dual = add('dual',{sales:'sales',boss:'boss'});
  add('rep',{sales:'sales'});
  const cookieFor = name => accounts.loginCompanyFeishu(identity(name),{tenantKey}).headers.get('set-cookie').split(';')[0];
  const rep = cookieFor('rep'), chief = cookieFor('chief');
  let clock = Date.now(), calls=0, offline=false;
  const service = await startWorkbenchServer({ dataDir:folder, clock:{ now:()=>clock, setInterval, clearInterval },
    config:{port:0,proxyToken,prepareHost:false,syncDaemon:false,cloud:true,office,
      env:{DSH_SALES_CONFIG_KEY:'3c'.repeat(32),DSH_OFFICE_PUBLIC_ORIGIN:'https://office.invalid'},
      createFeishuLogin: opts=>({...createSalesFeishuLogin({...opts,getApp:()=>({id:appId,secret:'synthetic'}),renderQr:()=>''}),teamAppId:()=>appId})},
    fetch: async input=>{
      const path=new URL(input).pathname;
      if(path.endsWith('device_authorization')) return Response.json({device_code:'fake',verification_uri_complete:'https://accounts.feishu.cn/test'});
      if(path.endsWith('/oauth/token')) return Response.json({access_token:'offline'});
      if(path.endsWith('/user_info')) return Response.json({code:0,data:{tenant_key:tenantKey,open_id:'ou_dual',user_id:'dual',name:'fixture-dual'}});
      throw new Error('external requests disabled');
    } });
  const gateway = createOfficeGateway({ coreUrl:service.origin, coreProxyToken:proxyToken, standaloneBossBoard:true, publicHost:'office.invalid',
    fetchImpl: (url,init) => {
      assert.equal(new URL(url).origin,service.origin);
      if(offline) return Response.json({},{status:503});
      return fetch(url,init);
    }, pool:{ensure(){ calls++; throw Error('unexpected Harness'); }} });
  t.after(async()=>{await close(gateway);await service.stop();storage.close();rmSync(folder,{recursive:true,force:true});});
  const root=await listen(gateway);
  const send = (path,cookie='',body) => fetch(root+path,{method:body?'POST':'GET',redirect:'manual',
    headers:{cookie,origin:'https://office.invalid','content-type':'application/json'},...(body&&{body:JSON.stringify(body)})});
  const login = async()=>{
    const begin = await send('/office-api/login/start','',{plugin:'boss'});
    assert.equal(begin.status,200);
    clock+=6000;
    const poll=await send('/office-api/login/poll',begin.headers.getSetCookie()[0].split(';')[0],{flow:(await begin.json()).flow});
    const data=await poll.json();
    assert.equal(data.state,'ok',JSON.stringify(data));
    assert.equal(data.next.entry,'/boss-board');
    return poll.headers.getSetCookie().find(v=>v.startsWith('sales_workbench=')).split(';')[0];
  };
  const anonymous=await send('/boss-board?range=week');
  assert.equal(anonymous.status,302);
  assert.equal(anonymous.headers.get('location'),'/office-login?next=%2Fboss-board%3Frange%3Dweek');
  assert.equal((await send(clientPath)).status,401);
  for (const role of [rep,chief]) {
    for(const path of ['/boss-board','/boss-board-static/summary.js',clientPath]) assert.equal((await send(path,role)).status,403);
  }
  const first=await login();
  for (const path of ['/boss-board','/boss-board-static/summary.css','/boss-board-static/summary.js']) {
    const page=await send(path,first);
    assert.equal(page.status,200);
    assert.match(page.headers.get('cache-control'),/no-store/);
    if (path==='/boss-board') assert.match(await page.text(),/summary\.js/);
  }
  assert.equal((await send(clientPath,first,{})).status,405);
  assert.equal((await send(clientPath+'?focus=saPipeline',first)).status,400);
  assert.equal((await send(clientPath+'?range=week&range=month',first)).status,400);
  assert.equal((await fetch(service.origin+'/internal/boss-board/summary',{headers:{cookie:first}})).status,401);
  for (const range of ['today','week','month']) {
    const original=await (await fetch(service.origin+'/api/boss-board/v1?range='+range,{headers:{cookie:first}})).json();
    const result=await send(clientPath+'?range='+range,first);
    assert.equal(result.status,200);
    const data=await result.json();
    assert.equal(data.boardSummaryOnly,true);
    assert.deepEqual(data.period,original.period);
    const sales=data.departments.find(d=>d.department==='sales');
    assert.equal(sales.status,'ok');
    assert.ok(sales.metrics.length>0);
    assert.deepEqual(sales.metrics,summaryDepartment(original.departments.find(d=>d.department==='sales')).metrics);
    assert.doesNotMatch(JSON.stringify(data),/fixture-|personId|customerId|drilldown|bySales|byWecomAccount/);
  }
  offline=true;
  assert.equal((await send(clientPath,first)).status,503);
  assert.equal((await send('/boss-board',first)).status,503);
  offline=false;
  accounts.directory.manage(dual,admin,'disable');
  assert.equal((await send(clientPath,first)).status,403);
  const fresh=await login();
  const summary=await (await send(clientPath,fresh)).json();
  assert.equal(summary.boardSummaryOnly,true);
  assert.deepEqual(summary.departments.map(d=>d.department),['sales']);
  const coreGet=p=>fetch(service.origin+p,{headers:{cookie:fresh}});
  for(const path of ['/api/boss-board/v1','/api/boss-board/v1/departments/sales','/sales/team-api/boss-board','/sales/team-api/boss-board-sales']) {
    const response=await coreGet(path);
    assert.equal(response.status,200,path);
    const board=await response.json();
    assert.equal(board.boardSummaryOnly,true);
    assert.deepEqual(board.members,[]);
    assert.doesNotMatch(JSON.stringify(board),/fixture-|personId|customerId|drilldown|bySales|byWecomAccount/);
  }
  assert.equal((await coreGet('/sales/team-api/customers')).status,403);
  assert.equal((await coreGet('/api/boss-board/v1/departments/sales?focus=saPipeline')).status,403);
  delete office.employeeRoles[dual].boss;
  assert.equal((await send(clientPath,fresh)).status,403);
  assert.equal((await send('/office-logout',fresh)).status,302);
  assert.equal((await send(clientPath,fresh)).status,401);
  assert.equal(calls,0);
});

test('独立看板关闭时仍走原看板入口，不开放试点汇总接口',async t=>{
  let instances=0;
  const instance=createServer((req,res)=>res.end('original'));
  const url=new URL(await listen(instance));
  const gateway=createOfficeGateway({coreUrl:'http://127.0.0.1:3093',coreProxyToken:proxyToken,
    fetchImpl:async()=>Response.json({personId:'P-test',pluginRoles:{boss:'boss'},explicitBoard:true}),
    pool:{ensure(){instances++;return {port:Number(url.port),authCookie:'harness=local'};}}});
  t.after(async()=>{await close(gateway);await close(instance);});
  const root=await listen(gateway),headers={cookie:'sales_workbench=local'};
  assert.equal(await (await fetch(root+'/boss-board',{headers})).text(),'original');
  assert.equal((await fetch(root+clientPath,{headers})).status,404);
  assert.equal(instances,1);
});

test('汇总仅返回允许的数值，保留零值和缺数提示，不透传部门原文、姓名和链接',async()=>{
  const actor=actorContext('boss','boss',()=>true,{tenantId:tenantKey});
  const payload={status:'ok',members:[{name:'private'}],alerts:[{label:'private'}],sections:[{rows:[{customerId:'private'}]}],
    metrics:[{metricId:'sales.newLeads',value:0,label:'private',unit:'private',note:'部分日期没有数据'},
      {metricId:'forbidden',value:77},{metricId:'sales.focus',value:'private'}],
    acquisitions:{held:5,private:'private'},v2Summary:{saOverdue:1,other:'private'}};
  const host={resolveTeamActor:()=>actor,readSalesBoard:()=>payload,departments:[
    {id:'hr',read:()=>({status:'ok',metrics:[{metricId:'hr.headcount',value:8,label:'private'},{metricId:'hr.salary',value:999}]})}]};
  const service=createBossBoardPluginService({getHost:()=>host});
  const result=await (await service.handleWeb(new Request('https://office.invalid'+clientPath))).json();
  assert.doesNotMatch(JSON.stringify(result),/private|forbidden|salary|customerId|drilldown/);
  const [sales,hr]=result.departments;
  assert.equal(hr.metrics[0].value,8);
  assert.equal(sales.metrics[0].value,0);
  assert.equal(sales.metrics[0].missing,true);
  assert.equal(sales.metrics[1].value,null);
  assert.deepEqual(summaryDepartment(sales),sales);
});

test('汇总计算中撤销授权，发送响应前复核，不能继续返回旧统计',async()=>{
  let revoked=false;
  const actor=actorContext('boss','boss',()=>{
    if(revoked) throw Object.assign(new Error('已撤销'),{status:403});
  },{tenantId:tenantKey});
  const host={resolveTeamActor:()=>actor,readSalesBoard:()=>{
    revoked=true;
    return {status:'ok',metrics:[{metricId:'sales.newLeads',value:873498}]};
  }};
  const service=createBossBoardPluginService({getHost:()=>host});
  const response=await service.handleWeb(new Request('https://office.invalid'+clientPath));
  assert.equal(response.status,403);
  assert.doesNotMatch(await response.text(),/873498/);
});
