import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeWorkbench, createWorkbench } from '../sales-inbox/store/index.mjs';
import { ensureManualTableDeletionSchema } from '../sales-inbox/store/manual-table-deletions.mjs';
import { clearManualCustomerData } from '../sales-inbox/store/manual-customer-data.mjs';
import { createAiTableFill, fingerprintTarget } from '../sales-inbox/ai-table-fill.mjs';
import { manualCustomers } from '../sales-inbox/modules/mobile-api/manual-customers.mjs';
import { createManualCustomerNotices } from '../sales-inbox/manual-customer-notices.mjs';
import { manualCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';

const success = { code: 0, data: { deleted: true } };
const page = items => ({ data: { items, has_more: false } });
const remote = (id, record_id = 'rec1') => ({ record_id, fields: { 编号: [{ text: id }], 客户: '同名' } });

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'manual-delete-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  const second = createWorkbench(folder, null, { sqlite: true });
  const id = manualCustomerId();
  const lead = { id, name: '同名', tenantKey: 'tenant', manualEntry: { origin: 'manual' } };
  storage.insertCustomer(lead);
  const config = { base: 'base1', table: 'table1', tenantKey: 'tenant', fieldMap: { 客户编号: '编号' } };
  const calls = [], warnings = [];
  const f = { folder, storage, second, id, lead, config, calls, warnings, at: 1_800_000_000_000,
    target: config, wake: false, rows: [], deletes: [], creates: 0 };
  const now = () => f.at;
  const app = { async authorized(path, options) {
    await f.beforeSend?.(path, options);
    options?.preSend?.();
    calls.push({ path, options, transaction: [storage, second].some(db => db.read(c => c.isTransaction)) });
    if (path.includes('/fields?')) return page([{ field_name: '编号' }]);
    if (path.includes('/records/search?')) return f.search ? f.search(path) : page(f.rows);
    if (path.endsWith('/batch_create')) {
      f.creates++;
      f.createSent?.resolve();
      await f.createGate;
      return { data: { records: [{ record_id: 'rec1' }] } };
    }
    if (options.method === 'DELETE') {
      f.deletes.push(path.split('/').at(-1));
      return f.onDelete ? f.onDelete() : success;
    }
    throw Error('unexpected path ' + path);
  } };
  f.app = app;
  f.start = db => createAiTableFill({ storage: db, folder, now, settings: () => f.target,
    feishu: () => f.app, logger: { warn: (...args) => warnings.push(args) },
    load: () => f.stale ? [lead] : db.listCustomers().map(r => r.body) });
  f.table = f.start(storage);
  const manualNotices = createManualCustomerNotices({ storage, aiTable: f.table, disabled: () => !f.wake, now });
  const api = manualCustomers({ storage, manualNotices, deals: { confirmed: () => [] }, now });
  f.remove = (query = '') => api.remove(new Request('https://fixture.test/', { method: 'DELETE' }),
    { actor: { assertCurrent() {} }, customerAccess: { authorize() {} } }, new URLSearchParams(query), id);
  f.intent = () => second.read(db => db.prepare('SELECT * FROM manual_table_deletions WHERE customer_id=?').get(id));
  f.advance = () => { f.at = f.intent().next_attempt_at; };
  f.write = work => storage.transaction(() => storage.read(work));
  f.clean = () => {
    assert.equal(f.table.recordUrl(id), '');
    assert.ok(!JSON.stringify(storage.doc('ai-table-fill').entries()).includes(id));
  };
  t.after(() => assert.ok(calls.every(call => !call.transaction), '飞书调用必须在事务外'));
  return f;
}

test('独立建表可重复，清客不级联，旧库只读实例不建表、不跑队列', async t => {
  const db = new DatabaseSync(':memory:');
  try {
    ensureManualTableDeletionSchema(db);
    ensureManualTableDeletionSchema(db);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_list(manual_table_deletions)').all(), []);
  } finally { db.close(); }
  const f = fixture(t);
  f.write(db => db.exec('DROP TABLE manual_table_deletions'));
  const preview = f.start(createWorkbench(f.folder, null, { sqlite: true, previewOnly: true }));
  assert.deepEqual(preview.deletionStatus(), {});
  await preview.tickDeletions();
  assert.throws(f.intent, /no such table/);
});

