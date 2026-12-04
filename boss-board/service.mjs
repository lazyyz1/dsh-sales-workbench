import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bossBoardApiPaths,
  createStandaloneBossBoard,
} from './board.mjs';
import { createHttpDepartmentProvider } from './http-provider.mjs';
import { createBossBoardRegistry } from './registry.mjs';

const HERE = fileURLToPath(new URL('./', import.meta.url));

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
    logger.warn?.('[boss-board] 无法解析部门配置:', error.message);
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
    } catch (error) {
      logger.warn?.('[boss-board] 跳过无效部门配置:', item?.id, error.message);
    }
  }
  return list;
}

export function createBossBoardPluginService({ getHost = () => null, httpProviders = [], now = Date.now, env = process.env } = {}) {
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

  async function handleWeb(request, { isHarnessManager = false, remoteAddress } = {}) {
    const url = new URL(request.url);
    if (url.pathname === '/boss-board') {
      if (!['GET', 'HEAD'].includes(request.method)) return jsonResponse(405, { error: '操作方式不支持' });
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
    if (staticFiles.has(url.pathname)) {
      if (!['GET', 'HEAD'].includes(request.method)) return jsonResponse(405, { error: '操作方式不支持' });
      return staticFiles.get(url.pathname)(request);
    }
    if (bossBoardApiPaths.includes(url.pathname)) {
      const host = getHost();
      if (!host) return jsonResponse(503, { status: 'unconfigured', error: '老板看板服务尚未连接' });
      const devOpen = env?.DSH_BOSS_BOARD_DEV_OPEN === '1' &&
        ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress) &&
        !request.headers.has('x-forwarded-for') && !request.headers.has('x-sales-proxy-auth') &&
        !env?.DSH_SALES_CORE_CONFIG &&
        env?.DSH_SALES_CLOUD !== '1';
      let actor = null;
      // Harness 令牌不再直接等于老板身份：不是销售超级管理员登录时，按浏览器里的飞书身份和权限看
      const manager = isHarnessManager && !(await host.harnessAdminRejection?.(request));
      if (manager || devOpen) {
        actor = host.harnessBossActor?.();
        if (!actor) return jsonResponse(503, { status: 'unconfigured', error: '老板看板身份服务尚未连接' });
      } else if (host?.resolveTeamActor) {
        let resolved;
        try { resolved = await host.resolveTeamActor(request); }
        catch (error) { return apiError(error); }
        if (resolved instanceof Response) return resolved;
        actor = resolved;
      }
      return await handleApi(request, actor);
    }
    return jsonResponse(404, { error: '找不到此操作' });
  }

  return { registry, board, handleApi, handleWeb };
}

export { jsonResponse };
