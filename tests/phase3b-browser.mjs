// Opt-in browser comparison. Requires an installed runtime and Playwright.
// Run from the repository root with node tests/phase3b-browser.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import tls from 'node:tls';
import { summaryDepartment } from '../boss-board/summary.mjs';
import { createHarnessPool, prepareUserProfile } from '../deploy/linux/office-gateway.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = process.cwd();
const executablePath = process.env.CHROME_PATH || chromium.executablePath();
assert.ok(existsSync(executablePath), 'Set CHROME_PATH to an installed Chromium browser');
assert.ok(existsSync(join(root, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js')), 'Install the pinned runtime first');
const output = mkdtempSync(join(process.env.SALES_AUDIT_OUTPUT || tmpdir(), 'browser-'));
console.log('Browser evidence:', output);
const fixtureTLS = JSON.parse(readFileSync('tests/fixtures/standalone-loopback-tls.json', 'utf8'));
const startAt = Date.parse('2026-12-24T06:00:00Z');

// Use the desktop development bundle list. Keep the live employee profile,
// credentials and optional Linux audio / HR connections out of this fixture.
function harness({ coreUrl, coreProxyToken, origin, folder }, countStart) {
  const repoRoot = join(folder, 'profile-root');
  const home = join(folder, 'home');
  mkdirSync(repoRoot);
  mkdirSync(home);
  const link = (from, to) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
  link(join(root, 'runtime'), join(repoRoot, 'runtime'));
  const required = /^(path|systemroot|windir|pathext|comspec|os|processor_architecture|programfiles|programfiles\(x86\)|programdata|systemdrive)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => required.test(key)));
  const children = new Set();
  const pool = createHarnessPool({
    coreUrl, repoRoot, usersRoot: join(home, 'users'), workspacesRoot: join(home, 'workspaces'),
    publicHost: new URL(origin).host, startupTimeoutMs: 45000,
    env: {
      ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
      DSH_OFFICE_PUBLIC_ORIGIN: origin, DSH_SALES_CORE_PROXY_TOKEN: coreProxyToken,
      DSH_OFFICE_SIDEBAR_SUBMENU: '1', DEEPSEEK_API_KEY: 'synthetic',
      NODE_USE_ENV_PROXY: '1', NO_PROXY: 'localhost,127.0.0.1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    },
    async prepareProfileImpl(options) {
      const prepared = await prepareUserProfile(options);
      const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];
      for (const name of ['sales-inbox', 'boss-board']) {
        link(join(root, name), join(prepared.profile, 'node_modules', 'dsh-' + name));
        bundles.push('dsh-' + name);
      }
      writeFileSync(join(prepared.profile, 'package.json'), JSON.stringify({
        name: 'sales-browser-fixture', private: true, dsh: { profile: { bundles } },
      }));
      return prepared;
    },
    spawnImpl(command, args, options) {
      countStart();
      const child = spawn(command, args, { ...options, windowsHide: true });
      children.add(child);
      child.once('close', () => children.delete(child));
      return child;
    },
    logger: { log() {}, warn() {}, error() {} },
  });
  return {
    ensure: pool.ensure, stats: pool.stats,
    async shutdown() {
      const closed = Array.from(children, child => new Promise(done => child.once('close', done)));
      pool.shutdown();
      for (const child of children) if (!child.killed) child.kill();
      await Promise.all(closed);
    },
  };
}

// Keep browser-generated requests, cookies, and WebSockets intact. In particular,
// browser lookups for the site icon do not always pass through page routing mocks.
async function localTLS(gateway) {
  const sockets = new Set();
  const server = tls.createServer({ pfx: Buffer.from(fixtureTLS.pfx, 'base64'), passphrase: fixtureTLS.passphrase }, client => {
    const upstream = net.connect(Number(new URL(gateway).port), '127.0.0.1');
    const disconnect = () => { client.destroy(); upstream.destroy(); };
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', disconnect);
      socket.on('close', () => { sockets.delete(socket); disconnect(); });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  return {
    port: server.address().port,
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

async function sales(page, f, mode) {
  const url = f.origin + '/?sales-entry=workbench&customer=' + f.ids.mine;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 65000 });
  const frame = page.frameLocator('iframe[src*="/sales/team"]').first();
  const button = text => frame.getByText(text, { exact: true }).first();
  await button('林校长').waitFor();
  await button('记录跟进').waitFor();
  assert.equal(await button('秦校长').count(), 0);
  await page.screenshot({ path: join(output, mode + '-customer.png') });
  const note = '校长想试听课程，周三下午再确认体验时间。';
  const input = frame.locator('textarea:visible').first();
  await input.fill(note);
  const [saved] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/quick-note') && r.request().method() === 'POST'),
    button('记录跟进').click(),
  ]);
  assert.equal(saved.ok(), true);
  const expected = note.normalize('NFKC');
  assert.equal(f.storage.getCustomer(f.ids.mine).body.events.filter(e => e.text?.includes(expected)).length, 1);
  // Profile data can be prefetched. Verify the actual tab content rather
  // than requiring a second request after a cache hit.
  await frame.getByText(expected, { exact: false }).first().waitFor({ state: 'attached' });
  await button('画像与计划').click();
  await frame.locator('[aria-label="画像与跟进计划"]').waitFor();
  await button('成交记录').click();
  await frame.getByText('暂无确认成交记录', { exact: false }).filter({ visible: true }).first().waitFor();
  await button('全部客户').click();
  await button('秦校长').click();
  await frame.getByText('只读', { exact: false }).filter({ visible: true }).first().waitFor();
  assert.ok(!await button('记录跟进').count() || await button('记录跟进').isDisabled());
  assert.equal(await button('跨租户不可见').count(), 0);
  await button('我的客户').click();
  await button('许校长').click();
  await frame.getByText('暂停主动联系', { exact: false }).first().waitFor();
  assert.equal(await button('问 AI 军师').count(), 0);
  await button('林校长').click();
  await button('问 AI 军师').click();
  await input.fill('帮我梳理下一步需求');
  const [answer] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/coach/chat')), input.press('Enter')]);
  assert.equal(answer.ok(), true);
  await frame.getByText('建议先确认校区的招生目标。', { exact: false }).first().waitFor();
  await page.screenshot({ path: join(output, mode + '-coach.png') });
}

async function board(page, f, mode) {
  const url = f.origin + '/boss-board';
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 65000 });
  const standalone = mode === 'new';
  await page.locator(standalone ? '#board .panel' : '#bb-app').first().waitFor();
  const samples = [];
  for (const range of ['today', 'week', 'month']) {
    const path = '/api/boss-board/v1' + (standalone ? '/summary' : '') + '?range=' + range;
    const data = await page.evaluate(async path => {
      const response = await fetch(path);
      if (!response.ok) throw new Error('Board status ' + response.status);
      return response.json();
    }, path);
    const row = data.departments.find(item => item.department === 'sales');
    assert.equal(row?.status, 'ok');
    if (standalone) {
      assert.equal(data.boardSummaryOnly, true);
      assert.doesNotMatch(JSON.stringify(data), /customerId|personId|drilldown/);
    }
    const projection = summaryDepartment(row);
    assert.ok(projection.metrics.length);
    samples.push(projection);
  }
  await page.screenshot({ path: join(output, mode + '-board.png') });
  if (standalone) {
    const tab = await page.context().newPage();
    await tab.goto(url);
    await tab.waitForSelector('#board .panel');
    await tab.locator('#logout').click();
    await tab.waitForURL('**/office-login');
    await page.getByText('请重新登录', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#board .panel').count(), 0);
  }
  return samples;
}

