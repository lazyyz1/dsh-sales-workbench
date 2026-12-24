// The workbench CSP permits same-origin modules, not inline scripts.
try {
  if (localStorage.getItem('dsh_sales_theme_v2') === 'dark') document.documentElement.dataset.theme = 'dark';
} catch { /* Continue with the default theme when storage is disabled. */ }
const app = document.querySelector('#app');
const loginTemplate = document.querySelector('#sales-login-template');
const feedback = document.querySelector('#feedback');
const endpoint = '/sales/team-api/';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

let releaseWorkbench;
let pollTimer;
let busy = false;
let scanSerial = 0;

// The office shell supplies its own authenticated identity. Never show a second
// login or let an old frame silently switch to another employee's new cookie.
const independent = new URLSearchParams(location.search).get('standalone') === '1';
const webFrame = independent ? createOfficeFrame() : null;
if (webFrame) window[Symbol.for('dsh-sales-inbox.web-frame')] = webFrame;

function createOfficeFrame() {
  const parent = window.parent;
  const element = parent !== window && parent === window.top && window.frameElement;
  const employee = element?.dataset.salesEmployee;
  const life = new AbortController();
  let generation = 0, reset;
  function stop(expired = false, entryChanged = false) {
    if (life.signal.aborted) return;
    life.abort();
    reset?.();
    clearTimeout(pollTimer);
    const release = releaseWorkbench;
    releaseWorkbench = undefined;
    release?.();
    app.replaceChildren();
    document.body.dataset.salesScreen = 'loading';
    if (expired) {
      notify('当前登录已变化，请从公司工作台重新进入。', true);
      if (element) parent.postMessage({ version: 1, type: 'SALES_LOGOUT', generation,
        requestId: (entryChanged ? 'expired-entry-' : 'expired-') + Date.now() }, location.origin);
    }
  }
  function current() {
    if (!employee || !element?.isConnected || window.frameElement !== element ||
        element.dataset.salesEmployee !== employee || life.signal.aborted) {
      stop(true);
      throw new Error('当前工作台已失效');
    }
  }
  function open(path) {
    current();
    parent.location.assign(path);
  }
  async function guardedFetch(path, init = {}) {
    current();
    const url = new URL(path, location.href);
    if (url.origin !== location.origin || !(/^\/sales\/(?:team-api|m-api)\//.test(url.pathname) ||
        url.pathname === '/office-api/wecom/transfers')) throw new Error('仅允许当前工作台的业务请求');
    const headers = new Headers(init.headers);
    headers.set('X-Sales-Employee-ID', employee);
    const signal = init.signal ? AbortSignal.any([life.signal, init.signal]) : life.signal;
    const response = await fetch(url, { ...init, headers, signal, redirect:'error', credentials:'same-origin', cache:'no-store' });
    current();
    if ([401,403,503].includes(response.status)) {
      const failure = await response.clone().json().catch(() => null);
      const code = failure?.code;
      if (response.status === 403 && code === 'PLUGIN_DENIED' && failure.standaloneDisabled === true)
        stop(true, true);
      if ((response.status === 401 && code !== 'MOBILE_SESSION_EXPIRED') ||
          ['MOBILE_ACCESS_REVOKED','MOBILE_PERSON_INACTIVE','MOBILE_SALES_REVOKED','MOBILE_CREDENTIAL_REVOKED',
            'MOBILE_BINDING_REVOKED','MOBILE_SESSION_VIEW_CHANGED','MOBILE_LOGOUT','SALES_ACCESS_REVOKED',
            'PLUGIN_DENIED','UPSTREAM_UNAVAILABLE','LOGIN_REQUIRED'].includes(code)) stop(true);
      current();
    }
    return response;
  }
  window.addEventListener('offline', () => stop(true), { once:true });
  window.addEventListener('pagehide', () => stop(), { once:true });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  return Object.freeze({ employee, current, stop, open, fetch:guardedFetch,
    acknowledge(value, clear) { generation = value; reset = clear; },
    get closed() { return life.signal.aborted; } });
}

function notify(message = '', error = false) {
  feedback.textContent = message;
  feedback.hidden = !message;
  feedback.dataset.error = String(error);
}

