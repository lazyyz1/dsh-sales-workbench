import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export const contractPermission = 'boss-board:snapshot:read';
export const maxPeople = 5000;
export const maxBodyBytes = 512 * 1024;
export const maxResponseBytes = 2 * 1024 * 1024;
export const snapshotFreshMs = 30_000;
export const snapshotStaleMs = 300_000;
export const attendanceStates = Object.freeze(['present', 'late', 'absent', 'leave', 'off-duty', 'unknown']);
export const boardStatuses = Object.freeze(['ok', 'delayed', 'unconfigured', 'forbidden']);
export const departmentHealthStatuses = Object.freeze(['ok', 'delayed', 'unconfigured', 'disabled', 'forbidden']);
export const tones = Object.freeze(['neutral', 'good', 'warning', 'danger']);
export const alertSeverities = Object.freeze(['info', 'warning', 'danger']);
export const sectionTypes = Object.freeze(['metricGroup', 'funnel', 'distribution', 'records']);
export const departmentIdPattern = /^[a-z][a-z0-9-]{0,59}$/;
export const metricIdPattern = /^[a-z][a-z0-9_.-]{0,59}$/;
export const drilldownTargetPattern = /^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9._-]{0,47}$/;

const integer = value => Number.isSafeInteger(value) && value >= 0;
const bounded = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const optionalText = (value, max = 120) => value === undefined || (typeof value === 'string' && value.length <= max);

export function validBusinessDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function shape(value, required, optional = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

export function parseInstantNs(value) {
  const parts = typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!parts || !validBusinessDate(value.slice(0, 10))) return null;
  const ms = Date.parse(parts[1] + parts[3]);
  return Number.isFinite(ms) ? BigInt(ms) * 1_000_000n + BigInt((parts[2] || '').padEnd(9, '0')) : null;
}

export const instantAtOrBefore = (value, limit) => value !== null && limit !== null && value <= limit;

const invalid = (reason = 'Invalid Boss Board v1 snapshot') => new Error(reason);

export function emptySnapshot(department, status) {
  return {
    schemaVersion: 1,
    department,
    status,
    watermark: null,
    coverage: { sampleSize: 0 },
    metrics: [],
    members: [],
  };
}

export function validateSnapshotQuery(query) {
  if (!shape(query, ['schemaVersion', 'tenantId', 'range', 'timezone', 'from', 'to', 'asOf', 'scope', 'personIds'], ['schemaRevision', 'grants']) ||
      query.schemaVersion !== 1 || !bounded(query.tenantId, 128) || !bounded(query.timezone, 80) ||
      !['today', 'week', 'month'].includes(query.range) || !['SELF', 'TEAM', 'ALL'].includes(query.scope) ||
      !validBusinessDate(query.from) || !validBusinessDate(query.to) || query.from > query.to || parseInstantNs(query.asOf) === null ||
      !Array.isArray(query.personIds) || query.personIds.length > maxPeople ||
      !query.personIds.every((id, i, ids) => bounded(id, 128) && (i === 0 || ids[i - 1] < id))) {
    throw invalid('Invalid Boss Board v1 query');
  }
  if (query.schemaRevision !== undefined && !['1.0', '1.1'].includes(query.schemaRevision)) {
    throw invalid('Unsupported Boss Board schemaRevision');
  }
  if (query.grants !== undefined) {
    if (query.grants === null || typeof query.grants !== 'object' || Array.isArray(query.grants)) {
      throw invalid('Invalid Boss Board grants');
    }
    const allowed = new Set(query.personIds);
    for (const [grant, ids] of Object.entries(query.grants)) {
      if (!metricIdPattern.test(grant) || !Array.isArray(ids) || ids.length > maxPeople ||
          !ids.every((id, i, arr) => allowed.has(id) && (i === 0 || arr[i - 1] < id))) {
        throw invalid('Invalid Boss Board grant entry');
      }
    }
  }
  return query;
}

export function normalizeSnapshotQuery(query, { revision = '1.0', grants } = {}) {
  const base = {
    schemaVersion: 1,
    ...(revision === '1.1' && { schemaRevision: '1.1' }),
    tenantId: query.tenantId,
    range: query.range,
    timezone: query.timezone,
    from: query.from,
    to: query.to,
    asOf: query.asOf,
    scope: query.scope,
    personIds: [...new Set(query.personIds)].sort(),
    ...(revision === '1.1' && grants && { grants }),
  };
  return validateSnapshotQuery(base);
}

