import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync, constants as sqlite } from 'node:sqlite';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { bossCohortEnabled } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { verifyBoss4aCopy, verifyBoss4aSnapshot } from '../scripts/verify-boss-4a-cohort.mjs';

const startAt=Date.parse('2026-12-24T13:59:59.999Z');
const summary='/api/boss-board/v1/summary';
const tenantKey='synthetic-sales',corp='wwSynthetic';
const flags='DSH_SALES_COHORT',list=flags+'_EMPLOYEES';
const keys=['mine','mine2','past','transfer','restricted','closed'];
const privateData=/CANARY_|WECOM-|林校长|周老师|许校长|沈岚|陆航|customerId|customerName|privateReview|payload_json|tactic_text|employeeId|P-[a-f0-9]{8}-/;
const write=(f,fn)=>f.storage.transaction(()=>f.storage.read(fn));
const sql=(f,statement)=>write(f,db=>db.exec(statement));

async function fixture(t,at=startAt) {
  const f=await createSalesFixture(t,{startAt:at,standaloneBossBoard:true,salesBoss:true,
    intakeMaster:feed(keys),reviewEnabled:true,cohortEnabled:true});
  const {ids,storage,people}=f;
  for (const key of ['past','transfer','closed']) {
    const lead=storage.getCustomer(ids.mine).body;
    const id=ids[key]=weComCustomerId(corp,key);
    storage.insertCustomer({...lead,id,name:'CANARY_NAME_'+key,wecom:{...lead.wecom,externalId:key},
      owner:{id:key==='transfer'?people.peer:people.seller},
      ...(key==='closed' && {stage:'已结束',queueOverride:'closed',crmV2:{...lead.crmV2,terminalType:'lost',stage:'lost'}})});
  }
  sql(f,"UPDATE employee_wecom_accounts SET bound_at='2026-12-20T00:00:00Z'");
  await f.poll();
  const after='2026-12-23T07:00:00Z';
  for (const key of ['mine','mine2','past']) storage.updateCustomer(ids[key],l=>({...l,
    events:[{id:key,type:key==='mine2'?'attempt':'follow',source:'note',employeeId:people.seller,
      text:'CANARY_NOTE',at:after,recordedAt:after,occurredAt:key==='past'?'2026-12-21T02:00:00Z':after}]}));
  return f;
}

async function board(f,role='admin',suffix='') {
  const response=await f.send(summary+suffix,f.cookies[role]);
  const text=await response.text();
  assert.equal(response.status,200,text);
  assert.doesNotMatch(text,privateData);
  const data=JSON.parse(text);
  assert.equal(data.boardSummaryOnly,true);
  const sales=data.departments.find(r=>r.department==='sales');
  assert.equal(sales.status,'ok');
  assert.ok(sales.metrics.length);
  return sales;
}
function absent(row) {
  assert.equal('cohort' in row,false);
  assert.equal('operations' in row,false);
}

test('4A 只接受精确开关和合法本人，名单有任一非法项整表拒绝',()=>{
  const id='P-123_abc';
  for (const value of [undefined,null,1,true,'true',' 1','01']) assert.equal(bossCohortEnabled({[flags]:value},id),false);
  for (const value of [undefined,1,{},'','P-',' P-a','P-a ','P-甲','P-'+'x'.repeat(121)])
    assert.equal(bossCohortEnabled({[flags]:'1'},value),false);
  assert.ok(bossCohortEnabled({[flags]:'1'},id));
  assert.ok(bossCohortEnabled({[flags]:'1',[list]:' P-x, '+id},id));
  for (const value of ['',null,[],id+',',id+',,P-x',id+',invalid',id+',  '])
    assert.equal(bossCohortEnabled({[flags]:'1',[list]:value},id),false);
});

