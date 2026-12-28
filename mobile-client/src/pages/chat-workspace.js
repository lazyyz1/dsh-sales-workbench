import { actionButton, detailRow, element, iconSvg, themeToggleButton } from '../ui.js';
import { followupKinds } from '../followups.js';
import { businessTimestamp, shanghaiDay } from '../customer-logic.js';
import { followupQueue } from './followup-queue.js';

export function chatIcon(icon, label, click) {
  const button = actionButton('', click);
  button.className = 'chat-icon';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(iconSvg(icon, 16));
  return button;
}

export function chatHeader(back, profile, menu, refresh) {
  const header = element('header', undefined, 'chat-header');
  const theme = themeToggleButton();
  const brand = element('span', '销售工作台', 'brand');
  header.append(chatIcon('menu', '回客户列表', back), brand, chatIcon('info', '客户信息', profile),
    theme, chatIcon('refresh', '刷新记录与计划', refresh), chatIcon('more', '工作台菜单', menu));
  return header;
}

// 抽屉沿用浏览器焦点管理，切换客户或退出时与所属页面同时关闭。
export function chatSheet(title, signal, wide = false) {
  const dialog = element('dialog', undefined, wide ? 'chat-sheet chat-side' : 'chat-sheet');
  dialog.setAttribute('aria-label', title);
  const head = element('div', undefined, 'chat-sheet-top');
  const heading = element('h2', title);
  const body = element('div', undefined, 'chat-sheet-body');
  function close() { if (dialog.open) dialog.close(); }
  head.append(heading, chatIcon('x', '关闭' + title, close));
  dialog.append(head, body);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top) close();
    }
  });
  signal.addEventListener('abort', () => { close(); dialog.remove(); }, { once: true });
  dialog.addEventListener('close', () => { if (!dialog.open) dialog.remove(); });
  return { dialog, head, heading, body, close, open() {
    if (signal.aborted || dialog.open) return;
    document.body.append(dialog);
    dialog.showModal();
  } };
}

export function mobileAgenda(request, signal) {
  const strip = element('div', undefined, 'chat-agenda');
  strip.hidden = true;
  const sheet = chatSheet('我的日程', signal);
  const controls = { update,
    loading() {
      strip.hidden=false;
      strip.replaceChildren(element('i',undefined,'mobile-spinner'),element('small','正在读取日程…'));
    },
    failed(retry) {
      strip.hidden=false;
      strip.replaceChildren(element('small','日程未更新'),actionButton('重试',retry));
    },
  };
  const summary = element('div', undefined, 'chat-day');
  const queue = followupQueue({ request, signal, agenda: controls, pulseSlot: {} });
  sheet.body.append(summary, queue);
  function open(bucket) {
    sheet.open();
    controls.open(bucket);
  }
  function update(data) {
    strip.hidden = !data;
    if (!data) return;
    const { counts, today, due } = data;
    const day = today?.day || shanghaiDay(Date.parse(data.serverNow));
    sheet.heading.textContent = '我的日程 · ' + Number(day.slice(5, 7)) + ' 月 ' + Number(day.slice(8)) + ' 日';
    const people = Number.isFinite(today?.donePeople) && Number.isFinite(today.totalPeople);
    const done = actionButton('', () => open('done'));
    if (people) {
      const value = today.totalPeople ? Math.round(100 * today.donePeople / today.totalPeople) : 0;
      const dial = element('span', value + '%', 'chat-dial');
      dial.style.setProperty('--share', value + '%');
      done.append(dial, element('strong', today.donePeople + ' / ' + today.totalPeople + ' 人'));
      done.setAttribute('aria-label', '今日完成 ' + today.donePeople + ' 人，共 ' + today.totalPeople + ' 人');
    } else done.append(iconSvg('check', 14), element('strong', '已完成 ' + counts.done + ' 件'));
    const late = actionButton('', () => open('late'));
    late.append(iconSvg('clock', 14), element('span', '逾期 ' + counts.late));
    const todo = actionButton('', () => open('active'));
    todo.append(iconSvg('calendar', 15), element('span', '待办 ' + counts.active + ' 件'));
    strip.replaceChildren(done, late, todo);
    if (due?.count) {
      todo.classList.add('is-due');
      todo.title = '到点提醒 ' + due.count + ' 件';
    }
    const bar = element('div', undefined, 'chat-day-bar');
    const legend = element('div', undefined, 'chat-legend');
    for (const [bucket, label, count, tone] of [
      ['done', '已完成', counts.done, 'green'], ['late', '逾期', counts.late, 'red'],
      ['soon', '临近', counts.soon, 'blue'], ['later', '稍后', counts.later, 'purple'], ['free', '未定时', counts.free, 'muted'],
    ]) {
      if (count) {
        const part = element('span');
        part.style.flex = String(count);
        part.style.backgroundColor = 'var(--' + tone + ')';
        bar.append(part);
      }
      const item = actionButton(label + ' ' + count, () => controls.open(bucket));
      item.style.setProperty('--tone', 'var(--' + tone + ')');
      legend.append(item);
    }
    summary.replaceChildren(element('strong', '今日完成 ' + counts.done + ' 件 · 当前待办 ' + counts.active + ' 件'), bar, legend);
  }
  return { strip, refresh: () => controls.open('active'), open };
}