function validateDrilldown(drilldown) {
  if (drilldown === undefined || drilldown === null) return true;
  if (!shape(drilldown, ['target'], ['ref', 'params'])) return false;
  if (typeof drilldown.target !== 'string' || !drilldownTargetPattern.test(drilldown.target)) return false;
  if (drilldown.ref !== undefined && !bounded(drilldown.ref, 128)) return false;
  if (drilldown.params !== undefined) {
    if (drilldown.params === null || typeof drilldown.params !== 'object' || Array.isArray(drilldown.params)) return false;
    const entries = Object.entries(drilldown.params);
    if (entries.length > 8) return false;
    for (const [k, v] of entries) {
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(k) || !bounded(String(v), 128)) return false;
    }
  }
  return true;
}

export function validateDepartmentSnapshot(value, department, query, { allowV11 = false } = {}) {
  const optionalTop = allowV11 ? ['schemaRevision', 'label', 'sections', 'alerts', 'focus'] : [];
  if (!shape(value, ['schemaVersion', 'department', 'status', 'watermark', 'coverage', 'metrics', 'members'], optionalTop) ||
      value.schemaVersion !== 1 || value.department !== department || !boardStatuses.includes(value.status) ||
      (value.watermark !== null && !instantAtOrBefore(parseInstantNs(value.watermark), parseInstantNs(query.asOf))) ||
      !Array.isArray(value.metrics) || value.metrics.length > 100 ||
      !Array.isArray(value.members) || value.members.length > maxPeople) {
    throw invalid();
  }
  if (!allowV11) {
    if (!shape(value.coverage, ['sampleSize']) || !integer(value.coverage.sampleSize)) throw invalid();
  } else {
    if (!value.coverage || typeof value.coverage !== 'object' || Array.isArray(value.coverage)) throw invalid();
    if (value.coverage.sampleSize !== undefined && !integer(value.coverage.sampleSize)) throw invalid();
  }
  if (value.schemaRevision !== undefined && !['1.0', '1.1'].includes(value.schemaRevision)) throw invalid();
  if (!optionalText(value.label, 80)) throw invalid();

  const metricIds = new Set();
  const textFields = ['label', 'unit', 'definition', 'note'];
  for (const metric of value.metrics) {
    if (!shape(metric, ['metricId', 'value'], [...textFields, 'sampleSize', 'tone']) ||
        typeof metric.metricId !== 'string' || !metricIdPattern.test(metric.metricId) || metricIds.has(metric.metricId) ||
        (metric.value !== null && !Number.isFinite(metric.value)) ||
        textFields.some(field => Object.hasOwn(metric, field) && (typeof metric[field] !== 'string' || metric[field].length > 120)) ||
        (Object.hasOwn(metric, 'sampleSize') && !integer(metric.sampleSize)) ||
        (Object.hasOwn(metric, 'tone') && !tones.includes(metric.tone))) {
      throw invalid('Invalid metric in Boss Board snapshot');
    }
    metricIds.add(metric.metricId);
  }

  const allowed = new Set(query.personIds);
  const memberOptional = allowV11
    ? ['name', 'department', 'deviceOnline', 'lastSyncAt', 'businessActivity', 'daily', 'attributes']
    : [];
  for (const member of value.members) {
    if (!shape(member, ['personId', 'attendance'], memberOptional) ||
        !allowed.delete(member.personId) ||
        !attendanceStates.includes(member.attendance)) {
      throw invalid('Invalid member in Boss Board snapshot');
    }
    if (allowV11 && member.attributes !== undefined) {
      if (member.attributes === null || typeof member.attributes !== 'object' || Array.isArray(member.attributes)) throw invalid();
      const entries = Object.entries(member.attributes);
      if (entries.length > 24) throw invalid();
      for (const [k, v] of entries) {
        if (!metricIdPattern.test(k)) throw invalid();
        if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) throw invalid();
        if (typeof v === 'number' && !Number.isFinite(v)) throw invalid();
        if (typeof v === 'string' && v.length > 120) throw invalid();
      }
    }
  }

  if (allowV11 && value.sections !== undefined) {
    if (!Array.isArray(value.sections) || value.sections.length > 20) throw invalid();
    for (const section of value.sections) {
      if (!shape(section, ['sectionId', 'type'], ['title', 'subtitle', 'metricIds', 'rowType', 'rows']) ||
          !metricIdPattern.test(section.sectionId || '') || !sectionTypes.includes(section.type) ||
          !optionalText(section.title, 80) || !optionalText(section.subtitle, 160)) {
        throw invalid('Invalid section in Boss Board snapshot');
      }
      if (section.metricIds !== undefined) {
        if (!Array.isArray(section.metricIds) || section.metricIds.length > 40 ||
            !section.metricIds.every(id => metricIds.has(id))) throw invalid();
      }
      if (section.rows !== undefined) {
        if (!Array.isArray(section.rows) || section.rows.length > 200) throw invalid();
        for (const row of section.rows) {
          if (!row || typeof row !== 'object' || Array.isArray(row) || !validateDrilldown(row.drilldown)) throw invalid();
        }
      }
    }
  }

  if (allowV11 && value.alerts !== undefined) {
    if (!Array.isArray(value.alerts) || value.alerts.length > 200) throw invalid();
    for (const alert of value.alerts) {
      if (!shape(alert, ['category', 'label'], ['id', 'alertId', 'code', 'severity', 'personId', 'count', 'at', 'riskCategory', 'source', 'verdict', 'drilldown']) ||
          !optionalText(alert.label, 160) || !validateDrilldown(alert.drilldown)) {
        throw invalid('Invalid alert in Boss Board snapshot');
      }
      if (alert.severity !== undefined && !alertSeverities.includes(alert.severity) && !['low', 'medium', 'high'].includes(alert.severity)) {
        throw invalid();
      }
    }
  }

  return ['unconfigured', 'forbidden'].includes(value.status) ? emptySnapshot(department, value.status) : value;
}

