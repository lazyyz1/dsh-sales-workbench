import { reply } from '../../core/http.mjs';
import { assertActorCurrent, can } from '../../platform/authorization.mjs';
import { bodyLimit, readOnly, salesRoute, tenantForbidden, wrongMethod } from './shared.mjs';

const base = '/sales/m-api/moments/';
const exact = (suffix, method) => ({ path: base + suffix, kind: 'exact', transport: 'web', access: 'team', bodyLimit, methods: [method] });
export const momentsRouteSpec = exact('draft', 'POST');
const todaySpec = exact('today', 'GET'), checkinSpec = exact('checkin', 'POST'), nurtureSpec = exact('nurture', 'POST');
const undoSpec = { ...exact('checkin/:id/undo', 'POST'), matcher: /^\/sales\/m-api\/moments\/checkin\/([a-zA-Z0-9_-]{1,128})\/undo$/ };
export const momentsRouteSpecs = [momentsRouteSpec, todaySpec, checkinSpec, undoSpec, nurtureSpec];

function retired(spec, mobileAuth) {
  return salesRoute(mobileAuth, (request, { actor }) => {
    if (!spec.methods.includes(request.method)) throw wrongMethod();
    assertActorCurrent(actor);
    if (spec === momentsRouteSpec && !can(actor, 'customers:write')) throw readOnly();
    return reply(410, { code: 'MOMENTS_RETIRED', error: '朋友圈功能已下线。' });
  }, tenantForbidden);
}

export function createMomentsRoute({ mobileAuth }) {
  return retired(momentsRouteSpec, mobileAuth);
}

export function createMomentsScheduleRoutes({ mobileAuth }) {
  return momentsRouteSpecs.slice(1).map(spec => [spec.path, retired(spec, mobileAuth)]);
}
