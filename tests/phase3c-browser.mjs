// Opt-in: one browser, isolated employee contexts, one gateway and a live
// file-backed rollout. No production credentials, data, or external services.
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { output, harness, startAt, localTLS, launchBrowser } from './fixtures/office-browser.mjs';
import { readStandaloneRollout } from '../deploy/linux/standalone-rollout-file.mjs';

const checks = [], errors = [];
const pilot = join(output, 'pilot.json');
const read = readStandaloneRollout({ DSH_OFFICE_STANDALONE_ROLLOUT_FILE: pilot });
let starts = 0, browser, proxy;
const f = await createSalesFixture(null, {
  standaloneSales:true, standaloneBossBoard:true, standaloneRollout:read, startAt,
  createPool: args => harness(args, () => { starts++; }),
});
const sellerUrl = f.origin + '/?sales-entry=workbench&customer=' + f.ids.mine;
const peerUrl = f.origin + '/?sales-entry=workbench&customer=' + f.ids.peer;
const boardUrl = f.origin + '/boss-board?range=week';
const note = '灰度验证已保留的业务记录';
const pending = '入口回退前未提交的内容';
const saved = text => f.storage.getCustomer(f.ids.mine).body.events.filter(row => row.text === text).length;
function publish(sales, boss) {
  const next = { tenantId:'synthetic-sales', sales:sales.map(k => f.people[k]), boss:boss.map(k => f.people[k]) };
  writeFileSync(pilot + '.next', JSON.stringify(next));
  renameSync(pilot + '.next', pilot);
}
function record(label) {
  checks.push({ label, starts, elapsedMs:Math.round(performance.now() - begin) });
  console.log(label, starts);
}
async function officePage(role) {
  const context = await browser.newContext({ ignoreHTTPSErrors:true, viewport:{ width:1440, height:900 },
    locale:'zh-CN', timezoneId:'Asia/Shanghai' });
  const cookie = role === 'seller' ? await f.login() : f.cookies[role];
  await context.addCookies([{ name:'sales_workbench', value:cookie.split('=')[1], url:f.origin, secure:true, httpOnly:true }]);
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(30000);
  return page;
}
const frame = page => page.frameLocator('iframe[src*="/sales/team"]').first();
async function showSales(page, url, employee, standalone) {
  const result = await page.goto(url, { waitUntil:'domcontentloaded', timeout:65000 });
  assert.equal(result.status(), 200);
  const inner = frame(page);
  await inner.getByText(employee, { exact:true }).first().waitFor();
  await inner.getByText('记录跟进', { exact:true }).first().waitFor();
  assert.equal(await page.locator('iframe[src*="standalone=1"]').count(), Number(standalone));
  assert.equal(await inner.getByText('跨租户不可见', { exact:true }).count(), 0);
  assert.equal(await inner.getByText(employee === '林校长' ? '秦校长' : '林校长', { exact:true }).count(), 0);
}
async function write(page, text, status) {
  const inner = frame(page);
  await inner.locator('textarea:visible').first().fill(text);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/quick-note') && r.request().method() === 'POST'),
    inner.getByText('记录跟进', {exact:true}).first().click(),
  ]);
  assert.equal(response.status(), status);
}
const begin = performance.now();
try {
  proxy = await localTLS(f.root);
  browser = await launchBrowser(proxy);
  publish(['seller'], ['boss']);
  const [a,b,c] = await Promise.all(['seller','peer','boss'].map(officePage));
  await Promise.all([showSales(a, sellerUrl, '林校长', true), c.goto(boardUrl)]);
  await c.waitForSelector('#board .panel');
  assert.equal(starts,0);
  record('试点销售和只读老板均不启动个人实例');
  await showSales(b, peerUrl, '秦校长', false);
  assert.equal(starts,1);
  record('对照员工走原 Harness，两个员工身份和客户分开');
  await write(a, note, 200);
  assert.equal(saved(note),1);
  await Promise.all([a.screenshot({path:join(output,'pilot-sales.png')}), b.screenshot({path:join(output,'control-sales.png')})]);

  // Keep the old tab and cookie while replacing the file. No browser-side
  // role hints or session changes are needed to select the new host.
  // Switch at the request boundary, after editing and before the gateway
  // accepts the POST. Do not race the read refresh triggered by the first note.
  await frame(a).getByText(note, {exact:false}).first().waitFor({state:'attached'});
  await a.route('**/quick-note', async route => {
    publish(['peer'], ['boss']);
    await route.continue();
  }, {times:1});
  await write(a, pending, 403);
  await a.getByText('销售入口已切换', {exact:false}).waitFor();
  assert.equal(saved(pending),0);
  assert.equal(await a.locator('iframe').count(),0);
  record('换名单后旧页提交被拒，没有自动改道或重放');
  await Promise.all([showSales(b, peerUrl, '秦校长', true), showSales(a, sellerUrl, '林校长', false)]);
  assert.equal(saved(note),1);
  assert.equal(starts,2);
  await c.locator('#refresh').click();
  await c.waitForSelector('#board .panel');
  record('两人互换入口，原记录仍唯一，老板保持独立');
  publish([], []);
  await c.locator('#refresh').click();
  await c.locator('#board a[href="/boss-board?range=week"]').waitFor();
  assert.equal(await c.locator('#board .panel').count(), 0);
  await c.locator('#board a').click();
  await c.waitForSelector('#bb-app', {timeout:65000});
  await showSales(b, peerUrl, '秦校长', false);
  assert.equal(starts,3);
  record('清空两个名单后回到原版，已有个人实例按身份复用');
  publish(['seller','peer'], ['boss']);
  await Promise.all([showSales(a, sellerUrl, '林校长', true), showSales(b, peerUrl, '秦校长', true), c.goto(boardUrl)]);
  await c.waitForSelector('#board .panel');
  assert.equal(starts,3);
  assert.equal(saved(note),1);
  assert.equal(saved(pending),0);
  record('再次启用独立入口，不再新建实例或重写数据');

  f.offline(true);
  const status = await Promise.all([a,b,c].map(page => page.evaluate(async () => (await fetch(location.href)).status)));
  assert.deepEqual(status, [503,503,503]);
  f.offline(false);
  await Promise.all([showSales(a, sellerUrl, '林校长', true), showSales(b, peerUrl, '秦校长', true)]);
  assert.equal(starts,3);
  record('身份服务故障时均拒绝，恢复后原会话可重新核验');
  await a.locator('#logout').click();
  await a.waitForURL('**/office-login');
  await showSales(b, peerUrl, '秦校长', true);
  assert.equal(await a.evaluate(async () => (await fetch('/office-api/me')).status),401);
  assert.equal(starts,3);
  assert.equal(f.stats.external,0);
  assert.deepEqual(errors, []);
  record('试点员工退出不影响其他员工，未发生外部业务调用');
  writeFileSync(join(output,'rollout-results.json'), JSON.stringify({ checks, errors, stats:f.stats },null,2));
} finally {
  try { await browser?.close(); } finally {
    try { await proxy?.close(); } finally { await f.close(); }
  }
}
