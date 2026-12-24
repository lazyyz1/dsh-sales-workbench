// Opt-in browser comparison. Requires an installed runtime and Playwright.
// Run from the repository root with node tests/phase3b-browser.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { summaryDepartment } from '../boss-board/summary.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { output, startAt, harness, localTLS, launchBrowser } from './fixtures/office-browser.mjs';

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
    browser = await launchBrowser(proxy);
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
