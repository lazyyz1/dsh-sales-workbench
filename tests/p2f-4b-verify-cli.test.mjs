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
import { authorizeRead, fingerprint } from '../scripts/verify-boss-4a-cohort.mjs';
import { ensureAccountHealthSchema } from '../sales-inbox/modules/evidence-guard/account-health.mjs';
import { verifySales4bCopy, verifySales4bSnapshot } from '../scripts/verify-sales-4b-tools.mjs';

const tenantKey = 'synthetic-sales', corp = 'wwSynthetic', asOf = '2026-12-24T13:56:00.000Z';
const older = '2026-12-20T00:00:00.000Z';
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
    ensureAccountHealthSchema(db);
    db.prepare(`INSERT INTO account_health(corp_id,userid,status,updated_at,person_id)
      VALUES (?,'seller','healthy',?,?), (?,'peer','warning',?,?)`)
      .run(corp,older,people.peer,corp,asOf,people.seller);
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

function checkHealth(report, state, expected, covered, oldest = null, newest = null) {
  assert.equal(report.accountHealthCoverage, state);
  assert.equal(report.expectedAccounts, expected);
  assert.equal(report.coveredAccounts, covered);
  assert.equal(report.missingAccounts, expected === null ? null : expected - covered);
  assert.equal(report.oldestHealthUpdatedAt, oldest);
  assert.equal(report.newestHealthUpdatedAt, newest);
}

function verifyCli(dbPath, config, verdict) {
  const result = run('--db',dbPath,'--config',config,'--at',asOf);
  redacted(result.stdout + result.stderr);
  assert.equal(result.status, { pass:0, fail:1, degraded:2 }[verdict], result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.verdict, verdict);
  assert.equal(report.fileUnchanged, true);
  assert.equal(report.fileHashUnchanged, true);
  return report;
}

