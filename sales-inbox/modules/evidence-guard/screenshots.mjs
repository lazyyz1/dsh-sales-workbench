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

const minute = 60_000;
const day = 24 * 60 * minute;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');
const riff = Buffer.from('RIFF');
const webp = Buffer.from('WEBP');
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const defaultRates = { perMinute: 10, perDay: 200 };
const normalizeTitle = title => typeof title === 'string' ? title.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '';
const tooLarge = message => new RequestError(413, message, { code: MOBILE_ERROR_CODES.PAYLOAD_TOO_LARGE });
const digest = buffer => createHash('sha256').update(buffer).digest('hex');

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
  const files = [];
  let partCount = 0;
  while (!closing(at)) {
    if (++partCount > 32) throw invalid();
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
    let filename;
    try { filename = new MIMEType('multipart/' + disposition).params.get('filename'); }
    catch { throw invalid(); }
    const dataStart = headerEnd + 4;
    let end = body.indexOf(delimiter, dataStart);
    // A boundary prefix inside image bytes only counts if it finishes a delimiter line.
    while (end >= 0 && !matches(end + delimiter.length, crlf) && !closing(end + delimiter.length)) {
      end = body.indexOf(delimiter, end + delimiter.length);
    }
    if (end < 0) throw invalid();
    if (filename !== null) {
      checkCount(files.length + 1, limits);
      files.push(imageFile({ filename, buffer: body.subarray(dataStart, end) }, limits));
    }
    at = end + delimiter.length;
  }
  checkCount(files.length, limits);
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

function messageRows(messages, context, mediaRefs, at, imageCount) {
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
      mediaRef: mediaRefs[imageIndex] ?? null,
      index, imageIndex, ...times[index], observedAt: new Date(at).toISOString() };
  });
}

function editedRows(messages, draft, at) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 200) {
    throw new RequestError(422, '请确认 1 至 200 条消息');
  }
  const removed = Math.max(0, draft.length - messages.length);
  return messages.map((message, index) => {
    const content = typeof message?.content === 'string' ? message.content.trim() : '';
    if (!['incoming', 'outgoing'].includes(message?.direction)) {
      throw new RequestError(422, '请选择消息方向', { code: 'DIRECTION_REQUIRED' });
    }
    const time = isoTimestamp(message.occurredAt);
    if (!content || [...content].length > 2000 || time === null || time > at + 5 * minute) {
      throw new RequestError(422, '消息内容或时间无效');
    }
    const original = draft[index];
    // 两端整批回传且没有原行 ID。删除前面的行后，按保留顺序和原文缩小候选范围。
    const candidates = draft.slice(index, index + removed + 1);
    const sameContent = candidates.filter(row => row.content.trim() === content);
    const timeEstimated = (sameContent.length ? sameContent : candidates).some(row => {
      if (!row.timeEstimated) return false;
      const originalTime = isoTimestamp(row.occurredAt);
      // 时间框只回传到分钟，省略秒和毫秒也表示保留原时间。
      return originalTime !== null && (time === originalTime || time === Math.floor(originalTime / minute) * minute);
    });
    return { ...(original ?? draft[0]), index, id: draft[0].batchId + '-' + String(index).padStart(8, '0'),
      imageIndex: original?.imageIndex ?? null, timeText: original?.timeText ?? null, timeEstimated,
      mediaRef: original?.mediaRef ?? null, msgType: original?.msgType ?? 'text', confidence: original?.confidence ?? null,
      direction: message.direction, content, occurredAt: new Date(time).toISOString() };
  });
}

