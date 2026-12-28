import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { assertActorCurrent, actorId, canReadOwner, canWriteOwner } from './platform/authorization.mjs';
import { installTacticSourceTriggers } from './modules/tactics/schema.mjs';
import { installPlaybookSourceTriggers } from './modules/playbook/source-triggers.mjs';
import { installSourceTriggers } from './modules/private-review/schema.mjs';
import { autoResumeDisposition } from './modules/disposition/index.mjs';
import { businessOwnerAt, communicationMember } from './business-ownership.mjs';
import { validBusinessTime } from './business-facts.mjs';
import { readBody, reply } from './core/http.mjs';
import { RequestError } from './core/request-error.mjs';
import { recordingMedia, recordingMediaPath, stageRecording } from './recording-media.mjs';
import { recordArchiveChange } from './followup-submissions.mjs';
import { recordMediaTouch } from './modules/crm-v2/touch.mjs';
import { createDoubaoJobs } from './doubao-jobs.mjs';

const leaseMs = 240000;
const callIdFormat = /^[A-Za-z0-9_-]{1,100}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw new RequestError(status, message); };
const allowed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));

export function normalizeTranscript(value, duration, { strict = false } = {}) {
  if (typeof value === 'string') value = { text: value };
  const fullText = typeof value?.text === 'string' ? value.text : value?.transcript;
  const raw = value?.segments?.length ? value.segments :
    typeof fullText === 'string' ? [{ startSec: 0, endSec: duration, text: fullText }] : [];
  if (!Array.isArray(raw) || !raw.length || raw.length > 20000) fail(422, '未收到可用的转写段落');
  let characters = 0;
  const segments = raw.map(segment => {
    if (strict && !allowed(segment, ['startSec', 'endSec', 'speaker', 'text'])) fail(400, '转写段落包含不支持的字段');
    const startSec = segment?.startSec ?? segment?.start;
    const endSec = segment?.endSec ?? segment?.end;
    const text = typeof segment?.text === 'string' ? segment.text.trim() : '';
    characters += text.length;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec < startSec ||
        endSec > duration + (strict ? 0 : 1) || !text || characters > 240000) fail(422, '转写段落文本或时间戳有误');
    const speaker = typeof segment.speaker === 'string' && segment.speaker.trim();
    const speakerId = !strict && typeof segment.speakerId === 'string' && /^\d{1,6}$/.test(segment.speakerId) ? segment.speakerId : null;
    return { startSec: Math.min(startSec, duration), endSec: Math.min(endSec, duration), ...(speakerId && { speakerId }),
      speaker: speaker && !/^(unknown(?:[ _-]speaker)?|unidentified|n\/a|未识别|无法区分)$/i.test(speaker) ? speaker.slice(0, 80) : '未知', text };
  }).sort((a, b) => a.startSec - b.startSec);
  if (Buffer.byteLength(JSON.stringify(segments)) > 950000) fail(422, '转写文本过长，请拆分录音后导入');
  return { segments, text: segments.map(item => item.text).join('\n') };
}