test('独立网关双老板按人即时切换，同一请求内撤回、关态、周月、移动看板均无扩展',async t=>{
  const f=await fixture(t);
  const {office,people,sourceEnv:env,cookies}=f;
  office.employeeRoles[people.boss].sales='sales';
  cookies.boss=f.cookieFor('boss');
  delete env[flags];
  const base=await board(f);
  absent(base);
  env[flags]='1';
  for (const role of ['boss','admin']) assert.equal((await board(f,role)).cohort.status,'ok');
  env[list]=people.admin;
  assert.equal((await board(f)).cohort.total,6);
  absent(await board(f,'boss'));
  for (const value of [people.boss,'',people.admin+',',people.admin+', ,'+people.boss,people.admin+',bad']) {
    env[list]=value;
    const row=await board(f);
    absent(row);
    assert.deepEqual(row.metrics,base.metrics);
  }
  env[list]=people.admin;
  assert.ok((await board(f)).operations);
  for (const range of ['week','month']) absent(await board(f,'admin','?range='+range));
  for (const query of ['date=2026-12-23','asOf=x','employeeId='+people.admin,'tenantKey=other','range=today&range=today'])
    assert.equal((await f.send(summary+'?'+query,cookies.admin)).status,400,query);
  const {token,sessionKind}=await f.issue(cookies.admin);
  assert.equal(sessionKind,'boss_feishu');
  const mobile=await fetch(f.coreOrigin+'/api/boss-board/v1/departments/sales',{headers:{authorization:'Bearer '+token}});
  assert.equal(mobile.status,200);
  absent(await mobile.json());
  let checks=0;
  Object.defineProperty(env,list,{configurable:true,get:()=>++checks===1?people.admin:people.boss});
  absent(await board(f));
  assert.ok(checks>=2);
  delete env[list];
  assert.ok((await board(f)).cohort);
  env[flags]='0';
  absent(await board(f));
  assert.deepEqual([f.stats.harness,f.stats.external,f.stats.model],[0,0,0]);
});

test('名单不授予岗位、销售资格或租户权限，撤销旧会话与代理令牌检查',async t=>{
  const f=await fixture(t);
  const {office,people,cookies,accounts}=f;
  f.sourceEnv[list]=Object.values(people).join(',');
  absent(await board(f,'boss'));
  assert.equal((await fetch(f.coreOrigin+'/internal/boss-board/summary',{headers:{cookie:cookies.admin}})).status,401);
  for (const role of ['admin','manager','owner','sales_rep','sales_manager','hr']) {
    const id=people.none;
    office.employeeRoles[id]=role==='hr'?{boss:'hr'}:{};
    write(f,db=>db.prepare(`INSERT INTO people_access(person_id,roles,teams) VALUES(?,?,'[]')
      ON CONFLICT(person_id) DO UPDATE SET roles=excluded.roles`).run(id,JSON.stringify([role==='hr'?'hr_admin':role])));
    assert.equal((await f.send(summary,f.cookieFor('none'))).status,403,role);
  }
  assert.equal((await f.send(summary,cookies.seller)).status,403);
  office.employeeRoles[people.peer].boss='boss';
  cookies.peer=f.cookieFor('peer');
  assert.ok((await board(f,'peer')).cohort);
  accounts.directory.manage(people.peer,people.admin,'disable');
  assert.ok([401,403].includes((await f.send(summary,cookies.peer)).status));
  cookies.peer=f.cookieFor('peer');
  assert.equal(accounts.directory.get(people.peer).sales_removed,1);
  absent(await board(f,'peer'));
  const old=cookies.admin;
  await f.send('/office-logout',old);
  assert.equal((await f.send(summary,old)).status,401);
  cookies.admin=f.cookieFor('admin');
  write(f,db=>db.prepare("UPDATE people SET feishu_tenant='other' WHERE id=?").run(people.admin));
  assert.ok([401,403].includes((await f.send(summary,cookies.admin)).status));
});

function snapshot(f,name='snapshot') {
  const dir=dirname(f.storage.filename),dbPath=join(dir,name+'.sqlite'),file=join(dir,name+'.json');
  const context={asOf:new Date(f.now()).toISOString(),tenantKey,configuredCorps:[corp],office:f.office,bossId:f.people.admin};
  f.storage.read(db=>db.prepare('VACUUM INTO ?').run(dbPath));
  writeFileSync(file,JSON.stringify(context));
  return {dbPath,file,context};
}
const script=fileURLToPath(new URL('../scripts/verify-boss-4a-cohort.mjs',import.meta.url));
const cli=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:30000});
function signature(file) {
  const {size,mtimeNs}=statSync(file,{bigint:true});
  return [size,mtimeNs,createHash('sha256').update(readFileSync(file)).digest('hex'),
    readdirSync(dirname(file)).filter(name=>name.startsWith(basename(file)))];
}

test('检查点 90 秒仍有效，超出 1ms 降级，过期副本 CLI 不放行',async t=>{
  const f=await fixture(t,startAt-90001);
  f.advance(90000);
  assert.equal((await board(f)).cohort.status,'ok');
  f.advance(1);
  const row=(await board(f)).cohort;
  assert.deepEqual([row.status,row.total],['partial',6]);
  const {dbPath,file,context}=snapshot(f);
  const run=cli(dbPath,'--context',file,'--json');
  assert.equal(run.status,2,run.stdout+run.stderr);
  const result=JSON.parse(run.stdout);
  assert.equal(result.verdict,'degraded');
  assert.equal(result.coverage.fresh,false);
  const state=f.storage.read(db=>db.prepare('SELECT * FROM intake_consumer_state').get());
  const checkpoint={...state,observed:context.asOf};
  assert.equal((await verifyBoss4aCopy({dbPath,...context,checkpoint})).verdict,'pass');
  checkpoint.last_seq++;
  assert.equal((await verifyBoss4aCopy({dbPath,...context,checkpoint})).verdict,'degraded');
});

