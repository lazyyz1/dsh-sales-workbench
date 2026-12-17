import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { ensureMobileSessionIndex } from '../sales-inbox/store/schema.mjs';
import { canReadOwner, canWriteOwner, withBrowserWrite } from '../sales-inbox/core/authorization.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';

const boss = { sessionKind: 'boss_feishu' };
const identity = { name: '销售甲', tenantKey: 'tenant', appId: 'app', openId: 'ou_seller', userId: 'seller' };
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const hour = 3600_000;
function fixture(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-session-'));
  const storage = initializeWorkbench(folder, { log: options.log });
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  assert.equal(storage.readOnly, false);
  let clock = Date.parse('2026-12-07T02:00:00Z');
  const now = () => clock;
  const accounts = createSalesAccounts({ storage, now, office: options.office });
  const { directory } = accounts;
  const { id } = directory.login(identity);
  const mobile = createMobileSessions({ storage, accounts, now, ttlMs: options.ttlMs });
  const streams = activeStreamsFor(storage, now);
  const records = storage.doc('sales-accounts');
  const write = fn => storage.transaction(() => storage.read(fn));
  function bind(userId) {
    const corpId = 'wwTest';
    directory.bind(id, { corpId, userId });
    const bindingId = storage.read(db => db.prepare("SELECT id FROM employee_wecom_accounts WHERE employee_id=? AND user_id=? AND status='active'").get(id, userId).id);
    return { sessionKind: 'sales_wecom', bindingId, corpId, userId };
  }
  const pcLogin = () => accounts.loginCompanyFeishu(identity, identity).headers.get('set-cookie');
  const pcSession = cookie => accounts.teamSession(cookie, identity.appId, identity.tenantKey);
  function stream(token, customerId) {
    const { session } = mobile.verify(token);
    const handle = streams.register({ ...session, personId: id, customerId });
    t.after(handle.release);
    return handle.signal;
  }
  return { id, storage, directory, accounts, mobile, streams, stream, records, bind, write, pcLogin, pcSession,
    now, advance: ms => { clock += ms; } };
}

test('签发 32 字节随机 token，只存哈希，使用 PC actor 并在写入前复核；过期及幂等登出', t => {
  const f = fixture(t);
  const binding = f.bind('one');
  const first = f.mobile.issue(f.id, { sessionKind: 'sales_wecom', bindingId: binding.bindingId });
  assert.match(first.token, /^dsh_m_[A-Za-z0-9_-]{43}$/);
  assert.equal(first.expiresAt, f.now() + 12 * hour);
  const { person, session, actor } = f.mobile.verify(first.token);
  assert.equal(person.id, f.id);
  assert.deepEqual(session, { ...binding, tokenHash: tokenHash(first.token), credentialEpoch: 0, salesEpoch: 0,
    issuedAt: f.now(), expiresAt: first.expiresAt });
  assert.deepEqual(f.records.get(f.id), { mobileSessions: [session] });
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM documents WHERE instr(body,?)>0').get(first.token).n), 0);
  assert.equal(actor.realActorId, f.id);
  assert.equal(actor.tenantId, identity.tenantKey);
  assert.equal(canReadOwner(actor, 'other'), false);
  assert.ok(canWriteOwner(actor, f.id));
  assert.equal(actor.assertCurrent(), f.id);
  withBrowserWrite(actor, () => f.storage.doc('test').set('ok', true));
  const signal = f.stream(first.token);
  f.mobile.revoke(first.token);
  f.mobile.revoke(first.token);
  assert.ok(signal.aborted);
  assert.throws(() => actor.assertCurrent(), { status: 401, code: 'MOBILE_SESSION_INVALID' });
  for (const token of ['', null, session.tokenHash, 'dsh_m_' + 'x'.repeat(43)]) {
    assert.throws(() => f.mobile.verify(token), { status: 401, code: 'MOBILE_SESSION_INVALID' });
  }
  const second = f.mobile.issue(f.id, binding);
  f.advance(12 * hour);
  assert.throws(() => f.mobile.verify(second.token), { status: 401, code: 'MOBILE_SESSION_EXPIRED' });
});

