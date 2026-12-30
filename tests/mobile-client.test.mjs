import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { buildMobileClient } from '../scripts/build-mobile-client.mjs';
import { createMobileSpaHandler } from '../sales-inbox/modules/mobile-web/spa-handler.mjs';
import { localRequest } from '../sales-inbox/node-http.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { authStart, homePath, loginPath, parseRoute, returnPath } from '../mobile-client/src/router.js';
import { createSession, exchangeCode, sessionKey } from '../mobile-client/src/session.js';
import { createApi } from '../mobile-client/src/api.js';
import { errorMessages } from '../mobile-client/src/errors.js';
import { copyDraftText, momentsError, momentsFields, redlineLabel } from '../mobile-client/src/draft-logic.js';
import { createHandoffDraft, handoffFields, markedPromises, submitterLabel } from '../mobile-client/src/legacy-handoff.js';
import { bucketLabels, createCustomerDetail, createCustomerList, customerErrorAction, customerListLines, defaultBucket,
  detailFieldText, dueText, filterParams, nextBusinessDay, planRestriction, readFilters, shanghaiDay, sourceLabel, stagePatch, stageRequirement } from '../mobile-client/src/customer-logic.js';
import { bucketOrder } from '../sales-inbox/modules/crm-v2/view.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://workbench.invalid';
const fixtureSession = { token: 'dsh_m_' + 'x'.repeat(43), expiresAt: 2000, sessionKind: 'sales_wecom', person: { id: 's1', name: '小陈' } };

test('客户来源显示中文，未收录的来源保留原值，空来源保留提示', () => {
  assert.equal(sourceLabel('wecom'), '企业微信');
  for (const value of ['企微扫码', '视频号添加', '企微客户联系', '企微存量导入', '企微本机会话认领', 'new_channel', 'constructor']) {
    assert.equal(sourceLabel(value), value);
  }
  for (const value of [null, undefined, '', '  ']) assert.equal(detailFieldText('source', value), '未记录');
});

test('列表只显示有值的到期日和下一步，详情保留计划和普通空行', () => {
  const now = Date.parse('2026-12-08T16:30:00Z');
  const card = { actionBucket: { reason: 'waiting', dueDate: null }, nextStep: ' ' };
  assert.deepEqual(customerListLines(card, now), ['等待客户回复']);
  card.nextStep = '回电';
  assert.deepEqual(customerListLines(card, now), ['等待客户回复', '下一步 · 回电']);
  card.actionBucket.dueDate = '2026-12-09';
  assert.deepEqual(customerListLines({ ...card, nextStep: null }, now), ['等待客户回复 · 到期日 今天']);
  assert.deepEqual(customerListLines(card, now), ['等待客户回复 · 到期日 今天', '下一步 · 回电']);
  for (const field of ['nextStep', 'nextFollowAt']) assert.equal(detailFieldText(field, null), '未安排');
  for (const field of ['tags', 'enteredAt', 'wakeAt']) assert.equal(detailFieldText(field, ''), '—');
  assert.equal(detailFieldText('nextStep', '回电'), '回电');
});

test('交接版本优先显示目录姓名，无姓名时按当前会话显示我或同事', () => {
  const id = fixtureSession.person.id;
  assert.equal(submitterLabel({ createdBy: id, createdByName: '陈芳' }, id), '陈芳');
  assert.equal(submitterLabel({ createdBy: id, createdByName: null }, id), '我');
  assert.equal(submitterLabel({ createdBy: 's2', createdByName: null }, id), '同事');
});

test('交接红线按规则显示中文，未收录的代码保留原值', () => {
  assert.equal(redlineLabel('private_contact'), '引导私下联系');
  assert.equal(redlineLabel('private_payment'), '引导向个人账户付款');
  assert.equal(redlineLabel('illegal_promise'), '绝对化或违规承诺');
  assert.equal(redlineLabel('service_attitude'), '辱骂或人身攻击');
  assert.equal(redlineLabel('new_rule'), 'new_rule');
});

function temporary(t) {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'sales-mobile-client-'));
  t.after(() => directory.remove());
  return directory.path;
}

function memorySession(now = () => 1000) {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key) };
  return { session: createSession(storage, now), values };
}

