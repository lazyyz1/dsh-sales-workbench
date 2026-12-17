import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initializeWorkbench, storeLead } from '../sales-inbox/store/index.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { customerLifecycle } from '../sales-inbox/customer-lifecycle.mjs';
import { manualChatGrade } from '../sales-inbox/chat-grading.mjs';
import { applyWeComLifecycle, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { applyDealState, createCrmV2WriteHook, crmV2MigrationName, syncCrmV2OnWrite } from '../sales-inbox/modules/crm-v2/sync.mjs';
import { createCrmCommand, nextCrmState } from '../sales-inbox/modules/crm-v2/command.mjs';
import { actionBucket, crmCardView } from '../sales-inbox/modules/crm-v2/view.mjs';

const now = Date.parse('2026-12-10T02:00:00Z'); // 业务日 2026-12-10
const today = '2026-12-10';
const owner = { id: 'P-1', name: '王硕' };
const actor = { id: 'P-1', name: '王硕' };
const base = extra => ({ id: 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa', name: '张老师', owner, stage: '已跟进', events: [], ...extra });
const migrated = extra => { const lead = base(extra); return { ...lead, crmV2: legacyToCrmV2({ lead, today }).crmV2 }; };
const sync = (before, after) => syncCrmV2OnWrite(before, after, { now, migrated: true });

function withStorage(run) {
  const dir = mkdtempSync(join(tmpdir(), 'crm-v2-'));
  const storage = initializeWorkbench(dir);
  try { return run(storage); } finally { storage.close?.(); rmSync(dir, { recursive: true, force: true }); }
}
const markMigrated = storage => storage.transaction(() => storage.read(db =>
  db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run(crmV2MigrationName, new Date(now).toISOString())));

// —— 旧入口同步 ——

test('未迁移的老卡不动；新命令已写 crmV2 时不二次推导', () => {
  const lead = base({});
  assert.equal(sync(lead, { ...lead, nextAt: '2026-12-12' }).crmV2, undefined);
  const card = migrated({});
  const written = { ...card, crmV2: { ...card.crmV2, nextStep: '命令写的' }, nextStep: '旧字段' };
  assert.equal(syncCrmV2OnWrite(card, written, { now, migrated: true, crmV2Written: true }), written);
});

test('旧 PC 改计划：同步 nextFollowAt / nextStep，并留审计', () => {
  const card = migrated({});
  const next = sync(card, { ...card, nextAt: '2026-12-12', nextStep: '发报价' });
  assert.equal(next.crmV2.nextFollowAt, '2026-12-12');
  assert.equal(next.crmV2.nextStep, '发报价');
  assert.equal(next.crmV2.audit[0].source, 'legacy');
  assert.deepEqual(next.crmV2.audit[0].changes.nextFollowAt, [null, '2026-12-12']);
  assert.equal(sync(card, { ...card, name: '改名' }).crmV2, card.crmV2, '无关字段不产生变化');
});

test('旧 PC 结束 / 重新激活', () => {
  const card = migrated({ nextAt: '2026-12-12', nextStep: '回访' });
  const closed = sync(card, { ...card, queueOverride: 'closed', nextAt: '', nextStep: '' });
  assert.deepEqual([closed.crmV2.stage, closed.crmV2.terminalReason, closed.crmV2.nextFollowAt], ['lost', 'pc_closed', null]);
  assert.equal(closed.crmV2.terminalAt, new Date(now).toISOString());
  const reopened = sync(closed, { ...closed, queueOverride: 'following' });
  assert.deepEqual([reopened.crmV2.stage, reopened.crmV2.terminalType], ['contacting', null]);
  const auto = sync(closed, (({ queueOverride, ...rest }) => rest)(closed));
  assert.equal(auto.crmV2.terminalType, null);
});

test('待二次激活：没写日期就是今天到期', () => {
  const card = migrated({});
  assert.equal(sync(card, { ...card, queueOverride: 'reactivate' }).crmV2.nextFollowAt, today);
  assert.equal(sync(card, { ...card, queueOverride: 'reactivate', nextAt: '2026-12-15' }).crmV2.nextFollowAt, '2026-12-15');
});

test('企微删好友 / 恢复：走真实 wecom-leads 的变更函数', () => {
  const card = migrated({ id: weComCustomerId('ww1', 'wm1'), nextAt: '2026-12-12',
    wecom: { corpId: 'ww1', externalId: 'wm1', memberId: 'u1', memberName: '王硕', removed: false } });
  const at = new Date(now).toISOString();
  const change = (lead, kind, operationId) => applyWeComLifecycle(lead, { corpId: 'ww1', externalId: 'wm1', kind, operationId }, at, RequestError);
  const removed = sync(card, change(card, 'removed', 'op1'));
  assert.deepEqual([removed.crmV2.stage, removed.crmV2.terminalReason, removed.crmV2.nextFollowAt], ['lost', 'customer_deleted', null]);
  const restored = sync(removed, change(removed, 'restored', 'op2'));
  assert.equal(restored.crmV2.terminalType, null);
});

test('成交客户被删好友：保持已成交', () => {
  const card = migrated({ wecom: { removed: false } });
  const won = applyDealState(card, { amount: 100, date: today, confirmedAt: '2026-12-09T00:00:00Z' }, { now });
  const removed = sync(won, { ...won, wecom: { removed: true }, queueOverride: 'closed' });
  assert.equal(removed.crmV2.terminalType, 'won');
});

test('跟进记录把新进线推进到建联；人工评级事件同步为人工等级', () => {
  const card = migrated({ stage: '待首联' });
  assert.equal(card.crmV2.stage, 'new');
  assert.equal(sync(card, { ...card, stage: '已跟进' }).crmV2.stage, 'contacting');
  const graded = sync(card, { ...card, events: [{ type: 'grade', decision: 'manual', toGrade: 'a', at: '2026-12-10T01:00:00Z' }] });
  assert.deepEqual([graded.crmV2.sabcGrade, graded.crmV2.gradeSource], ['A', 'manual']);
});

test('旧 D 级与联系限制文本', () => {
  const card = migrated({ nextAt: '2026-12-12' });
  const d = sync(card, { ...card, grade: 'D', cReason: '投诉' });
  assert.deepEqual([d.crmV2.sabcGrade, d.crmV2.contactRestricted, d.crmV2.nextFollowAt], ['C', true, null]);
  const stop = sync(card, { ...card, contactRestriction: '客户说不要再联系' });
  assert.equal(stop.crmV2.contactRestricted, true);
  const lifted = sync(stop, { ...stop, contactRestriction: '只用微信' });
  assert.equal(lifted.crmV2.contactRestricted, false);
});

test('休眠客户在旧 PC 改日期 = 改唤醒日；清空日期 = 唤醒', () => {
  const card = migrated({});
  const sleeping = { ...card, crmV2: { ...card.crmV2, stage: 'sleeping', terminalType: 'sleeping', wakeAt: '2027-01-05' },
    queueOverride: 'following', nextAt: '2027-01-05' };
  assert.equal(sync(sleeping, { ...sleeping, nextAt: '2027-01-20' }).crmV2.wakeAt, '2027-01-20');
  const woke = sync(sleeping, { ...sleeping, nextAt: '' });
  assert.deepEqual([woke.crmV2.terminalType, woke.crmV2.wakeAt], [null, null]);
});

test('成交和撤销均清空旧排期、购买事项及 Work Pulse 计划，存量成交重开不恢复排期', () => {
  const plan = { nextAt: today, nextStep: '回访', nextPurchaseId: 'p1', nextOutreachChannel: '电话',
    workPulsePlanId: 'old', workPulseRevision: 'revision', workPulsePlan: { inProgress: true } };
  const card = migrated(plan);
  const won = applyDealState(card, { amount: 3980, product: '营', confirmedAt: '2026-12-09T00:00:00Z' }, { now });
  assert.deepEqual([won.crmV2.stage, won.crmV2.terminalReason, won.crmV2.nextFollowAt], ['won', '已成交 ¥3980（营）', null]);
  assert.equal(applyDealState(won, { amount: 3980, product: '营', confirmedAt: '2026-12-09T00:00:00Z' }, { now }), undefined, '同一笔不重复写');
  const revoked = applyDealState(won, null, { now });
  assert.equal(revoked.crmV2.terminalType, null);
  const legacyClosed = applyDealState({ ...won, queueOverride: 'closed' }, null, { now });
  assert.equal(customerLifecycle(legacyClosed).queueStatus, 'following');
  for (const lead of [won, revoked, applyDealState({ ...won, ...plan }, null, { now })]) {
    assert.deepEqual([lead.nextAt, lead.nextStep, lead.crmV2.nextFollowAt, lead.crmV2.nextStep], ['', '', null, '']);
    for (const field of Object.keys(plan)) assert.ok(!lead[field], field);
  }
  assert.equal(applyDealState(base({}), null, { now }), undefined, '未迁移不处理');
});

test('多笔成交卡片按最新有效订单刷新金额和时间，撤销最后一笔回退，全部撤销重新打开', () => withStorage(storage => {
  let clock = now;
  const deals = createCustomerDeals({ storage, now: () => clock, dateFor: dateInTimezone });
  const command = createCrmCommand({ storage, deals, now: () => clock });
  for (const [first, second] of [[1200, 3000], [100, 900]]) {
    const id = 'deal' + first;
    const { body: lead } = storage.insertCustomer(migrated({ id, nextAt: today, nextStep: '旧计划' }));
    function syncCard(expected, terminalAt) {
      const { body } = command.syncRegisteredDeal({ id, expectedVersion: storage.getCustomer(id).version, authorize() {} });
      const card = crmCardView(body, null, { now: clock });
      assert.equal(card.terminalReason, expected ? '已成交 ¥' + expected : '');
      assert.equal(body.crmV2.terminalAt, terminalAt);
      assert.equal(card.stage, expected ? 'won' : 'contacting');
      assert.deepEqual([card.nextFollowAt, card.nextStep, body.nextAt, body.nextStep], [null, '', '', '']);
    }
    const a = deals.add(actor.name, lead, { amount: first, date: today });
    syncCard(first, a.confirmedAt);
    // 一组跨秒，一组在同一毫秒登记，后者以登记顺序决定最新一笔。
    if (first === 100) clock += 1000;
    const b = deals.add(actor.name, lead, { amount: second, date: today });
    syncCard(second, b.confirmedAt);
    clock += 1000;
    deals.revoke(actor.name, b.id, '新订单退款');
    syncCard(first, a.confirmedAt);
    deals.revoke(actor.name, a.id, '全部退款');
    syncCard(null, null);
  }
}));

test('同步出错不阻断旧写入，只标记待补算', () => {
  const card = migrated({});
  const hook = createCrmV2WriteHook({ storage: { read: () => { throw new Error('boom'); } }, now: () => now, log: () => {} });
  const result = hook(card, { ...card, nextAt: '2026-12-12' });
  assert.equal(result.crmV2.needsResync, true);
});

// —— 存储层钩子 ——

test('存储层：迁移完成后新建客户自动带 crmV2；更新时同步；不注册钩子时原样', () => withStorage(storage => {
  storage.insertCustomer(base({ id: 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb' }));
  assert.equal(storage.getCustomer('WECOM-bbbbbbbbbbbbbbbbbbbbbbbb').body.crmV2, undefined);
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now: () => now, log: () => {} }));
  storage.insertCustomer(base({ id: 'WECOM-cccccccccccccccccccccccc' }));
  assert.equal(storage.getCustomer('WECOM-cccccccccccccccccccccccc').body.crmV2, undefined, '迁移前不初始化');
  markMigrated(storage);
  storage.insertCustomer(base({ id: 'WECOM-dddddddddddddddddddddddd', stage: '待首联' }));
  const created = storage.getCustomer('WECOM-dddddddddddddddddddddddd').body.crmV2;
  assert.equal(created.stage, 'new');
  assert.equal(created.audit[0].source, 'create');
  storage.updateCustomer('WECOM-dddddddddddddddddddddddd', lead => ({ ...lead, nextAt: '2026-12-11', nextStep: '打招呼' }));
  assert.equal(storage.getCustomer('WECOM-dddddddddddddddddddddddd').body.crmV2.nextFollowAt, '2026-12-11');
}));

test('storeLead 二次读取的客户卡仍同步企微删除、恢复、旧 PC 计划和结案', () => withStorage(storage => {
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now: () => now }));
  const card = migrated({ stage: '待首联', wecom: { removed: false } });
  storage.insertCustomer(card);
  const change = patch => storeLead(storage, card.id, lead => Object.assign(lead, patch)).crmV2;
  assert.equal(change({ wecom: { removed: true }, queueOverride: 'closed' }).terminalReason, 'customer_deleted');
  assert.equal(change({ wecom: { removed: false }, queueOverride: 'following' }).stage, 'new');
  assert.equal(change({ nextAt: '2026-12-12' }).nextFollowAt, '2026-12-12');
  assert.equal(change({ queueOverride: 'closed' }).terminalReason, 'pc_closed');
  const saved = storeLead(storage, card.id, ({ crmV2, ...legacy }) => ({ ...legacy, queueOverride: 'following' }));
  assert.equal(saved.crmV2.terminalType, null);
}));

