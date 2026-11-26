import { AsyncLocalStorage } from 'node:async_hooks';

const browserWrite = new AsyncLocalStorage();
const staffPermissions = ['knowledge:read', 'customers:read'];
const supervisorPermissions = ['chat:review', 'claims:manage', 'notifications:read', 'facts:confirm-for-owner'];

export function actorContext(realActorId, role, assertCurrent) {
  const all = ['admin', 'manager', 'owner'].includes(role);
  return Object.freeze({
    realActorId, roles: Object.freeze([role]),
    permissions: Object.freeze([...staffPermissions, ...(all ? supervisorPermissions : ['customers:write']),
      ...(['admin', 'owner'].includes(role) ? ['followup:organize-for-owner'] : []),
      ...(role === 'admin' ? ['people:manage', 'settings:manage'] : [])]),
    dataScope: all ? 'ALL' : 'SELF', teamIds: Object.freeze([]), onBehalfOf: null, assertCurrent,
  });
}

// Older in-process callers and the Harness adapter still supply an actor string.
export const actorId = actor => typeof actor === 'string' ? actor : actor?.realActorId;
export const hasAllScope = actor => actor === 'manager' || actor?.dataScope === 'ALL';
export const can = (actor, permission) => actor === 'manager' || actor?.permissions?.includes(permission) === true;
export const canReadOwner = (actor, ownerId) => hasAllScope(actor) || Boolean(ownerId && actorId(actor) === ownerId);
export const assertActorCurrent = actor => actor?.assertCurrent?.();
export const withBrowserWrite = (actor, operation) => browserWrite.run(actor, operation);
export const assertBrowserWrite = () => assertActorCurrent(browserWrite.getStore());
