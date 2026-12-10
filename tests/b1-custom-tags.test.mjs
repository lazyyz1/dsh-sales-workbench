import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';

test('CRM 按 kind 整组覆盖，归一、列表/详情版本与乐观并发', async t => {
  const f = fixture(t), channel = { kind: 'channel', value: '展会' };
  const { version } = f.customer('lead', f.seller, {}, [channel, { kind: 'custom', value: '旧' }]);
  const path = 'customers/lead/crm';
  const first = await f.http(path, { body: { version, customTags: [' ＶＩＰ　', 'vip', '关注'],
    productTags: [' 招生坊 ', 'AI 招生获客坊'] } });
  assert.deepEqual(first.customer.tags, [channel, { kind: 'custom', value: 'VIP' }, { kind: 'custom', value: '关注' },
    { kind: 'product', value: 'AI 招生获客坊' }]);
  const detail = await f.http('customers/lead'), item = (await f.http('customers')).items[0];
  for (const row of [detail.customer, item]) {
    assert.deepEqual(row.customTags, ['VIP','关注']);
    assert.deepEqual(row.productTags, ['AI 招生获客坊']);
    assert.equal(row.version, first.version);
    assert.equal(row.readOnly, false);
  }
  const conflict = await f.http(path, { body: { version, customTags: [] }, status: 409 });
  assert.deepEqual([conflict.code, conflict.version], ['VERSION_CONFLICT', first.version]);
  const next = await f.http(path, { body: { version: first.version, patch: { customTags: [], nextStep: '回访' } } });
  assert.deepEqual(next.customer.tags, [channel, { kind: 'product', value: 'AI 招生获客坊' }]);
  assert.equal(next.customer.nextStep, '回访');
  const last = await f.http(path, { body: { version: next.version, productTags: [] } });
  assert.deepEqual(last.customer.tags, [channel]);
  assert.deepEqual((await f.http('tags/suggestions')).customHot, []);
});

test('标签上限按归一后码点与数量校验，非法产品整次回滚，只读先于版本', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  const path = 'customers/lead/crm', list = Array.from({length: 15}, (_,i) => '分类' + i);
  for (const body of [{ customTags: [] }, {version, customTags: [...list,'多一个']}, {version, customTags: ['字'.repeat(21)]},
    {version, customTags: ['　']}, {version, customTags: [null]}, {version, customTags: '销售'},
    {version, productTags: ['私董会'], customTags: ['关注'], patch: { nextStep: '回访' }},
    {version, productTags: ['不存在']}, {version, productTags: [false]},
    {version, customTags: [], patch: {tags: []}}]) {
    assert.equal((await f.http(path, { body, status: 400 })).code, 'INVALID_ARGUMENT');
  }
  assert.equal(f.storage.getCustomer('lead').version, version);
  for (const who of [f.admin, f.manager, f.boss]) {
    assert.equal((await f.http(path, { who, body: {version: 999, customTags: []}, status: 403 })).code, 'READ_ONLY');
  }
  const result = await f.http(path, { body: {version, customTags: [...list,list[0]], patch: { nextStep: '回访' }} });
  assert.equal(result.customer.customTags.length, 15);
  const unicode = await f.http(path, { body: {version: result.version, customTags: ['🙂'.repeat(20)]} });
  assert.equal(unicode.customer.customTags[0], '🙂'.repeat(20));
});

test('热词按本租户近 90 天使用客户数，排除过期、跨租户与已清除，最多 30', async t => {
  const f = fixture(t), day = 86400000;
  function add(id, customTags, days, extra = {}) {
    f.customer(id, f.manager, extra, customTags.map(value => ({ kind: 'custom', value })));
    f.storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...lead.crmV2,
      customTagsSetAt: new Date(f.now() - days * day).toISOString() } }));
  }
  add('a', [' ＶＩＰ ', 'vip', '展会'], 90);
  add('b', ['vip', '展会'], 1);
  add('stale', ['过期', 'VIP'], 91);
  add('foreign', ['外租户'], 0, { tenantKey: 'elsewhere' });
  add('TEST-excluded', ['样例'], 0);
  add('another-corp', ['VIP'], 0, { wecom: { corpId: 'wwSecond', memberId: 'someone' } });
  for (let i = 0; i < 32; i++) add('other-' + i, ['其他' + i], 0);
  const result = await f.http('tags/suggestions');
  assert.equal(result.customHot.length, 30);
  assert.deepEqual(result.customHot.slice(0,2), [{tag:'VIP',count:3},{tag:'展会',count:2}]);
  assert.ok(result.customHot.slice(2).every(item => item.tag.startsWith('其他') && item.count === 1));
  assert.ok(result.productTags.includes('AI 招生获客坊') && !result.productTags.includes('私董会'));
  f.advance(1);
  assert.deepEqual((await f.http('tags/suggestions')).customHot[0], {tag:'VIP',count:2});
});

test('业务配置保存后使用新目录，逐组覆盖可以保留超过旧整表上限的标签', async t => {
  const f = fixture(t), { version } = f.customer('lead', f.seller, {}, [{ kind: 'channel', value: '展会' }]);
  const profile = '/api/sales/business-profile';
  const products = Array.from({ length: 32 }, (_, i) => ({ productId: 'p-' + i,
    name: '课程' + i, aliases: ['班' + i], knowledgeNode: '', principlesNode: '' }));
  const response = await f.core.routes.get(profile)(new Request('https://offline.example' + profile, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'save', revision: 1, profile: { products } }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual((await f.http('tags/suggestions')).productTags, products.map(p => p.name));
  const updated = await f.http('customers/lead/crm', { body: {version, productTags: products.flatMap(p => p.aliases)} });
  assert.deepEqual(updated.customer.productTags, products.map(p => p.name));
  assert.deepEqual(updated.customer.tags[0], { kind: 'channel', value: '展会' });
  await f.http('customers/lead/crm', { body: {version: updated.version, productTags: ['招生坊']}, status: 400 });
});
