import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { customerProfile } from '../sales-inbox/modules/mobile-api/followup-plan-profile.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const queue = 'customers/followups';
const detail = id => 'customers/' + id + '/followups';
const list = 'customers?scope=mine&planBucket=';
const day = '2026-12-10';
test('客户添加时间跨页排序，首联、未接通、勿扰和历史消息按客户卡口径判断', async t => {
  const f = fixture(t);
  const path = list + 'all&sort=';
  const add = (id, enteredAt, extra = {}) => f.customer(id, f.seller, { stage:'待首联', enteredAt, ...extra });
  add('old', '2026-12-07T23:00:00Z');
  add('b', '2026-12-09T17:00:00Z');
  const a = add('a', '2026-12-10T01:00:00+08:00');
  add('late', '2026-12-09T18:00:00Z', { stage:'已跟进', nextAt:'2026-12-08', nextStep:'回电' });
  add('stop', '2026-12-09T19:00:00Z', { grade:'D' });
  add('missing', '2026-02-31T00:00:00Z');
  add('closed', '2026-12-09T20:00:00Z', { wecom:{corpId:f.corp, memberId:'seller', removed:true} });
  const history = weComCustomerId(f.corp,'history');
  add(history, '2026-12-09T21:00:00Z', { wecom:{corpId:f.corp, memberId:'seller', externalId:'history'} });
  createEvidenceStore(f.storage.open(), {now:f.now}).appendMessages([{id:'out',tenantKey:'tenant',corpId:f.corp,
    customerId:history,source:'screenshot_vlm',direction:'outgoing',content:'您好',occurredAt:f.now(),timeEstimated:false}]);
  const attempt = await f.http('customers/a/quick-note', {body:{version:a.version, text:'', action:'attempt'}});
  const ids = async sort => (await f.http(path + sort)).items.map(c=>c.id);
  const first = await f.http(path + 'uncontacted&limit=2');
  assert.deepEqual(first.items.map(c=>c.id), ['a','b']);
  assert.equal(first.items[0].enteredAt, '2026-12-10T01:00:00+08:00');
  const next = await f.http(path + 'uncontacted&limit=2&cursor=' + first.nextCursor);
  assert.deepEqual(next.items.map(c=>c.id), ['old','missing']);
  assert.equal(next.items[1].enteredAt, null);
  assert.equal((await ids('uncontacted'))[4], 'late');
  assert.deepEqual(await ids('newest'), [history,'closed','stop','late','a','b','old','missing']);
  assert.deepEqual(await ids('oldest'), ['old','a','b','late','stop','closed',history,'missing']);
  assert.deepEqual(await ids('plan'), (await f.http(list+'all')).items.map(c=>c.id));
  assert.deepEqual(await ids('newest&bucket=P0_URGENT'), ['a','b','old','missing']);
  assert.equal((await f.http(path+'oldest&limit=2&cursor='+first.nextCursor,{status:400})).code,'CURSOR_INVALID');
  for (const query of [path+'unknown', 'customers?sort=newest', path+'newest&sort=oldest'])
    await f.http(query,{status:400});
  await f.http('customers/a/quick-note', {body:{version:attempt.version,text:'',action:'connected'}});
  assert.deepEqual((await ids('uncontacted')).slice(0,4), ['b','old','missing','late']);
  assert.equal((await f.http(path+'uncontacted&limit=2&cursor='+first.nextCursor,{status:400})).code,'CURSOR_INVALID');
});

async function create(f, id, requestId, patch = {}) {
  const body = { action:'create', requestId, day, kind:'call', title:'约定回电', start:'10:20', ...patch };
  const { items, changedId } = await f.http(detail(id), { body });
  return items.find(item => item.id === changedId);
}
async function complete(f, item, result, requestId) {
  const body = { action:'result', id:item.id, version:item.version, requestId, result };
  return f.http(detail(item.customerId), { body });
}

