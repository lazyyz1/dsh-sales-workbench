import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { maxRecordingBytes } from '../sales-inbox/recording-media.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { dailyInputs, dailyPreview, dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { dailyAccountDirectory, dailyAccountPreview } from '../sales-inbox/daily-accounts.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';

const root = '/sales/m-api/customers/';
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const second = Buffer.concat([png, Buffer.from('second')]);
// 1 s of mono, 8 kHz, 16-bit PCM silence.
const wav = Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000', 'hex'), Buffer.alloc(16000)]);

function customer(f, key, owner = f.seller) {
  const id = weComCustomerId(f.corp, key);
  f.customer(id, owner, { name: '客户', wecom: { externalId: key, corpId: f.corp, memberId: owner.name } });
  return id;
}
function token(f, who = f.seller) {
  return f.sessions.issue(who.id, who === f.boss ? { sessionKind: 'boss_feishu' }
    : { sessionKind: 'sales_wecom', corpId: f.corp, userId: who.name }).token;
}
function request(f, path, bearer, body, headers = {}) {
  const url = new URL(path, 'https://offline.example');
  return f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
    method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + bearer, ...headers }, body,
    ...(body instanceof ReadableStream && { duplex: 'half' }),
  }));
}
async function result(response, status) {
  const res = await response, json = await res.json();
  assert.equal(res.status, status, JSON.stringify(json));
  return json;
}
function recording(f, id, bearer, options = {}) {
  const query = new URLSearchParams({ extension: 'wav', ...options.query });
  return request(f, root + id + '/recordings?' + query, bearer, wav, { 'content-type': 'audio/wav', ...options.headers });
}
function screenshot(f, id, bearer, images, force = false) {
  const form = new FormData();
  if (force) form.append('forceRecognize', '1');
  for (const image of images) form.append('images', new Blob([image], { type: 'image/png' }), 'image.png');
  return result(request(f, root + id + '/screenshots', bearer, form), 200);
}
function screenshotFixture(t) {
  const counts = [];
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' }, screenshotFetch: (_url, init) => {
    const images = JSON.parse(init.body).messages[0].content.filter(part => part.type === 'image_url');
    counts.push(images.length);
    const messages = images.flatMap((_, imageIndex) => ['甲', '乙'].map(text => ({
      direction: 'incoming', imageIndex, content: text + imageIndex,
    })));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '客户', messages }) } }] });
  } });
  return { f, counts };
}
const confirm = (f, id, batch) => f.http('customers/' + id + '/screenshots/confirm', { body: { pendingBatchId: batch.pendingBatchId,
  ...(batch.highRisk && { highRiskConfirmed: true, riskVersion: batch.riskVersion, confirmationSchema: 2,
    messages: batch.messages.map(row => ({ ...row, sourceIndex: row.index })) }) } });

test('手机录音按原始字节落盘，跨通话时间重传返回原记录，只排队和入档一次', async t => {
  const f = fixture(t), id = customer(f, 'call'), bearer = token(f);
  const first = await result(recording(f, id, bearer), 202);
  const { recordingId } = first.recording;
  assert.deepEqual(first, { recording: { recordingId, state: 'queued', occurredAt: new Date(f.now()).toISOString(), duration: 1 },
    version: f.storage.getCustomer(id).version });
  const copy = await result(recording(f, id, bearer, { query: { occurredAt: new Date(f.now() - 10000).toISOString() } }), 200);
  assert.deepEqual(copy, first);
  const rows = f.core.recordings.rowsFor(f.storage.getCustomer(id).body);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].uploadedBy, rows[0].businessOwner], [f.seller.id, f.seller.id]);
  const directory = join(f.folder, 'recordings', readdirSync(join(f.folder, 'recordings'))[0]);
  assert.deepEqual(readdirSync(directory), [rows[0].sha256]);
  assert.deepEqual(readFileSync(join(directory, rows[0].sha256)), wav);
  const task = f.core.recordings.claim();
  assert.equal(task.recordingId, recordingId);
  assert.equal(f.core.recordings.claim(), null);
  f.core.recordings.finish(task, '测试转写');
  const ready = await result(recording(f, id, bearer), 200);
  assert.equal(ready.recording.state, 'ready');
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) AS n FROM audio_transcript_versions').get().n), 1);
  const page = await result(request(f, root + id + '/evidence', bearer), 200);
  assert.deepEqual(page.recordings.map(item => item.recordingId), [recordingId]);
});