function buildFixture(t) {
  const dir = temporary(t);
  const root = join(dir, 'mobile-client');
  cpSync(join(repo, 'mobile-client/src'), join(root, 'src'), { recursive: true });
  mkdirSync(join(dir, 'sales-inbox'));
  cpSync(join(repo, 'sales-inbox/business-clock.mjs'), join(dir, 'sales-inbox/business-clock.mjs'));
  cpSync(join(repo, 'sales-inbox/customer-media.mjs'), join(dir, 'sales-inbox/customer-media.mjs'));
  buildMobileClient({ root });
  return { dir, root, dist: join(root, 'dist') };
}

function snapshot(dist) {
  const files = ['index.html', ...readdirSync(join(dist, 'assets')).sort().map(file => 'assets/' + file)];
  return Object.fromEntries(files.map(file => [file, readFileSync(join(dist, file), 'utf8')]));
}

test('构建可重复，CRLF 不改变哈希，更新 JS 与 CSS 各自淘汰旧资源', t => {
  const { root, dist } = buildFixture(t);
  const first = snapshot(dist);
  for (const file of readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    writeFileSync(path, readFileSync(path, 'utf8').replace(/\r?\n/g, '\r\n'));
  }
  buildMobileClient({ root });
  assert.deepEqual(snapshot(dist), first);
  const script = Object.keys(first).find(key => /^assets\/app-[0-9a-f]{8}\.js$/.test(key));
  const style = Object.keys(first).find(key => /^assets\/app-[0-9a-f]{8}\.css$/.test(key));
  assert.ok(script && style);
  assert.doesNotMatch(first[script], /^\s*(import|export)\b/m);
  assert.doesNotThrow(() => new Script(first[script]));
  assert.deepEqual([...first['index.html'].matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(m => [m[1], m[2]]),
    [[' defer src="/sales/m/' + script + '"', '']]);
  assert.ok(first['index.html'].includes('href="/sales/m/' + style + '"'));
  for (const content of Object.values(first)) assert.ok(!content.includes('\r'));
  const main = join(root, 'src/main.js');
  writeFileSync(main, readFileSync(main, 'utf8') + '\n// 更新入口\n');
  assert.equal(buildMobileClient({ root, check: true }), false);
  buildMobileClient({ root });
  assert.ok(!(script in snapshot(dist)) && style in snapshot(dist));
  const css = join(root, 'src/app.css');
  writeFileSync(css, readFileSync(css, 'utf8') + '\n/* 更新样式 */\n');
  buildMobileClient({ root });
  assert.equal(Object.keys(snapshot(dist)).length, 3);
  assert.ok(!(style in snapshot(dist)));
  assert.equal(buildMobileClient({ root, check: true }), true);
});

test('--check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令', t => {
  const { dir, root, dist } = buildFixture(t);
  mkdirSync(join(dir, 'scripts'));
  const script = join(dir, 'scripts/build-mobile-client.mjs');
  cpSync(join(repo, 'scripts/build-mobile-client.mjs'), script);
  const stale = join(dist, 'assets/app-deadbeef.js');
  writeFileSync(stale, 'old');
  const check = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  if (check.error) throw check.error;
  assert.equal(check.status, 1);
  assert.match(check.stderr, /node scripts\/build-mobile-client\.mjs/);
  assert.equal(readFileSync(stale, 'utf8'), 'old');
  buildMobileClient({ root });
  writeFileSync(join(dist, 'index.html'), 'stale');
  assert.equal(buildMobileClient({ root, check: true }), false);
  assert.equal(readFileSync(join(dist, 'index.html'), 'utf8'), 'stale');
  cpSync(join(root, 'src'), join(dir, 'missing/src'), { recursive: true });
  assert.equal(buildMobileClient({ root: join(dir, 'missing'), check: true }), false);
});

test('页面与资源分开缓存，支持 HEAD、条件请求及启动时快照', async t => {
  const { dist } = buildFixture(t);
  const handler = createMobileSpaHandler(dist);
  const read = (path, init) => handler(new Request(origin + path, init));
  for (const path of ['/sales/m', homePath, homePath + 'bind-feishu?ticket=a%2Fb', homePath + 'deep/path']) {
    const page = read(path);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.match(page.headers.get('content-security-policy'), /script-src 'self' https:\/\/wwcdn\.weixin\.qq\.com/);
    assert.match(await page.text(), /<title>鑫世界 AI<\/title>/);
    assert.equal(read(path, { method: 'HEAD' }).body, null);
  }
  for (const file of readdirSync(join(dist, 'assets'))) {
    const path = homePath + 'assets/' + file;
    const original = readFileSync(join(dist, 'assets', file), 'utf8');
    writeFileSync(join(dist, 'assets', file), 'changed on disk');
    const response = read(path);
    assert.equal(await response.text(), original);
    assert.match(response.headers.get('content-type'), file.endsWith('.css') ? /text\/css/ : /javascript/);
    const tag = response.headers.get('etag');
    assert.ok(tag);
    for (const method of ['GET', 'HEAD']) {
      const cached = read(path, { method, headers: { 'if-none-match': '"other", ' + tag } });
      assert.equal(cached.status, 304);
      assert.equal(cached.body, null);
      for (const res of [response, cached]) {
        assert.equal(res.headers.get('etag'), tag);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        assert.equal(res.headers.get('vary'), 'Accept-Encoding');
      }
    }
    assert.equal(read(path, { method: 'HEAD' }).body, null);
    assert.equal(read(path, { headers: { 'if-none-match': '"other"' } }).status, 200);
  }
});

for (const missing of ['main.js', 'main.css']) {
  test('启动快照缺少 ' + missing + ' 时页面和资源都返回 503', async t => {
    const dist = temporary(t);
    const present = missing === 'main.js' ? 'main.css' : 'main.js';
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'assets', present), '');
    writeFileSync(join(dist, 'index.html'), [
      '<SCRIPT defer SRC="/sales/m/assets/main.js?v=1"></SCRIPT>',
      "<link href='/sales/m/assets/main.css#theme' REL='alternate StyleSheet'>",
    ].join('\n'));
    const warn = t.mock.method(console, 'warn', () => {});
    const handler = createMobileSpaHandler(dist);
    for (const suffix of ['', 'deep/page', 'assets/' + present, 'assets/' + missing]) {
      const response = handler(new Request(origin + homePath + suffix));
      assert.equal(response.status, 503);
      assert.match(await response.text(), /移动工作台尚未启用/);
    }
    assert.equal(warn.mock.callCount(), 1);
    assert.ok(warn.mock.calls[0].arguments[0].includes(missing));
  });
}

