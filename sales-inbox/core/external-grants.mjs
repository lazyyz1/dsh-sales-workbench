import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from './request-error.mjs';
import { mediaRoles } from '../plugins-registry.mjs';

const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const DEFAULT_DEPT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// Role changes append a new version. The current term is defined by the company
// lifecycle, including epoch zero for the original hire.
export function ensureExternalSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS office_external_grants (
    tenant TEXT NOT NULL, person TEXT NOT NULL, plugin TEXT NOT NULL, epoch INTEGER NOT NULL,
    version INTEGER NOT NULL, roles TEXT NOT NULL CHECK(json_valid(roles)),
    actor TEXT NOT NULL, changed_at TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE,
    session_version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(tenant,person,plugin,version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS office_external_outbox (
    event_id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
    attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, receipt TEXT, delivered_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS office_external_pending ON office_external_outbox(retry_at) WHERE receipt IS NULL; `);
}

function access(db, person) {
  const employmentEpoch = db.prepare("SELECT coalesce(max(id),0) epoch FROM people_events WHERE person_id=? AND type='enable'")
    .get(person.id).epoch;
  const row = db.prepare(`SELECT epoch,version,roles,session_version FROM office_external_grants
    WHERE tenant=? AND person=? AND plugin='media' ORDER BY version DESC LIMIT 1`).get(person.feishu_tenant, person.id);
  const roles = row?.epoch === employmentEpoch && person.status === 'active' && !person.placeholder && !person.roster_dismissed
    ? JSON.parse(row.roles) : [];
  return { employmentEpoch, grantVersion: row?.version ?? 0, sessionVersion: row?.session_version ?? 1, roles };
}

function enqueue(db, person, epoch, at, fields) {
  const event = { schemaVersion: 1, eventId: randomUUID(), tenantId: person.feishu_tenant,
    personId: person.id, employmentEpoch: epoch, occurredAt: at, ...fields };
  db.prepare('INSERT INTO office_external_outbox(event_id,payload) VALUES(?,?)').run(event.eventId, JSON.stringify(event));
  return event.eventId;
}

// Called inside directory.offboard, including when a previously enabled
// installation has since disabled routing. Never perform I/O to a remote here.
// Always record departure revocations even during Tier-1 cutoff so recovery never resurrects a departed user.
export function enqueueDeparture(db, person, at) {
  if (!person.feishu_tenant || person.status !== 'active' ||
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='office_external_grants'").get()) return;
  const { employmentEpoch } = access(db, person);
  enqueue(db, person, employmentEpoch, at, { eventType: 'office.employment-revoked', detectedAt: at, reason: 'employment_ended' });
}

export function externalGrants(storage, now, options = {}) {
  storage.transaction(() => storage.read(ensureExternalSchema));
  const allowedDepts = new Set(
    (Array.isArray(options.allowedDepartmentIds) ? options.allowedDepartmentIds : [])
      .map(id => String(id || '').trim()).filter(Boolean),
  );
  const superAdminUnrestricted = options.superAdminUnrestricted === true;
  const rawTtl = Number(options.departmentCacheTtlMs);
  const deptCacheTtlMs = Number.isSafeInteger(rawTtl) && rawTtl >= 60_000 && rawTtl <= 7 * 86400_000
    ? rawTtl : DEFAULT_DEPT_CACHE_TTL_MS;

  // Strict Feishu primary department check:
  // 1) ONLY primaryDepartmentId (never secondary/part-time departmentIds)
  // 2) MUST match current employmentEpoch (prevents rehired/stale-epoch leak)
  // 3) MUST have a valid non-expired checkedAt within deptCacheTtlMs
  function inAllowedDepartment(person, employmentEpoch) {
    if (!allowedDepts.size || !person?.id) return false;
    const cached = storage.doc('office-directory-state').get('profile:' + person.id);
    if (!cached || typeof cached !== 'object') return false;
    if (!Number.isSafeInteger(cached.epoch) || cached.epoch !== employmentEpoch) return false;
    const checkedMs = typeof cached.checkedAt === 'string' ? Date.parse(cached.checkedAt) : NaN;
    const currentMs = now();
    if (!Number.isFinite(checkedMs) || checkedMs > currentMs + 60_000 || currentMs - checkedMs > deptCacheTtlMs) {
      return false;
    }
    return Boolean(cached.primaryDepartmentId && allowedDepts.has(String(cached.primaryDepartmentId)));
  }

  function resolveEffective(db, person, baseRoles = {}) {
    const raw = access(db, person);
    const active = person.status === 'active' && !person.placeholder && !person.roster_dismissed;
    if (!active) return { ...raw, roles: [] };
    const hasCurrentGrant = db.prepare(`SELECT 1 FROM office_external_grants
      WHERE tenant=? AND person=? AND plugin='media' AND epoch=? ORDER BY version DESC LIMIT 1`)
      .get(person.feishu_tenant, person.id, raw.employmentEpoch);
    if (hasCurrentGrant) return raw;
    // Boss rule: ONLY Sales Super Admin (roles.sales === 'admin') is unrestricted Super Admin.
    // Independent company admins (roles.company === 'admin' without sales === 'admin') and
    // delegated sales managers (roles.sales === 'manager') are NEVER auto-granted.
    if (superAdminUnrestricted && baseRoles?.sales === 'admin') {
      return {
        ...raw,
        grantVersion: Math.max(raw.grantVersion, 1),
        roles: ['member', 'access_admin'],
      };
    }
    if (inAllowedDepartment(person, raw.employmentEpoch)) {
      return {
        ...raw,
        grantVersion: Math.max(raw.grantVersion, 1),
        roles: ['member'],
      };
    }
    return raw;
  }

  const read = (person, baseRoles = {}) => {
    const { employmentEpoch, grantVersion, roles } = storage.read(db => resolveEffective(db, person, baseRoles));
    return { employmentEpoch, grantVersion, roles };
  };
  // The v1 projection uses one version floor per employee. Other live office
  // sessions transparently exchange again after a logout.
  // Unified logout also enqueues office.session-revoked so independent subdomain
  // media sessions are immediately revoked (even for auto-granted department/super-admin users).
  const sessionFloorDoc = () => storage.doc('office-external-session-floor');
  function sessionVersionOf(db, person) {
    const raw = access(db, person);
    const floor = sessionFloorDoc().get(person.feishu_tenant + ':' + person.id);
    const floorVal = floor && floor.epoch === raw.employmentEpoch && Number.isSafeInteger(floor.version) ? floor.version : 1;
    return Math.max(raw.sessionVersion, floorVal);
  }
  function logout(person, revoke, baseRoles = {}) {
    return storage.transaction(() => {
      if (person && person.feishu_tenant) {
        storage.read(db => {
          const raw = access(db, person);
          const effective = resolveEffective(db, person, baseRoles);
          const nextVer = sessionVersionOf(db, person) + 1;
          if (raw.grantVersion) {
            db.prepare(`UPDATE office_external_grants SET session_version=?
              WHERE tenant=? AND person=? AND plugin='media' AND version=?`)
              .run(nextVer, person.feishu_tenant, person.id, raw.grantVersion);
          }
          if (raw.grantVersion || effective.roles.includes('member')) {
            sessionFloorDoc().set(person.feishu_tenant + ':' + person.id, { epoch: raw.employmentEpoch, version: nextVer });
            enqueue(db, person, raw.employmentEpoch, new Date(now()).toISOString(), {
              eventType: 'office.session-revoked',
              sessionVersion: nextVer,
              reason: 'office_logout',
            });
          }
        });
      }
      return revoke();
    });
  }
  function assign(person, actor, input, baseRoles = {}) {
    if (!Array.isArray(input.roles) || input.roles.some(role => !mediaRoles.includes(role)) ||
        !natural(input.grantVersion) || !natural(input.employmentEpoch))
      throw new RequestError(400, '请选择有效的新媒体岗位并核对版本');
    return storage.transaction(() => storage.read(db => {
      const stored = access(db, person);
      const effective = resolveEffective(db, person, baseRoles);
      if (person.status !== 'active' || person.placeholder || person.roster_dismissed ||
          stored.employmentEpoch !== input.employmentEpoch ||
          (stored.grantVersion !== input.grantVersion && effective.grantVersion !== input.grantVersion))
        throw new RequestError(409, '员工任期或新媒体权限已变化，请刷新');
      const roles = mediaRoles.filter(role => input.roles.includes(role));
      const grantVersion = Math.max(stored.grantVersion, effective.grantVersion) + 1;
      const at = new Date(now()).toISOString();
      const eventId = enqueue(db, person, stored.employmentEpoch, at, {
        eventType: !roles.length || effective.roles.includes('member') && !roles.includes('member')
          ? 'office.plugin-grant-revoked' : 'office.plugin-grant-changed',
        pluginId: 'media', grantVersion, roles,
      });
      db.prepare(`INSERT INTO office_external_grants(tenant,person,plugin,epoch,version,roles,actor,changed_at,event_id,session_version)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(person.feishu_tenant, person.id, 'media', stored.employmentEpoch, grantVersion,
        JSON.stringify(roles), actor, at, eventId, stored.sessionVersion);
      return { employeeId: person.id, employmentEpoch: stored.employmentEpoch, grantVersion, roles };
    }));
  }
  function principal(person, session, baseRoles = {}) {
    const { employmentEpoch, grantVersion, roles, sessionVersion } = storage.read(db => {
      const eff = resolveEffective(db, person, baseRoles);
      return { ...eff, sessionVersion: sessionVersionOf(db, person) };
    });
    if (!roles.includes('member')) return null;
    const issuedAt = Math.floor(now() / 1000);
    // Each live office login has a unique, non-reusable key. Logout, expiry
    // and eviction revoke this session ID via activeTeamLogin/currentSession.
    const sessionId = createHash('sha256').update('external:media:' + session.key).digest('hex');
    const officeNav = { sales: Boolean(baseRoles?.sales), bossBoard: Boolean(baseRoles?.boss) };
    return { schemaVersion: 1, tenantId: person.feishu_tenant, personId: person.id, employmentEpoch,
      employmentStatus: 'active', pluginId: 'media', grantVersion, pluginRoles: roles, sessionId, sessionVersion,
      issuedAt, expiresAt: issuedAt + 60, requestId: randomUUID(), officeNav };
  }
  function check(input, person, baseRoles = {}) {
    if (!input || typeof input !== 'object' || Object.keys(input).length !== 6 ||
        input.pluginId !== 'media' || !identifier(input.action) || !identifier(input.tenantId) ||
        !identifier(input.personId) || !natural(input.employmentEpoch) || !natural(input.grantVersion))
      throw new RequestError(400, '请求格式无效');
    if (!person || input.tenantId !== person.feishu_tenant || person.status !== 'active') return false;
    const current = read(person, baseRoles);
    return input.employmentEpoch === current.employmentEpoch && input.grantVersion === current.grantVersion &&
      current.roles.includes('member');
  }
  return { read, assign, principal, check, logout, superAdminUnrestricted, hasDepartmentPolicy: allowedDepts.size > 0 };
}
