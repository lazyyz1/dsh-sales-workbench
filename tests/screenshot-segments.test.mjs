import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { extractSegment, mergeSegments } from '../sales-inbox/modules/evidence-guard/screenshot-segments.mjs';
import { parseMultipartImages } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { screenshotDaily, screenshotGrouped } from '../scripts/report-screenshot-vlm.mjs';

function parse(fields, count = 1) {
  const form = new FormData();
  const blob = new Blob([Buffer.from('ffd8ff', 'hex')]);
  for (const field of fields) form.append(field, blob, 'ignored.jpg');
  for (let i = 0; i < count; i++) form.append('images', blob, 'ignored.jpg');
  return parseMultipartImages(new Request('https://offline.example/', { method: 'POST', body: form }));
}

test('分段索引、数量、连续性和坐标必须一致，不能用段替代原图', async () => {
  const a = 'segment.0.0.2.0.2000', b = 'segment.0.1.2.1800.2000';
  for (const fields of [[a], [b], [a,a], [a,b,b], [a, 'segment.0.1.3.1800.2000'], [a, 'segment.0.2.2.1800.2000'],
    ['segment.1.0.1.0.1000'], ['segment.0.0.1.1.2000'], ['segment.0.-1.1.0.1'], ['segment.0.0.0.0.1'],
    ['segment'], ['segment.0.0.1.0.0'], ['segment.0.0.1.0.99999999999999999'], [a, 'segment.0.1.2.2001.500'],
    [a, 'segment.0.1.2.1900.100'], [a, 'segment.0.1.2.0.3000']]) {
    await assert.rejects(parse(fields), { status: 400, code: 'INVALID_ARGUMENT' }, fields.join(','));
  }
  await assert.rejects(parse([a, b], 0), { status: 400, code: 'INVALID_ARGUMENT' });
  await assert.rejects(parse(['segment.0.0.9.0.1000']), { status: 413 });
  const [file] = await parse([b,a]);
  assert.deepEqual(file.segments.map(s => [s.part, s.parts, s.top, s.height]), [[0,2,0,2000],[1,2,1800,2000]]);
  const maximum = Array.from({ length: 72 }, (_, i) =>
    ['segment', Math.floor(i / 8), i % 8, 8, i % 8 * 2000, 2000].join('.'));
  assert.equal((await parse(maximum, 9)).flatMap(f => f.segments).length, 72);
  await assert.rejects(parse([...maximum, a], 9), { status: 413 });
});

const row = (text, dir = 'i', ...extra) => [dir, text, ...extra];
const rows = (...contents) => contents.map(s => row(s));
function join(left, right, { top = 1800, nextImage = false, titles = ['',''] } = {}) {
  return mergeSegments([{ slot: 0, top: 0, height: 2000 }, { slot: nextImage ? 1 : 0, top, height: 2000 }],
    [left, right].map((m, i) => extractSegment({ m, t: titles[i] })));
}
const texts = (...args) => join(...args).messages.map(m => m.content);

test('短句仅接缝处成组去重，单条、两条、刷屏、段内重复和无重叠位置均保留', () => {
  for (const sequence of [['好的'], ['好的','收到'], ['嗯嗯','嗯嗯','嗯嗯']]) {
    assert.deepEqual(texts(rows(...sequence), rows(...sequence)), [...sequence, ...sequence]);
  }
  const match = ['好的', '嗯嗯', '收到'];
  const echo = [row('收到'), row('收到', 'o'), row('收到')];
  assert.equal(texts(echo, echo).length, 6);
  assert.deepEqual(texts(rows('好的', ...match), rows(...match, '好的')), ['好的', ...match, '好的']);
  assert.deepEqual(texts(rows(...match), rows(...match), { top: 2000 }), [...match, ...match]);
  assert.deepEqual(texts(rows(...match, '下文'), rows(...match)), [...match, '下文', ...match]);
  assert.deepEqual(texts(rows(...match), rows(...match), { nextImage: true }), match);
});

test('长句接缝去重，方向、时间或标题冲突时不删，跨图保留完整气泡的原图号和时间', () => {
  const full = '明天下午三点方便过来参观吗';
  assert.deepEqual(texts(rows(full), rows(full)), [full]);
  assert.deepEqual(texts(rows(full), [row(full, 'o')]), [full, full]);
  assert.deepEqual(texts([row(full, 'u')], [row(full, 'u')]), [full, full]);
  assert.deepEqual(texts([row(full, 'i', '10:20')], [row(full, 'i', '10:21')]), [full, full]);
  assert.deepEqual(texts(rows(full), rows(full), { titles: ['甲','乙'] }), [full, full]);
  const result = join([row(full.slice(0, 5), 'i', '星期一 10:20', 'b')], rows(full), { nextImage: true });
  assert.deepEqual(result.messages.map(m => [m.content,m.imageIndex,m.timeText]), [[full,1,'星期一 10:20']]);
  assert.deepEqual(texts(rows(full), [row(full.slice(-5), 'i', null, 't')]), [full]);
  assert.deepEqual(texts(rows(full), rows(full.slice(-9))), [full]);
  assert.deepEqual(texts(rows(full.slice(0, 9)), rows(full)), [full]);
  assert.deepEqual(texts(rows('好的'), rows('好的，我们明天见')), ['好的', '好的，我们明天见']);
  assert.deepEqual(texts(rows(full.slice(0, 9)), rows(full.slice(4))), [full.slice(0, 9), full.slice(4)]);
});

