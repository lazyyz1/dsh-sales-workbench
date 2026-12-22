import { createDossierQueue } from '../sales-inbox/modules/dossier-queue.mjs';
import { openLocalWeComDatabase } from '../scripts/legacy-chat-db.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withReadProjection, withReadProjectionSync } from '../sales-inbox/store/projection.mjs';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { DEFAULT_LIMITS, MOBILE_ERROR_CODES as codes, computeActionBucket, weComCustomerId } from '../sales-inbox/modules/shared/contracts.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { createEvidenceStore, ensureEvidenceSchema, lastScreenshotCommit, readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createScreenshotService, detectImageMime, parseMultipartImages } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { screenshotMedia } from '../sales-inbox/modules/evidence-guard/screenshot-media.mjs';

const scope = { tenantKey: 'tenant-a', corpId: 'ww-a', customerId: weComCustomerId('ww-a', 'external-a') };
const otherId = weComCustomerId(scope.corpId, 'external-b');
const actor = { ...scope, personId: 'sales-a', bindingId: 'binding-a' };
const customer = { id: scope.customerId, name: '张三', remark: 'Anna Chen', externalId: 'external-a' };
const epoch = Date.UTC(2026, 10, 1);
const day = 86_400_000;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQ1sAAAAASUVORK5CYII=', 'base64');
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAwAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAHAQEBAAAAAAAAAAAAAAAAAAAFBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAQABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AI4Av4p//9k=', 'base64');
const upload = { ...actor, customer, files: [{ filename: '../../escape.png', buffer: png }] };
const parsed = (title, ...texts) => ({ chatPartnerTitle: title,
  messages: texts.map(content => ({ direction: 'incoming', content })) });
const isError = (status, code) => error =>
  error instanceof RequestError && error.status === status && (!code || error.code === code);
const tooLarge = isError(413, codes.PAYLOAD_TOO_LARGE);

function reviewed(draft) {
  return { pendingBatchId: draft.pendingBatchId, highRiskConfirmed: true, riskVersion: draft.riskVersion,
    confirmationSchema: 2, messages: draft.messages.map(row => ({ ...row, sourceIndex: row.index })) };
}

async function save(service, input = upload) {
  const draft = await service.upload({ ...input, forceRecognize: true });
  assert.equal(draft.status, 'pending_confirmation');
  return service.confirm({ ...actor, bindingId: input.bindingId, pendingBatchId: draft.pendingBatchId,
    ...(draft.highRisk && reviewed(draft)) });
}

function fixture(t, options = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const clock = { at: epoch };
  const now = () => clock.at;
  const evidenceStore = createEvidenceStore(db, { now });
  const service = createScreenshotService({ db, now, evidenceStore, assertCanWrite: () => true, parseWithVlm: () => parsed('张三', '你好'), ...options });
  return { db, now, clock, store: evidenceStore, service };
}

