import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { localRequest, writeResponse } from '../sales-inbox/node-http.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createFeishuReplyKnowledge, sidebarKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createMobileAiBudget } from '../sales-inbox/modules/mobile-api/ai-budget.mjs';
import { createCrmV2WriteHook } from '../sales-inbox/modules/crm-v2/sync.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createCoachModel } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { coachRouteSpec, createCoachRoute } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { withCustomerStreamAbort } from '../sales-inbox/modules/sidebar/customer-streams.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const corpId = 'wwCoach', externalId = 'external', customerId = weComCustomerId(corpId, externalId);
const knowledge = { ref: 'K1', title: '销售原则', url: 'https://example.test/wiki#p', excerpt: '了解教材与练习需求' };
const diagnosis = '{"section":"diagnosis"}\n{"delta":"客户在选教材。"}\n';
const approach = '{"section":"approach"}\n{"delta":"先询问科目。"}\n';
const drafts = [{ text: '您准备教什么科目？', refs: ['K1'] }, { text: '需要哪类练习？', refs: [] }];
const frame = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\r\n\r\n';
const done = 'data: [DONE]\r\n\r\n';
const encoder = new TextEncoder();
const decodeEvent = block => {
  const [name, data] = block.trimEnd().split('\n');
  return { name: name.slice(7), data: JSON.parse(data.slice(6)) };
};
const events = async r => (await r.text()).trimEnd().split('\n\n').map(decodeEvent);

function fixture(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sidebar-coach-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const office = { employeeRoles: {} };
  const accounts = createSalesAccounts({ storage, office });
  const sessions = createMobileSessions({ storage, accounts });
  const { id } = accounts.directory.login({ tenantKey: 'tenant', appId: 'app', userId: 'seller', openId: 'ou_s', name: '销售' });
  accounts.directory.bind(id, { corpId, userId: 'seller' });
  storage.transaction(() => storage.read(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)')
    .run(id, '["sales_rep"]', '["east"]')));
  const { token } = sessions.issue(id, { sessionKind: 'sales_wecom', corpId, userId: 'seller' });
  const { mobileAuth } = createMobileAuthRoutes({ storage, accounts, companyIdentity: () => ({ tenantKey: 'tenant' }) });
  const registry = activeStreamsFor(storage);
  const messages = Array.from({ length: 35 }, (_, i) => ({ direction: 'incoming', text: '消息' + i }));
  storage.setCustomerWriteHook(withCustomerStreamAbort(storage, createCrmV2WriteHook({ storage })));
  const lead = { id: customerId, owner: { id }, name: '客户', wecom: { corpId, externalId }, crmV2: { stage: 'new' } };
  storage.insertCustomer(lead);
  let active = 0;
  const upstream = {}, logs = [];
  const fetchImpl = async (_, init) => {
    assert.equal(storage.read(db => db.isTransaction), false);
    const body = JSON.parse(init.body);
    assert.equal(body.stream, true);
    upstream.context = JSON.parse(body.messages[1].content);
    upstream.signal = init.signal;
    return new Response(new ReadableStream({
      start(controller) { upstream.controller = controller; },
      cancel() { upstream.cancelled = true; },
    }));
  };
  const budget = createMobileAiBudget({ storage, mobileAi: { enabled: true, ...options.mobileAi } });
  const route = createCoachRoute({ storage, mobileAuth, budget, streams: {
    register(filter) {
      const handle = registry.register(filter);
      active++;
      return { signal: handle.signal, release() { active--; handle.release(); } };
    },
  }, chatWorkspace: { customerFactsCompact: () => ({ count: 35 }), readMessages: () => messages },
  loadKnowledge: () => ({ status: 'matched', candidates: [knowledge] }), log: entry => logs.push(entry),
  generate: createCoachModel({ fetchImpl, modelOptions: () => ({ apiKey: 'fixture', model: 'fixture' }),
    ai: { admit() {}, settle() {} }, sandbox: { check() {} } }), ...options });
  function request(body = { customerId }, signal, bearer = token) {
    return new Request('http://localhost' + coachRouteSpec.path, { method: 'POST', signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer }, body: JSON.stringify(body) });
  }
  function send(raw) { upstream.controller.enqueue(encoder.encode(raw)); }
  return { id, folder, storage, lead, sessions, accounts, office, token, upstream, logs, budget, active: () => active,
    request, route, post: (...args) => route(request(...args)), send, fetchImpl,
    finish(items = drafts) { send(frame(approach + JSON.stringify({ drafts: items })) + done); } };
}

