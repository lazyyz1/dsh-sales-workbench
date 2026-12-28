import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RequestError } from './request-error.mjs';
import { disabledCollectorPaths, disabledCollectorReply } from './disabled-collector.mjs';
import { isR4Endpoint } from './r4-routes.mjs';
import { readBody, reply, staticAsset } from './http.mjs';
import { publicHttpsOrigin, requestPeer, sanitizedHeaders, withRequestPeer, wecomReturnCsp, workbenchCsp } from './trusted-web.mjs';
import { recordingPath, recordingUploadPath, recordingMediaPath } from '../recording-media.mjs';

const recordingRoutes = new Map([
  [recordingPath, ['GET', 'POST']], [recordingUploadPath, ['POST']], [recordingMediaPath, ['GET', 'HEAD']],
]);


export function directiveParam(params) {
  const values = params.getAll('directive');
  return values.length === 1 && /^DIR-[0-9a-f]{24}$/.test(values[0]) ? values[0] : null;
}

export function salesWorkbenchPath(searchParams) {
  const directive = directiveParam(searchParams);
  if (directive) return '/?sales-entry=workbench&directive=' + directive;
  const setup = searchParams.get('setup') === '1' || searchParams.get('sales-entry') === 'setup';
  const params = new URLSearchParams({ 'sales-entry': setup ? 'setup' : 'workbench' });
  for (const key of ['customer', 'quality', 'bind']) {
    if (searchParams.has(key)) params.set(key, searchParams.get(key));
  }
  return '/?' + params;
}

export function harnessTeamRedirect(request) {
  const { pathname, searchParams } = new URL(request.url);
  if (request.method !== 'GET' || pathname !== '/sales/team' || request.headers.get('sec-fetch-dest') !== 'document') return;
  return new Response(null, { status: 302, headers: { Location: salesWorkbenchPath(searchParams), 'Cache-Control': 'no-store' } });
}

export function createTeamRoutes({ home: HERE, salesTeam, wecomLogin, harnessEntry, workbenchOrigin, callbackUrl }) {
  const teamAssets = new Map([
    ['/sales/team', ['sales-team.html', 'text/html; charset=utf-8']],
    ['/sales/team-static/sales-team.js', ['sales-team.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/recording-worker.js', ['wwwroot/recording-worker.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/mediabunny-1.66.8.js', ['wwwroot/mediabunny-1.66.8.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workbench.js', ['client.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/sales-team-renderer.js', ['wwwroot/sales-team-renderer.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.js', ['workspace.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.css', ['workspace.css', 'text/css; charset=utf-8']],
  ]);
  const staticHandlers = new Map([...teamAssets].filter(([path]) => path.startsWith('/sales/team-static/'))
    .map(([path, [file, type]]) => [path, staticAsset(join(HERE, file), type)]));
  async function handleSalesTeam(request) {
    const url = new URL(request.url);
    if (disabledCollectorPaths.team.includes(url.pathname)) return disabledCollectorReply(request);
    const recordingMethods = recordingRoutes.get(url.pathname);
    if (recordingMethods) {
      if (!recordingMethods.includes(request.method)) throw new RequestError(405, '操作方式不支持');
      return salesTeam(request);
    }
    const asset = teamAssets.get(url.pathname);
    if (['GET', 'HEAD'].includes(request.method) && staticHandlers.has(url.pathname)) {
      return staticHandlers.get(url.pathname)(request);
    }
    if (request.method === 'GET' && asset) {
      const redirect = harnessEntry && harnessTeamRedirect(request);
      if (redirect) return redirect;
      const result = reply(200, readFileSync(join(HERE, asset[0]), 'utf8'), asset[1]);
      if (url.pathname === '/sales/team') result.headers.set('Content-Security-Policy',
        workbenchCsp(URL.parse(callbackUrl() || '')?.origin, "'self'"));
      return result;
    }
    const isR4 = url.pathname.startsWith('/sales/team-api/') && !url.pathname.slice('/sales/team-api/'.length).includes('/') && isR4Endpoint(url.pathname.split('/').at(-1));
    if (isR4 || url.pathname === '/sales/team-api/pc-mobile-session') {
      return salesTeam(withRequestPeer(new Request(request, { headers: sanitizedHeaders(request.headers) }), requestPeer(request)));
    }
    if (!/^\/sales\/team-api\/(feishu-start|feishu-poll|wecom-status|wecom-connection|wecom-start|wecom-confirm|wecom-members|wecom-select|logout|view-mode|customers|knowledge|daily|chat|followup|followup-settings|followup-location|notification-status|notify-settings|people|boss-board|boss-board-sales)$/.test(url.pathname)) {
      throw new RequestError(404, '找不到此操作');
    }
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    const headers = sanitizedHeaders(request.headers);
    const forwarded = withRequestPeer(new Request(url, {
      method: request.method, headers,
      ...(request.method === 'POST' ? { body: JSON.stringify(await readBody(request,
        url.pathname.endsWith('/chat') ? 64000 : 8192)) } : {}),
    }), requestPeer(request));
    const result = await salesTeam(forwarded);
    result.headers.set('X-Content-Type-Options', 'nosniff');
    result.headers.set('Referrer-Policy', 'no-referrer');
    result.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
    return result;
  }

  async function receiveWecomLogin(request) {
    if (request.method !== 'GET') throw new RequestError(405, '操作方式不支持');
    const url = new URL(request.url);
    const trustedCallback = URL.parse(callbackUrl() || '');
    const parent = publicHttpsOrigin(workbenchOrigin());
    const host = request.headers.get('host');
    const origin = request.headers.get('origin');
    if (url.pathname !== '/sales/wecom-return' || url.origin !== (trustedCallback?.origin ?? parent) ||
        (host != null && host !== url.host) || (origin != null && origin !== url.origin && origin !== parent)) {
      return reply(403, { error: '企微回调地址或来源无效' });
    }
    const check = !url.search;
    const office = !check && await wecomLogin.officeCallback?.(url);
    if (office) return office;
    const accepted = !check && await wecomLogin.complete(url);
    const headers = {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': wecomReturnCsp(url.origin, parent), 'X-Content-Type-Options': 'nosniff',
    };
    return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>企业微信登录</title><p>' +
      (check ? '销售工作台的企业微信回调地址已连通。' :
        accepted ? '企业微信身份已核验。请返回销售工作台确认账号。' : '授权未完成或已过期。请返回销售工作台重新扫码。') + '</p></html>',
      { status: check || accepted ? 200 : 400, headers });
  }

  return { handleSalesTeam, receiveWecomLogin, handleHostWeComOnboarding: request => disabledCollectorReply(request, 64000) };
}