test('环按客户去重，时刻跨页归并，已发资料不抵消回电，未接不能算完成', async t => {
  const f = fixture(t);
  for (const id of ['a','b','c','d']) f.customer(id);
  const call = await create(f,'a','a');
  const paper = await create(f,'a','paper',{ kind:'paper', title:'发排期表', start:null });
  await create(f,'a','next',{ day:'2026-12-11' });
  const second = await create(f,'b','b');
  await create(f,'c','c',{start:'09:30'});
  await create(f,'d','d',{day:'2026-12-11'});
  let page = await f.http(queue + '?limit=1&visible=a');
  assert.deepEqual([page.today.day,page.today.totalPeople,page.today.donePeople],[day,3,0]);
  assert.deepEqual(page.today.slots.map(s=>[s.time,s.count]),[['09:30',1],['10:20',2]]);
  assert.equal(page.today.slots[1].first.conflictCount,2);
  assert.deepEqual(page.summaryByCustomer.a.actions.map(a=>a.kind), ['paper','call']);
  const slot = await f.http(queue + '?time=10:20&limit=1');
  const more = await f.http(queue + '?time=10:20&limit=1&cursor=' + slot.nextCursor);
  assert.deepEqual([slot.items[0].id,more.items[0].id].sort(),[call.id,second.id].sort());
  await f.http(queue + '?time=09:30&limit=1&cursor=' + slot.nextCursor,{status:400});
  await complete(f,paper,'sent','a1');
  page = await f.http(queue + '?visible=a');
  assert.equal(page.today.donePeople,0);
  assert.deepEqual(page.summaryByCustomer.a.actions.map(a=>a.state),['done','open']);
  await complete(f,call,'talked','a2');
  await complete(f,second,'miss','b2');
  const filtered = await f.http(queue + '?q=absent&kind=paper');
  assert.deepEqual([filtered.today.totalPeople,filtered.today.donePeople],[3,1]);
  assert.deepEqual(filtered.today.slots.map(s=>s.time),['09:30']);
  assert.equal((await f.http(list+'today')).items[0].id, 'b');
  assert.equal((await f.http(list+'done')).items[0].id, 'a');
  f.advance(14*3600000);
  const midnight = await f.http(queue);
  assert.deepEqual([midnight.today.day,midnight.today.totalPeople,midnight.today.donePeople],['2026-12-11',2,0]);
});

test('今日发完资料后电话未完成，重排到未来只进等待，不算完成也不占今天的时刻', async t => {
  const f = fixture(t);
  for (const result of ['miss','partial']) {
    f.customer(result);
    const call = await create(f, result, 'call-' + result);
    const paper = await create(f, result, 'paper-' + result, { kind:'paper', start:null, day:null, title:'发资料' });
    await complete(f,paper,'sent','sent-' + result);
    const recorded = await complete(f,call,result,'attempt-' + result);
    const { version } = recorded.items.find(i => i.id === call.id);
    await f.http(detail(result), { body: { id:call.id, version, action:'retry', requestId:'move-' + result,
      day:'2026-12-11', kind:'check', title:'核对下一步', start:'11:00' } });
  }
  const { today } = await f.http(queue);
  assert.deepEqual([today.donePeople, today.totalPeople, today.slots], [0,2,[]]);
  const page = await f.http(list+'wait');
  assert.deepEqual([page.planCounts.wait,page.planCounts.done], [2,0]);
  assert.deepEqual(page.items[0].planSummary.actions.map(it => it.kind), ['check']);
  f.advance(14*3600000);
  const tomorrow = (await f.http(queue)).today;
  assert.deepEqual(tomorrow.slots.map(slot=>[slot.time,slot.count]), [['11:00',2]]);
});

