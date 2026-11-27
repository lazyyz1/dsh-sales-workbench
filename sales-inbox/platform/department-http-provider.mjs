import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { validBusinessDate } from '../business-clock.mjs';

const permission = 'boss-board:snapshot:read';
const maxPeople = 5000;
const maxBodyBytes = 512 * 1024;
const maxResponseBytes = 2 * 1024 * 1024;
const freshMs = 30_000;
export const snapshotStaleMs = 300_000;
export const attendanceStates = Object.freeze(['present', 'late', 'absent', 'leave', 'off-duty', 'unknown']);
const statuses = ['ok', 'delayed', 'unconfigured', 'forbidden'];
const tones = ['neutral', 'good', 'warning', 'danger'];
const departmentPattern = /^[a-z][a-z0-9-]{0,59}$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const bounded = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const invalid = () => new Error('Invalid Boss Board v1 snapshot');

function shape(value, required, optional = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function instant(value) {
  const parts = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!parts || !validBusinessDate(value.slice(0, 10))) return null;
  const ms = Date.parse(parts[1] + parts[3]);
  return Number.isFinite(ms) ? BigInt(ms) * 1_000_000n + BigInt((parts[2] || '').padEnd(9, '0')) : null;
}

const atOrBefore = (value, limit) => value !== null && limit !== null && value <= limit;

function validateQuery(query) {
  if (!shape(query, ['schemaVersion', 'tenantId', 'range', 'timezone', 'from', 'to', 'asOf', 'scope', 'personIds']) ||
      query.schemaVersion !== 1 || !bounded(query.tenantId, 128) || !bounded(query.timezone, 80) ||
      !['today', 'week', 'month'].includes(query.range) || !['SELF', 'TEAM', 'ALL'].includes(query.scope) ||
      !validBusinessDate(query.from) || !validBusinessDate(query.to) || query.from > query.to || instant(query.asOf) === null ||
      !Array.isArray(query.personIds) || query.personIds.length > maxPeople ||
      !query.personIds.every((id, i, ids) => bounded(id, 128) && (i === 0 || ids[i - 1] < id))) throw invalid();
  return query;
}

function normalizedQuery(query) {
  const body = validateQuery({
    schemaVersion: 1, tenantId: query.tenantId, range: query.range, timezone: query.timezone,
    from: query.from, to: query.to, asOf: query.asOf, scope: query.scope, personIds: [...new Set(query.personIds)].sort(),
  });
  return body;
}

const empty = (department, status) => ({
  schemaVersion: 1, department, status, watermark: null, coverage: { sampleSize: 0 }, metrics: [], members: [],
});

export function validateDepartmentSnapshot(value, department, query) {
  if (!shape(value, ['schemaVersion', 'department', 'status', 'watermark', 'coverage', 'metrics', 'members']) ||
      value.schemaVersion !== 1 || value.department !== department || !statuses.includes(value.status) ||
      value.watermark !== null && !atOrBefore(instant(value.watermark), instant(query.asOf)) ||
      !shape(value.coverage, ['sampleSize']) || !integer(value.coverage.sampleSize) ||
      !Array.isArray(value.metrics) || value.metrics.length > 100 ||
      !Array.isArray(value.members) || value.members.length > maxPeople) throw invalid();

  const metricIds = new Set();
  const textFields = ['label', 'unit', 'definition', 'note'];
  for (const metric of value.metrics) {
    if (!shape(metric, ['metricId', 'value'], [...textFields, 'sampleSize', 'tone']) ||
        typeof metric.metricId !== 'string' || !/^[a-z][a-z0-9_.-]{0,59}$/.test(metric.metricId) || metricIds.has(metric.metricId) ||
        metric.value !== null && !Number.isFinite(metric.value) ||
        textFields.some(field => Object.hasOwn(metric, field) && (typeof metric[field] !== 'string' || metric[field].length > 120)) ||
        Object.hasOwn(metric, 'sampleSize') && !integer(metric.sampleSize) ||
        Object.hasOwn(metric, 'tone') && !tones.includes(metric.tone)) throw invalid();
    metricIds.add(metric.metricId);
  }
  const allowed = new Set(query.personIds);
  for (const member of value.members) {
    if (!shape(member, ['personId', 'attendance']) || !allowed.delete(member.personId) ||
        !attendanceStates.includes(member.attendance)) throw invalid();
  }
  return ['unconfigured', 'forbidden'].includes(value.status) ? empty(department, value.status) : value;
}

