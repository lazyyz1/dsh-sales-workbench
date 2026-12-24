import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { can, withBrowserWrite } from '../../platform/authorization.mjs';
import { updateRadar } from '../../platform/boss-radar.mjs';
import { summaryDepartment } from '../../platform/board-summary.mjs';
import { MOBILE_BEARER_PATTERN } from '../shared/contracts.mjs';
import { assertSalesTenant, fields, invalid, jsonBody, parameters, readSnapshot, wrongMethod } from './shared.mjs';

const route = (path, method) => ({ path: '/sales/m-api/boss/' + path, methods: [method],
  kind: 'exact', transport: 'web', access: 'team', bodyLimit: 16384 });
export const mobileBoard = route('board', 'GET');
export const mobileRadar = route('radar', 'POST');

export function createMobileBossRoutes({ mobileAuth, storage, readBoard, explicitBoss, now }) {
  const doc = storage.doc('boss-radar-handled');
  const scopedMap = (entries, visible) => Object.fromEntries(Object.entries(entries).filter(([id]) => visible.has(id)));
  function authorize(request) {
    const denied = () => new RequestError(403, '需要有效的老板看板会话', { code: 'MOBILE_SCOPE_FORBIDDEN' });
    try {
      const identity = mobileAuth(request, { sessionKind: 'boss_feishu' });
      assertSalesTenant(identity, denied);
      const { actor } = identity;
      if (!explicitBoss(actor.realActorId) || !actor.roles.includes('boss') ||
          !can(actor, 'boss:board') || !can(actor, 'sales:board:read')) throw denied();
      return identity;
    } catch (error) {
      if ([401, 403].includes(error.status) && MOBILE_BEARER_PATTERN.test(request.headers.get('authorization'))) throw denied();
      throw error;
    }
  }
  const handle = spec => async request => {
    if (!spec.methods.includes(request.method)) throw wrongMethod();
    const identity = authorize(request);
    const { range = 'today' } = parameters(new URL(request.url).searchParams, ['range']);
    if (!['today', 'week', 'month'].includes(range)) throw invalid();
    if (spec === mobileBoard) return readSnapshot(storage, () => {
      identity.actor.assertCurrent();
      const board = readBoard(identity.actor, range);
      if (identity.actor.boardSummaryOnly) return reply(200, summaryDepartment({ ...board, department:'sales', range }));
      const visible = new Set(board.alerts.map(row => row.id));
      return reply(200, { ...board, handled: scopedMap(doc.get(identity.actor.tenantId) || {}, visible) });
    });

    if (identity.actor.boardSummaryOnly) throw new RequestError(403, '经营汇总只读', { code:'MOBILE_SCOPE_FORBIDDEN' });
    const body = await jsonBody(request, spec.bodyLimit);
    fields(body, ['action', 'id']);
    if (!['mark', 'unmark'].includes(body.action) || typeof body.id !== 'string' ||
        !body.id.trim() || body.id.length > 240) throw invalid();
    return withBrowserWrite(identity.actor, () => storage.transaction(() => {
      // 读完请求体后在同一快照重新验票、计算可见范围并落库，不能信任客户端传回的标题。
      const { actor, person } = authorize(request);
      const visible = new Map(readBoard(actor, range).alerts.filter(row => row.id).map(row => [row.id, row]));
      const alert = visible.get(body.id);
      if (!alert) throw invalid();
      const next = updateRadar(doc, actor.tenantId, { ...body, label: alert.label }, person.name, now());
      const handled = scopedMap(next, visible);
      return reply(200, { ok: true, count: Object.keys(handled).length, handled });
    }));
  };
  return [mobileBoard, mobileRadar].map(spec => [spec.path, handle(spec)]);
}
