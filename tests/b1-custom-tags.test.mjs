import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultBusinessProfile } from '../sales-inbox/business-profile.mjs';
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
    {version, productTags: ['经营实操课'], customTags: ['关注'], patch: { nextStep: '回访' }},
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

test('旧编号和权益标签在列表、详情、筛选与两种保存方式中归并，读取不落库', async t => {
  const f = fixture(t);
  const tags = [{ kind: 'custom', value: '入企' }, { kind: 'product', value: 'private-board' },
    { kind: 'product', value: '私董会' }, { kind: 'product', value: '鑫世界学府' },
    { kind: 'product', productId: 'enterprise-custom', value: '旧方案' },
    { kind: 'product', value: '入企定制' }, { kind: 'product', value: '少儿坊' }, { kind: 'product', value: '天工少年' }];
  const { version } = f.customer('old', f.seller, {}, tags);
  const expected = ['鑫世界学府', 'AI 入企·联合校', 'AI 少儿项目坊', '天工少年'];
  for (const row of [(await f.http('customers/old')).customer, (await f.http('customers')).items[0]]) {
    assert.deepEqual(row.productTags, expected);
    assert.deepEqual(row.customTags, ['入企']);
    assert.deepEqual(row.tags.filter(tag => tag.kind === 'product').map(tag => tag.value), expected);
  }
  assert.deepEqual(f.storage.getCustomer('old').body.crmV2.tags, tags);
  const updated = await f.http('customers/old/crm', { body: { version, productTags:
    ['private-board', '私董会', '学府', 'enterprise-custom', '入企定制', '入企', '联合校', '少儿坊', '天工少年'] } });
  assert.deepEqual(updated.customer.productTags, expected);
  const oldClient = await f.http('customers/old/crm', { body: { version: updated.version, patch: { tags:
    ['私董', 'private-board', '入企', 'enterprise-custom'].map(value => ({ kind: 'product', value })) } } });
  assert.deepEqual(oldClient.customer.productTags, expected.slice(0, 2));
  for (const tag of ['private-board', '私董会', '学府', '鑫世界学府', '入企定制', 'AI 入企·联合校']) {
    assert.equal((await f.http('customers?tag=' + encodeURIComponent(tag))).items.length, 1, tag);
  }
  assert.deepEqual((await f.http('tags/suggestions')).productTags, [
    'AI 招生获客坊', 'AI 校区经营坊', 'AI 少儿项目坊', 'AI 校区增长营', '天工少年', '鑫世界学府', 'AI 入企·联合校',
  ]);
});

test('保留旧四款期间可原样带回已有历史标签，不能新增目录之外的产品', async t => {
  const f = fixture(t);
  const products = defaultBusinessProfile().products.slice(0, 4);
  products[2].aliases.push('天工少年');
  const path = '/api/sales/business-profile';
  const saved = await f.core.routes.get(path)(new Request('https://offline.example' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'save', revision: 1, profile: { products } }),
  }));
  assert.equal(saved.status, 200);
  assert.equal((await f.http('tags/suggestions')).productTags.length, 4);
  const { version } = f.customer('old', f.seller, {}, [{ kind: 'product', value: 'private-board' }]);
  const { productTags } = (await f.http('customers/old')).customer;
  assert.deepEqual(productTags, ['私董会']);
  const updated = await f.http('customers/old/crm', { body: { version, productTags, customTags: ['关注'] } });
  assert.deepEqual(updated.customer.productTags, ['私董会']);
  await f.http('customers/old/crm', { body: { version: updated.version, productTags: ['入企'] }, status: 400 });
  const other = f.customer('other');
  await f.http('customers/other/crm', { body: { version: other.version, productTags }, status: 400 });
  const child = await f.http('customers/other/crm', { body: { version: other.version, productTags: ['天工少年'] } });
  assert.deepEqual(child.customer.productTags, ['AI 少儿项目坊']);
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