test('启动快照按已载入的资源判定，汇总扩展名或文件名不合法的引用', t => {
  const dist = temporary(t);
  mkdirSync(join(dist, 'assets'));
  for (const file of ['bundle.mjs', 'bad_name.css']) writeFileSync(join(dist, 'assets', file), '');
  writeFileSync(join(dist, 'index.html'),
    '<script src=/sales/m/assets/bundle.mjs></script><link rel=stylesheet href=/sales/m/assets/bad_name.css>');
  const warn = t.mock.method(console, 'warn', () => {});
  const handler = createMobileSpaHandler(dist);
  assert.equal(handler(new Request(origin + homePath)).status, 503);
  assert.equal(warn.mock.callCount(), 1);
  const [message] = warn.mock.calls[0].arguments;
  assert.match(message, /bundle\.mjs/);
  assert.match(message, /bad_name\.css/);
});

test('启动快照忽略外部地址、非 assets 路径以及非样式表链接', async t => {
  const dist = temporary(t);
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets/main.js'), '');
  const html = [
    '<script src="/sales/m/assets/main.js?v=2"></script>',
    '<script src="https://cdn.invalid/sales/m/assets/external.js"></script>',
    '<link rel="stylesheet" href="/sales/m/theme.css">',
    '<link rel="icon" href="/sales/m/assets/icon.svg">',
    '<!-- <script src="/sales/m/assets/old.js"></script> -->',
    `<script>const sample = '<link rel="stylesheet" href="/sales/m/assets/sample.css">';</script>`,
  ].join('\n');
  writeFileSync(join(dist, 'index.html'), html);
  const handler = createMobileSpaHandler(dist);
  const response = handler(new Request(origin + homePath));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), html);
});

test('原始 HTTP 路径先于 URL 归一化检查，资源白名单、方法及缺包响应', async t => {
  const handler = createMobileSpaHandler();
  for (const suffix of ['assets/../login', '%2e%2e/m/login', 'assets/a%2Fb.js', 'assets/a%255Cb.js', 'dir\\file']) {
    const url = homePath + suffix;
    const incoming = { method: 'GET', url, headers: { host: 'localhost:4555' }, socket: { localPort: 4555, remoteAddress: '127.0.0.1' } };
    assert.throws(() => localRequest(incoming), { status: 404 });
    assert.equal(handler({ method: 'GET', url: origin + url, headers: new Headers() }).status, 404);
  }
  for (const suffix of ['assets', 'assets/', 'assets/fake.js', 'assets/file_name.js', 'assets/a/b.js', 'assets/a..b.js']) {
    assert.equal(handler(new Request(origin + homePath + suffix)).status, 404);
  }
  assert.equal(handler(new Request(origin + homePath, { method: 'POST' })).status, 405);
  const missing = createMobileSpaHandler(join(temporary(t), 'missing'));
  const page = missing(new Request(origin + homePath));
  assert.equal(page.status, 503);
  assert.match(await page.text(), /移动工作台尚未启用/);
  assert.equal(missing(new Request(origin + homePath, { method: 'HEAD' })).body, null);
  // 首页引用资源不完整时同样返回 503，不输出坏壳。
  const partial = buildFixture(t);
  const firstAsset = readdirSync(join(partial.dist, 'assets')).find(file => file.endsWith('.js'));
  rmSync(join(partial.dist, 'assets', firstAsset));
  const broken = createMobileSpaHandler(partial.dist, { warn() {} });
  assert.equal(broken(new Request(origin + homePath)).status, 503);
});

