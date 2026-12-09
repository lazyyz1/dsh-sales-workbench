import { createApi, createEventStream } from './api.js';
import { createSession, exchangeCode, sessionKey } from './session.js';
import { authStart, createRouter, homePath, inFeishuClient, loginPath, parseRoute, returnPath } from './router.js';
import { actionButton, actionLink, bottomBar, emptyState, loading, toast, topBar } from './ui.js';
import { customersPage } from './pages/customers.js';
import { customerPage } from './pages/customer.js';
import { handoffPage } from './pages/handoff.js';
import { momentsPage } from './pages/moments.js';
import { sidebarPage } from './pages/sidebar.js';
import { bossPage } from './pages/boss.js';
import { redlinePage } from './pages/redline.js';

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
  // 流内撤权：只有发起请求时的会话仍是当前会话才注销，避免迟到的结果登出另一页刚换的新会话。
  function revokeSession(token, message) {
    if (!token || session.read()?.token !== token) return;
    session.clear();
    onInvalidSession({ message });
  }
  function storageFailure(error) {
    leave();
    app.replaceChildren(topBar('销售工作台'), emptyState('无法保存登录状态', error?.message || '请允许此站点使用浏览器本地存储后刷新。'));
  }
  // 页面里异步读会话的地方都走这里：存储失效时换成故障页，而不是留在旧页面上抛错。
  function currentToken() {
    try { return session.read()?.token || null; }
    catch (error) { storageFailure(error); return null; }
  }
  let exchanging = false;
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
  function login(next, loggedOut = false) {
    const wecom = authStart('wecom', next);
    if (/wxwork/i.test(navigator.userAgent)) {
      if (loggedOut) {
        show(emptyState('已退出登录', '如需继续使用，请重新用企业微信登录。'),
          actionLink('重新用企业微信登录', wecom, true));
        return;
      }
      show(loading('正在打开企业微信登录…'));
      location.replace(wecom);
    } else if (inFeishuClient(navigator.userAgent)) {
      // 飞书里既有老板看汇总，也有销售从进线群点进来：用统一入口，服务端按权限分流，并保留要打开的客户。
      // 不自动跳授权，点一下再走，避免授权失败时来回跳。
      const customerLink = ['customer', 'handoff', 'coach'].includes(parseRoute(next));
      show(emptyState(loggedOut ? '已退出登录' : '登录销售工作台',
        customerLink ? '用飞书登录后打开这位客户。已绑定企业微信的负责销售可以直接查看。' : '用飞书登录。销售进自己的客户，老板看汇总。'),
        actionLink(loggedOut ? '重新用飞书登录' : '用飞书登录', authStart('workbench', next), true));
    } else {
      show(emptyState(loggedOut ? '已退出登录' : '登录销售工作台', loggedOut ? '如需继续使用，请重新登录。' : '请在企业微信中打开'),
        actionLink('企业微信登录', wecom, true), actionLink('老板用飞书登录', authStart('feishu', next)));
    }
  }
  function bind(ticket, url) {
    if (url?.searchParams?.has('ticket')) {
      url.searchParams.delete('ticket');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    if (!ticket) {
      show(emptyState('缺少绑定凭证', '请重新从企业微信进入。'), actionLink('重新登录', loginPath(homePath), true));
      return;
    }
    show(emptyState('绑定企业微信', '首次使用需要用飞书确认身份，完成后自动绑定企业微信'),
      actionLink('用飞书确认身份', authStart('bind', ticket), true));
  }
  function home(active, signal, route, url) {
    const logout = actionButton('退出登录', async () => {
      // 登出绑定到本页所属的会话：另一页已换成别的账号时只重绘，不撤销对方的令牌。
      const now = currentToken();
      if (signal.aborted) return; // 存储失效时已换成故障页。
      if (now !== active.token) return render();
      logout.disabled = true;
      let message;
      try { await request('/auth/logout', { method: 'POST', json: {}, signal, token: active.token }); }
      catch (error) { message = error.message; }
      if (signal.aborted) return;
      if (currentToken() === active.token) session.clear();
      if (signal.aborted) return;
      navigate(loginPath(homePath) + '&logged_out=1', true);
      if (message) toast('已退出本机，服务端登出未确认。' + message);
    });
    logout.classList.add('quiet');
    if (active.sessionKind === 'boss_feishu') {
      if (route === 'redline') {
        const back = () => history.state?.fromRedlineParent ? history.back() : navigate(homePath, true);
        return redlinePage({ request, signal, show, back, navigate, sessionKind: active.sessionKind });
      }
      if (route !== 'home') {
        // 老板会话看不了单个客户：说明原因，不悄悄跳回首页把要看的客户弄丢。
        return show(emptyState('老板账号只能看汇总', '客户页面需要负责销售在企业微信中打开。'), actionLink('回到汇总', homePath, true));
      }
      if (url?.searchParams?.get('notice') === 'boss-only') {
        url.searchParams.delete('notice');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
        toast('你的账号没有绑定企业微信销售身份，只能看汇总。客户页面请在企业微信中打开。');
      }
      return bossPage({ bossRequest, person: active.person, signal, show, navigate, logout });
    }
    if (route === 'redline') {
      const back = () => history.state?.fromRedlineParent ? history.back() : navigate(homePath, true);
      return redlinePage({ request, signal, show, back, navigate, sessionKind: active.sessionKind });
    }
    if (route === 'sidebar') return sidebarPage({ request, openStream, signal, show, url, currentToken, revokeSession });
    if (route === 'coach') {
      // 客户详情进入的 AI 军师：按客户 ID 定位，不依赖企微聊天工具栏。
      const parent = url.pathname.slice(0, -'/coach'.length);
      const back = () => history.state?.fromCustomerDetail ? history.back() : navigate(parent, true);
      return sidebarPage({ request, openStream, signal, show, url, currentToken, revokeSession,
        customerId: decodeURIComponent(parent.split('/').pop()), back });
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
        // 换码期间地址里已没有 code：用标记挡住 storage 事件引起的重绘，否则会中途取消已被服务端消费的换码。
        exchanging = true;
        try { await exchangeCode({ url, request, session, history, signal }); }
        finally { exchanging = false; }
        if (signal.aborted) return;
      }
      const route = parseRoute(url.pathname);
      if (route === 'bind') return bind(url.searchParams.get('ticket'), url);
      if (route === 'missing') return show(emptyState('页面不存在'), actionLink('回到首页', homePath, true));
      const active = session.read();
      if (route === 'login') {
        const next = returnPath(url.searchParams.get('next'));
        if (active) return navigate(next, true);
        return login(next, url.searchParams.get('logged_out') === '1');
      }
      if (!active) return navigate(loginPath(currentPath()), true);
      expiryTimer = setTimeout(render, Math.min(2147483647, Math.max(0, active.expiresAt - Date.now())));
      home(active, signal, route, url);
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'STORAGE_UNAVAILABLE') return storageFailure(error);
      // 换码失败时 exchangeCode 已拿掉地址里的 code，已保存的会话不动；由用户显式重登。
      show(emptyState('登录未完成', error.message), actionButton('重新登录', () => navigate(loginPath(currentPath()), true)));
    }
  }

  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', event => { if (event.persisted) render(); });
  window.addEventListener('storage', event => {
    if ((event.key === sessionKey || event.key === null) && !exchanging && !new URL(location.href).searchParams.has('code')) render();
  });
  render();
}

startMobile();
