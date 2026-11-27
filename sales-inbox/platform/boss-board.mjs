import { assertActorCurrent, can, canAccessOwner } from './authorization.mjs';
import { dateInTimezone, shiftBusinessDate } from '../business-clock.mjs';
import { reply } from '../core/http.mjs';
import { qualityCategories } from '../business-profile.mjs';
import { attendanceStates } from './department-http-provider.mjs';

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

export function salesBoardProjection({ daily, collection, quality, profile, reviewAllowed, customerDetails, at, dates, scoped }) {
  const { reports, people, focus } = daily.aggregate(dates, scoped);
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
  const synced = people.filter(person => Number.isFinite(collected.get(person.id)?.evidenceCutoffAt));
  const watermark = synced.length ? iso(Math.min(...synced.map(person => collected.get(person.id).evidenceCutoffAt))) : null;
  const alerts = [];
  const members = people.map(person => {
    const source = collected.get(person.id);
    const window = reports.flatMap(row => row.activity.filter(item => item.id === person.id));
    const today = latest?.activity.find(row => row.id === person.id);
    const heartbeat = source?.lastHeartbeatAt;
    const online = source?.paired === false ? false :
      Number.isFinite(heartbeat) ? at - heartbeat <= Math.max(source.interval || 10, 1) * 2 * 60000 : null;
    const overdue = sum(row => row.firstResponse?.overdue, window);
    if (overdue) alerts.push({ category: 'sla', personId: person.id, count: overdue, label: '首响超时' });
    if (!source?.evidenceCutoffAt || source.freshness === 'stale' || source.pendingClaim || source.pendingRepair) {
      alerts.push({ category: 'collection', personId: person.id, label: '聊天同步情况待确认' });
    }
    if (window.some(row => row.hasBusiness && (row.needsConfirmation || !row.receipt || row.syncState === 'updated'))) {
      alerts.push({ category: 'daily', personId: person.id, label: today?.dailyStatus || '日报还没同步' });
    }
    return { personId: person.id, name: person.name, attendance: 'unknown', deviceOnline: online, lastSyncAt: iso(source?.lastSuccessAt),
      businessActivity: { followed: sum(row => row.followed, window), phoneCalls: sum(row => row.phoneCalls, window),
        newCustomers: sum(row => row.newCustomers, window) }, daily: today?.dailyStatus || '今天没业务' };
  });
  const risks = reviewAllowed ? quality().filter(row => scoped(row.personId) && row.at <= new Date(at).toISOString() &&
    dates.includes(dateInTimezone(row.at, profile.timezone))) : [];
  alerts.push(...risks.map(row => ({ ...row, category: 'quality', riskCategory: row.category, label: qualityCategories[row.category] })));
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
  return { label: profile.departmentName, watermark, coverage: { observed: synced.length, expected: people.length,
    sources: latest?.preview.coverage || {} }, status: people.length && (synced.length < people.length ||
      [...collected.values()].some(row => row.freshness === 'stale')) ? 'delayed' : 'ok', metrics, alerts, members,
    ...(customerDetails && { focus }) };
}
