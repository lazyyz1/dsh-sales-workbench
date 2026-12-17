import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { projectPortrait } from '../sales-inbox/modules/crm-v2/portrait.mjs';
import { resolveScreenshotVlm, screenshotServiceLabel } from '../sales-inbox/modules/merge/screenshot-vlm.mjs';
import { createMobileCustomersRoutes } from '../sales-inbox/modules/mobile-api/customers-routes.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

test('投影采用最近依据、保留人工清空和候选，需求回退并按关键词分类', () => {
  const field = (value = '', extra = {}) => ({ value, state: value ? 'value' : 'unknown', manual: false, items: [], candidates: [], ...extra });
  const evidence = { excerpt: '本部就在广州', at: '2026-12-10T12:00:00Z' };
  const candidates = [{ value: '英语和美术', at: evidence.at, excerpt: '还开了美术班' }];
  const view = { version: 'v', fields: {
    region: field('广州', { items: [evidence, { excerpt: '以前在广州', at: '2026-12-01T12:00:00Z' }] }),
    business: field('少儿英语', { manual: true, items: [evidence], candidates }),
    scale: field('120人单店'), focus: field(), needs: field('想了解儿童编程', { items: [evidence] }),
    concerns: field('', { manual: true, state: 'cleared' }), decision: field(),
  } };
  const { version, summary, fields } = projectPortrait(view);
  assert.equal(version, 'v');
  assert.equal(summary, '广州 · 少儿英语 · 120人单店');
  assert.deepEqual(Object.values(fields).map(f => f.label), ['所在城市','经营科目','校区与学员规模','核心需求方向','未转化卡点/顾虑','决策人关系']);
  assert.deepEqual(fields.city, { label: '所在城市', value: '广州', state: 'value', manual: false, quote: evidence.excerpt, at: evidence.at, candidates: [] });
  assert.deepEqual(fields.subject, { label: '经营科目', value: '少儿英语', state: 'value', manual: true, quote: null, at: null, candidates });
  assert.equal(fields.blocker.state, 'cleared');
  assert.equal(fields.decision.state, 'unknown');
  assert.deepEqual([fields.needDirection.category, fields.needDirection.value, fields.needDirection.at], ['少儿AI项目','想了解儿童编程',evidence.at]);
  for (const [value, category] of [['提升续费','招生获客'],['优化排课','校区经营'],['其他',null]]) {
    view.fields.focus = field(value);
    assert.equal(projectPortrait(view).fields.needDirection.category, category);
  }
  view.fields.focus = view.fields.concerns;
  assert.equal(projectPortrait(view).fields.needDirection.state, 'cleared');
});

test('修改、恢复、冲突和非法输入；详情摘要与队列共享档案提交', async t => {
  const f = fixture(t), id = weComCustomerId(f.corp, 'portrait-edit'), path = 'customers/' + id, url = path + '/portrait';
  f.customer(id, f.seller, { wecom: { corpId: f.corp, externalId: 'portrait-edit', memberId: f.seller.name } });
  f.write(db => createEvidenceStore(db).insertMessage({ tenantKey: f.storage.getCustomer(id).body.tenantKey,
    corpId: f.corp, customerId: id, source: 'screenshot_vlm', direction: 'incoming',
    occurredAt: '2026-12-10T12:00:00Z', content: '我想先了解儿童编程' }));
  const initial = await f.http(url);
  assert.equal(initial.summary, '');
  assert.equal(initial.fields.needDirection.quote, '我想先了解儿童编程');
  const changes = { city: { value: ' 广州 ' }, subject: { value: '英语' }, scale: { value: '120人单店' },
    blocker: { value: '预算' }, needDirection: { value: '招生' }, decision: { value: '校长' } };
  const edited = await f.http(url, { body: { version: initial.version, changes } });
  assert.deepEqual(edited, await f.http(url));
  assert.notEqual(edited.version, initial.version);
  assert.equal(edited.summary, '广州 · 英语 · 120人单店');
  assert.equal(edited.fields.needDirection.candidates[0].excerpt, initial.fields.needDirection.quote);
  assert.equal((await f.http(path)).portraitSummary, edited.summary);
  assert.equal(Object.hasOwn((await f.http('customers')).items[0], 'portraitSummary'), false);
  const saved = f.storage.doc('customer-dossiers').get(id);
  assert.deepEqual(Object.keys(saved.overrides).sort(), ['business','concerns','decision','focus','region','scale']);
  assert.equal(saved.overrides.focus.actor, f.seller.id);
  const send = (changes, status, version = edited.version) => f.http(url, { body: { version, changes }, status });
  assert.equal((await send(changes, 409, initial.version)).code, 'VERSION_CONFLICT');
  for (const bad of [{ region: { value: '广州' } }, { city: { value: '字'.repeat(61) } }, { city: { value: '  ' } },
    { city: { value: 'a', restore: true } }, { city: { restore: false } }, { city: { value: 123 } }, {}, JSON.parse('{"__proto__":{"restore":true}}')]) {
    assert.equal((await send(bad, 400)).code, 'INVALID_ARGUMENT');
  }
  assert.equal((await f.http(url)).version, edited.version);
  const restored = await send({ city: { restore: true }, needDirection: { restore: true } }, 200);
  assert.deepEqual(restored.fields.needDirection, initial.fields.needDirection);
  assert.deepEqual([restored.fields.city.manual, restored.fields.city.state, restored.summary], [false,'unknown','英语 · 120人单店']);
  assert.equal(f.storage.read(db => db.prepare('SELECT generation FROM customer_dossier_jobs WHERE lead=?').get(id)).generation, 2);
});

