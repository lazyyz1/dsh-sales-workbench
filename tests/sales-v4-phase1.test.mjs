import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditFiles, auditSalesIntake } from '../scripts/audit-sales-intake.mjs';
import { openIntakeDatabase, immediate } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { createIntakeHostSync } from '../sales-inbox/modules/intake-master/host-sync.mjs';
import { acquisitionKind, reconcileAdditions } from '../sales-inbox/modules/intake-master/acquisition.mjs';
import { dailyInputs, dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { prepareWeComImport, applyWeComLifecycle, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { contactImport, matchingClues } from '../sales-inbox/wecom-contact-api.mjs';
import { validateIntakeEvent } from '../sales-inbox/modules/shared/contracts.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';

const corpId = 'wwSynthetic', tenant = 'synthetic-tenant', salt = 'only-synthetic-rows-here';
const before = '2026-12-15T13:59:59.000Z', cutoff = '2026-12-15T14:00:00.000Z';
const now = () => Date.parse('2026-12-16T06:00:00Z');
const meta = { tenant, corpId, verifiedCompany: true, from: '2026-12-15', through: '2026-12-16',
  workbench: { file: 'core.snapshot.sqlite', revision: 'b95ef3d', capturedAt: '2026-12-16T06:00:00Z' },
  intake: { file: 'm1.snapshot.sqlite', revision: 'd7e3427', capturedAt: '2026-12-16T06:01:00Z' } };

function fixture(t) {
  const core = new DatabaseSync(':memory:'), m1 = openIntakeDatabase(':memory:');
  t.after(() => { core.close(); m1.close(); });
  core.exec(`CREATE TABLE customers(id TEXT PRIMARY KEY,body TEXT);
    CREATE TABLE people(id,feishu_tenant);
    CREATE TABLE employee_wecom_accounts(employee_id,corp_id,user_id,name,binding_status,status);
    CREATE TABLE wecom_account_profiles(corp_id,user_id,display_name);
    CREATE TABLE unclaimed_wecom_accounts(corp_id,user_id,name,owner_key,tenant_key,ignored);
    CREATE TABLE customer_dossier_jobs(lead,issue,due);`);
  core.prepare('INSERT INTO people VALUES(?,?)').run('employee', tenant);
  const insert = core.prepare('INSERT INTO customers VALUES (?,?)');
  const storage = { read: fn => fn(core), transaction: fn => immediate(core, fn),
    getCustomer(id) { const row = core.prepare('SELECT body FROM customers WHERE id=?').get(id);
      return row && { body: JSON.parse(row.body) }; },
    insertCustomer(card) { insert.run(card.id, JSON.stringify(card)); },
    updateCustomer(id, fn) { core.prepare('UPDATE customers SET body=? WHERE id=?').run(JSON.stringify(fn(this.getCustomer(id).body)), id); } };
  const store = createIntakeStore(m1, { now });
  store.upsertCorp({ corpId });
  let seq = 0;
  function add(externalId, followUserId = 'memberC', extra = {}) {
    return store.recordRelationEvent({ eventKey: 'fact-' + ++seq, type: 'added', corpId, externalId,
      followUserId, occurredAt: before, enteredAt: before, addWay: 16, ...extra }).event;
  }
  const feed = ({ afterSeq, limit, ...options }) => store.listEventsSince(afterSeq, limit, options);
  function host(fetchEvents = feed) {
    return createIntakeHostSync({ storage, fetchEvents, limit: 2, tenantKey: tenant, now,
      resolveOwner: (_, user) => ({ id: 'owner-' + user, name: 'Synthetic' }) });
  }
  return { core, m1, store, add, host, storage, feed };
}

test('T01/T02 两份只读副本可复算 415 位合成客户、380 个候选、4 个冲突，输出不含原始编号', t => {
  const { core, m1, storage, add } = fixture(t);
  const queue = core.prepare('INSERT INTO unclaimed_wecom_accounts VALUES(?,?,?,?,?,0)');
  for (const member of ['queue','legacy','changed','bound'])
    queue.run(corpId, member, '同名', member === 'legacy' ? 'P-slot' : 'unclaimed-' + member, tenant);
  for (let i = 0; i < 415; i++) {
    const externalId = 'external-' + i, id = weComCustomerId(corpId, externalId);
    const memberId = i < 31 ? 'staff' : i < 311 ? 'queue' : i < 411 ? 'legacy' : i < 414 ? 'changed' : 'bound';
    const owner = i < 31 ? 'employee' : i < 311 ? 'unclaimed-queue' : i < 411 ? 'P-slot' : 'P-previous';
    storage.insertCustomer({ id, name: '不要导出', owner: { id: owner }, wecom: { corpId, externalId, memberId } });
    if (i < 390) add(externalId, memberId);
    if (i >= 31 && i < 110) core.prepare('INSERT INTO customer_dossier_jobs VALUES(?,?,NULL)').run(id, '不要导出');
  }
  mkdirSync('.local', { recursive: true });
  const folder = mkdtempSync('.local/v4-synthetic-');
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const files = [meta.workbench, meta.intake].map(m => join(folder, m.file));
  [core,m1].forEach((db,i) => db.prepare('VACUUM INTO ?').run(files[i]));
  const file = join(folder, 'audit.json');
  writeFileSync(file, JSON.stringify(meta));
  const original = files.map(f => readFileSync(f));
  const report = auditFiles(file, salt);
  assert.deepEqual(report, auditFiles(file, salt));
  assert.deepEqual(files.map(f => readFileSync(f)), original);
  assert.equal(report.counts.customers, 415);
  assert.deepEqual(report.counts.access, { keep: 31, propose: 380, review: 4 });
  assert.equal(report.counts.reasons.owner_conflict, 4);
  assert.deepEqual(report.counts.alignment, { matched: 390, workbench_only: 25 });
  assert.equal(report.counts.archiveJobs.issue, 79);
  assert.doesNotMatch(JSON.stringify(report), /不要导出|wwSynthetic|synthetic-tenant|external-|WECOM-|unclaimed-|fact-/);
});

test('T02 队列不能自证公司，来源不符、租户冲突、成员缺失和忽略的队列均不提议修复', t => {
  const { core, storage } = fixture(t);
  const memberId = 'member', externalId = 'customer';
  const id = weComCustomerId(corpId, externalId);
  const card = { id, wecom: { corpId, memberId, externalId }, owner: { id: 'P-slot' } };
  const queue = core.prepare('INSERT INTO unclaimed_wecom_accounts VALUES(?,?,?,?,?,0)');
  queue.run(corpId, memberId, '同名', 'P-slot', tenant);
  const proof = (lead = card, registered = [corpId]) => createCustomerAccess({ storage, configuredCorps: () => registered })
    .snapshot({ actor: { tenantId: tenant }, workspaceTenant: () => tenant }).companyProof(lead);
  assert.equal(proof(card, []).reason, 'unverified_company');
  assert.equal(proof().decision, 'propose');
  assert.equal(proof({ ...card, id: 'wrong-id' }).reason, 'invalid_source');
  assert.equal(proof({ ...card, tenantKey: 'other' }).reason, 'tenant_conflict');
  core.exec('UPDATE unclaimed_wecom_accounts SET ignored=1');
  assert.equal(proof().reason, 'missing_member');
  core.exec('UPDATE unclaimed_wecom_accounts SET ignored=0');
  queue.run(corpId, 'elsewhere', '同名', 'P-other', 'other');
  assert.equal(proof().reason, 'ambiguous_company');
});

test('T05 同一入口 6、4、0，跨号与删后重加保留不同关系，重复投递和改名不重复计', t => {
  const { add, store, core, m1 } = fixture(t);
  for (let i = 0; i < 10; i++) add('new' + i, i < 6 ? 'memberC' : 'memberD', { stateCode: 'channel-' + i });
  const audit = () => auditSalesIntake(core,m1,meta,salt);
  assert.deepEqual([...Map.groupBy(audit().additions, row => row.account).values()].map(v => v.length), [6,4]);
  add('new0', 'memberC', { eventKey: 'fact-1' });
  add('new0', 'memberC', { type: 'profile_edit', customerName: '匿名改名' });
  add('new0', 'memberD');
  add('new0', 'memberC', { type: 'deleted_by_staff', occurredAt: cutoff });
  add('new0', 'memberC', { occurredAt: now(), enteredAt: now() });
  const events = store.listEventsSince(0,200,{ includeProfileUpdates: true }).events;
  const rows = reconcileAdditions(events);
  assert.equal(rows.length, 12);
  assert.equal(rows.filter(r => r.type === 're_added').length, 1);
  assert.equal(rows[0].stateCode, 'channel-0');
  assert.equal(audit().counts.additions.external, 12);
  assert.ok(events.every(validateIntakeEvent));
  assert.equal(validateIntakeEvent({ ...events[0], addWay: '202' }), false);
});

test('T05 原始发生时间跨 22 点，201、202、未知、重复批次不进新增。迟到补齐落回原业务日', async t => {
  const { core, add, host, storage, store } = fixture(t);
  const first = add('first', 'memberC', { stateCode: 'original' });
  add('second', 'memberD', { occurredAt: cutoff, enteredAt: cutoff });
  add('assigned','memberD',{ addWay: 202, occurredAt: now(), enteredAt: Date.parse(cutoff)+1000 });
  add('share','memberC',{ addWay: 201 });
  add('missing','memberC',{ addWay: undefined });
  add('first','memberC',{ occurredAt: now(), stateCode: 'later' });
  const sync = host();
  await sync.syncOnce();
  await sync.syncOnce();
  const facts = () => core.prepare('SELECT * FROM intake_event_facts ORDER BY source_seq').all();
  assert.equal(facts().length, 6);
  assert.deepEqual(facts().slice(0,3).map(f => f.business_date), ['2026-12-15','2026-12-16','2026-12-16']);
  assert.deepEqual(facts().slice(0,5).map(f => f.acquisition_kind), ['external','external','internal','internal','pending']);
  assert.equal(facts()[0].state_code, 'original');
  assert.equal(storage.getCustomer(first.customerId).body.wecom.state, 'original');
  function count(date) {
    const w = dailyWindow(date);
    return dailyInputs(core, tenant, w.start, w.end).friends.length;
  }
  assert.deepEqual(['2026-12-15','2026-12-16'].map(count), [1,1]);
  add('late','memberC',{ occurredAt: cutoff, enteredAt: undefined, addWay: undefined, needsEnrichment: true });
  await sync.syncOnce();
  assert.equal(count('2026-12-16'), 1);
  store.applyEnrichment(store.getRelation(corpId,'late','memberC'), {
    followNameSnapshot: '匿名', enteredAt: before, addWay: 16, stateCode: 'channel' });
  await sync.syncOnce();
  assert.deepEqual(['2026-12-15','2026-12-16'].map(count), [2,1]);
  const late = facts().at(-2);
  assert.deepEqual([late.platform_at, late.occurred_at, late.add_way, late.acquisition_kind], [cutoff,before,null,'external']);
  assert.equal(facts().at(-1).state_code, 'channel');
});

test('T06 补录、次日换号和当日转接均不覆盖原工作号的获客与沟通', async t => {
  const { dailyAccountPreview } = await import('../sales-inbox/daily-accounts.mjs');
  const { dailyPreview } = await import('../sales-inbox/daily-metrics.mjs');
  const people = [{id:'old',name:'甲'},{id:'next',name:'乙'}];
  const date = '2026-12-15', window = dailyWindow(date), id = weComCustomerId(corpId,'entry');
  const lead = {id,owner:people[1],initialOwnerId:'old',enteredAt:before,wecom:{corpId,memberId:'D',addedMemberId:'C'},
    events:[{type:'follow',at:before,employeeId:'old',quickTags:['已接通']}]};
  const input = {leads:[lead],date,window,people,rosterStart:window.start,directory:{accounts:new Map()},
    recordings:()=>[{uploadedAt:before,businessOwner:'old'}]};
  const calculated = ()=>dailyAccountPreview(input);
  assert.equal(calculated().totals.wechatAdded,1);
  lead.wecom.relations=[{memberId:'D',enteredAt:cutoff,addWay:16}];
  assert.equal(calculated().totals.wechatAdded,1);
  const c = calculated().rows.find(r=>r.id.endsWith('C')), byPerson = dailyPreview(input).rows.find(r=>r.id==='old');
  assert.deepEqual([c.communicationConfirmed,c.phoneCalls,byPerson.communicationConfirmed,byPerson.phoneCalls],[1,1,1,1]);
  lead.wecom.relations.push({memberId:'C',enteredAt:before,addWay:16});
  const fact = {corp:corpId,member:'C',type:'added',at:before,enteredAt:before,epoch:1,kind:'pending',owner:'old'};
  input.acquisition = {facts:new Map([[id,[fact]]])};
  assert.equal(calculated().totals.wechatAdded,1);
  fact.conflict=true;
  assert.equal(calculated().totals.wechatAdded,0);
});

test('T05 同号换人按添加时间匹配已核验的绑定，区间重叠和断档保留账号但不分员工', async t => {
  const { core, host, add } = fixture(t);
  core.exec(`ALTER TABLE employee_wecom_accounts ADD COLUMN id INTEGER;
    ALTER TABLE employee_wecom_accounts ADD COLUMN bound_at TEXT;
    ALTER TABLE employee_wecom_accounts ADD COLUMN unbound_at TEXT;`);
  core.prepare('INSERT INTO people VALUES(?,?)').run('successor', tenant);
  const binding = core.prepare(`INSERT INTO employee_wecom_accounts VALUES(?,?,?,'同名','verified',?,?,?,?)`);
  binding.run('employee',corpId,'memberC','unbound',1,before,cutoff);
  binding.run('successor',corpId,'memberC','active',2,cutoff,null);
  binding.run('successor',corpId,'memberD','active',3,before,null);
  binding.run('employee',corpId,'memberD','active',4,before,null);
  add('early','memberC',{ occurredAt: now() });
  add('now','memberC',{ occurredAt: now(), enteredAt: cutoff });
  add('gap','memberC',{ enteredAt: Date.parse(before) - 1 });
  add('overlap','memberD');
  await host().syncOnce();
  assert.deepEqual(core.prepare('SELECT * FROM intake_event_facts ORDER BY source_seq').all()
    .map(r => [r.owner_id, r.binding_id]), [['employee',1],['successor',2],['',null],['',null]]);
});

test('T05 五次详情仍缺添加方式后进入人工核对，未发送通知也不再无限重试', t => {
  const {store,m1,add} = fixture(t);
  store.upsertCorp({corp_id:corpId,feishu_base:'fixture',feishu_table:'table',feishu_chat_id:'oc_test',cutoff_at:'2026-12-14T00:00:00Z'});
  add('pending','memberC',{addWay:undefined,needsEnrichment:true});
  const relation = ()=>store.getRelation(corpId,'pending','memberC');
  for (let i=0;i<5;i++) {
    assert.equal(relation().needs_enrichment,1);
    store.applyEnrichment(relation(),{followNameSnapshot:'工作号',enteredAt:before});
  }
  assert.equal(relation().needs_enrichment,0);
  const notice = m1.prepare("SELECT * FROM publish_receipts WHERE kind='group_notice' AND external_userid='pending'").get();
  assert.deepEqual([notice.status,notice.last_error,notice.attempts],['needs-review','missing_add_method',0]);
});

test('T05 断档、摘要异常及更换实例均暂停，不跳过事件、不重复落卡', async t => {
  const { core, host, add, feed } = fixture(t);
  add('a');
  let mode = '';
  const sync = host(query => {
    const page = feed(query);
    if (mode === 'epoch') page.instanceEpoch = 'different';
    if (mode === 'gap') { page.events[0].seq++; page.watermark++; }
    if (mode === 'prefix') page.events[0].prefixHash = 'untrusted';
    if (mode === 'missingHash') delete page.events[0].prefixHash;
    if (mode.startsWith('checkpoint')) delete page[mode];
    return page;
  });
  await sync.syncOnce();
  add('b');
  for (mode of ['gap','epoch','prefix','missingHash','checkpointSeq','checkpointEventKey','checkpointPrefixHash']) {
    await assert.rejects(sync.syncOnce(), /Intake/);
    assert.equal(core.prepare('SELECT count(*) n FROM customers').get().n, 1);
    assert.equal(core.prepare('SELECT last_seq n FROM intake_consumer_state').get().n, 1);
  }
  mode = '';
  await sync.syncOnce();
  assert.equal(core.prepare('SELECT count(*) n FROM customers').get().n, 2);
});

test('T05 纯轮询与 M1 同一关系只记一笔，另加第二号不改首次来源，旧事件不借新批次的方式', t => {
  const { core, m1, add, storage } = fixture(t);
  const externalId = 'shared';
  const first = { userid: 'memberC', createtime: Date.parse(before)/1000, add_way: 16, state: 'original' };
  const contact = { name: '匿名', follows: [first] };
  const card = prepareWeComImport(contactImport(corpId,externalId,contact,first,'甲'), before, null, Error);
  contact.follows.push({ userid: 'memberD', createtime: Date.parse(cutoff)/1000, add_way: 202, state: 'other' });
  const changed = applyWeComLifecycle(card, { corpId, externalId, memberId: first.userid, kind: 'matching-clues',
    operationId: 'op', matchingClues: matchingClues(contact,first) }, cutoff, Error);
  assert.equal(changed.wecom.relations.length, 2);
  assert.equal(changed.wecom.state, 'original');
  storage.insertCustomer(changed);
  add(externalId);
  const report = auditSalesIntake(core,m1,meta,salt);
  assert.deepEqual(report.counts.additions, { external: 1, internal: 1 });
  assert.equal(report.additions[0].pollMatched, true);
  add('legacy','memberD',{ addWay: undefined });
  add('legacy','memberD',{ type: 'deleted_by_staff', occurredAt: cutoff });
  add('legacy','memberD',{ enteredAt: now(), occurredAt: now(), addWay: 16 });
  assert.equal(auditSalesIntake(core,m1,meta,salt).counts.additions.pending, 1);
  assert.equal(acquisitionKind({ enteredAt: before, addWay: 0 }), 'pending');
});
