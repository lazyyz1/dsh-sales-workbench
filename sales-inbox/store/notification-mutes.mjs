export const muteScopes = ['global', 'owner', 'customer'];
export const muteLayers = ['tenant', 'team'];
export const TIMEOUT_MUTED = 'TIMEOUT_MUTED';
export const TIMEOUT_PRE_RESUME = 'TIMEOUT_PRE_RESUME';
const keyWhere = 'tenant_key = ? AND layer = ? AND scope = ? AND target_key = ?';

export function ensureNotificationMutes(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notification_mutes (
    tenant_key TEXT NOT NULL, layer TEXT NOT NULL CHECK (layer IN ('tenant','team')),
    scope TEXT NOT NULL CHECK (scope IN ('global','owner','customer')), target_key TEXT NOT NULL,
    owner_fence TEXT NOT NULL DEFAULT '', muted_at INTEGER NOT NULL, muted_until INTEGER NOT NULL,
    muted_by TEXT NOT NULL, muted_reason TEXT NOT NULL, ended_at INTEGER, end_kind TEXT,
    resume_floor_at INTEGER, revision INTEGER NOT NULL, source_event_id TEXT, last_command_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, layer, scope, target_key)
  );
  CREATE TABLE IF NOT EXISTS notification_mute_floors (
    tenant_key TEXT NOT NULL, layer TEXT NOT NULL, scope TEXT NOT NULL, target_key TEXT NOT NULL,
    owner_fence TEXT NOT NULL, resume_floor_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, layer, scope, target_key, owner_fence)
  );`);
}

function actual(row, at) {
  return row && (row.ended_at !== null || row.muted_until > at ? row :
    { ...row, ended_at: row.muted_until, end_kind: 'expired', resume_floor_at: row.muted_until });
}

function identity({ tenant, layer, scope, targetKey }) {
  if (typeof tenant !== 'string' || !tenant || !muteLayers.includes(layer) || !muteScopes.includes(scope) ||
      typeof targetKey !== 'string' || !targetKey || targetKey.length > 128 ||
      (scope === 'global' && layer === 'tenant' && targetKey !== '*')) throw new TypeError('Invalid notification mute target');
  return [tenant, layer, scope, targetKey];
}

export function createNotificationMutes(storage, { now = Date.now } = {}) {
  function expire(tenant, at = now()) {
    const due = 'tenant_key = ? AND ended_at IS NULL AND muted_until <= ?';
    if (storage.read(db => db.prepare('SELECT 1 FROM notification_mutes WHERE ' + due + ' LIMIT 1').get(tenant, at))) {
      storage.transaction(() => storage.read(db => db.prepare(`
        UPDATE notification_mutes SET ended_at = muted_until, end_kind = 'expired', resume_floor_at = muted_until
        WHERE ${due}`).run(tenant, at)));
    }
  }
  const get = (target, at = now()) => storage.read(db => actual(db.prepare(
    'SELECT * FROM notification_mutes WHERE ' + keyWhere).get(...identity(target)), at));
  function list(tenant, at = now()) {
    if (!tenant || storage.readOnly) return [];
    return storage.read(db => db.prepare('SELECT * FROM notification_mutes WHERE tenant_key = ? AND ended_at IS NULL AND muted_until > ? ORDER BY layer, scope, target_key')
      .all(tenant, at));
  }
  function mute(target, { until, actorId, sourceEventId = null, expectedRevision, commandAt = now(), at = now() }) {
    const keys = identity(target);
    const fence = target.layer === 'team' && target.scope === 'customer' ? target.ownerFence : '';
    if (typeof fence !== 'string' || (!fence && target.layer === 'team' && target.scope === 'customer') ||
        !Number.isSafeInteger(until) || until <= at || until > at + 86400000) throw new TypeError('Invalid notification mute duration or fence');
    return storage.transaction(() => storage.read(db => {
      const previous = actual(db.prepare('SELECT * FROM notification_mutes WHERE ' + keyWhere).get(...keys), at);
      const revision = previous?.revision ?? 0;
      if ((expectedRevision !== undefined && expectedRevision !== revision) || (previous && commandAt <= previous.last_command_at)) return null;
      if (previous) {
        const floor = previous.resume_floor_at ?? (previous.owner_fence !== fence ? at : null);
        if (floor !== null) db.prepare(`INSERT INTO notification_mute_floors VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET resume_floor_at = max(resume_floor_at, excluded.resume_floor_at)`).run(...keys, previous.owner_fence, floor);
      }
      db.prepare(`INSERT INTO notification_mutes VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'timeout', NULL, NULL, NULL, ?, ?, ?)
        ON CONFLICT DO UPDATE SET owner_fence = excluded.owner_fence, muted_at = excluded.muted_at,
        muted_until = excluded.muted_until, muted_by = excluded.muted_by, ended_at = NULL, end_kind = NULL,
        resume_floor_at = NULL, revision = excluded.revision, source_event_id = excluded.source_event_id,
        last_command_at = excluded.last_command_at`).run(...keys, fence, at, until, actorId, revision + 1, sourceEventId, commandAt);
      return get(target, at);
    }));
  }
  function resume(target, { expectedRevision, commandAt = now(), at = now(), sourceEventId = null }) {
    const keys = identity(target);
    return storage.transaction(() => storage.read(db => {
      const changed = db.prepare(`UPDATE notification_mutes SET ended_at = ?, end_kind = 'manual', resume_floor_at = ?,
        revision = revision + 1, source_event_id = ?, last_command_at = ?
        WHERE ${keyWhere} AND revision = ? AND last_command_at <= ? AND ended_at IS NULL AND muted_until > ?
        AND (scope <> 'customer' OR layer <> 'team' OR owner_fence = ?)`)
        .run(at, at, sourceEventId, commandAt, ...keys, expectedRevision, commandAt, at, target.ownerFence ?? '');
      return changed.changes ? get(target, at) : null;
    }));
  }
  function effective({ tenant, ownerId = '', customerId = '', teamIds = [] }, at = now()) {
    if (!tenant) return { muted: false, resumeFloorAt: null };
    const targets = [['tenant', 'global', '*'], ...teamIds.map(team => ['team', 'global', team])];
    if (ownerId) targets.push(['tenant', 'owner', ownerId], ['team', 'owner', ownerId]);
    if (customerId) targets.push(['tenant', 'customer', customerId], ['team', 'customer', customerId]);
    return storage.read(db => {
      const current = db.prepare('SELECT muted_until, ended_at, resume_floor_at FROM notification_mutes WHERE ' + keyWhere + ' AND owner_fence = ?');
      const history = db.prepare('SELECT resume_floor_at FROM notification_mute_floors WHERE ' + keyWhere + ' AND owner_fence = ?');
      let muted = false;
      let resumeFloorAt = null;
      for (const target of targets) {
        const args = [tenant, ...target, target[0] === 'team' && target[1] === 'customer' ? ownerId : ''];
        const row = current.get(...args);
        if (row?.ended_at === null && row.muted_until > at) muted = true;
        const floor = Math.max(history.get(...args)?.resume_floor_at ?? -Infinity,
          row?.resume_floor_at ?? (row?.muted_until <= at ? row.muted_until : -Infinity));
        if (Number.isFinite(floor)) resumeFloorAt = Math.max(resumeFloorAt ?? -Infinity, floor);
      }
      return { muted, resumeFloorAt };
    });
  }
  function issue(target, roundStart, at = now()) {
    const { muted, resumeFloorAt } = effective(target, at);
    return muted ? TIMEOUT_MUTED : resumeFloorAt !== null && roundStart < resumeFloorAt ? TIMEOUT_PRE_RESUME : '';
  }
  return { expire, get, list, mute, resume, effective, issue };
}
