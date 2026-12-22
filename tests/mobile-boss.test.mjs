import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApi } from '../mobile-client/src/api.js';
import { bossAlerts, bossAttendanceTone, bossLegacyMetricIds, bossMarkAlert, bossRadarConfirmed, bossRangeFrom, bossStatusNote, bossTeam, bossTiles, bossV2MetricIds,
  bossWatermark, formatBossValue } from '../mobile-client/src/boss-logic.js';

const metric = (metricId, value, unit, extra = {}) => ({ metricId, label: metricId, value, unit, ...extra });

test('时间范围与后端口径一致：today / week / month，未知值回到今天', () => {
  assert.equal(bossRangeFrom(''), 'today');
  assert.equal(bossRangeFrom('?range=week'), 'week');
  assert.equal(bossRangeFrom('?range=month'), 'month');
  assert.equal(bossRangeFrom('?range=7d'), 'today');
  const board = readFileSync(new URL('../sales-inbox/platform/boss-board.mjs', import.meta.url), 'utf8');
  assert.match(board, /\['today', 'week', 'month'\]\.includes\(range\)/);
});

test('有 v2 指标时按老板关注顺序出卡，单删率显示百分比，关注项大于 0 标色', () => {
  const tiles = bossTiles({ metrics: [
    metric('sales.newLeads', 9, '条'),
    metric('v2_new_customers', 12, '位'), metric('v2_deleted_by_customer', 0, '位'),
    metric('v2_single_delete_rate', 1 / 8, '比例'), metric('v2_p0_urgent', 3, '位'), metric('v2_redline_open', 0, '条'),
  ] });
  assert.deepEqual(tiles.map(tile => tile.id), ['v2_p0_urgent', 'v2_redline_open', 'v2_new_customers', 'v2_deleted_by_customer', 'v2_single_delete_rate']);
  assert.deepEqual(tiles.map(tile => tile.tone), ['danger', 'neutral', 'neutral', 'neutral', 'neutral']);
  const rate = tiles.find(tile => tile.id === 'v2_single_delete_rate');
  assert.equal(rate.value, '12.5%');
  assert.equal(rate.unit, '');
  assert.equal(bossV2MetricIds.length, 8);
});

test('没有 v2 指标时退回旧看板指标；空值显示破折号', () => {
  const tiles = bossTiles({ metrics: [metric('sales.newLeads', 4, '条'), metric('sales.first_response.average', 3.26, '分钟'),
    metric('sales.focus', null, '位', { tone: 'warning' })] });
  assert.deepEqual(tiles.map(tile => tile.id), bossLegacyMetricIds.filter(id => tiles.some(tile => tile.id === id)));
  assert.deepEqual(tiles.map(tile => tile.value), ['4', '—']);
  assert.equal(tiles[1].tone, 'warning');
  assert.equal(formatBossValue(metric('v2_single_delete_rate', null, '比例')), '—');
  assert.deepEqual(bossTiles({}), []);
});

test('提醒：未处理在前，按严重程度排序，同级保持原顺序', () => {
  const sorted = bossAlerts({ alerts: [
    { category: 'people', label: 'a', severity: 'info' },
    { category: 'quality', label: 'b', severity: 'danger', handled: true },
    { category: 'people', label: 'c', severity: 'warning' },
    { category: 'system', label: 'd', severity: 'danger' },
    { category: 'people', label: 'e', severity: 'warning' },
  ] });
  assert.deepEqual(sorted.map(alert => alert.label), ['d', 'c', 'e', 'a', 'b']);
});