export function chatPlanOrder(items) {
  // 同一日资料未定时、回电有明确时刻时，先提示准备资料，回电提醒仍独立生效。
  const ordered = items.slice();
  const call = ordered.findIndex(item => item.kind === 'call' && item.state === 'open' && item.start && item.bucket !== 'late');
  const paper = ordered.findIndex(item => item.kind === 'paper' && item.state === 'open' && !item.start &&
    item.day && item.day === ordered[call]?.day);
  if (call >= 0 && paper > call) ordered.splice(call, 0, ...ordered.splice(paper, 1));
  return ordered;
}

export function chatPlanSummary(data) {
  const tasks = chatPlanOrder((data?.items || []).filter(task => ['open', 'review', 'retry'].includes(task.state)));
  if (!tasks.length) return data?.restriction ? '查看联系限制与计划' :
    data?.items?.some(item => item.state === 'hold') ? '查看已暂停的计划' : '查看或安排跟进计划';
  const today = shanghaiDay(Date.parse(data.serverNow));
  const short = tasks.slice(0, 2).map(task => {
    const date = task.day && task.day !== today ? task.day.slice(5).replace('-', '/') + ' ' : '';
    const time = task.start ? task.start + ' ' : '';
    return date + time + (task.state === 'retry' ? '待重排' : followupKinds[task.kind]);
  });
  const reviews = tasks.filter(task => task.state === 'review').length;
  return short.join(' → ') + (reviews ? ' · 待确认 ' + reviews : '') +
    (tasks.length > 2 && !reviews ? ' +' + (tasks.length - 2) : '');
}

export function manualCustomerOverview(customer) {
  if (customer.manualEntry !== true) return null;
  const fields = element('dl', undefined, 'chat-profile manual-overview');
  for (const [key, label] of [['organization', '机构名称'], ['contact', '联系方式'], ['sourceNote', '来源备注']]) {
    if (customer[key]) fields.append(detailRow(label, customer[key]));
  }
  return fields.childElementCount ? fields : null;
}

export function chatProfileCard(data, customer, inspect, onFact) {
  const fields = [['city', '所在城市'], ['org', '所属机构'], ['need', '主要需求'], ['worry', '当前顾虑'], ['buyer', '决策关系'], ['preference', '联系偏好']];
  const profile = data.profile || {};
  const card = element('section', undefined, 'chat-profile');
  const head = element('div', undefined, 'chat-block-title');
  const meter = element('span', undefined, 'chat-meter');
  const grid = element('div', undefined, 'chat-facts');
  let n = 0;
  for (const [key, label] of fields) {
    const value = profile[key] || (key === 'city' ? customer.city : '');
    if (value) n++;
    meter.append(element('i', undefined, value ? 'filled' : ''));
    const source = data.profileSources?.[key];
    const field = onFact ? actionButton('', () => onFact({ key, label, value, source, meta: data.profileEdit })) :
      source?.excerpt ? actionButton('', () => inspect(source, label)) : element('div');
    field.className = 'chat-fact';
    const keyLabel = element('small', label + (source?.excerpt || !value && onFact ? ' ›' : ''));
    keyLabel.prepend(iconSvg(({ city: 'location', org: 'office', need: 'paper', worry: 'alert', buyer: 'people', preference: 'message' })[key], 12));
    field.append(keyLabel, element('span', value || '待确认', value ? '' : 'unconfirmed'));
    grid.append(field);
  }
  head.append(element('strong', '客户画像'), meter, element('small', n + '/6'));
  card.append(head, grid);
  return card;
}

export function chatInteractionCard(days, inspect) {
  const card = element('section', undefined, 'chat-profile');
  card.append(element('strong', '近 7 天互动'));
  const matrix = element('div', undefined, 'chat-matrix');
  matrix.append(element('span'));
  for (const day of days) matrix.append(element('span', String(Number(day.day.slice(-2)))));
  for (const [key, title] of [['customer', '客户'], ['sales', '我方']]) {
    matrix.append(element('span', title));
    for (const day of days) {
      const entry = day[key];
      if (!entry) { matrix.append(element('span', '·', 'chat-no-record')); continue; }
      const name = title + ' · ' + businessTimestamp(entry.at) + ' · ' + ({ call: '通话', message: '文字', paper: '资料' })[entry.type] + ' ' + entry.count + ' 次';
      const tile = chatIcon(entry.type, name, () => inspect(entry, name));
      tile.dataset.side = key;
      matrix.append(tile);
    }
  }
  const legend = element('div', undefined, 'chat-matrix-key');
  for (const [key, text] of [['message', '文字'], ['call', '通话'], ['paper', '资料']]) legend.append(iconSvg(key, 13), element('span', text));
  card.append(matrix, legend);
  return card;
}