test('紧凑格式校验，旧消息字段兼容，标题多数优先、平票保留最早、空标题不参与', () => {
  for (const m of [false, [null], [{}], [['x', '话']], [['o', 42]], [['i','话', 1]], [['u','话',null,'?']],
    [['i','话',null,null,'extra']]]) {
    assert.throws(() => extractSegment({ m }), { code: 'AI_OUTPUT_INVALID' });
  }
  for (const invalid of [null, {}, { m: null }, { messages: null }, { t: '标题' }, { t: 123, m: [] }]) {
    assert.throws(() => extractSegment(invalid), { code: 'AI_OUTPUT_INVALID' });
  }
  assert.deepEqual(extractSegment({ m: [['u','  ']] }), { title: '', messages: [] });
  assert.deepEqual(extractSegment({ m: [], t: '客户' }), { title: '客户', messages: [] });
  assert.deepEqual(extractSegment({ messages: [] }), { title: '', messages: [] });
  const old = extractSegment({ chatPartnerTitle: '乙', messages: [{
    text: '早', msgType: 'text', confidence: 0.76, imageIndex: 99, mediaRef: 'untrusted', approxTime: '10:21',
  }] });
  const result = mergeSegments([{slot:0},{slot:1},{slot:2}], [old,
    extractSegment({ t: '甲', m: rows('你好') }), extractSegment({ t: ' 甲 ', m: rows('晚安') })]);
  const first = result.messages[0];
  assert.deepEqual([first.direction, first.content, first.approxTime, first.confidence, first.imageIndex],
    ['unknown','早','10:21',0.76,0]);
  assert.ok(!('mediaRef' in first));
  assert.equal(result.chatPartnerTitle, '甲');
  assert.equal(result.titleConflict, true);
  assert.equal(join(rows('一'), rows('二'), { titles: ['乙', '甲'] }).chatPartnerTitle, '乙');
  assert.equal(join(rows('一'), rows('二'), { titles: ['', '甲'] }).titleConflict, false);
  assert.equal(join(rows('一'), rows('二')).chatPartnerTitle, '');
});

test('截图失败原因与对象原型同名时独立累加，输出仍为可序列化的普通对象', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE documents(namespace TEXT,body TEXT)');
  const save = db.prepare("INSERT INTO documents VALUES('model-task-receipts',?)");
  for (const failureKind of ['constructor', 'toString', '__proto__', 'http', 'network']) {
    for (const attempt of [1, 2]) save.run(JSON.stringify({
      date: 'day1', state: 'failed', failureKind, status: 429, screenshot: { imageCount: 1, imageBytes: 5, attempt },
    }));
  }
  const [day] = screenshotDaily(db);
  assert.equal(day.failed, 10);
  assert.deepEqual(day.failures, { constructor: 2, toString: 2, ['__proto__']: 2, 'HTTP 429': 2, network: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(day.failures)), day.failures);
});

test('按批与按段耗时包含重试和跨日等待，不相加并行耗时，不把一期回执或未完成批当成功', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE documents(namespace TEXT,body TEXT)');
  const save = db.prepare("INSERT INTO documents VALUES('model-task-receipts',?)");
  function add(batchId, segmentIndex, startedAt, finishedAt, state, attempt = 1) {
    save.run(JSON.stringify({ state, startedAt, finishedAt, date: startedAt < 500 ? 'day1' : 'day2', screenshot: {
      batchId, segmentIndex, segmentCount: 2, batchStartedAt: 100, originalCount: 1, originalBytes: 20,
      imageCount: 1, imageBytes: 12, attempt, durationMs: finishedAt - startedAt, outputChars: 7,
    } }));
  }
  add('a', 1, 200, 400, 'success');
  add('a', 0, 200, 300, 'failed');
  add('a', 0, 1300, 1400, 'success', 2);
  add('b', 0, 300, 350, 'success');
  add(undefined, undefined, 200, 300, 'success');
  const [daily] = screenshotDaily(db);
  assert.equal(daily.unlinkedCalls, 1);
  const [batch] = screenshotGrouped(db, 'batch');
  assert.deepEqual([batch.units, batch.incomplete, batch.success, batch.successMaxMs, batch.outputChars, batch.calls],
    [2,1,1,1300,28,4]);
  const [parts] = screenshotGrouped(db, 'segment');
  assert.deepEqual([parts.date, parts.units, parts.retries, parts.successP50Ms, parts.successMaxMs], ['day1',3,1,200,1200]);
});
