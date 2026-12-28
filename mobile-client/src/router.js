export const homePath = '/sales/m/';
const routerBase = 'https://mobile.invalid';

export function parseRoute(path) {
  const { pathname, hash } = new URL(path, routerBase);
  if (hash.startsWith('#directives')) {
    return /^(?:\/sales\/m\/?(?:\?[^#]*)?)?#directives(?:\/DIR-[0-9a-f]{24})?$/.test(path)
      ? 'directives' : 'missing';
  }
  if (/^\/sales\/m\/c\/[A-Za-z0-9_.-]{1,128}$/.test(pathname)) return 'customer';
  if (/^\/sales\/m\/c\/[A-Za-z0-9_.-]{1,128}\/handoff$/.test(pathname)) return 'handoff';
  if (/^\/sales\/m\/c\/[A-Za-z0-9_.-]{1,128}\/coach$/.test(pathname)) return 'coach';
  switch (pathname) {
    case '/sales/m':
    case homePath: return 'home';
    case homePath + 'login': return 'login';
    case homePath + 'bind-feishu': return 'bind';
    case homePath + 'moments': return 'moments';
    case homePath + 'sidebar': return 'sidebar';
    case homePath + 'coach': return 'coachHome';
    case homePath + 'redline': return 'redline';
    case homePath + 'boss': return 'boss';
    default: return 'missing';
  }
}

export function returnPath(value) {
  if (typeof value !== 'string' || /[\\\u0000-\u001f]/.test(value) || !/^\/sales\/m(?:\/|[?#]|$)/.test(value)) return homePath;
  const url = new URL(value, routerBase);
  if (url.hash.startsWith('#directives')) return parseRoute(value) === 'directives' ? homePath + url.hash : homePath;
  if (url.pathname === '/sales/m') url.pathname = homePath;
  if (!url.pathname.startsWith(homePath) || ['login', 'bind'].includes(parseRoute(url.pathname))) return homePath;
  // 一次性凭据只用于本次认证，不带入下一轮登录地址。
  for (const key of ['ticket', 'code', 'verify']) if (url.searchParams.has(key)) url.searchParams.delete(key);
  return url.pathname + url.search + url.hash;
}

export function loginPath(next) {
  return homePath + 'login?' + new URLSearchParams({ next: returnPath(next) });
}

export function authStart(provider, value) {
  if (provider === 'bind') return '/sales/m-api/auth/feishu/start?' + new URLSearchParams({ purpose: 'bind', ticket: value });
  const query = new URLSearchParams();
  if (provider === 'feishu') query.set('purpose', 'boss');
  // 统一入口按当前飞书岗位和接待状态分流，保留授权内的客户地址。
  if (provider === 'workbench') query.set('purpose', 'workbench');
  query.set('next', returnPath(value));
  return '/sales/m-api/auth/' + (provider === 'workbench' ? 'feishu' : provider) + '/start?' + query;
}

export function createRouter(render) {
  function navigate(path, replace = false) {
    const from = parseRoute(location.pathname), to = parseRoute(path);
    let state = null;
    if (!replace && from === 'home' && to === 'customer') state = { fromCustomerList: true };
    if (!replace && from === 'customer' && path === location.pathname + '/handoff') state = { fromDraftParent: true };
    if (!replace && from === 'customer' && path === location.pathname + '/coach') state = { fromCustomerDetail: true };
    if (!replace && from === 'home' && to === 'redline') state = { fromRedlineParent: true };
    if (!replace && from === 'home' && to === 'coachHome') state = { fromCoachParent: true };
    if (!replace && (from === 'boss' || from === 'home') && (to === 'boss' || to === 'home' || to === 'customer')) {
      if (from === 'boss' && to !== 'boss') state = { ...(state || {}), fromBoss: true };
    }
    history[replace ? 'replaceState' : 'pushState'](state, '', path);
    render();
  }
  window.addEventListener('popstate', render);
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !/^\/sales\/m(?:\/|$)/.test(url.pathname) || url.pathname.startsWith(homePath + 'assets/')) return;
    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });
  return navigate;
}

/** 飞书或 Lark 客户端内置浏览器：UA 带 `Lark/版本` 或 `Feishu/版本`。 */
export function inFeishuClient(userAgent) {
  return /\b(?:Lark|Feishu)\/\d/i.test(userAgent || '');
}
