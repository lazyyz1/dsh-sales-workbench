import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPrices } from '../sales-inbox/modules/sidebar/coach-model.mjs';

const kb = [{ ref: 'K1', text: '100人，30天，三万名学员，七千八百元，报价 1.58万。' },
  { ref: 'K2', text: '费用 29800，定金 ￥3,800。' }];

test('核价统一人民币金额和引用范围，人数与天数不作金额依据', () => {
  for (const [ref, prices] of [['K1', ['7.8k','７８００元','7800块','七千八百元','价格七千八','15800元','一万五千八','¥15,800']],
    ['K2', ['三千八','两万九千八','2.98万','3800元']]]) {
    for (const text of prices) assert.deepEqual(verifyPrices(text, kb, [ref]),
      { text, priceVerification: { priceUnverified: false, citations: [ref] } }, text);
  }
  for (const text of ['100元','30万元','3万','三万块','一万二','收费一万五','￥500','报价7800万','¥100','三千八','两万九千八']) {
    const result = verifyPrices(text, kb, ['K1']);
    assert.equal(result.priceVerification.priceUnverified, true, text);
    assert.match(result.text, /^(?:报价|收费)?［待核价］$/, text);
  }
  for (const text of ['三千八','七千八百元','一万五千八','两万九千八','一万二','价格七千八','收费一万五','三万块'])
    assert.match(verifyPrices(text, []).text, /^(?:价格|收费)?［待核价］$/, text);
  assert.equal(verifyPrices('十二万元', [{ ref: 'K', text: '价格12万' }]).text, '十二万元');
  assert.equal(verifyPrices('7800元或100元', kb).text, '7800元或［待核价］');
  assert.equal(verifyPrices('7800元或100元', kb, ['K1']).text, '［待核价］或［待核价］');
});

test('普通数词与数量原样保留', () => {
  const text = '两天两晚、四天三晚、三十天陪练、三个校区、一百名学员、一节课、十分钟、两步、三千八百人、1.58万名学员、100人、30天';
  assert.deepEqual(verifyPrices(text, []), { text, priceVerification: { priceUnverified: false, citations: [] } });
});

test('副词、概数和人数不核价，明确的千万报价仍需依据', () => {
  for (const text of ['千万别踩坑', '千万不要错过', '百万流量', '千千万万', '成千上万', '1万5千人', '1万5名学员', '7千8百人']) {
    assert.deepEqual(verifyPrices(text, []), { text, priceVerification: { priceUnverified: false, citations: [] } });
  }
  for (const [label, raw] of [['', '一千万元'], ['报价', '一千万'], ['预算', '一千万']]) {
    assert.equal(verifyPrices(label + raw, []).text, label + '［待核价］');
    assert.deepEqual(verifyPrices(label + raw, [{ ref: 'K', text: '10000000元' }]).priceVerification.citations, ['K']);
  }
});

test('口语数字整段核价，不能按万、千截断，也不吞掉后续天数', () => {
  for (const [label, raw, value, truncated] of [
    ['学费', '1万5', 15000, 10000], ['收费', '7千8', 7800, 7000],
    ['', '1万5元', 15000, 10000], ['', '1万5千', 15000, 10000], ['', '7千8百', 7800, 7000],
    ['', '7千8元', 7800, 7000], ['', '1万5千8', 15800, 15000], ['', '2万9千8', 29800, 29000],
    ['', '2万9千8百元', 29800, 29000],
  ]) {
    const text = label + raw;
    for (const sources of [[], [{ ref: 'K', text: truncated + '元' }]]) {
      assert.deepEqual(verifyPrices(text, sources), {
        text: label + '［待核价］', priceVerification: { priceUnverified: true, citations: [] },
      }, text);
    }
    assert.deepEqual(verifyPrices(text, [{ ref: 'K', text: value + '元' }]), {
      text, priceVerification: { priceUnverified: false, citations: ['K'] },
    }, text);
    assert.deepEqual(verifyPrices(value + '元', [{ ref: 'K', text }]).priceVerification.citations, ['K'], text);
  }
  assert.equal(verifyPrices('1.5万 3天', []).text, '［待核价］ 3天');
  assert.equal(verifyPrices('学费1万58元', [{ ref: 'K', text: '15000元' }]).text, '学费［待核价］');
});

test('中文约数不能与精确报价互相背书', () => {
  const exact = [{ ref: 'K', text: '35000元或120000元' }];
  for (const [label, raw] of [['', '三五千'], ['', '一两万'], ['大概要', '一两万'], ['收费', '三五千'], ['', '三五千块'], ['', '一两万元']]) {
    assert.deepEqual(verifyPrices(label + raw, exact), {
      text: label + '［待核价］', priceVerification: { priceUnverified: true, citations: [] },
    }, raw);
  }
  const approximate = [{ ref: 'K', text: '收费三五千块或一两万元' }];
  assert.equal(verifyPrices('35000元或120000元', approximate).text, '［待核价］或［待核价］');
});

test('中文金额保留补零、口语省位和十万位', () => {
  for (const [raw, value] of Object.entries({ 一万零八: 10008, 一万零八百: 10800, 一万零五十: 10050,
    两千零五: 2005, 两千五: 2500, 一万五千八: 15800, 十五万: 150000, 十二万: 120000,
    三千九百八十: 3980, 两百五: 250, 零: 0 })) {
    const text = /[万千]/.test(raw) ? raw : raw + '元';
    assert.deepEqual(verifyPrices(text, [{ ref: 'K', text: value + '元' }]).priceVerification.citations, ['K'], raw);
  }
});
