import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backupWorkbench } from '../deploy/linux/migration/backup.mjs';
import { restoreWorkbench } from '../deploy/linux/migration/restore.mjs';
import { verifyBackup } from '../deploy/linux/migration/verify.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { openIntakeDatabase, prefixHash } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { createIntakeHostSync } from '../sales-inbox/modules/intake-master/host-sync.mjs';

const now = () => Date.parse('2026-12-20T06:00:00Z');
const same = { continuity: 'same-source' };
const corpId = 'wwRestore';
const masterName = 'intake-master.sqlite';

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'v31-be-restore-'));
  const folder = name => join(root, name);
  const handles = [];
  t.after(() => {
    for (const handle of handles.reverse()) handle.close();
    rmSync(root, { recursive: true, force: true });
  });
  function open(dir) {
    const storage = initializeWorkbench(dir);
    const db = openIntakeDatabase(join(dir, masterName));
    handles.push(storage, db);
    const store = createIntakeStore(db, { now });
    const fetched = [], applied = [];
    const host = () => createIntakeHostSync({ storage, tenantKey: 'tenant', limit: 1, now,
      resolveOwner: () => ({ id: 'rep', name: '销售' }),
      accountHealth: { recordEvent(event) { applied.push(event.eventKey); } },
      fetchEvents({ afterSeq, limit, ...options }) {
        fetched.push(afterSeq);
        return store.listEventsSince(afterSeq, limit, options);
      } });
    function add(eventKey) {
      return store.recordRelationEvent({ eventKey, corpId, externalId: eventKey, followUserId: 'rep',
        type: 'added', addWay: 16, occurredAt: now(), enteredAt: now() }).event;
    }
    return { db, store, storage, host, fetched, applied, add };
  }
  const live = folder('live');
  mkdirSync(live);
  const notices = new DatabaseSync(join(live, 'wecom-notifications.sqlite'));
  notices.exec('CREATE TABLE notices(id PRIMARY KEY)');
  notices.close();
  const pair = open(live);
  pair.store.upsertCorp({ corpId, feishuBase: 'fixture', feishuTable: 'fixture' });
  pair.add('one');
  pair.add('two');
  assert.equal((await pair.host().syncOnce()).last_seq, 2);
  pair.db.exec("UPDATE publish_receipts SET status='sent',feishu_record_id='fixture-id'");
  assert.ok(pair.db.prepare('SELECT 1 FROM publish_receipts').get());
  const backup = async name => {
    const dir = folder(name);
    await backupWorkbench(live, dir);
    return dir;
  };
  return { ...pair, backup, open, folder, root };
}

test('同源恢复保留三库和纪元，严格消费只补积压与新增，重启不重投', async t => {
  const f = await setup(t);
  const referenceDir = await f.backup('target');
  const backlog = f.add('three');
  const snapshot = await f.backup('backup'), dest = f.folder('recovered');
  const before = await verifyBackup(snapshot);
  const restored = await restoreWorkbench(snapshot, dest, { ...same, referenceDir });
  assert.deepEqual(restored.databases, before.databases);
  assert.deepEqual(await verifyBackup(snapshot), before);
  assert.deepEqual(await verifyBackup(dest), restored);
  const audit = restored.restoreAudit.at(-1);
  assert.equal(audit.mode, 'same-source');
  assert.equal(audit.epoch, f.store.getInstanceEpoch());
  assert.deepEqual([audit.cursor, audit.watermark, audit.reference.watermark], [2, 3, 2]);
  const r = f.open(dest);
  assert.equal(r.store.getInstanceEpoch(), f.store.getInstanceEpoch());
  const receipts = () => r.db.prepare('SELECT * FROM publish_receipts ORDER BY op_key').all();
  const publications = receipts();
  assert.equal((await r.host().syncOnce()).last_seq, 3);
  assert.ok(r.storage.getCustomer(backlog.customerId));
  assert.deepEqual(receipts(), publications);
  const fresh = r.add('four');
  const pending = receipts();
  const one = r.host(), two = r.host();
  await Promise.all([one.syncOnce(), two.syncOnce()]);
  assert.equal((await r.host().syncOnce()).last_seq, 4);
  assert.equal(r.fetched[0], 2);
  assert.deepEqual(r.applied, ['three','four']);
  assert.equal(r.storage.getCustomer(fresh.customerId).version, 1);
  assert.deepEqual(receipts(), pending);
  for (const table of ['intake_event_facts','intake_consumed_events','customers']) {
    assert.equal(r.storage.read(db => db.prepare('SELECT count(*) n FROM ' + table).get().n), 4);
  }
});

