import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';

const origin = 'https://sales.example';
const gateway = { origin, port: 3443 };
const callbackPath = '/sales/m-api/auth/feishu/callback';
const redirect = origin + callbackPath;
const mobileStart = '/sales/m-api/auth/feishu/start?purpose=boss';
const scanApp = { id: 'cli_scanfixture', secret: 'scan-test-secret' };
const oauth = { appId: 'cli_oauthfixture', appSecret: 'oauth-test-secret',
  redirectUrl: origin + '/sales/feishu-return', mobileRedirect: 'https://legacy.example' + callbackPath };

function loadConfig(folder, values) {
  const file = join(folder, 'core.json');
  writeFileSync(file, JSON.stringify(values));
  return readServiceConfig(file, { DSH_OFFICE_PUBLIC_ORIGIN: 'https://office.example' });
}

function fixture(t, values, { withScanApp = true, provider, now } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-feishu-redirect-'));
  let core;
  t.after(async () => {
    try { await core?.stop(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const config = loadConfig(folder, { gateway, company: { tenantKey: 'tenant' }, workerHome: folder,
    platform: 'linux', syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) }, ...values });
  core = createWorkbenchCore({ dataDir: folder, config, ...(now && { clock: { now, setInterval, clearInterval } }), async fetch(url, init) {
    if (provider) return provider(url, init);
    assert.equal(String(url), 'https://accounts.feishu.cn/oauth/v1/device_authorization');
    return Response.json({ device_code: 'test-device-code', verification_uri_complete: 'https://accounts.feishu.cn/scan' });
  } });
  if (withScanApp) {
    const settings = createWorkbenchConfig(folder, { env: config.env });
    settings.setMany({ loginFeishu: scanApp });
    settings.clear();
  }
  const http = (path, init) => {
    const url = new URL(path, origin);
    return core.routes.get(routeFor(url.pathname).path)(new Request(url, init));
  };
  http.office = (path, body, cookie = '', host = 'https://office.example') => core.office.handle(new Request(host + '/office-api/' + path, {
    method: body ? 'POST' : 'GET', headers: { origin: host, cookie, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  }));
  return http;
}

test('手机办公登录经已登记的飞书回调回到办公域，必须同时持有原浏览器 Cookie 和一次性回执', async t => {
  const office = 'https://office.example';
  let exchanges = 0, at = Date.now(), tenant = 'tenant';
  const challenges = new Set();
  const http = fixture(t, { mobileFeishu: { redirect }, office: { feishuRoles: { tenant: { seller: { sales: 'sales' } } } } }, {
    now: () => at,
    provider(url, init) {
      const path = new URL(url).pathname;
      if (path.endsWith('/oauth/token')) {
        exchanges++;
        const body = JSON.parse(init.body);
        assert.equal(body.redirect_uri, redirect);
        assert.ok(challenges.delete(createHash('sha256').update(body.code_verifier).digest('base64url')));
        return Response.json({ code: 0, access_token: 'mock' });
      }
      if (path.endsWith('/user_info')) return Response.json({ code: 0,
        data: { tenant_key: tenant, open_id: 'ou_sample', user_id: 'seller', name: '测试员工' } });
      return Response.json({ code: 1 }, { status: 400 });
    },
  });
  async function start(plugin = 'sales') {
    const res = await http.office('login/start', { plugin, mobile: true });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.mode, 'redirect');
    assert.equal(data.flow, undefined);
    const url = new URL(data.url);
    assert.equal(url.searchParams.get('redirect_uri'), redirect);
    assert.equal(url.searchParams.get('client_id'), scanApp.id);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    challenges.add(url.searchParams.get('code_challenge'));
    const setCookie = res.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly; SameSite=Strict;.*Secure/);
    return { proof: setCookie.split(';')[0], state: url.searchParams.get('state') };
  }
  async function finish({ state }, query = 'code=sample-code') {
    const cb = callbackPath + '?state=' + state + '&' + query;
    const result = await http(cb);
    assert.equal(result.status, 303);
    assert.equal(result.headers.has('set-cookie'), false);
    const back = new URL(result.headers.get('location'));
    assert.equal(back.origin + back.pathname + back.search, office + '/office-login?step=feishu');
    assert.match(back.hash, /^#[\w-]{32}$/);
    assert.notEqual(back.hash.slice(1), state);
    assert.equal((await http(cb)).status, 400);
    return back.hash.slice(1);
  }
  const poll = (flow, proof) => http.office('login/poll', { flow }, proof);
  const first = await start();
  assert.equal((await (await poll(first.state, first.proof)).json()).state, 'expired');
  assert.equal((await http(callbackPath + '?state=' + first.state + '&state=x&code=sample')).status, 400);
  const ticket = await finish(first);
  const other = await start();
  const crossOrigin = await http.office('login/poll', { flow: ticket }, first.proof, 'https://other.example');
  assert.equal((await crossOrigin.json()).state, 'expired');
  for (const proof of ['', other.proof, first.proof + '; ' + other.proof]) {
    assert.equal((await (await poll(ticket, proof)).json()).state, 'expired');
  }
  assert.equal(exchanges, 0);
  const success = await poll(ticket, first.proof);
  const data = await success.json();
  assert.equal(data.state, 'ok', data.error);
  assert.equal(data.plugin, 'sales');
  assert.equal(data.next.entry, '/?sales-entry=workbench');
  const session = success.headers.getSetCookie().find(s => s.startsWith('sales_workbench=')).split(';')[0];
  assert.equal((await http.office('me', undefined, session)).status, 200);
  assert.equal((await (await poll(ticket, first.proof)).json()).state, 'expired');
  assert.equal(exchanges, 1);
  const cancelled = await poll(await finish(other, 'error=access_denied'), other.proof);
  assert.equal((await cancelled.json()).state, 'denied');
  assert.equal(exchanges, 1);
  const forbidden = await start('boss');
  const denied = await poll(await finish(forbidden), forbidden.proof);
  assert.equal((await denied.json()).state, 'denied');
  assert.doesNotMatch(denied.headers.get('set-cookie'), /sales_workbench=/);
  tenant = 'other';
  const foreign = await start();
  assert.equal((await (await poll(await finish(foreign), foreign.proof)).json()).state, 'denied');
  const expired = await start();
  at += 301000;
  assert.equal((await http(callbackPath + '?state=' + expired.state + '&code=sample')).status, 400);
});

test('没有手机回调或请求来自未配置的办公域时，保留原有设备码登录', async t => {
  for (const [config, host] of [[{}, 'https://office.example'], [{ mobileFeishu: { redirect } }, 'https://other.example']]) {
    const http = fixture(t, config);
    const res = await http.office('login/start', { plugin: 'sales', mobile: true }, '', host);
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.mode, undefined);
    assert.equal(data.url, 'https://accounts.feishu.cn/scan');
    assert.ok(data.qr && data.flow);
  }
});

async function checkMobileStart(http, expectedRedirect, appId) {
  const response = await http(mobileStart);
  assert.equal(response.status, 302);
  const url = new URL(response.headers.get('location'));
  assert.equal(url.origin + url.pathname, 'https://accounts.feishu.cn/open-apis/authen/v1/authorize');
  assert.equal(url.searchParams.get('redirect_uri'), expectedRedirect);
  assert.equal(url.searchParams.get('client_id'), appId);
}

test('仅配 mobileFeishu 时手机使用独立回调，PC 继续扫码', async t => {
  const http = fixture(t, { mobileFeishu: { redirect } });
  await checkMobileStart(http, redirect, scanApp.id);
  const pc = await http('/sales/team-api/feishu-start', { method: 'POST',
    headers: { 'content-type': 'application/json', origin }, body: '{}' });
  assert.equal(pc.status, 200);
  assert.equal((await pc.json()).phase, 'scan');
  assert.equal((await http('/sales/feishu-return')).status, 404);
});

test('有扫码凭据但两种回调都未配置时，手机 start 返回 503', async t => {
  const http = fixture(t, {});
  assert.equal((await http(mobileStart)).status, 503);
});

test('两种回调都配置时优先使用 mobileFeishu.redirect 和扫码应用', async t => {
  const http = fixture(t, { feishuOAuth: oauth, mobileFeishu: { redirect } });
  await checkMobileStart(http, redirect, scanApp.id);
});

test('仅配 feishuOAuth 且无扫码应用时沿用原手机回调和凭据', async t => {
  const http = fixture(t, { feishuOAuth: oauth }, { withScanApp: false });
  await checkMobileStart(http, oauth.mobileRedirect, oauth.appId);
});

test('服务启动校验 mobileFeishu 的字段、回调地址和网关源', t => {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-feishu-config-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  assert.equal(loadConfig(folder, { mobileFeishu: { redirect } }).mobileFeishu.redirect, redirect);
  for (const mobileFeishu of [null, false, [], redirect, { redirect, extra: true }]) {
    assert.throws(() => loadConfig(folder, { mobileFeishu }), /只含 redirect 字段的对象/);
  }
  for (const value of [undefined, 1, redirect.replace('https:', 'http:'), redirect + '/', redirect + '?q=1',
    redirect + '?', redirect + '#part', redirect + '#', 'https://user:pass@sales.example' + callbackPath]) {
    assert.throws(() => loadConfig(folder, { mobileFeishu: { redirect: value } }), /mobileFeishu\.redirect 须为 HTTPS/);
  }
  assert.throws(() => loadConfig(folder, { gateway, mobileFeishu: { redirect: 'https://sales.example:8443' + callbackPath } }),
    /手机飞书回调与团队入口必须使用同一源/);
});
