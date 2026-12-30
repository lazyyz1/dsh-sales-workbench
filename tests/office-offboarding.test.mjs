import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAccountReassignment } from '../sales-inbox/core/account-reassignment.mjs';
import { auditPerson } from '../sales-inbox/people.mjs';
import { createOffboarding, directoryEventPath, offboardingPlatforms } from '../sales-inbox/core/offboarding.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { pluginRolesFor } from '../sales-inbox/plugins-registry.mjs';
import { applyWeComLifecycle, prepareWeComImport, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { discovered, fakeClock, fakeSockets, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';
import { encodeFrame, decodeFrame } from '../sales-inbox/feishu-ws-frame.mjs';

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

test('同一公司应用的长连接接收离职与在职变更，与 HTTP 共用去重和鉴权', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'office-directory-ws-'));
  const appId = 'cli_identity01', encryptKey = 'test-event-key', verificationToken = 'verify';
  const clock = { ...fakeClock(date), setInterval: () => 0, clearInterval() {} };
  const { sockets, WebSocketImpl } = fakeSockets();
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey: tenant }));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ notify: { bot: { mode: 'ws', allowDm: true } } }));
  const env = { DSH_SALES_CONFIG_KEY: 'c1'.repeat(32), DSH_SALES_FEISHU_APP_ID: appId, DSH_SALES_FEISHU_APP_SECRET: 'test-app-secret' };
  const core = createWorkbenchCore({ dataDir: folder, clock, config: { cloud: true, syncDaemon: false, prepareHost: false,
    workerHome: folder, env, feishuWebSocket: WebSocketImpl,
    feishuOAuth: { appId, appSecret: 'test-app-secret', callback: { encryptKey, verificationToken }, redirectUrl: 'https://office.test/sales/feishu-return' } },
    fetch: async url => { assert.equal(new URL(url).pathname, '/callback/ws/endpoint'); return discovered(); } });
  t.after(async () => { await core.stop(); rmSync(folder, { recursive: true, force: true }); });
  const storage = initializeWorkbench(folder);
  const { directory } = createSalesAccounts({ storage, now: clock.now });
  const employee = directory.login({ tenantKey: tenant, appId, openId: 'ou_wsa', userId: 'wsa', name: '员工甲' });
  const second = directory.login({ tenantKey: tenant, appId, openId: 'ou_wsb', userId: 'wsb', name: '员工乙' });
  await core.start();
  await new Promise(setImmediate);
  assert.equal(sockets.length, 1);
  sockets[0].open();
  const envelope = (type, obj, overrides) => ({ schema: '2.0', header: { event_type: 'contact.user.' + type + '_v3',
    app_id: appId, tenant_key: tenant, event_id: type + '-' + obj.user_id, token: verificationToken, ...overrides }, event: { object: obj } });
  const send = event => {
    sockets[0].message(encodeFrame({ seqId: 1n, logId: 1n, service: 42, method: 1,
      headers: [{ key: 'type', value: 'event' }], payload: Buffer.from(JSON.stringify(event)) }));
    assert.equal(JSON.parse(Buffer.from(decodeFrame(sockets[0].sent.at(-1)).payload)).code, 200);
  };
  send(envelope('deleted', { user_id: 'wsa' }, { app_id: 'cli_wrong' }));
  send(envelope('deleted', { user_id: 'wsa' }, { tenant_key: '别的租户' }));
  send(envelope('updated', { user_id: 'wsa', status: { is_resigned: false } }));
  assert.equal(directory.get(employee.id).status, 'active');
  const event = envelope('updated', { user_id: 'wsa', status: { is_resigned: true } });
  send(event);
  send(event);
  send(envelope('deleted', { user_id: 'wsb' }));
  assert.equal(directory.get(employee.id).status, 'disabled');
  assert.equal(directory.get(second.id).status, 'disabled');
  assert.equal((await core.signedCallback(directoryEventPath).fetch(signedEventRequest(Buffer.from(JSON.stringify(event)), { at: date, encryptKey }))).status, 200);
  assert.equal(storage.read(db => db.prepare("SELECT count(*) n FROM people_events WHERE person_id=? AND type='offboarding-detected'").get(employee.id)).n, 1);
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
  const pollResults = new Map(), takeoverTimes = new Map(), followers = new Map();
  let appTenant = tenant;
  let readableDepartment = true;
  let simulateTimeout = false, rejectCode = 0;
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
    if (path.endsWith('/externalcontact/get')) {
      const id = url.searchParams.get('external_userid');
      return response({ errcode:0, external_contact:{external_userid:id,name:'模拟客户'},
        follow_user:(followers.get(id) || []).map(userid => ({userid,createtime:time/1000,add_way:202})) });
    }
    if (path.endsWith('/user/get')) return response({ errcode: deletedWx.has(url.searchParams.get('userid')) ? 60111 : 0 });
    if (path.endsWith('/get_unassigned_list')) return response(body.cursor ?
      { errcode: 0, info: [], is_last: true } : { errcode: 0, info: [
        { handover_userid: 'wx-seller', external_userid: 'extRemote', dimission_time: date / 1000 }, { handover_userid: 'unrelated', external_userid: 'other' }],
        is_last: false, next_cursor: 'next' });
    if (path.endsWith('/transfer_customer')) {
      assert.equal(init.method, 'POST');
      if (simulateTimeout) { simulateTimeout = false; throw new Error('模拟丢失回执'); }
      return response({ errcode: 0, customer: body.external_userid.map(id => ({ external_userid: id, errcode: rejectCode })) });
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
    remove, deleted, hidden, deletedWx, pollResults, takeoverTimes, followers, reject: code => {rejectCode=code;}, timeout: () => { simulateTimeout = true; }, admin, seller, manager };
}

