import { bossAlerts, bossAttendanceLabels, bossAttendanceTone, bossMarkAlert, bossRadarConfirmed, bossRangeFrom, bossRanges, bossStatusNote, bossTeam, bossTiles, bossWatermark, formatBossValue } from '../boss-logic.js';
import { avatarInitial, avatarTone } from '../customer-presentation.js';
import { ringGauge } from '../components.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, bossBottomDock, element, emptyState, iconSvg, loading } from '../ui.js';
import { bossOwnerHref, openBossCustomer, openBossMember } from './boss-drawer.js';

// 老板手机端驾驶舱（F7 + Phase 2 穿透）：时间范围 → 环形健康度 → 关键数字（可下钻）→ 动态企微号矩阵 → 待关注提醒 → 团队穿透。

const bossTileDrillTargets = Object.freeze({
  v2_p0_urgent: homePath + '?from=boss&scope=all&bucket=P0_URGENT',
  v2_p1_overdue: homePath + '?from=boss&scope=all&bucket=P1_OVERDUE',
  v2_sa_pipeline: homePath + '?from=boss&focus=saPipeline',
  v2_redline_open: homePath + 'redline',
});

function bossMemberRow(member, navigate, onOpen) {
  const row = element('li', undefined, 'boss-member');
  const summary = element('button', undefined, 'boss-member-open');
  summary.type = 'button';
  summary.addEventListener('click', () => onOpen(member));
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
  if (Number.isFinite(member.totalCustomers) && Number.isFinite(member.uploadedCustomers)) {
    parts.push('总客资 ' + member.totalCustomers + ' · 已传 ' + member.uploadedCustomers);
  } else if (member.screenshotUpload && typeof member.screenshotUpload === 'object') {
    parts.push('建议上传 ' + (member.screenshotUpload.suggested ?? 0) + ' · 本周已传 ' + (member.screenshotUpload.weekDone ?? 0));
  }
  if (typeof member.daily === 'string' && member.daily) parts.push('日报 ' + member.daily);
  body.append(element('p', parts.join(' · ') || '暂无业务动作', 'row-description'));
  summary.append(avatar, body);
  row.append(summary);
  if (member.personId && typeof navigate === 'function') {
    const drill = actionButton('', () => navigate(bossOwnerHref(member.personId)));
    drill.classList.add('boss-member-drill');
    drill.setAttribute('aria-label', '前往' + name + '的客户列表');
    drill.append(element('span', '客户'), iconSvg('arrowRight', 12));
    row.append(drill);
  }
  return row;
}

function bossAlertRow(alert, names, { mark, problem, openCustomer }) {
  const row = element('li', undefined, 'boss-alert' + (alert.handled ? ' handled' : ''));
  const tone = alert.handled ? 'neutral' : alert.severity === 'danger' ? 'danger' : alert.severity === 'warning' ? 'warn' : 'neutral';
  const badge = element('span', alert.handled ? '已处理' : alert.severity === 'danger' ? '紧急' : alert.severity === 'warning' ? '关注' : '提示',
    'status-badge ' + tone);
  const body = element('div', undefined, 'boss-alert-body');
  const customerId = alert.drilldown?.target === 'sales.customer' ? alert.drilldown.ref : '';
  if (customerId && openCustomer) {
    const open = element('button', alert.label, 'boss-alert-open');
    open.type = 'button';
    open.addEventListener('click', () => openCustomer(customerId, alert.customerName));
    body.append(open);
  } else body.append(element('p', alert.label));
  const meta = [];
  if (alert.personId && names.has(alert.personId)) meta.push(names.get(alert.personId));
  if (Number.isInteger(alert.count) && alert.count > 1) meta.push(alert.count + ' 项');
  if (meta.length) body.append(element('small', meta.join(' · ')));
  if (problem) {
    const line = element('p', problem, 'form-error');
    line.setAttribute('role', 'alert');
    body.append(line);
  }
  row.append(badge, body);
  if (mark) row.append(mark);
  return row;
}