test('雷达回执：标记后编号必须在 handled 里，取消后必须不在', () => {
  const handled = { a: { at: '2026-12-22T00:00:00Z' } };
  assert.equal(bossRadarConfirmed({ ok: true, count: 1, handled }, 'a', true), true);
  assert.equal(bossRadarConfirmed({ ok: true, count: 1, handled }, 'b', true), false);
  assert.equal(bossRadarConfirmed({ ok: true, count: 1, handled }, 'a', false), false);
  assert.equal(bossRadarConfirmed({ ok: true, count: 0, handled: {} }, 'a', false), true);
  for (const bad of [null, {}, { ok: true }, { ok: true, handled: [] }, { handled }]) assert.equal(bossRadarConfirmed(bad, 'a', false), false);
  const board = { status: 'ok', alerts: [{ id: 'a' }, { id: 'b' }] };
  assert.deepEqual(bossMarkAlert(board, 'a', true).alerts, [{ id: 'a', handled: true }, { id: 'b' }]);
  assert.deepEqual(board.alerts, [{ id: 'a' }, { id: 'b' }]);
});

test('团队成员按 personId 合并，同一份按人统计的数字不重复相加', () => {
  const merged = bossTeam([
    { personId: 'p1', name: '甲', attendance: 'unknown', daily: '今天没业务', businessActivity: { followed: 3, phoneCalls: 0 } },
    { personId: 'p2', name: '乙' },
    { personId: 'p1', name: '甲', attendance: 'late', daily: '已上传', businessActivity: { followed: 3, phoneCalls: 2 }, screenshotUpload: { suggested: 1, weekDone: 0 } },
    { name: '未识别' }, { name: '未识别' },
  ]);
  assert.deepEqual(merged.map(row => row.name), ['甲', '乙', '未识别', '未识别']);
  assert.deepEqual(merged[0].businessActivity, { followed: 3, phoneCalls: 2 });
  assert.deepEqual([merged[0].attendance, merged[0].daily, merged[0].screenshotUpload.suggested], ['late', '已上传', 1]);
  assert.deepEqual(bossTeam(undefined), []);
});

test('数据状态：延迟带同步人数，未配置与无权限给出阻断说明', () => {
  assert.equal(bossStatusNote({ status: 'ok' }), null);
  assert.deepEqual(bossStatusNote({ status: 'delayed', watermark: '2026-12-08T01:00:00Z', coverage: { observed: 3, expected: 5 } }),
    { tone: 'warn', text: '部分数据还在同步，数字可能偏低（已同步 3/5 人）' });
  // 延迟、没有水位、也没有任何内容：读取失败的空快照，不能当真实数据展示。
  assert.deepEqual(bossStatusNote({ status: 'delayed', coverage: { observed: 0, expected: 5 }, metrics: [metric('v2_p0_urgent', 0, '位')] }),
    { tone: 'blocked', title: '销售数据暂不可用', text: '数据还没有同步完成，请稍后重试。' });
  // 没有采集水位但有真实 CRM 数据：照常显示并提示。
  for (const board of [{ metrics: [metric('v2_redline_open', 2, '条')] }, { members: [{ personId: 'p1' }] }, { alerts: [{ label: 'x' }] }]) {
    assert.equal(bossStatusNote({ status: 'delayed', ...board }).tone, 'warn');
  }
  assert.equal(bossStatusNote({ status: 'unconfigured' }).tone, 'blocked');
  assert.equal(bossStatusNote({ status: 'forbidden' }).title, '没有销售看板权限');
  assert.equal(bossAttendanceTone('absent'), 'danger');
  assert.equal(bossAttendanceTone('present'), 'neutral');
});

test('更新时间：按北京时间显示，当天只显示时刻，跨天带日期，无效值为空', () => {
  const now = new Date('2026-12-08T07:00:00Z'); // 北京时间 15:00
  assert.equal(bossWatermark('2026-12-08T01:05:00Z', now), '09:05 更新');
  assert.equal(bossWatermark('2026-12-07T15:40:00Z', now), '12/7 23:40 更新');
  // UTC 已是 12/7，但北京时间已是 12/8 00:10：算当天，不受手机时区影响。
  assert.equal(bossWatermark('2026-12-07T16:10:00Z', now), '00:10 更新');
  assert.equal(bossWatermark('', now), '');
  assert.equal(bossWatermark('bad', now), '');
});

