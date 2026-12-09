import { bossAlerts, bossAttendanceLabels, bossAttendanceTone, bossRangeFrom, bossRanges, bossStatusNote, bossTiles, bossWatermark, formatBossValue } from '../boss-logic.js';
import { avatarInitial, avatarTone } from '../customer-presentation.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, element, emptyState, loading } from '../ui.js';

// 老板手机端汇总（F7）：时间范围 → 关键数字 → 待关注提醒 → 团队成员。只读，处理动作仍在电脑端老板看板。

function bossMemberRow(member) {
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

export function bossPage({ bossRequest, person, signal, show, navigate, logout }) {
  const range = bossRangeFrom(location.search);
  const redlineLink = actionLink('红线处置', homePath + 'redline');
  redlineLink.classList.add('nav-link');
  show(loading('正在读取销售汇总…'), redlineLink, logout);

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
    // 只是这个时间范围没数据时，仍可切到别的范围。
    state.querySelector('h1').after(tabs());
    state.append(actionButton('重试', load));
    show(state, redlineLink, logout);
  }

  function draw(board) {
    const note = bossStatusNote(board);
    if (note?.tone === 'blocked') return blocked(note.title, note.text);
    const main = element('main', undefined, 'crm-page boss-page');
    const head = element('div', undefined, 'boss-head');
    head.append(element('h1', '销售汇总'));
    // 只用数据水位：asOf 是请求时刻，拿它当「更新时间」会让延迟的数据看起来是最新的。
    const stamp = bossWatermark(board.watermark);
    head.append(element('small', ['你好，' + person.name, stamp].filter(Boolean).join(' · ')));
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
        grid.append(card);
      }
      main.append(grid);
    }

    const members = board.members || [];
    const names = new Map(members.map(member => [member.personId, member.name || member.personId]));
    const alerts = bossAlerts(board);
    const open = alerts.filter(alert => !alert.handled).length;
    const alertCard = element('section', undefined, 'boss-section');
    alertCard.append(element('h2', open ? '待关注 ' + open : '待关注'));
    if (alerts.length) {
      const list = element('ul', undefined, 'boss-alerts');
      list.append(...alerts.map(alert => bossAlertRow(alert, names)));
      alertCard.append(list);
    } else alertCard.append(element('p', '暂时没有需要关注的事项。', 'list-state'));
    main.append(alertCard);

    const team = element('section', undefined, 'boss-section');
    team.append(element('h2', '团队 ' + members.length + ' 人'));
    if (members.length) {
      const list = element('ul', undefined, 'boss-members');
      list.append(...members.map(bossMemberRow));
      team.append(list);
    } else team.append(element('p', '还没有销售成员。', 'list-state'));
    main.append(team);
    main.append(element('p', '红线告警可直接点击下方「红线处置」处理，其他明细请在电脑端老板看板查看。', 'boss-foot'));
    show(main, redlineLink, logout);
  }

  async function load() {
    show(loading('正在读取销售汇总…'), redlineLink, logout);
    try {
      const board = await bossRequest('/departments/sales?' + new URLSearchParams({ range }), { signal });
      if (!signal.aborted) draw(board);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (error.status === 401) return; // 登录失效已由请求层处理并跳转登录。
      if (error.status === 403) return blocked('没有销售看板权限', error.details?.error || '请联系管理员开通老板看板的销售权限。');
      blocked('暂时读不到销售汇总', error.message);
    }
  }

  load();
}