test('录音先判只读和越界，历史代管人到期前后均不能上传', async t => {
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' } }), id = customer(f, 'delegated', f.manager);
  const bearer = token(f);
  assert.equal((await result(recording(f, 'absent', bearer), 404)).code, 'CUSTOMER_NOT_FOUND');
  assert.equal((await result(recording(f, id, token(f, f.boss)), 403)).code, 'READ_ONLY');
  assert.equal((await result(recording(f, id, bearer), 403)).code, 'READ_ONLY');
  f.legacyDeputy(f.corp, 'supervisor', f.seller.id);
  for (const ms of [0, 60000]) {
    f.advance(ms);
    const denied = await result(recording(f, id, bearer), 403);
    assert.deepEqual([denied.code, denied.access.actions.uploadRecording], ['READ_ONLY', false]);
    assert.deepEqual(f.core.recordings.rowsFor(f.storage.getCustomer(id).body), []);
  }
});

test('100 MiB 上限；滑动一分钟 6 次按人合计，切换会话和客户仍限流', async t => {
  const f = fixture(t), id = customer(f, 'limit'), other = customer(f, 'limit2');
  assert.equal(maxRecordingBytes, 100 * 1024 * 1024);
  const oversized = (id, bearer) => recording(f, id, bearer, { headers: { 'content-length': String(maxRecordingBytes + 1) } });
  for (let index = 0; index < 6; index++) {
    await result(oversized(index % 2 ? id : other, token(f)), 413);
    f.advance(1000);
  }
  assert.equal((await result(oversized(other, token(f)), 429)).code, 'RATE_LIMITED');
  f.advance(53999);
  await result(oversized(id, token(f)), 429);
  f.advance(1);
  await result(oversized(id, token(f)), 413);
  const block = Buffer.alloc(1024 * 1024);
  wav.copy(block);
  let sent = 0;
  const stream = new ReadableStream({ pull(controller) {
    if (sent === maxRecordingBytes) { controller.enqueue(block.subarray(0, 1)); controller.close(); }
    else { controller.enqueue(block); sent += block.length; }
  } });
  f.advance(60000);
  await result(request(f, root + id + '/recordings?extension=wav', token(f), stream, { 'content-type': 'audio/wav' }), 413);
  assert.equal(f.core.recordings.claim(), null);
});

test('接收音频期间转交客户，提交前重新验权并清理暂存文件', async t => {
  const f = fixture(t), id = customer(f, 'transfer'), bearer = token(f);
  let start;
  const stream = new ReadableStream({ start(controller) { start = controller; } });
  const pending = request(f, root + id + '/recordings?extension=wav', bearer, stream, { 'content-type': 'audio/wav' });
  f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: f.manager.id } }));
  start.enqueue(wav);
  start.close();
  assert.equal((await result(pending, 403)).code, 'READ_ONLY');
  assert.equal(f.core.recordings.claim(), null);
  assert.deepEqual(f.core.recordings.rowsFor(f.storage.getCustomer(id).body), []);
  const base = join(f.folder, 'recordings');
  for (const dir of readdirSync(base)) assert.deepEqual(readdirSync(join(base, dir)), []);
});