export function bossPage({ bossRequest, request, person, signal, show, navigate, logout, canMarkRadar = false, summaryOnly = false }) {
  const range = bossRangeFrom(location.search);
  const redlineLink = actionLink('红线处置', homePath + 'redline');
  redlineLink.classList.add('nav-link');
  const workbenchLink = actionLink('真实工作台', homePath + '?from=boss&view=workbench');
  workbenchLink.classList.add('nav-link');
  const display = state => summaryOnly ? show(state, logout) : show(state, workbenchLink, redlineLink, logout);

  let latestBoard = null;
  let accountsFailed=false, received='';
  let wecomAccounts = [];
  let matrixMode = 'accounts';
  let alertCard = null;
  const marking = new Set();
  const markProblems = new Map();
  const canRead = typeof request === 'function';
  const openCustomer = canRead ? (id, name) => void openBossCustomer({ id, name, request, signal }) : null;

  // 只重画提醒卡，标记后不丢滚动位置和展开状态。
  function drawAlerts() {
    if (!latestBoard || !alertCard) return;
    const names = new Map(bossTeam(latestBoard.members).map(member => [member.personId, member.name || member.personId]));
    const alerts = bossAlerts(latestBoard);
    const open = alerts.filter(alert => !alert.handled).length;
    const heading = element('h2', open ? '待关注 ' + open : '待关注');
    if (!alerts.length) return alertCard.replaceChildren(heading, element('p', '暂时没有需要关注的事项。', 'list-state'));
    const list = element('ul', undefined, 'boss-alerts');
    list.append(...alerts.map(alert => {
      let mark = null;
      if (alert.id && canMarkRadar && canRead) {
        const busy = marking.has(alert.id);
        mark = actionButton(busy ? '提交中…' : alert.handled ? '取消标记' : '标已处理', () => markAlert(alert));
        mark.classList.add('boss-alert-mark');
        mark.disabled = busy;
      }
      return bossAlertRow(alert, names, { mark, problem: markProblems.get(alert.id), openCustomer });
    }));
    alertCard.replaceChildren(heading, list);
  }

  async function markAlert({ id, handled }) {
    if (marking.has(id)) return;
    const next = !handled;
    marking.add(id);
    markProblems.delete(id);
    drawAlerts();
    try {
      // 契约路径是 /sales/m-api/boss/radar，用手机接口的请求器；bossRequest 指向看板接口，那边没有这个地址。
      // 切换到本周/本月时带上 range，避免只出现在周期视角里的提醒在服务端可见校验中被拒。
      const radarPath = range === 'today' ? '/boss/radar' : '/boss/radar?' + new URLSearchParams({ range });
      const data = await request(radarPath, { method: 'POST', json: { action: next ? 'mark' : 'unmark', id }, signal });
      if (signal.aborted) return;
      if (!bossRadarConfirmed(data, id, next)) markProblems.set(id, '没有取得处理回执，请刷新核对。');
      else if (latestBoard) latestBoard = bossMarkAlert(latestBoard, id, next);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      markProblems.set(id, ['REQUEST_TIMEOUT', 'NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code)
        ? '处理结果未确认，请刷新核对。' : error.message);
    } finally {
      marking.delete(id);
      if (!signal.aborted) drawAlerts();
    }
  }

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
    display(state);
  }

  function buildRingRow(metricById) {
    const sa = metricById.get('v2_sa_pipeline')?.value;
    const overdue = latestBoard?.v2Summary?.saOverdue;
    const rings = [];
    if (Number.isSafeInteger(sa) && Number.isSafeInteger(overdue) && sa > 0 && overdue >= 0 && overdue <= sa) {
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

  function buildCustomerPoolCard(board) {
    const pool = board?.customerPool;
    if (!pool || !Number.isFinite(pool.total)) return null;
    const total = Math.max(0, Number(pool.total) || 0);
    const active = Math.max(0, Number(pool.activePool) || 0);
    const historical = Math.max(0, Number(pool.historicalHold) || 0);
    const unclaimed = Math.max(0, Number(pool.unclaimedOrFormer) || 0);
    const uploaded = Math.max(0, Number(pool.uploadedTotal) || 0);
    const rate = Number.isFinite(pool.uploadRate) ? Math.round(pool.uploadRate * 100) : (total > 0 ? Math.round((uploaded / total) * 100) : 0);

    const sec = element('section', undefined, 'detail-card boss-section mc-pool-card');
    sec.setAttribute('aria-label', '全公司累计总客资盘子');
    const head = element('div', undefined, 'card-heading');
    head.append(
      element('h2', '全公司累计总客资 · ' + total + ' 位'),
      element('span', '已上传 ' + uploaded + ' (' + rate + '%)', 'status-badge ok')
    );
    sec.append(head);

    if (total > 0) {
      const bar = element('div', undefined, 'boss-stage-bar');
      for (const [count, color] of [[active, '#266df0'], [historical, '#94a3b8'], [unclaimed, '#d97706']]) {
        if (count <= 0) continue;
        const seg = element('span', undefined, 'boss-stage-seg');
        if (seg.style) { seg.style.flex = String(count); seg.style.background = color; }
        bar.append(seg);
      }
      sec.append(bar);
    }

    const meta = element('div', undefined, 'mc-pool-meta');
    for (const [label, val] of [['日常跟进池', active + ' 位'], ['历史未激活', historical + ' 位'], ['待认领/原销售', unclaimed + ' 位']]) {
      const box = element('div', undefined, 'mc-pool-chip');
      box.append(element('small', label), element('strong', val));
      meta.append(box);
    }
    sec.append(meta);
    return sec;
  }

  function buildPeriodFunnel(board) {
    const flow = board.v2Funnel?.flow;
    if (!Array.isArray(flow) || !flow.length) return null;
    const maxVal = Math.max(1, ...flow.map(step => Number(step.count) || 0));
    const sec = element('section', undefined, 'detail-card boss-section');
    const head = element('div', undefined, 'card-heading');
    head.append(element('h2', '本期业务量'));
    sec.append(head);
    const list = element('div', undefined, 'boss-funnel-flow');
    const colors = ['#266df0', '#4f46e5', '#7c5cff', '#18a058'];
    flow.forEach((step, idx) => {
      const val = Number(step.count) || 0;
      const row = element('div', undefined, 'boss-flow-row');
      const rHead = element('div', undefined, 'boss-flow-head');
      rHead.append(element('span', step.label), element('strong', String(val)));
      const track = element('div', undefined, 'boss-flow-track');
      const fill = element('div', undefined, 'boss-flow-fill');
      const w = val > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 0;
      if (fill.style) { fill.style.width = w + '%'; fill.style.background = colors[idx % colors.length]; }
      track.append(fill);
      row.append(rHead, track);
      list.append(row);
    });
    sec.append(list);
    return sec;
  }

  function buildWecomMatrix(board) {
    const accRows = Array.isArray(board?.byWecomAccount) && board.byWecomAccount.length
      ? board.byWecomAccount
      : wecomAccounts.map(acc => ({
        corpId: acc.corpId, userId: acc.userId, displayName: acc.displayName || acc.name || acc.userId,
        personName: acc.ownerName, customers: acc.customerCount,
        newCustomers: null, effectiveComm: null, p0Urgent: 0, p1Overdue: 0, health: acc.healthStatus,
      }));
    const salesRows = Array.isArray(board?.bySales) ? board.bySales : [];
    if (!accRows.length && !salesRows.length) return null;
    if (matrixMode === 'accounts' && !accRows.length) matrixMode = 'sales';
    if (matrixMode === 'sales' && !salesRows.length) matrixMode = 'accounts';

    const sec = element('section', undefined, 'detail-card boss-section');
    const topBar = element('div', undefined, 'card-heading');
    topBar.append(element('h2', matrixMode === 'accounts' ? '企微号战报 · ' + accRows.length + ' 个' : '销售战报 · ' + salesRows.length + ' 人'));
    if (accRows.length && salesRows.length) {
      const sw = element('div', undefined, 'boss-matrix-switch');
      for (const [key, label] of [['accounts', '按企微号'], ['sales', '按销售']]) {
        const b = actionButton(label, () => { matrixMode = key; if (latestBoard) draw(latestBoard); });
        b.className = 'boss-matrix-tab';
        b.setAttribute('aria-pressed', String(matrixMode === key));
        sw.append(b);
      }
      topBar.append(sw);
    }
    sec.append(topBar);

    const rows = matrixMode === 'accounts' ? accRows : salesRows;
    const maxNew = Math.max(1, ...rows.map(r => Number(r.newCustomers) || 0));
    const maxComm = Math.max(1, ...rows.map(r => Number(r.effectiveComm) || 0));
    const list = element('div', undefined, 'boss-matrix-list');

    for (const row of rows) {
      const card = element('button', undefined, 'boss-matrix-card');
      card.type = 'button';
      const top = element('div', undefined, 'boss-acc-top');
      const titleWrap = element('div', undefined, 'card-heading');
      const hDot = element('i', undefined, 'status-dot');
      if (row.health === 'healthy') hDot.dataset.tone = 'green';
      else if (row.health === 'warning') hDot.dataset.tone = 'amber';
      else if (row.health === 'danger') hDot.dataset.tone = 'danger';
      titleWrap.append(hDot, element('strong', matrixMode === 'accounts' ? (row.displayName || row.userId || '未关联企微号') : (row.personName || row.personId)));
      if (Number.isFinite(row.uploadedCustomers) && Number.isFinite(row.totalCustomers)) {
        titleWrap.append(element('span', row.uploadedCustomers > 0 ? '已传 ' + row.uploadedCustomers : '待上传',
          'status-badge ' + (row.uploadedCustomers > 0 ? 'ok' : 'neutral')));
      }
      top.append(titleWrap, iconSvg('arrowRight', 13));

      const subParts = [];
      if (matrixMode === 'accounts' && row.personName) subParts.push(row.personName);
      if (matrixMode === 'sales' && Array.isArray(row.accounts) && row.accounts.length) subParts.push(row.accounts.length + ' 个企微号');
      if (Number.isFinite(row.totalCustomers)) {
        subParts.push('总客资 ' + row.totalCustomers + (Number.isFinite(row.customers) ? ' (日常 ' + row.customers + ')' : ''));
      } else if (Number.isFinite(row.customers)) {
        subParts.push('池内 ' + row.customers + ' 户');
      }
      if (Number.isFinite(row.saPipeline) && row.saPipeline > 0) subParts.push('S/A ' + row.saPipeline);
      card.append(top);
      if (subParts.length) card.append(element('small', subParts.join(' · '), 'detail-meta'));

      if (Number.isFinite(row.newCustomers) || Number.isFinite(row.effectiveComm)) {
        const bars = element('div', undefined, 'boss-matrix-bars');
        for (const [label, val, max, cls] of [
          ['新加好友', Number(row.newCustomers) || 0, maxNew, ''],
          ['有效沟通', Number(row.effectiveComm) || 0, maxComm, 'comm'],
        ]) {
          const box = element('div', undefined, 'boss-mini-metric');
          const mh = element('div', undefined, 'boss-mini-metric-head');
          mh.append(element('span', label), element('b', String(val)));
          const tr = element('div', undefined, 'boss-mini-track');
          const fl = element('div', undefined, 'boss-mini-fill' + (cls ? ' ' + cls : ''));
          if (fl.style) fl.style.width = (val > 0 ? Math.max(8, Math.round((val / max) * 100)) : 0) + '%';
          tr.append(fl);
          box.append(mh, tr);
          bars.append(box);
        }
        card.append(bars);
      }

      card.addEventListener('click', () => {
        if (matrixMode === 'accounts' && row.corpId && row.userId) {
          navigate(homePath + '?from=boss&scope=all&wecomAccount=' + encodeURIComponent(row.corpId + ':' + row.userId));
        } else if (matrixMode === 'sales' && row.personId) {
          navigate(homePath + '?from=boss&scope=all&ownerId=' + encodeURIComponent(row.personId));
        }
      });
      list.append(card);
    }
    sec.append(list);
    return sec;
  }

  function draw(board) {
    if (board.boardSummaryOnly === true) summaryOnly = true;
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
    if (!summaryOnly) head.append(openWorkbench);

    main.append(head,tabs());
    if (summaryOnly) main.append(element('p', '当前仅可查看经营汇总，不能打开客户明细或处理提醒。', 'boss-foot'));
    const syncLine=element('div',undefined,'mc-line');
    syncLine.append(element('small','读取于 '+received,'detail-meta'),actionButton('刷新',load));
    main.append(syncLine);
    if (board.acquisitions) {
      const a = board.acquisitions;
      const summary = element('section',undefined,'mc-acq');
      for (const [name,key,unit] of [['实际加微','actual','次'],['日报新增','daily','位'],['首次新客','first','位'],['当前持有','held','位']]) {
        const cell = element('div');
        cell.append(element('small',name),element('strong',Number.isFinite(a[key]) ? String(a[key]) : '—'),element('small',unit));
        summary.append(cell);
      }
      if (!summaryOnly) summary.append(element('p','新增待认领 '+a.unclaimed+' 位 · 存量待认领 '+a.unclaimedHeld+' 位 · 归属冲突 '+(a.conflictHeld || 0)+' 位 · 原号待接管 '+(a.takeoverHeld || 0)+' 位 · 原销售新增 '+(a.former || 0)+' 位 · 归属待核 '+a.pending+' 条 · 首获历史待核 '+a.unknownFirst+' 位'));
      main.append(summary);
    }
    const poolCard = buildCustomerPoolCard(board);
    if (poolCard) main.append(poolCard);
    if (accountsFailed) main.append(element('p','企微工作号信息未更新，请刷新核对。','coverage warn'));
    if (note) main.append(element('p', note.text, 'coverage warn'));

    let tiles = [...bossTiles(board)];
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
    if (board.customerPool) {
      const uploadOrder = ['v2_sa_pipeline', 'v2_upload_week_done', 'v2_redline_open', 'v2_new_customers',
        'v2_risky_accounts', 'v2_deleted_by_customer', 'v2_single_delete_rate', 'v2_upload_suggested'];
      tiles = tiles
        .filter(t => t.id !== 'v2_p0_urgent' && t.id !== 'v2_p1_overdue')
        .sort((a, b) => {
          const ia = uploadOrder.indexOf(a.id);
          const ib = uploadOrder.indexOf(b.id);
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });
    }

    const ringRow = buildRingRow(metricById);
    if (ringRow) {
      main.append(ringRow);
      if (!summaryOnly && (!board.customerPool || (board.v2Summary?.saOverdue || 0) > 0)) {
        main.append(actionLink('查看 S/A 逾期名单', homePath + '?from=boss&focus=saPipeline&bucket=P1_OVERDUE'));
      }
    }

    if (tiles.length) {
      const makeTile = tile => {
        const card = element('div', undefined, 'boss-stat');
        card.dataset.tone = tile.tone;
        const value = element('strong', tile.value);
        if (tile.unit && tile.value !== '—') value.append(element('small', tile.unit));
        card.append(element('span', tile.label), value);
        if (tile.note) card.append(element('small', tile.note, 'boss-stat-note'));
        const drillTarget = tile.id === 'v2_sa_pipeline' && !Number.isSafeInteger(board.v2Summary?.saOverdue)
          ? null : bossTileDrillTargets[tile.id];
        if (!summaryOnly && drillTarget && typeof navigate === 'function') {
          card.setAttribute('role', 'button');
          card.setAttribute('tabindex', '0');
          card.addEventListener('click', () => navigate(drillTarget));
          card.addEventListener('keydown', e => { if (['Enter',' '].includes(e.key)) { e.preventDefault(); navigate(drillTarget); } });
        }
        return card;
      };
      const heroGrid = element('section', undefined, 'boss-stats');
      heroGrid.setAttribute('aria-label', '核心关键数字');
      for (const tile of tiles.slice(0, 4)) heroGrid.append(makeTile(tile));
      main.append(heroGrid);
      if (tiles.length > 4) {
        const more = element('details', undefined, 'boss-stats-more');
        more.append(element('summary', '展开更多运行指标（' + (tiles.length - 4) + ' 项）'));
        const extraGrid = element('section', undefined, 'boss-stats');
        extraGrid.setAttribute('aria-label', '其余关键数字');
        for (const tile of tiles.slice(4)) extraGrid.append(makeTile(tile));
        more.append(extraGrid);
        main.append(more);
      }
    }

    const periodFunnel = buildPeriodFunnel(board);
    if (periodFunnel) main.append(periodFunnel);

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
        item.append(dot, element('span', s.label + ' ' + (s.count || 0)));
        legend.append(item);
      }
      stageSec.append(bar, legend);
      main.append(stageSec);
    }

    if (summaryOnly) return display(main);
    const wecomMatrix = buildWecomMatrix(board);
    if (wecomMatrix) main.append(wecomMatrix);

    const members = bossTeam(board.members);
    alertCard = element('section', undefined, 'boss-section detail-card');
    drawAlerts();
    main.append(alertCard);

    const team = element('section', undefined, 'boss-section detail-card');
    team.append(element('h2', '团队 ' + members.length + ' 人'));
    if (members.length) {
      const list = element('ul', undefined, 'boss-members');
      const openMember = member => openBossMember({ member, board, signal, openCustomer });
      list.append(...members.map(member => bossMemberRow(member, navigate, openMember)));
      team.append(list);
    } else team.append(element('p', '还没有销售成员。', 'list-state'));
    main.append(team);
    main.append(element('p', '点击团队成员看只读摘要，点击企微号或「客户」进入只读客户列表。', 'boss-foot'));
    if (typeof main.classList?.add === 'function') {
      main.classList.add('has-boss-dock');
      main.append(bossBottomDock('boss', navigate));
    }
    display(main);
  }

  async function load() {
    latestBoard=null;
    markProblems.clear();
    if (!summaryOnly) readAccounts();
    display(loading('正在读取销售汇总…'));
    try {
      const board = await bossRequest('/departments/sales?' + new URLSearchParams({ range }), { signal });
      if (signal.aborted) return;
      received=new Date().toLocaleTimeString('zh-CN',{hour12:false});
      draw(board);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (error.status === 401) return;
      if (error.status === 403) return blocked('没有销售看板权限', error.details?.error || '请联系管理员开通老板看板的销售权限。');
      blocked('暂时读不到销售汇总', error.message);
    }
  }

  function readAccounts() {
    if (typeof request !== 'function') return;
    request('/wecom-accounts', { signal })
      .then(data => {
        if (signal.aborted) return;
        if (!Array.isArray(data?.accounts)) throw new Error();
        accountsFailed=false;
        wecomAccounts=data.accounts;
        if (latestBoard) draw(latestBoard);
      })
      .catch(() => {if (!signal.aborted) {accountsFailed=true;wecomAccounts=[];if (latestBoard) draw(latestBoard);}});
  }

  load();
}