test('插件代理透传静态资源 304，gzip 复用弱 ETag', async () => {
  const handler = createMobileSpaHandler();
  const proxy = createWorkbenchProxy('http://127.0.0.1:4255', 'p'.repeat(32), (url, init) => handler(new Request(url, init)));
  const name = readdirSync(join(repo, 'mobile-client/dist/assets')).find(file => file.endsWith('.js'));
  const asset = origin + homePath + 'assets/' + name;
  const get = headers => proxy({ path: '/sales/m' }, new Request(asset, { headers }));
  const compressed = await get({ 'accept-encoding': 'gzip' });
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.deepEqual(gunzipSync(Buffer.from(await compressed.arrayBuffer())), readFileSync(join(repo, 'mobile-client/dist/assets', name)));
  const conditional = await get({ 'accept-encoding': 'gzip', 'if-none-match': compressed.headers.get('etag') });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.body, null);
  assert.match(conditional.headers.get('cache-control'), /immutable/);
});

test('手机路由、绑定票和登录 next 保留查询串和片段', () => {
  for (const [path, route] of [['/sales/m', 'home'], [homePath, 'home'], [homePath + 'login?n=1', 'login'],
    [homePath + 'bind-feishu?ticket=x', 'bind'], [homePath + 'later', 'missing']]) assert.equal(parseRoute(path), route);
  const target = homePath + 'later?q=a%26b#notes';
  assert.equal(new URL(loginPath(target), origin).searchParams.get('next'), target);
  for (const provider of ['wecom', 'feishu']) {
    const start = new URL(authStart(provider, target), origin);
    assert.equal(start.pathname, '/sales/m-api/auth/' + provider + '/start');
    assert.equal(start.searchParams.get('next'), target);
    assert.equal(start.searchParams.get('purpose'), provider === 'feishu' ? 'boss' : null);
  }
  const customer = homePath + 'c/lead-1';
  const workbench = new URL(authStart('workbench', customer), origin);
  assert.equal(workbench.pathname, '/sales/m-api/auth/feishu/start');
  assert.equal(workbench.searchParams.get('purpose'), 'workbench');
  assert.equal(workbench.searchParams.get('next'), customer, '飞书统一入口保留要打开的客户');
  assert.equal(new URL(authStart('bind', '+&='), origin).searchParams.get('ticket'), '+&=');
  for (const invalid of ['https://other.invalid/', '//other.invalid', '/sales/m/../outside', homePath + 'login']) {
    assert.equal(returnPath(invalid), homePath);
  }
  assert.equal(returnPath(homePath + '?code=x&ticket=y&q=1#top'), homePath + '?q=1#top');
});

test('存储与毫秒到期边界，损坏记录视为未登录', () => {
  let time = 1999;
  const { session, values } = memorySession(() => time);
  session.save(fixtureSession);
  assert.deepEqual(session.read(), fixtureSession);
  assert.deepEqual([...values.keys()], [sessionKey]);
  time++;
  assert.equal(session.read(), null);
  assert.equal(values.size, 0);
  values.set(sessionKey, '{');
  assert.equal(session.read(), null);
});

