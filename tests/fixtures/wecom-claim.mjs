import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { createWeComLogin } from '../../sales-inbox/sales-wecom-login.mjs';
import { createOfficeApi } from '../../sales-inbox/core/office-api.mjs';
import { createClaimOrders } from '../../sales-inbox/core/wecom-claim-orders.mjs';
import { auditPerson } from '../../sales-inbox/people.mjs';
import { weComCustomerId } from '../../sales-inbox/customer-keys.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';
import { scanFixture } from './claim-m1.mjs';

export const ref = ({id,version}) => ({id,version});

export function fixture(t, count = 2, userId = 'inventory') {
  const folder = mkdtempSync(join(tmpdir(),'p3-claim-'));
  const tenantKey = 'tenant-claim', corpId = 'wwClaim', appId = 'cli_test';
  const tenant = ()=>tenantKey, corp = ()=>corpId;
  const config = ()=>({corpId,secret:'fixture',agentId:'1000001',enabled:true,redirectUrl:'https://sales.example/sales/wecom-return'});
  const office = {employeeRoles:{}};
  const env = {DSH_SALES_WECOM_PREAUTHORIZED_CLAIM:'1'};
  let clock = Date.parse('2026-12-29T01:00:00Z');
  const now = ()=>clock;
  const file = join(folder,'intake-master.sqlite');
  const f = {env,office,now,folder,file,corpId,userId,tenantKey,advance:ms=>{clock+=ms},calls:[],profile:{corpId,userId,name:'工作号'}};
  const fetchImpl = async url=>{
    assert.equal(f.storage.read(db=>db.isTransaction),false);
    const {pathname,searchParams} = new URL(url);
    f.calls.push(pathname);
    if (pathname.endsWith('/gettoken')) return Response.json({errcode:0,access_token:'fixture',expires_in:7200});
    if (pathname.endsWith('/getuserinfo')) return Response.json({errcode:0,userid:searchParams.get('code')});
    if (pathname.endsWith('/user/get')) return Response.json({errcode:0,userid:searchParams.get('userid'),name:'工作号'});
    assert.ok(pathname.endsWith('/externalcontact/get'));
    const id=searchParams.get('external_userid');
    if (f.fail===id) throw Error('unavailable');
    if (searchParams.has('cursor')) return Response.json({errcode:0,follow_user:f.second===id?[{userid:'another'}]:[]});
    return Response.json({errcode:0,external_contact:{external_userid:id},next_cursor:'next',
      follow_user:[{userid:userId,createtime:Date.parse('2026-12-29T01:00:00Z')/1000}]});
  };
  function restart() {
    f.storage?.close();
    const storage = initializeWorkbench(folder);
    const accounts = createSalesAccounts({storage,now,office,tenantKey:tenant,claimDatabase:()=>f.down?null:file});
    const wecomLogin = createWeComLogin({accounts,getConfig:config,now,fetchImpl});
    const api = createOfficeApi({storage,accounts,wecomLogin,wecomLoginConfig:config,readSyncConfig:config,
      feishuLogin:{teamAppId:()=>appId},claimFetch:fetchImpl,officeConfig:office,companyIdentity:()=>({tenantKey}),now,env});
    const orders = createClaimOrders({storage,accounts,tenant,corp,office,salesRole:p=>accounts.officeRolesFor(p).sales,
      audit:auditPerson,readSyncConfig:config,fetchImpl,now,env});
    Object.assign(f,{storage,accounts,directory:accounts.directory,wecomLogin,api,orders});
  }
  restart();
  t.after(()=>{f.storage.close();rmSync(folder,{recursive:true,force:true})});
  function login(name,sales) {
    const res = f.accounts.loginCompanyFeishu({userId:name,tenantKey,appId,openId:'ou_'+name,name},{tenantKey},true);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const session = f.accounts.teamSession(cookie,appId,tenantKey);
    const id = session.person.id;
    office.employeeRoles[id] = {sales};
    return {id,name,sales,session,cookie};
  }
  const admin=login('chief','admin'), target=login('seller','sales'), other=login('other','sales');
  function relogin() {
    for (const who of [admin,target,other]) Object.assign(who,login(who.name,who.sales));
  }
  const slot=f.directory.leadOwner(corpId,userId,'库存号');
  const ids = [], id=external=>weComCustomerId(corpId,external);
  function add(external) {
    ids.push(external);
    f.storage.insertCustomer({id:id(external),name:external,tenantKey,owner:slot,events:[],crmV2:{stage:'new'},
      wecom:{corpId,memberId:userId,externalId:external}});
  }
  const scan=(partial=false,extra={})=>scanFixture(folder,corpId,{[userId]:ids,...extra},now,new Set(partial?['invisible']:[]));
  for(let i=0;i<count;i++) add('x'+i);
  scan();
  const request=(path,body,who=admin)=>f.api.handle(new Request('https://office.example/office-api/'+path,{
    method:body===undefined?'GET':'POST',headers:{cookie:who.cookie,origin:'https://office.example','content-type':'application/json'},
    body:JSON.stringify(body)}));
  async function call(path,body,who=admin,status=200) {
    const res=await request(path,body,who);
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  }
  const action=(name,body,who,status)=>call('admin/wecom-claims/'+name,body,who,status);
  const input={employeeId:target.id,userId};
  const prepare=()=>action('prepare',input);
  const authorize=async()=>action('authorize',ref(await prepare()));
  const bind=o=>f.orders.bind(target.session,f.orders.start(target.session,ref(o)),f.profile);
  async function callback(o,code=userId,kind='claim',who=target) {
    const start=await request('wecom/start',{[kind]:ref(o)},who);
    const data=await start.json();
    assert.equal(start.status,200,JSON.stringify(data));
    const proof=start.headers.get('set-cookie').split(';')[0];
    const url=new URL(config().redirectUrl);
    url.search=new URLSearchParams({code,state:new URL(data.url).searchParams.get('state')});
    const ticket=new URL((await f.wecomLogin.officeCallback(url)).headers.get('location'));
    return cookie=>request('wecom/finish'+ticket.search,undefined,{cookie:cookie??who.cookie+'; '+proof});
  }
  const order=o=>f.storage.doc('wecom-claim-orders').get(o.id);
  return Object.assign(f,{restart,relogin,admin,target,other,slot,ids,id,add,scan,request,call,action,input,prepare,authorize,bind,callback,order});
}
