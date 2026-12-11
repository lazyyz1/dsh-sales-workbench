import { bossAlerts, bossAttendanceLabels, bossAttendanceTone, bossRangeFrom, bossRanges, bossStatusNote, bossTiles, bossWatermark, formatBossValue } from '../boss-logic.js';
import { avatarInitial, avatarTone } from '../customer-presentation.js';
import { ringGauge } from '../components.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, bossBottomDock, element, emptyState, iconSvg, loading } from '../ui.js';

// 老板手机端驾驶舱（F7 + Phase 2 穿透）：时间范围 → 环形健康度 → 关键数字（可下钻）→ 动态企微号矩阵 → 待关注提醒 → 团队穿透。

const bossTileDrillTargets = Object.freeze({
  v2_p0_urgent: homePath + '?from=boss&bucket=P0_URGENT',
  v2_p1_overdue: homePath + '?from=boss&bucket=P1_OVERDUE',
  v2_sa_pipeline: homePath + '?from=boss&view=workbench',
  v2_redline_open: homePath + 'redline',
});

function bossMemberRow(member, navigate) {
  const row = element('li', undefined, 'boss-member');
  const name = member.name || member.personId;
  const avatar = element('span', avatarInitial(name), 'customer-avatar');
  avatar.dataset.tone = String(avatarTone(name));
  const body = element('div', undefined, 'customer-summary');
  const heading = element('div', undefined, 'card-heading');
  heading.append(element('strong', name));
  if (member.attendance && member.attendance !== 'unknown') {
    heading.append(element('span', bossAttendanceLabels[member.attendance] || member.attendance,
      'status-badge ' + bossAttendanceTone(member.attendance)));
  }
  body.append(heading);
  const activity = member.businessActivity || {};
  const parts = [];
  if (Number.isFinite(activity.newCustomers)) parts.push('新客 ' + activity.newCustomers);
  if (Number.isFinite(activity.followed)) parts.push('跟进 ' + activity.followed);
  if (Number.isFinite(activity.phoneCalls)) parts.push('电话 ' + activity.phoneCalls);
  if (member.screenshotUpload && typeof member.screenshotUpload === 'object') {
    parts.push('建议上传 ' + (member.screenshotUpload.suggested ?? 0) + ' · 本周已传 ' + (member.screenshotUpload.weekDone ?? 0));
  }
  if (typeof member.daily === 'string' && member.daily) parts.push('日报 ' + member.daily);
  body.append(element('p', parts.join(' · ') || '暂无业务动作', 'row-description'));
  row.append(avatar, body);
  if (member.personId && typeof navigate === 'function') {
    const drill = actionButton('', () => navigate(homePath + '?from=boss&ownerId=' + encodeURIComponent(member.personId)));
    drill.classList.add('boss-member-drill');
    drill.append(element('span', '客户'), iconSvg('arrowRight', 12));
    row.append(drill);
  }
  return row;
}

function bossAlertRow(alert, names) {
  const row = element('li', undefined, 'boss-alert' + (alert.handled ? ' handled' : ''));
  const tone = alert.handled ? 'neutral' : alert.severity === 'danger' ? 'danger' : alert.severity === 'warning' ? 'warn' : 'neutral';
  const badge = element('span', alert.handled ? '已处理' : alert.severity === 'danger' ? '紧急' : alert.severity === 'warning' ? '关注' : '提示',
    'status-badge ' + tone);
  const body = element('div');
  body.append(element('p', alert.label));
  const meta = [];
  if (alert.personId && names.has(alert.personId)) meta.push(names.get(alert.personId));
  if (Number.isInteger(alert.count) && alert.count > 1) meta.push(alert.count + ' 项');
  if (meta.length) body.append(element('small', meta.join(' · ')));
  row.append(badge, body);
  return row;
}

