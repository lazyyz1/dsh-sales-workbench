import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import test from 'node:test';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createWeComLogin } from '../sales-inbox/sales-wecom-login.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { scanFixture } from './fixtures/claim-m1.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';

const tenant = 'one-tenant', corp = 'wwSales';
const account = userId => ({ corpId: corp, userId, name: '接待' + userId });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'single-reception-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let clock = Date.parse('2026-12-24T01:00:00Z');
  const now = () => clock;
  const office = { employeeRoles: {}, salesGovernance: { tenantKey: tenant },
    singleReception: { enabled: true, employeeIds: [] } };
  const accounts = createSalesAccounts({ storage, office, now, tenantKey: () => tenant,
    claimDatabase: () => scanFixture(folder, corp, { first: ['one', 'two'] }, now) });
  const d = accounts.directory;
  const identity = userId => ({ appId: 'app', tenantKey: tenant, openId: 'ou_' + userId, name: '内部' + userId, userId });
  function add(userId, sales = 'sales') {
    const { id } = d.login(identity(userId), null, { unassigned: true });
    office.employeeRoles[id] = { sales };
    return id;
  }
  const a = add('sellerA'), b = add('sellerB'), admin = add('admin', 'admin');
  const pilot = (...ids) => office.singleReception.employeeIds.push(...ids);
  const login = id => {
    const auth = identity(d.get(id).feishu_user_id);
    const cookie = accounts.loginCompanyFeishu(auth, auth).headers.get('set-cookie').split(';')[0];
    return { cookie, session: accounts.teamSession(cookie, auth.appId, tenant) };
  };
  const insert = (externalId, owner, memberId = 'first') => {
    const id = weComCustomerId(corp, externalId);
    storage.insertCustomer({ id, owner: { id: owner }, tenantKey: tenant, enteredAt: new Date(now()).toISOString(),
      events: [], wecom: { corpId: corp, memberId, externalId }, crmV2: { contactRestricted: externalId === 'two' } });
    return id;
  };
  return { a, b, admin, storage, folder, d, office, accounts, now, advance: ms => clock += ms, pilot, login, insert };
}

test('一人一号：重复扫码不重建任期，第二号和其他员工抢占均拒绝且不透露姓名', t => {
  const { a, b, d, pilot, advance } = fixture(t);
  pilot(a, b);
  d.bind(a, account('first'));
  const original = d.wecomAccounts(a);
  advance(200);
  d.bind(a, account('first'));
  assert.throws(() => d.bind(a, account('second')), { status: 409 });
  assert.throws(() => d.bind(b, account('first')), e => e.status === 409 && !e.message.includes('内部sellerA'));
  assert.deepEqual(d.wecomAccounts(a), original);
  assert.deepEqual(d.wecomAccounts(b), []);
});

test('试点一人一号：管理员代绑、手选、解绑、旧主号入口均不能替代本人扫码', t => {
  const { a, admin, d, pilot, office } = fixture(t);
  pilot(a);
  assert.throws(() => d.bind(a, account('first'), { admin: true, actorId: admin }), { status: 403 });
  assert.throws(() => d.bind(a, account('first'), { bindingStatus: 'pending-verify' }), { status: 403 });
  d.bind(a, account('first'));
  for (const op of [() => d.primaryWecom(a, 'first', corp), () => d.unbindWecom(a, 'first', corp),
    () => d.manage(a, admin, 'unbind'), () => d.bind(a, account('other'), { admin: true, actorId: admin })]) {
    assert.throws(op, { status: 403 });
  }
  assert.deepEqual(d.wecomAccounts(a).map(r => r.userId), ['first']);
  office.singleReception.enabled = false;
  d.bind(a, account('other'));
  d.primaryWecom(a, 'other', corp);
  assert.equal(d.wecomAccounts(a)[0].userId, 'other');
});

