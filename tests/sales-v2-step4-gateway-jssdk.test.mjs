import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply as registerSales } from '../sales-inbox/index.js';
import { apply as registerBossBoard } from '../boss-board/index.js';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { routeFor, routeSpecs } from '../sales-inbox/core/routes.mjs';
import { createTeamRoutes } from '../sales-inbox/core/team.mjs';
import { disabledCollector } from '../sales-inbox/collector/protocol.mjs';
import { createWeComMobileOAuth } from '../sales-inbox/modules/auth/wecom-oauth.mjs';
import { API_CONTRACTS, DEFAULT_LIMITS } from '../sales-inbox/modules/shared/contracts.mjs';
import { createWeComJsSdkSigner } from '../sales-inbox/modules/sidebar-ai/jssdk-sign.mjs';
import { bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';

const origin = new URL('https://sales.example.test');
const api = '/sales/m-api';
const screenshot = api + '/customers/WECOM-123/screenshots';
const coach = api + '/sidebar/coach', general = api + '/coach/general';
const octets = DEFAULT_LIMITS.screenshotRequestMaxBytes;
const bearer = 'Bearer dsh_m_' + 'a'.repeat(43);

async function gateway(t, fetchImpl, upstream = origin.origin, options = {}) {
  const server = createSalesGateway({ readConfig: () => ({ origin }), upstream, fetchImpl, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return (path, { method = 'GET', headers, body, write } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method, agent: false,
      headers: { host: origin.host, ...(method === 'POST' && { origin: origin.origin, 'content-type': 'application/json' }), ...headers },
    }, resolve);
    req.once('error', reject);
    if (write) write(req).catch(reject);
    else req.end(body);
  });
}

test('routeFor resolves mobile prefixes and preserves all registered legacy routes', () => {
  for (const [path, prefix] of [['/sales/m', '/sales/m'], ['/sales/m/workbench', '/sales/m'], [api + '/session', api],
    [api + '/wecom/jssdk-sign', api + '/wecom/jssdk-sign'], [screenshot, api + '/customers/:id/screenshots']]) {
    const spec = routeFor(path);
    assert.equal(spec?.path, prefix);
    assert.ok(routeSpecs.some(registered => registered.path === spec.path), 'Core must have a dispatch target');
    assert.equal(spec.transport, 'web');
    assert.equal(spec.access, 'team');
    if (prefix === api) assert.equal(spec.bodyLimit, 65536);
  }
  assert.equal(routeFor(screenshot).bodyLimit, 67108864);
  assert.equal(routeFor(screenshot).contentType, 'multipart/form-data');
  assert.equal(routeFor(screenshot + '/confirm').bodyLimit, DEFAULT_LIMITS.screenshotConfirmMaxBytes);
  for (const spec of routeSpecs) {
    assert.equal(routeFor(spec.path), spec, spec.path);
    if (spec.kind === 'prefix') assert.equal(routeFor(spec.path + '/example'), spec);
  }
  for (const path of ['/sales/mobile', '/sales/m-api-other', '/sales/teamwork']) assert.equal(routeFor(path), undefined);
});

test('team history gateway preserves query and private cache policy, rejects GET bodies and writes', async t => {
  const path = api + '/team-cohort/history?date=2026-12-09&teamId=team-a';
  const calls = [];
  const send = await gateway(t, async url => {
    calls.push(new URL(url).search);
    return new Response('{}', {status:404});
  });
  for (const [method, body, status] of [['GET', undefined, 404], ['GET', 'x', 400], ['POST', '{}', 405]]) {
    const res = await send(path, {method, body, headers:{authorization:bearer, 'content-length':body?.length ?? 0}});
    res.resume();
    assert.equal(res.statusCode, status);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  }
  assert.deepEqual(calls, ['?date=2026-12-09&teamId=team-a']);
});

