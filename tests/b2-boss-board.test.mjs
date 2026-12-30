import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createBossBoardPluginService } from '../boss-board/service.mjs';
import { dailyStatuses } from '../sales-inbox/daily-accounts.mjs';
import { offlineDailyUpload } from './fixtures/daily-upload-offline.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { dailyInputs, dailyPreview, dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { ensureRedlineSchema } from '../sales-inbox/modules/evidence-guard/redline.mjs';
import { createAccountHealthMonitor } from '../sales-inbox/modules/evidence-guard/account-health.mjs';
import { createIntakeHostSync } from '../sales-inbox/modules/intake-master/host-sync.mjs';

const tenant = 'tenant';
const date = '2026-12-10';
const time = value => Date.parse(value + '+08:00');
const values = rows => Object.fromEntries(rows.map(row => [row.key,row.count]));
const sum = (rows,key) => rows.reduce((n,row) => n + row[key],0);

function setup(t) {
  const f = fixture(t);
  const { seller, manager, corp, storage, directory, now } = f;
  directory.bind(seller.id,{ corpId: 'wwSecond',userId: seller.name,name: '第二企微' });
  directory.forWeCom(corp,'queue','待认领');
  directory.forWeCom(corp,'unused','空待认领号');
  directory.forWeCom(corp,'hidden','忽略号');
  directory.ignoreUnclaimed(corp,'hidden',f.admin.id);
  const outsider = f.employee('outside','sales_rep');
  f.employee('hr-only','hr_admin');
  const foreign = f.employee('foreign','sales_rep','elsewhere','wwForeign');
  f.write(db => {
    db.prepare(`INSERT INTO wecom_account_profiles(corp_id,user_id,display_name,deputy_id,deputy_until,updated_at,updated_by)
      VALUES ('wwSecond',?,'直播号',?,?,?,?)`).run(seller.name,manager.id,new Date(now()+86400000).toISOString(),
        new Date(now()).toISOString(),seller.id);
    ensureEvidenceSchema(db);
    ensureRedlineSchema(db);
    createAccountHealthMonitor(db);
    const health = db.prepare('INSERT INTO account_health(corp_id,userid,status,updated_at) VALUES(?,?,?,?)');
    for (const [c,u,status] of [[corp,seller.name,'healthy'],['wwSecond',seller.name,'danger'],[corp,'queue','warning']])
      health.run(c,u,status,new Date(now()).toISOString());
  });
  createIntakeHostSync({ storage,tenantKey: tenant });
  const contact = new Date(time('2026-12-10T00:00')).toISOString();
  function card(id,p,user,stage,extra = {}) {
    storage.insertCustomer({ id,name: id,owner: { id: p.id,name: p.name },tenantKey: tenant,events: [],
      wecom: user == null ? {} : { corpId: corp, memberId: user },
      crmV2: { stage,terminalType: ['won','sleeping','lost'].includes(stage) ? stage : null,
        sabcGrade: 'A', gradeSource: 'manual', ...(stage !== 'new' && { firstContactAt: contact }) }, ...extra });
  }
  card('first',seller,seller.name,'new');
  card('second',seller,seller.name,'contacting',{ wecom: { corpId: 'wwSecond',memberId: seller.name },
    events: [{ type: 'follow', at: contact, employeeId: seller.id, quickTags: ['挖出痛点'] }] });
  card('unclaimed',seller,'queue','proposal',{ events: [{ type: 'follow', at: contact, quickTags: ['已接通'] }] });
  card('unlinked',manager,null,'appointed');
  card('won',seller,'card-only','won');
  card('sleep',seller,seller.name,'sleeping');
  card('lost',seller,seller.name,'lost');
  card('deleted',seller,seller.name,'proposal',{ wecom: { corpId: corp,memberId: seller.name,removed: true,removedBy: 'customer' } });
  card('legacy',seller,seller.name,'new',{ crmV2: null });
  card('past',seller,seller.name,'contacting',{ crmV2: { stage: 'contacting',firstContactAt: '2026-12-09T15:59:59Z',
    nextFollowAt: '2026-12-01' } });
  card('outside-card',outsider,outsider.name,'new');
  card('foreign',foreign,foreign.name,'new',{ tenantKey: 'elsewhere' });
  card('foreign-tenant',seller,seller.name,'new',{ tenantKey: 'elsewhere' });
  card('DEMO-1',seller,seller.name,'new');

  function batch(id,customer,corpId,owner,confirmed,direction,options = {}) {
    const observed = options.observed ?? confirmed;
    const stamp = new Date(observed).toISOString();
    f.write(db => {
      db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,
        batch_id,observed_at,occurred_at) VALUES(?,?,?,?,?,'fixture','screenshot_vlm',?,?,?)`)
        .run(id,tenant,corpId,customer,direction,id,stamp,stamp);
      db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,
        committed_at,owner_id,revoked_at) VALUES(?,?,?,?,?,?,?,?)`)
        .run(id,tenant,corpId,customer,JSON.stringify([id]),confirmed,owner,options.revoked ?? null);
    });
  }
  const today = dailyWindow(date);
  batch('s1','second','wwSecond',seller.id,today.start,'incoming');
  batch('s2','second','wwSecond',manager.id,now()-10,'incoming');
  batch('s3','second','wwSecond',seller.id,today.start-1,'incoming');
  batch('s4','unclaimed',corp,null,now()-8,'incoming');
  batch('out','first',corp,seller.id,now()-6,'outgoing');
  batch('revoked','sleep',corp,seller.id,now()-5,'incoming',{ revoked: now() });
  batch('stale','lost',corp,seller.id,now()-4,'incoming',{ observed: today.start-7*3600000 });
  batch('wrong-corp','first','wwOther',seller.id,now()-3,'incoming');
  batch('day-end','won',corp,seller.id,today.end,'incoming');
  batch('private-owner','legacy',corp,outsider.id,now()-1,'incoming');
  f.write(db => {
    const fact = db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,state_changed,created_at) VALUES(?,?,?,?,?,?,?,'2026-12-10',?,?,'2026-12-10')`);
    for (const [key,customer,c,user,owner,type,day,changed] of [
      ['a','first',corp,seller.name,seller.id,'added'],['b','first',corp,'queue',seller.id,'re_added'],
      ['c','second','wwSecond',seller.name,seller.id,'added'],['d','first',corp,seller.name,seller.id,'deleted_by_customer'],
      ['e','unlinked',corp,'',manager.id,'added'],['f','old',corp,seller.name,seller.id,'added','2026-12-01'],
      ['g','outside',corp,seller.name,outsider.id,'added'],['h','noise',corp,seller.name,seller.id,'added',date,0],
    ]) fact.run(key,tenant,c,customer,user,owner,type,day ?? date,changed ?? 1);
    const alert = db.prepare(`INSERT INTO redline_alerts(id,tenant_key,corp_id,customer_id,owner_id,level,category,
      evidence_id,quote_redacted,reason,status,created_at) VALUES(?,?,?,?,?,'P0','risk',?,'private','private',?,'2026-12-10')`);
    for (const [id,c,customer,owner,status] of [['r1','wwSecond','second',seller.id],['r2','wwSecond','second',seller.id],
      ['r3',corp,'missing',manager.id],['r4',corp,'outside-card',outsider.id],['r5',corp,'first',seller.id,'dismissed']])
      alert.run(id,tenant,c,customer,owner,id,status ?? 'open');
  });
  for (const [id,owner,at,status] of [['d1',seller.id,today.start,'confirmed'],['d2',seller.id,now(),'confirmed'],
    ['out',seller.id,today.start-1,'confirmed'],['end',seller.id,today.end,'confirmed'],['revoked',seller.id,now(),'revoked'],
    ['other',outsider.id,now(),'confirmed']]) {
    storage.doc('customer-deals').set(id,{ customerId: 'second',ownerId: owner,source: 'manual',status,amount: 1,
      createdAt: new Date(at).toISOString() });
  }
  const boss = actorContext(f.boss.id,'boss',null,{ tenantId: tenant });
  const team = { ...boss, realActorId: manager.id, dataScope: 'TEAM', teamIds: ['ours'],
    scopeOf: () => 'TEAM', teamsFor: id => id === seller.id ? ['ours'] : [] };
  const board = (actor = team,query = {}) => f.core.bossBoardHost.readSalesBoard({
    asOf: new Date(now()).toISOString(), timezone: 'Asia/Shanghai',range: 'today',...query },actor);
  return { ...f, board,boss,team,outsider };
}

test('V2 snapshot, four date-scoped flows, communication and deal boundaries', async t => {
  const f = setup(t);
  const board = await f.board();
  assert.deepEqual(values(board.v2Funnel.stages),{ new: 1,contacting: 2,proposal: 1,appointed: 1,won: 1 });
  assert.deepEqual(board.v2Funnel.stages.map(s => s.label),['新客 · 待上传','沟通中','方案报价','已约时间','已成交']);
  assert.deepEqual(board.v2Funnel.closed,{ sleeping: 1,lost: 1 });
  assert.deepEqual(values(board.v2Funnel.flow),{ added: 3,firstContacted: 7,effectiveComm: 3,won: 2 });
  assert.ok(board.v2Funnel.flow.every(s => s.definition));
  const leads = f.storage.listCustomers().map(r => r.body).filter(l => l.tenantKey === tenant);
  const window = dailyWindow(date);
  const daily = f.storage.read(db => dailyPreview({ window, date, today: date, people: [f.seller,f.manager],leads,
    ...dailyInputs(db,tenant,window.start,window.end), deals: f.storage.doc('customer-deals').entries().map(([,d]) => d) }));
  assert.equal(values(board.v2Funnel.flow).effectiveComm,daily.totals.communicationConfirmed);
  assert.equal(values(board.v2Funnel.flow).won,daily.totals.sales);
  const week = await f.board(f.team,{ range: 'week' });
  assert.deepEqual(values(week.v2Funnel.flow),{ added: 3,firstContacted: 8,effectiveComm: 5,won: 3 });
  assert.deepEqual(week.v2Funnel.stages,board.v2Funnel.stages);
});

test('account and sales matrices reconcile with summary, period flow and health', async t => {
  const f = setup(t);
  const board = await f.board();
  const { byWecomAccount: rows,bySales:sales,v2Summary:summary } = board;
  const second = rows.find(a => a.corpId === 'wwSecond');
  assert.deepEqual([second.userId,second.displayName,second.personId,second.personName,second.deputyId,second.deputyName,
    second.customers,second.newCustomers,second.firstContacted,second.effectiveComm,second.redlineOpen,second.health],
    [f.seller.name,'直播号',f.seller.id,f.seller.name,null,null,1,1,1,1,2,'danger']);
  const queue = rows.find(a => a.userId === 'queue');
  assert.deepEqual([queue.personId,queue.displayName,queue.customers,queue.effectiveComm,queue.health],[null,'待认领',1,1,'warning']);
  assert.equal(rows.find(a => a.userId === 'card-only').customers,1);
  const fallback = rows.at(-1);
  assert.deepEqual([fallback.corpId,fallback.userId,fallback.displayName,fallback.customers,fallback.newCustomers,fallback.redlineOpen],
    [null,null,'未关联企微号',1,1,1]);
  const rep = sales.find(p => p.personId === f.seller.id);
  assert.deepEqual(rep.accounts,rows.filter(a => a.personId === f.seller.id)
    .map(({corpId,userId,displayName}) => ({corpId,userId,displayName})));
  assert.equal(rep.accounts.length,2);
  assert.equal(rep.health,'danger');
  assert.equal(rep.effectiveComm,3);
  assert.equal(summary.riskyAccounts,2);
  assert.equal(rows.filter(a => ['warning','danger'].includes(a.health)).length,summary.riskyAccounts);
  for (const key of ['newCustomers','deletedByCustomer','p0Urgent','p1Overdue','saPipeline','saOverdue','uploadWeekDone','uploadSuggested','redlineOpen']) {
    assert.equal(sum(rows,key),summary[key],key);
    assert.equal(sum(sales,key),summary[key],key);
  }
  for (const key of ['firstContacted','effectiveComm']) {
    assert.equal(sum(rows,key),values(board.v2Funnel.flow)[key]);
    assert.equal(sum(sales,key),sum(rows,key));
  }
  assert.equal(sum(rows,'customers'),10);
  assert.equal(sum(sales,'customers'),10);
  assert.equal(summary.singleDeleteRate,1/3);
  assert.equal(board.alerts.find(a => a.id.startsWith('v2:redline:')).count,3);
});

test('V4 看板和日报共用纯轮询首加，未绑号单列，转接不会改获客号', async t => {
  const f = fixture(t), { seller, manager, corp, directory } = f;
  const enteredAt = new Date(f.now()).toISOString();
  const queue = directory.leadOwner(corp, 'queue', '待认领');
  for (const [id, owner, member, way] of [['lead',manager,seller.name,16],['waiting',queue,'queue',16],['transfer',manager,manager.name,202]]) {
    f.customer(weComCustomerId(corp, id), owner, { enteredAt, wecom: { corpId: corp, externalId: id, memberId: owner === manager ? manager.name : member,
      addedMemberId: member, addWay: way, relations: [{ memberId: member, enteredAt, addWay: way }] } });
  }
  const read = () => f.core.bossBoardHost.readSalesBoard({ range: 'today', asOf: enteredAt, timezone: 'Asia/Shanghai' },
    actorContext(f.boss.id,'boss',null,{ tenantId: tenant }));
  const board = await read();
  assert.equal(board.v2Summary.newCustomers, 2);
  assert.equal(board.acquisitions.unclaimed, 1);
  assert.equal(board.bySales.find(x => x.personId === seller.id).newCustomers, 1);
  assert.equal(board.byWecomAccount.find(x => x.userId === 'queue').newCustomers, 1);
  assert.equal(board.byWecomAccount.find(x => x.userId === manager.name).newCustomers, 0);
  assert.equal(board.members.find(x => x.personId === seller.id).businessActivity.newCustomers, 1);
});

test('原号待接管在全公司日报和看板单列，接管后清零，历史新增不记给新人', async t => {
  const {createOffboarding}=await import('../sales-inbox/core/offboarding.mjs');
  const {dailyAccountDirectory,dailyAccountPreview}=await import('../sales-inbox/daily-accounts.mjs');
  const f=fixture(t), {storage,accounts,now,seller,manager,admin,corp}=f;
  const enteredAt=new Date(now()).toISOString();
  const leaving=createOffboarding({storage,accounts,now,rolesFor:p=>accounts.officeRolesFor(p),settings:{get:()=>null},
    tenant:()=>tenant,appId:()=> 'app',platforms:{}});
  f.customer(weComCustomerId(corp,'old'),seller,{enteredAt,wecom:{
    corpId:corp,memberId:seller.name,externalId:'old',addWay:16}});
  f.advance(1000);
  leaving.feishuEvent({header:{tenant_key:tenant,app_id:'app',event_type:'contact.user.deleted_v3',event_id:'gone'},
    event:{object:{user_id:seller.name}}});
  const totals=async(expected)=>{
    const query={range:'today',asOf:new Date(now()).toISOString(),timezone:'Asia/Shanghai'};
    const board=await f.core.bossBoardHost.readSalesBoard(query,actorContext(f.boss.id,'boss',null,{tenantId:tenant}));
    const window=dailyWindow(date);
    const daily=dailyAccountPreview({date,window,rosterStart:window.start,leads:storage.listCustomers().map(r=>r.body),
      directory:storage.read(db=>dailyAccountDirectory(db,tenant,corp)),...storage.read(db=>dailyInputs(db,tenant,window.start,window.end))});
    for (const a of [daily.acquisitions,board.acquisitions]) assert.deepEqual([a.daily,a.unclaimedHeld,a.takeoverHeld],[1,0,expected]);
    assert.equal(board.bySales.find(p=>p.personId===manager.id).newCustomers,0);
    const limited=await f.core.bossBoardHost.readSalesBoard({...query,personIds:[manager.id]},actorContext(f.boss.id,'boss',null,{tenantId:tenant}));
    assert.equal(limited.acquisitions.takeoverHeld,0);
  };
  await totals(1);
  leaving.assignAccount(seller.id,{...leaving.list().items[0].accounts[0],mode:'reuse',successorId:manager.id},admin.id);
  leaving.verifyAccount(manager.id,leaving.takeoversFor(manager.id)[0],{corpId:corp,userId:seller.name});
  leaving.acceptAccount(manager.id,leaving.takeoversFor(manager.id)[0]);
  await totals(0);
});

test('V4 企业汇总保留同日离岗前获客和已证实的历史队列，个人范围不借用汇总', async t => {
  const f = fixture(t), {seller,manager,corp,directory} = f;
  const at = new Date(f.now()).toISOString();
  const queue = directory.leadOwner(corp,'legacy','历史号');
  f.write(db=>db.prepare("UPDATE unclaimed_wecom_accounts SET tenant_key=? WHERE user_id='legacy'").run(tenant));
  f.customer(weComCustomerId(corp,'former'),manager,{enteredAt:at,wecom:{corpId:corp,externalId:'former',
    memberId:manager.name,addedMemberId:seller.name,addWay:16,relations:[{memberId:seller.name,enteredAt:at,addWay:16}]}});
  for (const key of ['old','away']) f.customer(weComCustomerId(corp,key),queue,{
    tenantKey:key==='old'?undefined:'other',enteredAt:'2026-11-01T00:00:00Z',
    wecom:{corpId:corp,memberId:'legacy',externalId:key}});
  f.advance(1000);
  f.write(db=>{
    db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(seller.id);
    db.prepare("UPDATE employee_wecom_accounts SET status='unbound',unbound_at=? WHERE employee_id=?")
      .run(new Date(f.now()).toISOString(),seller.id);
  });
  const read = extra=>f.core.bossBoardHost.readSalesBoard({range:'today',asOf:new Date(f.now()).toISOString(),
    timezone:'Asia/Shanghai',...extra},actorContext(f.boss.id,'boss',null,{tenantId:tenant}));
  const board = await read({});
  assert.deepEqual([board.v2Summary.newCustomers,board.acquisitions.former,board.acquisitions.unclaimedHeld],[1,1,1]);
  assert.equal(board.bySales.some(p=>p.personId===seller.id),false);
  assert.equal(board.bySales.find(p=>p.personId===manager.id).newCustomers,0);
  const narrow = await read({personIds:[manager.id]});
  assert.deepEqual([narrow.acquisitions.former,narrow.acquisitions.unclaimedHeld],[0,0]);
});

test('看板新增兼容纯轮询，恢复按客户和日期去重，同日接待事实优先', async t => {
  const f = fixture(t), { seller, manager, corp, storage } = f;
  const id = weComCustomerId(corp, 'returning');
  const restored = at => ({ type: 'wecom-restored', at: at + ':00+08:00' });
  f.customer(id, seller, { enteredAt: '2026-12-01T08:00:00+08:00', events: [
    restored('2026-12-10T09:00'), restored('2026-12-10T08:00'), restored('2026-12-08T08:00'),
    { ...restored('2026-12-07T08:00'), revokedAt: '2026-12-07T09:00:00+08:00' },
  ] });
  const board = range => f.core.bossBoardHost.readSalesBoard({ range, asOf: new Date(f.now()).toISOString(),
    timezone: 'Asia/Shanghai' }, actorContext(f.boss.id, 'boss', null, { tenantId: tenant }));
  const today = await board('today');
  assert.equal(today.members.find(p => p.personId === seller.id).businessActivity.newCustomers, 1);
  assert.equal(today.v2Summary.newCustomers, 1);
  assert.equal(values(today.v2Funnel.flow).added, 1);
  assert.equal((await board('week')).v2Summary.newCustomers, 2);
  createIntakeHostSync({ storage, tenantKey: tenant });
  f.write(db => db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
    owner_id,event_type,occurred_at,business_date,state_changed,created_at) VALUES('r',?,?,?,?,?,'re_added',?,?,1,?)`)
    .run(tenant, corp, id, manager.name, manager.id, '2026-12-10T09:30:00+08:00', date, date));
  const week = await board('week');
  assert.equal(week.v2Summary.newCustomers, 2);
  for (const person of [seller, manager]) {
    assert.equal(week.bySales.find(p => p.personId === person.id).newCustomers, 1);
    assert.equal(week.byWecomAccount.find(a => a.userId === person.name).newCustomers, 1);
  }
});

