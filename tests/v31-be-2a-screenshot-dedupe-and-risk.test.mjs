import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';

function setup(t, { title = '甲', gate, ...screenshotConfig } = {}) {
  const calls = [];
  const f = fixture(t, { screenshotConfig, screenshotFetch: async (_, { body }) => {
    calls.push(JSON.parse(body).messages[0].content[1].image_url.url);
    await gate?.promise;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ t: title, m: [['i','这是一条相同的长消息']] }) } }] });
  } });
  const lead = name => {
    const id = weComCustomerId(f.corp, name);
    f.customer(id, f.seller, { name: name === 'first' ? '甲' : '乙',
      wecom: { corpId: f.corp, externalId: name, memberId: f.seller.name } });
    return id;
  };
  const id = lead('first'), path = 'customers/' + id + '/screenshots';
  const upload = async (bytes, { customer = id, status = 200, fields = {}, async = false, userId = f.seller.name } = {}) => {
    const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId });
    const url = new URL('/sales/m-api/customers/' + customer + '/screenshots' + (async ? '?async=1' : ''), 'https://offline.example');
    const form = new FormData();
    for (const byte of bytes) form.append('images', new Blob([Buffer.from('89504e470d0a1a0a','hex'), Uint8Array.of(byte)]), 'test.png');
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const response = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + token }, body: form }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const confirm = ({ pendingBatchId }, extra, status) => f.http(path + '/confirm', { body: { pendingBatchId, ...extra }, status });
  return { ...f, id, lead, path, upload, confirm, calls };
}

test('同图并发只识别一次，待核对与已确认复用，撤销后拒绝旧回执并重识', async t => {
  const gate = Promise.withResolvers();
  const f = setup(t, { gate, queueLimit: 1 });
  const upload = () => f.upload([2], { async: true, status: 202 });
  const pair = await Promise.all([upload(), upload()]);
  assert.deepEqual(pair.map(r => r.items[0].dedupeState).sort(), ['inflight_duplicate','new']);
  const [a, b] = pair;
  assert.equal(a.pendingBatchId, b.pendingBatchId);
  assert.deepEqual(a.progress, b.progress);
  assert.equal(a.riskVersion,b.riskVersion);
  assert.equal((await f.upload([3], { status:429 })).code, 'SCREENSHOT_QUEUE_FULL');
  gate.resolve();
  for (let i = 0; i < 100 && !(await f.http(f.path + '/pending')).items[0]?.messages; i++) await delay(10);
  const pending = await f.upload([2]);
  assert.equal(pending.items[0].dedupeState, 'pending_duplicate');
  assert.deepEqual(pending.pendingBatchIds, [a.pendingBatchId]);
  const { batchId } = await f.confirm(a);
  const reused = await f.upload([2], { async: true });
  assert.equal(reused.status, 'all_reused');
  assert.equal(reused.coachReuseEligible, true);
  assert.deepEqual(reused.coachContextBatchIds, [batchId]);
  assert.equal(f.calls.length, 1);
  createEvidenceStore(f.storage.open()).revokeBatch({ tenantKey:'tenant', corpId:f.corp, customerId:f.id, batchId });
  assert.equal((await f.confirm(a, {}, 409)).code, 'EVIDENCE_REVOKED');
  assert.equal((await f.upload([2])).items[0].dedupeState, 'new');
  assert.equal(f.calls.length, 2);
});

test('风险随列表和详情恢复，省略消息、未确认、旧版本及不完整行均被拒绝', async t => {
  const f = setup(t, { title: '另一个标题' });
  const draft = await f.upload([1,2]);
  assert.equal(draft.highRisk, true);
  assert.ok(draft.riskVersion);
  assert.ok(draft.riskReasons.includes('title_mismatch'));
  for (const path of [f.path + '/pending','screenshot-jobs']) {
    const { items: [restored] } = await f.http(path);
    for (const key of ['highRisk','riskVersion','riskReasons']) assert.deepEqual(restored[key], draft[key]);
  }
  const messages = draft.messages.map(row => ({ ...row, sourceIndex: row.index }));
  const review = { messages, confirmationSchema: 2, highRiskConfirmed: true, riskVersion: draft.riskVersion };
  for (const change of [{ messages: undefined }, { highRiskConfirmed: false }, { riskVersion: 'old' },
    { messages: messages.slice(1) }, { confirmationSchema: undefined }]) {
    assert.equal((await f.confirm(draft, { ...review, ...change }, 409)).code, 'HIGH_RISK_REVIEW_REQUIRED');
  }
  assert.equal((await f.confirm(draft, review)).status, 'committed');
});