test('逐段交付、跨 UTF-8 和模型帧边界、限最近 30 条、只返回知识出处', async t => {
  let f;
  f = fixture(t, { confirmedBatch: async args => {
    assert.deepEqual(args, { personId: f.id, bindingId: f.sessions.verify(f.token).session.bindingId, customerId, batchId: 's1' });
    return { text: '截图私密原文' };
  } });
  const r = await f.post({ corpId, externalId, batchIds: ['s1'], pastedText: '粘贴私密原文', question: '问哪科？' });
  assert.equal(r.status, 200);
  for (const [key, value] of Object.entries({ 'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store', 'x-accel-buffering': 'no' })) assert.equal(r.headers.get(key), value);
  const reader = r.body.getReader();
  const next = async () => decodeEvent(new TextDecoder().decode((await reader.read()).value));
  assert.partialDeepStrictEqual(await next(), { name: 'meta', data: { customerId, evidenceCoverage: 'chat', knowledgeStatus: 'matched',
    knowledge: [{ ref: 'K1', title: knowledge.title, url: knowledge.url }] } });
  assert.equal(f.upstream.context.messages.length, 30);
  assert.equal(f.upstream.context.messages[0].text, '消息5');
  assert.deepEqual(f.upstream.context.screenshots, ['截图私密原文']);
  assert.equal(f.upstream.context.knowledge[0].text, knowledge.excerpt);
  const bytes = encoder.encode(frame(diagnosis.slice(0, 8)) + frame(diagnosis.slice(8)));
  for (const byte of bytes) f.upstream.controller.enqueue(Uint8Array.of(byte));
  assert.deepEqual(await next(), { name: 'section', data: { name: 'diagnosis' } });
  assert.deepEqual(await next(), { name: 'delta', data: { text: '客户在选教材。' } });
  f.send(frame('{"delta":"需要确认。"}\n'));
  assert.equal((await next()).data.text, '需要确认。');
  f.finish();
  assert.deepEqual(await next(), { name: 'section', data: { name: 'approach' } });
  assert.equal((await next()).name, 'delta');
  assert.deepEqual(await next(), { name: 'drafts', data: { items: drafts.map((d, i) => ({ ...d, id: 'D' + (i + 1),
    priceVerification: { priceUnverified: false, citations: [] } })) } });
  assert.deepEqual(await next(), { name: 'done', data: {} });
  assert.equal((await reader.read()).done, true);
  assert.equal(f.active(), 0);
  assert.deepEqual(Object.keys(f.logs[0]).sort(), ['charCount','code','customerId','elapsedMs']);
  assert.equal(f.storage.read(db => db.prepare("SELECT count(*) n FROM documents WHERE body LIKE '%私密原文%' OR body LIKE '%您准备教什么科目%'").get().n), 0);
});

test('F9 无知识时逐句核价，跨 delta 和模型帧的金额不提前发出，段尾也检查', { timeout: 5000 }, async t => {
  const f = fixture(t, { loadKnowledge: () => ({ status: 'unconfigured', candidates: [] }) });
  const reader = (await f.post()).body.getReader();
  t.after(() => reader.cancel());
  const next = async () => decodeEvent(new TextDecoder().decode((await reader.read()).value));
  f.send(frame('{"section":"diagnosis"}\n{"delta":"先确认人数。费用39"}\n'));
  assert.equal((await next()).name, 'meta');
  assert.equal((await next()).data.name, 'diagnosis');
  assert.deepEqual(await next(), { name: 'delta', data: { text: '先确认人数。' } });
  f.send(frame('{"delta":"80 元！报价 3980"}\n{"section":"approach"}\n'));
  assert.equal((await next()).data.text, '费用［待核价］！');
  assert.equal((await next()).data.text, '报价 ［待核价］');
  assert.equal((await next()).data.name, 'approach');
  f.send(frame('{"delta":"3980 元；先核实？再说\\n学费3980"}\n' + JSON.stringify({ drafts: [
    { text: '具体费用3980 元，确认后再回复您。', refs: [] }, { text: '请问有几位？', refs: [] },
  ] })) + done);
  for (const text of ['［待核价］；', '先核实？', '再说\n', '学费［待核价］']) {
    assert.deepEqual(await next(), { name: 'delta', data: { text } });
  }
  assert.deepEqual(await next(), { name: 'drafts', data: { items: [
    { id: 'D1', text: '具体费用［待核价］，确认后再回复您。', refs: [], priceVerification: { priceUnverified: true, citations: [] } },
    { id: 'D2', text: '请问有几位？', refs: [], priceVerification: { priceUnverified: false, citations: [] } },
  ] } });
  assert.equal((await next()).name, 'done');
});

