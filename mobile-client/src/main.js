import { createApi, createEventStream } from './api.js';
import { createSession, exchangeCode, sessionKey } from './session.js';
import { authStart, createRouter, homePath, loginPath, parseRoute, returnPath } from './router.js';
import { actionButton, actionLink, bottomBar, emptyState, loading, toast, topBar } from './ui.js';
import { customersPage } from './pages/customers.js';
import { customerPage } from './pages/customer.js';
import { handoffPage } from './pages/handoff.js';
import { momentsPage } from './pages/moments.js';
import { sidebarPage } from './pages/sidebar.js';
import { bossPage } from './pages/boss.js';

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
  function onInvalidSession(error) {
    toast(error.message);
    navigate(loginPath(currentPath()), true);
  }
  const request = createApi({ session, onInvalidSession });
  const openStream = createEventStream({ session, onInvalidSession });
  const bossRequest = createApi({ session, onInvalidSession, base: '/api/boss-board/v1', revokeOn401: true });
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
  function home(active, signal, route, url) {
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
    logout.classList.add('quiet');
    if (active.sessionKind === 'boss_feishu') {
      if (route !== 'home') return navigate(homePath, true);
      return bossPage({ bossRequest, person: active.person, signal, show, navigate, logout });
    }
    if (route === 'sidebar') return sidebarPage({ request, openStream, signal, show, url });
    if (route === 'coach') {
      // 客户详情进入的 AI 军师：按客户 ID 定位，不依赖企微聊天工具栏。
      const parent = url.pathname.slice(0, -'/coach'.length);
      const back = () => history.state?.fromCustomerDetail ? history.back() : navigate(parent, true);
      return sidebarPage({ request, openStream, signal, show, url, customerId: decodeURIComponent(parent.split('/').pop()), back });
    }
    if (route === 'handoff' || route === 'moments') {
      const parent = route === 'handoff' ? url.pathname.slice(0, -'/handoff'.length) : homePath;
      const back = () => history.state?.fromDraftParent ? history.back() : navigate(parent, true);
      const options = { request, signal, show, back };
      return route === 'moments' ? momentsPage(options) : handoffPage({ ...options, id: parent.split('/').pop(), personId: active.person.id });
    }
    if (route === 'customer') {
      const back = () => history.state?.fromCustomerList ? history.back() : navigate(homePath, true);
      return customerPage({ id: url.pathname.split('/').pop(), request, signal, show, back, person: active.person });
    }
    customersPage({ request, signal, show, logout });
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
      home(active, signal, route, url);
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