test('版本冲突、入队失败、清理失败均不留孤立意图，提交后才唤醒', async t => {
  const f = fixture(t);
  f.wake = true;
  await f.remove('version=999');
  assert.equal(f.intent(), undefined);
  for (const clause of ['INSERT ON manual_table_deletions', 'DELETE ON customers']) {
    f.write(db => db.exec(`CREATE TRIGGER fail_op BEFORE ${clause} BEGIN SELECT RAISE(ABORT,'rollback'); END`));
    await assert.rejects(f.remove(), /rollback/);
    assert.ok(f.storage.getCustomer(f.id));
    assert.equal(f.intent(), undefined);
    f.write(db => db.exec('DROP TRIGGER fail_op'));
  }
  assert.equal(f.calls.length, 0);
  f.rows = [remote(f.id)];
  await f.remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.storage.getCustomer(f.id), undefined);
  assert.deepEqual(f.deletes, ['rec1']);
  const row = f.intent();
  assert.equal(row.status, 'deleted');
  assert.equal(row.target_fingerprint, fingerprintTarget(f.config));
  assert.deepEqual([row.tenant_key, row.base_id, row.table_id], ['tenant', 'base1', 'table1']);
  assert.deepEqual(JSON.parse(row.field_map_json), f.config.fieldMap);
  f.write(db => clearManualCustomerData(db, f.id));
  assert.deepEqual(f.intent(), row);
});

test('未启用总表时不写意图，停机期间不发包', async t => {
  const f = fixture(t);
  f.target = null;
  f.wake = true;
  await f.remove();
  await f.table.tickDeletions();
  assert.equal(f.intent(), undefined);
  assert.deepEqual(f.calls, []);
});

test('无索引重启精确按映射列跨页定位，不用姓名、前缀或相邻行', async t => {
  const f = fixture(t);
  await f.remove();
  assert.equal(f.intent().status, 'pending_locate');
  assert.equal(f.intent().record_id, null);
  const restart = f.start(f.second);
  await restart.tickDeletions(() => true);
  assert.equal(f.calls.length, 0);
  f.search = path => path.includes('page_token=two') ? page([remote(f.id, 'exact')]) :
    { data: { items: [remote(f.id + 'x', 'other')], has_more: true, page_token: 'two' } };
  await restart.tickDeletions();
  assert.deepEqual(f.calls[0].options.payload.field_names, ['编号']);
  assert.deepEqual(f.deletes, ['exact']);
  assert.deepEqual(restart.deletionStatus(), { deleted: 1 });
  await restart.deleteRow(f.id);
  assert.equal(f.calls.length, 3);
});

test('跨连接建行在途删客，迟到回执绑定后自动删除，旧快照不再建行', async t => {
  const f = fixture(t);
  const gate = Promise.withResolvers();
  f.createGate = gate.promise;
  f.createSent = Promise.withResolvers();
  const writer = f.start(f.second);
  const work = writer.basics();
  await f.createSent.promise;
  try {
    await f.remove();
    assert.equal(f.intent().status, 'awaiting_create');
    assert.equal(f.intent().record_id, null);
    await f.table.tickDeletions();
    assert.deepEqual(f.deletes, []);
  } finally { gate.resolve(); await work; }
  await new Promise(resolve => setImmediate(resolve));
  const row = f.intent();
  assert.deepEqual([row.record_id, row.row_created_at, row.status], ['rec1', f.at, 'deleted']);
  assert.deepEqual(f.deletes, ['rec1']);
  f.stale = true;
  await f.table.basics();
  assert.equal(f.creates, 1);
  f.clean();
});

