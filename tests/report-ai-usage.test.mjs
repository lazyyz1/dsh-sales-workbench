import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureBrainSchema } from '../sales-inbox/modules/brain/schema.mjs';
import { ensurePlaybookSchema } from '../sales-inbox/modules/playbook/schema.mjs';
import { formatAiUsageReportText } from '../sales-inbox/modules/brain/ai-usage-report.mjs';
import { main, reportAiUsageCopy, reportAiUsageSnapshot } from '../scripts/report-ai-usage.mjs';

const day = '2026-12-28', next = '2026-12-29';
const at = day + 'T22:30:00+08:00', start = Date.parse(day + 'T22:00:00+08:00');
const end = start + 86400000;
const secret = '合成客户甲-13800000000-sk-dummy-secret';
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const encode = JSON.stringify;
const copy = (dbPath, options = {}) => reportAiUsageCopy({ dbPath, at, ...options });

function fixture(t, seed = mixed, name = 'snapshot.db') {
  const dir = mkdtempSync(join(tmpdir(), 'sales-e2-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const dbPath = join(dir, name);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA user_version=1');
    seed(db);
  } finally { db.close(); }
  return { dbPath, dir };
}

function documents(db) {
  db.exec(`CREATE TABLE documents(namespace TEXT NOT NULL,key TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),
    version INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(namespace,key))`);
  const insert = db.prepare('INSERT INTO documents VALUES(?,?,?,1,?)');
  return (ns,key,body) => insert.run(ns, Array.isArray(key) ? encode(key) : key, encode(body), at);
}

function mixed(db) {
  const doc = documents(db);
  doc('boss-brain-daily-usage',['tenant',secret],{ day, used:2 });
  doc('boss-brain-daily-usage',['tenant','other'],{ day:next, used:65 });
  doc('private-review-daily-usage',[secret,day],3);
  doc('private-review-daily-usage',[secret,day,'c1'],2);
  doc('private-review-daily-usage',[secret,day,'c2'],1);
  doc('private-review-daily-usage',['p2',day],1);
  doc('private-review-daily-usage',['p2',day,'c2'],1);
  doc('private-review-daily-usage',['p2',next],9);
  doc('mobile-ai-daily-usage',[secret,day],5);
  doc('mobile-ai-daily-usage',['p2',day],7);
  doc('mobile-ai-daily-usage',['p2',next],14);
  doc('sales-accounts',secret,{ prompt:secret });
  doc('model-usage',day,7);
  doc('model-usage',next,2);
  doc('model-usage','circuit',{ failures:20 });
  const usage = { prompt_tokens:100, completion_tokens:9, total_tokens:109 };
  function receipt(key, provider, state, startedAt, extra = {}) {
    doc('model-task-receipts',key,{ provider, state, startedAt, date:startedAt >= start + 7200000 ? next : day,
      model:secret, ...extra });
  }
  receipt('before','boss-brain','success',start-1,{ usage });
  receipt('round-1','boss-brain','success',start,{ usage });
  receipt('round-2','boss-brain','failed',start+200);
  receipt('round-3','boss-brain','success',end-1,{ usage });
  receipt('after','boss-brain','success',end,{ usage });
  receipt('uuid','deepseek','success',start+300);
  receipt('coach:task','deepseek','cancelled',start+400);
  receipt('task','deepseek','success',start+500,{ feature:'mobile-ai', usage });
  receipt(secret,secret,'running',start+600,{ feature:secret, prompt:secret });

  db.exec(`CREATE TABLE people(id TEXT PRIMARY KEY,status TEXT,sales_removed,roster_dismissed,placeholder,sales_epoch,feishu_tenant);
    CREATE TABLE sales_private_reviews(id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL,
      status TEXT, payload_json TEXT, lease TEXT, lease_expires_at INTEGER, invalidated_reason TEXT,
      invalidated_at INTEGER, updated_at INTEGER)`);
  ensureBrainSchema(db);
  assert.equal(ensurePlaybookSchema(db), true);
  const request = db.prepare(`INSERT INTO brain_requests
    (id,tenant_key,person_id,conversation_id,request_key,input_hash,status,response_json,created_at,updated_at)
    VALUES(?,'tenant',?,'thread',?,'hash',?,?,?,?)`);
  for (const [i,status] of ['succeeded','failed','aborted','running','succeeded','succeeded'].entries()) {
    const time = [start,start+1,start+2,end-1,start-1,end][i];
    request.run(String(i),secret,String(i),status,encode({ answer:secret }),time,time);
  }
  db.prepare('INSERT INTO sales_playbook_budget VALUES(?,?,?,?,?,?,?)').run('tenant',day,2,4,99000,9000,start);
  const reservation = db.prepare(`INSERT INTO sales_playbook_budget_reservations
    (reservation_id,tenant_key,budget_date,document_id,task_id,call_kind,reserved_input_tokens,
     reserved_output_tokens,actual_input_tokens,actual_output_tokens,status,lease_generation,created_at)
    VALUES(?,'tenant',?,'doc','task','distill',5000,800,?,?,?,1,?)`);
  for (const status of ['settled','reserved','unknown','dispatched','cancelled_before_dispatch'])
    reservation.run(status,day,status === 'settled' ? 81 : null,status === 'settled' ? 17 : null,status,start);
  reservation.run('later',next,550,110,'settled',end);
  for (const table of ['evidence_messages','private_reviews','coach_chat_turns','sales_playbook_cards','directives','customers']) {
    db.exec(`CREATE TABLE ${table}(body TEXT)`);
    db.prepare(`INSERT INTO ${table} VALUES(?)`).run(secret);
  }
}

