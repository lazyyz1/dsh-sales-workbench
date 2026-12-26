// This entry is deliberately independent of the interactive plugin and its customer drawer.
(() => {
  const board = document.getElementById('board');
  const period = document.getElementById('period');
  const status = document.getElementById('status');
  const refresh = document.getElementById('refresh');
  const buttons = Array.from(document.querySelectorAll('[data-range]'));
  const requested = new URLSearchParams(location.search).get('range');
  let range = buttons.some(button => button.dataset.range === requested) ? requested : 'today';
  let active, timer;
  const counts = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const clock = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });

  // Titles, units, links and errors are local. Only these aggregate values may be displayed.
  const keyFigures = [
    ['v2_new_customers', '新增客户', '位'],
    ['sales.funnel.communicationConfirmed', '有效沟通', '项'],
    ['sales.funnel.sales', '成交', '项'],
    ['v2_sa_pipeline', '跟进中 S/A 客户', '位'],
  ];
  const activity = [
    ['sales.newLeads', '新增线索', '条'],
    ['sales.funnel.wechatAdded', '新加好友', '项'],
    ['ops.firstContacted', '本期已首联', '位'],
    ['sales.funnel.appointmentConfirmed', '预约', '项'],
    ['sales.funnel.diagnosisConfirmed', '完成诊断', '项'],
    ['sales.funnel.payments', '付款', '项'],
  ];
  const priorities = [
    ['v2_p0_urgent', '需要立即联系', '位'],
    ['v2_p1_overdue', '逾期跟进', '位'],
    ['ops.saOverdue', '其中 S/A 逾期', '位'],
    ['v2_redline_open', '待处置红线', '条'],
    ['v2_risky_accounts', '风险企微账号', '个'],
  ];
  const followUp = [
    ['sales.focus', 'S/A 重点客户', '位'],
    ['v2_upload_suggested', '建议上传截图', '位'],
    ['v2_upload_week_done', '本周已上传', '位'],
    ['v2_deleted_by_customer', '客户单删数', '位'],
    ['v2_single_delete_rate', '客户单删率', '%'],
  ];
  const hr = [
    ['hr.headcount', '在职人数', '人'],
    ['hr.day.attendance_rate', '今日出勤率', '%'],
    ['hr.range.attendance_rate', '期间出勤率', '%'],
    ['hr.tasks.open_due', '到期待办', '项'],
  ];
  const acquisition = [
    ['actual', '实际加微', '次'], ['daily', '日报新增', '位'], ['first', '首次新客', '位'], ['held', '当前持有', '位'],
  ];
  const pending = [
    ['unclaimed', '新增待分配'], ['unclaimedHeld', '存量待分配'], ['takeoverHeld', '原号待接管'], ['conflictHeld', '归属冲突'],
  ];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function message(title, copy, login = false) {
    const panel = el('section', 'message');
    panel.append(el('h2', '', title), el('p', '', copy));
    if (login) {
      const link = el('a', '', '使用飞书登录');
      link.href = '/office-login?next=%2Fboss-board';
      panel.append(link);
    }
    return panel;
  }

  function metrics(dept) {
    const values = new Map();
    if (dept?.status !== 'ok' || !Array.isArray(dept.metrics)) return values;
    for (const item of dept.metrics) {
      if (!item || values.has(item.metricId)) continue;
      const value = Number.isFinite(item.value) && item.value >= 0 ? item.value : null;
      values.set(item.metricId, { value, missing: item.missing === true });
    }
    return values;
  }

  function customerSummary(sales) {
    if (sales?.status !== 'ok' || !sales.acquisitions) return null;
    const totals = new Map();
    const notes = [];
    for (const [key, label, unit] of [...acquisition, ...pending]) {
      const value = sales.acquisitions[key];
      if (!Number.isSafeInteger(value) || value < 0) continue;
      if (unit) totals.set(key, { value });
      else notes.push(label + ' ' + counts.format(value) + ' 位');
    }
    const section = panel(totals, '获客与归属', acquisition, 'figures', '按加微记录与当前主责分别统计');
    if (section && notes.length) {
      const line = el('p', 'note pending');
      line.append(...notes.map(text => el('span', '', text)));
      section.append(line);
    }
    return section;
  }

  // Only the four evidence buckets partition this batch. The remaining
  // counts overlap, and neither today's totals nor the plan count is a base.
  function cohortSummary(sales) {
    const c = sales?.cohort;
    if (range !== 'today' || sales?.status !== 'ok' || !c) return null;
    const title = '上个业务日进线';
    const unavailable = () => el('p', 'panel cohort-unavailable', title + '跟踪暂不可用，请稍后刷新。');
    if (c.schemaVersion !== 1 || !['ok', 'partial'].includes(c.status)) return unavailable();
    const [start, end, asOf] = [c.window?.start, c.window?.end, c.asOf].map(value =>
      typeof value === 'string' ? Date.parse(value) : NaN);
    if (!(start < end && end <= asOf)) return unavailable();
    const groups = [
      ['followed', '有跟进依据', '位'], ['attemptOnly', '仅尝试联系', '位'],
      ['noEvidence', '暂无跟进依据', '位'], ['timePending', '时间待核', '位'],
    ];
    const details = [
      ['actionable', '可复核'], ['first', '首次新客'], ['unknownFirst', '首获待核'],
      ['transferred', '已转交'], ['restricted', '勿扰'], ['closed', '已结案'],
      ['outOfPool', '已移出跟进池'], ['unassigned', '待分配'],
    ];
    if (c.waived !== undefined) details.push(['waived', '本次无需上传']);
    if (!Number.isSafeInteger(c.total) || c.total < 0 ||
        [...groups, ...details].some(([key]) => !Number.isSafeInteger(c[key]) || c[key] < 0 || c[key] > c.total) ||
        groups.reduce((sum, [key]) => sum + c[key], 0) !== c.total) return unavailable();
    const values = new Map(groups.map(([key]) => [key, {value:c[key]}]));
    const caption = clock.format(start) + ' 至 ' + clock.format(end) + ' 进线，跟进截至 ' + clock.format(asOf) + '（北京）';
    const section = panel(values, title + ' · ' + counts.format(c.total) + ' 位', groups, 'figures', caption);
    section.className += ' cohort';
    if (c.total > 0) {
      const bar = el('div', 'cohort-bar');
      bar.setAttribute('aria-hidden', 'true');
      for (const [key] of groups) {
        if (!c[key]) continue;
        const seg = el('i');
        seg.dataset.bucket = key;
        if (seg.style) seg.style.flex = String(c[key]);
        bar.append(seg);
      }
      if (typeof section.insertBefore === 'function' && section.children.length > 1) section.insertBefore(bar, section.children[1]);
      else section.append(bar);
    }
    const notes = el('p', 'note pending');
    if (c.status === 'partial') notes.append(el('strong', '', '数据不全，仅供参考'));
    for (const [key, label] of details) {
      if (c[key] || key === 'actionable') notes.append(el('span', '', label + ' ' + counts.format(c[key]) + ' 位'));
    }
    section.append(notes, el('p', 'note', '以上补充状态可重叠。暂无跟进依据不代表销售未联系。'));
    return section;
  }

  function panel(values, title, items, style, caption = '') {
    const rows = items.filter(([id]) => values.has(id));
    if (!rows.length) return null;
    const section = el('section', 'panel' + (style === 'kpi' ? ' kpi' : ''));
    const head = el('div', 'panel-title');
    head.append(el('h2', '', title));
    if (caption) head.append(el('span', 'sub', caption));
    const chart = style === 'chart';
    const max = chart ? Math.max(1, ...rows.map(([id]) => values.get(id).value ?? 0)) : 1;
    const list = el('dl', chart ? 'lines chart' : style === 'list' ? 'lines' : 'figures');
    for (const [id, label, unit] of rows) {
      const { value, missing } = values.get(id);
      const row = el('div');
      row.append(el('dt', '', label));
      const data = el('dd');
      if (chart) {
        // Keep the meter within the definition, never between a dt/dd pair.
        const meter = el('meter');
        meter.max = max;
        meter.value = value ?? 0;
        meter.setAttribute('aria-hidden', 'true');
        if (value === null) meter.hidden = true;
        data.append(meter);
      }
      const result = el('span', 'value');
      if (value === null) result.textContent = '—';
      else {
        const amount = id === 'v2_single_delete_rate' ? value * 100 : value;
        result.textContent = counts.format(amount);
        result.append(el('span', 'unit', unit));
        if (missing) result.append(el('span', 'partial', '数据不全'));
      }
      data.append(result);
      row.append(data);
      list.append(row);
    }
    section.append(head, list);
    if (chart) section.append(el('p', 'note', '各项按实际发生量统计，条形长度表示相对数量。'));
    return section;
  }

  function render(data) {
    const date = day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
    const { from, to } = data?.period ?? {};
    if (data?.boardSummaryOnly !== true || data.range !== range || !date(from) || !date(to) || from > to ||
        !Array.isArray(data.departments) || !Number.isFinite(Date.parse(data.asOf))) throw new Error();
    const dept = id => data.departments.find(item => item?.department === id && item.status !== 'forbidden');
    const sales = dept('sales'), people = dept('hr');
    const values = metrics(sales);
    if (range === 'today' && sales?.status === 'ok' && sales.operations) {
      for (const name of ['firstContacted','saOverdue']) {
        const value = sales.operations[name];
        values.set('ops.' + name, { value:Number.isSafeInteger(value) && value >= 0 ? value : null });
      }
    }
    const sections = [];
    const first = panel(values, '销售概览', keyFigures, 'kpi', '业务日按北京时间 22 点切换');
    if (first) sections.push(first);
    const cohort = cohortSummary(sales);
    if (cohort) sections.push(cohort);
    const pair = el('div', 'pair');
    const chart = panel(values, '本期销售活动', activity, 'chart');
    const list = panel(values, '跟进与风险', priorities, 'list', '当前待处理');
    if (chart) pair.append(chart);
    if (list) pair.append(list);
    if (chart || list) sections.push(pair);
    const customers = customerSummary(sales);
    if (customers) sections.push(customers);
    const follow = panel(values, '客户跟进', followUp, 'figures');
    if (follow) sections.push(follow);
    if (sales && !sections.length) sections.push(sales.status === 'delayed'
      ? message('销售汇总暂不可用', '数据尚未更新，请稍后刷新。')
      : message('暂无销售汇总', '当前周期没有可展示的销售指标。'));
    const team = panel(metrics(people), '人事概览', hr, 'figures');
    if (team) sections.push(team);
    if (!sections.length) sections.push(message('暂无可用汇总', '请稍后刷新，或联系管理员核对看板权限。'));
    period.textContent = from === to ? from : from + ' 至 ' + to;
    board.replaceChildren(...sections);
    status.textContent = '汇总时间 ' + clock.format(new Date(data.asOf)) + '（北京）　— 表示暂无数据';
  }

  function clear() {
    clearTimeout(timer);
    active?.abort();
    active = null;
    board.replaceChildren();
    period.textContent = '';
    status.textContent = '';
    board.setAttribute('aria-busy', 'false');
  }

  async function load(background = false) {
    if (document.hidden) return;
    if (!background) {
      clear();
      board.append(el('p', 'message', '正在读取汇总…'));
      board.setAttribute('aria-busy', 'true');
    }
    buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.range === range)));
    const controller = active = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/boss-board/v1/summary?range=' + range, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { accept: 'application/json' }, signal: controller.signal,
      });
      if (active !== controller) return;
      if (!response.ok) {
        if (response.status === 404) {
          clear();
          const panel = message('看板入口已更新', '请重新打开看板，核对当前可用的内容。');
          const link = el('a', '', '重新打开看板');
          link.href = '/boss-board?range=' + range;
          panel.append(link);
          board.append(panel);
          return;
        }
        if (response.status !== 401 && response.status !== 403) throw new Error();
        clear();
        board.append(response.status === 401
          ? message('请重新登录', '登录已失效，请使用公司飞书账号重新登录。', true)
          : message('没有看板权限', '当前身份未获授权，请联系管理员核对。'));
        return;
      }
      const data = await response.json();
      if (active !== controller || document.hidden) return;
      render(data);
      timer = setTimeout(() => load(true), 30000);
    } catch {
      if (active !== controller) return;
      clear();
      board.append(message('看板暂时无法读取', '请检查网络或稍后刷新。'));
    } finally {
      clearTimeout(timeout);
      if (active === controller) {
        board.setAttribute('aria-busy', 'false');
        active = null;
      }
    }
  }

  for (const button of buttons) button.addEventListener('click', () => {
    if (range === button.dataset.range) return;
    range = button.dataset.range;
    history.replaceState(null, '', '/boss-board?range=' + range);
    load();
  });
  refresh.addEventListener('click', () => load());
  document.getElementById('logout').addEventListener('click', clear);
  // A notification only hides the numbers and triggers a fresh server check.
  let channel;
  function watchSession() {
    if (channel || typeof BroadcastChannel !== 'function') return;
    try {
      channel = new BroadcastChannel('dsh-office-session-v1');
      channel.onmessage = ({ data }) => {
        if (data?.type !== 'OFFICE_LOGOUT') return;
        clear();
        if (!document.hidden) load();
      };
    } catch { /* Keep the periodic and visibility checks. */ }
  }
  window.addEventListener('pagehide', () => {
    channel?.close();
    channel = null;
    clear();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) { watchSession(); load(); }
  });
  document.addEventListener('visibilitychange', () => document.hidden ? clear() : load());
  watchSession();
  load();
})();
