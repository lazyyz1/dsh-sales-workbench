import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRedlineService, scanTextRedlines } from '../sales-inbox/modules/evidence-guard/redline.mjs';
import { createEvidenceRoutes } from '../sales-inbox/modules/merge/evidence-routes.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { REDLINE_CATEGORIES, weComCustomerId } from '../sales-inbox/modules/shared/contracts.mjs';
import { memoryStorage } from './fixtures/feishu-bot-offline.mjs';

function checkRule(level, category, positive, negative) {
  for (const phrase of positive) {
    const expected = { level, category, reason: REDLINE_CATEGORIES[category], quoteRedacted: phrase.normalize('NFKC') };
    assert.deepEqual(scanTextRedlines('报名后' + phrase + '，详情私聊。').hits, [expected], phrase);
    assert.deepEqual(scanTextRedlines('禁止向客户承诺' + phrase).hits, [], phrase);
  }
  for (const phrase of negative) assert.deepEqual(scanTextRedlines(phrase).hits, [], phrase);
}

test('P0 结果担保覆盖新旧词条，排除普通保证和否定话术', () => {
  const guaranteed = '招生 招满 业绩 效果 结果 收益 赚钱 回本 有效 学会 拿证 就业 通过'.split(' ');
  const included = '招生 招满 回本 学会 就业 拿证 有效 满意 过'.split(' ');
  const outcomes = '有效 成功 招满 回本 提升 满意 通过'.split(' ');
  checkRule('P0', 'illegal_promise', [
    ...guaranteed.map(word => '保证' + word), ...included.map(word => '包' + word),
    ...outcomes.flatMap(word => ['百分百' + word, '100％' + word]),
    '无效退款', '无效全额退款', '稳赚', '稳赚不赔', '保本', '保本保收益', '100%退款', '100%拿结果',
  ], ['我们保证按时联系', '课程包包含讲义', '确保本次正常开课', '1100%有效', '不会保证收益', '禁止宣传无效退款']);
  assert.equal(scanTextRedlines('不能说包就业，但这次保证拿证。').hits[0].quoteRedacted, '保证拿证');
});

test('P0 限时量化承诺只引用结果短语，放过约时间、课程期限和未量化提升', () => {
  checkRule('P0', 'outcome_promise', [
    '一个月业绩翻倍', '3 个月招满 200 人', '两周提升 30%', '7 天学会', '三周内收入翻番',
    '十天招到二十人', '两年收益增长率达到30%', '1个月招生100名', '三个月赚2万', '一年回本100%',
  ], ['一周后联系', '3 个月课程', '两周提升沟通能力', '业绩提升30%', '7 天内不能学会', '过去一个月业绩翻倍',
    '两周后联系，业绩提升30%', '不承诺一个月业绩翻倍', '一周' + '后'.repeat(13) + '提升30%']);
});

test('P1 极限词覆盖排名、绝对用语和例外口语', () => {
  checkRule('P1', 'ad_absolute', [
    ...'好 佳 强 优 低价 便宜 专业 权威 有效 先进 全 快见效'.split(' ').map(word => '最' + word),
    ...'全网 全国 行业 业内 国内'.split(' ').map(word => word + '第一'),
    '第一品牌', 'No.1', 'No1', 'TOP1', '唯一', '首选', '顶级', '史上最', '国家级', '绝对有效', '绝对保证', '绝对没问题',
  ], [...'是 先 能 在 还是 别 不要 您 你'.split(' ').map(word => '最好' + word + '联系老师'),
    '最近', '最后', '最大的问题',  '最少', '最多', '最晚', '最早', '最快明天开课', '唯一的方式', '唯一联系人',
    '唯一的联系方式', '国家级职业资格证书考试', 'TOP10', 'No.12', 'SKU_TOP1', '禁止宣传行业第一', '我们不是唯一', '无法保证效果']);
});

const tenantKey = 'local-tenant';
const corpId = 'local-corp';
const manager = actorContext('reviewer', 'sales_manager', null, { tenantId: tenantKey,
  teamIds: ['east'], teamsFor: id => ['seller-a', 'seller-b'].includes(id) ? ['east'] : ['west'] });

