import { dailyAccountPreview } from '../sales-inbox/daily-accounts.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dailyInputs, dailyPreview, dailyWindow, screenshotCustomers } from '../sales-inbox/daily-metrics.mjs';
import { applyWeComLifecycle, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { callViewApi, createDailyViews } from '../sales-inbox/daily-views.mjs';
import { createDailyChanges } from '../sales-inbox/daily-changes.mjs';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { dailyGroupCard, createDailyGroupNotice, createDailyService } from '../sales-inbox/core/reports.mjs';
import { createSalesDaily, businessDate } from '../sales-inbox/sales-daily.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const day = '2026-12-10';
const window = dailyWindow(day);
const people = ['甲','乙','丙','丁'].map((name, i) => ({ id: 'p' + i, name }));
const instant = (date, time) => date + 'T' + time + ':00+08:00';
const target = 'https://fixture.test/base?table=daily';
const accountLead = (id, owner, enteredAt = instant(day,'10:00')) => ({
  id, owner, enteredAt, wecom: { corpId: 'corp', memberId: owner.id },
});
const preview = (inputs = {}) => dailyAccountPreview({ date: day, today: day, window,
  rosterStart: window.end - 30 * 86400000, directory: { accounts: new Map() }, leads: [], ...inputs });

test('按人汇总仅在有工作号回执时读取目录，多日共用目录、客户、成交和录音', () => {
  const reads = { directory: 0, leads: 0, deals: 0, recordings: 0, screenshots: 0 };
  const accounts = new Map(people.map(p => ['WA-corp-' + p.id, { employeeId: p.id }]));
  const daily = createSalesDaily({
    peopleFor: () => people,
    loadLeads() { reads.leads++; return [accountLead('one', people[0])]; },
    deals: { all() { reads.deals++; return []; } },
    readRecordings() { reads.recordings++; return []; },
    readScreenshots() { reads.screenshots++; return []; },
    dailyPeople() { reads.directory++; return { accounts }; },
    dailyUpload: {
      accountIds: date => date === '2026-12-08' ? [] : [...accounts.keys()],
      receipt(id) {
        if (!accounts.has(id)) return null;
        assert.equal(id, 'WA-corp-p0');
        return { mode: 'automatic' };
      },
    },
  });
  const scoped = id => id === 'p0';
  daily.aggregate(['2026-12-08'], scoped);
  assert.equal(reads.directory, 0);
  const { reports } = daily.aggregate(['2026-12-09', day], scoped);
  assert.deepEqual(reports.map(r => r.activity.map(row => row.dailyStatus)), [['已上传'], ['已上传']]);
  assert.deepEqual(reads, { directory: 1, leads: 2, deals: 2, recordings: 2, screenshots: 3 });
});

test('V4 多号实加、首获、日报和当前持有独立，转接保留初始获客号及发生时员工', () => {
  const enteredAt = instant(day,'09:00');
  const lead = { ...accountLead('c', people[1], enteredAt), initialOwnerId: 'p0', handoffAt: instant(day,'12:00'),
    wecom: { corpId: 'corp', memberId: 'D', addedMemberId: 'C', addWay: 16, relations: [
      { memberId: 'C', enteredAt, addWay: 16 }, { memberId: 'C', enteredAt, addWay: 16 },
      { memberId: 'D', enteredAt: instant(day,'11:00'), addWay: 16 },
      { memberId: 'E', enteredAt: instant(day,'11:30'), addWay: 202 },
    ] } };
  const input = { leads: [lead], people, date: day, window };
  const account = preview(input), person = dailyPreview(input);
  assert.equal(account.rows.find(r => r.id === 'WA-corp-C')?.wechatAdded, 1);
  assert.equal(account.totals.wechatAdded, 1);
  assert.equal(person.rows[0].wechatAdded, 1);
  assert.equal(person.rows[1].wechatAdded, 0);
  assert.equal(account.acquisitions.actual, 2);
  assert.equal(account.acquisitions.first, 1);
  assert.equal(account.acquisitions.held, 1);
  assert.deepEqual(person.acquisitions, account.acquisitions);
});

test('V4 未绑定进线归号，按有效绑定时段补归一次，同日换人保持一行可追溯', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE people(id,feishu_tenant);
    INSERT INTO people VALUES('p0','t'),('p1','t');
    CREATE TABLE employee_wecom_accounts(corp_id,user_id,employee_id,bound_at,unbound_at,status,binding_status)`);
  const leads = ['09:00','11:00'].map((time,i) => {
    const enteredAt = instant(day,time);
    return { id:'c'+i,owner:{id:'unclaimed-slot'},tenantKey:'t',enteredAt,
      wecom:{corpId:'corp',memberId:'C',addedMemberId:'C',addWay:16,relations:[{memberId:'C',enteredAt,addWay:16}]} };
  });
  function read() {
    const input = {leads,people,date:day,window,...dailyInputs(db,'t',window.start,window.end)};
    return [preview(input),dailyPreview(input)];
  }
  const [start, unclaimed] = read();
  assert.equal(start.acquisitions.unclaimed,2);
  assert.equal(start.acquisitions.held,0);
  assert.equal(unclaimed.totals.wechatAdded,0);
  const bind = db.prepare("INSERT INTO employee_wecom_accounts VALUES('corp','C',?,?,?,?,'verified')");
  bind.run('p0',instant(day,'08:00'),instant(day,'10:00'),'unbound');
  bind.run('p1',instant(day,'10:00'),null,'active');
  for (let i=0;i<2;i++) {
    const [account,person] = read();
    assert.equal(account.rows.length,1);
    assert.equal(account.rows[0].mixedOperators,true);
    assert.equal(account.totals.wechatAdded,2);
    assert.equal(account.acquisitions.unclaimed,0);
    assert.deepEqual(person.rows.map(r=>r.wechatAdded),[1,1,0,0]);
    assert.deepEqual(person.rows.flatMap(r=>r.acquisitionRefs || []).sort(),account.rows[0].acquisitionRefs);
  }
});

test('V4 同刻多号待核，跨日重加按真实时间计数，补齐只刷新相应业务日', t => {
  const folder = mkdtempSync(join(tmpdir(),'v4-relations-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder,{recursive:true,force:true}); });
  const enteredAt = instant('2026-12-01','10:00');
  const lead = { ...accountLead('repeat',people[0],enteredAt), events:[], wecom:{corpId:'corp',memberId:'A',
    addedMemberId:'A',addWay:16,relations:[{memberId:'A',enteredAt,addWay:16}]} };
  storage.insertCustomer(lead);
  const changes = createDailyChanges(storage);
  changes.ack(day,changes.watch(day,window));
  const later = {memberId:'B',enteredAt:instant('2026-12-09','22:00'),addWay:16};
  storage.updateCustomer(lead.id,c=>({...c,wecom:{...c.wecom,relations:[...c.wecom.relations,later]}}));
  assert.deepEqual(changes.dirty(),[day]);
  const updated = storage.getCustomer(lead.id).body;
  const report = preview({leads:[updated]});
  assert.equal(report.totals.wechatAdded,1);
  assert.equal(report.acquisitions.first,0);
  assert.equal(report.rows.find(a=>a.id==='WA-corp-B').wechatAdded,1);
  updated.wecom.relations.push({...later,memberId:'C'});
  const tie = preview({leads:[updated]});
  assert.equal(tie.acquisitions.actual,2);
  assert.equal(tie.acquisitions.pending,1);
  assert.equal(tie.totals.wechatAdded,0);
});

test('22:00 starts the next report for friends, recording uploads and deal registration', () => {
  const times = ['21:59','22:00','22:01'].map(t => instant(day, t));
  const leads = times.map((enteredAt, i) => accountLead('c' + i, people[0], enteredAt));
  const inputs = { leads, recordings: lead => [{ uploadedAt: lead.enteredAt, uploadedBy: people[0].id }],
    deals: times.map((confirmedAt,i) => ({ customerId: 'c' + i, ownerId: people[0].id, date: day, confirmedAt, status: 'confirmed', amount: 3.1, paid: 2.1 })) };
  for (const [date, expected] of [[day, 1], ['2026-12-11', 2]]) {
    const { totals } = preview({ ...inputs, date, window: dailyWindow(date) });
    assert.deepEqual([totals.wechatAdded, totals.phoneCalls, totals.sales, totals.saleAmount, totals.paymentAmount],
      [expected, expected, expected, expected * 3.1, expected * 2.1]);
  }
  assert.equal(dailyWindow(day, { timezone: 'UTC' }).end, Date.parse(day + 'T22:00Z'));
});

test('新增聊天截图按上传日计有效沟通，销售单方跟进也算，跨日确认不重复，排除撤销和复用', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  ensureEvidenceSchema(db);
  function batch(id, customer, uploaded, confirmed, direction, { reference = id, revoked = null, tenant = 't' } = {}) {
    if (reference === id) db.prepare(`INSERT INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,observed_at,occurred_at)
      VALUES (?,?,'corp',?,?,'fixture','screenshot_vlm',?,?,?)`).run(id, tenant, customer, direction, id, new Date(uploaded).toISOString(), '2020-01-01');
    db.prepare(`INSERT INTO pending_screenshot_batches
      (batch_id,person_id,tenant_key,corp_id,customer_id,mismatch_reason,payload_json,media_refs_json,created_at,expires_at)
      VALUES (?,'p0',?,'corp',?,'','{}','[]',?,?)`).run(id, tenant, customer, uploaded, confirmed+1);
    db.prepare(`INSERT INTO confirmed_screenshot_batches
      (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,owner_id,revoked_at)
      VALUES (?,?,'corp',?,?,?,'p0',?)`).run(id, tenant, customer, JSON.stringify([reference]), confirmed, revoked);
  }
  const {start,end} = window;
  batch('a','one',start,start,'incoming');
  batch('b','one',end-2,end-1,'incoming',{ reference:'a' });
  batch('c','two',start,start,'outgoing');
  batch('d','three',start-1,start,'incoming');
  db.prepare("UPDATE pending_screenshot_batches SET created_at=? WHERE batch_id='d'").run(start);
  batch('e','four',end-1,end,'incoming');
  batch('f','five',start,start,'incoming',{ revoked:end });
  batch('g','six',start,start,'incoming',{ tenant:'other' });
  batch('h','seven',start-7*3600000,start,'incoming');
  const screenshots = screenshotCustomers(db, 't', start, end);
  assert.deepEqual(screenshots.map(r => [r.customerId,r.ownerId]), [['one','p0'],['two','p0'],['four','p0']]);
  const leads=['one','two','three','four','five','six','seven'].map(id=>accountLead(id,people[0]));
  const totals=preview({screenshots,leads}).totals;
  assert.deepEqual([totals.communicationConfirmed,totals.phoneCalls],[3,0]);
  assert.equal(dailyPreview({screenshots,leads,people,window}).totals.communicationConfirmed,3);
  batch('repeat','one',end+1,end+2,'incoming',{reference:'a'});
  assert.deepEqual(screenshotCustomers(db,'t',end,end+86400000),[]);
  batch('next','one',end+3,end+4,'outgoing');
  const tomorrow={start:end,end:end+86400000};
  const inputs={leads,window:tomorrow,screenshots:screenshotCustomers(db,'t',tomorrow.start,tomorrow.end)};
  assert.equal(preview(inputs).totals.communicationConfirmed,1);
  assert.equal(dailyPreview({...inputs,people}).totals.phoneCalls,0);
});

function ledger() {
  const docs = new Map();
  return { transaction: fn => fn(), doc(name) {
    if (!docs.has(name)) docs.set(name, new Map());
    return docs.get(name);
  } };
}

test('one team card, ordered detail, grouped idle people, retry backoff and immutable date/group UUID', async () => {
  const storage = ledger(), sent = [];
  let at = window.end;
  const cfg = { storage, now: () => at, logger: {}, readSyncConfig: () => ({ notify:{ feishu:{ dailyChatId:'oc_team' } } }),
    sendCard: async args => { sent.push(args); if (sent.length === 1) throw Error('lost response'); } };
  const data = preview({ leads: [0,1,1,2,3].map((p,i) => ({
    ...accountLead(String(i), people[p], instant('2026-12-08','10:00')),
    events: i < 3 ? [{ at: instant(day,'10:00'), quickTags: ['已接通'] }] : [],
  })) });
  await createDailyGroupNotice(cfg)(day, data, target);
  const resumed = createDailyGroupNotice(cfg);
  await resumed.retry(() => false);
  assert.equal(sent.length, 1);
  at += 60000;
  await Promise.all([resumed.retry(() => false), resumed(day, preview(), target)]);
  await resumed(day, preview(), target);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
  const card = sent[0].card;
  assert.equal(card.header.template,'purple');
  assert.equal(card.header.title.content,'销售日报 · 12月10日');
  assert.match(card.header.subtitle.content,/22:00.*22:00.*4 个号/);
  assert.deepEqual(card.elements.find(el => el.tag === 'table').rows.map(r => r.name), ['乙','甲']);
  assert.deepEqual(card.elements.flatMap(el => el.actions || []).map(a => [a.text.content,a.url]), [['打开人员日报表',target]]);
  assert.match(JSON.stringify(card), /今日无数据：丙、丁/);
  assert.doesNotMatch(JSON.stringify(card),/我的日报视图|跟进客户|手上SA级客户|工作详报/);
  await createFeishuServices({ env: {} }).sendFeishuGroupText(sent[1], () => ({
    async authorized(path, { method, payload }) {
      assert.equal(path, '/im/v1/messages?receive_id_type=chat_id');
      assert.equal(method, 'POST');
      assert.equal(payload.msg_type, 'interactive');
      assert.equal(payload.uuid, sent[0].idempotencyKey);
      assert.deepEqual(JSON.parse(payload.content), card);
      return { data: { message_id: 'om_fixture', chat_id: 'oc_team' } };
    },
  }));
  assert.equal(storage.doc('daily-team-notices').get(sent[0].idempotencyKey).status,'sent');
});

test('uncertain card after Feishu UUID lifetime stays pending human reconciliation', async () => {
  const storage = ledger();
  let at=window.end, sends=0;
  const cfg={storage, logger:{}, now:()=>at, readSyncConfig:()=>({notify:{feishu:{dailyChatId:'oc_team'}}}),
    sendCard:async()=>{ sends++; throw Error('timeout'); }};
  await createDailyGroupNotice(cfg)(day, preview(), target);
  at+=3600000;
  await createDailyGroupNotice(cfg).retry(()=>false);
  assert.equal(sends,1);
  assert.equal([...storage.doc('daily-team-notices').values()][0].status,'needs-review');
});

test('pause stops stats, manual writes, backfill, scheduled work and views', async () => {
  const unexpected = () => assert.fail('paused service performed work');
  const daily=createSalesDaily({paused:()=>true, loadLeads:unexpected, peopleFor:unexpected, readScreenshots:unexpected,
    dailyUpload:{upload:unexpected,ensureViews:unexpected}, notifyDaily:unexpected });
  await daily.tick();
  assert.deepEqual(daily.aggregate([day]).people, []);
  for (const action of [null,'daily-upload','daily-backfill']) {
    const response=await daily(new Request('https://fixture.test/daily?view=personnel-preview', action ? {
      method:'POST', headers:{'content-type':'application/json'},body:JSON.stringify({action,date:day}) }:{}),'manager');
    assert.equal(response.status,503);
  }
});

test('历史补传范围包含只有速记的业务日，未接通不产生有效沟通', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'daily-note-')), storage = initializeWorkbench(dir);
  t.after(() => { storage.close(); rmSync(dir, { recursive: true, force: true }); });
  storage.insertCustomer({ ...accountLead('old', people[0], instant('2026-10-01','10:00')), tenantKey: 't', events: [
    { at: instant('2026-12-08', '21:59'), quickTags: ['未接通'] },
    { at: instant('2026-12-08', '22:01'), quickTags: ['已接通'], employeeId: people[0].id },
  ] });
  const service = createDailyService({ storage, now: () => window.end, tenantForDaily: () => 't',
    load: () => storage.listCustomers().map(row => row.body), peopleFor: () => people, readSyncConfig: () => ({}), dossierQueue: {} });
  const get = async query => (await service(new Request('https://fixture.test/daily?view=' + query), 'manager')).json();
  assert.equal((await get('personnel-preview&date=2026-12-09')).totals.communicationConfirmed, 1);
  assert.equal(service.aggregate(['2026-12-09']).reports[0].preview.totals.communicationConfirmed, 1);
  assert.deepEqual((await get('backfill-preview&from=2026-12-08&to=2026-12-10')).activeDates, ['2026-12-09']);
});

test('one scheduled run survives restart, late changes only update the affected table row', async t => {
  const dir=mkdtempSync(join(tmpdir(),'daily-run-')), storage=initializeWorkbench(dir);
  t.after(()=>{storage.close();rmSync(dir,{recursive:true,force:true});});
  const customer=accountLead('fixture',people[0]);
  storage.insertCustomer(customer);
  let at=window.end-1, scans=0, sends=0;
  const remote=new Map(), writes=[];
  const upload={url:target,status(p,date,{metrics}) {
    const prior=remote.get(p.id);
    return {receipt:prior && {target},syncState:prior===JSON.stringify(metrics)?'synced':'updated'};
  }, async upload(p,date,snapshot) {writes.push(p.id);remote.set(p.id,JSON.stringify(snapshot().metrics));return {target};}};
  const create=()=>createSalesDaily({now:()=>at, loadLeads:()=>{scans++;return storage.listCustomers().map(r=>r.body);},
    peopleFor:()=>people, dailyUpload:upload, readDailyConfig:()=>({autoUpload:true}), changes:createDailyChanges(storage),
    runState:storage.doc('runs'), deals:{all:()=>storage.doc('customer-deals').entries().map(([,r])=>r)},
    notifyDaily:()=>{sends++;}});
  let service=create();
  await service.tick();
  assert.equal(scans,0);
  at+=61000;
  await Promise.all([service.tick(),service.tick()]);
  assert.equal(writes.length,1);
  const before=scans;
  service=create();
  await service.tick();
  assert.equal(scans,before);
  storage.doc('customer-deals').set('late',{ status:'confirmed', customerId:customer.id, ownerId:people[0].id, amount:6,paid:4,confirmedAt:instant(day,'21:59') });
  await service.tick();
  await service.tick();
  assert.deepEqual(writes,['WA-corp-p0','WA-corp-p0']);
  assert.equal(sends,1);
});

test('individual grid filters use field IDs, date sorting persists and existing personal grids are left intact', async () => {
  const views=new Map([['vewAll',{view_id:'vewAll',view_name:'全部日报',view_type:'grid'}]]);
  for (const [i, name] of ['已有人名','林','潘','宋'].entries())
    views.set('vewOld' + i, { view_id:'vewOld' + i, view_name:name, view_type:'grid', property:{ untouched:true } });
  const paths=[];
  let sortConfig = [];
  async function request(path,opts={}) {
    paths.push([path,opts]);
    if (path.includes('?')) return {items:[...views.values()]};
    if (opts.method==='POST') {
      const view={...opts.payload,view_id:'vewPerson' + views.size};
      views.set(view.view_id,view); return {view};
    }
    if (path.endsWith('/sort')) {
      if (opts.method === 'PUT') sortConfig = opts.payload.sort_config;
      return { sort_config: sortConfig };
    }
    const view=views.get(path.split('/').at(-1));
    if (opts.payload) Object.assign(view,opts.payload);
    return {view};
  }
  const options={ table:'tblDaily', registry:new Map(), fieldMapping:{日期:'业务日'}, logger:{warn:assert.fail},
    callFeishu:(action,args,table)=>action==='+field-list'?{fields:[{name:'销售',id:'fldSales'},{name:'业务日',id:'fldDate'},
      {name:'跟进客户',id:'fldOld'},{name:'超时没回',id:'fldFr'}]}:callViewApi(action,args,'base',table,request) };
  await createDailyViews(options)([people[0]]);
  await createDailyViews(options)([people[0]]);
  assert.equal(paths.filter(([,o])=>o.method==='POST').length,1);
  assert.deepEqual(views.get('vewPerson5').property,{filter_info:{conjunction:'and',conditions:[
    {field_id:'fldSales',operator:'is',value:'["甲"]'}]},hidden_fields:['fldOld','fldFr']});
  const writes = paths.filter(([p,o])=>p.endsWith('/sort') && o.method === 'PUT');
  assert.equal(writes.length, 1);
  const [sort] = writes;
  assert.deepEqual(sort,['/base/v3/bases/base/tables/tblDaily/views/vewPerson5/sort',{method:'PUT',payload:{sort_config:[{field:'业务日',desc:true}]}}]);
  await createDailyViews(options)([{...people[0],name:'新别名'}, {id:'WA-corp-collision',name:'已有人名'}]);
  assert.equal(views.get('vewPerson5').view_name,'甲');
  assert.equal(views.get('vewAll').view_name,'全部日报');
  assert.equal(views.size,7);
  assert.equal(views.get('vewPerson6').view_name,'新别名');
  assert.ok(paths.every(([path]) => !path.includes('vewOld')));
});

test('an update keeps old field values and writes just the ten current columns', async t => {
  const dir=mkdtempSync(join(tmpdir(),'daily-fields-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const names=Object.keys(dailyUploadFields);
  const row={跟进客户:9,约了时间:4,同步键:day+'|p0'};
  let written;
  const upload=createDailyUpload({table:'tblDaily',url:target,file:join(dir,'personnel-feishu-sync.json'),dateFor:businessDate,
    async callFeishu(action,args) {
      if(action==='+field-list') return {fields:Object.entries({...dailyUploadFields,跟进客户:'number',约了时间:'number'}).map(([name,type])=>({name,type}))};
      if(action==='+record-list') return {fields:names,data:[names.map(k=>row[k])],record_id_list:['rec1']};
      assert.equal(action,'+record-upsert');
      assert.ok(args.includes('rec1'));
      written=JSON.parse(args.at(-1));Object.assign(row,written);return {record_id:'rec1'};
    }});
  await upload.upload(people[0],day,()=>({metrics:{phoneCalls:2},activity:{}}));
  assert.deepEqual(Object.keys(written).sort(),['同步键','日期','销售','新加好友','有效沟通','打电话','成交单数','成交金额','收款金额','数据状态'].sort());
  assert.deepEqual([row.跟进客户,row.约了时间,row.打电话],[9,4,2]);
});

test('catch up the last armed cutoff on a morning restart without broadcasting pause-period history', async () => {
  const state = new Map(), sent = [];
  let at = window.end - 1000;
  const make = () => createSalesDaily({ now: () => at, runState: state, loadLeads: () => [accountLead('c',people[0])], peopleFor: () => people,
    readDailyConfig: () => ({ autoUpload: true }), dailyUpload: { url: target, upload: () => ({target}) },
    notifyDaily: date => sent.push(date) });
  await make().tick();
  assert.deepEqual(sent, []);
  at = Date.parse('2026-12-11T09:00:00+08:00');
  await make().tick();
  await make().tick();
  assert.deepEqual(sent, [day]);
  state.clear();
  await make().tick();
  assert.deepEqual(sent, [day]);
});

test('轮询恢复按业务日计入按号和按人新增，保留首次日期，同日恢复或接待事实只算一次', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE intake_event_facts(tenant_key, customer_id, owner_id, state_changed, event_type, occurred_at)');
  const first = '2026-12-01', enteredAt = instant(first, '10:00');
  const id = weComCustomerId('corp', 'returning');
  let lead = accountLead(id, people[0], enteredAt);
  Object.assign(lead.wecom, { externalId: 'returning', addedAt: enteredAt });
  const change = (kind, at, operationId) => {
    lead = applyWeComLifecycle(lead, { corpId: 'corp', externalId: 'returning', kind, operationId }, at, Error);
  };
  const fact = db.prepare("INSERT INTO intake_event_facts VALUES ('t',?,'p0',1,?,?)");
  function check(date, expected) {
    const window = dailyWindow(date), rosterStart = window.end - 30 * 86400000;
    const input = { date, today: day, window, leads: [lead] };
    const account = preview({ ...input, rosterStart, ...dailyInputs(db, 't', window.start, window.end, rosterStart) });
    const person = dailyPreview({ ...input, people, ...dailyInputs(db, 't', window.start, window.end) });
    assert.deepEqual([account.totals.wechatAdded, person.totals.wechatAdded, person.rows[0].wechatAdded],
      [expected, expected, expected], date);
  }
  change('removed', instant('2026-12-05', '10:00'), 'remove1');
  change('restored', instant(day, '09:00'), 'restore1');
  check(day, 1);
  check(first, 1);
  check('2026-12-05', 0);
  fact.run(id, 'added', enteredAt);
  check(day, 1);
  change('removed', instant(day, '10:00'), 'remove2');
  change('restored', instant(day, '11:00'), 'restore2');
  check(day, 1);
  fact.run(id, 're_added', instant(day, '11:00'));
  check(day, 1);
  check(first, 1);
  assert.deepEqual([lead.wecom.addedAt, lead.enteredAt], [enteredAt, enteredAt]);
});

test('同日首次添加、跨人重加和轮询恢复只归给一次，人员明细相加与按号合计一致', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE intake_event_facts(tenant_key, customer_id, owner_id, state_changed, event_type, occurred_at)');
  const lead = { ...accountLead('one', people[1]), initialOwnerId: people[0].id, handoffAt: instant(day, '11:00'),
    events: [{ type: 'wecom-restored', at: instant(day, '12:00') }] };
  const rosterStart = window.end - 30 * 86400000;
  const input = { date: day, window, today: day, people, leads: [lead] };
  function check() {
    const account = preview({ ...input, rosterStart, ...dailyInputs(db, 't', window.start, window.end, rosterStart) });
    const person = dailyPreview({ ...input, ...dailyInputs(db, 't', window.start, window.end) });
    assert.equal(account.totals.wechatAdded, 1);
    assert.equal(person.totals.wechatAdded, 1);
    assert.deepEqual(person.rows.map(row => row.wechatAdded), [1, 0, 0, 0]);
  }
  check();
  const fact = db.prepare("INSERT INTO intake_event_facts VALUES ('t','one',?,1,?,?)");
  fact.run('p1', 're_added', instant(day, '12:00'));
  fact.run('p0', 'added', instant(day, '10:00'));
  check();
});

test('已撤销的恢复不算新增，22 点恢复计入次日并归给恢复时的负责人', () => {
  const lead = { ...accountLead('returning', people[1], instant('2026-12-01', '10:00')),
    initialOwnerId: people[0].id, handoffAt: instant(day, '15:00'), events: [
      { type: 'wecom-restored', at: instant(day, '22:00') },
      { type: 'wecom-restored', at: instant(day, '21:59'), revokedAt: instant(day, '22:00') },
    ] };
  const input = { date: day, window, today: day, people, leads: [lead] };
  assert.equal(preview(input).totals.wechatAdded, 0);
  assert.equal(dailyPreview(input).totals.wechatAdded, 0);
  const next = { ...input, date: '2026-12-11', window: dailyWindow('2026-12-11') };
  assert.equal(preview(next).totals.wechatAdded, 1);
  assert.deepEqual(dailyPreview(next).rows.map(r => r.wechatAdded), [0, 1, 0, 0]);
  const friends = [{ ownerId: people[0].id, customerId: lead.id }];
  assert.deepEqual(dailyPreview({ ...next, friends }).rows.map(r => r.wechatAdded), [1, 0, 0, 0]);
});

test('intake re-adds are deduplicated, metadata events are excluded, and multiple recordings count separately', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE intake_event_facts(tenant_key, customer_id, owner_id, state_changed, event_type, occurred_at);
    CREATE TABLE phone_recordings(tenant, customer_id, body)`);
  const at = instant(day,'12:00');
  const insert = db.prepare("INSERT INTO intake_event_facts VALUES (?, 'c1','p0',?,?,?)");
  for (const [tenant, changed, type] of [['t',1,'added'],['t',1,'re_added'],['t',0,'added'],['other',1,'added']])
    insert.run(tenant, changed, type, at);
  for (let i=0;i<2;i++) db.prepare("INSERT INTO phone_recordings VALUES ('t','c1',?)")
    .run(JSON.stringify({ uploadedAt: at, uploadedBy: 'p0' }));
  const inputs = dailyInputs(db, 't', window.start, window.end, window.start - 29 * 86400000);
  const {totals} = preview({ ...inputs, leads:[{id:'c1', wecom:true, owner:people[0], enteredAt:at}] });
  assert.equal(totals.wechatAdded,1);
  assert.equal(totals.phoneCalls,2);
  assert.equal(totals.communicationConfirmed,1);
});

