import { attendanceStates, snapshotPartition, snapshotStaleMs } from './contract.mjs';

export const presetDepartments = Object.freeze([
  { id: 'sales', label: '销售', order: 10, permission: 'sales:board:read', description: '线索、上传情况、转化漏斗、S/A 重点客与团队日报' },
  { id: 'hr', label: '人事', order: 20, permission: 'hr:board:read', description: '出勤分布、在职规模、迟到请假与招聘进度' },
  { id: 'am', label: '客户经理', order: 30, permission: 'am:board:read', description: '续费率、客情交付与客户流失预警' },
  { id: 'production', label: '拍剪', order: 40, permission: 'production:board:read', description: '排期进度、成片产出与准时交付率' },
]);

const presetMap = new Map(presetDepartments.map(item => [item.id, item]));

export function canActor(actor, permission) {
  if (actor === 'manager') return true;
  if (!actor || typeof actor !== 'object') return false;
  if (actor.permissions?.includes(permission)) return true;
  // Backward compatibility: legacy boss/admin/owner/manager with boss:board can read sales board.
  if (permission === 'sales:board:read' && !actor.scopeOf && actor.permissions?.includes('boss:board') &&
      actor.roles?.some(role => ['boss', 'admin', 'owner', 'manager'].includes(role))) {
    return true;
  }
  return false;
}

export function canAccessOwner(actor, ownerId, permission) {
  if (actor === 'manager') return true;
  if (!canActor(actor, permission)) return false;
  const scope = actor.scopeOf?.(permission) ?? actor.dataScope;
  if (scope === 'ALL') return true;
  if (!ownerId) return false;
  return actor.realActorId === ownerId ||
    (scope === 'TEAM' && Boolean(actor.teamsFor?.(ownerId)?.some(team => actor.teamIds?.includes(team))));
}

