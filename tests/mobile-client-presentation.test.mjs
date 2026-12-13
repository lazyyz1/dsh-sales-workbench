import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarInitial, avatarTone, bucketTone, compactDate } from '../mobile-client/src/customer-presentation.js';

// PC 销售插件 sales-inbox/client-src/shared.js 的 avatarTone 原样复制，用来核对两端同色。
function pcAvatarTone(name) {
  let hash = 0;
  for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return hash % 5;
}

test('头像色组与 PC 销售插件算法一致', () => {
  for (const name of ['李老师', '王校长', '陈主任', '𠮷先生', '', null]) assert.equal(avatarTone(name), pcAvatarTone(name));
  assert.ok(new Set(['李老师', '王校长', '陈主任', '赵经理', '周女士', '孙总'].map(avatarTone)).size > 1);
});

test('动态时间轴按操作人编号匹配姓名，转交前的记录不会误标为现负责人',async()=>{
  const {timelineActor}=await import('../mobile-client/src/actor-name.js');
  const customer={ownerId:'P-one',ownerName:'销售甲'}, viewer={id:'P-two',name:'销售乙'};
  assert.equal(timelineActor({actor:'P-one'},customer,viewer),'销售甲');
  assert.equal(timelineActor({actor:'P-two'},customer,viewer),'销售乙');
  assert.equal(timelineActor({actor:'P-former'},customer,viewer),'未知操作人');
  assert.equal(timelineActor({actor:'P-one'},null,{id:'P-one',name:'P-one'}),'未知操作人');
  assert.equal(timelineActor({actor:'系统'},customer,viewer),'系统');
  assert.equal(timelineActor({actor:'陈老师'},customer,viewer),'陈老师');
});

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
