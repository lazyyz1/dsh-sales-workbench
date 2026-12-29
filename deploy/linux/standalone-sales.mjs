import { isSalesDirectivesPath, BOSS_BRAIN_BODY_LIMIT } from '../../sales-inbox/modules/brain/contract.mjs';
import { salesDocument } from './office-ui.mjs';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { desktopSalesRoute, discardRecordingTail, forwardLimitedUpload, readGatewayBody,
  readToolRequestError } from '../../sales-inbox/sales-team-gateway.mjs';
import { isReadToolsPath, READ_TOOL_BODY_LIMIT } from '../../sales-inbox/modules/read-tools/registry.mjs';
import { createWorkbenchProxy } from '../../sales-inbox/plugin-proxy.mjs';
import { DEFAULT_LIMITS, MATERIAL_FOCUS_PATH, OVERNIGHT_CARD_PATH, PRIVATE_REVIEW_PATTERN, MOBILE_BEARER_PATTERN } from '../../sales-inbox/modules/shared/contracts.mjs';
import { directiveParam, salesWorkbenchPath } from '../../sales-inbox/core/team.mjs';
import { uploadStream } from '../../sales-inbox/node-http.mjs';
import { coachUpload, salesCoachScreenshotPath } from '../../sales-inbox/modules/sidebar/coach-upload.mjs';

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/sales/team-static/standalone.js', ['standalone.js', 'text/javascript']],
  ['/sales/team-static/standalone.css', ['standalone.css', 'text/css']],
]);
const noStore = { 'cache-control':'private, no-store', 'x-content-type-options':'nosniff',
  'referrer-policy':'no-referrer', 'cross-origin-resource-policy':'same-origin' };
const shellCsp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
const fail = (res, status, code, error) => {
  res.writeHead(status,{ ...noStore,'content-type':'application/json; charset=utf-8' });
  res.end(JSON.stringify({ code, error }));
};
const redirect = (res, location) => { res.writeHead(302,{ ...noStore,location }); res.end(); };

export function salesDesktopPath(path, params) {
  if (path === '/' && directiveParam(params)) return true;
  if (path === '/') return params.has('panel')
    ? ['sales-mine','sales-archive','sales'].includes(params.get('panel'))
    : params.has('sales-entry') || params.has('customer') || params.has('quality');
  return path === '/sales' || path === '/sales/team' || /^\/sales\/(team-api|team-static|m-api|api)(\/|$)/.test(path) ||
    /^\/api\/sales(\/|$)/.test(path);
}