test('PC 登录、续期、切换视图、登出和手机签发、登出只更新各自的会话', t => {
  const f = fixture(t);
  const binding = f.bind('one');
  f.directory.manage(f.id, f.id, 'role', 'admin');
  f.records.set(f.id, { custom: { keep: true } });
  const first = f.mobile.issue(f.id, binding);
  const mobileBefore = f.records.get(f.id).mobileSessions;
  const cookie = f.pcLogin();
  const pcBefore = f.records.get(f.id).sessions;
  assert.deepEqual(f.records.get(f.id).mobileSessions, mobileBefore);
  const second = f.mobile.issue(f.id, binding);
  assert.deepEqual(f.records.get(f.id).sessions, pcBefore);
  f.mobile.revoke(second.token);
  assert.deepEqual(f.records.get(f.id).sessions, pcBefore);
  f.advance(hour);
  f.accounts.setSalesView(f.pcSession(cookie), true);
  const pc = f.pcSession(cookie);
  assert.ok(f.records.get(f.id).sessions[0].until > pcBefore[0].until);
  assert.equal(pc.salesView, true);
  assert.deepEqual(f.records.get(f.id).mobileSessions, mobileBefore);
  f.accounts.logout(pc);
  assert.equal(f.pcSession(cookie), null);
  assert.deepEqual(f.records.get(f.id), { custom: { keep: true }, mobileSessions: mobileBefore, sessions: [] });
  assert.equal(f.mobile.verify(first.token).person.id, f.id);
});

test('每人跨设备最多 8 条，签发时淘汰最早和过期 token 并断开相应流', t => {
  const f = fixture(t, { ttlMs: 100 });
  const b = f.bind('one');
  const first = f.mobile.issue(f.id, b);
  const oldest = f.stream(first.token);
  for (let i = 0; i < 7; i++) f.mobile.issue(f.id, b);
  const last = f.mobile.issue(f.id, b);
  assert.equal(oldest.reason, 'MOBILE_SESSION_EVICTED');
  assert.throws(() => f.mobile.verify(first.token), { status: 401 });
  assert.equal(f.records.get(f.id).mobileSessions.length, 8);
  const expires = f.stream(last.token);
  f.advance(100);
  f.mobile.issue(f.id, b);
  assert.equal(expires.reason, 'MOBILE_SESSION_EXPIRED');
  assert.equal(f.records.get(f.id).mobileSessions.length, 1);
});

test('旧文档回填、重复迁移、增改删触发器，两个索引与其他命名空间隔离', t => {
  const f = fixture(t);
  f.storage.open();
  const db = f.storage.read(db => db);
  db.exec(`DROP TRIGGER mobile_session_insert; DROP TRIGGER mobile_session_update; DROP TRIGGER mobile_session_delete;
    DROP TABLE mobile_session_index; DROP TABLE mobile_session_denials; DELETE FROM workbench_migrations WHERE name='mobile-session-index-v1'`);
  const row = { sessions: [{ key: 'pc' }], mobileSessions: [{ tokenHash: 'historical', bindingId: 9 }] };
  f.records.set('old', row);
  f.storage.doc('other').set('x', row);
  ensureMobileSessionIndex(db);
  ensureMobileSessionIndex(db);
  const rows = () => db.prepare('SELECT * FROM mobile_session_index ORDER BY person_id').all().map(r => ({ ...r }));
  assert.deepEqual(rows(), [{ token_hash: 'historical', person_id: 'old', binding_id: 9 }]);
  f.records.set('new', { mobileSessions: [{ tokenHash: 'inserted', bindingId: null }] });
  f.records.set('old', { ...row, mobileSessions: [{ tokenHash: 'updated', bindingId: 10 }] });
  assert.deepEqual(rows(), [{ token_hash: 'inserted', person_id: 'new', binding_id: null },
    { token_hash: 'updated', person_id: 'old', binding_id: 10 }]);
  assert.deepEqual(db.prepare('SELECT session_key FROM sales_session_index').all().map(r => r.session_key), ['pc']);
  f.records.delete('old');
  db.prepare("UPDATE documents SET namespace='archived' WHERE namespace='sales-accounts' AND key='new'").run();
  assert.deepEqual(rows(), []);
});

