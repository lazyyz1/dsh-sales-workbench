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
import { createMomentsSchedule } from '../sales-inbox/modules/mobile-api/moments-schedule.mjs';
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
  const readProfile = options.readProfile ?? (() => ({ timezone: 'Asia/Shanghai', products: [{ productId: 'p1', name: '新版教材' }] }));
  const schedule = createMomentsSchedule({ storage, now, timezone: () => readProfile().timezone });
  function momentsRoute() {
    return createMomentsRoute({ mobileAuth, budget: budget(), readProfile, now, schedule,
      loadKnowledge: async () => ({ status: 'matched', candidates }), generate: async () => drafts(['K1']), ...options });
  }
  const routes = new Map([[routeFor(moments).path, momentsRoute()], [routeFor(handoffs('mine')).path, customers],
    ...createMomentsScheduleRoutes({ mobileAuth, schedule })]);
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

test('真实核心分发两组草稿路由，默认关闭 AI，老板会话只能查交接', async t => {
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
    assert.equal((await f.http(handoffs('mine'), input, 403, boss)).code, 'READ_ONLY');
    assert.equal((await f.http(handoffs('mine'), undefined, 200, boss)).readOnly, true);
  } finally { await core.stop(); }
});

const rhythm = '/sales/m-api/moments/';
const today = rhythm + 'today', checkin = rhythm + 'checkin', nurture = rhythm + 'nurture';
const undo = id => checkin + '/' + id + '/undo';
const texts = (...items) => ({ drafts: items.map(text => ({ style: '自然', text, refs: [] })) });

test('朋友圈系统提示要求口语短句和具体细节，避开套话、罗列和提问式结尾', async t => {
  let system;
  const f = fixture(t, { mobileAi: { enabled: true },
    generate(ctx, _, prompt) { system = prompt; return drafts([]); } });
  await f.http(moments, { column: 'daily' }, 200);
  assert.match(system, /销售本人.*口语.*短句.*时间.*地点.*动作.*对方原话/);
  assert.match(system, /不用.*说实话.*路径可以不一样/);
  assert.match(system, /——.*不是……而是…….*第一、第二.*首先、其次/);
  assert.match(system, /不堆感叹号和表情/);
  assert.match(system, /结尾.*不升华.*不喊口号.*不向读者提问/);
});

test('真实工作日常不填素材也会检索，每次抽取不同切入点并逐条分配给模型', async t => {
  const sequence = [0, 0, 0, 0.9, 0.99, 0.99, 0.99];
  let query, context, system;
  const f = fixture(t, { mobileAi: { enabled: true }, random: () => sequence.shift(),
    loadKnowledge({ messages }) { query = messages[0].text; return { status: 'matched', candidates }; },
    generate(ctx, _, prompt) { context = ctx; system = prompt; return drafts(['K1']); } });
  for (const [count, first] of [[2, '备课时的小发现'], [3, '下班前的跟进复盘']]) {
    await f.http(moments, { column: 'daily' }, 200);
    const { angles } = context;
    assert.equal(angles[0], first);
    assert.equal(angles.length, count);
    assert.equal(new Set(angles).size, count);
    assert.equal(query, ['真实工作日常', ...angles].join(' '));
    assert.equal(context.knowledge[0].excerpt, candidates[0].excerpt);
    angles.forEach((angle, i) => assert.ok(system.includes(`第 ${i + 1} 条用「${angle}」`)));
    assert.match(system, /开头、场景和主要观点都不能相同.*不能是同一件事换种说法/);
  }
});

test('朋友圈近似草稿只保留前一条和原引用，内容差异大的两条都返回', async t => {
  const first = '下午备课，把三页练习压成了一张表。';
  const similar = '下午备课时把三页练习，压成了一张表！';
  const other = '跑完校区才发现，笔记本还在前台。';
  let output = texts(first, similar);
  output.drafts[0].refs = ['K1'];
  const f = fixture(t, { mobileAi: { enabled: true }, generate: () => output });
  assert.deepEqual((await f.http(moments, { column: 'daily' }, 200)).drafts, [output.drafts[0]]);
  output = texts(first, other);
  assert.deepEqual((await f.http(moments, { column: 'daily' }, 200)).drafts, output.drafts);
  output = texts(first, other, similar);
  assert.deepEqual((await f.http(moments, { column: 'daily' }, 200)).drafts, output.drafts.slice(0, 2));
  output = texts('中午，备课。', '下午备课。'); // 共有“午备”“备课”，并集四组，正好达到 0.5。
  assert.deepEqual((await f.http(moments, { column: 'daily' }, 200)).drafts, [output.drafts[0]]);
  output = texts('早', '早', '好');
  assert.deepEqual((await f.http(moments, { column: 'daily' }, 200)).drafts, [output.drafts[0], output.drafts[2]]);
});

