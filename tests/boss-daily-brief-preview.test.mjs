import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { weComCustomerId, manualCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { ensureConsumerSchema } from '../sales-inbox/modules/intake-master/consumer.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { prefixHash } from '../sales-inbox/modules/intake-master/schema.mjs';
import { ensureDirectiveSchema } from '../sales-inbox/modules/directives/schema.mjs';
import { ensureDispositionSchema } from '../sales-inbox/modules/disposition/schema.mjs';
import { formatBossDailyBriefText, buildBossDailyBriefCard } from '../sales-inbox/modules/brain/daily-brief.mjs';
import { main, previewBossDailyBriefCopy, previewBossDailyBriefSnapshot } from '../scripts/preview-boss-daily-brief.mjs';

const tenantKey = 'test-company', corp = 'ww-test';
const at = '2026-12-30T00:03:00+08:00', start = '2026-12-28T14:00:00.000Z', end = '2026-12-29T14:00:00.000Z';
const now = Date.parse(at), first = Date.parse(start), last = Date.parse(end);
const secret = '不应出现的私密内容', phone = '13800138000';
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

function fixture(t, customize = () => {}, filename = 'snapshot.sqlite') {
  const folder = mkdtempSync(join(tmpdir(),'boss-brief-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder,{ recursive:true, force:true }); });
  const office = { employeeRoles:{}, salesGovernance:{ tenantKey } };
  const accounts = createSalesAccounts({ storage, office, now:() => first-1000, tenantKey:() => tenantKey });
  function person(userId, name, boss = false) {
    const { id } = accounts.directory.login({ tenantKey, appId:'cli_test', openId:'ou_'+userId, userId, name },
      null,{ unassigned:true });
    office.employeeRoles[id] = { sales:'sales', ...(boss && { boss:'boss' }) };
    return id;
  }
  const bossId = person('boss','老板甲',true), other = person('other','老板乙',true);
  const seller = person('seller','小*张 <at> '+phone);
  accounts.directory.bind(seller,{ corpId:corp, userId:'seller', name:'销售' });
  createRecordings({ storage, folder, sourceEnv:{} });
  const customer = weComCustomerId(corp,'first');
  const owner = { id:seller, name:'销售' };
  storage.insertCustomer({ id:customer, owner, tenantKey, enteredAt:start, name:secret,
    wecom:{ corpId:corp, memberId:'seller', externalId:'first', addedAt:start, addWay:1 },
    events:[{ type:'follow', text:secret, employeeId:seller, at:start },
      { type:'attempt', quickTags:['未接通'], at:start }],
    crmV2:{ stage:'contacting', sabcGrade:'A', gradeSource:'manual', nextFollowAt:'2026-12-28' } });
  for (const time of [last-1,last,now-1000]) {
    const enteredAt = new Date(time).toISOString();
    const id = manualCustomerId();
    storage.insertCustomer({ id, owner, tenantKey, enteredAt, name:secret, wecom:{ corpId:corp },
      manualEntry:{ origin:'manual' }, events:time < last ? [] : [{ type:'follow', text:secret, at:enteredAt }] });
    storage.doc('customer-deals').set(id,{ customerId:id, status:'confirmed', ownerId:seller,
      source:'manual', createdAt:enteredAt, amount:time < last ? 99.99 : 400 });
    storage.doc('appointment-reviews').set('2026-12-29|'+id,{ businessEvents:[{
      businessOwner:seller, confirmed:true, scheduledAt:'2027-01-01T10:00', acceptedAt:enteredAt,
    }] });
  }
  storage.transaction(() => storage.read(db => {
    ensureEvidenceSchema(db);
    setupSpeakerStore(db);
    ensureConsumerSchema(db);
    ensureIntakeFacts(db);
    ensureDirectiveSchema(db);
    ensureDispositionSchema(db);
    db.prepare('UPDATE people SET sales_epoch=3 WHERE id=?').run(bossId);
    let prefix = '';
    for (const [seq,time] of [[1,start],[2,end]]) {
      const key = 'event'+seq;
      prefix = prefixHash(prefix,seq,key);
      db.prepare('INSERT INTO intake_consumed_events VALUES(?,?,?,?,?)').run(key,seq,corp,customer,at);
      db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,owner_id,
        event_type,occurred_at,business_date,created_at,acquisition_kind,relation_epoch,add_way)
        VALUES(?,?,?,?,'seller',?,?,?,'2026-12-29',?,'external',1,1)`)
        .run(key,tenantKey,corp,customer,seller,seq===1?'added':'profile_updated',time,time);
    }
    db.prepare("INSERT INTO intake_consumer_state VALUES('default','epoch',2,'event2',?,?)").run(prefix,at);
    for (const time of [start,end]) db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)')
      .run(time,customer,tenantKey,time,time,JSON.stringify({ uploadedAt:time, occurredAt:time, uploadedBy:seller }));
    let seq = 0;
    function directive(status, confirmed = first, { issuer=bossId, tenant=tenantKey, epoch=3, due=first, done=null, cancel=null,
      title='核实 [A]* <at> '+phone } = {}) {
      db.prepare(`INSERT INTO directives(id,tenant_key,department,issuer_person_id,issuer_epoch,assignee_person_id,
        assignee_epoch,action_type,title,instruction,receipt_text,status,due_at,created_at,confirmed_at,completed_at,cancelled_at,updated_at)
        VALUES(?,?,'sales',?,?,?,0,'internal_check',?,?,?,?,?,?,?,?,?,?)`)
        .run('DIR-'+String(++seq).padStart(24,'0'),tenant,issuer,epoch,seller,title,secret,secret,status,due,
          first-1,confirmed,done,cancel,now);
    }
    directive('dispatched');
    directive('accepted',first-1,{ due:now });
    directive('completed',first-2,{ done:last-1 });
    directive('cancelled',first,{ cancel:first+1 });
    directive('completed',last,{ done:last });
    directive('draft',null,{ title:secret });
    directive('dispatched',null,{ title:secret });
    for (const opts of [{ issuer:other },{ epoch:2 },{ tenant:'other' }])
      directive('dispatched',first,{ ...opts, title:secret });
    customize(db,{ bossId, seller, other, customer, directive });
  }));
  const config = join(folder,'core.json'), officeFile = join(folder,'office.json'), dbPath = join(folder,filename);
  writeFileSync(config,JSON.stringify({ company:{ tenantKey }, office, worker:{ corpId:corp }, appSecret:secret }));
  writeFileSync(officeFile,JSON.stringify(office));
  storage.read(db => db.prepare('VACUUM INTO ?').run(dbPath));
  const input = { dbPath, office, bossId, tenantKey, configuredCorps:[corp], at };
  const args = ['--db',dbPath,'--boss-id',bossId,'--at',at];
  return { input, args, config, officeFile, seller, preview:options => previewBossDailyBriefCopy({ ...input,...options }) };
}

test('北京 22 点切日，跨午夜仍用刚结束的同一左闭右开窗口', async t => {
  const { preview } = fixture(t);
  for (const [time,date,from,to,count] of [
    ['2026-12-29T21:59:59+08:00','2026-12-28','2026-12-27T14:00:00.000Z',start,0],
    ['2026-12-29T22:00:00+08:00','2026-12-29',start,end,1],
    ['2026-12-29T22:05:00+08:00','2026-12-29',start,end,1],
    [at,'2026-12-29',start,end,1],
  ]) {
    const { meta, periodFlow:f } = await preview({ at:time });
    assert.deepEqual([meta.businessDate,meta.lastCompletedBusinessDate,meta.windowStart,meta.windowEnd],[date,date,from,to]);
    assert.deepEqual([f.effectiveComm,f.phoneCalls,f.appointments,f.dealsConfirmed],[count,count,count,count]);
    assert.equal(f.saleAmount,count*99.99);
  }
});

test('流量按在职销售列示，手动客资与企微进线合计，同批仅企微，存量分开', async t => {
  const { preview, seller } = fixture(t);
  const { periodFlow:f, cohortSection:c, currentStock:s } = await preview();
  assert.equal(f.newCustomers,2);
  const row = f.bySales.find(r => r.personId === seller);
  assert.deepEqual([row.newCustomers,row.phoneCalls,row.effectiveComm,row.appointments,row.dealsConfirmed,row.saleAmount],[2,1,1,1,1,99.99]);
  assert.deepEqual([c.batchDate,c.status,c.total,c.followed,c.uploaded,c.unuploaded,c.waived,c.unassigned],
    ['2026-12-29','ok',1,1,1,0,0,0]);
  assert.deepEqual([s.saPipeline,s.saOverdue,s.workItems.scheduledPlans.overduePlans],[1,1,0]);
  assert.ok(!('saPipeline' in f) && !('newCustomers' in s));
});

test('手写速记可证明跟进但不算上传，未接通不增加电话数，预约撤销不计', async t => {
  const { preview } = fixture(t,db => {
    db.exec(`DELETE FROM phone_recordings;
      UPDATE documents SET body=json_set(body,'$.businessEvents[0].confirmed',json('false'))
      WHERE namespace='appointment-reviews'`);
  });
  const { periodFlow:f, cohortSection:c } = await preview();
  assert.deepEqual([f.effectiveComm,f.phoneCalls,f.appointments],[1,0,0]);
  assert.deepEqual([c.total,c.followed,c.uploaded,c.unuploaded],[1,1,0,1]);
});

test('历史日期不借用最新同批，文本与卡片均警示存量，未切日及无效日期拒绝', async t => {
  const { preview } = fixture(t);
  await assert.rejects(preview({ date:'2026-12-30' }),/BUSINESS_DAY_NOT_COMPLETED/);
  await assert.rejects(preview({ date:'2026-12-29', at:'2026-12-29T21:59:59+08:00' }),/BUSINESS_DAY_NOT_COMPLETED/);
  await assert.rejects(preview({ date:'2026-02-30' }),/INVALID_DATE/);
  const b = await preview({ date:'2026-12-28' });
  assert.equal(b.meta.isHistoricalDate,true);
  assert.equal(b.cohortSection.reason,'HISTORICAL_COHORT_OUT_OF_SCOPE');
  assert.equal(b.cohortSection.status,'unavailable');
  assert.equal(b.cohortSection.total,null);
  assert.equal(b.currentStock.snapshotScope,'current_as_of_not_historical');
  assert.equal(b.currentStock.saPipeline,1);
  for (const output of [formatBossDailyBriefText(b),JSON.stringify(buildBossDailyBriefCard(b))])
    assert.match(output,/以下为当前时点存量，非该历史日快照/);
});

test('交办只含本人本租户本任期已确认记录，截止时刻相等不逾期，活动独立归日', async t => {
  const { bossDirectives:d } = await fixture(t).preview();
  assert.deepEqual(d.stock,{ dispatched:1, accepted:1, overdue:1, totalOpen:2 });
  assert.deepEqual(d.periodActivity,{ confirmedCount:2, completedCount:1, cancelledCount:1 });
  assert.equal(d.overdueItems.length,1);
  assert.equal(d.overdueItems[0].dueAt,start);
  assert.deepEqual(Object.keys(d.overdueItems[0]),['title','assigneeName','dueAt']);
  const many = fixture(t,(_db,{ directive }) => {
    for (let i=7;i>0;i--) directive('accepted',first,{ due:first+i });
  });
  const extra = (await many.preview()).bossDirectives;
  assert.equal(extra.stock.overdue,8);
  assert.deepEqual(extra.overdueItems.map(row => Date.parse(row.dueAt)-first),[0,1,2,3,4]);
});

test('缺表、检查点断链和过期不报假零，不影响独立来源', async t => {
  const degraded = fixture(t,db => db.exec(`DROP TABLE directives; DROP TABLE speaker_reviews;
    DELETE FROM intake_consumed_events WHERE seq=1`));
  const { meta, periodFlow:f, cohortSection:c, bossDirectives:d } = await degraded.preview();
  assert.equal(meta.coverage.intake.continuous,false);
  assert.equal(f.coverage.acquisitions,'partial');
  assert.equal(f.coverage.calls,'partial');
  assert.deepEqual([f.newCustomers,f.effectiveComm,f.phoneCalls,c.total,d.stock.totalOpen,d.periodActivity.completedCount,d.overdueItems],
    Array(7).fill(null));
  assert.equal(f.saleAmount,99.99);
  assert.equal(c.status,'unavailable');
  assert.equal(d.coverage,'unavailable');
  const missing = await fixture(t,db => db.exec('DROP TABLE intake_event_facts; DROP TABLE phone_recordings')).preview();
  assert.equal(missing.periodFlow.coverage.acquisitions,'unavailable');
  assert.equal(missing.periodFlow.newCustomers,null);
  assert.equal(missing.periodFlow.phoneCalls,null);
  const stale = await fixture(t).preview({ at:'2026-12-30T00:05:00+08:00' });
  assert.equal(stale.meta.coverage.intake.fresh,false);
  assert.equal(stale.periodFlow.newCustomers,null);
});

test('非老板、缺少销售资格、离职、移出销售、跨租户和不存在人员均拒绝', async t => {
  const { preview, seller, input } = fixture(t);
  for (const bossId of [seller,'P-missing',undefined]) await assert.rejects(preview({ bossId }),/CONTEXT/);
  const office = structuredClone(input.office);
  office.employeeRoles[input.bossId] = { boss:'boss' };
  await assert.rejects(preview({ office }),/CONTEXT/);
  for (const change of ["status='disabled'","feishu_tenant='another'",'sales_removed=1']) {
    const blocked = fixture(t,(db,{ bossId }) => db.prepare('UPDATE people SET '+change+' WHERE id=?').run(bossId));
    await assert.rejects(blocked.preview(),/CONTEXT/);
  }
});

test('禁读私评、军师、老板对话、打法库及聊天正文，含截图时独立核对上传标记', async t => {
  let db;
  t.after(() => db?.close());
  const { input } = fixture(t,(db,{ customer }) => {
    for (const table of ['private_reviews','coach_chat_turns','brain_turns','sales_playbook_test']) {
      db.exec('CREATE TABLE IF NOT EXISTS '+table+'(body TEXT)');
    }
    db.prepare('INSERT INTO private_reviews VALUES(?)').run(secret);
    db.prepare(`INSERT INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
      VALUES ('message',?,?,?,'incoming',?,'screenshot_vlm','batch',?,?,0)`)
      .run(tenantKey,corp,customer,secret+phone,start,start);
    db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at)
      VALUES ('batch',?,?,?,'["message"]',?)`).run(tenantKey,corp,customer,first);
  });
  db = new DatabaseSync(input.dbPath,{ readOnly:true });
  await assert.rejects(previewBossDailyBriefSnapshot({ ...input,db }),/READ_ONLY/);
  db.exec('PRAGMA query_only=ON; BEGIN');
  const b = await previewBossDailyBriefSnapshot({ ...input,db });
  assert.deepEqual([b.meta.aiCalls,b.meta.totalChanges,b.meta.forbiddenReads,b.meta.readOnly],[0,0,0,true]);
  assert.equal(b.periodFlow.effectiveComm,null);
  assert.equal(b.periodFlow.phoneCalls,1);
  assert.equal(b.cohortSection.status,'ok');
  assert.equal(b.cohortSection.followed,1);
  assert.equal(b.cohortSection.uploaded,1);
  for (const text of [JSON.stringify(b),formatBossDailyBriefText(b),JSON.stringify(buildBossDailyBriefCard(b))]) {
    assert.ok(!text.includes(secret) && !text.includes(phone));
  }
  for (const table of ['private_reviews','coach_chat_turns','brain_turns','sales_playbook_test','evidence_messages'])
    assert.throws(() => db.prepare('SELECT * FROM '+table),/prohibited|authorized/);
  assert.throws(() => db.exec('PRAGMA query_only=OFF'),/authorized/);
  assert.throws(() => db.prepare('DELETE FROM customers'),/authorized/);
});

test('核实通话 MD 按首次核实入档计次，同分钟录音、重复转录、未核实和跨窗材料不重复计入', async t => {
  const { preview } = fixture(t,(db,{ customer, seller }) => {
    const add = (id, occurred, uploaded, fingerprint) => {
      db.prepare('INSERT INTO transcript_materials VALUES(?,?,?,?,?,?,?,?,?)')
        .run(tenantKey,corp,customer,id,id,secret,occurred,uploaded,seller);
      db.prepare('INSERT INTO speaker_reviews VALUES(?,?,?,?,1,?,?,?)')
        .run(tenantKey,corp,customer,id,seller,uploaded,JSON.stringify({ callFingerprint:fingerprint }));
    };
    const inside = '2026-12-29T12:00:00Z';
    add('one',inside,inside,'confirmed');
    add('duplicate','2026-12-29T12:10:00Z',inside,'confirmed');
    add('recording',start,inside,'already-recorded');
    add('unverified','2026-12-29T11:00:00Z',inside,null);
    add('next','2026-12-29T13:00:00Z',end,'next');
  });
  const b = await preview();
  assert.equal(b.periodFlow.phoneCalls,2);
  assert.equal(b.periodFlow.effectiveComm,1);
  assert.ok(!JSON.stringify(b).includes(secret));
});

async function cli(args) {
  const lines = [];
  const { log, error } = console;
  console.log = console.error = (...values) => lines.push(values.join(' '));
  try { return { code:await main(args), output:lines.join('\n') }; }
  finally { Object.assign(console,{ log,error }); }
}

test('CLI JSON 可重复，Card 2.0 仅 markdown，姓名标题均转义脱敏', async t => {
  const { args, config, officeFile } = fixture(t);
  const command = [...args,'--config',config,'--json'];
  const json = await cli(command);
  assert.equal(json.code,0,json.output);
  assert.deepEqual(await cli(command),json);
  const brief = JSON.parse(json.output);
  assert.equal(brief.meta.mode,'deterministic_readonly');
  assert.equal(brief.meta.schemaVersion,1);
  const response = await cli([...args,'--office-json',officeFile,'--tenant',tenantKey,'--card']);
  assert.equal(response.code,0,response.output);
  const card = JSON.parse(response.output);
  assert.equal(card.schema,'2.0');
  assert.deepEqual(card,buildBossDailyBriefCard(brief));
  assert.ok(card.body.elements.every(el => el.tag==='markdown'));
  const text = card.body.elements.map(el => el.content).join('\n');
  assert.ok(text.includes('\\[A\\]\\*') && text.includes('小\\*张'));
  assert.doesNotMatch(text,/<at>|13800138000/);
  assert.ok(!json.output.includes(secret) && !json.output.includes(phone));
});

test('CLI main 解析两种配置、日期、错误退出码和副本限制', async t => {
  const { args, config, officeFile, seller } = fixture(t,undefined,'offline.sqlite');
  const command = [...args,'--config',config];
  assert.equal(JSON.parse((await cli([...command,'--json'])).output).issue,'COPY_REQUIRED');
  const allowed = [...command,'--allow-readonly-copy'];
  const historical = await cli([...allowed,'--date','2026-12-28']);
  assert.equal(historical.code,0,historical.output);
  assert.match(historical.output,/非该历史日快照/);
  const future = await cli([...allowed,'--date','2026-12-30','--json']);
  assert.equal(future.code,1);
  assert.equal(JSON.parse(future.output).issue,'BUSINESS_DAY_NOT_COMPLETED');
  for (const invalid of [[],[...allowed,'--json','--card'],[...allowed,'--bad-flag'],
    [...allowed,'--boss-id',seller],allowed.map(v => v===args[3] ? seller : v),
    [...args,'--office-json',officeFile,'--tenant','other','--allow-readonly-copy'],
    [...allowed,'--tenant',tenantKey],allowed.map(v => v===at ? 'invalid' : v)]) {
    assert.equal((await cli(invalid)).code,1);
  }
});

test('预览无网络、模型、客户和日报写入，独立副本内容哈希不变', async t => {
  const { preview, input } = fixture(t,db => db.exec("CREATE TABLE daily_reports(body TEXT); INSERT INTO daily_reports VALUES('locked')"));
  const fetch = t.mock.method(globalThis,'fetch',() => assert.fail('offline'));
  const before = hash(input.dbPath);
  const b = await preview();
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(b.fileHashUnchanged,true);
  assert.equal(b.fileUnchanged,true);
  assert.deepEqual([b.meta.aiCalls,b.meta.totalChanges,b.meta.forbiddenReads],[0,0,0]);
  assert.equal(hash(input.dbPath),before);
});