test('签发核对绑定身份，verify 每次复核在职、销售岗位、两个版本和企微行', t => {
  const f = fixture(t);
  const b = f.bind('one');
  const token = f.mobile.issue(f.id, b).token;
  const pair = f.mobile.issue(f.id, { sessionKind: 'sales_wecom', corpId: b.corpId, userId: b.userId });
  assert.equal(f.mobile.verify(pair.token).session.bindingId, b.bindingId);
  const other = f.directory.login({ ...identity, userId: 'other', openId: 'ou_other' });
  for (const [id, options] of [[other.id, b], [f.id, { ...b, corpId: 'other' }], [f.id, { ...b, userId: 'other' }]]) {
    assert.throws(() => f.mobile.issue(id, options), { status: 403, code: 'MOBILE_BINDING_REVOKED' });
  }
  const cases = [
    ["UPDATE people SET status='disabled' WHERE id=?", f.id, 'MOBILE_PERSON_INACTIVE'],
    ['UPDATE people SET sales_removed=1 WHERE id=?', f.id, 'MOBILE_SALES_REVOKED'],
    ['UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?', f.id, 'MOBILE_SALES_REVOKED'],
    [`INSERT INTO people_events(person_id,type,at,detail) VALUES (?,'role','now','{"credentialsRevoked":true}')`, f.id, 'MOBILE_CREDENTIAL_REVOKED'],
    ["UPDATE employee_wecom_accounts SET binding_status='pending-verify' WHERE id=?", b.bindingId, 'MOBILE_BINDING_REVOKED'],
    ["UPDATE employee_wecom_accounts SET corp_id='another' WHERE id=?", b.bindingId, 'MOBILE_BINDING_REVOKED'],
    ["UPDATE employee_wecom_accounts SET user_id='another' WHERE id=?", b.bindingId, 'MOBILE_BINDING_REVOKED'],
    ["UPDATE employee_wecom_accounts SET status='unbound' WHERE id=?", b.bindingId, 'MOBILE_BINDING_REVOKED'],
  ];
  for (const [sql, param, code] of cases) {
    assert.throws(() => f.write(db => {
      db.prepare(sql).run(param);
      assert.throws(() => f.mobile.verify(token), { status: 403, code });
      throw new Error('rollback');
    }), /rollback/);
  }
  assert.equal(f.mobile.verify(token).actor.realActorId, f.id);
});

for (const action of ['自助解绑', '管理员解绑', '管理员换绑', '删除通讯录账号', '验证降级']) {
  test(action + '只撤销该绑定的手机会话和流', t => {
    const f = fixture(t);
    const a = f.bind('one'), b = f.bind('two');
    const first = f.mobile.issue(f.id, a), second = f.mobile.issue(f.id, b);
    const lost = f.stream(first.token), kept = f.stream(second.token);
    const pc = f.pcLogin();
    if (action === '自助解绑') f.directory.unbindWecom(f.id, a.userId, a.corpId);
    if (action === '管理员解绑') f.directory.manage(f.id, f.id, 'unbind');
    if (action === '管理员换绑') f.directory.bind(f.id, { corpId: a.corpId, userId: 'new' }, { admin: true });
    if (action === '删除通讯录账号') f.directory.removeDirectoryAccount(f.id, a.corpId, a.userId, 'event');
    if (action === '验证降级') f.directory.setBindingStatus(f.id, f.id, 'mismatch');
    assert.deepEqual(f.records.get(f.id).mobileSessions.map(s => s.bindingId), [b.bindingId]);
    assert.throws(() => f.mobile.verify(first.token), { status: 403, code: 'MOBILE_BINDING_REVOKED' });
    assert.equal(f.mobile.verify(second.token).session.bindingId, b.bindingId);
    assert.ok(lost.aborted);
    assert.equal(kept.aborted, false);
    assert.equal(Boolean(f.pcSession(pc)), !action.startsWith('管理员'));
  });
}

