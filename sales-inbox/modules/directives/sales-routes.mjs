import { createHash } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { salesDirectivesRoot } from '../brain/contract.mjs';
import { bodyLimit, invalid, jsonBody, mobileTenantRoute, parameters, tenantForbidden, wrongMethod } from '../mobile-api/shared.mjs';

export const salesDirectivesSpec = {
  path:salesDirectivesRoot, access:'team', transport:'web', kind:'prefix', bodyLimit,
};
const missing = () => new RequestError(404, '找不到此交办', { code:'DIRECTIVE_NOT_FOUND' });

export function createSalesDirectivesRoute({ mobileAuth, sourceEnv, bus }) {
  const enabled = () => {
    if (sourceEnv.DSH_BOSS_DIRECTIVES !== '1') throw missing();
  };
  const handle = mobileTenantRoute(request => {
    enabled();
    const identity = mobileAuth(request);
    const { session } = identity;
    if (!['sales_pc','sales_wecom','sales_feishu'].includes(session.sessionKind) || session.boardSummaryOnly)
      throw tenantForbidden();
    if (session.origin === 'pc') {
      const cookies = (request.headers.get('cookie') || '').split(';').map(c => c.trim())
        .filter(c => /^sales_workbench\s*(?:=|$)/.test(c));
      const token = cookies[0]?.match(/^sales_workbench=([\w-]{32})$/)?.[1];
      if (cookies.length !== 1 || !token || createHash('sha256').update(token).digest('hex') !== session.pcSessionKey)
        throw tenantForbidden();
    }
    return identity;
  }, async (request, identity, url) => {
    let result;
    if (url.pathname === salesDirectivesRoot) {
      if (request.method !== 'GET') throw wrongMethod();
      if (request.body || Number(request.headers.get('content-length')) || request.headers.has('transfer-encoding')) throw invalid();
      result = bus.listForSales(identity, parameters(url.searchParams,['id','status']));
    } else {
      const match = /^\/(DIR-[0-9a-f]{24})\/(accept|complete)$/.exec(url.pathname.slice(salesDirectivesRoot.length));
      if (!match) throw missing();
      if (request.method !== 'POST') throw wrongMethod();
      if (url.search) throw invalid();
      const body = await jsonBody(request);
      request.signal.throwIfAborted();
      enabled();
      const run = match[2] === 'accept' ? bus.acceptBySales : bus.completeBySales;
      result = run(identity,match[1],body);
    }
    identity.actor.assertCurrent();
    return reply(200,result);
  });
  return async request => {
    const response = await handle(request);
    response.headers.set('cache-control','private, no-store');
    return response;
  };
}
