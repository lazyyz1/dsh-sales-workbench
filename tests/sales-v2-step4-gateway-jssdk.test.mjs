import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { routeFor, routeSpecs } from '../sales-inbox/core/routes.mjs';
import { createWeComMobileOAuth } from '../sales-inbox/modules/auth/wecom-oauth.mjs';
import { API_CONTRACTS, DEFAULT_LIMITS } from '../sales-inbox/modules/shared/contracts.mjs';
import { createWeComJsSdkSigner } from '../sales-inbox/modules/sidebar-ai/jssdk-sign.mjs';
import { bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';

const origin = new URL('https://sales.example.test');
const api = '/sales/m-api';
const screenshot = api + '/customers/WECOM-123/screenshots';
const coach = api + '/sidebar/coach';
const octets = DEFAULT_LIMITS.screenshotRequestMaxBytes;
const bearer = 'Bearer dsh_m_' + 'a'.repeat(32);

async function gateway(t, fetchImpl, upstream = origin.origin) {
  const server = createSalesGateway({ readConfig: () => ({ origin }), upstream, fetchImpl });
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
  for (const [path, prefix] of [['/sales/m', '/sales/m'], ['/sales/m/sidebar', '/sales/m'],
    [api + '/wecom/jssdk-sign', api], [screenshot, api]]) {
    const spec = routeFor(path);
    assert.equal(spec?.mountPath ?? spec?.path, prefix);
    assert.ok(routeSpecs.some(registered => registered.path === spec.path), 'Core must have a dispatch target');
    assert.equal(spec.transport, 'web');
    assert.equal(spec.access, 'team');
    if (prefix === api) assert.equal(spec.bodyLimit, 65536);
  }
  for (const spec of routeSpecs) {
    assert.equal(routeFor(spec.path), spec, spec.path);
    if (spec.kind === 'prefix') assert.equal(routeFor(spec.path + '/example'), spec);
  }
  for (const path of ['/sales/mobile', '/sales/m-api-other', '/sales/teamwork']) assert.equal(routeFor(path), undefined);
});

test('gateway enforces the mobile method/path contracts, SPA CSP and bearer scope', async t => {
  const calls = [];
  const send = await gateway(t, async (url, init) => {
    calls.push({ url, ...init });
    if (init.body && !(init.body instanceof Buffer)) for await (const chunk of init.body) void chunk;
    return new Response('ok');
  });
  async function check(path, method, status, auth = bearer) {
    const before = calls.length;
    const res = await send(path, { method, headers: { authorization: auth,
      ...(path === screenshot && { 'content-type': 'multipart/form-data; boundary=a' }) }, body: method === 'POST' ? '{}' : undefined });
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
      await check(path.replace(':id', 'WECOM-123'), method, 200);
      assert.equal(calls.at(-1).headers.get('authorization'), bearer);
    }
  }
  for (const path of [api + '/unknown', api + '/customers/a%2fb', api + '/customers/' + 'a'.repeat(129)]) await check(path, 'GET', 404);
  await check(coach, 'GET', 404);
  await check(api + '/customers', 'POST', 404);
  for (const path of [api + '/customers', bossSalesPath]) {
    for (const invalid of ['Bearer dsh_m_short', 'bearer dsh_m_' + 'a'.repeat(32), bearer + '=']) {
      await check(path, 'GET', 200, invalid);
      assert.equal(calls.at(-1).headers.get('authorization'), null);
    }
  }
  for (const path of ['/sales/team', '/sales/team-api/customers', '/sales/team-api/collector-device']) {
    await check(path, 'GET', 200);
    assert.equal(calls.at(-1).headers.get('authorization'), null);
  }
  await check('/sales/team-api/collector-device', 'GET', 200, 'Bearer device-test');
  assert.equal(calls.at(-1).headers.get('authorization'), 'Bearer device-test');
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
    res.resume();
    return res.statusCode;
  };
  const headers = { 'content-type': 'multipart/form-data; boundary=sample' };
  assert.equal(await post({ body: '{}' }), 415);
  assert.equal(await post({ headers: { ...headers, 'content-length': octets + 1 } }), 413);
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
  assert.equal(await post({ headers, write: upload() }), 201);
  assert.equal(size, octets);
  for (early of [false, true]) {
    assert.equal(await post({ headers, write: upload('x') }), 413);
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
  res.resume();
  assert.equal(res.statusCode, 413);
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
  for (const path of [coach, api + '/customers']) {
    const res = await send(path, path === coach ? { method: 'POST', body: payload } : {});
    t.after(() => res.destroy());
    if (path === coach) assert.equal(body, payload);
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
  const res = await send(coach, { method: 'POST', body: 'x'.repeat(DEFAULT_LIMITS.coachJsonMaxBytes + 1) });
  res.resume();
  assert.equal(res.statusCode, 413);
});