test('试点一人一号：接管锁、销售资格撤回，以及多号冲突均阻断写入', t => {
  const { a, b, d, storage, pilot, office } = fixture(t);
  d.bind(a, account('first'));
  d.bind(a, account('second'));
  pilot(a, b);
  assert.throws(() => d.bind(a, account('first')), { status: 409 });
  storage.doc('wecom-takeovers').set(JSON.stringify([corp, 'reserved']), { tenant, takeoverId: 'pending' });
  assert.throws(() => d.bind(b, account('reserved')), { status: 409 });
  delete office.employeeRoles[b];
  assert.throws(() => d.bind(b, account('free')), { status: 403 });
  assert.equal(d.wecomAccounts(a).length, 2);
  assert.equal(d.wecomAccounts(b).length, 0);
});

test('试点认领：核验不带走历史，旧整号与空选被拒，仅选定客户变更且可幂等重试', t => {
  const { a, admin, d, storage, pilot, insert } = fixture(t);
  pilot(a);
  const slot = d.leadOwner(corp, 'first', '接待');
  const one = insert('one', slot.id), two = insert('two', slot.id);
  d.bind(a, account('first'));
  const args = [corp, 'first', a, admin];
  assert.equal(storage.getCustomer(one).owner_id, slot.id);
  assert.throws(() => d.previewClaim(...args, false), { status: 400 });
  const { preview, choices } = d.previewClaim(...args, true);
  assert.equal(choices.length, 2);
  const choice = choices.find(c => c.suffix === one.slice(-8));
  assert.equal(choice.inPool, true);
  assert.equal(choice.restricted, false);
  assert.equal(choices.find(c => c.suffix === two.slice(-8)).restricted, true);
  assert.equal(choice.enteredAt, storage.getCustomer(one).body.enteredAt);
  assert.throws(() => d.assignUnclaimed(...args, preview), { status: 400 });
  assert.throws(() => d.assignUnclaimed(...args, preview, []), { status: 400 });
  for (let n = 0; n < 2; ++n) assert.equal(d.assignUnclaimed(...args, preview, [choice.key]).transferred, 1);
  assert.equal(storage.getCustomer(one).owner_id, a);
  assert.equal(storage.getCustomer(two).owner_id, slot.id);
});

test('多号调整：保留指定扫码号，撤旧号会话并保留原客户、绑定时段、档案及审计', t => {
  const { a, b, admin, d, pilot, insert, accounts, storage, advance, now } = fixture(t);
  d.bind(a, account('first'), { admin: true, actorId: admin });
  d.bind(a, account('second'));
  const card = insert('one', a);
  storage.doc('customer-followup-bindings').set(card + '|file', { owner: a });
  const before = storage.getCustomer(card);
  const mobile = createMobileSessions({ storage, accounts, now });
  const token = userId => mobile.issue(a, { sessionKind: 'sales_wecom', corpId: corp, userId }).token;
  const old = token('first'), kept = token('second');
  const started = d.wecomAccounts(a).map(x => x.boundAt);
  pilot(a);
  assert.throws(() => d.previewReception(a, b, corp, 'second'), { status: 403 });
  assert.throws(() => d.previewReception(a, a, corp, 'second'), { status: 403 });
  assert.throws(() => d.previewReception(a, admin, corp, 'first'), { status: 409 });
  assert.throws(() => d.previewReception(a, admin, corp), { status: 400 });
  const args = [a, admin, corp, 'second'];
  const view = d.previewReception(...args);
  assert.equal(view.retireCount, 1);
  assert.equal(view.customers, 1);
  assert.equal(view.archives, 1);
  assert.equal(view.blocked, false);
  advance(1000);
  assert.throws(() => d.confirmReception(...args, view.preview, ''), { status: 400 });
  assert.throws(() => d.confirmReception(a, admin, corp, null, view.preview, '范围不同'), { status: 409 });
  assert.deepEqual(d.confirmReception(...args, view.preview, '本人已核实旧号停用'),
    { ok: true, retired: 1, customers: 1, archives: 1 });
  assert.equal(accounts.receptionState(d.get(a)), 'ready');
  assert.throws(() => mobile.verify(old), { code: 'MOBILE_BINDING_REVOKED' });
  assert.equal(mobile.verify(kept).person.id, a);
  assert.deepEqual(storage.getCustomer(card), before);
  assert.deepEqual(storage.doc('customer-followup-bindings').get(card + '|file'), { owner: a });
  const current = d.wecomAccounts(a, { includeUnbound: true });
  assert.equal(current[0].userId, 'second');
  assert.equal(current[0].primary, true);
  assert.equal(current[0].boundAt, started[1]);
  assert.equal(current[1].status, 'unbound');
  assert.equal(current[1].boundAt, started[0]);
  assert.equal(current[1].unboundAt, new Date(now()).toISOString());
  assert.equal(storage.read(db => db.prepare("SELECT actor_id FROM people_events WHERE type='reception-retire'").get().actor_id), admin);
  assert.throws(() => d.confirmReception(...args, view.preview, '重复提交'), { status: 409 });
});

