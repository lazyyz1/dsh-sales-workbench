// Standalone Team Web (/boss-board on 3443 / cloud HTTPS) renderer:
// Fetches /api/boss-board/v1/board and /api/boss-board/v1/departments using the existing
// HttpOnly sales_workbench session cookie, with zero dependency on Harness __ModuleLoader__.
const root = typeof document !== 'undefined' ? document.querySelector('#bb-app') : null;
(() => {
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  if (!docEl?.dataset) return;
  let saved = 'light';
  try { saved = localStorage.getItem('dsh_boss_web_theme_v2') || 'light'; } catch {}
  docEl.dataset.theme = saved === 'dark' ? 'dark' : 'light';
  const btn = document.querySelector('#bb-theme-btn');
  const sync = () => { if (btn) btn.textContent = docEl.dataset.theme === 'light' ? '深色模式' : '浅色模式'; };
  sync();
  btn?.addEventListener('click', () => {
    const next = docEl.dataset.theme === 'light' ? 'dark' : 'light';
    docEl.dataset.theme = next;
    try { localStorage.setItem('dsh_boss_web_theme_v2', next); } catch {}
    sync();
  });
})();
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const state = { range: 'today', tab: '', matrix: 'accounts', board: null, health: [], loading: true, error: '', access: null, handled: {}, saving:false, note:'', receivedAt:'', healthError:false, loadedRange:'' };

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
  new: '#266df0',
  contacting: '#f59e0b',
  proposal: '#7c5cff',
  appointed: '#0ea5e9',
  won: '#18a058',
};

