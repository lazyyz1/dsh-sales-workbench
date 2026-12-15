import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { screenshotDaily } from '../scripts/report-screenshot-vlm.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const path = id => 'customers/' + id + '/screenshots';
const success = (messages = [{ direction: 'incoming', content: '测试内容', imageIndex: 0 }]) =>
  Response.json({ choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '客户', messages }) } }] });
const dir = (f, id) => join(f.folder, 'sales-screenshots', 'screenshot-' + id);
const job = (f, id) => f.storage.read(db => db.prepare('SELECT * FROM screenshot_jobs WHERE batch_id=?').get(id));
const drafts = f => f.storage.read(db => db.prepare('SELECT * FROM pending_screenshot_batches').all());
const receipts = f => f.storage.doc('model-task-receipts').entries().map(([, value]) => value).filter(row => row.screenshot);
async function until(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= end) assert.fail('等待后台任务超时 ' + condition);
    await delay(10);
  }
}

function setup(t, screenshotFetch, screenshotConfig) {
  const f = fixture(t, { screenshotFetch, screenshotConfig });
  f.lead = (key, owner = f.seller, extra) => {
    const id = weComCustomerId(f.corp, key);
    f.customer(id, owner, { name: '客户', wecom: { externalId: key, corpId: f.corp, memberId: owner.name }, ...extra });
    return id;
  };
  f.upload = async (id, { who = f.seller, signal, files = [1], query = '?async=1', status = 202 } = {}) => {
    const { token } = f.sessions.issue(who.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: who.name });
    const url = new URL('/sales/m-api/' + path(id) + query, 'https://offline.example');
    const form = new FormData();
    for (const byte of files) {
      const image = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([byte])]);
      form.append('images', new Blob([image]), 'test.png');
    }
    const res = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + token }, body: form, signal,
    }));
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return result;
  };
  return f;
}

test('后台截图 202 与页面断开互不影响，换会话恢复原始行号和图序，确认后只入档一次', async t => {
  const gate = Promise.withResolvers();
  let modelSignal;
  const f = setup(t, (_, { signal }) => { modelSignal = signal; return gate.promise; });
  const id = f.lead('reload'), client = new AbortController();
  const result = await f.upload(id, { signal: client.signal, files: [1, 1, 2] });
  const { pendingBatchId } = result;
  assert.deepEqual(result, { status: 'recognizing', pendingBatchId, phase: 'queued',
    progress: { completed: 0, total: 2 }, duplicateImages: [1] });
  client.abort();
  await until(() => modelSignal);
  assert.equal(modelSignal.aborted, false);
  assert.deepEqual(drafts(f), []);
  const tray = () => f.http('screenshot-jobs').then(r => r.items);
  const [running] = await tray();
  assert.equal(running.phase, 'running');
  assert.equal(running.customerId, id);
  assert.equal(running.customerName, '客户');
  assert.equal(running.sameBinding, true);
  assert.equal((await f.http(path(id) + '/pending')).items[0].phase, 'running');
  await f.http(path(id) + '/confirm', { body: { pendingBatchId }, status: 404 });
  f.storage.updateCustomer(id, row => ({ ...row, name: '新姓名' }));
  gate.resolve(success([{ direction: 'incoming', content: '第一张', imageIndex: 0 },
    { direction: 'outgoing', content: '第三张', imageIndex: 1 }]));
  await until(() => drafts(f).length === 1);
  const [summary] = await tray();
  assert.equal(summary.status, 'pending_confirmation');
  assert.deepEqual(summary.progress, { total: 2, completed: 2 });
  assert.equal('messages' in summary, false);
  const { items: [draft] } = await f.http(path(id) + '/pending');
  assert.equal(draft.pendingBatchId, pendingBatchId);
  assert.equal(draft.mismatchReason, 'title_mismatch');
  assert.equal(draft.customerName, '新姓名');
  assert.equal(draft.confirmationSchema, 2);
  assert.deepEqual(draft.duplicateImages, [1]);
  assert.deepEqual(draft.messages.map(m => [m.index, m.imageIndex, m.content]), [[0, 0, '第一张'], [1, 2, '第三张']]);
  assert.doesNotMatch(JSON.stringify(draft), /mediaRef|imageSlot|sales-screenshots|tenantKey/);
  assert.deepEqual((await f.http('customers/' + id + '/evidence')).messages, []);
  const body = { pendingBatchId, confirmationSchema: 2, messages: [{ sourceIndex: 1, direction: 'outgoing',
    content: '调整后', occurredAt: draft.messages[1].occurredAt }] };
  const saved = await f.http(path(id) + '/confirm', { body });
  assert.equal(saved.insertedCount, 1);
  assert.equal((await f.http(path(id) + '/confirm', { body })).replayed, true);
  assert.match(f.storage.read(db => db.prepare('SELECT media_ref FROM evidence_messages').get().media_ref), /\/2.png$/);
  assert.deepEqual(await tray(), []);
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
  const [receipt] = receipts(f);
  assert.equal(receipt.state, 'success');
  const metric = receipt.screenshot;
  assert.deepEqual([metric.attempt, metric.imageCount, metric.imageBytes], [1, 2, 18]);
  assert.ok(metric.outputChars > 0 && metric.headersMs >= 0 && metric.durationMs >= metric.headersMs);
  assert.doesNotMatch(JSON.stringify(receipt), /第一张|第三张|base64|Bearer/);
});

