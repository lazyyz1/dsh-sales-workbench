// Standalone Team Web (/boss-board on 3443 / cloud HTTPS) renderer:
// Fetches /api/boss-board/v1/board and /api/boss-board/v1/departments using the existing
// HttpOnly sales_workbench session cookie, with zero dependency on Harness __ModuleLoader__.
const root = document.querySelector('#bb-app');
(() => {
  let saved = 'dark';
  try { saved = localStorage.getItem('dsh_boss_web_theme') || 'dark'; } catch {}
  document.documentElement.dataset.theme = saved === 'light' ? 'light' : 'dark';
  const btn = document.querySelector('#bb-theme-btn');
  const sync = () => { if (btn) btn.textContent = document.documentElement.dataset.theme === 'dark' ? '暗黑玻璃' : '磨砂亮色'; };
  sync();
  btn?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('dsh_boss_web_theme', next); } catch {}
    sync();
  });
})();
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const state = { range: 'today', tab: '', matrix: 'accounts', board: null, health: [], loading: true, error: '', access: null, handled: {} };

const statusLabel = { ok: '运行正常', delayed: '数据延迟', unconfigured: '待接入', disabled: '已停用' };
const qualityLabel = {
  perfunctory_reply: '回复偏敷衍',
  over_promise: '疑似承诺过头',
  missing_discovery: '关键问题未问全',
  contact_limit_breach: '触达了拒联客户',
  private_contact: '引导私下联系',
  private_payment: '引导私下付款',
  illegal_promise: '违规承诺',
  outcome_promise: '承诺效果',
  ad_absolute: '广告法极限词',
  service_attitude: '服务态度违规',
};
const stageColors = {
  new: 'linear-gradient(180deg,#3b82f6,#2563eb)',
  contacting: 'linear-gradient(180deg,#f59e0b,#d97706)',
  proposal: 'linear-gradient(180deg,#8b5cf6,#7c3aed)',
  appointed: 'linear-gradient(180deg,#06b6d4,#0891b2)',
  won: 'linear-gradient(180deg,#10b981,#059669)',
};

let loadVersion = 0;
async function load() {
  const version = ++loadVersion;
  state.loading = true;
  render();
  try {
    const [bRes, hRes] = await Promise.all([
      fetch('/api/boss-board/v1/board?range=' + state.range, { headers: { accept: 'application/json' } }),
      fetch('/api/boss-board/v1/departments', { headers: { accept: 'application/json' } }).catch(() => null),
    ]);
    if (version !== loadVersion) return;
    const denied = [bRes.status, hRes?.status];
    if (denied.includes(401) || denied.includes(403)) {
      const payload = await bRes.json().catch(() => null);
      const status = denied.includes(401) ? 401 : 403;
      Object.assign(state, { board: null, health: [], tab: '', error: '',
        access: {
          status,
          code: payload?.code || (status === 401 ? 'LOGIN_REQUIRED' : 'BOSS_BOARD_FORBIDDEN'),
          error: payload?.error || (status === 401 ? '请先使用公司飞书账号登录' : '仅管理层可查看老板看板'),
          hint: payload?.hint || (status === 401
            ? '登录后系统将按你的工作台角色自动匹配可查看的看板内容。'
            : '老板看板汇总全公司及各部门经营数据，目前仅向超级管理员及已授权主管开放。'),
          fallbackHref: payload?.fallbackHref || null,
          fallbackLabel: payload?.fallbackLabel || '前往销售工作台',
          loginHref: payload?.loginHref || '/office-login?next=%2Fboss-board',
        } });
      return;
    }
    const bData = await bRes.json().catch(() => null);
    if (!bRes.ok || !bData) throw new Error(bData?.error || '老板看板暂时无法读取');
    const health = hRes?.ok ? (await hRes.json().catch(() => null))?.departments : null;
    if (version !== loadVersion) return;
    Object.assign(state, { board: bData, health: health || [], access: null });
    const visible = (bData.departments || []).filter(d => d.status !== 'forbidden');
    if (!state.tab || (state.tab !== 'overview' && !visible.some(d => d.department === state.tab))) {
      const active = visible.filter(d => d.status !== 'unconfigured');
      state.tab = active.length === 1 ? active[0].department : (active.length > 1 ? 'overview' : (visible[0]?.department || 'overview'));
    }
    state.error = '';
  } catch (err) {
    if (version === loadVersion) state.error = err.message;
  } finally {
    if (version === loadVersion) {
      state.loading = false;
      render();
    }
  }
}