export function createRecordings({ sourceEnv, enqueuePrivateReview, storage, folder, getLead, tenantFor, canWrite = () => true, now = Date.now,
  transcribe, cloud, diarize, doubaoAsr, bridge = false, onUploaded = () => {}, onEvidence = () => {}, maxBytes, logger }) {
  let active;
  const pending = new Set();
  const workerCount = doubaoAsr ? 3 : 1;
  const directory = tenant => join(folder, 'recordings', hash(tenant));
  const fileFor = row => join(directory(row.tenant), row.sha256);
  const select = 'SELECT body FROM phone_recordings WHERE recording_id = ? AND customer_id = ?';
  const parse = row => row ? JSON.parse(row.body) : null;
  const read = (db, id, customerId) => parse(db.prepare(select).get(id, customerId));
  const save = (db, row) => db.prepare('UPDATE phone_recordings SET body = ? WHERE recording_id = ?').run(JSON.stringify(row), row.id);
  function init() {
    if (storage.readOnly) return;
    storage.transaction(() => storage.read(db => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS phone_recordings (
        recording_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, tenant TEXT NOT NULL, content_hash TEXT NOT NULL,
        occurred_at TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(tenant, customer_id, content_hash, occurred_at)
      );
      CREATE TABLE IF NOT EXISTS audio_transcription_jobs (
        recording_id TEXT NOT NULL, customer_id TEXT NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL,
        lease TEXT, expires INTEGER, attempts INTEGER NOT NULL DEFAULT 0, queued_at INTEGER NOT NULL, issue TEXT,
        PRIMARY KEY(recording_id, version)
      );
      CREATE INDEX IF NOT EXISTS audio_transcription_queue ON audio_transcription_jobs(state, queued_at);
      CREATE INDEX IF NOT EXISTS audio_due_queries ON audio_transcription_jobs(expires) WHERE state='running';
      CREATE TABLE IF NOT EXISTS audio_transcript_versions (
        recording_id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(recording_id, version)
      );
    `);
      installSourceTriggers(db,'audio');
      installTacticSourceTriggers(db,'audio');
      installPlaybookSourceTriggers(db, 'audio');
    }));
  }
  init();
  const doubao = createDoubaoJobs({ provider: doubaoAsr, storage, now, canWrite, resolveTask, getLead, tenantFor, fileFor, logger });
  // 只读启动（旧 JSON 数据、尚无 SQLite 库）时没有录音可读；有库时只读查询已有录音。
  const rowsFor = (lead, tenant = tenantFor(lead)) => !tenant || (storage.readOnly && !storage.sqlite) ? [] : storage.read(db => {
    if (storage.readOnly && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='phone_recordings'").get()) return [];
    return db.prepare('SELECT body FROM phone_recordings WHERE customer_id = ? AND tenant = ? ORDER BY occurred_at DESC, rowid DESC')
      .all(lead.id, tenant).map(parse);
  });
  const scope = (id, actor, action, tenant) => {
    assertActorCurrent(actor);
    const lead = id && getLead(id);
    actor.customers?.requireCustomer(lead, Boolean(action));
    if (!lead) fail(404, '找不到该客户');
    const owner = lead.owner?.id;
    if (!tenant || tenant !== tenantFor(lead) || (!actor.customers && (!owner || !canReadOwner(actor, owner))) || (action && !canWriteOwner(actor, owner))) {
      fail(403, '无权操作该客户的电话录音');
    }
    if (action && (!canWrite() || storage.readOnly)) fail(503, '当前工作台处于录音只读模式');
    return lead;
  };
  const enqueue = (db, row, version) => db.prepare(`INSERT INTO audio_transcription_jobs
    (recording_id, customer_id, version, state, queued_at) VALUES (?, ?, ?, 'queued', ?)
    ON CONFLICT(recording_id, version) DO UPDATE SET state = 'queued', lease = NULL, expires = NULL, issue = NULL, queued_at = excluded.queued_at`)
    .run(row.id, row.customerId, version, now());
  const view = (row, includeText = false) => {
    const { tenant, sha256, extension, type, transcript, ...publicRow } = row;
    return { ...publicRow,
      ...(!row.revokedAt && { mediaRef: recordingMediaPath + '?' + new URLSearchParams({ customerId: row.customerId, recordingId: row.id }) }),
      ...(includeText && !row.revokedAt && { transcript }) };
  };
  const stamp = () => new Date(now()).toISOString();
  function saveTranscript(db, row, version, transcript, editor, speakerConfirmation = false) {
    db.prepare('INSERT INTO audio_transcript_versions VALUES (?, ?, ?)').run(row.id, version,
      JSON.stringify({ ...transcript, at: stamp(), editor }));
    // More than two diarized voices need a human check before attribution to a customer.
    const multi = editor==='system' && new Set(transcript.segments?.map(s=>s.speakerId).filter(Boolean)).size>2;
    const next = { ...row, transcript, transcriptVersion: version, state: 'ready', issue: null };
    if (multi) next.speakerReviewPending=true;
    else delete next.speakerReviewPending;
    save(db, next);
    storage.runOn(db, () => recordArchiveChange(storage, row.customerId, 'recording', row.id, stamp(), { revision: version, refresh:true }));
    onEvidence(next, db);
    if (!speakerConfirmation) enqueuePrivateReview?.(db, { kind:'recording', sourceId:row.id,
      customerId:row.customerId, ownerId:editor === 'system' ? row.uploadedBy : editor });
    return next;
  }
  async function upload(request, actor, tenant, mobile) {
    const params = new URL(request.url).searchParams;
    const customerId = mobile?.customerId ?? params.get('customerId');
    const checkScope = () => {
      if (!mobile) return scope(customerId, actor, 'upload', tenant);
      const lead = storage.getCustomer(customerId)?.body;
      mobile.authorize(lead);
      if (!canWrite() || storage.readOnly) fail(503, '当前工作台处于录音只读模式');
      return lead;
    };
    checkScope();
    if (mobile) {
      const at = now();
      storage.doc('mobile-recording-upload-rate').update(JSON.stringify([tenant, actorId(actor)]), previous => {
        const recent = (previous ?? []).filter(time => time > at - 60_000);
        if (recent.length >= 6) throw new RequestError(429, '录音上传过于频繁', { code: 'RATE_LIMITED' });
        return [...recent, at];
      });
    }
    const keys = ['extension', 'occurredAt', 'callId', ...(mobile ? [] : ['customerId'])];
    const time = params.get('occurredAt') ?? (mobile ? stamp() : null);
    const metadataHeader = request.headers.get('x-sales-recording-metadata') || '';
    let metadata = {};
    try {
      if (metadataHeader.length > 11000) throw new Error('size');
      if (metadataHeader) metadata = JSON.parse(decodeURIComponent(metadataHeader));
      if (!allowed(metadata, ['note', 'participants']) || Object.values(metadata).some(value => typeof value !== 'string')) throw new Error('shape');
    } catch { fail(400, '录音备注或参与人格式有误'); }
    const note = metadata.note?.trim() ?? '';
    const explicitCall = params.get('callId');
    const participants = (metadata.participants || '').split(/[,，]/).map(value => value.trim()).filter(Boolean);
    const calendarDay = time?.slice(0, 10);
    if ([...params.keys()].some(key => !keys.includes(key) || params.getAll(key).length !== 1) ||
        !validBusinessTime(time) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(time) || Date.parse(time) > now() + 120000 ||
        !new Date(calendarDay + 'T00:00:00Z').toISOString().startsWith(calendarDay) ||
        note.length > 500 || explicitCall !== null && !callIdFormat.test(explicitCall) ||
        participants.length > 12 || participants.some(value => value.length > 80)) fail(400, '请填写有效的实际通话时间和录音信息');
    const occurredAt = new Date(time).toISOString();
    // The server hashes every upload. Only reuse validation for identical
    // bytes already decoded under the same format, tenant and customer.
    const staged = await stageRecording(request, directory(tenant), params.get('extension'), maxBytes, {
      knownDuration(sha, size, extension) {
        return storage.read(db => db.prepare(`SELECT json_extract(body,'$.duration') AS duration
          FROM phone_recordings WHERE tenant=? AND customer_id=? AND content_hash=?
          AND json_extract(body,'$.revokedAt') IS NULL AND json_extract(body,'$.size')=?
          AND json_extract(body,'$.extension')=? LIMIT 1`).get(tenant, customerId, sha, size, extension)?.duration);
      },
    });
    try {
      const result = storage.transaction(() => storage.read(db => {
        const lead = checkScope();
        const byHash = 'SELECT body FROM phone_recordings WHERE tenant = ? AND customer_id = ? AND content_hash = ?';
        const existing = parse(mobile
          ? db.prepare(byHash + " ORDER BY json_extract(body,'$.revokedAt') IS NOT NULL, rowid LIMIT 1").get(tenant, customerId, staged.sha256)
          : db.prepare(byHash + ' AND occurred_at = ?').get(tenant, customerId, staged.sha256, occurredAt));
        if (existing) {
          if (existing.revokedAt) fail(409, '相同录音已撤销，请核对实际通话信息');
          if (!existsSync(fileFor(existing))) linkSync(staged.file, fileFor(existing));
          return { row: existing, duplicate: true, version: mobile && storage.getCustomer(customerId).version };
        }
        const businessOwner = businessOwnerAt(lead, occurredAt);
        if (!businessOwner) fail(409, '通话发生时的负责人待核对');
        if (explicitCall && !lead.events?.some(event => event.type === 'follow' && event.channel === '电话' &&
            !event.revokedAt && [event.id, event.callId].includes(explicitCall) &&
            Math.floor(Date.parse(event.occurredAt || event.at) / 60000) === Math.floor(Date.parse(occurredAt) / 60000))) {
          fail(400, '请选择同一分钟内该客户的电话补录');
        }
        const { sha256, size, type, extension, duration } = staged;
        const sameTime = db.prepare(`SELECT body FROM phone_recordings
          WHERE tenant = ? AND customer_id = ? AND occurred_at = ? ORDER BY rowid`).all(tenant, customerId, occurredAt)
          .map(parse).filter(row => !row.revokedAt);
        const existingCalls = Map.groupBy(sameTime, row => row.callId);
        const matchingCall = explicitCall && sameTime.find(row => row.manualCallId === explicitCall)?.callId;
        const onlyCall = existingCalls.size === 1 ? existingCalls.values().next().value : [];
        const callId = matchingCall || (onlyCall.every(row => !explicitCall || !row.manualCallId) && onlyCall[0]?.callId) ||
          explicitCall || 'call-' + hash(JSON.stringify([customerId, occurredAt])).slice(0, 32);
        const row = { id: randomUUID(), customerId, tenant, callId,
          ...(explicitCall && { manualCallId: explicitCall }), occurredAt, note, sha256, size, type, extension, duration,
          participants: [...new Set(participants.length ? participants : [lead.name, actorId(actor)].filter(Boolean))],
          workMemberId:communicationMember(lead,businessOwner,occurredAt),
          uploadedBy: actorId(actor), businessOwner, uploadedAt: stamp(), transcriptVersion: 0, state: 'queued' };
        db.prepare('INSERT INTO phone_recordings VALUES (?, ?, ?, ?, ?, ?)').run(row.id, customerId, tenant, sha256, occurredAt, JSON.stringify(row));
        enqueue(db, row, 1);
        recordMediaTouch(storage, customerId, { at: row.uploadedAt, source: 'recording', sourceId: row.id, employeeId: row.uploadedBy });
        try { linkSync(staged.file, fileFor(row)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
        storage.runOn(db, () => recordArchiveChange(storage, customerId, 'recording', row.id, row.uploadedAt));
        onUploaded(row, db);
        autoResumeDisposition(db, { sourceEnv, tenantKey:tenant, corpId:lead.wecom?.corpId,
          customerId, actorId:row.uploadedBy, reason:'new_recording', at:Date.parse(row.uploadedAt),
          recording:mobile ? undefined : { id:row.id, sha256 } });
        return { row, duplicate: false, version: mobile && storage.getCustomer(customerId).version };
      }));
      const status = result.duplicate ? 200 : 202;
      if (mobile) {
        const { id: recordingId, state, occurredAt, duration } = result.row;
        return reply(status, { recording: { recordingId, state, occurredAt, duration }, version: result.version });
      }
      return reply(status, { recording: view(result.row), duplicate: result.duplicate });
    } finally { await staged.cleanup(); }
  }

  function serveMedia(row, request) {
    if (!existsSync(fileFor(row))) fail(404, '录音文件暂不可用');
    return recordingMedia(fileFor(row), row, request);
  }

  // Caller checks customer access in the same transaction. Never resolve a recording by id alone.
  function customerMedia(request, customerId, recordingId, tenant) {
    const row = storage.read(db => read(db, recordingId, customerId));
    if (!row || row.tenant !== tenant || row.customerId !== customerId) fail(404, '找不到该录音');
    if (row.revokedAt) fail(410, '录音已撤销');
    return serveMedia(row, request);
  }

  const asrConfigured = Boolean(doubao || transcribe || cloud || bridge);
  function retryFailed(db, current) {
    if (current.state !== 'failed') fail(409, '仅失败的录音可以重试');
    doubao?.forget(db, current.id);
    enqueue(db,current,current.transcriptVersion + 1);
    return { ...current, state: 'queued', issue: null };
  }

  // Recheck mobile authorization inside the writer, without exposing the
  // original recording service's edit and revoke operations to this surface.
  function retryForCustomer({customerId,recordingId,tenant,version,actor,authorize}) {
    return storage.transaction(() => storage.read(db => {
      const lead = scope(customerId,actor,'retry',tenant);
      authorize(lead);
      const row = read(db,recordingId,customerId);
      if (!row || row.tenant !== tenant || row.customerId !== customerId || row.revokedAt) fail(404,'找不到该录音');
      if (row.transcriptVersion !== version) fail(409,'转写已变化，请刷新后核对');
      if (!asrConfigured) fail(503,'当前未配置录音转写服务');
      if (!existsSync(fileFor(row))) fail(410,'录音文件已过留存期');
      const next = retryFailed(db,row);
      save(db,next);
      return { recordingId, state:next.state, transcriptVersion:next.transcriptVersion };
    }));
  }

  async function handle(request, actor, tenant, kind) {
    if (kind === 'upload') {
      try { return await upload(request, actor, tenant); }
      catch (error) {
        if (error instanceof RequestError && error.code === 'MEDIA_TOOLS_MISSING') {
          return reply(503, { error: error.message, code: error.code });
        }
        throw error;
      }
    }
    const { searchParams: params } = new URL(request.url);
    const customerId = params.get('customerId'), id = params.get('recordingId');
    const lead = scope(customerId, actor, request.method === 'POST', tenant);
    const keys = ['customerId', 'recordingId', ...(kind === 'media' ? ['download'] : [])];
    if ([...params.keys()].some(key => !keys.includes(key) || params.getAll(key).length !== 1)) fail(400, '录音请求参数有误');
    if (request.method === 'GET' && kind !== 'media' && !id) return reply(200, {
      ...actor.customers?.audit(lead, 'evidence'),
      recordings: rowsFor(lead, tenant).map(row => ({
        ...view(row), ...(!row.revokedAt && row.transcript && { preview: row.transcript.text.slice(0, 240) }),
      })),
      manualCalls: (lead.events || []).filter(event => event.id && event.type === 'follow' && event.channel === '电话' && !event.revokedAt)
        .map(event => ({ id: event.id, occurredAt: event.occurredAt || event.at, text: event.text || '' })),
      canUpload: canWrite() && !storage.readOnly && canWriteOwner(actor, lead.owner?.id),
      canEdit: canWrite() && !storage.readOnly && canWriteOwner(actor, lead.owner?.id),
      asrConfigured,
    });
    const row = !storage.readOnly && storage.read(db => read(db, id || '', customerId));
    if (!row || row.tenant !== tenant) fail(404, '找不到该录音');
    if (row.revokedAt) fail(410, '录音已撤销');
    if (kind === 'media') {
      const response = serveMedia(row, request);
      if (response.ok) actor.customers?.audit(lead, 'recording', id);
      return response;
    }
    if (request.method === 'GET') return reply(200, { recording: view(row, true), ...actor.customers?.audit(lead, 'recording', id) });
    scope(customerId, actor, 'edit', tenant);
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail(415, '请选择录音操作');
    const body = await readBody(request, 1024 * 1024);
    if (!allowed(body, ['action', 'version', 'segments', 'reason']) || !['retry', 'correct', 'revoke'].includes(body.action) ||
        !Number.isInteger(body.version) || body.version < 0) fail(400, '请选择录音操作和当前版本');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const next = storage.transaction(() => storage.read(db => {
      scope(customerId, actor, 'edit', tenant);
      const current = read(db, id, customerId);
      if (current.revokedAt || current.transcriptVersion !== body.version) fail(409, '录音状态已更新，请刷新');
      if (body.action === 'correct') {
        if (current.state !== 'ready') fail(409, '请等待转写完成后再纠错');
        if (current.transcript?.reviewed) fail(409,'已核对多人身份，请在多人核对中修正。');
        const transcript = normalizeTranscript({ segments: body.segments }, current.duration, { strict: true });
        return saveTranscript(db, current, body.version + 1, transcript, actorId(actor));
      }
      if (body.action === 'revoke' && (!reason || reason.length > 500)) fail(400, '请填写撤销原因');
      const result = body.action === 'retry' ? retryFailed(db,current) :
        { ...current, state: 'revoked', revokedAt: stamp(), revokedBy: actorId(actor), revokeReason: reason, issue: null };
      if (body.action === 'revoke') db.prepare(`UPDATE audio_transcription_jobs SET state = 'cancelled', lease = NULL, expires = NULL
        WHERE recording_id = ? AND state IN ('queued', 'running')`).run(id);
      save(db, result);
      if (body.action === 'revoke') {
        doubao?.forget(db, id);
        storage.runOn(db, () => recordArchiveChange(storage, result.customerId, 'revoked', result.id, result.revokedAt, {refresh:true}));
        onEvidence(result, db);
      }
      return result;
    }));
    return reply(200, { recording: view(next, true) });
  }

  const jobFor = (db, task) => db.prepare(`SELECT * FROM audio_transcription_jobs WHERE recording_id = ? AND customer_id = ?
    AND version = ? AND state = 'running' AND lease = ? AND expires > ?`)
    .get(task.recordingId, task.customerId, task.version, task.handle, now());
  function resolveTask(db, task) {
    if (!allowed(task, ['recordingId', 'customerId', 'version', 'handle']) || typeof task.recordingId !== 'string' ||
        typeof task.customerId !== 'string' || !Number.isInteger(task.version) || typeof task.handle !== 'string') {
      fail(403, '录音任务凭据失效');
    }
    const job = jobFor(db, task);
    if (!job) fail(403, '录音任务凭据失效');
    const row = read(db, task.recordingId, task.customerId);
    const lead = row && getLead(task.customerId);
    if (!lead?.owner?.id || row.tenant !== tenantFor(lead) || row.revokedAt || row.transcriptVersion + 1 !== task.version) {
      fail(403, '录音任务已失效');
    }
    return { row, lead, expires: job.expires, queuedAt: job.queued_at };
  }
  function claim() {
    if (storage.readOnly || !canWrite()) return null;
    // Avoid taking an SQLite write lock on every idle worker tick. The
    // transaction below still checks eligibility again before claiming.
    if (doubao && !storage.read(db => db.prepare(`SELECT 1 FROM audio_transcription_jobs
      WHERE state='queued' OR (state='running' AND expires<=?) LIMIT 1`).get(now()))) return null;
    return storage.transaction(() => storage.read(db => {
      const job = db.prepare(`SELECT * FROM audio_transcription_jobs WHERE state = 'queued' OR (state = 'running' AND expires <= ?)
        ORDER BY CASE WHEN state = 'running' THEN expires ELSE queued_at END LIMIT 1`).get(now());
      if (!job) return null;
      const { recording_id: recordingId, customer_id: customerId, version } = job;
      const row = read(db, recordingId, customerId);
      const lead = row && getLead(customerId);
      if (!lead?.owner?.id || row.tenant !== tenantFor(lead) || row.revokedAt || row.transcriptVersion + 1 !== version) {
        doubao?.forget(db, recordingId);
        db.prepare("UPDATE audio_transcription_jobs SET state = 'cancelled', lease = NULL, expires = NULL WHERE recording_id = ? AND version = ?")
          .run(recordingId, version);
        return null;
      }
      const handle = randomUUID();
      const increment = doubao && job.state === 'running' ? 0 : 1;
      db.prepare(`UPDATE audio_transcription_jobs SET state = 'running', lease = ?, expires = ?, attempts = attempts + ?
        WHERE recording_id = ? AND version = ?`).run(handle, now() + leaseMs, increment, recordingId, version);
      if (row.state !== 'running') save(db, { ...row, state: 'running' });
      return { recordingId, customerId, version, handle };
    }));
  }
  function media(task, request) {
    if (!canWrite()) fail(403, '录音任务已暂停');
    const { row } = storage.read(db => resolveTask(db, task));
    if (!existsSync(fileFor(row))) fail(404, '录音文件暂不可用');
    return recordingMedia(fileFor(row), row, request, { internal: true });
  }
  function finish(task, result, issue) {
    if (!canWrite()) fail(403, '录音任务已暂停');
    storage.transaction(() => storage.read(db => {
      const { row } = resolveTask(db, task);
      let transcript;
      try { if (!issue) transcript = normalizeTranscript(result, row.duration); }
      catch { issue = 'INVALID_TRANSCRIPT'; }
      const failures = {
        TOOL_UNAVAILABLE: '云端尚未启用语音转写，配置后可点重试',
        ASR_ACCESS: '豆包语音识别鉴权失败，请管理员检查密钥和模型权限',
        ASR_UNREACHABLE: '暂时无法连接豆包语音识别，请稍后重试',
        ASR_SILENCE: '未识别到人声，请核对录音',
        TRANSCRIPTION_FAILED: '转写工具未完成处理，可重试',
        INVALID_TRANSCRIPT: '转写结果缺少有效文本或时间戳，可重试',
        MEDIA_UNAVAILABLE: '转写任务无法读取原录音，可重试',
        TIMEOUT: '录音转写超时，可重试',
      };
      const failure = Object.hasOwn(failures, issue) ? failures[issue] : '录音转写失败，可重试';
      doubao?.forget(db, row.id);
      db.prepare(`UPDATE audio_transcription_jobs SET state = ?, issue = ?, lease = NULL, expires = NULL
        WHERE recording_id = ? AND version = ?`).run(transcript ? 'done' : 'failed', transcript ? null : failure, row.id, task.version);
      if (transcript) saveTranscript(db, row, task.version, transcript, 'system');
      else {
        save(db, { ...row, state: 'failed', issue: failure });
        recordArchiveChange(storage,row.customerId,'asr-failed',row.id,stamp(),{refresh:true});
      }
    }));
  }
  async function labelTranscript(row, lead, transcript, signal, timeoutMs) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const labelSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let onAbort;
    try {
      labelSignal.throwIfAborted();
      const aborted = new Promise(resolve => {
        onAbort = () => resolve(null);
        labelSignal.addEventListener('abort', onAbort, { once: true });
      });
      const labeled = await Promise.race([aborted, diarize({ row, lead, transcript }, labelSignal)]);
      if (labelSignal.aborted || !allowed(labeled, ['segments']) || !Array.isArray(labeled.segments) ||
          !labeled.segments.every(segment => ['销售', '客户', '未知'].includes(segment?.speaker))) return transcript;
      if (doubao) {
        if (labeled.segments.length !== transcript.segments.length) return transcript;
        return { ...transcript, segments: transcript.segments.map((part, i) => ({ ...part, speaker: labeled.segments[i].speaker })) };
      }
      const normalized = normalizeTranscript(labeled, row.duration, { strict: true });
      const length = segments => segments.reduce((sum, segment) => sum + segment.text.length, 0);
      return length(normalized.segments) >= length(transcript.segments) * 0.6 ? normalized : transcript;
    } catch {
      return transcript;
    } finally {
      if (onAbort) labelSignal.removeEventListener('abort', onAbort);
    }
  }
  async function finishTranscription(task, result, issue, signal) {
    if (!diarize || issue) return finish(task, result, issue);
    if (!canWrite()) fail(403, '录音任务已暂停');
    const { row, lead, expires } = storage.read(db => resolveTask(db, task));
    let transcript;
    try { transcript = normalizeTranscript(result, row.duration); }
    catch { return finish(task, result, 'INVALID_TRANSCRIPT'); }
    // Leave time to commit the raw transcript before the lease expires.
    const timeoutMs = Math.min(45000, Math.floor(expires - now() - 1000));
    if (timeoutMs > 0 && transcript.segments.every(segment => segment.speaker === '未知') &&
        (!doubao || transcript.segments.some(segment => segment.speakerId))) {
      transcript = await labelTranscript(row, lead, transcript, signal, timeoutMs);
    }
    return finish(task, transcript);
  }
  const taskMedia = (task, signal) => media(task, new Request('http://localhost/internal/sales-asr', { signal }));
  async function fallback(task, issue, signal) {
    const { row } = storage.read(db => resolveTask(db, task));
    let result;
    try { result = await cloud(row, () => taskMedia(task, signal), signal); }
    catch { issue = 'TRANSCRIPTION_FAILED'; }
    await finishTranscription(task, result, result ? undefined : issue, signal);
  }
  async function tick() {
    if (bridge || active?.signal.aborted || pending.size >= workerCount) return;
    const task = claim();
    if (!task) return;
    const signal = AbortSignal.any([AbortSignal.timeout(180000), ...(active ? [active.signal] : [])]);
    const running = (async () => {
      let result, issue, timing;
      try {
        if (doubao) {
          const ready = await doubao.step(task, signal);
          if (!ready) return;
          ({ result, timing } = ready);
        } else if (transcribe) result = await transcribe(() => taskMedia(task, signal), signal);
        else issue = 'TOOL_UNAVAILABLE';
      } catch (error) { issue = signal.aborted ? 'TIMEOUT' : error.code || 'TRANSCRIPTION_FAILED'; }
      if (!active?.signal.aborted) {
        try {
          if (!doubao && cloud && !signal.aborted && ['TOOL_UNAVAILABLE', 'TRANSCRIPTION_FAILED'].includes(issue)) await fallback(task, issue, signal);
          else {
            await finishTranscription(task, result, issue, signal);
            if (timing) doubao.completed(timing);
          }
        } catch (error) { if (error.status !== 403) throw error; }
      }
    })();
    pending.add(running);
    try { await running; } finally { pending.delete(running); }
  }
  function cleanupRevokedMedia(retentionDays = 30) {
    if (storage.readOnly || !canWrite() || !Number.isFinite(retentionDays) || retentionDays < 0) return { purgedFiles: 0, markedRows: 0 };
    const cutoff = now() - retentionDays * 86400000;
    let purgedFiles = 0;
    let markedRows = 0;
    storage.transaction(() => storage.read(db => {
      // Never materialise all historical transcripts during routine cleanup.
      const rows = db.prepare(`SELECT recording_id AS id, customer_id AS customerId,
        tenant, content_hash AS sha256, json_extract(body,'$.revokedAt') AS revokedAt,
        json_extract(body,'$.mediaPurgedAt') AS mediaPurgedAt FROM phone_recordings`).all();
      const retained = new Set();
      for (const row of rows) {
        const revokedAt = row.revokedAt ? Date.parse(row.revokedAt) : NaN;
        if (!row.revokedAt || !Number.isFinite(revokedAt) || revokedAt > cutoff) {
          retained.add(JSON.stringify([row.tenant, row.sha256]));
        }
      }
      const unlinked = new Set();
      for (const row of rows) {
        if (!row.revokedAt || row.mediaPurgedAt) continue;
        const revokedAt = Date.parse(row.revokedAt);
        if (!Number.isFinite(revokedAt) || revokedAt > cutoff) continue;
        const blobKey = JSON.stringify([row.tenant, row.sha256]);
        if (!retained.has(blobKey) && !unlinked.has(blobKey)) {
          const target = fileFor(row);
          if (existsSync(target)) {
            try { unlinkSync(target); purgedFiles++; } catch (error) { if (error.code !== 'ENOENT') throw error; }
          }
          unlinked.add(blobKey);
        }
        if (!retained.has(blobKey)) {
          save(db, { ...read(db,row.id,row.customerId), mediaPurgedAt: stamp() });
          markedRows++;
        }
      }
    }));
    return { purgedFiles, markedRows };
  }
  function commitSpeakers(db,row,version,transcript,editor) {
    if (!canWrite() || storage.readOnly) fail(503,'当前工作台处于录音只读模式');
    return saveTranscript(db,row,version,transcript,editor,true);
  }
  return { handle, rowsFor, commitSpeakers, customerMedia, retryForCustomer, asrConfigured, asrSource: doubao?.source, uploadForCustomer: upload, claim, media, finish, finishTranscription, tick, cleanupRevokedMedia, fallback: cloud && fallback,
    workerCount,
    resume() { active = new AbortController(); },
    async pause() { active?.abort(); await Promise.allSettled(pending); } };
}
