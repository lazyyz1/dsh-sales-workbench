import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

test('个人队列三千客户整集合计数、分页及多项建议性能观察', async t => {
  const f = fixture(t);
  const count = 3000;
  const rows = [];
  f.storage.transaction(() => {
    for (let n = 0; n < count; n++) {
      const externalId = 'scale' + n;
      const id = weComCustomerId(f.corp,externalId);
      f.customer(id,f.seller,{ nextStep:'回访课程', nextAt:'2026-12-10',
        wecom:{ corpId:f.corp, memberId:f.seller.name, externalId } });
      rows.push({ id:'s' + n,tenantKey:'tenant',corpId:f.corp,customerId:id,source:'screenshot_vlm',
        direction:'incoming',content:'明天下午三点给我打电话，今天先发一下排期表',occurredAt:f.now(),timeEstimated:false });
    }
  });
  f.customer('out-of-scope', f.manager,{ nextStep:'别人的待办', nextAt:'2026-12-10' });
  const measure = async (bucket, reviews) => {
    const url = 'customers/followups?bucket=' + bucket;
    const warm = await f.http(url);
    assert.equal(warm.items.length,20);
    assert.equal(warm.counts.people,count);
    assert.equal(warm.counts.active,count);
    assert.equal(warm.counts.review,reviews);
    const times = [];
    for (let n = 0; n < 5; n++) {
      const start = performance.now();
      const page = await f.http(url);
      times.push(Math.round(performance.now() - start));
      assert.equal(page.counts.review,reviews);
    }
    const second = await f.http(url + '&cursor=' + warm.nextCursor);
    assert.equal(new Set([...warm.items,...second.items].map(item=>item.id)).size,40);
    t.diagnostic('3000 customers, 3000 legacy tasks, ' + reviews + ' reviews, 20 per page. Five warm HTTP calls (ms) ' + times.join(', '));
  };
  await measure('active', 0);
  createEvidenceStore(f.storage.open(),{now:f.now}).appendMessages(rows);
  await measure('review', count * 2);
  const url = 'customers?scope=mine&planBucket=all';
  const first = await f.http(url);
  assert.equal(first.planCounts.all, count);
  assert.equal(first.planCounts.today, count);
  assert.equal(first.items.length, 20);
  assert.ok(first.items.every(item => item.planSummary.actions.length === 2));
  const times = [];
  for (let n = 0; n < 5; n++) {
    const start = performance.now();
    const page = await f.http(url);
    times.push(Math.round(performance.now() - start));
    assert.equal(page.planCounts.today, count);
  }
  t.diagnostic('3000 customers, 3000 legacy tasks, 6000 reviews, 20 customer cards. Five warm HTTP calls (ms) ' + times.join(', '));
});