test('有效沟通按人、企微号和看板一致，22 点切日，按客户每天去重', async t => {
  const { f } = screenshotFixture(t), { seller, storage, accounts } = f;
  const today = '2026-12-10', tomorrow = '2026-12-11', tenant = 'tenant';
  const board = dates => collectSalesBoardV2Signals({ storage, accounts, tenantKey: tenant, at: f.now(), dates,
    allowedPersonIds: [seller.id], scoped: () => true, reviewAllowed: false });
  function check(date, count, calls = 0) {
    const leads = storage.listCustomers().map(row => row.body), window = dailyWindow(date);
    const data = storage.read(db => ({ date, today, window, leads, people: [seller], rosterStart: window.start - 29 * 86400000,
      directory: dailyAccountDirectory(db, tenant, f.corp), ...dailyInputs(db, tenant, window.start, window.end) }));
    for (const report of [dailyPreview(data), dailyAccountPreview(data)]) {
      assert.equal(report.totals.communicationConfirmed, count);
      assert.equal(report.rows[0]?.communicationConfirmed ?? 0, count);
      assert.equal(report.totals.phoneCalls, calls);
    }
    const signals = board([date]);
    assert.deepEqual([signals.effectiveComm, signals.bySales[0].effectiveComm, signals.byWecomAccount[0].effectiveComm],
      [count, count, count]);
    return signals;
  }
  const photo = customer(f, 'photo'), bearer = token(f);
  await confirm(f, photo, await screenshot(f, photo, bearer, [png]));
  assert.equal(check(today, 1).uploadWeekDone, 1);
  const note = (id, body) => f.http('customers/' + id + '/quick-note', {
    body: { text: '', version: storage.getCustomer(id).version, ...body } });
  await note(photo, { text: '已发消息' });
  await note(photo, { quickTags: ['未接通'] });
  check(today, 1);
  const { pendingBatchId } = await screenshot(f, photo, bearer, [second]);
  await f.http('customers/' + photo + '/screenshots/confirm', { body: { pendingBatchId, painPoint: true } });
  check(today, 1);
  const pain = customer(f, 'pain'), phone = customer(f, 'phone'), call = customer(f, 'call');
  await note(pain, { quickTags: ['挖出痛点'] });
  check(today, 2);
  await note(phone, { action: 'connected' });
  await note(phone, { quickTags: ['已接通', '挖出痛点'] });
  check(today, 3);
  const occurredAt = '2026-12-09T02:00:00Z', uploadedAt = new Date(f.now()).toISOString();
  for (const id of [call, phone]) {
    f.write(db => db.prepare('INSERT INTO phone_recordings VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, id, tenant, 'fixture', occurredAt, JSON.stringify({ occurredAt, uploadedAt, uploadedBy: seller.id })));
  }
  check(today, 4, 2);
  f.write(db => db.prepare("UPDATE phone_recordings SET body=json_set(body,'$.revokedAt',?) WHERE customer_id=?")
    .run(new Date(f.now()).toISOString(), call));
  check(today, 3, 1);
  f.advance(Date.parse('2026-12-10T21:59:00+08:00') - f.now());
  await note(call, { action: 'connected' });
  check(tomorrow, 0);
  f.advance(120000);
  await note(call, { quickTags: ['挖出痛点'] });
  check(today, 4, 1);
  check(tomorrow, 1);
  assert.equal(board([today, tomorrow]).effectiveComm, 5);
});

test('C03 确认回执只按新增客户发言、当前军师权限和勿扰状态给出资格，纯重复仍有版本', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'receipt'), bearer = token(f);
  const first = await screenshot(f, id, bearer, [png]);
  assert.equal(first.confirmationSchema, 2);
  assert.deepEqual(first.messages.map(row => row.index), first.messages.map((_, i) => i));
  const saved = await confirm(f, id, first);
  assert.deepEqual(saved, { status: 'committed', batchId: first.pendingBatchId, customerId: id,
    insertedCount: 2, dedupedCount: 0, dedupSkippedCount: 0, customerVersion: f.storage.getCustomer(id).version,
    coachEligible: true });
  const repeat = await confirm(f, id, await screenshot(f, id, bearer, [png], true));
  assert.deepEqual(repeat, { ...saved, batchId: repeat.batchId, insertedCount: 0, dedupedCount: 2, dedupSkippedCount: 2,
    customerVersion: f.storage.getCustomer(id).version, coachEligible: false });
  const edit = await screenshot(f, id, bearer, [png], true);
  const mixed = await f.http('customers/' + id + '/screenshots/confirm', { body: {
    pendingBatchId: edit.pendingBatchId, confirmationSchema: 2,
    messages: edit.messages.map((row, sourceIndex) => ({ ...row, sourceIndex, direction: sourceIndex ? 'outgoing' : 'incoming' })),
  } });
  assert.deepEqual([mixed.insertedCount, mixed.dedupedCount, mixed.coachEligible], [1, 1, false]);
  for (const key of ['restricted', 'removed']) {
    const other = customer(f, key);
    const pending = await screenshot(f, other, bearer, [png]);
    f.storage.updateCustomer(other, lead => ({ ...lead,
      crmV2: { ...lead.crmV2, contactRestricted: key === 'restricted' },
      wecom: { ...lead.wecom, removed: key === 'removed' },
    }), { crmV2Written: true });
    const result = await confirm(f, other, pending);
    assert.deepEqual([result.insertedCount, result.coachEligible], [2, false]);
  }
});

