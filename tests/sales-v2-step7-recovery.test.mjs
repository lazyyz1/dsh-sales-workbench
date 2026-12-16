import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { restoreWorkbench } from '../deploy/linux/migration/restore.mjs';
import { backupWorkbench } from '../deploy/linux/migration/backup.mjs';
import { databaseFiles, optionalDatabaseFiles, inspectDatabase, verifyBackup } from '../deploy/linux/migration/verify.mjs';
import { createIntakeHostSync, intakeEventsFetcher } from '../sales-inbox/modules/intake-master/host-sync.mjs';
import { createAccountHealthMonitor } from '../sales-inbox/modules/evidence-guard/account-health.mjs';
import { createPeople } from '../sales-inbox/people.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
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

  const old = join(root, 'legacy-restore');
  assert.deepEqual(await restoreWorkbench(dir, old), manifest);
  assert.equal(existsSync(join(old, 'intake-master.sqlite')), false);

  const name = optionalDatabaseFiles[0];
  const db = open(join('snapshot', name));
  db.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id REFERENCES parent(id))');
  const entry = await inspectDatabase(join(dir, name));
  const databases = { ...manifest.databases, [name]: entry };
  const save = entries => writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, databases: entries }));
  save(databases);
  assert.deepEqual((await verifyBackup(dir)).databases, databases);
  save({ ...databases, '../unknown.sqlite': entry });
  await assert.rejects(restoreWorkbench(dir, join(root, 'rejected')), /Invalid backup manifest/);
  assert.equal(existsSync(join(root, 'rejected')), false);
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
    async fetchEvents({ afterSeq: cursor, checkpointSeq, includeProfileUpdates }) {
      assert.equal(db.isTransaction, false);
      fetched.push(cursor);
      assert.equal(checkpointSeq, cursor);
      return store.listEventsAfter(cursor, 2, { checkpointSeq, includeProfileUpdates });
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

test('standard three-database backup and restore rotates the staged epoch and preserves the backup', async t => {
  const { root, open } = workspace(t);
  for (const name of databaseFiles) open(name).exec('CREATE TABLE sample(id)');
  const store = master(open('intake-master.sqlite', openIntakeDatabase));
  add(store, 'one');
  const snapshot = join(root, 'snapshot');
  const manifest = await backupWorkbench(root, snapshot);
  assert.deepEqual(Object.keys(manifest.databases).sort(), [...databaseFiles, ...optionalDatabaseFiles].sort());
  assert.deepEqual(await verifyBackup(snapshot), manifest);
  const sourceBytes = readFileSync(join(snapshot, 'manifest.json'));
  const epochs = new Set([store.getInstanceEpoch()]);
  for (const dest of ['restore1', 'restore2']) {
    const destination = join(root, dest);
    const restoredManifest = await restoreWorkbench(snapshot, destination);
    assert.deepEqual(await verifyBackup(destination), restoredManifest);
    assert.equal(restoredManifest.createdAt, manifest.createdAt);
    for (const file of databaseFiles) assert.deepEqual(restoredManifest.databases[file], manifest.databases[file]);
    assert.notEqual(restoredManifest.databases['intake-master.sqlite'].sha256, manifest.databases['intake-master.sqlite'].sha256);
    const restored = master(open(join(dest, 'intake-master.sqlite'), openIntakeDatabase));
    assert.deepEqual(restored.listEventsAfter().events, store.listEventsAfter().events);
    epochs.add(restored.getInstanceEpoch());
  }
  assert.equal(epochs.size, 3);
  assert.deepEqual(readFileSync(join(snapshot, 'manifest.json')), sourceBytes);
  assert.deepEqual(await verifyBackup(snapshot), manifest);
});

for (const extra of [false, true]) {
  test('raw file rollback detects a replaced checkpoint at ' + (extra ? 'higher' : 'equal') + ' watermark', async t => {
    const { root, open } = workspace(t);
    const main = open('main.sqlite');
    let db = open('live.sqlite', openIntakeDatabase);
    let store = master(db);
    add(store, 'common');
    db.close();
    copyFileSync(join(root, 'live.sqlite'), join(root, 'rollback.sqlite'));
    db = open('live.sqlite', openIntakeDatabase);
    store = master(db);
    const epoch = store.getInstanceEpoch();
    add(store, 'old2', 'old3');
    await cards(main, store).syncOnce();
    db.close();
    copyFileSync(join(root, 'rollback.sqlite'), join(root, 'live.sqlite'));
    store = master(open('live.sqlite', openIntakeDatabase));
    add(store, 'new2', 'new3', ...(extra ? ['new4'] : []));
    assert.equal(store.getInstanceEpoch(), epoch);
    const consumer = cards(main, store);
    await consumer.syncOnce();
    assert.deepEqual(consumer.fetched, [3, 0, 2]);
    assert.deepEqual(consumer.applied, extra ? ['new2', 'new3', 'new4'] : ['new2', 'new3']);
    assert.equal(consumer.state().last_event_key, extra ? 'new4' : 'new3');
  });
}

test('consumer derives an absent customerId and rejects a mismatched supplied id', async t => {
  const { open } = workspace(t);
  const store = master(open('master.sqlite', openIntakeDatabase));
  add(store, 'one', 'two');
  const applied = [];
  const consumer = createIntakeEventConsumer({ db: open('main.sqlite'),
    fetchEvents({ afterSeq, checkpointSeq, limit }) {
      const page = store.listEventsAfter(afterSeq, limit, { checkpointSeq });
      for (const e of page.events) {
        if (e.seq === 1) delete e.customerId;
        else e.customerId = 'wrong';
      }
      return page;
    },
    applyEvent: event => applied.push(event.customerId),
  });
  await assert.rejects(consumer.syncOnce(), /Invalid intake event/);
  assert.deepEqual(applied, [store.listEventsAfter().events[0].customerId]);
  assert.equal(consumer.state().last_event_key, 'one');
});

test('old consumer schema replays its saved receipts once to establish a verified checkpoint', async t => {
  const { open } = workspace(t);
  const db = open('old-consumer.sqlite');
  const store = master(open('master.sqlite', openIntakeDatabase));
  add(store, 'one', 'two');
  const { events: [first] } = store.listEventsAfter();
  db.exec(`CREATE TABLE intake_consumer_state(source_key TEXT PRIMARY KEY,instance_epoch TEXT,last_seq INTEGER,updated_at TEXT);
    CREATE TABLE intake_consumed_events(event_key TEXT PRIMARY KEY,seq INTEGER,corp_id TEXT,customer_id TEXT,consumed_at TEXT);
    CREATE TABLE customers(id TEXT PRIMARY KEY)`);
  db.prepare("INSERT INTO intake_consumer_state VALUES ('default',?,1,'')").run(store.getInstanceEpoch());
  db.prepare("INSERT INTO intake_consumed_events VALUES ('one',1,?,?,'')").run(corpId, first.customerId);
  db.prepare('INSERT INTO customers VALUES (?)').run(first.customerId);
  const consumer = cards(db, store);
  await consumer.syncOnce();
  assert.deepEqual(consumer.applied, ['two']);
  assert.equal(consumer.state().last_event_key, 'two');
  const restart = cards(db, store);
  await restart.syncOnce();
  assert.deepEqual(restart.fetched, [2]);
});

for (const prefixMode of ['provided', 'computed', 'historically empty']) {
test('same epoch raw rollback from a,b,c to a,x,c,d replays the replaced prefix: ' + prefixMode, async t => {
  const { root, open } = workspace(t);
  const main = open('main.sqlite');
  let source = open('master.sqlite', openIntakeDatabase);
  let store = master(source);
  add(store, 'a');
  const live = join(root, 'master.sqlite'), snapshot = join(root, 'raw.sqlite');
  source.close();
  copyFileSync(live, snapshot);
  source = open('master.sqlite', openIntakeDatabase);
  store = master(source);
  add(store, 'b', 'c');
  const original = store;
  const legacy = { listEventsAfter(...args) {
    const page = original.listEventsAfter(...args);
    delete page.checkpointPrefixHash;
    for (const event of page.events) delete event.prefixHash;
    return page;
  } };
  const before = await cards(main, prefixMode === 'provided' ? store : legacy).syncOnce();
  assert.equal(before.last_prefix_hash, store.listEventsAfter().events.at(-1).prefixHash);
  if (prefixMode === 'historically empty') main.exec("UPDATE intake_consumer_state SET last_prefix_hash=''");
  source.close();
  copyFileSync(snapshot, live);
  store = master(open('master.sqlite', openIntakeDatabase));
  add(store, 'x', 'c', 'd');
  const page = store.listEventsAfter(3, 2, { checkpointSeq: 3 });
  assert.equal(page.instanceEpoch, before.instance_epoch);
  assert.equal(page.checkpointEventKey, before.last_event_key);
  assert.notEqual(page.checkpointPrefixHash, before.last_prefix_hash);
  const consumer = cards(main, store);
  await consumer.syncOnce();
  assert.deepEqual(consumer.fetched, [3, 0, 2]);
  assert.deepEqual(consumer.applied, ['x', 'd']);
  assert.equal(consumer.state().last_prefix_hash, page.events[0].prefixHash);
});
}

test('unknown metadata advances the cursor and unknown state transitions still fail closed', async t => {
  const { open } = workspace(t);
  const store = master(open('master.sqlite', openIntakeDatabase));
  add(store, 'one', 'metadata', 'three', 'unknown-transition');
  const applied = [];
  const consumer = createIntakeEventConsumer({ db: open('main.sqlite'), now, applyEvent: e => applied.push(e.eventKey),
    fetchEvents({ afterSeq, limit, ...options }) {
      assert.equal(options.includeProfileUpdates, true);
      const page = store.listEventsAfter(afterSeq, limit, options);
      for (const e of page.events) if ([2,4].includes(e.seq)) {
        e.type = 'future_event';
        e.stateChanged = e.seq === 4;
      }
      return page;
    } });
  await assert.rejects(consumer.syncOnce(), /Invalid intake event/);
  assert.deepEqual(applied, ['one','three']);
  assert.equal(consumer.state().last_seq, 3);
  assert.equal(consumer.state().last_prefix_hash, store.listEventsAfter().events[2].prefixHash);
});

test('host sync projects the authoritative ledger with after-commit hooks, health and receipts in one transaction', async t => {
  const { root, open } = workspace(t);
  const source = master(open('intake.sqlite', openIntakeDatabase));
  const workbench = initializeWorkbench(root);
  const directory = createPeople(workbench);
  const db = open('workbench.sqlite');
  const deliveries = [], writes = [];
  const health = createAccountHealthMonitor(db, { now, thresholds: { newAccountDailyLimit: 1 },
    onAlert(row) {
      assert.equal(db.isTransaction, false);
      assert.ok(db.prepare('SELECT 1 FROM intake_consumed_events').get());
      deliveries.push(row.userid);
    } });
  health.registerAccount({ corpId, userid: 'first', registeredAt: start });
  let callbacks;
  // Model the B host's managed commit queue around the real workbench writes.
  const storage = { ...workbench,
    transaction(work) {
      assert.equal(callbacks, undefined);
      callbacks = [];
      try {
        const result = workbench.transaction(work);
        for (const fn of callbacks) fn();
        return result;
      } finally { callbacks = undefined; }
    },
    afterCommit(fn) {
      if (!callbacks) throw new Error('提交后回调需要由工作台管理外层事务');
      callbacks.push(fn);
    },
    insertCustomer(body) {
      const row = workbench.insertCustomer(body);
      this.afterCommit(() => writes.push(row.version));
      return row;
    },
    updateCustomer(id, mutate) {
      const row = workbench.updateCustomer(id, mutate);
      this.afterCommit(() => writes.push(row.version));
      return row;
    },
  };
  let legacyFollowerCount = false;
  const confirmed = new Set();
  const sync = createIntakeHostSync({ storage, resolveOwner: directory.leadOwner, tenantKey: 'tenant', now,
    limit: 1, deals: { latestConfirmed: id => confirmed.has(id) }, accountHealth: health,
    fetchEvents({ afterSeq, limit, ...options }) {
      const page = source.listEventsAfter(afterSeq, limit, options);
      if (legacyFollowerCount) for (const event of page.events) event.otherActiveFollowers = null;
      return page;
    } });
  let serial = 0;
  function record(type, followUserId, extra = {}) {
    return source.recordRelationEvent({ corpId, externalId: 'customer', followUserId, type,
      eventKey: 'event-' + ++serial, occurredAt: start + serial * 1000, ...extra }).event;
  }
  const event = record('added', 'first');
  const card = () => workbench.getCustomer(event.customerId)?.body;
  assert.deepEqual([event.primaryOwnerUserid, event.otherActiveFollowers], ['first', 0]);
  db.exec("CREATE TRIGGER reject_receipt BEFORE INSERT ON intake_consumed_events BEGIN SELECT raise(ABORT,'rollback receipt'); END");
  await assert.rejects(sync.syncOnce(), /rollback receipt/);
  assert.equal(card(), undefined);
  for (const table of ['intake_event_facts', 'intake_consumed_events', 'account_health_alerts', 'unclaimed_wecom_accounts'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
  assert.equal(db.prepare('SELECT last_seq FROM intake_consumer_state').get().last_seq, 0);
  assert.equal(db.prepare('SELECT daily_added FROM account_health').get().daily_added, 0);
  assert.deepEqual([writes, deliveries], [[], []]);
  db.exec('DROP TRIGGER reject_receipt');
  await sync.syncOnce();
  const claimKey = user => db.prepare('SELECT owner_key FROM unclaimed_wecom_accounts WHERE corp_id=? AND user_id=?').get(corpId, user).owner_key;
  assert.deepEqual([card().owner.id, card().stage, card().wecom.memberId], [claimKey('first'), '待首联', 'first']);
  assert.deepEqual(deliveries, ['first']);
  assert.deepEqual(writes, [1]);
  assert.equal(db.prepare('SELECT business_date FROM intake_event_facts').get().business_date, '2026-11-01');
  record('profile_edit', 'first', { customerName: '已补全', followNameSnapshot: '接待一', stateCode: 'campaign' });
  await sync.syncOnce();
  assert.deepEqual([card().name, card().wecom.memberName, card().wecom.state], ['已补全', '接待一', 'campaign']);
  const second = record('added', 'second');
  assert.deepEqual([second.primaryOwnerUserid, second.otherActiveFollowers], ['first', 1]);
  await sync.syncOnce();
  assert.equal(card().owner.id, claimKey('first'));
  const loss = record('deleted_by_customer', 'first');
  assert.deepEqual([loss.primaryOwnerUserid, loss.otherActiveFollowers], ['second', 1]);
  await sync.syncOnce();
  assert.deepEqual([card().owner.id, card().wecom.memberId, card().wecom.removed], [claimKey('first'), 'first', false]);
  assert.equal(card().wecom.transferReview.to,'second');
  assert.ok(db.prepare("SELECT 1 FROM intake_event_facts WHERE event_type='owner_changed'").get());
  record('deleted_by_customer', 'second');
  await sync.syncOnce();
  assert.equal(card().wecom.removed, true);
  assert.equal(card().wecom.removedBy, 'customer');
  assert.equal(record('added', 'second').type, 're_added');
  await sync.syncOnce();
  assert.equal(card().wecom.removed, false);
  assert.equal(card().wecom.removedAt, undefined);
  legacyFollowerCount = true;
  record('deleted_by_staff', 'second');
  await sync.syncOnce();
  assert.equal(card().wecom.removed, false);
  legacyFollowerCount = false;
  record('added', 'second');
  await sync.syncOnce();
  for (const protect of ['deal', 'won']) {
    if (protect === 'deal') confirmed.add(event.customerId);
    else {
      confirmed.clear();
      workbench.updateCustomer(event.customerId, body => ({ ...body, stage: '已成交', crmV2: { terminalType: 'won' } }));
    }
    record('deleted_by_customer', 'second');
    await sync.syncOnce();
    assert.equal(card().wecom.removed, false);
    const protectedName = card().name;
    record('added', 'second', { customerName: '新昵称' });
    await sync.syncOnce();
    assert.equal(card().name, protectedName);
  }
  assert.equal(card().crmV2.terminalType, 'won');
  assert.equal(card().stage, '已成交');
  const counts = () => ['intake_event_facts','intake_consumed_events'].map(table =>
    db.prepare('SELECT count(*) AS n FROM ' + table).get().n);
  assert.deepEqual(counts(), [source.watermark(), source.watermark()]);
  await sync.syncOnce();
  assert.deepEqual(counts(), [source.watermark(), source.watermark()]);
});

test('legacy append-only intake records keep unknown follower facts through repeat migration', t => {
  const { open } = workspace(t);
  let db = open('master.db', openIntakeDatabase);
  add(master(db), 'legacy');
  db.exec('ALTER TABLE intake_events DROP COLUMN primary_owner_userid; ALTER TABLE intake_events DROP COLUMN other_active_followers');
  db.close();
  for (let i = 0; i < 2; i++) {
    db = open('master.db', openIntakeDatabase);
    const [event] = master(db).listEventsAfter(0).events;
    assert.deepEqual([event.primaryOwnerUserid, event.otherActiveFollowers], [null, null]);
    assert.throws(() => db.exec("UPDATE intake_events SET primary_owner_userid='guess'"), /append-only/);
    db.close();
  }
});

test('host fetcher sends the internal token and exact pagination parameters', async () => {
  const fetchEvents = intakeEventsFetcher({ eventsUrl: 'http://localhost:8091/internal/intake/events', internalToken: 'test-token' },
    (url, init) => {
      assert.equal(url.pathname, '/internal/intake/events');
      assert.deepEqual(Object.fromEntries(url.searchParams), { after_seq: '2', checkpoint_seq: '2', limit: '50', include_profile_updates: '1' });
      assert.equal(init.headers['x-intake-token'], 'test-token');
      assert.equal(init.redirect, 'error');
      return Response.json({ events: [] });
    });
  assert.deepEqual(await fetchEvents({ afterSeq: 2, checkpointSeq: 2, limit: 50 }), { events: [] });
});

test('host registers the intake timer only for a configured event feed and exposes one-shot sync', async () => {
  for (const enabled of [false, true]) {
    const folder = mkdtempSync(join(tmpdir(), 'host-intake-'));
    const timers = [];
    let calls = 0;
    const clock = { now, setInterval(fn) { timers.push(fn); return fn; }, clearInterval() {} };
    const core = createWorkbenchCore({ dataDir: folder, clock, config: { company: { tenantKey: 'tenant' },
      syncDaemon: false, prepareHost: false, env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) },
      intakeMaster: enabled ? { fetchEvents() {
        calls++;
        return { instanceEpoch: 'configured', watermark: 0, events: [] };
      } } : { eventsUrl: 'http://localhost:8091/internal/intake/events' } } });
    try {
      await core.start();
      const index = core.health().scheduler.timers.indexOf('intake-consumer');
      assert.equal(index >= 0, enabled);
      assert.equal(typeof core.syncIntakeOnce, enabled ? 'function' : 'undefined');
      const storage = initializeWorkbench(folder);
      const initialized = storage.read(db => db.prepare("SELECT 1 FROM sqlite_master WHERE name='intake_event_facts'").get());
      assert.equal(Boolean(initialized), enabled);
      if (enabled) {
        await core.syncIntakeOnce();
        timers[index]();
        await new Promise(setImmediate);
        assert.equal(calls, 2);
      }
    } finally {
      await core.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  }
});