test('入档扫描只写销售发出的有效证据，保留脱敏片段，初始化不回扫历史', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const evidenceStore = createEvidenceStore(db);
    const scope = { tenantKey, corpId, customerId: weComCustomerId(corpId, 'cust'), ownerId: 'seller-a' };
    const evidence = { ...scope, source: 'wecom_archive', version: 1, direction: 'outgoing',
      content: '客户甲，联系我 13812345678，我的卡号 6222 0200 0000 1234，七天学会。' };
    const archived = { ...evidence, nativeId: 'old', id: 'old' };
    const outgoing = { ...evidence, nativeId: 'new', id: 'new' };
    const incoming = { ...evidence, direction: 'incoming', nativeId: 'reply', id: 'reply' };
    evidenceStore.appendMessages([archived, outgoing, incoming]);
    const redline = createRedlineService(db, { evidenceStore });
    assert.deepEqual(redline.scanAndCreate({ ...scope, evidence: incoming }), []);
    const hits = redline.scanAndCreate({ ...scope, evidence: outgoing });
    assert.deepEqual(hits.map(hit => hit.quoteRedacted), ['联系我 138****5678', '我的卡号 622****1234', '七天学会']);
    const list = () => redline.listAlerts({ actor: manager, tenantKey });
    const before = list();
    createRedlineService(db, { evidenceStore });
    assert.deepEqual(list(), before);
    assert.ok(before.every(alert => alert.evidenceId === 'new'));
  } finally { db.close(); }
});

function fixture(t) {
  const storage = memoryStorage(t);
  const db = storage.read(db => db);
  storage.getCustomer = id => ({ body: { id, tenantKey: id === 'foreign' ? 'other' : tenantKey, wecom: { corpId } } });
  const customerAccess = createCustomerAccess({ storage, configuredCorps: () => [corpId] });
  const redline = createRedlineService(db, { evidenceStore: createEvidenceStore(db) });
  const insert = db.prepare(`INSERT INTO redline_alerts
    (id, tenant_key, corp_id, customer_id, owner_id, level, category, evidence_id, quote_redacted, reason, status, created_at)
    VALUES (?,?,?, ?,?,?,?, ?, '', '', ?,?)`);
  function add(id, level, { owner = 'seller-a', customer = 'one', status = 'open', tenant = tenantKey,
    day = 1, category = { P0: 'illegal_promise', P1: 'ad_absolute', P2: 'historical' }[level] } = {}) {
    insert.run(id, tenant, corpId, customer, owner, level, category, id, status, new Date(Date.UTC(2026, 11, day)).toISOString());
  }
  const path = '/sales/m-api/redline/alerts';
  async function query(params = {}, actor = manager) {
    const routes = createEvidenceRoutes({ storage, customerAccess, mobile: { services: () => ({ redline }), snapshot: read => read() },
      tenantKey: () => tenantKey, mobileAuth: () => ({ actor, person: { id: actor.realActorId }, session: {}, workspaceTenant: () => tenantKey }) });
    const response = await new Map(routes).get(path)(new Request('http://local.test' + path + '?' + new URLSearchParams(params)));
    return { status: response.status, body: await response.json() };
  }
  return { add, query };
}

test('混合权限按 P0、时间倒序、ID 升序连续翻四页，末页之后只有不可见行', async t => {
  const { add, query } = fixture(t);
  for (let i = 0; i < 220; i++) add('hidden-' + i, 'P0', { customer: 'foreign', day: 2 });
  add('b', 'P0', { day: 3 }); add('a', 'P0', { day: 3 }); add('c', 'P0');
  add('e', 'P1', { owner: 'seller-b' }); add('d', 'P1', { day: 10 }); add('f', 'P1');
  add('g', 'P2', { owner: 'outside', day: 15 }); add('tail', 'P2', { customer: 'foreign' });
  add('other-tenant', 'P0', { tenant: 'foreign' }); add('closed', 'P0', { status: 'confirmed' });
  const expected = [['a', 'b'], ['c', 'd'], ['e', 'f'], ['g']];
  let cursor;
  for (const [index, ids] of expected.entries()) {
    const { status, body } = await query({ paged: '1', limit: '2', ...(cursor && { cursor }) });
    assert.equal(status, 200);
    assert.deepEqual(body.items.map(row => row.id), ids);
    assert.deepEqual(body.counts, { P0: 3, P1: 3, P2: 1 });
    cursor = body.nextCursor;
    if (index === expected.length - 1) assert.equal(cursor, null);
    else {
      assert.match(cursor, /^[A-Za-z0-9_-]+$/);
      const last = body.items.at(-1);
      assert.deepEqual(JSON.parse(Buffer.from(cursor, 'base64url')), [Number(last.level[1]), last.createdAt, last.id]);
    }
  }
  const legacy = await query();
  assert.deepEqual(legacy.body.map(row => row.id), expected.flat());
  const fullLastPage = await query({ paged: '1', limit: '7' });
  assert.equal(fullLastPage.body.nextCursor, null);
});

