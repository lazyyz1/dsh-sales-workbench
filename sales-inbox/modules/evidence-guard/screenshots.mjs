import { autoResumeDisposition } from '../disposition/index.mjs';
import { createScreenshotIndex } from './screenshot-index.mjs';
import { screenshotCall } from '../../customer-media.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MIMEType } from 'node:util';
import { RequestError } from '../../core/request-error.mjs';
import { isoTimestamp, screenshotMessageTimes } from './screenshot-time.mjs';
import { immediate } from '../../store/schema.mjs';
import { DEFAULT_LIMITS, MOBILE_ERROR_CODES, normalizeBindingId, validWeComId, weComCustomerId } from '../shared/contracts.mjs';
import { checkEvidenceScope } from './evidence.mjs';
import { confirmedImages, screenshotBatchForRef } from './screenshot-media.mjs';
import { normalizeTitle } from './screenshot-segments.mjs';

const minute = 60_000;
const day = 24 * 60 * minute;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');
const riff = Buffer.from('RIFF');
const webp = Buffer.from('WEBP');
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const defaultRates = { perMinute: 10, perDay: 200 };
const tooLarge = message => new RequestError(413, message, { code: MOBILE_ERROR_CODES.PAYLOAD_TOO_LARGE });
const digest = buffer => createHash('sha256').update(buffer).digest('hex');

// 仅在后台免确认流程内部使用，外部继续按普通待核批次读取。
export class AutomaticReviewRequired extends Error {}

function matchesTitle(normalized, { name, remark }) {
  return Boolean(normalized) && [name, remark].some(value => normalizeTitle(value) === normalized);
}

export function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.subarray(0, 3).equals(jpeg)) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(png)) return 'image/png';
  if (buffer.subarray(0, 4).equals(riff) && buffer.subarray(8, 12).equals(webp)) return 'image/webp';
  return null;
}

function imageFile(file, limits) {
  const buffer = Buffer.isBuffer(file) ? file : file?.buffer;
  if (!Buffer.isBuffer(buffer)) throw new RequestError(400, '截图缺少二进制内容');
  if (buffer.length > limits.screenshotMaxBytes) throw tooLarge('单张截图超过大小限制');
  const mimeType = detectImageMime(buffer);
  if (!mimeType || !limits.screenshotMimeTypes.includes(mimeType)) throw new RequestError(415, '不支持的截图格式');
  return { filename: file.filename ?? '', mimeType, buffer };
}

function checkCount(count, limits) {
  if (!count) throw new RequestError(400, '至少需要一张截图');
  if (count > limits.screenshotMaxCount) throw tooLarge('截图数量超过限制');
}

const invalidSegment = () => new RequestError(400, '截图段的原图、序号或位置无效', { code: 'INVALID_ARGUMENT' });

