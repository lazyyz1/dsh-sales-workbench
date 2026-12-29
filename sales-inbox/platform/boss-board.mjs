import { createHash } from 'node:crypto';
import { assertActorCurrent, can, canAccessOwner } from './authorization.mjs';
import { dateInTimezone, shiftBusinessDate } from '../business-clock.mjs';
import { reply } from '../core/http.mjs';
import { qualityCategories } from '../business-profile.mjs';
import { attendanceStates } from './department-http-provider.mjs';
import { summaryBoard, summaryDepartment, bossBoardPath, bossSalesPath } from './board-summary.mjs';

export { bossBoardPath, bossSalesPath };
const departments = { sales: '销售', hr: '人事', am: '客户经理', production: '拍剪' };
const statuses = ['ok', 'delayed', 'unconfigured', 'forbidden'];
const scalar = value => typeof value === 'string' ? value.slice(0, 120) : '';
const iso = value => value != null && Number.isFinite(+new Date(value)) ? new Date(value).toISOString() : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

export function boardWindow(at, range, timezone) {
  const to = dateInTimezone(at, timezone);
  const weekday = new Date(to + 'T00:00:00Z').getUTCDay();
  const from = range === 'month' ? to.slice(0, 8) + '01' : range === 'week' ? shiftBusinessDate(to, -(weekday + 6) % 7) : to;
  const dates = [];
  for (let date = from; date <= to; date = shiftBusinessDate(date, 1)) dates.push(date);
  return { from, to, dates };
}

export function createBossBoard({ registry, profile, now, people }) {
  const base = (id, query, status) => ({ schemaVersion: 1, department: id, label: departments[id] || id,
    ...query, status, watermark: null, coverage: {}, metrics: [], alerts: [], members: [] });
  function externalBoard(id, query, result, roster) {
    const status = statuses.includes(result?.status) ? result.status : 'delayed';
    const board = base(id, query, status);
    if (status !== 'ok' && status !== 'delayed') return board;
    const byId = new Map(roster.map(person => [person.personId, person]));
    const seen = new Set();
    let unmapped = 0;
    board.members = (Array.isArray(result?.members) ? result.members : []).flatMap(item => {
      const person = byId.get(item?.personId);
      if (!person || seen.has(person.personId)) { unmapped++; return []; }
      seen.add(person.personId);
      return [{ personId: person.personId, name: person.name, department: person.department,
        attendance: attendanceStates.includes(item.attendance) ? item.attendance : 'unknown',
        deviceOnline: null, lastSyncAt: null, businessActivity: null }];
    });
    board.watermark = iso(result.watermark);
    board.coverage = { mappedPeople: board.members.length, unmappedPeople: unmapped,
      ...(Number.isFinite(result.coverage?.sampleSize) && { sampleSize: count(result.coverage.sampleSize) }) };
    const metricIds = new Set();
    board.metrics = (Array.isArray(result?.metrics) ? result.metrics : []).slice(0, 100).flatMap(item => {
      if (!item || !/^[a-z][a-z0-9_.-]{0,59}$/.test(item.metricId || '') || metricIds.has(item.metricId) ||
          item.value !== null && !Number.isFinite(item.value)) return [];
      metricIds.add(item.metricId);
      return [{ metricId: item.metricId, value: item.value, unit: scalar(item.unit), sampleSize: count(item.sampleSize),
        definition: scalar(item.definition), label: scalar(item.label), note: scalar(item.note),
        tone: ['neutral', 'good', 'warning', 'danger'].includes(item.tone) ? item.tone : 'neutral' }];
    });
    return board;
  }

  return async function handle(request, actor) {
    if (!can(actor, 'boss:board')) return reply(403, { error: '没有老板看板权限' });
    if (request.method !== 'GET') return reply(405, { error: '看板只支持读取' });
    const url = new URL(request.url);
    if (actor.boardSummaryOnly && (url.searchParams.getAll('range').length > 1 ||
        [...url.searchParams.keys()].some(key => key !== 'range'))) return reply(403, { error:'仅可查看经营汇总' });
    const range = url.searchParams.get('range') || 'today';
    if (!['today', 'week', 'month'].includes(range)) return reply(400, { error: '请选择今天、本周或本月' });
    const timezone = profile().timezone;
    const at = now();
    const window = boardWindow(at, range, timezone);
    const query = { range, timezone, asOf: new Date(at).toISOString(), period: { from: window.from, to: window.to },
      scope: actor.scopeOf?.('boss:board') || actor.dataScope || 'ALL' };
    const scoped = personId => canAccessOwner(actor, personId, 'boss:board');
    const roster = people().filter(person => scoped(person.personId));
    const snapshot = Object.freeze({ schemaVersion: 1, range, timezone, asOf: query.asOf, scope: query.scope,
      from: window.from, to: window.to, personIds: Object.freeze(roster.map(row => row.personId)) });
    const platform = registry();
    async function loadDepartment(id) {
      if (id === 'sales' && !can(actor, 'sales:board:read')) return base(id, query, 'forbidden');
      try {
        const result = await platform.bossBoardData(id, id === 'sales' && query.scope === 'ALL'
          ? Object.freeze({ ...snapshot, companyRollup:true }) : snapshot, actor);
        if (id === 'sales') return { ...base(id, query, result?.status || 'delayed'), ...result };
        return externalBoard(id, query, result, roster);
      } catch { return base(id, query, 'delayed'); }
    }
    function overlayAttendance(salesBoard, hrBoard) {
      const attendance = new Map(hrBoard?.members.map(row => [row.personId, row.attendance]));
      salesBoard.members = salesBoard.members.map(row => ({ ...row, attendance: attendance.get(row.personId) || 'unknown' }));
    }
    if (actor.boardSummaryOnly) {
      const sales = await loadDepartment('sales');
      assertActorCurrent(actor);
      return reply(200, [bossSalesPath, '/sales/team-api/boss-board-sales'].includes(url.pathname)
        ? summaryDepartment(sales) : summaryBoard(query, [sales]));
    }
    if ([bossSalesPath, '/sales/team-api/boss-board-sales'].includes(url.pathname)) {
      const salesBoard = await loadDepartment('sales');
      assertActorCurrent(actor);
      const cached = platform.cachedBossBoardAttendance(snapshot, actor);
      overlayAttendance(salesBoard, cached);
      return reply(200, salesBoard);
    }
    const ids = [...new Set([...Object.keys(departments), ...platform.bossBoardDepartments()])];
    const results = await Promise.all(ids.map(loadDepartment));
    assertActorCurrent(actor);
    const salesBoard = results[0];
    overlayAttendance(salesBoard, results.find(row => row.department === 'hr'));
    const members = new Map(results.slice(1).reverse().flatMap(board => board.members.map(row => [row.personId, row])));
    for (const row of salesBoard.members) members.set(row.personId, { ...members.get(row.personId), ...row });
    return reply(200, { ...base('all', query, 'ok'), label: '老板看板',
      watermark: results.map(row => row.watermark).filter(Boolean).sort()[0] ?? null,
      coverage: { departments: results.length, ready: results.filter(row => row.status === 'ok').length },
      metrics: results.flatMap(board => board.metrics.map(row => ({ ...row, department: board.department }))),
      alerts: results.flatMap(board => board.alerts.map(row => ({ ...row, department: board.department }))),
      members: [...members.values()], departments: results });
  };
}

