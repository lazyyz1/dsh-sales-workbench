import { RequestError } from '../../core/request-error.mjs';
import { entryEnabled, readToolsEnabled } from './policy.mjs';
import { forbidden, resolveScope } from './scope.mjs';

// Never pass the desktop account (including its other login records) to readers.
function desktopGrant(login) {
  if (!login || login.salesView || login.salesRevoked || login.boardReauthRequired ||
      !login.pluginRoles?.sales || !login.identity?.appId || !login.key) throw forbidden();
  return {
    personId: login.person.id, key: login.key, salesEpoch: login.salesEpoch,
    tenantKey: login.identity.tenantKey, appId: login.identity.appId,
  };
}

export async function authenticate({ request, tool, args, deps, at }) {
  const { sourceEnv, mobileAuth, readTeamSession } = deps;
  if (!entryEnabled(sourceEnv, tool)) throw new RequestError(404);
  let identity;
  try {
    identity = mobileAuth(request);
  } catch (error) {
    if (error instanceof RequestError && ['MOBILE_BOARD_FORBIDDEN', 'MOBILE_SCOPE_FORBIDDEN'].includes(error.code))
      throw forbidden();
    // actorContext constructs a Set before it returns the caller. An object or
    // number instead of teamIds can fail there before normal scope validation.
    if (error instanceof TypeError) {
      const login = await readTeamSession(request.headers.get('cookie'));
      if (login && Object.hasOwn(login, 'teamIds') && !Array.isArray(login.teamIds)) throw forbidden();
    }
    throw error;
  }
  if (!readToolsEnabled(sourceEnv, identity.actor.realActorId)) throw new RequestError(404);
  const { session } = identity;
  if (session.origin !== 'pc' || !session.pcSessionKey ||
      !['sales_pc', 'sales_wecom', 'boss_feishu'].includes(session.sessionKind)) throw forbidden();
  if (!deps.companyIdentity()?.tenantKey) throw new RequestError(503);

  // The app id lookup may yield. Recheck the ticket, parent and directory after
  // that boundary, and again inside the snapshot via the same synchronous path.
  const desktop = desktopGrant(await readTeamSession(request.headers.get('cookie')));
  return deps.storage.read(db => deps.storage.runOn(db, () =>
    resolveScope({ identity, desktop, deps, tool, args, at: deps.now ? new Date(deps.now()) : at })));
}