test('storeLead 仅观察到接待变化时保留停联、赢单和输单客户的主责和原计划', () => withStorage(storage => {
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now: () => now }));
  for (const externalId of ['restricted', 'won', 'lost']) {
    const corpId = 'wwTransfer';
    const card = migrated({ id: weComCustomerId(corpId, externalId), wecom: { corpId, externalId, memberId: 'old' },
      ...(externalId === 'restricted' && { grade: 'D' }) });
    if (externalId !== 'restricted') Object.assign(card.crmV2, { stage: externalId, terminalType: externalId });
    storage.insertCustomer(card);
    const saved = storeLead(storage, card.id, lead => applyWeComLifecycle(lead, { corpId, externalId,
      kind: 'owner-changed', memberId: 'new', ownerName: '新销售', operationId: 'transfer' }, new Date(now).toISOString(), RequestError));
    assert.deepEqual(saved.events,card.events);
    assert.deepEqual(saved.owner,card.owner);
    assert.equal(saved.wecom.transferReview.to,'new');
    assert.equal(saved.nextAt, card.nextAt);
    assert.deepEqual([saved.crmV2.contactRestricted, saved.crmV2.terminalType], [externalId === 'restricted', card.crmV2.terminalType]);
    assert.deepEqual([saved.crmV2.nextFollowAt, saved.crmV2.nextStep], [card.crmV2.nextFollowAt,card.crmV2.nextStep]);
    assert.notEqual(actionBucket(saved.crmV2, null, { now }).bucket, 'P1_DUE');
  }
}));

