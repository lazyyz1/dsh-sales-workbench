import assert from 'node:assert/strict';
import test from 'node:test';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRedlineService } from '../sales-inbox/modules/evidence-guard/redline.mjs';

const entry = '/?sales-entry=workbench';
const desktop = '/sales/team?desktop=1&standalone=1';
const team = '/sales/team-api/';
const customers = '/sales/m-api/customers';
const coach = '/sales/m-api/coach/';
const denied = [401,403];

async function expect(response, status) {
  const r = await response;
  if (!(Array.isArray(status) ? status : [status]).includes(r.status)) {
    assert.fail('expected ' + status + ', got ' + r.status + ' ' + new URL(r.url).pathname + ' ' + (await r.text()).slice(0,150));
  }
  return r;
}
async function json(response, status=200) {
  return (await expect(response,status)).json();
}
async function session(f, role = 'seller', cookie = f.cookies[role]) {
  const { token,sessionKind } = await f.issue(cookie);
  return { cookie, token, sessionKind,
    call:(path,body,headers)=>f.send(path,cookie,body,{token,headers}) };
}
function isolated(f) {
  assert.equal(f.stats.external,0);
  assert.equal(f.stats.harness,0);
}

test('独立销售入口：真实本机网关和 Core 经模拟飞书登录、旧地址、撤权及退出均不启动个人实例',async t=>{
  const f = await createSalesFixture(t);
  const anon = await expect(f.send(entry),302);
  assert.match(anon.headers.get('location'),/^\/office-login\?next=/);
  await expect(f.send(team+'session-info'),401);
  await expect(f.send(customers),401);
  for(const role of ['none','boss']) {
    for (const path of [entry, desktop, team+'session-info',team+'customers']) {
      await expect(f.send(path,f.cookies[role]),403);
    }
    await expect(f.send(team+'pc-mobile-session',f.cookies[role],{}),403);
  }
  const cookie = await f.login();
  assert.equal(f.stats.mockLogin,1);
  const legacy = await expect(f.send('/sales/team?desktop=1',cookie,undefined,{
    headers:{'sec-fetch-site':'same-origin','sec-fetch-dest':'iframe'} }),200);
  assert.match(await legacy.text(), /sales-team\.js/);
  await expect(f.send('/sales/team?desktop=1',cookie),302);
  for (const path of ['/sales','/sales/team']) {
    const redirect = await expect(f.send(path,cookie),302);
    assert.equal(redirect.headers.get('location'),entry);
  }
  for (const path of [entry,desktop]) {
    const page=await expect(f.send(path,cookie),200);
    assert.match(page.headers.get('content-type'),/html/);
    assert.match(page.headers.get('cache-control'),/no-store/);
    assert.ok((await page.text()).length>100);
  }
  for (const file of ['standalone.js','standalone.css','sales-team.js','workbench.js','workspace.css']) {
    const path='/sales/team-static/'+file;
    await expect(f.send(path),401);
    await expect(f.send(path,f.cookies.none),403);
    const asset=await expect(f.send(path,cookie),200);
    assert.match(asset.headers.get('cache-control'),/no-store/);
    assert.match(asset.headers.get('content-type'),file.endsWith('.js')?/javascript/:/css/);
    assert.ok((await asset.text()).length>100);
  }
  const info=await json(f.send(team+'customers?view=bootstrap',cookie));
  assert.equal(info.person.id,f.people.seller);
  const user=await session(f,'seller',cookie);
  assert.equal(user.sessionKind,'sales_wecom');
  for(const role of ['none','boss']) await expect(f.send(customers,f.cookies[role],undefined,{token:user.token}),403);
  await expect(user.call(customers),200);
  // A successful session check must not let the gateway reuse the grace cache.
  f.offline(true);
  for(const path of [entry,desktop,team+'customers']) await expect(f.send(path,cookie),503);
  await expect(user.call(customers),503);
  f.offline(false);
  await expect(user.call(customers),200);
  f.revoke('seller');
  await expect(f.send(entry,cookie),403);
  await expect(f.send(team+'customers',cookie),403);
  await expect(user.call(customers),denied);
  await expect(f.send('/office-logout',cookie),302);
  await expect(f.send(team+'session-info',cookie),401);
  isolated(f);
});