test('F9 流式说明查知识原文，草稿只按各自引用的完整数字核准', async t => {
  const f = fixture(t, { loadKnowledge: () => ({ status: 'matched', candidates: [
    { ...knowledge, excerpt: '课程学费 3980 元。' },
    { ...knowledge, ref: 'K2', title: '价格3980', excerpt: '其他方案 13980 元，预付 500。' },
  ] }) });
  const response = await f.post();
  f.send(frame('{"section":"diagnosis"}\n{"delta":"课程3980 元。另收980元。"}\n'));
  const quoted = { text: '学费3980 元，预付500块。', refs: ['K1', 'K2'] };
  f.finish([quoted, { text: '费用3980 元', refs: ['K2'] }, { text: '价格3980', refs: [] }]);
  const output = await events(response);
  assert.deepEqual(output.filter(e => e.name === 'delta').map(e => e.data.text), ['课程3980 元。', '另收［待核价］。', '先询问科目。']);
  const blocked = { priceUnverified: true, citations: [] };
  assert.deepEqual(output.at(-2).data.items, [
    { id: 'D1', ...quoted, priceVerification: { priceUnverified: false, citations: ['K1', 'K2'] } },
    { id: 'D2', text: '费用［待核价］', refs: ['K2'], priceVerification: blocked },
    { id: 'D3', text: '价格［待核价］', refs: [], priceVerification: blocked },
  ]);
});

test('F9 同一条草稿有未核准金额则整条隐藏金额，不影响非金额数字和原始红线检查', async t => {
  const f = fixture(t, { loadKnowledge: () => ({ status: 'matched', candidates: [{ ...knowledge, excerpt: '课程 3980 元' }] }) });
  const response = await f.post();
  f.send(frame(diagnosis));
  f.finish([
    { text: '2人，3980元或1.2万，另收3k。', refs: ['K1'] },
    { text: '收费：800，学费500，价格为600，报价700，费用900。', refs: [] },
    { text: '30天赚800元', refs: [] },
  ]);
  const items = (await events(response)).at(-2).data.items;
  assert.deepEqual(items.map(item => item.text), ['2人，［待核价］或［待核价］，另收［待核价］。',
    '收费：［待核价］，学费［待核价］，价格为［待核价］，报价［待核价］，费用［待核价］。']);
  for (const item of items) assert.deepEqual(item.priceVerification, { priceUnverified: true, citations: [] });
});

test('Harness 代理透传 Bearer、心跳与客户端取消', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t);
  const client = new AbortController();
  const proxy = createWorkbenchProxy('http://127.0.0.1:4041', 'p'.repeat(32), async (_, init) => {
    assert.equal(init.headers.get('authorization'), 'Bearer ' + f.token);
    return f.post({ customerId }, init.signal);
  });
  const r = await proxy(coachRouteSpec, f.request({ customerId }, client.signal));
  const reader = r.body.getReader();
  assert.equal(decodeEvent(new TextDecoder().decode((await reader.read()).value)).name, 'meta');
  t.mock.timers.tick(15_000);
  assert.equal(new TextDecoder().decode((await reader.read()).value), ': heartbeat\n\n');
  client.abort();
  assert.equal(decodeEvent(new TextDecoder().decode((await reader.read()).value)).data.code, 'CLIENT_DISCONNECTED');
  assert.equal((await reader.read()).done, true);
  assert.ok(f.upstream.signal.aborted);
  assert.equal(f.active(), 0);
});

