import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backupWorkbench } from '../deploy/linux/migration/backup.mjs';
import { databaseFiles, optionalDatabaseFiles, inspectDatabase, verifyBackup } from '../deploy/linux/migration/verify.mjs';
import { createIntakeEventConsumer } from '../sales-inbox/modules/intake-master/consumer.mjs';
import { openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeMasterService } from '../sales-inbox/modules/intake-master/service.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';

const corpId = 'wwRecovery';
const start = Date.parse('2026-11-01T00:00:00Z');
const now = () => start;

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'intake-recovery-'));
  const handles = [];
  t.after(() => {
    for (const db of handles) if (db.isOpen) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function open(name, opener = file => new DatabaseSync(file)) {
    const db = opener(join(root, name));
    handles.push(db);
    return db;
  }
  return { root, open };
}

test('legacy backup verifies unchanged and every declared optional database is verified', async t => {
  const { root, open } = workspace(t);
  assert.deepEqual(databaseFiles, ['workbench.sqlite', 'wecom-notifications.sqlite']);
  assert.deepEqual(optionalDatabaseFiles, ['intake-master.sqlite']);
  for (const name of databaseFiles) open(name).exec('CREATE TABLE sample(id INTEGER PRIMARY KEY)');
  const dir = join(root, 'snapshot');
  const manifest = await backupWorkbench(root, dir);
  assert.deepEqual(await verifyBackup(dir), manifest);

  const name = optionalDatabaseFiles[0];
  const db = open(join('snapshot', name));
  db.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id REFERENCES parent(id))');
  const entry = await inspectDatabase(join(dir, name));
  const databases = { ...manifest.databases, [name]: entry };
  const save = entries => writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, databases: entries }));
  save(databases);
  assert.deepEqual((await verifyBackup(dir)).databases, databases);
  save({ ...databases, 'unknown.sqlite': entry });
  await assert.rejects(verifyBackup(dir), /Invalid backup manifest/);
  save({ [name]: entry, [databaseFiles[0]]: manifest.databases[databaseFiles[0]] });
  await assert.rejects(verifyBackup(dir), /Invalid backup manifest/);
  for (const change of [{ rowCounts: {} }, { quickCheck: [] }, { foreignKeyCheck: [{}] }]) {
    save({ ...databases, [name]: { ...entry, ...change } });
    await assert.rejects(verifyBackup(dir), /integrity metadata mismatch: intake-master/);
  }
  save(databases);
  db.exec('INSERT INTO parent VALUES (1)');
  await assert.rejects(verifyBackup(dir), /SHA-256 or size mismatch: intake-master/);
  db.exec('PRAGMA foreign_keys = OFF; INSERT INTO child VALUES (2)');
  await assert.rejects(verifyBackup(dir), /SQLite integrity check failed: .*intake-master/);
});

function master(db) {
  const store = createIntakeStore(db, { now });
  store.upsertCorp({ corpId });
  return store;
}

function add(store, ...keys) {
  for (const key of keys) store.recordRelationEvent({
    corpId, eventKey: key, externalId: key, followUserId: 'seller', occurredAt: start, type: 'added',
  });
}

function cards(db, store, afterInsert) {
  db.exec('CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY)');
  const fetched = [], applied = [];
  const consumer = createIntakeEventConsumer({ db, now,
    async fetchEvents(cursor) {
      assert.equal(db.isTransaction, false);
      fetched.push(cursor);
      return store.listEventsSince(cursor, 2);
    },
    applyEvent(event, options) {
      assert.equal(db.isTransaction, true);
      assert.deepEqual(options, { writeBitable: false, sendGroupNotice: false });
      assert.match(event.customerId, /^WECOM-[0-9a-f]{24}$/);
      db.prepare('INSERT INTO customers VALUES (?)').run(event.customerId);
      applied.push(event.eventKey);
      return afterInsert?.(event);
    },
  });
  return { ...consumer, fetched, applied };
}

test('A: restored main snapshot catches up three cards over two pages and safely replays', async t => {
  const { root, open } = workspace(t);
  const store = master(open('master.sqlite', openIntakeDatabase));
  const db = open('main.sqlite');
  const live = cards(db, store);
  add(store, 'first');
  await live.syncOnce();
  await backup(db, join(root, 'old-main.sqlite'));
  add(store, 'two', 'three', 'four');
  await live.syncOnce();
  const restored = open('old-main.sqlite');
  const consumer = cards(restored, store);
  assert.equal(consumer.state().last_seq, 1);
  await consumer.syncOnce();
  assert.deepEqual(consumer.fetched, [1, 3]);
  assert.equal(consumer.state().last_seq, 4);
  consumer.resetCursor();
  await consumer.syncOnce();
  assert.deepEqual(consumer.applied, ['two', 'three', 'four']);
  assert.deepEqual(restored.prepare('SELECT id FROM customers ORDER BY id').all(),
    db.prepare('SELECT id FROM customers ORDER BY id').all());
});