test('C03 本批来信明确拒联时，CRM 勿扰标记尚未更新也不建议军师', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'stop'), bearer = token(f);
  const draft = await screenshot(f, id, bearer, [png]);
  const body = { pendingBatchId: draft.pendingBatchId, confirmationSchema: 2,
    messages: [{ ...draft.messages[0], sourceIndex: 0, content: '以后不要再联系我' }] };
  const saved = await f.http('customers/' + id + '/screenshots/confirm', { body });
  assert.equal(f.storage.getCustomer(id).body.crmV2.contactRestricted, false);
  assert.equal(saved.coachEligible, false);
});

test('C03 回读比较规范化行、行号、协议和痛点，客户后来变化不改第一次回执', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'replay'), bearer = token(f);
  const path = 'customers/' + id + '/screenshots/confirm';
  const { pendingBatchId } = await screenshot(f, id, bearer, [png, second]);
  const row = { sourceIndex: 2, direction: 'incoming', content: ' 报价 ', occurredAt: '2026-12-10T10:00:00+08:00' };
  const body = { pendingBatchId, confirmationSchema: 2, messages: [row] };
  const saved = await f.http(path, { body });
  assert.equal(saved.coachEligible, true);
  f.storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...lead.crmV2, contactRestricted: true } }), { crmV2Written: true });
  const version = f.storage.getCustomer(id).version;
  assert.notEqual(version, saved.customerVersion);
  const replay = await f.http(path, { body: { ...body, painPoint: false, messages: [
    { occurredAt: '2026-12-10T02:00:00.000Z', content: '报价', direction: 'incoming', sourceIndex: 2 },
  ] } });
  assert.deepEqual(replay, { ...saved, replayed: true });
  for (const change of [{ painPoint: true }, { confirmationSchema: undefined },
    { messages: [{ ...row, content: '新报价' }] }, { messages: [{ ...row, sourceIndex: 0 }] }]) {
    const error = await f.http(path, { body: { ...body, ...change }, status: 409 });
    assert.equal(error.code, 'ALREADY_RESOLVED');
  }
  assert.equal(f.storage.getCustomer(id).version, version);
});

