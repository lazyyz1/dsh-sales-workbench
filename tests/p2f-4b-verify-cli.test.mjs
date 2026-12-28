import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, linkSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { verifySales4bCopy, verifySales4bSnapshot } from '../scripts/verify-sales-4b-tools.mjs';

const tenantKey = 'synthetic-sales', corp = 'wwSynthetic', asOf = '2026-12-24T13:56:00.000Z';
const script = fileURLToPath(new URL('../scripts/verify-sales-4b-tools.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script,...args,'--json'], { encoding:'utf8', timeout:30000 });
const write = (f, fn) => f.storage.transaction(() => f.storage.read(fn));
const secret = 'P2F_97b613_PRIVATE';
const forbidden = /林校长|周老师|WECOM-|customerId|customerName|personId|personName|P-[a-f0-9]{8}-|synthetic-sales|wwSynthetic|31415元|812万元|event_key|prefix_hash|payload_json|appSecret/i;

function signature(path) {
  const { size, mtimeNs, dev, ino } = statSync(path, { bigint:true });
  return { size, mtimeNs, dev, ino, digest:createHash('sha256').update(readFileSync(path)).digest('hex'),
    files:readdirSync(dirname(path)).sort() };
}

async function fixture(t) {
  const f = await createSalesFixture(t, { startAt:Date.parse(asOf), salesBoss:true,
    standaloneBossBoard:true, cohortEnabled:true, intakeMaster:feed() });
  const { ids, storage, people, office } = f;
  write(f, db => db.exec("UPDATE employee_wecom_accounts SET bound_at='2026-12-20T00:00:00Z'"));
  await f.poll();
  f.sourceEnv.DSH_SALES_DISPOSITION = '1';
  const response = await f.send('/sales/m-api/customers/' + ids.mine2 + '/disposition', f.cookies.seller,
    { action:'waive', reasonCode:'non_buyer', note:secret + '_disposition' }, { token:(await f.issue()).token });
  assert.equal(response.status, 200);
  storage.updateCustomer(ids.mine, lead => ({ ...lead, name:secret + '_name', crmV2:{ ...lead.crmV2,
    sabcGrade:'A', gradeSource:'manual', tags:[{ kind:'budget', value:secret + '_budget' }] } }), { crmV2Written:true });
  write(f, db => {
    const after = '2026-12-24T07:00:00Z';
    db.prepare(`INSERT INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
      VALUES ('msg',?,?,?,'outgoing',?,'screenshot_vlm','batch',?,?,0)`)
      .run(tenantKey,corp,ids.mine,secret + '_chat',after,after);
    db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at)
      VALUES ('batch',?,?,?,'["msg"]',?)`).run(tenantKey,corp,ids.mine,Date.parse(after));
    db.prepare(`INSERT INTO sales_private_reviews
      (id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,employment_epoch,owner_relation_version,
      binding_version,material_version_hash,prompt_version,rule_version,knowledge_version,idempotency_key,status,
      trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,created_at,updated_at,payload_json)
      VALUES ('r',?,?,?,?,?,'e','v','b','hash','p','rules','k','idem','ready','screenshot','batch',1,1,1,1,1,?)`)
      .run(tenantKey,corp,ids.mine,people.seller,people.seller,JSON.stringify({ note:secret + '_review' }));
    db.prepare(`INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at)
      VALUES (?,'case',?,?,'approved',1,1)`).run(tenantKey,secret + '_case',people.admin);
  });
  const folder = dirname(storage.filename);
  const config = join(folder,'core.json'), officeFile = join(folder,'office.json');
  writeFileSync(config, JSON.stringify({ company:{ tenantKey }, office, intakeMaster:{ ownedCorpIds:[corp] }, appSecret:secret }));
  writeFileSync(officeFile, JSON.stringify(office));
  function copy(name = 'snapshot.sqlite') {
    const dbPath = join(folder,name);
    storage.read(db => db.prepare('VACUUM INTO ?').run(dbPath));
    return dbPath;
  }
  return { f, copy, config, officeFile, input:{ office, tenantKey, configuredCorps:[corp], asOf } };
}

function redacted(text) {
  assert.equal(text.split(secret).length - 1, 0);
  assert.doesNotMatch(text, forbidden);
}

function passed(report) {
  redacted(JSON.stringify(report));
  assert.deepEqual(report.invariants, { summaryParity:true, cohortParity:true, focusParity:true,
    workItemsInvariants:true, zeroWrites:true, zeroModelCalls:true, privacySafe:true });
  assert.equal(report.verdict, 'pass', JSON.stringify(report));
  assert.equal(report.readOnly, true);
  assert.equal(report.totalChanges, 0);
  assert.equal(report.forbiddenReads, 0);
  assert.equal(report.metadataContentReads, 0);
  assert.deepEqual(Object.keys(report.tools), ['summary','cohort','focusCustomers','workItems']);
  for (const [name, tool] of Object.entries(report.tools)) {
    assert.equal(tool.tool, 'sales.' + name + '.v1');
    assert.equal(tool.schemaVersion, 1);
    assert.equal(tool.asOf, asOf);
    assert.equal(tool.scope.level, 'ALL');
    assert.match(tool.scope.scopeVersion, /^[0-9a-f]{64}$/);
    assert.equal(tool.timezone, 'Asia/Shanghai');
    assert.equal(tool.semantics.modelCalls, 0);
    assert.equal(tool.semantics.noRawContent, true);
    assert.equal(tool.status, name === 'workItems' ? 'partial' : 'ok');
    assert.ok(Object.keys(tool.coverage).length);
  }
  const { summary, cohort, focusCustomers, workItems } = report.tools;
  assert.equal(summary.data.flow.effectiveComm, 1);
  assert.equal(focusCustomers.data.totalPipeline, 1);
  const batch = cohort.data.companyCohort;
  assert.equal(batch.observationMode, 'offline_readonly_copy');
  assert.equal(batch.date, '2026-12-23');
  assert.equal(batch.total, 4);
  assert.equal(batch.followed, 1);
  assert.equal(workItems.data.cohortReview.actionableCount, batch.actionable);
  assert.equal(workItems.data.materialPending.pendingCallSlots, null);
  return batch;
}

test('P2-F 副本同一观察时刻四工具、原看板和 4A 三态一致，无写入、原文泄露或模型调用', async t => {
  const { copy, input } = await fixture(t);
  const dbPath = copy(), before = signature(dbPath);
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('offline'));
  const batches = {};
  for (const mode of ['apply','shadow','off']) {
    const result = await verifySales4bCopy({ ...input, dbPath, dispositionMode:mode });
    assert.equal(result.fileUnchanged, true);
    batches[mode] = passed(result);
    assert.equal(batches[mode].dispositionMode, mode);
  }
  assert.equal(batches.off.waived, undefined);
  assert.equal(batches.apply.waived, 1);
  assert.equal(batches.shadow.actionable, batches.off.actionable);
  assert.equal(batches.shadow.shadowActionable, batches.apply.actionable);
  assert.equal(batches.apply.actionable, batches.off.actionable - 1);
  assert.equal(network.mock.callCount(), 0);
  assert.deepEqual(signature(dbPath), before);
});

test('P2-F 生产目录、无副本标识、硬链接、三类伴生文件和 WAL 头在 SQLite 打开前拒绝', async t => {
  for (const dbPath of ['/var/lib/dsh-sales/data/live.sqlite','/var/lib/dsh-sales/data/sub/copy.db'])
    await assert.rejects(verifySales4bCopy({ dbPath, allowReadonlyCopy:true }), /COPY_REQUIRED/);
  const { copy, input } = await fixture(t);
  const original = copy('database.sqlite');
  await assert.rejects(verifySales4bCopy({ ...input, dbPath:original }), /COPY_REQUIRED/);
  const link = join(dirname(original),'link-copy.db');
  linkSync(original, link);
  await assert.rejects(verifySales4bCopy({ ...input, dbPath:link }), /COPY_REQUIRED/);
  for (const suffix of ['-wal','-shm','-journal']) {
    const dbPath = join(dirname(original),'copy' + suffix + '.db');
    copyFileSync(original,dbPath);
    writeFileSync(dbPath + suffix, '');
    await assert.rejects(verifySales4bCopy({ ...input, dbPath, allowReadonlyCopy:true }), /COPY_REQUIRED/);
  }
  for (const byte of [18,19]) {
    const dbPath = join(dirname(original),'copy-' + byte + '.db');
    const bytes = readFileSync(original);
    bytes[byte] = 2;
    writeFileSync(dbPath, bytes);
    const before = signature(dbPath);
    await assert.rejects(verifySales4bCopy({ ...input, dbPath, allowReadonlyCopy:true }), /COPY_REQUIRED/);
    assert.deepEqual(signature(dbPath), before);
  }
});

test('P2-F 即使全部指标一致，关闭连接时副本指纹变化也拒绝放行', async t => {
  const { copy, input } = await fixture(t);
  const dbPath = copy(), { atime, mtimeMs } = statSync(dbPath);
  const close = DatabaseSync.prototype.close;
  const hook = t.mock.method(DatabaseSync.prototype, 'close', function () {
    const path = this.location();
    close.call(this);
    if (path === dbPath) utimesSync(path, atime, new Date(mtimeMs - 60000));
  });
  try {
    await assert.rejects(verifySales4bCopy({ ...input, dbPath }), /COPY_CHANGED/);
  } finally { hook.mock.restore(); }
});

test('P2-F 独立快照禁止七表及写操作，材料单独执行时内容列确实被阻断，异常不放行', async t => {
  const { copy, input } = await fixture(t);
  const dbPath = copy();
  const db = new DatabaseSync(dbPath, { readOnly:true });
  try {
    await assert.rejects(verifySales4bSnapshot({ ...input, db }), /READ_ONLY/);
    db.exec('PRAGMA query_only=ON; BEGIN');
    passed(await verifySales4bSnapshot({ ...input, db }));
    assert.ok(db.isTransaction);
    for (const name of ['sales_private_reviews','sales_private_review_sources','sales_private_review_tactics',
      'sales_case_cards','sales_case_sources','sales_case_audit','sales_tactic_atoms']) {
      assert.throws(() => db.prepare('SELECT * FROM ' + name), /prohibited|authorized/);
    }
    for (const sql of ['PRAGMA query_only=OFF','CREATE TEMP TABLE bad(x)','UPDATE customers SET body=body',
      "ATTACH ':memory:' AS bad"]) assert.throws(() => db.exec(sql), /authorized|prohibited/);
    // Simulate a future metadata reader accidentally selecting content. Even if it
    // swallows the denial, the verifier must suppress the envelopes and fail.
    const prepare = db.prepare.bind(db);
    let probes = 0;
    t.mock.method(db, 'prepare', sql => {
      if (sql.includes('FROM pending_screenshot_batches b') && sql.includes('AS highRisk')) {
        probes++;
        const read = () => prepare('SELECT content FROM evidence_messages');
        if (probes === 2) assert.throws(read, /prohibited|authorized/);
        else read();
      }
      return prepare(sql);
    });
    const report = await verifySales4bSnapshot({ ...input, db });
    assert.equal(probes, 2);
    assert.equal(report.metadataContentReads, 1);
    assert.equal(report.invariants.privacySafe, false);
    assert.equal(report.verdict, 'fail');
    assert.equal(report.tools, null);
  } finally { db.close(); }
});

test('P2-F CLI 两种配置、无显式时间、指定老板、错误脱敏与退出码', async t => {
  const { copy, config, officeFile, f } = await fixture(t);
  const dbPath = copy('archive.sqlite'), before = signature(dbPath);
  const base = ['--db',dbPath,'--allow-readonly-copy'];
  const cmd = [...base,'--config',config];
  const result = run(...cmd);
  redacted(result.stdout + result.stderr);
  assert.equal(result.status, 0, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.fileUnchanged, true);
  assert.equal(report.timeSource, 'updated_at');
  assert.equal(passed(report).dispositionMode, 'apply');
  const alternative = run(...base,'--tenant',tenantKey,'--office-json',officeFile,'--boss-id',f.people.admin,
    '--at',asOf,'--disposition-mode','shadow');
  assert.equal(alternative.status, 0, alternative.stdout);
  assert.equal(passed(JSON.parse(alternative.stdout)).dispositionMode, 'shadow');
  for (const extra of [['--at','bad'],['--boss-id',f.people.seller],['--disposition-mode','bad'],
    ['--tenant',tenantKey],['--bad-' + secret]]) {
    const failure = run(...cmd,...extra);
    assert.equal(failure.status, 1);
    redacted(failure.stdout + failure.stderr);
    assert.equal(JSON.parse(failure.stdout).verdict, 'fail');
  }
  assert.deepEqual(signature(dbPath), before);
});

test('P2-F 超出 90 秒、进线回执断档及缺处置表诚实降级，不把未知当零', async t => {
  const { f, copy, input, config } = await fixture(t);
  const dbPath = copy();
  const stale = run('--db',dbPath,'--config',config,'--at',new Date(Date.parse(asOf)+90001).toISOString());
  assert.equal(stale.status, 2, stale.stdout);
  const report = JSON.parse(stale.stdout);
  assert.equal(report.verdict, 'degraded');
  assert.equal(report.coverage.fresh, false);
  assert.equal(report.tools.cohort.status, 'partial');
  assert.equal(report.tools.workItems.data.cohortReview.actionableCount, null);
  write(f, db => db.exec('DROP TABLE sales_customer_dispositions'));
  const missing = await verifySales4bCopy({ ...input, dbPath:copy('missing-copy.db') });
  assert.equal(missing.verdict, 'degraded');
  assert.equal(missing.tools.cohort.coverage.disposition, 'unavailable');
  assert.equal(missing.tools.cohort.data.companyCohort.actionable, null);
  assert.equal(missing.tools.cohort.data.companyCohort.waived, null);
  write(f, db => db.exec('DELETE FROM intake_consumed_events WHERE seq=2'));
  const gap = await verifySales4bCopy({ ...input, dbPath:copy('gap-copy.db'), dispositionMode:'off' });
  assert.equal(gap.verdict, 'degraded');
  assert.equal(gap.coverage.continuous, false);
  assert.equal(gap.tools.workItems.data.cohortReview.actionableCount, null);
});