test('朋友圈去重只比较通过出站检查的文案，实名案例不挤掉脱敏版本', async t => {
  const output = texts('张老师把家长会通知改成了三行。', '某老师把家长会通知改成了三行。');
  const f = fixture(t, { mobileAi: { enabled: true }, generate: () => output });
  assert.deepEqual((await f.http(moments, { column: 'case' }, 200)).drafts, [output.drafts[1]]);
});

test('F10 旧 scene=customer_case 与新 column=case 共用案例脱敏和红线', async t => {
  const calls = [];
  const f = fixture(t, { mobileAi: { enabled: true }, generate(context) {
    calls.push(context);
    return texts('明德培训学校的张老师报名花了 3980 元。', '星河培训中心的李校长支付 2 万元。');
  } });
  for (const body of [{ scene: 'customer_case' }, { column: 'case' }]) {
    assert.equal((await f.http(moments, body, 422)).code, 'DRAFTS_BLOCKED');
  }
  assert.deepEqual(calls.map(ctx => ctx.column), ['case', 'case']);
});

test('四栏目优先于旧场景，按公司周末生成四段社群动态', async t => {
  let system, context;
  const four = '今天一起聊备课。\n先给练习分组。\n大家怎么分组？\n下周聊复盘。';
  const f = fixture(t, { mobileAi: { enabled: true }, readProfile: () => ({ timezone: 'Asia/Tokyo', products: [] }),
    generate(ctx, _, prompt) { system = prompt; context = ctx; return texts(four, four); } });
  for (const [column, expected] of Object.entries({ video_forward: '视频号转发导语', case: '脱敏客户案例', insight: 'AI+教育干货', daily: '真实工作日常' })) {
    const result = await f.http(moments, { column, scene: 'ignored' }, 200);
    assert.equal(result.column, column);
    assert.equal(result.format, undefined);
    assert.ok(system.includes(expected));
    assert.equal(context.scene, undefined);
  }
  for (const bad of [{}, { column: null }, { column: 'promotion', scene: 'holiday' }]) await f.http(moments, bad, 400);
  f.advance(Date.parse('2026-12-11T15:10:00Z') - f.now()); // 周五 UTC、上海仍周五，东京已周六
  for (let day = 0; day < 3; day++) {
    const seller = f.person('day' + day);
    const result = await f.http(moments, { column: 'insight' }, 200, seller.token);
    assert.equal(result.format, day < 2 ? 'weekend_4part' : undefined);
    assert.equal(system.includes('开场、干货、互动问题、下周预告'), day < 2);
    f.advance(86400000);
  }
});

test('逐条拦截 P0 和广告极限词，保留其余红线的级别和类别，不回传命中原文', async t => {
  let output;
  const f = fixture(t, { mobileAi: { enabled: true }, generate: () => output });
  output = texts('这是最好的。', '全网第一。', '说话别像个白痴。');
  const result = await f.http(moments, scene, 200);
  assert.deepEqual(result.drafts, [{ ...output.drafts[2], redline: [{ level: 'P1', category: 'service_attitude' }] }]);
  output = texts('保证回本', '一起整理课件。');
  output.drafts[0].style = '不要';
  assert.deepEqual((await f.http(moments, scene, 200)).drafts, [output.drafts[1]]);
  output = texts('全网第一', '保证回本');
  assert.equal((await f.http(moments, scene, 422)).code, 'DRAFTS_BLOCKED');
  output = texts('访问 https://example.test', '工作日常');
  assert.equal((await f.http(moments, scene, 502)).code, 'AI_OUTPUT_INVALID');
  output = texts('资料见 example.cn/class', '工作日常');
  assert.equal((await f.http(moments, scene, 502)).code, 'AI_OUTPUT_INVALID');
  const safeCase = '某机构的某老师复盘了XX万预算的分配。';
  for (const text of ['明德培训学校刚完成了复盘。', '张老师分享了经验。', '花了 12.5 万元。']) {
    output = texts(text, safeCase);
    assert.deepEqual((await f.http(moments, { column: 'case' }, 200)).drafts, [output.drafts[1]]);
  }
});

test('生成期间开启养号，旧提示词生成的内容不会返回', async t => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const f = fixture(t, { mobileAi: { enabled: true }, async generate() {
    entered.resolve();
    await resume.promise;
    return texts('产品介绍', '今日优惠');
  } });
  const pending = f.http(moments, { column: 'video_forward' }, 409);
  await entered.promise;
  await f.http(nurture, { active: true }, 200);
  resume.resolve();
  assert.equal((await pending).code, 'NURTURE_MODE');
});

