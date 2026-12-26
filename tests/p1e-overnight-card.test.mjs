import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createPrivateReviews } from '../sales-inbox/modules/private-review/index.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { mobileAuth } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { overnightCardEnabled } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { OVERNIGHT_CARD_PATH as path } from '../sales-inbox/modules/shared/contracts.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';

const tenant = 'synthetic-sales', corp = 'wwSynthetic';
const end = Date.parse('2026-12-26T14:00:00Z'), start = end-86400000;
const iso = ms => new Date(ms).toISOString();
const on = {DSH_SALES_OVERNIGHT_CARD:'1'};
const secret = 'PRIVATE-ONLY-E-6124';
const write = (f,fn) => f.storage.transaction(()=>f.storage.read(fn));

async function setup(t,env=on,startAt=end) {
  let generated = 0;
  const f = await createSalesFixture(t,{startAt,salesBoss:true,privateReview:{env,generate(){ generated++; }}});
  const ticket = await f.issue();
  const get = (cookie=f.cookies.seller,token=ticket.token,suffix='',headers={}) =>
    f.send(path+suffix,cookie,undefined,{token,headers});
  async function read(...args) {
    const res = await get(...args);
    const raw = await res.text();
    assert.equal(res.status,200,raw);
    assert.match(res.headers.get('cache-control'),/no-store/);
    assert.doesNotMatch(raw,/昨天刚聊|合成原文|payload_json|owner_person_id/);
    const card = JSON.parse(raw);
    assert.equal(card.schemaVersion,1);
    assert.equal(card.asOf,iso(f.now()));
    assert.equal(card.counts.total,card.items.length);
    assert.ok(card.counts.total<=3);
    assert.equal(card.counts.withReview,card.items.filter(i=>i.review).length);
    return card;
  }
  t.after(()=>assert.deepEqual([f.stats.external,f.stats.model,generated,f.stats.harness],[0,0,0,0]));
  return Object.assign(f,{ticket,get,read});
}

