import { createHash } from 'node:crypto';
import { dateInTimezone } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { actorContext, can, canAccessOwner } from '../../platform/authorization.mjs';
import { lastCompletedDate } from '../../platform/sales-cohort.mjs';
import { readToolsEnabled, switchHash, teamScopeEnabled, toolEnabled } from './policy.mjs';

export const forbidden = () => new RequestError(403, '无权查询此范围', { code: 'FORBIDDEN_SCOPE' });
const unavailable = () => new RequestError(503, '暂时无法核验查询权限');
const sorted = ids => [...new Set(ids)].sort();
const validTeams = ids => Array.isArray(ids) && ids.length <= 100 &&
  ids.every(id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id));
const active = (p, tenant) => p?.feishu_tenant === tenant && p.status === 'active' &&
  !p.sales_removed && !p.roster_dismissed && !p.placeholder && !p.id.startsWith('unclaimed-');

function currentCaller({ actor, person, session }, desktop, accounts, tenantKey) {
  actor.assertCurrent();
  const id = actor.realActorId;
  const parent = accounts.activeTeamLogin(id, session.pcSessionKey)?.session;
  const caller = accounts.directory.get(id);
  if (!active(caller, tenantKey) || caller.id !== id || person?.id !== id || person.feishu_tenant !== tenantKey ||
      actor.tenantId !== tenantKey || actor.boardSummaryOnly || session.boardSummaryOnly || session.salesView ||
      desktop.personId !== id || desktop.key !== session.pcSessionKey || desktop.tenantKey !== tenantKey ||
      parent?.identity?.appId !== desktop.appId || parent.identity.tenantKey !== tenantKey || parent.salesView ||
      (parent.salesEpoch ?? 0) !== caller.sales_epoch || desktop.salesEpoch !== caller.sales_epoch ||
      session.salesEpoch !== caller.sales_epoch) throw forbidden();
  return caller;
}

function authorization(accounts, caller, explicitBoss, teamId, actor) {
  const access = accounts.directory.access(caller.id);
  const sales = accounts.officeRolesFor(caller).sales;
  if (!sales) throw forbidden();
  const roles = accounts.rolesFor(caller);
  const boardRoles = accounts.boardRolesFor(caller);
  if (!access || !Array.isArray(roles) || !Array.isArray(boardRoles) ||
      (access.roles !== null && !Array.isArray(access.roles))) throw unavailable();

  // Evaluate the explicit board grant independently of the sales_wecom ticket.
  // This local permission check never replaces the caller or changes its kind.
  const boss = explicitBoss(caller.id) === true;
  const board = actorContext(caller.id, boardRoles, actor.assertCurrent, {tenantId: actor.tenantId});
  if (boss) {
    if (!boardRoles.includes('boss') || !['boss:board', 'sales:board:read'].every(
      p => can(board, p) && board.scopeOf?.(p) === 'ALL')) throw forbidden();
  } else if (!access.roles?.includes('sales_manager') || !roles.includes('sales_manager') ||
      !validTeams(access.teamIds) || !access.teamIds.length ||
      (teamId !== undefined && !access.teamIds.includes(teamId))) throw forbidden();
  return {
    boss, board, scopeLevel: boss && teamId === undefined ? 'ALL' : 'TEAM',
    granted: boss ? [] : access.teamIds,
    explicitRoles: [boss, sales, sorted(access.roles ?? []), sorted(roles), sorted(boardRoles)],
  };
}

function roster(accounts, tenantKey, grant, teamId) {
  const authorized = new Set(grant.granted);
  const members = new Map(), names = new Map();
  for (const member of accounts.activeSalesMembers(tenantKey)) {
    if (!active(member, tenantKey)) continue;
    const { teamIds } = accounts.directory.access(member.id);
    if (!validTeams(teamIds)) throw unavailable();
    if (grant.boss) for (const id of teamIds) authorized.add(id);
    members.set(member.id, { teams: sorted(teamIds), epoch: member.sales_epoch });
    names.set(member.id, member.name);
  }
  if (teamId !== undefined && !authorized.has(teamId)) throw forbidden();
  const authorizedTeams = [...authorized].sort();
  const teamIds = teamId === undefined ? authorizedTeams : [teamId];
  const selected = new Set(teamIds);
  const teamsOf = id => members.get(id)?.teams.filter(t => selected.has(t)) ?? [];
  const ids = [...members.keys()].filter(id => grant.scopeLevel === 'ALL' || teamsOf(id).length).sort();
  if (!ids.length) throw unavailable();
  return { members, names, ids, authorizedTeams, teamIds, teamsOf };
}