test('养号按人持久化、忽略产品、手动停止，重试不续期，第十四天到期瞬间恢复', async t => {
  let system, context, queries = 0;
  const f = fixture(t, { mobileAi: { enabled: true }, loadKnowledge() { queries++; return { status: 'matched', candidates }; },
    generate(ctx, _, prompt) { system = prompt; context = ctx; return texts('整理了一下书桌。', '今日售价 888 元。'); } });
  const start = f.now();
  const other = f.person('other');
  const state = (await f.http(nurture, { active: true }, 200)).nurture;
  assert.deepEqual(state, { active: true, since: new Date(start).toISOString(), until: new Date(start + 14 * 86400000).toISOString() });
  assert.equal((await f.http(today, undefined, 200, other.token)).nurture.active, false);
  assert.equal((await f.http(moments, { column: 'video_forward' }, 409)).code, 'NURTURE_MODE');
  const result = await f.http(moments, { ...scene, column: 'daily' }, 200);
  assert.equal(result.nurture, true);
  assert.equal(result.drafts.length, 1);
  assert.equal(context.product, '');
  assert.ok(!JSON.stringify(context).includes('p1'));
  assert.match(system, /养号.*不推产品、不报价、不带转发导语/);
  assert.equal(queries, 0);
  f.advance(60000);
  assert.deepEqual((await f.http(nurture, { active: true }, 200)).nurture, state);
  assert.equal((await f.http(nurture, { active: false }, 200)).nurture.active, false);
  const again = (await f.http(nurture, { active: true }, 200)).nurture;
  f.advance(14 * 86400000 - 1);
  const fresh = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: 'wwDraft', userId: 'seller' }).token;
  assert.deepEqual((await f.http(today, undefined, 200, fresh)).nurture, again);
  f.advance(1);
  assert.equal((await f.http(moments, { ...scene, column: 'video_forward' }, 200, fresh)).nurture, false);
  assert.equal(context.product, '新版教材');
});

test('本人当天打卡按发布时间归档、就近占档，跨人和跨日不能撤销', async t => {
  const f = fixture(t), other = f.person('other');
  const original = await f.http(today, undefined, 200);
  assert.deepEqual(original.slots.map(s => [s.at, s.required, s.done]), [
    ['09:40', true, false], ['12:10', false, false], ['17:40', false, false], ['20:40', true, false]]);
  const post = (time, column = 'insight') => ({ postedAt: '2026-12-08T' + time + ':00+08:00', column });
  await f.http(checkin, post('17:45'), 200);
  await f.http(checkin, post('09:45'), 200);
  const r = await f.http(checkin, post('17:46', 'case'), 200);
  assert.deepEqual(r.slots.map(s => s.done), [true, false, true, true]);
  assert.equal(r.slots[3].postedAt, r.checkins[2].postedAt);
  assert.deepEqual(r.warnings.map(w => w.code), ['TOO_MANY_PROMOS']);
  assert.equal(r.ratio.promo, 2);
  assert.equal(r.ratio.case, 1);
  assert.match(r.ratio.hint, /日常/);
  const id = r.checkins[2].id;
  await f.http(undo(id), {}, 404, other.token);
  await f.http(checkin, post('17:46'), 200, other.token);
  assert.equal((await f.http(undo(id), {}, 200)).slots[3].done, false);
  await f.http(undo(id), {}, 404);
  const last = await f.http(checkin, { column: 'daily' }, 200);
  assert.deepEqual(last.warnings.map(w => w.code), ['TOO_CLOSE']);
  assert.equal((await f.http(checkin, { column: 'case' }, 409)).code, 'DUPLICATE_CHECKIN');
  for (const invalid of [{ column: 'daily', postedAt: 'invalid' }, { column: 'daily', postedAt: f.now() + 1 }, { column: 'daily', postedAt: f.now() - 86400000 }, { column: 'wrong' }]) {
    await f.http(checkin, invalid, 400);
  }
  f.advance(1000);
  const next = await f.http(today, undefined, 200);
  assert.equal(next.checkins.length, 0);
  assert.deepEqual(next.warnings.map(w => w.code), ['TOO_CLOSE']);
  await f.http(undo(last.checkins.at(-1).id), {}, 404);
  f.advance(2 * 3600000 - 1000);
  assert.deepEqual((await f.http(today, undefined, 200)).warnings, []);
});