test('没有截图消息表时仍可统计本租户速记，外租户记录不进入按号日报', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,committed_at)');
  const leads = ['t', 'other'].map(tenantKey => ({ ...accountLead(tenantKey, people[0]), tenantKey,
    events: [{ quickTags: ['已接通'], at: instant(day,'14:00') }] }));
  const inputs = dailyInputs(db, 't', window.start, window.end, window.start - 29 * 86400000);
  assert.equal(preview({ ...inputs, leads }).totals.communicationConfirmed, 1);
});

test('30 report windows, authoritative addition facts, ignored screenshots and customer-level attribution', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE intake_event_facts(tenant_key, customer_id, state_changed, event_type, occurred_at)');
  const rosterStart = dailyWindow('2026-11-11').start;
  const lead = (id, ms) => accountLead(id,{id,name:id},new Date(ms).toISOString());
  const leads = [lead('recent',rosterStart), lead('expired',rosterStart-1), lead('later',window.end),
    lead('fact',rosterStart-1), lead('conflict',window.start), lead('activity',rosterStart-1), lead('wrong',rosterStart-1)];
  for (const [customer,ms] of [['fact',window.start],['fact',window.end-1],['conflict',rosterStart-1]])
    db.prepare("INSERT INTO intake_event_facts VALUES ('t',?,1,'added',?)").run(customer,new Date(ms).toISOString());
  const inputs = dailyInputs(db,'t',window.start,window.end,rosterStart);
  const result = preview({ ...inputs, rosterStart, leads,
    screenshots:[{corpId:'other',customerId:'wrong'}, ...[1,2].map(() => ({corpId:'corp',customerId:'activity',ownerId:'someone'}))],
    recordings:l => l.id === 'activity' ? [{uploadedAt:window.start, businessOwner:'wrong'}] : [],
    deals:[{status:'confirmed',customerId:'activity',ownerId:'wrong',confirmedAt:window.start,amount:3.12,paid:1.01}] });
  assert.deepEqual(result.rows.map(r => r.name), ['activity','fact','recent']);
  assert.deepEqual(result.rows.map(r => [r.wechatAdded,r.communicationConfirmed,r.phoneCalls,r.sales,r.saleAmount,r.paymentAmount]),
    [[0,1,1,1,3.12,1.01],[1,0,0,0,0,0],[0,0,0,0,0,0]]);
});