test('企微本人、只读老板和 PC 查看权限，详情和画像共用滚动五分钟审计', async t => {
  const env = { DSH_SALES_READONLY_VIEWERS: '*' }, f = fixture(t, { env });
  const id = 'portrait-read', path = 'customers/' + id, url = path + '/portrait';
  f.customer(id);
  await f.http(url);
  const boss = { who: f.boss };
  const portrait = await f.http(url, boss);
  await f.http(path, boss);
  assert.equal((await f.http(url, { ...boss, body: {}, status: 403 })).code, 'READ_ONLY');
  assert.equal((await f.http(url, { who: f.manager, body: {}, status: 403 })).code, 'READ_ONLY');
  const audit = () => f.http('view-audit?customerId=' + id, { who: f.admin });
  assert.deepEqual((await audit()).items.map(row => [row.viewerId,row.resourceType]), [[f.boss.id,'detail']]);
  f.advance(300000);
  await f.http(url, boss);
  assert.equal((await audit()).items.length, 2);
  const pc = { tenantKey: 'tenant', appId: 'app', openId: 'ou_pc', name: 'pc', userId: 'pc' };
  const manager = f.directory.login(pc);
  f.write(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)').run(manager.id, '["sales_manager"]', '[]'));
  const cookie = f.accounts.loginCompanyFeishu(pc, pc).headers.get('set-cookie').split(';')[0];
  const session = f.accounts.teamSession(cookie, pc.appId, pc.tenantKey);
  const { sessionKind, token } = f.core.mobileLogin.issuePcSession(session, cookie.split('=')[1]);
  assert.equal(sessionKind, 'sales_pc');
  const full = new URL('/sales/m-api/' + url, 'https://offline.example');
  const get = () => f.core.routes.get(routeFor(full.pathname).path)(new Request(full, { headers: { authorization: 'Bearer ' + token } }));
  assert.deepEqual(await (await get()).json(), portrait);
  env.DSH_SALES_READONLY_VIEWERS = '';
  assert.deepEqual(await (await get()).json(), portrait);
  assert.deepEqual(await f.http(url, { who: f.manager }), portrait);
  f.customer('foreign', f.seller, { tenantKey: 'elsewhere' });
  await f.http('customers/foreign/portrait', { status: 404 });
});

test('历史代管与 ALL 均不能改他人画像，档案只记负责人', async t => {
  const env = {}, f = fixture(t, { env });
  env.DSH_SALES_READONLY_VIEWERS = f.seller.id;
  const id = 'portrait-deputy', url = 'customers/' + id + '/portrait';
  f.customer(id, f.manager);
  const initial = await f.http(url, { who: f.admin });
  const body = { version: initial.version, changes: { city: { value: '杭州' } } };
  assert.equal((await f.http(url, { who: f.admin, body, status: 403 })).code, 'READ_ONLY');
  f.legacyDeputy(f.corp, 'supervisor', f.seller.id);
  assert.equal((await f.http(url, { body, status: 403 })).code, 'READ_ONLY');
  const first = await f.http(url, { who: f.manager, body });
  const second = await f.http(url, { who: f.manager, body: { version: first.version, changes: { subject: { value: '美术' } } } });
  const record = f.storage.doc('customer-dossiers').get(id);
  assert.deepEqual(record.corrections.map(row => row.actor), [f.manager.id, f.manager.id]);
  f.advance(60000);
  assert.equal((await f.http(url, { body: { version: second.version, changes: { city: { restore: true } } }, status: 403 })).code, 'READ_ONLY');
});

test('按人跨客户限流，30 次用尽后在窗口边界恢复', async t => {
  const f = fixture(t);
  for (const id of ['rate-a', 'rate-b']) f.customer(id);
  const call = (id, status) => f.http('customers/' + id + '/portrait', { body: {}, status });
  for (let index = 0; index < 30; index++) await call(index % 2 ? 'rate-a' : 'rate-b', 400);
  assert.equal((await call('rate-a', 429)).code, 'RATE_LIMITED');
  f.advance(60000);
  await call('rate-b', 400);
});

