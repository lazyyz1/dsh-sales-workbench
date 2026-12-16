import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pauseIntake, resumeIntake, verifyPause } from '../sales-inbox/modules/intake-master/rollback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { openIntakeDatabase, prefixHash } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { createIntakeHostSync } from '../sales-inbox/modules/intake-master/host-sync.mjs';
import { dailyInputs, dailyPreview, dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { dailyAccountDirectory, dailyAccountPreview } from '../sales-inbox/daily-accounts.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { auditSalesIntake } from '../scripts/audit-sales-intake.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { handoffCustomer } from '../sales-inbox/core/customer-handoff.mjs';

const tenant = 'tenant', date = '2026-12-10';
const at = '2026-12-10T01:00:00.000Z';

function replay(t) {
  const f = fixture(t);
  const { storage, corp, seller, now } = f;
  const db = openIntakeDatabase(':memory:');
  t.after(() => db.close());
  const store = createIntakeStore(db, { now });
  store.upsertCorp({ corpId: corp });
  const feed = ({ afterSeq, limit, ...options }) => store.listEventsSince(afterSeq, limit, options);
  function add(externalId, addWay, member = seller.name, time = at) {
    return store.recordRelationEvent({ eventKey: externalId + '-' + member + '-' + time, type: 'added',
      corpId: corp, externalId, followUserId: member, occurredAt: time, enteredAt: time, addWay }).event;
  }
  function card(externalId, member = seller.name, time = at, owner = seller) {
    const id = weComCustomerId(corp, externalId);
    f.customer(id, owner, { name: '人工名称', enteredAt: time,
      wecom: { corpId: corp, externalId, memberId: member, addedAt: time } });
    return id;
  }
  function legacy(externalId, addWay, member = seller.name, time = at) {
    const id = weComCustomerId(corp, externalId);
    const seq = store.watermark() + 1, key = 'old-' + seq;
    const previous = store.listEventsSince(seq - 1, 1, { checkpointSeq: seq - 1 }).checkpointPrefixHash;
    db.prepare(`INSERT INTO intake_events(seq,prefix_hash,event_key,corp_id,customer_id,external_userid,
      follow_userid,relation_epoch,entered_at,type,occurred_at,created_at,customer_name)
      VALUES (?,?,?,?,?,?,?,1,?,'added',?,?,'历史名称')`)
      .run(seq, prefixHash(previous, seq, key), key, corp, id, externalId, member, time, time, time);
    db.prepare(`INSERT INTO intake_ledger(corp_id,external_userid,follow_userid,customer_id,
      add_way,entered_at,friend_status,updated_at) VALUES (?,?,?,?,?,?,'active',?)`)
      .run(corp, externalId, member, id, addWay, time, time);
  }
  const host = (fetchEvents = feed, options = {}) => createIntakeHostSync({ storage, fetchEvents, limit: 2,
    tenantKey: tenant, now, resolveOwner: () => seller, ...options });
  function report(day = date, includeReplay = false, visible) {
    const window = dailyWindow(day), rosterStart = window.start;
    return dailyAccountPreview({ date: day, window, rosterStart, visible, leads: storage.listCustomers().map(r => r.body),
      directory: storage.read(tx => dailyAccountDirectory(tx, tenant, corp)),
      ...storage.read(tx => dailyInputs(tx, tenant, window.start, window.end, rosterStart, {includeReplay})) });
  }
  return { ...f, db, store, feed, add, card, legacy, host, report };
}

test('M1 老事件缺少添加方式时，精确匹配台账的外部添加在回放后仍计入日报', async t => {
  const { card, legacy, host, report } = replay(t);
  card('first');
  legacy('first', 16);
  assert.equal(report().totals.wechatAdded, 1);
  await host().syncOnce();
  assert.equal(report().totals.wechatAdded, 1);
  assert.equal(report(date, true).acquisitions.first, 1);
});

test('历史回放不改人工姓名、已结日报或旧版读取的事实，试算按号区分转移和跨日另加', async t => {
  const { card, legacy, host, report, storage, manager, seller } = replay(t);
  const old = '2026-12-01T01:00:00.000Z';
  const first = card('first');
  card('another', seller.name, old);
  card('shared', seller.name, old);
  legacy('first', 16);
  legacy('another', 16, manager.name);
  legacy('shared', 202, manager.name);
  const original = report();
  const sync = host();
  await sync.syncOnce();
  await sync.syncOnce();
  assert.equal(storage.getCustomer(first).body.name, '人工名称');
  assert.deepEqual(report(), original);
  const preview = report(date, true);
  assert.equal(preview.totals.wechatAdded, 2);
  assert.equal(preview.acquisitions.first, 1);
  assert.equal(preview.rows.find(row => row.id.endsWith(manager.name)).wechatAdded, 1);
  const win = dailyWindow(date);
  const oldReader = storage.read(tx => tx.prepare(`SELECT COUNT(*) AS n FROM intake_event_facts
    WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added')
      AND unixepoch(occurred_at,'subsec')*1000>=? AND unixepoch(occurred_at,'subsec')*1000<?`).get(tenant, win.start, win.end));
  assert.equal(oldReader.n, 0);
});

test('按号日报和公司看板均单列队列错配，排除跨租户和个人范围', async t => {
  const { directory, corp, write, customer, now, boss, seller, core, report } = replay(t);
  const slot = directory.leadOwner(corp, 'queue', '待认领');
  write(db => db.prepare('UPDATE unclaimed_wecom_accounts SET tenant_key=? WHERE user_id=?').run(tenant, 'queue'));
  function seed(externalId, memberId, owner, tenantKey) {
    customer(weComCustomerId(corp, externalId), owner, { tenantKey, enteredAt: at,
      wecom: { corpId: corp, memberId, externalId } });
  }
  seed('queued', 'queue', slot);
  seed('holder', seller.name, seller);
  for (let i = 0; i < 4; i++) seed('conflict' + i, i === 3 ? seller.name : 'queue', { id: 'unclaimed-wrong' });
  seed('elsewhere', 'queue', { id: 'unclaimed-wrong' }, 'other');
  const read = personIds => core.bossBoardHost.readSalesBoard({ range: 'today', asOf: new Date(now()).toISOString(),
    timezone: 'Asia/Shanghai', personIds }, actorContext(boss.id, 'boss', null, { tenantId: tenant }));
  const summary = a => [a.held, a.unclaimedHeld, a.conflictHeld, a.takeoverHeld];
  const board = await read();
  assert.deepEqual([summary(report().acquisitions), summary(board.acquisitions)], [[1,1,4,0],[1,1,4,0]]);
  assert.deepEqual(summary((await read([seller.id])).acquisitions), [1,0,0,0]);
  assert.equal(report(date, false, (_, account) => account?.employeeId === seller.id).acquisitions.conflictHeld, 0);
});

test('混合版本试算中断后可续读，独立进度不占正式回执，不触发客户或通知写入', async t => {
  const { host, feed, card, add, legacy, report, manager, seller, storage } = replay(t);
  const old = '2026-12-01T01:00:00Z';
  card('a');
  legacy('a', 16);
  card('b', seller.name, old);
  add('b', 16, manager.name);
  card('c', seller.name, old);
  add('c', 201, manager.name);
  const baseline = report();
  const fail = () => assert.fail('试算不得调用正式账号或通知');
  const options = { replayOnly: true, resolveOwner: fail, accountHealth: { recordEvent: fail, retryPendingAlerts: fail } };
  await assert.rejects(host(q => {
    if (q.afterSeq === 2) throw new Error('模拟断点');
    return feed(q);
  }, options).syncOnce(), /模拟断点/);
  const seen = [];
  const resume = host(q => { seen.push(q.afterSeq); return feed(q); }, options);
  await resume.syncOnce();
  await resume.syncOnce();
  assert.deepEqual(seen, [2,3]);
  assert.deepEqual(report(), baseline);
  assert.equal(report(date, true).totals.wechatAdded, 2);
  const win = dailyWindow(date);
  const friends = storage.read(tx => dailyInputs(tx, tenant, win.start, win.end, undefined, { includeReplay: true }).friends);
  assert.equal(friends.length, 2);
  const live = [];
  await host(q => { live.push(q.afterSeq); return feed(q); }).syncOnce();
  assert.equal(live[0], 0);
  assert.equal(report().totals.wechatAdded, 2);
  assert.equal(report(date, true).totals.wechatAdded, 2);
});

test('不同关系批次、错误客户、暂定时间及时间错位不可借台账补齐，原始事件保留缺失值', async t => {
  const { legacy, db, feed, host, card, report } = replay(t);
  for (const key of ['ok','epoch','time','identity','provisional','unknown']) {
    card(key);
    legacy(key, key === 'unknown' ? 9876 : 16);
  }
  db.exec(`UPDATE intake_ledger SET relation_epoch=2 WHERE external_userid='epoch';
    UPDATE intake_ledger SET entered_at='2026-12-10T01:00:00.001Z' WHERE external_userid='time';
    UPDATE intake_ledger SET customer_id='other' WHERE external_userid='identity';
    UPDATE intake_ledger SET time_provisional=1 WHERE external_userid='provisional'`);
  const page = feed({ afterSeq: 0, limit: 6 });
  assert.ok(page.events.every(e => e.addWay === null));
  assert.deepEqual(page.events.map(e => e.ledgerAddWay ?? null), [16,null,null,null,null,9876]);
  await host().syncOnce();
  const a = report(date, true).acquisitions;
  assert.deepEqual([a.actual,a.daily,a.pending], [1,1,5]);
  assert.equal(report().totals.wechatAdded, 6);
});

test('跨 22 点另加两个号，实际两次，日报只归第一号，公司首获不重算，已结日不变', async t => {
  const { card, legacy, host, report, add, storage, corp, seller, manager, boss, accounts } = replay(t);
  card('return');
  legacy('return', 16);
  const before = report();
  const cutoff = '2026-12-10T14:00:00.000Z';
  add('return', 16, manager.name, cutoff);
  add('return', 1, boss.name, '2026-12-10T14:01:00.000Z');
  await host().syncOnce();
  assert.deepEqual(report(), before);
  const next = report('2026-12-11');
  assert.equal(next.rows.find(r => r.id.endsWith(manager.name)).wechatAdded, 1);
  assert.equal(next.rows.find(r => r.id.endsWith(seller.name))?.wechatAdded ?? 0, 0);
  const board = collectSalesBoardV2Signals({ storage, tenantKey: tenant, at: Date.parse(cutoff), dates: ['2026-12-11'],
    accounts, scoped: () => true, configuredCorps: [corp] });
  for (const result of [next.acquisitions, board.acquisitions])
    assert.deepEqual([result.actual, result.daily, result.first], [2,1,0]);
});

test('只读回退核查区分隔离试算和旧程序会误计的正式事实', async t => {
  const { db, corp, card, add, legacy, manager, host, storage } = replay(t);
  const source = { revision: '18fe7dc', capturedAt: at };
  const audit = () => storage.read(core => auditSalesIntake(core, db, {
    tenant, corpId: corp, from: date, through: date, workbench: source, intake: source,
  }, 'synthetic-data-only').rollback);
  card('a');
  legacy('a', 16);
  add('b', 202, manager.name);
  await host(undefined, { replayOnly: true }).syncOnce();
  assert.deepEqual(audit(), { isolatedAdditions: 2, liveVersionedAdditions: 0, legacyMiscounts: 0, requiresIsolation: false });
  await host().syncOnce();
  assert.deepEqual(audit(), { isolatedAdditions: 2, liveVersionedAdditions: 1, legacyMiscounts: 1, requiresIsolation: true });
});

test('A 首次获客，B 当天接手。内部移交和双方都是好友都保留 A 的新增，B 接续有效沟通', async t => {
  const { corp, customer, add, storage, seller, manager, admin, now, advance, host, report, accounts, http } = replay(t);
  const first = new Date(now()).toISOString();
  const ids = ['internal', 'both'].map(externalId => weComCustomerId(corp, externalId));
  for (const [i, externalId] of ['internal', 'both'].entries()) {
    customer(ids[i], seller, { enteredAt: first, wecom: { corpId:corp, externalId, memberId:seller.name,
      addedMemberId:seller.name, addWay:16, state:'original' } });
  }
  advance(60000);
  add('internal', 202, manager.name, new Date(now()).toISOString());
  add('both', 16, manager.name, new Date(now()).toISOString());
  await host(undefined, { resolveOwner: () => manager }).syncOnce();
  assert.equal(storage.listCustomers().length, 2);
  for (const id of ids) assert.equal(storage.getCustomer(id).owner_id, seller.id);
  const before = report();
  assert.deepEqual([before.acquisitions.actual, before.acquisitions.daily, before.acquisitions.first], [3,2,2]);
  advance(60000);
  for (const id of ids) {
    handoffCustomer({ storage, lead:storage.getCustomer(id).body, person:manager, actor:admin, now });
    // Model the verified change of servicing account separately from the CRM handoff.
    storage.updateCustomer(id, lead => ({ ...lead, wecom: { ...lead.wecom, memberId:manager.name } }));
    const body = { text:'确认到访时间', action:'connected', version:storage.getCustomer(id).version };
    const denied = await http('customers/' + id + '/quick-note', { who:seller, body, status:403 });
    assert.equal(denied.code, 'READ_ONLY');
    await http('customers/' + id + '/quick-note', { who:manager, body });
  }
  const window = dailyWindow(date);
  const person = dailyPreview({ date, window, people:[seller,manager], leads:storage.listCustomers().map(r => r.body),
    ...storage.read(db => dailyInputs(db,tenant,window.start,window.end)) });
  const board = collectSalesBoardV2Signals({ storage, tenantKey:tenant, at:now()+2000, dates:[date],
    accounts, scoped:()=>true, configuredCorps:[corp] });
  assert.deepEqual(person.rows.map(r => [r.wechatAdded,r.communicationConfirmed]), [[2,0],[0,2]]);
  for (const [who, added, touched, held] of [[seller,2,0,0],[manager,0,2,2]]) {
    const a = report().rows.find(r => r.id.endsWith(who.name));
    const b = board.bySales.find(r => r.personId === who.id);
    assert.deepEqual([a.wechatAdded,a.communicationConfirmed,b.newCustomers,b.effectiveComm,b.customers],
      [added,touched,added,touched,held]);
  }
});

test('未升级 M1 没有版本字段时不推进正式进度，升级后仍可补证并安全续读', async t => {
  const { card, legacy, host, feed, report } = replay(t);
  card('first');
  legacy('first', 16);
  let upgraded = false;
  const positions = [];
  const sync = host(q => {
    positions.push(q.afterSeq);
    const page = feed(q);
    if (!upgraded) for (const event of page.events) {
      delete event.eventVersion;
      delete event.ledgerAddWay;
    }
    return page;
  });
  await assert.rejects(sync.syncOnce(), /unversioned/i);
  upgraded = true;
  await sync.syncOnce();
  assert.deepEqual(positions, [0,0]);
  assert.equal(report(date, true).acquisitions.first, 1);
});

test('冻结 M1 增量可跨重启，回退期间禁止旧写入、在途请求和错误恢复，积压只补一次', async t => {
  let workbench;
  t.after(() => workbench?.close());
  const { folder, db, add, host, report, feed } = replay(t);
  workbench = new DatabaseSync(join(folder, 'workbench.sqlite'));
  add('outside', 16);
  add('handoff', 202);
  const sync = host();
  assert.equal((await sync.syncOnce()).last_seq, 2);
  const before = report();
  assert.equal(before.totals.wechatAdded, 1);
  add('backlog', 16);
  let checkpoint;
  const inflight = host(args => {
    const page = feed(args);
    checkpoint = pauseIntake(workbench, db);
    return page;
  });
  await assert.rejects(inflight.syncOnce(), /paused/);
  assert.equal(checkpoint.cursor, 2);
  assert.deepEqual(pauseIntake(workbench, db), checkpoint);
  assert.throws(() => host(), /paused/);
  assert.throws(() => workbench.exec('DELETE FROM intake_event_facts'), /paused/);
  assert.throws(() => resumeIntake(workbench, db, 'wrong'), /token/);
  const other = openIntakeDatabase(':memory:');
  try { assert.throws(() => resumeIntake(workbench, other, checkpoint.token), /epoch/); }
  finally { other.close(); }
  assert.deepEqual(verifyPause(workbench), checkpoint);
  assert.deepEqual(report(), before);
  resumeIntake(workbench, db, checkpoint.token);
  assert.throws(() => verifyPause(workbench), /checkpoint/);
  assert.equal((await host().syncOnce()).last_seq, 3);
  assert.equal((await host().syncOnce()).last_seq, 3);
  assert.equal(report().totals.wechatAdded, 2);
  const second = pauseIntake(workbench, db);
  assert.notEqual(second.token, checkpoint.token);
  assert.throws(() => resumeIntake(workbench, db, checkpoint.token), /token/);
  resumeIntake(workbench, db, second.token);
});