test('老板汇总走老板看板接口，带手机 Bearer；401 与看板撤权清会话，范围不足的 403 保留会话', async () => {
  const token = 'dsh_m_' + 'a'.repeat(43);
  for (const [status, code, revoked] of [[401, 'UNAUTHORIZED', true], [401, 'INVALID_BEARER', true],
    [403, 'MOBILE_BOARD_FORBIDDEN', true], [403, 'FORBIDDEN_SCOPE', false]]) {
    let stored = { token };
    const session = { read: () => stored, clear: () => { stored = null; } };
    let invalid = 0;
    const request = createApi({ session, base: '/api/boss-board/v1', revokeOn401: true, onInvalidSession: () => { invalid += 1; },
      fetchImpl: async (path, init) => {
        assert.equal(path, '/api/boss-board/v1/departments/sales?range=week');
        assert.equal(init.headers.get('authorization'), 'Bearer ' + token);
        return Response.json({ code, error: '没有销售看板权限' }, { status });
      } });
    await assert.rejects(request('/departments/sales?range=week'), { status, code });
    assert.equal(invalid, revoked ? 1 : 0);
    assert.equal(stored === null, revoked);
  }
  // 默认仍是手机端接口，普通 401（非会话码）不清会话。
  let stored = { token };
  const request = createApi({ session: { read: () => stored, clear: () => { stored = null; } }, onInvalidSession: () => {},
    fetchImpl: async path => { assert.equal(path, '/sales/m-api/customers'); return Response.json({ code: 'UNAUTHORIZED' }, { status: 401 }); } });
  await assert.rejects(request('/customers'), { status: 401 });
  assert.deepEqual(stored, { token });
});

test('联调：真实 salesBoardProjection 的 v2 输出能完整映射成 8 张指标卡和提醒', async () => {
  const { salesBoardProjection } = await import('../sales-inbox/platform/boss-board.mjs');
  const args = { daily: { aggregate: () => ({ reports: [{ firstResponseSamples: [], activity: [],
    preview: { totals: { wechatAdded: 7 }, coverage: {} } }], people: [], focus: [] }) },
    collection: () => [], quality: () => [], scoped: id => id === 'seller', at: Date.parse('2026-12-08T04:00:00Z'), dates: ['2026-12-08'],
    profile: { timezone: 'Asia/Shanghai', departmentName: '销售' }, reviewAllowed: true, customerDetails: true,
    radar: () => ({ customers: [], pendingLogin: [], denied: [] }) };
  const board = salesBoardProjection({ ...args, v2Signals: { newCustomers: 10, deletedByCustomer: 2, p0Urgent: 3, p1Overdue: 4,
    saPipeline: 5, scopedToActor: true, redlineAlerts: [{ ownerId: 'seller', level: 'P0', status: 'open' }],
    accountHealth: { riskyAccounts: 1, alerts: [{ status: 'danger', personId: 'seller' }] } } });
  const tiles = bossTiles(board);
  assert.deepEqual(tiles.map(tile => tile.id), bossV2MetricIds);
  assert.deepEqual(Object.fromEntries(tiles.map(tile => [tile.id, tile.value + tile.unit])), {
    v2_p0_urgent: '3位', v2_p1_overdue: '4位', v2_redline_open: '1条', v2_risky_accounts: '1个',
    v2_new_customers: '10位', v2_deleted_by_customer: '2位', v2_single_delete_rate: '20%', v2_sa_pipeline: '5位' });
  for (const tile of tiles) assert.match(tile.label, /[\u3400-\u9fff]/);
  assert.equal(tiles.find(tile => tile.id === 'v2_p0_urgent').tone, 'danger');
  const v2Alerts = bossAlerts(board).filter(alert => String(alert.id).startsWith('v2:'));
  assert.deepEqual(v2Alerts.map(alert => alert.severity), ['danger', 'danger', 'warning']);
  assert.ok(v2Alerts.every(alert => typeof alert.label === 'string' && alert.label));
});