test('组合过滤同时作用于两种返回格式，计数忽略 level 和 cursor，ownerId 可筛选跨组负责人', async t => {
  const { add, query } = fixture(t);
  add('target', 'P0', { status: 'confirmed' }); add('p1', 'P1', { status: 'confirmed' });
  add('open', 'P0'); add('other-owner', 'P0', { status: 'confirmed', owner: 'seller-b' });
  add('other-customer', 'P0', { status: 'confirmed', customer: 'two' });
  add('other-category', 'P0', { status: 'confirmed', category: 'outcome_promise' });
  add('outside-team', 'P0', { owner: 'outside' });
  add('hidden', 'P0', { owner: 'outside', customer: 'foreign' });
  const filters = { level: 'P0', category: 'illegal_promise', ownerId: 'seller-a', customerId: 'one', status: 'confirmed' };
  const legacy = await query(filters);
  assert.deepEqual(legacy.body.map(row => row.id), ['target']);
  assert.deepEqual((await query({ ...filters, paged: '1' })).body, {
    items: legacy.body, counts: { P0: 1, P1: 0, P2: 0 }, nextCursor: null,
  });
  const { body } = await query({ paged: '1', level: 'P1', status: 'confirmed', ownerId: 'seller-a', customerId: 'one' });
  assert.deepEqual(body.items.map(row => row.id), ['p1']);
  assert.deepEqual(body.counts, { P0: 2, P1: 1, P2: 0 });
  const outside = await query({ ownerId: 'outside' });
  assert.deepEqual(outside.body.map(row => row.id), ['outside-team']);
  assert.deepEqual(await query({ ownerId: 'outside', paged: '1' }), {
    status: 200, body: { items: outside.body, nextCursor: null, counts: { P0: 1, P1: 0, P2: 0 } },
  });
  assert.deepEqual((await query({ ownerId: 'missing' })).body, []);
  const rep = actorContext('seller-a', 'sales_rep', null, { tenantId: tenantKey });
  assert.equal((await query({ paged: '1' }, rep)).status, 403);
});

test('分页默认 50、上限 200，非法游标和筛选走 HTTP 400', async t => {
  const { add, query } = fixture(t);
  for (let i = 0; i <= 200; i++) add(String(i), 'P0');
  assert.equal((await query({ paged: '1' })).body.items.length, 50);
  const page = (await query({ paged: '1', limit: '999' })).body;
  assert.equal(page.items.length, 200);
  assert.equal((await query({ limit: '999' })).body.length, 200);
  assert.equal((await query({ paged: '1', cursor: page.nextCursor })).body.items.length, 1);
  const encode = key => Buffer.from(JSON.stringify(key)).toString('base64url');
  const at = page.items.at(-1).createdAt;
  for (const cursor of ['', 'bad!', page.nextCursor + '=', encode({}), encode([0, at]), encode([3, at, 'a']),
    encode(['0', at, 'a']), encode([0, 'bad-date', 'a']), encode([0, at, ''])]) {
    assert.deepEqual(await query({ paged: '1', cursor }), { status: 400, body: { code: 'CURSOR_INVALID' } });
  }
  for (const params of [{ level: 'P3' }, { category: 'constructor' }, { limit: '0' }, { status: 'all' }]) {
    const response = await query(params);
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'INVALID_ARGUMENT');
  }
});

test('审计补充：常见口语不误报，真正的极限词与包过仍命中', async () => {
  const { scanTextRedlines } = await import('../sales-inbox/modules/evidence-guard/redline.mjs');
  for (const text of ['资料我打包过去给您', '我先打包过来', '最大的问题是招生', '最好的办法是先试听', '您首选什么时间方便'])
    assert.deepEqual(scanTextRedlines(text).hits, [], text);
  assert.deepEqual(scanTextRedlines('报我们的班包过').hits.map(hit => hit.category), ['illegal_promise']);
  assert.deepEqual(scanTextRedlines('我们是全网第一的机构').hits.map(hit => hit.category), ['ad_absolute']);
  assert.deepEqual(scanTextRedlines('我们是最好的机构').hits.map(hit => hit.category), ['ad_absolute']);
});