test('工作号和列表分组、跨页机构与下一步搜索、权限和留痕互相独立', async t => {
  const f = fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'}});
  const extra = (memberId, corpName) => ({wecom:{corpId:f.corp,memberId,corpName}});
  f.customer('a',f.seller,extra('seller','清禾书院'));
  f.customer('b',f.seller,extra('seller','启航学院'));
  f.customer('c',f.seller,extra('second','启航书院'));
  f.customer('d',f.seller,extra('second','西区'));
  f.customer('e',f.seller,{grade:'D'});
  f.customer('none');
  f.customer('other',f.manager,{nextAt:day,nextStep:'同事约定'});
  f.customer('foreign',f.seller,{tenantKey:'other'});
  await create(f,'a','ca',{start:'09:00'});
  await create(f,'b','cb',{title:'核对招生方案'});
  await create(f,'c','cc',{day:'2026-12-11'});
  await complete(f,await create(f,'d','cd'),'talked','finish');
  const mine = await f.http(list+'all&limit=1');
  assert.deepEqual(mine.planCounts,{all:6,late:1,today:1,wait:1,done:1,stop:1});
  assert.equal(mine.items.length,1);
  assert.equal(mine.items[0].id,'a');
  assert.equal(mine.counts,undefined);
  const nextPage = await f.http(list+'all&limit=1&cursor='+mine.nextCursor);
  assert.equal(nextPage.items[0].id,'b');
  assert.equal((await f.http('customers?scope=mine')).counts.P1_DUE,0);
  for (const [bucket,id] of Object.entries({late:'a',today:'b',wait:'c',done:'d',stop:'e'})) {
    const page = await f.http(list+bucket);
    assert.deepEqual(page.items.map(row=>row.id),[id]);
    assert.deepEqual(page.planCounts,mine.planCounts);
  }
  const filtered = await f.http(list+'all&q='+encodeURIComponent('招生'));
  assert.equal(filtered.items[0].id,'b');
  assert.equal(filtered.items[0].organization,'启航学院');
  assert.equal(filtered.items[0].wecomAccount,'wwTest:seller');
  assert.equal(filtered.items[0].planSummary.first.title,'核对招生方案');
  assert.equal((await f.http(list+'all&q='+encodeURIComponent('书院'))).planCounts.all,2);
  const byAccount = await f.http(queue+'?wecomAccount=wwTest:second&visible=a,c');
  assert.equal(byAccount.today.totalPeople,1);
  assert.equal(byAccount.today.donePeople,1);
  assert.deepEqual(Object.keys(byAccount.summaryByCustomer),['c']);
  assert.equal((await f.http(list+'all&wecomAccount=wwTest:second')).planCounts.all,2);
  assert.equal((await f.http('customers?planBucket=all',{who:f.boss})).planCounts.all,0);
  assert.equal((await f.http('customers?scope=all&planBucket=all',{who:f.boss})).planCounts.all,7);
  assert.equal((await f.http(list+'all',{who:f.boss})).planCounts.all,0);
  assert.deepEqual((await f.http('customers?planBucket=all',{who:f.manager})).items.map(c=>c.id),['other']);
  const logs = await f.http('view-audit',{who:f.admin});
  assert.equal(logs.items.filter(row=>row.viewerId===f.boss.id && row.resourceId==='followups').length,7);
  await create(f,'none','firstLate',{start:'08:00'});
  const stale = await f.http(list+'all&limit=1&cursor='+mine.nextCursor,{status:400});
  assert.equal(stale.code,'CURSOR_INVALID');
  for (const path of ['customers?scope=company','customers?focus=saPipeline&planBucket=all',list+'admin',list+'today&limit=1&cursor='+mine.nextCursor,
    queue+'?wecomAccount=missing',queue+'?time=25:00',queue+'?bucket=hold&time=10:20']) {
    await f.http(path,{status:400});
  }
});