function attachSegments(files, segments, limits) {
  for (const { name, file } of segments) {
    const match = /^segment\.(\d+)\.(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(name);
    if (!match) throw invalidSegment();
    const [image, part, parts, top, height] = match.slice(1).map(Number);
    if (parts > limits.screenshotMaxParts) throw tooLarge('单图分段数量超过限制');
    if (!files[image] || part >= parts || !height || !Number.isSafeInteger(top + height)) throw invalidSegment();
    (files[image].segments ??= []).push({ ...file, part, parts, top, height });
  }
  for (const { segments: pieces } of files) {
    if (!pieces) continue;
    pieces.sort((a, b) => a.part - b.part);
    for (const [i, { part, parts, top, height }] of pieces.entries()) {
      const prior = pieces[i - 1];
      if (part !== i || parts !== pieces.length || (!prior && top !== 0) ||
          prior && (top <= prior.top || top > prior.top + prior.height || top + height <= prior.top + prior.height)) {
        throw invalidSegment();
      }
    }
  }
}

async function readBody(request, maxBytes) {
  const stream = request.body ?? request;
  const chunks = [];
  let size = 0;
  // Keep the HTTP socket writable for the 413 response when stopping an IncomingMessage early.
  for await (const chunk of stream.iterator?.({ destroyOnReturn: false }) ?? stream) {
    size += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
    if (size > maxBytes) {
      request.resume?.();
      throw tooLarge('截图请求超过总大小限制');
    }
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}

export async function parseMultipartImages(request, limits = DEFAULT_LIMITS) {
  limits = { ...DEFAULT_LIMITS, ...limits };
  const contentType = request.headers?.get?.('content-type') ?? request.headers?.['content-type'];
  let type;
  try { type = new MIMEType(contentType); } catch { /* Missing or malformed Content-Type. */ }
  const boundary = type?.params.get('boundary');
  if (type?.essence !== 'multipart/form-data' || !boundary ||
      !/^[0-9A-Za-z'()+_,./:=? -]{1,70}$/.test(boundary) || boundary.endsWith(' ')) {
    throw new RequestError(400, '无效的 multipart boundary');
  }
  const body = await readBody(request, limits.screenshotRequestMaxBytes);
  const start = Buffer.from('--' + boundary);
  const delimiter = Buffer.from('\r\n--' + boundary);
  const crlf = Buffer.from('\r\n');
  const close = Buffer.from('--');
  const invalid = () => new RequestError(400, '截图 multipart 格式不完整');
  const matches = (at, bytes) => body.subarray(at, at + bytes.length).equals(bytes);
  function closing(at) {
    return matches(at, close) && (at + 2 === body.length || matches(at + 2, crlf));
  }
  if (!matches(0, start)) throw invalid();
  let at = start.length;
  const files = [], segments = [], hints = new Map();
  const invalidHint = () => new RequestError(400, '截图查重参数无效', { code: 'INVALID_ARGUMENT' });
  let regularParts = 0, originalBytes = 0;
  while (!closing(at)) {
    if (!matches(at, crlf)) throw invalid();
    const headerEnd = body.indexOf('\r\n\r\n', at + 2);
    if (headerEnd < 0 || headerEnd - at - 2 > 8192) throw invalid();
    const headers = body.toString('latin1', at + 2, headerEnd);
    const fields = new Map();
    for (const line of headers.split('\r\n')) {
      const match = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([^\r\n]*)$/.exec(line);
      if (!match) throw invalid();
      const name = match[1].toLowerCase();
      if (fields.has(name) && ['content-disposition', 'content-type'].includes(name)) throw invalid();
      fields.set(name, match[2]);
    }
    const disposition = fields.get('content-disposition');
    if (!/^form-data(?:\s*;|$)/i.test(disposition ?? '')) throw invalid();
    let params;
    try { params = new MIMEType('multipart/' + disposition).params; }
    catch { throw invalid(); }
    const filename = params.get('filename'), name = params.get('name') ?? '';
    const dataStart = headerEnd + 4;
    let end = body.indexOf(delimiter, dataStart);
    // A boundary prefix inside image bytes only counts if it finishes a delimiter line.
    while (end >= 0 && !matches(end + delimiter.length, crlf) && !closing(end + delimiter.length)) {
      end = body.indexOf(delimiter, end + delimiter.length);
    }
    if (end < 0) throw invalid();
    if (name === 'segment' || name.startsWith('segment.')) {
      if (!filename) throw invalidSegment();
      if (segments.length >= limits.screenshotMaxCount * limits.screenshotMaxParts) throw tooLarge('截图段过多');
      segments.push({ name, file: imageFile({ filename, buffer: body.subarray(dataStart, end) }, limits) });
    } else {
      if (++regularParts > 32) throw invalid();
      if (name === 'rawHashes' || name === 'forceRecognize') {
        if (filename !== null || hints.has(name) || end - dataStart > 2048) throw invalidHint();
        hints.set(name, body.toString('utf8', dataStart, end));
      } else if (filename !== null) {
        checkCount(files.length + 1, limits);
        originalBytes += end - dataStart;
        if (originalBytes > limits.screenshotOriginalsMaxBytes) throw tooLarge('截图原图超过总大小限制');
        files.push(imageFile({ filename, buffer: body.subarray(dataStart, end) }, limits));
      }
    }
    at = end + delimiter.length;
  }
  attachSegments(files, segments, limits);
  checkCount(files.length, limits);
  if (hints.has('rawHashes')) {
    let hashes;
    try { hashes = JSON.parse(hints.get('rawHashes')); } catch { throw invalidHint(); }
    if (!Array.isArray(hashes) || hashes.length !== files.length ||
        hashes.some(hash => hash !== null && (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)))) throw invalidHint();
    // 客户端哈希不参与任何查重或索引写入。
  }
  if (hints.has('forceRecognize')) {
    if (hints.get('forceRecognize') !== '1') throw invalidHint();
    files.forceRecognize = true;
  }
  return files;
}

function checkActor(identity) {
  const { personId, tenantId = identity.tenantKey } = identity;
  const bindingId = normalizeBindingId(identity.bindingId);
  if (typeof personId !== 'string' || !personId.trim() || !bindingId ||
      (identity.tenantKey !== undefined && identity.tenantKey !== tenantId)) {
    throw new RequestError(403, '无效的销售身份或绑定', { code: MOBILE_ERROR_CODES.FORBIDDEN_SCOPE });
  }
  return { ...identity, tenantId, bindingId };
}

function createRateCheck(db, rateLimits) {
  const { perMinute: minutes, perDay: days } = rateLimits == null || rateLimits === 0
    ? { perMinute: 0, perDay: 0 } : { ...defaultRates, ...rateLimits };
  const perMinute = rateLimits?.maxRequestsPerMinute ?? minutes;
  const perDay = rateLimits?.maxImagesPerDay ?? days;
  for (const limit of [perMinute, perDay]) {
    if (limit != null && (!Number.isSafeInteger(limit) || limit < 0)) throw new TypeError('无效的截图频控配置');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS screenshot_rate_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT, actor_key TEXT NOT NULL, bucket_kind TEXT NOT NULL,
    window_at INTEGER NOT NULL, count INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sru_actor_kind_at ON screenshot_rate_usage(actor_key,bucket_kind,window_at);
  CREATE INDEX IF NOT EXISTS idx_sru_window ON screenshot_rate_usage(window_at);`);
  const prune = db.prepare('DELETE FROM screenshot_rate_usage WHERE window_at < ?');
  const usage = db.prepare(`SELECT coalesce(sum(count),0) AS used FROM screenshot_rate_usage
    WHERE actor_key=? AND bucket_kind=? AND window_at>?`);
  const charge = db.prepare('INSERT INTO screenshot_rate_usage(actor_key,bucket_kind,window_at,count) VALUES(?,?,?,?)');
  return (personId, at, count) => {
    immediate(db, () => {
      prune.run(at - day);
      if ((perMinute && usage.get(personId, 'minute', at - minute).used >= perMinute) ||
          (perDay && usage.get(personId, 'day', at - day).used + count > perDay)) {
        throw new RequestError(429, '销售截图识别请求过于频繁', { code: 'RATE_LIMITED' });
      }
      charge.run(personId, 'minute', at, 1);
      charge.run(personId, 'day', at, count);
    });
  };
}

function requireMessages(rows) {
  if (!rows.length) throw new RequestError(422, '截图中未识别到有效聊天消息', { code: 'EMPTY_EXTRACTION' });
  return rows;
}

function messageRows(messages, context, mediaRefs, at, imageCount, keepCut) {
  const visible = requireMessages((Array.isArray(messages) ? messages : []).filter(message => {
    const content = message?.content ?? message?.text;
    return content != null && (typeof content !== 'string' || content.trim());
  }));
  const times = screenshotMessageTimes(visible, at);
  return visible.map((message, index) => {
    const content = message?.content ?? message?.text;
    const direction = message?.direction ?? 'unknown';
    if (typeof content !== 'string' ||
        !['incoming', 'outgoing', 'unknown'].includes(direction) ||
        (message.confidence != null && !Number.isFinite(message.confidence)) ||
        (message.msgType != null && typeof message.msgType !== 'string')) {
      throw new RequestError(422, '识别结果包含无效消息');
    }
    // Only the server supplies identity, batch, media paths and ordering for equal timestamps.
    const candidate = message.imageIndex ?? (imageCount === 1 ? 0 : null);
    const imageIndex = Number.isInteger(candidate) && candidate >= 0 && candidate < imageCount ? candidate : null;
    return { ...context, id: context.batchId + '-' + String(index).padStart(8, '0'), source: 'screenshot_vlm',
      direction, content, msgType: message.msgType ?? 'text', confidence: message.confidence ?? null,
      ...(keepCut && ['t', 'b', true].includes(message.cut) && { cut: true }),
      mediaRef: mediaRefs[imageIndex] ?? null,
      index, imageIndex, ...times[index], observedAt: new Date(at).toISOString() };
  });
}

function confirmationHash(messages, confirmationSchema, painPoint, highRiskConfirmed, riskVersion) {
  // 只摘要客户端可修改的字段。行序有意义，等价时区和首尾空白没有。
  const edits = Array.isArray(messages) ? messages.map(row => ({
    sourceIndex: confirmationSchema === 2 ? row?.sourceIndex : undefined,
    direction: row?.direction, content: typeof row?.content === 'string' ? row.content.trim() : null,
    occurredAt: isoTimestamp(row?.occurredAt),
  })) : messages;
  return digest(JSON.stringify({ messages: edits, confirmationSchema, painPoint: painPoint ?? false, highRiskConfirmed, riskVersion }));
}

function editedRows(messages, draft, at, confirmationSchema, multipleImages) {
  if (confirmationSchema !== undefined) {
    const indices = Array.isArray(messages) ? messages.map(row => row?.sourceIndex) : [];
    if (confirmationSchema !== 2 || !indices.length || new Set(indices).size !== indices.length ||
        indices.some(i => !Number.isInteger(i) || i < 0 || i >= draft.length)) {
      throw new RequestError(422, '请核对截图原始行号', { code: MOBILE_ERROR_CODES.INVALID_ROW_MAPPING });
    }
  }
  // 带唯一原始行号的编辑不能增加行数。长图合并超过 200 行时仍可整批核对。
  if (!Array.isArray(messages) || messages.length < 1 || (confirmationSchema === undefined && messages.length > 200)) {
    throw new RequestError(422, '请确认 1 至 200 条消息');
  }
  const removed = Math.max(0, draft.length - messages.length);
  const byText = confirmationSchema === undefined && removed && multipleImages
    ? Map.groupBy(draft, row => row.content.trim()) : null;
  const edits = messages.map((message, index) => {
    const content = typeof message?.content === 'string' ? message.content.trim() : '';
    if (!['incoming', 'outgoing'].includes(message?.direction)) {
      throw new RequestError(422, '请选择消息方向', { code: 'DIRECTION_REQUIRED' });
    }
    const time = isoTimestamp(message.occurredAt);
    if (!content || [...content].length > 2000 || time === null || time > at + 5 * minute) {
      throw new RequestError(422, '消息内容或时间无效');
    }
    const candidates = confirmationSchema === 2 ? [draft[message.sourceIndex]] : draft.slice(index, index + removed + 1);
    const same = byText?.get(content) ?? candidates.filter(row => row.content.trim() === content);
    return { direction: message.direction, content, time, candidates: same.length ? same : candidates };
  });
  if (byText && (edits.some(edit => edit.candidates.length !== 1) ||
      new Set(edits.map(edit => edit.candidates[0])).size !== edits.length)) {
    // 原文无法一一对应时按保留顺序正反对齐，最早和最晚位置一致才有唯一解。
    let first = -1, last = draft.length;
    for (const edit of edits) {
      first = edit.candidates.find(row => row.index > first)?.index;
      edit.first = first;
    }
    for (let i = edits.length - 1; i >= 0; i--) {
      const edit = edits[i];
      const latest = edit.candidates.findLast(row => row.index < last);
      if (!latest || latest.index !== edit.first) {
        throw new RequestError(422, '请更新客户端后重新确认', { code: MOBILE_ERROR_CODES.AMBIGUOUS_ROW_MAPPING });
      }
      last = latest.index;
      edit.candidates = [latest];
    }
  }
  return edits.map(({ candidates, direction, content, time }, index) => {
    const original = candidates.length === 1 ? candidates[0] : draft[index];
    const timeEstimated = candidates.some(row => {
      if (!row.timeEstimated) return false;
      const originalTime = isoTimestamp(row.occurredAt);
      // 时间框只回传到分钟，省略秒和毫秒也表示保留原时间。
      return originalTime !== null && (time === originalTime || time === Math.floor(originalTime / minute) * minute);
    });
    return { ...(original ?? draft[0]), index, id: draft[0].batchId + '-' + String(index).padStart(8, '0'),
      imageIndex: original?.imageIndex ?? null, timeText: original?.timeText ?? null, timeEstimated,
      mediaRef: original?.mediaRef ?? null, msgType: original?.msgType ?? 'text', confidence: original?.confidence ?? null,
      direction, content, occurredAt: new Date(time).toISOString() };
  });
}

// 临时段名不符合原图引用格式，签名媒体接口也不能读取。
function segmentRef(batchId, ordinal) {
  const dir = 'screenshot-' + batchId;
  if (screenshotBatchForRef(dir + '/1.jpg') !== batchId || !Number.isSafeInteger(ordinal) || ordinal < 0) {
    throw new Error('无效的截图段路径');
  }
  return dir + '/segment-' + ordinal + '.tmp';
}

async function saveImages(root, batchId, images, pieces, at) {
  if (!root) return [];
  // The caller's filenames and business identifiers never become path components.
  const dir = 'screenshot-' + batchId;
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(join(root, dir), { mode: 0o700 });
  const refs = [];
  try {
    for (const [index, image] of images.entries()) {
      const ref = dir + '/' + (index + 1) + '.' + extensions[image.mimeType];
      refs.push(ref);
      await writeFile(join(root, ref), image.buffer, { flag: 'wx', mode: 0o600 });
      await utimes(join(root, ref), new Date(at), new Date(at));
    }
    const mediaRefs = refs.slice();
    for (const [ordinal, buffer] of pieces) {
      const ref = segmentRef(batchId, ordinal);
      refs.push(ref);
      await writeFile(join(root, ref), buffer, { flag: 'wx', mode: 0o600 });
      await utimes(join(root, ref), new Date(at), new Date(at));
    }
    return mediaRefs;
  } catch (error) {
    await removeImages(root, dir, refs);
    throw error;
  }
}

async function removeImages(root, dir, refs) {
  for (const ref of refs) await ignoreMissing(() => unlink(join(root, ref)));
  await ignoreMissing(() => rmdir(join(root, dir)));
}

async function ignoreMissing(operation) {
  try { return await operation(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function draftResponse({ batchId, name, partnerTitle, mismatchReason, duplicateImages, alreadyUploaded, expiresAt, rows, includeCut = false }) {
  return { status: 'pending_confirmation', confirmationSchema: 2, mismatchWarning: Boolean(mismatchReason), duplicateImages,
    alreadyUploaded, ...(mismatchReason && { code: MOBILE_ERROR_CODES.SCREENSHOT_MISMATCH }),
    pendingBatchId: batchId, expiresAt: new Date(expiresAt).toISOString(), partnerTitle, customerName: name, mismatchReason,
    messages: rows.map(({ index, direction, content, msgType, imageIndex, occurredAt, timeText, timeEstimated, confidence, alreadyUploaded, cut }) =>
      ({ index, direction, content, msgType, imageIndex, occurredAt, timeText, timeEstimated, confidence,
        ...(includeCut && cut === true && { cut: true }),
        ...(alreadyUploaded && { alreadyUploaded }) })) };
}

function reviewRisk(batchId, ...reasons) {
  const riskReasons = reasons.filter(Boolean);
  return { highRisk: riskReasons.length > 0, riskVersion: digest(JSON.stringify([batchId, riskReasons])), riskReasons };
}

export function restoreScreenshotRisk(row) {
  const risk = JSON.parse(row.upload_json ?? '{}').risk;
  return risk ?? reviewRisk(row.batch_id, row.mismatch_reason);
}

export function restoreScreenshotDraft(row, { includeCut = false } = {}) {
  const rows = JSON.parse(row.payload_json);
  const meta = JSON.parse(row.upload_json ?? '{}');
  return { ...restoreScreenshotRisk(row), ...draftResponse({ batchId: row.batch_id, name: row.customer_name, partnerTitle: row.partner_title,
    mismatchReason: row.mismatch_reason || null, duplicateImages: meta.duplicateImages ?? [],
    alreadyUploaded: meta.alreadyUploaded ?? rows.some(message => message.alreadyUploaded), expiresAt: row.expires_at, rows, includeCut }) };
}

export function createScreenshotService({ sourceEnv, enqueuePrivateReview, db, evidenceStore, parseWithVlm, assertCanWrite, canRead, storageDir, requireAutomaticGuard = false, limits = DEFAULT_LIMITS,
  rateLimits = defaultRates, onCommitted, onFiled, redlineService, onCommitInTx, recordTouch, recordPainPoint, customerVersion, queueDossier, now = Date.now }) {
  limits = { ...DEFAULT_LIMITS, ...limits };
  const forbidden = () => new RequestError(403, '无权写入该客户截图', { code: 'FORBIDDEN' });
  if (typeof assertCanWrite !== 'function') throw forbidden();
  function authorize(actor, { tenantKey, corpId, customerId }, action) {
    try {
      const result = assertCanWrite(db, actor, { tenantId: tenantKey, corpId, customerId, action });
      if (typeof result?.then === 'function') {
        Promise.resolve(result).catch(() => {});
        throw forbidden();
      }
      if (result === false) throw forbidden();
      return result;
    } catch (error) {
      if (error instanceof RequestError && error.code === 'READ_ONLY') throw error;
      throw forbidden();
    }
  }
  function ownerOf(authorized, customer) {
    return authorized?.owner?.id ?? authorized?.ownerId ?? customer?.owner?.id ?? customer?.ownerId ?? null;
  }
  function commitRows(rows, { batchId, tenantKey, corpId, customerId, personId, bindingId, ownerId }, at) {
    const result = evidenceStore.appendMessages(requireMessages(rows));
    db.prepare(`INSERT INTO confirmed_screenshot_batches (batch_id,tenant_id,corp_id,customer_id,
      evidence_ids_json,committed_at,person_id,binding_id,owner_id) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(batchId, tenantKey, corpId, customerId, JSON.stringify(result.evidenceIds), at, personId, bindingId, ownerId);
    const enqueue = redlineService?.enqueuePendingScan ?? onCommitInTx;
    const inserted = new Set(result.ids);
    let incoming = 0;
    for (const row of rows) {
      if (!inserted.has(row.id)) continue;
      if (row.direction === 'incoming' && !screenshotCall(row.content)) incoming++;
      if (!enqueue || row.direction !== 'outgoing') continue;
      const pending = enqueue({ tenantKey, corpId, customerId, ownerId, evidenceId: row.id, evidenceVersion: row.version ?? 1 }, db);
      if (typeof pending?.then === 'function') {
        Promise.resolve(pending).catch(() => {});
        throw new TypeError('Screenshot commit hook must be synchronous');
      }
    }
    return { ...result, incoming };
  }
  const index = createScreenshotIndex(db);
  const checkRate = createRateCheck(db, rateLimits);
  async function hashLegacyImages(scope) {
    if (!storageDir) return;
    const legacy = db.prepare(`SELECT p.batch_id,p.media_refs_json ${confirmedImages} AND p.image_hashes_json IS NULL`).all(...scope);
    for (const batch of legacy) {
      const hashes = [];
      for (const ref of JSON.parse(batch.media_refs_json)) {
        const bytes = screenshotBatchForRef(ref) === batch.batch_id && await ignoreMissing(() => readFile(join(storageDir, ref)));
        hashes.push(bytes ? digest(bytes) : null);
      }
      db.prepare('UPDATE pending_screenshot_batches SET image_hashes_json=? WHERE batch_id=? AND image_hashes_json IS NULL')
        .run(JSON.stringify(hashes), batch.batch_id);
      index.backfill(batch.batch_id);
    }
  }
  function notify(context, result, messages) {
    if (redlineService && result.ids.length) setImmediate(() => Promise.resolve()
      .then(() => redlineService.drainPendingScans()).catch(error => process.emitWarning(error)));
    if (!onCommitted) return;
    const inserted = new Set(result.ids);
    const committedMessages = messages.filter(row => inserted.has(row.id)).map(row => ({ ...row }));
    setImmediate(() => Promise.resolve().then(() => onCommitted({ ...context, insertedIds: result.ids, messages: committedMessages }))
      .catch(error => process.emitWarning(error instanceof Error ? error : String(error))));
  }

  async function prepare({ customer, files, admit, onReserved, onSaveError, forceRecognize = files?.forceRecognize, ...identity }) {
    const actor = checkActor(identity);
    const { personId, tenantId: tenantKey, corpId, bindingId } = actor;
    const externalUserid = customer?.externalUserid ?? customer?.externalId ?? customer?.wecom?.externalId;
    const derivedId = validWeComId(externalUserid) ? weComCustomerId(corpId, externalUserid) : null;
    const customerId = customer?.id ?? customer?.customerId ?? derivedId;
    checkEvidenceScope(tenantKey, corpId, customerId);
    if ((externalUserid != null && customerId !== derivedId) ||
        [customer.corpId, customer.wecom?.corpId].some(id => id != null && id !== corpId) ||
        (customer.tenantKey != null && customer.tenantKey !== tenantKey)) {
      throw new RequestError(403, '客户归属不一致', { code: MOBILE_ERROR_CODES.FORBIDDEN_SCOPE });
    }
    if (typeof customer.name !== 'string' || !customer.name.trim()) throw new RequestError(400, '缺少客户姓名');
    const context = { tenantKey, corpId, customerId, batchId: randomUUID() };
    immediate(db, () => authorize(actor, context, 'screenshot_upload'));
    checkCount(Array.isArray(files) ? files.length : 0, limits);
    const submitted = files.map(file => imageFile(file, limits));
    const bytes = submitted.reduce((sum, image) => sum + image.buffer.length, 0);
    if (bytes > Math.min(limits.screenshotOriginalsMaxBytes, limits.screenshotRequestMaxBytes)) {
      throw tooLarge('截图请求超过总大小限制');
    }
    const at = now();
    checkRate(personId, at, submitted.length);
    const submittedHashes = submitted.map(image => digest(image.buffer));
    const { batchId } = context;
    await hashLegacyImages([tenantKey, corpId, customerId]);
    const { originals, summary, originalSlots } = immediate(db, () => {
      authorize(actor, context, 'screenshot_reserve');
      index.expire(now());
      const unique = new Map(), originals = [], duplicateImages = [], originalSlots = [];
      let gap = false;
      const items = submittedHashes.map((hash, originalIndex) => {
        if (unique.has(hash)) {
          duplicateImages.push(originalIndex);
          const first = unique.get(hash);
          originalSlots.push(originalSlots[first.originalIndex]);
          return { ...first, originalIndex };
        }
        const { hit, sameBinding, crossCustomerWarning } = index.lookup(actor, context, hash, now(), canRead);
        const skip = hit && (!sameBinding || !forceRecognize || hit.state === 'inflight_duplicate');
        const item = { originalIndex, dedupeState: skip ? hit.state : 'new', sameBinding, crossCustomerWarning };
        if (skip) {
          if (sameBinding) item[hit.state === 'confirmed_duplicate' ? 'confirmedBatchId' : 'pendingBatchId'] = hit.batch_id;
          originalSlots.push(null);
          gap = true;
        } else {
          item.pendingBatchId = batchId;
          originalSlots.push(originals.length);
          originals.push({ hash, originalIndex, gap });
          gap = false;
        }
        unique.set(hash, item);
        return item;
      });
      const ids = key => [...new Set(items.map(item => item[key]).filter(Boolean))];
      const coachContextBatchIds = ids('confirmedBatchId'), pendingBatchIds = ids('pendingBatchId');
      const restricted = items.some(item => !item.sameBinding);
      const inflight = items.find(item => item.sameBinding && item.dedupeState === 'inflight_duplicate');
      const pendingBatchId = originals.length ? batchId : inflight?.pendingBatchId ?? pendingBatchIds[0];
      const risk = reviewRisk(pendingBatchId ?? batchId, items.some(item => item.crossCustomerWarning &&
        (!originals.length || item.pendingBatchId === batchId)) && 'cross_customer');
      const summary = { ...risk, originalCount: files.length, duplicateImages, items, pendingBatchIds, pendingBatchId,
        coachContextBatchIds, coachReuseEligible: !restricted && coachContextBatchIds.length > 0,
        ...(restricted && { readOnlyHint: '部分截图由其他企微绑定上传，请切回原绑定核对。' }),
        status: originals.length || inflight ? 'recognizing' : restricted || pendingBatchId ? 'pending_confirmation' : 'all_reused' };
      if (originals.length) {
        index.reserve(actor, context, originals.map(item => item.hash), now());
        admit?.(batchId);
      } else if (!inflight && pendingBatchId) {
        const pending = db.prepare('SELECT * FROM pending_screenshot_batches WHERE batch_id=?').get(pendingBatchId);
        return { summary: { ...summary, ...restoreScreenshotDraft(pending), duplicateImages } };
      }
      return { originals, summary, originalSlots };
    });
    if (!originals?.length) return { summary };
    const images = originals.map(item => submitted[item.originalIndex]);
    const segments = [], pieces = new Map();
    for (const [slot, { originalIndex, gap }] of originals.entries()) {
      const slices = files[originalIndex].segments;
      if (!slices) segments.push({ slot, part: 0, parts: 1, gap });
      else for (const { part, parts, top, height, buffer } of slices) {
        pieces.set(segments.length, buffer);
        segments.push({ slot, part, parts, top, height, hash: digest(buffer), gap: gap && part === 0 });
      }
    }
    onReserved?.(batchId);
    try {
      const mediaRefs = await saveImages(storageDir, batchId, images, pieces, at);
      return { actor, images, summary, batch: { ...context, at, mediaRefs, hashes: originals.map(item => item.hash),
        segments, indices: originals.map(item => item.originalIndex), summary,
        risk: { highRisk: summary.highRisk, riskVersion: summary.riskVersion, riskReasons: summary.riskReasons },
        originalBytes: images.reduce((sum, image) => sum + image.buffer.length, 0),
        duplicateImages: summary.duplicateImages, originalSlots, externalUserid: externalUserid ?? null } };
    } catch (error) {
      onSaveError?.(batchId);
      index.release(batchId);
      throw error;
    }
  }

  async function checkedFile(ref, hash) {
    const bytes = await ignoreMissing(() => readFile(join(storageDir, ref)));
    if (!bytes || digest(bytes) !== hash) {
      throw new RequestError(404, '找不到截图文件', { code: 'MEDIA_NOT_FOUND' });
    }
    return imageFile(bytes, limits);
  }

  function loadOriginal({ batchId, mediaRefs, hashes }, slot) {
    if (screenshotBatchForRef(mediaRefs[slot]) !== batchId) throw new Error('无效的截图路径');
    return checkedFile(mediaRefs[slot], hashes[slot]);
  }

  function loadSegment(batch, ordinal) {
    const { slot, hash } = batch.segments[ordinal];
    return hash ? checkedFile(segmentRef(batch.batchId, ordinal), hash) : loadOriginal(batch, slot);
  }

  async function removeSegments({ batchId, segments = [] }) {
    if (!storageDir) return;
    for (const [ordinal, segment] of segments.entries()) {
      if (segment.hash) await ignoreMissing(() => unlink(join(storageDir, segmentRef(batchId, ordinal))));
    }
  }

  async function removeBatch(batch) {
    const { batchId, mediaRefs } = batch;
    index.release(batchId);
    if (!storageDir || !mediaRefs.length) return;
    if (mediaRefs.some(ref => screenshotBatchForRef(ref) !== batchId)) throw new Error('无效的截图路径');
    await removeSegments(batch);
    await removeImages(storageDir, 'screenshot-' + batchId, mediaRefs);
  }

  function extract(batch, result, { seamsMerged = false, keepCut = false } = {}) {
    const { batchId, tenantKey, corpId, customerId, externalUserid, mediaRefs, at, hashes } = batch;
    const rows = messageRows(result?.messages, { batchId, tenantKey, corpId, customerId, externalUserid,
      ...(seamsMerged && { seamsMerged }) }, mediaRefs, at, hashes.length, keepCut);
    return { rows, partnerTitle: typeof result?.chatPartnerTitle === 'string' ? result.chatPartnerTitle : '',
      titleConflict: result?.titleConflict === true };
  }

  async function stage(batch, { rows, partnerTitle, titleConflict }, review, onConflictFree) {
    const { tenantKey, corpId, customerId, batchId, hashes, mediaRefs, indices, duplicateImages } = batch;
    const scope = [tenantKey, corpId, customerId];
    const context = { tenantKey, corpId, customerId, batchId };
    const title = normalizeTitle(partnerTitle);
    // 分段调用没有读过原图。恢复时也可能直接使用之前已落库的段结果。
    if (storageDir) {
      for (const slot of mediaRefs.keys()) await loadOriginal(batch, slot);
    }
    await removeSegments(batch);
    await hashLegacyImages(scope);
    return immediate(db, () => {
      // 领取结果、复核姓名与写入必须在同一事务内，放弃和易主不能留下晚到的草稿。
      const { actor: identity, customer } = review();
      const actor = checkActor(identity);
      const { personId, bindingId } = actor;
      const { name, ambiguousName, titlesChanged } = customer;
      const matched = matchesTitle(title, customer);
      const mismatchReason = ambiguousName === true ? 'ambiguous_name'
        : !title ? 'missing_title' : titlesChanged || titleConflict || !matched ? 'title_mismatch' : null;
      const createdAt = now();
      const authorized = authorize(actor, context, 'screenshot_stage');
      const checks = hashes.map(hash => index.lookup(actor, context, hash, createdAt, canRead));
      // 只通过内部回调放行，不把不可见的跨户冲突写入草稿或响应。
      if (!checks.some(check => check.crossCustomerConflict)) onConflictFree?.(actor);
      const risk = reviewRisk(batchId, mismatchReason, checks.some(check => check.crossCustomerWarning) && 'cross_customer');
      const alreadyUploaded = checks.some(check => check.alreadyUploaded);
      const summary = batch.summary;
      for (const item of summary?.items ?? []) {
        const slot = batch.originalSlots[item.originalIndex];
        if (slot != null) item.crossCustomerWarning = checks[slot].crossCustomerWarning;
      }
      for (const row of rows) {
        if (row.imageIndex === null) continue;
        if (checks[row.imageIndex].alreadyUploaded) row.alreadyUploaded = true;
        // 哈希和文件名按去掉重复图片后的序号存储，客户端仍看上传时的原序号。
        row.imageSlot = row.imageIndex;
        row.imageIndex = indices[row.imageIndex];
      }
      db.prepare(`INSERT INTO pending_screenshot_batches (batch_id, person_id,
          binding_id, tenant_key, corp_id, customer_id, partner_title, customer_name, mismatch_reason,
          payload_json, media_refs_json, created_at, expires_at, owner_id, image_hashes_json, upload_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(batchId, personId, bindingId, tenantKey, corpId, customerId, partnerTitle, name,
          mismatchReason ?? '', JSON.stringify(rows), JSON.stringify(mediaRefs), createdAt, createdAt + day, ownerOf(authorized, customer), JSON.stringify(hashes),
          JSON.stringify({ risk, duplicateImages, originalSlots: batch.originalSlots, alreadyUploaded,
            uploadedAt: batch.at, segmentCount: batch.segments.length }));
      index.finish(batchId);
      const draft = draftResponse({ batchId, name, partnerTitle, mismatchReason, duplicateImages,
        alreadyUploaded, expiresAt: createdAt + day, rows });
      const waiting = summary?.items.some(item => item.sameBinding && item.dedupeState === 'inflight_duplicate' &&
        db.prepare('SELECT 1 FROM screenshot_image_index WHERE batch_id=? AND reserved_until IS NOT NULL').get(item.pendingBatchId));
      return { ...summary, ...risk, ...draft, ...(waiting && { status: 'recognizing' }),
        originalCount: batch.originalSlots?.length ?? indices.length + duplicateImages.length };
    });
  }

  async function upload({ customer, files, reviewCustomer, ...identity }) {
    const { actor, images, batch, summary } = await prepare({ ...identity, customer, files });
    if (!batch) return summary;
    try {
      const parsed = extract(batch, await parseWithVlm({ images, customer }));
      return await stage(batch, parsed, () => ({ actor, customer: reviewCustomer ? reviewCustomer() : customer }));
    } catch (error) {
      await removeBatch(batch);
      throw error;
    }
  }

  function batchContext(customerId, pendingBatchId, identity) {
    const actor = checkActor(identity);
    const { personId, tenantId: tenantKey, corpId, bindingId } = actor;
    const context = { tenantKey, corpId, customerId, batchId: pendingBatchId };
    checkEvidenceScope(tenantKey, corpId, customerId);
    if (typeof pendingBatchId !== 'string') throw new RequestError(400, '缺少待确认批次');
    return { actor, context, personId, bindingId };
  }

  function pendingFor({ actor, context, personId, bindingId }, action, requestHash) {
    const { batchId: pendingBatchId, tenantKey, corpId, customerId } = context;
    const batch = db.prepare('SELECT * FROM pending_screenshot_batches WHERE batch_id=?').get(pendingBatchId);
    if (!batch) {
      const confirmed = db.prepare(`SELECT 1 FROM confirmed_screenshot_batches WHERE batch_id=? AND tenant_id=? AND
        corp_id=? AND customer_id=? AND person_id=? AND binding_id=?`).get(pendingBatchId, tenantKey, corpId, customerId, personId, bindingId);
      if (confirmed) {
        authorize(actor, context, action);
        throw new RequestError(409, '批次已经确认', { code: MOBILE_ERROR_CODES.ALREADY_RESOLVED });
      }
      throw new RequestError(404, '待确认批次不存在');
    }
    if (batch.person_id !== personId || batch.binding_id !== bindingId || batch.tenant_key !== tenantKey ||
        batch.corp_id !== corpId || batch.customer_id !== customerId) {
      throw new RequestError(403, '无权确认该批次', { code: MOBILE_ERROR_CODES.FORBIDDEN_SCOPE });
    }
    const authorized = authorize(actor, context, action);
    if (batch.confirmed_at != null && action === 'screenshot_confirm') {
      if (!evidenceStore.getConfirmedBatch({ tenantKey, corpId, customerId, batchId: pendingBatchId, personId, bindingId })) {
        throw new RequestError(409, '截图证据已撤销', { code: MOBILE_ERROR_CODES.EVIDENCE_REVOKED });
      }
      const saved = JSON.parse(batch.payload_json);
      if (saved.receipt && saved.requestHash === requestHash) return { replay: { ...saved.receipt, replayed: true } };
    }
    if (batch.confirmed_at != null || (batch.discarding_at != null && action !== 'screenshot_discard')) {
      throw new RequestError(409, '批次已处理', { code: MOBILE_ERROR_CODES.ALREADY_RESOLVED });
    }
    const at = now();
    if (batch.expires_at <= at) throw new RequestError(404, '待确认批次已过期');
    return { batch, authorized, at };
  }

  function checkAutomatic({ actor, context }, batch, authorized, at, hashes, refs, guard) {
    // Core 必须提供任务守卫。独立服务的旧 confirm(input, true) 按原始预占槽位核对。
    if (requireAutomaticGuard && !guard) throw new AutomaticReviewRequired();
    const expected = guard?.batch.hashes ?? db.prepare(
      'SELECT hash FROM screenshot_image_index WHERE batch_id=? ORDER BY slot'
    ).all(context.batchId).map(row => row.hash);
    if (!Array.isArray(hashes) || !hashes.length || hashes.length !== expected.length ||
        hashes.some((hash, slot) => !hash || hash !== expected[slot]) ||
        (guard && JSON.stringify(refs) !== JSON.stringify(guard.batch.mediaRefs))) throw new AutomaticReviewRequired();
    index.expire(at);
    for (const hash of hashes) {
      const check = index.lookup(actor, context, hash, at, canRead);
      if (check.crossCustomerConflict || check.crossCustomerWarning || check.alreadyUploaded) throw new AutomaticReviewRequired();
    }
    const fresh = guard ? guard.review() : authorized === true ? { name: batch.customer_name } : authorized;
    if (!fresh || fresh.ambiguousName || fresh.titlesChanged || !matchesTitle(normalizeTitle(batch.partner_title), fresh) ||
        ownerOf(authorized) !== batch.owner_id) throw new AutomaticReviewRequired();
  }

  async function confirm({ customerId, pendingBatchId, messages, confirmationSchema, painPoint, includeAnchors, coachEligible, highRiskConfirmed, riskVersion, ...identity }, automatic = false, guard) {
    const input = batchContext(customerId, pendingBatchId, identity);
    const { context, personId, bindingId } = input;
    const requestHash = confirmationHash(messages, confirmationSchema, painPoint, highRiskConfirmed, riskVersion);
    // 落草稿后再读原图，文件 I/O 留在同步写事务外。事务内按同一份任务快照核对哈希和引用。
    if (automatic && guard) {
      for (const slot of guard.batch.hashes.keys()) await loadOriginal(guard.batch, slot);
    }
    const { result, rows, receipt } = immediate(db, () => {
      const { batch, authorized, at, replay } = pendingFor(input, 'screenshot_confirm', requestHash);
      if (replay) return { receipt: replay };
      const draft = JSON.parse(batch.payload_json);
      const risk = restoreScreenshotRisk(batch);
      if (risk.highRisk && (highRiskConfirmed !== true || riskVersion !== risk.riskVersion ||
          confirmationSchema !== 2 || !Array.isArray(messages) || messages.length !== draft.length ||
          messages.some(row => !Number.isInteger(row?.sourceIndex) || row.sourceIndex < 0 || row.sourceIndex >= draft.length ||
            typeof row.content !== 'string' || !row.content.trim() || row.occurredAt == null) ||
          new Set(messages.map(row => row.sourceIndex)).size !== draft.length)) {
        throw new RequestError(409, '请按最新风险提示逐条核对截图后确认', { code: MOBILE_ERROR_CODES.HIGH_RISK_REVIEW_REQUIRED });
      }
      const hashes = JSON.parse(batch.image_hashes_json ?? '[]'), refs = JSON.parse(batch.media_refs_json);
      if (automatic) checkAutomatic(input, batch, authorized, at, hashes, refs, guard);
      const rows = messages === undefined && confirmationSchema === undefined
        ? draft : editedRows(messages, draft, at, confirmationSchema, Math.max(hashes.length, refs.length) > 1);
      if (rows.some(row => !['incoming','outgoing'].includes(row.direction))) {
        throw new RequestError(422, '请选择消息方向', { code: 'DIRECTION_REQUIRED' });
      }
      const imageSlots = rows.map(row => row.imageIndex == null ? null :
        row.imageSlot ?? (row.mediaRef ? refs.indexOf(row.mediaRef) : row.imageIndex));
      for (const [i, row] of rows.entries()) row.imageHash = hashes[imageSlots[i]];
      const result = commitRows(rows, { ...context, personId, bindingId, ownerId: ownerOf(authorized, { ownerId: batch.owner_id }) }, at);
      const event = { at: new Date(at).toISOString(), source: 'screenshot',
        sourceId: pendingBatchId, employeeId: personId, actor: input.actor.personName };
      if (result.inserted > 0) recordTouch?.(customerId, event);
      queueDossier?.(customerId, db, event);
      // 人工标记以确认时间归日，即使整批复用也保留。
      if (painPoint === true) recordPainPoint?.(customerId, { ...event, employeeId: input.actor.realActorId ?? personId });
      const receipt = { status: 'committed', ...(automatic === true && { filing: 'automatic-double-read' }), batchId: pendingBatchId, customerId,
        insertedCount: result.inserted, dedupedCount: result.deduped, dedupSkippedCount: result.deduped,
        customerVersion: customerVersion?.(customerId) ?? null, coachEligible: Boolean(coachEligible?.(result.incoming)) };
      if (includeAnchors === true) receipt.messageAnchors = result.evidenceIds;
      if (rows.some(row => screenshotCall(row.content))) {
        receipt.callAnchors = rows.flatMap((row,index) => screenshotCall(row.content)
          ? [{ index, anchor:result.evidenceIds[index] }] : []);
      }
      const payload = { batchId: pendingBatchId, evidenceIds: result.evidenceIds, confirmedAt: at,
        ...(hashes.length > 1 || imageSlots.includes(null) ? { imageSlots } : {}), requestHash, receipt };
      db.prepare('UPDATE pending_screenshot_batches SET confirmed_at=?, payload_json=? WHERE batch_id=?')
        .run(at, JSON.stringify(payload), pendingBatchId);
      if (result.inserted > 0) autoResumeDisposition(db, { ...context, sourceEnv, actorId:personId, reason:'new_screenshot', at });
      if (result.inserted > 0) enqueuePrivateReview?.(db, { kind:'screenshot', sourceId:pendingBatchId,
        customerId, ownerId:personId, bindingId });
      return { result, rows, receipt };
    });
    if (result?.inserted) {
      try { onFiled?.(customerId); } catch { /* 研判失败不影响已提交的入档 */ }
    }
    if (result) notify({ ...context, personId, bindingId }, result, rows);
    return receipt;
  }

  async function discard({ customerId, pendingBatchId, ...identity }) {
    const input = batchContext(customerId, pendingBatchId, identity);
    const refs = immediate(db, () => {
      const { batch, at } = pendingFor(input, 'screenshot_discard');
      db.prepare('UPDATE pending_screenshot_batches SET discarding_at=? WHERE batch_id=?').run(at, pendingBatchId);
      return JSON.parse(batch.media_refs_json);
    });
    if (storageDir && refs.length) await removeImages(storageDir, 'screenshot-' + pendingBatchId, refs);
    db.prepare('DELETE FROM pending_screenshot_batches WHERE batch_id=? AND discarding_at IS NOT NULL').run(pendingBatchId);
    return { status: 'discarded' };
  }

  async function cleanupExpired({ retentionDays = limits.screenshotRetentionDays } = {}) {
    if (!Number.isFinite(retentionDays) || retentionDays < 0) throw new TypeError('无效的原图留存天数');
    const at = now();
    const expiredBatches = db.prepare('DELETE FROM pending_screenshot_batches WHERE confirmed_at IS NULL AND expires_at<=?').run(at).changes;
    const activeJob = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='screenshot_jobs'").get()
      && db.prepare("SELECT 1 FROM screenshot_jobs WHERE batch_id=? AND state!='failed'");
    let removedFiles = 0;
    const dirs = storageDir && await ignoreMissing(() => readdir(storageDir, { withFileTypes: true }));
    for (const dir of dirs || []) {
      if (!dir.isDirectory() || !/^screenshot-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(dir.name)) continue;
      const directory = join(storageDir, dir.name);
      const entries = await ignoreMissing(() => readdir(directory, { withFileTypes: true }));
      let removedFromDir = 0;
      for (const entry of entries ?? []) {
        const temporary = /^segment-\d+\.tmp$/.test(entry.name);
        if (!entry.isFile() || !temporary && !/^[1-9]\d*\.(jpg|png|webp)$/.test(entry.name)) continue;
        const path = join(directory, entry.name);
        const info = await ignoreMissing(() => stat(path));
        if (info && (temporary ? info.mtimeMs <= at - 60 * minute && !activeJob?.get(dir.name.slice('screenshot-'.length))
          : info.mtimeMs <= at - retentionDays * day)) {
          await ignoreMissing(() => unlink(path));
          removedFromDir++;
        }
      }
      removedFiles += removedFromDir;
      if (removedFromDir && removedFromDir === entries.length) await ignoreMissing(() => rmdir(directory));
    }
    return { expiredBatches, removedFiles };
  }
  return { upload, prepare, index, loadSegment, removeBatch, removeSegments, extract, stage, confirm, discard, cleanupExpired };
}