test('默认恢复旋转纪元，同源模式只写新目录，未知模式拒绝', async t => {
  const f = await setup(t), source = await f.backup('backup');
  const dest = f.folder('recovered');
  await restoreWorkbench(source, dest);
  const manifest = await verifyBackup(dest);
  assert.notEqual(f.open(dest).store.getInstanceEpoch(), f.store.getInstanceEpoch());
  await assert.rejects(restoreWorkbench(source, dest, same), /new directory/);
  await assert.rejects(restoreWorkbench(source, f.folder('bad'), { continuity: 'same' }), /options/);
  assert.equal(existsSync(f.folder('bad')), false);
  assert.equal(manifest.restoreAudit, undefined);
});

for (const [name, change, reason] of [
  ['纪元不符', f => f.db.exec("UPDATE master_meta SET value='other' WHERE key='instance_epoch'"), /epoch/],
  ['回执丢失', f => f.storage.read(db => db.exec('DELETE FROM intake_consumed_events WHERE seq=1')), /receipt/],
  ['回执错客', f => f.storage.read(db => db.exec("UPDATE intake_consumed_events SET customer_id='other' WHERE seq=1")), /receipt/],
  ['游标截断', f => f.storage.read(db => db.exec('UPDATE intake_consumer_state SET last_seq=1')), /checkpoint/],
  ['已消费前缀分叉', f => f.db.exec("DROP TRIGGER events_no_update; UPDATE intake_events SET event_key='new' WHERE seq=1"), /prefix/],
  ['同键改接待人', f => f.db.exec("DROP TRIGGER events_no_update; UPDATE intake_events SET follow_userid='changed' WHERE seq=1"), /Core fact/],
  ['尾部断链', f => f.db.exec("DROP TRIGGER events_no_update; UPDATE intake_events SET prefix_hash='wrong' WHERE seq=3"), /prefix/],
  ['未消费事件截断', f => f.db.exec('DROP TRIGGER events_no_delete; DELETE FROM intake_events WHERE seq=3'), /truncated/],
  ['发送中结果未知', f => f.db.exec("UPDATE publish_receipts SET status='sending'"), /in flight/],
]) test('完整性清单有效仍拒收' + name + '，清理临时目录', async t => {
  const f = await setup(t);
  f.add('three');
  f.storage.transaction(() => change(f));
  const source = await f.backup('backup'), dest = f.folder('recovered');
  const before = await verifyBackup(source);
  await assert.rejects(restoreWorkbench(source, dest, same), reason);
  assert.equal(existsSync(dest), false);
  assert.deepEqual(readdirSync(f.root).sort(), ['backup','live']);
  assert.deepEqual(await verifyBackup(source), before);
});

test('独立目标快照拒绝内部自洽的旧备份、同纪元分叉或丢失的发布回执', async t => {
  const f = await setup(t);
  const older = await f.backup('older');
  const third = f.add('three');
  const referenceDir = await f.backup('reference');
  const dest = f.folder('recovered');
  const restore = dir => restoreWorkbench(dir, dest, { ...same, referenceDir });
  await assert.rejects(restore(older), /truncated/);
  f.db.exec('DROP TRIGGER events_no_update');
  const prev = f.db.prepare('SELECT prefix_hash FROM intake_events WHERE seq=2').get().prefix_hash;
  const edit = f.db.prepare('UPDATE intake_events SET event_key=?,prefix_hash=? WHERE seq=3');
  edit.run('branch', prefixHash(prev, 3, 'branch'));
  await assert.rejects(restore(await f.backup('branch')), /diverged/);
  edit.run(third.eventKey, third.prefixHash);
  f.db.exec("DELETE FROM publish_receipts WHERE status='sent'");
  await assert.rejects(restore(await f.backup('lost')), /publication receipt/);
  assert.equal(existsSync(dest), false);
  await verifyBackup(referenceDir);
});