test('飞书手机看板使用当前销售看板权限，无绑定也可签发；配置撤销、人事和普通销售均被拒绝', t => {
  const office = { employeeRoles: {} };
  const f = fixture(t, { office });
  const denied = { status: 403, code: 'MOBILE_BOARD_FORBIDDEN' };
  assert.throws(() => f.mobile.issue(f.id, boss), denied);
  office.employeeRoles[f.id] = { boss: 'boss' };
  const signed = f.mobile.issue(f.id, boss);
  const { session, actor } = f.mobile.verify(signed.token);
  assert.equal(session.bindingId, null);
  assert.ok(canReadOwner(actor, 'another'));
  office.employeeRoles[f.id].boss = 'hr';
  assert.throws(() => f.mobile.verify(signed.token), denied);
  assert.throws(() => actor.assertCurrent(), denied);
  delete office.employeeRoles[f.id];
  f.directory.manage(f.id, f.id, 'role', 'manager');
  assert.throws(() => f.mobile.issue(f.id, boss), denied);
  office.employeeRoles[f.id] = { boss: 'boss' };
  const manager = f.mobile.issue(f.id, boss);
  const active = f.stream(manager.token);
  f.directory.manage(f.id, f.id, 'role', 'sales');
  assert.throws(() => f.mobile.verify(manager.token), { status: 403, code: 'MOBILE_ACCESS_REVOKED' });
  assert.ok(active.aborted);
  assert.deepEqual(f.records.get(f.id).mobileSessions, []);
});

test('显式团队角色沿用 PC 的 TEAM 范围；角色重设同时撤销 PC 和手机', t => {
  const f = fixture(t);
  const b = f.bind('one');
  const teammate = f.directory.login({ ...identity, userId: 'other', openId: 'ou_other' });
  f.write(db => {
    const set = db.prepare('INSERT INTO people_access VALUES (?,?,?)');
    set.run(f.id, '["sales_manager"]', '["east"]');
    set.run(teammate.id, '["sales_rep"]', '["east"]');
  });
  const cookie = f.pcLogin();
  const s = f.mobile.issue(f.id, b);
  const { actor } = f.mobile.verify(s.token);
  assert.equal(actor.dataScope, 'TEAM');
  assert.equal(canWriteOwner(actor, teammate.id), false);
  assert.equal(canReadOwner(actor, 'outside'), false);
  const signal = f.stream(s.token);
  f.directory.manage(f.id, f.id, 'role', 'sales');
  assert.equal(f.pcSession(cookie), null);
  assert.ok(signal.aborted);
  assert.throws(() => actor.assertCurrent(), { status: 403 });
});

for (const action of ['移出销售', '飞书离职', '指定绑定撤权', '全员凭据撤销', '主动登出']) {
  test(action + '外层回滚保留会话与流，外层提交后才断流', t => {
    const f = fixture(t);
    const b = f.bind('one');
    const s = f.mobile.issue(f.id, b), signal = f.stream(s.token);
    const revoke = () => {
      if (action === '移出销售') f.directory.manage(f.id, f.id, 'disable');
      if (action === '飞书离职') f.directory.offboard(f.id, null, 'offboarding-revoke', { source: 'feishu-event' });
      if (action === '指定绑定撤权') f.mobile.revokePerson(f.id, { bindingId: b.bindingId });
      if (action === '全员凭据撤销') f.mobile.revokePerson(f.id);
      if (action === '主动登出') f.mobile.revoke(s.token);
      assert.equal(signal.aborted, false);
      assert.equal(f.records.get(f.id)?.mobileSessions?.length ?? 0, 0);
    };
    assert.throws(() => f.storage.transaction(() => { revoke(); throw new Error('rollback'); }), /rollback/);
    assert.equal(signal.aborted, false);
    assert.equal(f.mobile.verify(s.token).person.id, f.id);
    f.storage.transaction(revoke);
    assert.ok(signal.aborted);
    assert.throws(() => f.mobile.verify(s.token), { status: action === '主动登出' ? 401 : 403 });
  });
}