const corpId = 'wwExample';
const agentId = '1000003';
const getCorpConfig = id => [corpId, 'wwOther'].includes(id) && { corpId: id, agentId, agentSecret: 'secret-' + id };

test('WeCom OAuth issues 60s grants only for the corresponding binding state', async () => {
  const calls = [], issued = [];
  let binding;
  const oauth = createWeComMobileOAuth({ getCorpConfig, now: () => 10000,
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
    { redirectUri: 'http://company.test/path' }, { state: '' }]) assert.throws(() => oauth.buildAuthorizeUrl({ ...params, ...override }));
  assert.throws(() => createWeComMobileOAuth({ getCorpConfig: () => ({ agentId: 'abc', secret: 's' }) }).buildAuthorizeUrl(params));

  const input = { corpId, code: 'wxcode', next: '/sales/m/sidebar?customer=1#details' };
  const claims = { corpId, wecomUserId: 'member', next: input.next, ttlMs: 60000 };
  for (const next of ['https://evil.test', '//evil.test', '/sales/m/../team', '/sales/mobile', '/sales/m-api',
    '/sales/m/..%2f..%2fadmin', '/\\evil.test/sales/m']) await assert.rejects(oauth.handleCallback({ ...input, next }));
  assert.equal(calls.length, 0);
  binding = { employee_id: 'salesperson', id: 1, status: 'active', binding_status: 'verified' };
  assert.deepEqual(await oauth.handleCallback(input), { matched: true, code: 'exchange', personId: 'salesperson',
    bindingId: 1, redirectTo: '/sales/m/sidebar?customer=1&code=exchange#details' });
  assert.deepEqual(issued.pop(), { ...claims, personId: 'salesperson', bindingId: 1 });
  for (binding of [null, { status: 'active', binding_status: 'pending-verify' }, { status: 'active', binding_status: 'mismatch' },
    { status: 'unbound', binding_status: 'verified' }]) {
    assert.deepEqual(await oauth.handleCallback(input), { matched: false, bindTicket: 'ticket+1', redirectTo: '/sales/m/bind-feishu?ticket=ticket%2B1' });
    assert.deepEqual(issued.pop(), claims);
  }
  assert.equal(calls.filter(p => p.endsWith('/gettoken')).length, 1);
  assert.equal(calls.filter(p => p.endsWith('/getuserinfo')).length, 5);
});

test('WeCom signs the exact URL with separate, coalesced and refreshable per-app tickets', async () => {
  let clock = 1700000000000;
  const calls = [], session = { kind: 'sales_wecom', corpId, personId: 'P-1' };
  const url = origin.origin + '/sales/m/sidebar?a=%2f&b=2';
  const signer = createWeComJsSdkSigner({ getCorpConfig, allowedOrigins: [origin.origin], now: () => clock,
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
  for (const target of ['http://sales.example.test/sales/m', 'https://evil.test/sales/m', url + '#', url + '#hash',
    origin.origin + '/sales/m-api', origin.origin + '/sales/team', 'https://u@sales.example.test/sales/m']) {
    await assert.rejects(sign({ url: target }));
  }
  assert.deepEqual(calls, []);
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

test('Caddy preserves streaming, separates screenshot limits and sends WeCom callbacks to M1', () => {
  const caddy = readFileSync(new URL('../deploy/linux/caddy/Caddyfile', import.meta.url), 'utf8');
  assert.match(caddy, /@compressible not path \/sales\/m-api\/sidebar\/coach\s+encode @compressible zstd gzip/);
  assert.doesNotMatch(caddy, /flush_interval\s+-1/);
  assert.match(caddy, /handle \/sales\/m-api\/customers\/\*\/screenshots \{\s+request_body \{\s+max_size 31457280\s+\}\s+import sales_gateway/);
  assert.ok(caddy.indexOf('/screenshots {') < caddy.indexOf('@sales path'));
  assert.match(caddy, /@wecom_callback path \/sales\/callback\/wecom \/sales\/callback\/wecom\/\*\s+handle @wecom_callback \{\s+request_body \{\s+max_size 65536\s+\}\s+import sales_proxy \{\$DSH_SALES_INTAKE_UPSTREAM:127\.0\.0\.1:3443\}/);
  assert.ok(caddy.indexOf('handle @wecom_callback') < caddy.indexOf('handle /sales/callback/*'));
});