async function sensitiveData(f) {
  const {ids,people}=f;
  f.sourceEnv.DSH_SALES_DISPOSITION='1';
  const {token}=await f.issue();
  for (const key of ['mine2','mine']) {
    const response=await f.send('/sales/m-api/customers/'+ids[key]+'/disposition',f.cookies.seller,
      {action:'waive',reasonCode:'non_buyer',note:'CANARY_DISPOSITION'},{token});
    assert.equal(response.status,200,await response.text());
  }
  write(f,db=>{
    f.storage.doc('daily-team-runs').set('2026-12-23',{done:true});
    const after='2026-12-23T07:00:00Z';
    db.prepare(`INSERT INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
      VALUES ('msg',?,?,?,'outgoing','CANARY_CHAT','screenshot_vlm','batch',?,?,0)`)
      .run(tenantKey,corp,ids.mine,after,after);
    db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at)
      VALUES ('batch',?,?,?,'["msg"]',?)`).run(tenantKey,corp,ids.mine,Date.parse(after));
    db.prepare(`INSERT INTO sales_private_reviews
      (id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,employment_epoch,owner_relation_version,
      binding_version,material_version_hash,prompt_version,rule_version,knowledge_version,idempotency_key,status,
      trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,created_at,updated_at,payload_json)
      VALUES ('r',?,?,?,?,?,'e','v','b','hash','p','rules','k','idem','ready','screenshot','batch',1,1,1,1,1,
      '{"note":"CANARY_PRIVATE"}')`).run(tenantKey,corp,ids.mine,people.seller,people.seller);
    db.prepare(`INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at)
      VALUES (?,'case','CANARY_CASE',?,'approved',1,1)`).run(tenantKey,people.admin);
    db.prepare(`INSERT INTO sales_tactic_atoms(tenant_key,tactic_id,case_id,tactic_text,status,created_at,updated_at)
      VALUES (?,'t','case','CANARY_TACTIC','approved',1,1)`).run(tenantKey);
  });
}

async function personal(f,role) {
  const cookie=f.cookies[role];
  const {token}=await f.issue(cookie);
  const response=await f.send('/sales/m-api/customers/cohort-review/mine',cookie,undefined,{token});
  assert.equal(response.status,200);
  return response.json();
}

test('六户真实网关、本人卡和只读 CLI 三态一致，已跟进与已处置可重叠，零泄露、零写入',async t=>{
  const f=await fixture(t);
  await sensitiveData(f);
  const {dbPath,file}=snapshot(f);
  const before=signature(dbPath);
  const run=cli('--db',dbPath,'--context',file,'--json');
  assert.equal(run.status,0,run.stdout+run.stderr);
  assert.doesNotMatch(run.stdout+run.stderr,privateData);
  const result=JSON.parse(run.stdout);
  assert.equal(result.verdict,'pass');
  assert.ok(result.readOnly && result.fileUnchanged);
  assert.deepEqual(result.invariants,{daily:true,uploadCounts:true,projections:true,privacy:true,stableBatch:true,parity:true});
  assert.equal(result.businessDate,'2026-12-23');
  assert.deepEqual(result.window,{start:'2026-12-22T14:00:00.000Z',end:'2026-12-23T14:00:00.000Z'});
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.receipts,8);
  for (const [mode,version] of [['off',undefined],['shadow','legacy-v1'],['apply','disposition-v1']]) {
    f.sourceEnv.DSH_SALES_DISPOSITION_SHADOW=mode==='shadow'?'1':'0';
    f.sourceEnv.DSH_SALES_DISPOSITION_APPLY=mode==='apply'?'1':'0';
    const c=(await board(f)).cohort;
    assert.deepEqual(result.modes[mode],c);
    assert.deepEqual([c.total,c.followed,c.timePending,c.attemptOnly,c.noEvidence,c.transferred,c.restricted,c.closed],
      [6,1,1,1,3,1,1,1]);
    const a=await personal(f,'seller'),b=await personal(f,'peer');
    assert.deepEqual(a.items.map(i=>i.customerId),mode==='apply'?[]:[f.ids.mine2]);
    assert.deepEqual(b.items.map(i=>i.customerId),[f.ids.transfer]);
    for (const row of [c,a,b]) assert.equal(row.actionableRuleVersion,version);
    assert.equal(c.actionable,mode==='apply'?1:2);
    assert.equal(c.waived,mode==='off'?undefined:2);
    assert.equal(c.shadowActionable,mode==='shadow'?1:undefined);
    const p=result.parity[mode];
    assert.equal(p.status,'pass');
    assert.equal(p.sales,4);
    assert.equal(p.personal.actionable,a.actionable+b.actionable);
    assert.equal(p.personal.waived,mode==='off'?undefined:a.waived+b.waived);
    assert.equal(p.personal.shadowActionable,c.shadowActionable);
    for (const label of ['unassigned','transferred','closed','outOfPool','restricted']) assert.equal(p[label],c[label]);
  }
  const plain=cli(dbPath,'--context',file);
  assert.equal(plain.status,0);
  assert.match(plain.stdout,/4A pass/);
  assert.doesNotMatch(plain.stdout+plain.stderr,privateData);
  assert.deepEqual(signature(dbPath),before);
  assert.deepEqual([f.stats.external,f.stats.model,f.stats.harness],[0,0,0]);
});

test('北京 22 点前后相隔 1ms，首尾覆盖缺失、暂停、回执缺口均降级',async t=>{
  const f=await fixture(t);
  assert.equal((await board(f)).cohort.date,'2026-12-23');
  const masked=async (name,field)=>{
    const c=(await board(f)).cohort;
    assert.ok(['partial','unavailable'].includes(c.status),name);
    if (c.status==='partial') assert.equal(c.total,6);
    else assert.equal(c.total,undefined);
    const mine=await personal(f,'seller');
    assert.ok(['partial','unavailable'].includes(mine.status));
    assert.deepEqual([mine.total,mine.followed,mine.actionable,mine.items],[null,null,null,[]]);
    const {dbPath,context}=snapshot(f,'snapshot-'+name);
    const report=await verifyBoss4aCopy({dbPath,...context});
    assert.equal(report.verdict,'degraded',JSON.stringify(report));
    assert.equal(report.coverage[field],field==='paused');
    for (const p of Object.values(report.parity)) assert.equal(p.personal,null);
  };
  sql(f,'CREATE TABLE intake_pauses(resumed_at TEXT); INSERT INTO intake_pauses VALUES(NULL)');
  await masked('paused','paused');
  sql(f,"UPDATE intake_pauses SET resumed_at='2026-12-24T13:59:00Z'");
  for (const [key,time] of [['begin','2026-12-21T07:00:00Z'],['end','2026-12-24T13:55:00Z']]) {
    const set=value=>write(f,db=>db.prepare('UPDATE intake_event_facts SET occurred_at=? WHERE event_key=?').run(value,'evt-'+key));
    set('2026-12-23T06:00:00Z');
    await masked(key,'covered');
    set(time);
  }
  const receipt=f.storage.read(db=>db.prepare('SELECT * FROM intake_consumed_events WHERE seq=2').get());
  sql(f,'DELETE FROM intake_consumed_events WHERE seq=2');
  await masked('gap','continuous');
  write(f,db=>db.prepare('INSERT INTO intake_consumed_events(event_key,seq,corp_id,customer_id,consumed_at) VALUES(?,?,?,?,?)')
    .run(receipt.event_key,receipt.seq,receipt.corp_id,receipt.customer_id,receipt.consumed_at));
  assert.equal((await board(f)).cohort.status,'ok');
  f.advance(1);
  sql(f,"UPDATE intake_event_facts SET occurred_at='2026-12-24T14:00:00Z' WHERE event_key='evt-end'");
  const next=(await board(f)).cohort;
  assert.equal(next.date,'2026-12-24');
  assert.equal(next.window.end,'2026-12-24T14:00:00.000Z');
  assert.equal((await personal(f,'seller')).businessDate,next.date);
  const {dbPath,context}=snapshot(f);
  const result=await verifyBoss4aCopy({dbPath,...context});
  assert.equal(result.businessDate,next.date);
  assert.deepEqual(result.modes.off,next);
});

test('拒绝默认生产路径、未确认副本、WAL 伴随文件和无显式老板的身份上下文',async t=>{
  for (const extra of [[],['--allow-readonly-copy']]) {
    const bad=cli('--db','/var/lib/dsh-sales/data/workbench.sqlite','--json',...extra);
    assert.equal(bad.status,1);
    assert.match(bad.stderr,/VACUUM INTO/);
    assert.equal(JSON.parse(bad.stdout).issue,'COPY_REQUIRED');
  }
  const f=await fixture(t);
  const {dbPath,context,file}=snapshot(f,'workbench-offline');
  await assert.rejects(verifyBoss4aCopy({dbPath,...context}),/COPY_REQUIRED/);
  const options={dbPath,...context,allowReadonlyCopy:true};
  assert.equal((await verifyBoss4aCopy(options)).verdict,'pass');
  await assert.rejects(verifyBoss4aCopy({...options,bossId:f.people.seller}),/CONTEXT/);
  writeFileSync(file,JSON.stringify({...context,bossId:f.people.seller}));
  const rejected=cli(dbPath,'--context',file,'--json','--allow-readonly-copy');
  assert.equal(rejected.status,1);
  assert.deepEqual(JSON.parse(rejected.stdout),{verdict:'fail',issue:'CONTEXT'});
  assert.doesNotMatch(rejected.stderr,privateData);
  writeFileSync(dbPath+'-wal','CANARY_WAL');
  await assert.rejects(verifyBoss4aCopy(options),/COPY_REQUIRED/);
  assert.equal(readFileSync(dbPath+'-wal','utf8'),'CANARY_WAL');
});

test('原主责退出销售后，待分配和有效处置差额逐户核清，不归到其他销售',async t=>{
  const f=await fixture(t);
  await sensitiveData(f);
  f.revoke('seller');
  const {dbPath,context}=snapshot(f);
  const result=await verifyBoss4aCopy({dbPath,...context});
  assert.equal(result.verdict,'pass',JSON.stringify(result));
  assert.equal(result.modes.apply.total,6);
  assert.equal(result.modes.apply.waived,2);
  assert.equal(result.parity.apply.personal.waived,0);
  assert.equal(result.parity.apply.outsideWaived,2);
  assert.equal(result.parity.apply.outsidePersonal,5);
  assert.equal(result.parity.apply.unassigned,5);
  assert.equal(result.parity.apply.personal.actionable,1);
  assert.doesNotMatch(JSON.stringify(result),privateData);
});

test('中间回执替换而序号连续、全部进线缺失均不放行，不把未知投影成零',async t=>{
  const f=await fixture(t);
  sql(f,"UPDATE intake_consumed_events SET event_key='CANARY_FAKE_EVENT' WHERE seq=2");
  const read=async name=>{
    const {dbPath,context}=snapshot(f,name);
    const result=await verifyBoss4aCopy({dbPath,...context});
    assert.equal(result.verdict,'degraded');
    assert.doesNotMatch(JSON.stringify(result),privateData);
    return result;
  };
  const changed=await read('copy-mismatch');
  assert.equal(changed.coverage.continuous,false);
  assert.equal(changed.coverage.receipts,changed.coverage.lastSeq);
  sql(f,"DELETE FROM intake_event_facts");
  const missing=await read('copy-no-facts');
  assert.equal(missing.coverage.earliest,null);
  for (const mode of ['off','shadow','apply']) {
    assert.notEqual(missing.modes[mode].status,'ok');
    assert.equal(missing.parity[mode].personal,null);
  }
});

test('直接导入核验使用同一查询事务，不访问私评、招式、持久票据或外网',async t=>{
  const f=await fixture(t);
  await sensitiveData(f);
  const {dbPath,context}=snapshot(f);
  const before=signature(dbPath);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    await assert.rejects(verifyBoss4aSnapshot({db,...context}),/READ_ONLY/);
    db.exec('PRAGMA query_only=ON; BEGIN');
    const forbidden=[];
    db.setAuthorizer((action,table,column)=>{
      const allowed=[sqlite.SQLITE_READ,sqlite.SQLITE_SELECT,sqlite.SQLITE_FUNCTION,sqlite.SQLITE_RECURSIVE];
      if (action===sqlite.SQLITE_PRAGMA && ['query_only','schema_version','table_info'].includes(table))
        return sqlite.SQLITE_OK;
      if (!allowed.includes(action) || ['sales_private_reviews','sales_tactic_atoms','sales_case_cards'].includes(table)) {
        forbidden.push([action,table,column]);
        return sqlite.SQLITE_DENY;
      }
      return sqlite.SQLITE_OK;
    });
    const network=t.mock.method(globalThis,'fetch',()=>assert.fail('offline'));
    try {
      const result=await verifyBoss4aSnapshot({db,...context});
      assert.equal(result.verdict,'pass');
      assert.equal(network.mock.callCount(),0);
      assert.equal(db.isTransaction,true);
    } finally {
      network.mock.restore();
      assert.deepEqual(forbidden,[]);
    }
  } finally { db.close(); }
  assert.deepEqual(signature(dbPath),before);
});