test('独立销售权限：本人写入、同事只读与 5 分钟审计、跨租户隐藏、敏感字段隔离',async t=>{
  const f=await createSalesFixture(t), a=await session(f), b=await session(f,'peer');
  const {mine,mine2,peer,foreign,restricted,unbound}=f.ids;
  const list=async query=>(await json(a.call(customers+query))).items;
  assert.deepEqual((await list('')).map(c=>c.id).sort(),[mine,mine2,restricted].sort());
  const all=await list('?scope=all');
  assert.deepEqual(all.map(c=>c.id).sort(),[mine,mine2,restricted,peer,unbound].sort());
  assert.doesNotMatch(JSON.stringify(all),/31415|812万|跨租户不可见/);
  await expect(a.call(customers+'?focus=saPipeline'),403);
  const own=customers+'/'+mine, other=customers+'/'+peer;
  const me=await json(a.call(own));
  assert.equal(me.canEdit,true);
  const note={version:me.version,text:'合成验收，已约课程演示',idempotencyKey:'sales-pc-1'};
  const changed=await json(a.call(own+'/quick-note',note));
  assert.equal(changed.version,me.version+1);
  assert.deepEqual(await json(a.call(own+'/quick-note',note)),changed);
  assert.equal(f.storage.getCustomer(mine).body.events.filter(e=>e.text===note.text.normalize('NFKC')).length,1);
  assert.equal((await json(a.call(own+'/crm',{version:me.version,patch:{stage:'proposal'}}),409)).code,'VERSION_CONFLICT');
  const audit=()=>f.storage.read(db=>db.prepare(`SELECT resource_type AS resource,count(*) AS count FROM customer_view_audit
    WHERE customer_id=? AND viewer_id=? GROUP BY resource_type ORDER BY resource_type`).all(peer,f.people.seller))
    .map(r=>[r.resource,r.count]);
  assert.deepEqual(audit(),[]);
  const before=f.storage.getCustomer(peer);
  assert.match(JSON.stringify(await json(b.call(other))),/31415/);
  for (let i=0;i<2;i++) {
    const detail=await json(a.call(other));
    assert.equal(detail.readOnly,true);
    assert.equal(detail.canEdit,false);
    assert.doesNotMatch(JSON.stringify(detail),/31415|812万/);
    assert.equal((await json(a.call(other+'/evidence'))).readOnly,true);
  }
  assert.deepEqual(audit(),[['detail',1],['evidence',1]]);
  f.advance(300001);
  await json(a.call(other));
  assert.deepEqual(audit(),[['detail',2],['evidence',1]]);
  for(const suffix of ['/quick-note','/crm','/deals','/portrait','/screenshots/confirm']) {
    assert.equal((await json(a.call(other+suffix,note),403)).code,'READ_ONLY');
  }
  assert.deepEqual(f.storage.getCustomer(peer),before);
  const missing=await json(a.call(customers+'/absent'),404);
  for(const [suffix,body] of [[''],['/quick-note',note],['/evidence']]) {
    assert.deepEqual(await json(a.call(customers+'/'+foreign+suffix,body),404),missing);
  }
  isolated(f);
});

test('独立销售凭据：错人、同人不同父会话、手机票、旧页员工标识与不可信来源均不可写',async t=>{
  const f=await createSalesFixture(t), a=await session(f);
  const own=customers+'/'+f.ids.mine;
  const before=f.storage.getCustomer(f.ids.mine);
  const note={version:before.version,text:'禁止写入'};
  for (const [cookie,token] of [['',a.token],[a.cookie,null],[f.cookies.peer,a.token],[f.cookieFor('seller'),a.token],
    [a.cookie,f.mobileToken()],[a.cookie,f.mobileToken('peer')]]) {
    await expect(f.send(own,cookie,undefined,{token}),denied);
    await expect(f.send(own+'/quick-note',cookie,note,{token}),denied);
  }
  await expect(f.send(team+'pc-mobile-session',f.cookies.peer,{},{
    headers:{'x-sales-employee-id':f.people.seller} }),[401,403,409]);
  const stale = await json(f.send('/office-api/wecom/transfers',f.cookies.peer,{},{
    headers:{'x-sales-employee-id':f.people.seller} }),403);
  assert.equal(stale.code,'MOBILE_ACCESS_REVOKED');
  await expect(a.call(own+'/quick-note',note,{origin:'https://other.invalid'}),403);
  await expect(a.call(own+'/quick-note',note,{'sec-fetch-site':'cross-site'}),403);
  assert.deepEqual(f.storage.getCustomer(f.ids.mine),before);
  for (const path of [team+'unknown', '/api/sales/setup','/sales/api/lead','/sales/api/config']) {
    await expect(f.send(path,f.cookies.admin),[403,404,405]);
  }
  await expect(f.send(team+'logout',a.cookie,{}),200);
  await expect(a.call(own),denied);
  isolated(f);
});

test('独立销售无号试点：飞书销售可查看及写入自己的速记，不授予真实接待号能力',async t=>{
  const f=await createSalesFixture(t), a=await session(f,'unbound');
  assert.equal(a.sessionKind,'sales_pc');
  const path=customers+'/'+f.ids.unbound;
  const detail=await json(a.call(path));
  assert.equal(detail.access.actions.uploadScreenshot,false);
  await json(a.call(path+'/quick-note',{version:detail.version,text:'无号通过飞书保存的模拟速记'}));
  await expect(a.call(path+'/screenshots/pending'),403);
  assert.equal(f.accounts.directory.wecomAccounts(f.people.unbound).length,0);
  isolated(f);
});