async function cli(t, args) {
  const out = [], err = [];
  const log = t.mock.method(console,'log',(...items) => out.push(items.join(' ')));
  const error = t.mock.method(console,'error',(...items) => err.push(items.join(' ')));
  try {
    const code = await main(args);
    return { code, stdout:out.join('\n'), stderr:err.join('\n') };
  } finally { log.mock.restore(); error.mock.restore(); }
}

test('四路与公共回执分别统计，不把准入、请求、重试或共享额度相加', async t => {
  const { dbPath } = fixture(t);
  const report = await copy(dbPath);
  const { bossBrain:b, privateReview:r, coachAndMobileAi:c, sharedModelLedger:s } = report;
  assert.deepEqual(b.requests,{ total:4, succeeded:1, failed:1, aborted:1, running:1 });
  assert.deepEqual([b.used,b.modelRounds,b.inputTokens,b.outputTokens,b.tokenCoverage],[2,3,200,18,2/3]);
  assert.deepEqual([r.used,r.inputTokens,r.outputTokens,r.tokenCoverage],[4,null,null,null]);
  assert.equal(report.playbook.docsUsed,2);
  assert.deepEqual([c.used,c.calls,c.cancelled,c.inputTokens,c.outputTokens,c.tokenCoverage],[12,2,1,100,9,0.5]);
  assert.deepEqual([s.used,s.calls,s.success,s.failed,s.cancelled,s.running],[7,7,4,1,1,1]);
  assert.deepEqual([s.unattributedCalls,s.inputTokens,s.outputTokens,s.tokenCoverage],[2,300,27,3/7]);
  assert.equal(s.byProviderFeature.find(row => row.provider==='boss-brain').calls,3);
  assert.equal(s.byProviderFeature.find(row => row.provider==='deepseek' && row.feature==='unknown').calls,1);
  assert.equal(s.rmbCost,null);
  assert.equal(s.rmbCostNote,'未配置实时单价与完整四路归因，不估算人民币费用');
});

test('私人复盘只累计员工日键，单独报告客户维度，孤立客户键不推算额度', async t => {
  const { privateReview:r } = await copy(fixture(t).dbPath);
  assert.deepEqual([r.used,r.activeCustomerKeys],[4,3]);
  const orphan = fixture(t, db => documents(db)('private-review-daily-usage',['p',day,'c'],3));
  const { privateReview } = await copy(orphan.dbPath);
  assert.equal(privateReview.used,null);
  assert.equal(privateReview.activeCustomerKeys,1);
});

test('打法库按状态拆分，排除预留估算、未知和跨日实结', async t => {
  const p = (await copy(fixture(t).dbPath)).playbook;
  assert.deepEqual([p.docsUsed,p.modelCallsUsed,p.inputTokens,p.outputTokens],[2,4,81,17]);
  assert.deepEqual([p.settledCount,p.reservedCount,p.unknownCount,p.dispatchedCount,p.failedOrCancelledCount],[1,1,1,1,1]);
  assert.equal(p.tokenCoverage,1/4);
  const { dbPath } = fixture(t, db => {
    mixed(db);
    db.exec("DELETE FROM sales_playbook_budget_reservations WHERE status='settled'");
  });
  const pending = (await copy(dbPath)).playbook;
  assert.deepEqual([pending.inputTokens,pending.outputTokens,pending.tokenCoverage],[null,null,0]);
});

