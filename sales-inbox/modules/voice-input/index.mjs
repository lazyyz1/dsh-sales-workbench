import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { RequestError } from '../../core/request-error.mjs';
import { asrSourcePath } from '../../doubao-asr.mjs';
import { VOICE_INPUT_MAX_BYTES, isWavContentType } from './contract.mjs';

export * from './contract.mjs';
export const VOICE_INPUT_MAX_DURATION_SEC = 65;
export const VOICE_INPUT_MIN_DURATION_SEC = 0.15;
const invalid = () => new RequestError(400, '请录制有效的 PCM WAV 语音', { code:'VOICE_INVALID_AUDIO' });
const tooLarge = () => new RequestError(413, '语音文件过大，请缩短录音', { code:'VOICE_TOO_LARGE' });
const empty = () => new RequestError(422, '未听清语音，请重新录制', { code:'VOICE_EMPTY' });
const unavailable = () => new RequestError(503, '语音输入暂不可用', { code:'VOICE_UNAVAILABLE' });
const upstream = () => new RequestError(503, '语音识别服务暂不可用', { code:'VOICE_ASR_UNAVAILABLE' });

export function parseWavHeader(buffer) {
  const tag = offset => buffer.toString('latin1', offset, offset + 4);
  if (!Buffer.isBuffer(buffer) || buffer.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE' ||
      buffer.readUInt32LE(4) !== buffer.length - 8) throw invalid();
  let fmt, dataSize;
  for (let offset = 12; offset < buffer.length;) {
    if (offset + 8 > buffer.length) throw invalid();
    const name = tag(offset), size = buffer.readUInt32LE(offset + 4), start = offset + 8;
    offset = start + size + (size & 1);
    if (offset > buffer.length) throw invalid();
    if (name === 'fmt ') {
      if (fmt || size < 16) throw invalid();
      const audioFormat = buffer.readUInt16LE(start), numChannels = buffer.readUInt16LE(start + 2);
      const sampleRate = buffer.readUInt32LE(start + 4), bitsPerSample = buffer.readUInt16LE(start + 14);
      const frame = numChannels * bitsPerSample / 8;
      if (audioFormat !== 1 || ![1,2].includes(numChannels) || sampleRate < 8000 || sampleRate > 48000 ||
          ![8,16].includes(bitsPerSample) || buffer.readUInt16LE(start + 12) !== frame ||
          buffer.readUInt32LE(start + 8) !== sampleRate * frame) throw invalid();
      fmt = { audioFormat, numChannels, sampleRate, bitsPerSample };
    } else if (name === 'data') {
      if (!fmt || dataSize !== undefined || !size) throw invalid();
      dataSize = size;
    }
  }
  if (!dataSize) throw invalid();
  const frame = fmt.numChannels * (fmt.bitsPerSample / 8);
  const durationSec = dataSize / (fmt.sampleRate * frame);
  if (dataSize % frame || durationSec < VOICE_INPUT_MIN_DURATION_SEC || durationSec > VOICE_INPUT_MAX_DURATION_SEC)
    throw invalid();
  return { ...fmt, dataSize, durationSec };
}

export async function withVoiceBody(request, limit, handle) {
  if (!isWavContentType(request.headers.get('content-type')))
    throw new RequestError(415, '请提交 WAV 语音', { code:'UNSUPPORTED_MEDIA_TYPE' });
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of request.body ?? []) {
      size += chunk.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(chunk);
    }
  } catch (error) {
    // The proxy may abort a chunked request at its own byte limit.
    if (error instanceof RequestError) throw error;
    throw invalid();
  }
  const buffer = Buffer.concat(chunks, size);
  chunks.length = 0;
  try { return await handle(buffer); }
  finally { buffer.fill(0); }
}

function cleanText(result) {
  const raw = typeof result?.text === 'string' && result.text.trim() ? result.text :
    Array.isArray(result?.utterances) ? result.utterances.map(u => typeof u?.text === 'string' ? u.text : '').join('') : '';
  const text = [...raw.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 1000).join('');
  if (!text) throw empty();
  return text;
}

