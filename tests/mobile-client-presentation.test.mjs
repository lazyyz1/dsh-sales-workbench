import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarInitial, bucketTone, compactDate } from '../mobile-client/src/customer-presentation.js';

test('头像取去除首尾空格后的首字，支持扩展汉字和缺失姓名', () => {
  assert.equal(avatarInitial(' 李老师 '), '李');
  assert.equal(avatarInitial('𠮷先生'), '𠮷');
  for (const name of ['', '  ', null, undefined]) assert.equal(avatarInitial(name), '未');
});

test('分组决定状态标签颜色，未知分组使用中性色', () => {
  assert.equal(bucketTone('P0_URGENT'), 'warn');
  for (const bucket of ['P1_DUE', 'P1_OVERDUE']) assert.equal(bucketTone(bucket), 'danger');
  for (const bucket of ['P2_WAITING', 'P3_CLOSED', 'new_bucket', undefined]) assert.equal(bucketTone(bucket), 'neutral');
});

test('下次日期只缩写合法业务日，空值和不合法的日期隐藏', () => {
  assert.equal(compactDate('2028-02-29'), '2/29');
  assert.equal(compactDate('2026-01-03'), '1/3');
  for (const date of [null, '', '2026-02-29', '2026-01-03T00:00:00Z']) assert.equal(compactDate(date), '');
});
