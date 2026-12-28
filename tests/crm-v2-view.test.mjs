import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { actionBucket, bucketCounts, bucketOrder, crmCardView } from '../sales-inbox/modules/crm-v2/view.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { migrateJsonToSqlite } from '../sales-inbox/store/migrate.mjs';
import { connect, crmFollowDueSql, databaseName, insertCustomer } from '../sales-inbox/store/schema.mjs';

const now = '2026-12-07T16:00:00Z', today = '2026-12-08';
const active = { stage: 'contacting' };
const reply = { count: 2, firstOutgoingAt: '2026-12-07T09:00:00Z',
  lastOutgoingAt: '2026-12-07T09:00:00Z', lastIncomingAt: '2026-12-07T18:00:00+08:00' };
const group = (crm, facts) => actionBucket(crm, facts, { now });

test('成交、流失和休眠优先于客户来信和跟进计划', () => {
  for (const terminalType of ['won', 'lost']) {
    assert.deepEqual(group({ terminalType, nextFollowAt: today }, reply),
      { bucket: 'P3_CLOSED', reason: 'terminal_closed', dueDate: null, touchedToday: false, evidenceCoverage: 'chat' });
  }
  for (const [wakeAt, bucket, reason] of [
    ['2026-12-09', 'P3_CLOSED', 'sleeping_waiting'], ['2026-12-07', 'P1_OVERDUE', 'sleeping_overdue'],
    [today, 'P1_DUE', 'sleeping_due'], [null, 'P1_DUE', 'sleeping_due'],
  ]) {
    assert.deepEqual(group({ terminalType: 'sleeping', wakeAt, nextFollowAt: '2026-12-01' }, reply),
      { bucket, reason, dueDate: wakeAt, touchedToday: false, evidenceCoverage: 'chat' });
  }
});

test('F13 勿扰优先于休眠唤醒日期，成交和流失仍归已结束', () => {
  for (const wakeAt of ['2026-12-07', today, '2026-12-09', null]) {
    const bucket = group({ terminalType: 'sleeping', contactRestricted: true, wakeAt }, reply);
    assert.deepEqual([bucket.bucket, bucket.reason, bucket.dueDate], ['P2_WAITING', 'contact_restricted', null]);
  }
  for (const terminalType of ['won', 'lost']) {
    assert.equal(group({ terminalType, contactRestricted: true }).bucket, 'P3_CLOSED');
  }
});

test('未首联优先于计划；勿扰客户和只有来信的已首联客户等待', () => {
  assert.deepEqual(group({ stage: 'new' }), {
    bucket: 'P0_URGENT', reason: 'never_contacted', dueDate: null, touchedToday: false, evidenceCoverage: 'none',
  });
  assert.deepEqual(group({ ...active, contactRestricted: true, nextFollowAt: '2026-12-01' }, reply), {
    bucket: 'P2_WAITING', reason: 'contact_restricted', dueDate: null, touchedToday: false, evidenceCoverage: 'chat', contactRestricted: true,
  });
  assert.equal(group(active, { ...reply, firstOutgoingAt: '', lastOutgoingAt: '' }).reason, 'waiting');
  for (const lastOutgoingAt of ['2026-12-07T10:00:01Z', '2026-12-07T10:00:00Z']) {
    assert.equal(group({ stage: 'new' }, { ...reply, lastOutgoingAt }).bucket, 'P2_WAITING');
  }
  assert.deepEqual(group(active, { ...reply, count: 0 }),
    { bucket: 'P2_WAITING', reason: 'waiting', dueDate: null, touchedToday: false, evidenceCoverage: 'none' });
  assert.equal(group(null, reply), null);
});

test('按上海午夜和注入的 now 判定逾期、当日和等待，两个日期字段都兼容 ISO', () => {
  const before = { now: Date.parse(now) - 1 };
  const crm = { ...active, nextFollowAt: '2026-12-07T15:59:59.999Z' };
  assert.deepEqual(actionBucket(crm, null, before),
    { bucket: 'P1_DUE', reason: 'follow_due', dueDate: '2026-12-07', touchedToday: false, evidenceCoverage: 'none' });
  assert.deepEqual(group(crm),
    { bucket: 'P1_OVERDUE', reason: 'follow_overdue', dueDate: '2026-12-07', touchedToday: false, evidenceCoverage: 'none' });
  assert.equal(group({ ...active, nextFollowAt: now }).bucket, 'P1_DUE');
  assert.deepEqual(actionBucket({ ...active, nextFollowAt: today }, null, before),
    { bucket: 'P2_WAITING', reason: 'waiting', dueDate: today, touchedToday: false, evidenceCoverage: 'none' });
  assert.equal(group({ terminalType: 'sleeping', wakeAt: now }).dueDate, today);
});