test('换码仅发送 code，成功后保存会话并替换当前历史记录；失败也先清除 URL 中 code', async () => {
  const { session } = memorySession();
  const url = new URL(homePath + 'entry?q=1&code=single#part', origin);
  const request = createApi({ session, fetchImpl: async (path, init) => {
    assert.equal(path, '/sales/m-api/auth/exchange');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.get('authorization'), null);
    assert.equal(init.headers.get('content-type'), 'application/json');
    assert.equal(init.credentials, 'omit');
    assert.deepEqual(JSON.parse(init.body), { code: 'single' });
    return Response.json(fixtureSession);
  } });
  const replacements = [];
  const options = { url, session, request, history: { state: { kept: 1 }, replaceState: (...args) => replacements.push(args) } };
  assert.equal(await exchangeCode(options), true);
  assert.deepEqual(session.read(), fixtureSession);
  assert.deepEqual(replacements, [[{ kept: 1 }, '', homePath + 'entry?q=1#part']]);
  assert.equal(await exchangeCode(options), false);

  // 换码失败时 code 也已被从历史记录清除，且不清空已有有效会话。
  const failUrl = new URL(homePath + 'entry?code=stale', origin);
  const failReplacements = [];
  const failing = createApi({ session, fetchImpl: async () => Promise.reject(new TypeError('offline')) });
  await assert.rejects(exchangeCode({ url: failUrl, session, request: failing, history: { replaceState: (...a) => failReplacements.push(a) } }), { code: 'NETWORK_ERROR' });
  assert.deepEqual(failReplacements, [[null, '', homePath + 'entry']]);
  assert.deepEqual(session.read(), fixtureSession);
});

test('401 与撤权清会话并保留 next，功能范围 403 保留会话', async () => {
  const current = homePath + 'later?owner=self#last';
  for (const [status, code, revoked] of [[401, 'MOBILE_SESSION_INVALID', true], [403, 'MOBILE_BINDING_REVOKED', true],
    [403, 'MOBILE_BOARD_FORBIDDEN', true], [403, 'MOBILE_SCOPE_FORBIDDEN', false], [403, 'FORBIDDEN_SCOPE', false]]) {
    const { session } = memorySession();
    session.save(fixtureSession);
    let redirect;
    const request = createApi({ session, onInvalidSession: () => { redirect = loginPath(current); },
      fetchImpl: async (path, init) => {
        assert.equal(init.headers.get('authorization'), 'Bearer ' + fixtureSession.token);
        return Response.json({ code, error: 'fallback' }, { status });
      } });
    await assert.rejects(request('/customers'), { status, code, message: errorMessages[code] });
    if (revoked) {
      assert.equal(session.read(), null);
      assert.equal(new URL(redirect, origin).searchParams.get('next'), current);
    } else {
      assert.equal(redirect, undefined);
      assert.deepEqual(session.read(), fixtureSession);
    }
  }
});

test('区分网络故障、超时及页面取消，支持 204 与无业务码的错误；无 token 认证请求不发往服务端', async () => {
  const { session } = memorySession();
  let called = 0;
  let invalid = 0;
  const unauthed = createApi({ session, onInvalidSession: () => { invalid += 1; }, fetchImpl: async () => { called += 1; return new Response(); } });
  await assert.rejects(unauthed('/test'), { status: 401, code: 'MOBILE_SESSION_INVALID' });
  assert.equal(called, 0);
  assert.equal(invalid, 1);

  session.save(fixtureSession);
  const api = fetchImpl => createApi({ session, fetchImpl, timeoutMs: 15 });
  await assert.rejects(api(() => Promise.reject(new TypeError()))('/test'), { code: 'NETWORK_ERROR' });
  const waiting = api((path, init) => new Promise((resolve, reject) => {
    assert.equal(init.credentials, 'omit');
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }));
  await assert.rejects(waiting('/test'), { code: 'REQUEST_TIMEOUT' });
  const page = new AbortController();
  const pending = waiting('/test', { signal: page.signal });
  page.abort();
  await assert.rejects(pending, { code: 'PAGE_LEFT' });
  assert.equal(await api(() => new Response(null, { status: 204 }))('/auth/logout', { method: 'POST' }), null);
  await assert.rejects(api(() => Response.json({ error: '提交格式有误' }, { status: 400 }))('/test'), { message: '提交格式有误' });
});

test('中文提示覆盖认证、手机 API 和侧边栏三份文档的表格及正文错误码', () => {
  for (const name of ['mobile-auth', 'mobile-api', 'sidebar-coach']) {
    const doc = readFileSync(join(repo, 'docs/sales-v2-' + name + '.md'), 'utf8');
    const codes = new Set(doc.match(/\b(?:[A-Z]+(?:_[A-Z]+)+|FORBIDDEN)\b/g));
    assert.ok(codes.size > 0);
    for (const code of codes) assert.match(errorMessages[code] || '', /[\u3400-\u9fff]/, name + ': ' + code);
  }
});