test('afterCommit 的顺序、提交可见性、嵌套与回滚；按客户筛流和幂等 release', t => {
  const { storage, streams, records, id } = fixture(t);
  const calls = [];
  storage.afterCommit(() => calls.push('outside'));
  storage.transaction(() => {
    storage.afterCommit(() => calls.push(records.get(id).saved));
    storage.transaction(() => storage.afterCommit(() => calls.push('nested')));
    storage.afterCommit(() => calls.push('last'));
    records.set(id, { saved: 'committed' });
    assert.deepEqual(calls, ['outside']);
  });
  assert.deepEqual(calls, ['outside', 'committed', 'nested', 'last']);
  assert.throws(() => storage.transaction(() => storage.transaction(() => {
    storage.afterCommit(() => calls.push('rolled back'));
    throw Error('rollback');
  })), /rollback/);
  assert.equal(calls.length, 4);
  // 内层共用外层事务。捕获内层异常后，外层提交仍执行已登记的回调。
  storage.transaction(() => {
    assert.throws(() => storage.transaction(() => {
      storage.afterCommit(() => calls.push('outer committed'));
      throw Error('caught');
    }), /caught/);
  });
  assert.equal(calls.at(-1), 'outer committed');
  const register = customerId => streams.register({ personId: id, tokenHash: 'hash', customerId });
  const one = register('one'), two = register('two'), released = register('one');
  released.release();
  released.release();
  streams.abort({ personId: id, customerId: 'one' }, 'transfer');
  assert.equal(one.signal.reason, 'transfer');
  assert.equal(two.signal.aborted, false);
  assert.equal(released.signal.aborted, false);
  assert.equal(streams.register({ personId: id, tokenHash: 'expired', expiresAt: 0 }).signal.reason, 'MOBILE_SESSION_EXPIRED');
  two.release();
});

test('提交后回调抛错时记日志，继续执行后续回调并返回事务结果', t => {
  const logs = [];
  const { storage, records, id } = fixture(t, { log: (...args) => logs.push(args) });
  const error = new Error('回调失败');
  const calls = [];
  const result = storage.transaction(() => {
    records.set(id, { saved: true });
    storage.afterCommit(() => { throw error; });
    storage.afterCommit(() => calls.push(records.get(id).saved));
    return 'committed';
  });
  assert.equal(result, 'committed');
  assert.deepEqual(logs, [['[sales-inbox] 提交后回调失败', error]]);
  assert.deepEqual(calls, [true]);
});

test('SQLite 在 COMMIT 检查延迟外键失败，撤权数据和待断流回调一起回滚', t => {
  const f = fixture(t);
  const signed = f.mobile.issue(f.id, f.bind('one'));
  const signal = f.stream(signed.token);
  assert.throws(() => f.write(db => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    f.mobile.revoke(signed.token);
    db.exec(`INSERT INTO people_access VALUES ('P-missing','[]','[]')`);
    assert.equal(signal.aborted, false);
  }), /FOREIGN KEY/i);
  assert.equal(f.mobile.verify(signed.token).person.id, f.id);
  assert.equal(signal.aborted, false);
  f.mobile.revoke(signed.token);
  assert.equal(signal.reason, 'MOBILE_LOGOUT');
});