test('Harness 代理按手机 API 路径和凭据格式转发授权，手机请求可取消', async () => {
  const customers = '/sales/m-api/customers';
  const proxyToken = 'p'.repeat(32);
  const token = 'Az_-' + 'B'.repeat(39);
  const valid = 'bEaReR dsh_m_' + token;
  let upstream;
  const proxy = createWorkbenchProxy('http://127.0.0.1:4041', proxyToken, async (_, init) => {
    upstream = init;
    return new Response(null, { status: 204 });
  });
  for (const { path = customers, manager = false, authorization = valid, expected = null, mobile = true } of [
    { expected: valid },
    { manager: true, expected: 'Bearer ' + proxyToken },
    { path: '/sales/team-api/customers', mobile: false },
    { authorization: 'Bearer DSH_M_' + token },
    { authorization: 'Bearer dsh_m_' + token.slice(1) },
    { authorization: 'Bearer dsh_m_' + token.slice(1) + '.' },
    { authorization: 'Bearer  dsh_m_' + token },
  ]) {
    const client = new AbortController();
    const request = new Request('https://example.test' + path, { headers: { authorization }, signal: client.signal });
    const result = await proxy(routeFor(path), request, manager);
    assert.equal(result.status, 204);
    assert.equal(upstream.headers.get('authorization'), expected);
    client.abort();
    assert.equal(upstream.signal.aborted, mobile);
  }
});

test('知识匹配使用三类文本、保留段落链接和 K1–K5，旧检索仍取三条', async () => {
  const content = ['退款', '折扣', '授权', '退款', '折扣', '授权'].map((word, i) =>
    '<p id="p' + i + '">' + word + '由双方根据实际购买的教材和适用条件进行确认。</p>').join('');
  const load = createFeishuReplyKnowledge(async () => ({ document: { content } }), { DSH_SALES_FEISHU_PRINCIPLES_NODE: 'policy' });
  const input = { messages: [{ direction: 'incoming', text: '退款' }], pastedText: '折扣', question: '授权' };
  const found = await sidebarKnowledge(load, input);
  assert.equal(found.knowledgeStatus, 'matched');
  assert.deepEqual(found.knowledge.map(k => k.ref), ['K1','K2','K3','K4','K5']);
  for (const k of found.knowledge) assert.match(k.url, /policy#p\d$/);
  for (const term of ['退款','折扣','授权']) assert.ok(found.knowledge.some(k => k.text.includes(term)));
  assert.equal((await load({ messages: [{ direction: 'incoming', text: '退款折扣授权' }] })).candidates.length, 3);
  assert.deepEqual(await sidebarKnowledge(async () => { throw Error(); }, input), { knowledge: [], knowledgeStatus: 'failed' });
});

test('授权和参数错误在 SSE 前以 JSON 返回；未确认批次不扣配额', async t => {
  const f = fixture(t, { mobileAi: { dailyLimit: 1 } });
  f.storage.insertCustomer({ ...f.lead, id: 'theirs', owner: { id: 'other' } });
  f.storage.insertCustomer({ ...f.lead, id: 'foreign-tenant', tenantKey: 'else' });
  f.storage.insertCustomer({ ...f.lead, id: 'foreign', wecom: { corpId: 'wwOther' } });
  f.office.employeeRoles[f.id] = { boss: 'boss' };
  const boss = f.sessions.issue(f.id, { sessionKind: 'boss_feishu' }).token;
  for (const [body, status, code, token] of [
    [{ customerId: 'foreign-tenant' }, 404, 'CUSTOMER_NOT_FOUND'], [{ customerId: 'theirs' }, 404, 'CUSTOMER_NOT_FOUND'], [{ customerId: 'foreign' }, 404, 'CUSTOMER_NOT_FOUND'],
    [{ customerId, corpId: 'wwOther' }, 404, 'CUSTOMER_NOT_FOUND'], [{ corpId, externalId: 'absent' }, 404, 'CUSTOMER_NOT_FOUND'],
    [{ customerId, pastedText: '😀'.repeat(6001) }, 400, 'INVALID_ARGUMENT'],
    [{ customerId, question: '字'.repeat(301) }, 400, 'INVALID_ARGUMENT'],
    [{ customerId, batchIds: [123] }, 400, 'INVALID_ARGUMENT'], [{ customerId, batchIds: ['absent'] }, 409, 'BATCH_NOT_CONFIRMED'],
    [{ customerId, pastedText: '字'.repeat(22_000) }, 413, 'BODY_TOO_LARGE'],
    [{ customerId }, 403, 'MOBILE_SCOPE_FORBIDDEN', boss],
  ]) {
    const r = await f.post(body, undefined, token);
    assert.equal(r.status, status);
    assert.equal((await r.json()).code, code);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(f.active(), 0);
  }
  const ok = await f.post({ customerId, pastedText: '😀'.repeat(6000), question: '问'.repeat(300) });
  f.send(frame(diagnosis)); f.finish();
  assert.equal((await events(ok)).at(-1).name, 'done');
  const over = await f.post();
  assert.equal(over.status, 429);
  assert.equal((await over.json()).code, 'AI_QUOTA_EXCEEDED');
});

test('真实 core 装配路由、默认关闭 503', async t => {
  const f = fixture(t);
  assert.equal(routeFor(coachRouteSpec.path).bodyLimit, 65536);
  const core = createWorkbenchCore({ dataDir: f.folder, fetch: f.fetchImpl, config: {
    company: { tenantKey: 'tenant' }, workerHome: f.folder, platform: 'linux', syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) },
  } });
  try {
    const r = await core.routes.get(coachRouteSpec.path)(f.request());
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'AI_DISABLED');
  } finally { await core.stop(); }
});

