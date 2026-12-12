import { AsyncLocalStorage } from 'node:async_hooks';

const browserWrite = new AsyncLocalStorage();
const staff = ['knowledge:read', 'customers:read'];
const supervisor = ['chat:review', 'claims:manage', 'facts:confirm-for-owner', 'quality:review'];
const boardReaders = ['sales:board:read', 'hr:board:read', 'am:board:read', 'production:board:read', 'work-pulse:board:read'];
const botSelf = ['bot:summary:read', 'bot:reply:confirm-own'];
const botAdmin = [...botSelf, 'bot:mute:global', 'bot:mute:scoped'];

export const roleBindings = Object.freeze({
  boss: { scope: 'ALL', permissions: [...staff, ...supervisor, ...boardReaders, ...botAdmin, 'customers:write', 'boss:board', 'notifications:read', 'people:manage', 'roles:manage'] },
  platform_admin: { scope: 'SELF', permissions: ['settings:manage'] },
  hr_admin: { scope: 'ALL', permissions: ['boss:board', 'hr:board:read', 'hr:people:read', 'hr:attendance:manage'] },
  sales_manager: { scope: 'TEAM', scopes: { 'bot:reply:confirm-own': 'SELF' },
    permissions: [...staff, ...supervisor, ...botSelf, 'bot:mute:scoped', 'customers:write'] },
  sales_rep: { scope: 'SELF', permissions: [...staff, ...botSelf, 'customers:write'] },
  am_rep: { scope: 'SELF', permissions: ['am:access'] },
  production_rep: { scope: 'SELF', permissions: ['production:access'] },
});

const legacyBindings = {
  admin: { scope: 'ALL', permissions: [...staff, ...supervisor, ...botAdmin, 'customers:write', 'notifications:read', 'people:manage', 'roles:manage', 'settings:manage'] },
  owner: { scope: 'ALL', permissions: [...staff, ...supervisor, 'customers:write', 'notifications:read'] },
  manager: { scope: 'ALL', permissions: [...staff, ...supervisor, 'customers:write', 'notifications:read'] },
  sales: roleBindings.sales_rep,
};

export function actorContext(realActorId, roles, assertCurrent, { teamIds = [], teamsFor = () => [], tenantId } = {}) {
  const assigned = [...new Set(Array.isArray(roles) ? roles : [roles])];
  const bindings = assigned.map(role => Object.hasOwn(roleBindings, role) ? roleBindings[role] : legacyBindings[role]).filter(Boolean);
  const scopeOf = permission => {
    const scopes = bindings.filter(binding => binding.permissions.includes(permission)).map(binding => binding.scopes?.[permission] ?? binding.scope);
    return ['ALL', 'TEAM', 'SELF'].find(scope => scopes.includes(scope));
  };
  return Object.freeze({ realActorId, roles: Object.freeze(assigned),
    permissions: Object.freeze([...new Set(bindings.flatMap(binding => binding.permissions))]),
    dataScope: scopeOf('customers:read') || 'SELF', teamIds: Object.freeze([...new Set(teamIds)]),
    onBehalfOf: null, assertCurrent, ...(tenantId && { tenantId }),
    ...(assigned.some(role => Object.hasOwn(roleBindings, role)) && { scopeOf, teamsFor }),
  });
}

// Trusted Harness and older in-process services retain their string adapter.
export const actorId = actor => typeof actor === 'string' ? actor : actor?.realActorId;
export const hasAllScope = actor => actor === 'manager' || actor?.dataScope === 'ALL';
export const can = (actor, permission) => actor === 'manager'
  ? permission !== 'boss:board' && !permission.endsWith(':board:read')
  : actor?.permissions?.includes(permission) === true;
export function canAccessOwner(actor, ownerId, permission) {
  if (actor === 'manager') return can(actor, permission);
  if (typeof actor === 'string') return Boolean(ownerId && actor === ownerId);
  if (!can(actor, permission)) return false;
  if (permission === 'customers:write') return Boolean(ownerId && actor.realActorId === ownerId && actor.sessionKind !== 'boss_feishu');
  const scope = actor.scopeOf?.(permission) ?? actor.dataScope;
  return scope === 'ALL' || Boolean(ownerId && (actorId(actor) === ownerId ||
    (scope === 'TEAM' && actor.teamsFor?.(ownerId).some(team => actor.teamIds.includes(team)))));
}
export const canReadOwner = (actor, ownerId) => canAccessOwner(actor, ownerId, 'customers:read');
export const canWriteOwner = (actor, ownerId) => canAccessOwner(actor, ownerId, 'customers:write');
export const assertActorCurrent = actor => actor?.assertCurrent?.();
export const withBrowserWrite = (actor, operation) => browserWrite.run(actor, operation);
export const assertBrowserWrite = () => assertActorCurrent(browserWrite.getStore());