for (const rebuilt of [false, true]) {
  test('B: ' + (rebuilt ? 'new epoch at the same watermark' : 'same epoch rolls back from five to three'), async t => {
    const { root, open } = workspace(t);
    const db = open('main.sqlite');
    const source = open('master.sqlite', openIntakeDatabase);
    const original = master(source);
    add(original, 'one', 'two', 'three');
    if (!rebuilt) await backup(source, join(root, 'old-master.sqlite'));
    add(original, 'four', 'five');
    const live = cards(db, original);
    await live.syncOnce();
    assert.equal(live.state().last_seq, 5);

    const restored = master(open('old-master.sqlite', openIntakeDatabase));
    if (rebuilt) add(restored, 'one', 'two', 'three', 'replacement', 'five');
    assert.equal(restored.getInstanceEpoch() !== original.getInstanceEpoch(), rebuilt);
    const consumer = cards(db, restored);
    await consumer.syncOnce();
    assert.deepEqual(consumer.fetched, rebuilt ? [5, 0, 2, 4] : [5, 0, 2]);
    assert.equal(consumer.state().instance_epoch, restored.getInstanceEpoch());
    assert.equal(consumer.state().last_seq, rebuilt ? 5 : 3);
    if (!rebuilt) add(restored, 'replacement');
    await consumer.syncOnce();
    assert.deepEqual(consumer.applied, ['replacement']);
    assert.equal(db.prepare('SELECT seq FROM intake_consumed_events WHERE event_key=?').get('replacement').seq, 4);
    assert.equal(db.prepare('SELECT count(*) AS n FROM customers').get().n, 6);
  });
}

test('failed card application rolls back that card, receipt and cursor together', async t => {
  const { open } = workspace(t);
  const store = master(open('master.sqlite', openIntakeDatabase));
  add(store, 'first', 'second');
  const db = open('main.sqlite');
  const consumer = cards(db, store, event => {
    if (event.seq === 2) return Promise.resolve();
  });
  await assert.rejects(consumer.syncOnce(), /Promise/);
  assert.equal(consumer.state().last_seq, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM intake_consumed_events').get().n, 1);
  const retry = cards(db, store);
  await retry.syncOnce();
  assert.deepEqual(retry.applied, ['second']);
});

test('publisher cutback within 30 seconds preserves the in-flight receipt across restart', async t => {
  const { root, open } = workspace(t);
  let at = start, unique = true;
  const calls = [];
  const sending = Promise.withResolvers(), reply = Promise.withResolvers();
  const ok = data => Response.json({ code: 0, data });
  const make = () => createIntakeMasterService({ dataDir: root, now: () => at, logger: {},
    decryptSecret: v => v, isUniquePublisher: () => unique,
    async fetchImpl(input) {
      const path = new URL(input).pathname;
      calls.push(path);
      if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'token', expire: 7200 });
      if (path.endsWith('/fields')) return ok({ has_more: false, items: [
        '客户编号', '客户', '负责销售', '从哪来', '渠道来源', '加好友时间', '好友状态', '流失时间',
      ].map(field_name => ({ field_name })) });
      if (path.endsWith('/records/search')) return ok({ has_more: false, items: [] });
      if (path.endsWith('/records')) {
        sending.resolve();
        await reply.promise;
        return ok({ record: { record_id: 'recConfirmed' } });
      }
      throw new Error('Unexpected request: ' + path);
    },
  });
  let service = make();
  const db = open('intake-master.sqlite');
  const rows = () => db.prepare('SELECT * FROM publish_receipts ORDER BY rowid').all();
  try {
    service.store.upsertCorp({ corpId, feishu_app_id: 'app', feishu_app_secret_enc: 'fixture', feishu_base: 'base',
      feishu_table: 'tbl', feishu_chat_id: 'oc_fixture', cutoff_at: new Date(start).toISOString() });
    add(service.store, 'first');
    const drain = service.publisher.drain();
    await Promise.race([sending.promise, drain.then(() => assert.fail('create request never sent'))]);
    const [sendingRow, notice] = rows();
    assert.equal(sendingRow.status, 'sending');
    assert.ok(notice.idempotency_uuid);
    at += 30_000;
    unique = false;
    const countAtCutback = calls.length;
    reply.resolve();
    await drain;
    const persisted = rows();
    assert.equal(persisted[0].op_key, sendingRow.op_key);
    assert.equal(persisted[0].status, 'sent');
    assert.equal(persisted[0].feishu_record_id, 'recConfirmed');
    assert.equal(persisted[1].status, 'pending');
    assert.equal(persisted[1].idempotency_uuid, notice.idempotency_uuid);
    await service.close();
    service = make();
    assert.deepEqual(rows(), persisted);
    at += 30_000;
    await service.publisher.drain();
    assert.equal(calls.length, countAtCutback);
    assert.equal(rows()[1].status, 'pending');
  } finally {
    reply.resolve();
    await service.close();
  }
});