test('gateway enforces the mobile method/path contracts, SPA CSP and bearer scope', async t => {
  const calls = [];
  const send = await gateway(t, async (url, init) => {
    calls.push({ url, ...init });
    if (init.body && !(init.body instanceof Buffer)) for await (const chunk of init.body) void chunk;
    return new Response('ok');
  });
  async function check(path, method, status, auth = bearer, cookie) {
    const before = calls.length;
    const res = await send(path, { method, headers: { authorization: auth, ...(cookie && {cookie}), ...(method === 'DELETE' && { origin: origin.origin }),
      ...(path === api + '/coach/screenshot-ocr' && { 'content-type':'image/png' }),
      ...(path === api + '/coach/voice-transcribe' && { 'content-type':'audio/wav' }),
      ...(path.endsWith('/screenshots') && { 'content-type': 'multipart/form-data; boundary=a' }) }, body: method === 'POST' ? '{}' : undefined });
    res.resume();
    assert.equal(res.statusCode, status, method + ' ' + path);
    assert.equal(calls.length, before + (status === 200 ? 1 : 0));
    return res;
  }
  for (const path of ['/sales/m', '/sales/m/sidebar', '/sales/m/assets/app.js']) {
    for (const method of ['GET', 'HEAD']) {
      const res = await check(path, method, 200);
      assert.equal(calls.at(-1).headers.get('authorization'), null);
      const csp = res.headers['content-security-policy'];
      assert.match(csp, /script-src 'self' https:\/\/wwcdn.weixin.qq.com https:\/\/res.wx.qq.com;/);
      assert.match(csp, /style-src 'self' 'unsafe-inline';/);
    }
    await check(path, 'POST', 404);
  }
  for (const { routes } of API_CONTRACTS) {
    for (const { path, method } of routes.filter(r => r.path.startsWith(api + '/') || r.path === bossSalesPath)) {
      // The overnight endpoint additionally requires the desktop parent cookie.
      const overnight = path === api + '/overnight-card/mine';
      if (overnight) await check(path, method, 403);
      await check(path.replace(':id', 'WECOM-123'), method, 200, bearer, overnight && 'sales_workbench=' + 'a'.repeat(32));
      assert.equal(calls.at(-1).headers.get('authorization'), bearer);
    }
  }
  for (const path of [api + '/unknown', api + '/customers/a%2fb', api + '/customers/' + 'a'.repeat(129)]) await check(path, 'GET', 404);
  for (const [suffix, method] of [['', 'GET'], ['/screenshots', 'POST']]) {
    const base = api + '/customers/';
    await check(base + 'cust.1' + suffix, method, 200);
    await check(base + 'a'.repeat(126) + '.b' + suffix, method, 200);
    for (const id of ['.', '..', '.a', 'a.', 'a..b', 'a%2eb', 'a%2Fb', '%5C', 'a'.repeat(129)])
      await check(base + id + suffix, method, 404);
  }
  // URL normalization would turn this into an allowed detail route before dispatch.
  await check(api + '/customers/ignored/../cust.1', 'GET', 404);
  await check(api + '/auth/wecom/callback?state=one%2Etwo%2Fthree', 'GET', 200);
  await check(coach, 'GET', 404);
  await check(api + '/customers', 'POST', 200);
  await check(api + '/customers', 'DELETE', 404);
  const manual = api + '/customers/MANUAL-' + '1'.repeat(24);
  await check(manual + '?version=1', 'DELETE', 200);
  assert.ok(calls.at(-1).url.endsWith('?version=1'));
  assert.equal(calls.at(-1).body, undefined);
  const rejected = await send(manual, { method: 'DELETE', headers: { authorization: bearer, origin: 'https://other.test' } });
  rejected.resume();
  assert.equal(rejected.statusCode, 403);
  const body = JSON.stringify({ version: 3 });
  const removed = await send(manual, { method: 'DELETE', body, headers: { authorization: bearer,
    origin: origin.origin, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
  removed.resume();
  assert.equal(removed.statusCode, 200);
  assert.equal(calls.at(-1).body.toString(), body);
  for (const path of [api + '/customers', bossSalesPath]) {
    for (const invalid of ['Bearer dsh_m_short', 'Basic dsh_m_' + 'a'.repeat(43), bearer + '=']) {
      await check(path, 'GET', path === bossSalesPath ? 401 : 200, invalid);
      if (path !== bossSalesPath) assert.equal(calls.at(-1).headers.get('authorization'), null);
    }
  }
  for (const path of ['/sales/team', '/sales/team-api/customers']) {
    await check(path, 'GET', 200);
    assert.equal(calls.at(-1).headers.get('authorization'), null);
  }
});

test('旧采集器 GET/POST 在登录前返回 COLLECTOR_DISABLED，网关与 Harness 均不转发到 Core', async t => {
  const unexpected = t.mock.fn(() => assert.fail('旧路径不应访问 Core、登录或业务服务'));
  const send = await gateway(t, unexpected, origin.origin, {
    // 回调域名每个请求都会读取（团队页 CSP 需要），这里只断言业务与回调处理不被调用。
    signedCallback: unexpected, allowFeishuCallback: unexpected, wecomCallbackOrigin: () => null,
  });
  const proxy = createWorkbenchProxy('http://127.0.0.1:3093', 'p'.repeat(32), unexpected);
  const team = createTeamRoutes({ home: 'sales-inbox', salesTeam: unexpected });
  const host = '/sales/desktop/wecom-onboarding';
  assert.equal(routeFor(host).access, 'host');
  assert.equal(disabledCollector.code, 'COLLECTOR_DISABLED');
  async function check(res) {
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), disabledCollector);
  }
  for (const path of ['/sales/team-api/local-wecom', '/sales/team-api/local-wecom-onboarding',
    '/sales/team-api/collection-status', '/sales/team-api/collector', '/sales/team-api/collector-device', host]) {
    for (const method of ['GET', 'POST']) {
      const init = { method, body: method === 'POST' ? 'unparsed' : undefined };
      const req = () => new Request(origin.origin + path + '?legacy=1', init);
      await check(await proxy(routeFor(path), req(), path === host));
      if (path === host) {
        await check(await team.handleHostWeComOnboarding(req()));
        continue;
      }
      await check(await team.handleSalesTeam(req()));
      const res = await send(path + '?legacy=1', init);
      assert.equal(res.statusCode, 409, method + ' ' + path);
      assert.deepEqual(JSON.parse(Buffer.concat(await Array.fromAsync(res))), disabledCollector);
    }
  }
  const publicHost = await send(host);
  assert.equal(publicHost.statusCode, 404);
  publicHost.resume();
  assert.equal((await proxy(routeFor(host), new Request(origin.origin + host))).status, 401);
  const path = '/sales/team-api/collector-device';
  const native = await send(path, { method: 'POST', write: async req => {
    req.removeHeader('origin');
    req.end('{}');
  } });
  assert.equal(native.statusCode, 409);
  native.resume();
  const crossSite = await send(path, { method: 'POST', headers: { origin: 'https://other.test' } });
  assert.equal(crossSite.statusCode, 403);
  crossSite.resume();
  const oversized = await send(path, { method: 'POST', write: async req => {
    req.write(Buffer.alloc(10000));
    req.end('x');
  } });
  assert.equal(oversized.statusCode, 413);
  oversized.resume();
  assert.equal((await team.handleSalesTeam(new Request(origin.origin + path,
    { method: 'POST', body: 'x'.repeat(8193) }))).status, 413);
  assert.equal(unexpected.mock.callCount(), 0);
});

test('工作号 PATCH 仅转发同源 JSON，保留请求体和手机凭据', async t => {
  const calls = [];
  const send = await gateway(t, (url, init) => {
    calls.push([new URL(url).pathname, init.method, init.headers.get('authorization'), JSON.parse(init.body)]);
    return Response.json({ code: 'INVALID_ARGUMENT' }, { status: 400 });
  });
  const path = '/sales/m-api/wecom-accounts/wwCorp/user%40test';
  const patch = site => send(path, { method: 'PATCH', headers: { origin: site, 'content-type': 'application/json', authorization: bearer },
    body: JSON.stringify({ deputy: {} }) });
  const denied = await patch('https://other.example');
  assert.equal(denied.statusCode, 403);
  denied.resume();
  const result = await patch(origin.origin);
  assert.equal(result.statusCode, 400);
  assert.equal(JSON.parse(Buffer.concat(await Array.fromAsync(result))).code, 'INVALID_ARGUMENT');
  assert.deepEqual(calls, [[path, 'PATCH', bearer, { deputy: {} }]]);
});

test('only OAuth endpoints forward approved redirects and flow cookies', async t => {
  const cookie = 'sales_mobile_oauth=' + 's'.repeat(32);
  let upstream, observed;
  const send = await gateway(t, (_url, init) => {
    observed = init.headers.get('cookie');
    return new Response(null, { status: upstream.status, headers: [
      ['location', upstream.location], ['set-cookie', cookie + '; HttpOnly'], ['set-cookie', 'other=secret'],
    ] });
  });
  async function check(path, location, status, expected) {
    upstream = { location, status };
    const res = await send(path, { headers: { cookie: cookie + '; other=secret' } });
    res.resume();
    assert.equal(res.statusCode, expected, location);
    if (expected === 502) {
      assert.equal(res.headers.location, undefined);
      assert.equal(res.headers['set-cookie'], undefined);
    } else {
      assert.equal(new URL(res.headers.location, origin).href, new URL(location, origin).href);
      assert.deepEqual(res.headers['set-cookie'], [cookie + '; HttpOnly; Secure']);
      assert.equal(observed, cookie);
    }
  }
  for (const [provider, domains] of Object.entries({ wecom: ['open.weixin.qq.com', 'login.work.weixin.qq.com'],
    feishu: ['open.feishu.cn', 'accounts.feishu.cn'] })) {
    const auth = api + '/auth/' + provider;
    for (const host of domains) await check(auth + '/start', 'https://' + host + '/authorize', 302, 302);
    for (const location of ['/sales/m', origin.origin + '/sales/m/sidebar?q=1']) await check(auth + '/callback', location, 303, 303);
    for (const location of ['https://evil.test', 'https://' + domains[0] + '.evil.test',
      'http://' + domains[0], 'https://u@' + domains[0], 'https://' + domains[0] + ':8443', '/sales/m-api',
      '/sales/m/../team', '//evil.test/sales/m', '/\\evil.test/sales/m']) await check(auth + '/start', location, 302, 502);
    await check(auth + '/start', '/sales/m', 307, 502);
  }
  await check(api + '/auth/feishu/start', 'https://open.weixin.qq.com', 302, 502);
  await check(api + '/customers', '/sales/m', 302, 502);
  assert.equal(observed, null);
});

test('手机办公回跳只允许飞书 callback 以 303 返回指定办公域的固定地址', async t => {
  const office = 'https://office.example.test';
  const path = api + '/auth/feishu/callback';
  const good = office + '/office-login?step=feishu#' + 't'.repeat(32);
  let location = good, status = 303;
  const send = await gateway(t, () => new Response(null, { status, headers: { location } }),
    origin.origin, { officeOrigins: [office] });
  const ok = await send(path);
  ok.resume();
  assert.equal(ok.statusCode, 303);
  assert.equal(ok.headers.location, good);
  assert.equal(ok.headers['referrer-policy'], 'no-referrer');
  for (const [route, target, code = 303] of [
    [api + '/auth/feishu/start', good], [api + '/auth/wecom/callback', good], [path, good, 302],
    [path, good.replace(office, 'https://other.example.test')], [path, good.replace('https://', 'https://a@')],
    [path, good.replace('/office-login', '/office-admin')], [path, good.replace('feishu#', 'feishu&next=other#')],
    [path, good.slice(0, -1)], [path, good + '?code=leak'],
  ]) {
    location = target;
    status = code;
    const blocked = await send(route);
    blocked.resume();
    assert.equal(blocked.statusCode, 502);
    assert.equal(blocked.headers.location, undefined);
  }
});

test('企微流程 Cookie 双向透传且与飞书流程隔离', async t => {
  const cookie = 'sales_mobile_wecom_flow=' + 'w'.repeat(43);
  const header = cookie + '; Path=/sales/m-api/auth/wecom; HttpOnly; SameSite=Lax; Secure';
  let received;
  const send = await gateway(t, (_url, init) => {
    received = init.headers.get('cookie');
    return new Response(null, { status: 303, headers: { location: '/sales/m/', 'set-cookie': header } });
  });
  for (const provider of ['wecom', 'feishu']) {
    const response = await send(api + '/auth/' + provider + '/callback', { headers: { cookie } });
    response.resume();
    assert.equal(response.statusCode, 303);
    assert.equal(received, provider === 'wecom' ? cookie : null);
    assert.deepEqual(response.headers['set-cookie'], provider === 'wecom' ? [header] : undefined);
  }
});

test('screenshot uploads bound actual bytes, abort upstream and deliver 413 over HTTP', { timeout: 12000 }, async t => {
  let signal, size, early = false, calls = 0;
  const send = await gateway(t, async (_url, init) => {
    calls++;
    signal = init.signal;
    size = 0;
    if (!early) for await (const chunk of init.body) size += chunk.length;
    return new Response(null, { status: 201 });
  });
  const post = async options => {
    const res = await send(screenshot, { method: 'POST', ...options });
    const text = Buffer.concat(await Array.fromAsync(res)).toString();
    return { status: res.statusCode, json: text ? JSON.parse(text) : null };
  };
  const headers = { 'content-type': 'multipart/form-data; boundary=sample' };
  assert.equal((await post({ body: '{}' })).status, 415);
  const precheck = await post({ headers: { ...headers, 'content-length': octets + 1 } });
  assert.equal(precheck.status, 413);
  assert.equal(precheck.json?.code, 'BODY_TOO_LARGE');
  assert.equal(calls, 0);
  const chunk = Buffer.alloc(256 * 1024);
  function upload(extra) {
    return async req => {
      for (let sent = 0; sent < octets; sent += chunk.length) {
        if (!req.write(chunk)) await once(req, 'drain');
      }
      req.end(extra);
    };
  }
  assert.equal((await post({ headers, write: upload() })).status, 201);
  assert.equal(size, octets);
  for (early of [false, true]) {
    const overflow = await post({ headers, write: upload('x') });
    assert.equal(overflow.status, 413);
    assert.equal(overflow.json?.code, 'BODY_TOO_LARGE');
    assert.ok(signal.aborted);
    assert.ok(size <= octets);
  }
});

test('chunked overflow returns 413 before request EOF and closes the real upstream HTTP request', { timeout: 10000 }, async t => {
  const arrived = Promise.withResolvers(), closed = Promise.withResolvers();
  let received = 0;
  const upstream = createServer((req, res) => {
    req.on('data', chunk => { received += chunk.length; arrived.resolve(); });
    req.on('error', () => {});
    req.on('close', () => closed.resolve(req.complete));
    req.on('end', () => res.end());
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections(); }));
  const send = await gateway(t, fetch, 'http://127.0.0.1:' + upstream.address().port);
  const chunk = Buffer.alloc(256 * 1024);
  const res = await send(screenshot, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' },
    async write(req) {
      t.after(() => req.destroy());
      req.write(chunk);
      await arrived.promise;
      for (let sent = chunk.length; sent < octets; sent += chunk.length) {
        if (!req.write(chunk)) await once(req, 'drain');
      }
      req.write('x');
    },
  });
  const body = JSON.parse(Buffer.concat(await Array.fromAsync(res)).toString());
  assert.equal(res.statusCode, 413);
  assert.equal(body.code, 'BODY_TOO_LARGE');
  assert.equal(await closed.promise, false);
  assert.ok(received > 0 && received <= octets);
});