test('接待号调整：过期、版本变化、接管中、超管失权均不更改原关系', t => {
  const { a, admin, d, pilot, insert, storage, advance, office } = fixture(t);
  d.bind(a, account('first'));
  pilot(a);
  const args = [a, admin, corp, null];
  const initial = d.previewReception(...args);
  advance(300000);
  assert.throws(() => d.confirmReception(...args, initial.preview, '超时'), { status: 409 });
  const updated = d.previewReception(...args);
  insert('one', a);
  assert.throws(() => d.confirmReception(...args, updated.preview, '新增客户'), { status: 409 });
  const last = d.previewReception(...args);
  const key = JSON.stringify([corp, 'first']);
  storage.doc('wecom-takeovers').set(key, { tenant, takeoverId: 'pending' });
  assert.throws(() => d.confirmReception(...args, last.preview, '进入接管'), { status: 409 });
  storage.doc('wecom-takeovers').delete(key);
  delete office.employeeRoles[admin];
  assert.throws(() => d.confirmReception(...args, last.preview, '已失权'), { status: 403 });
  assert.equal(d.bindingOwner(corp, 'first').id, a);
});

test('接待号调整：军师记录或截图在途时阻断暂停，不删除历史', t => {
  const { a, admin, d, storage, pilot, now } = fixture(t);
  pilot(a);
  d.bind(a, account('first'));
  const args = [a, admin, corp, null];
  const first = d.previewReception(...args);
  storage.transaction(() => storage.read(db => {
    const id = db.prepare("SELECT id FROM employee_wecom_accounts WHERE employee_id=?").get(a).id;
    db.prepare(`INSERT INTO coach_chat_turns(scope,person_id,binding_id,conversation_id,request_key,input_hash,at,body)
      VALUES ('test',?,?,'c','r','h',?,'{}')`).run(a, id, now());
    db.exec(`CREATE TABLE IF NOT EXISTS screenshot_jobs(batch_id TEXT PRIMARY KEY,person_id TEXT,binding_id TEXT,state TEXT)`);
    db.prepare("INSERT INTO screenshot_jobs(batch_id,person_id,binding_id,state) VALUES ('job',?,?,'running')").run(a, String(id));
  }));
  assert.throws(() => d.confirmReception(...args, first.preview, '未确认影响'), { status: 409 });
  const view = d.previewReception(...args);
  assert.equal(view.coachTurns, 1);
  assert.equal(view.pendingScreenshots, 1);
  assert.equal(view.blocked, true);
  assert.throws(() => d.confirmReception(...args, view.preview, '仍有影响'), /军师记录/);
  assert.equal(d.bindingOwner(corp, 'first').id, a);
  assert.equal(storage.read(db => db.prepare("SELECT count(*) n FROM coach_chat_turns").get().n), 1);
});