test('G25 真实 core 从客户来信识别全局拒联，在 CRM 标志更新前拦截军师', async t => {
  const f = fixture(t);
  // 聊天统一读证据表（采集器 profile.chats 已退役）。
  createEvidenceStore(f.storage.open()).appendMessages([
    ['stop', '2026-12-10T01:00:00Z', '以后不要再联系我'], ['ask', '2026-12-10T02:00:00Z', '请问怎么报名？'],
  ].map(([nativeId, at, content]) => ({ tenantKey: 'tenant', corpId, customerId, nativeId, source: 'screenshot_vlm',
    direction: 'incoming', content, occurredAt: Date.parse(at) })));
  assert.ok(!f.storage.getCustomer(customerId).body.crmV2.contactRestricted);
  const core = createWorkbenchCore({ dataDir: f.folder, fetch: f.fetchImpl, config: {
    company: { tenantKey: 'tenant' }, workerHome: f.folder, platform: 'linux', syncDaemon: false,
    mobileAi: { enabled: true }, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) },
  } });
  try {
    const response = await core.routes.get(coachRouteSpec.path)(f.request());
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'CONTACT_RESTRICTED');
    assert.deepEqual(f.storage.doc('mobile-ai-daily-usage').entries(), []);
    assert.equal(f.upstream.signal, undefined);
  } finally { await core.stop(); }
});

test('真实 core 流式调用使用已装配聊天和假模型，并与通用问答共用名额', async t => {
  const f = fixture(t);
  const core = createWorkbenchCore({ dataDir: f.folder, fetch: f.fetchImpl, config: {
    company: { tenantKey: 'tenant' }, workerHome: f.folder, platform: 'linux', syncDaemon: false, mobileAi: { enabled: true, dailyLimit: 1 },
    env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32), DEEPSEEK_API_KEY: 'fixture' },
    confirmedBatch: () => ({ text: '截图资料' }),
  } });
  try {
    const call = { id: 'call-fixture', customerId, tenant: 'tenant', occurredAt: '2026-11-01T01:00:00Z',
      duration: 32, state: 'ready', transcriptVersion: 1, transcript: { text: '确认参会人选', segments: [] } };
    f.storage.transaction(() => f.storage.read(db => db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)')
      .run(call.id, customerId, call.tenant, 'fixture-hash', call.occurredAt, JSON.stringify(call))));
    const r = await core.routes.get(coachRouteSpec.path)(f.request({ customerId, batchIds: ['one'] }));
    assert.equal(r.status, 200);
    assert.deepEqual(f.upstream.context.screenshots, ['截图资料']);
    assert.deepEqual(f.upstream.context.messages, []);
    assert.deepEqual(f.upstream.context.latestCall, { occurredAt: call.occurredAt, duration: 32, summary: call.transcript.text });
    assert.equal(Object.keys(f.upstream.context.portrait).length, 6);
    assert.ok(f.upstream.context.products.length && f.upstream.context.products.every(name => typeof name === 'string'));
    f.send(frame(diagnosis)); f.finish(drafts.map(d => ({ ...d, refs: [] })));
    const output = await events(r);
    assert.equal(output[0].data.evidenceCoverage, 'none');
    assert.equal(output.at(-1).name, 'done');
    const path = '/sales/m-api/coach/general';
    const over = await core.routes.get(path)(new Request('https://example.test' + path, {
      method: 'POST', headers: f.request().headers, body: JSON.stringify({ question: '如何了解教材', requestId: 'shared-budget' }),
    }));
    assert.equal(over.status, 429);
    assert.equal((await over.json()).code, 'AI_QUOTA_EXCEEDED');
  } finally { await core.stop(); }
});

