import { readFileSync } from 'node:fs';
import { summaryBoard, bossBoardSummaryPath as api } from '../../boss-board/summary.mjs';

const page = '/boss-board';
const files = new Map([
  [page, ['web-summary.html','text/html']],
  ['/boss-board-static/summary.js', ['web-src/summary.js','text/javascript']],
  ['/boss-board-static/summary.css', ['web-src/summary.css','text/css']],
]);

export function summaryRoute(path) {
  return path === api || files.has(path);
}

const headers = {
  'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer', 'cross-origin-resource-policy':'same-origin',
  'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
};

// Only the company cookie crosses to Core. Never use a cached office session for this view.
export async function serveSummary(req, res, { url, cookie, checkCoreSession, coreUrl, coreProxyToken, fetchImpl, verifiedSession, ui }) {
  const { pathname, searchParams } = url;
  const fail = (status, message) => {
    res.writeHead(status, { ...headers, 'content-type':'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error:message }));
  };
  if (req.method !== 'GET' && !(req.method === 'HEAD' && files.has(pathname))) return fail(405,'仅支持只读访问');
  if (pathname === api && ([...searchParams.keys()].some(key => key !== 'range') ||
      searchParams.getAll('range').length > 1 ||
      !['today','week','month'].includes(searchParams.get('range') ?? 'today'))) return fail(400,'请选择今天、本周或本月');
  if (res.destroyed) return;
  const controller = new AbortController();
  res.once('close', () => { if (!res.writableFinished) controller.abort(); });
  const session = verifiedSession ?? (cookie ? await checkCoreSession(cookie, { signal: controller.signal }) : { status:'invalid' });
  if (res.destroyed) return;
  if (session.status === 'unavailable') return fail(503,'暂时无法核对看板权限，请稍后重试');
  if (session.status !== 'ok') {
    if (pathname === page && req.method === 'GET') {
      const next = page + (['today','week','month'].includes(searchParams.get('range')) ? '?range=' + searchParams.get('range') : '');
      res.writeHead(302, { ...headers, location:'/office-login?next=' + encodeURIComponent(next) });
      return res.end();
    }
    return fail(401, '请先用公司飞书登录');
  }
  // The existing restricted HR view continues via its own original route.
  if (pathname === page && session.data.pluginRoles.boss === 'hr') return 'hr';
  if (session.data.pluginRoles.boss !== 'boss' || session.data.explicitBoard !== true)
    return fail(403,'没有独立老板看板权限');
  if (files.has(pathname)) {
    const [asset,type] = files.get(pathname);
    const file = asset === 'web-src/summary.css' && !ui?.selected(session.data,'boss')
      ? 'web-src/summary-classic.css' : asset;
    const bytes = readFileSync(new URL('../../boss-board/' + file, import.meta.url));
    res.writeHead(200,{ ...headers, 'content-type':type + '; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : bytes);
  }
  const target = new URL('/internal/boss-board/summary', coreUrl);
  target.searchParams.set('range',searchParams.get('range') ?? 'today');
  try {
    const response = await fetchImpl(target,{ headers:{ cookie, authorization:'Bearer ' + coreProxyToken },
      signal:AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]), redirect:'error' });
    if (!response.ok) {
      await response.body?.cancel?.();
      if (response.status === 401 || response.status === 403) return fail(response.status,'看板权限已变化');
      return fail(503,'看板汇总暂不可用');
    }
    const board = await response.json();
    if (board.boardSummaryOnly !== true || board.range !== target.searchParams.get('range') ||
        !Array.isArray(board.departments)) return fail(503,'汇总数据格式不匹配');
    const result = summaryBoard(board, board.departments);
    res.writeHead(200,{...headers,'content-type':'application/json; charset=utf-8'});
    return res.end(JSON.stringify(result));
  } catch {
    if (res.destroyed) return;
    return fail(503,'看板汇总暂不可用');
  }
}