function renderAlertText(row, memberMap) {
  const who = memberMap.get(row.personId)?.name || '';
  const prefix = who ? who + ' · ' : '';
  if (row.category === 'daily') return prefix + '日报：' + (row.label || '');
  if (row.category === 'quality') return prefix + (qualityLabel[row.riskCategory] || row.label || '行为质检待核对');
  return prefix + (row.label || '');
}

function renderAlertsSection(alerts, memberMap, title) {
  const active = (alerts || []).filter(a => !a.handled && !state.handled?.[a.id]);
  if (!active.length) return '';
  return `<section class="bb-card">
    <div class="bb-card-head"><h2>${esc(title)}</h2><span class="bb-pill num" data-tone="orange">${active.length} 项</span></div>
    <div style="display:grid;gap:7px">
      ${active.slice(0, 12).map(a => {
        const href = a.drilldown?.webHref;
        const text = renderAlertText(a, memberMap);
        return `<div class="bb-row-item">
          <span style="display:flex;align-items:center;gap:8px;min-width:0">
            ${a.id ? `<button type="button" data-handle-alert="${esc(a.id)}" data-handle-label="${esc(text)}" title="标记为已处理" style="width:20px;height:20px;border-radius:999px;border:1.5px solid var(--line-strong);background:transparent;color:var(--muted);cursor:pointer;flex:none;padding:0">✓</button>` : ''}
            <span>${esc(text)}</span>
          </span>
          ${href ? `<a href="${esc(href)}" style="color:var(--blue);text-decoration:none;white-space:nowrap;font-weight:500">查看 ↗</a>` : ''}
        </div>`;
      }).join('')}
    </div>
  </section>`;
}