test('有效沟通按经办人和历史负责人归属，录音优先业务归属，合计和期间跨人去重', t => {
  const f = fixture(t), { storage, seller, manager, accounts } = f;
  const at = '2026-12-10T08:00:00+08:00', later = '2026-12-10T09:00:00+08:00';
  const note = employeeId => ({ type: 'follow', employeeId, at, quickTags: ['挖出痛点'] });
  f.customer('handoff', seller, { events: [{ type: 'handoff', fromOwner: manager, toOwner: seller, at: later }, note('gone')] });
  f.customer('mixed', seller, { events: [note(manager.id), { ...note(seller.id), at: later }] });
  f.customer('phone');
  f.customer('ignored', seller, { events: [{ ...note(seller.id), revokedAt: later }, { ...note(seller.id), at: '2026-12-09T08:00:00+08:00' }] });
  f.customer('foreign', seller, { tenantKey: 'elsewhere', events: [note(seller.id)] });
  f.write(db => db.prepare('INSERT INTO phone_recordings VALUES (?, ?, ?, ?, ?, ?)')
    .run('audio', 'phone', tenant, 'fixture', at, JSON.stringify({ uploadedAt: at, businessOwner: manager.id, uploadedBy: seller.id })));
  const window = dailyWindow(date);
  const daily = storage.read(db => dailyPreview({ window, date, today: date, people: [seller, manager],
    leads: storage.listCustomers().map(r => r.body), ...dailyInputs(db, tenant, window.start, window.end) }));
  assert.deepEqual(daily.rows.map(r => [r.communicationConfirmed, r.phoneCalls]), [[0, 0], [3, 1]]);
  assert.equal(daily.totals.communicationConfirmed, 3);
  const signals = collectSalesBoardV2Signals({ storage, accounts, tenantKey: tenant, at: f.now(),
    dates: [date, '2026-12-08'], scoped: () => true, reviewAllowed: false });
  assert.equal(signals.effectiveComm, 3);
  assert.equal(signals.bySales.find(p => p.personId === manager.id).effectiveComm, 3);
});