test('校验已确认批次期间断开，尚未开始 SSE 和上游请求', async t => {
  const entered = Promise.withResolvers(), batch = Promise.withResolvers();
  const f = fixture(t, { confirmedBatch() { entered.resolve(); return batch.promise; } });
  const client = new AbortController();
  const pending = f.post({ customerId, batchIds: ['slow'] }, client.signal);
  await entered.promise;
  client.abort();
  const r = await pending;
  assert.equal(r.status, 499);
  assert.equal((await r.json()).code, 'CLIENT_DISCONNECTED');
  assert.equal(f.active(), 0);
  batch.resolve({ text: '迟到的内容' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.upstream.signal, undefined);
  assert.deepEqual(f.storage.doc('mobile-ai-daily-usage').entries(), []);
});

test('草稿条数、长度、联系方式、引用和截断都在 drafts 事件前校验', async t => {
  const f = fixture(t);
  for (const items of [[drafts[0]], Array(4).fill(drafts[0]), ...[
    { text: '😀'.repeat(181) }, { text: '欢迎拨打 １３８-１２３４-５６７８' }, { text: '加微信：sales_123' },
    { text: '发邮件到 a@b.test' }, { text: 'www.example.test' }, { refs: ['K2'] },
  ].map(change => [{ ...drafts[0], ...change }, drafts[1]])]) {
    const r = await f.post();
    f.send(frame(diagnosis)); f.finish(items);
    const output = await events(r);
    assert.equal(output.at(-1).data.code, 'AI_OUTPUT_INVALID');
    assert.ok(!output.some(e => e.name === 'drafts' || e.name === 'done'));
    assert.equal(f.active(), 0);
  }
  const r = await f.post();
  f.send(frame(diagnosis + approach + '[bad]\n') + done);
  assert.equal((await events(r)).at(-1).data.code, 'AI_OUTPUT_INVALID');
  const truncated = await f.post();
  f.send(frame(diagnosis)); f.upstream.controller.close();
  assert.equal((await events(truncated)).at(-1).data.code, 'AI_OUTPUT_INVALID');
  const valid = await f.post();
  f.send(frame(diagnosis)); f.finish([...drafts, { text: '😀'.repeat(180), refs: [] }]);
  assert.equal((await events(valid)).find(e => e.name === 'drafts').data.items.length, 3);
});

for (const [action, code] of Object.entries({
  '断开': 'CLIENT_DISCONNECTED', '超时': 'AI_TIMEOUT', '登出': 'MOBILE_LOGOUT', '解绑': 'MOBILE_BINDING_REVOKED',
  '转交': 'CUSTOMER_ACCESS_REVOKED', '企微删除': 'CUSTOMER_ACCESS_REVOKED',
  '移出销售': 'MOBILE_SALES_REVOKED',
})) {
  test('流中' + action + '立即中止模型并释放注册', async t => {
    const f = fixture(t, action === '超时' ? { timeoutMs: 200 } : {});
    const client = new AbortController();
    const r = await f.post({ customerId }, client.signal);
    const reader = r.body.getReader();
    f.send(frame(diagnosis));
    for (const name of ['meta','section','delta']) {
      assert.equal(decodeEvent(new TextDecoder().decode((await reader.read()).value)).name, name);
    }
    assert.equal(f.active(), 1);
    if (action === '断开') client.abort();
    if (action === '登出') f.sessions.revoke(f.token);
    if (action === '解绑') {
      f.accounts.directory.bind(f.id, { corpId, userId: 'seller2' });
      f.accounts.directory.unbindWecom(f.id, 'seller', corpId);
    }
    if (action === '转交') f.storage.updateCustomer(customerId, lead => { lead.owner.id = 'other'; return lead; }, { expectedVersion: 1 });
    if (action === '企微删除') {
      const updated = f.storage.updateCustomer(customerId, lead => ({ ...lead, wecom: { ...lead.wecom, removed: true } }), { expectedVersion: 1 });
      assert.equal(updated.body.crmV2.terminalReason, 'customer_deleted');
    }
    if (action === '移出销售') {
      // 模拟另一进程直接提交变更，没有本进程的主动断流通知。
      f.storage.transaction(() => f.storage.read(db => db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.id)));
      assert.equal(f.upstream.signal.aborted, false);
      f.send(frame('{"delta":"绝不能显示"}\n'));
    }
    const error = decodeEvent(new TextDecoder().decode((await reader.read()).value));
    assert.equal(error.name, 'error');
    assert.equal(error.data.code, code);
    assert.equal((await reader.read()).done, true);
    assert.equal(f.upstream.signal.aborted, true);
    assert.equal(f.active(), 0);
  });
}

