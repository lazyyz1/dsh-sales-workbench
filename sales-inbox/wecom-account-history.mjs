// Names are presentation data. Only the tenant, corporation and member IDs identify an account.
const keyFor = (tenant, corp, user) => JSON.stringify([tenant, corp, user]);
export function accountHistory(storage, tenant, corp, user) {
  return tenant && storage.doc('wecom-name-history').get(keyFor(tenant,corp,user)) || {};
}

export function syncAccountName(storage, tenant, corp, user, before, name, at) {
  if (!tenant || !name || name === user) return;
  const last = accountHistory(storage,tenant,corp,user);
  const previousNames = [...new Set([before, ...(last.previousNames || [])])]
    .filter(n => n && n !== user && n !== name);
  storage.doc('wecom-name-history').set(keyFor(tenant,corp,user),{ previousNames, lastSyncedAt:at,
    ...(before && before !== user && before !== name ? { lastNameChangedAt:at } :
      last.lastNameChangedAt ? { lastNameChangedAt:last.lastNameChangedAt } : {}) });
}