test('上海 22:30 采用 Core 当日 22 点起始标签，22 点前和午夜两侧独立切换', async t => {
  const { dbPath } = fixture(t);
  const report = await copy(dbPath);
  const { meta } = report;
  assert.equal(meta.businessDate22,day);
  assert.equal(meta.calendarDateShanghai,day);
  assert.deepEqual(meta.businessWindow,{ start:new Date(start).toISOString(), end:new Date(end).toISOString() });
  assert.equal(report.bossBrain.dateBasis,'businessDate22');
  for (const key of ['privateReview','playbook','coachAndMobileAi','sharedModelLedger'])
    assert.equal(report[key].dateBasis,'calendarDateShanghai');
  const before = await copy(dbPath,{ at:start-1 });
  assert.deepEqual([before.meta.businessDate22,before.meta.calendarDateShanghai],['2026-12-27',day]);
  const midnight = await copy(dbPath,{ at:'2026-12-28T16:00:00Z' });
  assert.deepEqual([midnight.meta.businessDate22,midnight.meta.calendarDateShanghai],[day,next]);
  assert.equal(midnight.bossBrain.modelRounds,3);
  assert.equal(midnight.sharedModelLedger.calls,2);
  assert.equal(midnight.coachAndMobileAi.used,14);
});

test('历史日不借用已覆盖的老板槽位，也不将普通 deepseek 归给军师', async t => {
  const { dbPath } = fixture(t, db => {
    const doc = documents(db);
    doc('boss-brain-daily-usage',['tenant','p'],{ day:next, used:9 });
    doc('model-task-receipts','uuid',{ provider:'deepseek', date:day, startedAt:start, state:'success' });
    doc('mobile-ai-daily-usage',['p',day],1);
  });
  const report = await copy(dbPath,{ at:end,date:day });
  assert.equal(report.bossBrain.used,null);
  assert.equal(report.bossBrain.modelRounds,null);
  assert.equal(report.bossBrain.tokenCoverage,null);
  assert.equal(report.coachAndMobileAi.calls,null);
  assert.equal(report.coachAndMobileAi.tokenCoverage,null);
  assert.equal(report.sharedModelLedger.unattributedCalls,1);
  assert.equal(report.sharedModelLedger.inputTokens,null);
  assert.equal(report.sharedModelLedger.tokenCoverage,0);
});

test('回执缺口、冲突标识、缺时间和单边 Token 都不补算', async t => {
  const { dbPath } = fixture(t, db => {
    const doc = documents(db);
    doc('model-usage',day,8);
    const receipt = { provider:'deepseek', state:'success', date:day, startedAt:start };
    doc('model-task-receipts','a',{ ...receipt, feature:'boss-brain', taskId:'coach:x' });
    doc('model-task-receipts','b',{ ...receipt, feature:'boss-brain', startedAt:null });
    doc('model-task-receipts','c',{ ...receipt, taskId:'boss-brain:x', usage:{ prompt_tokens:4 } });
    doc('model-task-receipts','d',{ ...receipt, feature:'coach-extra', usage:{ total_tokens:55 } });
    doc('private-review-daily-usage','bad key',30);
  });
  const { bossBrain:b, sharedModelLedger:s, coachAndMobileAi:c, privateReview:r } = await copy(dbPath);
  assert.deepEqual([b.modelRounds,b.inputTokens,b.outputTokens,b.tokenCoverage],[1,4,null,0]);
  assert.deepEqual([s.calls,s.unattributedCalls,s.receiptDifference,s.status],[4,2,4,'partial']);
  assert.equal(c.calls,null);
  assert.equal(r.used,null);
});

test('空库、旧表缺列和无命中记录均降级为 unavailable，不造零', async t => {
  for (const seed of [() => {}, db => db.exec('CREATE TABLE documents(namespace, body); CREATE TABLE brain_requests(id)'),
    db => documents(db)('model-usage','circuit',{ failures:2 })]) {
    const report = await copy(fixture(t,seed).dbPath);
    for (const key of ['bossBrain','privateReview','playbook','coachAndMobileAi','sharedModelLedger']) {
      assert.equal(report[key].status,'unavailable');
      assert.equal(report[key].tokenCoverage,null);
    }
    assert.equal(report.bossBrain.requests.total,null);
    assert.equal(report.privateReview.used,null);
    assert.equal(report.playbook.settledCount,null);
    assert.equal(report.playbook.inputTokens,null);
    assert.equal(report.coachAndMobileAi.used,null);
    assert.equal(report.sharedModelLedger.unattributedCalls,null);
    assert.match(formatAiUsageReportText(report),/未知/);
  }
});

