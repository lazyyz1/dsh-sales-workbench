const app = document.querySelector('#app');
const loginTemplate = document.querySelector('#sales-login-template');
const feedback = document.querySelector('#feedback');
const endpoint = '/sales/team-api/';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

let releaseWorkbench;
let pollTimer;
let busy = false;

function notify(message = '', error = false) {
  feedback.textContent = message;
  feedback.hidden = !message;
  feedback.dataset.error = String(error);
}

async function request(path, body) {
  const response = await fetch(endpoint + path, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : {});
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '操作暂不可用');
    error.status = response.status;
    throw error;
  }
  return result;
}

function showLogin() {
  clearTimeout(pollTimer);
  releaseWorkbench?.();
  releaseWorkbench = undefined;
  document.body.dataset.salesScreen = 'login';
  app.replaceChildren(loginTemplate.content.cloneNode(true));
  void offerFirstSetup();
}

// 第一次部署：飞书登录还没配置时，登录页本身就能配置。
// 只有在工作台主机上（带 Harness 令牌，能读 /api/sales/setup）才会出现；同事从别的电脑打开看不到。
async function hostSetup(body) {
  const response = await fetch('/api/sales/setup', body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : {});
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error?.message || result.error || result.message || '保存失败，请重试');
    error.status = response.status;
    throw error;
  }
  return result;
}

async function offerFirstSetup(force = false) {
  let setup;
  try { setup = await hostSetup(); } catch { return; }
  const step = (setup.steps || []).find(item => item.id === 'feishu');
  if (!step || (!force && step.status === 'ok')) return;
  const card = app.querySelector('.sales-login');
  if (!card || card.querySelector('.first-setup')) return;
  const form = document.createElement('form');
  form.className = 'first-setup';
  form.style.cssText = 'display:grid;gap:10px;margin-top:20px;padding-top:18px;border-top:1px solid rgba(15,17,21,.1);text-align:left;';
  const field = 'display:grid;gap:4px;font-size:13px;color:#61666b;';
  const input = 'height:36px;padding:0 10px;border:1px solid rgba(15,17,21,.16);border-radius:10px;font:inherit;color:#0f1115;';
  form.innerHTML = '<strong style="font-size:15px;color:#0f1115">第一次使用：先连上公司飞书</strong>' +
    '<p style="margin:0;font-size:13px;line-height:1.6;color:#61666b">这台电脑是工作台主机。填上公司飞书自建应用的 App ID 和 App Secret，' +
    '保存后大家就能用飞书扫码登录。应用要开启网页登录和「获取用户身份」权限。</p>' +
    '<label style="' + field + '">App ID<input name="appId" required autocomplete="off" placeholder="cli_ 开头" style="' + input + '"></label>' +
    '<label style="' + field + '">App Secret<input name="appSecret" type="password" required autocomplete="new-password" style="' + input + '"></label>' +
    '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
    '<button type="submit" style="height:36px;padding:0 16px;border:0;border-radius:10px;background:#0f1115;color:#fff;font:inherit;cursor:pointer">保存并检测</button>' +
    '<a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer" style="font-size:13px">打开飞书开发者后台</a></div>';
  form.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const values = Object.fromEntries(new FormData(form));
      const saved = await hostSetup({ action: 'save', step: 'feishu', values, version: step.version });
      const checked = await hostSetup({ action: 'check', step: 'feishu', version: saved.version ?? step.version });
      const problems = (checked.checks || []).filter(item => item.status !== 'ok')
        .map(item => item.label + (item.message ? '：' + item.message : '')).join('；');
      if (checked.status === 'ok' || !problems) {
        form.remove();
        notify('已连上公司飞书，现在可以点「飞书扫码登录」了。');
      } else notify('已保存，但还有问题：' + problems, true);
    });
  });
  card.append(form);
}