function scanner(f) {
  const cfg = { enabled: true, corpId: corp, agentId: '123456', secret: 'test', redirectUrl: 'https://test.invalid/sales/wecom-return' };
  const wx = createWeComLogin({ accounts: f.accounts, getConfig: () => cfg, now: f.now, fetchImpl: async url => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'test', expires_in: 7200 });
    if (url.pathname.endsWith('/getuserinfo')) return Response.json({ errcode: 0, userid: url.searchParams.get('code') });
    if (url.pathname.endsWith('/user/get')) return Response.json({ errcode: 0, userid: url.searchParams.get('userid'), status: 1 });
    throw Error('不应读取通讯录');
  } });
  const office = 'https://office.invalid';
  async function scan({ session, cookie }, member) {
    const start = wx.begin(session, office);
    const proof = start.headers.get('set-cookie').split(';')[0];
    const uri = new URL((await start.json()).url);
    const cb = new URL(cfg.redirectUrl);
    cb.search = new URLSearchParams({ state: uri.searchParams.get('state'), code: member });
    const finish = (await wx.officeCallback(cb)).headers.get('location');
    return async (current = cookie) => {
      const res = await wx.officeFinish(new Request(finish, { headers: { cookie: current + '; ' + proof } }),
        id => Boolean(f.accounts.officeRolesFor(f.d.get(id)).sales),
        cookies => f.accounts.teamSession(cookies, 'app', tenant));
      return new URL(res.headers.get('location')).searchParams.get('result');
    };
  }
  return { wx, cfg, scan };
}

test('试点电脑扫码：关闭手工入口，登录员工或配置变化及过期票不可用，首次成功后直达', async t => {
  const f = fixture(t);
  const { a, b, pilot, login, advance, d, accounts } = f;
  pilot(a);
  const { wx, scan, cfg } = scanner(f);
  const caller = login(a);
  assert.equal(wx.status(caller.session).selectionEnabled, false);
  await assert.rejects(wx.members(caller.session), { status: 403 });
  await assert.rejects(wx.select(caller.session, 'first'), { status: 403 });
  assert.equal(wx.begin(caller.session).status, 403);
  assert.equal(wx.confirm(caller.session).status, 403);
  assert.equal(await (await scan(caller, 'first'))(login(b).cookie), 'error');
  const changed = await scan(caller, 'first');
  cfg.agentId = '678901';
  assert.equal(await changed(), 'error');
  const expired = await scan(caller, 'first');
  advance(300001);
  assert.equal(await expired(), 'error');
  assert.equal(accounts.receptionState(d.get(a)), 'missing');
  const finish = await scan(caller, 'first');
  assert.equal(await finish(), 'ok');
  assert.equal(await finish(), 'error');
  assert.equal(accounts.receptionState(d.get(a)), 'ready');
  assert.equal(d.wecomAccounts(a).length, 1);
});

test('首次核验期间旧任期已被超管暂停，迟到回执不能复活旧号', async t => {
  const f = fixture(t);
  const { a, admin, d, pilot, login, accounts } = f;
  pilot(a);
  const { scan } = scanner(f);
  const caller = login(a);
  const late = await scan(caller, 'first');
  d.bind(a, account('first'));
  const args = [a, admin, corp, null];
  const { preview } = d.previewReception(...args);
  d.confirmReception(...args, preview, '员工核实后暂停原号');
  assert.equal(accounts.receptionState(d.get(a)), 'missing');
  assert.equal(await late(), 'error');
  assert.equal(d.wecomAccounts(a).length, 0);
  assert.equal(await (await scan(caller, 'second'))(), 'ok');
  assert.equal(d.bindingOwner(corp, 'second').id, a);
});

test('并发核验：两个独立连接争同一号或同一员工同时扫两号时只允许一笔写入', async t => {
  for (const samePerson of [true, false]) {
    const { a, b, d, folder, office, pilot } = fixture(t);
    pilot(a, b);
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const workers = [[a, 'first'], samePerson ? [a, 'second'] : [b, 'first']].map(([id, userId]) =>
      new Worker(`
        import { parentPort, workerData } from 'node:worker_threads';
        import { createWorkbench } from ${JSON.stringify(new URL('../sales-inbox/store/index.mjs', import.meta.url).href)};
        import { createPeople } from ${JSON.stringify(new URL('../sales-inbox/people.mjs', import.meta.url).href)};
        const { folder, office, gate, id, member } = workerData;
        const storage = createWorkbench(folder, null, { sqlite: true });
        const d = createPeople(storage, Date.now, office, null, () => office.salesGovernance.tenantKey);
        parentPort.postMessage('ready');
        Atomics.wait(gate, 0, 0, 30000);
        let result = 200;
        try { d.bind(id, member); } catch (error) {
          if (error.status !== 409) throw error;
          result = error.status;
        }
        storage.close();
        parentPort.postMessage(result);
      `, { eval: true, workerData:{ folder, office, gate, id, member:account(userId) } }));
    try {
      await Promise.all(workers.map(worker => once(worker, 'message')));
      const done = workers.map(worker => once(worker, 'message'));
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0);
      assert.deepEqual((await Promise.all(done)).flat().sort(), [200, 409]);
      assert.equal([...d.wecomAccounts(a), ...d.wecomAccounts(b)].length, 1);
    } finally {
      await Promise.all(workers.map(worker => worker.terminate()));
    }
  }
});

