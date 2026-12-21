import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyPrices } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { createCoachRoute, coachRouteSpec } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { createFeishuReplyKnowledge, sidebarKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const kb = text => [{ ref: 'K1', text }];
const both = [{ ref: 'K1', product: '甲课', version: '2', text: '学费14800元，定金1000元' },
  { ref: 'K2', product: '乙课', version: '2', text: '学费8800元' }];
const blocked = (text, knowledge, refs, expected) => {
  const result = verifyPrices(text, knowledge, refs);
  assert.deepEqual(result.priceVerification, { priceUnverified: true, citations: [] }, text);
  assert.equal(result.text, expected, text);
};

test('中阿混排口语金额双向整段匹配，不能靠前缀放行', () => {
  for (const [raw, yuan, prefix] of [['1万五',15000,10000], ['２万八',28000,20000], ['3千五',3500,3000],
    ['1.5万',15000,10000], ['1万五千八',15800,15000], ['2万八千5百',28500,28000]]) {
    const text = '学费' + raw + '元';
    blocked(text, kb(prefix + '元'), ['K1'], '学费［待核价］');
    blocked(prefix + '元', kb(text), undefined, '［待核价］');
    assert.equal(verifyPrices(text, kb(yuan + '元')).text, text);
    assert.deepEqual(verifyPrices(yuan + '元', kb(raw)).priceVerification.citations, ['K1']);
  }
});

test('R-05 按位和口语报价须整笔核准，保留引导词和计价单位', () => {
  for (const [text, masked, yuan, wrong] of [
    ['本期两千一位，包食宿', '本期［待核价］一位，包食宿', 2000, 2100],
    ['本期只要3980，今天报名', '本期只要［待核价］，今天报名', 3980, 398],
    ['本期只要3980一位', '本期只要［待核价］一位', 3980, 398],
    ['只要3,980', '只要［待核价］', 3980, 398],
    ['只收300', '只收［待核价］', 300, 3000],
    ['仅需：１２３４５６', '仅需：［待核价］', 123456, 12345],
    ['本期只收3百五，含食宿', '本期只收［待核价］，含食宿', 350, 300],
    ['只收三百五', '只收［待核价］', 350, 300],
    ['3百五一位', '［待核价］一位', 350, 351],
    ['3千一人', '［待核价］一人', 3000, 3100],
  ]) {
    blocked(text, [], undefined, masked);
    blocked(text, kb(wrong + '元'), ['K1'], masked);
    assert.deepEqual(verifyPrices(text, kb(yuan + '元'), ['K1']), {
      text, priceVerification: { priceUnverified: false, citations: ['K1'] } });
    assert.deepEqual(verifyPrices(yuan + '元', kb(text)).priceVerification.citations, ['K1']);
  }
});

test('R-05 人数、时长和粉丝数不核价，也不能为报价背书', () => {
  for (const text of ['累计1万粉丝，3千人校区', '一共30位学员', '上课300分钟', '3百人大会', '两千人校区',
    '只收300位学员', '仅需300分钟', '只要3百五人', '3百万粉丝', '3百五十人大会', '一共两千一位学员']) {
    assert.deepEqual(verifyPrices(text, []), { text, priceVerification: { priceUnverified: false, citations: [] } });
  }
  blocked('两千一位', kb('两千人校区'), ['K1'], '［待核价］一位');
  blocked('只要300', kb('3百人大会'), ['K1'], '只要［待核价］');
  blocked('只收3百五', kb('只要350位学员'), ['K1'], '只收［待核价］');
});

test('知识中的统计量不为报价背书，输出中的普通数量保持原样', () => {
  for (const [value, unit, price] of [['1万','粉丝','学费10000元'], ['一万','粉丝','1万'], ['10000','名学员','1万'],
    ['3千','人校区','¥3000'], ['3千五','人','3500元'], ...['课时','篇','条','家'].map(unit => ['2000',unit,'2000元'])]) {
    const source = '累计' + value + unit;
    assert.equal(verifyPrices(source, []).text, source);
    blocked(price, kb(source), undefined, price.startsWith('学费') ? '学费［待核价］' : '［待核价］');
  }
  blocked('学费1万', kb('累计粉丝达1万'), ['K1'], '学费［待核价］');
});

test('前置统计量词不触发核价，价格词和显式币种仍须核价', () => {
  for (const text of ['您目前累计粉丝1万', '累计粉丝达1万']) {
    assert.deepEqual(verifyPrices(text, []), { text, priceVerification: { priceUnverified: false, citations: [] } });
  }
  blocked('学费1万', [], undefined, '学费［待核价］');
  blocked('学费累计1万', [], undefined, '学费累计［待核价］');
  blocked('粉丝价1万', [], undefined, '粉丝价［待核价］');
  blocked('¥10000', [], undefined, '［待核价］');
  blocked('累计粉丝达¥10000', [], undefined, '累计粉丝达［待核价］');
  blocked('累计粉丝1万元', [], undefined, '累计粉丝［待核价］');
});

test('同句单产品可省略后续产品名，学费、定金和团报价仍逐项核对', () => {
  const camp = [{ ref: 'K1', product: '增长营', text: '单人16800元，两人同报每人14800元' }];
  for (const [text, knowledge] of [['甲课学费14800元，定金1000元', both], ['增长营单人16800元，两人同报每人14800元', camp]]) {
    assert.deepEqual(verifyPrices(text, knowledge, ['K1']), {
      text, priceVerification: { priceUnverified: false, citations: ['K1'] } });
  }
  blocked('甲课学费14800元，定金14800元', both, ['K1'], '甲课学费［待核价］，定金［待核价］');
  blocked('增长营单人16800元，两人同报每人16800元', camp, ['K1'], '增长营单人［待核价］，两人同报每人［待核价］');
});

test('同句不能串价，产品有歧义或跨句时不能沿用上笔归属', () => {
  blocked('甲课14800元，8800元', both, ['K1','K2'], '甲课［待核价］，［待核价］');
  blocked('甲课14800元，8800', both, ['K1','K2'], '甲课［待核价］，［待核价］');
  blocked('甲课学费14800元，定金\n1000元', both, ['K1'], '甲课学费［待核价］，定金\n［待核价］');
  blocked('甲课和乙课分别是14800元和8800元', both, undefined, '甲课和乙课分别是［待核价］和［待核价］');
  for (const end of '。！？；\n') {
    const text = '甲课学费14800元' + end + '定金1000元';
    blocked(text, both, undefined, '甲课学费14800元' + end + '定金［待核价］');
    blocked(text, both, ['K1'], '甲课学费［待核价］' + end + '定金［待核价］');
  }
});

test('逐项绑定产品、金额和引用，拒绝同段串价、缺产品、跨项目和错误引用', () => {
  for (const sources of [both, kb('甲课14800元'), kb('甲课14800，乙课8800'), [{ ref: 'K1', sectionTitle: '甲课', text: '14800元' }]]) {
    blocked('乙课14800元', sources, undefined, '乙课［待核价］');
    blocked('乙课14800', sources, ['K1'], '乙课［待核价］');
    assert.equal(verifyPrices('甲课14800元', sources, ['K1']).text, '甲课14800元');
  }
  blocked('学费14800元', both, undefined, '学费［待核价］');
  blocked('进阶课14800元', kb('基础课14800元'), undefined, '进阶课［待核价］');
  blocked('甲课学费1000元', both, ['K1'], '甲课学费［待核价］');
  blocked('甲课14800元', both.map((item, i) => ({ ...item, version: i, url: 'https://offline.example/doc#' + i })),
    ['K1'], '甲课［待核价］');
  blocked('乙课8800元', both, ['K1'], '乙课［待核价］');
  blocked('甲课14800元，乙课14800元', both, undefined, '甲课14800元，乙课［待核价］');
  blocked('甲课14800元，乙课14800元', both, ['K1','K2'], '甲课［待核价］，乙课［待核价］');
  assert.deepEqual(verifyPrices('甲课14800元，乙课8800元', both).priceVerification.citations, ['K1','K2']);
});

test('飞书共享价表只绑定实际命中行，产品别名、标题锚点和版本传递至军师', async () => {
  const content = readFileSync(new URL('./fixtures/feishu-product-prices.xml', import.meta.url), 'utf8');
  const fetch = createFeishuReplyKnowledge(async () => ({ document: { content, revision_id: 17 } }),
    { DSH_SALES_FEISHU_PRODUCT_NODE: 'shared' });
  const { knowledge } = await sidebarKnowledge(fetch, { messages: [], question: '增长营多少钱' });
  const [row] = knowledge;
  assert.equal(row.productId, 'xq-zengzhang');
  assert.equal(row.product, 'AI 校区增长营');
  assert.equal(row.version, '17');
  assert.match(row.sectionTitle, /价格与团报/);
  assert.match(row.url, /shared#/);
  assert.equal(verifyPrices('综合营两人同报每人14800元', knowledge).text, '综合营两人同报每人14800元');
  blocked('增长营单人14800元', knowledge, undefined, '增长营单人［待核价］');
  blocked('经营坊14800元', knowledge, ['K1'], '经营坊［待核价］');
  const group = await sidebarKnowledge(fetch, { messages: [], question: '招生坊价格' });
  assert.equal(verifyPrices('招生坊单人7800元', group.knowledge).text, '招生坊单人7800元');
  blocked('增长营7800元', group.knowledge, undefined, '增长营［待核价］');
});

test('军师路由分块诊断、做法和草稿共享核价，未完成句子在切段和结束时也拦截', async t => {
  const f = fixture(t);
  f.customer('lead');
  const signal = new AbortController().signal;
  const route = createCoachRoute({ storage: f.storage,
    mobileAuth: () => ({ workspaceTenant: () => 'tenant', person: f.seller, session: { sessionKind: 'sales_wecom' },
      actor: { tenantId: 'tenant', realActorId: f.seller.id, permissions: ['customers:read','customers:write'] } }),
    streams: { register: () => ({ signal, release() {} }) },
    budget: { run: async (_actor, run, { prepare }) => run(signal, await prepare(signal)) },
    chatWorkspace: { readMessages: () => [], customerFactsCompact: () => ({}) },
    loadKnowledge: () => ({ status: 'matched', candidates: [{ ref: 'K1', product: '甲课', excerpt: '甲课价格10000元，累计3千粉丝' }] }),
    generate: async (_context, _signal, send, open) => {
      open();
      send('section', { name: 'diagnosis' });
      for (const text of ['甲课学费1','万','五。乙','课1万']) send('delta', { text });
      send('section', { name: 'approach' });
      for (const text of ['甲课¥3','000；甲','课1','万']) send('delta', { text });
      return [{ text: '乙课10000元', refs: ['K1'] }, { text: '甲课1万五', refs: ['K1'] }];
    } });
  const response = await route(new Request('https://offline.example' + coachRouteSpec.path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customerId: 'lead' }) }));
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n\n').map(block => JSON.parse(block.split('data: ')[1]));
  assert.deepEqual(events.filter(row => row.text).map(row => row.text),
    ['甲课学费［待核价］。','乙课［待核价］','甲课［待核价］；','甲课1万']);
  assert.deepEqual(events.find(row => row.items).items.map(row => row.priceVerification.priceUnverified), [true,true]);
});