function ed25519(key, type) {
  const parsed = key?.type === type ? key : type === 'private' ? createPrivateKey(key) : createPublicKey(key);
  if (parsed.asymmetricKeyType !== 'ed25519' || type === 'public' && key?.type === 'private') throw invalid();
  return parsed;
}

function tokenFor(body, { privateKey, kid, issuer, audience, tenantId, department, now }) {
  const iat = Math.floor(now() / 1000);
  const input = encode({ alg: 'EdDSA', typ: 'JWT', kid }) + '.' + encode({
    iss: issuer, aud: audience, iat, exp: iat + 60, tenantId, permission, department, bodySha256: sha256(body),
  });
  return input + '.' + sign(null, Buffer.from(input), privateKey).toString('base64url');
}

function decode(part) {
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw invalid();
  return JSON.parse(bytes);
}

export function verifyDepartmentSnapshotRequest({ authorization, body, issuer, audience, tenantId, department, keyFor, now = Date.now }) {
  try {
    if (!bounded(issuer, 200) || !bounded(audience, 200) || !bounded(tenantId, 128) ||
        typeof department !== 'string' || !departmentPattern.test(department) ||
        typeof authorization !== 'string' || authorization.length > 4096 || !Buffer.isBuffer(body) || body.length > maxBodyBytes) throw invalid();
    const bearer = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization);
    if (!bearer) throw invalid();
    const [, header, payload, signature] = bearer;
    const metadata = decode(header);
    if (!shape(metadata, ['alg', 'kid'], ['typ']) || metadata.alg !== 'EdDSA' ||
        metadata.typ !== undefined && metadata.typ !== 'JWT' || !bounded(metadata.kid, 128)) throw invalid();
    const key = ed25519(keyFor(metadata.kid), 'public');
    const sig = Buffer.from(signature, 'base64url');
    if (sig.length !== 64 || sig.toString('base64url') !== signature ||
        !verify(null, Buffer.from(header + '.' + payload), key, sig)) throw invalid();
    const claims = decode(payload);
    const at = Math.floor(now() / 1000);
    if (!shape(claims, ['iss', 'aud', 'iat', 'exp', 'tenantId', 'permission', 'department', 'bodySha256']) ||
        claims.iss !== issuer || claims.aud !== audience || claims.tenantId !== tenantId || claims.department !== department ||
        claims.permission !== permission || !integer(claims.iat) || !integer(claims.exp) ||
        claims.iat > at || claims.exp <= at || claims.exp <= claims.iat || claims.exp - claims.iat > 60 ||
        claims.bodySha256 !== sha256(body)) throw invalid();
    const query = validateQuery(JSON.parse(body));
    if (query.tenantId !== tenantId) throw invalid();
    return { claims, query };
  } catch {
    throw Object.assign(new Error('Invalid department snapshot credentials or body'), { status: 401 });
  }
}

async function readResponse(response) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw invalid();
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxResponseBytes) throw invalid();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size));
}

export function snapshotPartition(query, permissionVersion) {
  return JSON.stringify([query.tenantId, query.timezone, query.to, query.scope,
    sha256(JSON.stringify([...new Set(query.personIds)].sort())), permissionVersion]);
}

