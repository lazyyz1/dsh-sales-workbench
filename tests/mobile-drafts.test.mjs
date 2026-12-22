import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { createMobileCustomersRoutes } from '../sales-inbox/modules/mobile-api/customers-routes.mjs';
import { createMomentsRoute, createMomentsScheduleRoutes } from '../sales-inbox/modules/mobile-api/moments-routes.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const moments = '/sales/m-api/moments/draft';
const handoffs = id => '/sales/m-api/customers/' + id + '/handoffs';
const input = { customerVersion: 1, idempotencyKey: 'first', promises: ['提供培训'] };
const scene = { scene: 'new_product', productId: 'p1' };

function fixture(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-drafts-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let time = Date.parse('2026-12-08T15:59:59Z');
  const now = () => time;
  const corpId = 'wwDraft';
  const office = { employeeRoles: {} };
  const accounts = createSalesAccounts({ storage, now, office });
  const sessions = createMobileSessions({ storage, accounts, now });
  function person(userId, role = 'sales_rep', team = 'east') {
    const { id } = accounts.directory.login({ tenantKey: 'tenant', appId: 'app', userId, name: userId, openId: 'ou_' + userId });
    accounts.directory.bind(id, { corpId, userId });
    storage.transaction(() => storage.read(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)')
      .run(id, JSON.stringify([role]), JSON.stringify([team]))));
    return { id, token: sessions.issue(id, { sessionKind: 'sales_wecom', corpId, userId }).token };
  }
  const seller = person('seller');
  const company = { tenantKey: 'tenant' };
  const { mobileAuth } = createMobileAuthRoutes({ storage, accounts, now, companyIdentity: () => company });
  const deals = createCustomerDeals({ storage, now, dateFor: dateInTimezone });
  const customers = createMobileCustomersRoutes({ mobileAuth, storage, now, deals, checkPromises: options.checkPromises });
  const budget = () => createMobileAiBudget({ storage, now, mobileAi: options.mobileAi, timeoutMs: options.timeoutMs });
  const routes = new Map([[routeFor(moments).path, createMomentsRoute({ mobileAuth })], [routeFor(handoffs('mine')).path, customers],
    ...createMomentsScheduleRoutes({ mobileAuth })]);
  function add(id = 'mine', overrides = {}) {
    const body = { id, name: '客户', owner: { id: seller.id, name: '销售' }, wecom: { corpId },
      crmV2: { terminalType: 'won', sabcGrade: 'A', gradeSource: 'manual', tags: [{ kind: 'channel', value: '企微' }] }, ...overrides };
    storage.insertCustomer(body);
    return body;
  }
  async function http(path, body, status, token = seller.token, method = body === undefined ? 'GET' : 'POST') {
    const handler = routes.get(routeFor(path).path);
    const response = await handler(new Request('https://example.test' + path, { method, body: JSON.stringify(body),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } }));
    const result = await response.json();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  return { storage, folder, now, advance: ms => { time += ms; }, office, company, person, sessions, seller, deals, routes, mobileAuth,
    add, http, budget };
}

test('交接写入先验归属、企微和成交，再校验客户版本；转交后原负责人只读', async t => {
  const f = fixture(t);
  const manager = f.person('manager', 'sales_manager');
  const other = f.person('other', 'sales_rep', 'west');
  f.add();
  f.add('active', { crmV2: { stage: 'contacting' } });
  f.add('foreign', { wecom: { corpId: 'other' } });
  assert.equal((await f.http(handoffs('active'), input, 409)).code, 'NOT_WON');
  const conflict = await f.http(handoffs('mine'), { ...input, customerVersion: 3 }, 409);
  assert.deepEqual([conflict.code, conflict.version], ['VERSION_CONFLICT', 1]);
  assert.equal((await f.http(handoffs('mine'), input, 403, other.token)).code, 'READ_ONLY');
  assert.equal((await f.http(handoffs('mine'), undefined, 200, other.token)).readOnly, true);
  for (const path of [handoffs('absent'), handoffs('foreign')]) {
    assert.equal((await f.http(path, input, 404, other.token)).code, 'CUSTOMER_NOT_FOUND');
    assert.equal((await f.http(path, undefined, 404, other.token)).code, 'CUSTOMER_NOT_FOUND');
  }
  assert.equal((await f.http(handoffs('foreign'), input, 404)).code, 'CUSTOMER_NOT_FOUND');
  const saved = await f.http(handoffs('mine'), input, 201);
  assert.deepEqual(saved.body.redlineHits, []);
  assert.deepEqual((await f.http(handoffs('mine'), undefined, 200, manager.token)).items, [saved]);
  f.storage.updateCustomer('mine', lead => ({ ...lead, owner: { id: other.id } }));
  assert.deepEqual((await f.http(handoffs('mine'), undefined, 200)).items, [saved]);
  assert.equal((await f.http(handoffs('mine'), input, 403)).code, 'READ_ONLY');
});