async function openWorkbench(data) {
  const { mountSalesWorkbench } = await import('/sales/team-static/sales-team-renderer.js');
  clearTimeout(pollTimer);
  releaseWorkbench?.();
  app.replaceChildren();
  document.body.dataset.salesScreen = 'workbench';
  releaseWorkbench = await mountSalesWorkbench(app, data, {
    onLogout: () => void run(async () => {
      await request('logout', {});
      showLogin();
    }),
    onSessionExpired() {
      if (document.body.dataset.salesScreen !== 'workbench') return;
      showLogin();
      notify('登录已过期，请重新扫码。');
    },
  });
  if (data.wecomBindingStatus === 'pending-verify') {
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

async function enterWorkbench(openConnectionGuide = false) {
  const params = new URLSearchParams(window.location.search);
  const desktop = params.get('desktop') === '1';
  const data = await request('customers?view=bootstrap');
  const setup = data.wecomSetup;
  if (data.boardOnly && params.get('bind') !== '1') {
    await openWorkbench(data);
    return;
  }
  if (data.salesAccess === false && !data.boardOnly) {
    await openWorkbench(data);
    return;
  }
  if (setup && (!setup.linked || setup.bindingStatus === 'mismatch')) {
    await showWeCom(setup);
    return;
  }
  const pairingId = params.get('collectorPair');
  if (pairingId) {
    clearTimeout(pollTimer);
    try {
      const pairing = await request('collector?pair=' + encodeURIComponent(pairingId));
      if (pairing.confirmed) rememberComputer(pairingId);
      else {
        document.body.dataset.salesScreen = 'login';
        app.innerHTML = '<section class="sales-login"><h1>确认这台电脑</h1><p>电脑名 · ' + escape(pairing.name) +
          '</p><button class="primary" data-action="collector-pair">确认这台电脑</button></section>';
        return;
      }
    } catch (error) {
      if (![404, 410].includes(error.status)) throw error;
    }
  }
  let desktopOnboarding = desktop && data.person.role === 'sales' && data.viewMode !== 'sales';
  if (desktopOnboarding) {
    let linked = false;
    try {
      const status = await fetch('/sales/desktop/wecom-onboarding', { signal: AbortSignal.timeout(8000) });
      const body = await status.json().catch(() => ({}));
      if (status.ok) linked = Boolean(body.active);
      // 云端 Harness 不在员工电脑上，读不到本机企微：改走网页版的采集助手流程
      else if (body.reason === 'host-archive-disabled') desktopOnboarding = false;
    } catch { linked = false; }
    if (desktopOnboarding) {
      await openWorkbench({ ...data, desktopOnboarding, openConnectionGuide: !linked });
      return;
    }
  }
  await openWorkbench({ ...data, openConnectionGuide: openConnectionGuide && data.person.role !== 'owner' && data.viewMode !== 'sales' });
}

function rememberComputer(id, newConnection = false) {
  const url = new URL(window.location.href);
  url.searchParams.delete('collectorPair');
  url.searchParams.delete('device');
  if (newConnection) url.searchParams.set('connect', '1');
  try { window.localStorage.setItem('sales.collector-device', id); }
  catch { url.searchParams.set('device', id); }
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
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
  app.innerHTML = '<section class="sales-login wecom-login" aria-labelledby="wecom-login-title">' +
    '<h1 id="wecom-login-title">绑定企业微信</h1><p class="login-subtitle">' +
    (setup.hasFeishu ? '公司飞书已登录 · ' : '当前工作台账号 · ') + escape(setup.feishuName) + '</p>' +
    details + (setup.message ? '<p role="status">' + escape(setup.message) + '</p>' : '') +
    next + '<div id="wecom-qr" role="status"></div>' +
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
      if (app.contains(box)) box.textContent = error.message;
    }
  }
  pollTimer = setTimeout(poll, 1600);
}

async function updateScan(result) {
  clearTimeout(pollTimer);
  if (result.person) {
    await enterWorkbench(true);
    return;
  }
  const scan = app.querySelector('#feishu-scan');
  if (!scan) return;
  if (result.phase === 'oauth' && result.url && !scan.querySelector('a')) {
    const link = new URL(result.url);
    if (link.origin !== 'https://accounts.feishu.cn') throw new Error('飞书授权地址无效。');
    scan.innerHTML = '<p>请在飞书授权页确认后返回此窗口。</p><a href="' + escape(link.href) +
      '" target="_blank" rel="noopener noreferrer">打开飞书授权页</a>';
  }
  if (result.qr) {
    scan.innerHTML = '<img width="248" height="248" alt="飞书登录二维码" src="' + escape(result.qr) + '">' +
      '<p>用手机飞书扫一扫，再点确认。</p>' +
      '<a href="' + escape(result.url) + '" target="_blank" rel="noreferrer">打开飞书授权页</a>';
  }
  pollTimer = setTimeout(async () => {
    try {
      await updateScan(await request('feishu-poll', {}));
    } catch (error) {
      if (app.contains(scan)) scan.textContent = error.message;
    }
  }, (result.interval || 5) * 1000);
}

async function run(operation) {
  if (busy) return;
  busy = true;
  app.setAttribute('aria-busy', 'true');
  notify();
  try {
    await operation();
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
  const action = event.target.closest('button[data-action]')?.dataset.action;
  if (action === 'feishu-start') void run(async () => updateScan(await request('feishu-start', {})));
  if (action === 'wecom-start') void run(beginWeCom);
  if (action === 'wecom-reload') void run(async () => showWeCom(await request('wecom-status')));
  if (action === 'wecom-select') void run(async () => {
    const userId = app.querySelector('#wecom-member')?.value;
    if (!userId) throw new Error('请先选择你的企微账号。');
    await request('wecom-select', { userId });
    await enterWorkbench();
  });
  if (action === 'wecom-confirm') void run(async () => { await request('wecom-confirm', {}); await enterWorkbench(); });
  if (action === 'collector-pair') void run(async () => {
    const id = new URLSearchParams(window.location.search).get('collectorPair');
    try {
      await request('collector', { action: 'pair', id });
      rememberComputer(id, true);
      await enterWorkbench();
    } catch (error) {
      if (![404, 410].includes(error.status)) throw error;
      await enterWorkbench();
    }
  });
  if (action === 'enter-workbench') void run(enterWorkbench);
  if (action === 'switch-feishu') void run(async () => { await request('logout', {}); showLogin(); });
});
window.addEventListener('sales-binding-required', () => void run(async () => showWeCom(await request('wecom-status'))));

try {
  await enterWorkbench();
} catch (error) {
  showLogin();
  if (error.status !== 401) notify(error.message, true);
}