test('客户列表地址保留中文筛选和分组，默认分组与后端顺序相同', () => {
  const filters = { bucket: 'P2_WAITING', stage: 'appointed', grade: 'pending', q: '小陈 + 李&A' };
  assert.deepEqual(readFilters(filterParams(filters)), filters);
  assert.deepEqual(readFilters('?grade=D&stage=x&bucket=y'), { bucket: '', stage: '', grade: '', q: '' });
  assert.deepEqual(Object.keys(bucketLabels), [...bucketOrder, 'GRADE_UPDATE']);
  assert.equal(defaultBucket({ P2_WAITING: 2, P1_DUE: 1 }), 'P1_DUE');
  assert.equal(defaultBucket(Object.fromEntries(bucketOrder.map(key => [key, 0]))), 'P0_URGENT');
  assert.equal(parseRoute('/sales/m/c/WECOM-123'), 'customer');
  assert.equal(parseRoute('/sales/m/c/123/extra'), 'missing');
});

test('上海零点及跨年，唤醒日最早明天，成交单独登记', () => {
  const before = '2026-12-31T15:59:59.999Z', after = '2026-12-31T16:00:00Z';
  assert.equal(shanghaiDay(before), '2026-12-31');
  assert.equal(shanghaiDay(after), '2027-01-01');
  assert.equal(nextBusinessDay(before), '2027-01-01');
  assert.equal(dueText('2027-01-01', before), '明天');
  assert.equal(dueText('2027-01-01', after), '今天');
  assert.equal(dueText('2026-12-31', after), '12月31日');
  assert.equal(dueText(null, after), '未设置');
  assert.equal(stageRequirement('lost'), 'terminalReason');
  assert.throws(() => stagePatch('lost', '', {}, after), /结束原因/);
  assert.deepEqual(stagePatch('lost', 'refused', { stage: 'sleeping' }), { stage: 'lost', terminalReason: 'refused', wakeAt: null });
  assert.equal(stageRequirement('sleeping'), 'wakeAt');
  for (const value of ['', '2027-01-01', '2027-02-30']) assert.throws(() => stagePatch('sleeping', value, {}, after), /唤醒日/);
  assert.deepEqual(stagePatch('sleeping', '2027-01-02', {}, after), { stage: 'sleeping', wakeAt: '2027-01-02' });
  assert.equal(stageRequirement('won'), 'deal');
  assert.throws(() => stagePatch('won', null, {}), /登记成交/);
  assert.match(planRestriction({ contactRestricted: true }), /限制联系/);
  assert.match(planRestriction({ terminalType: 'sleeping' }), /结案/);
});

test('业务错误区分刷新、回列表与保留表单', () => {
  for (const code of ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED']) {
    assert.equal(customerErrorAction({ status: 409, code }), 'refreshDetail');
  }
  for (const code of ['CONTACT_RESTRICTED', 'DEAL_REQUIRED', 'CRM_NOT_MIGRATED', 'DEAL_REQUEST_CONFLICT']) {
    assert.equal(customerErrorAction({ status: 409, code }), 'message');
    assert.ok(errorMessages[code]);
  }
  assert.equal(customerErrorAction({ status: 400, code: 'CURSOR_INVALID' }), 'firstPage');
  assert.equal(customerErrorAction({ status: 404 }), 'missing');
});

function customerApiFixture(replies) {
  const { session } = memorySession();
  session.save(fixtureSession);
  const calls = [];
  const request = createApi({ session, fetchImpl: async (url, init) => {
    calls.push({ url: new URL(url, origin), method: init.method, body: init.body && JSON.parse(init.body) });
    const [status, data] = replies.shift();
    return Response.json(data, { status });
  } });
  return { request, calls };
}

