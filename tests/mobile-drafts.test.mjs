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
import { createMomentsRoute } from '../sales-inbox/modules/mobile-api/moments-routes.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const moments = '/sales/m-api/moments/draft';
const handoffs = id => '/sales/m-api/customers/' + id + '/handoffs';
const input = { customerVersion: 1, idempotencyKey: 'first', promises: ['提供培训'] };
const scene = { scene: 'new_product', productId: 'p1' };
const candidates = [{ ref: 'K1', title: '教材', url: 'https://example.test/wiki#p', section: '教学', excerpt: '配有练习册' }];
const drafts = refs => ({ drafts: ['介绍新版教材。', '今天分享配套教学练习。'].map(text => ({ style: '自然', text, refs })) });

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
  function momentsRoute() {
    return createMomentsRoute({ mobileAuth, budget: budget(), readProfile: () => ({ products: [{ productId: 'p1', name: '新版教材' }] }),
      loadKnowledge: async () => ({ status: 'matched', candidates }), generate: async () => drafts(['K1']), ...options });
  }
  const routes = new Map([[routeFor(moments).path, momentsRoute()], [routeFor(handoffs('mine')).path, customers]]);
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
    add, http, budget, restartMoments: () => routes.set(moments, momentsRoute()) };
}

test('交接写入先验归属、企微和成交，再校验客户版本；读接口按当前归属过滤', async t => {
  const f = fixture(t);
  const manager = f.person('manager', 'sales_manager');
  const other = f.person('other', 'sales_rep', 'west');
  f.add();
  f.add('active', { crmV2: { stage: 'contacting' } });
  f.add('foreign', { wecom: { corpId: 'other' } });
  assert.equal((await f.http(handoffs('active'), input, 409)).code, 'NOT_WON');
  const conflict = await f.http(handoffs('mine'), { ...input, customerVersion: 3 }, 409);
  assert.deepEqual([conflict.code, conflict.version], ['VERSION_CONFLICT', 1]);
  for (const path of [handoffs('mine'), handoffs('absent'), handoffs('foreign')]) {
    assert.equal((await f.http(path, input, 404, other.token)).code, 'CUSTOMER_NOT_FOUND');
    assert.equal((await f.http(path, undefined, 404, other.token)).code, 'CUSTOMER_NOT_FOUND');
  }
  assert.equal((await f.http(handoffs('foreign'), input, 404)).code, 'CUSTOMER_NOT_FOUND');
  const saved = await f.http(handoffs('mine'), input, 201);
  assert.deepEqual(saved.body.redlineHits, []);
  assert.deepEqual((await f.http(handoffs('mine'), undefined, 200, manager.token)).items, [saved]);
  f.storage.updateCustomer('mine', lead => ({ ...lead, owner: { id: other.id } }));
  assert.equal((await f.http(handoffs('mine'), undefined, 404)).code, 'CUSTOMER_NOT_FOUND');
  assert.equal((await f.http(handoffs('mine'), input, 404)).code, 'CUSTOMER_NOT_FOUND');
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
  assert.equal((await f.http(path, input, 404)).code, 'CUSTOMER_NOT_FOUND');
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
  f.deals.suggest(lead, { state: 'won', quote: '待核实', product: '其他' });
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

test('真实核心分发两组草稿路由，默认关闭 AI，老板会话禁止访问', async t => {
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
    assert.equal((await f.http(moments, scene, 503)).code, 'AI_DISABLED');
    await f.http(handoffs('mine'), input, 201);
    assert.equal((await f.http(handoffs('mine'), undefined, 200)).items.length, 1);
    assert.equal((await f.http(moments, scene, 403, boss)).code, 'MOBILE_SCOPE_FORBIDDEN');
    assert.equal((await f.http(handoffs('mine'), input, 403, boss)).code, 'MOBILE_SCOPE_FORBIDDEN');
    assert.equal((await f.http(handoffs('mine'), undefined, 403, boss)).code, 'MOBILE_SCOPE_FORBIDDEN');
  } finally { await core.stop(); }
});

test('配额按员工和上海业务日共享，并发不能超额，重建路由不清零', async t => {
  const f = fixture(t, { mobileAi: { enabled: true, dailyLimit: 1 } });
  const statuses = await Promise.all([scene, scene].map(body => f.routes.get(moments)(new Request('https://example.test' + moments,
    { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer ' + f.seller.token, 'content-type': 'application/json' } }))));
  assert.deepEqual(statuses.map(res => res.status).sort(), [200, 429]);
  f.restartMoments();
  assert.equal((await f.http(moments, scene, 429)).code, 'AI_QUOTA_EXCEEDED');
  await assert.rejects(f.budget().run({ realActorId: f.seller.id }, () => 1), { code: 'AI_QUOTA_EXCEEDED' });
  await f.http(moments, scene, 200, f.person('other').token);
  f.advance(1000);
  await f.http(moments, scene, 200);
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
  let usedSignal;
  const f = fixture(t, { mobileAi: { enabled: true, dailyLimit: 1 }, timeoutMs: 20,
    generate: (_, signal) => { usedSignal = signal; return new Promise(() => {}); } });
  assert.equal((await f.http(moments, scene, 504)).code, 'AI_TIMEOUT');
  assert.equal(usedSignal.aborted, true);
  assert.equal((await f.http(moments, scene, 429)).code, 'AI_QUOTA_EXCEEDED');
});

test('文案入口验证参数、模型结构、公开文字及引用', async t => {
  let output;
  const f = fixture(t, { mobileAi: { enabled: true }, generate: () => output });
  for (const bad of [{ scene: 'unknown' }, { styles: ['a', 'b', 'c', 'd'] }, { styles: [1] },
    { extra: '多'.repeat(501) }, { productId: {} }]) {
    assert.equal((await f.http(moments, { ...scene, ...bad }, 400)).code, 'INVALID_ARGUMENT');
  }
  for (const bad of ['{', { drafts: [] }, { drafts: Array(4).fill({}) }, ...[
    { text: '文'.repeat(801) }, { text: '欢迎拨打 １３８-１２３４-５６７８' }, { text: '我的微信号：sales_123' },
    { text: '请发邮件 a@b.test' }, { style: 'vx: sales123' }, { refs: ['K2'] }, { refs: 'K1' },
  ].map(change => ({ drafts: [{ ...drafts(['K1']).drafts[0], ...change }, drafts(['K1']).drafts[1]] }))]) {
    output = bad;
    assert.equal((await f.http(moments, scene, 502)).code, 'AI_OUTPUT_INVALID');
  }
});

test('假模型 HTTP 经过实际 JSON 调用，按产品和场景检索并只返回来源摘要', async t => {
  let query, prompt, calls = 0;
  const f = fixture(t, { mobileAi: { enabled: true }, generate: undefined,
    async loadKnowledge({ messages }) { query = messages[0].text; return { status: 'matched', candidates }; },
    modelOptions: () => ({ apiKey: 'fixture', model: 'fixture-model', fetchImpl: async (_, init) => {
      calls++;
      assert.equal(f.storage.read(db => db.isTransaction), false);
      const request = JSON.parse(init.body);
      assert.equal(request.model, 'fixture-model');
      prompt = JSON.parse(request.messages[1].content);
      return Response.json({ choices: [{ message: { content: JSON.stringify(drafts(['K1'])) } }] });
    } }) });
  const result = await f.http(moments, { ...scene, styles: ['自然'], extra: '练习' }, 200);
  assert.equal(query, '新版教材 新品介绍 练习');
  assert.equal(prompt.knowledge[0].excerpt, candidates[0].excerpt);
  assert.deepEqual(result, { ...drafts(['K1']), knowledge: [{ ref: 'K1', title: '教材', url: candidates[0].url }], knowledgeStatus: 'matched' });
  assert.equal(calls, 1);
});

test('命中知识时，未使用知识的文案可以返回空引用', async t => {
  const output = drafts([]);
  output.drafts[1].refs = ['K1'];
  const f = fixture(t, { mobileAi: { enabled: true }, generate: () => output });
  const result = await f.http(moments, { scene: 'daily_share' }, 200);
  assert.deepEqual(result.drafts, output.drafts);
  assert.deepEqual(result.knowledge.map(item => item.ref), ['K1']);
  assert.equal(result.knowledgeStatus, 'matched');
});

test('工作台切换或移除租户后，旧销售会话不能查询知识、调用模型或扣额', async t => {
  const calls = [];
  const f = fixture(t, { mobileAi: { enabled: true },
    loadKnowledge() { calls.push('knowledge'); return { status: 'matched', candidates }; },
    generate() { calls.push('model'); return drafts([]); } });
  for (const tenantKey of ['other', '']) {
    f.company.tenantKey = tenantKey;
    assert.equal((await f.http(moments, scene, 403)).code, 'MOBILE_SCOPE_FORBIDDEN');
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(f.storage.doc('mobile-ai-daily-usage').entries(), []);
});

test('朋友圈检索期间切换租户，停止生成草稿', async t => {
  let generated = false;
  const f = fixture(t, { mobileAi: { enabled: true },
    async loadKnowledge() { f.company.tenantKey = 'other'; return { status: 'matched', candidates }; },
    generate() { generated = true; return drafts([]); } });
  assert.equal((await f.http(moments, scene, 403)).code, 'MOBILE_SCOPE_FORBIDDEN');
  assert.equal(generated, false);
});

test('飞书读取失败仍能返回无引用草稿', async t => {
  const f = fixture(t, { mobileAi: { enabled: true }, loadKnowledge: () => { throw Error('fixture'); },
    generate: ({ knowledge }) => { assert.deepEqual(knowledge, []); return JSON.stringify(drafts([])); } });
  assert.deepEqual(await f.http(moments, scene, 200), { ...drafts([]), knowledge: [], knowledgeStatus: 'failed' });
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