async function verify(run, standalone) {
  let starts = 0, browser, proxy;
  const f = await createSalesFixture(null, {
    standaloneSales: standalone, standaloneBossBoard: standalone, startAt,
    createPool: args => harness(args, () => { starts++; }),
  });
  try {
    proxy = await localTLS(f.root);
    browser = await chromium.launch({
      executablePath, headless: true,
      args: ['--disable-background-networking', '--disable-extensions', '--no-proxy-server', '--disable-sync',
        '--host-resolver-rules=MAP office.invalid 127.0.0.1:' + proxy.port + ', MAP * ~NOTFOUND'],
    });
    const context = await browser.newContext({
      ignoreHTTPSErrors: true, viewport: { width: 1512, height: 964 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    });
    const cookie = run === board ? f.cookies.boss : await f.login();
    await context.addCookies([{ name: 'sales_workbench', value: cookie.split('=')[1], url: f.origin, secure: true, httpOnly: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(18000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const result = await run(page, f, standalone ? 'new' : 'old');
    assert.equal(starts, standalone ? 0 : 1);
    assert.equal(f.stats.external, 0);
    assert.deepEqual(errors, []);
    console.log(run.name, standalone ? 'independent' : 'original', 'personal instances:', starts);
    return result;
  } finally {
    try { await browser?.close(); } finally {
      try { await proxy?.close(); } finally { await f.close(); }
    }
  }
}

for (const flow of [sales, board]) {
  const original = await verify(flow, false);
  const independent = await verify(flow, true);
  assert.deepEqual(independent, original);
  if (flow === board) console.log('Matched sales metrics per period:', independent.map(row => row.metrics.length));
}