test('both actual keyset page queries seek in the time index at 10,000 rows and preserve tied timestamps', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  ensureEvidenceSchema(db);
  // Capture EXPLAIN for the statements and bindings actually executed by the store.
  const prepare = db.prepare.bind(db);
  const plans = new Map();
  db.prepare = query => {
    const stmt = prepare(query);
    if (query.startsWith('SELECT') && query.endsWith('ORDER BY occurred_at DESC, id DESC LIMIT ?')) {
      const all = stmt.all.bind(stmt);
      stmt.all = (...args) => {
        plans.set(query, prepare('EXPLAIN QUERY PLAN ' + query).all(...args).map(row => row.detail).join('\n'));
        return all(...args);
      };
    }
    return stmt;
  };
  const store = createEvidenceStore(db);
  db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at)
    SELECT printf('%05d',i), ?, ?, CASE WHEN i<=218 THEN ? ELSE ? END, 'incoming', 'text', 'wecom_archive',
      strftime('%Y-%m-%dT%H:%M:%fZ', 1700000000+i/5,'unixepoch'), '2026-01-01' FROM n`)
    .run(scope.tenantKey, scope.corpId, scope.customerId, otherId);
  const expected = Array.from({ length: 218 }, (_, i) => String(218 - i).padStart(5, '0'));
  assert.equal(store.listForCustomer({ ...scope, limit: 0 }).messages.length, 1);
  assert.equal(store.listForCustomer({ ...scope, limit: Infinity }).messages.length, DEFAULT_LIMITS.evidenceMaxPageSize);
  const first = store.listForCustomer({ ...scope, limit: 7 });
  const ids = first.messages.map(row => row.id);
  let cursor = first.nextCursor;
  const last = first.messages.at(-1);
  assert.deepEqual(JSON.parse(Buffer.from(cursor, 'base64url')), { occurredAt: last.occurredAt, id: last.id });
  store.appendMessages([{ ...scope, id: 'new', source: 'phone_asr', direction: 'outgoing', content: '新的录音', occurredAt: epoch }]);
  while (cursor) {
    const page = store.listForCustomer({ ...scope, cursor, limit: 7 });
    assert.equal(page.latestActive.id, 'new');
    assert.equal(page.coverage, 'covered');
    ids.push(...page.messages.map(row => row.id));
    cursor = page.nextCursor;
  }
  assert.deepEqual(ids, expected);
  assert.equal(plans.size, 2);
  for (const detail of plans.values()) {
    assert.match(detail, /SEARCH evidence_messages USING INDEX idx_ev_corp_cust_time/);
    assert.doesNotMatch(detail, /SCAN evidence_messages|TEMP B-TREE/);
  }
  for (const invalid of [{ tenantKey: '  ' }, { corpId: '/' }, { customerId: '' }, { cursor: 'invalid' }]) {
    assert.throws(() => store.listForCustomer({ ...scope, ...invalid }), isError(400));
  }
});

test('native revisions, replays, scope and revocation preserve the latest active evidence independently of the action bucket', t => {
  const { store } = fixture(t);
  const row = { ...scope, nativeId: 'recording', source: 'phone_asr', direction: 'incoming', content: '旧转写' };
  const append = (...rows) => store.appendMessages(rows);
  const list = () => store.listForCustomer(scope);
  assert.equal(append(row, row).deduped, 1);
  assert.equal(list().coverage, 'covered');
  const action = () => computeActionBucket({ crmV2: {}, firstContacted: true, latestEvidence: list().latestActive, nowMs: epoch, todayEndMs: epoch });
  assert.equal(action(), 'P2_WAITING');
  const revision = { ...row, version: 2, direction: 'outgoing', content: '修正转写' };
  assert.equal(append(revision, row, revision).inserted, 1);
  assert.deepEqual(list().messages.map(r => r.content), ['修正转写']);
  assert.equal(action(), 'P2_WAITING');
  assert.throws(() => append({ ...revision, version: 3, tenantKey: 'other' }), isError(403, codes.FORBIDDEN_SCOPE));
  assert.throws(() => append({ ...revision, version: 3 }, { ...row, customerId: '' }), isError(400));
  assert.equal(list().latestActive.version, 2);
  assert.equal(store.revokeByNativeId({ ...row, tenantKey: 'other' }), 0);
  assert.equal(store.revokeByNativeId(row), 1);
  assert.equal(append(revision).inserted, 0);
  assert.deepEqual(list(), { messages: [], nextCursor: null, coverage: 'none', latestActive: null });
});

const boundary = 'step5-boundary';
function multipart(files, field = i => 'image' + i) {
  const chunks = [Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="note"\r\n\r\nnote\r\n')];
  for (const [i, buffer] of files.entries()) {
    chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + field(i) +
      '"; filename="scan.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'), buffer, Buffer.from('\r\n'));
  }
  return Buffer.concat([...chunks, Buffer.from('--' + boundary + '--\r\n')]);
}
function request(body, extra = []) {
  const req = Readable.from([body.subarray(0, 6), body.subarray(6), ...extra]);
  req.headers = { 'content-type': 'multipart/form-data; boundary="' + boundary + '"', 'content-length': '1' };
  return req;
}

test('detects complete image signatures and parses multiple multipart files without trusting names or MIME headers', async () => {
  const marked = Buffer.concat([webp, Buffer.from('\r\n--' + boundary + '--inside-image')]);
  const types = ['image/jpeg', 'image/png', 'image/webp'];
  assert.deepEqual([jpeg, png, webp].map(detectImageMime), types);
  const bad = [Buffer.from('scan.jpg'), Buffer.from('<svg/>'), jpeg.subarray(0, 2), png.subarray(0, 7),
    webp.subarray(0, 11), Buffer.from('RIFF0000WAVE')];
  for (const bytes of bad) {
    assert.equal(detectImageMime(bytes), null);
    await assert.rejects(parseMultipartImages(request(multipart([bytes]))), isError(415));
  }
  const files = await parseMultipartImages(request(multipart([jpeg, png, marked])));
  assert.deepEqual(files.map(f => f.mimeType), types);
  assert.deepEqual(files.map(f => f.buffer), [jpeg, png, marked]);
  await assert.rejects(parseMultipartImages(request(multipart([]))), isError(400));
  await assert.rejects(parseMultipartImages(request(multipart([png])), { screenshotMimeTypes: ['image/jpeg'] }), isError(415));
  await assert.rejects(parseMultipartImages(request(multipart([png])), { screenshotMaxBytes: png.length - 1 }), tooLarge);
  await assert.rejects(parseMultipartImages(request(multipart(Array(10).fill(png)))), tooLarge);
  await assert.rejects(parseMultipartImages(request(multipart([png]).subarray(0, -12))), isError(400));
});

test('actual wire bytes including multipart framing allow exactly 64 MiB and reject one more byte', async () => {
  const maxFile = DEFAULT_LIMITS.screenshotMaxBytes;
  const build = files => multipart(files, n => n < 3 ? 'images' : 'segment.0.' + (n - 3) + '.4.' + ((n - 3) * 1900) + '.2000');
  const overhead = build(Array(7).fill(Buffer.alloc(0))).length;
  const sizes = [...Array(6).fill(maxFile), DEFAULT_LIMITS.screenshotRequestMaxBytes - 6 * maxFile - overhead];
  const body = build(sizes.map(size => {
    const bytes = Buffer.alloc(size);
    png.copy(bytes);
    return bytes;
  }));
  assert.equal(body.length, 64 * 1024 * 1024);
  const files = await parseMultipartImages(request(body));
  assert.deepEqual([...files, ...files[0].segments].map(file => file.buffer.length), sizes);
  await assert.rejects(parseMultipartImages(request(multipart([png, png, png, png])), {
    screenshotOriginalsMaxBytes: 3 * png.length,
  }), tooLarge);
  await assert.rejects(parseMultipartImages(request(body, [Buffer.alloc(1)])), tooLarge);
});

test('overlapping screenshots dedupe by normalized text, direction and customer across days only for contiguous short messages', async t => {
  const batches = [parsed('ＡＮＮＡ　ＣＨＥＮ', '你好', '预算 ３ 万', '下周见'), parsed('张三', '预算3万', ' 下周见 ', '周二联系')];
  const { service, store, clock } = fixture(t, { parseWithVlm: () => batches.shift() });
  assert.equal((await save(service)).insertedCount, 3);
  clock.at += 5 * day;
  // 三批是不同截图，避免命中相同图片字节的重传规则。
  const next = await save(service, { ...upload, files: [webp] });
  assert.equal(next.insertedCount, 1);
  assert.equal(next.dedupedCount, 2);
  assert.deepEqual(store.getConfirmedBatch({ ...actor, batchId: next.batchId }).map(r => r.content), ['预算 ３ 万', '下周见', '周二联系']);
  batches.push(parsed('张三', '预算3万', '周二联系'));
  const duplicate = await save(service, { ...upload, files: [jpeg] });
  assert.equal(duplicate.insertedCount, 2);
  const ids = batchId => store.getConfirmedBatch({ ...actor, batchId }).map(r => r.id);
  assert.notDeepEqual(ids(duplicate.batchId), [ids(next.batchId)[0], ids(next.batchId)[2]]);
  const row = { ...scope, direction: 'incoming', content: '下周见', source: 'screenshot_vlm' };
  const result = store.appendMessages([{ ...row, tenantKey: 'other' }, { ...row, customerId: otherId }, { ...row, direction: 'outgoing' }]);
  assert.equal(result.inserted, 3);
  assert.equal(store.listForCustomer(scope).messages.length, 7);
  clock.at += day + 1;
  assert.equal(store.appendMessages([row]).inserted, 1);
});

test('mismatch, missing title and same-name ambiguity stage evidence and require exact actor, binding and customer scope', async t => {
  let title = '另一位客户';
  const events = [];
  const { db, store, service } = fixture(t, {
    parseWithVlm: async () => {
      assert.equal(db.isTransaction, false);
      return parsed(title, '确认后才可见');
    },
    onCommitted(event) { events.push({ event, transaction: db.isTransaction, visible: store.getConfirmedBatch(event) }); },
  });
  const pending = await service.upload(upload);
  assert.equal(pending.status, 'pending_confirmation');
  assert.equal(pending.code, codes.SCREENSHOT_MISMATCH);
  assert.equal(pending.partnerTitle, title);
  assert.equal(pending.mismatchWarning, true);
  title = '张三';
  assert.equal((await service.upload({ ...upload, forceRecognize: true, customer: { ...customer, ambiguousName: true } })).mismatchReason, 'ambiguous_name');
  title = '　';
  assert.equal((await service.upload({ ...upload, forceRecognize: true })).mismatchReason, 'missing_title');
  const batchId = pending.pendingBatchId;
  await assert.rejects(service.confirm({ ...actor, pendingBatchId: batchId }), isError(409, 'HIGH_RISK_REVIEW_REQUIRED'));
  const input = { ...actor, ...reviewed(pending) };
  const others = [{ personId: 'another' }, { bindingId: '' }, { customerId: otherId }, { corpId: 'ww-b' }, { tenantKey: 'other' }];
  for (const change of others) await assert.rejects(service.confirm({ ...input, ...change }), isError(403, codes.FORBIDDEN_SCOPE));
  assert.equal(db.prepare('SELECT count(*) AS n FROM evidence_messages').get().n, 0);
  assert.equal(store.getConfirmedBatch({ ...actor, batchId }), null);
  await tick();
  assert.equal(events.length, 0);

  // Fail the final UPDATE after insertion. The first attempt must leave the batch retryable.
  db.exec("CREATE TRIGGER fail_confirm BEFORE UPDATE ON pending_screenshot_batches BEGIN SELECT RAISE(ABORT,'retry'); END");
  await assert.rejects(service.confirm(input), /retry/);
  assert.equal(store.listForCustomer(scope).latestActive, null);
  db.exec('DROP TRIGGER fail_confirm');
  const results = await Promise.allSettled([service.confirm(input), service.confirm(input)]);
  assert.deepEqual(results[0].value, { status: 'committed', insertedCount: 1, dedupedCount: 0, dedupSkippedCount: 0,
    batchId, customerId: scope.customerId, customerVersion: null, coachEligible: false });
  assert.deepEqual(results[1].value, { ...results[0].value, replayed: true });
  for (const change of others) await assert.rejects(service.confirm({ ...input, ...change }), isError(403, codes.FORBIDDEN_SCOPE));
  const receipt = db.prepare('SELECT payload_json FROM pending_screenshot_batches WHERE batch_id=?').get(batchId);
  const { requestHash, ...stored } = JSON.parse(receipt.payload_json);
  assert.match(requestHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(stored, { batchId, evidenceIds: store.getConfirmedBatch({ ...actor, batchId }).map(row => row.id),
    confirmedAt: epoch, receipt: results[0].value });
  for (const change of others.slice(2)) assert.equal(store.getConfirmedBatch({ ...actor, batchId, ...change }), null);
  await tick();
  assert.equal(events.length, 1);
  assert.equal(events[0].transaction, false);
  assert.deepEqual(events[0].visible.map(r => r.id), events[0].event.insertedIds);
  assert.equal(store.revokeByBatchId({ ...scope, batchId }), 1);
  assert.equal(store.getConfirmedBatch({ ...actor, batchId }), null);
});

test('delayed confirmation dedupes against an intervening upload and reports only inserted messages to the hook', async t => {
  const events = [];
  const batches = [parsed('其他', '同一条重叠的长消息', '补充'), parsed('张三', '同一条重叠的长消息')];
  const { store, clock, service } = fixture(t, { parseWithVlm: () => batches.shift(), onCommitted: e => events.push(e) });
  const pending = await service.upload(upload);
  clock.at += 1000;
  await save(service);
  clock.at += 1000;
  const result = await service.confirm({ ...actor, ...reviewed(pending) });
  assert.equal(result.insertedCount, 1);
  assert.equal(result.dedupedCount, 1);
  assert.equal(store.listForCustomer(scope).messages.length, 2);
  await tick();
  assert.deepEqual(events[1].messages.map(r => r.content), ['补充']);
  assert.deepEqual(events[1].messages.map(r => r.id), events[1].insertedIds);
});

test('VLM failure releases original files, while a rejected post-commit hook preserves committed evidence', async t => {
  const storageDir = await mkdtemp(join(tmpdir(), 'sales-step5-'));
  t.after(() => rm(storageDir, { recursive: true, force: true }));
  let fail = true;
  const warnings = t.mock.method(process, 'emitWarning', () => {});
  const { db, store, service } = fixture(t, { storageDir,
    parseWithVlm() {
      if (fail) throw new Error('VLM unavailable');
      return parsed('张三', '已提交');
    },
    onCommitted: async () => { throw new Error('hook unavailable'); },
  });
  await assert.rejects(service.upload(upload), /VLM unavailable/);
  assert.deepEqual(await readdir(storageDir), []);
  assert.equal(store.listForCustomer(scope).latestActive, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending_screenshot_batches').get().n, 0);
  fail = false;
  const saved = await save(service);
  await tick();
  assert.equal(warnings.mock.callCount(), 1);
  assert.equal(warnings.mock.calls[0].arguments[0].message, 'hook unavailable');
  assert.equal(store.listForCustomer(scope).latestActive.batchId, saved.batchId);
});

test('rate windows are per salesperson and independently configurable, upload rechecks file limits before VLM', async t => {
  let calls = 0;
  const { service, clock } = fixture(t, { rateLimits: { perMinute: 1, perDay: 2 },
    limits: { screenshotMaxBytes: png.length, screenshotMaxCount: 2, screenshotRequestMaxBytes: png.length + 1,
      screenshotMimeTypes: ['image/png'] },
    parseWithVlm: () => parsed('张三', String(++calls)) });
  for (const files of [[Buffer.concat([png, png])], [png, png], [png, png, png]]) {
    await assert.rejects(service.upload({ ...upload, files }), tooLarge);
  }
  await assert.rejects(service.upload({ ...upload, files: [webp] }), isError(415));
  await assert.rejects(service.upload({ ...upload, customer: { ...customer, externalId: 'wrong' } }), isError(403));
  assert.equal(calls, 0);
  await service.upload(upload);
  await assert.rejects(service.upload({ ...upload, bindingId: 'other' }), isError(429));
  await service.upload({ ...upload, personId: 'second' });
  clock.at += 60_000;
  await service.upload(upload);
  clock.at += 60_000;
  await assert.rejects(service.upload(upload), isError(429));
  clock.at = epoch + day;
  await service.upload(upload);
  assert.equal(calls, 3);
  for (const rateLimits of [0, null, { perMinute: 0, perDay: null }]) {
    const unlimited = fixture(t, { rateLimits }).service;
    for (let i = 0; i < 11; i++) await unlimited.upload(upload);
  }
});

test('pending expiry, original retention and post-commit callback are independent', async t => {
  const storageDir = await mkdtemp(join(tmpdir(), 'sales-step5-'));
  t.after(() => rm(storageDir, { recursive: true, force: true }));
  const events = [];
  let title = '';
  const { db, store, clock, service } = fixture(t, { storageDir, parseWithVlm: () => parsed(title, '原始截图'),
    onCommitted(event) {
      events.push({ inTransaction: db.isTransaction, visible: store.getConfirmedBatch(event) });
      return new Promise(() => {}); // An unfinished consumer cannot keep the upload waiting.
    } });
  const pending = await service.upload(upload);
  const path = join(storageDir, 'screenshot-' + pending.pendingBatchId, '1.png');
  assert.equal(Date.parse(pending.expiresAt), epoch + day);
  assert.deepEqual(await readFile(path), png);
  clock.at += day;
  await assert.rejects(service.confirm({ ...actor, pendingBatchId: pending.pendingBatchId }), isError(404));
  assert.deepEqual(await service.cleanupExpired(), { expiredBatches: 1, removedFiles: 0 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending_screenshot_batches').get().n, 0);
  clock.at = epoch + 29 * day;
  title = '张三';
  const saved = await save(service);
  await tick();
  assert.equal(events.length, 1);
  assert.equal(events[0].inTransaction, false);
  assert.equal(events[0].visible[0].batchId, saved.batchId);
  assert.deepEqual(await readFile(path), png);
  const unrelated = join(storageDir, 'keep.txt');
  await writeFile(unrelated, 'keep');
  clock.at = epoch + 30 * day + 1;
  assert.deepEqual(await service.cleanupExpired(), { expiredBatches: 0, removedFiles: 1 });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(storageDir, store.getConfirmedBatch({ ...actor, batchId: saved.batchId })[0].mediaRef)), png);
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  assert.equal((await service.cleanupExpired({ retentionDays: 0 })).removedFiles, 1);
  assert.deepEqual(store.getConfirmedBatch({ ...actor, batchId: saved.batchId }).map(row => row.content), ['原始截图']);
});

test('write authorization sees the normalized binding and current owner inside each transaction', async t => {
  let title = '张三', authorized = false, calls = 0;
  const actions = [];
  const { db, service, store } = fixture(t, {
    parseWithVlm() { calls++; return parsed(title, '消息'); },
    assertCanWrite(connection, identity, subject) {
      assert.equal(connection, db);
      assert.equal(connection.isTransaction, true);
      assert.equal(identity.bindingId, '17');
      assert.deepEqual(subject, { tenantId: scope.tenantKey, corpId: scope.corpId, customerId: scope.customerId, action: subject.action });
      actions.push(subject.action);
      return authorized;
    },
  });
  assert.throws(() => createScreenshotService({ db, evidenceStore: store }), isError(403));
  await assert.rejects(service.upload({ ...upload, bindingId: ' ' }), isError(403));
  await assert.rejects(service.upload({ ...upload, tenantId: 'other' }), isError(403));
  assert.equal(calls, 0);
  const input = { ...upload, bindingId: 17 };
  await assert.rejects(service.upload(input), isError(403));
  title = '同名';
  await assert.rejects(service.upload(input), isError(403));
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending_screenshot_batches').get().n, 0);
  authorized = true;
  const pending = await service.upload(input);
  authorized = false;
  await assert.rejects(service.confirm({ ...actor, bindingId: ' 17 ', pendingBatchId: pending.pendingBatchId }), isError(403));
  assert.equal(db.prepare('SELECT confirmed_at FROM pending_screenshot_batches').get().confirmed_at, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM confirmed_screenshot_batches').get().n, 0);
  assert.equal(store.listForCustomer(scope).latestActive, null);
  assert.deepEqual(actions, ['screenshot_upload', 'screenshot_upload', 'screenshot_upload', 'screenshot_reserve', 'screenshot_stage', 'screenshot_confirm']);
});

test('unbind or transfer while VLM is outstanding rolls back both matched and staged uploads', async t => {
  for (const title of ['张三', '未知']) {
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    const { db, service } = fixture(t, { async parseWithVlm() {
      started.resolve();
      await resume.promise;
      return parsed(title, '原始消息');
    }, assertCanWrite(connection) {
      if (!connection.prepare('SELECT 1 FROM ownership').get()) throw new Error('ownership changed');
    } });
    db.exec('CREATE TABLE ownership(id); INSERT INTO ownership VALUES(1)');
    const uploading = service.upload(upload);
    await started.promise;
    db.exec('DELETE FROM ownership');
    resume.resolve();
    await assert.rejects(uploading, isError(403));
    for (const table of ['evidence_messages', 'pending_screenshot_batches', 'confirmed_screenshot_batches']) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
  }
});

test('native tombstones survive reopening, higher revisions and legacy revocation migration', t => {
  const { db, store } = fixture(t);
  const row = { ...scope, source: 'wecom_archive', nativeId: 'message', content: 'body' };
  assert.throws(() => store.insertMessage({ ...row, tenantId: 'wrong' }), isError(403));
  store.revokeByNativeId({ tenantId: scope.tenantKey, corpId: scope.corpId, source: row.source, nativeId: row.nativeId, at: epoch });
  assert.deepEqual(createEvidenceStore(db).insertMessage(row), { inserted: false, revoked: true });
  const later = { ...row, nativeId: 'later' };
  store.insertMessage(later);
  store.upsertNativeMessage({ ...later, version: 2 });
  assert.equal(store.revokeByNativeId(later), 1);
  db.exec('DROP TABLE evidence_native_state');
  const upgraded = createEvidenceStore(db);
  assert.deepEqual(upgraded.upsertNativeMessage({ ...later, version: 3 }), { inserted: false, revoked: true });
  assert.equal(upgraded.listForCustomer(scope).latestActive, null);
  assert.equal(db.prepare('SELECT max_version FROM evidence_native_state WHERE native_id=?').get('later').max_version, 2);
});

test('screenshot timestamps use the business day, validate dates and fall back only for unknown times', async t => {
  const observed = '2026-11-01T02:15:00+08:00';
  const samples = [
    ['2026-10-31T14:30:15Z', '2026-10-31T14:30:15Z'], ['2026-10-30 12:01:07', '2026-10-30T12:01:07+08:00'],
    ['2026-10-30 12:01', '2026-10-30T12:01:00+08:00'], ['10-31 23:59', '2026-10-31T23:59:00+08:00'],
    ['01:15', '2026-11-01T01:15:00+08:00'], ['22:45', '2026-10-31T22:45:00+08:00'],
    [123456789, 123456789], ['2026-02-31 01:00', observed], ['未知', observed], ['25:00', observed],
  ];
  let sample;
  const { service, clock } = fixture(t, { parseWithVlm: () => ({ chatPartnerTitle: '张三',
    messages: [{ content: 'msg', approxTime: sample }] }) });
  clock.at = Date.parse(observed);
  for (const [input, expected] of samples) {
    sample = input;
    const { messages } = await service.upload({ ...upload, forceRecognize: true });
    assert.equal(messages[0].occurredAt, new Date(expected).toISOString());
  }
});

test('empty extractions cannot create staged or confirmed receipts', async t => {
  let result;
  const { service, db } = fixture(t, { parseWithVlm: () => result });
  for (result of [{ messages: [] }, parsed(customer.name), parsed('another', '  ')]) {
    await assert.rejects(service.upload(upload), { status: 422, code: 'EMPTY_EXTRACTION', message: '截图中未识别到有效聊天消息' });
  }
  for (const table of ['confirmed_screenshot_batches', 'pending_screenshot_batches', 'evidence_messages'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
  result = parsed(customer.name, '', '有效消息');
  assert.equal((await save(service)).insertedCount, 1);
});

test('daily image quota survives closing and reopening the database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sales-rate-'));
  let db, calls = 0;
  const open = () => {
    db = new DatabaseSync(join(dir, 'evidence.sqlite'));
    return createScreenshotService({ db, evidenceStore: createEvidenceStore(db), assertCanWrite: () => true,
      rateLimits: { perDay: 1 }, parseWithVlm() { calls++; return parsed(customer.name, '消息'); } });
  };
  try {
    assert.equal((await open().upload(upload)).status, 'pending_confirmation');
    db.close();
    await assert.rejects(open().upload(upload), { status: 429, code: 'RATE_LIMITED' });
    assert.equal(calls, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM screenshot_rate_usage').get().n, 2);
  } finally { db?.close(); await rm(dir, { recursive: true, force: true }); }
});

test('revoking either fully overlapping batch preserves evidence until the final reference is revoked', async t => {
  for (const ownerFirst of [false, true]) {
    const { db, store, service } = fixture(t, { parseWithVlm: () => parsed('张三', '这条消息长度正好') });
    db.exec('DROP INDEX idx_active_screenshot_batches; ALTER TABLE confirmed_screenshot_batches DROP COLUMN revoked_at');
    ensureEvidenceSchema(db);
    const a = await save(service), b = await save(service);
    assert.equal(b.dedupedCount, 1);
    const [first, last] = (ownerFirst ? [a,b] : [b,a]).map(({ batchId }) => ({ ...actor, batchId }));
    const initial = store.getConfirmedBatch(last);
    assert.equal(initial.length, 1);
    assert.equal(store.revokeBatch({ ...first, customerId: otherId }), 0);
    store.revokeBatch(first);
    assert.equal(store.getConfirmedBatch(first), null);
    assert.deepEqual(store.getConfirmedBatch(last), initial);
    assert.equal(store.revokeBatch(last), 1);
    assert.equal(store.getConfirmedBatch(last), null);
    assert.equal(store.listForCustomer(scope).latestActive, null);
  }
});

test('旧回执表可重复升级，匹配和不匹配草稿确认后写入上传员工和绑定', async t => {
  const { db, store, service } = fixture(t);
  db.exec('ALTER TABLE confirmed_screenshot_batches DROP COLUMN person_id');
  db.exec('ALTER TABLE confirmed_screenshot_batches DROP COLUMN binding_id');
  ensureEvidenceSchema(db);
  ensureEvidenceSchema(db);
  const first = await save(service);
  const pending = await service.upload({ ...upload, forceRecognize: true, customer: { ...customer, ambiguousName: true } });
  const second = await service.confirm({ ...actor, ...reviewed(pending) });
  for (const { batchId } of [first, second]) {
    const key = { ...actor, batchId, requireReceipt: true };
    assert.equal(store.getConfirmedBatch(key)[0].content, '你好');
    assert.equal(store.getConfirmedBatch({ ...key, bindingId: 'another' }), null);
    assert.equal(store.getConfirmedBatch({ ...key, personId: 'another' }), null);
  }
});

test('daily quota charges every image before VLM and minute quota charges each request', async t => {
  let calls = 0;
  const { service } = fixture(t, { rateLimits: { maxRequestsPerMinute: 2, maxImagesPerDay: 2 },
    parseWithVlm() { calls++; return parsed('张三', '消息'); } });
  await service.upload({ ...upload, files: [png, png] });
  await assert.rejects(service.upload(upload), isError(429));
  assert.equal(calls, 1);
  const minute = fixture(t, { rateLimits: { maxRequestsPerMinute: 2, maxImagesPerDay: 20 } }).service;
  await minute.upload({ ...upload, files: [png, png] });
  await minute.upload(upload);
  await assert.rejects(minute.upload(upload), isError(429));
});

test('multipart rejects malformed, duplicate and oversized headers and excessive non-file parts', async () => {
  const original = multipart([png]).toString('latin1');
  for (const header of ['broken', ': empty', 'Content-Disposition: form-data', 'content-TYPE: image/png', 'X-Pad: ' + 'x'.repeat(8192)]) {
    const body = original.replace('Content-Type: image/jpeg', header + '\r\nContent-Type: image/jpeg');
    await assert.rejects(parseMultipartImages(request(Buffer.from(body, 'latin1'))), isError(400));
  }
  const note = original.slice(0, original.indexOf('--' + boundary, boundary.length + 2));
  await assert.rejects(parseMultipartImages(request(Buffer.from(note.repeat(31) + original, 'latin1'))), isError(400));
});

test('legacy batches without receipts are unreadable and async write guards fail closed', async t => {
  const { db, store } = fixture(t);
  const row = { ...scope, id: 'legacy', batchId: 'before-migration', source: 'screenshot_vlm', content: '历史记录' };
  store.appendMessages([row]);
  assert.equal(store.getConfirmedBatch({ ...actor, ...row }), null);
  assert.equal(store.getConfirmedBatch({ ...row, customerId: otherId }), null);
  const service = createScreenshotService({ db, evidenceStore: store, parseWithVlm: () => parsed('张三', '待入库'),
    async assertCanWrite() { throw new Error('async guard'); } });
  await assert.rejects(service.upload(upload), isError(403));
  assert.equal(db.prepare('SELECT count(*) AS n FROM evidence_messages').get().n, 1);
});

test('receipt migration runs on initialized stores and both commit paths bind the uploading employee', async t => {
  let title = customer.name;
  const { store, db, service } = fixture(t, { parseWithVlm: () => parsed(title, '确认归属') });
  db.exec(`ALTER TABLE confirmed_screenshot_batches DROP COLUMN person_id;
    ALTER TABLE confirmed_screenshot_batches DROP COLUMN binding_id;
    ALTER TABLE pending_screenshot_batches DROP COLUMN owner_id`);
  ensureEvidenceSchema(db);
  ensureEvidenceSchema(db);
  const one = await save(service, { ...upload, bindingId: 42 });
  title = '不同客户';
  const two = await service.upload({ ...upload, personId: 'second', bindingId: ' 43 ' });
  await service.confirm({ ...actor, personId: 'second', bindingId: 43, ...reviewed(two) });
  for (const [batchId, personId, bindingId, other] of [
    [one.batchId, actor.personId, 42, 'second'], [two.pendingBatchId, 'second', 43, actor.personId],
  ]) {
    const key = { tenantId: scope.tenantKey, corpId: scope.corpId, customerId: scope.customerId, batchId };
    const receipt = db.prepare('SELECT person_id,binding_id FROM confirmed_screenshot_batches WHERE batch_id=?').get(batchId);
    assert.deepEqual({ ...receipt }, { person_id: personId, binding_id: String(bindingId) });
    assert.equal(store.getConfirmedBatch({ ...key, personId, bindingId })[0].content, '确认归属');
    for (const denied of [{}, { allowUnscopedSystem: true }, { personId: ' ' }, { personId: other, bindingId }, { personId, bindingId: 99 }])
      assert.equal(store.getConfirmedBatch({ ...key, ...denied }), null);
    assert.equal(store.getConfirmedBatch(key, { allowUnscopedSystem: true }).length, 1);
    db.prepare("UPDATE confirmed_screenshot_batches SET person_id='' WHERE batch_id=?").run(batchId);
    assert.equal(store.getConfirmedBatch({ ...key, personId, bindingId }), null);
    assert.equal(store.getConfirmedBatch(key, { allowUnscopedSystem: true }), null);
  }
});

async function imageDraft(t, messages, files = [png, webp]) {
  const storageDir = await mkdtemp(join(tmpdir(), 'sales-shot-'));
  t.after(() => rm(storageDir, { recursive: true, force: true }));
  const f = fixture(t, { storageDir, parseWithVlm: () => ({ chatPartnerTitle: customer.name,
    messages: messages.map(row => ({ direction: 'incoming', ...row })) }) });
  const draft = await f.service.upload({ ...upload, files });
  const input = { ...actor, pendingBatchId: draft.pendingBatchId };
  const row = sourceIndex => {
    const { direction, content, occurredAt } = draft.messages[sourceIndex];
    return { sourceIndex, direction, content, occurredAt };
  };
  const confirm = messages => f.service.confirm({ ...input, messages, confirmationSchema: 2 });
  const saved = () => f.store.getConfirmedBatch({ ...actor, batchId: draft.pendingBatchId });
  const media = ref => screenshotMedia(f.db, storageDir, scope.tenantKey, { ...customer, wecom: { corpId: scope.corpId } }, ref);
  return { ...f, row, confirm, saved, media, input };
}

test('F4 按原始行号删除首行，改写报价仍能打开第二张原图', async t => {
  const f = await imageDraft(t, [
    { imageIndex: 0, content: '第一张将删除', timeText: '昨天 09:00' },
    { imageIndex: 1, content: '第二张保留', msgType: 'quote', confidence: 0.72 },
  ]);
  await f.confirm([{ ...f.row(1), content: '第二张报价', imageIndex: 0, mediaRef: '伪造', confidence: 1, msgType: 'text' }]);
  const [row] = f.store.listForCustomer(scope).messages;
  assert.equal(row.content, '第二张报价');
  assert.equal(row.mediaRef, 'screenshot-' + f.input.pendingBatchId + '/2.webp');
  assert.deepEqual(Buffer.from(await f.media(row.mediaRef).arrayBuffer()), webp);
  assert.deepEqual([row.msgType, row.confidence], ['quote', 0.72]);
  assert.equal(readChatMessages(f.db, scope.tenantKey, scope.corpId, scope.customerId)[0].timeEstimated, true);
});

test('F4 同文跨图删除中间行再重排，原图、时间估算和确认顺序相互独立', async t => {
  const f = await imageDraft(t, [0, 1, 2].map(imageIndex => ({ imageIndex, content: '好的' })), [png, webp, jpeg]);
  await f.confirm([{ ...f.row(2), occurredAt: new Date(epoch - 60000).toISOString() }, f.row(0)]);
  assert.deepEqual(f.saved().map(row => row.mediaRef.split('/').at(-1)), ['3.jpg', '1.png']);
  assert.deepEqual(readChatMessages(f.db, scope.tenantKey, scope.corpId, scope.customerId)
    .map(row => row.timeEstimated), [false, true]);
});

test('F4 缺失、非整数、越界或重复的原始行号拒绝整批，允许修正后确认', async t => {
  const f = await imageDraft(t, [{ imageIndex: 0, content: '甲' }, { imageIndex: 1, content: '乙' }]);
  const good = f.row(0);
  for (const sourceIndex of [undefined, null, '1', 0.5, -1, 2, 0]) {
    await assert.rejects(f.confirm([good, { ...f.row(1), sourceIndex }]), { status: 422, code: 'INVALID_ROW_MAPPING' });
  }
  await assert.rejects(f.confirm(undefined), { status: 422, code: 'INVALID_ROW_MAPPING' });
  assert.equal(f.saved(), null);
  await f.confirm([f.row(1), good]);
  assert.deepEqual(f.saved().map(row => row.content), ['乙', '甲']);
});

test('F4 旧协议多图删行仅在原文能唯一定位时确认，单图仍可删改', async t => {
  const rows = [{ imageIndex: 0, content: '甲' }, { imageIndex: 1, content: '乙' }, { imageIndex: 1, content: '甲' }];
  const f = await imageDraft(t, rows);
  const old = (...texts) => f.service.confirm({ ...f.input, messages: texts.map(content => ({
    content, direction: 'incoming', occurredAt: new Date(epoch).toISOString(),
  })) });
  for (const content of ['甲', '改过的报价']) {
    await assert.rejects(old(content), { status: 422, code: 'AMBIGUOUS_ROW_MAPPING', message: '请更新客户端后重新确认' });
  }
  await old('乙', '甲');
  assert.deepEqual(f.saved().map(row => row.mediaRef.split('/').at(-1)), ['2.webp', '2.webp']);
  const tail = await imageDraft(t, rows);
  await tail.service.confirm({ ...tail.input, messages: [tail.row(0), tail.row(1)] });
  assert.deepEqual(tail.saved().map(row => row.mediaRef.split('/').at(-1)), ['1.png', '2.webp']);
  const reordered = await imageDraft(t, [...rows.slice(0, 2), { imageIndex: 1, content: '丙' }]);
  await reordered.service.confirm({ ...reordered.input, messages: [reordered.row(1), reordered.row(0)] });
  assert.deepEqual(reordered.saved().map(row => row.mediaRef.split('/').at(-1)), ['2.webp', '1.png']);
  const single = await imageDraft(t, rows.map(row => ({ ...row, imageIndex: 0 })), [png]);
  await single.service.confirm({ ...single.input, messages: [{ ...single.row(1), content: '修正' }] });
  assert.match(single.saved()[0].mediaRef, /1\.png$/);
});

test('R1 相邻图首尾连续两行重叠，六行写四条且回执复用对应 ID', async t => {
  const f = await imageDraft(t, [
    { imageIndex: 0, content: '开头' },
    { imageIndex: 0, content: '我想了解一下报名的时间' },
    { imageIndex: 0, content: '明天下午可以吗', direction: 'outgoing' },
    { imageIndex: 1, content: '我想了解一下报名的时间' },
    { imageIndex: 1, content: '明天下午可以吗', direction: 'outgoing' },
    { imageIndex: 1, content: '结尾' },
  ]);
  const result = await f.confirm([0, 1, 2, 3, 4, 5].map(f.row));
  assert.deepEqual([result.insertedCount, result.dedupedCount], [4, 2]);
  const ids = f.saved().map(row => row.id);
  assert.deepEqual(ids.slice(3, 5), ids.slice(1, 3));
  assert.equal(new Set(ids).size, 4);
});

test('R1 同图连发和相邻图单条短句保留，单条长句按规范化指纹和方向匹配', async t => {
  const f = await imageDraft(t, [
    { imageIndex: 0, content: '好的' }, { imageIndex: 0, content: '好的' },
    { imageIndex: 1, content: '好的' }, { imageIndex: 1, content: 'ＡＢＣＤ １２３４' },
    { imageIndex: 2, content: 'abcd1234' }, { imageIndex: 2, content: 'abcd1234', direction: 'outgoing' },
  ], [png, webp, jpeg]);
  const result = await f.service.confirm(f.input);
  assert.deepEqual([result.insertedCount, result.dedupedCount], [5, 1]);
  const ids = f.saved().map(row => row.id);
  assert.equal(new Set(ids.slice(0, 3)).size, 3);
  assert.equal(ids[3], ids[4]);
  assert.notEqual(ids[4], ids[5]);
});

test('R2 清理旧图后复用原消息，证据列表切到最新有效原图，撤销后回退；聊天不带原图引用', async t => {
  const f = await imageDraft(t, [{ imageIndex: 0, content: '能帮我看看这个课程吗' }], [png]);
  await f.confirm([f.row(0)]);
  const original = f.store.listForCustomer(scope).latestActive;
  f.clock.at += 31 * day;
  assert.equal((await f.service.cleanupExpired()).removedFiles, 1);
  assert.throws(() => f.media(original.mediaRef), isError(410, 'MEDIA_EXPIRED'));
  const chat = () => readChatMessages(f.db, scope.tenantKey, scope.corpId, scope.customerId);
  await withReadProjection(async () => {
    const latest = await save(f.service, { ...upload, files: [webp] });
    assert.deepEqual([latest.insertedCount, latest.dedupedCount], [0, 1]);
    const ref = 'screenshot-' + latest.batchId + '/1.webp';
    const page = f.store.listForCustomer(scope);
    assert.deepEqual(page.messages.map(row => [row.id, row.mediaRef]), [[original.id, ref]]);
    assert.equal(page.latestActive.mediaRef, ref);
    assert.equal(chat()[0].mediaRef, undefined);
    const response = f.media(ref);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), webp);
    const third = await save(f.service, { ...upload, files: [jpeg] });
    const thirdRef = 'screenshot-' + third.batchId + '/1.jpg';
    assert.equal(f.store.listForCustomer(scope).latestActive.mediaRef, thirdRef);
    f.store.revokeBatch({ ...scope, batchId: third.batchId });
    assert.throws(() => f.media(thirdRef), isError(404, 'MEDIA_NOT_FOUND'));
    assert.equal(f.store.listForCustomer(scope).latestActive.mediaRef, ref);
  });
});

test('R3 只重传第二张图，短句复用该图 ID，方向改变或撤销后不复用', async t => {
  const rows = [{ imageIndex: 0, content: '好的' }, { imageIndex: 1, content: '好的' }];
  const f = await imageDraft(t, rows, [png, png, webp]);
  const first = await f.confirm([f.row(0), f.row(1)]);
  const original = f.saved();
  assert.notEqual(original[0].id, original[1].id);
  rows.pop();
  const again = await save(f.service, { ...upload, files: [webp] });
  assert.deepEqual([again.insertedCount, again.dedupedCount], [0, 1]);
  assert.equal(f.store.getConfirmedBatch({ ...actor, batchId: again.batchId })[0].id, original[1].id);
  rows[0].direction = 'outgoing';
  assert.equal((await save(f.service, { ...upload, files: [webp] })).insertedCount, 1);
  f.store.revokeBatch({ ...scope, batchId: first.batchId });
  f.store.revokeBatch({ ...scope, batchId: again.batchId });
  rows[0].direction = 'incoming';
  assert.equal((await save(f.service, { ...upload, files: [webp] })).insertedCount, 1);
});

test('R3 同一张图单行短句重传不重复，异图短句照常保留', async t => {
  const { service, store } = fixture(t, { parseWithVlm: () => parsed(customer.name, '好的') });
  const a = await save(service);
  const b = await save(service);
  assert.deepEqual([b.insertedCount, b.dedupedCount], [0, 1]);
  const ids = batchId => store.getConfirmedBatch({ ...actor, batchId }).map(row => row.id);
  assert.deepEqual(ids(b.batchId), ids(a.batchId));
  assert.equal((await save(service, { ...upload, files: [webp] })).insertedCount, 1);
});

test('R3 同图上次只确认部分行，再次整图确认仍能按原序找到早期的短句', async t => {
  const { service, store } = fixture(t, { parseWithVlm: () => parsed(customer.name, '好的', '收到', '好的') });
  const first = await save(service);
  const draft = await service.upload({ ...upload, forceRecognize: true });
  const partial = await service.confirm({ ...actor, pendingBatchId: draft.pendingBatchId, confirmationSchema: 2,
    messages: [{ ...draft.messages[1], sourceIndex: 1 }] });
  assert.equal(partial.insertedCount, 0);
  const again = await save(service);
  assert.equal(again.insertedCount, 0);
  const ids = batchId => store.getConfirmedBatch({ ...actor, batchId }).map(row => row.id);
  assert.deepEqual(ids(again.batchId), ids(first.batchId));
});

test('R3 异图同文仅在双方时间可靠且相差超过半小时才分开', async t => {
  for (const [gap, estimated, inserted] of [
    [2 * day, null, 1], [30 * 60000, null, 0], [30 * 60000 + 1, null, 1],
    [2 * day, 0, 0], [2 * day, 1, 0],
  ]) {
    let index = 0;
    const { service } = fixture(t, { parseWithVlm: () => ({ chatPartnerTitle: customer.name, messages: [{
      content: '这周可以再约一个时间吗', direction: 'incoming',
      occurredAt: index === estimated ? undefined : epoch - (index === 0 ? gap : 0),
    }] }) });
    await save(service);
    index++;
    const result = await save(service, { ...upload, files: [webp] });
    assert.equal(result.insertedCount, inserted, JSON.stringify({ gap, estimated }));
  }
});

test('整批编辑逐条校验并按传入顺序保存，保留对应原图和服务端编号', async t => {
  const storageDir = await mkdtemp(join(tmpdir(), 'edited-shots-'));
  t.after(() => rm(storageDir, { recursive: true, force: true }));
  const { service, store } = fixture(t, { storageDir });
  const draft = await service.upload(upload);
  const input = { ...actor, pendingBatchId: draft.pendingBatchId };
  const good = { content: ' 编辑后 ', direction: 'outgoing', occurredAt: new Date(epoch).toISOString() };
  for (const messages of [null, [], Array(201).fill(good), [{ ...good, content: ' ' }], [{ ...good, content: '人'.repeat(2001) }],
    [{ ...good, occurredAt: '2026-02-30T10:21:00Z' }], [{ ...good, occurredAt: '10:21' }],
    [{ ...good, occurredAt: new Date(epoch + 300001).toISOString() }]]) {
    await assert.rejects(service.confirm({ ...input, messages }), isError(422));
  }
  await assert.rejects(service.confirm({ ...input, messages: [{ ...good, direction: 'unknown' }] }), isError(422, 'DIRECTION_REQUIRED'));
  assert.deepEqual(store.listForCustomer(scope).messages, []);
  assert.equal(draft.mismatchWarning, false);
  assert.equal(draft.mismatchReason, null);
  assert.equal(draft.code, undefined);
  assert.deepEqual(draft.messages[0], { index: 0, direction: 'incoming', content: '你好', msgType: 'text', imageIndex: 0,
    occurredAt: good.occurredAt, timeText: null, timeEstimated: true, confidence: null });
  const additional = Array.from({ length: 199 }, (_, i) => ({ ...good, content: '新增' + i }));
  additional[0].content = '🟢'.repeat(2000);
  const result = await service.confirm({ ...input, messages: [{ ...good, id: '外部编号',
    occurredAt: new Date(epoch + 300000).toISOString() }, ...additional] });
  const rows = store.getConfirmedBatch({ ...actor, batchId: result.batchId });
  assert.equal(result.insertedCount, 200);
  assert.equal(result.customerId, scope.customerId);
  assert.deepEqual(rows.map(row => row.content), ['编辑后', ...additional.map(m => m.content)]);
  assert.equal(rows[0].id, result.batchId + '-00000000');
  assert.equal(rows[0].mediaRef, 'screenshot-' + result.batchId + '/1.png');
  assert.ok(rows.slice(1).every(row => row.mediaRef === null));
  await assert.rejects(service.discard(input), isError(409, 'ALREADY_RESOLVED'));
});

test('确认草稿保留估算标记，只有手改时间的行参与聊天时间事实', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'estimated-shots-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { service, store, db, clock } = fixture(t, { parseWithVlm: () => parsed('张三', '甲', '乙', '丙', '丁', '戊') });
  clock.at += 32123;
  const draft = await service.upload(upload);
  assert.ok(draft.messages.every(row => row.timeEstimated));
  const times = [-5, -4, -3, -2, -1].map(minutes => new Date(epoch + minutes * 60000).toISOString());
  const messages = draft.messages.map((row, index) => ({
    ...row, content: row.content + '已核对', direction: index < 2 ? 'outgoing' : 'incoming',
    occurredAt: [new Date(epoch).toISOString(), times[1], times[2], row.occurredAt, row.occurredAt][index],
    timeEstimated: false,
  }));
  await service.confirm({ ...actor, pendingBatchId: draft.pendingBatchId, messages });
  assert.deepEqual(db.prepare('SELECT time_estimated AS flag FROM evidence_messages ORDER BY id').all().map(r => r.flag), [1, 0, 0, 1, 1]);
  assert.equal(store.listForCustomer(scope).coverage, 'covered');
  const read = () => readChatMessages(db, scope.tenantKey, scope.corpId, scope.customerId);
  const lead = { ...customer, events: [] };
  const workspace = createChatWorkspace({ folder, loadLeads: () => [lead], evidenceMessages: read });
  const facts = workspace.customerFacts(lead);
  assert.deepEqual(workspace.readMessages(lead).map(r => r.timeEstimated), [false, false, true, true, true]);
  assert.deepEqual([facts.count, facts.incomingCount, facts.outgoingCount, facts.recent.length], [5, 3, 2, 5]);
  assert.deepEqual([facts.firstOutgoingAt, facts.lastOutgoingAt, facts.lastIncomingAt, facts.lastAt], [times[1], times[1], times[2], times[2]]);
  withReadProjectionSync(() => {
    const previous = read();
    assert.equal(read(), previous);
    // 新增更早的估算时间不会提前 firstOutgoingAt。
    store.insertMessage({ ...scope, source: 'screenshot_vlm', direction: 'outgoing', content: '早期消息', occurredAt: times[0], timeEstimated: true });
    assert.equal(read().length, 6);
    assert.equal(workspace.customerFacts(lead).firstOutgoingAt, times[1]);
    store.revokeBatch({ ...scope, batchId: draft.pendingBatchId });
    const estimatedOnly = workspace.customerFacts(lead);
    assert.equal(estimatedOnly.count, 1);
    assert.deepEqual([estimatedOnly.firstOutgoingAt, estimatedOnly.lastOutgoingAt, estimatedOnly.lastIncomingAt, estimatedOnly.lastAt], ['', '', '', '']);
    assert.notEqual(estimatedOnly.version, facts.version);
  });
});

test('删除有时标的首行后，继承该时标的截图行继续标记估算', async t => {
  const { db, service } = fixture(t, { parseWithVlm: () => ({ chatPartnerTitle: '张三', messages: [
    { content: '第一行', direction: 'incoming', timeText: '昨天 09:00' },
    { content: '第二行', direction: 'outgoing' },
  ] }) });
  const draft = await service.upload(upload);
  assert.deepEqual(draft.messages.map(row => row.timeEstimated), [false, true]);
  const { content, direction, occurredAt } = draft.messages[1];
  await service.confirm({ ...actor, pendingBatchId: draft.pendingBatchId, messages: [{ content, direction, occurredAt }] });
  assert.equal(db.prepare('SELECT time_estimated FROM evidence_messages').get().time_estimated, 1);
});

test('旧截图库可只读投影，迁移后 NULL 时间标记仍按非估算处理', t => {
  const { db, store } = fixture(t);
  store.insertMessage({ ...scope, source: 'screenshot_vlm', direction: 'incoming', content: '旧消息' });
  db.exec('ALTER TABLE evidence_messages DROP COLUMN time_estimated; PRAGMA query_only=ON');
  const read = () => readChatMessages(db, scope.tenantKey, scope.corpId, scope.customerId);
  assert.equal(read()[0].timeEstimated, false);
  db.exec('PRAGMA query_only=OFF');
  ensureEvidenceSchema(db);
  ensureEvidenceSchema(db);
  assert.equal(db.prepare('SELECT time_estimated FROM evidence_messages').get().time_estimated, null);
  assert.equal(read()[0].timeEstimated, false);
});

test('丢弃仅允许原销售及绑定，删除草稿和全部原图', async t => {
  const storageDir = await mkdtemp(join(tmpdir(), 'discard-shots-'));
  t.after(() => rm(storageDir, { recursive: true, force: true }));
  const { service, db } = fixture(t, { storageDir });
  const { pendingBatchId } = await service.upload({ ...upload, files: [png, jpeg] });
  const input = { ...actor, pendingBatchId };
  for (const change of [{ customerId: otherId }, { personId: 'other' }, { bindingId: 'other' }]) {
    await assert.rejects(service.discard({ ...input, ...change }), isError(403));
  }
  assert.deepEqual(await service.discard(input), { status: 'discarded' });
  assert.deepEqual(await readdir(storageDir), []);
  await assert.rejects(service.confirm(input), isError(404));
  for (const name of ['pending_screenshot_batches','confirmed_screenshot_batches','evidence_messages'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + name).get().n, 0);
});

test('旧回执库在升级前只读提供最近确认时间', t => {
  const { db } = fixture(t);
  db.exec('DROP INDEX idx_active_screenshot_batches; ALTER TABLE confirmed_screenshot_batches DROP COLUMN revoked_at');
  db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id, tenant_id, corp_id, customer_id, evidence_ids_json, committed_at)
    VALUES ('old', ?, ?, ?, '[]', ?)`).run(scope.tenantKey, scope.corpId, scope.customerId, epoch);
  db.exec('PRAGMA query_only=ON');
  assert.equal(lastScreenshotCommit(db, scope.tenantKey, scope.corpId, scope.customerId), epoch);
  assert.equal(lastScreenshotCommit(db, 'other', scope.corpId, scope.customerId), null);
});