test('独立销售关闭时原个人工作台入口仍可访问', async t=>{
  const f=await createSalesFixture(t,{standaloneSales:false});
  const response=await expect(f.send(entry,f.cookies.seller),200);
  assert.equal(await response.text(),'legacy-sales-fixture');
  assert.equal(f.stats.harness,1);
  assert.equal(f.stats.external,0);
});

test('销售军师使用本人电脑授权，支持流式回答和历史，禁止代写、勿扰和撤权后复用',async t=>{
  const f=await createSalesFixture(t), a=await session(f), b=await session(f,'peer');
  const ask=customerId=>a.call(coach+'chat',{customerId,requestId:'first',question:'如何了解校区需求？'});
  assert.equal((await json(ask(f.ids.peer),403)).code,'READ_ONLY');
  assert.equal((await json(ask(f.ids.restricted),409)).code,'CONTACT_RESTRICTED');
  assert.equal(f.stats.model,0);
  const response=await expect(ask(f.ids.mine),200);
  assert.match(response.headers.get('content-type'),/text\/event-stream/);
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  const stream=await response.text();
  assert.match(stream,/event: answer/);
  assert.match(stream,/event: done/);
  assert.match(stream,/确认校区的招生目标/);
  const list=await json(a.call(coach+'conversations'));
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].customerId,f.ids.mine);
  const path=coach+'conversations/'+list.items[0].conversationId;
  assert.equal((await json(a.call(path))).messages.length,2);
  await expect(b.call(path),404);
  const calls=f.stats.model;
  assert.ok(calls>0);
  f.revoke();
  await expect(a.call(path),denied);
  await expect(ask(f.ids.mine),denied);
  assert.equal(f.stats.model,calls);
  isolated(f);
});

test('销售媒体：原图和录音经授权读取，签名不能跨人复用，撤权后旧地址失效',async t=>{
  const f=await createSalesFixture(t), a=await session(f), b=await session(f,'peer');
  const path=customers+'/'+f.ids.mine;
  const png=Buffer.from('89504e470d0a1a0a','hex');
  const upload=who=>{
    const form=new FormData();
    form.append('images',new Blob([png],{type:'image/png'}),'sample.png');
    return who.call(path+'/screenshots',form);
  };
  // One second of silent PCM exercises streaming and byte ranges without any real recording.
  const wav=Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'),Buffer.alloc(16000)]);
  const record=who=>who.call(path+'/recordings?extension=wav',wav,{'content-type':'audio/wav'});
  assert.equal((await json(upload(b),403)).code,'READ_ONLY');
  assert.equal((await json(record(b),403)).code,'READ_ONLY');
  assert.equal(f.stats.screenshots,0);
  assert.equal((await json(record(a),202)).recording.duration,1);
  const batch=await json(upload(a));
  assert.ok(batch.pendingBatchId);
  assert.equal(f.stats.screenshots,1);
  assert.equal((await json(a.call(path+'/screenshots/pending'))).items.length,1);
  const confirmed=await json(a.call(path+'/screenshots/confirm',{pendingBatchId:batch.pendingBatchId}));
  assert.equal(confirmed.insertedCount,1);
  const evidence=await json(b.call(path+'/evidence'));
  assert.equal(evidence.readOnly,true);
  assert.equal(evidence.messages[0].mediaRef,null);
  const imageUrl=evidence.messages[0].imageUrl, mediaUrl=evidence.recordings[0].mediaUrl;
  assert.ok(imageUrl && mediaUrl);
  for (const [url,bytes] of [[imageUrl,png],[mediaUrl,wav]]) {
    const media=await expect(b.call(url),200);
    assert.equal(media.headers.get('x-customer-read-only'),'true');
    assert.deepEqual(Buffer.from(await media.arrayBuffer()),bytes);
    assert.equal((await json(a.call(url),403)).code,'MEDIA_LINK_INVALID');
  }
  const range=await expect(b.call(mediaUrl,undefined,{range:'bytes=0-11'}),206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()),wav.subarray(0,12));
  const audit=f.storage.read(db=>db.prepare(`SELECT resource_type AS kind FROM customer_view_audit
    WHERE viewer_id=? AND customer_id=? ORDER BY resource_type`).all(f.people.peer,f.ids.mine));
  assert.deepEqual(audit.map(x=>x.kind),['evidence','recording','screenshot']);
  f.revoke('peer');
  for(const url of [imageUrl,mediaUrl]) await expect(b.call(url),denied);
  isolated(f);
});