test('原号接管：试点不能接第二号，冲突保留接管锁和客户，完成独立核对后才可接管', t => {
  const { a, b, admin, d, accounts, storage, now, pilot, insert } = fixture(t);
  pilot(a, b);
  d.bind(a, account('first'));
  d.bind(b, account('second'));
  const id = insert('one', a);
  const service = createOffboarding({ storage, accounts, settings: { get: () => null }, now,
    tenant: () => tenant, appId: () => 'app', rolesFor: p => accounts.officeRolesFor(p), platforms: {} });
  service.feishuEvent({ header: { tenant_key: tenant, app_id: 'app', event_id: 'leave', event_type: 'contact.user.deleted_v3' },
    event: { object: { user_id: 'sellerA' } } });
  const task = service.list().items[0].accounts[0];
  service.assignAccount(a, { id: task.id, version: task.version, successorId: b, mode: 'reuse' }, admin);
  service.verifyAccount(b, service.takeoversFor(b)[0], account('first'));
  const first = service.takeoversFor(b)[0];
  assert.throws(() => service.acceptAccount(b, first), { status: 409 });
  assert.equal(storage.getCustomer(id).owner_id, a);
  assert.equal(d.bindingOwner(corp, 'first'), undefined);
  assert.throws(() => d.bind(admin, account('first')), { status: 409 });
  const pause = [b, admin, corp, null];
  d.confirmReception(...pause, d.previewReception(...pause).preview, '现场核对旧号停用');
  assert.equal(service.takeoversFor(b)[0].verified, false);
  assert.throws(() => service.acceptAccount(b, first), { status: 409 });
  service.verifyAccount(b, service.takeoversFor(b)[0], account('first'));
  const current = service.takeoversFor(b)[0];
  assert.throws(() => service.acceptAccount(b, first), { status: 409 });
  assert.equal(service.acceptAccount(b, current).transferred, 1);
  assert.equal(storage.getCustomer(id).owner_id, b);
  assert.equal(d.wecomAccounts(b).length, 1);
  assert.equal(accounts.receptionState(d.get(b)), 'ready');
});

test('受保护回退：不重新开放旧版写入、整号认领和迟到回执，但保留紧急离职撤权', async t => {
  const f = fixture(t);
  const { a, b, admin, d, pilot, login, accounts, office } = f;
  pilot(a, b);
  d.bind(a, account('first'));
  const { wx, scan } = scanner(f);
  const caller = login(b);
  const late = await scan(caller, 'second');
  Object.assign(office.singleReception, { enabled: false, guardOnly: true });
  assert.equal(accounts.receptionState(d.get(a)), 'disabled');
  assert.equal(await late(), 'error');
  assert.equal(wx.begin(caller.session, 'https://office.invalid').status, 403);
  await assert.rejects(wx.members(caller.session), { status: 403 });
  assert.throws(() => d.bind(b, account('second')), { status: 403 });
  assert.throws(() => d.bind(a, account('second'), { admin: true, actorId: admin }), { status: 403 });
  assert.throws(() => d.primaryWecom(a, 'first', corp), { status: 403 });
  assert.throws(() => d.manage(a, admin, 'unbind'), { status: 403 });
  assert.throws(() => d.assignUnclaimed(corp, 'first', a, admin, '123.' + '0'.repeat(64)), { status: 400 });
  assert.equal(d.bindingOwner(corp, 'first').id, a);
  d.offboard(a, null, 'offboarding-revoke', { source: 'feishu-event' });
  assert.equal(d.get(a).status, 'disabled');
  assert.equal(d.bindingOwner(corp, 'first'), undefined);
});