test('team, explicit roster, review scopes and tenant keep rows and metadata scoped', async t => {
  const f = setup(t);
  const full = await f.board(f.boss);
  assert.ok(full.byWecomAccount.some(a => a.userId === 'unused' && a.customers === 0));
  assert.ok(!full.byWecomAccount.some(a => ['foreign','hidden','hr-only'].includes(a.userId)));
  const narrow = await f.board(f.team,{ personIds:[f.seller.id,f.outsider.id] });
  assert.deepEqual(narrow.bySales.map(p => p.personId),[f.seller.id]);
  assert.ok(!narrow.byWecomAccount.some(a => ['outside','unused','supervisor'].includes(a.userId) || a.userId === null));
  assert.equal(narrow.byWecomAccount.find(a => a.corpId === 'wwSecond').deputyId,null);
  assert.equal(narrow.v2Summary.newCustomers,2);
  assert.equal(narrow.v2Summary.redlineOpen,2);
  assert.equal(narrow.bySales[0].effectiveComm,3);
  const partialReview = await f.board({ ...f.team,scopeOf: p => p === 'quality:review' ? 'SELF' : 'TEAM' });
  assert.equal(partialReview.v2Summary.redlineOpen,1);
  assert.equal(partialReview.byWecomAccount.find(a => a.corpId === 'wwSecond').redlineOpen,0);
  const noReview = await f.board({ ...f.team,permissions: f.team.permissions.filter(p => p !== 'quality:review') });
  assert.ok([...noReview.byWecomAccount,...noReview.bySales].every(r => r.redlineOpen === null));
  assert.ok(!noReview.alerts.some(a => a.id?.startsWith('v2:redline:')));
  assert.ok(!JSON.stringify(noReview).includes('private'));
  const empty = await f.board(f.boss,{ personIds:[] });
  assert.deepEqual([empty.bySales,empty.byWecomAccount],[[],[]]);
  assert.deepEqual(Object.values(values(empty.v2Funnel.flow)),[0,0,0,0]);
  f.advance(86400000);
  const expired = await f.board();
  assert.equal(expired.byWecomAccount.find(a => a.corpId === 'wwSecond').deputyId,null);
});

