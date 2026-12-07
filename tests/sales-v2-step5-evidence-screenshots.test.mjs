import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { DEFAULT_LIMITS, MOBILE_ERROR_CODES as codes, computeActionBucket, weComCustomerId } from '../sales-inbox/modules/shared/contracts.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { createEvidenceStore, ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createScreenshotService, detectImageMime, parseMultipartImages } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';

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

function fixture(t, options = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const clock = { at: epoch };
  const now = () => clock.at;
  const evidenceStore = createEvidenceStore(db, { now });
  const service = createScreenshotService({ db, now, evidenceStore, parseWithVlm: () => parsed('张三', '你好'), ...options });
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

test('native revisions, replays, scope and revocation keep the action bucket on the latest active evidence', t => {
  const { store } = fixture(t);
  const row = { ...scope, nativeId: 'recording', source: 'phone_asr', direction: 'incoming', content: '旧转写' };
  const append = (...rows) => store.appendMessages(rows);
  const list = () => store.listForCustomer(scope);
  assert.equal(append(row, row).deduped, 1);
  assert.equal(list().coverage, 'partial');
  const action = () => computeActionBucket({ crmV2: {}, firstContacted: true, latestEvidence: list().latestActive, nowMs: epoch, todayEndMs: epoch });
  assert.equal(action(), 'P0_URGENT');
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
function multipart(files) {
  const chunks = [Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="note"\r\n\r\nnote\r\n')];
  for (const [i, buffer] of files.entries()) {
    chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="image' + i +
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

test('actual wire bytes including multipart framing allow exactly 30 MiB and reject one more byte', async () => {
  const maxFile = DEFAULT_LIMITS.screenshotMaxBytes;
  const overhead = multipart(Array(3).fill(Buffer.alloc(0))).length;
  const sizes = [maxFile, maxFile, DEFAULT_LIMITS.screenshotRequestMaxBytes - 2 * maxFile - overhead];
  const body = multipart(sizes.map(size => {
    const bytes = Buffer.alloc(size);
    png.copy(bytes);
    return bytes;
  }));
  assert.equal(body.length, 30 * 1024 * 1024);
  const files = await parseMultipartImages(request(body));
  assert.deepEqual(files.map(file => file.buffer.length), sizes);
  await assert.rejects(parseMultipartImages(request(body, [Buffer.alloc(1)])), tooLarge);
});

test('overlapping screenshots dedupe by normalized text, direction and customer within the observation window', async t => {
  const batches = [parsed('ＡＮＮＡ　ＣＨＥＮ', '你好', '预算 ３ 万', '下周见'), parsed('张三', '预算3万', ' 下周见 ', '周二联系')];
  const { service, store, clock } = fixture(t, { parseWithVlm: () => batches.shift() });
  assert.equal((await service.upload(upload)).insertedCount, 3);
  const next = await service.upload(upload);
  assert.equal(next.mismatchWarning, false);
  assert.equal(next.insertedCount, 1);
  assert.equal(next.dedupedCount, 2);
  assert.deepEqual(store.getConfirmedBatch({ ...scope, batchId: next.batchId }).map(r => r.content), ['周二联系']);
  const row = { ...scope, direction: 'incoming', content: '下周见', source: 'screenshot_vlm' };
  const result = store.appendMessages([{ ...row, tenantKey: 'other' }, { ...row, customerId: otherId }, { ...row, direction: 'outgoing' }]);
  assert.equal(result.inserted, 3);
  assert.equal(store.listForCustomer(scope).messages.length, 5);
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
  assert.equal((await service.upload({ ...upload, customer: { ...customer, ambiguousName: true } })).mismatchReason, 'ambiguous_name');
  title = '　';
  assert.equal((await service.upload(upload)).mismatchReason, 'missing_title');
  const batchId = pending.pendingBatchId;
  const input = { ...actor, pendingBatchId: batchId };
  const others = [{ personId: 'another' }, { bindingId: '' }, { customerId: otherId }, { corpId: 'ww-b' }, { tenantKey: 'other' }];
  for (const change of others) await assert.rejects(service.confirm({ ...input, ...change }), isError(403, codes.FORBIDDEN_SCOPE));
  assert.equal(db.prepare('SELECT count(*) AS n FROM evidence_messages').get().n, 0);
  assert.equal(store.getConfirmedBatch({ ...scope, batchId }), null);
  await tick();
  assert.equal(events.length, 0);

  // Fail the final UPDATE after insertion. The first attempt must leave the batch retryable.
  db.exec("CREATE TRIGGER fail_confirm BEFORE UPDATE ON pending_screenshot_batches BEGIN SELECT RAISE(ABORT,'retry'); END");
  await assert.rejects(service.confirm(input), /retry/);
  assert.equal(store.listForCustomer(scope).latestActive, null);
  db.exec('DROP TRIGGER fail_confirm');
  const results = await Promise.allSettled([service.confirm(input), service.confirm(input)]);
  assert.deepEqual(results[0].value, { status: 'committed', insertedCount: 1, dedupedCount: 0, batchId });
  assert.ok(isError(409, codes.ALREADY_RESOLVED)(results[1].reason));
  for (const change of others.slice(2)) assert.equal(store.getConfirmedBatch({ ...scope, batchId, ...change }), null);
  await tick();
  assert.equal(events.length, 1);
  assert.equal(events[0].transaction, false);
  assert.deepEqual(events[0].visible.map(r => r.id), events[0].event.insertedIds);
  assert.equal(store.revokeByBatchId({ ...scope, batchId }), 1);
  assert.equal(store.getConfirmedBatch({ ...scope, batchId }), null);
});

test('delayed confirmation dedupes against an intervening upload and reports only inserted messages to the hook', async t => {
  const events = [];
  const batches = [parsed('其他', '重叠', '补充'), parsed('张三', '重叠')];
  const { store, clock, service } = fixture(t, { parseWithVlm: () => batches.shift(), onCommitted: e => events.push(e) });
  const pending = await service.upload(upload);
  clock.at += 1000;
  await service.upload(upload);
  clock.at += 1000;
  const result = await service.confirm({ ...actor, pendingBatchId: pending.pendingBatchId });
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
  const saved = await service.upload(upload);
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
  assert.equal(calls, 4);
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
  const path = join(storageDir, ...pending.messages[0].mediaRef.split('/'));
  assert.equal(path, join(storageDir, 'screenshot-' + pending.pendingBatchId, '1.png'));
  assert.deepEqual(await readFile(path), png);
  clock.at += 600_000;
  await assert.rejects(service.confirm({ ...actor, pendingBatchId: pending.pendingBatchId }), isError(404));
  assert.deepEqual(await service.cleanupExpired(), { expiredBatches: 1, removedFiles: 0 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending_screenshot_batches').get().n, 0);
  clock.at = epoch + 29 * day;
  title = '张三';
  const saved = await service.upload(upload);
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
  assert.deepEqual(await readFile(join(storageDir, saved.messages[0].mediaRef)), png);
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  assert.equal((await service.cleanupExpired({ retentionDays: 0 })).removedFiles, 1);
});
