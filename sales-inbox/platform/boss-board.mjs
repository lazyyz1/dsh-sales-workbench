import { createHash } from 'node:crypto';
import { assertActorCurrent, can, canAccessOwner } from './authorization.mjs';
import { dateInTimezone, shiftBusinessDate } from '../business-clock.mjs';
import { reply } from '../core/http.mjs';
import { qualityCategories } from '../business-profile.mjs';
import { attendanceStates } from './department-http-provider.mjs';
import { normalizeCollectorSettings } from '../collector/protocol.mjs';

export const bossBoardPath = '/api/boss-board/v1';
export const bossSalesPath = bossBoardPath + '/departments/sales';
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
        const result = await platform.bossBoardData(id, snapshot, actor);
        if (id === 'sales') return { ...base(id, query, result?.status || 'delayed'), ...result };
        return externalBoard(id, query, result, roster);
      } catch { return base(id, query, 'delayed'); }
    }
    function overlayAttendance(salesBoard, hrBoard) {
      const attendance = new Map(hrBoard?.members.map(row => [row.personId, row.attendance]));
      salesBoard.members = salesBoard.members.map(row => ({ ...row, attendance: attendance.get(row.personId) || 'unknown' }));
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
const minuteValue = value => Math.round(value / 6000) / 10;

export function salesBoardProjection({ daily, radar, collection, circuitAlerts, handledRadar, needsCollector, syncConfig, quality, profile, reviewAllowed, customerDetails, at, dates, scoped, v2Signals = null,
  allowedPersonIds = v2Signals?.allowedPersonIds, allowedAccounts = v2Signals?.allowedAccounts }) {
  const collectorCfg = normalizeCollectorSettings(syncConfig);
  const { reports, people, focus } = daily.aggregate(dates, scoped);
  const todayKey = dateInTimezone(at, profile.timezone);
  const keyHash = text => createHash('sha256').update(String(text || '')).digest('hex').slice(0, 12);
  const handledMap = (typeof handledRadar === 'function' ? handledRadar() : handledRadar) || {};
  const samples = reports.flatMap(row => row.firstResponseSamples).sort((a, b) => a - b);
  const n = samples.length;
  const sum = (get, rows = reports) => rows.reduce((total, row) => total + (get(row) || 0), 0);
  const metric = (metricId, label, value, unit, sampleSize, definition, note = '', tone = 'neutral') =>
    ({ metricId, label, value, unit, sampleSize, definition, note, tone });
  const mid = Math.floor(n / 2);
  const average = n ? minuteValue(samples.reduce((total, ms) => total + ms, 0) / n) : null;
  const median = n ? minuteValue(n % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2) : null;
  const collected = new Map(collection().filter(row => scoped(row.ownerId)).map(row => [row.ownerId, row]));
  const latest = reports.at(-1);
  // 已离职的人不再出现在看板的人员、提醒和同步统计里
  const current = people.filter(person => person.status !== 'disabled');
  const synced = current.filter(person => Number.isFinite(collected.get(person.id)?.evidenceCutoffAt));
  const watermark = synced.length ? iso(Math.min(...synced.map(person => collected.get(person.id).evidenceCutoffAt))) : null;
  // 老板关注雷达，按轻重分三类：客户（跟钱有关，红）→ 人（橙）→ 系统和数据（灰）
  const alerts = [];
  let extra = { customers: [], pendingLogin: [], denied: [] };
  try { extra = radar ? radar(scoped) : extra; } catch { /* 算不出来就只显示按人的提醒 */ }
  const clip = text => String(text).slice(0, 160);
  const md = ms => { const d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  for (const row of extra.customers) {
    alerts.push({ id: 'radar:customer:' + (row.kind || 'item') + ':' + row.customerId + ':' + (row.watermark || todayKey),
      category: 'customer', severity: 'danger', personId: row.personId, label: clip(row.label),
      drilldown: { target: 'sales.customer', ref: row.customerId } });
  }
  const brokenSync = [];
  const members = current.map(person => {
    const source = collected.get(person.id);
    const window = reports.flatMap(row => row.activity.filter(item => item.id === person.id));
    const today = latest?.activity.find(row => row.id === person.id);
    const heartbeat = source?.lastHeartbeatAt;
    const online = source?.paired === false ? false :
      Number.isFinite(heartbeat) ? at - heartbeat <= Math.max(source.interval || 10, 1) * 2 * 60000 : null;
    const overdue = sum(row => row.firstResponse?.overdue, window);
    if (overdue && collectorCfg.firstResponseAlerts) alerts.push({ id: 'radar:sla:' + person.id + ':' + todayKey + ':' + overdue,
      category: 'customer', severity: 'danger', personId: person.id, count: overdue,
      label: clip(person.name + ' 有 ' + overdue + ' 位新客户首响超时'), drilldown: { target: 'sales.first-response' } });
    const late = today?.overdue || 0;
    if (late) alerts.push({ id: 'radar:late:' + person.id + ':' + todayKey + ':' + late,
      category: 'people', severity: 'warning', personId: person.id, count: late,
      label: clip(person.name + ' 有 ' + late + ' 位客户过了约定的日子还没跟'), drilldown: { target: 'sales.team' } });
    if (source?.circuitOpen) {
      brokenSync.push(person.name + '（已触发安全熔断）');
    } else if (source && (source.freshness === 'stale' || source.pendingRepair)) {
      brokenSync.push(person.name + (Number.isFinite(source.evidenceCutoffAt) ? '（停在 ' + md(source.evidenceCutoffAt) + '）' : ''));
    } else if (!source && person.status === 'active' && (!needsCollector || needsCollector(person.id))) {
      brokenSync.push(person.name + '（还没装同步助手）');
    }
    return { personId: person.id, name: person.name, attendance: 'unknown', deviceOnline: online, lastSyncAt: iso(source?.lastSuccessAt),
      circuitOpen: Boolean(source?.circuitOpen), freshness: source?.freshness || null,
      businessActivity: { followed: sum(row => row.followed, window), phoneCalls: sum(row => row.phoneCalls, window),
        newCustomers: sum(row => row.newCustomers, window) }, daily: today?.dailyStatus || '今天没业务' };
  });
  // 昨天的日报没交（今天的到下班才交，白天不提醒）
  try {
    const yesterday = shiftBusinessDate(todayKey, -1);
    const yesterdayIdx = dates.indexOf(yesterday);
    const previous = yesterdayIdx >= 0 ? reports[yesterdayIdx] : daily.aggregate([yesterday], scoped).reports.at(-1);
    for (const row of previous?.activity || []) {
      const person = current.find(item => item.id === row.id);
      if (person && row.hasBusiness && !row.receipt) alerts.push({ id: 'radar:daily:' + person.id + ':' + yesterday,
        category: 'people', severity: 'warning', personId: person.id,
        label: clip(person.name + ' 昨天的日报还没交'), drilldown: { target: 'sales.daily' } });
    }
  } catch { /* 昨天的日报算不出来就先不提醒 */ }
  const risks = reviewAllowed ? quality().filter(row => scoped(row.personId) && row.at <= new Date(at).toISOString() &&
    dates.includes(dateInTimezone(row.at, profile.timezone))) : [];
  alerts.push(...risks.map(row => ({ ...row, category: 'quality', severity: 'warning', riskCategory: row.category, label: qualityCategories[row.category] })));
  const activeCircuit = circuitAlerts ? circuitAlerts().filter(item => item.scope === 'global' || scoped(item.personId)) : [];
  for (const item of activeCircuit) {
    const label = item.scope === 'global'
      ? '⚠️ 企微采集已触发全公司安全熔断（暂停自动抓聊天以防封号）：' + (item.detail || '企微版本不兼容或被拒绝')
      : '⚠️ ' + (item.personName || '员工') + ' 企微采集触发安全熔断（已暂停）：' +
        (item.wecomVersion ? '企微 ' + item.wecomVersion + ' · ' : '') + (item.detail || '接口异常');
    alerts.push({ id: item.id, alertKind: 'circuit-open', at: iso(item.trippedAt), category: 'system', severity: 'danger', personId: item.personId,
      label: clip(label), drilldown: { target: 'sales.device' } });
  }
  if (extra.denied.length) alerts.push({ id: 'radar:system:denied:' + keyHash([...extra.denied].sort().join('|')),
    category: 'system', severity: 'info',
    label: clip('企微账号没开「客户联系」权限，他们的新客户进不来：' + extra.denied.join('、')), drilldown: { target: 'sales.device' } });
  if (brokenSync.length) alerts.push({ id: 'radar:system:sync:' + keyHash([...brokenSync].sort().join('|')),
    category: 'system', severity: 'info',
    label: clip(brokenSync.length + ' 人的聊天同步断了，他们的数据可能不准：' + brokenSync.join('、')), drilldown: { target: 'sales.team' } });
  if (extra.pendingLogin.length) alerts.push({ id: 'radar:system:login:' + keyHash([...extra.pendingLogin].sort().join('|')),
    category: 'system', severity: 'info',
    label: clip(extra.pendingLogin.length + ' 人还没登录工作台：' + extra.pendingLogin.join('、')), drilldown: { target: 'sales.team' } });
  const definition = '按当时负责的销售来算，和日报一致';
  const factSources = { newLeads: 'lead', sales: 'sale', payments: 'payment' };
  const funnelMetric = (key, label, metricId = 'sales.funnel.' + key) => {
    const value = sum(row => row.preview.totals[key]);
    const coverage = latest?.preview.coverage?.[factSources[key]];
    const missing = factSources[key] && coverage?.missing !== false;
    const note = missing ? '部分日期没有数据' : coverage?.start ? '数据从 ' + coverage.start : '';
    return metric(metricId, label, value, key === 'newLeads' ? '条' : '项', value, definition, note, missing ? 'warning' : 'neutral');
  };
  const metrics = [
    metric('sales.first_response.average', '平均多久回复', average, '分钟', n, '工作时间内，从客户发来消息到第一次回复，平均用了几分钟'),
    metric('sales.first_response.median', '回复时间中位数', median, '分钟', n, '一半的客户在这个时间内得到了回复'),
    funnelMetric('newLeads', '新增线索', 'sales.newLeads'),
    ...funnel.map(([key, label]) => funnelMetric(key, label)),
    metric('sales.focus', 'S/A 重点客户', focus.length, '位', focus.length, '按现在的等级算（包括还没确认的）'),
  ];
  const delayed = activeCircuit.some(item => item.scope === 'global') || members.some(member => member.circuitOpen || member.freshness === 'stale') ||
    synced.length < current.length;
  let v2Summary;
  if (v2Signals) {
    const persons = allowedPersonIds == null ? null : new Set(allowedPersonIds);
    const accounts = allowedAccounts == null ? null : new Set([...allowedAccounts].map(pair =>
      typeof pair === 'string' ? pair : pair.corpId + '\0' + pair.userid));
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
    const healthAlerts = (riskAccounts ?? health?.alerts ?? []).filter(row =>
      (riskAccounts || row.status === 'warning' || row.status === 'danger') && row.personId && inScope(row));
    const added = total('newCustomers');
    const deleted = total('deletedByCustomer');
    v2Summary = { newCustomers: added, deletedByCustomer: deleted, singleDeleteRate: added ? deleted / added : null,
      p0Urgent: total('p0Urgent'), p1Overdue: total('p1Overdue'), saPipeline: total('saPipeline'),
      redlineOpen: !reviewAllowed ? 0 : v2Signals.redlineAlerts ? redlines.length : total('redlineOpen'),
      riskyAccounts: riskAccounts || health?.alerts ? healthAlerts.length : total('riskyAccounts', health?.riskyAccounts) };
    const rows = [
      ['v2_new_customers', '新增客户', added, '位'],
      ['v2_deleted_by_customer', '客户单删数', deleted, '位'],
      ['v2_single_delete_rate', '客户单删率', v2Summary.singleDeleteRate, '比例'],
      ['v2_p0_urgent', '需要立即联系', v2Summary.p0Urgent, '位'],
      ['v2_p1_overdue', '逾期跟进', v2Summary.p1Overdue, '位'],
      ['v2_sa_pipeline', '跟进中 S/A 客户', v2Summary.saPipeline, '位'],
      ['v2_redline_open', '待处置红线', v2Summary.redlineOpen, '条'],
      ['v2_risky_accounts', '风险企微账号', v2Summary.riskyAccounts, '个'],
    ];
    for (const [id, label, value, unit] of rows) {
      const rate = id === 'v2_single_delete_rate';
      metrics.push(metric(id, label, value, unit, rate ? added : value, rate ? '客户单删数 / 同期新增客户数' : label));
    }
    function signalAlert(kind, category, severity, amount, label) {
      if (amount) alerts.push({ id: 'v2:' + kind + ':' + todayKey, category, severity, count: amount, label });
    }
    signalAlert('redline', 'quality', 'danger', redlines.filter(row => row.level === 'P0').length, 'P0 红线待处置');
    for (const severity of ['warning', 'danger']) {
      signalAlert('account-' + severity, 'system', severity,
        healthAlerts.filter(row => row.status === severity).length, '企微账号健康度告警');
    }
    signalAlert('overdue', 'people', 'warning', v2Summary.p1Overdue, '客户跟进已逾期');
  }
  const decoratedAlerts = alerts.map(row => {
    const entry = row.id && handledMap[row.id];
    return entry ? { ...row, handled: true, handledAt: entry.at } : row;
  });
  return { label: profile.departmentName, watermark, coverage: { observed: synced.length, expected: current.length,
    sources: latest?.preview.coverage || {} }, status: delayed ? 'delayed' : 'ok', metrics, alerts: decoratedAlerts, members,
    ...(customerDetails && { focus }), ...(v2Summary && { v2Summary }) };
}
