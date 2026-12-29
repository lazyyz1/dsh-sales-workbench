import { bossBoardPath, bossSalesPath } from '../platform/boss-board.mjs';
import { disabledCollectorPaths } from './disabled-collector.mjs';
import { salesDirectivesSpec } from '../modules/directives/sales-routes.mjs';
import { mobileAuthRouteSpecs } from '../modules/auth/mobile-auth-routes.mjs';
import { mobileBoard, mobileRadar } from '../modules/mobile-api/boss-radar.mjs';
import { mobileCustomersRouteSpec, mobileRecordingUploadSpec } from '../modules/mobile-api/customers-routes.mjs';
import { viewAuditRouteSpec } from '../modules/mobile-api/view-audit.mjs';
import { teamCohortRouteSpec } from '../modules/team-cohort/routes.mjs';
import { READ_TOOL_ROUTE_SPECS } from '../modules/read-tools/registry.mjs';
import { wecomAccountsRouteSpec } from '../modules/mobile-api/wecom-accounts-routes.mjs';
import { tagSuggestionsRouteSpec } from '../modules/mobile-api/tags.mjs';
import { dealsRouteSpec, revokeDealRouteSpec } from '../modules/mobile-api/deals-route.mjs';
import { wecomRouteSpecs } from '../modules/merge/wecom-routes.mjs';
import { tacticRouteSpecs } from '../modules/tactics/routes.mjs';
import { evidenceRouteSpecs } from '../modules/merge/evidence-routes.mjs';
import { momentsRouteSpecs } from '../modules/mobile-api/moments-routes.mjs';
import { coachRouteSpec, generalCoachRouteSpec, voiceRouteSpec, coachScreenshotRouteSpec } from '../modules/sidebar/coach-route.mjs';
import { chatSpecs } from '../modules/sidebar/coach-chat.mjs';

const manager = (path, ...methods) => ({ path: '/api/sales/' + path, methods, transport: 'connection', access: 'manager' });
const local = (path, access, options = {}) => ({ path: '/sales' + path, transport: 'web', access, kind: 'exact', ...options });

export const routeSpecs = [
  manager('knowledge', 'GET'),
  manager('entry-mode', 'GET'),
  manager('session-info', 'GET'),
  manager('setup', 'GET', 'POST'),
  manager('ai-shadow', 'GET', 'POST'),
  manager('business-profile', 'GET', 'POST'),
  manager('behavior-quality', 'GET', 'POST'),
  manager('boss-radar', 'GET', 'POST'),
  manager('boss-board', 'GET'),
  manager('onboarding', 'GET'),
  manager('daily', 'GET', 'POST'),
  manager('ai-table-fill', 'GET', 'POST'),
  manager('chat-workspace', 'GET', 'POST'),
  manager('followup', 'GET', 'POST'),
  manager('sales-accounts', 'GET', 'POST'),
  manager('workspace.css', 'GET'),
  manager('workspace.js', 'GET'),
  manager('lead', 'GET'),
  manager('wecom-follow', 'POST'),
  manager('transcribe', 'POST'),
  local('/api/config', 'manager'),
  local('/api/status', 'manager'),
  local('/api/lead', 'worker'),
  local('/team', 'team'),
  ...mobileAuthRouteSpecs,
  salesDirectivesSpec,
  mobileBoard, mobileRadar,
  ...wecomRouteSpecs,
  ...evidenceRouteSpecs,
  ...tacticRouteSpecs,
  dealsRouteSpec, revokeDealRouteSpec,
  mobileRecordingUploadSpec,
  mobileCustomersRouteSpec,
  wecomAccountsRouteSpec,
  viewAuditRouteSpec,
  teamCohortRouteSpec,
  ...READ_TOOL_ROUTE_SPECS,
  tagSuggestionsRouteSpec,
  ...momentsRouteSpecs,
  coachRouteSpec, generalCoachRouteSpec, voiceRouteSpec, coachScreenshotRouteSpec, ...chatSpecs,
  local('/team-api', 'team', { kind: 'prefix', bodyLimit: 64000 }),
  local('/m', 'team', { kind: 'prefix' }),
  local('/m-api', 'team', { kind: 'prefix', bodyLimit: 65536 }),
  local('/team-static', 'team', { kind: 'prefix' }),
  ...[bossBoardPath, bossSalesPath].map(path => ({ path, methods: ['GET'], transport: 'web', access: 'team', kind: 'exact' })),
  local('/wecom-return', 'team'),
  local('/feishu-return', 'team', { transport: 'gateway' }),
  { path: disabledCollectorPaths.host, transport: 'web', access: 'host', kind: 'exact', bodyLimit: 64000 },
  local('', 'team'),
];

export function routeFor(path) {
  const matches = route => path === route.path || route.matcher?.test(path) || route.kind === 'prefix' && path.startsWith(route.path + '/');
  return routeSpecs.find(matches);
}

// Harness 可能只命中手机前缀，按真实 URL 分发该前缀下的具体规格。
export function dispatchPath(spec, request) {
  if (spec.kind !== 'prefix' || !spec.path.startsWith('/sales/m-api') || !request?.url) return spec.path;
  const { pathname } = new URL(request.url);
  return pathname.startsWith(spec.path + '/') ? routeFor(pathname).path : spec.path;
}