test('互动矩阵读取完整七天并绑定可信时间、方向、版本，未核实或撤回的材料不显示', async t => {
  const f = fixture(t);
  const id = weComCustomerId(f.corp,'full');
  f.customer(id);
  const store = createEvidenceStore(f.storage.open(),{now:f.now});
  const msg = (key,at,patch={}) => ({ id:key,tenantKey:'tenant',corpId:f.corp,customerId:id,
    source:'wecom_archive',direction:'incoming',occurredAt:at,content:'已收到',...patch });
  const first = '2026-12-03T16:00:00.000Z';
  store.appendMessages([
    msg('before','2026-12-03T15:59:59Z'),
    msg('old', first,{content:'我的手机号 13912345678'}),
    msg('file','2026-12-04T00:00:00Z',{direction:'outgoing',msgType:'file',content:'课表.pdf'}),
    msg('late','2026-12-04T01:00:00Z',{source:'screenshot_vlm',timeEstimated:true,content:'时间有误'}),
    msg('unknown','2026-12-04T01:01:00Z',{direction:'unknown',content:'不知道是谁'}),
    msg('removed','2026-12-04T01:02:00Z',{source:'screenshot_vlm',batchId:'one',content:'已撤回'}),
    msg('future',f.now()+1,{content:'尚未发生'}),
    ...Array.from({length:75},(_,n)=>msg('known'+n,f.now()-100+n,{content:'第'+n+'条'})),
  ]);
  store.revokeByBatchId({tenantKey:'tenant',corpId:f.corp,customerId:id,batchId:'one'});
  const {interactionDays} = await f.http(detail(id));
  assert.equal(interactionDays.length,7);
  assert.equal(interactionDays[0].day,'2026-12-04');
  assert.equal(interactionDays[0].customer.id,'old');
  assert.equal(interactionDays[0].customer.count,1);
  assert.equal(interactionDays[0].sales.type,'paper');
  assert.equal(interactionDays[0].sales.id,'file');
  assert.equal(interactionDays[1].customer,null);
  assert.equal(interactionDays[6].customer.count,75);
  assert.equal(interactionDays[6].customer.id,'known74');
  assert.doesNotMatch(JSON.stringify(interactionDays), /13912345678|时间有误|已撤回|尚未发生/);
});

test('通话逐方向取最后一句，每段通话每方向仅计一次，撤销即时失效', async t => {
  const f = fixture(t);
  f.customer('voice');
  const at = new Date(f.now()-100000).toISOString();
  const body = { id:'r1',customerId:'voice',state:'ready',transcriptVersion:1,manualCallId:'call',
    occurredAt:at,duration:60,transcript:{segments:[
      {speaker:'客户',text:'想了解师资',startSec:5},
      {speaker:'销售',text:'可以',startSec:9},
      {speaker:'客户',text:'也要排期',startSec:15},
    ]}};
  function save(editor) {
    f.write(db=>{
      db.prepare('INSERT OR REPLACE INTO phone_recordings VALUES (?,?,?,?,?,?)').run('r1','voice','tenant','hash',at,JSON.stringify(body));
      db.prepare('INSERT OR REPLACE INTO audio_transcript_versions VALUES (?,?,?)').run('r1',1,JSON.stringify({editor}));
    });
  }
  save('system');
  assert.equal((await f.http(detail('voice'))).interactionDays[6].customer,null);
  save(f.seller.id);
  const cell = (await f.http(detail('voice'))).interactionDays[6];
  assert.deepEqual([cell.customer.type,cell.customer.count,cell.customer.id,cell.customer.version],['call',1,'r1',1]);
  assert.equal(cell.customer.excerpt,'也要排期');
  assert.equal(cell.sales.excerpt,'可以');
  body.revokedAt = at;
  save(f.seller.id);
  assert.equal((await f.http(detail('voice'))).interactionDays[6].sales,null);
});

test('画像只使用已有来源，排除电话号码，阶段只采信当前值和真实变更', () => {
  const source = {at:'2026-12-10T01:00:00Z',excerpt:'希望了解课表'};
  const lead = {wecom:{corpName:'启航教育'},crmV2:{stage:'appointed',audit:[
    {changes:{stage:['new','appointed']}},{changes:{stage:['fake','other']}},
  ]}};
  const fields = {region:{manual:true,value:'广州',state:'value'}, needs:{source,value:'了解课表',state:'value'},
    concerns:{value:'无依据',state:'value'}, contact:{manual:true,value:'请电话联系 13912345678',state:'value'}};
  const read = () => customerProfile(lead,{view:()=>({fields})});
  assert.deepEqual(read().profile,{city:'广州',org:'启航教育',need:'了解课表',worry:'',buyer:'',preference:''});
  assert.deepEqual(read().reachedStages,['new','appointed']);
  assert.equal(read().profileSources.need.excerpt,source.excerpt);
  fields.contact.value='下午可以电话联系';
  assert.equal(read().profile.preference,'下午可以电话联系');
});

