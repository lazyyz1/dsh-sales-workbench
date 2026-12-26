import { request } from 'node:http';
import { desktopSalesRoute } from '../sales-inbox/sales-team-gateway.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { summaryDepartment } from '../sales-inbox/platform/board-summary.mjs';
import { summaryDepartment as packaged } from '../boss-board/summary.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const startAt = Date.parse('2026-12-24T13:59:00Z');
const summaryPath = '/api/boss-board/v1/summary';
const settings = { intakeMaster:feed(), standaloneBossBoard:true, startAt, salesBoss:true, cohortEnabled:true };
const sales = data => data.departments.find(row => row.department === 'sales');

async function read(f, role = 'admin', range = 'today') {
  const response = await f.send(summaryPath + '?range=' + range, f.cookies[role]);
  assert.equal(response.status, 200);
  return sales(await response.json());
}

async function batch(f) {
  await f.poll();
  const after='2026-12-24T01:30:00Z', before='2026-12-21T07:00:00Z';
  for (const key of ['mine','mine2','peer','restricted']) {
    const events = key === 'restricted' ? [] : [{id:'internal-'+key, type:key === 'mine2' ? 'attempt' : 'follow',
      source:'note',at:after,recordedAt:after,occurredAt:key === 'peer' ? before : after,text:'hidden-note'}];
    f.storage.updateCustomer(f.ids[key], lead => ({...lead,enteredAt:'2026-12-23T06:00:00Z',events,wecom:{...lead.wecom,addWay:1}}));
  }
}

test('P0.5-D 仅本实例精确开启时提示电脑销售会话，独立于本人核对名单和老板会话', async t => {
  const off = await createSalesFixture(t, { reviewEnabled:true, reviewEmployees:p=>p.seller });
  const on = await createSalesFixture(t, { materialReviewUi:'1', salesBoss:true, reviewEnabled:true, reviewEmployees:p=>p.seller });
  const invalid = await createSalesFixture(t, { materialReviewUi:'true' });
  const legacy = await off.issue();
  assert.equal(legacy.cohortReviewFor, off.people.seller);
  assert.equal(Object.hasOwn(legacy, 'materialReviewUi'), false);
  assert.equal(Object.hasOwn(await invalid.issue(), 'materialReviewUi'), false);
  const bound = await on.issue();
  assert.equal(bound.sessionKind, 'sales_wecom');
  assert.equal(bound.cohortReviewFor, on.people.seller);
  assert.equal(bound.materialReviewUi, true);
  const unbound = await on.issue(on.cookies.unbound);
  assert.equal(unbound.sessionKind, 'sales_pc');
  assert.equal(unbound.materialReviewUi, true);
  assert.equal(Object.hasOwn(unbound, 'cohortReviewFor'), false);
  const boss = await on.issue(on.cookies.admin);
  assert.equal(boss.sessionKind, 'boss_feishu');
  assert.equal(Object.hasOwn(boss, 'materialReviewUi'), false);
});

test('P0.5-E 多份 MD 仅本实例严格开启的电脑销售票可见，与材料核对和本人名单独立', async t => {
  const on = await createSalesFixture(t, { mdBatch:'1', salesBoss:true });
  for (const mdBatch of [undefined, 'true', ' 1', 1]) {
    const other = await createSalesFixture(t, { mdBatch, materialReviewUi:'1', reviewEnabled:true, reviewEmployees:p=>p.seller });
    const ticket = await other.issue();
    assert.equal(ticket.materialReviewUi, true);
    assert.equal(ticket.cohortReviewFor, other.people.seller);
    assert.equal(Object.hasOwn(ticket, 'mdBatch'), false);
  }
  for (const [role, kind] of [['seller','sales_wecom'], ['unbound','sales_pc'], ['admin','boss_feishu']]) {
    const ticket = await on.issue(on.cookies[role]);
    assert.equal(ticket.sessionKind, kind);
    assert.equal(Object.hasOwn(ticket, 'materialReviewUi'), false);
    assert.equal(Object.hasOwn(ticket, 'cohortReviewFor'), false);
    if (role === 'admin') assert.equal(Object.hasOwn(ticket, 'mdBatch'), false);
    else assert.equal(ticket.mdBatch, true);
  }
  const all = await createSalesFixture(t, { mdBatch:'1', materialReviewUi:'1', reviewEnabled:true, reviewEmployees:p=>p.seller });
  const ticket = await all.issue();
  assert.deepEqual([ticket.mdBatch,ticket.materialReviewUi,ticket.cohortReviewFor],[true,true,all.people.seller]);
});