test('离职原子撤权，工作号保留，未关联客户默认交上级，七日内仅改原批次', async t => {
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
  assert.equal(storage.doc('collector-devices').get('device').revokedAt, undefined);
  assert.deepEqual(directory.wecomAccounts(seller.id, { includeUnbound: true }).map(a => [a.status, a.reason]),
    [['unbound', '员工离职'], ['unbound', '员工离职']]);
  assert.equal(storage.getCustomer(externalLead).owner_id,seller.id);
  assert.equal(storage.getCustomer('客户乙').owner_id,manager.id);
  assert.deepEqual(storage.getCustomer('客户乙').body.events.map(e=>e.reason),['员工离职自动交接']);
  assert.equal(s.list().items[0].pendingAccounts,2);
  s.changeSuccessor(seller.id, admin.id, admin.id);
  s.changeSuccessor(seller.id, admin.id, admin.id);
  assert.equal(storage.getCustomer('客户乙').owner_id, admin.id);
  assert.equal(storage.getCustomer('接手人原有客户').owner_id, manager.id);
  assert.equal(storage.getCustomer(externalLead).body.events.length,0);
  assert.equal(storage.getCustomer('客户乙').body.events.length,2);
  f.advance(7 * 86400000);
  assert.throws(() => s.changeSuccessor(seller.id, manager.id, admin.id), { status: 409 });
});

test('原号换人默认逐号保留，不随上级交接，自动模式也不提交跨号请求', async t => {
  const f = fixture(t), s = f.service();
  s.setSettings('auto',f.admin.id);
  const leave = f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'});
  s.feishuEvent(leave);
  s.feishuEvent(leave);
  const restarted = f.service();
  await restarted.tick();
  const item = restarted.list().items[0];
  assert.equal(f.storage.getCustomer(externalLead).owner_id,f.seller.id);
  assert.equal(f.directory.get(f.seller.id).status,'disabled');
  assert.equal(f.storage.getCustomer('客户乙').owner_id,f.manager.id);
  assert.deepEqual(item.accounts.map(a=>[a.userId,a.mode,a.count]),[['wx-seller','reuse',1],['wx-seller2','reuse',0]]);
  assert.equal(item.customers.transferred,1);
  assert.equal(f.requests.some(r=>r.path.includes('/externalcontact/')),false);
  assert.throws(()=>f.directory.bind(f.admin.id,{corpId:corp,userId:'wx-seller'}),{status:409});
  assert.throws(()=>restarted.confirm(f.seller.id,f.admin.id),{status:409});
});

