import { createApi, createEventStream } from './api.js';
import { createSession, exchangeCode, sessionKey } from './session.js';
import { authStart, createRouter, homePath, inFeishuClient, loginPath, parseRoute, returnPath } from './router.js';
import { actionButton, actionLink, applyTheme, bottomBar, emptyState, element, iconSvg, loading, toast, topBar } from './ui.js';
import { customersPage } from './pages/customers.js';
import { directivesPage } from './pages/directives.js';
import { customerPage } from './pages/customer.js';
import { momentsPage } from './pages/moments.js';
import { sidebarPage } from './pages/sidebar.js';
import { coachStandalonePage } from './pages/coach-page.js';
import { bossPage } from './pages/boss.js';
import { redlinePage } from './pages/redline.js';
import { shotJobs } from './shot-jobs.js';

function startMobile() {
  applyTheme('light');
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
  // Session-only internal note & coach drafts. Never persist customer text to the browser's storage.
  let draftSession = null, noteDrafts = new Map(), coachDrafts = new Map();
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
    app.replaceChildren(state.workbenchHeader || topBar('鑫世界 AI'), state);
    if (actions.length) app.append(bottomBar(...actions));
    document.title = (state.querySelector('h1')?.textContent || '首页') + ' · 鑫世界 AI';
  }
  function showBoss(state, ...actions) {
    app.replaceChildren(topBar('老板驾驶舱', null, { defaultTheme: 'light' }), state);
    if (actions.length) app.append(bottomBar(...actions));
    document.title = (state.querySelector('h1')?.textContent || '销售汇总') + ' · 鑫世界 AI';
  }
  function authState(title, detail, ...actions) {
    const main = emptyState(title, detail);
    main.className = 'mobile-auth';
    const card = element('section',undefined,'auth-card');
    const mark = element('div',undefined,'auth-mark');
    mark.append(iconSvg('shield',24),element('span','公司身份验证'));
    const status = element('div',undefined,'auth-live');
    status.setAttribute('role','status');
    card.append(mark,...main.childNodes);
    if (actions.length) {
      const stack = document.createElement('div');
      stack.className = 'auth-actions';
      for (const link of actions) {
        const label = link.textContent;
        const icon = label.includes('企微') || label.includes('企业微信') ? 'message' : 'office';
        link.replaceChildren(iconSvg(icon,18),element('span',label),iconSvg('arrowRight',16));
        link.addEventListener('click',event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          if (stack.getAttribute('aria-busy') === 'true') {event.preventDefault(); return;}
          stack.setAttribute('aria-busy','true');
          status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span','正在打开身份验证…'));
          const recover = () => {
            clearTimeout(timeout);
            stack.removeAttribute('aria-busy');
            status.replaceChildren();
          };
          const timeout = setTimeout(() => {
            recover();
            status.textContent = '如果授权页没有打开，请重试。';
          },12000);
          window.addEventListener('pageshow',recover,{once:true,signal:page?.signal});
          page?.signal.addEventListener('abort',recover,{once:true});
        });
      }
      stack.append(...actions);
      card.append(stack,status);
    }
    main.append(card);
    return main;
  }
  function login(next, loggedOut = false) {
    const wecom = authStart('wecom', next);
    if (/wxwork/i.test(navigator.userAgent)) {
      if (loggedOut) {
        show(authState('已退出登录', '如需继续使用，请重新用企业微信登录。',
          actionLink('重新用企业微信登录', wecom, true)));
        return;
      }
      show(loading('正在打开企业微信登录…'));
      location.replace(wecom);
    } else if (inFeishuClient(navigator.userAgent)) {
      // 飞书里既有老板看汇总，也有销售从进线群点进来：用统一入口，服务端按权限分流，并保留要打开的客户。
      // 不自动跳授权，点一下再走，避免授权失败时来回跳。
      const customerLink = ['customer', 'handoff', 'coach'].includes(parseRoute(next));
      show(authState(loggedOut ? '已退出登录' : '登录销售工作台',
        customerLink ? '用公司飞书登录，核对销售权限后打开客户。' : '使用公司飞书账号，按已开通的权限进入工作台。',
        actionLink(loggedOut ? '重新用飞书登录' : '用飞书登录', authStart('workbench', next), true)));
    } else {
      show(authState(loggedOut ? '已退出登录' : '登录销售工作台', loggedOut ? '如需继续使用，请重新登录。' : '使用公司飞书进入销售工作台。老板看板需要单独授权。',
        actionLink('用飞书登录', authStart('workbench', next), true), actionLink('企业微信登录', wecom),
        actionLink('飞书登录老板看板', authStart('feishu', next))));
    }
  }
  function bind(ticket, url) {
    if (url?.searchParams?.has('ticket')) {
      url.searchParams.delete('ticket');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    if (!ticket) {
      show(authState('缺少绑定凭证', '请重新从企业微信进入。', actionLink('重新登录', loginPath(homePath), true)));
      return;
    }
    show(authState('确认公司身份', '先用公司飞书确认身份。如工作台提示核验接待号，请按提示完成。',
      actionLink('用飞书确认身份', authStart('bind', ticket), true)));
  }
  async function verifyReception(url, signal) {
    const tickets = url.searchParams.getAll('verify');
    history.replaceState(null, '', homePath);
    const active = session.read();
    try {
      if (active?.sessionKind !== 'sales_feishu' || tickets.length !== 1) throw new Error('请回到发起核验的手机页面。');
      show(loading('正在核验接待号…'));
      const result = await request('/auth/wecom/verify', { method: 'POST', json: { ticket: tickets[0] }, token: active.token, signal });
      if (signal.aborted || currentToken() !== active.token) return;
      if (result.session?.person?.id !== active.person.id || result.session?.sessionKind !== 'sales_wecom') {
        throw new Error('当前登录员工已变化。');
      }
      session.save(result.session);
      navigate(returnPath(result.next), true);
      toast('接待号已核验，以后直接用飞书登录。');
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'STORAGE_UNAVAILABLE') return storageFailure(error);
      const reason = error.code === 'BIND_TICKET_INVALID' ? '请在原手机页面重新核验。' : error.message;
      show(emptyState('接待号核验未完成', reason + '可在电脑端用企业微信扫码，完成后在手机重新用飞书登录。'),
        actionLink('返回工作台', homePath, true), actionLink('重新用飞书登录', authStart('workbench', homePath)));
    }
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
      if (active.boardSummaryOnly) {
        const range = url.searchParams.get('range');
        const target = homePath + 'boss' + (['week','month'].includes(range) ? '?range=' + range : '');
        if (currentPath() !== target) return navigate(target, true);
        return bossPage({ bossRequest, person: active.person, signal, show: showBoss, navigate, logout, summaryOnly:true });
      }
      if (route === 'redline') {
        const back = () => history.state?.fromRedlineParent ? history.back() : navigate(homePath + 'boss', true);
        return redlinePage({ request, signal, show, back, navigate, sessionKind: active.sessionKind });
      }
      if (route === 'customer') {
        const back = () => history.state?.fromCustomerList ? history.back() : navigate(homePath + '?from=boss&view=workbench', true);
        return customerPage({ id: url.pathname.split('/').pop(), request, signal, show, back, person: active.person, bossViewer: true });
      }
      const sp = url?.searchParams;
      const bossDrill = route === 'home' && Boolean(
        sp?.get('from') === 'boss' || sp?.get('view') === 'workbench' || sp?.get('wecomAccount') || sp?.get('ownerId') || sp?.get('bucket') || sp?.get('q')
      );
      if (bossDrill) {
        return customersPage({ request, signal, show, logout, navigate, bossViewer: true, bossReturnHref: homePath + 'boss' });
      }
      if (['coachHome', 'coach', 'sidebar'].includes(route)) {
        return show(emptyState('老板会话不能进入 AI 军师', 'AI 军师仅限销售账号使用，请返回老板汇总或进入客户列表只读查看。'),
          actionLink('回到汇总', homePath + 'boss', true));
      }
      if (route !== 'home' && route !== 'boss') {
        return show(emptyState('请从老板看板进入查看', '可回到老板汇总或只读穿透进入客户列表。'), actionLink('回到汇总', homePath + 'boss', true));
      }
      if (url?.searchParams?.get('notice') === 'boss-only') {
        url.searchParams.delete('notice');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
        toast('已为你打开老板汇总，点击企微号或成员可只读查看真实工作台。');
      }
      // 雷达处理接口只接受老板飞书会话，其他能看汇总的会话不显示处理按钮。
      return bossPage({ bossRequest, request, person: active.person, signal, show: showBoss, navigate, logout, canMarkRadar: true });
    }
    if (route === 'directives') return directivesPage({ request, signal, show, navigate, active, currentToken,
      target:url.hash.split('/')[1] });
    if (route === 'boss') {
      return bossPage({ bossRequest, request, person: active.person, signal, show: showBoss, navigate, logout });
    }
    if (route === 'redline') {
      const back = () => history.state?.fromRedlineParent ? history.back() : navigate(homePath, true);
      return redlinePage({ request, signal, show, back, navigate, sessionKind: active.sessionKind });
    }
    if (route === 'sidebar' && active.sessionKind === 'sales_feishu') {
      return show(emptyState('请先核验接待号', '完成核验后，请从企业微信会话重新打开侧栏。'), actionLink('返回工作台', homePath, true));
    }
    if (route === 'sidebar') return sidebarPage({ request, openStream, signal, show, url, currentToken, revokeSession, noteDrafts, coachDrafts, renderWorkbench: customerPage });
    if (route === 'coachHome') {
      const back = () => history.state?.fromCoachParent ? history.back() : navigate(homePath, true);
      return coachStandalonePage({ request, openStream, signal, show, back, currentToken, revokeSession, coachDrafts });
    }
    if (route === 'coach') {
      // 客户详情进入的 AI 军师：按客户 ID 定位，不依赖企微聊天工具栏。
      const parent = url.pathname.slice(0, -'/coach'.length);
      const back = () => history.state?.fromCustomerDetail ? history.back() : navigate(parent, true);
      return coachStandalonePage({ request, openStream, signal, show, currentToken, revokeSession, coachDrafts,
        customerId: decodeURIComponent(parent.split('/').pop()), back });
    }
    // Old bookmarks return to the customer until the independent handoff flow is available.
    if (route === 'handoff') return navigate(url.pathname.slice(0, -'/handoff'.length), true);
    if (route === 'moments') {
      return momentsPage({ show, back: () => navigate(homePath, true) });
    }
    if (route === 'customer') {
      const back = () => history.state?.fromCustomerList ? history.back() : navigate(homePath, true);
      const coachDrawer = options => coachStandalonePage({ request, openStream, currentToken, revokeSession, coachDrafts, ...options });
      return customerPage({ id: url.pathname.split('/').pop(), request, signal, show, back, person: active.person, coachDrawer, noteDrafts,
        receptionState: active.receptionState });
    }
    customersPage({ request, signal, show, logout, navigate, bossReturnHref: homePath + 'boss', active, currentToken });
  }

  async function render() {
    leave();
    page = new AbortController();
    const { signal } = page;
    const url = new URL(location.href);
    try {
      if (parseRoute(url.pathname) === 'bind' && url.searchParams.has('verify')) return await verifyReception(url, signal);
      if (url.searchParams.has('code')) {
        show(loading('正在确认登录身份…'));
        // 换码期间地址里已没有 code：用标记挡住 storage 事件引起的重绘，否则会中途取消已被服务端消费的换码。
        exchanging = true;
        try { await exchangeCode({ url, request, session, history, signal }); }
        finally { exchanging = false; }
        if (signal.aborted) return;
      }
      const route = parseRoute(url.pathname + url.hash);
      if (route === 'bind') return bind(url.searchParams.get('ticket'), url);
      if (route === 'missing') return show(emptyState('页面不存在'), actionLink('回到首页', homePath, true));
      const active = session.read();
      if (!active || active.token !== draftSession || active.sessionKind === 'boss_feishu') {
        noteDrafts.clear(); noteDrafts = new Map(); coachDrafts.clear(); coachDrafts = new Map(); draftSession = active?.token || null;
        // 截图识别状态跟着会话走：换账号、退出时清空；老板会话不查。
        shotJobs.bind(null);
        if (active?.sessionKind === 'sales_wecom') shotJobs.bind(request);
      }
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
  document.addEventListener('visibilitychange', () => { if (!document.hidden) shotJobs.wake(); });
  window.addEventListener('pageshow', event => { if (event.persisted) render(); });
  window.addEventListener('storage', event => {
    if ((event.key === sessionKey || event.key === null) && !exchanging && !new URL(location.href).searchParams.has('code')) render();
  });
  render();
}

startMobile();