async function request(path, body) {
  const response = await (webFrame?.fetch ?? fetch)(endpoint + path, {
    cache:'no-store', signal:AbortSignal.timeout(30000),
    ...(body ? { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 410 && result?.code === 'LOGIN_RETIRED' && typeof result?.loginHref === 'string' && result.loginHref.startsWith('/') && new URL(result.loginHref,location.href).origin === location.origin) {
      (window.top || window).location.assign(result.loginHref);
    }
    const error = new Error(result.error || '操作暂不可用');
    error.status = response.status;
    throw error;
  }
  return result;
}

function showLogin() {
  if (webFrame) return webFrame.stop(true);
  scanSerial++;
  clearTimeout(pollTimer);
  releaseWorkbench?.();
  releaseWorkbench = undefined;
  document.body.dataset.salesScreen = 'login';
  app.replaceChildren(loginTemplate.content.cloneNode(true));
  void offerFirstSetup();
}

// 首次接入沿用主机管理权限。登录页仅提供入口，凭据和首位管理员都在销售设置中配置。
async function offerFirstSetup(force = false) {
  const card = app.querySelector('.sales-login');
  if (!card) return;
  async function hostView(path) {
    try {
      const response = await fetch('/api/sales/' + path);
      return response.ok ? await response.json() : null;
    } catch { return null; }
  }
  const [setup, accounts] = await Promise.all([hostView('setup'), hostView('sales-accounts?view=bootstrap')]);
  const feishu = setup?.steps?.find(item => item.id === 'feishu');
  if (!app.contains(card) || card.querySelector('.first-setup') ||
      (!accounts?.people && (!feishu || !force && feishu.status === 'ok'))) return;
  const section = new URLSearchParams(location.hash.split('?')[1]).get('section');
  const initialSection = accounts?.people && (section === 'accounts' || !feishu || feishu.status === 'ok') ? 'accounts' : 'feishu';
  const open = () => {
    window.history.replaceState(null, '', '#sales-settings?section=' + initialSection);
    return openWorkbench({ hostBootstrap: { accounts, feishu, initialSection } });
  };
  if (location.hash.startsWith('#sales-settings') && ['accounts', 'feishu'].includes(section)) return open();
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'first-setup';
  link.textContent = '打开销售设置';
  link.addEventListener('click', () => void run(open));
  card.append(link);
}

async function openWorkbench(data) {
  const { mountSalesWorkbench } = await import('/sales/team-static/sales-team-renderer.js');
  webFrame?.current();
  clearTimeout(pollTimer);
  releaseWorkbench?.();
  app.replaceChildren();
  document.body.dataset.salesScreen = 'workbench';
  releaseWorkbench = await mountSalesWorkbench(app, data, {
    onLogout: () => webFrame ? webFrame.stop() : void run(async () => {
      await request('logout', {});
      showLogin();
    }),
    onSessionExpired() {
      if (document.body.dataset.salesScreen !== 'workbench') return;
      showLogin();
      notify('登录已过期，请重新扫码。');
    },
  });
  if (webFrame?.closed) { releaseWorkbench?.(); releaseWorkbench = undefined; return; }
  if (webFrame) return;
  if (!data.receptionState && data.wecomBindingStatus === 'pending-verify') {
    notify(data.wecomMessage);
    async function checkBinding() {
      if (document.body.dataset.salesScreen !== 'workbench') return;
      try {
        const status = await request('wecom-status');
        if (status.bindingStatus === 'verified') return notify();
        if (status.bindingStatus === 'mismatch') return void run(() => showWeCom(status));
      } catch (error) {
        if (error.status === 401) return showLogin();
      }
      pollTimer = setTimeout(checkBinding, 5000);
    }
    pollTimer = setTimeout(checkBinding, 5000);
  }
}

async function enterWorkbench() {
  const params = new URLSearchParams(window.location.search);
  const data = await request('customers?view=bootstrap');
  if (webFrame) {
    if (data?.person?.id !== webFrame.employee || data.salesAccess !== true || data.boardOnly) return webFrame.stop(true);
    return openWorkbench(data);
  }
  if (data.receptionState) return openWorkbench(data);
  const setup = data.wecomSetup;
  if (data.boardOnly && params.get('bind') !== '1') {
    await openWorkbench(data);
    return;
  }
  if (data.salesAccess === false && !data.boardOnly) {
    await openWorkbench(data);
    return;
  }
  if (setup && (params.get('bind') === '1' || (!setup.linked && !data.wecomOptional) || setup.bindingStatus === 'mismatch')) {
    await showWeCom({ ...setup, wecomOptional: Boolean(data.wecomOptional) });
    return;
  }
  await openWorkbench(data);
}


async function showWeCom(setup) {
  clearTimeout(pollTimer);
  releaseWorkbench?.();
  releaseWorkbench = undefined;
  document.body.dataset.salesScreen = 'login';
  const details = setup.verifiedName
    ? '<p>企业微信已核验 · ' + escape(setup.verifiedName) + '</p>'
    : setup.linked ? '<p>企业微信已接入 · ' + escape(setup.wecomName) + '</p>' : '';
  const canChoose = setup.selectionEnabled && (!setup.linked || setup.bindingStatus === 'mismatch');
  let next = '';
  if (!setup.hasFeishu) {
    next = '<p>请使用公司的飞书身份扫码，再关联企业微信。</p><button class="primary" data-action="switch-feishu">重新扫码飞书</button>';
  } else if (setup.linked && setup.bindingStatus !== 'mismatch') {
    next = '<button class="primary" data-action="enter-workbench">进入工作台</button>';
  } else if (setup.verifiedName) {
    next = '<p>确定用上面的两个账号关联名下客户和日报。</p><button class="primary" data-action="wecom-confirm">确认并进入工作台</button>';
  } else if (setup.enabled) {
    next = '<p>用自己的企业微信扫一扫，授权后核对账号。</p><button class="primary" data-action="wecom-start">企业微信扫码</button>';
  } else if (!canChoose) {
    next = '<p>请联系管理员配置企微客户联系。</p>';
  }
  const optionalHint = setup.wecomOptional && !setup.linked && setup.bindingStatus !== 'mismatch'
    ? '<p class="login-subtitle">老板和管理层可直接进入老板看板和销售工作台。</p>' +
      '<button class="primary" data-action="enter-workbench">暂不绑定，直接进入工作台</button>'
    : '';
  app.innerHTML = '<section class="sales-login wecom-login" aria-labelledby="wecom-login-title">' +
    '<h1 id="wecom-login-title">绑定企业微信</h1><p class="login-subtitle">' +
    (setup.hasFeishu ? '公司飞书已登录 · ' : '当前工作台账号 · ') + escape(setup.feishuName) + '</p>' +
    details + (setup.message ? '<p role="status">' + escape(setup.message) + '</p>' : '') +
    optionalHint + next + '<div id="wecom-qr" role="status"></div>' +
    (canChoose ? '<div id="wecom-members" aria-live="polite">正在读取企微成员…</div>' : '') +
    '<button class="wecom-back" data-action="switch-feishu">退出</button>' +
    '</section>';
  const box = app.querySelector('#wecom-members');
  if (box) await showWeComMembers(box, setup.enabled);
}

async function showWeComMembers(box, fallback) {
  try {
    const { members } = await request('wecom-members');
    if (!members.length) {
      box.textContent = '暂时没有可选择的成员，请联系管理员检查客户联系权限。';
      return;
    }
    box.innerHTML = '<label for="wecom-member">' + (fallback ? '也可以选择你的企微账号' : '选择你的企微账号') +
      '</label><select id="wecom-member"><option value="">请选择</option>' + members.map(member =>
        '<option value="' + escape(member.userId) + '"' + (member.selectable ? '' : ' disabled') + '>' +
        escape(member.name) + (member.selectable ? '' : '（已绑定）') + '</option>').join('') +
      '</select><button class="primary" data-action="wecom-select">确认所选账号</button>';
  } catch (error) {
    box.textContent = error.message;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'wecom-back';
    retry.dataset.action = 'wecom-reload';
    retry.textContent = '重新读取成员';
    box.append(retry);
  }
}

async function beginWeCom() {
  const setup = await request('wecom-start', {});
  if (setup.linked) return showWeCom(setup);
  const url = new URL(setup.url);
  if (url.origin !== 'https://open.work.weixin.qq.com') throw new Error('企微扫码地址无效。');
  const box = app.querySelector('#wecom-qr');
  box.innerHTML = '<iframe class="wecom-qr-frame" title="企业微信登录二维码" referrerpolicy="no-referrer" src="' +
    escape(url.href) + '"></iframe><a href="' + escape(url.href) +
    '" target="_blank" rel="noopener noreferrer">打开企业微信授权页</a>';
  clearTimeout(pollTimer);
  async function poll() {
    try {
      const status = await request('wecom-status');
      if (!app.contains(box)) return;
      if (status.verifiedName || status.linked && status.bindingStatus !== 'mismatch') return showWeCom(status);
      if (status.error || !status.expiresAt) {
        box.textContent = status.error || '二维码已过期，请重新扫码。';
        return;
      }
      pollTimer = setTimeout(poll, 1600);
    } catch (error) {
      if (app.contains(box)) box.textContent = error.message || '状态检查未完成，请重试。';
    }
  }
  pollTimer = setTimeout(poll, 1600);
}

function scanStep(step,label,disabled = false) {
  const button = app.querySelector('[data-action="feishu-start"]');
  if (!button) return;
  button.textContent = label;
  button.disabled = disabled;
  app.querySelectorAll('.login-track li').forEach((node,index) => {
    node.classList.toggle('done',index < step);
    node.setAttribute('aria-current',index === step ? 'step' : 'false');
  });
}

function scanFailure(scan,error) {
  if (!app.contains(scan)) return;
  scanStep(0,'重新获取二维码');
  scan.dataset.error = 'true';
  scan.textContent = /[一-鿿]/.test(error.message) ? error.message : '连接中断，请重新获取二维码。';
}

async function startScan() {
  clearTimeout(pollTimer);
  const scan = app.querySelector('#feishu-scan');
  if (!scan) return;
  const current = ++scanSerial;
  scanStep(0,'正在获取二维码…',true);
  scan.dataset.error = 'false';
  scan.replaceChildren();
  try { await updateScan(await request('feishu-start', {}), current); }
  catch (error) {
    if (current !== scanSerial) return;
    scanFailure(scan,error);
    if (error.status === 503) throw error;
  }
}

async function updateScan(result, current) {
  const scan = app.querySelector('#feishu-scan');
  if (current !== scanSerial || !scan) return;
  clearTimeout(pollTimer);
  if (result.person) {
    scanStep(2,'正在进入工作台…',true);
    scan.textContent = '已确认登录，正在读取客户资料。';
    await enterWorkbench();
    return;
  }
  scanStep(1,'重新获取二维码');
  if (result.url && (result.phase === 'oauth' || result.qr)) {
    const link = new URL(result.url);
    if (link.origin !== 'https://accounts.feishu.cn') throw new Error('飞书授权地址无效。');
    const text = result.qr ? '用手机飞书扫一扫，再点确认。' : '请在飞书授权页确认后返回此窗口。';
    scan.innerHTML = (result.qr ? '<img width="248" height="248" alt="飞书登录二维码" src="' + escape(result.qr) + '">' : '') +
      '<p>' + text + '</p><a href="' + escape(link.href) + '" target="_blank" rel="noopener noreferrer">打开飞书授权页</a>' +
      '<p class="waiting" role="status">等待飞书确认登录…</p>';
  }
  if (!scan.childElementCount) throw new Error('未获取到授权信息，请重试。');
  pollTimer = setTimeout(async () => {
    try { await updateScan(await request('feishu-poll', {}),current); }
    catch (error) { if (current === scanSerial) scanFailure(scan,error); }
  }, (result.interval || 5) * 1000);
}

async function run(operation) {
  if (busy) return;
  busy = true;
  app.setAttribute('aria-busy', 'true');
  try {
    await operation();
    if (/^正在(获取企微二维码|核对登录状态)/.test(feedback.textContent)) notify();
  } catch (error) {
    if (error.status === 401) showLogin();
    notify(error.message, true);
    if (error.status === 503 && /尚未配置飞书登录/.test(error.message)) void offerFirstSetup(true);
  } finally {
    busy = false;
    app.removeAttribute('aria-busy');
  }
}

app.addEventListener('click', event => {
  const control = event.target.closest('button[data-action]');
  const action = control?.dataset.action;
  if (!action || busy) return;
  if (action.startsWith('wecom-') || ['enter-workbench','switch-feishu'].includes(action))
    notify(action === 'wecom-start' ? '正在获取企微二维码…' : '正在核对登录状态…');
  if (action === 'feishu-start') return void run(startScan);
  if (action === 'wecom-start') void run(beginWeCom);
  if (action === 'wecom-reload') void run(async () => showWeCom(await request('wecom-status')));
  if (action === 'wecom-select') void run(async () => {
    const userId = app.querySelector('#wecom-member')?.value;
    if (!userId) throw new Error('请先选择你的企微账号。');
    await request('wecom-select', { userId });
    await enterWorkbench();
  });
  if (action === 'wecom-confirm') void run(async () => { await request('wecom-confirm', {}); await enterWorkbench(); });
  if (action === 'enter-workbench') void run(async () => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('bind')) {
      url.searchParams.delete('bind');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    await enterWorkbench();
  });
  if (action === 'switch-feishu') void run(async () => { await request('logout', {}); showLogin(); });
});
window.addEventListener('sales-binding-required', () => {
  if (webFrame) return webFrame.open('/office-login?step=wecom&next=' + encodeURIComponent('/?sales-entry=workbench' + location.hash));
  void run(async () => showWeCom(await request('wecom-status')));
});

try {
  await enterWorkbench();
} catch (error) {
  showLogin();
  if (!webFrame && error.status !== 401) notify(error.message, true);
}