test('view permission failure is logged after a verified row and does not prevent card delivery', async () => {
  const warnings = [], posted = [];
  const ensureViews = createDailyViews({ table:'tblDaily', callFeishu:async()=>{throw Error('denied');},
    logger:{warn:(...args)=>warnings.push(args)} });
  const daily = createSalesDaily({ now:()=>window.end, loadLeads:()=>[accountLead('c',people[0])],peopleFor:()=>people,readDailyConfig:()=>({autoUpload:true}),
    dailyUpload:{url:target, upload:()=>({target}),ensureViews},notifyDaily:date=>posted.push(date) });
  await daily.tick();
  assert.equal(warnings.length,1);
  assert.deepEqual(posted,[day]);
});

test('lifting an observed pause after cutoff fills that day without replaying its card', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'daily-resume-'));
  const storage = initializeWorkbench(dir);
  t.after(() => { storage.close(); rmSync(dir, { recursive: true, force: true }); });
  const rows = [], cards = [];
  let at = window.end;
  const make = paused => createDailyService({ storage, paused: () => paused, now: () => at,
    readProfile: () => ({ timezone: 'Asia/Shanghai', daily: {cutoff:'22:00'}, automation:{autoUploadDaily:true} }),
    load: () => people.map(p => accountLead(p.id,p)), peopleFor: () => people, readSyncConfig: () => ({}), dossierQueue:{},
    dailyUpload:{url:target,upload:async (p,date)=>{rows.push([p.id,date]);return {target};}},
    notifyDaily: async date => cards.push(date), dailyAllowed:()=>true, uploadConfigured:true });
  await make(true).tick();
  const service = make(false);
  await service.tick();
  assert.equal(rows.length, people.length);
  assert.deepEqual(cards, []);
  at += 86400000;
  await service.tick();
  assert.deepEqual(cards, ['2026-12-11']);
});