test('画像和阶段读取原客户资料及真实命令，不复制跟单写入，也不把缺失历史推断为已走过', async t => {
  const f = fixture(t);
  const id = 'profile';
  f.customer(id,f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,corpName:'第一校区'},
    contactRestriction:'联系号码 13912345678'});
  const portraitPath = 'customers/' + id + '/portrait';
  const initial = await f.http(portraitPath);
  const changes = {city:{value:'南京'}, needDirection:{value:'课程介绍'}, blocker:{value:'排期'}, decision:{value:'教务'}};
  await f.http(portraitPath,{body:{version:initial.version,changes}});
  const customer = f.storage.getCustomer(id);
  await f.http('customers/' + id + '/crm',{body:{version:customer.version,patch:{stage:'appointed'}}});
  const get = await f.http(detail(id));
  assert.deepEqual(get.profile,{city:'南京',org:'第一校区',need:'课程介绍',worry:'排期',buyer:'教务',preference:''});
  assert.equal(get.profileSources.city.source,'销售手动确认');
  assert.deepEqual(get.reachedStages,[customer.body.crmV2.stage,'appointed']);
  const post = await f.http(detail(id),{body:{action:'create',requestId:'record',title:'核对材料',kind:'check',day}});
  assert.deepEqual(post.profile,get.profile);
  assert.deepEqual(post.reachedStages,get.reachedStages);
  assert.deepEqual(post.interactionDays,get.interactionDays);
  assert.doesNotMatch(JSON.stringify(post), /13912345678/);
});

test('已成交、已结束、删除好友仅列入全部，只有明确停联才列入勿扰', async t => {
  const f = fixture(t);
  for (const stage of ['won','lost']) {
    f.customer(stage);
    await create(f,stage,'add-'+stage);
    f.storage.updateCustomer(stage,lead=>({...lead,crmV2:{...lead.crmV2,stage,terminalType:stage}}));
  }
  f.customer('removed',f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,removed:true}});
  f.customer('blocked',f.seller,{grade:'D'});
  const page = await f.http(list+'all');
  assert.deepEqual(page.planCounts,{all:4,late:0,today:0,wait:0,done:0,stop:1});
  const closed = page.items.filter(card=>card.planRestriction==='closed');
  assert.deepEqual(closed.map(card=>card.id).sort(),['lost','removed','won']);
  assert.ok(closed.every(card=>card.planBucket===null));
  assert.deepEqual((await f.http(list+'stop')).items.map(card=>card.id),['blocked']);
  assert.deepEqual((await f.http(queue)).today,{day,donePeople:0,totalPeople:0,slots:[]});
});

test('最后一项取消会覆盖空摘要；未列出、非本人、无权和其他工作号均不返回键', async t => {
  const f = fixture(t);
  f.customer('mine');
  f.customer('empty');
  f.customer('not-listed');
  f.customer('foreign',f.seller,{tenantKey:'other'});
  f.customer('different',f.seller,{wecom:{corpId:f.corp,memberId:'second'}});
  f.customer('other',f.manager);
  const task = await create(f,'mine','once');
  const url = queue+'?wecomAccount=wwTest:seller&visible=mine,empty,foreign,different,other,unknown';
  const before = (await f.http(url)).summaryByCustomer;
  assert.equal(before.mine.first.id,task.id);
  await f.http(detail('mine'),{body:{action:'cancel',requestId:'cancel',id:task.id,version:task.version}});
  const empty = {count:0,first:null,actions:[]};
  assert.deepEqual((await f.http(url)).summaryByCustomer,{mine:empty,empty});
  assert.equal((await f.http(queue)).summaryByCustomer,undefined);
});