test('SSE streams before EOF and cancels only after the response disconnects', { timeout: 5000 }, async t => {
  const payload = JSON.stringify({ text: '汉'.repeat(6000), context: '客'.repeat(2000) });
  let signal, stream, body;
  const send = await gateway(t, (_url, init) => {
    signal = init.signal;
    body = init.body?.toString();
    return new Response(new ReadableStream({ start(controller) {
      stream = controller;
      controller.enqueue(Buffer.from('data: first\n\n'));
    } }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  });
  const coachPaths = [coach, general, api + '/coach/chat'];
  for (const path of [...coachPaths, api + '/customers']) {
    const res = await send(path, coachPaths.includes(path) ? { method: 'POST', body: payload } : {});
    t.after(() => res.destroy());
    if (coachPaths.includes(path)) assert.equal(body, payload);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-cache, no-transform');
    assert.equal(res.headers['x-accel-buffering'], 'no');
    assert.equal(String((await once(res, 'data'))[0]), 'data: first\n\n');
    assert.equal(signal.aborted, false);
    const nextChunk = once(res, 'data');
    stream.enqueue(Buffer.from('data: second\n\n'));
    assert.equal(String((await nextChunk)[0]), 'data: second\n\n');
    const aborted = once(signal, 'abort');
    res.destroy();
    await aborted;
    assert.ok(signal.aborted);
  }
  for (const path of coachPaths) {
    const res = await send(path, { method: 'POST', body: 'x'.repeat(DEFAULT_LIMITS.coachJsonMaxBytes + 1) });
    const errorBody = JSON.parse(Buffer.concat(await Array.fromAsync(res)).toString());
    assert.equal(res.statusCode, 413);
    assert.equal(errorBody.code, 'BODY_TOO_LARGE');
  }
});

const corpId = 'wwExample';
const agentId = '1000003';
const getCorpConfig = id => [corpId, 'wwOther'].includes(id) && { corpId: id, agentId, agentSecret: 'secret-' + id };

test('WeCom OAuth issues 60s grants only for the corresponding binding state', async () => {
  const calls = [], issued = [];
  const flows = new Map();
  function consumeFlow({ state, flowCookie }) {
    const record = flows.get(flowCookie);
    if (!record || state !== record.state) return null;
    flows.delete(flowCookie);
    return record.flow;
  }
  let binding;
  assert.throws(() => createWeComMobileOAuth({}), { name: 'TypeError', message: 'consumeFlow is required' });
  const oauth = createWeComMobileOAuth({ getCorpConfig, publicOrigin: origin.origin, consumeFlow, now: () => 10000,
    async fetchImpl(url, init) {
      calls.push(url.pathname);
      assert.equal(url.origin, 'https://qyapi.weixin.qq.com');
      assert.equal(init.redirect, 'error');
      if (url.pathname === '/cgi-bin/gettoken') {
        assert.equal(url.searchParams.get('corpid'), corpId);
        assert.equal(url.searchParams.get('corpsecret'), 'secret-' + corpId);
        return Response.json({ access_token: 'access', expires_in: 7200 });
      }
      assert.equal(url.pathname, '/cgi-bin/auth/getuserinfo');
      assert.equal(url.searchParams.get('code'), 'wxcode');
      assert.equal(url.searchParams.get('access_token'), 'access');
      return Response.json({ errcode: 0, userid: 'member' });
    },
    lookupBinding(corp, user) { assert.deepEqual([corp, user], [corpId, 'member']); return binding; },
    issueExchangeCode(claims) { issued.push(claims); return 'exchange'; },
    issueBindTicket(claims) { issued.push(claims); return 'ticket+1'; },
  });
  const params = { corpId, redirectUri: origin.origin + api + '/auth/wecom/callback', state: 'state_123' };
  const authorize = new URL(oauth.buildAuthorizeUrl(params));
  assert.equal(authorize.origin + authorize.pathname, 'https://open.weixin.qq.com/connect/oauth2/authorize');
  assert.deepEqual(Object.fromEntries(authorize.searchParams), { appid: corpId, agentid: agentId, redirect_uri: params.redirectUri,
    response_type: 'code', scope: 'snsapi_base', state: params.state });
  assert.equal(authorize.hash, '#wechat_redirect');
  for (const override of [{ corpId: 'invalid@' }, { corpId: 'wwMissing' }, { redirectUri: 'https://user@company.test/path' },
    { redirectUri: 'https://evil.test/sales/m-api/auth/wecom/callback' }, { redirectUri: origin.origin + '/wrong' }, { redirectUri: 'http://company.test/path' }, { state: '' }]) assert.throws(() => oauth.buildAuthorizeUrl({ ...params, ...override }));
  assert.throws(() => createWeComMobileOAuth({ consumeFlow, publicOrigin: origin.origin, getCorpConfig: () => ({ agentId: 'abc', secret: 's' }) }).buildAuthorizeUrl(params));

  assert.equal(oauth.buildAuthorizeUrl({ corpId, state: params.state }), authorize.href);
  const flow = { flowId: 'consumed-flow', corpId, state: params.state, next: '/sales/m/sidebar?customer=1#details' };
  const input = { code: 'wxcode', state: params.state, flowCookie: 'browser-cookie' };
  const save = record => flows.set(input.flowCookie, { state: input.state, flow: record });
  await assert.rejects(oauth.handleCallback({ ...input, flow }));
  for (const change of [{ flowId: ' ' }, { corpId: '' }, { state: 'other' }]) {
    save({ ...flow, ...change });
    await assert.rejects(oauth.handleCallback(input));
  }
  save(flow);
  for (const change of [{ state: 'wrong' }, { flowCookie: 'wrong' }, { corpId: 'wwOther' }])
    await assert.rejects(oauth.handleCallback({ ...input, ...change }));
  const claims = { corpId, wecomUserId: 'member', next: flow.next, ttlMs: 60000 };
  for (const next of ['https://evil.test', '//evil.test', '/sales/m/../team', '/sales/mobile', '/sales/m-api',
    '/sales/m/..%2f..%2fadmin', '/\\evil.test/sales/m']) {
    save({ ...flow, next });
    await assert.rejects(oauth.handleCallback(input));
  }
  assert.equal(calls.length, 0);
  binding = { employee_id: 'salesperson', id: 1, status: 'active', binding_status: 'verified' };
  save(flow);
  assert.deepEqual(await oauth.handleCallback(input), { matched: true, code: 'exchange', personId: 'salesperson',
    bindingId: '1', redirectTo: '/sales/m/sidebar?customer=1&code=exchange#details' });
  assert.deepEqual(issued.pop(), { ...claims, personId: 'salesperson', bindingId: '1' });
  await assert.rejects(oauth.handleCallback({ ...input, flow }), /Invalid WeCom OAuth flow/);
  for (binding of [null, { status: 'active', binding_status: 'pending-verify' }, { status: 'active', binding_status: 'mismatch' },
    { status: 'unbound', binding_status: 'verified' }]) {
    save(flow);
    assert.deepEqual(await oauth.handleCallback(input), { matched: false, bindTicket: 'ticket+1', redirectTo: '/sales/m/bind-feishu?ticket=ticket%2B1' });
    assert.deepEqual(issued.pop(), { ...claims, flowId: flow.flowId });
  }
  assert.equal(calls.filter(p => p.endsWith('/gettoken')).length, 1);
  assert.equal(calls.filter(p => p.endsWith('/getuserinfo')).length, 5);
});

test('WeCom signs the exact URL with separate, coalesced and refreshable per-app tickets', async () => {
  let clock = 1700000000000;
  const calls = [], session = { kind: 'sales_wecom', corpId, personId: 'P-1', bindingId: 7, sessionEpoch: 0 };
  const url = origin.origin + '/sales/m/sidebar?a=%2f&b=2';
  let bound = false;
  let changes;
  assert.throws(() => createWeComJsSdkSigner({}), { name: 'TypeError', message: 'verifyActor is required' });
  const signer = createWeComJsSdkSigner({ getCorpConfig, verifyActor(actor) {
    if (changes instanceof Error) throw changes;
    return bound && { ...actor, agentId, ...changes };
  }, allowedOrigins: [origin.origin], now: () => clock,
    randomNonce: () => 'fixednonce', async fetchImpl(url) {
      assert.equal(url.origin, 'https://qyapi.weixin.qq.com');
      const path = url.pathname;
      const id = url.searchParams.get('corpid') ?? url.searchParams.get('access_token');
      calls.push([path, id]);
      if (path === '/cgi-bin/gettoken') return Response.json({ access_token: id, expires_in: 7200 });
      if (path === '/cgi-bin/ticket/get') assert.equal(url.searchParams.get('type'), 'agent_config');
      else assert.equal(path, '/cgi-bin/get_jsapi_ticket');
      return Response.json({ ticket: (path.endsWith('/get') ? 'agent-' : 'corp-') + id, expires_in: 7200 });
    } });
  const sign = (overrides = {}) => signer.sign({ corpId, session, url, ...overrides });
  for (const override of [{ session: null }, { session: {} }, { session: { ...session, kind: 'invalid' } },
    { session: { ...session, expiresAt: clock } }, { session: { ...session, revokedAt: clock } },
    { corpId: 'wwOther' }, { corpId: 'wwMissing', session: { ...session, corpId: 'wwMissing' } }]) await assert.rejects(sign(override));
  for (const invalid of [{ kind: 'boss_feishu' }, { sessionKind: 'boss_feishu' }, { sessionKind: 'sales_wecom', kind: 'boss_feishu' }, { bindingId: ' ' },
    { sessionEpoch: undefined }, { sessionEpoch: -1 }, { corpId: '' }]) {
    await assert.rejects(sign({ session: { ...session, ...invalid } }), { status: 403 });
  }
  await assert.rejects(sign(), { status: 403 });
  bound = true;
  for (changes of [new Error('binding revoked'), { sessionEpoch: 1 }, { sessionEpoch: undefined }, { bindingId: 'other' }, { kind: 'boss_feishu' },
    { corpId: 'wwOther' }, { agentId: '' }, { agentId: '1000004' }, { revokedAt: clock }, { expiresAt: clock }])
    await assert.rejects(sign(), { status: 403 });
  changes = undefined;
  for (const target of ['http://sales.example.test/sales/m', 'https://evil.test/sales/m', url + '#', url + '#hash',
    origin.origin + '/sales/m-api', origin.origin + '/sales/team', 'https://u@sales.example.test/sales/m']) {
    await assert.rejects(sign({ url: target }));
  }
  assert.deepEqual(calls, []);
  session.sessionKind = session.kind;
  delete session.kind;
  const signatures = await Promise.all(Array.from({ length: 8 }, () => sign()));
  const hash = ticket => createHash('sha1').update('jsapi_ticket=' + ticket + '&noncestr=fixednonce&timestamp=1700000000&url=' + url).digest('hex');
  for (const signed of signatures) assert.deepEqual(signed, { corpId, agentId, timestamp: 1700000000,
    nonceStr: 'fixednonce', signature: hash('corp-' + corpId), agentSignature: hash('agent-' + corpId) });
  assert.equal(calls.length, 3);
  clock += (7200 - 300) * 1000 - 1;
  await sign();
  assert.equal(calls.length, 3);
  await sign({ corpId: 'wwOther', session: { ...session, corpId: 'wwOther' } });
  assert.deepEqual(calls.slice(3).map(([, id]) => id), ['wwOther', 'wwOther', 'wwOther']);
  clock++;
  await Promise.all([sign(), sign()]);
  assert.equal(calls.length, 9);
});

test('preflight executes the staging and production port checks in proxy and core modes', async t => {
  const read = path => readFileSync(new URL('../deploy/linux/' + path, import.meta.url), 'utf8');
  const script = read('preflight.sh').match(/<<'JS'\r?\n([\s\S]+?)\r?\nJS\r?\n/)[1]
    .replace(/from '(\.\/sales-inbox\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL('../' + path, import.meta.url).href));
  const module = new URL('data:text/javascript,' + encodeURIComponent(script));
  const folder = mkdtempSync(join(tmpdir(), 'sales-preflight-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const staging = { ...parseEnv(read('config/staging.env.example')), DEEPSEEK_API_KEY: 'offline-preflight-fixture' };
  const sample = name => fileURLToPath(new URL('../deploy/linux/config/' + name + '.example', import.meta.url));
  assert.equal(staging.DSH_SALES_CORE_CONFIG, '/etc/dsh-sales/staging.core.json');
  const stagingFile = sample('staging.core.json'), productionFile = sample('core.json');
  assert.equal(JSON.parse(readFileSync(stagingFile)).proxyToken, staging.DSH_SALES_CORE_PROXY_TOKEN);
  const prod = { DEEPSEEK_API_KEY: 'offline-preflight-fixture', DSH_SALES_CORE_URL: 'http://127.0.0.1:3093', DSH_SALES_GATEWAY_UPSTREAM: '127.0.0.1:3443',
    DSH_SALES_CORE_PROXY_TOKEN: 'p'.repeat(32), DSH_SALES_REVERSE_PROXY_SECRET: 's'.repeat(32), DSH_SALES_OAUTH_APP_SECRET: 'test-only-secret' };
  function run(mode, env, file) {
    const worker = new Worker(module, { argv: ['-', mode, file, folder], env });
    return once(worker, 'exit').then(([code]) => assert.equal(code, 0));
  }
  for (const mode of ['proxy', 'core']) {
    await run(mode, staging, stagingFile);
    await run(mode, prod, productionFile);
    if (process.platform === 'linux') {
      execFileSync('bash', [fileURLToPath(new URL('../deploy/linux/preflight.sh', import.meta.url)), mode], {
        env: { ...process.env, ...staging, DSH_NODE: process.execPath, DSH_SALES_CORE_CONFIG: stagingFile, DSH_SALES_LAB_DATA: folder },
      });
    }
    for (const key of ['DSH_SALES_CORE_URL', 'DSH_SALES_GATEWAY_UPSTREAM'])
      await assert.rejects(run(mode, { ...staging, [key]: prod[key] }, stagingFile), /Invalid/);
    for (const value of ['3093', '3443', '1023', '65536', '13443'])
      await assert.rejects(run(mode, { ...staging, DSH_SALES_CORE_PORT: value }, stagingFile), /port/);
    await assert.rejects(run(mode, { ...prod, DSH_SALES_GATEWAY_PORT: '13443' }, productionFile), /production port/);
  }
  await assert.rejects(run('core', { ...prod, ...staging }, productionFile), /configuration/);
  await assert.rejects(run('core', prod, stagingFile), /configuration/);
});

test('Caddy preserves streaming, separates screenshot limits and sends WeCom callbacks to M1', () => {
  const caddy = readFileSync(new URL('../deploy/linux/caddy/Caddyfile', import.meta.url), 'utf8');
  const staging = readFileSync(new URL('../deploy/linux/config/staging.env.example', import.meta.url), 'utf8');
  assert.match(staging, /^DSH_SALES_GATEWAY_UPSTREAM=127\.0\.0\.1:13443$/m);
  assert.match(staging, /^DSH_SALES_INTAKE_UPSTREAM=127\.0\.0\.1:18091$/m);
  assert.match(staging, /^DSH_SALES_INTAKE_PORT=18091$/m);
  assert.ok(caddy.includes('import sales_proxy {$DSH_SALES_GATEWAY_UPSTREAM:127.0.0.1:3443}'));
  const office = readFileSync(new URL('../deploy/linux/caddy/hr.Caddyfile', import.meta.url), 'utf8');
  for (const config of [caddy,office]) {
    assert.match(config, /@compressible not path \/sales\/m-api\/sidebar\/coach \/sales\/m-api\/coach\/general \/sales\/m-api\/coach\/chat\s+encode @compressible zstd gzip/);
  }
  assert.doesNotMatch(caddy, /flush_interval\s+-1/);
  assert.match(caddy, /handle \/sales\/m-api\/customers\/\*\/screenshots \{\s+request_body \{\s+max_size 67108864\s+\}\s+import sales_gateway/);
  assert.match(caddy, /handle \/sales\/m-api\/coach\/screenshot-ocr \{\s+request_body \{\s+max_size 6291456\s+\}\s+import sales_gateway/);
  assert.ok(caddy.indexOf('/screenshots {') < caddy.indexOf('@sales path'));
  assert.match(caddy, /@wecom_callback path \/sales\/callback\/wecom \/sales\/callback\/wecom\/\*\s+handle @wecom_callback \{\s+request_body \{\s+max_size 65536\s+\}\s+import sales_proxy \{\$DSH_SALES_INTAKE_UPSTREAM:127\.0\.0\.1:3443\}/);
  assert.ok(caddy.indexOf('handle @wecom_callback') < caddy.indexOf('handle /sales/callback/*'));
});

test('gateway and standalone host give explicit board credentials priority over a live boss cookie', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-gateway-'));
  const tenantKey = 'fixture-tenant', appId = 'cli_test';
  const office = { employeeRoles: {} };
  let accounts;
  const host = await startWorkbenchServer({ dataDir: folder, config: { port: 0, syncDaemon: false, prepareHost: false,
    company: { tenantKey }, office, env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) },
    createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; } } });
  const storage = initializeWorkbench(folder);
  t.after(async () => { await host.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const identity = { tenantKey, appId, userId: 'boss', openId: 'ou_boss', name: '老板' };
  const login = () => accounts.loginCompanyFeishu(identity, { tenantKey }, true);
  const { person } = await login().json();
  storage.transaction(() => storage.read(db => db.prepare('INSERT OR REPLACE INTO people_access VALUES (?,?,?)')
    .run(person.id, '["boss"]', '["sales"]')));
  const cookie = login().headers.get('set-cookie').split(';')[0];
  const calls = [];
  const send = await gateway(t, (url, init) => { calls.push(init.headers); return fetch(url, init); }, host.origin);
  const read = async headers => {
    const res = await send(bossSalesPath, { headers: { cookie, ...headers } });
    const body = Buffer.concat(await Array.fromAsync(res));
    return { status: res.statusCode, json: JSON.parse(body.toString()) };
  };
  assert.equal((await fetch(host.origin + bossSalesPath, { headers: { cookie } })).status, 403);
  office.employeeRoles[person.id] = { boss: 'boss' };
  assert.equal((await read({})).status, 200);
  const invalid = { code: 'INVALID_BEARER', error: '移动端登录凭证无效' };
  for (const authorization of ['Bearer broken', 'Basic anything', '']) {
    assert.deepEqual(await read({ authorization }), { status: 401, json: invalid });
    const direct = await fetch(host.origin + bossSalesPath, { headers: { cookie, authorization } });
    assert.equal(direct.status, 401);
    assert.deepEqual(await direct.json(), invalid);
  }
  assert.equal(calls.length, 1);
  assert.equal((await read({ authorization: bearer })).status, 401);
  assert.equal(calls.at(-1).get('authorization'), bearer);
  assert.equal(calls.at(-1).get('cookie'), null);
  // 手机页面已由 B 的前端产物提供；未实现的手机接口仍落到 501 兜底。
  assert.equal((await fetch(host.origin + '/sales/m/workbench')).status, 200);
  assert.equal((await fetch(host.origin + api + '/session')).status, 501);
});

test('截图后台识别通过本机网关保留 async 查询、202 和任务查询的身份', async t => {
  const seen = [];
  const send = await gateway(t, async (url, init) => {
    if (init.body) for await (const chunk of init.body) void chunk;
    seen.push([new URL(url).pathname + new URL(url).search, init.headers.get('authorization')]);
    return Response.json({}, { status: init.method === 'POST' ? 202 : 200 });
  });
  const upload = screenshot + '?async=1';
  const response = await send(upload, { method: 'POST', body: '--a--', headers: {
    authorization: bearer, 'content-type': 'multipart/form-data; boundary=a',
  } });
  response.resume();
  assert.equal(response.statusCode, 202);
  const paths = [screenshot + '/pending', api + '/screenshot-jobs'];
  for (const path of paths) {
    const result = await send(path, { headers: { authorization: bearer } });
    result.resume();
    assert.equal(result.statusCode, 200);
  }
  assert.deepEqual(seen, [upload, ...paths].map(path => [path, bearer]));
});

test('plugin proxy scopes bearer forwarding and uses the upload deadline for screenshots', async t => {
  const timer = t.mock.method(globalThis, 'setTimeout');
  const forwarded = [];
  const proxy = createWorkbenchProxy('http://localhost:3443', 'a'.repeat(32), (_url, init) => {
    forwarded.push(init.headers);
    return new Response();
  }, { responseTimeout: 1200, uploadTimeout: 5700 });
  const call = (path, authorization) => proxy(routeFor(path), new Request(origin.origin + path, {
    headers: { authorization, cookie: 'sales_workbench=fixture' },
  }));
  for (const path of [api + '/session', bossSalesPath, '/sales/team']) {
    assert.equal((await call(path, bearer)).status, 200);
    assert.equal(forwarded.at(-1).get('authorization'), path === '/sales/team' ? null : bearer);
    if (path === bossSalesPath) assert.equal(forwarded.at(-1).get('cookie'), null);
  }
  const denied = await call(bossSalesPath, 'Basic bad');
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).code, 'INVALID_BEARER');
  assert.equal(forwarded.length, 3);
  await call(screenshot, bearer);
  assert.equal(timer.mock.calls.at(-1).arguments[1], 5700);
  await call(screenshot + '/confirm', bearer);
  assert.equal(timer.mock.calls.at(-1).arguments[1], 1200);
});

test('Harness web registration proxies the two mobile prefixes to injected standalone handlers', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sales-mobile-routes-'));
  const token = 'p'.repeat(32);
  const host = await startWorkbenchServer({ dataDir: dir, config: { port: 0, prepareHost: false, syncDaemon: false,
    env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) }, proxyToken: token,
    mobileSpaHandler: req => new Response(new URL(req.url).pathname),
    mobileApiHandler: req => Response.json({ bearer: req.headers.get('authorization') }),
  } });
  t.after(async () => { await host.stop(); rmSync(dir, { recursive: true, force: true }); });
  for (const [key, value] of Object.entries({ DSH_SALES_CORE_URL: host.origin, DSH_SALES_CORE_PROXY_TOKEN: token })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const registered = new Map(), cleanup = [];
  const ctx = { inject() {}, effect(fn) { cleanup.push(fn()); }, webServer: { register(spec) {
    registered.set(spec.path, spec);
    return () => registered.delete(spec.path);
  } } };
  t.after(() => { for (const fn of cleanup.reverse()) fn?.(); });
  registerSales(ctx);
  registerBossBoard(ctx);
  const server = createServer((req, res) => registered.get(routeFor(new URL(req.url, origin).pathname).path).handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const path of ['/sales/m', api]) assert.equal(registered.get(path).kind, 'prefix');
  assert.equal(await (await fetch(base + '/sales/m/workbench')).text(), '/sales/m/workbench');
  assert.deepEqual(await (await fetch(base + api + '/session', { headers: { authorization: bearer } })).json(), { bearer });
  const denied = await fetch(base + bossSalesPath, { headers: { authorization: 'Basic bad', cookie: 'sales_workbench=fixture' } });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).code, 'INVALID_BEARER');
});