test('转交回滚不断流，取消响应体也能释放上游', async t => {
  const f = fixture(t);
  const r = await f.post();
  assert.throws(() => f.storage.transaction(() => {
    f.storage.updateCustomer(customerId, lead => ({ ...lead, owner: { id: 'other' } }), { expectedVersion: 1 });
    assert.equal(f.upstream.signal.aborted, false);
    throw Error('rollback');
  }), /rollback/);
  f.send(frame(diagnosis)); f.finish();
  assert.equal((await events(r)).at(-1).name, 'done');
  const second = await f.post();
  await second.body.cancel();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.upstream.signal.aborted, true);
  assert.equal(f.active(), 0);
});

const published = new URL('https://mobile.example');
async function listen(t, handle) {
  const server = createServer(async (req, res) => {
    try {
      const request = localRequest(req, 'http:', [published], res);
      await writeResponse(res, await handle(request), req.method);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else { res.writeHead(error.status ?? 500); res.end(); }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}

for (const proxy of [false, true]) for (const mode of ['json', 'sse', 'disconnect']) {
  test((proxy ? 'Harness 代理' : '独立入口') + ' POST ' + mode, { timeout: 6000 }, async t => {
    const f = fixture(t);
    const upstream = await listen(t, async request => {
      if (mode !== 'json') return f.route(request);
      assert.deepEqual(await request.json(), { customerId });
      await nextTurn();
      return Response.json({ ok: true }, { status: request.signal.aborted ? 499 : 200 });
    });
    const forward = createWorkbenchProxy(upstream, 't'.repeat(32));
    const origin = proxy ? await listen(t, req => forward({ access: 'team' }, req)) : upstream;
    const client = new AbortController();
    const response = await fetch(origin + coachRouteSpec.path, { method: 'POST', signal: client.signal,
      headers: f.request().headers, body: JSON.stringify({ customerId }) });
    assert.equal(response.status, 200);
    if (mode === 'json') assert.deepEqual(await response.json(), { ok: true });
    else if (mode === 'sse') {
      f.send(frame(diagnosis));
      f.finish();
      assert.equal((await events(response)).at(-1).name, 'done');
    }
    else {
      await response.body.getReader().read();
      const disconnected = once(f.upstream.signal, 'abort');
      client.abort();
      await disconnected;
    }
  });
}

test('Harness 转发飞书回调时独立服务收到公开 HTTPS 地址', async t => {
  const origin = await listen(t, request => Response.json({ url: request.url }));
  const proxy = createWorkbenchProxy(origin, 't'.repeat(32));
  const url = new URL('/sales/m-api/auth/feishu/callback?state=test', published);
  const result = await proxy({ access: 'team' }, new Request(url));
  assert.equal(result.status, 200);
  assert.equal((await result.json()).url, url.href);
});
