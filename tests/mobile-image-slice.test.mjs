import test from 'node:test';
import assert from 'node:assert/strict';
import { planSlices } from '../mobile-client/src/image-slice.js';

test('长截图切段：普通截图不切，长图按约 2000 像素分段，段与段首尾相接并留重叠', () => {
  assert.deepEqual(planSlices(1080, 2400, () => null), [], '普通手机截图（高宽比约 2.2）不切');
  const parts = planSlices(1080, 7535, () => null);
  assert.equal(parts.length, 4);
  assert.equal(parts[0].top, 0);
  assert.equal(parts.at(-1).top + parts.at(-1).height, 7535, '最后一段到底');
  for (let k = 1; k < parts.length; k++) {
    const previousEnd = parts[k - 1].top + parts[k - 1].height;
    assert.equal(previousEnd - parts[k].top, 240, '没找到空白时重叠 240 像素，防止切断气泡');
    assert.ok(parts[k].height <= 2400);
  }
});

test('长截图切段：优先在空白处下刀且不重叠；超长图最多 8 段', () => {
  const gaps = [];
  const parts = planSlices(1080, 6000, (from, to, want) => { gaps.push([from, to, want]); return want + 50; });
  assert.equal(parts.length, 3);
  assert.equal(parts[0].height, 2050, '在找到的空白处下刀');
  assert.equal(parts[1].top, 2050, '在空白处下刀时不重叠，下一段不带半截气泡');
  for (const [from, to, want] of gaps) assert.ok(from < want && want < to, '只在目标位置附近找空白');
  assert.equal(planSlices(1080, 40000, () => null).length, 8);
});
