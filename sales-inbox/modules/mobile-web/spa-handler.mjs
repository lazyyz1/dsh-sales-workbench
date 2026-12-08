import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDist = fileURLToPath(new URL('../../../mobile-client/dist/', import.meta.url));
const prefix = '/sales/m/assets/';
const filename = /^[A-Za-z0-9.-]+$/;
const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const disabled = '<!doctype html><meta charset="utf-8"><title>销售工作台</title>移动工作台尚未启用';
// 与团队网关共用一致的手机页面 CSP，确保企微 JS-SDK 在直出、代理与网关下行为一致。
const mobilePageCsp = "default-src 'self'; script-src 'self' https://wwcdn.weixin.qq.com https://res.wx.qq.com; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; " +
  "base-uri 'none'; object-src 'none'; frame-ancestors 'none'";
const pageHeaders = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
  'referrer-policy': 'no-referrer', 'content-security-policy': mobilePageCsp,
};

export function safeMobilePagePath(path) {
  // 在 URL 归一化前检查原始路径，嵌套编码也不能变成路径分隔符。
  let decoded = path;
  while (true) {
    if (decoded.includes('..') || /\\|%2f|%5c/i.test(decoded)) return false;
    if (!/%[\da-f]{2}/i.test(decoded)) return true;
    try { decoded = decodeURIComponent(decoded); } catch { return false; }
  }
}

export function createMobileSpaHandler(dist = defaultDist, logger = console) {
  const assets = new Map();
  let index;
  try {
    const directory = join(dist, 'assets');
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      const type = types[extname(file.name)];
      if (!file.isFile() || !type || !filename.test(file.name) || file.name.includes('..')) continue;
      const body = readFileSync(join(directory, file.name));
      // 网关可压缩同一文件，两种编码使用同一弱验证器。
      const tag = 'W/"' + createHash('sha256').update(body).digest('hex') + '"';
      assets.set(file.name, { body, tag, headers: {
        'content-type': type, 'cache-control': 'public, max-age=31536000, immutable',
        etag: tag, vary: 'Accept-Encoding',
      } });
    }
    const html = readFileSync(join(dist, 'index.html'));
    const refs = [...html.toString('utf8').matchAll(/\/sales\/m\/assets\/([A-Za-z0-9.-]+)/g)].map(match => match[1]);
    if (refs.length && refs.every(ref => assets.has(ref))) index = html;
    else if (refs.length) logger?.warn?.('移动工作台静态资源不完整，已降级为未启用');
  } catch (error) {
    if (error.code !== 'ENOENT') logger?.warn?.('移动工作台产物加载失败，已降级为未启用：' + error.message);
  }
  return request => {
    const path = request.url.replace(/^[\w+.-]+:\/\/[^/?#]*/, '').split(/[?#]/, 1)[0];
    const miss = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
    if (!safeMobilePagePath(path) || !(path === '/sales/m' || path.startsWith('/sales/m/'))) return miss();
    const head = request.method === 'HEAD';
    if (!head && request.method !== 'GET') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } });
    }
    if (!index) return new Response(head ? null : disabled, { status: 503, headers: pageHeaders });
    if (path === '/sales/m/assets' || path.startsWith(prefix)) {
      const asset = assets.get(path.slice(prefix.length));
      if (!asset) return miss();
      const tags = (request.headers.get('if-none-match') || '').split(',').map(value => value.trim());
      const matched = tags.includes('*') || tags.includes(asset.tag) || tags.includes(asset.tag.slice(2));
      return new Response(head || matched ? null : asset.body, { status: matched ? 304 : 200, headers: asset.headers });
    }
    return new Response(head ? null : index, { headers: pageHeaders });
  };
}
