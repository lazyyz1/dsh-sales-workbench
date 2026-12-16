import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';

test('V4 限加按账号与版本核对，日期到期待确认，延期替换旧提醒且老客户始终可编辑', async t => {
  const f = fixture(t);
  f.customer('existing');
  const edit = (restriction, who = f.seller, status = 200) =>
    f.http('wecom-accounts/' + f.corp + '/seller', { who, status, body: { restriction } });
  const get = async () => (await f.http('wecom-accounts')).accounts[0].restriction;
  const limit = { action: 'limit', until: '2026-12-11', version: 0 };
  await edit(limit, f.manager, 403);
  await edit(limit, f.boss, 403);
  await edit({ ...limit, until: '2026-02-30' }, f.seller, 400);
  await edit(limit);
  const first = await get();
  assert.equal(first.reminder, 'tomorrow');
  assert.equal((await get()).reminderId, first.reminderId);
  f.advance(1000);
  f.customer('unexpected', f.seller, { wecom:{corpId:f.corp,memberId:'seller',relations:[
    {memberId:'seller',enteredAt:new Date(f.now()).toISOString(),addWay:16}] } });
  assert.equal((await get()).observedWhileLimited, true);
  f.advance(-1000);
  f.advance(14 * 3600000);
  assert.equal((await get()).status, 'due');
  assert.equal((await f.http('customers/existing')).canEdit, true);
  await edit({ ...limit, version: 1, until: '2026-12-12T10:30' }, f.admin);
  assert.notEqual((await get()).reminderId, first.reminderId);
  await edit({ action: 'restore', version: 1 }, f.seller, 409);
  f.advance((34 * 60 + 29) * 60000);
  assert.equal((await get()).status, 'limited');
  f.advance(60000);
  assert.equal((await get()).reminder, 'due');
  await edit({ action: 'restore', version: 2 });
  assert.equal((await get()).status, 'normal');
  assert.equal((await get()).reminder, null);
  await edit({ action: 'limit', version: 3, until: '' });
  assert.equal((await get()).status, 'undated');
});

test('工作号按企业与接待成员计数，跨团队可读，销售只见当前绑定', async t => {
  const f = fixture(t), { seller, corp, directory } = f;
  directory.bind(seller.id, { corpId: 'wwSecond', userId: 'seller', name: '副号' });
  directory.bind(seller.id, { corpId: corp, userId: 'released', name: '旧号' });
  directory.unbindWecom(seller.id, 'released', corp);
  const queue = directory.leadOwner(corp, 'queue', '待认领');
  directory.forWeCom(corp, 'ignored', '忽略');
  directory.ignoreUnclaimed(corp, 'ignored', f.admin.id);
  f.employee('foreign', 'sales_rep', 'elsewhere', 'wwForeign');
  directory.forWeCom('wwForeign', 'queued-elsewhere', '外租户');
  f.customer('mine');
  f.customer('reassigned', f.manager, { wecom: { corpId: corp, memberId: 'seller' } });
  f.customer('other-tenant', seller, { tenantKey: 'other' });
  f.customer('unclaimed-customer', queue, { tenantKey: null, wecom: { corpId: corp, memberId: 'queue' } });
  const { accounts } = await f.http('wecom-accounts');
  assert.deepEqual(accounts.map(a => [a.corpId,a.userId,a.customerCount]), [['wwSecond','seller',0],[corp,'seller',2]]);
  for (const who of [f.admin, f.manager, f.boss]) {
    const rows = (await f.http('wecom-accounts', { who })).accounts;
    assert.deepEqual(rows.find(a => a.userId === 'queue'), { corpId: corp, userId: 'queue', name: '待认领', displayName: '待认领',
      ownerId: null, ownerName: '', isPrimary: false, bindingStatus: 'pending-verify', status: 'unclaimed',
      deputy: null, customerCount: 1, healthStatus: null });
    assert.equal(rows.find(a => a.userId === 'released').status, 'unbound');
    assert.ok(!rows.some(a => a.userId === 'ignored' || a.corpId === 'wwForeign'));
  }
  directory.bind(f.manager.id, { corpId: corp, userId: 'released' });
  const rebound = (await f.http('wecom-accounts', { who: f.admin })).accounts.filter(a => a.userId === 'released');
  assert.deepEqual(rebound.map(a => [a.status,a.ownerId]), [['active', f.manager.id]]);
});

test('工作号资料校验、审计、局部更新、清除与到期', async t => {
  const f = fixture(t), path = 'wecom-accounts/' + f.corp + '/seller';
  const edit = async (body, status = 200, who = f.admin) => f.http(path, { who, body, status });
  const end = new Date(f.now() + 60 * 86400000).toISOString();
  for (const who of [f.seller, f.manager, f.boss]) await edit({ displayName: 'X' }, 403, who);
  const former = f.employee('former', 'sales_rep');
  f.write(db => db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(former.id));
  for (const body of [{ownerId: null}, {displayName: '长'.repeat(21)}, {deputy: {personId: 'missing', until: end}},
    {deputy: {personId: former.id, until: end}}, ...[f.now(), f.now() + 60 * 86400000 + 1].map(ms =>
      ({deputy: {personId: f.seller.id, until: new Date(ms).toISOString()}}))]) {
    assert.equal((await edit(body, 400)).code, 'INVALID_ARGUMENT');
  }
  const deputy = { personId: f.manager.id, until: end };
  assert.equal((await edit({ displayName: '  Ａ组 ', deputy }, 400)).code, 'INVALID_ARGUMENT');
  f.legacyDeputy(f.corp, 'seller', f.manager.id, end);
  const { account } = await edit({ displayName: '  Ａ组 ' });
  assert.equal(account.displayName, 'A组');
  assert.equal(account.deputy, null);
  f.customer('seller-customer');
  assert.equal((await f.http('customers/seller-customer', { who: f.manager })).readOnly, true);
  await edit({ deputy: { personId: f.seller.id, until: '2027-01-32T10:00:00Z' } }, 400);
  const events = f.storage.read(db => db.prepare("SELECT * FROM people_events WHERE type='wecom-account-profile'").all());
  assert.equal(events.length, 1);
  assert.equal(events[0].actor_id, f.admin.id);
  assert.equal(JSON.parse(events[0].detail).userId, 'seller');
  assert.equal((await edit({ displayName: '  ' })).account.displayName, 'seller');
  assert.deepEqual((await edit({ displayName: null })).account.deputy, account.deputy);
  const renamed = await edit({ displayName: '新别名', deputy: null });
  assert.deepEqual([renamed.account.displayName, renamed.account.deputy], ['新别名', null]);
  assert.equal((await edit({ deputy: null })).account.displayName, '新别名');
  assert.equal(f.storage.read(db => db.prepare("SELECT count(*) AS n FROM people_events WHERE type='wecom-account-profile'").get().n), 4);
  assert.equal((await edit({ deputy }, 400)).code, 'INVALID_ARGUMENT');
  assert.equal((await f.http('wecom-accounts')).accounts[0].deputy, null);
  const saved = f.storage.read(db => db.prepare('SELECT display_name,deputy_id,deputy_until FROM wecom_account_profiles WHERE user_id=?').get('seller'));
  assert.deepEqual([saved.display_name,saved.deputy_id,saved.deputy_until], ['新别名',f.manager.id,end]);
  f.advance(60 * 86400000);
  assert.equal((await f.http('wecom-accounts')).accounts[0].deputy, null);
  await f.http('wecom-accounts/' + f.corp + '/absent', { who: f.admin, body: { displayName: 'X' }, status: 404 });
});