// —— 统一命令 ——

test('命令：改阶段、计划、评级，同时写回旧字段和旧时间线，版本加一', () => withStorage(storage => {
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now: () => now, log: () => {} }));
  storage.insertCustomer(migrated({}));
  const deals = createCustomerDeals({ storage, now: () => now, dateFor: dateInTimezone });
  const command = createCrmCommand({ storage, deals, now: () => now });
  const { version } = storage.getCustomer(base({}).id);
  const result = command.apply({ id: base({}).id, expectedVersion: version, actor,
    patch: { stage: 'proposal', nextFollowAt: '2026-12-11', nextStep: '发方案', sabcGrade: 'A', gradeReason: '主动问价' } });
  assert.equal(result.version, version + 1);
  const lead = storage.getCustomer(base({}).id).body;
  assert.deepEqual([lead.crmV2.stage, lead.crmV2.sabcGrade, lead.crmV2.gradeSource], ['proposal', 'A', 'manual']);
  assert.deepEqual([lead.queueOverride, lead.nextAt, lead.nextStep], ['following', '2026-12-11', '发方案']);
  assert.equal(manualChatGrade(lead).grade, 'A');
  assert.equal(lead.crmV2.audit[0].source, 'command');
  assert.throws(() => command.apply({ id: lead.id, expectedVersion: version, actor, patch: { nextStep: 'x' } }), { status: 409 });
}));