test('跨销售公平调度、全局与个人上限，排队和运行中可放弃，迟到结果不写回', async t => {
  const calls = [];
  const f = setup(t, (_, { signal, body }) => {
    const bytes = JSON.parse(body).messages[0].content[1].image_url.url.split(',')[1];
    const gate = Promise.withResolvers();
    calls.push({ signal, gate, byte: Buffer.from(bytes, 'base64').at(-1) });
    return gate.promise;
  }, { concurrency: 2, perPersonConcurrency: 1, queueLimit: 4, perPersonQueueLimit: 3 });
  const a = f.lead('a'), b = f.lead('b'), c = f.lead('c'), other = f.lead('other', f.manager);
  const first = await f.upload(a);
  const second = await f.upload(b, { files: [2] });
  const third = await f.upload(c, { files: [3] });
  assert.equal((await f.upload(c, { status: 429 })).code, 'SCREENSHOT_QUEUE_FULL');
  await f.upload(other, { who: f.manager, files: [4] });
  await until(() => calls.length === 2);
  assert.deepEqual(calls.map(c => c.byte), [1, 4]);
  assert.equal((await f.upload(other, { who: f.manager, status: 429 })).code, 'SCREENSHOT_QUEUE_FULL');
  assert.equal((await f.http('screenshot-jobs')).items.length, 3);
  assert.equal((await f.http('screenshot-jobs', { who: f.manager })).items.length, 1);
  assert.equal((await f.http(path(a) + '/pending', { who: f.manager, status: 403 })).code, 'READ_ONLY');
  const discard = (id, batch, status = 200) => f.http(path(id) + '/discard', { status, body: { pendingBatchId: batch.pendingBatchId } });
  await discard(a, third, 403);
  await discard(c, third);
  await discard(a, first);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(existsSync(dir(f, first.pendingBatchId)), false);
  assert.equal(existsSync(dir(f, third.pendingBatchId)), false);
  calls[0].gate.resolve(success());
  await until(() => calls.length === 3);
  assert.equal(calls[2].byte, 2);
  calls[1].gate.resolve(success());
  calls[2].gate.resolve(success());
  await until(() => drafts(f).length === 2);
  assert.equal(drafts(f).some(d => d.batch_id === first.pendingBatchId), false);
  await discard(b, second);
  assert.equal(existsSync(dir(f, second.pendingBatchId)), false);
  assert.equal(calls.length, 3);
});

test('停服中断的运行批次和未开始的排队批次在 Core 再启动后自动恢复', async t => {
  let calls = 0;
  const f = setup(t, () => ++calls === 1 ? new Promise(() => {}) : success(), { concurrency: 1 });
  const id = f.lead('restart');
  const a = await f.upload(id), b = await f.upload(id);
  await until(() => calls === 1);
  await f.core.stop();
  assert.equal(job(f, a.pendingBatchId).state, 'running');
  assert.equal(job(f, b.pendingBatchId).state, 'queued');
  assert.doesNotMatch(job(f, b.pendingBatchId).input_json, /dsh_m_|tokenHash|apiKey|base64|assertCurrent/);
  await f.core.start();
  await until(() => drafts(f).length === 2);
  assert.deepEqual(drafts(f).map(d => d.batch_id).sort(), [a.pendingBatchId, b.pendingBatchId].sort());
  assert.equal(calls, 3);
  assert.equal(receipts(f).filter(r => r.state === 'cancelled').length, 1);
});