test('搜索和切换工作号不消除本人跨工作号冲突，不计算他人或其他租户的安排', async t => {
  const f = fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'}});
  f.customer('alpha',f.seller,{grade:'A'});
  f.customer('beta',f.seller,{grade:'B',wecom:{corpId:f.corp,memberId:'second'}});
  f.customer('outside',f.manager);
  f.customer('foreign');
  await create(f,'foreign','foreign1');
  f.storage.updateCustomer('foreign',row=>({...row,tenantKey:'other'}));
  await create(f,'alpha','first');
  await create(f,'beta','second');
  await f.http(detail('outside'),{who:f.manager,body:{action:'create',day,kind:'call',start:'10:20',title:'其他人',requestId:'other'}});
  for (const filter of ['q=alpha','wecomAccount=wwTest:seller','grade=A','q=alpha&wecomAccount=wwTest:seller']) {
    const page = await f.http(list+'all&'+filter);
    assert.equal(page.planCounts.all,1);
    assert.deepEqual(page.items.map(card=>card.id),['alpha']);
    assert.equal(page.items[0].planSummary.first.conflictCount,2);
  }
  const boss = await f.http('customers?scope=all&planBucket=all&q=alpha',{who:f.boss});
  assert.equal(boss.items[0].planSummary.first.conflictCount,2);
  assert.equal((await f.http(queue+'?wecomAccount=wwTest:seller')).items[0].conflictCount,2);
  assert.deepEqual((await f.http('customers?wecomAccount=wwTest:seller')).items.map(card=>card.id),['alpha']);
});

test('archived=1 只列当前目标下已生成档案的本人客户，分页、搜索和权限不变，缺省不筛选',async t=>{
  const f=fixture(t,{cloud:true,feishuTargets:{tenantKey:'tenant',followup:{enabled:true,auto:true,parents:{fixture:'sellerNode'},space:'100',
    rootNode:'root',allowSalesSelfSelect:false,bitableEnabled:false}}});
  for (const id of ['a','b','c','plain','stale']) f.customer(id);
  f.customer('other',f.manager);
  const [target]=f.core.followup.folderScope();
  assert.ok(target);
  const bindings=f.storage.doc('customer-followup-bindings');
  for (const id of ['a','b','c','other']) bindings.set(id+'|'+target,{documentId:'doc-'+id,nodeToken:'node-'+id});
  bindings.set('stale|old-target',{documentId:'doc-stale',nodeToken:'node-stale'});
  const url=list+'all&archived=1';
  const all=await f.http(url);
  assert.deepEqual(all.items.map(c=>c.id).sort(),['a','b','c']);
  assert.equal(all.planCounts.all,3);
  const first=await f.http(url+'&limit=2');
  const next=await f.http(url+'&limit=2&cursor='+first.nextCursor);
  assert.deepEqual([...first.items,...next.items].map(c=>c.id).sort(),['a','b','c']);
  assert.equal(next.nextCursor,null);
  // 游标不能换筛选条件续用。
  await f.http(list+'all&limit=2&cursor='+first.nextCursor,{status:400});
  assert.deepEqual((await f.http(url+'&q=plain')).items,[]);
  assert.deepEqual((await f.http('customers?archived=true')).items.map(c=>c.id).sort(),['a','b','c']);
  for (const path of [list+'all',list+'all&archived=0']) assert.equal((await f.http(path)).items.length,5);
  assert.deepEqual((await f.http(url,{who:f.manager})).items.map(c=>c.id),['other']);
  await f.http(list+'all&archived=yes',{status:400});
});

test('没有配置档案目标时 archived=1 返回空名单',async t=>{
  const f=fixture(t);
  f.customer('a');
  assert.deepEqual((await f.http(list+'all&archived=1')).items,[]);
});