test('命令：结案需原因，旧 PC 读出已结束；重开后旧 PC 读出跟进中', () => withStorage(storage => {
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now: () => now, log: () => {} }));
  storage.insertCustomer(migrated({ nextAt: '2026-12-12' }));
  const deals = createCustomerDeals({ storage, now: () => now, dateFor: dateInTimezone });
  const command = createCrmCommand({ storage, deals, now: () => now });
  const id = base({}).id;
  const v = () => storage.getCustomer(id).version;
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'lost' } }), { status: 400 });
  command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'lost', terminalReason: 'budget' } });
  let lead = storage.getCustomer(id).body;
  assert.equal(customerLifecycle(lead).queueStatus, 'closed');
  assert.equal(lead.events[0].type, 'queue-status');
  assert.equal(lead.crmV2.terminalAt, new Date(now).toISOString());
  command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'contacting', nextFollowAt: '2026-12-15' } });
  lead = storage.getCustomer(id).body;
  assert.equal(customerLifecycle(lead).queueStatus, 'following');
  assert.equal(lead.nextAt, '2026-12-15');
}));

test('命令：休眠必须带未来唤醒日；旧 PC 看到跟进中 + 唤醒日', () => withStorage(storage => {
  storage.insertCustomer(migrated({}));
  const deals = createCustomerDeals({ storage, now: () => now, dateFor: dateInTimezone });
  const command = createCrmCommand({ storage, deals, now: () => now });
  const id = base({}).id;
  const v = () => storage.getCustomer(id).version;
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'sleeping' } }), { status: 400 });
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'sleeping', wakeAt: today } }), { status: 400 });
  command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'sleeping', wakeAt: '2027-01-05' } });
  const lead = storage.getCustomer(id).body;
  assert.deepEqual([lead.queueOverride, lead.nextAt], ['following', '2027-01-05']);
}));