// Fingerprint every active work number, not just the primary one. The public
// directory omits binding ids, which change on a rebind to the same account.
function version(db, { ids, members }, personId, session, tool, fields) {
  const bindings = db.prepare(`SELECT id,corp_id,user_id,binding_status,is_primary,bound_at
    FROM employee_wecom_accounts WHERE employee_id=? AND status='active' ORDER BY id`);
  const callerBindings = bindings.all(personId);
  const callerBinding = callerBindings.find(b => b.id === session.bindingId);
  if (session.sessionKind === 'sales_wecom') {
    if (callerBinding?.binding_status !== 'verified' || callerBinding.corp_id !== session.corpId ||
        callerBinding.user_id !== session.userId) throw forbidden();
  } else if (session.bindingId != null) throw forbidden();
  const employmentEpoch = db.prepare(`SELECT coalesce(max(id), 0) AS epoch
    FROM people_events WHERE person_id=? AND type='enable'`).get(personId).epoch;
  const hash = createHash('sha256').update(JSON.stringify({
    ...fields, callerId: personId, employmentEpoch, salesEpoch: session.salesEpoch,
    credentialEpoch: session.credentialEpoch, pcSessionKey: session.pcSessionKey, sessionKind: session.sessionKind,
    callerBindingId: session.bindingId, callerBindingStatus: callerBinding?.binding_status ?? 'unbound', callerBindings,
    sortedMembersWithTeamsAndActiveBindings: ids.map(id => [id, members.get(id), bindings.all(id)]),
  }));
  // The catalog needs no customer reads. A transfer into, out of, or within
  // the selected roster invalidates a tool result even if its total is unchanged.
  if (tool) {
    const details = tool === 'sales.customers.search.v1';
    const owners = db.prepare(`SELECT id,owner_id${details ? ',version' : ''} FROM customers
      WHERE owner_id IN (SELECT value FROM json_each(?))
      AND coalesce(body->>'$.tenantKey',?)=? ORDER BY owner_id,id`);
    for (const row of owners.iterate(JSON.stringify(ids), fields.tenantKey, fields.tenantKey))
      hash.update(JSON.stringify(details ? [row.id, row.owner_id, row.version] : [row.id, row.owner_id]));
  }
  return hash.digest('hex');
}

// An existing admin role can make the original actor's scope ALL even when
// it is only the explicit sales_manager assignment that qualifies for 4B.
function teamReader(actor, teamIds, teamsOf) {
  const permissions = Object.freeze(['customers:read', 'quality:review'].filter(p =>
    can(actor, p) && ['ALL', 'TEAM'].includes(actor.scopeOf?.(p) ?? actor.dataScope)));
  return Object.freeze({
    ...actor, permissions, dataScope: 'TEAM', teamIds: Object.freeze(teamIds), teamsFor: teamsOf,
    scopeOf: permission => permissions.includes(permission) ? 'TEAM' : undefined,
  });
}

// Supply the explicitly checked board grant to the aggregate readers only.
// A bound boss's original sales ticket may itself have no board permissions.
function companyReader(board, sessionKind) {
  const permissions = Object.freeze(['customers:read', 'boss:board', 'sales:board:read', 'quality:review']
    .filter(p => can(board, p) && board.scopeOf(p) === 'ALL'));
  return Object.freeze({ ...board, sessionKind, permissions,
    scopeOf: permission => permissions.includes(permission) ? 'ALL' : undefined });
}