test('排队客户易主、执行中客户跨租户、销售撤权、解绑均作废任务，禁止外发或写回', async t => {
  for (const action of ['transfer', 'tenant', 'sales', 'unbind']) {
    const gate = Promise.withResolvers();
    let calls = 0;
    const f = setup(t, () => { calls++; return gate.promise; }, { concurrency: 1 });
    const a = f.lead('first'), b = f.lead('next');
    const first = await f.upload(a), second = await f.upload(b);
    await until(() => calls === 1);
    if (action === 'transfer') {
      for (const id of [a, b]) f.storage.updateCustomer(id, row => ({ ...row, owner: { id: f.manager.id } }));
      assert.deepEqual((await f.http('screenshot-jobs')).items, []);
      assert.deepEqual((await f.http(path(a) + '/pending', { who: f.manager })).items, []);
    } else if (action === 'tenant') {
      for (const id of [a, b]) f.storage.updateCustomer(id, row => ({ ...row, tenantKey: 'foreign' }));
      await f.http(path(a) + '/pending', { status: 404 });
    } else if (action === 'sales') {
      f.write(db => db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.seller.id));
    } else {
      f.write(db => db.prepare("UPDATE employee_wecom_accounts SET status='unbound' WHERE employee_id=?").run(f.seller.id));
    }
    gate.resolve(success());
    await until(() => !job(f, second.pendingBatchId) && !existsSync(dir(f, second.pendingBatchId)));
    assert.equal(existsSync(dir(f, first.pendingBatchId)), false, action);
    assert.equal(calls, 1, action);
    assert.deepEqual(drafts(f), [], action);
  }
});

test('429 和 5xx 分次退避并可恢复，重试不占并发，每次尝试计费且不清零已有熔断计数', async t => {
  const f = setup(t, () => {
    const n = receipts(f).length;
    if (n === 1) return new Response('', { status: 429, headers: { 'retry-after': '3' } });
    if (n === 3) return new Response('', { status: 503 });
    return success();
  }, { concurrency: 1 });
  f.storage.doc('model-usage').set('circuit', { failures: 4 });
  const id = f.lead('retry');
  const { pendingBatchId: key } = await f.upload(id);
  const retry = n => job(f, key)?.state === 'queued' && job(f, key).attempts === n;
  await until(() => retry(1));
  assert.equal(job(f, key).available_at - f.now(), 3000);
  const [item] = (await f.http(path(id) + '/pending')).items;
  assert.equal(item.phase, 'retrying');
  assert.equal(Date.parse(item.retryAt), f.now() + 3000);
  await f.upload(f.lead('free'));
  await until(() => drafts(f).length === 1);
  assert.ok(retry(1));
  f.advance(3000);
  await until(() => retry(2));
  assert.equal(job(f, key).available_at - f.now(), 2000);
  f.advance(2000);
  await until(() => drafts(f).length === 2);
  const all = receipts(f);
  assert.deepEqual(all.map(r => r.screenshot.attempt).sort(), [1, 1, 2, 3]);
  assert.deepEqual(all.map(r => r.status).sort(), [200, 200, 429, 503]);
  assert.equal(f.storage.doc('model-usage').get(all[0].date), 4);
  assert.deepEqual(f.storage.doc('model-usage').get('circuit'), { failures: 4 });
  const [day] = f.storage.read(screenshotDaily);
  assert.deepEqual([day.calls, day.retries, day.images, day.bytes, day.success, day.failed], [4, 2, 4, 36, 2, 2]);
  assert.deepEqual(day.failures, { 'HTTP 429': 1, 'HTTP 503': 1 });
  assert.ok(day.successP50Ms >= 0 && day.successP90Ms >= day.successP50Ms);
});

test('后台超时最多三次，失败仅客户页可见，失败后能放弃', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 60_000 ? 10 : ms));
  const f = setup(t, () => new Promise(() => {}));
  const id = f.lead('timeout');
  const { pendingBatchId } = await f.upload(id);
  const state = () => job(f, pendingBatchId);
  for (const n of [1, 2]) {
    await until(() => state()?.state === 'queued' && state().attempts === n);
    f.advance(3000);
  }
  await until(() => state()?.state === 'failed' && !existsSync(dir(f, pendingBatchId)));
  const [failed] = (await f.http(path(id) + '/pending')).items;
  assert.deepEqual([failed.status, failed.code, failed.attempts], ['failed', 'VLM_TIMEOUT', 3]);
  assert.deepEqual((await f.http('screenshot-jobs')).items, []);
  assert.deepEqual(receipts(f).map(r => r.failureKind), ['timeout', 'timeout', 'timeout']);
  assert.equal(f.storage.read(screenshotDaily)[0].successP50Ms, null);
  await f.http(path(id) + '/discard', { body: { pendingBatchId } });
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
});