test('跳过中图后两侧不合并，原图链接不串位，伪造提示哈希不跳过且强制识别仍按原图计费控', async t => {
  const f = setup(t);
  const { batchId } = await f.confirm(await f.upload([2]));
  const mixed = await f.upload([1,2,3], { fields: { rawHashes: JSON.stringify(['0'.repeat(64),null,'0'.repeat(64)]) } });
  assert.deepEqual(mixed.messages.map(m => m.imageIndex), [0,2]);
  assert.deepEqual(mixed.coachContextBatchIds, [batchId]);
  const { items: [draft] } = await f.http(f.path + '/pending');
  assert.equal(draft.originalCount, 3);
  assert.deepEqual(draft.originalUrls.map(Boolean), [true,false,true]);
  await f.upload([2], { fields: { rawHashes:'[]' }, status:400 });
  await f.upload([2], { fields: { forceRecognize:'true' }, status:400 });
  const forced = await f.upload([2], { fields: { forceRecognize:'1' } });
  assert.equal(forced.items[0].dedupeState, 'new');
  assert.equal(f.calls.length, 4);
  for (let i = 0; i < 7; i++) await f.upload([1,1]);
  assert.equal((await f.upload([2], { status:429 })).code, 'RATE_LIMITED');
});

test('其他绑定不返回正文或复用资格，跨客只返回风险标志，满队列下仍能全复用', async t => {
  const f = setup(t, { queueLimit:1 });
  const { batchId } = await f.confirm(await f.upload([2]));
  f.directory.bind(f.seller.id, { corpId:f.corp, userId:'other', name:'其他绑定' });
  const other = await f.upload([2], { userId: 'other' });
  assert.equal(other.items[0].sameBinding, false);
  assert.equal(other.coachReuseEligible, false);
  assert.deepEqual(other.coachContextBatchIds, []);
  assert.doesNotMatch(JSON.stringify(other), /messages|originalUrls/);
  const second = f.lead('second');
  const cross = await f.upload([2], { customer: second, async:true, status:202 });
  assert.equal(cross.items[0].crossCustomerWarning, true);
  assert.equal(cross.highRisk, true);
  assert.equal(JSON.stringify(cross).includes(batchId), false);
  assert.equal(JSON.stringify(cross).includes(f.id), false);
  assert.equal((await f.upload([2])).status, 'all_reused');
});

test('同批只保留第一张消息时第二张须重新识别，已确认图在重启后仍能复用', async t => {
  const f = setup(t);
  const draft = await f.upload([1,2]);
  await f.confirm(draft, { confirmationSchema:2, messages:[{ ...draft.messages[0], sourceIndex:0 }] });
  await f.core.stop();
  await f.core.start();
  const mixed = await f.upload([1,2]);
  assert.deepEqual(mixed.items.map(item => item.dedupeState), ['confirmed_duplicate','new']);
  assert.deepEqual(mixed.messages.map(row => row.imageIndex),[1]);
  assert.equal(f.calls.length,3);
});

test('滚动二十四小时按原图计数，重复原图和强制识别均不能绕过上限', async t => {
  const f = setup(t);
  const nine = Array(9).fill(1);
  await f.confirm(await f.upload(nine));
  for (let i = 1; i < 22; i++) {
    f.advance(61_000);
    assert.equal((await f.upload(nine)).status, 'all_reused');
  }
  await f.upload([1,1]);
  assert.equal((await f.upload([1], { fields:{ forceRecognize:'1' },status:429 })).code, 'RATE_LIMITED');
  assert.equal(f.calls.length,1);
  f.advance(86400000);
  assert.equal((await f.upload([1])).status,'all_reused');
});

test('同一员工切换绑定只能看到待核对提示，跨租户或失去可读权限的其他客户不产生提示', async t => {
  const f = setup(t);
  f.directory.bind(f.seller.id, { corpId:f.corp,userId:'another',name:'另一个号' });
  const pending = await f.upload([5]);
  const response = await f.upload([5], { userId:'another' });
  assert.equal(response.items[0].sameBinding,false);
  assert.deepEqual(response.pendingBatchIds,[]);
  assert.doesNotMatch(JSON.stringify(response),/messages|originalUrls|长消息/);
  await f.confirm(pending);
  f.storage.updateCustomer(f.id, row => ({ ...row, tenantKey:'foreign' }));
  const second = await f.upload([5], { customer:f.lead('second') });
  assert.equal(second.items[0].crossCustomerWarning,false);
  assert.equal(f.calls.length,2);
});
