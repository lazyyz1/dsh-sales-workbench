import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';

const read = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('全站公用外壳与页面统一使用鑫世界 AI 品牌名称、图标与官方配色，无旧鲸鱼或 DeepSeek Harness 残留', () => {
  const iconSvg = read('deploy/linux/brand-icon.svg');
  assert.match(iconSvg, /#D93F36/i);
  assert.match(iconSvg, /#25272D/i);

  const ico = readFileSync(new URL('../deploy/linux/brand-favicon.ico', import.meta.url));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 2);
  // 校验内嵌 PNG 帧偏移和魔数完整（防文本换行转换损坏二进制）
  for (let i = 0; i < count; i++) {
    const size = ico.readUInt32LE(6 + i * 16 + 8);
    const offset = ico.readUInt32LE(6 + i * 16 + 12);
    assert.ok(offset + size <= ico.length, 'ico frame bounds');
    assert.deepEqual(ico.subarray(offset, offset + 8), Buffer.from('89504e470d0a1a0a', 'hex'), 'ico png header');
  }

  const officePages = [
    'sales-inbox/web-sales/index.html',
    'deploy/linux/office-lobby.html',
    'deploy/linux/office-admin.html',
    'boss-board/web-summary.html',
  ];
  for (const file of officePages) {
    const html = read(file);
    assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/, file);
    assert.match(html, /<title>鑫世界 AI/, file);
    assert.match(html, /鑫世界\s*<(?:span|b) class="brand-ai">AI<\/(?:span|b)>/, file);
    assert.doesNotMatch(html, /DeepSeek Harness|M23\.0584 4\.95203/, file);
  }

  // 主工作台外壳两个红框位置均已替换为鑫世界 AI
  const webSales = read('sales-inbox/web-sales/index.html');
  assert.match(webSales, /<title>鑫世界 AI<\/title>/);
  assert.doesNotMatch(webSales, /公司工作台/);

  // 跨销售域页面内置 data URI SVG favicon（不依赖根路径反代）
  for (const file of ['boss-board/web.html', 'sales-inbox/sales-team.html', 'mobile-client/src/index.html', 'mobile-client/dist/index.html']) {
    const html = read(file);
    assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/, file);
    assert.match(html, /<title>鑫世界 AI/, file);
    assert.doesNotMatch(html, /DeepSeek Harness/, file);
  }

  // 老板看板完整版左侧品牌标题与构建产物一致
  const bossShell = read('boss-board/client-src/shell.js');
  const bossBundle = read('boss-board/client.js');
  for (const src of [bossShell, bossBundle]) {
    assert.match(src, /bb-brand-mark/);
    assert.match(src, /鑫世界 /);
    assert.doesNotMatch(src, /bb-brand-bars'/);
  }
});

test('办公网关直接返回 /favicon.svg 与 /favicon.ico（GET/HEAD 均 200），不唤醒 Harness 实例', async t => {
  let instances = 0;
  const gateway = createOfficeGateway({
    coreUrl: 'http://127.0.0.1:3093',
    coreProxyToken: 'p'.repeat(48),
    publicHost: 'office.invalid',
    fetchImpl: async () => { throw new Error('favicon should not query Core'); },
    pool: {
      stats: () => ({ instances }),
      ensure() { instances++; throw new Error('favicon must never start Harness'); },
    },
  });
  await new Promise((resolve, reject) => gateway.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { gateway.close(resolve); gateway.closeIdleConnections(); }));
  const root = 'http://127.0.0.1:' + gateway.address().port;

  for (const [path, expectedType] of [
    ['/favicon.svg', 'image/svg+xml'],
    ['/favicon.svg?v=1', 'image/svg+xml'],
    ['/favicon.ico', 'image/x-icon'],
    ['/favicon.ico?v=1', 'image/x-icon'],
  ]) {
    const get = await fetch(root + path);
    assert.equal(get.status, 200, path);
    assert.ok((get.headers.get('content-type') || '').startsWith(expectedType), path);
    assert.equal(get.headers.get('x-content-type-options'), 'nosniff');
    const body = Buffer.from(await get.arrayBuffer());
    assert.ok(body.length > 100, path);
    if (expectedType === 'image/svg+xml') assert.match(body.toString('utf8'), /#D93F36/);
    else assert.equal(body.readUInt16LE(2), 1);

    const head = await fetch(root + path, { method: 'HEAD' });
    assert.equal(head.status, 200, 'HEAD ' + path);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  assert.equal(instances, 0);
});