test('删客先于建行占用以及先于实际发包，均拦截过期客户快照', async t => {
  const f = fixture(t);
  f.stale = true;
  await f.remove();
  await f.table.basics();
  assert.equal(f.creates, 0);
  const g = fixture(t);
  g.beforeSend = async path => { if (path.endsWith('/batch_create')) await g.remove(); };
  await assert.rejects(g.table.basics(), /建行已取消/);
  assert.equal(g.creates, 0);
  g.at += 121_000;
  await g.start(g.second).tickDeletions();
  assert.equal(g.intent().status, 'deleted');
  g.clean();
});

test('已有索引也阻断跨页重复编号，告警且清除普通索引', async t => {
  const f = fixture(t);
  await f.table.basics();
  await f.remove();
  f.search = path => path.includes('page_token=two') ? page([remote(f.id, 'duplicate')]) :
    { data: { items: [remote(f.id)], has_more: true, page_token: 'two' } };
  await f.table.deleteRow(f.id);
  assert.equal(f.intent().status, 'manual_review');
  assert.match(f.intent().last_error, /重复/);
  assert.equal(f.warnings.length, 1);
  assert.deepEqual(f.deletes, []);
  f.clean();
});

for (const change of ['table', 'tenantKey', 'fieldMap', 'disabled', 'app', 'duringSearch', 'preSend']) {
  test('切表或撤权阻断删行 ' + change, async t => {
    const f = fixture(t);
    f.rows = [remote(f.id)];
    await f.remove();
    const switchTable = () => { f.target = { ...f.config, table: 'another' }; };
    if (change === 'app') f.app = null;
    else if (change === 'disabled') f.target = null;
    else if (change === 'duringSearch') f.search = () => { switchTable(); return page(f.rows); };
    else if (change === 'preSend') f.beforeSend = (_, options) => { if (options.method === 'DELETE') switchTable(); };
    else f.target = { ...f.config, [change]: change === 'fieldMap' ? {} : 'another' };
    await f.table.tickDeletions();
    assert.deepEqual(f.deletes, []);
    assert.equal(f.intent().status, 'manual_review');
    assert.equal(f.warnings[0][1].targetFingerprint, fingerprintTarget(f.config));
    assert.equal(f.intent().next_attempt_at, null);
  });
}

for (const code of [1254040, 1254041, 1254006, 1254302, 400, 403]) {
  test('飞书不可恢复错误转人工 ' + code, async t => {
    const f = fixture(t);
    f.rows = [remote(f.id)];
    f.onDelete = () => {
      if (code === 400 || code === 403) throw Object.assign(Error('denied'), { status: 502, httpStatus: code, code });
      return { code };
    };
    await f.remove();
    await f.table.tickDeletions();
    await f.table.tickDeletions();
    assert.equal(f.intent().last_feishu_code, code);
    assert.equal(f.intent().status, 'manual_review');
    assert.equal(f.warnings.length, 1);
    assert.deepEqual(f.deletes, ['rec1']);
  });
}

test('限流区分检索和删行，按尝试次数退避，不提前重发', async t => {
  const f = fixture(t);
  f.search = () => { throw Object.assign(Error(), { status: 429 }); };
  await f.remove();
  await f.table.tickDeletions();
  const wait = f.intent().next_attempt_at - f.at;
  assert.equal(f.intent().status, 'pending_locate');
  assert.ok(wait > 0);
  f.advance();
  f.search = null;
  f.rows = [remote(f.id)];
  f.onDelete = () => ({ code: 99991400 });
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'pending_delete');
  assert.equal(f.intent().next_attempt_at - f.at, 2 * wait);
  assert.equal(f.intent().last_feishu_code, 99991400);
  await f.table.deleteRow(f.id);
  assert.equal(f.deletes.length, 1);
  f.advance();
  f.onDelete = null;
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'deleted');
});

test('1254043 不立即成功，宽限期后真实搜索无行才收敛，期间不受 recentCreates 影响', async t => {
  const f = fixture(t);
  await f.table.basics();
  assert.match(f.table.recordUrl(f.id), /rec1/);
  await f.remove();
  assert.equal(f.intent().status, 'pending_delete');
  f.onDelete = () => ({ code: 1254043 });
  await f.table.deleteRow(f.id);
  assert.equal(f.intent().status, 'pending_locate');
  assert.equal(f.intent().last_feishu_code, 1254043);
  assert.ok(f.intent().next_attempt_at >= f.at + 60_000);
  f.clean();
  f.advance();
  await f.start(f.second).tickDeletions();
  assert.equal(f.intent().status, 'deleted');
  assert.deepEqual(f.deletes, ['rec1']);
  assert.match(f.calls.at(-1).path, /search/);
});