test('saved business profile with the old 21:30 cutoff reads as 22:00; other custom cutoffs stay', async () => {
  const { createBusinessProfile, defaultBusinessProfile } = await import('../sales-inbox/business-profile.mjs');
  for (const [stored, expected] of [['21:30', '22:00'], ['20:00', '20:00']]) {
    const base = defaultBusinessProfile();
    const saved = { ...base, revision: 3, daily: { ...base.daily, cutoff: stored } };
    const settings = { get: () => saved, setMany() {} };
    const profile = createBusinessProfile({ settings, storage: { readOnly: true }, defaults: defaultBusinessProfile });
    assert.equal(profile.read().daily.cutoff, expected);
  }
  assert.equal(defaultBusinessProfile().daily.cutoff, '22:00');
});

test('missing sort permission warns once and still keeps filter and hidden columns', async () => {
  const { createDailyViews } = await import('../sales-inbox/daily-views.mjs');
  const warns = [], views = new Map([['vewAll', { view_id: 'vewAll', view_name: '全部日报', view_type: 'grid', property: {} }]]);
  let n = 0;
  const callFeishu = async (action, args) => {
    if (action === '+field-list') return { fields: [{ name: '销售', id: 'fldS' }, { name: '日期', id: 'fldD' }, { name: '超时没回', id: 'fldFr' }] };
    if (action === '+view-list') return [...views.values()];
    if (action === '+view-create') { const v = { ...args[0], view_id: 'vewP' + (++n), property: {} }; views.set(v.view_id, v); return v; }
    if (action === '+view-get') return views.get(args[0]);
    if (action === '+view-update') { const v = views.get(args[0]); Object.assign(v, args[1]); return v; }
    throw new Error('飞书应用访问权限不足。（飞书错误码 99991672）');
  };
  const sync = createDailyViews({ table: 't', callFeishu, logger: { warn: (...a) => warns.push(a.join(' ')) } });
  await sync([{ id: 'a', name: '甲', status: 'active' }, { id: 'b', name: '乙', status: 'active' }]);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /排序权限/);
  assert.deepEqual(views.get('vewP1').property.hidden_fields, ['fldFr']);
  assert.equal(views.get('vewP2').property.filter_info.conditions[0].value, '["乙"]');
});