const funnel = [
  ['wechatAdded', '新加的好友'], ['communicationConfirmed', '有效沟通'], ['appointmentConfirmed', '预约'],
  ['diagnosisConfirmed', '完成诊断'], ['sales', '成交'], ['payments', '付款'],
];
export function salesBoardProjection({ daily, radar, handledRadar, quality, profile, reviewAllowed, customerDetails, at, dates, scoped, v2Signals = null,
  allowedPersonIds = v2Signals?.allowedPersonIds, allowedAccounts = v2Signals?.allowedAccounts }) {
  const { reports, people, focus: dailyFocus } = daily.aggregate(dates, scoped, false, at);
  // The legacy member feed also carries scoped historical activity for people
  // mapped outside sales. Only a department-managed roster replaces that list.
  const roster = v2Signals?.departmentRoster && v2Signals.scopedToActor && v2Signals.bySales
    ? new Set(v2Signals.bySales.map(row => row.personId)) : null;
  const focus = dailyFocus.filter(row => (!roster || roster.has(row.personId)) &&
    (!v2Signals?.saPipelineIds || v2Signals.saPipelineIds.has(row.id)));
  const todayKey = dateInTimezone(at, profile.timezone);
  const keyHash = text => createHash('sha256').update(String(text || '')).digest('hex').slice(0, 12);
  const handledMap = (typeof handledRadar === 'function' ? handledRadar() : handledRadar) || {};
  const sum = (get, rows = reports) => rows.reduce((total, row) => total + (get(row) || 0), 0);
  const metric = (metricId, label, value, unit, sampleSize, definition, note = '', tone = 'neutral') =>
    ({ metricId, label, value, unit, sampleSize, definition, note, tone });
  const latest = reports.at(-1);
  // 已离职的人不再出现在看板的人员和提醒里
  const current = people.filter(person => person.status !== 'disabled' && (!roster || roster.has(person.id)));
  // 老板关注雷达，按轻重分三类：客户（跟钱有关，红）→ 人（橙）→ 系统和数据（灰）
  const alerts = [];
  const extra = radar ? radar(scoped) : { customers: [], pendingLogin: [], denied: [] };
  const clip = text => String(text).slice(0, 160);
  for (const row of extra.customers) {
    alerts.push({ id: 'radar:customer:' + (row.kind || 'item') + ':' + row.customerId + ':' + (row.watermark || todayKey),
      category: 'customer', severity: 'danger', personId: row.personId, label: clip(row.label),
      drilldown: { target: 'sales.customer', ref: row.customerId } });
  }
  const members = current.map(person => {
    const window = reports.flatMap(row => row.activity.filter(item => item.id === person.id));
    const today = latest?.activity.find(row => row.id === person.id);
    const late = v2Signals
      ? (v2Signals.bySales?.find(r => r.personId === person.id)?.explicitOverduePlans || 0)
      : (today?.overdue || 0);
    if (late) alerts.push({ id: 'radar:late:' + person.id + ':' + todayKey + ':' + late,
      category: 'people', severity: 'warning', personId: person.id, count: late,
      label: clip(person.name + ' 有 ' + late + ' 项明确跟进计划已逾期'), drilldown: { target: 'sales.team' } });
    const uploadStats = v2Signals?.uploadByPerson ? (v2Signals.uploadByPerson[person.id] ?? { suggested: 0, weekDone: 0 }) : null;
    return { personId: person.id, name: person.name, attendance: 'unknown', deviceOnline: null, lastSyncAt: null,
      circuitOpen: false, freshness: null,
      ...(uploadStats && { screenshotUpload: uploadStats }),
      businessActivity: { followed: sum(row => row.followed, window), phoneCalls: sum(row => row.phoneCalls, window),
        newCustomers: sum(row => row.newCustomers, window) }, daily: today?.dailyStatus || '今天没业务' };
  });
  // 昨天的日报没交（今天的到下班才交，白天不提醒）
  try {
    const yesterday = shiftBusinessDate(todayKey, -1);
    const rows = daily.reviewRows?.(at, yesterday, scoped) || [];
    const missing = Map.groupBy(rows.filter(row => row.employeeId && row.hasBusiness && !row.receipt), row => row.employeeId);
    for (const person of current) {
      const accounts = missing.get(person.id);
      if (accounts) alerts.push({ id: 'radar:daily:' + person.id + ':' + yesterday,
        category: 'people', severity: 'warning', personId: person.id,
        label: clip(person.name + ' 昨天的日报还没交（' + accounts.map(row => row.name).join('、') + '）'), drilldown: { target: 'sales.daily' } });
    }
  } catch { /* 昨天的日报算不出来就先不提醒 */ }
  const risks = reviewAllowed ? quality().filter(row => scoped(row.personId) && row.at <= new Date(at).toISOString() &&
    dates.includes(dateInTimezone(row.at, profile.timezone))) : [];
  alerts.push(...risks.map(row => ({ ...row, category: 'quality', severity: 'warning', riskCategory: row.category, label: qualityCategories[row.category] })));
  if (extra.denied.length) alerts.push({ id: 'radar:system:denied:' + keyHash([...extra.denied].sort().join('|')),
    category: 'system', severity: 'info',
    label: clip('企微账号没开「客户联系」权限，他们的新客户进不来：' + extra.denied.join('、')), drilldown: { target: 'sales.team' } });
  if (extra.pendingLogin.length) alerts.push({ id: 'radar:system:login:' + keyHash([...extra.pendingLogin].sort().join('|')),
    category: 'system', severity: 'info',
    label: clip(extra.pendingLogin.length + ' 人还没登录工作台：' + extra.pendingLogin.join('、')), drilldown: { target: 'sales.team' } });
  const definition = '按当时负责的销售来算，和日报一致';
  const factSources = { newLeads: 'lead', sales: 'sale', payments: 'payment' };
  const funnelMetric = (key, label, metricId = 'sales.funnel.' + key) => {
    const value = v2Signals?.companyTotals?.[key] ?? sum(row => row.preview.totals[key]);
    const coverage = latest?.preview.coverage?.[factSources[key]];
    const missing = factSources[key] && coverage?.missing !== false;
    const note = missing ? '部分日期没有数据' : coverage?.start ? '数据从 ' + coverage.start : '';
    return metric(metricId, label, value, key === 'newLeads' ? '条' : '项', value, definition, note, missing ? 'warning' : 'neutral');
  };
  const metrics = [
    funnelMetric('newLeads', '新增线索', 'sales.newLeads'),
    ...funnel.map(([key, label]) => funnelMetric(key, label)),
    metric('sales.focus', 'S/A 重点客户', focus.length, '位', focus.length, '按现在的等级算（包括还没确认的）'),
  ];
  let v2Summary;
  let matrix;
  const persons = allowedPersonIds == null ? null : new Set(allowedPersonIds);
  const accounts = allowedAccounts == null ? null : new Set([...allowedAccounts].map(pair =>
    typeof pair === 'string' ? pair : pair.corpId + '\0' + pair.userid));
  if (v2Signals?.scopedToActor && v2Signals.bySales && v2Signals.byWecomAccount &&
      v2Signals.bySales.every(p => scoped(p.personId) && (!persons || persons.has(p.personId))) &&
      v2Signals.byWecomAccount.every(a => (a.corpId == null || !accounts || accounts.has(a.corpId + '\0' + a.userId)) &&
        (!a.deputyId || (scoped(a.deputyId) && (!persons || persons.has(a.deputyId)))))) {
    const salesIds = new Set(v2Signals.bySales.map(p => p.personId));
    const won = v2Signals.companyTotals?.sales ??
      sum(r => (r.preview.rows ?? []).reduce((n,p) => n + (salesIds.has(p.id) ? count(p.sales) : 0),0));
    const flow = [
      ['added','新加好友',v2Signals.newCustomers,'同一客户每个业务日只计首次有效外部加微，按实际添加时的工作号归属。'],
      ['firstContacted','已首联',v2Signals.firstContacted,'按 CRM 首次联系时间的业务日期，每位客户计一次。'],
      ['effectiveComm','有效沟通',v2Signals.effectiveComm,'按上传或保存日统计新增聊天截图、跟进记录、录音和核实的通话转录。同一客户每天最多一次，跨日分别累计。'],
      ['won','成交',won,'按日报结算窗口汇总销售已确认的成交登记单数。'],
    ].map(([key,label,count,definition]) => ({ key,label,count,definition }));
    const rows = list => reviewAllowed ? list : list.map(row => ({ ...row, redlineOpen: null }));
    const byWecomAccount = rows(v2Signals.byWecomAccount).filter(a => a.corpId != null ||
      Object.values(a).some(v => typeof v === 'number' && v > 0));
    matrix = { acquisitions: v2Signals.acquisitions, ...(v2Signals.customerPool && { customerPool: v2Signals.customerPool }),
      v2Funnel: { stages: v2Signals.stages, closed: v2Signals.closed, flow },
      byWecomAccount, bySales: rows(v2Signals.bySales) };
  }
  if (v2Signals) {
    const scopedTotals = v2Signals.scopedToActor === true && persons?.size !== 0;
    function inScope(row) {
      const person = row.personId ?? row.ownerId;
      if (persons && !persons.has(person)) return false;
      if (!person && !scopedTotals) return false;
      if (person && !scoped(person)) return false;
      return !accounts || accounts.has(row.corpId + '\0' + row.userid);
    }
    // Global scalar totals cannot be apportioned after a scope is applied.
    const breakdown = (v2Signals.perPerson ?? v2Signals.byPerson ?? v2Signals.records)?.filter(inScope);
    const total = (key, scalar = v2Signals[key]) => breakdown
      ? breakdown.reduce((sum, row) => sum + count(row[key]), 0) : scopedTotals ? count(scalar) : 0;
    const redlines = reviewAllowed ? (v2Signals.redlineAlerts ?? []).filter(row =>
      row.status === 'open' && row.ownerId && (!persons || persons.has(row.ownerId)) && scoped(row.ownerId)) : [];
    const health = v2Signals.accountHealth;
    const riskAccounts = Array.isArray(v2Signals.riskyAccounts) ? v2Signals.riskyAccounts : health?.riskAccounts ?? v2Signals.riskAccounts;
    const hasInjectedHealth = health != null || (Array.isArray(v2Signals.riskyAccounts) && v2Signals.riskyAccounts.length > 0);
    const accountHealthEnabled = v2Signals.accountHealthEnabled ?? hasInjectedHealth;
    const healthAlerts = accountHealthEnabled ? (riskAccounts ?? health?.alerts ?? []).filter(row =>
      (riskAccounts || row.status === 'warning' || row.status === 'danger') && (row.personId ? inScope(row) :
        matrix && accounts?.has(row.corpId + '\0' + row.userid))) : [];
    const alertCount = list => list.reduce((n,row) => n + count(row.count ?? 1),0);
    const added = total('newCustomers');
    const deleted = total('deletedByCustomer');
    const saPipeline = total('saPipeline');
    const saOverdue = total('saOverdue');
    const uploadSuggested = total('uploadSuggested');
    const uploadWeekDone = total('uploadWeekDone');
    v2Summary = { newCustomers: added, deletedByCustomer: deleted, singleDeleteRate: added ? deleted / added : null,
      p0Urgent: total('p0Urgent'), p1Overdue: total('p1Overdue'), saPipeline, saOverdue, saTeachers: total('saTeachers'),
      saHealth: saPipeline ? Math.round((saPipeline - saOverdue) * 100 / saPipeline) / 100 : null,
      uploadSuggested, uploadWeekDone,
      redlineOpen: !reviewAllowed ? 0 : v2Signals.redlineAlerts ? alertCount(redlines) : total('redlineOpen'),
      ...(accountHealthEnabled && {
        riskyAccounts: riskAccounts || health?.alerts ? healthAlerts.length : total('riskyAccounts', health?.riskyAccounts),
      }) };
    const rows = [
      ['v2_new_customers', '新增客户', added, '位', '新增客户'],
      ['v2_deleted_by_customer', '客户单删数', deleted, '位', '客户单删数'],
      ['v2_single_delete_rate', '客户单删率', v2Summary.singleDeleteRate, '比例', '客户单删数 / 同期新增客户数'],
      ['v2_p0_urgent', '需要立即联系', v2Summary.p0Urgent, '位', '需要立即联系'],
      ['v2_p1_overdue', '逾期跟进', v2Summary.p1Overdue, '位', '逾期跟进'],
      ['v2_sa_pipeline', '跟进中 S/A 客户', v2Summary.saPipeline, '位', '按展示口径计算的活跃未结案 S/A 客户'],
      ['v2_upload_suggested', '建议上传截图', v2Summary.uploadSuggested, '位', '负责销售名下活跃阶段或 S/A 级、未结案且近 7 天未确认上传截图的客户'],
      ['v2_upload_week_done', '本周已上传', v2Summary.uploadWeekDone, '位', '本周（上海时间周一 0 点起）已确认入档截图的客户数'],
      ['v2_redline_open', '待处置红线', v2Summary.redlineOpen, '条', '待处置红线'],
      ...(accountHealthEnabled ? [['v2_risky_accounts', '风险企微账号', v2Summary.riskyAccounts, '个', '风险企微账号']] : []),
    ];
    for (const [id, label, value, unit, desc] of v2Signals.legacyMetricsEnabled === false ? [] : rows) {
      const rate = id === 'v2_single_delete_rate';
      metrics.push(metric(id, label, value, unit, rate ? added : value, desc));
    }
    function signalAlert(kind, category, severity, amount, label) {
      if (amount) alerts.push({ id: 'v2:' + kind + ':' + todayKey, category, severity, count: amount, label });
    }
    signalAlert('redline', 'quality', 'danger', alertCount(redlines.filter(row => row.level === 'P0')), 'P0 红线待处置');
    if (accountHealthEnabled) {
      for (const severity of ['warning', 'danger']) {
        signalAlert('account-' + severity, 'system', severity,
          healthAlerts.filter(row => row.status === severity).length, '企微账号健康度告警');
      }
    }
    if (v2Signals.customerPool) {
      signalAlert('plan-overdue', 'people', 'warning', v2Signals.customerPool.explicitOverduePlans, '明确跟进计划已逾期');
    } else {
      signalAlert('overdue', 'people', 'warning', v2Summary.p1Overdue, '客户跟进已逾期');
    }
  }
  const decoratedAlerts = alerts.map(row => {
    const entry = row.id && handledMap[row.id];
    return entry ? { ...row, handled: true, handledAt: entry.at } : row;
  });
  return { label: profile.departmentName, watermark: null, coverage: {
    sources: latest?.preview.coverage || {} }, status: 'ok', metrics, alerts: decoratedAlerts, members,
    ...(customerDetails && { focus }), ...(v2Summary && { v2Summary }), ...matrix };
}