export function createBossBoardRegistry({ providers = [], now = Date.now } = {}) {
  const byId = new Map();
  const pulseProviders = new Map();
  const effective = id => byId.get(id) || pulseProviders.get(id);
  const localCache = new Map();
  const localHealth = new Map();

  function register(provider) {
    if (!provider?.id) throw new Error('Boss Board provider requires id');
    if (provider.id === 'hr') localCache.clear();
    const pulse = provider.source === 'work-pulse' || provider.id === 'work-pulse';
    if (pulse && !['work-pulse', 'am', 'production'].includes(provider.id)) throw new Error('Invalid Work Pulse department');
    const providers = pulse ? pulseProviders : byId;
    providers.set(provider.id, provider);
    localHealth.delete(provider.id);
    return () => {
      if (providers.get(provider.id) !== provider) return;
      providers.delete(provider.id);
      localHealth.delete(provider.id);
      if (provider.id === 'hr') localCache.clear();
    };
  }

  for (const provider of providers) register(provider);

  function departmentMeta(id) {
    const preset = presetMap.get(id);
    const provider = effective(id);
    return {
      id,
      label: provider?.name || preset?.label || id,
      order: provider?.order ?? preset?.order ?? 100,
      permission: id === 'work-pulse' || provider?.source === 'work-pulse' ? 'work-pulse:board:read'
        : id === 'sales' ? preset.permission : provider?.permission || preset?.permission || (id + ':board:read'),
      description: preset?.description || '',
      configured: Boolean(provider && provider.enabled !== false),
      disabled: Boolean(provider && provider.enabled === false),
    };
  }

  function listDepartmentIds() {
    const ids = new Set([...presetDepartments.map(item => item.id), ...byId.keys(), ...pulseProviders.keys()]);
    return [...ids].sort((a, b) => departmentMeta(a).order - departmentMeta(b).order);
  }

  function accessFor(id, query, actor) {
    actor?.assertCurrent?.();
    const meta = departmentMeta(id);
    if (!canActor(actor, 'boss:board') || !canActor(actor, meta.permission)) return null;
    const provider = effective(id);
    if (!provider) return { meta, provider: null };
    if (provider.enabled === false) return { meta, provider, disabled: true };
    const deptScope = actor === 'manager' ? 'ALL' : actor.scopeOf?.(meta.permission) ?? actor.dataScope;
    const personIds = Object.freeze((query.personIds || []).filter(personId =>
      canAccessOwner(actor, personId, 'boss:board') &&
      canAccessOwner(actor, personId, meta.permission)));
    const scope = query.scope === 'SELF' || deptScope === 'SELF' ? 'SELF'
      : query.scope === 'TEAM' || deptScope === 'TEAM' ? 'TEAM' : query.scope;
    const scopedQuery = Object.freeze({
      ...query,
      tenantId: actor === 'manager' ? (query.tenantId || 'local') : actor?.tenantId,
      scope,
      personIds,
    });
    const permissionVersion = JSON.stringify([
      provider.revision || '1.0',
      meta.permission,
      query.scope,
      deptScope || 'ALL',
      actor === 'manager' ? ['manager'] : [...(actor?.roles || [])].sort(),
      actor === 'manager' ? ['*'] : [...(actor?.permissions || [])].sort(),
      actor === 'manager' ? [] : [...(actor?.teamIds || [])].sort(),
    ]);
    return { meta, provider, scopedQuery, access: { permissionVersion } };
  }

  function rememberLocalAttendance(query, { permissionVersion }, value) {
    const partition = snapshotPartition(query, permissionVersion);
    if (value?.status === 'forbidden' || value?.status === 'unconfigured') {
      localCache.delete(partition);
      return;
    }
    const asOf = Date.parse(query.asOf);
    const watermark = value?.watermark == null ? null : Date.parse(value.watermark);
    if (!['ok', 'delayed'].includes(value?.status) || !Number.isFinite(asOf) ||
        (watermark !== null && !(watermark <= asOf)) || localCache.get(partition)?.asOf > asOf) return;
    const ids = new Set(query.personIds);
    const members = (Array.isArray(value.members) ? value.members : [])
      .filter(row => ids.delete(row?.personId) && attendanceStates.includes(row.attendance))
      .map(({ personId, attendance, attributes }) => ({ personId, attendance, ...(attributes && { attributes }) }));
    localCache.delete(partition);
    localCache.set(partition, { asOf, watermark, at: now(), value: { status: value.status, members } });
    if (localCache.size > 128) localCache.delete(localCache.keys().next().value);
  }

  function cachedAttendance(query, actor) {
    const auth = accessFor('hr', query, actor);
    if (!auth?.provider || auth.disabled) return null;
    const { provider, scopedQuery, access } = auth;
    if (provider.transport === 'http') return provider.peek(scopedQuery, access);
    const entry = localCache.get(snapshotPartition(scopedQuery, access.permissionVersion));
    const asOf = Date.parse(scopedQuery.asOf);
    return entry && now() - entry.at <= snapshotStaleMs && entry.asOf <= asOf &&
      (entry.watermark === null || entry.watermark <= asOf) ? entry.value : null;
  }

  async function readDepartment(id, query, actor) {
    const auth = accessFor(id, query, actor);
    if (!auth) return { status: 'forbidden' };
    if (!auth.provider || auth.disabled) return { status: 'unconfigured' };
    const { provider, scopedQuery, access } = auth;
    const started = now();
    const signal = AbortSignal.timeout(1500);
    return new Promise((resolve, reject) => {
      const timedOut = () => {
        localHealth.set(id, { status: 'delayed', latencyMs: Math.round(now() - started), watermark: localHealth.get(id)?.watermark ?? null, savedAt: now() });
        resolve({ status: 'delayed' });
      };
      signal.addEventListener('abort', timedOut, { once: true });
      Promise.resolve().then(() => provider.transport === 'http'
        ? (scopedQuery.tenantId ? provider.read(scopedQuery, signal, access) : { status: 'unconfigured' })
        : provider.read(scopedQuery, signal, actor))
        .then(value => {
          const latencyMs = Math.max(0, Math.round(now() - started));
          if (provider.transport !== 'http') {
            localHealth.set(id, { status: value?.status || 'ok', latencyMs, watermark: value?.watermark ?? null, savedAt: now() });
            if (id === 'hr' && !signal.aborted) rememberLocalAttendance(scopedQuery, access, value);
          }
          resolve(value || { status: 'delayed' });
        })
        .catch(error => {
          if (error?.status === 401 || error?.status === 403) return reject(error);
          localHealth.set(id, { status: 'delayed', latencyMs: Math.max(0, Math.round(now() - started)), watermark: localHealth.get(id)?.watermark ?? null, savedAt: now() });
          resolve({ status: 'delayed' });
        })
        .finally(() => signal.removeEventListener('abort', timedOut));
    });
  }

  function departmentsStatus(actor) {
    return listDepartmentIds().map(id => {
      const meta = departmentMeta(id);
      const allowed = canActor(actor, 'boss:board') && canActor(actor, meta.permission);
      if (!allowed) {
        return { id, label: meta.label, order: meta.order, status: 'forbidden', latencyMs: null, watermark: null, cacheAgeMs: null };
      }
      const provider = effective(id);
      if (!provider) {
        return { id, label: meta.label, order: meta.order, description: meta.description, status: 'unconfigured', latencyMs: null, watermark: null, cacheAgeMs: null };
      }
      if (provider.enabled === false) {
        return { id, label: meta.label, order: meta.order, description: meta.description, status: 'disabled', latencyMs: null, watermark: null, cacheAgeMs: null };
      }
      if (provider.transport === 'http' && typeof provider.health === 'function') {
        return { id, label: meta.label, order: meta.order, description: meta.description, transport: 'http', ...provider.health() };
      }
      const h = localHealth.get(id);
      return {
        id,
        label: meta.label,
        order: meta.order,
        description: meta.description,
        transport: provider.transport || 'local',
        status: h?.status || 'ok',
        latencyMs: h?.latencyMs ?? null,
        watermark: h?.watermark ?? null,
        cacheAgeMs: h?.savedAt == null ? null : Math.max(0, Math.round(now() - h.savedAt)),
      };
    });
  }

  return {
    register,
    departmentMeta,
    listDepartmentIds,
    readDepartment,
    cachedAttendance,
    departmentsStatus,
  };
}