test('F16 昨日日报按有业务的绑定号查回执，只提示缺交号的显示名', async t => {
  const f = setup(t), yesterday = '2026-12-09';
  const enteredAt = yesterday + 'T10:00:00+08:00';
  // The two accounts were already verified when yesterday's business occurred.
  f.write(db => db.prepare('UPDATE employee_wecom_accounts SET bound_at=? WHERE employee_id=?').run(enteredAt,f.seller.id));
  const active = (id, corpId, memberId) => f.customer(weComCustomerId(corpId, id), f.seller, { enteredAt,
    wecom: { corpId, memberId, externalId: id } });
  const alerts = async () => (await f.board()).alerts.filter(a => a.id.startsWith('radar:daily:'));
  active('unbound', f.corp, 'queue');
  f.customer(weComCustomerId(f.corp, 'idle'), f.seller, { enteredAt: '2026-12-08T10:00:00+08:00' });
  assert.deepEqual(await alerts(), []);
  active('main', f.corp, f.seller.name);
  active('live', 'wwSecond', f.seller.name);
  const both = await alerts();
  assert.equal(both.length, 1);
  assert.match(both[0].label, /（直播号、seller）/);
  const receipts = f.storage.doc('personnel-feishu-sync');
  const submit = corp => receipts.set(yesterday + '|WA-' + corp + '-seller', { receipt: { date: yesterday, recordId: 'rec' + corp } });
  submit(f.corp);
  const missing = await alerts();
  assert.equal(missing.length, 1);
  assert.equal(missing[0].personId, f.seller.id);
  assert.match(missing[0].label, /（直播号）/);
  submit('wwSecond');
  assert.deepEqual(await alerts(), []);
});

