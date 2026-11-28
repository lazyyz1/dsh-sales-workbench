import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { buildFollowupGraphicSpecs, renderFollowupGraphics } from '../sales-inbox/followup-graphics.mjs';
import { renderJourneyFlowSvg, renderSummaryCardSvg, wrapLines } from '../sales-inbox/followup-graphics-svg.mjs';

const sampleSnapshot = {
  name: '鑫世界·椰子同学 <测试&验证>',
  owner: { name: '李俊恒' },
  coverage: { done: 5, total: 5 },
  lastReply: '2026-11-25T06:06:00Z',
  lastSales: '2026-11-26T06:29:00Z',
  picture: {
    stage: '待首联',
    activePurchaseId: 'p1',
    purchases: [{ id: 'p1', name: '销售工作台', grade: 'B', blockers: ['已约了方案，但没定细节'] }],
    fields: { needs: { value: '我想要做一个销售工作台给内部团队使用' } },
    actions: [{ state: 'pending', type: 'followup', text: '跟进确认具体使用方式', at: '2026-11-29' }],
  },
  recommendation: {
    label: '下一步推进',
    action: '先别发长消息，问清楚客户希望用什么方式和什么时间体验',
    why: '客户已回复可以再试试',
    state: 'followup',
  },
  notes: [
    { at: '2026-11-05T10:32:00Z', channel: '企微', title: '初次建联', summary: '客户提出想搭建销售工作台给团队使用', customer: [{ text: '我想要一个销售工作台' }] },
    { at: '2026-11-25T06:06:00Z', channel: '企微', title: '确认继续体验', summary: '客户回复可以，等待约体验时段', customer: [{ text: '好的，可以再试试' }] },
  ],
};

test('SVG generator escapes XML, wraps CJK text cleanly and matches expected dimensions', () => {
  const specs = buildFollowupGraphicSpecs(sampleSnapshot);
  const summary = renderSummaryCardSvg(specs.summaryCard);
  const journey = renderJourneyFlowSvg(specs.journeyFlow);
  assert.equal(summary.width, 1360);
  assert.ok(summary.height > 450);
  assert.match(summary.svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(summary.svg, /&lt;测试&amp;验证&gt;/u);
  assert.match(summary.svg, /核心需求与痛点/u);
  assert.match(summary.svg, /下一步策略与行动节点/u);
  assert.equal(journey.width, 560);
  assert.ok(journey.height > 300);
  assert.match(journey.svg, /跟进脉络与阶段节点/u);
  assert.match(journey.svg, /<polygon points=/);
  assert.ok(wrapLines('这是一段非常长的中文销售跟进记录用来测试自动换行功能是否正常工作不会超出卡片边框', 240, 16).length >= 3);
});

test('Linux renderFollowupGraphics rasterizes SVG via rsvg-convert and degrades cleanly when missing', async () => {
  const calls = [];
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ok = await renderFollowupGraphics(sampleSnapshot, {
    platform: 'linux',
    async execute(cmd, args) {
      calls.push([cmd, args]);
      const outIdx = args.indexOf('-o');
      assert.ok(outIdx >= 0);
      writeFileSync(args[outIdx + 1], fakePng);
      return { stdout: '', stderr: '' };
    },
  });
  assert.equal(ok.degraded, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'rsvg-convert');
  assert.deepEqual(ok.summaryPng.buffer, fakePng);
  assert.equal(ok.summaryPng.width, 1360);
  assert.deepEqual(ok.journeyPng.buffer, fakePng);
  assert.equal(ok.journeyPng.width, 560);

  const missing = await renderFollowupGraphics(sampleSnapshot, {
    platform: 'linux',
    async execute() {
      const error = new Error('spawn ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
  });
  assert.equal(missing.degraded, true);
  assert.equal(missing.reason, 'renderer-unavailable');
  assert.equal(missing.summaryPng, null);
  assert.equal(missing.journeyPng, null);
});