test('截图确认只接受布尔痛点标记，同批只记一次，回执包含追加事件后的版本', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'pain'), bearer = token(f);
  const path = 'customers/' + id + '/screenshots/confirm';
  const { pendingBatchId } = await screenshot(f, id, bearer, [png]);
  await f.http(path, { body: { pendingBatchId, painPoint: 'true' }, status: 400 });
  f.advance(60000);
  const body = { pendingBatchId, painPoint: true };
  const result = await f.http(path, { body });
  const at = new Date(f.now()).toISOString();
  assert.deepEqual(await f.http(path, { body }), { ...result, replayed: true });
  const row = f.storage.getCustomer(id);
  assert.equal(result.customerVersion, row.version);
  const notes = row.body.events.filter(e => e.quickTags?.includes('挖出痛点'));
  assert.equal(notes.length, 1);
  const { id: eventId, ...event } = notes[0];
  assert.ok(eventId);
  assert.deepEqual(event, { type: 'follow', source: 'screenshot', sourceId: pendingBatchId, channel: '截图', workMemberId: 'seller',
    text: '截图确认：挖出痛点', quickTags: ['挖出痛点'], actor: f.seller.name, employeeId: f.seller.id,
    at, occurredAt: at, recordedAt: at, nextAt: '' });
  const plain = await screenshot(f, id, bearer, [second]);
  await f.http(path, { body: { pendingBatchId: plain.pendingBatchId, painPoint: false } });
  assert.equal(f.storage.getCustomer(id).body.events.filter(e => e.quickTags?.length).length, 1);
});

test('痛点事件写入失败回滚整批，原草稿可以重试，全部去重时仍能标记痛点', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'rollback'), bearer = token(f);
  const path = 'customers/' + id + '/screenshots/confirm';
  const { pendingBatchId } = await screenshot(f, id, bearer, [png]);
  const body = { pendingBatchId, painPoint: true };
  const before = f.storage.getCustomer(id);
  f.write(db => db.exec(`CREATE TRIGGER reject_pain AFTER UPDATE ON customers
    WHEN NEW.body->>'$.events[0].text'='截图确认：挖出痛点'
    BEGIN SELECT RAISE(ABORT, 'pain failed'); END`));
  await f.http(path, { body, status: 500 });
  assert.deepEqual(f.storage.getCustomer(id), before);
  assert.deepEqual((await f.http('customers/' + id + '/evidence')).messages, []);
  f.write(db => db.exec('DROP TRIGGER reject_pain'));
  const saved = await f.http(path, { body });
  assert.equal(saved.insertedCount, 2);
  const duplicate = await screenshot(f, id, bearer, [png], true);
  const again = await f.http(path, { body: { pendingBatchId: duplicate.pendingBatchId, painPoint: true } });
  const row = f.storage.getCustomer(id);
  assert.deepEqual([again.insertedCount, again.customerVersion], [0, row.version]);
  assert.deepEqual(row.body.events.filter(e => e.quickTags?.includes('挖出痛点')).map(e => e.sourceId),
    [duplicate.pendingBatchId, pendingBatchId]);
  assert.equal(row.body.events.filter(e => e.type === 'touch').length, 1);
});

