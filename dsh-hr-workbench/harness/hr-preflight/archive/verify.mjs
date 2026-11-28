import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { clickAfterOnboarding } from './acceptance-browser.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.HR_ARCHIVE_PLAYWRIGHT || 'playwright');
const [fixturePath, screenshotPath] = process.argv.slice(2);
assert(fixturePath, 'Pass a synthetic PDF fixture path');
const fixture = await readFile(fixturePath);
const start = new URL(process.env.HR_ARCHIVE_OPEN_URL || 'http://127.0.0.1:13080/');
const base = start.origin;
const integrated = start.port !== '13082' && process.env.HR_ARCHIVE_STANDALONE !== '1';
const prefix = integrated ? '/hr-archive' : '';
const mode = process.env.HR_ARCHIVE_MODE ?? 'feishu';
const browser = await chromium.launch({ channel: 'msedge', headless: true });

try {
  const context = await browser.newContext({ viewport: { width: 1360, height: 840 }, locale: 'zh-CN' });
  const page = await context.newPage();
  await page.goto(start.href);
  let archive = page;
  if (integrated) {
    await clickAfterOnboarding(page, page.getByRole('button', { name: /^(人事工作台（旧版）|HR workbench \(legacy\))$/ }));
    archive = page.frameLocator('iframe[src^="/hr-archive/"]');
  }
  await archive.getByText(mode === 'demo' ? '本地模拟' : '飞书测试库', { exact: true }).waitFor();
  if (mode === 'demo') {
    await clickAfterOnboarding(page, archive.getByRole('button', { name: /模拟人事 A/ }));
    await archive.getByRole('link', { name: '员工档案', exact: true }).click();
  }
  const [first, second] = (await (await page.request.get(`${base}${prefix}/api/employees`)).json()).employees;
  assert.equal(first.name, second.name);
  assert.equal(first.number, 'TEST-001');
  assert.equal(second.number, 'TEST-002');
  assert.notEqual(first.id, second.id);
  await archive.getByRole('link', { name: /TEST-001/ }).click();
  const firstMaterials = `${base}${prefix}/api/employees/${first.id}/materials`;
  const before = (await (await page.request.get(firstMaterials)).json()).length;

  async function submit(name) {
    await archive.getByRole('button', { name: '上传补充材料' }).click();
    const dialog = archive.getByRole('dialog', { name: '上传补充材料' });
    assert.match(await dialog.innerText(), /TEST-001/);
    await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/pdf', buffer: fixture });
    const responsePromise = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/materials'));
    await dialog.getByRole('button', { name: '确认归档' }).click();
    const response = await responsePromise;
    assert(response.ok(), `Upload: ${response.status()} ${await response.text()}`);
    const payload = await response.json();
    await dialog.waitFor({ state: 'hidden' });
    return payload;
  }

  const firstResult = await submit(integrated ? 'Harness 补充材料验收.pdf' : '测试签收回执.pdf');
  const archived = firstResult.material;
  const row = archive.locator('.document-row').filter({ hasText: archived.title });
  await row.getByRole('button', { name: '查看 PDF' }).click();
  const preview = archive.getByRole('dialog', { name: archived.title });
  await preview.waitFor();
  const openedUrl = await preview.locator('iframe').getAttribute('src');
  assert.equal(openedUrl, `${prefix}${archived.pdf_url}`);
  const readback = await page.request.get(new URL(openedUrl, base).href);
  assert.equal(readback.status(), 200);
  assert.equal(readback.headers()['content-type'], 'application/pdf');
  assert.deepEqual(await readback.body(), fixture);
  await preview.getByRole('button', { name: '关闭' }).click();

  const duplicate = await submit('相同内容改名.pdf');
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.material.id, archived.id);
  const expectedCount = before + Number(!firstResult.duplicate);
  const countLabel = `${expectedCount} 份已归档`;
  await archive.getByText('该文件已归档，保留原记录。').waitFor();
  await archive.getByText(countLabel, { exact: true }).waitFor();
  assert.equal((await (await page.request.get(firstMaterials)).json()).length, expectedCount);

  await archive.getByRole('link', { name: '返回花名册' }).click();
  await archive.getByRole('link', { name: /TEST-002/ }).click();
  await archive.getByText('该员工还没有补充材料。').waitFor();
  const crossEmployee = await page.request.get(`${base}${prefix}/api/employees/${second.id}/materials/${archived.id}/pdf`);
  assert.equal(crossEmployee.status(), 404);

  const employeeUrl = integrated ? `${base}/?panel=hr-employee-archive&employee=${first.id}` : `${base}/employees/${first.id}`;
  await page.goto(employeeUrl);
  await archive.getByText(countLabel, { exact: true }).waitFor();
  if (screenshotPath) await page.screenshot({ path: resolve(screenshotPath) });
  if (integrated && screenshotPath) {
    const narrow = await context.newPage();
    await narrow.setViewportSize({ width: 390, height: 844 });
    await narrow.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await narrow.goto(employeeUrl);
    const narrowArchive = narrow.frameLocator('iframe[src^="/hr-archive/"]');
    await narrowArchive.getByText(countLabel, { exact: true }).waitFor();
    await narrowArchive.getByRole('button', { name: '上传补充材料' }).click();
    await narrowArchive.getByRole('dialog', { name: '上传补充材料' }).getByRole('button', { name: '取消' }).click();
    const frame = await narrow.locator('iframe[src^="/hr-archive/"]').boundingBox();
    assert(frame && frame.x >= 0 && frame.x + frame.width <= 390);
    assert(await narrowArchive.locator('html').evaluate(element => element.scrollWidth === element.clientWidth));
    await narrowArchive.getByRole('button', { name: '查看 PDF' }).first().click({ trial: true });
    await narrow.screenshot({ path: resolve(screenshotPath).replace(/\.png$/, '-mobile.png') });
  }
  console.log(JSON.stringify({
    mode, integrated, uploadedInThisRun: !firstResult.duplicate, employee: first.number,
    employeeUrl, record: archived.id, pdfUrl: new URL(openedUrl, base).href,
    expectedCount,
    readbackBytes: fixture.length, sameContentDeduplicated: true, crossEmployeeStatus: crossEmployee.status(),
    persistedAfterReload: true,
  }, null, 2));
} finally {
  await browser.close();
}