test('未装配档案时画像返回 DOSSIER_DISABLED，客户详情返回空摘要', async t => {
  const f = fixture(t), id = 'disabled';
  f.customer(id);
  const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: f.seller.name });
  const handle = createMobileCustomersRoutes({ storage: f.storage, mobileAuth: () => ({ ...f.sessions.verify(token), workspaceTenant: () => 'tenant' }),
    customerFactsCompact: () => ({}) });
  const url = 'https://offline.example/sales/m-api/customers/' + id;
  for (const method of ['GET','POST']) {
    const result = await handle(new Request(url + '/portrait', { method }));
    assert.deepEqual([result.status, (await result.json()).code], [404,'DOSSIER_DISABLED']);
  }
  assert.equal((await (await handle(new Request(url))).json()).portraitSummary, '');
});

test('截图配置共用判定与日志脱敏', () => {
  const defaults = () => ({ apiKey: 'fixture-secret', model: 'default-model' });
  const full = { apiBaseUrl: 'https://vision.example/v1/', apiKey: 'fixture-secret', model: 'school/vision' };
  for (const config of [{ apiKey: 'fixture-secret' }, { apiBaseUrl: 'https://vision.example' }, { ...full, apiBaseUrl: 'http://vision.example' },
    { ...full, apiBaseUrl: 'https://vision.example?key=fixture-secret' }]) {
    assert.throws(() => resolveScreenshotVlm(config, defaults), err => err.code === 'VLM_CONFIG_INVALID' &&
      err.message.startsWith('截图识别配置不完整：') && !err.message.includes(full.apiKey));
  }
  assert.throws(() => resolveScreenshotVlm({}, () => ({})), { message: '截图识别未配置：既没有 screenshotVlm，也没有 DeepSeek 密钥' });
  assert.equal(screenshotServiceLabel(resolveScreenshotVlm({ model: '  ' }, defaults)), '截图识别服务：deepseek / default-model');
  // 只填 model：沿用 DeepSeek 地址和密钥，换模型（旧行为保留）。
  assert.equal(screenshotServiceLabel(resolveScreenshotVlm({ model: 'deepseek-v4-pro' }, defaults)), '截图识别服务：deepseek / deepseek-v4-pro');
  const service = resolveScreenshotVlm(full, () => assert.fail('独立配置无需默认密钥'));
  assert.equal(service.url, 'https://vision.example/v1/chat/completions');
  assert.equal(screenshotServiceLabel(service), '截图识别服务：screenshot-vlm / school/vision');
  for (const model of [full.apiKey, full.apiBaseUrl + '?key=fixture-secret']) {
    assert.equal(screenshotServiceLabel({ ...service, model }), '截图识别服务：screenshot-vlm / （模型名已隐藏）');
  }
});

test('直接执行 preflight Node 块，覆盖服务环境、配置文件与已保存的模型密钥', async t => {
  const script = readFileSync(new URL('../deploy/linux/preflight.sh', import.meta.url), 'utf8').replaceAll('\r\n','\n');
  const input = script.split("<<'JS'\n")[1].split('\nJS\n')[0];
  const folder = mkdtempSync(join(tmpdir(), 'portrait-preflight-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'service.json');
  const gateway = { origin: 'https://offline.example', port: 3443, reverseProxy: {
    trustedCidrs: ['127.0.0.1/32'], clientIpHeader: 'X-Sales-Client-IP', authHeader: 'X-Sales-Proxy-Auth', authSecret: 'a'.repeat(48) } };
  const base = { cloud: true, gateway, proxyToken: 'b'.repeat(48), env: { DSH_SALES_CONFIG_KEY: '44'.repeat(32) } };
  async function run(config, env = {}, mode = 'core') {
    writeFileSync(file, JSON.stringify(config));
    const worker = new Worker(input, { eval: true, execArgv: [], argv: [mode, file, folder], env });
    const [status] = await once(worker, 'exit');
    assert.equal(status, 0);
  }
  await assert.rejects(run(base), /截图识别未配置/);
  await run(base, {}, 'inproc');
  await run(base, { DEEPSEEK_API_KEY: 'fixture-key' });
  await run({ ...base, env: { ...base.env, DEEPSEEK_API_KEY: 'fixture-key' } });
  await run({ ...base, screenshotVlm: { apiKey: 'fixture-key', apiBaseUrl: 'https://vision.example', model: 'm' } });
  const settings = createWorkbenchConfig(folder, { env: base.env });
  settings.setMany({ model: { apiKey: 'fixture-saved', model: 'saved' } });
  settings.clear();
  await run(base);
  await run({ ...base, screenshotVlm: { model: 'm' } });
  await assert.rejects(run({ ...base, screenshotVlm: { apiBaseUrl: 'https://vision.example' } }), /截图识别配置不完整/);
});