test('confirmed screenshot queues a dossier and follows the historical imported message in the chat list', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sales-history-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const db = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  try {
    const now = () => epoch;
    const lead = { ...customer, owner: { id: actor.personId, name: '销售' }, events: [] };
    const queue = createDossierQueue(folder, { now });
    db.prepare('INSERT INTO local_chat_messages(owner,lead,id,sent_at,direction,body) VALUES(?,?,?,?,?,?)')
      .run(actor.personId, lead.id, 'old', new Date(epoch - day).toISOString(), 'incoming', '不应读取的旧消息');
    db.prepare('INSERT INTO first_backfill_messages VALUES(?,?,?,?,?)').run('old-batch', actor.personId, lead.id, 'old-thread', 'old');
    const store = createEvidenceStore(db, { now });
    store.insertMessage({ ...scope, source: 'legacy_collector', nativeId: 'old', direction: 'incoming',
      occurredAt: epoch - day, content: '之前的消息' });
    for (const source of ['wecom_archive', 'phone_asr']) {
      store.insertMessage({ ...scope, source, direction: 'incoming', content: '不进入聊天流' });
    }
    lead.profile = { chats: [{ from: '我', text: '忽略旧画像', at: new Date(epoch).toISOString() }] };
    const service = createScreenshotService({ db, now, evidenceStore: store,
      assertCanWrite: () => true, parseWithVlm: () => parsed('张三', '新截图'), queueDossier: queue.queueDossier });
    await save(service);
    assert.equal(queue.dossierJob(lead.id).due, epoch + 120000);
    const workspace = createChatWorkspace({ folder, loadLeads: () => [lead], localWeCom: { summary: assert.fail, latestSummary: assert.fail },
      evidenceMessages: () => readChatMessages(db, scope.tenantKey, scope.corpId, lead.id) });
    const view = await workspace(new Request('http://fixture.test/chat?lead=' + lead.id), actor.personId);
    assert.equal(view.status, 200);
    const messages = (await view.json()).active.messages;
    assert.deepEqual(messages.map(row => row.text), ['之前的消息', '新截图']);
    assert.deepEqual(messages.map(row => row.source), ['employee-local', '截图']);
    assert.equal(workspace.customerFactsCompact(lead).count, 2);
    assert.equal(workspace.customerFacts(lead).lastAt, new Date(epoch - day).toISOString());
  } finally { db.close(); }
});

test('06 首次建档按确认批次选择材料，不丢失补传的早期聊天，也不混入旧批次',async t=>{
  const f=await imageDraft(t,[{imageIndex:0,content:'补传的沟通记录'}]);
  await f.confirm([{...f.row(0),occurredAt:new Date(epoch-86400000).toISOString()}]);
  const stamp=f.db.prepare('SELECT committed_at FROM confirmed_screenshot_batches WHERE batch_id=?').get(f.input.pendingBatchId).committed_at;
  const read=since=>readChatMessages(f.db,scope.tenantKey,scope.corpId,scope.customerId,since);
  assert.equal(read(stamp).length,1);
  assert.equal(read(stamp+1).length,0);
  assert.equal(read().length,1);
});
