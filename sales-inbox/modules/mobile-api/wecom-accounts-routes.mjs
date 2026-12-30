import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { auditPerson } from '../../people.mjs';
import { accountHistory } from '../../wecom-account-history.mjs';
import { addRestriction, setAddRestriction } from '../../wecom-add-restrictions.mjs';
import { can } from '../../platform/authorization.mjs';
import { bodyLimit, fields, invalid, jsonBody, mobileTenantRoute, parameters, readOnly, wrongMethod } from './shared.mjs';

const root = '/sales/m-api/wecom-accounts';
export const wecomAccountPath = /^\/sales\/m-api\/wecom-accounts\/((?:[A-Za-z0-9_.@-]|%40){1,128})\/((?:[A-Za-z0-9_.@-]|%40){1,128})$/;
export const wecomAccountsRouteSpec = { path: root, kind: 'prefix', transport: 'web', access: 'team', bodyLimit };
const denied = () => new RequestError(403, '没有工作号管理权限', { code: 'MOBILE_SCOPE_FORBIDDEN' });

// A binding can have several historical owners. Return one current state per corporate account.
function directoryQuery(board = false) {
  return `WITH bindings AS (
  SELECT a.*, p.feishu_tenant, p.name AS owner_name,
    row_number() OVER (PARTITION BY corp_id,user_id ORDER BY (a.status='active') DESC,a.id DESC) AS seq
    FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
), customers_by_account AS (
  ${board ? 'SELECT value->>0 AS corp_id,value->>1 AS user_id,$tenant AS tenant,value->>2 AS n FROM json_each($customerAccounts)' : `SELECT json_extract(c.body,'$.wecom.corpId') AS corp_id, json_extract(c.body,'$.wecom.memberId') AS user_id,
    coalesce(json_extract(c.body,'$.tenantKey'),p.feishu_tenant) AS tenant, count(*) AS n
  FROM customers c LEFT JOIN people p ON p.id=c.owner_id
  WHERE NOT coalesce(json_extract(c.body,'$.feishuPilot'),0)
    AND upper(c.id) NOT GLOB 'TEST-*' AND upper(c.id) NOT GLOB 'DEMO-*' AND upper(c.id) NOT IN ('TEST','DEMO')
  GROUP BY corp_id,user_id,tenant`}
), tenant_corps AS (
  SELECT corp_id FROM bindings WHERE feishu_tenant=$tenant
  UNION SELECT corp_id FROM customers_by_account WHERE tenant=$tenant
  UNION SELECT value FROM json_each($corps)
), accounts AS (
  SELECT b.corp_id,b.user_id,b.name,b.status,b.binding_status,
    CASE WHEN b.status='active' THEN b.employee_id END AS owner_id,
    CASE WHEN b.status='active' THEN b.owner_name ELSE '' END AS owner_name,
    (b.status='active' AND b.is_primary) AS is_primary
  FROM bindings b WHERE b.seq=1 AND b.feishu_tenant=$tenant
    AND NOT EXISTS (SELECT 1 FROM unclaimed_wecom_accounts u WHERE u.corp_id=b.corp_id AND u.user_id=b.user_id
      AND (u.ignored=1 OR b.status='unbound'))
  UNION ALL
  SELECT u.corp_id,u.user_id,u.name,'unclaimed','pending-verify',NULL,'',0
  FROM unclaimed_wecom_accounts u WHERE u.ignored=0 AND (u.tenant_key=$tenant
    OR (u.tenant_key IS NULL AND (u.corp_id IN tenant_corps OR (
      NOT EXISTS (SELECT 1 FROM people WHERE feishu_tenant<>$tenant)
      AND u.corp_id NOT IN (SELECT DISTINCT corp FROM (
        ${board ? "SELECT body->>'$.wecom.corpId' AS corp FROM customers WHERE body->>'$.tenantKey'<>$tenant" :
          'SELECT corp_id AS corp FROM customers_by_account WHERE tenant<>$tenant'}
      ) WHERE corp IS NOT NULL)))))
    AND NOT EXISTS (SELECT 1 FROM bindings b WHERE b.corp_id=u.corp_id AND b.user_id=u.user_id AND b.status='active')
  ${board ? `UNION ALL
    SELECT c.corp_id,c.user_id,c.user_id,'customer','pending-verify',NULL,'',0 FROM customers_by_account c
    WHERE NOT EXISTS (SELECT 1 FROM bindings b WHERE b.corp_id=c.corp_id AND b.user_id=c.user_id)
      AND NOT EXISTS (SELECT 1 FROM unclaimed_wecom_accounts u WHERE u.corp_id=c.corp_id AND u.user_id=c.user_id)` : ''}
), counts AS (
  SELECT c.corp_id,c.user_id,sum(c.n) AS n FROM customers_by_account c
  WHERE c.tenant=$tenant OR c.tenant IS NULL
  GROUP BY c.corp_id,c.user_id
)
SELECT a.*, f.display_name, coalesce(c.n,0) AS n
FROM accounts a LEFT JOIN wecom_account_profiles f USING(corp_id,user_id)
LEFT JOIN counts c USING(corp_id,user_id)
WHERE ($self IS NULL OR a.owner_id=$self) AND ($corp IS NULL OR (a.corp_id=$corp AND a.user_id=$user))
ORDER BY a.corp_id,a.user_id`;
}
const accountQuery = directoryQuery();

