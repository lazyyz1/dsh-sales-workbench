import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';

export const feishuEventPath = '/sales/callback/feishu-event';
export const isEmployeeDirectoryEvent = payload => payload?.schema === '2.0' &&
  ['contact.user.deleted_v3', 'contact.user.updated_v3', 'contact.user.created_v3'].includes(payload.header?.event_type);
export const feishuEventBodyLimit = 64 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const forbidden = () => new RequestError(403, '飞书事件回调身份有误');
const invalid = () => new RequestError(400, '飞书事件回调内容有误');
const tooLarge = () => new RequestError(413, '提交内容过长');

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const actual = Buffer.from(a);
  const expected = Buffer.from(b);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readRaw(request) {
  if (Number(request.headers.get('content-length')) > feishuEventBodyLimit) throw tooLarge();
  if (!request.body) throw invalid();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > feishuEventBodyLimit) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

function decode(raw, encryptKey) {
  const envelope = JSON.parse(utf8.decode(raw));
  if (!Object.hasOwn(envelope, 'encrypt')) return envelope;
  if (typeof envelope.encrypt !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.encrypt)) throw invalid();
  const encrypted = Buffer.from(envelope.encrypt, 'base64');
  if (encrypted.length < 32 || encrypted.length % 16 || encrypted.toString('base64') !== envelope.encrypt) throw invalid();
  const key = createHash('sha256').update(encryptKey).digest();
  const cipher = createDecipheriv('aes-256-cbc', key, encrypted.subarray(0, 16));
  return JSON.parse(utf8.decode(Buffer.concat([cipher.update(encrypted.subarray(16)), cipher.final()])));
}

export function createFeishuEventCallback({ readConfig, allowed, ingest, wake = () => {}, now = Date.now }) {
  return async request => {
    if (request.method !== 'POST') throw new RequestError(405, '操作方式不支持');
    if (new URL(request.url).protocol !== 'https:') throw forbidden();
    const cfg = readConfig();
    if (cfg.mode !== 'callback' || !allowed()) throw new RequestError(404, '找不到此操作');
    if (!cfg.encryptKey || !cfg.verificationToken || !cfg.appId || !cfg.tenant) throw new RequestError(503, '飞书事件回调配置不完整');
    const raw = await readRaw(request);
    const stamp = request.headers.get('x-lark-request-timestamp') || '';
    const nonce = request.headers.get('x-lark-request-nonce') || '';
    const signature = request.headers.get('x-lark-signature');
    if (!/^\d{10}$/.test(stamp) || Math.abs(now() - Number(stamp) * 1000) > 300000 || !/^[!-~]{1,128}$/.test(nonce) ||
        !equal(signature, createHash('sha256').update(stamp + nonce + cfg.encryptKey).update(raw).digest('hex'))) throw forbidden();
    const latest = readConfig();
    if (!allowed() || ['mode', 'appId', 'tenant', 'encryptKey', 'verificationToken'].some(key => latest[key] !== cfg[key])) throw forbidden();
    let body;
    try { body = decode(raw, cfg.encryptKey); } catch { throw invalid(); }
    if (body?.type === 'url_verification') {
      if (!equal(body.token, cfg.verificationToken) || (body.app_id !== undefined && body.app_id !== cfg.appId) ||
          (body.tenant_key !== undefined && body.tenant_key !== cfg.tenant)) throw forbidden();
      if (typeof body.challenge !== 'string' || !body.challenge || body.challenge.length > 1024) throw invalid();
      return Response.json({ challenge: body.challenge });
    }
    if (body?.schema !== '2.0' || body.header?.app_id !== cfg.appId || body.header?.tenant_key !== cfg.tenant ||
        !equal(body.header?.token, cfg.verificationToken)) throw forbidden();
    await ingest(body, 'callback');
    wake();
    return Response.json({ code: 200 });
  };
}