test('识别格式、空消息和永久 HTTP 错误不重试，连续失败也不熔断其他模型', async t => {
  const responses = [
    success([]), success([{ content: 4 }]), new Response('invalid'),
    Response.json({ choices: [{ message: { content: '{bad' } }] }),
    ...Array.from({ length: 5 }, () => new Response('private', { status: 402 })),
  ];
  const f = setup(t, () => responses.shift(), { concurrency: 1 });
  const id = f.lead('bad');
  for (let i = 0; i < 9; i++) await f.upload(id);
  const failures = () => f.storage.read(db => db.prepare("SELECT * FROM screenshot_jobs WHERE state='failed'").all());
  await until(() => failures().length === 9);
  assert.ok(failures().every(row => row.attempts === 1));
  assert.equal(failures().filter(row => row.error_code === 'EMPTY_EXTRACTION').length, 2);
  assert.equal(failures().filter(row => row.error_code === 'AI_OUTPUT_INVALID').length, 1);
  assert.equal(receipts(f).length, 9);
  assert.ok(receipts(f).every(r => r.state === 'failed'));
  assert.ok(!f.storage.doc('model-usage').get('circuit')?.pausedUntil);
  assert.deepEqual(drafts(f), []);
  f.advance(86_400_001);
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
});

test('原会话过期仍能完成，同一销售的其他有效绑定只见摘要，勿扰客户确认不触发军师', async t => {
  const gate = Promise.withResolvers();
  const f = setup(t, () => gate.promise);
  const id = f.lead('second-binding');
  f.storage.updateCustomer(id, row => ({ ...row, crmV2: { ...row.crmV2, contactRestricted: true } }));
  f.directory.bind(f.seller.id, { corpId: f.corp, userId: 'second', name: '二号' });
  const { pendingBatchId } = await f.upload(id);
  await until(() => job(f, pendingBatchId).state === 'running');
  f.advance(13 * 3600_000);
  gate.resolve(success());
  await until(() => drafts(f).length === 1);
  const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: 'second' });
  async function otherBinding(route, post = false) {
    const url = new URL('/sales/m-api/' + route, 'https://offline.example');
    return f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(post && { method: 'POST', body: JSON.stringify({ pendingBatchId }) }),
    }));
  }
  const { items: [summary] } = await (await otherBinding('screenshot-jobs')).json();
  assert.equal(summary.sameBinding, false);
  assert.equal(summary.pendingBatchId, pendingBatchId);
  assert.deepEqual((await (await otherBinding(path(id) + '/pending')).json()).items, []);
  for (const suffix of ['/discard', '/confirm']) assert.equal((await otherBinding(path(id) + suffix, true)).status, 403);
  const result = await f.http(path(id) + '/confirm', { body: { pendingBatchId } });
  assert.equal(result.coachEligible, false);
});

test('旧同步上传与新页面共用并发，旧草稿可回读并按 24 小时过期，不允许越权查询', async t => {
  let calls = 0;
  const gate = Promise.withResolvers();
  const f = setup(t, () => ++calls === 1 ? gate.promise : success(), { concurrency: 1 });
  const id = f.lead('old');
  await f.upload(id);
  await until(() => calls === 1);
  const legacy = f.upload(id, { query: '', status: 200 });
  await until(() => f.storage.read(db => db.prepare('SELECT count(*) AS n FROM screenshot_jobs').get().n) === 2);
  assert.equal(calls, 1);
  gate.resolve(success());
  const old = await legacy;
  assert.equal(old.status, 'pending_confirmation');
  f.write(db => db.prepare('UPDATE pending_screenshot_batches SET upload_json=NULL WHERE batch_id=?').run(old.pendingBatchId));
  const list = await f.http(path(id) + '/pending');
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items.find(item => item.pendingBatchId === old.pendingBatchId).messages, old.messages);
  await f.http('screenshot-jobs', { who: f.boss, status: 403 });
  await f.http('screenshot-jobs?owner=any', { status: 400 });
  await f.upload(id, { query: '?async=0', status: 400 });
  await f.upload(id, { query: '?async=1&async=1', status: 400 });
  f.advance(86_400_000);
  assert.deepEqual((await f.http('screenshot-jobs')).items, []);
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
});