test('手机看板 S/A 汇总、按人、按号与下钻名单一致，逾期仅取储备客户的交集', async t => {
  const f = fixture(t), { seller, manager, boss, corp, storage } = f;
  for (const [id, sabcGrade, stage, owner, overdue] of [
    ['active', 'S', 'contacting', seller], ['late', 'A', 'contacting', manager, true],
    ['won', 'S', 'won', seller], ['lost', 'A', 'lost', seller], ['sleeping', 'S', 'sleeping', seller],
    ['removed', 'S', 'contacting', seller, true], ['nonTarget', 'S', 'contacting', seller, true],
    ['lower', 'B', 'contacting', manager, true],
  ]) {
    storage.insertCustomer({ id: weComCustomerId(corp, id), name: id, tenantKey: tenant, owner: { id: owner.id, name: owner.name }, events: [],
      wecom: { corpId: corp, memberId: owner.name, externalId: id, removed: id === 'removed' },
      crmV2: { stage, terminalType: stage === 'contacting' ? null : stage, sabcGrade, gradeSource: 'manual',
        nonTarget: id === 'nonTarget', nextFollowAt: overdue ? '2026-12-09' : '2026-12-11' } });
  }
  const service = createBossBoardPluginService({ getHost: () => f.core.bossBoardHost, now: f.now });
  const { token } = f.sessions.issue(boss.id, { sessionKind: 'boss_feishu' });
  const response = await service.handleWeb(new Request('https://offline.example/api/boss-board/v1/departments/sales', {
    headers: { authorization: 'Bearer ' + token },
  }));
  assert.equal(response.status, 200);
  const { v2Summary, bySales, byWecomAccount, focus } = await response.json();
  const list = (extra = '') => f.http('customers?focus=saPipeline' + extra, { who: boss });
  const ids = page => page.items.map(c => c.id).sort();
  const all = await list(), overdue = await list('&bucket=P1_OVERDUE');
  assert.deepEqual(ids(all), [weComCustomerId(corp, 'active'), weComCustomerId(corp, 'late')].sort());
  assert.deepEqual(ids(overdue), [weComCustomerId(corp, 'late')]);
  assert.deepEqual(focus.map(c => c.id).sort(), ids(all));
  assert.equal(all.counts.P1_OVERDUE, 1);
  assert.deepEqual([v2Summary.saPipeline, v2Summary.saOverdue, v2Summary.saHealth], [2, 1, 0.5]);
  assert.equal(v2Summary.saPipeline, all.items.length);
  assert.equal(v2Summary.saOverdue, overdue.items.length);
  for (const person of [seller, manager]) {
    const rep = bySales.find(row => row.personId === person.id);
    const account = byWecomAccount.find(row => row.corpId === corp && row.userId === person.name);
    const filter = '&wecomAccount=' + corp + ':' + person.name;
    const page = await list(filter);
    assert.deepEqual(ids(page), ids(await list('&ownerId=' + person.id)));
    assert.deepEqual(ids(await list(filter + '&ownerId=' + (person === seller ? manager.id : seller.id))), []);
    const late = await list(filter + '&bucket=P1_OVERDUE');
    for (const row of [rep, account]) {
      assert.deepEqual([row.saPipeline, row.saOverdue], [page.items.length, late.items.length]);
    }
  }
});

