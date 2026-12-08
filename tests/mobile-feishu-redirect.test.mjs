import assert from 'node:assert/strict';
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
  return readServiceConfig(file, {});
}

function fixture(t, values, { withScanApp = true } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-feishu-redirect-'));
  let core;
  t.after(async () => {
    try { await core?.stop(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const config = loadConfig(folder, { gateway, company: { tenantKey: 'tenant' }, workerHome: folder,
    platform: 'linux', syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) }, ...values });
  core = createWorkbenchCore({ dataDir: folder, config, async fetch(url) {
    assert.equal(String(url), 'https://accounts.feishu.cn/oauth/v1/device_authorization');
    return Response.json({ device_code: 'test-device-code', verification_uri_complete: 'https://accounts.feishu.cn/scan' });
  } });
  if (withScanApp) {
    const settings = createWorkbenchConfig(folder, { env: config.env });
    settings.setMany({ loginFeishu: scanApp });
    settings.clear();
  }
  return (path, init) => {
    const url = new URL(path, origin);
    return core.routes.get(routeFor(url.pathname).path)(new Request(url, init));
  };
}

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
