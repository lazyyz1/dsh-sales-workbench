import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RequestError } from './request-error.mjs';
import { isR4Endpoint } from './r4-routes.mjs';
import { readBody, reply, staticAsset } from './http.mjs';
import { publicHttpsOrigin, requestPeer, sanitizedHeaders, withRequestPeer, wecomReturnCsp, workbenchCsp } from './trusted-web.mjs';
import { recordingPath, recordingUploadPath, recordingMediaPath } from '../recording-media.mjs';
import { collectorDeviceProtocolVersion } from '../collector/protocol.mjs';

const recordingRoutes = new Map([
  [recordingPath, ['GET', 'POST']], [recordingUploadPath, ['POST']], [recordingMediaPath, ['GET', 'HEAD']],
]);

import { hostArchiveDisabled } from './runtime-capabilities.mjs';

export function salesWorkbenchPath(searchParams) {
  const setup = searchParams.get('setup') === '1' || searchParams.get('sales-entry') === 'setup';
  const params = new URLSearchParams({ 'sales-entry': setup ? 'setup' : 'workbench' });
  for (const key of ['customer', 'quality', 'collectorPair', 'collector', 'connect', 'bind', 'device', 'firstResponse', 'followupRound']) {
    if (searchParams.has(key)) params.set(key, searchParams.get(key));
  }
  return '/?' + params;
}

export function harnessTeamRedirect(request) {
  const { pathname, searchParams } = new URL(request.url);
  if (request.method !== 'GET' || pathname !== '/sales/team' || request.headers.get('sec-fetch-dest') !== 'document') return;
  return new Response(null, { status: 302, headers: { Location: salesWorkbenchPath(searchParams), 'Cache-Control': 'no-store' } });
}

export function createTeamRoutes({ home: HERE, salesTeam, wecomLogin, desktopOnboarding, hostArchiveCollection = true, harnessEntry, workbenchOrigin, callbackUrl }) {
  const teamAssets = new Map([
    ['/sales/team', ['sales-team.html', 'text/html; charset=utf-8']],
    ['/sales/team-static/sales-team.js', ['sales-team.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workbench.js', ['client.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/sales-team-renderer.js', ['wwwroot/sales-team-renderer.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.js', ['workspace.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.css', ['workspace.css', 'text/css; charset=utf-8']],
  ]);
  const staticHandlers = new Map([...teamAssets].filter(([path]) => path.startsWith('/sales/team-static/'))
    .map(([path, [file, type]]) => [path, staticAsset(join(HERE, file), type)]));
  async function handleSalesTeam(request) {
    const url = new URL(request.url);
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
    if (!/^\/sales\/team-api\/(feishu-start|feishu-poll|wecom-status|wecom-connection|wecom-start|wecom-confirm|wecom-members|wecom-select|logout|view-mode|customers|knowledge|daily|chat|followup|followup-settings|followup-location|local-wecom|local-wecom-onboarding|customer-claims|first-response|followup-response|notification-status|notify-settings|collection-status|people|collector|collector-device|boss-board|boss-board-sales)$/.test(url.pathname)) {
      throw new RequestError(404, '找不到此操作');
    }
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    const headers = sanitizedHeaders(request.headers);
    const forwarded = withRequestPeer(new Request(url, {
      method: request.method, headers,
      ...(request.method === 'POST' ? { body: JSON.stringify(await readBody(request,
        /\/(chat|collector-device|customer-claims|local-wecom(?:-onboarding)?)$/.test(url.pathname) ? 64000 : 8192)) } : {}),
    }), requestPeer(request));
    const result = await salesTeam(forwarded);
    result.headers.set('X-Content-Type-Options', 'nosniff');
    result.headers.set('Referrer-Policy', 'no-referrer');
    result.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
    return result;
  }

  async function handleHostWeComOnboarding(request) {
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    if (!hostArchiveCollection) return reply(409, hostArchiveDisabled);
    const base = new URL(request.url).origin;
    const headers = new Headers(request.headers);
    const access = await salesTeam(new Request(base + '/sales/team-api/customers?view=bootstrap', { headers }));
    const account = await access.json();
    if (access.ok && account.wecomSetup && !account.wecomSetup.linked) {
      return reply(409, { error: '请先绑定企业微信', code: 'WECOM_BINDING_REQUIRED' });
    }
    if (!access.ok || account.person?.role !== 'sales') {
      return reply(access.ok ? 403 : access.status, access.ok ? { error: '请使用销售账号登录公司飞书' } : account);
    }
    const args = request.method === 'POST' ? await readBody(request, 64000) : {};
    const callTeam = async payload => {
      const result = await salesTeam(new Request(base + '/sales/team-api/local-wecom-onboarding?collectorPolicyVersion=' + collectorDeviceProtocolVersion, payload
        ? { method: 'POST', headers: { cookie: headers.get('cookie') || '', origin: base, 'content-type': 'application/json' },
          body: JSON.stringify(payload) }
        : { headers }));
      const data = await result.json();
      if (!result.ok) throw new RequestError(result.status, data.error, { code: data.code });
      return data;
    };
    const data = await desktopOnboarding({ account, command: args.command || 'status', params: args, callTeam });
    return reply(200, data);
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

  return { handleSalesTeam, receiveWecomLogin, handleHostWeComOnboarding };
}