test('近十条使用互斥类别，目标 4:4:2 时清除提示；并发重复打卡仅一次成功', async t => {
  const f = fixture(t);
  const cols = ['daily','insight','video_forward','insight','video_forward','daily','daily','daily','daily','case','case'];
  for (const [i, column] of cols.entries()) await f.http(checkin, { column, postedAt: f.now() - (cols.length - i) * 60000 }, 200);
  const r = await f.http(today, undefined, 200);
  assert.deepEqual(r.ratio, { promo: 4, daily: 4, case: 2, target: { promo: 4, daily: 4, case: 2 }, hint: '' });
  assert.equal(r.checkins.length, 11);
  const handler = f.routes.get(checkin);
  const requests = await Promise.all([0, 1].map(() => handler(new Request('https://example.test' + checkin, {
    method: 'POST', headers: { authorization: 'Bearer ' + f.seller.token, 'content-type': 'application/json' },
    body: JSON.stringify({ column: 'daily' }) }))));
  assert.deepEqual(requests.map(r => r.status).sort(), [200, 409]);
});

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
    const saved = await f.http(checkin, { column: 'daily' }, 200);
    f.storage.transaction(() => f.storage.read(db => db.prepare("UPDATE moments_checkins SET tenant_key='another' WHERE id=?").run(saved.checkins[0].id)));
    assert.equal((await f.http(today, undefined, 200)).checkins.length, 0);
    await f.http(undo(saved.checkins[0].id), {}, 404);
    f.company.tenantKey = 'another';
    for (const [path, body] of cases) await f.http(path, body, 403);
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
  const f = fixture(t, { mobileAi: { enabled: true }, generate: undefined, random: () => 0,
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
  assert.deepEqual(prompt.angles, ['一个容易忽略的细节', '日常遇到的小麻烦']);
  assert.equal(query, ['新版教材 新品介绍 练习', ...prompt.angles].join(' '));
  assert.equal(prompt.knowledge[0].excerpt, candidates[0].excerpt);
  assert.deepEqual(result, { ...drafts(['K1']), knowledge: [{ ref: 'K1', title: '教材', url: candidates[0].url }], knowledgeStatus: 'matched', column: null, nurture: false });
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
  assert.deepEqual(await f.http(moments, scene, 200), { ...drafts([]), knowledge: [], knowledgeStatus: 'failed', column: null, nurture: false });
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

test('案例和养号保留“千万别踩坑”，仍拦截千万级金额', async t => {
  const output = texts('千万别踩坑，开课前记得试一下话筒。', '预算一千万元。');
  const f = fixture(t, { mobileAi: { enabled: true }, generate: () => output });
  assert.deepEqual((await f.http(moments, { column: 'case' }, 200)).drafts, [output.drafts[0]]);
  await f.http(nurture, { active: true }, 200);
  assert.deepEqual((await f.http(moments, { column: 'daily' }, 200)).drafts, [output.drafts[0]]);
});

test('朋友圈风格和正文共用本条引用，任一未核价就清空核价依据', async t => {
  const f = fixture(t, { mobileAi: { enabled: true },
    loadKnowledge: async () => ({ status: 'matched', candidates: [
      { ...candidates[0], excerpt: '学费15000元' }, { ...candidates[0], ref: 'K2', excerpt: '教材100元' },
    ] }),
    generate: () => ({ drafts: [
      { style: '100元', text: '今天分享一本新教材。', refs: ['K1'] },
      { style: '1万5和100元', text: '教材100元，附练习题。', refs: ['K1', 'K2'] },
      { style: '200元', text: '练习册100元。', refs: ['K2'] },
    ] }),
  });
  const { drafts } = await f.http(moments, scene, 200);
  assert.deepEqual(drafts.map(row => row.style), ['［待核价］', '1万5和100元', '［待核价］']);
  assert.deepEqual(drafts.map(row => row.priceVerification), [
    { priceUnverified: true, citations: [] }, { priceUnverified: false, citations: ['K2', 'K1'] },
    { priceUnverified: true, citations: [] },
  ]);
});

test('朋友圈只按本条引用中的金额核价，案例和养号仍拒绝报价', async t => {
  const f = fixture(t, { mobileAi: { enabled: true },
    loadKnowledge: async () => ({ status: 'matched', candidates: [{ ...candidates[0], excerpt: '100人，价格1.58万' }] }),
    generate: async ({ knowledge }) => ({ drafts: [
      { style: '自然', text: '课程学费一万五千八。', refs: knowledge.map(row => row.ref) },
      { style: '分享', text: '新教材只要100元。', refs: knowledge.map(row => row.ref) },
      { style: '轻松', text: '本次活动收费15800元。', refs: [] },
    ] }),
  });
  const result = await f.http(moments, scene, 200);
  assert.deepEqual(result.drafts.map(row => row.text), ['课程学费一万五千八。','新教材只要［待核价］。','本次活动收费［待核价］。']);
  assert.deepEqual(result.drafts.map(row => row.priceVerification.priceUnverified), [false,true,true]);
  assert.ok(!JSON.stringify(result.knowledge).includes('1.58万'));
  await f.http(moments, { column: 'case' }, 422);
  await f.http('/sales/m-api/moments/nurture', { active: true }, 200);
  await f.http(moments, { column: 'daily' }, 422);
});