test('只读副本哈希不变，无网络，连接拒绝写、敏感表列和其他命名空间', async t => {
  const { dbPath } = fixture(t);
  const hash = digest(dbPath);
  const fetch = t.mock.method(globalThis,'fetch',() => { throw new Error('unexpected network'); });
  const report = await copy(dbPath);
  assert.deepEqual([report.readOnly,report.fileUnchanged,report.fileHashUnchanged],[true,true,true]);
  assert.deepEqual([report.totalChanges,report.forbiddenReads,report.deniedOperations],[0,0,0]);
  assert.equal(encode(report).includes(secret),false);
  const db = new DatabaseSync(dbPath,{ readOnly:true });
  try {
    assert.throws(() => reportAiUsageSnapshot({ db,at }), /READ_ONLY/);
    db.exec('PRAGMA query_only=ON; BEGIN');
    const result = reportAiUsageSnapshot({ db,at });
    assert.equal(result.totalChanges,0);
    for (const sql of [
      'DELETE FROM brain_requests', 'PRAGMA query_only=OFF', "ATTACH ':memory:' AS other",
      'SELECT response_json FROM brain_requests','SELECT content FROM brain_turns',
      'SELECT payload_json FROM sales_private_reviews',"SELECT body FROM documents WHERE namespace='sales-accounts'",
      ...['evidence_messages','private_reviews','coach_chat_turns','sales_playbook_cards','directives','customers']
        .map(table => 'SELECT body FROM '+table),
    ]) assert.throws(() => db.prepare(sql), /not authorized|prohibited/i, sql);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,0);
  } finally { db.close(); }
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(digest(dbPath),hash);
});

test('查询期间不得借同名视图穿透到客户表，拒读不按旧库缺列降级', async t => {
  const { dbPath } = fixture(t, db => db.exec(`
    CREATE TABLE customers(body TEXT);
    CREATE VIEW brain_requests AS SELECT body AS status, 1 AS created_at FROM customers;`));
  const hash = digest(dbPath);
  await assert.rejects(copy(dbPath), /READ_ONLY/);
  assert.equal(digest(dbPath), hash);
});

test('固定时刻 JSON 确定，文本含日期与限制说明，配置仅投影数值限额', async t => {
  const { dbPath,dir } = fixture(t);
  const config = join(dir,'core.json');
  writeFileSync(config,encode({ mobileAi:{ dailyLimit:18,apiKey:secret }, modelQuota:200, appSecret:secret, prompt:secret }));
  const args = ['--db',dbPath,'--at',at,'--date',day,'--config',config];
  const a = await cli(t,[...args,'--json']), b = await cli(t,[...args,'--json']);
  assert.deepEqual(a,b);
  assert.equal(a.code,0);
  const report = JSON.parse(a.stdout);
  assert.equal(report.coachAndMobileAi.dailyLimitPerPerson,18);
  assert.equal(report.sharedModelLedger.dailyLimit,200);
  const text = await cli(t,args);
  assert.equal(text.code,0);
  for (const word of ['businessDate22','calendarDateShanghai','私人复盘','实结','流式军师','未归因','不估算人民币费用'])
    assert.ok(text.stdout.includes(word));
  assert.doesNotMatch(encode([a,text]),/合成客户甲|13800000000|sk-dummy|apiKey|appSecret|prompt/);
});

test('main 校验参数、副本名称和边车，错误不回显输入，合法调用退出 0', async t => {
  const { dbPath } = fixture(t, () => {}, 'offline.db');
  const args = ['--db',dbPath,'--allow-readonly-copy','--json'];
  assert.equal((await cli(t,args)).code,0);
  for (const invalid of [[],['--db',dbPath],['--db'],[...args,'--at','bad'],[...args,'--at','2026-02-30T10:00:00Z'],
    [...args,'--date','2026-02-29'],[...args,'--date',day,'--date',next],[...args,'--unknown',secret],
    [...args,'--config',secret],[...args,'--db',secret],[...args,secret]]) {
    const result = await cli(t,invalid);
    assert.equal(result.code,1);
    assert.equal(encode(result).includes(secret),false);
  }
  writeFileSync(dbPath+'-wal','');
  await assert.rejects(copy(dbPath,{ allowReadonlyCopy:true }),/COPY_REQUIRED/);
  await assert.rejects(copy('/var/lib/dsh-sales/data/snapshot.db',{ allowReadonlyCopy:true }),/COPY_REQUIRED/);
});
