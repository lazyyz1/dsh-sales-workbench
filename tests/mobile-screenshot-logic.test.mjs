import assert from 'node:assert/strict';
import test from 'node:test';
import { draftPayload, draftProblem, draftRows, localTimeValue, savedText } from '../mobile-client/src/screenshot-logic.js';

test('截图草稿：识别不出谁说的留空必须人工选，保存时按当前顺序整体替换', () => {
  const at = '2026-12-09T02:21:00.000Z';
  const rows = draftRows([
    { index: 0, direction: 'incoming', content: '多少钱', occurredAt: at, timeText: '10:21' },
    { index: 1, direction: 'unknown', content: '这周能发吗', occurredAt: at, timeEstimated: true },
  ]);
  assert.equal(rows[0].direction, 'incoming');
  assert.equal(rows[0].timeText, '10:21');
  assert.equal(rows[1].direction, '', '识别不出谁说的不默认成客户');
  assert.equal(rows[1].estimated, true);
  assert.equal(rows[0].time, localTimeValue(at));
  assert.equal(draftProblem(rows), '还有消息没选是谁说的');

  rows[1].direction = 'outgoing';
  rows[1].content = '  下周一发  ';
  assert.equal(draftProblem(rows), '');
  const payload = draftPayload([rows[1], rows[0]]);
  assert.deepEqual(payload.map(row => [row.direction, row.content]), [['outgoing', '下周一发'], ['incoming', '多少钱']]);
  assert.equal(payload[0].occurredAt, new Date(rows[1].time).toISOString());

  assert.equal(draftProblem([]), '没有要保存的消息');
  assert.equal(draftProblem([{ ...rows[0], content: ' ' }]), '有消息内容是空的，删掉或补上');
  assert.equal(draftProblem([{ ...rows[0], time: '' }]), '有消息时间不对，请补上');
  assert.equal(localTimeValue('not a date'), '');
  assert.equal(savedText({ insertedCount: 3, dedupedCount: 2 }), '已保存 3 条到聊天记录，重复的 2 条已跳过');
  assert.equal(savedText({ insertedCount: 1, dedupedCount: 0 }), '已保存 1 条到聊天记录');
});

test('多图删行后按原始行号核对，保留秒数，旧协议拒绝跨图错挂', () => {
  const messages = [0,1,2].map(index => ({ index, imageIndex: index < 1 ? 0 : 1, content: '同文',
    direction: 'incoming', occurredAt: '2026-12-09T02:21:38.500Z' }));
  const rows = draftRows(messages);
  const draft = { messages, multiImage: true };
  assert.match(draftProblem(rows.slice(1), draft), /原图归属/);
  assert.equal(draftProblem(rows.slice(0,1), draft), '');
  const v2 = { ...draft, confirmationSchema: 2 };
  assert.equal(draftProblem(rows.slice(1), v2), '');
  assert.match(draftProblem([rows[1],rows[1]], v2), /行号/);
  assert.deepEqual(draftPayload(rows.slice(1),2).map(r => r.sourceIndex), [1,2]);
  assert.deepEqual(draftPayload([rows[0],rows[2]],2).map(r => r.sourceIndex), [0,2]);
  assert.equal(draftPayload(rows)[0].occurredAt, messages[0].occurredAt);
  assert.equal('sourceIndex' in draftPayload(rows)[0],false);
  assert.match(savedText({insertedCount:0,replayed:true}), /原回执.*已保存 0 条/);
  assert.doesNotMatch(savedText({insertedCount:2}), /痛点|有效沟通/);
  assert.match(savedText({insertedCount:2},{painPoint:true}), /已记挖出痛点/);
});
