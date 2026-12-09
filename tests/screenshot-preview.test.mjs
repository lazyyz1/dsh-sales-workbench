import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScreenshotTime, screenshotMessageTimes } from '../sales-inbox/modules/evidence-guard/screenshot-time.mjs';
import { screenshotUploadStatus } from '../sales-inbox/modules/crm-v2/view.mjs';

test('上海截图时标按上传时刻处理跨日、跨周、跨年及十二小时制', () => {
  const at = Date.parse('2026-01-01T10:21:00+08:00'); // 星期四
  for (const [text, expected] of [
    ['10:21','2026-01-01T10:21'], ['10:22','2025-12-31T10:22'], ['昨天 下午1:02','2025-12-31T13:02'],
    ['前天 上午12:00','2025-12-30T00:00'], ['星期四 09:05','2025-12-25T09:05'], ['周日 19:40','2025-12-28T19:40'],
    ['12月3日 晚上8:30','2025-12-03T20:30'], ['1月1日 10:22','2025-01-01T10:22'],
    ['2024年2月29日 下午12:21','2024-02-29T12:21'],
  ]) assert.equal(parseScreenshotTime(text, at), Date.parse(expected + ':00+08:00'), text);
  for (const text of [null, '未知', '上午13:01', '09:60', '2026年2月29日 12:00', '星期八 10:21']) {
    assert.equal(parseScreenshotTime(text, at), null, text);
  }
});

test('截图时间缺失继承、逆序钳制、整批无时标与旧 approxTime', () => {
  const at = Date.parse('2026-12-09T11:00:00+08:00');
  const rows = screenshotMessageTimes([{}, { timeText: '昨天 10:21' }, { timeText: '模糊' },
    { timeText: '前天 09:00' }, { approxTime: '10:00' }], at);
  assert.deepEqual(rows.map(row => row.timeEstimated), [true, false, true, false, false]);
  assert.deepEqual(rows.map(row => row.occurredAt), [...Array(4).fill('2026-12-08T02:21:00.000Z'), '2026-12-09T02:00:00.000Z']);
  assert.deepEqual(screenshotMessageTimes([{}, {}], at), Array(2).fill({ occurredAt: new Date(at).toISOString(), timeEstimated: true, timeText: null }));
});

test('上传建议按负责人、活动阶段或 S/A、终态与七天边界判断', () => {
  const now = Date.UTC(2026, 11, 9);
  const due = now - 7 * 86400000;
  const status = (crmV2, at, owner = 'sales') => screenshotUploadStatus({ owner: { id: owner }, crmV2 }, at, now);
  for (const stage of ['contacting','proposal','appointed']) assert.equal(status({ stage }).suggested, true);
  for (const sabcGrade of ['S','A']) assert.equal(status({ stage: 'new', sabcGrade }).suggested, true);
  for (const terminalType of ['won','lost','sleeping']) assert.equal(status({ stage: 'proposal', terminalType, sabcGrade: 'S' }).suggested, false);
  assert.equal(status({ stage: 'new', sabcGrade: 'B' }).suggested, false);
  for (const owner of ['', 'unclaimed-12']) assert.equal(status({ stage: 'proposal' }, null, owner).suggested, false);
  assert.deepEqual(status({ stage: 'contacting' }, due), { suggested: true, lastUploadedAt: new Date(due).toISOString() });
  assert.equal(status({ stage: 'contacting' }, due + 1).suggested, false);
});