test('手机卡只投影约定字段，评级与待办使用同一时刻，计数补齐五组', () => {
  const suggestion = { type: 'lost' }, tags = [{ kind: 'channel', value: '官网' }];
  const lead = { id: 'C1', name: '客户甲', owner: { id: 'P1' }, crmV2: { ...active, tags, audit: [{}],
    nextFollowAt: now, nextStep: '回电', sabcGrade: 'S', gradeSource: 'ai', gradeLastCustomerAt: '2026-11-28T16:00:00Z',
    aiPendingSuggestion: suggestion } };
  const card = crmCardView(lead, null, { now });
  assert.deepEqual(card, { manualEntry: false, id: 'C1', name: '客户甲', ownerId: 'P1', stage: 'contacting', terminalType: null,
    stageSource: 'auto', stageBasis: '已有沟通材料入档，自动进入跟进中', stageAutoUpdatedAt: null,
    terminalReason: '', wakeAt: null, nextFollowAt: today, nextStep: '回电', grade: { grade: 'S', decayed: '',
      reviewDue: false, autoDowngraded: false, returning: false, scale: 'unknown', nonTarget: false },
    tags, contactRestricted: false, aiPendingSuggestion: suggestion, actionBucket: group(lead.crmV2), systemTags: ['官网'] });
  assert.equal(crmCardView({ id: 'old' }, reply, { now }), null);
  const empty = { P0_URGENT: 0, P1_OVERDUE: 0, P1_DUE: 0, P2_WAITING: 0, P3_CLOSED: 0 };
  assert.deepEqual(bucketOrder, Object.keys(empty));
  assert.deepEqual(bucketCounts([]), empty);
  assert.deepEqual(bucketCounts([card, null, card.actionBucket]), { ...empty, P1_DUE: 2 });
});

const leadFor = (id, ownerId, crmV2) => ({ id, owner: { id: ownerId }, crmV2 });
for (const existing of [false, true]) {
  test((existing ? '已有库' : '新库') + '建跟进索引，重复初始化幂等且查询命中表达式范围', t => {
    const dir = mkdtempSync(join(tmpdir(), 'crm-v2-view-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const due = leadFor('follow', 'A', { nextFollowAt: today });
    if (existing) {
      migrateJsonToSqlite(dir, { apply: true });
      const db = connect(join(dir, databaseName));
      try { insertCustomer(db, due); } finally { db.close(); }
    }
    const storage = initializeWorkbench(dir);
    assert.equal(storage.readOnly, false);
    if (!existing) storage.insertCustomer(due);
    const reinitialized = initializeWorkbench(dir, { requirePeople: true });
    assert.equal(reinitialized.readOnly, false);
    reinitialized.read(db => {
      assert.equal(db.prepare("SELECT count(*) AS n FROM workbench_migrations WHERE name = 'crm-v2-follow-index-v1'").get().n, 1);
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + crmFollowDueSql).all('["A","B"]', '2026-12-10');
      assert.ok(plan.some(row => /SEARCH customers USING INDEX customers_crm_follow .*<expr></.test(row.detail)),
        plan.map(row => row.detail).join('\n'));
    });
    const wake = leadFor('wake', 'B', { nextFollowAt: null, wakeAt: '2026-12-01' });
    const offset = leadFor('offset', 'B', { nextFollowAt: '2026-12-09T02:00:00+14:00' });
    for (const lead of [wake, offset, leadFor('future', 'A', { nextFollowAt: '2026-12-08T16:00:00Z' }),
      leadFor('other', 'C', { nextFollowAt: today }), leadFor('legacy', 'A'), leadFor('no-plan', 'A', {}),
      leadFor('both', 'A', { nextFollowAt: '2026-12-09', wakeAt: today })]) storage.insertCustomer(lead);
    const query = ownerIds => reinitialized.crmFollowDue({ ownerIds, through: today });
    assert.deepEqual(query([]), []);
    assert.deepEqual(query(['A']), [{ id: due.id, version: 1, body: due }]);
    assert.deepEqual(query(['B', 'A', 'A']).sort((a, b) => a.id.localeCompare(b.id)),
      [due, offset, wake].map(body => ({ id: body.id, version: 1, body })));
  });
}