test('交接新建、幂等重试与列表按提交人读取当前目录姓名，缺失员工保留历史版本', async t => {
  const f = fixture(t);
  f.add();
  const path = handoffs('mine');
  const saved = await f.http(path, input, 201);
  assert.equal(saved.createdByName, 'seller');
  const manager = f.person('manager', 'sales_manager');
  f.storage.transaction(() => f.storage.read(db => db.prepare('UPDATE people SET name=? WHERE id=?').run('李明', f.seller.id)));
  assert.deepEqual((await f.http(path, undefined, 200, manager.token)).items, [{ ...saved, createdByName: '李明' }]);
  assert.equal((await f.http(path, input, 200)).createdByName, '李明');
  // 模拟历史版本仍在、原提交人已不在目录中的情况。
  const absent = 'P-absent';
  f.storage.transaction(() => f.storage.read(db => db.prepare('UPDATE handoff_packets SET created_by=? WHERE id=?').run(absent, saved.id)));
  assert.deepEqual((await f.http(path, undefined, 200)).items, [{ ...saved, createdBy: absent, createdByName: null }]);
  assert.equal((await f.http(path, input, 200)).createdByName, null);
});

test('客户版本变化后同键重试返回原交接包，新键携旧版本仍冲突', async t => {
  const f = fixture(t);
  f.add();
  const path = handoffs('mine');
  const first = await f.http(path, input, 201);
  f.storage.updateCustomer('mine', lead => ({ ...lead, name: '新称呼' }));
  assert.deepEqual(await f.http(path, input, 200), first);
  const conflict = await f.http(path, { ...input, idempotencyKey: 'new' }, 409);
  assert.deepEqual([conflict.code, conflict.version], ['VERSION_CONFLICT', 2]);
  assert.deepEqual((await f.http(path, undefined, 200)).items, [first]);
});

test('仅有客户读取权限时可以读历史，不能生成交接', async t => {
  const f = fixture(t);
  f.add();
  const path = handoffs('mine');
  const saved = await f.http(path, input, 201);
  f.routes.set(routeFor(path).path, createMobileCustomersRoutes({ storage: f.storage, deals: f.deals, mobileAuth(request) {
    const identity = f.mobileAuth(request);
    return { ...identity, actor: { ...identity.actor, permissions: ['customers:read'] } };
  } }));
  assert.deepEqual((await f.http(path, undefined, 200)).items, [saved]);
  assert.equal((await f.http(path, input, 403)).code, 'READ_ONLY');
});