test('命令校验：成交要先登记、限制联系不能排计划、未知字段、权限回调、未迁移', () => withStorage(storage => {
  storage.insertCustomer(migrated({}));
  storage.insertCustomer(base({ id: 'WECOM-eeeeeeeeeeeeeeeeeeeeeeee' }));
  const deals = createCustomerDeals({ storage, now: () => now, dateFor: dateInTimezone });
  const command = createCrmCommand({ storage, deals, now: () => now });
  const id = base({}).id;
  const v = () => storage.getCustomer(id).version;
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'won' } }), { code: 'DEAL_REQUIRED' });
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { owner: 'x' } }), { status: 400 });
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: {},
    authorize: () => { throw Object.assign(new Error('无权'), { status: 403 }); } }), { status: 403 });
  assert.throws(() => command.apply({ id, actor, patch: {} }), { status: 400 });
  assert.throws(() => command.apply({ id: 'WECOM-eeeeeeeeeeeeeeeeeeeeeeee', expectedVersion: 1, actor, patch: {} }), { code: 'CRM_NOT_MIGRATED' });
  storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...lead.crmV2, contactRestricted: true } }));
  assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { nextFollowAt: '2026-12-12' } }), { code: 'CONTACT_RESTRICTED' });
  const dealData = { amount: 100, date: today };
  const card = storage.getCustomer(id).body;
  const other = deals.add(actor.name, { ...card, id: 'other' }, dealData);
  const revoked = deals.add(actor.name, card, dealData);
  deals.revoke(actor.name, revoked.id, '取消');
  const before = storage.getCustomer(id);
  for (const dealId of ['missing', other.id, revoked.id]) {
    assert.throws(() => command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'won', dealId } }),
      { status: 409, code: 'DEAL_REQUIRED' });
    assert.deepEqual(storage.getCustomer(id), before);
  }
  const { id: dealId } = deals.add(actor.name, card, dealData);
  const won = command.apply({ id, expectedVersion: v(), actor, patch: { stage: 'won', dealId } });
  assert.equal(won.crmV2.audit[0].dealId, dealId);
}));

test('nextCrmState：结案后不能排计划，非休眠不能设唤醒日，坏日期', () => {
  const crm = migrated({}).crmV2;
  const lost = nextCrmState(crm, { stage: 'lost', terminalReason: 'refused' }, { today });
  assert.throws(() => nextCrmState(lost, { nextFollowAt: '2026-12-12' }, { today }), { status: 409 });
  assert.throws(() => nextCrmState(crm, { wakeAt: '2027-01-01' }, { today }), { status: 400 });
  assert.throws(() => nextCrmState(crm, { nextFollowAt: '下周' }, { today }), { status: 400 });
  assert.equal(nextCrmState(crm, { nextFollowAt: null }, { today }).nextFollowAt, null);
});