test('独立销售画像与跟进计划：本人核对、时段冲突及幂等，不能代填同事客户',async t=>{
  const f=await createSalesFixture(t), a=await session(f), b=await session(f,'peer');
  const own=customers+'/'+f.ids.mine, other=customers+'/'+f.ids.peer;
  const peerProfile=await json(a.call(other+'/profile'));
  assert.equal(peerProfile.groups.obstacles.budget.restricted,true);
  assert.equal((await json(b.call(other+'/profile'))).groups.obstacles.budget.restricted,undefined);
  assert.equal((await json(a.call(other+'/profile/review',{}),403)).code,'READ_ONLY');
  const plans=own+'/followups';
  const view=await json(a.call(plans));
  const edit={version:view.profileEdit.version,field:'city',value:'杭州'};
  const next=await json(a.call(plans+'/profile',edit));
  assert.equal(next.profile.city,'杭州');
  assert.equal((await json(a.call(plans))).profile.city,'杭州');
  await expect(a.call(plans+'/profile',edit),409);
  const request={mode:'sentence',text:'明天上午十点给校长打电话'};
  const recognized=await json(a.call(plans+'/recognize',request));
  assert.equal(recognized.engine,'rule');
  const { day, start, kind }=recognized.items[0];
  assert.equal(start,'10:00');
  assert.equal(kind,'call');
  assert.equal((await json(a.call(plans))).items.length,0);
  const change={action:'create',requestId:'plan-1',title:'确认课程试听时间',kind,day,start,end:'10:30',leadMinutes:10};
  const created=await json(a.call(plans,change));
  assert.equal(created.items[0].title,change.title);
  assert.equal((await json(a.call(plans,change))).replayed,true);
  const availability='/availability?day='+day+'&start=10:10&end=10:20';
  const conflict=await json(a.call(customers+'/'+f.ids.mine2+'/followups'+availability));
  assert.equal(conflict.count,1);
  assert.equal((await json(a.call(other+'/followups'))).canEdit,false);
  for (const [suffix,body] of [['',change],['/recognize',request],['/profile',edit],[availability]]) {
    assert.equal((await json(a.call(other+'/followups'+suffix,body),403)).code,'READ_ONLY');
  }
  await expect(a.call(plans+'/recognize'),404);
  await expect(a.call(plans+'/availability',{}),404);
  await expect(a.call(plans+'/unknown',{}),404);
  await expect(a.call(own+'/crm/regrade',{apply:false}),404);
  isolated(f);
});

test('独立销售成交、日报、红线：区分个人与团队，按现行权限核对后处置',async t=>{
  const f=await createSalesFixture(t), a=await session(f), b=await session(f,'peer'), admin=await session(f,'admin');
  const customerId=f.ids.mine2, path=customers+'/'+customerId+'/deals';
  const {version}=await json(a.call(path));
  const input={version,requestId:'deal-1',amount:1200,paid:200};
  assert.equal((await json(b.call(path,input),403)).code,'READ_ONLY');
  const saved=await json(a.call(path,input));
  assert.equal(saved.deal.amount,1200);
  assert.equal((await json(a.call(path,input))).deal.id,saved.deal.id);
  assert.equal((await json(a.call(path))).summary.count,1);
  const daily=team+'daily?view=personnel-preview';
  const personal=await json(f.send(daily,a.cookie));
  const teamReport=await json(f.send(daily,admin.cookie));
  assert.deepEqual(personal.rows.map(x=>x.name),['沈岚接待']);
  assert.ok(teamReport.rows.some(x=>x.name==='沈岚接待'));
  assert.ok(teamReport.rows.some(x=>x.name==='陆航接待'));
  await expect(f.send(daily,f.cookies.boss),403);
  const db=f.storage.open();
  const store=createEvidenceStore(db,{now:f.now});
  const {tenantKey,wecom:{corpId}}=f.storage.getCustomer(customerId).body;
  const scope={tenantKey,corpId,customerId,ownerId:f.people.seller};
  const evidence={...scope,id:'synthetic-evidence',direction:'outgoing',source:'wecom_archive',content:'包过'};
  store.insertMessage(evidence);
  const [alert]=createRedlineService(db,{evidenceStore:store,now:f.now}).scanAndCreate({...scope,evidence});
  const alerts='/sales/m-api/redline/alerts';
  await expect(a.call(alerts),403);
  assert.equal((await json(admin.call(alerts)))[0].id,alert.id);
  const resolve=alerts+'/'+alert.id+'/resolve';
  const body={expectedVersion:alert.version,expectedEvidenceVersion:alert.evidenceVersion,action:'confirm'};
  await expect(a.call(resolve,body),403);
  assert.equal((await json(admin.call(resolve,body))).resolvedBy,f.people.admin);
  isolated(f);
});
