import { randomUUID } from 'node:crypto';
import {
  asEd25519Key,
  departmentIdPattern,
  emptySnapshot,
  instantAtOrBefore,
  maxBodyBytes,
  maxResponseBytes,
  normalizeSnapshotQuery,
  parseInstantNs,
  signDepartmentSnapshotToken,
  snapshotFreshMs,
  snapshotPartition,
  snapshotStaleMs,
  validateDepartmentSnapshot,
} from './contract.mjs';

async function readJsonResponse(response) {
  if (!/^application\/json(?:\s*;|$)|^application\/vnd\.dsh\.boss-board\.snapshot\+json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Invalid snapshot content-type');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxResponseBytes) throw new Error('Snapshot response too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size));
}

export function createHttpDepartmentProvider({
  id,
  name,
  url,
  permission = id + ':board:read',
  issuer,
  audience,
  kid,
  privateKey,
  revision = '1.0',
  timeoutMs = 800,
  allowLoopbackHttp = false,
  enabled = true,
}, { fetchImpl = fetch, now = Date.now, logger = console } = {}) {
  const endpoint = URL.parse(url);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint?.hostname);
  if (typeof id !== 'string' || !departmentIdPattern.test(id) || !endpoint ||
      endpoint.pathname !== '/internal/boss-board/v1/departments/' + id + '/snapshot' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === 'https:' || (allowLoopbackHttp && loopback && endpoint.protocol === 'http:')) ||
      typeof issuer !== 'string' || !issuer || typeof audience !== 'string' || !audience ||
      typeof kid !== 'string' || !kid) {
    throw new Error('Invalid Boss Board HTTP department configuration: ' + id);
  }
  const key = asEd25519Key(privateKey, 'private');
  const cache = new Map();
  const inFlight = new Set();
  let lastMeta = { status: enabled ? 'delayed' : 'disabled', latencyMs: null, watermark: null, savedAt: null };

  const valid = (entry, asOf) => entry && now() - entry.savedAt <= snapshotStaleMs &&
    instantAtOrBefore(entry.asOf, asOf) &&
    (entry.value.watermark === null || instantAtOrBefore(entry.watermark, asOf));
  const cacheKey = (query, partition) => JSON.stringify([id, revision, partition, query.range, query.from]);

  function invalidate(partition) {
    for (const [key, entry] of cache) if (entry.partition === partition) cache.delete(key);
    for (const job of inFlight) if (job.partition === partition) job.denied = true;
  }

  async function fetchSnapshot(query, body, outerSignal) {
    const requestId = randomUUID();
    const started = now();
    const controller = new AbortController();
    const signal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), Math.min(Math.max(timeoutMs, 100), 1400));
    let onAbort;
    try {
      signal.throwIfAborted();
      const deadline = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const contentType = revision === '1.1'
        ? 'application/vnd.dsh.boss-board.snapshot+json;version=1.1'
        : 'application/json';
      const response = await Promise.race([deadline, fetchImpl(endpoint.href, {
        method: 'POST',
        signal,
        redirect: 'manual',
        headers: {
          Authorization: 'Bearer ' + signDepartmentSnapshotToken(body, {
            privateKey: key, kid, issuer, audience, tenantId: query.tenantId, department: id, now,
          }),
          'Content-Type': contentType,
          Accept: contentType + ', application/json',
          'X-Request-Id': requestId,
        },
        body,
      })]);
      const latencyMs = Math.max(0, Math.round(now() - started));
      if (!response.ok || response.redirected) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) {
          logger.warn?.('[boss-board] department snapshot authorization failed', id, response.status, requestId);
          lastMeta = { status: 'forbidden', latencyMs, watermark: null, savedAt: now() };
          return emptySnapshot(id, 'forbidden');
        }
        throw new Error('HTTP ' + response.status);
      }
      const parsed = validateDepartmentSnapshot(
        await Promise.race([deadline, readJsonResponse(response)]),
        id,
        query,
        { allowV11: revision === '1.1' },
      );
      lastMeta = { status: parsed.status, latencyMs, watermark: parsed.watermark, savedAt: now() };
      return parsed;
    } catch (error) {
      lastMeta = { ...lastMeta, status: 'delayed', latencyMs: Math.max(0, Math.round(now() - started)) };
      throw error;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  async function read(raw, signal, { permissionVersion, grants }) {
    if (!enabled) return emptySnapshot(id, 'unconfigured');
    let query, body;
    try {
      query = normalizeSnapshotQuery(raw, { revision, grants });
      body = Buffer.from(JSON.stringify(query));
      if (body.length > maxBodyBytes) throw new Error('Query too large');
    } catch {
      return emptySnapshot(id, 'delayed');
    }
    const partition = snapshotPartition(query, permissionVersion);
    const cacheId = cacheKey(query, partition);
    const at = parseInstantNs(query.asOf);
    const saved = cache.get(cacheId);
    if (valid(saved, at) && now() - saved.savedAt < snapshotFreshMs) return saved.value;
    const existing = [...inFlight].find(job => !job.denied && job.cacheId === cacheId && job.at <= at);
    if (existing) return existing.pending;
    const job = { cacheId, partition, at, denied: false };
    job.pending = fetchSnapshot(query, body, signal).then(value => {
      if (value.status === 'forbidden') invalidate(partition);
      if (job.denied) return emptySnapshot(id, 'forbidden');
      if (!cache.has(cacheId) || cache.get(cacheId).asOf <= at) {
        cache.delete(cacheId);
        cache.set(cacheId, { partition, value, asOf: at, watermark: parseInstantNs(value.watermark), savedAt: now() });
        if (cache.size > 128) cache.delete(cache.keys().next().value);
      }
      return value;
    }, () => {
      if (job.denied) return emptySnapshot(id, 'forbidden');
      const stale = cache.get(cacheId);
      return valid(stale, at) && ['ok', 'delayed'].includes(stale.value.status)
        ? { ...stale.value, status: 'delayed' }
        : emptySnapshot(id, 'delayed');
    }).finally(() => inFlight.delete(job));
    inFlight.add(job);
    return job.pending;
  }

  function peek(raw, { permissionVersion }) {
    let query;
    try { query = normalizeSnapshotQuery(raw, { revision }); } catch { return null; }
    const partition = snapshotPartition(query, permissionVersion);
    const asOf = parseInstantNs(query.asOf);
    let latest;
    for (const entry of cache.values()) {
      if (entry.partition === partition && valid(entry, asOf) &&
          (!latest || entry.asOf > latest.asOf || (entry.asOf === latest.asOf && entry.savedAt >= latest.savedAt))) {
        latest = entry;
      }
    }
    return latest?.value ?? null;
  }

  function health() {
    if (!enabled) return { status: 'disabled', latencyMs: null, watermark: null, cacheAgeMs: null };
    return {
      status: lastMeta.status,
      latencyMs: lastMeta.latencyMs,
      watermark: lastMeta.watermark,
      cacheAgeMs: lastMeta.savedAt == null ? null : Math.max(0, Math.round(now() - lastMeta.savedAt)),
    };
  }

  return Object.freeze({
    id,
    name: name || id,
    permission,
    transport: 'http',
    revision,
    enabled,
    read,
    peek,
    health,
  });
}