let loadVersion = 0;
async function load() {
  if (state.saving) return;
  state.note=''; state.error='';
  if (state.loadedRange !== state.range) {state.board=null; state.health=[];}
  const version = ++loadVersion;
  state.loading = true;
  render();
  try {
    const [bRes, hRes] = await Promise.all([
      fetch('/api/boss-board/v1/board?range=' + state.range, { cache:'no-store',signal:AbortSignal.timeout(20000),headers:{accept:'application/json'} }),
      fetch('/api/boss-board/v1/departments', { cache:'no-store',signal:AbortSignal.timeout(20000),headers:{accept:'application/json'} }).catch(() => null),
    ]);
    if (version !== loadVersion) return;
    const denied = [bRes.status, hRes?.status];
    if (denied.includes(401) || denied.includes(403)) {
      const payload = await (!bRes.ok ? bRes : hRes).json().catch(() => null);
      if (version !== loadVersion) return;
      const status = denied.includes(401) ? 401 : 403;
      Object.assign(state, { board: null, health: [], handled:{}, tab: '', error: '',
        access: {
          status,
          code: payload?.code || (status === 401 ? 'LOGIN_REQUIRED' : 'BOSS_BOARD_FORBIDDEN'),
          error: status === 401 ? payload?.error || '请先使用公司飞书账号登录' : '仅已授权的管理员可查看老板看板',
          hint: (status === 401
            ? '登录后系统将按你的工作台角色自动匹配可查看的看板内容。'
            : '当前账号没有老板看板权限。'),
          fallbackHref: payload?.fallbackHref || null,
          fallbackLabel: payload?.fallbackLabel || '前往销售工作台',
          loginHref: payload?.loginHref || '/office-login?next=%2Fboss-board',
        } });
      return;
    }
    const bData = await bRes.json().catch(() => null);
    if (!bRes.ok || !bData?.period || !Array.isArray(bData.departments)) throw new Error(bData?.error || '老板看板暂时无法读取');
    const health = hRes?.ok ? (await hRes.json().catch(() => null))?.departments : null;
    if (version !== loadVersion) return;
    Object.assign(state, {board:bData,health:Array.isArray(health) ? health : [],healthError:!Array.isArray(health),
      access:null,handled:{},loadedRange:state.range,receivedAt:new Date().toLocaleTimeString('zh-CN',{hour12:false})});
    const visible = (bData.departments || []).filter(d => d.status !== 'forbidden');
    if (!state.tab || (state.tab !== 'overview' && !visible.some(d => d.department === state.tab))) {
      const active = visible.filter(d => d.status !== 'unconfigured');
      state.tab = active.length === 1 ? active[0].department : (active.length > 1 ? 'overview' : (visible[0]?.department || 'overview'));
    }
    state.error = '';
  } catch (err) {
    if (version === loadVersion) { state.error = /[一-鿿]/.test(err.message) ? err.message : '看板连接超时或网络中断，请重试。'; state.access=null; }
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

const attendanceLabel = { present: '出勤', late: '迟到', absent: '缺勤', leave: '请假', 'off-duty': '休息', unknown: '未知' };

function renderMembersTable(members, department = '') {
  if (!members?.length) return '';
  const hasAttendance = members.some(m => m.attendance && m.attendance !== 'unknown');
  const hasPulse = members.some(m => m.attributes?.['wp.active_seconds'] != null || m.attributes?.['wp.headline']);
  const useUploadCol = department === 'sales' || members.some(m => m.screenshotUpload != null);
  const pulseLink = m => {
    const ref = m.attributes?.['wp.report_ref'];
    if (typeof ref !== 'string' || !/^[\w-]{1,128}$/.test(ref)) return '';
    const href = '/work-pulse?report=' + encodeURIComponent(ref) + '&personId=' + encodeURIComponent(m.personId);
    return ' <a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer" style="color:var(--blue);text-decoration:none">详报 ↗</a>';
  };
  return `<section class="bb-pane" style="overflow-x:auto">
    <div class="bb-card-head"><h2>团队工作态</h2><span class="bb-pill num">${members.length} 人</span></div>
    <table class="bb-table"><thead><tr>
      <th>成员</th>
      ${hasAttendance ? '<th>今日考勤</th>' : ''}
      <th>${useUploadCol ? '截图上传情况' : '采集在线'}</th>
      <th>业务动态</th>
      ${hasPulse ? '<th>专注时长</th><th>工作摘要</th>' : ''}
      <th>日报</th>
    </tr></thead><tbody>${members.map(m => `<tr>
      <td style="font-weight:500">${esc(m.name)}</td>
      ${hasAttendance ? `<td>${esc(attendanceLabel[m.attendance] || '未知')}</td>` : ''}
      <td class="num">${useUploadCol ? (m.screenshotUpload ? `建议上传 ${esc(m.screenshotUpload.suggested ?? 0)} · 本周已传 ${esc(m.screenshotUpload.weekDone ?? 0)}` : '—') : (m.deviceOnline === true ? '在线' : m.deviceOnline === false ? '离线' : '未装助手')}</td>
      <td class="num">${m.businessActivity ? `跟进 ${esc(m.businessActivity.followed ?? 0)} · 电话 ${esc(m.businessActivity.phoneCalls ?? 0)} · 新客 ${esc(m.businessActivity.newCustomers ?? 0)}` : '—'}</td>
      ${hasPulse ? `<td class="num">${Number.isFinite(m.attributes?.['wp.active_seconds']) ? (m.attributes['wp.active_seconds'] / 3600).toFixed(1) + 'h' : '—'}</td>
      <td style="max-width:32ch;overflow:hidden;white-space:nowrap;text-overflow:ellipsis" title="${esc(m.attributes?.['wp.headline'])}">${esc(m.attributes?.['wp.headline'] || '—')}</td>` : ''}
      <td>${esc(m.daily || '—')}${pulseLink(m)}</td>
    </tr>`).join('')}</tbody></table>
  </section>`;
}

function renderAlertsSection(alerts, memberMap, title) {
  const active = (alerts || []).filter(a => !a.handled && !state.handled?.[a.id]);
  if (!active.length) return '';
  return `<section class="bb-pane">
    <div class="bb-card-head"><h2>${esc(title)}</h2><span class="bb-pill num" data-tone="orange">${active.length} 项</span></div>
    <div>
      ${active.slice(0, 12).map(a => {
        const href = a.drilldown?.webHref;
        const text = renderAlertText(a, memberMap);
        return `<div class="bb-row-item">
          <span style="display:flex;align-items:center;gap:8px;min-width:0">
            ${a.id ? `<button type="button" data-handle-alert="${esc(a.id)}" aria-label="标记为已处理" ${state.saving || state.loading ? 'disabled' : ''} data-handle-label="${esc(text)}" title="标记为已处理" class="bb-handle">✓</button>` : ''}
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
  return `<section class="bb-pane" style="overflow-x:auto">
    <div class="bb-card-head">
      <h2>团队执行矩阵</h2>
      <div class="bb-seg">
        <button type="button" data-matrix="accounts" data-active="${mode === 'accounts' ? '1' : '0'}">按企微号 (${accounts.length})</button>
        <button type="button" data-matrix="sales" data-active="${mode === 'sales' ? '1' : '0'}">按销售 (${sales.length})</button>
      </div>
    </div>
    <table class="bb-table"><thead><tr>
      <th>${mode === 'accounts' ? '接待企微号' : '销售成员'}</th>
      ${mode === 'accounts' ? '<th>负责 / 代管</th>' : ''}
      <th>在池 / 新 / 删</th>
      <th>首联 / 有效</th>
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
    <li>如需查看，请联系公司管理员核对授权后重新检测。</li>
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
  root.setAttribute('aria-busy',String(state.loading || state.saving));
  if (!state.board && state.loading && !state.access) {
    updateTopbarSalesLink(false);
    root.innerHTML='<section class="bb-web-loading" role="status"><div class="bb-read-icon"></div>正在核对权限并载入部门数据…</section>';
    return;
  }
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
  const memberMap = new Map((isOverview ? board.members || [] : active?.members || []).map(m => [m.personId, m]));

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
      </div>
      ${renderMembersTable(board.members)}`;
  } else if (!active || active.status === 'unconfigured' || active.status === 'disabled') {
    const info = state.health.find(item => item.id === active?.department);
    bodyHtml = `<section class="bb-card" style="border-style:dashed">
      <h2>${esc(active?.label || '部门看板')} · ${esc(statusLabel[active?.status] || '待接入')}</h2>
      <p style="margin:0;font-size:13px;color:var(--muted)">${esc(info?.description || '当前部门尚未接入数据服务。')}</p>
    </section>`;
  } else {
    const mMap = new Map((active.metrics || []).map(m => [m.metricId, m]));
    const flow = active.v2Funnel?.flow || [
      { key: 'added', label: '新加好友', count: active.v2Summary?.newCustomers ?? mMap.get('sales.funnel.wechatAdded')?.value },
      { key: 'effectiveComm', label: '有效沟通', count: mMap.get('sales.funnel.communicationConfirmed')?.value },
      { key: 'won', label: '成交', count: mMap.get('sales.funnel.sales')?.value },
    ];
    const flowMax = Math.max(1, ...flow.map(s => s.count || 0));
    const stages = active.v2Funnel?.stages || [];
    const stageTotal = stages.reduce((sum, s) => sum + (s.count || 0), 0);
    const v2 = active.v2Summary || {};
    const urgentTotal=Number.isFinite(v2.p0Urgent) && Number.isFinite(v2.p1Overdue) ? v2.p0Urgent+v2.p1Overdue : '—';
    bodyHtml = `
      <section class="bb-kpi-strip">
        <div class="bb-kpi-cell"><span class="lbl">确认成交</span><strong class="val num">${esc(flow.find(f => f.key === 'won')?.count ?? '—')} 单</strong><span class="sub num">付款 ${esc(mMap.get('sales.funnel.payments')?.value ?? '—')} 笔</span></div>
        <div class="bb-kpi-cell"><span class="lbl">新增好友</span><strong class="val num">${esc(flow.find(f => f.key === 'added')?.count ?? '—')} 位</strong><span class="sub num">有效沟通 ${esc(flow.find(f => f.key === 'effectiveComm')?.count ?? '—')}</span></div>
        <div class="bb-kpi-cell"><span class="lbl">S/A 重点储备</span><strong class="val num">${esc(v2.saPipeline ?? active.focus?.length ?? '—')} 位</strong><span class="sub num">本周传图 ${esc(v2.uploadWeekDone ?? '—')} / 建议 ${esc(v2.uploadSuggested ?? '—')}</span></div>
        <div class="bb-kpi-cell"><span class="lbl">急跟与风控</span><strong class="val num">${esc(urgentTotal)} 项</strong><span class="sub num">P0 ${esc(v2.p0Urgent ?? '—')} · P1 ${esc(v2.p1Overdue ?? '—')}</span></div>
      </section>
      <div class="bb-split">
        <section class="bb-pane">
          <div class="bb-card-head"><h2>本期业务量</h2><span class="bb-pill">按当前时段统计</span></div>
          ${flow.map((s, idx) => `<div style="display:grid;grid-template-columns:72px 1fr 48px;align-items:center;gap:10px;font-size:12px">
            <span style="color:var(--muted)">${esc(s.label)}</span>
            <div style="height:14px;border-radius:4px;background:var(--surface);border:1px solid var(--line-soft);overflow:hidden"><div style="height:100%;width:${s.count > 0 ? Math.max(6, Math.round(s.count / flowMax * 100)) : 0}%;background:${idx === flow.length - 1 ? '#18a058' : '#266df0'}"></div></div>
            <strong class="num" style="text-align:right">${esc(s.count ?? '—')}</strong>
          </div>`).join('')}
        </section>
        <section class="bb-pane">
          <div class="bb-card-head"><h2>当前在池阶段分布</h2><span class="bb-pill num">活跃 ${Array.isArray(active.v2Funnel?.stages) ? stageTotal : "—"} 位</span></div>
          ${stageTotal > 0 ? `<div class="bb-prop-bar">${stages.filter(s => s.count > 0).map(s => `<div class="bb-prop-seg" style="flex:${s.count};background:${stageColors[s.key] || '#266df0'}" title="${esc(s.label)} ${esc(s.count)}位 (${Math.round(s.count / stageTotal * 100)}%)"></div>`).join('')}</div>` : '<div style="font-size:12px;color:var(--subtle)">暂无在池阶段快照</div>'}
          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--muted)">${stages.map(s => `<span class="bb-viz-key" style="--stage:${stageColors[s.key] || '#266df0'}"><strong class="num" style="color:var(--text)">${esc(s.count ?? '—')}</strong> ${esc(s.label)}</span>`).join('')}</div>
          <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--subtle);padding-top:8px;border-top:1px solid var(--line-soft)"><span>休眠 ${esc(active.v2Funnel?.closed?.sleeping ?? '—')} 位</span><span>流失 ${esc(active.v2Funnel?.closed?.lost ?? '—')} 位</span></div>
        </section>
      </div>
      <div class="bb-split">
        ${renderMatrixSection(active)}
        <div>
          ${renderAlertsSection(active.alerts, memberMap, '待决雷达')}
          ${active.focus?.length ? `<section class="bb-pane" style="border-top:1px solid var(--line)">
            <div class="bb-card-head"><h2>S/A 重点客户</h2><span class="bb-pill num">${active.focus.length} 位</span></div>
            <div>
              ${active.focus.map(f => `<a class="bb-row-item" href="${esc(f.drilldown?.webHref || '/sales/team?customer=' + encodeURIComponent(f.id))}"><span><strong>[${esc(f.grade)}]</strong> ${esc(f.name)}</span><span style="color:var(--muted)">${esc(f.nextAt || '待安排')} ↗</span></a>`).join('')}
            </div>
          </section>` : ''}
        </div>
      </div>`;
  }

  root.innerHTML = `<div class="bb-shell">
    <div class="bb-toolbar-band">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        ${depts.map(d => `<button type="button" class="bb-gate-btn" style="height:26px;padding:0 10px;${state.tab === d.department ? 'background:var(--cta-bg);color:var(--cta-fg);border-color:transparent' : ''}" data-tab="${esc(d.department)}">${esc(d.label)}</button>`).join('')}
        <button type="button" class="bb-gate-btn" style="height:26px;padding:0 10px;${state.tab === 'overview' ? 'background:var(--cta-bg);color:var(--cta-fg);border-color:transparent' : ''}" data-tab="overview">全公司总览</button>
        <span class="num" style="font-size:11.5px;color:var(--subtle);margin-left:6px">${esc(board.period.from)} ~ ${esc(board.period.to)}</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="bb-updated" role="status">${state.loading ? '正在更新…' : '读取于 ' + esc(state.receivedAt)}</span>
        <div class="bb-seg">
          ${[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([k, l]) =>
            `<button type="button" ${state.saving || state.loading ? 'disabled' : ''} data-range="${k}" data-active="${state.range === k ? '1' : '0'}">${l}</button>`).join('')}
        </div>
        <button type="button" class="bb-gate-btn" style="height:28px" data-refresh="1" ${state.saving || state.loading ? 'disabled' : ''}>${state.loading ? '刷新中…' : '刷新'}</button>
      </div>
    </div>
    ${state.error ? `<div role="alert" class="bb-pane">${esc(state.error)} 数据仍为上次读取的结果。</div>` : ''}
    ${state.healthError ? '<div role="status" class="bb-notice">部门连接状态未更新，可点击刷新。</div>' : ''}
    ${state.saving || state.note ? '<div role="status" class="bb-notice">' + (state.saving ? '正在提交处理结果…' : esc(state.note)) + '</div>' : ''}
    ${bodyHtml}
  </div>`;

  root.querySelectorAll('[data-range]').forEach(btn => btn.addEventListener('click', () => { state.range = btn.dataset.range; void load(); }));
  root.querySelectorAll('[data-refresh]').forEach(btn => btn.addEventListener('click', () => { void load(); }));
  root.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => { state.tab = btn.dataset.tab; render(); }));
  root.querySelectorAll('[data-matrix]').forEach(btn => btn.addEventListener('click', () => { state.matrix = btn.dataset.matrix; render(); }));
  root.querySelectorAll('[data-handle-alert]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.dataset.handleAlert;
    if (!id || state.saving || state.loading) return;
    state.saving = true;
    state.note = '';
    render();
    try {
      const res = await fetch('/sales/team-api/boss-radar', {
        method:'POST',signal:AbortSignal.timeout(18000),
        headers:{'content-type':'application/json',accept:'application/json'},
        body:JSON.stringify({action:'mark',id,label:btn.dataset.handleLabel || ''}),
      });
      const receipt = await res.json().catch(()=>null);
      if (res.status === 401 || res.status === 403) {
        state.board=null;
        state.handled={};
        state.health=[];
        state.error='看板权限需要重新核对，请重试。';
        return;
      }
      if (!res.ok || receipt?.ok !== true || !Object.hasOwn(receipt.handled || {},id) || !receipt.handled[id]?.at)
        throw new Error();
      state.handled = {...state.handled,[id]:true};
      state.note='已处理 1 条提醒';
    } catch {
      state.note='处理结果未确认，提醒已保留。请刷新核对后重试。';
    } finally { state.saving=false;render(); }
  }));
}

void load();
