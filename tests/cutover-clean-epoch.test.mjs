import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cutover } from '../scripts/cutover-clean-epoch.mjs';
import { acquireSchedulerLease } from '../sales-inbox/core/scheduler.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore, hasPublisherAuthority } from '../sales-inbox/modules/intake-master/store.mjs';
import { createIntakeConsumer } from '../sales-inbox/modules/intake-master/consumer.mjs';

const cutoff = '2026-12-18T00:00:00.000Z';
const old = '2026-09-01T00:00:00Z';
const record = (store, key) => store.recordRelationEvent({ eventKey: key, corpId: 'wxCorp', externalId: key,
  followUserId: 'seller', type: 'added', occurredAt: Date.parse(old) });
const keep = ['workbench-config','sales-feishu-company','sales-access-test','office-test','employee-wecom-accounts',
  'business-profile','wecom-member-names','sales-business-lines','daily-views'];
const dirty = ['customer-followup','customer-followup-bindings','customer-followup-outbox','followup-folder-claims',
  'daily-team-runs','daily-team-notices-pending','daily-views-test','daily-scheduler-log'];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cutover-'));
  const handles = [];
  t.after(() => { for (const db of handles) db.close(); rmSync(dir, { recursive: true, force: true }); });
  const core = join(dir, 'workbench.sqlite'), intake = join(dir, 'intake-master.sqlite');
  const db = new DatabaseSync(core);
  ensureSchema(db);
  ensureEvidenceSchema(db);
  db.exec(`INSERT INTO people(id,name,role,status,created_at,updated_at) VALUES('P-1','销售','sales','active','1','1');
    INSERT INTO people_access VALUES('P-1','["sales_rep"]','[]');
    INSERT INTO employee_wecom_accounts(employee_id,corp_id,user_id,name,is_primary,method,status,binding_status,bound_at)
      VALUES('P-1','wxCorp','seller','销售',1,'scan','active','verified','1')`);
  db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
    VALUES('e','tenant','wxCorp','evidence','incoming','test','screenshot_vlm',?,?)`).run(old, cutoff);
  db.exec("CREATE TABLE daily_run_windows(day TEXT); INSERT INTO daily_run_windows VALUES('old')");
  for (const name of [...keep, ...dirty])
    db.prepare("INSERT INTO documents VALUES(?,'test','{}',1,?)").run(name, old);
  for (const id of ['stale','won','new','recent','evidence']) {
    const body = { id, enteredAt: id === 'new' ? cutoff : old, crmV2: { stage: id === 'won' ? 'won' : 'new' },
      events: id === 'recent' ? [{ at: cutoff, type: 'follow' }] : [] };
    db.prepare('INSERT INTO customers VALUES(?,NULL,?,1,?)').run(id, JSON.stringify(body), old);
  }
  db.close();
  writeFileSync(join(dir, '.workbench-master-key'), 'test');
  writeFileSync(join(dir, 'ai-table-fill.json'), '{}');
  const source = openIntakeDatabase(intake), store = createIntakeStore(source);
  store.upsertCorp({ corp_id: 'wxCorp', feishu_base: 'before', feishu_table: 'oldTbl' });
  record(store, 'first');
  record(store, 'second');
  const ledger = source.prepare('SELECT * FROM intake_ledger').all();
  source.close();
  const args = ['--data-dir', dir, '--cutoff', cutoff, '--intake-db', intake, '--hibernate-stale'];
  return { dir, core, intake, ledger, args, handles };
}

const oldKey = JSON.stringify(['before', 'oldTbl']), newKey = JSON.stringify(['next', 'tbl']);
function targetFixture(t, owners) {
  const f = fixture(t);
  const db = openIntakeDatabase(f.intake);
  try {
    const store = createIntakeStore(db);
    for (const [key, owner] of owners) store.setPublisherOwner('wxCorp', key, owner);
  } finally { db.close(); }
  f.args.push('--m1-base', 'next', '--m1-table', 'tbl');
  return f;
}

test('explicit M1 authority follows the new table once and preserves the old grant', t => {
  const { args, intake, handles } = targetFixture(t, [[oldKey, 'm1']]);
  assert.equal(cutover(args).watermark.target.updatedAuthorities, 1);
  assert.equal(cutover([...args, '--apply']).watermark.target.updatedAuthorities, 1);
  assert.equal(cutover([...args, '--apply']).watermark.target.updatedAuthorities, 0);
  const source = openIntakeDatabase(intake);
  handles.push(source);
  assert.ok(hasPublisherAuthority(source, 'wxCorp', newKey));
  assert.ok(hasPublisherAuthority(source, 'wxCorp', oldKey));
  assert.equal(source.prepare('SELECT updated_at FROM publisher_authority WHERE target_key=?').get(newKey).updated_at,
    Date.parse(cutoff));
});

test('wildcard M1 authority needs no redundant per-table grant', t => {
  const { args, intake, handles } = targetFixture(t, [['*', 'm1']]);
  assert.equal(cutover(args).watermark.target.updatedAuthorities, 0);
  assert.equal(cutover([...args, '--apply']).watermark.target.updatedAuthorities, 0);
  const source = openIntakeDatabase(intake);
  handles.push(source);
  assert.ok(hasPublisherAuthority(source, 'wxCorp', newKey));
  assert.deepEqual(source.prepare('SELECT target_key FROM publisher_authority').all().map(r => r.target_key), ['*']);
});

function snapshotData({ dir, core, intake }) {
  return [core, intake, join(dir, 'ai-table-fill.json')].map(file => readFileSync(file));
}

test('explicit target conflict overrides wildcard and leaves both databases and state untouched', t => {
  const f = targetFixture(t, [['*', 'm1'], [newKey, 'core']]);
  const before = snapshotData(f);
  for (const mode of ['--dry-run', '--apply']) {
    assert.throws(() => cutover([...f.args, mode]), /Target publisher_authority conflict for wxCorp: owned by core/);
    assert.deepEqual(snapshotData(f), before);
  }
  acquireSchedulerLease(f.dir)();
});

test('apply refuses a running scheduler before cleanup or archive, preview takes no lease', t => {
  const f = targetFixture(t, [[oldKey, 'm1']]);
  const before = snapshotData(f);
  assert.ok(cutover(f.args).dryRun);
  assert.ok(!readdirSync(f.dir).includes('.scheduler-lock.sqlite'));
  const release = acquireSchedulerLease(f.dir);
  try {
    assert.throws(() => cutover([...f.args, '--apply']), { code: 'WORKBENCH_ALREADY_RUNNING' });
    assert.deepEqual(snapshotData(f), before);
    assert.ok(!readdirSync(f.dir).some(name => name.startsWith('ai-table-fill.pre-cutover-')));
  } finally { release(); }
});

test('wake days independently set the reminder date without changing the stale threshold', t => {
  const { args, core, handles } = fixture(t);
  for (const value of ['0', '1.5', '9007199254740992', 'bad']) {
    assert.throws(() => cutover([...args, '--wake-days', value]), /Invalid --wake-days/);
  }
  args.push('--hibernate-days', '30', '--wake-days', '180');
  assert.equal(cutover(args).hibernated, 1);
  assert.equal(cutover([...args, '--apply']).hibernated, 1);
  const db = new DatabaseSync(core);
  handles.push(db);
  const lead = JSON.parse(db.prepare("SELECT body FROM customers WHERE id='stale'").get().body);
  assert.equal(lead.crmV2.terminalType, 'sleeping');
  assert.equal(lead.nextAt, '2027-06-16');
});

test('preview writes nothing, apply preserves roster, auth and ledger, strict consumer resumes once', async t => {
  const { dir, core, intake, args, ledger, handles } = fixture(t);
  args.push('--m1-base', 'next', '--m1-table', 'tbl');
  const snapshot = () => readdirSync(dir).map(name => [name, readFileSync(join(dir, name))]);
  const before = snapshot();
  const plan = cutover(args);
  assert.equal(plan.dryRun, true);
  assert.deepEqual(cutover([...args, '--dry-run']), plan);
  assert.deepEqual(snapshot(), before);
  assert.equal(plan.watermark.lastSeq, 2);
  assert.equal(plan.hibernated, 1);
  assert.equal(plan.preserved.people, 1);
  assert.equal(plan.preserved.employee_wecom_accounts, 1);
  assert.equal(plan.cleaned.daily_run_windows, 1);
  assert.deepEqual(Object.keys(plan.cleaned.documents).sort(), dirty.sort());
  assert.deepEqual(cutover([...args, '--apply']), { ...plan, dryRun: false });
  const again = cutover([...args, '--apply']);
  assert.deepEqual([again.hibernated, again.archive, again.watermark.addedReceipts, again.watermark.target.updatedCorps], [0,null,0,0]);
  assert.deepEqual(again.cleaned, { documents: {}, daily_run_windows: 0 });
  assert.equal(readFileSync(join(dir, plan.archive), 'utf8'), '{}');
  assert.equal(readFileSync(join(dir, '.workbench-master-key'), 'utf8'), 'test');
  const db = new DatabaseSync(core), source = openIntakeDatabase(intake);
  handles.push(db, source);
  assert.deepEqual(db.prepare('SELECT namespace FROM documents').all().map(r => r.namespace).sort(), keep.sort());
  assert.equal(db.prepare('SELECT count(*) n FROM customers').get().n, 5);
  assert.equal(db.prepare('SELECT roles FROM people_access').get().roles, '["sales_rep"]');
  assert.equal(db.prepare('SELECT employee_id FROM employee_wecom_accounts').get().employee_id, 'P-1');
  assert.equal(db.prepare('SELECT name FROM people').get().name, '销售');
  const lead = JSON.parse(db.prepare("SELECT body FROM customers WHERE id='stale'").get().body);
  assert.equal(lead.crmV2.terminalType, 'sleeping');
  assert.equal(lead.nextAt, '2027-01-17');
  assert.deepEqual(source.prepare('SELECT * FROM intake_ledger').all(), ledger);
  const store = createIntakeStore(source), corp = store.getCorp('wxCorp');
  assert.deepEqual([corp.feishu_base, corp.feishu_table, corp.cutoff_at], ['next','tbl',cutoff]);
  const consumer = createIntakeConsumer({ db, strictContinuity: true,
    fetchEvents: opts => store.listEventsSince(opts.afterSeq, opts.limit, opts) });
  const seen = [], applyEvent = event => seen.push(event.eventKey);
  await consumer.pollOnce({ applyEvent });
  record(store, 'third');
  await consumer.pollOnce({ applyEvent });
  await consumer.pollOnce({ applyEvent });
  assert.deepEqual(seen, ['third']);
  assert.equal(db.prepare('SELECT count(*) n FROM intake_consumed_events').get().n, 3);
});

test('reject partial flags, roll back incompatible M1, support cursor-only alignment', t => {
  const { args, core, intake, dir } = fixture(t);
  assert.throws(() => cutover([...args, '--apply', '--m1-table', 'tbl']));
  assert.throws(() => cutover([...args, '--apply', '--dry-run']));
  assert.throws(() => cutover(['--data-dir', dir, '--apply', '--intake-db', core]));
  assert.equal(cutover(args).cleaned.daily_run_windows, 1);
  assert.equal(cutover([...args, '--apply']).watermark.target, null);
  const db = new DatabaseSync(intake);
  assert.equal(db.prepare('SELECT feishu_base FROM wecom_corps').get().feishu_base, 'before');
  db.close();
});