async function saveImages(root, batchId, images, at) {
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
    return refs;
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

export function createScreenshotService({ db, evidenceStore, parseWithVlm, assertCanWrite, storageDir, limits = DEFAULT_LIMITS,
  rateLimits = defaultRates, onCommitted, redlineService, onCommitInTx, recordTouch, customerVersion, queueDossier, now = Date.now }) {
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
    if (enqueue) {
      const inserted = new Set(result.ids);
      for (const row of rows) {
        if (!inserted.has(row.id) || row.direction !== 'outgoing') continue;
        const pending = enqueue({ tenantKey, corpId, customerId, ownerId, evidenceId: row.id, evidenceVersion: row.version ?? 1 }, db);
        if (typeof pending?.then === 'function') {
          Promise.resolve(pending).catch(() => {});
          throw new TypeError('Screenshot commit hook must be synchronous');
        }
      }
    }
    return result;
  }
  const checkRate = createRateCheck(db, rateLimits);
  async function hashLegacyImages(scope) {
    if (!storageDir) return;
    const legacy = db.prepare(`SELECT p.batch_id,p.media_refs_json ${confirmedImages} AND p.image_hashes_json IS NULL`).all(...scope);
    for (const batch of legacy) {
      const hashes = [];
      for (const ref of JSON.parse(batch.media_refs_json)) {
        if (screenshotBatchForRef(ref) !== batch.batch_id) continue;
        const bytes = await ignoreMissing(() => readFile(join(storageDir, ref)));
        if (bytes) hashes.push(digest(bytes));
      }
      db.prepare('UPDATE pending_screenshot_batches SET image_hashes_json=? WHERE batch_id=? AND image_hashes_json IS NULL')
        .run(JSON.stringify(hashes), batch.batch_id);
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

  async function upload({ customer, files, reviewCustomer, ...identity }) {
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
    const initial = { name: customer.name, remark: customer.remark, ambiguousName: customer.ambiguousName };
    checkCount(Array.isArray(files) ? files.length : 0, limits);
    const submitted = files.map(file => imageFile(file, limits));
    if (submitted.reduce((sum, image) => sum + image.buffer.length, 0) > limits.screenshotRequestMaxBytes) {
      throw tooLarge('截图请求超过总大小限制');
    }
    const at = now();
    checkRate(personId, at, submitted.length);
    const unique = new Map(), duplicateImages = [];
    for (const [index, image] of submitted.entries()) {
      const hash = digest(image.buffer);
      if (unique.has(hash)) duplicateImages.push(index);
      else unique.set(hash, { index, image });
    }
    const originals = [...unique.values()];
    const images = originals.map(item => item.image);
    const hashes = [...unique.keys()];
    const scope = [tenantKey, corpId, customerId];
    const batchId = randomUUID();
    const context = { tenantKey, corpId, customerId, batchId };
    const mediaRefs = await saveImages(storageDir, batchId, images, at);
    try {
      const { chatPartnerTitle, messages } = await parseWithVlm({ images, customer }) ?? {};
      const partnerTitle = typeof chatPartnerTitle === 'string' ? chatPartnerTitle : '';
      const title = normalizeTitle(partnerTitle);
      const rows = messageRows(messages, { ...context, externalUserid: externalUserid ?? null }, mediaRefs, at, images.length);
      await hashLegacyImages(scope);
      return immediate(db, () => {
        // 将姓名复核与写入放在同一事务，防止识别期间改名或出现同名卡。
        const { name, remark, ambiguousName, titlesChanged } = reviewCustomer ? reviewCustomer() : initial;
        const matched = [name, remark].some(value => normalizeTitle(value) === title);
        const mismatchReason = ambiguousName === true ? 'ambiguous_name'
          : !title ? 'missing_title' : titlesChanged || !matched ? 'title_mismatch' : null;
        const createdAt = now();
        const authorized = authorize(actor, context, 'screenshot_stage');
        const seen = new Set(db.prepare(`SELECT DISTINCT value FROM (
          SELECT p.image_hashes_json AS hashes ${confirmedImages}), json_each(hashes)
          WHERE value IN (SELECT value FROM json_each(?))`).all(...scope, JSON.stringify(hashes)).map(row => row.value));
        for (const row of rows) {
          if (row.imageIndex === null) continue;
          if (seen.has(hashes[row.imageIndex])) row.alreadyUploaded = true;
          row.imageIndex = originals[row.imageIndex].index;
        }
        db.prepare(`INSERT INTO pending_screenshot_batches (batch_id, person_id,
            binding_id, tenant_key, corp_id, customer_id, partner_title, customer_name, mismatch_reason,
            payload_json, media_refs_json, created_at, expires_at, owner_id, image_hashes_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(batchId, personId, bindingId, tenantKey, corpId, customerId, partnerTitle, name,
            mismatchReason ?? '', JSON.stringify(rows), JSON.stringify(mediaRefs), createdAt, createdAt + day, ownerOf(authorized, customer), JSON.stringify(hashes));
        return { status: 'pending_confirmation', mismatchWarning: Boolean(mismatchReason), duplicateImages,
          alreadyUploaded: seen.size > 0,
          ...(mismatchReason && { code: MOBILE_ERROR_CODES.SCREENSHOT_MISMATCH }),
          pendingBatchId: batchId, expiresAt: new Date(createdAt + day).toISOString(), partnerTitle, customerName: name, mismatchReason,
          messages: rows.map(({ index, direction, content, msgType, imageIndex, occurredAt, timeText, timeEstimated, confidence, alreadyUploaded }) =>
            ({ index, direction, content, msgType, imageIndex, occurredAt, timeText, timeEstimated, confidence,
              ...(alreadyUploaded && { alreadyUploaded }) })) };
      });
    } catch (error) {
      if (mediaRefs.length) await removeImages(storageDir, 'screenshot-' + batchId, mediaRefs);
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

  function pendingFor({ actor, context, personId, bindingId }, action) {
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
    if (batch.confirmed_at != null || (batch.discarding_at != null && action !== 'screenshot_discard')) {
      throw new RequestError(409, '批次已处理', { code: MOBILE_ERROR_CODES.ALREADY_RESOLVED });
    }
    const at = now();
    if (batch.expires_at <= at) throw new RequestError(404, '待确认批次已过期');
    return { batch, authorized, at };
  }

  async function confirm({ customerId, pendingBatchId, messages, ...identity }) {
    const input = batchContext(customerId, pendingBatchId, identity);
    const { context, personId, bindingId } = input;
    const { result, rows } = immediate(db, () => {
      const { batch, authorized, at } = pendingFor(input, 'screenshot_confirm');
      const draft = JSON.parse(batch.payload_json);
      const rows = messages === undefined ? draft : editedRows(messages, draft, at);
      const result = commitRows(rows, { ...context, personId, bindingId, ownerId: ownerOf(authorized, { ownerId: batch.owner_id }) }, at);
      if (result.inserted > 0) recordTouch?.(customerId, { at: new Date(at).toISOString(), source: 'screenshot',
        sourceId: pendingBatchId, employeeId: personId, actor: input.actor.personName });
      queueDossier?.(customerId, db);
      const receipt = { batchId: pendingBatchId, evidenceIds: result.evidenceIds, confirmedAt: at };
      db.prepare('UPDATE pending_screenshot_batches SET confirmed_at=?, payload_json=? WHERE batch_id=?')
        .run(at, JSON.stringify(receipt), pendingBatchId);
      return { result, rows };
    });
    notify({ ...context, personId, bindingId }, result, rows);
    // 截图入档会更新客户的首联/最近跟进（提交后钩子也可能再写一次），响应时读最新版本号给前端。
    const version = result.inserted > 0 ? customerVersion?.(customerId) : undefined;
    return { status: 'committed', batchId: pendingBatchId, insertedCount: result.inserted, dedupedCount: result.deduped, customerId,
      ...(version !== undefined && { customerVersion: version }) };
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
    let removedFiles = 0;
    const dirs = storageDir && await ignoreMissing(() => readdir(storageDir, { withFileTypes: true }));
    for (const dir of dirs || []) {
      if (!dir.isDirectory() || !/^screenshot-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(dir.name)) continue;
      const directory = join(storageDir, dir.name);
      const entries = await ignoreMissing(() => readdir(directory, { withFileTypes: true }));
      let removedFromDir = 0;
      for (const entry of entries ?? []) {
        if (!entry.isFile() || !/^[1-9]\d*\.(jpg|png|webp)$/.test(entry.name)) continue;
        const path = join(directory, entry.name);
        const info = await ignoreMissing(() => stat(path));
        if (info && info.mtimeMs <= at - retentionDays * day) {
          await ignoreMissing(() => unlink(path));
          removedFromDir++;
        }
      }
      removedFiles += removedFromDir;
      if (removedFromDir && removedFromDir === entries.length) await ignoreMissing(() => rmdir(directory));
    }
    return { expiredBatches, removedFiles };
  }
  return { upload, confirm, discard, cleanupExpired };
}
