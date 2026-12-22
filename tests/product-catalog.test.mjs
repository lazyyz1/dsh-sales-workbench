import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defaultBusinessProfile, previewProductMapping, productMatches, retiredProducts, validateBusinessProfile } from '../sales-inbox/business-profile.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { migrateProducts } from '../scripts/migrate-products-2026-12.mjs';

test('默认在售七款，少儿坊与天工少年分开，权益和旧称唯一匹配，经营实操课仍停用', () => {
  const profile = defaultBusinessProfile();
  validateBusinessProfile(profile);
  assert.deepEqual(profile.products.map(p => [p.productId, p.name]), [
    ['zs-huoke', 'AI 招生获客坊'], ['xq-jingying', 'AI 校区经营坊'], ['shaoer-xiangmu', 'AI 少儿项目坊'],
    ['xq-zengzhang', 'AI 校区增长营'], ['tiangong-shaonian', '天工少年'],
    ['xinshijie-xuefu', '鑫世界学府'], ['ruqi-lianhexiao', 'AI 入企·联合校'],
  ]);
  for (const [name, terms] of [
    ['AI 少儿项目坊', ['少儿坊', '少儿项目坊']], ['天工少年', ['天工少年']],
    ['鑫世界学府', ['学府', '私董', '私董会']],
    ['AI 入企·联合校', ['入企', '入企定制', '联合校', '入企·联合校', 'ＡＩ入企联合校']],
  ]) {
    for (const term of terms) assert.deepEqual(productMatches(profile.products, term).map(p => p.name), [name], term);
  }
  assert.deepEqual(retiredProducts.map(p => p.productId), ['operations-course']);
  assert.deepEqual(productMatches(profile.products, '经营实操课'), []);
  profile.products[2].aliases.push(' 天工　少年 ');
  assert.throws(() => validateBusinessProfile(profile), { status: 409 });
});

test('历史匹配预览把旧编号指向在售行，无在售行时不冒充已配置', () => {
  const { products } = defaultBusinessProfile();
  const rows = [{ productId: 'private-board', name: '权益包' }, { productId: 'enterprise-custom' },
    { name: '入企定制' }, { name: '经营实操' }];
  const preview = previewProductMapping(products, rows);
  assert.deepEqual(preview.opportunities.map(row => row.productId), ['xinshijie-xuefu', 'ruqi-lianhexiao', 'ruqi-lianhexiao', null]);
  assert.deepEqual(preview.opportunities.map(row => row.name), ['权益包', '入企定制', '入企定制', '经营实操']);
  assert.ok(previewProductMapping(products.slice(0, 4), rows).opportunities.every(row => row.productId === null));
});

test('后台使用自定义编号时仍能通过已配置旧称关联历史编号，预览保留同名碰撞', () => {
  const { products } = defaultBusinessProfile();
  products[5].productId = 'academy';
  products[6].productId = 'school';
  const old = [{ productId: 'private-board', name: '原权益' }, { name: 'enterprise-custom' }];
  assert.deepEqual(previewProductMapping(products, old).opportunities.map(row => row.productId), ['academy', 'school']);
  products[0].aliases.push('私 董会');
  const collision = previewProductMapping(products, [{ name: '私董会', productId: 'private-board' }]);
  assert.deepEqual(collision.opportunities[0].collision, ['zs-huoke', 'academy']);
});

test('旧迁移工具显式预演仍识别原三项，保留自定义项，不回写旧库', t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-legacy-catalog-'));
  const env = { DSH_SALES_CONFIG_KEY: 'a'.repeat(64) };
  const settings = createWorkbenchConfig(folder, { env });
  t.after(() => { settings.clear(); rmSync(folder, { recursive: true, force: true }); });
  const saved = defaultBusinessProfile();
  saved.products = [
    ['private-board', '私董会'], ['enterprise-custom', '入企定制'], ['operations-course', '经营实操课'], ['mine', '自定义产品'],
  ].map(([productId, name]) => ({ productId, name, aliases: [], knowledgeNode: 'prod', principlesNode: 'rules' }));
  settings.setMany({ business_profile: saved });
  const { after } = migrateProducts(folder, { dryRun: true, env });
  assert.deepEqual(after.products, [saved.products[3], ...defaultBusinessProfile({ feishu: { product: 'prod', principles: 'rules' } }).products]);
  assert.deepEqual(settings.get('business_profile'), saved);
});