test('交接快照保存红线、已确认成交与最近十条时间线，重试与新版本不改客户卡', async t => {
  const hits = [{ index: 0, rule: '承诺交付', level: 'warn' }];
  let calls = 0;
  const f = fixture(t, { async checkPromises(promises, context) {
    assert.deepEqual(promises, input.promises);
    assert.equal(context.customerId, 'mine');
    assert.equal(f.storage.read(db => db.isTransaction), false);
    calls++;
    return hits;
  } });
  const events = Array.from({ length: 13 }, (_, i) => ({ type: 'follow', at: new Date(f.now() + i).toISOString(),
    actor: '销售', text: '回访13812345678', ...(i === 12 && { revokedAt: 'now' }) }));
  const lead = f.add('mine', { events });
  const path = handoffs('mine');
  const first = await f.http(path, input, 201);
  assert.deepEqual([first.version, first.createdBy, first.body.deals, first.body.dealMissing], [1, f.seller.id, [], true]);
  assert.deepEqual(first.body.redlineHits, hits);
  assert.deepEqual(first.body.timeline.map(e => e.at), events.slice(2, 12).reverse().map(e => e.at));
  assert.ok(first.body.timeline.every(e => !e.text.includes('13812345678')));
  assert.equal((await f.http(path, { ...input, notes: '重试' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(calls, 1);
  const deal = f.deals.add('销售', lead, { date: dateInTimezone(f.now()), amount: 38.5, product: '教材' });
  f.storage.doc('customer-deals').set('ai-old', { customerId: lead.id, status: 'suggested', product: '其他' });
  const second = await f.http(path, { ...input, idempotencyKey: 'second', notes: '先寄样书' }, 201);
  assert.deepEqual(second.body.deals, [{ id: deal.id, product: '教材', amount: 38.5 }]);
  assert.deepEqual([second.version, second.body.dealMissing, second.body.notes, second.body.customerName,
    second.body.owner, second.body.grade.grade, second.body.tags], [2, false, '先寄样书', lead.name, lead.owner, 'A', lead.crmV2.tags]);
  assert.deepEqual((await f.http(path, undefined, 200)).items, [second, first]);
  assert.equal(f.storage.getCustomer('mine').version, 1);
});

test('交接字符和数量边界按 Unicode 码点，空清单合法', async t => {
  const f = fixture(t);
  f.add();
  const path = handoffs('mine');
  for (const bad of [{ promises: Array(21).fill('好') }, { promises: ['好'.repeat(201)] }, { promises: [null] },
    { notes: '好'.repeat(2001) }, { idempotencyKey: 'a'.repeat(65) }, { idempotencyKey: 'a/' }, { customerVersion: '1' }]) {
    assert.equal((await f.http(path, { ...input, ...bad }, 400)).code, 'INVALID_ARGUMENT');
  }
  const packet = await f.http(path, { ...input, promises: Array(20).fill('🎁'.repeat(200)), notes: '🎁'.repeat(2000) }, 201);
  assert.equal(packet.version, 1);
  await f.http(path, { ...input, promises: [], idempotencyKey: 'a'.repeat(64) }, 201);
});

test('异步核对期间客户更新，事务内同键返回原包、未保存的新键返回冲突', async t => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let calls = 0;
  const f = fixture(t, { async checkPromises() {
    if (++calls === 1) {
      entered.resolve();
      await resume.promise;
    }
    if (calls === 3) f.storage.updateCustomer('mine', lead => ({ ...lead, name: '新称呼' }));
    return [];
  } });
  f.add();
  const path = handoffs('mine');
  const duplicate = f.http(path, input, 200);
  await entered.promise;
  const first = await f.http(path, input, 201);
  f.storage.updateCustomer('mine', lead => ({ ...lead, name: '已更新' }));
  resume.resolve();
  assert.deepEqual(await duplicate, first);
  assert.equal((await f.http(path, { ...input, customerVersion: 2, idempotencyKey: 'second' }, 409)).code, 'VERSION_CONFLICT');
  assert.equal((await f.http(path, undefined, 200)).items.length, 1);
});

test('真实核心分发交接及退役路由，老板会话只能查交接', async t => {
  const f = fixture(t);
  f.add();
  const manager = f.person('manager', 'sales_manager');
  f.office.employeeRoles[manager.id] = { boss: 'boss' };
  const boss = f.sessions.issue(manager.id, { sessionKind: 'boss_feishu' }).token;
  const core = createWorkbenchCore({ dataDir: f.folder, clock: { now: f.now },
    config: { company: { tenantKey: 'tenant' }, workerHome: f.folder, office: f.office, platform: 'linux', syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) } },
    fetch: () => { throw Error('禁止联网'); } });
  try {
    for (const key of f.routes.keys()) f.routes.set(key, core.routes.get(key));
    assert.equal((await f.http(moments, scene, 410)).code, 'MOMENTS_RETIRED');
    await f.http(handoffs('mine'), input, 201);
    assert.equal((await f.http(handoffs('mine'), undefined, 200)).items.length, 1);
    assert.equal((await f.http(moments, scene, 403, boss)).code, 'MOBILE_SCOPE_FORBIDDEN');
    assert.equal((await f.http(handoffs('mine'), input, 403, boss)).code, 'READ_ONLY');
    assert.equal((await f.http(handoffs('mine'), undefined, 200, boss)).readOnly, true);
  } finally { await core.stop(); }
});

const rhythm = '/sales/m-api/moments/';
const today = rhythm + 'today', checkin = rhythm + 'checkin', nurture = rhythm + 'nurture';
const undo = id => checkin + '/' + id + '/undo';
test('朋友圈所有接口经过核心销售会话认证，拒绝匿名、失效租户及跨租户访问', async t => {
  const f = fixture(t);
  const core = createWorkbenchCore({ dataDir: f.folder, clock: { now: f.now },
    config: { company: f.company, workerHome: f.folder, office: f.office, platform: 'linux', syncDaemon: false,
      env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) } }, fetch: () => { throw Error('禁止联网'); } });
  try {
    const cases = [[moments, scene], [today], [checkin, { column: 'daily' }], [nurture, { active: true }], [undo('unknown'), {}]];
    for (const [path, body] of cases) {
      const handler = core.routes.get(routeFor(path).path);
      const res = await handler(new Request('https://example.test' + path, { method: body ? 'POST' : 'GET', body: JSON.stringify(body) }));
      assert.equal(res.status, 401, path);
    }
    for (const [path, body] of cases) assert.equal((await f.http(path, body, 410)).code, 'MOMENTS_RETIRED');
    f.company.tenantKey = 'another';
    for (const [path, body] of cases) await f.http(path, body, 403);
  } finally { await core.stop(); }
});