test('批内按字节去重、保留原序号；已确认批次才提示跨批重复，客户和撤销隔离', async t => {
  const { f, counts } = screenshotFixture(t), id = customer(f, 'photos'), other = customer(f, 'other'), bearer = token(f);
  const first = await screenshot(f, id, bearer, [png, png, second, png, second]);
  assert.deepEqual(counts, [1, 1]);
  assert.deepEqual(first.duplicateImages, [1, 3, 4]);
  assert.deepEqual(first.messages.map(m => m.imageIndex), [0, 0, 2, 2]);
  assert.equal(first.alreadyUploaded, false);
  const images = join(f.folder, 'sales-screenshots', 'screenshot-' + first.pendingBatchId);
  assert.deepEqual(readdirSync(images), ['1.png', '2.png']);
  const before = await screenshot(f, id, bearer, [png], true);
  assert.equal(before.alreadyUploaded, false);
  const receipt = await confirm(f, id, first);
  assert.deepEqual([receipt.insertedCount, receipt.dedupSkippedCount], [4, 0]);
  // Simulate a pre-upgrade receipt. Its retained original can supply the missing digest.
  f.write(db => db.prepare('UPDATE pending_screenshot_batches SET image_hashes_json=NULL WHERE batch_id=?').run(first.pendingBatchId));
  const mixed = await screenshot(f, id, bearer, [png, Buffer.concat([png, Buffer.from('new')])], true);
  assert.equal(mixed.alreadyUploaded, true);
  assert.deepEqual(mixed.messages.map(m => !!m.alreadyUploaded), [true, true, false, false]);
  assert.equal((await screenshot(f, other, bearer, [png])).alreadyUploaded, false);
  const duplicate = await confirm(f, id, before);
  assert.deepEqual([duplicate.insertedCount, duplicate.dedupedCount, duplicate.dedupSkippedCount], [0, 2, 2]);
  f.write(db => db.prepare('UPDATE confirmed_screenshot_batches SET revoked_at=? WHERE customer_id=?').run(f.now(), id));
  assert.equal((await screenshot(f, id, bearer, [png], true)).alreadyUploaded, false);
});

test('R2 复用旧消息时，手机详情与证据列表的签名链接都能读取新图', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'replacement'), seller = token(f);
  const first = await confirm(f, id, await screenshot(f, id, seller, [png]));
  unlinkSync(join(f.folder, 'sales-screenshots', 'screenshot-' + first.batchId, '1.png'));
  const latest = await confirm(f, id, await screenshot(f, id, seller, [second]));
  assert.equal(latest.insertedCount, 0);
  const viewer = token(f, f.boss), path = root + id;
  const page = await result(request(f, path + '/evidence', viewer), 200);
  const detail = await result(request(f, path, viewer), 200);
  const link = page.messages[0].imageUrl;
  assert.equal(page.messages[0].mediaRef, null);
  assert.deepEqual(detail.customer.events.filter(e => e.type === '截图').map(e => e.imageUrl), [link, link]);
  const response = await request(f, link, viewer);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), second);
});

