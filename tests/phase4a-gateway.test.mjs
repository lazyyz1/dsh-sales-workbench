import test from 'node:test';
import assert from 'node:assert/strict';
import { summaryDepartment } from '../sales-inbox/platform/board-summary.mjs';
import { summaryDepartment as packaged } from '../boss-board/summary.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const startAt = Date.parse('2026-12-24T13:59:00Z');
const summaryPath = '/api/boss-board/v1/summary';
const settings = { standaloneBossBoard:true, startAt, salesBoss:true, cohortEnabled:true };
const sales = data => data.departments.find(row => row.department === 'sales');

async function read(f, role = 'admin', range = 'today') {
  const response = await f.send(summaryPath + '?range=' + range, f.cookies[role]);
  assert.equal(response.status, 200);
  return sales(await response.json());
}

function batch(f) {
  const { storage, ids, people } = f;
  const keys = ['mine','mine2','peer','restricted'];
  storage.transaction(() => storage.read(db => {
    // Only a synthetic copy of the host's consumed facts, never an intake worker.
    db.exec(`CREATE TABLE intake_event_facts(event_key TEXT PRIMARY KEY, tenant_key TEXT, corp_id TEXT,
      customer_id TEXT, follow_userid TEXT, owner_id TEXT, event_type TEXT, occurred_at TEXT, business_date TEXT,
      acquisition_kind TEXT, relation_epoch INTEGER, state_changed INTEGER)`);
    const add = db.prepare('INSERT INTO intake_event_facts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const entry = '2026-12-23T06:00:00Z', after = '2026-12-24T01:30:00Z', before = '2026-12-21T07:00:00Z';
    for (const [key,time] of [['begin',before],['end','2026-12-24T13:58:00Z']])
      add.run(key,'synthetic-sales','wwSynthetic',key,'seller',people.seller,'profile_updated',time,time.slice(0,10),'external',1,1);
    for (const key of keys) {
      const id = ids[key], member = key === 'peer' ? 'peer' : 'seller';
      const events = key === 'restricted' ? [] : [{id:'internal-'+key, type:key === 'mine2' ? 'attempt' : 'follow',
        source:'note',at:after,recordedAt:after,occurredAt:key === 'peer' ? before : after,text:'hidden-note'}];
      storage.updateCustomer(id, lead => ({...lead,enteredAt:entry,events,wecom:{...lead.wecom,addWay:1}}));
      add.run(key,'synthetic-sales','wwSynthetic',id,member,people[member],'added',entry,'2026-12-23','external',1,1);
    }
  }));
}

test('4A 独立看板经网关到 Core：同批四类互斥，跟进后重算，22 点换批，权限和旧视图保持隔离',async t => {
  const f = await createSalesFixture(t, settings);
  batch(f);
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
  batch(f);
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