test('手机 S/A 看板只统计在职销售名下可查的客户，健康度按汇总人数保留两位小数', async t => {
  const f = fixture(t);
  const former = f.employee('former', 'sales_rep');
  const hr = f.employee('only-hr', 'hr_admin');
  f.write(db => db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(former.id));
  for (const owner of [f.seller, f.manager, f.admin, former, hr]) {
    f.customer(weComCustomerId(f.corp, owner.name), owner, { grade: 'S', nextAt: owner === f.seller ? '2026-12-01' : '2026-12-11' });
  }
  f.customer(weComCustomerId('unknown', 'other'), f.seller, { grade: 'S', wecom: { corpId: 'unknown', memberId: 'seller' } });
  const { token } = f.sessions.issue(f.boss.id, { sessionKind: 'boss_feishu' });
  const board = await f.core.bossBoardHost.readSalesBoard({ asOf: new Date(f.now()).toISOString(),
    timezone: 'Asia/Shanghai', range: 'today' }, f.sessions.verify(token).actor);
  const page = await f.http('customers?focus=saPipeline', { who: f.boss });
  assert.deepEqual([board.v2Summary.saPipeline, board.v2Summary.saOverdue, board.v2Summary.saHealth], [3, 1, 0.67]);
  assert.deepEqual(page.items.map(c => c.id).sort(), board.focus.map(c => c.id).sort());
  assert.equal(page.items.length, board.v2Summary.saPipeline);
  assert.equal((await f.http('customers?scope=all', { who: f.boss })).items.length, 5);
});