test('4A 独立看板经网关到 Core：同批四类互斥，跟进后重算，22 点换批，权限和旧视图保持隔离',async t => {
  const f = await createSalesFixture(t, settings);
  await batch(f);
  assert.equal((await (await requestFor(f))()).status,404);
  assert.equal((await f.issue()).cohortReviewFor,undefined);
  const original = f.storage.listCustomers();
  const first = await read(f);
  assert.equal(first.status, 'ok');
  assert.deepEqual(Object.keys(first.operations).sort(),['firstContacted','saOverdue']);
  assert.equal(first.operations.saOverdue,first.v2Summary.saOverdue);
  const c = first.cohort;
  assert.equal(c?.date,'2026-12-23',JSON.stringify(c));
  assert.deepEqual([c.total,c.followed,c.attemptOnly,c.timePending,c.noEvidence],[4,1,1,1,1]);
  assert.equal(c.restricted,1);
  assert.equal(c.actionable,1);
  assert.doesNotMatch(JSON.stringify(first),/hidden-note|WECOM-|personId|林校长|沈岚|employeeId|31415/);
  assert.equal((await read(f,'boss')).cohort,undefined);
  for (const range of ['week','month']) assert.equal((await read(f,'admin',range)).cohort,undefined);
  assert.equal((await f.send(summaryPath,f.cookies.seller)).status,403);
  assert.equal((await f.send(summaryPath+'?date=2026-12-23',f.cookies.admin)).status,400);
  assert.deepEqual(f.storage.listCustomers(),original);
  const id=f.ids.mine2;
  const response=await f.send('/sales/m-api/customers/'+id+'/quick-note',f.cookies.seller,
    {text:'确认跟进安排',version:f.storage.getCustomer(id).version,idempotencyKey:'phase4a-note'},
    {token:(await f.issue()).token});
  assert.equal(response.status,200,await response.text());
  const next=(await read(f)).cohort;
  assert.deepEqual([next.total,next.followed,next.attemptOnly,next.actionable],[4,2,0,0]);
  f.advance(60_000);
  const closed=(await read(f)).cohort;
  assert.equal(closed?.date,'2026-12-24', JSON.stringify(closed));
  assert.equal(closed?.window.end,'2026-12-24T14:00:00.000Z');
  assert.equal(f.stats.harness,0);
  assert.equal(f.stats.external,0);
});

test('4A 默认关闭，原汇总字段和原登录方式不变',async t=>{
  const f=await createSalesFixture(t,{...settings,cohortEnabled:false});
  await batch(f);
  const result = await read(f);
  assert.equal(Object.hasOwn(result,'cohort'),false);
  assert.equal(Object.hasOwn(result,'operations'),false);
});