export function createDepartmentHttpProvider({ id, url, permission: requiredPermission = id + ':board:read',
  issuer, audience, kid, privateKey, allowLoopbackHttp = false }, { fetchImpl = fetch, now = Date.now, logger = console } = {}) {
  const endpoint = URL.parse(url);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint?.hostname);
  if (typeof id !== 'string' || !departmentPattern.test(id) || id === 'sales' || !bounded(requiredPermission, 120) || !endpoint ||
      endpoint.pathname !== '/internal/boss-board/v1/departments/' + id + '/snapshot' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === 'https:' || allowLoopbackHttp && loopback && endpoint.protocol === 'http:') ||
      !bounded(issuer, 200) || !bounded(audience, 200) || !bounded(kid, 128)) throw invalid();
  const key = ed25519(privateKey, 'private');
  const cache = new Map();
  const inFlight = new Set();
  const valid = (entry, asOf) => entry && now() - entry.savedAt <= snapshotStaleMs &&
    atOrBefore(entry.asOf, asOf) && (entry.value.watermark === null || atOrBefore(entry.watermark, asOf));
  const cacheKey = (query, partition) => JSON.stringify([id, 1, partition, query.range, query.from]);

  function invalidate(partition) {
    for (const [key, entry] of cache) if (entry.partition === partition) cache.delete(key);
    for (const job of inFlight) if (job.partition === partition) job.denied = true;
  }

  async function fetchSnapshot(query, body, outerSignal) {
    const requestId = randomUUID();
    const controller = new AbortController();
    const signal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), 800);
    let onAbort;
    try {
      signal.throwIfAborted();
      const deadline = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const response = await Promise.race([deadline, fetchImpl(endpoint.href, {
        method: 'POST', signal, redirect: 'manual',
        headers: { Authorization: 'Bearer ' + tokenFor(body, { privateKey: key, kid, issuer, audience,
          tenantId: query.tenantId, department: id, now }), 'Content-Type': 'application/json',
        Accept: 'application/json', 'X-Request-Id': requestId },
        body,
      })]);
      if (!response.ok || response.redirected) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) {
          logger.warn?.('[boss-board] department snapshot authorization failed', id, response.status, requestId);
          return empty(id, 'forbidden');
        }
        throw invalid();
      }
      return validateDepartmentSnapshot(await Promise.race([deadline, readResponse(response)]), id, query);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  async function read(raw, _context, signal, { permissionVersion }) {
    let query, body;
    try {
      query = normalizedQuery(raw);
      body = Buffer.from(JSON.stringify(query));
      if (body.length > maxBodyBytes) throw invalid();
    } catch { return empty(id, 'delayed'); }
    const partition = snapshotPartition(query, permissionVersion);
    const cacheId = cacheKey(query, partition);
    const at = instant(query.asOf);
    const saved = cache.get(cacheId);
    if (valid(saved, at) && now() - saved.savedAt < freshMs) return saved.value;
    const existing = [...inFlight].find(job => !job.denied && job.cacheId === cacheId && job.at <= at);
    if (existing) return existing.pending;
    const job = { cacheId, partition, at, denied: false };
    job.pending = fetchSnapshot(query, body, signal).then(value => {
      if (value.status === 'forbidden') invalidate(partition);
      if (job.denied) return empty(id, 'forbidden');
      if (!cache.has(cacheId) || cache.get(cacheId).asOf <= at) {
        cache.delete(cacheId);
        cache.set(cacheId, { partition, value, asOf: at, watermark: instant(value.watermark), savedAt: now() });
        if (cache.size > 128) cache.delete(cache.keys().next().value);
      }
      return value;
    }, () => {
      if (job.denied) return empty(id, 'forbidden');
      const stale = cache.get(cacheId);
      return valid(stale, at) && ['ok', 'delayed'].includes(stale.value.status)
        ? { ...stale.value, status: 'delayed' } : empty(id, 'delayed');
    }).finally(() => inFlight.delete(job));
    inFlight.add(job);
    return job.pending;
  }

  function peek(raw, { permissionVersion }) {
    let query;
    try { query = normalizedQuery(raw); } catch { return null; }
    const partition = snapshotPartition(query, permissionVersion);
    const asOf = instant(query.asOf);
    let latest;
    for (const entry of cache.values()) {
      if (entry.partition === partition && valid(entry, asOf) &&
          (!latest || entry.asOf > latest.asOf || entry.asOf === latest.asOf && entry.savedAt >= latest.savedAt)) latest = entry;
    }
    return latest?.value ?? null;
  }

  return Object.freeze({ schemaVersion: 1, permission: requiredPermission, transport: 'http', read, peek });
}

export function createHttpDepartmentManifest({ id, name = id, version = '1.0.0', ...settings }, options) {
  const bossBoardProvider = createDepartmentHttpProvider({ id, ...settings }, options);
  return { id, name, version, storageScope: id, compatPlatformVersion: '1.0.0',
    permissions: [bossBoardProvider.permission], bossBoardProvider };
}