export function bossPage({ bossRequest, request, person, signal, show, navigate, logout }) {
  const range = bossRangeFrom(location.search);
  const redlineLink = actionLink('红线处置', homePath + 'redline');
  redlineLink.classList.add('nav-link');
  const workbenchLink = actionLink('真实工作台', homePath + '?from=boss&view=workbench');
  workbenchLink.classList.add('nav-link');
  show(loading('正在读取销售汇总…'), workbenchLink, redlineLink, logout);

  let latestBoard = null;
  let wecomAccounts = [];

  function tabs() {
    const nav = element('nav', undefined, 'bucket-tabs');
    nav.setAttribute('aria-label', '时间范围');
    for (const [key, label] of Object.entries(bossRanges)) {
      const button = actionButton(label, () => navigate(location.pathname + (key === 'today' ? '' : '?range=' + key), true));
      button.classList.add('filter-pill');
      button.setAttribute('aria-pressed', String(key === range));
      nav.append(button);
    }
    return nav;
  }

  function blocked(title, text) {
    const state = emptyState(title, text);
    state.className = 'crm-page boss-page';
    state.querySelector('h1').after(tabs());
    state.append(actionButton('重试', load));
    show(state, workbenchLink, redlineLink, logout);
  }

  function buildRingRow(metricById) {
    const done = metricById.get('v2_upload_week_done')?.value;
    const suggested = metricById.get('v2_upload_suggested')?.value;
    const sa = metricById.get('v2_sa_pipeline')?.value;
    const overdue = metricById.get('v2_p1_overdue')?.value;
    const rings = [];
    if (Number.isFinite(done) && Number.isFinite(suggested) && (done + suggested) > 0) {
      const pct = Math.round((done / (done + suggested)) * 100);
      rings.push(ringGauge({
        percent: pct,
        label: '本周传图覆盖',
        sublabel: '已传 ' + done + ' / 需关注 ' + (done + suggested),
        tone: pct >= 80 ? 'green' : pct >= 55 ? 'amber' : 'danger',
        size: 48,
      }));
    }
    if (Number.isFinite(sa) && Number.isFinite(overdue) && sa > 0) {
      const health = Math.max(0, Math.round(((sa - Math.min(sa, overdue)) / sa) * 100));
      rings.push(ringGauge({
        percent: health,
        label: 'S/A 推进健康',
        sublabel: '跟进中 ' + sa + ' · 逾期 ' + overdue,
        tone: health >= 85 ? 'cyan' : health >= 65 ? 'amber' : 'danger',
        size: 48,
      }));
    }
    if (!rings.length) return null;
    const row = element('section', undefined, 'boss-rings');
    row.setAttribute('aria-label', '核心健康度');
    row.append(...rings);
    return row;
  }

  function buildWecomMatrix() {
    if (!wecomAccounts.length) return null;
    const sec = element('section', undefined, 'boss-section');
    sec.append(element('h2', '企微工作号 · ' + wecomAccounts.length + ' 个（点穿透查实景）'));
    const grid = element('div', undefined, 'boss-accounts-grid');
    for (const acc of wecomAccounts) {
      const card = element('button', undefined, 'glass-card boss-account-card');
      card.type = 'button';
      const top = element('div', undefined, 'boss-acc-top');
      top.append(element('strong', acc.displayName || acc.name || acc.userId), iconSvg('arrowRight', 13));
      const metaParts = [];
      if (acc.ownerName) metaParts.push(acc.ownerName);
      if (Number.isFinite(acc.customerCount)) metaParts.push(acc.customerCount + ' 客');
      if (acc.deputy?.name) metaParts.push('代班 ' + acc.deputy.name);
      card.append(top, element('small', metaParts.join(' · ') || '待认领'));
      card.addEventListener('click', () => {
        const key = acc.corpId + ':' + acc.userId;
        navigate(homePath + '?from=boss&wecomAccount=' + encodeURIComponent(key));
      });
      grid.append(card);
    }
    sec.append(grid);
    return sec;
  }

  function draw(board) {
    latestBoard = board;
    const note = bossStatusNote(board);
    if (note?.tone === 'blocked') return blocked(note.title, note.text);
    const main = element('main', undefined, 'crm-page boss-page');
    const head = element('div', undefined, 'boss-head-row');
    const headCopy = element('div', undefined, 'boss-head');
    headCopy.append(element('h1', '销售汇总'));
    const stamp = bossWatermark(board.watermark);
    headCopy.append(element('small', ['你好，' + person.name, stamp].filter(Boolean).join(' · ')));
    head.append(headCopy);
    const openWorkbench = actionButton('', () => navigate(homePath + '?from=boss&view=workbench'));
    openWorkbench.classList.add('boss-drill-btn');
    openWorkbench.append(iconSvg('eye', 13), element('span', '查真实工作台'));
    head.append(openWorkbench);

    main.append(head, tabs());
    if (note) main.append(element('p', note.text, 'coverage warn'));

    const tiles = [...bossTiles(board)];
    const seenIds = new Set(tiles.map(tile => tile.id));
    const metricById = new Map((board.metrics || []).map(metric => [metric.metricId, metric]));
    for (const [id, fallbackLabel] of [['v2_upload_suggested', '建议上传截图'], ['v2_upload_week_done', '本周已上传']]) {
      if (seenIds.has(id) || !metricById.has(id)) continue;
      const metric = metricById.get(id);
      const val = formatBossValue(metric);
      const tone = id === 'v2_upload_suggested' && metric.value > 0
        ? 'warn'
        : metric.tone === 'danger' ? 'danger' : metric.tone === 'warning' ? 'warn' : 'neutral';
      tiles.push({
        id,
        label: metric.label || fallbackLabel,
        value: val,
        unit: metric.unit === '比例' ? '' : metric.unit || '',
        tone,
        note: metric.note || '',
      });
      seenIds.add(id);
    }

    const ringRow = buildRingRow(metricById);
    if (ringRow) main.append(ringRow);

    if (tiles.length) {
      const grid = element('section', undefined, 'boss-stats');
      grid.setAttribute('aria-label', '关键数字');
      for (const tile of tiles) {
        const card = element('div', undefined, 'boss-stat');
        card.dataset.tone = tile.tone;
        const value = element('strong', tile.value);
        if (tile.unit && tile.value !== '—') value.append(element('small', tile.unit));
        card.append(element('span', tile.label), value);
        if (tile.note) card.append(element('small', tile.note, 'boss-stat-note'));
        const drillTarget = bossTileDrillTargets[tile.id];
        if (drillTarget && typeof navigate === 'function') {
          card.setAttribute('role', 'button');
          card.setAttribute('tabindex', '0');
          card.addEventListener('click', () => navigate(drillTarget));
        }
        grid.append(card);
      }
      main.append(grid);
    }

    const stages = board.v2Funnel?.stages;
    if (Array.isArray(stages) && stages.some(s => (s.count || 0) > 0)) {
      const stageColors = { new: '#8b93a2', contacting: '#266df0', proposal: '#7c5cff', appointed: '#d97706', won: '#18a058' };
      const stageSec = element('section', undefined, 'detail-card boss-section');
      const totalInPool = stages.reduce((sum, s) => sum + (s.count || 0), 0);
      stageSec.append(element('h2', '当前在池阶段分布 · ' + totalInPool + ' 位'));
      const bar = element('div', undefined, 'boss-stage-bar');
      const legend = element('div', undefined, 'boss-stage-legend');
      for (const s of stages) {
        const c = stageColors[s.key] || '#266df0';
        if ((s.count || 0) > 0) {
          const seg = element('span', undefined, 'boss-stage-seg');
          if (seg.style) { seg.style.flex = String(s.count); seg.style.background = c; }
          bar.append(seg);
        }
        const item = element('span');
        const dot = element('i', undefined, 'status-dot');
        if (dot.style) dot.style.background = c;
        item.append(dot, document.createTextNode(s.label + ' ' + (s.count || 0)));
        legend.append(item);
      }
      stageSec.append(bar, legend);
      main.append(stageSec);
    }

    const wecomMatrix = buildWecomMatrix();
    if (wecomMatrix) main.append(wecomMatrix);

    const members = board.members || [];
    const names = new Map(members.map(member => [member.personId, member.name || member.personId]));
    const alerts = bossAlerts(board);
    const open = alerts.filter(alert => !alert.handled).length;
    const alertCard = element('section', undefined, 'boss-section detail-card');
    alertCard.append(element('h2', open ? '待关注 ' + open : '待关注'));
    if (alerts.length) {
      const list = element('ul', undefined, 'boss-alerts');
      list.append(...alerts.map(alert => bossAlertRow(alert, names)));
      alertCard.append(list);
    } else alertCard.append(element('p', '暂时没有需要关注的事项。', 'list-state'));
    main.append(alertCard);

    const team = element('section', undefined, 'boss-section detail-card');
    team.append(element('h2', '团队 ' + members.length + ' 人'));
    if (members.length) {
      const list = element('ul', undefined, 'boss-members');
      list.append(...members.map(member => bossMemberRow(member, navigate)));
      team.append(list);
    } else team.append(element('p', '还没有销售成员。', 'list-state'));
    main.append(team);
    main.append(element('p', '点击任意企微号或销售成员，可直接只读穿透查看真实销售工作台与一客一档。', 'boss-foot'));
    if (typeof main.classList?.add === 'function') {
      main.classList.add('has-boss-dock');
      main.append(bossBottomDock('boss', navigate));
    }
    show(main, workbenchLink, redlineLink, logout);
  }

  async function load() {
    show(loading('正在读取销售汇总…'), workbenchLink, redlineLink, logout);
    try {
      const board = await bossRequest('/departments/sales?' + new URLSearchParams({ range }), { signal });
      if (!signal.aborted) draw(board);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (error.status === 401) return;
      if (error.status === 403) return blocked('没有销售看板权限', error.details?.error || '请联系管理员开通老板看板的销售权限。');
      blocked('暂时读不到销售汇总', error.message);
    }
  }

  if (typeof request === 'function') {
    request('/wecom-accounts', { signal })
      .then(data => {
        if (signal.aborted || !Array.isArray(data?.accounts)) return;
        wecomAccounts = data.accounts;
        if (latestBoard) draw(latestBoard);
      })
      .catch(() => undefined);
  }

  load();
}