function passed(report) {
  redacted(JSON.stringify(report));
  assert.deepEqual(report.invariants, { summaryParity:true, cohortParity:true, focusParity:true,
    workItemsInvariants:true, zeroWrites:true, zeroModelCalls:true, privacySafe:true });
  assert.equal(report.verdict, 'pass', JSON.stringify(report));
  checkHealth(report, 'complete', 2, 2, older, asOf);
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
    assert.equal(result.fileHashUnchanged, true);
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

test('P2-F A08 生产目录、无副本标识、硬链接、三类伴生文件和 WAL 头在 SQLite 打开前拒绝', async t => {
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
    const before = signature(dbPath);
    await assert.rejects(verifySales4bCopy({ ...input, dbPath, allowReadonlyCopy:true }), /COPY_REQUIRED/);
    assert.deepEqual(signature(dbPath), before);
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

test('P2-F A07 即使哈希和全部指标一致，仅改时间戳也拒绝放行', async t => {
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

test('P2-F A07 打开前和关闭后逐块哈希，尾部等长篡改并恢复指纹仍被拒绝', async t => {
  const { f, copy, input } = await fixture(t);
  const chunk = 1024 * 1024;
  write(f, db => db.exec('CREATE TABLE padding(x); INSERT INTO padding VALUES (zeroblob(2097152))'));
  const dbPath = copy(), stamp = new Date(asOf);
  utimesSync(dbPath, stamp, stamp);
  const before = fingerprint(dbPath), bytes = readFileSync(dbPath);
  const digest = () => createHash('sha256').update(bytes).digest('hex');
  const original = digest();
  bytes[bytes.length - 1] ^= 1;
  const changed = digest();
  const proto = Object.getPrototypeOf(createHash('sha256'));
  const { update, digest:finish } = proto, close = DatabaseSync.prototype.close;
  const sizes = new Map(), events = [];
  t.mock.method(proto, 'update', function (data, ...args) {
    if (Buffer.isBuffer(data)) {
      if (!sizes.has(this)) sizes.set(this, []);
      sizes.get(this).push(data.length);
    }
    return update.call(this, data, ...args);
  });
  t.mock.method(proto, 'digest', function (...args) {
    const value = finish.apply(this, args);
    if (value === original || value === changed) events.push([value, sizes.get(this)]);
    return value;
  });
  t.mock.method(DatabaseSync.prototype, 'close', function () {
    const path = this.location();
    close.call(this);
    if (path !== dbPath) return;
    events.push('closed');
    writeFileSync(path, bytes);
    utimesSync(path, stamp, stamp);
    assert.deepEqual(fingerprint(path), before);
  });
  await assert.rejects(verifySales4bCopy({ ...input, dbPath }), /COPY_CHANGED/);
  const chunks = Array(Math.floor(bytes.length / chunk)).fill(chunk);
  if (bytes.length % chunk) chunks.push(bytes.length % chunk);
  assert.deepEqual(events, [[original,chunks], 'closed', [changed,chunks]]);
});

test('P2-F A07 两轮哈希期间分别改时间戳，首轮异常须在打开 SQLite 前中止', async t => {
  const { copy, input } = await fixture(t);
  const dbPath = copy(), expected = signature(dbPath).digest;
  const proto = Object.getPrototypeOf(createHash('sha256'));
  const { digest } = proto;
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  for (const target of [1,2]) {
    let round = 0;
    const hook = t.mock.method(proto, 'digest', function (...args) {
      const value = digest.apply(this, args);
      if (value === expected && ++round === target) {
        const { atime, mtimeMs } = statSync(dbPath);
        utimesSync(dbPath, atime, new Date(mtimeMs - 60000));
      }
      return value;
    });
    try {
      await assert.rejects(verifySales4bCopy({ ...input, dbPath }), /COPY_CHANGED/);
      assert.equal(round, target);
      assert.equal(close.mock.callCount(), target - 1);
    } finally { hook.mock.restore(); }
  }
});

test('P2-F B18 两个离线授权器拒读非空打法表，独立快照禁止七表及写操作，材料内容列被阻断', async t => {
  const { f, copy, input } = await fixture(t);
  write(f, db => {
    db.exec('CREATE TABLE Sales_Playbook_Templates(body TEXT)');
    db.prepare('INSERT INTO Sales_Playbook_Templates VALUES (?)').run(secret);
  });
  const dbPath = copy();
  const db = new DatabaseSync(dbPath, { readOnly:true });
  try {
    await assert.rejects(verifySales4bSnapshot({ ...input, db }), /READ_ONLY/);
    db.exec('PRAGMA query_only=ON; BEGIN');
    const playbook = 'SELECT body FROM sales_playbook_templates';
    assert.equal(db.prepare(playbook).get().body, secret);
    db.setAuthorizer(authorizeRead);
    assert.throws(() => db.prepare(playbook), /prohibited|authorized/);
    const snapshot = await verifySales4bSnapshot({ ...input, db });
    passed(snapshot);
    assert.ok(!('fileUnchanged' in snapshot) && !('fileHashUnchanged' in snapshot));
    assert.throws(() => db.prepare(playbook), /prohibited|authorized/);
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
  assert.equal(report.fileHashUnchanged, true);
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
    const failed = JSON.parse(failure.stdout);
    assert.equal(failed.verdict, 'fail');
    if (extra[0] === '--boss-id') checkHealth(failed, 'unavailable', null, null);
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

test('P2-F A09 部分工作号无健康记录，即使工作事项已有风险数也降级退出 2', async t => {
  const { f, copy, config, input } = await fixture(t);
  write(f, db => {
    db.exec("DELETE FROM account_health WHERE userid='seller'");
    db.prepare("INSERT INTO account_health(corp_id,userid,updated_at) VALUES ('other','seller',?)").run(asOf);
  });
  const dbPath = copy();
  const report = verifyCli(dbPath, config, 'degraded');
  checkHealth(report, 'partial', 2, 1, asOf, asOf);
  assert.equal(report.tools.workItems.coverage.accountHealth, 'ok');
  assert.equal(report.tools.workItems.data.complianceAndRisk.riskyWecomAccounts, 1);
  assert.ok(Object.values(report.invariants).every(Boolean));

  // A swallowed forbidden read must still fail even with incomplete health coverage.
  const db = new DatabaseSync(dbPath, { readOnly:true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const prepare = db.prepare.bind(db);
    t.mock.method(db, 'prepare', sql => {
      if (sql.includes('LEFT JOIN account_health'))
        assert.throws(() => prepare('SELECT * FROM sales_private_reviews'), /prohibited|authorized/);
      return prepare(sql);
    });
    const failed = await verifySales4bSnapshot({ ...input, db });
    assert.equal(failed.verdict, 'fail');
    assert.equal(failed.accountHealthCoverage, 'partial');
    assert.equal(failed.invariants.privacySafe, false);
    assert.equal(failed.tools, null);
  } finally { db.close(); }
});

test('P2-F A09 同人多号逐个核验，排除未核验、已解绑、无资格和离职人员', async t => {
  const { f, copy, input } = await fixture(t);
  write(f, db => {
    const add = db.prepare(`INSERT INTO employee_wecom_accounts
      (employee_id,corp_id,user_id,name,is_primary,method,status,binding_status,bound_at)
      VALUES (?,?,?,'test',0,'admin',?,?,?)`);
    add.run(f.people.seller, 'second', 'seller', 'active', 'verified', older);
    add.run(f.people.seller, corp, 'pending', 'active', 'pending-verify', older);
    add.run(f.people.seller, corp, 'past', 'unbound', 'verified', older);
    add.run(f.people.none, corp, 'outside', 'active', 'verified', older);
    add.run(f.people.unbound, corp, 'left', 'active', 'verified', older);
    db.prepare("UPDATE people SET company_departure_source='feishu-event' WHERE id=?").run(f.people.unbound);
  });
  const partial = await verifySales4bCopy({ ...input, dbPath:copy() });
  checkHealth(partial, 'partial', 3, 2, older, asOf);
  write(f, db => db.prepare(`INSERT INTO account_health(corp_id,userid,status,updated_at)
    VALUES ('second','seller','danger','2026-12-19T07:00:00+08:00')`).run());
  const complete = await verifySales4bCopy({ ...input, dbPath:copy('full-copy.db') });
  checkHealth(complete, 'complete', 3, 3, '2026-12-18T23:00:00.000Z', asOf);
  assert.equal(complete.verdict, 'pass');
  write(f, db => db.exec("UPDATE employee_wecom_accounts SET binding_status='mismatch'; DROP TABLE account_health"));
  const empty = await verifySales4bCopy({ ...input, dbPath:copy('empty-copy.db') });
  checkHealth(empty, 'not_applicable', 0, 0);
});

test('P2-F A15 工作号资料表不能替代缺失的健康表', async t => {
  const { f, copy, config } = await fixture(t);
  write(f, db => {
    db.exec('DROP TABLE account_health');
    db.exec(`INSERT OR REPLACE INTO wecom_account_profiles(corp_id,user_id,updated_at,updated_by)
      SELECT corp_id,user_id,bound_at,employee_id FROM employee_wecom_accounts`);
  });
  const report = verifyCli(copy(), config, 'degraded');
  checkHealth(report, 'unavailable', 2, 0);
  assert.equal(report.tools.workItems.data.complianceAndRisk.riskyWecomAccounts, null);
});

test('P2-F A16 健康全覆盖且仅缺工作号资料表时通过，保留原汇总的部分覆盖标记', async t => {
  const { f, copy, config } = await fixture(t);
  write(f, db => db.exec('DROP TABLE wecom_account_profiles'));
  const report = verifyCli(copy(), config, 'pass');
  checkHealth(report, 'complete', 2, 2, older, asOf);
  assert.equal(report.tools.summary.coverage.acquisitions, 'partial');
  assert.equal(report.tools.summary.data.acquisitions.unclaimedHeld, null);
  assert.ok(Object.values(report.invariants).every(Boolean));
  write(f, db => db.exec('DROP TABLE confirmed_screenshot_batches'));
  const incomplete = verifyCli(copy('no-screenshots-copy.db'), config, 'degraded');
  assert.equal(incomplete.tools.summary.coverage.communications, 'partial');
  checkHealth(incomplete, 'complete', 2, 2, older, asOf);
});

test('P2-F A17 缺分母表无法核验授权名单，拒绝对账且不报零', async t => {
  const { copy, config } = await fixture(t);
  for (const table of ['employee_wecom_accounts','people']) {
    const dbPath = copy(table + '-copy.db');
    const db = new DatabaseSync(dbPath, { enableForeignKeyConstraints:false });
    try { db.exec('DROP TABLE ' + table); } finally { db.close(); }
    const report = verifyCli(dbPath, config, 'fail');
    checkHealth(report, 'unavailable', null, null);
    assert.equal(report.tools, null);
  }
});

test('P2-F A20 非法、空白、晚于 --at 的健康时间及未知状态均不贡献覆盖或时间边界', async t => {
  const { f, copy, input, config } = await fixture(t);
  for (const [i, [stamp, status]] of [['bad','healthy'],['  ','warning'],
    ['2026-12-24T21:56:00.001+08:00','danger'],[older,'unknown']].entries()) {
    write(f, db => db.prepare("UPDATE account_health SET updated_at=?,status=? WHERE userid='peer'").run(stamp,status));
    const dbPath = copy('invalid-copy-' + i + '.db');
    const report = i === 2 ? verifyCli(dbPath, config, 'degraded') : await verifySales4bCopy({ ...input, dbPath });
    assert.equal(report.verdict, 'degraded');
    checkHealth(report, 'partial', 2, 1, older, older);
  }
  write(f, db => db.exec("UPDATE account_health SET updated_at='2026-12-24T21:56:00.001+08:00'"));
  const zeroCovered = verifyCli(copy('all-future-copy.db'), config, 'degraded');
  checkHealth(zeroCovered, 'unavailable', 2, 0);
});