test('详情和证据原图绑定当前票据与客户，打开时复查授权和批次，审计去重，清理后 410', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'photo'), other = customer(f, 'else');
  const seller = token(f), viewer = token(f, f.boss), path = root + id;
  const batch = await screenshot(f, id, seller, [png]);
  await confirm(f, id, batch);
  const detail = await result(request(f, path, viewer), 200);
  const page = await result(request(f, path + '/evidence', viewer), 200);
  const link = page.messages[0].imageUrl;
  assert.ok(link);
  assert.equal(detail.customer.events.filter(m => m.type === 'touch').length, 1);
  assert.deepEqual(detail.customer.events.filter(m => m.type !== 'touch').map(m => m.imageUrl), [link, link]);
  assert.deepEqual(page.messages.map(m => m.imageUrl), [link, link]);
  assert.equal(page.latestActive.imageUrl, link);
  const url = new URL(link, 'https://offline.example'), ref = url.searchParams.get('ref');
  assert.equal(Number(url.searchParams.get('expires')), f.now() + 300000);
  await result(request(f, link, token(f, f.boss)), 403);
  await result(request(f, link.replace(id, other), viewer), 403);
  for (const invalid of [ref + '0', '../sample.png']) {
    const changed = new URL(url);
    changed.searchParams.set('ref', invalid);
    assert.equal((await result(request(f, changed, viewer), 403)).code, 'MEDIA_LINK_INVALID');
  }
  // Even a server-issued URL cannot grant access to a ref owned by a different batch/customer.
  const foreign = await screenshot(f, other, seller, [png]);
  await confirm(f, other, foreign);
  const wrongRef = 'screenshot-' + foreign.pendingBatchId + '/1.png';
  f.write(db => db.prepare('UPDATE evidence_messages SET media_ref=? WHERE customer_id=?').run(wrongRef, id));
  const wrong = await result(request(f, path + '/evidence', viewer), 200);
  await result(request(f, wrong.messages[0].imageUrl, viewer), 404);
  f.write(db => db.prepare('UPDATE evidence_messages SET media_ref=? WHERE customer_id=?').run(ref, id));
  const proxy = createWorkbenchProxy('http://127.0.0.1:3093', 'x'.repeat(32), (target, init) =>
    f.core.routes.get(routeFor(target.pathname).path)(new Request(target, init)));
  for (let i = 0; i < 2; i++) {
    const media = await proxy(routeFor(url.pathname), new Request(url, { headers: { authorization: 'Bearer ' + viewer } }));
    assert.equal(media.status, 200);
    assert.deepEqual(['content-type', 'cache-control', 'x-content-type-options'].map(n => media.headers.get(n)),
      ['image/png', 'private, no-store', 'nosniff']);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), png);
  }
  const audit = await f.http('view-audit', { who: f.admin });
  assert.deepEqual(audit.items.filter(r => r.resourceType === 'screenshot').map(r => [r.viewerId, r.resourceId]), [[f.boss.id, ref]]);
  f.advance(300000);
  assert.equal((await result(request(f, link, viewer), 403)).code, 'MEDIA_LINK_INVALID');
  const fresh = (await result(request(f, path + '/evidence', viewer), 200)).messages[0].imageUrl;
  const sellerUrl = (await result(request(f, path + '/evidence', seller), 200)).messages[0].imageUrl;
  f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: f.manager.id } }));
  const transferred = await request(f, sellerUrl, seller);
  assert.equal(transferred.status, 200);
  assert.equal(transferred.headers.get('x-customer-read-only'), 'true');
  assert.deepEqual(Buffer.from(await transferred.arrayBuffer()), png);
  f.write(db => db.prepare('UPDATE confirmed_screenshot_batches SET revoked_at=? WHERE batch_id=?').run(f.now(), batch.pendingBatchId));
  await result(request(f, fresh, viewer), 404);
  f.write(db => db.prepare('UPDATE confirmed_screenshot_batches SET revoked_at=NULL WHERE batch_id=?').run(batch.pendingBatchId));
  unlinkSync(join(f.folder, 'sales-screenshots', ref));
  assert.equal((await result(request(f, fresh, viewer), 410)).code, 'MEDIA_EXPIRED');
});

test('本机销售网关经过插件代理上传音频和读取截图，保留原始字节、会话和缓存头', async t => {
  const { f } = screenshotFixture(t), id = customer(f, 'gateway'), bearer = token(f);
  const origin = new URL('https://offline.example');
  const proxy = createWorkbenchProxy('http://127.0.0.1:3093', 'x'.repeat(32), (target, init) =>
    f.core.routes.get(routeFor(target.pathname).path)(new Request(target, init)));
  const gateway = createSalesGateway({ readConfig: () => ({ origin }), fetchImpl: (target, init) =>
    proxy(routeFor(new URL(target).pathname), new Request(target, init)) });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => { gateway.close(resolve); gateway.closeAllConnections(); }));
  const send = (path, init = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: gateway.address().port, path, method: init.method,
      headers: { host: origin.host, authorization: 'Bearer ' + bearer, ...init.headers } },
    res => resolve(new Response(res, { status: res.statusCode, headers: res.headers })));
    req.once('error', reject);
    req.end(init.body);
  });
  await result(send(root + id + '/recordings?extension=wav', {
    method: 'POST', body: wav, headers: { origin: origin.origin, 'content-type': 'audio/wav' },
  }), 202);
  await confirm(f, id, await screenshot(f, id, bearer, [png]));
  const page = await result(send(root + id + '/evidence'), 200);
  const media = await send(page.messages[0].imageUrl);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('cache-control'), 'private, no-store');
  assert.equal(media.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(media.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), png);
});