function renderMatrixSection(dept) {
  const accounts = Array.isArray(dept.byWecomAccount) ? dept.byWecomAccount : [];
  const sales = Array.isArray(dept.bySales) ? dept.bySales : [];
  if (!accounts.length && !sales.length) {
    const members = dept.members || [];
    if (!members.length) return '';
    return `<section class="bb-card" style="overflow-x:auto">
      <div class="bb-card-head"><h2>销售团队战报</h2><span class="bb-pill num">${members.length} 人</span></div>
      <table class="bb-table"><thead><tr><th>成员</th><th>本周传图</th><th>业务动态</th><th>日报</th></tr></thead>
      <tbody>${members.map(m => `<tr>
        <td><strong>${esc(m.name)}</strong></td>
        <td class="num">${m.screenshotUpload ? `已传 ${esc(m.screenshotUpload.weekDone ?? 0)} / 建议 ${esc(m.screenshotUpload.suggested ?? 0)}` : '—'}</td>
        <td class="num">${m.businessActivity ? `跟进 ${esc(m.businessActivity.followed ?? 0)} · 电话 ${esc(m.businessActivity.phoneCalls ?? 0)}` : '—'}</td>
        <td><span class="bb-pill">${esc(m.daily || '—')}</span></td>
      </tr>`).join('')}</tbody></table>
    </section>`;
  }
  const mode = state.matrix === 'sales' ? 'sales' : 'accounts';
  const showRedline = [...accounts, ...sales].some(r => r.redlineOpen !== null && r.redlineOpen !== undefined);
  const healthBadge = h => h === 'danger' ? '<span class="bb-pill" data-tone="red">风险</span>'
    : h === 'warning' ? '<span class="bb-pill" data-tone="orange">注意</span>'
      : h === 'healthy' ? '<span class="bb-pill" data-tone="green">健康</span>'
        : '<span class="bb-pill">未观测</span>';
  const rows = mode === 'accounts'
    ? accounts.map(r => `<tr>
        <td><strong>${esc(r.displayName || '未关联企微号')}</strong> ${healthBadge(r.health)}</td>
        <td>${esc(r.personName || '待认领')}${r.deputyName ? ` <span class="bb-pill" data-tone="orange">${esc(r.deputyName)}代管</span>` : ''}</td>
        <td class="num">${esc(r.customers ?? 0)} / +${esc(r.newCustomers ?? 0)}${r.deletedByCustomer ? ` / -${esc(r.deletedByCustomer)}` : ''}</td>
        <td class="num">${esc(r.firstContacted ?? 0)} / ${esc(r.effectiveComm ?? 0)}</td>
        <td class="num">${esc(r.p0Urgent ?? 0)} / ${esc(r.p1Overdue ?? 0)} / ${esc(r.saPipeline ?? 0)}</td>
        <td class="num">${esc(r.uploadWeekDone ?? 0)} / ${esc((r.uploadWeekDone ?? 0) + (r.uploadSuggested ?? 0))}</td>
        ${showRedline ? `<td class="num">${r.redlineOpen === null ? '—' : esc(r.redlineOpen)}</td>` : ''}
      </tr>`).join('')
    : sales.map(r => `<tr>
        <td><strong>${esc(r.personName)}</strong> ${healthBadge(r.health)}</td>
        <td class="num">${esc(r.customers ?? 0)} / +${esc(r.newCustomers ?? 0)}${r.deletedByCustomer ? ` / -${esc(r.deletedByCustomer)}` : ''}</td>
        <td class="num">${esc(r.firstContacted ?? 0)} / ${esc(r.effectiveComm ?? 0)}</td>
        <td class="num">${esc(r.p0Urgent ?? 0)} / ${esc(r.p1Overdue ?? 0)} / ${esc(r.saPipeline ?? 0)}</td>
        <td class="num">${esc(r.uploadWeekDone ?? 0)} / ${esc((r.uploadWeekDone ?? 0) + (r.uploadSuggested ?? 0))}</td>
        ${showRedline ? `<td class="num">${r.redlineOpen === null ? '—' : esc(r.redlineOpen)}</td>` : ''}
      </tr>`).join('');
  return `<section class="bb-card" style="overflow-x:auto">
    <div class="bb-card-head">
      <h2>销售团队战报</h2>
      <div class="bb-seg">
        <button type="button" data-matrix="accounts" data-active="${mode === 'accounts' ? '1' : '0'}">按企微号 (${accounts.length})</button>
        <button type="button" data-matrix="sales" data-active="${mode === 'sales' ? '1' : '0'}">按销售 (${sales.length})</button>
      </div>
    </div>
    <table class="bb-table"><thead><tr>
      <th>${mode === 'accounts' ? '接待企微号' : '销售成员'}</th>
      ${mode === 'accounts' ? '<th>负责 / 代管</th>' : ''}
      <th>在池 / 新增 / 单删</th>
      <th>首联 / 有效沟通</th>
      <th>P0 / P1 / S·A</th>
      <th>本周传图</th>
      ${showRedline ? '<th>红线</th>' : ''}
    </tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

function renderAccessGate(access) {
  const isLogin = access.status === 401;
  const primary = isLogin
    ? `<a class="bb-gate-btn bb-gate-btn-primary" href="${esc(access.loginHref || '/office-login?next=%2Fboss-board')}">去飞书登录</a>`
    : access.fallbackHref
      ? `<a class="bb-gate-btn bb-gate-btn-primary" href="${esc(access.fallbackHref)}">${esc(access.fallbackLabel || '前往销售工作台')} ↗</a>`
      : '';
  const tips = isLogin ? '' : `<ul class="bb-gate-tips">
    <li>销售同事可在销售工作台直接跟进与查看自己名下的客户</li>
    <li>如需开通管理层视角，请联系公司管理员在「成员管理」调整角色后点击下方重新检测</li>
  </ul>`;
  root.innerHTML = `<section class="bb-gate" role="alert">
    <div class="bb-gate-icon" data-tone="${isLogin ? 'blue' : 'orange'}">${isLogin ? '🛡' : '🔒'}</div>
    <h2>${esc(access.error)}</h2>
    <p>${esc(access.hint)}</p>
    ${tips}
    <div class="bb-gate-actions">
      ${primary}
      <button type="button" class="bb-gate-btn" data-recheck="1"${state.loading ? ' disabled' : ''}>${state.loading ? '检测中…' : '重新检测权限'}</button>
    </div>
  </section>`;
  root.querySelector('[data-recheck]')?.addEventListener('click', () => { void load(); });
}

function updateTopbarSalesLink(show) {
  const link = document.querySelector('#bb-sales-link');
  if (link) link.style.display = show ? '' : 'none';
}

function render() {
  if (state.access) {
    updateTopbarSalesLink(Boolean(state.access.fallbackHref));
    renderAccessGate(state.access);
    return;
  }
  if (state.error && !state.board) {
    updateTopbarSalesLink(false);
    root.innerHTML = `<div class="bb-web-loading"><p>${esc(state.error)}</p><button type="button" class="bb-gate-btn" data-recheck="1">重试</button></div>`;
    root.querySelector('[data-recheck]')?.addEventListener('click', () => { void load(); });
    return;
  }
  const board = state.board;
  if (!board) return;
  const depts = (board.departments || []).filter(d => d.status !== 'forbidden');
  const isOverview = state.tab === 'overview';
  const active = isOverview ? null : (depts.find(d => d.department === state.tab) || depts[0] || null);
  const canOpenSales = depts.some(d => d.department === 'sales');
  updateTopbarSalesLink(canOpenSales);
  const memberMap = new Map((isOverview ? board.members : active?.members || []).map(m => [m.personId, m]));

  let bodyHtml = '';
  if (isOverview) {
    const activeDepts = depts.filter(d => d.status !== 'unconfigured');
    bodyHtml = `
      ${renderAlertsSection(board.alerts, memberMap, '跨部门重点关注')}
      <div class="bb-split">
        ${activeDepts.map(d => {
          const top = (d.metrics || []).filter(m => !m.metricId.includes('.funnel.') || m.metricId.endsWith('.sales')).slice(0, 4);
          return `<section class="bb-card">
            <div class="bb-card-head">
              <h2>${esc(d.label)} <span class="bb-pill" data-tone="${d.status === 'ok' ? 'green' : 'orange'}">${esc(statusLabel[d.status] || d.status)}</span></h2>
              <button data-tab="${esc(d.department)}" style="border:0;background:transparent;color:var(--blue);cursor:pointer;font:inherit;font-size:12.5px">进入详情 →</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
              ${top.map(m => `<div style="background:var(--well);border:1px solid var(--line);border-radius:12px;padding:10px 12px"><div style="font-size:11.5px;color:var(--muted)">${esc(m.label)}</div><div class="num" style="font-size:18px;font-weight:700;margin-top:3px">${m.value === null ? '—' : esc(m.value + (m.unit ? ' ' + m.unit : ''))}</div></div>`).join('')}
            </div>
          </section>`;
        }).join('')}
      </div>`;
  } else if (!active || active.status === 'unconfigured' || active.status === 'disabled') {
    const info = state.health.find(item => item.id === active?.department);
    bodyHtml = `<section class="bb-card" style="border-style:dashed">
      <h2>${esc(active?.label || '部门看板')} · ${esc(statusLabel[active?.status] || '待接入')}</h2>
      <p style="margin:0;font-size:13px;color:var(--muted)">${esc(info?.description || '当前部门尚未接入数据服务。')}</p>
    </section>`;
  } else {
    const mMap = new Map((active.metrics || []).map(m => [m.metricId, m]));
    const flow = active.v2Funnel?.flow || [
      { key: 'added', label: '新加好友', count: active.v2Summary?.newCustomers ?? mMap.get('sales.funnel.wechatAdded')?.value ?? 0 },
      { key: 'effectiveComm', label: '有效沟通', count: mMap.get('sales.funnel.communicationConfirmed')?.value ?? 0 },
      { key: 'won', label: '成交', count: mMap.get('sales.funnel.sales')?.value ?? 0 },
    ];
    const flowMax = Math.max(1, ...flow.map(s => s.count || 0));
    const stages = active.v2Funnel?.stages || [];
    const stageTotal = stages.reduce((sum, s) => sum + (s.count || 0), 0);
    const v2 = active.v2Summary || {};
    bodyHtml = `
      <section class="bb-kpi-strip">
        <div class="bb-kpi-cell"><span class="lbl">确认成交</span><strong class="val num">${esc(flow.find(f => f.key === 'won')?.count ?? 0)} 单</strong><span class="sub num">付款 ${esc(mMap.get('sales.funnel.payments')?.value ?? 0)} 笔</span></div>
        <div class="bb-kpi-cell"><span class="lbl">新增好友</span><strong class="val num">${esc(flow.find(f => f.key === 'added')?.count ?? 0)} 位</strong><span class="sub num">有效沟通 ${esc(flow.find(f => f.key === 'effectiveComm')?.count ?? 0)}</span></div>
        <div class="bb-kpi-cell"><span class="lbl">S/A 重点储备</span><strong class="val num">${esc(v2.saPipeline ?? active.focus?.length ?? 0)} 位</strong><span class="sub num">本周传图 ${esc(v2.uploadWeekDone ?? 0)} / 建议 ${esc(v2.uploadSuggested ?? 0)}</span></div>
        <div class="bb-kpi-cell"><span class="lbl">急跟与风控</span><strong class="val num">${esc((v2.p0Urgent ?? 0) + (v2.p1Overdue ?? 0))} 项</strong><span class="sub num">P0 ${esc(v2.p0Urgent ?? 0)} · P1 ${esc(v2.p1Overdue ?? 0)}</span></div>
      </section>
      <div class="bb-split">
        <section class="bb-card">
          <div class="bb-card-head"><h2>期间转化漏斗</h2><span class="bb-pill">V2 期间流量</span></div>
          ${flow.map((s, idx) => `<div style="display:grid;grid-template-columns:76px 1fr 56px;align-items:center;gap:10px;font-size:12.5px">
            <span style="color:var(--muted)">${esc(s.label)}</span>
            <div style="height:24px;border-radius:8px;background:var(--well);border:1px solid var(--line);overflow:hidden"><div style="height:100%;width:${s.count > 0 ? Math.max(8, Math.round(s.count / flowMax * 100)) : 0}%;background:${idx === flow.length - 1 ? 'linear-gradient(90deg,#10b981,#34d399)' : 'linear-gradient(90deg,#3b82f6,#6366f1)'}"></div></div>
            <strong class="num" style="text-align:right">${esc(s.count ?? 0)}</strong>
          </div>`).join('')}
        </section>
        <section class="bb-card">
          <div class="bb-card-head"><h2>当前在池阶段分布</h2><span class="bb-pill num">活跃 ${stageTotal} 位</span></div>
          ${stageTotal > 0 ? `<div class="bb-prop-bar">${stages.filter(s => s.count > 0).map(s => `<div class="bb-prop-seg num" style="flex:${s.count};background:${stageColors[s.key] || '#3b82f6'}">${esc(s.label)} ${Math.round(s.count / stageTotal * 100)}%</div>`).join('')}</div>` : '<div style="font-size:12.5px;color:var(--subtle)">暂无在池阶段快照</div>'}
          <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted)"><span>休眠 ${esc(active.v2Funnel?.closed?.sleeping ?? 0)} 位</span><span>流失 ${esc(active.v2Funnel?.closed?.lost ?? 0)} 位</span></div>
        </section>
      </div>
      ${renderMatrixSection(active)}
      ${renderAlertsSection(active.alerts, memberMap, '老板关注雷达')}
      ${active.focus?.length ? `<section class="bb-card">
        <div class="bb-card-head"><h2>S/A 重点客户</h2><span class="bb-pill num">${active.focus.length} 位</span></div>
        <div style="display:grid;gap:7px">
          ${active.focus.map(f => `<a class="bb-row-item" href="${esc(f.drilldown?.webHref || '/sales/team?customer=' + encodeURIComponent(f.id))}"><span><strong>[${esc(f.grade)}]</strong> ${esc(f.name)}</span><span style="color:var(--muted)">${esc(f.nextAt || '待安排')} ↗</span></a>`).join('')}
        </div>
      </section>` : ''}`;
  }

  root.innerHTML = `<div class="bb-shell">
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
      <div>
        <h1 style="margin:0;font-size:20px;font-weight:700">老板看板</h1>
        <div class="num" style="font-size:12px;color:var(--muted);margin-top:2px">${esc(board.period.from)} 至 ${esc(board.period.to)} · ${esc(board.timezone)}</div>
      </div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
        <div class="bb-seg">
          ${[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([k, l]) =>
            `<button type="button" data-range="${k}" data-active="${state.range === k ? '1' : '0'}">${l}</button>`).join('')}
        </div>
        <button type="button" class="bb-gate-btn" style="height:32px;padding:0 12px;font-size:12px" data-refresh="1">${state.loading ? '刷新中…' : '刷新'}</button>
      </div>
    </div>
    ${state.error ? `<div role="alert" class="bb-card" style="color:var(--orange)">${esc(state.error)}</div>` : ''}
    <div style="display:flex;flex-wrap:wrap;gap:6px">
      ${depts.map(d => `<button type="button" class="bb-gate-btn" style="height:30px;padding:0 12px;font-size:12.5px;${state.tab === d.department ? 'background:var(--cta-bg);color:var(--cta-fg);border-color:transparent;font-weight:600' : ''}" data-tab="${esc(d.department)}">${esc(d.label)}</button>`).join('')}
      <button type="button" class="bb-gate-btn" style="height:30px;padding:0 12px;font-size:12.5px;${state.tab === 'overview' ? 'background:var(--cta-bg);color:var(--cta-fg);border-color:transparent;font-weight:600' : ''}" data-tab="overview">全公司总览</button>
    </div>
    ${bodyHtml}
  </div>`;

  root.querySelectorAll('[data-range]').forEach(btn => btn.addEventListener('click', () => { state.range = btn.dataset.range; void load(); }));
  root.querySelectorAll('[data-refresh]').forEach(btn => btn.addEventListener('click', () => { void load(); }));
  root.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => { state.tab = btn.dataset.tab; render(); }));
  root.querySelectorAll('[data-matrix]').forEach(btn => btn.addEventListener('click', () => { state.matrix = btn.dataset.matrix; render(); }));
  root.querySelectorAll('[data-handle-alert]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.handleAlert;
    if (!id) return;
    state.handled = { ...(state.handled || {}), [id]: true };
    render();
    void fetch('/sales/team-api/boss-radar', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'mark', id, label: btn.dataset.handleLabel || '' }),
    }).catch(() => {});
  }));
}

void load();
