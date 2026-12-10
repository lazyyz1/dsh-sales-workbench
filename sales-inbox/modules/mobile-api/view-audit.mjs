import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { can } from '../../platform/authorization.mjs';
import { invalid, mobileTenantRoute, parameters, readSnapshot, wrongMethod } from './shared.mjs';

export const viewAuditRouteSpec = { path: '/sales/m-api/view-audit', kind: 'exact', transport: 'web', access: 'team' };

// For viewers who may need an audit row, reserve the writer before reading the customer.
export function viewSnapshot(storage, identity, read) {
  return identity.customerAccess.enabled(identity) ? storage.transaction(read) : readSnapshot(storage, read);
}

export function recordView(storage, identity, customerId, access, type, resourceId, now) {
  if (!access.audited) return;
  const values = { tenant: identity.actor.tenantId, viewer: identity.actor.realActorId,
    kind: identity.session.sessionKind, customer: customerId, type, resource: resourceId, at: now };
  storage.read(db => db.prepare(`INSERT INTO customer_view_audit
    (tenant_key,viewer_id,session_kind,customer_id,resource_type,resource_id,at)
    SELECT $tenant,$viewer,$kind,$customer,$type,$resource,$at WHERE NOT EXISTS
    (SELECT 1 FROM customer_view_audit WHERE tenant_key=$tenant AND viewer_id=$viewer AND customer_id=$customer
      AND resource_type=$type AND resource_id=$resource AND at>$at-300000)`).run(values));
}

export function pruneViewAudit(storage, now) {
  return storage.transaction(() => storage.read(db => db.prepare('DELETE FROM customer_view_audit WHERE at < ?')
    .run(now - 180 * 86400000).changes));
}

export function createViewAuditRoute({ storage, mobileAuth }) {
  return mobileTenantRoute(mobileAuth, (request, { actor }, url) => {
    if (request.method !== 'GET') throw wrongMethod();
    if (!can(actor, 'settings:manage')) throw new RequestError(403, '需要设置管理权限', { code: 'FORBIDDEN' });
    const { customerId, viewerId, limit = '50' } = parameters(url.searchParams, ['customerId', 'viewerId', 'limit']);
    if (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw invalid();
    const items = storage.read(db => db.prepare(`SELECT id,tenant_key AS tenantKey,viewer_id AS viewerId,
      session_kind AS sessionKind,customer_id AS customerId,resource_type AS resourceType,resource_id AS resourceId,at
      FROM customer_view_audit WHERE tenant_key=$tenant AND ($customer IS NULL OR customer_id=$customer)
      AND ($viewer IS NULL OR viewer_id=$viewer) ORDER BY at DESC,id DESC LIMIT $limit`).all({
      tenant: actor.tenantId, customer: customerId || null, viewer: viewerId || null, limit: Math.min(200, Number(limit)) }));
    return reply(200, { items: items.map(row => ({ ...row, at: new Date(row.at).toISOString() })) });
  });
}