test('4A 双重投影只保留受控计数，时间错误、负数、分母不符均不输出误导性数字',()=>{
  const value={schemaVersion:1,status:'partial',asOf:new Date(startAt).toISOString(),date:'2026-12-23',
    window:{start:'2026-12-22T14:00:00.000Z',end:'2026-12-23T14:00:00.000Z',privateText:'hidden'},
    total:4,first:1,unknownFirst:0,followed:1,attemptOnly:1,timePending:1,noEvidence:1,actionable:1,
    restricted:1,closed:0,outOfPool:0,unassigned:0,transferred:1,privateText:'hidden'};
  const src={department:'sales',status:'ok',asOf:value.asOf,range:'today',cohort:value};
  const result=packaged(summaryDepartment(src));
  assert.equal(result.cohort.status,'partial');
  assert.doesNotMatch(JSON.stringify(result),/hidden|privateText/);
  for (const bad of [{followed:3},{asOf:'2026-12-26T09:00:00Z'},{total:-1},{transferred:5},{actionable:4},{date:'2026-12-22'}]) {
    assert.deepEqual(summaryDepartment({...src,cohort:{...value,...bad}}).cohort,{schemaVersion:1,status:'unavailable'});
  }
  for (const changed of [{department:'hr'},{department:'foreign'},{status:'forbidden'},{range:'week'}])
    assert.equal(summaryDepartment({...src,...changed}).cohort,undefined);
});


