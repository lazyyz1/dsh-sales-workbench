import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from './request-error.mjs';
import { mediaRoles } from '../plugins-registry.mjs';
import { mediaGeneration } from './external-proof.mjs';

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
  CREATE TABLE IF NOT EXISTS office_media_sessions (
    sid TEXT PRIMARY KEY, tenant TEXT NOT NULL, person TEXT NOT NULL, epoch INTEGER NOT NULL,
    grant_version INTEGER NOT NULL, session_version INTEGER NOT NULL, roles TEXT NOT NULL,
    generation TEXT NOT NULL, checked INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS media_check_due ON office_media_sessions(checked);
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
// The switch pauses delivery only. Losing a departure here would resurrect old access.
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
  const env = options.env ?? {};
  const sessionIdFor = (key, generation) => createHash('sha256').update('external:media:' + generation + ':' + key).digest('hex');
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
    const profile = storage.doc('office-directory-state').get('profile:' + person.id);
    if (profile?.epoch === raw.employmentEpoch && profile.inactive === true) return { ...raw, roles: [] };
    const active = person.status === 'active' && !person.placeholder && !person.roster_dismissed;
    if (!active) return { ...raw, roles: [] };
    const hasCurrentGrant = db.prepare(`SELECT 1 FROM office_external_grants
      WHERE tenant=? AND person=? AND plugin='media' AND epoch=? ORDER BY version DESC LIMIT 1`)
      .get(person.feishu_tenant, person.id, raw.employmentEpoch);
    if (hasCurrentGrant) return raw;
    // Boss rule: ONLY Sales Super Admin (roles.sales === 'admin') is unrestricted Super Admin.
    // Independent company admins (roles.company === 'admin' without sales === 'admin') and
    // delegated sales managers (roles.sales === 'manager') are NEVER auto-granted.
    if ((superAdminUnrestricted || options.adminEntry) && baseRoles?.sales === 'admin') {
      return {
        ...raw,
        grantVersion: Math.max(raw.grantVersion, 1),
        roles: superAdminUnrestricted ? ['member', 'access_admin'] : ['member'],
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
  function invalidate(db, row) {
    if (!row || !db.prepare('DELETE FROM office_media_sessions WHERE sid=?').run(row.sid).changes) return;
    if (env.OFFICE_MEDIA_SESSION_EVENTS === 'true') {
      enqueue(db, { id:row.person, feishu_tenant:row.tenant }, row.epoch, new Date(now()).toISOString(), {
        eventType:'office.session-revoked', pluginId:'media', sessionId:row.sid, sessionVersion:row.session_version
      });
    }
  }
  function logout(person, revoke, session) {
    return storage.transaction(() => {
      if (session) storage.read(db => {
        for (const row of db.prepare('SELECT * FROM office_media_sessions WHERE tenant=? AND person=?')
          .all(person.feishu_tenant,person.id)) {
          if (row.sid === sessionIdFor(session.key,row.generation)) invalidate(db,row);
        }
      });
      const version = storage.read(db => access(db, person).grantVersion);
      if (version && !env.OFFICE_MEDIA_STATE_FILE) storage.read(db => db.prepare(`UPDATE office_external_grants SET session_version=session_version+1
        WHERE tenant=? AND person=? AND plugin='media' AND version=?`).run(person.feishu_tenant, person.id, version));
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
    const { employmentEpoch, grantVersion, roles, sessionVersion } = storage.read(db => resolveEffective(db, person, baseRoles));
    if (!roles.includes('member')) return null;
    const issuedAt = Math.floor(now() / 1000);
    // Each live office login has a unique, non-reusable key. Logout, expiry
    // and eviction revoke this session ID via activeTeamLogin/currentSession.
    const generation = mediaGeneration(env);
    const sessionId = sessionIdFor(session.key, generation);
    if (!generation) return null;
    if (options.trackSessions) storage.transaction(() => storage.read(db => {
      db.prepare('INSERT OR REPLACE INTO office_media_sessions VALUES (?,?,?,?,?,?,?,?,?)')
        .run(sessionId, person.feishu_tenant, person.id, employmentEpoch, grantVersion, sessionVersion,
          JSON.stringify(roles), generation, now());
    }));
    return { schemaVersion: 1, tenantId: person.feishu_tenant, personId: person.id, employmentEpoch,
      employmentStatus: 'active', pluginId: 'media', grantVersion, pluginRoles: roles, sessionId, sessionVersion,
      issuedAt, expiresAt: issuedAt + 60, requestId: randomUUID() };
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
  // Never store a browser cookie or reusable office credential in the media projection.
  function validate(row, accounts, rolesFor, tenant) {
    if (!row || row.tenant !== tenant || row.generation !== mediaGeneration(env)) return null;
    const saved = storage.doc('sales-accounts').get(row.person)?.sessions
      ?.find(item => item.key && sessionIdFor(item.key, row.generation) === row.sid);
    const login = saved && accounts.activeTeamLogin(row.person, saved.key);
    if (!login || login.person.feishu_tenant !== row.tenant) return null;
    const p = login.person;
    const salesExpired = p.sales_removed || (saved.salesEpoch ?? 0) !== p.sales_epoch;
    const roles = rolesFor(salesExpired ? { ...p, sales_removed:1 } : p);
    const current = storage.read(db => resolveEffective(db, p, roles));
    if (!current.roles.includes('member') || row.epoch !== current.employmentEpoch ||
        row.grant_version !== current.grantVersion || row.session_version !== current.sessionVersion ||
        row.roles !== JSON.stringify(current.roles)) return null;
    return { status:'VALID', navigation: {
      sales: Boolean(roles.sales) && !salesExpired,
      boss: !saved.salesView && (saved.salesEpoch ?? 0) === p.sales_epoch &&
        options.explicitBoss?.(p) === true && roles.boss === 'boss'
    } };
  }
  function sessionCheck(input, ...context) {
    if (!input || Object.keys(input).length !== 6 || !/^[0-9a-f]{64}$/.test(input.sessionId)) return null;
    const row = storage.read(db => db.prepare('SELECT * FROM office_media_sessions WHERE sid=?').get(input.sessionId));
    if (!row || input.personId !== row.person || input.tenantId !== row.tenant ||
        input.employmentEpoch !== row.epoch || input.grantVersion !== row.grant_version ||
        input.sessionVersion !== row.session_version) return null;
    return validate(row, ...context);
  }
  function reconcile(...context) {
    const due = storage.read(db => db.prepare('SELECT * FROM office_media_sessions WHERE checked<=? ORDER BY checked LIMIT 32').all(now()-30_000));
    if (!due.length) return;
    storage.transaction(() => storage.read(db => {
      for (const row of due) {
        if (!validate(row, ...context)) invalidate(db,row);
        else db.prepare('UPDATE office_media_sessions SET checked=? WHERE sid=?').run(now(),row.sid);
      }
    }));
  }
  return { sessionCheck, reconcile, read, assign, principal, check, logout, superAdminUnrestricted, hasDepartmentPolicy: allowedDepts.size > 0 };
}