for (const failure of ['AbortError', 'TimeoutError', 'ECONNRESET', '5xx', 'unconfirmed']) {
  test('结果待核先查后删，使用最新行号 ' + failure, async t => {
    const f = fixture(t);
    f.rows = [remote(f.id)];
    f.onDelete = () => {
      if (failure === 'unconfirmed') return { data: { deleted: false } };
      if (failure === '5xx') throw Object.assign(Error(), { status: 503 });
      throw Object.assign(Error(), { name: failure, code: failure });
    };
    await f.remove();
    await f.table.tickDeletions();
    assert.equal(f.intent().status, 'unknown');
    assert.equal(f.intent().record_id, 'rec1');
    f.clean();
    f.advance();
    f.rows = [remote(f.id, 'rec2')];
    f.onDelete = null;
    await f.start(f.second).tickDeletions();
    assert.match(f.calls.at(-2).path, /search/);
    assert.deepEqual(f.deletes, ['rec1', 'rec2']);
    assert.equal(f.intent().status, 'deleted');
    assert.equal(f.intent().record_id, 'rec2');
  });
}

test('双连接并发只有一个租约，过期先待核，远端已删不重发，旧回执无权覆盖', async t => {
  const f = fixture(t);
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  f.rows = [remote(f.id)];
  f.onDelete = () => { started.resolve(); return gate.promise; };
  await f.remove();
  const other = f.start(f.second);
  const job = f.table.tickDeletions();
  await started.promise;
  try {
    assert.equal(f.intent().status, 'deleting');
    assert.ok(f.intent().lease_token);
    assert.equal(f.intent().record_id, 'rec1');
    await other.tickDeletions();
    assert.equal(f.deletes.length, 1);
    f.at = f.intent().lease_until;
    await other.tickDeletions();
    assert.equal(f.intent().status, 'unknown');
    f.rows = [];
    await other.tickDeletions();
    assert.equal(f.intent().status, 'deleted');
  } finally { gate.resolve({ code: 1254040 }); await job; }
  assert.equal(f.intent().status, 'deleted');
  assert.equal(f.intent().attempts, 2);
  assert.deepEqual(f.deletes, ['rec1']);
  assert.equal(f.warnings.length, 0);
});

test('删行回执晚于租约，即使没有其他进程抢占也必须重新核对', async t => {
  const f = fixture(t);
  f.rows = [remote(f.id)];
  await f.remove();
  f.onDelete = () => { f.at = f.intent().lease_until; return success; };
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'unknown');
  assert.equal(f.intent().lease_token, null);
  f.rows = [];
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'deleted');
  assert.deepEqual(f.deletes, ['rec1']);
});

test('未收到建行回执时重启，超期按编号复查，晚到的建行证明仍可唤醒', async t => {
  const f = fixture(t);
  const gate = Promise.withResolvers();
  f.createGate = gate.promise;
  f.createSent = Promise.withResolvers();
  const work = f.table.basics();
  await f.createSent.promise;
  try {
    await f.remove();
    f.advance();
    const restart = f.start(f.second);
    await restart.tickDeletions();
    assert.equal(f.intent().status, 'deleted');
    assert.deepEqual(f.deletes, []);
    f.clean();
  } finally { gate.resolve(); await work; }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.intent().status, 'deleted');
  assert.equal(f.intent().record_id, 'rec1');
  assert.deepEqual(f.deletes, ['rec1']);
  f.clean();
});