export function createStandaloneSales({ coreUrl, coreProxyToken, fetchImpl, checkCoreSession, employeeToken, ui }) {
  const forward = createWorkbenchProxy(coreUrl, coreProxyToken, fetchImpl, { cancelReads: true });
  return async (req, res, url, checkPilot) => {
    const { pathname:path, searchParams:params } = url;
    const method = req.method;
    const directives = isSalesDirectivesPath(path);
    const binary = coachUpload(path);
    if (path === salesCoachScreenshotPath && method !== 'POST') return fail(res,405,'METHOD_NOT_ALLOWED','仅支持提交');
    if (path === salesCoachScreenshotPath && url.search) return fail(res,400,'INVALID_ARGUMENT','不接收查询参数');
    if ((directives || binary) && ((method !== 'GET' && req.headersDistinct.origin?.length !== 1) ||
        req.headers['sec-fetch-site']?.split(',').some(s => s.trim().toLowerCase() === 'cross-site') ||
        (req.headers.cookie || '').split(';').filter(c => /^\s*sales_workbench\s*(?:=|$)/.test(c)).length > 1))
      return fail(res,403,'FORBIDDEN_SCOPE','请在当前工作台内操作');
    if (directives && method === 'GET' && (Number(req.headers['content-length']) || req.headers['transfer-encoding']))
      return fail(res,400,'INVALID_ARGUMENT','此查询不接收请求体');
    const readTools = isReadToolsPath(path);
    if (readTools) {
      const invalid = readToolRequestError(req, url);
      if (invalid) return fail(res, ...invalid);
    }
    const personalRead = path === OVERNIGHT_CARD_PATH || PRIVATE_REVIEW_PATTERN.test(path);
    if (personalRead) {
      if (method !== 'GET') return fail(res,405,'METHOD_NOT_ALLOWED','仅支持读取');
      if (url.search || Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])
        return fail(res,400,'INVALID_ARGUMENT','此查询不接收参数或请求体');
    }
    // Existing office panels may still open the original V1 document in a same-origin iframe.
    const legacyFrame = req.headers['sec-fetch-dest'] === 'iframe' && req.headers['sec-fetch-site'] === 'same-origin';
    const frame = path === '/sales/team' && params.get('desktop') === '1' && (params.get('standalone') === '1' || legacyFrame);
    const page = path === '/' || path === '/sales' || (path === '/sales/team' && !frame);
    const file = files.get(path);
    const route = page || file ? null : desktopSalesRoute(path, method);
    if (!page && !file && !route) return fail(res,404,'NOT_FOUND','此销售入口不可用');
    if ((page || file || frame) && !['GET','HEAD'].includes(method))
      return fail(res,405,'METHOD_NOT_ALLOWED','仅支持读取');
    const writing = method === 'POST' || method === 'PATCH' || method === 'DELETE';
    const withBody = writing && (method !== 'DELETE' || req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0);
    if (req.headers.origin && req.headers.origin !== url.origin ||
        (writing && req.headers.origin !== url.origin) ||
        (!page && req.headers['sec-fetch-site'] === 'cross-site'))
      return fail(res,403,'INVALID_ORIGIN','请在公司工作台内操作');
    const token = employeeToken(req.headers.cookie);
    const cookie = token && 'sales_workbench=' + token;
    const bearer = route?.mobile ? req.headers.authorization : undefined;
    if (route?.mobile && !MOBILE_BEARER_PATTERN.test(bearer || ''))
      return fail(res,401,'MOBILE_SESSION_INVALID','请刷新工作台');
    if (personalRead && !cookie) return fail(res,403,'MOBILE_SCOPE_FORBIDDEN','仅限本人电脑销售会话');
    // A tab may close during authorization, before a business request has started.
    if (res.destroyed) return;
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableFinished) controller.abort(); });
    const current = cookie ? await checkCoreSession(cookie,{ desktop:true, bearer, readTools, signal:controller.signal }) : {status:'invalid'};
    if (res.destroyed) return;
    if (current.status === 'unavailable') return fail(res,503,'UPSTREAM_UNAVAILABLE','暂时无法核对销售资格');
    if (current.status !== 'ok') {
      if (readTools && current.denied) return fail(res,403,'FORBIDDEN_SCOPE','无权使用此查询');
      if (current.denied && (personalRead || path === MATERIAL_FOCUS_PATH && current.code === 'MOBILE_ACCESS_REVOKED'))
        return fail(res,403,'MOBILE_SCOPE_FORBIDDEN','仅限本人电脑销售会话');
      if (current.denied) return fail(res,403,current.code || 'PLUGIN_DENIED','当前登录无销售访问权限');
      if (page && method === 'GET') return redirect(res, '/office-login?next=' + encodeURIComponent(salesWorkbenchPath(params)));
      return fail(res,401,current.code || 'LOGIN_REQUIRED','请先通过公司飞书登录');
    }
    const identity = current.data;
    if (!identity.desktopVerified || !identity.pluginRoles.sales || (route?.mobile && !identity.pcVerified))
      return fail(res,403,readTools ? 'FORBIDDEN_SCOPE' : personalRead ? 'MOBILE_SCOPE_FORBIDDEN' : 'PLUGIN_DENIED','缺少销售入口权限');
    if (req.headers['x-sales-employee-id'] !== undefined && req.headers['x-sales-employee-id'] !== identity.personId)
      return fail(res,403,readTools ? 'FORBIDDEN_SCOPE' : personalRead || path === MATERIAL_FOCUS_PATH ? 'MOBILE_SCOPE_FORBIDDEN' : 'MOBILE_ACCESS_REVOKED','登录员工已变化，请刷新工作台');
    if (checkPilot && !checkPilot(identity)) return;

    if (page && params.get('bind') === '1')
      return redirect(res, '/office-login?step=wecom&next=' + encodeURIComponent(salesWorkbenchPath(params)));
    if (page && path !== '/') return redirect(res,salesWorkbenchPath(params));
    if (file) {
      const [asset,type] = file;
      const name = asset === 'standalone.css' && !ui?.selected(identity,'sales') ? 'standalone-classic.css' : asset;
      const bytes = readFileSync(new URL('../../sales-inbox/web-sales/' + name,import.meta.url));
      res.writeHead(200,{ ...noStore,'content-type':type+'; charset=utf-8','content-security-policy':shellCsp });
      return res.end(method === 'HEAD' ? undefined : bytes);
    }

    const headers = new Headers({ cookie });
    if (bearer) headers.set('authorization',bearer);
    if (writing) headers.set('origin',url.origin);
    for (const key of ['accept','content-type','range','if-none-match','accept-encoding','sec-fetch-dest',
      'sec-fetch-site','content-encoding','x-sales-recording-metadata']) {
      if (req.headers[key]) headers.set(key,req.headers[key]);
    }
    if (binary) {
      const mime = binary.mime(req.headers['content-type']);
      if (!mime) return fail(res,415,'UNSUPPORTED_MEDIA_TYPE',binary.unsupported);
      if (Number(req.headers['content-length']) > binary.limit) {
        await discardRecordingTail(req, res);
        res.shouldKeepAlive = false;
        return fail(res,413,binary.tooLarge,binary.sizeMessage);
      }
      headers.set('content-type',mime);
      if (path === salesCoachScreenshotPath) headers.set('x-sales-employee-id',identity.personId);
    } else if (withBody && !route.upload) {
      const type = req.headers['content-type'] || '';
      if (!(route.screenshot ? /^multipart\/form-data\s*;/i : /^application\/json(?:\s*;|$)/i).test(type))
        return fail(res,415,'INVALID_CONTENT_TYPE','提交格式有误');
      if (route.screenshot && Number(req.headers['content-length']) > DEFAULT_LIMITS.screenshotRequestMaxBytes)
        return fail(res,413,'BODY_TOO_LARGE','截图请求过大');
    }
    const body = writing && (readTools || directives)
      ? await readGatewayBody(req, directives ? BOSS_BRAIN_BODY_LIMIT : READ_TOOL_BODY_LIMIT) : undefined;
    if (body === null) {
      res.shouldKeepAlive = false;
      return fail(res,413,'BODY_TOO_LARGE','提交内容过长');
    }
    // Never pass a Harness service credential or privileged request mode to the business API.
    const signal = binary?.timeout ? AbortSignal.any([controller.signal, AbortSignal.timeout(binary.timeout)]) : controller.signal;
    const send = bytes => forward({ path,access:'team' },new Request(url, {
      method:frame ? 'GET' : method, headers, signal,
      ...(withBody && {body:bytes ?? uploadStream(req),duplex:'half'}),
    }),false);
    const upstream = binary ? await forwardLimitedUpload(req, controller, signal, send, binary.limit)
      : await send(body);
    if (binary && !upstream) {
      res.shouldKeepAlive = false;
      return fail(res,413,binary.tooLarge,binary.sizeMessage);
    }
    if (route.upload && !req.complete) await discardRecordingTail(req, res);
    else if (!req.complete) req.resume();
    if (res.destroyed) {
      await upstream.body?.cancel().catch(() => {});
      return;
    }
    const safe = { ...noStore };
    for (const field of ['content-type','content-security-policy','etag','vary','accept-ranges','content-range',
      'x-customer-read-only','x-customer-can-edit','retry-after']) {
      if (upstream.headers.has(field)) safe[field] = upstream.headers.get(field);
    }
    if (path.startsWith('/sales/team-static/') && upstream.headers.get('content-encoding') === 'gzip')
      safe['content-encoding'] = 'gzip';
    if (!readTools && safe['content-type']?.startsWith('text/event-stream')) {
      safe['x-accel-buffering'] = 'no';
      safe['cache-control'] = 'no-store, no-transform';
    }
    if (frame && upstream.status === 200 && method === 'GET' && safe['content-type']?.startsWith('text/html')) {
      const page = await upstream.text();
      res.writeHead(200,safe);
      return res.end(salesDocument(page,ui?.selected(identity,'sales')));
    }
    res.writeHead(upstream.status,safe);
    if (!upstream.body || method === 'HEAD') {
      await upstream.body?.cancel();
      return res.end();
    }
    if (safe['x-accel-buffering']) res.flushHeaders();
    try { await pipeline(Readable.fromWeb(upstream.body),res); }
    catch (error) {
      // A normal browser cancellation may interrupt an SSE response mid-event.
      if (!controller.signal.aborted || (error.code !== 'ERR_STREAM_PREMATURE_CLOSE' && error.name !== 'AbortError')) throw error;
    }
  };
}
