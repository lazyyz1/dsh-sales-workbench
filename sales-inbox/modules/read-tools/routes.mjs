import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { invalid, jsonBody, wrongMethod } from '../mobile-api/shared.mjs';
import { entryEnabled } from './policy.mjs';
import { startAudit } from './audit.mjs';
import { READ_TOOL_ROUTE_SPECS, READ_TOOL_BODY_LIMIT, READ_TOOLS_PATH } from './registry.mjs';

const responses = new Map([
  [400, { code: 'INVALID_ARGUMENT', error: '请求参数有误' }],
  [401, { code: 'MOBILE_SESSION_INVALID', error: '请重新登录工作台' }],
  [403, { code: 'FORBIDDEN_SCOPE', error: '无权查询此范围' }],
  [404, { error: '找不到此操作' }],
  [405, { code: 'METHOD_NOT_ALLOWED', error: '操作方式不支持' }],
  [413, { code: 'BODY_TOO_LARGE', error: '提交内容太长' }],
  [503, { error: '暂时无法核验查询' }],
]);
const revoked = new Set(['MOBILE_BINDING_REVOKED', 'MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED',
  'MOBILE_ACCESS_REVOKED', 'MOBILE_CREDENTIAL_REVOKED']);

function respond(status, body) {
  const result = reply(status, body);
  result.headers.set('Cache-Control', 'private, no-store');
  result.headers.set('X-Content-Type-Options', 'nosniff');
  return result;
}

export function readToolError(error) {
  const status = error instanceof RequestError && responses.has(error.status) ? error.status : 503;
  const body = responses.get(status);
  if ((status === 401 && error.code === 'MOBILE_SESSION_EXPIRED') || (status === 403 && revoked.has(error.code)))
    return respond(status, { error: body.error, code: error.code });
  return respond(status, body);
}

export function createReadToolRoutes({ listSalesReadTools, invokeSalesReadTool }, { logger, sourceEnv }) {
  return READ_TOOL_ROUTE_SPECS.map(({ path, method }) => {
    const tool = path === READ_TOOLS_PATH ? null : path.slice(READ_TOOLS_PATH.length + 1);
    return [path, async request => {
      const audit = startAudit(logger, tool);
      let response;
      try {
        const url = new URL(request.url);
        if (url.pathname !== path || !entryEnabled(sourceEnv, tool)) throw new RequestError(404);
        if (request.method !== method) throw wrongMethod();
        const size = Number(request.headers.get('content-length'));
        if (url.search || (!tool && (request.body || size > 0 || request.headers.has('transfer-encoding')))) throw invalid();
        if (size > READ_TOOL_BODY_LIMIT) throw new RequestError(413);
        const result = tool
          ? await invokeSalesReadTool(request, tool, await jsonBody(request, READ_TOOL_BODY_LIMIT), audit)
          : await listSalesReadTools(request, audit);
        response = respond(200, result);
      } catch (error) {
        response = readToolError(error);
      }
      audit.finish(response.status);
      return response;
    }];
  });
}
