import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { WORK_PULSE_AGENT_PREFIX as prefix, validateAgentBatch, MAX_AGENT_BATCH_BYTES } from '../contracts/protocol.mjs';
import { postBytes } from './transport.mjs';

export function checkOrigin(input) {
  const url = new URL(input);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) || url.origin !== input) {
    throw new Error('Work Pulse requires an HTTPS origin or a loopback HTTP origin');
  }
  return url.origin;
}

export function createDeviceClient({ origin, storage, deviceName = hostname(), fetchImpl = postBytes,
  now = Date.now, sleep = delay, onControl = () => {}, onPairing = () => {} }) {
  checkOrigin(origin);
  let device, pairing;
  const cooldowns = new Map();
  const lifetime = new AbortController();
  function signature(bytes) { return sign(null, bytes, device.privateKey).toString('base64url'); }
  async function revoke() {
    if (device.revoked) return;
    device = { origin, revoked: true, deviceId: device.deviceId };
    lifetime.abort();
    try { onControl({ revoked: true }); }
    finally { await storage.write(device); }
  }
  async function post(action, value, { signed = false, signal, jpeg = false } = {}) {
    const path = prefix + '/' + action;
    const cooldown = cooldowns.get(action);
    if (cooldown && now() < cooldown.until) throw new Error('Work Pulse request is backing off');
    const body = jpeg ? value : Buffer.from(JSON.stringify(value));
    const outer = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    for (let attempt = 0; ; attempt++) {
      outer.throwIfAborted();
      const headers = { 'content-type': jpeg ? 'image/jpeg' : 'application/json' };
      if (signed) {
        if (!device?.deviceToken || device.revoked) throw new Error('Device is unpaired');
        const nonce = randomBytes(18).toString('base64url'), timestamp = String(now());
        const digest = createHash('sha256').update(body).digest('hex');
        Object.assign(headers, { authorization: 'Bearer ' + device.deviceToken, 'x-wp-device-id': device.deviceId,
          'x-wp-nonce': nonce, 'x-wp-timestamp': timestamp,
          'x-wp-signature': signature(Buffer.from(['POST', path, timestamp, nonce, digest].join('\n'))) });
      }
      const response = await fetchImpl(origin + path, { method: 'POST', headers, body, redirect: 'error',
        signal: AbortSignal.any([outer, AbortSignal.timeout(jpeg ? 30000 : 10000)]) });
      const result = await response.json().catch(() => null);
      const code = result?.code ?? result?.error;
      if (signed && (result?.revoked === true || ['DEVICE_REVOKED', 'INVALID_DEVICE_REQUEST'].includes(code))) {
        await revoke();
        throw new Error('Device authorization ended');
      }
      outer.throwIfAborted();
      if (signed && (result?.policy || result?.paused === true || code === 'DEVICE_PAUSED')) {
        onControl(code === 'DEVICE_PAUSED' ? { ...result, paused: true } : result);
      }
      if (response.ok && result) {
        cooldowns.delete(action);
        return result;
      }
      if (signed && response.status === 401) onControl({ paused: true });
      // Never replay an image or begin request after an ambiguous response.
      if ([429, 503].includes(response.status)) {
        if (signed && !jpeg && attempt < 3) {
          await sleep(1000 * 2 ** attempt, undefined, { signal: outer });
          continue;
        }
        const backoff = Math.min(60000, (cooldown?.backoff ?? (500 * 2 ** attempt)) * 2);
        cooldowns.set(action, { backoff, until: now() + backoff });
      }
      throw Object.assign(new Error('Work Pulse request failed'), { status: response.status, code });
    }
  }
  async function poll(signal) {
    if (device.revoked || device.deviceToken) return;
    if (!device.pairing || device.pairing.expiresAt <= now()) {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      const result = await post('begin', { publicKey, deviceName: deviceName.slice(0, 80) }, { signal });
      if (!result.pairingId || !result.challenge || !result.shortCode || !Number.isFinite(result.expiresAt)) {
        throw new Error('Invalid pairing challenge');
      }
      device = { origin, privateKey, pairing: result };
      await storage.write(device);
    }
    const { pairingId, challenge, shortCode } = device.pairing;
    onPairing({ pairingId, shortCode });
    let result;
    try { result = await post('claim', { pairingId, signature: signature(Buffer.from(challenge)) }, { signal }); }
    catch (error) { if (error.status === 409 && error.code === 'PAIRING_UNAVAILABLE') return; throw error; }
    if (!result.deviceId || !result.deviceToken) throw new Error('Invalid device credentials');
    const paired = { origin, deviceId: result.deviceId, deviceToken: result.deviceToken, privateKey: device.privateKey,
      personId: result.personId, tenantId: result.tenantId };
    await storage.write(paired);
    device = paired;
  }
  return {
    async initialize() {
      device = await storage.read() ?? { origin };
      if (device.origin !== origin) throw new Error('Work Pulse storage belongs to a different origin');
    },
    pollPair(signal) {
      pairing ??= poll(signal).finally(() => { pairing = undefined; });
      return pairing;
    },
    heartbeat(body, signal) { return post('heartbeat', body, { signed: true, signal }); },
    async uploadBatch(batch, signal) {
      if (!validateAgentBatch(batch).ok || Buffer.byteLength(JSON.stringify(batch)) > MAX_AGENT_BATCH_BYTES) throw new Error('Invalid batch');
      const receipt = await post('batches', batch, { signed: true, signal });
      if (receipt.batchId !== batch.batchId) throw new Error('Missing batch receipt');
      return receipt;
    },
    summarize(jpeg, signal) { return post('vision-summarize', jpeg, { signed: true, signal, jpeg: true }); },
    get paired() { return Boolean(device?.deviceToken); },
    get revoked() { return device?.revoked === true; },
    get deviceId() { return device?.deviceId; },
    get personScope() { return [origin, device?.tenantId, device?.personId ?? device?.deviceId]; },
    stop() { lifetime.abort(); },
  };
}