test('日报重点客户与看板 S/A 储备逐个客户一致，只保留正常、未删除的目标客户', t => {
  const { storage, accounts, corp, seller, now } = fixture(t);
  for (const [id, grade, stage, terminalType] of [
    ['active', 'S', 'contacting'], ['won', 'A', 'won'], ['lost', 'S', 'contacting', 'lost'],
    ['sleeping', 'A', 'sleeping', 'sleeping'], ['removed', 'S', 'new'], ['nonTarget', 'S', 'proposal'],
  ]) {
    storage.insertCustomer({ id, name: id, grade: id === 'active' ? 'B' : grade, tenantKey: tenant, owner: { id: seller.id },
      wecom: { corpId: corp, memberId: id, externalId: id, removed: id === 'removed' },
      crmV2: { stage, terminalType, sabcGrade: grade, gradeSource: 'manual', nonTarget: id === 'nonTarget' } });
  }
  storage.insertCustomer({ id: 'foreign', name: '外租户', tenantKey: 'other', owner: { id: seller.id },
    wecom: { corpId: corp, memberId: 'foreign' }, crmV2: { stage: 'new', sabcGrade: 'S' } });
  const daily = createSalesDaily({ now, tenantForDaily: () => tenant,
    loadLeads: () => storage.listCustomers().map(r => r.body), peopleFor: () => [seller] });
  const focus = daily.aggregate([date]).focus.map(row => row.id);
  const signals = collectSalesBoardV2Signals({ storage, accounts, tenantKey: tenant, at: now(), dates: [date],
    allowedPersonIds: [seller.id], scoped: () => true, reviewAllowed: false });
  // 每个客户单独放一个号，逐号核对名单，避免只比较总数。
  const pipeline = signals.byWecomAccount.filter(row => row.saPipeline).map(row => row.userId);
  assert.deepEqual(pipeline, ['active']);
  assert.deepEqual(focus, pipeline);
});

test('S23 家长 S、同行 A 和机构老板 S 只有目标客户计入汇总、销售及工作号的 S/A 储备', t => {
  const { storage, accounts, corp, seller, now } = fixture(t);
  for (const [identity, stage, sabcGrade, nonTarget] of [
    ['parent', 'new', 'S', true], ['competitor', 'contacting', 'A', true], ['chain_owner', 'new', 'S', false],
  ]) {
    storage.insertCustomer({ id: identity, name: identity, tenantKey: tenant, owner: { id: seller.id },
      wecom: { corpId: corp, memberId: seller.name, externalId: identity },
      crmV2: { stage, sabcGrade, gradeSource: 'manual', identity, nonTarget } });
  }
  const signals = collectSalesBoardV2Signals({ storage, accounts, tenantKey: tenant, at: now(), dates: [date],
    allowedPersonIds: [seller.id], scoped: () => true, reviewAllowed: false });
  const rep = signals.bySales.find(row => row.personId === seller.id);
  const account = signals.byWecomAccount.find(row => row.corpId === corp && row.userId === seller.name);
  assert.deepEqual([rep.customers, account.customers], [3, 3]);
  assert.deepEqual([signals.saPipeline, rep.saPipeline, account.saPipeline], [1, 1, 1]);
});

