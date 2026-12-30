import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bossBoardApiPaths,
  bossBoardSummaryPath,
  createStandaloneBossBoard,
} from './board.mjs';
import { departmentIdPattern } from './contract.mjs';
import { createHttpDepartmentProvider } from './http-provider.mjs';
import { canActor, createBossBoardRegistry } from './registry.mjs';

const HERE = fileURLToPath(new URL('./', import.meta.url));
export const desktopOriginHeader = 'x-dsh-boss-desktop-origin';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function apiError(error) {
  if (error?.status === 401 || error?.status === 403) {
    return jsonResponse(error.status, { error: error.message || '请重新登录工作台' });
  }
  throw error;
}

function staticAsset(file, contentType) {
  let cached;
  return request => {
    const { mtimeMs, size } = statSync(file);
    if (!cached || cached.mtimeMs !== mtimeMs || cached.size !== size) {
      const body = readFileSync(file);
      const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 16) + '"';
      cached = { body, etag, mtimeMs, size };
    }
    const headers = {
      'content-type': contentType,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      etag: cached.etag,
      vary: 'Accept-Encoding',
    };
    if (request.headers.get('if-none-match') === cached.etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === 'HEAD' ? null : cached.body, { status: 200, headers });
  };
}

export function loadConfiguredHttpDepartments(env = process.env, logger = console) {
  const list = [];
  const rawJson = env.DSH_BOSS_BOARD_DEPARTMENTS_JSON;
  const configFile = env.DSH_BOSS_BOARD_CONFIG ||
    (env.DSH_SALES_LAB_DATA ? join(env.DSH_SALES_LAB_DATA, 'boss-board-departments.json') : '');
  let entries = [];
  try {
    if (rawJson) entries = JSON.parse(rawJson);
    else if (configFile && existsSync(configFile)) entries = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch (error) {
    logger.warn?.('[boss-board] 无法解析部门配置', error?.name || 'Error');
  }
  if (!Array.isArray(entries)) return list;
  for (const item of entries) {
    try {
      const privateKey = item.privateKey || (item.privateKeyEnv ? env[item.privateKeyEnv] : undefined);
      if (!privateKey) continue;
      const pulse = item.source === 'work-pulse' || item.id === 'work-pulse';
      if (pulse && !['work-pulse', 'am', 'production'].includes(item.id)) throw new Error('Invalid Work Pulse department');
      const provider = createHttpDepartmentProvider({ ...item, privateKey, ...(pulse && { revision: '1.1' }) }, { logger });
      list.push(pulse ? { ...provider, source: 'work-pulse' } : provider);
    } catch {
      const id = item?.id;
      logger.warn?.('[boss-board] 跳过无效部门配置', typeof id === 'string' && departmentIdPattern.test(id) ? id : '');
    }
  }
  return list;
}

export function createBossBoardPluginService({ getHost = () => null, httpProviders = [], now = Date.now } = {}) {
  const registry = createBossBoardRegistry({
    providers: [
      {
        id: 'sales',
        name: '销售',
        order: 10,
        permission: 'sales:board:read',
        transport: 'bridge',
        revision: '1.1',
        async read(query, _signal, actor) {
          const host = getHost();
          if (!host?.readSalesBoard) return { status: 'unconfigured' };
          return await host.readSalesBoard(query, actor);
        },
      },
      ...httpProviders,
    ],
    now,
  });
  const configured = new Set(httpProviders.filter(provider => provider.source !== 'work-pulse').map(provider => provider.id));
  let hostProviders = [];
  let currentHost;
  function getRegistry() {
    const host = getHost();
    if (host !== currentHost) {
      for (const dispose of hostProviders) dispose();
      hostProviders = (host?.departments || []).filter(provider => !configured.has(provider.id)).map(registry.register);
      currentHost = host;
    }
    return registry;
  }

  const board = createStandaloneBossBoard({
    registry: getRegistry,
    profile: () => getHost()?.profile?.() || { timezone: 'Asia/Shanghai' },
    people: () => getHost()?.people?.() || [],
    now,
  });

  const staticFiles = new Map([
    ['/boss-board-static/boss-board.js', staticAsset(join(HERE, 'client.js'), 'text/javascript; charset=utf-8')],
    ['/boss-board-static/web-entry.js', staticAsset(join(HERE, 'web-entry.js'), 'text/javascript; charset=utf-8')],
  ]);

  async function handleApi(request, actor) {
    if (!actor) {
      return jsonResponse(401, {
        code: 'LOGIN_REQUIRED',
        error: '请先使用公司飞书账号登录',
        hint: '登录后系统将按你的工作台角色自动匹配可查看的看板内容。',
        loginHref: '/office-login?next=%2Fboss-board',
      });
    }
    return board(request, actor).catch(apiError);
  }

  async function handleWeb(request, { isHarnessManager = false, desktopOriginVerified = false } = {}) {
    const url = new URL(request.url);
    if (staticFiles.has(url.pathname)) {
      if (!['GET', 'HEAD'].includes(request.method)) return jsonResponse(405, { error: '操作方式不支持' });
      return staticFiles.get(url.pathname)(request);
    }
    if (url.pathname !== '/boss-board' && url.pathname !== bossBoardSummaryPath &&
        !bossBoardApiPaths.includes(url.pathname)) return jsonResponse(404, { error: '找不到此操作' });
    const host = getHost();
    if (!host || (isHarnessManager && !host.resolveTeamActor)) return jsonResponse(503, { status: 'unconfigured', error: '老板看板服务尚未连接' });
    // All transports, including Harness, must resolve the current employee before accessing the board.
    // Only the authenticated adapter can supply the option. Never forward a browser assertion.
    const headers = new Headers();
    for (const key of ['cookie', 'authorization']) {
      if (request.headers.has(key)) headers.set(key, request.headers.get(key));
    }
    desktopOriginVerified = desktopOriginVerified === true && Boolean(headers.get('cookie')) && !headers.has('authorization');
    request = new Request(request.url, { method: request.method, headers, signal: request.signal });
    let actor;
    try { actor = await host.resolveTeamActor?.(request, { desktopOriginVerified }); }
    catch (error) { return apiError(error); }
    if (actor instanceof Response) return actor;
    if (!actor) return handleApi(request, null);
    if (url.pathname === '/boss-board') {
      if (!['GET', 'HEAD'].includes(request.method)) return jsonResponse(405, { error: '操作方式不支持' });
      if (!canActor(actor, 'boss:board')) return jsonResponse(403, { error: '没有老板看板权限' });
      const html = readFileSync(join(HERE, 'web.html'), 'utf8');
      const headers = {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'",
      };
      return new Response(request.method === 'HEAD' ? null : html, { status: 200, headers });
    }
    return handleApi(request, actor);
  }

  return { registry, board, handleApi, handleWeb };
}

export { jsonResponse };