test('配额按员工和上海业务日共享，并发不能超额，重建路由不清零', async t => {
  const f = fixture(t, { mobileAi: { enabled: true, dailyLimit: 1 } });
  const run = (person = f.seller) => f.budget().run({ realActorId: person.id }, () => 1);
  const results = await Promise.allSettled([run(), run()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'AI_QUOTA_EXCEEDED');
  await assert.rejects(run(), { code: 'AI_QUOTA_EXCEEDED' });
  await run(f.person('other'));
  f.advance(1000);
  await run();
});

test('扣减名额时清理超过七个上海业务日的计数，保留边界日和其他文档', async t => {
  const f = fixture(t, { mobileAi: { enabled: true } });
  const usage = f.storage.doc('mobile-ai-daily-usage');
  const other = f.person('other');
  const oldKey = JSON.stringify([other.id, '2026-12-01']);
  const boundaryKey = JSON.stringify([other.id, '2026-12-02']);
  const todayKey = JSON.stringify([f.seller.id, '2026-12-09']);
  usage.set(oldKey, 3);
  usage.set(boundaryKey, 4);
  const unrelated = f.storage.doc('unrelated');
  unrelated.set(oldKey, 5);
  f.advance(1000);
  await f.budget().run({ realActorId: f.seller.id }, () => {
    assert.equal(f.storage.read(db => db.isTransaction), false);
    assert.equal(usage.get(oldKey), undefined);
    assert.equal(usage.get(boundaryKey), 4);
    assert.equal(usage.get(todayKey), 1);
    assert.equal(unrelated.get(oldKey), 5);
  }, { timeoutMs: 60_000 });
});

test('超时中止模型，即使生成器忽略取消也返回 504；失败占用本日次数', async t => {
  const f = fixture(t, { mobileAi: { enabled: true, dailyLimit: 1 }, timeoutMs: 20 });
  const budget = f.budget(), actor = { realActorId: f.seller.id };
  let usedSignal;
  await assert.rejects(budget.run(actor, signal => {
    usedSignal = signal;
    return new Promise(() => {});
  }), { code: 'AI_TIMEOUT', status: 504 });
  assert.equal(usedSignal.aborted, true);
  await assert.rejects(budget.run(actor, () => 1), { code: 'AI_QUOTA_EXCEEDED' });
});

test('交接按规范化承诺、备注和客户版本比对摘要，兼容老库记录', async t => {
  const f = fixture(t);
  f.add();
  const path = handoffs('mine');
  const saved = await f.http(path, input, 201);
  const db = f.storage.open();
  assert.match(db.prepare('SELECT input_hash FROM handoff_packets WHERE id=?').get(saved.id).input_hash, /^[0-9a-f]{64}$/);
  const check = async () => {
    assert.deepEqual(await f.http(path, { ...input, promises: [' 提供培训 '], notes: ' ' }, 200), saved);
    for (const diff of [{ notes: '变更' }, { promises: [] }, { customerVersion: 2 }]) {
      assert.equal((await f.http(path, { ...input, ...diff }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
    }
  };
  await check();
  db.exec('ALTER TABLE handoff_packets DROP COLUMN input_hash');
  const { ensureSchema } = await import('../sales-inbox/store/schema.mjs');
  f.storage.transaction(() => f.storage.read(ensureSchema));
  await check();
});

test('并发交接同键不同内容仅一个提交，另一请求在事务内返回冲突', async t => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let calls = 0;
  const f = fixture(t, { async checkPromises() {
    if (++calls === 1) { entered.resolve(); await resume.promise; }
    return [];
  } });
  f.add();
  const path = handoffs('mine');
  const pending = f.http(path, input, 409);
  await entered.promise;
  const saved = await f.http(path, { ...input, notes: '已确认' }, 201);
  resume.resolve();
  assert.equal((await pending).code, 'IDEMPOTENCY_KEY_REUSED');
  assert.deepEqual((await f.http(path, undefined, 200)).items, [saved]);
});