test('在途建行时切表，回执仍归原目标，禁止向新表删行', async t => {
  const f = fixture(t);
  const gate = Promise.withResolvers();
  f.createGate = gate.promise;
  f.createSent = Promise.withResolvers();
  const work = f.table.basics();
  await f.createSent.promise;
  try {
    f.target = { ...f.config, table: 'another' };
    await f.remove();
    assert.equal(f.intent().target_fingerprint, fingerprintTarget(f.config));
  } finally { gate.resolve(); await work; }
  await f.table.tickDeletions();
  assert.equal(f.intent().record_id, 'rec1');
  assert.equal(f.intent().status, 'manual_review');
  assert.deepEqual(f.deletes, []);
  f.clean();
});

test('1254043 复核时行仍在，按最新行号删，旧编号不重发', async t => {
  const f = fixture(t);
  f.rows = [remote(f.id)];
  await f.remove();
  f.onDelete = () => { throw Object.assign(Error(), { code: 1254043, httpStatus: 400, status: 502 }); };
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'pending_locate');
  f.advance();
  f.onDelete = null;
  f.rows = [remote(f.id, 'new')];
  await f.table.tickDeletions();
  assert.deepEqual(f.deletes, ['rec1', 'new']);
  assert.equal(f.intent().status, 'deleted');
});

test('远端搜索响应不完整不得确认删除，重启后继续核对', async t => {
  const f = fixture(t);
  await f.remove();
  f.search = () => ({ data: { items: [], has_more: true } });
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'unknown');
  f.advance();
  f.search = () => page([{}]);
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'unknown');
  f.advance();
  f.search = () => page([remote(f.id)]);
  await f.start(f.second).tickDeletions();
  assert.deepEqual(f.deletes, ['rec1']);
  assert.equal(f.intent().status, 'deleted');
});

test('新建后超时，宽限期内搜不到不能判已删，不盲重发或恢复索引', async t => {
  const f = fixture(t);
  await f.table.basics();
  await f.remove();
  f.onDelete = () => { throw new DOMException('timeout', 'TimeoutError'); };
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'unknown');
  f.advance();
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'pending_locate');
  assert.deepEqual(f.deletes, ['rec1']);
  f.rows = [remote(f.id)];
  assert.equal(await f.table.lookupUrl(f.id), '');
  f.clean();
  f.advance();
  f.onDelete = null;
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'deleted');
});

test('刚建行时搜索到同编号另一行，不能凭任一行号删除', async t => {
  const f = fixture(t);
  await f.table.basics();
  await f.remove();
  f.rows = [remote(f.id, 'another')];
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'manual_review');
  assert.equal(f.intent().record_id, 'rec1');
  assert.deepEqual(f.deletes, []);
  f.clean();
});

test('真实飞书客户端配模拟 HTTP，429 不内部重发，403 原码转人工，保留独立证据', async t => {
  const f = fixture(t);
  await f.table.basics();
  const state = f.storage.doc('ai-table-fill');
  state.update('state', value => ({ ...value, fingerprints: { [f.id]: 'mark', other: 'keep' } }));
  const sent = [];
  f.app = createFeishuApi({ appId: 'cli_fixture', appSecret: 'fixture', now: () => f.at,
    fetchImpl: async (url, options) => {
      f.calls.push({ transaction: f.storage.read(db => db.isTransaction) });
      if (url.endsWith('/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
      if (url.includes('/search?')) return Response.json({ code: 0, ...page([remote(f.id)]) });
      sent.push(options.method);
      return sent.length === 1 ? Response.json({ code: 99991400 }, { status: 429 }) :
        Response.json({ code: 1254302 }, { status: 403 });
    } });
  await f.remove();
  await f.table.tickDeletions();
  assert.equal(f.intent().status, 'pending_delete');
  assert.deepEqual(sent, ['DELETE']);
  assert.deepEqual(state.get('state').fingerprints, { other: 'keep' });
  f.clean();
  f.advance();
  await f.table.tickDeletions();
  assert.deepEqual(sent, ['DELETE', 'DELETE']);
  assert.equal(f.intent().status, 'manual_review');
  assert.equal(f.intent().last_feishu_code, 1254302);
  assert.equal(f.intent().record_id, 'rec1');
  f.clean();
});