function paste(f,id,ms=end-1,extra={}) {
  f.storage.updateCustomer(id,lead=>({...lead,events:[...lead.events,{id:'p'+ms,type:'follow',source:'paste',
    text:'合成原文',at:iso(ms),recordedAt:iso(ms),...extra}]}));
}
function shot(f,id,ms,occurred=ms,content='合成原文',estimated=0) {
  const key = 's'+ms+id;
  write(f,db=>{
    db.prepare("INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,revoked_at) VALUES(?,?,?,?,?,?,NULL)")
      .run(key,tenant,corp,id,JSON.stringify([key]),ms);
    db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,
      occurred_at,observed_at,time_estimated) VALUES(?,?,?,?,'incoming',?,'screenshot_vlm',?,?,?,?)`)
      .run(key,tenant,corp,id,content,key,iso(occurred),iso(ms),estimated);
  });
  return key;
}
function audio(f,id,ms,occurred=ms,patch={}) {
  const key = 'r'+ms+id;
  const body = {id:key,customerId:id,tenant,corpId:corp,state:'ready',uploadedAt:iso(ms),occurredAt:iso(occurred),
    transcriptVersion:1,transcript:{segments:[{text:'合成原文',speaker:'未知'}]},...patch};
  write(f,db=>db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)').run(key,id,tenant,key,iso(occurred),JSON.stringify(body)));
}
function markdown(f,id,ms) {
  const key = 'md-'+ms+id;
  write(f,db=>{
    db.prepare('INSERT INTO transcript_materials VALUES(?,?,?,?,?,?,?,?,?)')
      .run(tenant,corp,id,key,key,'合成原文',iso(start-1000),iso(start-1000),f.people.seller);
    for (const [i,at] of [ms,end].entries())
      db.prepare('INSERT INTO speaker_reviews VALUES(?,?,?,?,?,?,?,?)')
        .run(tenant,corp,id,key,i+1,f.people.seller,iso(at),JSON.stringify({lines:[]}));
  });
}

test('P1-E 严格开关和整表名单，独立签发，老板、手机、换人、换父票和撤权拒绝',async t=>{
  for (const value of [true,1,undefined,'true',' 1','0'])
    assert.equal(overnightCardEnabled({DSH_SALES_OVERNIGHT_CARD:value},'P-1'),false);
  const f = await setup(t,{});
  assert.equal(f.ticket.overnightCard,undefined);
  assert.equal((await f.get()).status,404);
  Object.assign(f.sourceEnv,on);
  for (const value of ['',null,f.people.seller+',',f.people.seller+',bad',f.people.peer]) {
    f.sourceEnv.DSH_SALES_OVERNIGHT_CARD_EMPLOYEES=value;
    assert.equal((await f.issue()).overnightCard,undefined);
    assert.equal((await f.get()).status,404);
  }
  f.sourceEnv.DSH_SALES_OVERNIGHT_CARD_EMPLOYEES=f.people.seller+', '+f.people.unbound;
  assert.equal((await f.issue()).overnightCard,true);
  const pc = await f.issue(f.cookies.unbound);
  assert.equal(pc.overnightCard,true);
  paste(f,f.ids.unbound);
  assert.equal((await f.read(f.cookies.unbound,pc.token)).items[0].customerId,f.ids.unbound);
  const boss = await f.issue(f.cookies.admin);
  assert.equal(boss.overnightCard,undefined);
  async function denied(...args) {
    const res = await f.get(...args);
    assert.equal(res.status,403);
    assert.equal((await res.json()).code,'MOBILE_SCOPE_FORBIDDEN');
  }
  await denied(f.cookies.admin,boss.token);
  await denied(f.cookies.peer);
  await denied(f.cookieFor('seller'));
  await denied(f.cookies.seller,f.mobileToken());
  await denied(undefined,undefined,'',{'x-sales-employee-id':f.people.peer});
  f.revoke();
  await denied();
});

test('P1-E 21:59:59.999 至 22:00:00.000，左闭右开，旧上传、撤销和本日新传隐藏',async t=>{
  const f = await setup(t,on,end-1);
  paste(f,f.ids.mine,start-1);
  paste(f,f.ids.mine2,start);
  const before = await f.read();
  assert.equal(before.businessDate,'2026-12-25');
  assert.deepEqual(before.items.map(x=>x.customerId),[f.ids.mine]);
  f.advance(1);
  const after = await f.read();
  assert.equal(after.businessDate,'2026-12-26');
  assert.equal(after.windowLabel,'2026-12-25 22:00 至 2026-12-26 22:00');
  assert.deepEqual(after.items.map(x=>x.customerId),[f.ids.mine2]);
  assert.equal(after.items[0].review,null);
  paste(f,f.ids.mine2,end);
  assert.deepEqual((await f.read()).items,[]);
  f.storage.updateCustomer(f.ids.mine2,l=>({...l,events:l.events.map(e=>({...e,revoked:true}))}));
  assert.deepEqual((await f.read()).items,[]);
});

test('P1-E 四类正式材料分别按上传或首次核对归日，历史补传与今日更新',async t=>{
  const f = await setup(t);
  const {mine,mine2} = f.ids;
  const old = end-3*86400000;
  shot(f,mine,start,old);
  audio(f,mine2,end-1,old);
  let card = await f.read();
  assert.equal(card.items.length,2);
  for (const item of card.items) {
    assert.equal(item.historicalBackfill,true);
    assert.equal(item.actualOccurredAt,iso(old));
  }
  markdown(f,mine,start+10);
  paste(f,mine2,start+2,{at:iso(old)});
  card = await f.read();
  assert.deepEqual(card.items.map(x=>[x.materialCount,x.uploadedAt]),[[2,iso(end-1)],[2,iso(start+10)]]);
  shot(f,mine,end);
  markdown(f,mine2,end);
  assert.deepEqual((await f.read()).items,[]);
});

test('P1-E 剔除无效入档，已撤销截图、无转写、失败和撤销录音、手写、未接通均不占位',async t=>{
  const f = await setup(t);
  const id=f.ids.mine;
  for (const extra of [{source:'note'},{type:'attempt'},{quickTags:['未接通']},{revokedAt:iso(end)}]) paste(f,id,start,extra);
  for (const [i,patch] of [{state:'failed'},{transcript:null},{revokedAt:iso(end)}].entries()) audio(f,id,start+i,start,patch);
  write(f,db=>db.prepare(`INSERT INTO pending_screenshot_batches(batch_id,tenant_key,corp_id,customer_id,person_id,
    created_at,expires_at,mismatch_reason,payload_json,media_refs_json) VALUES(?,?,?,?,?,?,?,'','[]','[]')`)
    .run('pending',tenant,corp,id,f.people.seller,start,end+60000));
  shot(f,id,start,start,'未接通');
  const key = shot(f,id,start+1,start,'合成原文',1);
  assert.equal((await f.read()).items[0].actualOccurredAt,null);
  write(f,db=>db.prepare('UPDATE confirmed_screenshot_batches SET revoked_at=? WHERE batch_id=?').run(end,key));
  assert.deepEqual((await f.read()).items,[]);
  paste(f,id,start+2);
  audio(f,id,end);
  assert.deepEqual((await f.read()).items,[]);
});

function add(f,name,grade='C',ms=end-1,fields={}) {
  const template = f.storage.getCustomer(f.ids.mine).body;
  const id = weComCustomerId(corp,name);
  f.storage.insertCustomer({...template,id,name,events:[],wecom:{...template.wecom,externalId:name},
    crmV2:{...template.crmV2,sabcGrade:grade},...fields});
  paste(f,id,ms);
  return id;
}

test('P1-E 主责、勿扰、结案、好友状态与未来计划，拒电话保留文字',async t=>{
  const f=await setup(t);
  const base = f.storage.getCustomer(f.ids.mine).body;
  for (const [i,patch] of [{grade:'D'},{contactRestriction:'不要再联系'},{queueOverride:'closed'},
    {stage:'已结束'},{wecom:{...base.wecom,removed:true}},{tenantKey:'other'},
    ...[{terminalType:'lost'},{stage:'won'},{stage:'lost'},{nextFollowAt:'2026-12-27'}]
      .map(crm=>({crmV2:{...base.crmV2,...crm}}))].entries()) add(f,'excluded'+i,'S',end-1,patch);
  for (const id of [f.ids.peer,f.ids.restricted,f.ids.foreign]) paste(f,id);
  const keep=add(f,'只发文字','C',start,{contactRestriction:'不要打电话，只用微信'});
  assert.deepEqual((await f.read()).items.map(x=>x.customerId),[keep]);
  for (const [day,time] of [['2026-12-26','22:30'],['2026-12-27','09:00']]) {
    const id=add(f,'plan'+day);
    const res=await f.send('/sales/m-api/customers/'+id+'/followups',f.cookies.seller,
      {requestId:'future'+day,day,start:time,kind:'call',title:'约定回访',action:'create'},{token:f.ticket.token});
    assert.equal(res.status,200,await res.text());
  }
  const card=await f.read();
  assert.deepEqual(card.items.map(x=>x.customerId),[keep]);
  assert.doesNotMatch(JSON.stringify(card),/电话/);
});

test('P1-E 有效等级、已核异议、时间与字典序，截断前三',async t=>{
  const f=await setup(t);
  const s=add(f,'special','S',start);
  const a=add(f,'active','A',start+1);
  const b=add(f,'basic','B',start+2);
  const c=add(f,'ordinary','C',end-1);
  const objection=add(f,'concern','C',start+3);
  f.storage.updateCustomer(objection,l=>({...l,crmV2:{...l.crmV2,tags:[{kind:'custom',value:'嫌贵'}]}}));
  const ids=async()=> (await f.read()).items.map(x=>x.customerId);
  assert.deepEqual(await ids(),[s,a,b]);
  shot(f,objection,start+3);
  const card=await f.read();
  assert.deepEqual(card.items.map(x=>x.customerId),[s,a,objection]);
  assert.equal(card.items[2].reason,'存在待解异议');
  paste(f,a,end);
  paste(f,s,end);
  assert.deepEqual(await ids(),[objection,b,c]);
  const other=add(f,'ordinary2','C',end-1);
  assert.deepEqual(await ids(),[objection,b,[other,c].sort()[0]]);
});

async function queuedPaste(t,at) {
  const f=await setup(t,{...on,DSH_SALES_PRIVATE_REVIEW:'1',DSH_SALES_PRIVATE_REVIEW_GENERATE:'1',
    DSH_SALES_PRIVATE_REVIEW_DRAFTS:'1'},at);
  const id=f.ids.mine;
  const res=await f.send('/sales/m-api/customers/'+id+'/quick-note',f.cookies.seller,
    {version:f.storage.getCustomer(id).version,source:'paste',action:'note',text:'合成原文询问课程时间'},{token:f.ticket.token});
  assert.equal(res.status,200,await res.text());
  return f;
}

test('P1-E 21:59:30 入队、22:00:20 写回的私评按触发日复用，排除未来写回和旧日触发',async t=>{
  const f=await queuedPaste(t,end-30000);
  const payload={status:'ready',summary:secret,nextFocus:'核实时间',materialAsOf:iso(f.now())};
  const row=write(f,db=>db.prepare(`UPDATE sales_private_reviews SET status='ready',payload_json=?,updated_at=?
    WHERE status='queued' RETURNING trigger_at`).get(JSON.stringify(payload),end+20000));
  assert.equal(row.trigger_at,end-30000);
  const review=async()=> (await f.read()).items[0].review;
  f.advance(49999);
  assert.equal(await review(),null);
  f.advance(1);
  assert.equal((await review())?.summary,secret);
  // Keep the same valid materials and an in-window write so only trigger_at decides eligibility.
  write(f,db=>db.prepare('UPDATE sales_private_reviews SET trigger_at=?,updated_at=?').run(start-1,end-1));
  assert.equal(await review(),null);
});

test('P1-E 真实粘贴入队后预置守卫结果，复用不领取、不改写、无查看留痕、无全局写锁',async t=>{
  const f=await queuedPaste(t,end-60000);
  const id=f.ids.mine;
  const payload={status:'ready',summary:secret,nextFocus:'核实时间',materialAsOf:iso(f.now()),disclaimer:'核对最新聊天',
    draftsEnabled:true,drafts:[{id:'1',text:'开课时间合适吗？',priceVerification:{priceUnverified:false},copyAllowed:true},
      {id:'2',text:'费用［待核价］',priceVerification:{priceUnverified:true},copyAllowed:true}]};
  assert.equal(write(f,db=>db.prepare("UPDATE sales_private_reviews SET status='ready',payload_json=? WHERE status='queued'")
    .run(JSON.stringify(payload)).changes),1);
  f.advance(60000);
  paste(f,f.ids.mine2,end-1);
  const peer=await f.issue(f.cookies.peer);
  const sql=[];
  const exec=DatabaseSync.prototype.exec;
  const spy=t.mock.method(DatabaseSync.prototype,'exec',function(statement) {
    sql.push(statement);
    return exec.call(this,statement);
  });
  const card=await f.read();
  assert.equal(card.items[0].customerId,id);
  assert.equal(card.items[0].review?.summary,secret);
  assert.deepEqual(card.items[0].review.drafts.map(d=>d.copyAllowed),[true,false]);
  assert.equal(card.counts.withReview,1);
  const peerCard=await f.read(f.cookies.peer,peer.token);
  assert.ok(!JSON.stringify(peerCard).includes(secret));
  const empty=async()=>{
    const result=await f.read();
    assert.ok(!JSON.stringify(result).includes(secret));
    const item=result.items.find(x=>x.customerId===id);
    assert.equal(item.review,null);
    assert.deepEqual(item.drafts,[]);
  };
  for (const flag of ['DSH_SALES_PRIVATE_REVIEW_DRAFTS','DSH_SALES_PRIVATE_REVIEW']) {
    f.sourceEnv[flag]='0';
    await empty();
    f.sourceEnv[flag]='1';
  }
  assert.equal((await f.read()).counts.withReview,1);
  spy.mock.restore();
  assert.ok(sql.includes('BEGIN') && sql.includes('END'));
  assert.ok(!sql.some(s=>/BEGIN\s+(IMMEDIATE|EXCLUSIVE)/i.test(s)),JSON.stringify(sql));
  const source=write(f,db=>db.prepare("DELETE FROM sales_private_review_sources RETURNING *").get());
  await empty();
  write(f,db=>db.prepare('INSERT INTO sales_private_review_sources VALUES(?,?,?,?,?,?,?,?,?)').run(...Object.values(source)));
  assert.equal((await f.read()).counts.withReview,1);
  write(f,db=>db.exec("UPDATE sales_private_reviews SET status='insufficient'"));
  await empty();
  write(f,db=>db.exec("UPDATE sales_private_reviews SET status='ready',rule_version='old'"));
  await empty();
  assert.equal(f.storage.read(db=>db.prepare('SELECT status FROM sales_private_reviews').get().status),'ready');
  write(f,db=>db.exec("UPDATE sales_private_reviews SET status='invalidated',payload_json=NULL"));
  await empty();
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM customer_view_audit').get().n),0);
});

function httpRead(root,headers,method='GET',suffix='',body) {
  return new Promise((resolve,reject)=>{
    const req=request(new URL(path+suffix,root),{method,headers:{...headers,...(body && {'content-length':2})}},res=>{
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error',reject);
    req.end(body);
  });
}

test('P1-E 新旧网关精确路径、拒参数/正文/写入，不经个人 Harness 宽限',async t=>{
  const f=await createSalesFixture(t,{standaloneSales:false,privateReview:{env:on}});
  const person=f.people.seller,cookie=f.cookies.seller;
  const sessions=createMobileSessions({storage:f.storage,accounts:f.accounts,now:f.now});
  const pcSessionKey=f.storage.doc('sales-accounts').get(person).sessions[0].key;
  const {token}=sessions.issue(person,{sessionKind:'sales_wecom',corpId:corp,userId:'seller',origin:'pc',
    pcSessionKey,parentToken:cookie.split('=')[1]});
  const headers={cookie,authorization:'Bearer '+token};
  const check=async root=>{
    assert.equal(await httpRead(root,headers),200);
    assert.equal(await httpRead(root,headers,'GET','?owner=other'),400);
    assert.equal(await httpRead(root,headers,'GET','','{}'),400);
    assert.equal(await httpRead(root,headers,'POST'),405);
  };
  await check(f.root);
  f.revoke();
  assert.equal(await httpRead(f.root,headers),403);
  assert.equal(f.stats.harness,0);
  const origin=new URL('https://sales.example.test');
  let forwarded=0;
  const gateway=createSalesGateway({readConfig:()=>({origin}),fetchImpl:async(target,init)=>{
    forwarded++;
    assert.equal(init.headers.get('cookie'),cookie);
    assert.equal(init.headers.get('authorization'),headers.authorization);
    return Response.json({});
  }});
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{gateway.close(resolve);gateway.closeAllConnections();}));
  const root='http://127.0.0.1:'+gateway.address().port;
  headers.host=origin.host;
  await check(root);
  assert.equal(await httpRead(root,headers,'GET','/extra'),404);
  assert.equal(forwarded,1);
});

function snapshotReader(f,ratingFor,dossierFor) {
  const {storage,accounts,now,sourceEnv}=f;
  const sessions=createMobileSessions({storage,accounts,now});
  const proof=new Request(f.origin+path,{headers:{authorization:'Bearer '+f.ticket.token,cookie:f.cookies.seller}});
  let reads=0;
  const service=createPrivateReviews({storage,accounts,now,sourceEnv,workspaceTenant:()=>tenant,
    readProfile:()=>({timezone:'Asia/Shanghai'}),customerAccess:createCustomerAccess({storage,now}),
    mobileAuth:req=>{
      reads++;
      return mobileAuth(req,{sessions,companyIdentity:()=>({tenantKey:tenant}),ownerTenantFor:id=>accounts.directory.get(id)?.feishu_tenant});
    },
    ratingFor:lead=>{
      assert.ok(storage.read(db=>db.isTransaction));
      return ratingFor(lead);
    },dossierFor});
  return {items:()=>service.readOvernightCard(proof).items,proof,get reads(){return reads;}};
}

test('P1-E 客户 C 级、当前购买事项 S 级排首位，其他事项只取可用有效等级',async t=>{
  const f=await setup(t);
  const id=add(f,'purchase','C',start);
  const a=add(f,'active','A',start+1);
  const b=add(f,'basic','B',start+2);
  const c=add(f,'ordinary','C',end-1);
  const active={id:'current',effective:{grade:'S'}};
  const rating={active,items:[active],canProactiveOutreach:true};
  const {items}=snapshotReader(f,lead=>lead.id===id ? rating : null);
  const top=items();
  assert.deepEqual(top.map(x=>x.customerId),[id,a,b]);
  assert.equal(top[0].grade,'S');
  assert.equal(top[0].reason,'S 级重点客户');
  active.effective.grade='C';
  const other={id:'other',effective:{grade:'A'}};
  rating.items.push(other,{id:'stopped',restriction:{status:'stopped'},effective:{grade:'S'}},
    {id:'blocked',permittedOutreach:false,effective:{grade:'S'}},{id:'d',effective:{grade:'D'}});
  assert.deepEqual(items().map(x=>[x.customerId,x.grade]),[[a,'A'],[id,'A'],[b,'B']]);
  other.effective.cleared=true;
  assert.deepEqual(items().map(x=>x.customerId),[a,b,c]);
});

test('P1-E 同一快照检查购买事项许可、档案限制和异议，返回前复验本人及开关',async t=>{
  const f=await setup(t);
  paste(f,f.ids.mine);
  const {sourceEnv}=f;
  let rating,view,change;
  const reader=snapshotReader(f,()=>{change?.();return rating;},()=>view);
  const {items,proof}=reader;
  view={fields:{concerns:{state:'value',value:'合成原文'}}};
  assert.equal(items()[0].reason,'存在待解异议');
  assert.equal(reader.reads,2);
  f.advance(-1);
  paste(f,f.ids.mine2,start-1);
  change=()=>{f.advance(1);change=null;};
  assert.deepEqual(items().map(x=>x.customerId),[f.ids.mine]);
  assert.equal(reader.reads,6);
  view={controls:{permission:{kind:'stop'}}};
  assert.deepEqual(items(),[]);
  view=null;
  const active={id:'A',name:'课程',restriction:{allowance:{day:'2026-12-27',channel:'微信'}}};
  rating={active,items:[active],canProactiveOutreach:true};
  assert.deepEqual(items(),[]);
  active.restriction.allowance.day='2026-12-26';
  assert.equal(items().length,1);
  active.permittedOutreach=false;
  assert.deepEqual(items(),[]);
  change=()=>{sourceEnv.DSH_SALES_OVERNIGHT_CARD='0';};
  assert.throws(items,{status:404});
  sourceEnv.DSH_SALES_OVERNIGHT_CARD='1';
  change=()=>{proof.headers.set('x-sales-employee-id',f.people.peer);};
  assert.throws(items,{status:403,code:'MOBILE_SCOPE_FORBIDDEN'});
});

test('P1-E 隔离进程加载真实跟进池配置，移出客户不可见',()=>{
  // The pool is initialized once at import time. Only the child receives this synthetic selection.
  const dir=mkdtempSync(join(tmpdir(),'p1e-pool-'));
  const file=join(dir,'selection.json');
  try {
    writeFileSync(file,JSON.stringify({tenant,corp,ids:[weComCustomerId(corp,'mine')],since:iso(end),afterSeq:0}));
    const child=spawnSync(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import { createSalesFixture } from '${new URL('./fixtures/phase2c-sales.mjs',import.meta.url)}';
      import { ensureIntakeFacts } from '${new URL('../sales-inbox/modules/intake-master/facts.mjs',import.meta.url)}';
      const f=await createSalesFixture(null,{startAt:${end},privateReview:{env:${JSON.stringify(on)}}});
      try {
        f.storage.transaction(()=>f.storage.read(ensureIntakeFacts));
        for (const id of [f.ids.mine,f.ids.mine2]) f.storage.updateCustomer(id,l=>({...l,
          events:[{type:'follow',source:'paste',text:'note',at:'${iso(end-1)}'}]}));
        const res=await f.send('${path}',f.cookies.seller,undefined,{token:(await f.issue()).token});
        assert.equal(res.status,200);
        assert.deepEqual((await res.json()).items.map(x=>x.customerId),[f.ids.mine2]);
      } finally {await f.close();}
    `],{encoding:'utf8',timeout:30000,windowsHide:true,env:{...process.env,DSH_SALES_FOLLOWUP_HOLD_FILE:file}});
    assert.equal(child.status,0,child.stderr);
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
});

test('P1-E 截图按最早上传、最晚实际沟通归一批，跨日确认不改归日，撤销消息不复用',async t=>{
  const f=await setup(t);
  const id=f.ids.mine;
  const batch=shot(f,id,start+1,start-3600000);
  write(f,db=>{
    db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,
      occurred_at,observed_at,time_estimated) VALUES(?,?,?,?,'outgoing','合成原文','screenshot_vlm',?,?,?,0)`)
      .run('latest',tenant,corp,id,batch,iso(start),iso(start+2));
    db.prepare('UPDATE confirmed_screenshot_batches SET evidence_ids_json=?, committed_at=? WHERE batch_id=?')
      .run(JSON.stringify([batch,'latest']),end,batch);
  });
  const {items:[item]}=await f.read();
  assert.equal(item.uploadedAt,iso(start+1));
  assert.equal(item.actualOccurredAt,iso(start));
  assert.equal(item.materialCount,1);
  assert.equal(item.historicalBackfill,false);
  write(f,db=>db.prepare('UPDATE evidence_messages SET revoked_at=? WHERE batch_id=?').run(iso(end),batch));
  assert.deepEqual((await f.read()).items,[]);
});