function accountView(row) {
  return { corpId: row.corp_id, userId: row.user_id, name: row.name, displayName: row.display_name ?? row.name,
    ownerId: row.owner_id, ownerName: row.owner_name, isPrimary: Boolean(row.is_primary),
    bindingStatus: row.binding_status, status: row.status, deputy: null,
    customerCount: row.n, healthStatus: null };
}

export function boardWecomDirectory(db, tenant, customerAccounts, corps) {
  const rows = db.prepare(directoryQuery(true)).all({ tenant, self: null, corp: null, user: null,
    corps: JSON.stringify(corps), customerAccounts: JSON.stringify(customerAccounts) });
  return rows.map(accountView);
}

export function createWecomAccountsRoute({ storage, observation, mobileAuth, configuredCorps = () => [], now = Date.now }) {
  return mobileTenantRoute(mobileAuth, async (request, { actor, session }, url) => {
    parameters(url.searchParams, []);
    const admin = can(actor, 'settings:manage');
    if (!admin && !can(actor, 'customers:read')) throw denied();
    const all = admin || ['ALL','TEAM'].includes(actor.dataScope);
    const args = { tenant: actor.tenantId, self: all ? null : actor.realActorId, corp: null, user: null,
      corps: JSON.stringify([session.corpId, ...configuredCorps()].filter(Boolean)) };
    if (url.pathname === root) {
      if (request.method !== 'GET') throw wrongMethod();
      const accounts = storage.read(db => db.prepare(accountQuery).all(args)).map(accountView);
      for (const row of accounts) {
        if (row.status !== 'active' || row.bindingStatus !== 'verified') continue;
        Object.assign(row,accountHistory(storage,args.tenant,row.corpId,row.userId));
        const observed = observation?.(args.tenant,row.corpId,row.userId);
        if (observed) {
          const { liveName, liveAlias, directoryStatus, lastNameChangedAt } = observed;
          Object.assign(row, { liveName, liveAlias, directoryStatus, lastNameChangedAt });
        }
        const restriction = addRestriction(storage, args.tenant, row.corpId, row.userId, now());
        if (restriction) row.restriction = restriction;
        row.canEditRestriction = session.sessionKind !== 'boss_feishu' && (admin || row.ownerId === actor.realActorId);
      }
      return reply(200, { accounts });
    }
    const match = wecomAccountPath.exec(url.pathname.replace(/%40/g, '@'));
    if (!match) throw invalid();
    if (!['PATCH', 'POST'].includes(request.method)) throw wrongMethod();
    const body = await jsonBody(request);
    fields(body, ['displayName', 'deputy', 'restriction']);
    if (body.deputy != null) throw invalid();
    if (session.sessionKind === 'boss_feishu') throw readOnly();
    if (Object.hasOwn(body, 'restriction')) {
      if (Object.keys(body).length !== 1) throw invalid();
      actor.assertCurrent();
      return reply(200, { restriction: setAddRestriction({ storage, tenant: args.tenant, corp: match[1],
        member: match[2], actorId: actor.realActorId, admin, change: body.restriction, now }) });
    }
    if (!admin) throw denied();
    if (!Object.keys(body).length) throw invalid();
    args.corp = match[1];
    args.user = match[2];
    return storage.transaction(() => storage.read(db => {
      actor.assertCurrent();
      const query = db.prepare(accountQuery);
      const row = query.get(args);
      if (!row) throw new RequestError(404, '找不到该企微工作号', { code: 'WECOM_ACCOUNT_NOT_FOUND' });
      if (!Object.hasOwn(body, 'displayName')) return reply(200, { account: accountView(row) });
      const at = new Date(now()).toISOString();
      if (body.displayName !== null && typeof body.displayName !== 'string') throw invalid();
      const name = body.displayName?.normalize('NFKC').trim() || null;
      if (name && [...name].length > 20) throw invalid();
      db.prepare(`INSERT INTO wecom_account_profiles(corp_id,user_id,display_name,updated_at,updated_by)
        VALUES (?,?,?,?,?) ON CONFLICT(corp_id,user_id) DO UPDATE SET display_name=excluded.display_name,
        updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
        .run(args.corp,args.user,name,at,actor.realActorId);
      auditPerson(db,row.owner_id ?? actor.realActorId,actor.realActorId,'wecom-account-profile',at,
        { corpId: args.corp, userId: args.user, displayName: name });
      return reply(200, { account: accountView(query.get(args)) });
    }));
  });
}
