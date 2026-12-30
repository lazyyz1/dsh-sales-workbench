import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDist = fileURLToPath(new URL('../../../mobile-client/dist/', import.meta.url));
const prefix = '/sales/m/assets/';
const filename = /^[A-Za-z0-9.-]+$/;
const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const disabled = '<!doctype html><meta charset="utf-8"><title>鑫世界 AI</title>移动工作台尚未启用';
// 与团队网关共用一致的手机页面 CSP，确保企微 JS-SDK 在直出、代理与网关下行为一致。
const mobilePageCsp = "default-src 'self'; script-src 'self' https://wwcdn.weixin.qq.com https://res.wx.qq.com; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; " +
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

function missingAssets(html, assets) {
  const missing = new Set();
  // 扫描构建入口的标签，跳过注释，属性值里的空格和 > 不结束标签。
  const tags = /<!--[\s\S]*?-->|<([a-z][\w:-]*)((?:[^"'><]|"[^"]*"|'[^']*')*)>/gi;
  let match;
  while ((match = tags.exec(html))) {
    const [, tag, attributes] = match;
    const name = tag?.toLowerCase();
    // 脚本和样式正文里的标签字符串不会发起资源请求。
    if (['script', 'style', 'title', 'textarea'].includes(name)) {
      const end = new RegExp('</' + name + '\\s*>', 'ig');
      end.lastIndex = tags.lastIndex;
      tags.lastIndex = end.exec(html) ? end.lastIndex : html.length;
    }
    if (name !== 'script' && name !== 'link') continue;
    const attrs = new Map();
    for (const [, key, double, single, bare] of attributes.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const keyName = key.toLowerCase();
      if (!attrs.has(keyName)) attrs.set(keyName, double ?? single ?? bare ?? '');
    }
    if (name === 'link' && !attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) continue;
    const url = attrs.get(name === 'script' ? 'src' : 'href')?.trim();
    if (!url?.startsWith(prefix)) continue;
    const file = url.slice(prefix.length).split(/[?#]/, 1)[0];
    if (!assets.has(file)) missing.add(file || prefix);
  }
  return [...missing];
}

export function createMobileSpaHandler(dist = defaultDist, logger = console) {
  const assets = new Map();
  let html;
  let index;
  try {
    html = readFileSync(join(dist, 'index.html'));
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
    index = html;
  } catch (error) {
    if (error.code !== 'ENOENT') logger?.warn?.('移动工作台产物加载失败，已降级为未启用：' + error.message);
  }
  if (html) {
    const missing = missingAssets(html.toString('utf8'), assets);
    if (missing.length) {
      logger?.warn?.('移动工作台产物缺少资源，已降级为未启用：' + JSON.stringify(missing));
      index = undefined;
    }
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