test('P1-A 独立网关精确放行本人材料 GET，电脑父会话、岗位、名单与开关逐次复核', async t => {
  const path = '/sales/m-api/material-focus/mine';
  assert.equal(desktopSalesRoute(path,'GET').mobile, true);
  assert.equal(desktopSalesRoute(path,'POST'), null);
  assert.equal(desktopSalesRoute(path+'/extra','GET'), null);
  const f = await createSalesFixture(t, { salesBoss:true });
  const { sourceEnv:env, cookies } = f;
  const focus = (token, cookie = cookies.seller, suffix = '') => f.send(path + suffix, cookie, undefined, {token});
  const off = await f.issue();
  assert.equal(Object.hasOwn(off,'materialFocus'), false);
  assert.equal((await focus(off.token)).status, 404);
  env.DSH_SALES_MATERIAL_FOCUS = '1';
  for (const role of ['seller','unbound','admin']) {
    const ticket = await f.issue(cookies[role]);
    const boss = role === 'admin';
    assert.equal(ticket.materialFocus, boss ? undefined : true);
    assert.equal(ticket.cohortReviewFor, undefined);
    const res = await focus(ticket.token, cookies[role]);
    assert.equal(res.status, boss ? 403 : 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    if (boss) assert.equal((await res.json()).code, 'MOBILE_SCOPE_FORBIDDEN');
    else assert.equal((await res.json()).counts.total, 0);
  }
  const {token} = await f.issue();
  for (const res of [await focus(f.mobileToken()), await focus(token,cookies.peer)]) {
    assert.equal(res.status,403);
    assert.equal((await res.json()).code,'MOBILE_SCOPE_FORBIDDEN');
  }
  const bad = await focus(token,cookies.seller,'?ownerId=');
  assert.equal((await f.send(path,cookies.seller,{}, {token})).status,405);
  assert.equal(await new Promise((resolve,reject) => {
    const req = request(new URL(path,f.root), { method:'GET',headers:{'content-length':2} }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error',reject);
    req.end('{}');
  }),400);
  assert.equal(bad.status,400);
  assert.equal((await bad.json()).code,'INVALID_ARGUMENT');
  for (const list of ['', f.people.seller + ',wrong', f.people.peer]) {
    env.DSH_SALES_MATERIAL_FOCUS_EMPLOYEES = list;
    assert.equal((await focus(token)).status,404);
    assert.equal(Object.hasOwn(await f.issue(),'materialFocus'),false);
  }
  env.DSH_SALES_MATERIAL_FOCUS_EMPLOYEES = f.people.seller;
  assert.equal((await focus(token)).status,200);
  env.DSH_SALES_MATERIAL_FOCUS = '0';
  assert.equal((await focus(token)).status,404);
  env.DSH_SALES_MATERIAL_FOCUS = '1';
  f.revoke();
  assert.ok([401,403].includes((await focus(token)).status));
});

const minePath='/sales/m-api/customers/cohort-review/mine';
async function requestFor(f,role='seller') {
  const cookie=f.cookies[role], {token}=await f.issue(cookie);
  return (suffix='',params={})=>f.send(minePath+suffix,cookie,undefined,{token,...params});
}
async function review(send) {
  const response=await send();
  const text=await response.text();
  assert.equal(response.status,200,text);
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  return JSON.parse(text);
}

test('本人核对只认电脑销售父会话，拒绝越权、参数、失效旧票和未放行人员',async t=>{
  const f=await createSalesFixture(t,{...settings,reviewEnabled:true,reviewEmployees:p=>p.seller+','+p.unbound});
  await batch(f);
  assert.equal((await f.issue()).cohortReviewFor,f.people.seller);
  assert.equal((await f.issue(f.cookies.unbound)).cohortReviewFor,f.people.unbound);
  assert.equal((await f.issue(f.cookies.peer)).cohortReviewFor,undefined);
  const send=await requestFor(f);
  for (const key of ['ownerId','scope','tenant','date','asOf','other']) {
    const r=await send('?'+key+'=all');
    assert.equal(r.status,400);
    assert.equal((await r.json()).code,'INVALID_ARGUMENT');
  }
  assert.equal((await f.send(minePath)).status,401);
  assert.equal((await send('',{token:f.mobileToken()})).status,403);
  assert.equal((await (await requestFor(f,'peer'))()).status,404);
  assert.equal((await review(await requestFor(f,'unbound'))).actionable,0);
  assert.equal((await send('',{method:'POST'})).status,405);
  assert.equal(desktopSalesRoute(minePath,'GET').mobile,true);
  assert.equal(desktopSalesRoute(minePath+'/other','GET'),null);
  assert.equal(desktopSalesRoute('/sales/m-api/customers/cohort-review','GET').mobile,true);
  const status=await new Promise((resolve,reject)=>{
    const req=request(new URL(minePath,f.root),{method:'GET',headers:{'content-length':2}},res=>{
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error',reject);
    req.end('{}');
  });
  assert.equal(status,400);
  f.offline(true);
  assert.equal((await send()).status,503);
  f.offline(false);
  assert.equal((await send('',{headers:{'x-sales-employee-id':f.people.peer}})).status,403);
  f.revoke();
  assert.ok([401,403].includes((await send()).status));
});

test('本人核对独立于老板开关，覆盖不全、暂停、失联或已知积压不能报零',async t=>{
  const intakeMaster=feed();
  const f=await createSalesFixture(t,{...settings,startAt:startAt-120000,intakeMaster,cohortEnabled:false,reviewEnabled:true});
  const send=await requestFor(f);
  const masked=async ()=>{
    const data=await review(send);
    assert.ok(['partial','unavailable'].includes(data.status));
    assert.deepEqual([data.total,data.followed,data.actionable,data.items],[null,null,null,[]]);
  };
  await masked();
  await batch(f);
  assert.equal((await review(send)).actionable,1);
  assert.equal((await read(f)).cohort,undefined);
  const write=sql=>f.storage.transaction(()=>f.storage.read(db=>db.exec(sql)));
  write("CREATE TABLE intake_pauses(resumed_at TEXT); INSERT INTO intake_pauses VALUES(NULL)");
  await masked();
  write("DELETE FROM intake_pauses");
  f.advance(91000);
  await masked();
  await f.poll();
  assert.equal((await review(send)).actionable,1);
  write("DELETE FROM intake_consumed_events WHERE seq=2");
  await masked();
});

test('独立入口六户同批对账、转交、速记及撤销、切日，个人不出他人资料且无查看留痕',async t=>{
  const f=await createSalesFixture(t,{...settings,reviewEnabled:true,
    intakeMaster:feed(['mine','mine2','plan','past','restricted','transfer'])});
  const {storage,ids,people}=f;
  for(const key of ['plan','past','transfer']) {
    const lead=storage.getCustomer(ids.mine).body;
    const id=weComCustomerId('wwSynthetic',key);
    ids[key]=id;
    storage.insertCustomer({...lead,id,name:key,wecom:{...lead.wecom,externalId:key},
      owner:{id:key==='transfer'?people.peer:people.seller},crmV2:{...lead.crmV2,nextFollowAt:key==='plan'?'2026-12-25':null}});
  }
  storage.transaction(()=>storage.read(db=>db.exec("UPDATE employee_wecom_accounts SET bound_at='2026-12-20T00:00:00Z'")));
  await f.poll();
  const after='2026-12-24T01:30:00Z';
  storage.updateCustomer(ids.mine2,l=>({...l,events:[{id:'miss',text:'未接通',type:'attempt',source:'note',at:after,recordedAt:after}]}));
  storage.transaction(()=>storage.read(db=>{
    for(const key of ['mine','past']) {
      db.prepare(`INSERT INTO evidence_messages
        (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
        VALUES (?,'synthetic-sales','wwSynthetic',?,'outgoing','私密材料','screenshot_vlm',?,?,?,0)`)
        .run(key,ids[key],key,key==='mine'?after:'2026-12-21T10:00:00Z',after);
      db.prepare(`INSERT INTO confirmed_screenshot_batches
        (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at) VALUES(?,'synthetic-sales','wwSynthetic',?,?,?)`)
        .run(key,ids[key],JSON.stringify([key]),Date.parse(after));
    }
  }));
  const a=await requestFor(f), b=await requestFor(f,'peer');
  async function compare(done) {
    const c=(await read(f)).cohort;
    assert.deepEqual([c.status,c.total,c.followed,c.attemptOnly,c.noEvidence,c.timePending,c.actionable,c.transferred],
      ['ok',6,1+done,1-done,3,1,2-done,1],JSON.stringify(c));
    const left=await review(a),right=await review(b);
    assert.deepEqual(left,{schemaVersion:1,businessDate:c.date,asOf:c.asOf,status:'ok',total:5,followed:1+done,actionable:1-done,
      items:done?[]:[{customerId:ids.mine2,customerName:'周老师',reason:'attemptOnly'}]});
    assert.deepEqual(right.items,[{customerId:ids.transfer,customerName:'transfer',reason:'noEvidence'}]);
    assert.equal(left.actionable+right.actionable,c.actionable);
  }
  const before=storage.listCustomers();
  await compare(0);
  assert.deepEqual(storage.listCustomers(),before);
  const result=await f.send('/sales/m-api/customers/'+ids.mine2+'/quick-note',f.cookies.seller,
    {text:'确认跟进安排',version:storage.getCustomer(ids.mine2).version,idempotencyKey:'mvp2-note'},{token:(await f.issue()).token});
  assert.equal(result.status,200,await result.text());
  await compare(1);
  storage.updateCustomer(ids.mine2,l=>({...l,events:[...l.events.map(e=>e.type==='attempt'?e:{...e,revokedAt:after}),
    {type:'follow',id:'backup',source:'note',text:'第二份依据',at:after,recordedAt:after}]}));
  await compare(1);
  storage.updateCustomer(ids.mine2,l=>({...l,events:l.events.map(e=>e.type==='attempt'?e:{...e,revokedAt:after})}));
  await compare(0);
  storage.updateCustomer(ids.transfer,l=>({...l,owner:{id:people.seller}}));
  assert.equal((await review(b)).actionable,0);
  assert.deepEqual((await review(a)).items.map(i=>i.customerId),[ids.transfer,ids.mine2].sort());
  f.advance(60000);
  assert.equal((await review(a)).businessDate,'2026-12-24');
  assert.equal(storage.read(db=>db.prepare('SELECT count(*) n FROM customer_view_audit').get().n),0);
  assert.deepEqual([f.stats.external,f.stats.harness,f.stats.model],[0,0,0]);
});
