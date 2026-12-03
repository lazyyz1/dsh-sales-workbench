import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { WORK_PULSE_API_PREFIX, WORK_PULSE_AUTH_PREFIX } from './contracts/protocol.mjs';

export const name = 'dsh-work-pulse';
export const inject = ['webServer'];

const assets = new Map([
  ['/work-pulse/client.js', './client.js'],
  ['/work-pulse/static/react.js', './client-src/vendor/react.production.min.js'],
  ['/work-pulse/static/react-dom.js', './client-src/vendor/react-dom.production.min.js'],
  ['/work-pulse/static/boot.js', './client-src/standalone.js'],
]);
const shell = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>工作脉搏</title>
<style>body{margin:0;background:#f7f8fa}#wp-app>p{padding:30px;font:16px system-ui;color:#496254}</style>
<script defer src="/work-pulse/static/react.js"></script><script defer src="/work-pulse/static/react-dom.js"></script>
<script defer src="/work-pulse/static/boot.js"></script><script defer src="/work-pulse/client.js"></script>
</head><body><div id="wp-app"><p>正在打开工作脉搏…</p></div></body></html>`;

const cookieName = /^(wp_|work_pulse_)[\w-]+=/;
function send(res, status, type, body, method) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(method === 'HEAD' ? undefined : body);
}

export function createWorkPulseHandler({ coreUrl = process.env.WORK_PULSE_CORE_URL } = {}) {
  const core = coreUrl && new URL(coreUrl);
  if (core && (!['http:', 'https:'].includes(core.protocol) || core.href !== core.origin + '/')) {
    throw new Error('WORK_PULSE_CORE_URL must be an HTTP(S) origin');
  }
  return async (req, res) => {
    const path = req.url.split('?')[0];
    const json = (status, error) => send(res, status, 'application/json; charset=utf-8', JSON.stringify({ error }), req.method);
    if (path === '/work-pulse' || path === '/work-pulse/' || assets.has(path)) {
      if (!['GET', 'HEAD'].includes(req.method)) return json(405, '请求方式不支持');
      if (!assets.has(path)) return send(res, 200, 'text/html; charset=utf-8', shell, req.method);
      try {
        const body = await readFile(new URL(assets.get(path), import.meta.url));
        return send(res, 200, 'text/javascript; charset=utf-8', body, req.method);
      } catch { return json(503, '前端文件暂不可用'); }
    }
    const auth = [WORK_PULSE_AUTH_PREFIX + '/start', WORK_PULSE_AUTH_PREFIX + '/callback'].includes(path);
    if ((!auth && !path.startsWith(WORK_PULSE_API_PREFIX + '/')) ||
        path.split('/').some(part => part === '.' || part === '..') || /[%\\#]/.test(path)) return json(404, '未找到页面');
    if (auth && req.method !== 'GET') return json(405, '请求方式不支持');
    if (!core) return json(503, '尚未连接工作脉搏核心服务');
    if (!['GET', 'HEAD'].includes(req.method) && (req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && URL.parse(req.headers.origin)?.host !== req.headers.host))) return json(403, '请求来源无效');
    const headers = { host: req.headers.host };
    for (const key of ['accept', 'content-type', 'content-length', 'if-match', 'origin', 'sec-fetch-site', 'x-csrf-token']) {
      if (req.headers[key]) headers[key] = req.headers[key];
    }
    const cookie = String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => cookieName.test(s)).join('; ');
    if (cookie) headers.cookie = cookie;
    const transport = core.protocol === 'https:' ? https : http;
    const upstream = transport.request(new URL(req.url, core), { method: req.method, headers }, response => {
      const out = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
      for (const key of ['content-type', 'etag', 'retry-after', 'location']) if (response.headers[key]) out[key] = response.headers[key];
      const cookies = response.headers['set-cookie']?.filter(s => cookieName.test(s));
      if (cookies?.length) out['set-cookie'] = cookies;
      res.writeHead(response.statusCode, out);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(150000, () => upstream.destroy());
    upstream.on('error', () => { if (!res.destroyed && !res.headersSent) json(502, '工作脉搏核心服务暂不可用'); else res.destroy(); });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  };
}

export function apply(ctx) {
  const handler = createWorkPulseHandler();
  ctx.effect(() => {
    const routes = [
      ...['/work-pulse', '/work-pulse/', ...assets.keys()].map(path => ({ kind: 'exact', path })),
      { kind: 'prefix', path: WORK_PULSE_API_PREFIX }, { kind: 'prefix', path: WORK_PULSE_AUTH_PREFIX },
    ];
    // The public shell starts OAuth. Core authenticates every browser API request with its own session.
    const disposers = routes.map(spec => ctx.webServer.register({ ...spec, auth: 'anonymous', handler }));
    return () => disposers.forEach(dispose => dispose());
  });
}