export function createVoiceInputService({ apiKey, mode = 'flash', env = {}, fetchImpl = fetch, now = Date.now,
  rateLimitPerMinute = 12, doubaoAsr, adapter, available = () => true }) {
  const key = typeof apiKey === 'string' && !/[\r\n]/.test(apiKey) && apiKey.trim();
  const enabled = () => env.DSH_VOICE_INPUT !== '0' && available() && (adapter
    ? typeof adapter.transcribe === 'function' && (adapter.enabled?.() ?? true)
    : Boolean(key));
  const windows = new Map(), sources = new Map();
  function admit(uid) {
    const at = now(), cutoff = at - 60000;
    for (const [id, times] of windows) if (times.at(-1) <= cutoff) windows.delete(id);
    const recent = (windows.get(uid) ?? []).filter(time => time > cutoff);
    if (recent.length >= rateLimitPerMinute)
      throw new RequestError(429, '语音输入过于频繁，请稍后重试', { code:'RATE_LIMITED' });
    recent.push(at);
    windows.set(uid, recent);
  }

  async function flash(buffer, uid, signal) {
    const response = await fetchImpl('https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash', {
      method:'POST', redirect:'error', signal,
      headers:{ 'Content-Type':'application/json', 'X-Api-Key':key, 'X-Api-Resource-Id':'volc.bigasr.auc_turbo',
        'X-Api-Request-Id':randomUUID(), 'X-Api-Sequence':'-1' },
      body:JSON.stringify({ user:{ uid }, audio:{ format:'wav', data:buffer.toString('base64') },
        request:{ model_name:'bigmodel', enable_itn:true, enable_punc:true } }),
    });
    const code = response.headers.get('x-api-status-code');
    if (response.ok && code === '20000000') return (await response.json())?.result;
    await response.body?.cancel().catch(() => {});
    if (code === '20000003' && ![401,403,429].includes(response.status) && response.status < 500) throw empty();
    throw upstream();
  }

  // Standard AUC must fetch a URL. These capabilities never enter the recording job table.
  function source(request) {
    const url = new URL(request.url);
    if (url.origin !== doubaoAsr?.origin || url.pathname !== asrSourcePath ||
        !['GET','HEAD'].includes(request.method) || !/^\?token=voice_[\w-]{43}$/.test(url.search)) return null;
    const entry = sources.get(url.searchParams.get('token'));
    if (!entry || entry.signal.aborted || !enabled()) return null;
    return new Response(request.method === 'HEAD' ? null : entry.buffer, { headers:{
      'content-type':'audio/wav', 'content-length':String(entry.buffer.length), 'cache-control':'private, no-store',
    } });
  }
  async function auc(buffer, uid, signal) {
    const token = 'voice_' + randomBytes(32).toString('base64url'), id = randomUUID();
    sources.set(token, { buffer, signal });
    try {
      await doubaoAsr.submit(id, token, 'wav', signal, uid);
      for (;;) {
        const result = await doubaoAsr.query(id, signal);
        if (result) return { text:result.text, utterances:result.segments };
        await delay(1000, undefined, { signal });
      }
    } finally { sources.delete(token); }
  }

  async function transcribe({ buffer, tenantKey, personId, signal }) {
    if (!enabled() || (!adapter && mode === 'auc' && !doubaoAsr)) throw unavailable();
    if (buffer?.length > VOICE_INPUT_MAX_BYTES) throw tooLarge();
    const { durationSec } = parseWavHeader(buffer);
    const uid = createHash('sha256').update(JSON.stringify([tenantKey, personId])).digest('hex');
    admit(uid);
    const timeout = AbortSignal.timeout(25000);
    const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      lifetime.throwIfAborted();
      const result = adapter
        ? await adapter.transcribe({ buffer, personId, tenantKey, signal:lifetime, durationSec })
        : await (mode === 'auc' ? auc : flash)(buffer, uid, lifetime);
      lifetime.throwIfAborted();
      return { text:cleanText(result), durationSec,
        provider:adapter ? 'custom' : mode === 'auc' ? 'volc.seedasr.auc' : 'volc.bigasr.auc_turbo' };
    } catch (error) {
      if (error?.code === 'ASR_SILENCE' || error?.code === 'VOICE_EMPTY') throw empty();
      throw upstream();
    }
  }
  return { enabled, transcribe, source };
}

export async function transcribeVoice(service, buffer, { personId, tenantKey }, signal) {
  if (!service?.enabled?.()) throw unavailable();
  const { text, durationSec } = await service.transcribe({ buffer, personId, tenantKey, signal });
  if (!service.enabled() || signal.aborted) throw unavailable();
  return { schemaVersion:1, text, durationSec };
}
