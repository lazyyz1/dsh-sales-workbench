(() => {
'use strict';
const errorMessages = Object.freeze({
  UNAUTHORIZED: '请登录后再操作。',
  SESSION_REVOKED: '登录授权已撤销，请重新登录。',
  BINDING_REQUIRED: '请先绑定企业微信。',
  BINDING_UNVERIFIED: '请先用飞书确认绑定身份。',
  BIND_IDENTITY_INVALID: '企业微信身份无效，请重新进入。',
  PAYLOAD_TOO_LARGE: '提交内容过大，请缩小后重试。',
  EXCHANGE_CODE_INVALID: '登录凭证已失效，请重新登录。',
  BIND_TICKET_INVALID: '绑定凭证已失效，请重新从企业微信进入。',
  MOBILE_SESSION_ARGUMENT: '登录参数有误，请重新登录。',
  MOBILE_SESSION_INVALID: '登录已失效，请重新登录。',
  MOBILE_SESSION_EXPIRED: '登录已到期，请重新登录。',
  MOBILE_PERSON_INACTIVE: '员工账号已停用，请联系管理员。',
  MOBILE_SALES_REVOKED: '销售岗位授权已变更，请重新登录。',
  MOBILE_CREDENTIAL_REVOKED: '登录凭证已撤销，请重新登录。',
  MOBILE_BINDING_REVOKED: '企业微信绑定已失效，请重新确认身份。',
  MOBILE_BOARD_FORBIDDEN: '销售看板权限已撤销，请联系管理员。',
  MOBILE_ACCESS_REVOKED: '工作台权限已变更，请重新登录。',
  MOBILE_LOGOUT: '当前账号已退出登录。',
  MOBILE_SESSION_KIND_FORBIDDEN: '当前登录身份不能使用此功能。',
  MOBILE_SCOPE_FORBIDDEN: '请使用企业微信销售账号进入此功能。',
  INVALID_ARGUMENT: '提交内容有误，请检查后重试。',
  CURSOR_INVALID: '分页已失效，请刷新列表。',
  CUSTOMER_NOT_FOUND: '找不到可查看的客户。',
  METHOD_NOT_ALLOWED: '此操作方式不受支持。',
  VERSION_CONFLICT: '数据已更新，请刷新后确认。',
  CRM_NOT_MIGRATED: '客户尚未迁移，请联系管理员。',
  DEAL_REQUIRED: '请先登记成交。',
  DEAL_REQUEST_CONFLICT: '此次登记与已有成交记录不一致，请刷新核对。',
  CONTACT_RESTRICTED: '此客户限制联系，暂时不能安排跟进。',
  NO_SUGGESTION: '当前没有待处理的建议。',
  SUGGESTION_CHANGED: '建议已变化，请刷新后确认。',
  BODY_TOO_LARGE: '提交内容过大，请缩小后重试。',
  NOT_WON: '请先确认客户已成交，再生成交接草稿。',
  FORBIDDEN: '操作权限已变化，请重新确认权限。',
  FORBIDDEN_SCOPE: '当前账号无权处理此记录。',
  WECOM_UPSTREAM_ERROR: '企业微信服务暂不可用，请稍后重试。',
  WECOM_UNCONFIGURED: '企业微信配置不完整，请联系管理员。',
  AI_QUOTA_EXCEEDED: '今天的手机 AI 使用次数已用完。',
  AI_OUTPUT_INVALID: '生成结果未通过校验，请重新生成。',
  AI_UPSTREAM_ERROR: '模型服务暂不可用，请稍后重试。',
  AI_DISABLED: '手机 AI 尚未启用。',
  AI_TIMEOUT: '生成超时，请稍后重试。',
  MODEL_LIMIT: '模型额度已用完。',
  MODEL_PAUSED: '模型服务已暂停，请稍后重试。',
  SCREENSHOT_MISMATCH: '截图与客户名称不一致，请核对。',
  EMPTY_EXTRACTION: '未识别到聊天消息，请选择清晰的截图。',
  RATE_LIMITED: '操作过于频繁，请稍后重试。',
  ALREADY_RESOLVED: '记录已处理，请刷新查看。',
  EVIDENCE_REVOKED: '证据已撤回，请刷新查看。',
  VLM_UNCONFIGURED: '截图识别尚未配置，请联系管理员。',
  VLM_CONFIG_INVALID: '截图识别配置有误，请联系管理员。',
  SANDBOX_BLOCKED: '当前环境禁止模型调用。',
  VLM_UPSTREAM_ERROR: '截图识别服务暂不可用。',
  VLM_TIMEOUT: '截图识别超时，请稍后重试。',
  CLIENT_DISCONNECTED: '连接已中断。',
  BATCH_NOT_CONFIRMED: '请先确认截图与客户匹配。',
  CUSTOMER_ACCESS_REVOKED: '客户访问权限已变更。',
});

const revoked = new Set(['MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED',
  'MOBILE_BINDING_REVOKED', 'MOBILE_BOARD_FORBIDDEN', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT', 'SESSION_REVOKED']);

function invalidatesSession(status, code, path) {
  return (status === 401 && /^MOBILE_SESSION_/.test(code)) || (status === 403 && (revoked.has(code)
    || (code === 'FORBIDDEN' && path.split('?')[0] === '/wecom/jssdk-sign')));
}


class MobileRequestError extends Error {
  constructor(message, code, status = 0, details = null) {
    super(message);
    Object.assign(this, { code, status, details });
  }
}

function createApi({ session, onInvalidSession, fetchImpl = fetch, timeoutMs = 20000 }) {
  return async function request(path, { method = 'GET', json, authenticated = true, signal } = {}) {
    const token = authenticated && session.read()?.token;
    const headers = new Headers({ accept: 'application/json' });
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (json !== undefined) headers.set('content-type', 'application/json');
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
    try {
      const response = await fetchImpl('/sales/m-api' + path, {
        method, headers, body: JSON.stringify(json), signal: controller.signal, redirect: 'error',
      });
      if (response.status === 204) return null;
      const raw = await response.text();
      let data;
      try { data = JSON.parse(raw); } catch {
        if (response.ok) throw new MobileRequestError('服务返回的内容无法读取。', 'INVALID_RESPONSE', response.status);
      }
      if (response.ok) return data;
      const code = data?.code;
      const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '请求失败，请稍后重试。';
      const error = new MobileRequestError(message, code, response.status, data);
      // 旧请求的迟到响应不能注销另一页刚换到的新会话。
      if (authenticated && !controller.signal.aborted && invalidatesSession(response.status, code, path) && session.read()?.token === token) {
        session.clear();
        onInvalidSession(error);
      }
      throw error;
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已离开页面。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('请求超时，请稍后重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接失败，请检查网络后重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  };
}

const sessionKey = 'dsh-sales-m:session';

function createSession(storage, now = Date.now) {
  const clear = () => storage.removeItem(sessionKey);
  function valid(data) {
    return typeof data?.token === 'string' && data.token && Number.isFinite(data.expiresAt) && data.expiresAt > now()
      && ['sales_wecom', 'boss_feishu'].includes(data.sessionKind) && data.person?.id && typeof data.person.name === 'string';
  }
  return {
    clear,
    read() {
      const raw = storage.getItem(sessionKey);
      if (!raw) return null;
      try {
        const data = JSON.parse(raw);
        if (valid(data)) return data;
      } catch { /* 损坏的旧记录也需要重新登录。 */ }
      clear();
      return null;
    },
    save(data) {
      if (!valid(data)) throw new Error('登录结果无效或已到期，请重新登录。');
      const { token, expiresAt, sessionKind, person } = data;
      storage.setItem(sessionKey, JSON.stringify({ token, expiresAt, sessionKind, person: { id: person.id, name: person.name } }));
    },
  };
}

async function exchangeCode({ url, request, session, history, signal }) {
  if (!url.searchParams.has('code')) return false;
  const data = await request('/auth/exchange', {
    method: 'POST', json: { code: url.searchParams.get('code') }, authenticated: false, signal,
  });
  if (signal?.aborted) return false;
  session.save(data);
  url.searchParams.delete('code');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  return true;
}

const homePath = '/sales/m/';
const routerBase = 'https://mobile.invalid';

function parseRoute(path) {
  const { pathname } = new URL(path, routerBase);
  switch (pathname) {
    case '/sales/m':
    case homePath: return 'home';
    case homePath + 'login': return 'login';
    case homePath + 'bind-feishu': return 'bind';
    default: return 'missing';
  }
}

function returnPath(value) {
  if (typeof value !== 'string' || /[\\\u0000-\u001f]/.test(value) || !/^\/sales\/m(?:\/|[?#]|$)/.test(value)) return homePath;
  const url = new URL(value, routerBase);
  if (url.pathname === '/sales/m') url.pathname = homePath;
  if (!url.pathname.startsWith(homePath) || ['login', 'bind'].includes(parseRoute(url.pathname))) return homePath;
  // 一次性凭据只用于本次认证，不带入下一轮登录地址。
  for (const key of ['ticket', 'code']) if (url.searchParams.has(key)) url.searchParams.delete(key);
  return url.pathname + url.search + url.hash;
}

function loginPath(next) {
  return homePath + 'login?' + new URLSearchParams({ next: returnPath(next) });
}

function authStart(provider, value) {
  if (provider === 'bind') return '/sales/m-api/auth/feishu/start?' + new URLSearchParams({ purpose: 'bind', ticket: value });
  const query = new URLSearchParams();
  if (provider === 'feishu') query.set('purpose', 'boss');
  query.set('next', returnPath(value));
  return '/sales/m-api/auth/' + provider + '/start?' + query;
}

function createRouter(render) {
  function navigate(path, replace = false) {
    history[replace ? 'replaceState' : 'pushState'](null, '', path);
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

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function actionLink(text, href, primary = false) {
  const link = element('a', text, primary ? 'action primary' : 'action');
  link.href = href;
  return link;
}

function actionButton(text, onClick) {
  const button = element('button', text, 'action');
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function topBar(title, back) {
  const header = element('header');
  const bar = element('div', undefined, 'top-bar');
  if (back) bar.append(actionButton('返回', back));
  bar.append(element('span', title, 'brand'));
  header.append(bar);
  return header;
}

function emptyState(title, detail) {
  const main = element('main');
  main.append(element('h1', title));
  if (detail) main.append(element('p', detail));
  return main;
}

function loading(text = '加载中…') {
  const state = emptyState(text);
  state.setAttribute('role', 'status');
  state.setAttribute('aria-busy', 'true');
  return state;
}

let toastTimer;
function toast(message) {
  const notice = document.getElementById('notice');
  notice.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { notice.textContent = ''; }, 4500);
}

function bottomBar(...actions) {
  const footer = element('footer');
  const group = element('div', undefined, 'actions');
  group.append(...actions);
  footer.append(group);
  return footer;
}

function confirmDialog(question) {
  const dialog = element('dialog');
  dialog.setAttribute('aria-label', question);
  const cancel = actionButton('取消', () => dialog.close());
  const confirm = actionButton('确认', () => dialog.close('confirm'));
  dialog.append(element('p', question), cancel, confirm);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'confirm');
    }, { once: true });
    dialog.showModal();
  });
}


function startMobile() {
  const app = document.getElementById('app');
  let session;
  try {
    session = createSession(localStorage);
    session.read();
  } catch {
    app.replaceChildren(topBar('销售工作台'), emptyState('无法保存登录状态', '请允许此站点使用浏览器本地存储后刷新。'));
    return;
  }
  const navigate = createRouter(render);
  const currentPath = () => location.pathname + location.search + location.hash;
  const request = createApi({ session, onInvalidSession(error) {
    toast(error.message);
    navigate(loginPath(currentPath()), true);
  } });
  let page;
  let expiryTimer;

  function leave() {
    page?.abort();
    clearTimeout(expiryTimer);
  }
  function show(state, ...actions) {
    app.replaceChildren(topBar('销售工作台'), state);
    if (actions.length) app.append(bottomBar(...actions));
    document.title = (state.querySelector('h1')?.textContent || '首页') + ' · 销售工作台';
  }
  function login(next) {
    const wecom = authStart('wecom', next);
    if (/wxwork/i.test(navigator.userAgent)) {
      show(loading('正在打开企业微信登录…'));
      location.replace(wecom);
    } else {
      show(emptyState('登录销售工作台', '请在企业微信中打开'),
        actionLink('企业微信登录', wecom, true), actionLink('老板用飞书登录', authStart('feishu', next)));
    }
  }
  function bind(ticket) {
    if (!ticket) {
      show(emptyState('缺少绑定凭证', '请重新从企业微信进入。'), actionLink('重新登录', loginPath(homePath), true));
      return;
    }
    show(emptyState('绑定企业微信', '首次使用需要用飞书确认身份，完成后自动绑定企业微信'),
      actionLink('用飞书确认身份', authStart('bind', ticket), true));
  }
  function home(active, signal) {
    const logout = actionButton('退出登录', async () => {
      logout.disabled = true;
      let message;
      try { await request('/auth/logout', { method: 'POST', signal }); }
      catch (error) { message = error.message; }
      if (signal.aborted) return;
      if (session.read()?.token === active.token) session.clear();
      navigate(loginPath(homePath), true);
      if (message) toast('已退出本机，服务端登出未确认。' + message);
    });
    show(emptyState('你好，' + active.person.name,
      active.sessionKind === 'boss_feishu' ? '老板手机端汇总即将上线' : ''), logout);
  }

  async function render() {
    leave();
    page = new AbortController();
    const { signal } = page;
    const url = new URL(location.href);
    try {
      if (url.searchParams.has('code')) {
        show(loading('正在确认登录身份…'));
        await exchangeCode({ url, request, session, history, signal });
        if (signal.aborted) return;
      }
      const route = parseRoute(url.pathname);
      if (route === 'bind') return bind(url.searchParams.get('ticket'));
      if (route === 'missing') return show(emptyState('页面不存在'), actionLink('回到首页', homePath, true));
      const active = session.read();
      if (route === 'login') {
        const next = returnPath(url.searchParams.get('next'));
        if (active) return navigate(next, true);
        return login(next);
      }
      if (!active) return navigate(loginPath(currentPath()), true);
      expiryTimer = setTimeout(render, Math.min(2147483647, Math.max(0, active.expiresAt - Date.now())));
      home(active, signal);
    } catch (error) {
      if (signal.aborted) return;
      // 失败后由用户显式重登，避免重复消费同一个交换码。
      session.clear();
      show(emptyState('登录未完成', error.message), actionButton('重新登录', () => navigate(loginPath(currentPath()), true)));
    }
  }

  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', event => { if (event.persisted) render(); });
  window.addEventListener('storage', event => {
    if ((event.key === sessionKey || event.key === null) && !new URL(location.href).searchParams.has('code')) render();
  });
  render();
}

startMobile();

})();
