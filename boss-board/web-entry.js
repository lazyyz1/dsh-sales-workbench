// Standalone Team Web (/boss-board on 3443 / cloud HTTPS) renderer:
// Fetches /api/boss-board/v1/board and /api/boss-board/v1/departments using the existing
// HttpOnly sales_workbench session cookie, with zero dependency on Harness __ModuleLoader__.
const root = document.querySelector('#bb-app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const state = { range: 'today', tab: '', board: null, health: [], loading: true, error: '', access: null };

const attendanceLabel = {
  working: '在岗', late: '迟到', leave: '请假', absent: '缺勤', off_duty: '非工作日', unknown: '未知',
};
const statusLabel = { ok: '运行正常', delayed: '数据延迟', unconfigured: '待接入', disabled: '已停用' };
const qualityLabel = {
  perfunctory_reply: '回复偏敷衍',
  over_promise: '疑似承诺过头',
  missing_discovery: '关键问题未问全',
  contact_limit_breach: '触达了拒联客户',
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

function renderMembersTable(members, department = '') {
  if (!members?.length) return '';
  const hasAttendance = members.some(m => m.attendance && m.attendance !== 'unknown');
  const hasPulse = members.some(m => m.attributes?.['wp.active_seconds'] != null || m.attributes?.['wp.headline']);
  const useUploadCol = department === 'sales' || members.some(m => m.screenshotUpload != null);
  const pulseLink = m => {
    const ref = m.attributes?.['wp.report_ref'];
    if (typeof ref !== 'string' || !/^[\w-]{1,128}$/.test(ref)) return '';
    const href = '/work-pulse?report=' + encodeURIComponent(ref) + '&personId=' + encodeURIComponent(m.personId);
    return ' <a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">详报 ↗</a>';
  };
  return `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:18px 20px;display:grid;gap:10px;overflow-x:auto">
    <h2 style="margin:0;font-size:15px">团队工作态（${members.length} 人）</h2>
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead><tr style="text-align:left;color:#5b626d;border-bottom:1px solid rgba(15,17,21,.08)">
        <th style="padding:8px 6px">成员</th>
        ${hasAttendance ? '<th style="padding:8px 6px">今日考勤</th>' : ''}
        <th style="padding:8px 6px">${useUploadCol ? '截图上传情况' : '采集在线'}</th>
        <th style="padding:8px 6px">业务动态</th>
        ${hasPulse ? '<th style="padding:8px 6px">专注时长</th><th style="padding:8px 6px">工作摘要</th>' : ''}
        <th style="padding:8px 6px">日报</th>
      </tr></thead>
      <tbody>${members.map(m => `<tr style="border-bottom:1px solid rgba(15,17,21,.06)">
        <td style="padding:8px 6px;font-weight:500">${esc(m.name)}</td>
        ${hasAttendance ? `<td style="padding:8px 6px">${esc(attendanceLabel[m.attendance] || '未知')}</td>` : ''}
        <td style="padding:8px 6px;font-variant-numeric:tabular-nums">${useUploadCol ? (m.screenshotUpload ? `建议上传 ${esc(m.screenshotUpload.suggested ?? 0)} · 本周已传 ${esc(m.screenshotUpload.weekDone ?? 0)}` : '—') : (m.deviceOnline === true ? '在线' : m.deviceOnline === false ? '离线' : '未装助手')}</td>
        <td style="padding:8px 6px;font-variant-numeric:tabular-nums">${m.businessActivity ? `跟进 ${esc(m.businessActivity.followed ?? 0)} · 电话 ${esc(m.businessActivity.phoneCalls ?? 0)} · 新客 ${esc(m.businessActivity.newCustomers ?? 0)}` : '—'}</td>
        ${hasPulse ? `<td style="padding:8px 6px;font-variant-numeric:tabular-nums">${Number.isFinite(m.attributes?.['wp.active_seconds']) ? (m.attributes['wp.active_seconds'] / 3600).toFixed(1) + 'h' : '—'}</td>
        <td style="padding:8px 6px;max-width:32ch;overflow:hidden;white-space:nowrap;text-overflow:ellipsis" title="${esc(m.attributes?.['wp.headline'])}">${esc(m.attributes?.['wp.headline'] || '—')}</td>` : ''}
        <td style="padding:8px 6px">${esc(m.daily || '—')}${pulseLink(m)}</td>
      </tr>`).join('')}</tbody>
    </table>
  </section>`;
}

function renderAlertsSection(alerts, memberMap, title) {
  const active = (alerts || []).filter(a => !a.handled && !state.handled?.[a.id]);
  if (!active.length) return '';
  return `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:18px 20px;display:grid;gap:8px">
    <h2 style="margin:0;font-size:15px">${esc(title)}（${active.length}）</h2>
    ${active.slice(0, 12).map(a => {
      const href = a.drilldown?.webHref;
      const text = renderAlertText(a, memberMap);
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;background:#f8f9fb;font-size:13px">
        <span style="display:flex;align-items:center;gap:8px">
          ${a.id ? `<button type="button" data-handle-alert="${esc(a.id)}" data-handle-label="${esc(text)}" title="标记为已处理" style="width:20px;height:20px;border-radius:6px;border:1.5px solid rgba(15,17,21,.22);background:#fff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;flex:none">✓</button>` : ''}
          <span>${esc(text)}</span>
        </span>
        ${href ? `<a href="${esc(href)}" style="color:#2f66e0;text-decoration:none;white-space:nowrap">查看 ↗</a>` : ''}
      </div>`;
    }).join('')}
  </section>`;
}

function renderAccessGate(access) {
  const isLogin = access.status === 401;
  const iconSvg = isLogin
    ? '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4"/></svg>'
    : '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zm2 0V8a4 4 0 1 1 8 0v3"/></svg>';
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
    <div class="bb-gate-icon" data-tone="${isLogin ? 'blue' : 'orange'}" aria-hidden="true">${iconSvg}</div>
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
    const upcomingDepts = depts.filter(d => d.status === 'unconfigured');
    bodyHtml = `
      ${renderAlertsSection(board.alerts, memberMap, '跨部门重点关注')}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px">
        ${activeDepts.map(d => {
          const top = (d.metrics || []).filter(m => !m.metricId.includes('.funnel.') || m.metricId.endsWith('.sales')).slice(0, 4);
          return `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:16px 18px;display:grid;gap:10px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong>${esc(d.label)} <span style="font-size:12px;font-weight:400;color:#5b626d">· ${esc(statusLabel[d.status] || d.status)}</span></strong>
              <button data-tab="${esc(d.department)}" style="border:none;background:transparent;color:#2f66e0;cursor:pointer;font-size:12.5px">进入详情 →</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
              ${top.map(m => `<div style="background:#f8f9fb;border-radius:10px;padding:8px 10px"><div style="font-size:11.5px;color:#5b626d">${esc(m.label)}</div><div style="font-size:16px;font-weight:600;margin-top:2px;font-variant-numeric:tabular-nums">${m.value === null ? '—' : esc(m.value + (m.unit ? ' ' + m.unit : ''))}</div></div>`).join('')}
            </div>
          </section>`;
        }).join('')}
        ${upcomingDepts.map(d => `<section style="background:#fff;border:1px dashed rgba(15,17,21,.18);border-radius:16px;padding:16px 18px;display:grid;gap:6px">
          <strong>${esc(d.label)} <span style="font-size:12px;font-weight:400;color:#5b626d">· 待接入</span></strong>
          <div style="font-size:12.5px;color:#5b626d">该部门独立插件接入后，将在此自动汇总展示核心指标与异常提醒。</div>
        </section>`).join('')}
      </div>
      ${renderMembersTable(board.members)}`;
  } else if (!active || active.status === 'unconfigured' || active.status === 'disabled') {
    const info = state.health.find(item => item.id === active?.department);
    bodyHtml = `<section style="background:#fff;border:1px dashed rgba(15,17,21,.18);border-radius:16px;padding:24px;display:grid;gap:8px">
      <h2 style="margin:0;font-size:16px">${esc(active?.label || '部门看板')} · ${esc(statusLabel[active?.status] || '待接入')}</h2>
      <p style="margin:0;font-size:13.5px;color:#5b626d">${esc(info?.description || '当前部门尚未接入数据服务，接入后将在此展示专属指标、团队状态与异常提醒。')}</p>
    </section>`;
  } else {
    const metrics = (active.metrics || []).filter(m => !m.metricId.includes('.funnel.'));
    const funnel = (active.metrics || []).filter(m => m.metricId.includes('.funnel.'));
    const fMax = Math.max(1, ...funnel.map(f => f.value || 0));
    bodyHtml = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">
        ${metrics.map(m => `<div style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:14px;padding:14px 16px"><div style="font-size:12px;color:#5b626d">${esc(m.label)}</div><div style="font-size:22px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums">${m.value === null ? '—' : esc(m.value + ' ' + (m.unit || ''))}</div></div>`).join('')}
      </div>
      ${funnel.length ? `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:18px 20px;display:grid;gap:10px">
        <h2 style="margin:0;font-size:15px">六级转化漏斗</h2>
        ${funnel.map(s => `<div style="display:grid;grid-template-columns:86px 1fr 64px;align-items:center;gap:10px;font-size:13px"><span>${esc(s.label)}</span><div style="height:24px;background:#f3f5f8;border-radius:6px;overflow:hidden"><div style="height:100%;width:${s.value > 0 ? Math.max(6, Math.round(s.value / fMax * 100)) : 0}%;background:#2f66e0"></div></div><strong style="text-align:right;font-variant-numeric:tabular-nums">${esc(s.value)}</strong></div>`).join('')}
      </section>` : ''}
      ${renderAlertsSection(active.alerts, memberMap, '老板关注雷达')}
      ${renderMembersTable(active.members, active.department)}
      ${active.focus?.length ? `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:18px 20px;display:grid;gap:8px">
        <h2 style="margin:0;font-size:15px">S/A 重点客户（${active.focus.length}）</h2>
        ${active.focus.map(f => `<a href="${esc(f.drilldown?.webHref || '/sales/team?customer=' + encodeURIComponent(f.id))}" style="display:flex;justify-content:space-between;padding:8px 10px;border-radius:10px;background:#f8f9fb;color:#0f1115;text-decoration:none;font-size:13px"><span><strong>[${esc(f.grade)}]</strong> ${esc(f.name)}</span><span style="color:#5b626d">${esc(f.nextAt || '待安排')} ↗</span></a>`).join('')}
      </section>` : ''}`;
  }

  root.innerHTML = `
    <div style="max-width:1180px;margin:0 auto;padding:20px 24px 40px;display:grid;gap:16px">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
        <div>
          <h1 style="margin:0;font-size:20px">老板看板</h1>
          <div style="font-size:12.5px;color:#5b626d">${esc(board.period.from)} 至 ${esc(board.period.to)} · ${esc(board.timezone)}</div>
        </div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px">
          ${[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([k, l]) =>
            `<button data-range="${k}" style="height:30px;padding:0 12px;border-radius:8px;border:1px solid rgba(15,17,21,.12);background:${state.range === k ? '#0f1115' : '#fff'};color:${state.range === k ? '#fff' : '#0f1115'};cursor:pointer">${l}</button>`).join('')}
          <button data-refresh="1" style="height:30px;padding:0 12px;border-radius:8px;border:1px solid rgba(15,17,21,.12);background:#fff;color:#0f1115;cursor:pointer">${state.loading ? '刷新中…' : '刷新'}</button>
          ${canOpenSales ? '<a href="/sales/team" style="height:30px;line-height:28px;padding:0 12px;border-radius:8px;border:1px solid rgba(15,17,21,.12);background:#fff;color:#0f1115;text-decoration:none;font-size:13px">销售工作台 ↗</a>' : ''}
        </div>
      </div>
      ${state.error ? `<div role="alert" style="background:#fff4ed;border:1px solid #fed7aa;color:#9a3412;border-radius:12px;padding:10px 14px;font-size:13px">${esc(state.error)}</div>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${depts.map(d => `<button data-tab="${esc(d.department)}" style="height:32px;padding:0 12px;border-radius:9px;border:1px solid rgba(15,17,21,.1);background:${state.tab === d.department ? '#fff' : 'transparent'};font-weight:${state.tab === d.department ? '600' : '400'};cursor:pointer">${esc(d.label)}</button>`).join('')}
        <button data-tab="overview" style="height:32px;padding:0 12px;border-radius:9px;border:1px solid rgba(15,17,21,.1);background:${state.tab === 'overview' ? '#fff' : 'transparent'};font-weight:${state.tab === 'overview' ? '600' : '400'};cursor:pointer">全公司总览</button>
      </div>
      ${bodyHtml}
    </div>`;

  root.querySelectorAll('[data-range]').forEach(btn => btn.addEventListener('click', () => {
    state.range = btn.dataset.range;
    void load();
  }));
  root.querySelectorAll('[data-refresh]').forEach(btn => btn.addEventListener('click', () => {
    void load();
  }));
  root.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => {
    state.tab = btn.dataset.tab;
    render();
  }));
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