test('列表按 counts 选组，翻页沿用筛选、asOf 和游标，失效后只取首页', async () => {
  const counts = { P1_DUE: 4 };
  const batch = (asOf, ids, nextCursor) => ({ asOf, counts, items: ids.map(id => ({ id })), nextCursor });
  const { request, calls } = customerApiFixture([[200, batch('t0', [], null)], [200, batch('t1', ['a'], 'c1')],
    [200, batch('t1', ['b'], 'c2')], [400, { code: 'CURSOR_INVALID' }], [200, batch('t2', ['d'], null)]]);
  const list = createCustomerList(request, readFilters('?q=客&stage=new'));
  await list.first();
  assert.equal(list.filters.bucket, 'P1_DUE');
  assert.deepEqual((await list.more()).items, [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual((await list.more()).items, [{ id: 'd' }]);
  const query = calls.map(call => Object.fromEntries(call.url.searchParams));
  const base = { q: '客', stage: 'new', bucket: 'P1_DUE' };
  assert.deepEqual(query, [{ ...base, bucket: 'P0_URGENT' }, base, { ...base, cursor: 'c1', asOf: 't1' },
    { ...base, cursor: 'c2', asOf: 't1' }, base]);
});

test('写入衔接回执版本，成交后的建议带 dealId，409 只读回最新详情', async () => {
  const suggestion = { type: 'won', signature: 'signature-1' };
  const base = { id: 'c1', name: '测试', events: [], aiPendingSuggestion: suggestion };
  const { request, calls } = customerApiFixture([[200, { customer: base, version: 4, evidenceCoverage: 'none' }],
    [200, { customer: { ...base, nextStep: '电话' }, version: 5 }],
    [200, { customer: { ...base, stage: 'won' }, deal: { id: 'd1' }, version: 7 }],
    [409, { code: 'VERSION_CONFLICT' }], [200, { customer: { ...base, stage: 'won', aiPendingSuggestion: null }, version: 8, evidenceCoverage: 'none' }]]);
  const detail = createCustomerDetail(request, 'c1');
  await detail.load();
  await detail.write('crm', { patch: { nextStep: '电话' } });
  assert.equal(detail.detail.customer.nextStep, '电话');
  const receipt = await detail.write('deals', { amount: 20, requestId: 'unique' });
  await assert.rejects(detail.write('crm/suggestion', { decision: 'accept', signature: suggestion.signature, dealId: receipt.deal.id }),
    { code: 'VERSION_CONFLICT' });
  assert.equal(detail.detail.version, 8);
  assert.equal(detail.detail.customer.aiPendingSuggestion, null);
  assert.deepEqual(calls.map(call => [call.method, call.body?.version]), [['GET', undefined], ['POST', 4], ['POST', 5], ['POST', 7], ['GET', undefined]]);
  assert.equal(calls[3].url.pathname, '/sales/m-api/customers/c1/crm/suggestion');
  assert.deepEqual(calls[3].body, { version: 7, decision: 'accept', signature: 'signature-1', dealId: 'd1' });
});

test('交接表单按 Unicode 码点计数，空数组合法，显式空行需要填写或移除', () => {
  assert.deepEqual(handoffFields([], ''), { promises: [], notes: '' });
  assert.deepEqual(handoffFields([' 服务期一年 '], ' 已核对 '), { promises: ['服务期一年'], notes: '已核对' });
  assert.throws(() => handoffFields(['可以交付', '  ']), /第 2 条/);
  const max = Array(20).fill('𠮷'.repeat(200));
  assert.equal(handoffFields(max, '𠮷'.repeat(2000)).promises.length, 20);
  assert.throws(() => handoffFields([...max, '新增']), /20 条/);
  assert.throws(() => handoffFields(['𠮷'.repeat(201)]), /200 字/);
  assert.throws(() => handoffFields([], '𠮷'.repeat(2001)), /2000 字/);
});

test('红线按快照内的零基索引关联，重复文本可分别标注，block 优先且保留所有规则', () => {
  const hits = [{ index: 1, level: 'warn', rule: '提醒规则' }, { index: 1, level: 'block', rule: '阻断规则' },
    { index: 0, level: 'warn', rule: '另一规则' }];
  const rows = markedPromises({ promises: ['相同', '相同', '其他'], redlineHits: hits });
  assert.deepEqual(rows.map(({ number, level }) => [number, level]), [[1, 'warn'], [2, 'block'], [3, '']]);
  assert.deepEqual(rows[1].hits, hits.slice(0, 2));
});

test('交接 POST 不确定结果重试沿用原键，新表单使用新键', async () => {
  const { request, calls } = customerApiFixture([[503, { error: '暂不可用' }], [200, { id: 'p1', version: 1 }], [201, { id: 'p2', version: 2 }]]);
  const options = { request, path: '/customers/c1', version: 8 };
  const form = createHandoffDraft(options);
  await assert.rejects(form.submit(['待核对'], ''), { status: 503 });
  assert.equal(form.uncertain, true);
  await assert.rejects(form.submit(['不同内容'], ''), /原内容/);
  assert.equal((await form.submit(['待核对'], '')).id, 'p1');
  await createHandoffDraft(options).submit([], '下一版');
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.equal(calls[0].body.customerVersion, 8);
  assert.match(calls[0].body.idempotencyKey, /^[A-Za-z0-9_-]{1,64}$/);
  assert.notEqual(calls[2].body.idempotencyKey, calls[0].body.idempotencyKey);
});

test('交接版本冲突仅 GET 详情，人工再次提交时才使用新客户版本', async () => {
  const { request, calls } = customerApiFixture([[409, { code: 'VERSION_CONFLICT', version: 999 }],
    [200, { customer: { terminalType: 'won' }, version: 7 }], [201, { id: 'p1', version: 1 }]]);
  const form = createHandoffDraft({ request, path: '/customers/c1', version: 4 });
  await assert.rejects(form.submit([], '备注'), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(calls.map(call => [call.method, call.url.pathname]), [
    ['POST', '/sales/m-api/customers/c1/handoffs'], ['GET', '/sales/m-api/customers/c1'],
  ]);
  assert.equal(form.version, 7);
  await form.submit([], '备注');
  assert.equal(calls[2].body.customerVersion, 7);
  assert.equal(calls[2].body.idempotencyKey, calls[0].body.idempotencyKey);
});

test('交接复核失败须先读回详情，客户不再成交时拒绝新交接', async () => {
  const { request, calls } = customerApiFixture([[409, { code: 'VERSION_CONFLICT' }], [503, { error: '读取失败' }],
    [200, { customer: { terminalType: null }, version: 7 }]]);
  const form = createHandoffDraft({ request, path: '/customers/c1', version: 4 });
  await assert.rejects(form.submit([], ''), { status: 503 });
  await assert.rejects(form.submit([], ''), /先刷新/);
  await assert.rejects(form.refreshCustomer(), { code: 'NOT_WON' });
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET', 'GET']);
});

test('朋友圈场景、风格、产品与补充说明限制及 F4 页面路径', () => {
  assert.equal(parseRoute('/sales/m/c/WECOM-1/handoff'), 'handoff');
  assert.equal(parseRoute('/sales/m/moments'), 'moments');
  assert.equal(parseRoute('/sales/m/c/WECOM-1/handoff/edit'), 'missing');
  for (const scene of ['new_product', 'customer_case', 'promotion', 'daily_share', 'holiday']) {
    assert.deepEqual(momentsFields(scene, [], '', ''), { scene, styles: [], productId: '', extra: '' });
  }
  assert.throws(() => momentsFields('unknown', [], '', ''), /场景/);
  assert.throws(() => momentsFields('promotion', ['一', '二', '三', '四'], '', ''), /3 种/);
  assert.throws(() => momentsFields('promotion', ['𠮷'.repeat(41)], '', ''), /40 字/);
  assert.throws(() => momentsFields('promotion', [], '𠮷'.repeat(129), ''), /128 字/);
  assert.equal(momentsFields('holiday', ['自然'], '', '𠮷'.repeat(500)).extra.length, 1000);
  assert.throws(() => momentsFields('holiday', [], '', '𠮷'.repeat(501)), /500 字/);
});

test('朋友圈错误分别处理开关、个人配额、全局额度、暂停及手动重试', () => {
  for (const [code, status, disabled, retry, text] of [
    ['AI_DISABLED', 503, true, false, '手机端 AI 暂未开启，请联系管理员'],
    ['AI_QUOTA_EXCEEDED', 429, false, false, '今天的 AI 次数已用完，明天再试'],
    ['AI_TIMEOUT', 504, false, true, errorMessages.AI_TIMEOUT],
    ['AI_UPSTREAM_ERROR', 502, false, true, errorMessages.AI_UPSTREAM_ERROR],
    ['AI_OUTPUT_INVALID', 502, false, true, errorMessages.AI_OUTPUT_INVALID],
    [null, 502, false, true, '服务暂不可用'],
    ['MODEL_LIMIT', 429, false, false, '全局模型额度已用完，请稍后再试'],
    ['MODEL_PAUSED', 503, false, false, errorMessages.MODEL_PAUSED],
  ]) assert.deepEqual(momentsError({ code, status, message: '服务暂不可用' }), { message: text, disabled, retry });
});

test('复制只写正文，剪贴板缺失或写入被拒时选中原文', async () => {
  const written = [];
  let selected = 0;
  const fallback = () => selected++;
  assert.equal(await copyDraftText('正文', { writeText: async text => written.push(text) }, fallback), 'copied');
  assert.deepEqual(written, ['正文']);
  assert.equal(selected, 0);
  assert.equal(await copyDraftText('正文', undefined, fallback), 'selected');
  assert.equal(await copyDraftText('正文', { async writeText() { throw new Error('denied'); } }, fallback), 'selected');
  assert.equal(selected, 2);
});