test('原号换人逐号指定、扫码、预览、确认。错号、并发改派、重复确认均不误交接', async t => {
  const f = fixture(t), s = f.service(), {directory:d, seller, manager, admin, storage} = f;
  const second = weComCustomerId(corp,'two');
  storage.insertCustomer({id:second,owner:{id:seller.id},wecom:{corpId:corp,memberId:'wx-seller2',externalId:'two'},events:[]});
  s.feishuEvent(f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'}));
  const assign = (a,person)=>s.assignAccount(seller.id,{id:a.id,version:a.version,mode:'reuse',successorId:person.id},admin.id);
  const [a,b]=s.list().items[0].accounts;
  assign(a,manager);
  assert.throws(()=>assign(a,admin),{status:409});
  assign(b,admin);
  const task=s.takeoversFor(manager.id)[0];
  const profile={corpId:corp,userId:'wx-seller',name:'公司接待号（新名）'};
  assert.throws(()=>s.acceptAccount(manager.id,task),{status:409});
  assert.throws(()=>s.verifyAccount(admin.id,task,profile),{status:409});
  assert.throws(()=>s.verifyAccount(manager.id,task,{...profile,userId:'wx-seller2'}),{status:409});
  s.verifyAccount(manager.id,task,profile);
  assert.equal(d.bindingOwner(corp,'wx-seller'),undefined);
    const prior=s.takeoversFor(manager.id)[0];
    const original={owner:seller.id,nodeToken:'origin',documentId:'doc'};
    const files=storage.doc('customer-followup-bindings');
    files.set(externalLead+'|target',original);
    assert.throws(()=>s.acceptAccount(manager.id,prior),{status:409});
  const verified=s.takeoversFor(manager.id)[0];
    assert.equal(verified.previousName,a.name);
    assert.equal(verified.name,profile.name);
    assert.equal(verified.archives,1);
  assert.equal(verified.count,1);
  assert.ok(verified.preview);
  const restarted=f.service();
  const result=restarted.acceptAccount(manager.id,verified);
  assert.equal(result.transferred,1);
  assert.deepEqual(restarted.acceptAccount(manager.id,verified),result);
  assert.equal(d.bindingOwner(corp,'wx-seller').id,manager.id);
  assert.equal(d.wecomAccounts(manager.id).find(a=>a.primary).userId,'wx-manager');
  const {body:after}=storage.getCustomer(externalLead);
  assert.equal(after.owner.id,manager.id);
  assert.equal(after.wecomOwnerId,manager.id);
  assert.equal(after.initialOwnerId,seller.id);
  assert.equal(after.wecom.memberId,'wx-seller');
    assert.equal(after.wecom.memberName,profile.name);
    assert.equal(result.archives,1);
    assert.deepEqual(files.get(externalLead+'|target'),original);
    assert.equal(restarted.list().items[0].accounts[0].previousName,a.name);
  assert.equal(after.archiveReview.claimEventId,after.events[0].id);
  assert.deepEqual(after.events.map(e=>e.reason),['公司工作号接管']);
  assert.equal(storage.getCustomer(second).owner_id,seller.id);
  const other=restarted.takeoversFor(admin.id)[0];
  restarted.verifyAccount(admin.id,other,{...profile,userId:'wx-seller2'});
  const stale=restarted.takeoversFor(admin.id)[0];
  storage.updateCustomer(second,l=>({...l,owner:{id:manager.id},events:[{type:'handoff',id:'manual'}]}));
  assert.throws(()=>restarted.acceptAccount(admin.id,stale),{status:409});
  assert.equal(d.bindingOwner(corp,'wx-seller2'),undefined);
  const latest=restarted.takeoversFor(admin.id)[0];
  assert.equal(latest.excluded,1);
  restarted.acceptAccount(admin.id,latest);
  assert.equal(storage.getCustomer(second).owner_id,manager.id);
  assert.equal(restarted.list().items[0].state,'wecom-done');
  assert.equal(f.requests.length,0);
});

test('原号换人期间新好友单列，未确认先不分给接手人，确认后新客直接归接手人', t => {
  const f=fixture(t), s=f.service(), d=f.directory;
  s.feishuEvent(f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'}));
  s.assignAccount(f.seller.id,{...s.list().items[0].accounts[0],mode:'reuse',successorId:f.manager.id},f.admin.id);
  const profile={corpId:corp,userId:'wx-seller',name:'原号'};
  s.verifyAccount(f.manager.id,s.takeoversFor(f.manager.id)[0],profile);
  const before=s.takeoversFor(f.manager.id)[0];
  const at=new Date(f.now()).toISOString();
  const card=prepareWeComImport({corpId:corp,externalId:'gap',memberId:'wx-seller',name:'进线',ownerName:'原号',
    addWay:16,enteredAt:at},at,null,RequestError,d.leadOwner);
  f.storage.insertCustomer(card);
  assert.notEqual(card.owner.id,f.manager.id);
  assert.equal(card.events[0].wecomNotice,undefined);
  assert.equal(d.unclaimed(corp).some(a=>a.userId==='wx-seller'),false);
  assert.throws(()=>s.acceptAccount(f.manager.id,before),{status:409});
  const current=s.takeoversFor(f.manager.id)[0];
  assert.deepEqual([current.count,current.incoming],[2,1]);
  assert.equal(s.acceptAccount(f.manager.id,current).transferred,2);
  assert.equal(f.storage.getCustomer(card.id).owner_id,f.manager.id);
  assert.equal(d.leadOwner(corp,'wx-seller','新名').id,f.manager.id);
  assert.equal(s.details(f.seller.id).rows.find(r=>r.customerId===card.id).responsibility,'assigned');
});

test('主动选跨号只作用于所选工作号，删除前不提交，另一号仍可正常接管', async t => {
  const f=fixture(t), s=f.service();
  s.feishuEvent(f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'}));
  const id=f.seller.id, [a,b]=s.list().items[0].accounts;
  s.assignAccount(id,{...a,mode:'transfer',successorId:f.manager.id},f.admin.id);
  assert.equal(f.storage.getCustomer(externalLead).owner_id,f.manager.id);
  assert.throws(()=>s.assignAccount(id,{...a,mode:'reuse',successorId:f.admin.id},f.admin.id),{status:409});
  s.assignAccount(id,{...b,mode:'reuse',successorId:f.admin.id},f.admin.id);
  const task=s.takeoversFor(f.admin.id)[0];
  s.verifyAccount(f.admin.id,task,{corpId:corp,userId:'wx-seller2'});
  s.acceptAccount(f.admin.id,s.takeoversFor(f.admin.id)[0]);
  assert.equal(f.directory.bindingOwner(corp,'wx-seller2').id,f.admin.id);
  await s.tick();
  const sends=()=>f.requests.filter(r=>r.path.endsWith('/transfer_customer'));
  assert.equal(sends().length,0);
  f.remove(s,'wx-seller');
  await s.tick();
  assert.equal(sends().length,0);
  s.confirm(id,f.admin.id);
  await s.tick();
  await s.tick();
  assert.deepEqual(sends().map(r=>r.body),[{handover_userid:'wx-seller',takeover_userid:'wx-manager',external_userid:['ext1']}]);
  assert.equal(f.directory.bindingOwner(corp,'wx-seller2').id,f.admin.id);
});

test('重新指定、超过核验时限或接管人失去资格时旧确认失效，原号和客户继续保留', t => {
  const f=fixture(t), s=f.service(), id=f.seller.id;
  s.feishuEvent(f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'}));
  const choose=p=>s.assignAccount(id,{...s.list().items[0].accounts[0],mode:'reuse',successorId:p.id},f.admin.id);
  const scan=p=>{
    s.verifyAccount(p.id,s.takeoversFor(p.id)[0],{corpId:corp,userId:'wx-seller'});
    return s.takeoversFor(p.id)[0];
  };
  choose(f.admin);
  const initial=scan(f.admin);
  choose(f.manager);
  assert.throws(()=>s.acceptAccount(f.admin.id,initial),{status:409});
  const expired=scan(f.manager);
  f.advance(600001);
  assert.throws(()=>s.acceptAccount(f.manager.id,expired),{status:409});
  const fresh=scan(f.manager);
  f.directory.manage(f.manager.id,f.admin.id,'disable');
  assert.throws(()=>s.acceptAccount(f.manager.id,fresh),{status:409});
  assert.equal(f.directory.bindingOwner(corp,'wx-seller'),undefined);
  assert.equal(f.storage.getCustomer(externalLead).owner_id,id);
  choose(f.admin);
  assert.equal(s.acceptAccount(f.admin.id,scan(f.admin)).transferred,1);
});

test('等待接管期间来了新客户，随后企微删除原成员，跨号交接包含新客且不激活过期扫码', async t => {
  const f=fixture(t),s=f.service(),id=f.seller.id;
  s.feishuEvent(f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'}));
  s.assignAccount(id,{...s.list().items[0].accounts[0],mode:'reuse',successorId:f.admin.id},f.admin.id);
  s.verifyAccount(f.admin.id,s.takeoversFor(f.admin.id)[0],{corpId:corp,userId:'wx-seller'});
  const pending=s.takeoversFor(f.admin.id)[0];
  const at=new Date(f.now()).toISOString();
  const card=prepareWeComImport({corpId:corp,externalId:'between',memberId:'wx-seller',name:'咨询',ownerName:'原号',
    addWay:16,enteredAt:at},at,null,RequestError,f.directory.leadOwner);
  f.storage.insertCustomer(card);
  f.remove(s,'wx-seller');
  assert.throws(()=>s.acceptAccount(f.admin.id,pending),{status:409});
  s.confirm(id,f.admin.id);
  await s.tick();
  const submit=f.requests.find(r=>r.path.endsWith('/transfer_customer'));
  assert.deepEqual(submit.body.external_userid,['ext1','between']);
  assert.equal(f.storage.getCustomer(card.id).owner_id,f.manager.id);
});

test('V4 改接手人跳过后来人工分配的客户，保留约定并逐户显示冲突', t => {
  const f = fixture(t), s = f.service();
  s.feishuEvent(f.event('deleted', { user_id:'seller', leader_user_id:'ou_manager' }));
  f.storage.updateCustomer(externalLead, lead => ({ ...lead, owner:{id:f.manager.id}, nextStep:'按约周五联系',
    events:[{id:'manual',type:'handoff',reason:'人工指定',at:new Date(f.now()).toISOString()},...lead.events] }));
  s.changeSuccessor(f.seller.id, f.admin.id, f.admin.id);
  assert.equal(f.storage.getCustomer(externalLead).owner_id,f.manager.id);
  assert.equal(f.storage.getCustomer(externalLead).body.nextStep,'按约周五联系');
  assert.equal(f.storage.getCustomer('客户乙').owner_id,f.admin.id);
  assert.equal(s.details(f.seller.id).rows.find(r=>r.customerId===externalLead).responsibility,'manual');
});

test('V4 离职回执逐户核验，唯一接待才更新工作号，多接待与过期回执留待核对', async t => {
  for (const kind of ['matched','multiple','stale']) {
    const f = fixture(t), s = f.service();
    f.storage.updateCustomer(externalLead, lead => ({...lead,nextStep:'尊重客户约定',crmV2:{contactRestricted:true}}));
    s.feishuEvent(f.event('deleted', { user_id:'seller', leader_user_id:'ou_manager' }));
    f.remove(s,'wx-seller');
    s.confirm(f.seller.id,f.admin.id);
    f.followers.set('ext1',kind==='multiple'?['wx-manager','wx-admin']:['wx-manager']);
    f.takeoverTimes.set('ext1',f.now()/1000-(kind==='stale'?7200:0));
    f.pollResults.set('ext1',1);
    f.pollResults.set('extRemote',3);
    await s.tick();
    const card = f.storage.getCustomer(externalLead).body;
    assert.equal(card.wecom.memberId,kind==='matched'?'wx-manager':'wx-seller');
    if (kind==='matched') assert.equal(card.wecom.addedMemberId,'wx-seller');
    assert.equal(card.nextStep,'尊重客户约定');
    assert.equal(card.crmV2.contactRestricted,true);
    assert.equal(s.details(f.seller.id).rows.find(r=>r.customerId===externalLead).contacts[0].relation,kind);
    s.retry(f.seller.id,f.admin.id);
    await s.tick();
    assert.equal(f.requests.filter(r=>r.path.endsWith('transfer_customer')).length,1);
  }
});

test('V4 在职按两个工作号只查回执，同名未注册账号、空记录及多接待均不改客户', async t => {
  const f = fixture(t), service = f.service();
  const before = f.storage.getCustomer(externalLead);
  const check = to => service.reviewPair(corp,'wx-seller',to,false,()=>{});
  await assert.rejects(check('unknown'),{status:404});
  f.pollResults.set('ext1',1);
  f.takeoverTimes.set('ext1',f.now()/1000);
  f.followers.set('ext1',['wx-manager','wx-admin']);
  assert.equal((await check('wx-manager')).rows[0].relation,'multiple');
  f.followers.set('ext1',['wx-manager']);
  const result = await check('wx-manager');
  assert.equal(result.rows[0].relation,'candidate');
  assert.equal(result.readOnly,true);
  assert.equal(result.unmatched,1);
  assert.deepEqual(f.storage.getCustomer(externalLead),before);
  assert.ok(f.requests.every(r=>!r.path.endsWith('transfer_customer')));
});

test('V4 逐客提交失败后立即清除本批等待标记，未匹配客户保持待核', async t => {
  const f = fixture(t), s = f.service();
  s.feishuEvent(f.event('deleted',{user_id:'seller',leader_user_id:'ou_manager'}));
  f.remove(s,'wx-seller');
  s.confirm(f.seller.id,f.admin.id);
  f.reject(40001);
  await s.tick();
  const wx = f.storage.getCustomer(externalLead).body.wecom;
  assert.equal(wx.pendingInheritance,undefined);
  assert.equal(wx.transferReview.reason,'failed');
  assert.equal(wx.memberId,'wx-seller');
  assert.equal(s.details(f.seller.id).unmatched.length,1);
  assert.equal(s.list().items[0].wecom.failed,1);
  await s.tick();
  assert.deepEqual(f.requests.filter(r=>r.path.endsWith('/transfer_customer')).map(r=>r.body.external_userid),[['ext1']]);
});

test('企微离职继承首发需确认；跨页扫描与逐客结果、重试、重启和回调重放', async t => {
  const f = fixture(t), s = f.service();
  const transfers = () => f.requests.filter(r => r.path.endsWith('/transfer_customer'));
  f.remove(s, 'wx-seller');
  f.remove(s, 'wx-seller');
  assert.equal(f.directory.get(f.seller.id).status, 'active');
  assert.deepEqual(s.list().items, []);
  f.deleted.add('seller');
  await s.reconcile();
  await s.tick();
  assert.equal(s.list().items[0].successor.id, f.admin.id);
  assert.equal(transfers().length, 0);
  assert.equal(f.requests.some(r => r.path.includes('/externalcontact/')), false);
  s.confirm(f.seller.id, f.admin.id);
  f.timeout();
  await s.tick();
  assert.deepEqual(transfers()[0].body, { handover_userid: 'wx-seller', takeover_userid: 'wx-admin',
    external_userid: ['ext1'] });
  const [remote] = s.details(f.seller.id).unmatched;
  assert.equal(remote.suffix,'Remote');
  assert.throws(()=>s.approveUnmatched(f.seller.id,{...remote,target:'stale'},f.admin.id),{status:409});
  assert.equal(s.approveUnmatched(f.seller.id,remote,f.admin.id).ok,true);
  const restarted = f.service();
  f.remove(restarted, 'wx-seller2');
  assert.equal(restarted.list().items[0].confirmed,false);
  restarted.confirm(f.seller.id,f.admin.id);
  f.pollResults.set('ext1', 1);
  f.pollResults.set('extRemote', 4);
  await restarted.tick();
  assert.equal(transfers().length, 2);
  assert.deepEqual(restarted.list().items[0].wecom, { state: 'failed', done: 1, failed: 1 });
  restarted.retry(f.seller.id, f.admin.id);
  f.pollResults.set('extRemote', 1);
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(transfers().map(r => r.body.external_userid), [['ext1'], ['extRemote']]);
  const [received] = restarted.details(f.seller.id).unmatched;
  assert.equal(received.state,'done');
  assert.equal(received.reviewKey,undefined);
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

test('管理员修改每日对账时刻，重启保留配置，失败重试保留上次成功时间', async t => {
  const f = fixture(t);
  const original = f.service();
  assert.equal(original.list().settings.reconcileAt, '02:30');
  original.setSettings({ wecomInherit: 'auto', reconcileAt: '03:00' }, f.admin.id);
  assert.throws(() => original.setSettings({ reconcileAt: '24:01' }, f.admin.id), { status: 400 });
  const s = f.service();
  await s.tick();
  assert.equal(s.list().lastReconciledAt, null);
  f.advance(30 * 60000);
  await s.tick();
  assert.equal(f.requests.length, 0);
  f.advance(60000);
  await s.tick();
  const first = new Date(f.now()).toISOString();
  assert.equal(s.list().lastReconciledAt, first);
  f.hidden.add('seller');
  f.advance(86400000);
  await s.tick();
  assert.equal(s.list().reconcileStatus, 'failed');
  assert.equal(s.list().lastReconciledAt, first);
  assert.equal(s.list().lastAttemptAt, new Date(f.now()).toISOString());
  f.hidden.clear();
  f.advance(900000);
  await s.tick();
  assert.equal(s.list().lastReconciledAt, new Date(f.now()).toISOString());
  assert.equal(s.list().settings.wecomInherit, 'auto');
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
  assert.equal(observed.wecomOwnerId, snapshot.wecomOwnerId);
  assert.equal(observed.wecom.memberId, 'wx-seller');
  assert.equal(observed.wecom.transferReview.reason,'manual');
  assert.equal(observed.wecom.pendingInheritance.to,'wx-manager');
  assert.deepEqual(observed.events.map(e => e.type), ['handoff', 'handoff']);
});

test('销售岗位移除后仍对账飞书员工，收到飞书离职证据才停用全公司并启动企微继承', async t => {
  const f = fixture(t), s = f.service();
  f.directory.manage(f.seller.id, f.admin.id, 'disable');
  assert.equal(f.directory.get(f.seller.id).status, 'active');
  assert.equal(f.storage.getCustomer('客户乙').owner_id, f.admin.id);
  f.remove(s, 'wx-seller');
  assert.deepEqual(s.list().items, []);
  assert.equal(f.requests.length, 0);
  f.resigned.add('seller');
  await s.reconcile();
  assert.equal(f.directory.get(f.seller.id).company_departure_source, 'feishu-reconcile');
  assert.equal(f.directory.get(f.seller.id).status, 'disabled');
  assert.equal(f.storage.getCustomer('客户乙').body.events.length, 1);
  const batch = f.storage.doc('office-offboarding').get(f.seller.id);
  assert.equal(batch.groups.find(account => account.userId === 'wx-seller').deleted, true);
  assert.equal(batch.groups.find(account => account.userId === 'wx-seller2').deleted, false);
  assert.equal(f.requests.some(r => r.path.endsWith('/transfer_customer')), false);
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
  assert.equal(f.directory.get(f.seller.id).status, 'active');
  s.feishuEvent(f.event('deleted', { user_id: 'seller' }));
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
  const [a]=s.list().items[0].accounts;
  s.assignAccount(f.seller.id,{...a,mode:'reuse',successorId:f.manager.id},f.admin.id);
  s.verifyAccount(f.manager.id,s.takeoversFor(f.manager.id)[0],{corpId:corp,userId:'wx-seller'});
  s.acceptAccount(f.manager.id,s.takeoversFor(f.manager.id)[0]);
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
  f.remove(s, 'wx-seller');
  s.confirm(f.seller.id, f.admin.id);
  await s.tick();
  assert.equal(pulses.length, 1);
  assert.equal(f.requests.filter(r => r.path.endsWith('/transfer_customer')).length, 1);
  f.advance(10000);
  assert.throws(() => f.directory.manage(f.seller.id, f.admin.id, 'enable'), { status: 409 });
  s.feishuEvent(f.event('updated', { user_id: 'seller', status: { is_resigned: false } },
    { event_id: 'rehired', create_time: String(f.now()) }));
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
  assert.deepEqual(jobs[0].groups[0].contacts.map(c => c.state), ['done', 'review']);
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
  s.feishuEvent(f.event('updated', { user_id: 'seller', status: { is_resigned: false } },
    { event_id: 'rehired', create_time: String(f.now()) }));
  f.directory.bind(f.seller.id, { corpId: corp, userId: 'wx-seller' });
  f.storage.updateCustomer(externalLead, current => ({ ...current, owner: { id: f.seller.id, name: 'seller' } }));
  f.advance(10000);
  s.feishuEvent(f.event('deleted', obj, { event_id: 'second-wx', create_time: String(f.now()) }));
  s.wecomDeleted({ corpId: corp, memberId: 'wx-seller', occurred: f.now() / 1000, id: 'second-delete-wx' });
  f.pollResults.set('ext1', 1);
  f.takeoverTimes.set('ext1', date / 1000);
  await s.tick();
  assert.deepEqual(f.requests.filter(r => r.path.endsWith('/transfer_customer')).map(r => r.body.external_userid),
    [['ext1'], ['ext1']]);
  assert.equal(s.list().items[0].wecom.done, 0);
  f.takeoverTimes.set('ext1', f.now() / 1000);
  await s.tick();
  assert.equal(s.list().items[0].state, 'wecom-done');
});

for (const cause of ['feishu','delete_user','target']) test('撤权抢占待扫码换人单，关闭开关也不阻断 '+cause,t=>{
  const f=fixture(t), service=f.service();
  const env={DSH_SALES_WECOM_SEAT_REASSIGN:'1'};
  const seats=createAccountReassignment({...f,env,tenant:()=>tenant,corp:()=>corp,
    audit:auditPerson,salesRole:p=>p.role});
  const input={userId:'wx-seller',toEmployeeId:f.manager.id};
  const p=seats.prepare(f.admin.id,input);
  const o=seats.authorize(f.admin.id,{id:p.id,version:p.version,clearCustomAlias:false});
  env.DSH_SALES_WECOM_SEAT_REASSIGN='0';
  if(cause==='delete_user') f.remove(service,'wx-seller');
  else assert.ok(service.feishuEvent(f.event('deleted',{user_id:cause==='target'?'manager':'seller'})));
  assert.equal(f.storage.doc('wecom-seat-reassignments').get(o.id).status,'superseded');
  assert.equal(f.storage.doc('wecom-seat-reassignment-receipts').entries().length,0);
  assert.equal(f.directory.get(f.seller.id).status,cause==='feishu'?'disabled':'active');
  if(cause==='target') assert.equal(f.directory.get(f.manager.id).status,'disabled');
  else assert.ok(!f.directory.bindingOwner(corp,'wx-seller'));
  if(cause==='feishu') {
    assert.ok(f.storage.doc('wecom-takeovers').get(JSON.stringify([corp,'wx-seller'])));
    env.DSH_SALES_WECOM_SEAT_REASSIGN='1';
    assert.throws(()=>seats.prepare(f.admin.id,input),{status:409});
  }
});
