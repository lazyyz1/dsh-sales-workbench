// Same five branches, order and capability gates as the V1 sales submenu.
const modules = [
  ['coach', 'AI 军师', 'M12 3l1.9 4.8L19 9.7l-4.2 3.1 1.4 5.1L12 15l-4.2 2.9 1.4-5.1L5 9.7l5.1-1.9z'],
  ['customers', '客户档案', 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.5a3 3 0 0 1 0 6M18 14.8c1.7.6 3 2.3 3 4.7'],
  ['reports', '团队日报', 'M4 5.5h16v14H4zM4 10h16M8.5 3v4M15.5 3v4'],
  ['redline', '红线处置', 'M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4'],
  ['settings', '账号与设置', 'M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 7h4'],
];
const hashes = { coach: 'sales-coach', customers: 'sales-mine', reports: 'sales-reports',
  redline: 'sales-redline', settings: 'sales-settings' };
const oldSettings = { 'sales-wecom': 'status', 'sales-conn': 'status', 'sales-team-accounts': 'accounts' };
const sections = new Set(['my-followup-location','accounts','connect','business','ai','knowledge','notify',
  'quality','redline','feishu','wecom','status','people','followup']);
const capKeys = ['viewTeamDaily', 'viewTeamDealDetails', 'backfillAllDaily', 'qualityReview'];
const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
const id = v => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(v);
const day = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;

// No role name can substitute for a server capability. Nested messages can only narrow the menu.
export function salesIdentity(data) {
  if (!id(data?.person?.id) || data.salesAccess !== true || data.boardOnly === true || !record(data.capabilities)) return null;
  const caps = Object.fromEntries(capKeys.map(k => [k, data.capabilities[k] === true]));
  const role = data.viewMode === 'sales' ? '销售视角' : data.settingsAdmin === true ? '销售超级管理员' :
    caps.viewTeamDaily ? '销售管理' : '销售';
  return { id: data.person.id, name: data.person.name || '公司员工', role, caps, boss: data.bossBoard === true,
    accessKey: JSON.stringify([caps, data.viewMode, data.settingsAdmin, data.peopleAdmin, data.bossBoard, data.receptionState]) };
}

export function menuFor(identity, caps = identity?.caps) {
  if (!identity) return [];
  return modules.map(([key]) => key).filter(key =>
    (key !== 'reports' || (identity.caps.viewTeamDaily && caps?.viewTeamDaily === true)) &&
    (key !== 'redline' || (identity.caps.qualityReview && caps?.qualityReview === true)));
}

// Recover the V1 hash and query variants, forwarding only scalar routing parameters.
export function salesRoute(url, allowed = Object.keys(hashes)) {
  const directives = url.searchParams.getAll('directive');
  if (directives.length === 1 && /^DIR-[0-9a-f]{24}$/.test(directives[0])) {
    const query = '&directive=' + directives[0] + '#sales-mine';
    return { module:'customers', params:{}, master:false, bind:false, board:false,
      next:'/?sales-entry=workbench' + query, frame:'/sales/team?desktop=1&standalone=1' + query };
  }
  const [hash, raw] = url.hash.slice(1).split('?');
  const q = new URLSearchParams(raw);
  const get = k => q.get(k) || url.searchParams.get(k);
  const customer = get('customer'), quality = get('quality');
  const setup = get('setup') === '1' || url.searchParams.get('sales-entry') === 'setup';
  let module = 'customers';
  const params = {};
  if (own(oldSettings, hash) || hash === 'sales-settings') module = 'settings';
  else if (id(quality) && allowed.includes('redline')) module = 'redline';
  else if (setup) module = 'settings';
  else if (hash === 'sales-coach') module = 'coach';
  else if (['sales-reports','sales-daily','sales-team','sales-feishu-master'].includes(hash)) module = 'reports';
  else if (hash === 'sales-redline') module = 'redline';
  if (!allowed.includes(module)) module = 'customers';
  if ((module === 'customers' || module === 'coach') && id(customer)) params.customerId = customer;
  if (module === 'redline' && id(quality)) params.qualityId = quality;
  if (module === 'reports' && day(get('date'))) params.date = get('date');
  if (module === 'customers') {
    if (['mine','all'].includes(get('scope'))) params.scope = get('scope');
    if (['all','late','today','wait'].includes(get('planBucket'))) params.planBucket = get('planBucket');
  }
  const section = own(oldSettings, hash) ? oldSettings[hash] : get('section');
  if (module === 'settings' && sections.has(section)) params.section = section;
  const link = new URLSearchParams({ 'sales-entry': module === 'settings' ? 'setup' : 'workbench' });
  const frame = new URLSearchParams({ desktop: '1', standalone: '1' });
  if (module === 'settings') frame.set('setup', '1');
  for (const [key, value] of [['customer',params.customerId],['quality',params.qualityId]]) {
    if (value) { frame.set(key, value); link.set(key, value); }
  }
  const extra = new URLSearchParams();
  for (const key of ['section','planBucket','scope','date']) if (params[key]) extra.set(key,params[key]);
  const master = hash === 'sales-feishu-master' && module === 'reports';
  const base = '#' + (master ? hash : hashes[module]);
  const fragment = base + (extra.size ? '?' + extra : '');
  return { module, params, master, bind: get('bind') === '1', board: ['sales-boss-board','boss-board'].includes(hash),
    next: '/?' + link + fragment, frame: '/sales/team?' + frame + (params.section ? fragment : base) };
}

const envelopes = {
  SALES_READY: ['generation','module','capabilities','salesAccess','badges'],
  SALES_STATE_SYNC: ['generation','module','capabilities','salesAccess','badges'],
  SALES_NAVIGATED: ['generation','module','requestId','ok','reason'],
  SALES_LOGOUT: ['generation','requestId'],
};

export function validMessage(msg) {
  if (!record(msg) || msg.version !== 1 || !own(envelopes, msg.type) ||
      Object.keys(msg).some(k => !['type','version',...envelopes[msg.type]].includes(k))) return false;
  const { type, generation, requestId } = msg;
  const first = type === 'SALES_READY' && generation === undefined;
  if (!first && (!Number.isSafeInteger(generation) || generation < 0)) return false;
  if (type === 'SALES_LOGOUT') return id(requestId) && (generation > 0 || requestId.startsWith('expired-'));
  if (!own(hashes, msg.module)) return false;
  if (type === 'SALES_NAVIGATED') return generation > 0 && id(requestId) && typeof msg.ok === 'boolean' &&
    (msg.reason === undefined || ['forbidden', 'invalid'].includes(msg.reason));
  return (type === 'SALES_READY' || generation > 0) && typeof msg.salesAccess === 'boolean' &&
    record(msg.capabilities) && Object.entries(msg.capabilities).every(([k,v]) => capKeys.includes(k) && typeof v === 'boolean') &&
    (msg.badges === undefined || (record(msg.badges) && Object.entries(msg.badges).every(([k,v]) =>
      own(hashes,k) && Number.isSafeInteger(v) && v >= 0)));
}

function start() {
  const byId = key => document.getElementById(key);
  const host = byId('workspace'), nav = byId('modules'), content = byId('content');
  const narrow = matchMedia('(max-width:850px)');
  let frame, identity, generation = 0, request, ready = false, stopped = false;
  let granted = [], selection = '', pending, handshakeTimer, pollTimer, waiting;
  let sessionChanges;
  const buttons = new Map();

  function drawer(open) {
    const show = open && narrow.matches;
    host.classList.toggle('drawer', show);
    byId('shade').hidden = !show;
    byId('open').setAttribute('aria-expanded', String(show));
    content.inert = show;
    if (show) byId('close').focus();
  }

  function checking(text) {
    host.hidden = true;
    byId('checking').hidden = false;
    byId('notice').textContent = text;
  }

  function resetFrame() {
    clearTimeout(handshakeTimer);
    generation++;
    ready = false;
    pending = waiting = null;
    frame?.remove();
    frame = null;
    granted = [];
  }

  function stop(text, retry = false) {
    stopped = true;
    sessionChanges?.close();
    clearTimeout(pollTimer);
    request?.abort();
    resetFrame();
    identity = null;
    byId('name').textContent = byId('avatar').textContent = byId('role').textContent = '';
    byId('boss').hidden = true;
    checking(text);
    byId('retry').hidden = !retry;
    byId('login').hidden = false;
    byId('login').href = '/office-login?next=' + encodeURIComponent(salesRoute(new URL(location.href)).next);
  }

  function send(type, body) {
    frame?.contentWindow?.postMessage({ version: 1, type, generation, ...body }, location.origin);
  }

  function logout() {
    if (ready) send('SALES_LOGOUT', { requestId: 'out-' + crypto.randomUUID() });
    stop('正在退出登录…');
    location.replace('/office-logout');
  }

  // Only the entry changed. Never revoke the shared company login, replay a
  // write or reload a page automatically when a rollout is withdrawn.
  function entryChanged() {
    stop('销售入口已切换，请重新加载。若刚提交过跟进，请先核对保存结果。', true);
    byId('login').hidden = true;
  }

  function modulePath(module) {
    return '/?sales-entry=' + (module === 'settings' ? 'setup' : 'workbench') + '#' + hashes[module];
  }

  function navigate(module, params = {}, next) {
    if (!ready || !granted.includes(module) || stopped) return;
    const requestId = crypto.randomUUID();
    pending = { requestId, module, next };
    send('SALES_NAVIGATE', { requestId, module, params });
    drawer(false);
  }

  function activate(module) {
    if (!granted.includes(module)) return;
    if (selection !== module) {
      selection = module;
      const route = salesRoute(new URL(location.href), granted);
      if (route.module !== module) history.replaceState(null, '', modulePath(module));
    }
    for (const [key, button] of buttons) {
      if (key === module) {
        button.setAttribute('aria-current', 'page');
        byId('module-title').textContent = button.querySelector('span').textContent;
      } else button.removeAttribute('aria-current');
    }
  }

  function sync(msg) {
    granted = menuFor(identity, msg.capabilities);
    for (const [key, button] of buttons) {
      button.hidden = !granted.includes(key);
      const badge = button.querySelector('small');
      const count = msg.badges?.[key];
      badge.hidden = !count;
      badge.textContent = count ? (count > 99 ? '99+' : count) : '';
    }
    activate(granted.includes(msg.module) ? msg.module : 'customers');
  }

  function watchHandshake() {
    clearTimeout(handshakeTimer);
    if (frame && !ready && !document.hidden) {
      handshakeTimer = setTimeout(() => stop('工作台未能完成加载，请检查连接后重试。', true), 30000);
    }
  }

  function mount(route = salesRoute(new URL(location.href), menuFor(identity))) {
    resetFrame();
    if (route.bind) return location.replace('/office-login?step=wecom&next=' + encodeURIComponent(route.next));
    if (route.board && identity.boss) return location.replace('/boss-board');
    checking('正在打开销售工作台…');
    selection = '';
    frame = document.createElement('iframe');
    frame.title = '团队销售工作台';
    frame.dataset.salesEmployee = identity.id;
    frame.src = route.frame;
    content.replaceChildren(frame);
    watchHandshake();
  }

  function show() {
    if (!ready || document.hidden || stopped || waiting) return;
    byId('checking').hidden = true;
    host.hidden = false;
  }

  // Recheck on every document handshake and before showing a suspended page. A normal poll
  // keeps the existing document (including drafts) unless the effective access changed.
  async function verify() {
    if (stopped || document.hidden) return;
    clearTimeout(pollTimer);
    request?.abort();
    const current = request = new AbortController();
    const timeout = setTimeout(() => current.abort(), 12000);
    try {
      const response = await fetch('/sales/team-api/customers?view=bootstrap', {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: current.signal,
        headers: { accept: 'application/json', ...(identity && { 'X-Sales-Employee-ID': identity.id }) },
      });
      const data = response.ok || response.status === 403 ? await response.json().catch(() => null) : null;
      const next = response.ok && salesIdentity(data);
      if (stopped || request !== current || document.hidden) return;
      if (response.status === 401) return stop('登录已失效，请使用公司飞书账号重新登录。');
      if (response.status === 403 && data?.standaloneDisabled === true) return entryChanged();
      if (response.status === 403 || (response.ok && !next)) return stop('当前账号没有销售权限，或登录身份已变化。');
      if (!next) throw new Error();
      if (identity && identity.id !== next.id) return stop('登录员工已变化，请重新进入工作台。');
      const changed = identity && identity.accessKey !== next.accessKey;
      identity = next;
      byId('name').textContent = next.name;
      byId('role').textContent = next.role;
      byId('avatar').textContent = Array.from(next.name)[0];
      byId('boss').hidden = !next.boss;
      if (!frame || (changed && !waiting)) mount();
      else if (waiting) {
        const msg = waiting;
        waiting = null;
        clearTimeout(handshakeTimer);
        ready = true;
        // The iframe may reload with its initial setup/quality query even after
        // navigation. Restore the host target only inside the new permission set.
        const route = salesRoute(new URL(location.href), menuFor(identity, msg.capabilities));
        sync(msg);
        send('SALES_HOST_ACK', { submenuAvailable: true, activeModule: selection });
        if (!route.master && (route.module !== msg.module || route.params.scope || route.params.planBucket || route.params.date))
          navigate(route.module, route.params, route.next);
      }
      show();
      pollTimer = setTimeout(verify, 30000);
    } catch {
      if (!stopped && request === current && !document.hidden) stop('暂时无法核对工作台权限，已关闭当前页面。', true);
    } finally {
      clearTimeout(timeout);
      if (request === current) request = null;
    }
  }

  window.addEventListener('message', event => {
    if (stopped || event.origin !== location.origin || !frame || event.source !== frame.contentWindow) return;
    const msg = event.data;
    if (!validMessage(msg)) return;
    if (msg.type === 'SALES_LOGOUT' && msg.requestId.startsWith('expired-') &&
        (msg.generation === 0 || msg.generation === generation)) {
      if (msg.requestId.startsWith('expired-entry-')) return entryChanged();
      return stop('登录状态已变化，请重新进入工作台。');
    }
    if (msg.type === 'SALES_READY') {
      if (msg.generation && msg.generation !== generation) return;
      if (!msg.salesAccess) return stop('当前账号没有销售权限。');
      checking('正在核对销售工作台权限…');
      generation++;
      ready = false;
      pending = null;
      waiting = msg;
      void verify();
      return;
    }
    if (!ready || msg.generation !== generation) return;
    if (msg.type === 'SALES_LOGOUT') return logout();
    if (msg.type === 'SALES_STATE_SYNC') {
      if (!msg.salesAccess) return stop('销售资格已变化，请重新登录。');
      sync(msg);
    } else if (msg.type === 'SALES_NAVIGATED' && pending?.requestId === msg.requestId) {
      if (msg.ok && pending.module === msg.module && granted.includes(msg.module)) {
        // A report and its master table share a menu item, but have distinct reload targets.
        const next = pending.next || (salesRoute(new URL(location.href), granted).master && modulePath(msg.module));
        if (next) history.replaceState(null, '', next);
        activate(msg.module);
      }
      pending = null;
    }
  });

  for (const [key, label, path] of modules) {
    const button = document.createElement('button');
    button.type = 'button';
    button.hidden = true;
    button.dataset.salesModule = key;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    const shape = document.createElementNS(svg.namespaceURI, 'path');
    shape.setAttribute('d', path);
    svg.append(shape);
    const text = document.createElement('span');
    text.textContent = label;
    button.append(svg, text, document.createElement('small'));
    button.addEventListener('click', () => navigate(key));
    buttons.set(key, button);
    nav.append(button);
  }

  byId('sales').addEventListener('click', () => {
    nav.hidden = !nav.hidden;
    byId('sales').setAttribute('aria-expanded', String(!nav.hidden));
  });
  byId('open').addEventListener('click', () => drawer(true));
  byId('close').addEventListener('click', () => drawer(false));
  byId('shade').addEventListener('click', () => drawer(false));
  const toggle = byId('nav-toggle');
  function collapseNav(collapsed) {
    if (!toggle) return;
    host.classList.toggle('nav-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? '展开侧栏' : '收起侧栏';
    toggle.setAttribute('aria-label', toggle.title);
  }
  if (toggle) {
    toggle.addEventListener('click', () => {
      if (!narrow.matches) collapseNav(!host.classList.contains('nav-collapsed'));
    });
    toggle.hidden = false;
  }
  narrow.addEventListener('change', () => {
    collapseNav(false);
    drawer(false);
  });
  window.addEventListener('keydown', e => { if (e.key === 'Escape') drawer(false); });
  byId('logout').addEventListener('click', e => { e.preventDefault(); logout(); });
  byId('retry').addEventListener('click', () => location.reload());
  window.addEventListener('hashchange', () => {
    if (stopped || !identity) return;
    // On a same-document jump, the old URL's setup/quality query belongs to the previous page.
    const target = location.hash ? new URL(location.hash, location.origin) : new URL(location.href);
    const route = salesRoute(target, ready ? granted : menuFor(identity));
    if (!ready || route.master || route.bind || route.board) {
      if (!route.bind && !route.board) history.replaceState(null, '', route.next);
      mount(route);
    } else navigate(route.module, route.params, route.next);
  });
  document.addEventListener('visibilitychange', () => {
    if (stopped) return;
    watchHandshake();
    if (document.hidden) {
      clearTimeout(pollTimer);
      request?.abort();
      checking('正在核对销售工作台权限…');
    } else void verify();
  });
  // The login page can notify other windows of a logout. Only the current server
  // session decides whether this page should close or resume with its drafts.
  try {
    sessionChanges = new BroadcastChannel('dsh-office-session-v1');
    sessionChanges.onmessage = ({ data }) => {
      if (stopped || data?.type !== 'OFFICE_LOGOUT' || !Number.isFinite(data.at)) return;
      checking('正在核对销售工作台权限…');
      void verify();
    };
  } catch { /* Browser storage policies may disallow cross-window notifications. */ }
  window.addEventListener('pagehide', () => stop('页面已关闭。'));
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  void verify();
}

if (typeof document !== 'undefined' && window.top === window) start();
