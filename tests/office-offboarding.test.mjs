import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOffboarding, directoryEventPath, offboardingPlatforms } from '../sales-inbox/core/offboarding.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { pluginRolesFor } from '../sales-inbox/plugins-registry.mjs';
import { applyWeComLifecycle, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

const tenant = 'office-tenant', app = 'cli_office', corp = 'wwExample';
const date = Date.parse('2026-12-04T02:29:00+08:00');
const externalLead = weComCustomerId(corp, 'ext1');

test('统一应用通讯录回调独立验签，机器人关闭时仍可撤权', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'office-signed-directory-'));
  const appId = 'cli_12345678', encryptKey = 'fixturecallback', verificationToken = 'fixtureverify';
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey: tenant }));
  const env = { DSH_SALES_CONFIG_KEY: '8'.repeat(64), DSH_SALES_FEISHU_EVENT_ENCRYPT_KEY: 'other-bot-key',
    DSH_SALES_FEISHU_EVENT_VERIFICATION_TOKEN: 'other-bot-token' };
  const core = createWorkbenchCore({ dataDir: folder, config: { cloud: true, platform: 'linux', env,
    feishuOAuth: { appId, appSecret: 'example-secret-001', callback: { encryptKey, verificationToken },
      redirectUrl: 'https://example.test/sales/feishu-return' } },
    clock: { now: () => date }, fetch: () => assert.fail('回调不访问外部服务') });
  t.after(async () => { await core.stop(); rmSync(folder, { recursive: true, force: true }); });
  const accounts = createSalesAccounts({ storage: initializeWorkbench(folder) });
  const p = accounts.directory.login({ tenantKey: tenant, appId, openId: 'ou_alice', userId: 'alice', name: 'Alice' });
  const callback = core.signedCallback(directoryEventPath);
  const raw = JSON.stringify({ schema: '2.0', header: { event_type: 'contact.user.deleted_v3', event_id: 'one',
    tenant_key: tenant, app_id: appId, token: verificationToken }, event: { object: { user_id: 'alice' } } });
  const request = key => signedEventRequest(Buffer.from(raw), { at: date, encryptKey: key });
  assert.equal((await callback.fetch(request('other-bot-key'))).status, 403);
  assert.equal(accounts.directory.get(p.id).status, 'active');
  assert.equal((await callback.fetch(request(encryptKey))).status, 200);
  assert.equal(accounts.directory.get(p.id).status, 'disabled');
});

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'office-offboarding-'));
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let time = date;
  const now = () => time;
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now });
  const { directory } = accounts;
  function employee(userId, role, wecom) {
    const identity = { tenantKey: tenant, appId: app, openId: 'ou_' + userId, userId, name: userId };
    const p = directory.login(identity);
    storage.transaction(() => storage.read(db => db.prepare('UPDATE people SET role=? WHERE id=?').run(role, p.id)));
    if (wecom) directory.bind(p.id, { corpId: corp, userId: wecom, name: wecom });
    return directory.get(p.id);
  }
  const admin = employee('admin', 'admin', 'wx-admin');
  const manager = employee('manager', 'manager', 'wx-manager');
  const seller = employee('seller', 'sales', 'wx-seller');
  directory.bind(seller.id, { corpId: corp, userId: 'wx-seller2', name: '第二账号' });
  const lead = (id, p, userId, ext) => storage.insertCustomer({ id, name: id, owner: { id: p.id, name: p.name },
    ...(ext && { wecom: { corpId: corp, memberId: userId, externalId: ext } }), events: [] });
  lead(externalLead, seller, 'wx-seller', 'ext1');
  lead('客户乙', seller, null, null);
  lead('接手人原有客户', manager, null, null);
  const response = data => Response.json(data);
  const requests = [], resigned = new Set(), deleted = new Set(), hidden = new Set(), deletedWx = new Set();
  const pollResults = new Map(), takeoverTimes = new Map();
  let appTenant = tenant;
  let readableDepartment = true;
  let simulateTimeout = false;
  async function fetchImpl(raw, init) {
    const url = new URL(raw), path = url.pathname, body = init.body && JSON.parse(init.body);
    requests.push({ path, body });
    if (path.endsWith('/tenant_access_token/internal')) {
      assert.equal(body.app_id, app);
      return response({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
    }
    if (path.endsWith('/tenant/v2/tenant/query')) return response({ code: 0, data: { tenant: { tenant_key: appTenant } } });
    if (path.includes('/contact/v3/users/')) {
      const id = path.split('/').at(-1);
      if (url.searchParams.get('user_id_type') === 'open_id') return response({ code: 40008, msg: 'deptInfo is null error' });
      assert.equal(url.searchParams.get('user_id_type'), 'user_id');
      if (hidden.has(id)) return response({ code: 41050 });
      if (deleted.has(id)) return response({ code: 40007 });
      return response({ code: 0, data: { user: { user_id: id, leader_user_id: 'manager', department_ids: ['od_sales'],
        status: { is_resigned: resigned.has(id) } } } });
    }
    if (path.endsWith('/contact/v3/departments/od_sales')) return response(readableDepartment ?
      { code: 0, data: { department: { open_department_id: 'od_sales', name: '销售部' } } } : { code: 41050 });
    if (path.endsWith('/gettoken')) return response({ errcode: 0, access_token: 'wx-fixture' });
    if (path.endsWith('/user/get')) return response({ errcode: deletedWx.has(url.searchParams.get('userid')) ? 60111 : 0 });
    if (path.endsWith('/get_unassigned_list')) return response(body.cursor ?
      { errcode: 0, info: [], is_last: true } : { errcode: 0, info: [
        { handover_userid: 'wx-seller', external_userid: 'extRemote', dimission_time: date / 1000 }, { handover_userid: 'unrelated', external_userid: 'other' }],
        is_last: false, next_cursor: 'next' });
    if (path.endsWith('/transfer_customer')) {
      assert.equal(init.method, 'POST');
      if (simulateTimeout) { simulateTimeout = false; throw new Error('模拟丢失回执'); }
      return response({ errcode: 0, customer: body.external_userid.map(id => ({ external_userid: id, errcode: 0 })) });
    }
    if (path.endsWith('/transfer_result')) return response({ errcode: 0,
      customer: body.cursor ? [{ external_userid: 'extRemote', status: pollResults.get('extRemote') ?? 2 }] :
        [{ external_userid: 'ext1', status: pollResults.get('ext1') ?? 2, takeover_time: takeoverTimes.get('ext1') }], next_cursor: body.cursor ? '' : 'next' });
    assert.fail(path);
  }
  const settings = { get: key => storage.doc('fixture-settings').get(key),
    setMany: obj => Object.entries(obj).forEach(([key, value]) => storage.doc('fixture-settings').set(key, value)) };
  const service = ({ revokeWorkPulse, departments } = {}) => createOffboarding({ storage, accounts, settings, now, departments, tenant: () => tenant, appId: () => app,
    rolesFor: p => pluginRolesFor(p, accounts.rolesFor(p)), logger: { warn() {} },
    platforms: { ...offboardingPlatforms({ getApp: () => ({ id: app, secret: 'fixture' }),
      readSyncConfig: () => ({ corpId: corp, secret: 'wx', callGapMs: 0 }), now, fetchImpl }), revokeWorkPulse } });
  const event = (type, obj, scope = {}) => ({ schema: '2.0', header: { tenant_key: tenant, app_id: app,
    event_id: 'evt', event_type: 'contact.user.' + type + '_v3', ...scope }, event: { object: obj } });
  const remove = (service, userId) => service.wecomDeleted({ corpId: corp, memberId: userId, occurred: now() / 1000, id: 'delete-' + userId });
  return { now, advance: ms => { time += ms; }, denyDepartment: () => { readableDepartment = false; },
    setAppTenant: value => { appTenant = value; }, storage, directory, accounts, service, event, requests, resigned,
    remove, deleted, hidden, deletedWx, pollResults, takeoverTimes, timeout: () => { simulateTimeout = true; }, admin, seller, manager };
}

test('离职事件原子撤权、默认给直属上级、七日内仅改原批次，重复事件不重复交接', async t => {
  const f = fixture(t), s = f.service(), { seller, manager, admin, directory, storage } = f;
  storage.doc('sales-accounts').set(seller.id, { sessions: [{ key: 'old' }] });
  storage.doc('collector-devices').set('device', { personId: seller.id, signingKey: 'key', verifiedState: true });
  const object = { user_id: seller.name, leader_user_id: 'ou_manager' };
  assert.equal(s.feishuEvent(f.event('deleted', object, { tenant_key: 'outside' })), false);
  assert.equal(s.feishuEvent(f.event('updated', { ...object, status: { is_frozen: true } })), false);
  assert.ok(s.feishuEvent(f.event('deleted', object)));
  assert.ok(s.feishuEvent(f.event('updated', { ...object, status: { is_resigned: true } })));
  assert.equal(directory.get(seller.id).status, 'disabled');
  assert.equal(storage.doc('sales-accounts').get(seller.id), undefined);
  assert.equal(storage.doc('collector-devices').get('device').revokedAt, f.now());
  assert.deepEqual(directory.wecomAccounts(seller.id, { includeUnbound: true }).map(a => [a.status, a.reason]),
    [['unbound', '员工离职'], ['unbound', '员工离职']]);
  for (const id of [externalLead, '客户乙']) {
    const row = storage.getCustomer(id);
    assert.equal(row.owner_id, manager.id);
    assert.deepEqual(row.body.events.map(e => e.reason), ['员工离职自动交接']);
  }
  assert.equal(s.list().items[0].wecom.waitingReason, '等待企微后台删除该成员');
  s.changeSuccessor(seller.id, admin.id, admin.id);
  s.changeSuccessor(seller.id, admin.id, admin.id);
  assert.equal(storage.getCustomer('客户乙').owner_id, admin.id);
  assert.equal(storage.getCustomer('接手人原有客户').owner_id, manager.id);
  assert.equal(storage.getCustomer(externalLead).body.events.length, 2);
  f.advance(7 * 86400000);
  assert.throws(() => s.changeSuccessor(seller.id, manager.id, admin.id), { status: 409 });
});

test('企微离职继承首发需确认；跨页扫描与逐客结果、重试、重启和回调重放', async t => {
  const f = fixture(t), s = f.service();
  const transfers = () => f.requests.filter(r => r.path.endsWith('/transfer_customer'));
  f.remove(s, 'wx-seller');
  f.remove(s, 'wx-seller');
  f.deleted.add('seller');
  await s.tick();
  assert.equal(s.list().items[0].successor.id, f.admin.id);
  assert.equal(transfers().length, 0);
  assert.equal(f.requests.some(r => r.path.includes('/externalcontact/')), false);
  s.confirm(f.seller.id, f.admin.id);
  f.timeout();
  await s.tick();
  assert.deepEqual(transfers()[0].body, { handover_userid: 'wx-seller', takeover_userid: 'wx-admin',
    external_userid: ['ext1', 'extRemote'] });
  const restarted = f.service();
  f.remove(restarted, 'wx-seller2');
  f.pollResults.set('ext1', 1);
  f.pollResults.set('extRemote', 4);
  await restarted.tick();
  assert.equal(transfers().length, 1);
  assert.deepEqual(restarted.list().items[0].wecom, { state: 'failed', done: 1, failed: 1 });
  restarted.retry(f.seller.id, f.admin.id);
  f.pollResults.set('extRemote', 1);
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(transfers().map(r => r.body.external_userid), [['ext1', 'extRemote'], ['extRemote']]);
  assert.equal(restarted.list().items[0].state, 'wecom-done');
  assert.ok(f.storage.read(db => db.prepare("SELECT count(*) n FROM people_events WHERE type='offboarding-wecom-result'").get()).n >= 2);
});

test('02:30 对账识别飞书离职和删除、排除权限错误，auto 仅在企微删除后调用', async t => {
  const f = fixture(t), s = f.service();
  s.setSettings('auto', f.admin.id);
  f.hidden.add('admin'); f.deleted.add('manager'); f.resigned.add('seller');
  await s.tick();
  assert.equal(f.requests.length, 0);
  f.advance(60000);
  await s.tick();
  assert.equal(f.directory.get(f.admin.id).status, 'active');
  assert.equal(f.directory.get(f.manager.id).status, 'disabled');
  assert.equal(f.directory.get(f.seller.id).status, 'disabled');
  assert.equal(s.list().items.find(i => i.employeeId === f.seller.id).source, 'feishu-reconcile');
  assert.equal(f.requests.filter(r => r.path.endsWith('/transfer_customer')).length, 0);
  f.hidden.clear();
  f.deletedWx.add('wx-seller');
  f.advance(15 * 60000);
  await s.tick();
  assert.equal(f.requests.filter(r => r.path.endsWith('/transfer_customer')).length, 1);
  const contacts = f.requests.filter(r => r.path.includes('/contact/v3/users/')).length;
  await s.tick();
  assert.equal(f.requests.filter(r => r.path.includes('/contact/v3/users/')).length, contacts);
});

test('已登记的企微继承回执晚于二次交接时，保留当前业务接手人', async t => {
  const f = fixture(t), s = f.service();
  s.feishuEvent(f.event('deleted', { user_id: 'seller', leader_user_id: 'ou_manager' }));
  f.remove(s, 'wx-seller');
  s.confirm(f.seller.id, f.admin.id);
  await s.tick();
  s.changeSuccessor(f.seller.id, f.admin.id, f.admin.id);
  const snapshot = f.storage.getCustomer(externalLead).body;
  const update = (lead, data) => applyWeComLifecycle(lead, { corpId: corp, externalId: 'ext1', operationId: 'wx-event', ...data },
    new Date(f.now()).toISOString(), RequestError, (corpId, userId) => f.directory.leadOwner(corpId, userId, userId));
  const previous = update(snapshot, { kind: 'matching-clues', memberId: 'wx-seller', matchingClues: { remark: '原客户' } });
  const observed = update(previous, { kind: 'owner-changed', memberId: 'wx-manager', ownerName: '企微主管' });
  assert.equal(observed.owner.id, f.admin.id);
  assert.equal(observed.wecomOwnerId, f.manager.id);
  assert.equal(observed.wecom.memberId, 'wx-manager');
  assert.equal(observed.wecom.pendingInheritance, undefined);
  assert.deepEqual(observed.events.map(e => e.type), ['wecom-inherited', 'handoff', 'handoff']);
});

test('轮换登录应用后若属于其他租户，缺少用户不能触发离职', async t => {
  const f = fixture(t), s = f.service();
  f.setAppTenant('other-company');
  f.deleted.add('seller');
  await assert.rejects(s.reconcile(), /所属企业/);
  assert.equal(f.directory.get(f.seller.id).status, 'active');
  assert.deepEqual(s.list().items, []);
  assert.equal(f.requests.some(r => r.path.includes('/contact/v3/users/')), false);
});

test('登录刷新保存真实部门名、复用短时缓存，权限不足保留原部门，公司映射优先', async t => {
  const f = fixture(t), s = f.service();
  const p = await s.refreshProfile(f.seller);
  assert.equal(p.department, '销售部');
  assert.deepEqual(p.departmentIds, ['od_sales']);
  const count = f.requests.length;
  assert.deepEqual(await s.refreshProfile(f.seller), p);
  assert.equal(f.requests.length, count);
  f.advance(86400001);
  f.denyDepartment();
  assert.equal((await s.refreshProfile(f.seller)).department, '销售部');
  assert.equal(f.directory.get(f.seller.id).status, 'active');
  const mapped = f.service({ departments: { od_sales: '课程销售' } });
  assert.equal((await mapped.refreshProfile(f.admin)).department, '课程销售');
});

test('历史 open_id 收到飞书 40008 部门异常时保留在职状态', async t => {
  const f = fixture(t), s = f.service();
  const legacy = f.directory.login({ tenantKey: tenant, appId: app, openId: 'ou_legacy', name: '历史员工' });
  await assert.rejects(s.reconcile(), error => error.code === 40008);
  assert.equal(f.directory.get(legacy.id).status, 'active');
  assert.deepEqual(s.list().items, []);
});

test('工作脉搏撤权失败可恢复，企微已完成的离职仍会投递，成功后重启不重发', async t => {
  const f = fixture(t);
  let calls = 0;
  const revokeWorkPulse = async ({ tenantId, personId }) => {
    assert.equal(tenantId, tenant);
    assert.equal(personId, staff.id);
    if (++calls === 1) throw new Error('临时不可用');
    return { disabled: true, sessions: 1, devices: 2, pairings: 1 };
  };
  const staff = f.directory.login({ tenantKey: tenant, appId: app, openId: 'ou_hr', userId: 'hr', name: '人事' }, null, { unassigned: true });
  let s = f.service({ revokeWorkPulse });
  s.feishuEvent(f.event('deleted', { user_id: 'hr' }));
  assert.equal(s.list().items[0].state, 'wecom-done');
  assert.deepEqual(f.storage.doc('office-offboarding').get(staff.id).actions, ['revoke-session']);
  await s.tick();
  assert.equal(f.storage.doc('office-offboarding').get(staff.id).pulse.issue, '临时不可用');
  s = f.service({ revokeWorkPulse });
  await s.tick(); await s.tick();
  assert.equal(calls, 2);
  assert.equal(f.storage.doc('office-offboarding').get(staff.id).pulse.devices, 2);
});

test('已确认离职后即使无法读取上级，仍给在职销售超级管理员交接并留痕', async t => {
  const f = fixture(t), s = f.service();
  f.hidden.add('seller');
  f.remove(s, 'wx-seller');
  assert.equal(f.directory.get(f.seller.id).status, 'disabled');
  await s.tick();
  assert.equal(s.list().items[0].successor.id, f.admin.id);
  assert.equal(f.storage.getCustomer(externalLead).owner_id, f.admin.id);
  const issue = f.storage.read(db => db.prepare("SELECT detail FROM people_events WHERE person_id=? AND type='offboarding-leader-lookup'").get(f.seller.id));
  assert.match(JSON.parse(issue.detail).issue, /41050/);
});

test('历史待验企微号删除不会停用飞书员工，重新绑定后的旧删除回调也不会停用新员工', t => {
  const f = fixture(t), s = f.service();
  f.directory.bind(f.admin.id, { corpId: corp, userId: 'wx-unverified' }, { bindingStatus: 'pending-verify' });
  f.remove(s, 'wx-unverified');
  assert.equal(f.directory.get(f.admin.id).status, 'active');
  s.feishuEvent(f.event('deleted', { user_id: 'seller', leader_user_id: 'ou_manager' }));
  const before = f.now();
  f.advance(10000);
  f.directory.bind(f.manager.id, { corpId: corp, userId: 'wx-seller' });
  s.wecomDeleted({ corpId: corp, memberId: 'wx-seller', occurred: before / 1000, id: 'delayed-before-binding' });
  assert.equal(f.directory.get(f.manager.id).status, 'active');
});

test('同一员工复职后再次离职启用独立批次，旧任期只轮询已提交回执', async t => {
  const f = fixture(t), pulses = [];
  const s = f.service({ revokeWorkPulse: async command => {
    pulses.push(command);
    if (command.employmentEpoch === 0) throw new Error('模拟旧任期的工作脉搏调用失败');
    return { disabled: true };
  } });
  const obj = { user_id: 'seller', leader_user_id: 'ou_manager' };
  const first = f.event('deleted', obj, { event_id: 'first', create_time: String(f.now()) });
  s.feishuEvent(first);
  s.confirm(f.seller.id, f.admin.id);
  f.remove(s, 'wx-seller');
  await s.tick();
  assert.equal(pulses.length, 1);
  assert.equal(f.requests.filter(r => r.path.endsWith('/transfer_customer')).length, 1);
  f.advance(10000);
  f.directory.manage(f.seller.id, f.admin.id, 'enable');
  f.directory.bind(f.seller.id, { corpId: corp, userId: 'wx-returned' });
  f.storage.insertCustomer({ id: '复职后新客户', name: '新客户', owner: { id: f.seller.id, name: 'seller' }, events: [] });
  s.feishuEvent(first);
  s.feishuEvent(f.event('deleted', obj, { event_id: 'missed-old-delivery', create_time: first.header.create_time }));
  f.remove(s, 'wx-seller');
  await s.tick();
  assert.equal(pulses.length, 1);
  assert.equal(f.directory.get(f.seller.id).status, 'active');
  assert.equal(f.storage.getCustomer('复职后新客户').owner_id, f.seller.id);
  f.advance(10000);
  const second = f.event('deleted', { user_id: 'seller', leader_user_id: 'ou_admin' },
    { event_id: 'second', create_time: String(f.now()) });
  s.feishuEvent(second);
  s.feishuEvent(second);
  assert.equal(f.directory.get(f.seller.id).status, 'disabled');
  assert.equal(f.storage.getCustomer('复职后新客户').owner_id, f.admin.id);
  assert.equal(f.storage.getCustomer(externalLead).owner_id, f.manager.id);
  assert.deepEqual(s.list().items[0].customers, { total: 1, transferred: 1 });
  f.pollResults.set('ext1', 1);
  f.pollResults.set('extRemote', 1);
  await s.tick();
  const jobs = f.storage.doc('office-offboarding').entries().map(([, row]) => row);
  assert.equal(jobs.length, 2);
  assert.ok(jobs[0].archivedAt);
  assert.deepEqual(jobs[0].groups[0].contacts.map(c => c.state), ['done', 'done']);
  assert.equal(jobs[1].groups[0].userId, 'wx-returned');
  assert.equal(jobs[1].confirmed, undefined);
  assert.equal(jobs[1].epoch, pulses[1].employmentEpoch);
  assert.ok(jobs[1].epoch > 0);
  assert.equal(f.requests.filter(r => r.path.endsWith('/transfer_customer')).length, 1);
  assert.equal(f.storage.read(db => db.prepare("SELECT COUNT(*) n FROM people_events WHERE person_id=? AND type='offboarding-revoke'").get(f.seller.id)).n, 2);
});

test('复职复用原企微账号时按离职时间筛选待分配客户，同一客户旧接替回执不会完成新批次', async t => {
  const f = fixture(t), s = f.service();
  s.setSettings('auto', f.admin.id);
  const obj = { user_id: 'seller', leader_user_id: 'ou_manager' };
  s.feishuEvent(f.event('deleted', obj, { event_id: 'first-wx', create_time: String(f.now()) }));
  f.remove(s, 'wx-seller');
  await s.tick();
  f.advance(10000);
  f.directory.manage(f.seller.id, f.admin.id, 'enable');
  f.directory.bind(f.seller.id, { corpId: corp, userId: 'wx-seller' });
  f.storage.updateCustomer(externalLead, current => ({ ...current, owner: { id: f.seller.id, name: 'seller' } }));
  f.advance(10000);
  s.feishuEvent(f.event('deleted', obj, { event_id: 'second-wx', create_time: String(f.now()) }));
  s.wecomDeleted({ corpId: corp, memberId: 'wx-seller', occurred: f.now() / 1000, id: 'second-delete-wx' });
  f.pollResults.set('ext1', 1);
  f.takeoverTimes.set('ext1', date / 1000);
  await s.tick();
  assert.deepEqual(f.requests.filter(r => r.path.endsWith('/transfer_customer')).map(r => r.body.external_userid),
    [['ext1', 'extRemote'], ['ext1']]);
  assert.equal(s.list().items[0].wecom.done, 0);
  f.takeoverTimes.set('ext1', f.now() / 1000);
  await s.tick();
  assert.equal(s.list().items[0].state, 'wecom-done');
});