test('gateway aligns Track B feishu flow cookie, case-insensitive bearer, new routes, per-route JSON limits and mobile assets', async t => {
  const seen = [];
  const send = await gateway(t, (url, init) => {
    const pathname = new URL(url).pathname;
    seen.push({ pathname, method: init.method, cookie: init.headers.get('cookie'), authorization: init.headers.get('authorization') });
    if (pathname === api + '/auth/feishu/start') {
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://open.feishu.cn/open-apis/authen/v1/authorize?state=s1',
          'set-cookie': 'sales_mobile_feishu_flow=flow123; Path=/sales/m-api/auth/feishu; HttpOnly; SameSite=Lax',
        },
      });
    }
    if (pathname === '/sales/m/assets/app-abc123.js') {
      return new Response('console.log("ok")', {
        status: 200,
        headers: { 'content-type': 'text/javascript; charset=utf-8', etag: '"v1"', 'cache-control': 'public, max-age=31536000, immutable' },
      });
    }
    return Response.json({ ok: true });
  });
  const start = await send(api + '/auth/feishu/start?purpose=boss');
  assert.equal(start.statusCode, 302);
  assert.match(start.headers['set-cookie']?.[0] || '', /^sales_mobile_feishu_flow=flow123;.*Secure/);
  const cb = await send(api + '/auth/feishu/callback?code=c1&state=s1', {
    headers: { cookie: 'sales_mobile_feishu_flow=flow123; other=ignore' },
  });
  assert.equal(cb.statusCode, 200);
  assert.equal(seen.at(-1).cookie, 'sales_mobile_feishu_flow=flow123');
  const lowerBearer = 'bearer ' + bearer.slice('Bearer '.length);
  for (const path of [api + '/customers/WECOM-1/crm/suggestion', api + '/customers/WECOM-1/deals']) {
    const ok = await send(path, {
      method: 'POST',
      headers: { origin: origin.origin, 'content-type': 'application/json', authorization: lowerBearer },
      body: JSON.stringify({ pad: 'a'.repeat(12000) }),
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(seen.at(-1).authorization, lowerBearer);
    const big = await send(path, {
      method: 'POST',
      headers: { origin: origin.origin, 'content-type': 'application/json', authorization: lowerBearer },
      body: JSON.stringify({ pad: 'a'.repeat(17000) }),
    });
    assert.equal(big.statusCode, 413);
    assert.equal(JSON.parse(Buffer.concat(await Array.fromAsync(big)).toString()).code, 'BODY_TOO_LARGE');
  }
  const handoffOk = await send(api + '/customers/WECOM-1/handoffs', {
    method: 'POST',
    headers: { origin: origin.origin, 'content-type': 'application/json', authorization: lowerBearer },
    body: JSON.stringify({ pad: 'a'.repeat(24000) }),
  });
  assert.equal(handoffOk.statusCode, 200);
  const handoffBig = await send(api + '/customers/WECOM-1/handoffs', {
    method: 'POST',
    headers: { origin: origin.origin, 'content-type': 'application/json', authorization: lowerBearer },
    body: JSON.stringify({ pad: 'a'.repeat(34000) }),
  });
  assert.equal(handoffBig.statusCode, 413);
  const asset = await send('/sales/m/assets/app-abc123.js', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(asset.statusCode, 200);
  assert.equal(asset.headers.etag, '"v1"');
  assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(asset.headers['content-encoding'], 'gzip');
});

test('intake unit launches the standalone server with its actual environment and takeover option', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const unit = read('deploy/linux/systemd/dsh-sales-intake.service').split(/\r?\n/);
  for (const directive of ['User=dsh-sales', 'Group=dsh-sales', 'WorkingDirectory=/opt/dsh-sales-workbench',
    'EnvironmentFile=/etc/dsh-sales/intake.env', 'Environment=DSH_SALES_LAB_DATA=/var/lib/dsh-sales/data',
    'StateDirectory=dsh-sales', 'StateDirectoryMode=0700', 'ReadWritePaths=/var/lib/dsh-sales/data',
    'ExecStart=/bin/bash /opt/dsh-sales-workbench/deploy/linux/launch-intake.sh', 'UMask=0077',
    'Restart=on-failure', 'RestartSec=4', 'NoNewPrivileges=true', 'PrivateTmp=true', 'ProtectHome=true',
    'ProtectSystem=strict']) assert.ok(unit.includes(directive), directive);
  const launch = read('deploy/linux/launch-intake.sh');
  const server = read('sales-inbox/modules/intake-master/server.mjs');
  const example = read('deploy/linux/config/intake.env.example');
  for (const key of ['INTAKE_DATA_DIR', 'INTAKE_DB_FILE', 'INTAKE_HOST', 'DSH_SALES_INTAKE_PORT',
    'INTAKE_INTERNAL_TOKEN', 'DSH_SALES_INTAKE_OWNED_CORPS', 'DSH_SALES_HOST_FORWARD_URL', 'DSH_SALES_INTAKE_INTERNAL_SECRET']) {
    assert.ok(example.includes(key + '='), key);
    assert.ok(server.includes('env.' + key), key);
  }
  for (const text of ['set -euo pipefail', 'umask 077', 'node=${DSH_NODE:-/usr/bin/node}', 'Linux', '== 24',
    'INTAKE_INTERNAL_TOKEN:?', 'export INTAKE_DATA_DIR="$data"', 'DSH_SALES_HOST_FORWARD_URL:?',
    'DSH_SALES_INTAKE_INTERNAL_SECRET:?', '1|true)', 'args+=(--takeover)', 'exec "$node" "$root/sales-inbox/modules/intake-master/server.mjs" "${args[@]}"'])
    assert.ok(launch.includes(text), text);
  assert.ok(server.includes("process.argv.includes('--takeover')"));
});
