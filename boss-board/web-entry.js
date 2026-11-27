// Standalone Team Web (/boss-board on 3443 / cloud HTTPS) renderer:
// Fetches /api/boss-board/v1/board and /api/boss-board/v1/departments using the existing
// HttpOnly sales_workbench session cookie, with zero dependency on Harness __ModuleLoader__.
const root = document.querySelector('#bb-app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const state = { range: 'today', tab: '', board: null, health: [], loading: true, error: '' };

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
      Object.assign(state, { board: null, health: [], tab: '', error: '',
        access: denied.includes(401) ? 401 : 403 });
      return;
    }
    const bData = await bRes.json().catch(() => null);
    if (!bRes.ok || !bData) throw new Error(bData?.error || '老板看板暂时无法读取');
    const health = hRes?.ok ? (await hRes.json().catch(() => null))?.departments : null;
    if (version !== loadVersion) return;
    Object.assign(state, { board: bData, health: health || [], access: null });
    if (!state.tab) {
      const visible = (bData.departments || []).filter(d => d.status !== 'forbidden');
      const active = visible.filter(d => d.status !== 'unconfigured');
      state.tab = active.length === 1 ? active[0].department : 'overview';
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

function render() {
  if (state.access === 401) {
    root.innerHTML = '<div class="bb-web-loading"><p>请先使用公司飞书账号登录工作台后再查看老板看板。</p><a href="/sales/team">去飞书扫码登录</a></div>';
    return;
  }
  if (state.access === 403) {
    root.innerHTML = '<div class="bb-web-loading"><p>当前账号没有老板看板权限。</p><a href="/sales/team">返回销售工作台</a></div>';
    return;
  }
  if (state.error && !state.board) {
    root.innerHTML = `<div class="bb-web-loading"><p>${esc(state.error)}</p><a href="/boss-board">重试</a></div>`;
    return;
  }
  const board = state.board;
  if (!board) return;
  const depts = (board.departments || []).filter(d => d.status !== 'forbidden');
  const active = depts.find(d => d.department === state.tab) || depts[0];
  const metrics = (state.tab === 'overview' ? board.metrics : active?.metrics || []).filter(m => !m.metricId.includes('.funnel.'));
  const funnel = (active?.metrics || []).filter(m => m.metricId.includes('.funnel.'));
  const fMax = Math.max(1, ...funnel.map(f => f.value || 0));

  root.innerHTML = `
    <div style="max-width:1180px;margin:0 auto;padding:20px 24px 40px;display:grid;gap:16px">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">
        <div>
          <h1 style="margin:0;font-size:20px">老板看板</h1>
          <div style="font-size:12.5px;color:#5b626d">${esc(board.period.from)} 至 ${esc(board.period.to)} · ${esc(board.timezone)}</div>
        </div>
        <div style="display:flex;gap:6px">
          ${[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([k, l]) =>
            `<button data-range="${k}" style="height:30px;padding:0 12px;border-radius:8px;border:1px solid rgba(15,17,21,.12);background:${state.range === k ? '#0f1115' : '#fff'};color:${state.range === k ? '#fff' : '#0f1115'};cursor:pointer">${l}</button>`).join('')}
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${depts.map(d => `<button data-tab="${esc(d.department)}" style="height:32px;padding:0 12px;border-radius:9px;border:1px solid rgba(15,17,21,.1);background:${state.tab === d.department ? '#fff' : 'transparent'};font-weight:${state.tab === d.department ? '600' : '400'};cursor:pointer">${esc(d.label)}</button>`).join('')}
        <button data-tab="overview" style="height:32px;padding:0 12px;border-radius:9px;border:1px solid rgba(15,17,21,.1);background:${state.tab === 'overview' ? '#fff' : 'transparent'};font-weight:${state.tab === 'overview' ? '600' : '400'};cursor:pointer">全公司总览</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">
        ${metrics.map(m => `<div style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:14px;padding:14px 16px"><div style="font-size:12px;color:#5b626d">${esc(m.label)}</div><div style="font-size:22px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums">${m.value === null ? '—' : esc(m.value + ' ' + (m.unit || ''))}</div></div>`).join('')}
      </div>
      ${funnel.length ? `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:18px 20px;display:grid;gap:10px">
        <h2 style="margin:0;font-size:15px">六级转化漏斗</h2>
        ${funnel.map(s => `<div style="display:grid;grid-template-columns:86px 1fr 64px;align-items:center;gap:10px;font-size:13px"><span>${esc(s.label)}</span><div style="height:24px;background:#f3f5f8;border-radius:6px;overflow:hidden"><div style="height:100%;width:${s.value > 0 ? Math.max(6, Math.round(s.value / fMax * 100)) : 0}%;background:#2f66e0"></div></div><strong style="text-align:right;font-variant-numeric:tabular-nums">${esc(s.value)}</strong></div>`).join('')}
      </section>` : ''}
      ${active?.focus?.length ? `<section style="background:#fff;border:1px solid rgba(15,17,21,.09);border-radius:16px;padding:18px 20px;display:grid;gap:8px">
        <h2 style="margin:0;font-size:15px">S/A 重点客户（${active.focus.length}）</h2>
        ${active.focus.map(f => `<a href="${esc(f.drilldown?.webHref || '/sales/team?customer=' + encodeURIComponent(f.id))}" style="display:flex;justify-content:space-between;padding:8px 10px;border-radius:10px;background:#f8f9fb;color:#0f1115;text-decoration:none;font-size:13px"><span><strong>[${esc(f.grade)}]</strong> ${esc(f.name)}</span><span style="color:#5b626d">${esc(f.nextAt || '待安排')} ↗</span></a>`).join('')}
      </section>` : ''}
    </div>`;

  root.querySelectorAll('[data-range]').forEach(btn => btn.addEventListener('click', () => {
    state.range = btn.dataset.range;
    void load();
  }));
  root.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => {
    state.tab = btn.dataset.tab;
    render();
  }));
}

void load();