test('V2 aggregation loads customer cards once and groups each fact source once for all accounts', t => {
  const f = setup(t);
  const queries = [];
  let reads = 0;
  const storage = { read: fn => f.storage.read(db => fn({ prepare(sql) { queries.push(sql); return db.prepare(sql); } })),
    listCustomers(opts) { reads++; return f.storage.listCustomers(opts); } };
  const signals = collectSalesBoardV2Signals({ storage, accounts: f.accounts,tenantKey: tenant,at: f.now(),
    dates: ['2026-12-08','2026-12-10'],allowedPersonIds: [f.seller.id],scoped: () => true,
    reviewAllowed: true,canReviewOwner: () => true });
  assert.equal(reads,1);
  for (const table of ['intake_event_facts','confirmed_screenshot_batches','redline_alerts']) {
    const grouped = queries.filter(q => q.includes('FROM ' + table) && q.includes('GROUP BY'));
    assert.equal(grouped.length,1,table);
  }
  assert.equal(signals.effectiveComm,3);
});

test('sales department HTTP response includes zero-activity accounts and both matrices', async t => {
  const f = fixture(t);
  const service = createBossBoardPluginService({ getHost: () => f.core.bossBoardHost, now: f.now });
  const request = new Request('https://offline.example/api/boss-board/v1/departments/sales?range=week');
  const response = await service.handleApi(request, actorContext(f.boss.id,'boss',null,{ tenantId: tenant }));
  assert.equal(response.status,200);
  const body = await response.json();
  assert.equal(body.status,'ok');
  assert.ok(body.bySales.some(p => p.personId === f.seller.id && p.accounts.length === 1));
  assert.ok(body.byWecomAccount.some(a => a.personId === f.seller.id && a.customers === 0 && a.health === null));
  assert.ok(body.byWecomAccount.every(a => a.userId !== null));
  assert.equal(body.v2Summary.newCustomers,0);
  assert.deepEqual([body.v2Summary.saPipeline, body.v2Summary.saOverdue, body.v2Summary.saHealth], [0, 0, null]);
  assert.ok([...body.v2Funnel.flow,...body.v2Funnel.stages].every(s => s.count === 0));
});

test('成员日报读取绑定工作号回执，部分上传仍待上传，兼容旧人员回执', async t => {
  const f = setup(t), receipts = f.storage.doc('personnel-feishu-sync');
  const status = async () => (await f.board()).members.find(row => row.personId === f.seller.id).daily;
  for (const corpId of [f.corp, 'wwSecond']) {
    const externalId = 'today' + corpId;
    f.customer(weComCustomerId(corpId, externalId), f.seller, { enteredAt: date + 'T10:00:00+08:00',
      wecom: { corpId, memberId: f.seller.name, externalId } });
  }
  const submit = id => receipts.set(date + '|' + id, { receipt: { date, mode: 'manual', recordId: 'rec' + id } });
  assert.equal(await status(), '待上传');
  submit(f.seller.id);
  assert.equal(await status(), '已手动锁定');
  submit('WA-' + f.corp + '-seller');
  assert.equal(await status(), '待上传');
  submit('WA-wwSecond-seller');
  assert.equal(await status(), '已手动锁定');
});

test('自动上传按号汇总为成员状态，已撤回不能当已上传', async t => {
  const f = setup(t), upload = offlineDailyUpload(f.folder);
  const rep = f.employee('auto', 'sales_rep');
  f.directory.bind(rep.id, { corpId: 'wwSecond', userId: rep.name, name: rep.name });
  const status = async () => (await f.board(f.boss)).members.find(row => row.personId === rep.id).daily;
  const submit = (corp, mode) => upload.upload({ id: 'WA-' + corp + '-auto', name: rep.name }, date,
    () => ({ metrics: { communicationConfirmed: 1 }, activity: {} }), { mode });
  for (const corpId of [f.corp, 'wwSecond']) {
    const externalId = 'auto' + corpId;
    f.customer(weComCustomerId(corpId, externalId), rep, { wecom: { corpId, memberId: rep.name, externalId },
      events: [{ type: 'follow', at: new Date(f.now()).toISOString(), employeeId: rep.id, quickTags: ['已接通'] }] });
    await submit(corpId, 'automatic');
  }
  assert.equal(await status(), '已上传');
  await submit(f.corp, 'withdrawn');
  assert.equal(await status(), '已撤回');
});

test('成员状态保留旧回执，工作号有回执后只要求有业务的号上传', () => {
  const activity = [{ id: 'rep', dailyStatus: '已手动锁定' }];
  const busy = { employeeId: 'rep', hasBusiness: true };
  const uploaded = { ...busy, receipt: { mode: 'automatic' } };
  const status = (...rows) => dailyStatuses(activity, rows).get('rep');
  assert.equal(status(busy), '已手动锁定');
  assert.equal(status(uploaded, busy), '待上传');
  assert.equal(status(uploaded, { employeeId: 'rep', hasBusiness: false }), '已上传');
  assert.equal(status(uploaded, { ...busy, receipt: { mode: 'withdrawn' } }), '已撤回');
});
