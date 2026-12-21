import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyPrices } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { createCoachRoute, coachRouteSpec } from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { createFeishuReplyKnowledge, sidebarKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const kb = text => [{ ref: 'K1', text }];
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

test('知识中的统计量不为报价背书，输出中的普通数量保持原样', () => {
  for (const [value, unit, price] of [['1万','粉丝','学费10000元'], ['一万','粉丝','1万'], ['10000','名学员','1万'],
    ['3千','人校区','¥3000'], ['3千五','人','3500元'], ...['课时','篇','条','家'].map(unit => ['2000',unit,'2000元'])]) {
    const source = '累计' + value + unit;
    assert.equal(verifyPrices(source, []).text, source);
    blocked(price, kb(source), undefined, price.startsWith('学费') ? '学费［待核价］' : '［待核价］');
  }
  blocked('学费1万', kb('累计粉丝达1万'), ['K1'], '学费［待核价］');
});

test('逐项绑定产品、金额和引用，拒绝同段串价、缺产品、跨项目和错误引用', () => {
  const both = [{ ref: 'K1', product: '甲课', version: '2', text: '学费14800元，定金1000元' },
    { ref: 'K2', product: '乙课', version: '2', text: '学费8800元' }];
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
