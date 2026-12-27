import { reply } from '../../core/http.mjs';
import { parseEmployeeAllowlist, teamCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { invalid, missing, mobileTenantRoute, wrongMethod } from '../mobile-api/shared.mjs';
import { TEAM_COHORT_HISTORY_PATH } from '../shared/contracts.mjs';
import { collectTeamCohort, forbidden } from './index.mjs';

export const teamCohortRouteSpec = {
  // Check GET after the rollout gate so disabled requests also get the private 404.
  path:TEAM_COHORT_HISTORY_PATH, kind:'exact', transport:'web', access:'team',
};

export function createTeamCohortRoutes({ mobileAuth, sourceEnv, getOptions, logger }) {
  const route = mobileTenantRoute(request => {
    const list = sourceEnv?.DSH_SALES_TEAM_COHORT_EMPLOYEES;
    if (sourceEnv?.DSH_SALES_TEAM_COHORT !== '1' || (list !== undefined && !parseEmployeeAllowlist(list))) throw missing();
    let identity;
    try { identity = mobileAuth(request); }
    catch (error) {
      if (error.code === 'MOBILE_SCOPE_FORBIDDEN') throw forbidden();
      throw error;
    }
    if (!teamCohortEnabled(sourceEnv, identity.actor.realActorId)) throw missing();
    if (typeof identity.actor.assertCurrent !== 'function') throw forbidden();
    return identity;
  }, (request, identity, url) => {
    if (request.method !== 'GET') throw wrongMethod();
    if (request.body || Number(request.headers.get('content-length')) > 0 || request.headers.has('transfer-encoding'))
      throw invalid();
    return reply(200, collectTeamCohort(identity, url.searchParams, {...getOptions(), sourceEnv}));
  }, forbidden);
  return [[TEAM_COHORT_HISTORY_PATH, async request => {
    let response;
    try { response = await route(request); }
    catch (error) {
      logger?.error?.('[sales-inbox] team cohort unavailable', error.name);
      response = reply(503, {error:'暂时无法核验团队批次'});
    }
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }]];
}