export function resolveScope({ identity, desktop, deps, tool, args = {}, at }) {
  const { accounts, sourceEnv, companyIdentity, explicitBoss } = deps;
  const tenantKey = companyIdentity()?.tenantKey;
  if (!tenantKey || !accounts.directory) throw unavailable();
  const caller = currentCaller(identity, desktop, accounts, tenantKey);
  const personId = caller.id;
  if (!readToolsEnabled(sourceEnv, personId)) throw new RequestError(404);
  const grant = authorization(accounts, caller, explicitBoss, args.teamId, identity.actor);
  const { scopeLevel } = grant;
  if ((scopeLevel === 'TEAM' && !teamScopeEnabled(sourceEnv)) ||
      (tool && !toolEnabled(sourceEnv, personId, tool, scopeLevel))) throw new RequestError(404);
  const context = buildContext({ deps, tenantKey, personId, grant, tool, teamId:args.teamId, at,
    principal:identity.actor, credential:identity.session, proof:{ appId:desktop.appId } });
  return { identity, desktop, ...context };
}

export function resolveBossScope({ boss, deps, tool, at }) {
  const { sessionKind = 'desktop_cookie' } = boss;
  if (!['desktop_cookie','feishu_dm'].includes(sessionKind)) throw forbidden();
  const { accounts, companyIdentity, explicitBoss } = deps;
  const { tenantKey, personId, boardActor, authVersion, switchHash:brainSwitch, salesEpoch } = boss;
  const caller = accounts.directory.get(personId);
  if (!tenantKey || tenantKey !== companyIdentity()?.tenantKey || !active(caller, tenantKey) ||
      caller.id !== personId || caller.sales_epoch !== salesEpoch || boss.scopeLevel !== 'ALL' ||
      boardActor.realActorId !== personId || boardActor.tenantId !== tenantKey) throw forbidden();
  const grant = authorization(accounts, caller, explicitBoss, undefined, boardActor);
  if (!grant.boss || grant.scopeLevel !== 'ALL') throw forbidden();
  return buildContext({ deps, tenantKey, personId, grant, tool, at, principal:boardActor,
    credential:{ salesEpoch, sessionKind },
    proof:{ authVersion, brainSwitch, configuredCorps:sorted(deps.configuredCorps()) } });
}

function buildContext({ deps, tenantKey, personId, grant, tool, teamId, at, principal, credential, proof }) {
  const { accounts, storage, readProfile, sourceEnv } = deps;
  const { scopeLevel, explicitRoles } = grant;
  const scope = roster(accounts, tenantKey, grant, teamId);
  const { teamIds, authorizedTeams, teamsOf, ids, names } = scope;
  const namedRoster = ['desktop_cookie','feishu_dm'].includes(credential.sessionKind);
  const profile = readProfile();
  if (profile.timezone !== 'Asia/Shanghai' || (profile.daily?.cutoff ?? '22:00') !== '22:00') throw unavailable();
  const businessDate = lastCompletedDate(at, profile);
  const scopeVersion = storage.read(db => version(db, scope, personId, credential, tool, {
    tenantKey, ...proof, explicitRoles, authorizedTeams, selectedTeams: teamIds, scopeLevel,
    ...(namedRoster && { names:ids.map(id => names.get(id)) }),
    activeSwitchAndAllowlistHash: switchHash(sourceEnv), businessDate,
    date: dateInTimezone(at, profile.timezone), timezone: profile.timezone, cutoff: profile.daily?.cutoff,
  }));
  const actor = scopeLevel === 'TEAM' ? teamReader(principal, teamIds, teamsOf)
    : companyReader(grant.board, credential.sessionKind);
  const allowedPersonIds = new Set(ids);
  // canAccessOwner also allows self. A team-filtered boss may be outside that team.
  const canReviewOwner = id => allowedPersonIds.has(id) && canAccessOwner(actor, id, 'quality:review');
  return { actor, personId, tenantKey, profile, businessDate, asOf: at.toISOString(),
    scopeLevel, scopeVersion, teamIds, teamsOf, allowedPersonIds, canReviewOwner,
    ...(namedRoster && { nameOf:id => names.get(id) }),
    fullDirectory: scopeLevel === 'ALL', companyRollup: scopeLevel === 'ALL' };
}
