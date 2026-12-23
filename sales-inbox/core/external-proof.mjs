import { createHash, createPrivateKey, randomUUID, sign, timingSafeEqual } from 'node:crypto';
import { openSync, closeSync, constants, readFileSync, fstatSync, statSync, lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const principalPath = '/internal/office/v1/media/principal';
export const authorityPath = '/internal/office/v1/authority-check';
export const exchangePath = '/internal/media/v1/session-exchange';
export const grantPath = '/internal/media/v1/grant-changes';
export const revokePath = '/internal/media/v1/employment-revocations';

export const sessionPath = '/internal/office/v1/media/session-check';
export const logoutPath = '/internal/media/v1/session-revocations';

// A new generation on every activation prevents old tickets/cookies from returning.
export function mediaGeneration(env) {
  const file = env.OFFICE_MEDIA_STATE_FILE;
  if (file === undefined) return 'legacy';
  try {
    const st = lstatSync(file);
    if (!isAbsolute(file) || !st.isFile() || st.size > 128 || st.nlink !== 1 ||
        (process.platform !== 'win32' && (st.mode & 0o022))) return null;
    return /^enabled:([a-f0-9]{32})$/.exec(readFileSync(file,'utf8').trim())?.[1] ?? null;
  } catch { return null; }
}

const killCache = new Map();
export function clearMediaHotDisableCache() { killCache.clear(); }
// Tier-1 zero-restart hot kill-switch: creating/writing OFFICE_MEDIA_KILL_FILE takes effect within <=800ms
// across Core, Gateway, and offboarding outbox without restarting sales services.
export function isMediaHotDisabled(env = process.env, now = Date.now) {
  if (!mediaGeneration(env)) return true;
  const file = env?.OFFICE_MEDIA_KILL_FILE;
  if (!file) return false;
  const ts = typeof now === 'function' ? now() : Number(now);
  const hit = killCache.get(file);
  if (hit && ts - hit.at < 800) return hit.disabled;
  let disabled = false;
  try {
    const info = statSync(file, { throwIfNoEntry: false });
    if (info) {
      if (!info.isFile() || info.size > 4096) disabled = true;
      else disabled = readFileSync(file, 'utf8').trim().toLowerCase() !== 'enabled';
    }
  } catch {
    disabled = true;
  }
  killCache.set(file, { at: ts, disabled });
  return disabled;
}

export function publicMediaOrigin(raw, allowLoopback = false) {
  if (!raw) return null;
  const url = URL.parse(raw);
  const validProto = url && (url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1'));
  if (!validProto || url.username || url.password || url.search || url.hash || raw !== url.origin)
    throw new Error('Expected HTTPS media public origin');
  return url.origin;
}

export function mediaOrigin(raw) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || raw !== url.origin)
    throw new Error('Expected loopback media origin');
  return url.origin;
}

// A production gateway sharing its uid with Harness must not own readable
// secrets. The service manager opens root-only files before dropping privileges.
// Each named descriptor is consumed once and closed before any child runs.
const consumed = new Set();
function credentialDescriptor(name) {
  const names = process.env.LISTEN_FDNAMES?.split(':') ?? [];
  const index = names.indexOf(name);
  if (process.platform !== 'linux' || Number(process.env.LISTEN_PID) !== process.pid ||
      !name || index < 0 || index !== names.lastIndexOf(name) || names.length !== Number(process.env.LISTEN_FDS) ||
      consumed.has(name)) throw new Error('Invalid credential descriptor');
  consumed.add(name);
  return 3 + index;
}

function secretFile(file) {
  const inherited = typeof file === 'string' && file.startsWith('credential:');
  if (!inherited && (!file || !isAbsolute(file))) throw new Error('Missing private file');
  const fd = inherited ? credentialDescriptor(file.slice(11))
    : openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (inherited && (stat.uid !== 0 || process.getuid() === 0)) throw new Error('Credential must be root-owned');
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || process.platform !== 'win32' && (stat.mode & 0o077))
      throw new Error('Unsafe credential permissions');
    return readFileSync(fd, 'utf8').trim();
  } finally { closeSync(fd); }
}

export function serviceSecret(file) {
  const value = secretFile(file);
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(value)) throw new Error('Invalid service credential');
  return value;
}

export function serviceGate(env, reserved) {
  const credentials = new Map([
    ['media-api', serviceSecret(env.OFFICE_MEDIA_API_AUTHORITY_FILE)],
    ['media-worker', serviceSecret(env.OFFICE_MEDIA_WORKER_AUTHORITY_FILE)],
    ['office-gateway', serviceSecret(env.OFFICE_MEDIA_PRINCIPAL_FILE)],
  ]);
  const values = [...credentials.values()];
  if (new Set(values).size !== values.length || values.some(value => reserved.includes(value)))
    throw new Error('Service credentials must be independent');
  return (request, principal) => {
    const service = request.headers.get('x-office-service');
    if (!credentials.has(service) || principal !== (service === 'office-gateway')) return false;
    const expected = Buffer.from('Bearer ' + credentials.get(service));
    const actual = Buffer.from(request.headers.get('authorization') || '');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
}

const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
export function createExternalSigner(env, purpose) {
  const exchange = purpose === 'exchange';
  if (!exchange && purpose !== 'event') throw new Error('Unknown signing partition');
  const prefix = exchange ? 'OFFICE_MEDIA_EXCHANGE_' : 'OFFICE_MEDIA_EVENT_';
  const kid = env[prefix + 'KID'];
  if (!new RegExp('^' + purpose + '-[a-zA-Z0-9_.:-]{1,110}$').test(kid)) throw new Error('Invalid signing partition');
  const privateKey = createPrivateKey(secretFile(env[prefix + 'KEY_FILE']));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519');
  return (path, body) => {
    if (exchange ? path !== exchangePath : ![grantPath, revokePath, logoutPath].includes(path)) throw new Error('Wrong signing path');
    const { tenantId, personId, employmentEpoch, sessionId, sessionVersion, pluginRoles, grantVersion } = JSON.parse(body);
    const iat = Math.floor(Date.now() / 1000);
    const input = encode({ alg: 'EdDSA', kid }) + '.' + encode({
      iss: 'dsh-office-platform', aud: exchange ? 'dsh-media-api' : 'dsh-media-events', pluginId: 'media',
      tenantId, sub: personId, employmentEpoch, jti: randomUUID(), iat, exp: iat + 30, method: 'POST',
      path, bodySha256: digest(body), ...(exchange && { sessionId, sessionVersion, pluginRoles, grantVersion }),
    });
    return input + '.' + sign(null, Buffer.from(input), privateKey).toString('base64url');
  };
}
