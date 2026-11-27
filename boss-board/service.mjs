import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bossBoardDepartmentsApiPath,
  bossBoardSalesApiPath,
  bossBoardViewApiPath,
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

function staticAsset(file, contentType) {
  let cached;
  return request => {
    const body = readFileSync(file);
    const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 16) + '"';
    cached = { body, etag };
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
      list.push(createHttpDepartmentProvider({ ...item, privateKey }, { logger }));
    } catch (error) {
      logger.warn?.('[boss-board] 跳过无效部门配置:', item?.id, error.message);
    }
  }
  return list;
}

export function createBossBoardPluginService({ getHost = () => null, httpProviders = [], now = Date.now, logger = console } = {}) {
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

  const board = createStandaloneBossBoard({
    registry: () => registry,
    profile: () => getHost()?.profile?.() || { timezone: 'Asia/Shanghai' },
    people: () => getHost()?.people?.() || [],
    now,
  });

  const staticFiles = new Map([
    ['/boss-board-static/boss-board.js', staticAsset(join(HERE, 'client.js'), 'text/javascript; charset=utf-8')],
    ['/boss-board-static/web-entry.js', staticAsset(join(HERE, 'web-entry.js'), 'text/javascript; charset=utf-8')],
  ]);

  async function handleApi(request, actor) {
    if (!actor) return jsonResponse(401, { error: '请先登录工作台' });
    return await board(request, actor);
  }

  async function handleWeb(request, { isHarnessManager = false } = {}) {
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
    if ([bossBoardViewApiPath, bossBoardDepartmentsApiPath, bossBoardSalesApiPath].includes(url.pathname)) {
      const host = getHost();
      if (!host) return jsonResponse(503, { status: 'unconfigured', error: '老板看板服务尚未连接' });
      let actor = null;
      if (isHarnessManager) {
        actor = host.harnessBossActor?.();
        if (!actor) return jsonResponse(503, { status: 'unconfigured', error: '老板看板身份服务尚未连接' });
      } else if (host?.resolveTeamActor) {
        const resolved = await host.resolveTeamActor(request);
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