export function asEd25519Key(key, type) {
  const parsed = key?.type === type ? key : type === 'private' ? createPrivateKey(key) : createPublicKey(key);
  if (parsed.asymmetricKeyType !== 'ed25519' || (type === 'public' && key?.type === 'private')) {
    throw invalid('Expected Ed25519 key');
  }
  return parsed;
}

const encodeB64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const decodeB64 = part => {
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw invalid();
  return JSON.parse(bytes);
};

export function signDepartmentSnapshotToken(body, { privateKey, kid, issuer, audience, tenantId, department, now = Date.now }) {
  const iat = Math.floor(now() / 1000);
  const input = encodeB64({ alg: 'EdDSA', typ: 'JWT', kid }) + '.' + encodeB64({
    iss: issuer,
    aud: audience,
    iat,
    exp: iat + 60,
    tenantId,
    permission: contractPermission,
    department,
    bodySha256: sha256Hex(body),
  });
  return input + '.' + sign(null, Buffer.from(input), asEd25519Key(privateKey, 'private')).toString('base64url');
}

export function verifyDepartmentSnapshotRequest({ authorization, body, issuer, audience, tenantId, department, keyFor, now = Date.now }) {
  try {
    if (!bounded(issuer, 200) || !bounded(audience, 200) || !bounded(tenantId, 128) ||
        typeof department !== 'string' || !departmentIdPattern.test(department) ||
        typeof authorization !== 'string' || authorization.length > 4096 ||
        !Buffer.isBuffer(body) || body.length > maxBodyBytes) throw invalid();
    const bearer = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization);
    if (!bearer) throw invalid();
    const [, header, payload, signature] = bearer;
    const metadata = decodeB64(header);
    if (!shape(metadata, ['alg', 'kid'], ['typ']) || metadata.alg !== 'EdDSA' ||
        (metadata.typ !== undefined && metadata.typ !== 'JWT') || !bounded(metadata.kid, 128)) throw invalid();
    const key = asEd25519Key(keyFor(metadata.kid), 'public');
    const sig = Buffer.from(signature, 'base64url');
    if (sig.length !== 64 || sig.toString('base64url') !== signature ||
        !verify(null, Buffer.from(header + '.' + payload), key, sig)) throw invalid();
    const claims = decodeB64(payload);
    const at = Math.floor(now() / 1000);
    if (!shape(claims, ['iss', 'aud', 'iat', 'exp', 'tenantId', 'permission', 'department', 'bodySha256']) ||
        claims.iss !== issuer || claims.aud !== audience || claims.tenantId !== tenantId ||
        claims.department !== department || claims.permission !== contractPermission ||
        !integer(claims.iat) || !integer(claims.exp) ||
        claims.iat > at || claims.exp <= at || claims.exp <= claims.iat || claims.exp - claims.iat > 60 ||
        claims.bodySha256 !== sha256Hex(body)) throw invalid();
    const query = validateSnapshotQuery(JSON.parse(body));
    if (query.tenantId !== tenantId) throw invalid();
    return { claims, query };
  } catch {
    throw Object.assign(new Error('Invalid department snapshot credentials or body'), { status: 401 });
  }
}

export function snapshotPartition(query, permissionVersion) {
  return JSON.stringify([
    query.tenantId,
    query.timezone,
    query.to,
    query.scope,
    sha256Hex(JSON.stringify([...new Set(query.personIds)].sort())),
    permissionVersion,
  ]);
}