test('22 点紫卡按痛点、接通或通话录音去重，成交按确认时间', () => {
  const card = dailyGroupCard(day, preview(), target);
  assert.equal(card.header.template, 'purple');
  assert.equal(card.elements.at(-1).elements[0].content,
    '有效沟通按上传或保存日统计，新增聊天截图、跟进记录、录音或核实的通话转录，同一客户每天计一次。打电话只按录音和核实的通话转录去重计次。成交按确认时间计。');
});

test('速记和截图痛点事件的新增、跨日更正和撤销在原事务内刷新对应窗口', t => {
  const folder = mkdtempSync(join(tmpdir(), 'daily-events-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  storage.insertCustomer({ ...accountLead('old', people[0], instant('2026-11-01','10:00')), events: [] });
  const changes = createDailyChanges(storage), tomorrow = '2026-12-11';
  const ack = () => {
    for (const date of [day, tomorrow]) changes.ack(date, changes.watch(date, dailyWindow(date)));
  };
  const set = events => storage.updateCustomer('old', lead => ({ ...lead, events }));
  const note = { at: instant(day, '21:59'), type: 'follow', quickTags: ['已接通'] };
  ack();
  assert.throws(() => storage.transaction(() => {
    set([note]);
    assert.deepEqual(changes.dirty(), [day]);
    throw Error('rollback');
  }), /rollback/);
  assert.deepEqual(changes.dirty(), []);
  set([note]);
  assert.deepEqual(changes.dirty(), [day]);
  ack();
  const pain = { at: instant(day, '22:00'), source: 'screenshot', quickTags: ['挖出痛点'] };
  set([pain]);
  assert.deepEqual(changes.dirty(), [day, tomorrow]);
  ack();
  set([{ ...pain, revokedAt: instant(tomorrow, '11:00') }]);
  assert.deepEqual(changes.dirty(), [tomorrow]);
});

test('普通速记、粘贴、截图按日合并，未接通不计，次日新记录另计且电话数仍为零',()=>{
  const {start,end}=window;
  const iso=ms=>new Date(ms).toISOString();
  const lead=accountLead('mix',people[0]);
  lead.events=[
    {type:'follow',source:'note',text:'已回复咨询',employeeId:'p0',at:iso(start)},
    {type:'follow',source:'paste',text:'补充跟进',employeeId:'p0',at:iso(end-1)},
    {type:'follow',source:'paste',text:'第二天继续',employeeId:'p0',at:iso(end)},
    {type:'attempt',quickTags:['未接通'],at:iso(end+86400000)},
  ];
  const screenshots=[{customerId:lead.id,corpId:'corp',ownerId:'p0',uploadedAt:start+100}];
  for(const [i,expected] of [1,1,0].entries()) {
    const params={leads:[lead],screenshots,people,window:{start:start+i*86400000,end:end+i*86400000}};
    for(const {totals} of [dailyPreview(params),preview(params)])
      assert.deepEqual([totals.communicationConfirmed,totals.phoneCalls],[expected,0]);
  }
});
