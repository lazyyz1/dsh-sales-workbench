import { attendanceStates, boardStatuses, metricIdPattern } from './contract.mjs';
import { resolveDrilldown } from './drilldowns.mjs';
import { canAccessOwner, canActor } from './registry.mjs';
import { cohortSummary, summaryBoard, summaryDepartment, bossBoardSummaryPath } from './summary.mjs';

export const bossBoardApiPath = '/api/boss-board/v1';
export const bossBoardViewApiPath = '/api/boss-board/v1/board';
export const bossBoardDepartmentsApiPath = '/api/boss-board/v1/departments';
export const bossBoardSalesApiPath = '/api/boss-board/v1/departments/sales';
export { bossBoardSummaryPath };
export const bossBoardApiPaths = Object.freeze([bossBoardApiPath, bossBoardViewApiPath, bossBoardDepartmentsApiPath, bossBoardSalesApiPath]);

const scalar = value => typeof value === 'string' ? value.slice(0, 120) : '';
const iso = value => value != null && Number.isFinite(+new Date(value)) ? new Date(value).toISOString() : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

function mergeMember(previous, next) {
  return { ...previous, ...next, ...((previous?.attributes || next.attributes) && {
    attributes: { ...previous?.attributes, ...next.attributes },
  }) };
}

function scalarAttributes(input, actor, personId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => metricIdPattern.test(key) &&
    (!key.startsWith('wp.') || canAccessOwner(actor, personId, 'work-pulse:board:read')) &&
    (value === null || typeof value === 'boolean' || Number.isFinite(value) || typeof value === 'string' && value.length <= 120)).slice(0, 24));
}

export function dateInTimezone(at, timezone = 'Asia/Shanghai') {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(at));
  }
}

export function shiftBusinessDate(date, days) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function boardWindow(at, range, timezone = 'Asia/Shanghai') {
  const to = dateInTimezone(at, timezone);
  const weekday = new Date(to + 'T00:00:00Z').getUTCDay();
  const from = range === 'month'
    ? to.slice(0, 8) + '01'
    : range === 'week'
      ? shiftBusinessDate(to, -(weekday + 6) % 7)
      : to;
  const dates = [];
  for (let d = from; d <= to; d = shiftBusinessDate(d, 1)) dates.push(d);
  return { from, to, dates };
}

function jsonReply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function enrichSalesBoard(board, result, actor, path) {
  // Snapshot timing and scope belong to this request, never to the department provider.
  for (const key of ['label', 'watermark', 'coverage', 'metrics', 'sections', 'alerts', 'members',
    'focus', 'v2Summary', 'acquisitions', 'customerPool', 'v2Funnel', 'byWecomAccount', 'bySales']) {
    if (Object.hasOwn(result, key)) board[key] = result[key];
  }
  if (actor.includeSalesCohort === true && !actor.boardSummaryOnly && board.status === 'ok' &&
      board.range === 'today' && board.scope === 'ALL' && result.cohort !== undefined &&
      [bossBoardSummaryPath, bossBoardViewApiPath, bossBoardSalesApiPath].includes(path)) {
    board.cohort = cohortSummary(result.cohort, board.asOf);
    if (path === bossBoardSummaryPath && actor.includeSalesOperations === true) board.operations = result.operations;
  }
  const funnelMetricIds = (board.metrics || [])
    .filter(m => m.metricId.includes('.funnel.'))
    .map(m => m.metricId);

  // Attach safe structured drilldowns to focus customers and alerts
  if (Array.isArray(board.focus)) {
    board.focus = board.focus.map(row => ({
      ...row,
      drilldown: resolveDrilldown({ target: 'sales.customer', ref: row.id }, 'sales'),
    }));
  }
  if (Array.isArray(board.alerts)) {
    board.alerts = board.alerts.map(row => {
      const rawTarget = row.category === 'quality'
        ? (row.id && !String(row.id).startsWith('v2:') ? { target: 'sales.quality', ref: row.id } : { target: 'sales.redline' })
        : row.category === 'daily'
          ? { target: 'sales.daily' }
          : null;
      return {
        ...row,
        drilldown: resolveDrilldown(row.drilldown || rawTarget, 'sales'),
      };
    });
  }
  if (!Array.isArray(board.sections) || !board.sections.length) {
    board.sections = [
      ...(funnelMetricIds.length ? [{ sectionId: 'sales.funnel', type: 'funnel', title: '成交漏斗', metricIds: funnelMetricIds }] : []),
      ...(Array.isArray(board.focus) ? [{ sectionId: 'sales.focus', type: 'records', title: 'S/A 重点客户', rowType: 'sales.focus.v1', rows: board.focus }] : []),
    ];
  }
  board.workbenchLink = resolveDrilldown({ target: 'sales.workbench' }, 'sales');
  return board;
}

export function createStandaloneBossBoard({ registry, profile, now = Date.now, people }) {
  const base = (id, label, query, status) => ({
    schemaVersion: 1,
    schemaRevision: '1.1',
    department: id,
    label,
    ...query,
    status,
    watermark: null,
    coverage: {},
    metrics: [],
    sections: [],
    alerts: [],
    members: [],
  });

  function externalBoard(id, label, query, result, roster, actor) {
    const status = boardStatuses.includes(result?.status) ? result.status : 'delayed';
    const board = base(id, label, query, status);
    if (status !== 'ok' && status !== 'delayed') return board;
    const byId = new Map(roster.map(person => [person.personId, person]));
    const seen = new Set();
    let unmapped = 0;
    board.members = (Array.isArray(result?.members) ? result.members : []).flatMap(item => {
      const person = byId.get(item?.personId);
      if (!person || seen.has(person.personId)) { unmapped++; return []; }
      seen.add(person.personId);
      return [{
        personId: person.personId,
        name: person.name,
        department: person.department,
        attendance: attendanceStates.includes(item.attendance) ? item.attendance : 'unknown',
        deviceOnline: null,
        lastSyncAt: null,
        businessActivity: null,
        ...(item.attributes && { attributes: scalarAttributes(item.attributes, actor, person.personId) }),
      }];
    });
    board.watermark = iso(result.watermark);
    board.coverage = {
      mappedPeople: board.members.length,
      unmappedPeople: unmapped,
      ...(Number.isFinite(result.coverage?.sampleSize) && { sampleSize: count(result.coverage.sampleSize) }),
    };
    const metricIds = new Set();
    board.metrics = (Array.isArray(result?.metrics) ? result.metrics : []).slice(0, 100).flatMap(item => {
      if (!item || !metricIdPattern.test(item.metricId || '') || metricIds.has(item.metricId) ||
          (item.value !== null && !Number.isFinite(item.value))) return [];
      metricIds.add(item.metricId);
      return [{
        metricId: item.metricId,
        value: item.value,
        unit: scalar(item.unit),
        sampleSize: count(item.sampleSize),
        definition: scalar(item.definition),
        label: scalar(item.label),
        note: scalar(item.note),
        tone: ['neutral', 'good', 'warning', 'danger'].includes(item.tone) ? item.tone : 'neutral',
      }];
    });
    if (Array.isArray(result?.sections)) {
      board.sections = result.sections.slice(0, 20).map(sec => ({
        ...sec,
        ...(Array.isArray(sec.rows) && {
          rows: sec.rows.map(row => ({ ...row, drilldown: resolveDrilldown(row.drilldown, id) })),
        }),
      }));
    }
    if (Array.isArray(result?.alerts)) {
      board.alerts = result.alerts.slice(0, 200).map(row => ({
        ...row,
        drilldown: resolveDrilldown(row.drilldown, id),
      }));
    }
    return board;
  }

  function overlayAttendance(salesBoard, hrBoard, actor) {
    if (!salesBoard || !Array.isArray(salesBoard.members)) return;
    const hr = new Map((hrBoard?.members || []).map(row => [row.personId, row]));
    salesBoard.members = salesBoard.members.map(row => {
      const person = hr.get(row.personId);
      return mergeMember(person?.attributes && { attributes: scalarAttributes(person.attributes, actor, row.personId) },
        { ...row, ...(row.attributes && { attributes: scalarAttributes(row.attributes, actor, row.personId) }), attendance: person?.attendance || 'unknown' });
    });
  }

  return async function handle(request, actor) {
    if (!canActor(actor, 'boss:board')) {
      const canSales = canActor(actor, 'customers:read');
      return jsonReply(403, {
        code: 'BOSS_BOARD_FORBIDDEN',
        error: '仅管理层可查看老板看板',
        hint: '老板看板汇总全公司及各部门经营数据，目前仅向超级管理员及已授权主管开放。如需开通，请联系公司管理员在「成员管理」调整角色。',
        ...(canSales && {
          fallbackHref: '/sales/team',
          fallbackHash: '#sales-mine',
          fallbackLabel: '前往销售工作台',
        }),
      });
    }
    if (request.method !== 'GET') return jsonReply(405, { error: '看板只支持读取' });
    const url = new URL(request.url);
    const reg = typeof registry === 'function' ? registry() : registry;
    const summary = actor.boardSummaryOnly || url.pathname === bossBoardSummaryPath;
    if (summary && (!canActor(actor, 'sales:board:read') ||
        url.searchParams.getAll('range').length > 1 || [...url.searchParams.keys()].some(key => key !== 'range')))
      return jsonReply(403, { error: '此入口只支持经营汇总' });
    if (summary && url.pathname === bossBoardDepartmentsApiPath) return jsonReply(403, { error: '无部门详情权限' });

    // Lightweight health/status endpoint (zero snapshot fan-out)
    if (url.pathname === bossBoardDepartmentsApiPath) {
      actor?.assertCurrent?.();
      return jsonReply(200, {
        schemaVersion: 1,
        asOf: new Date(now()).toISOString(),
        departments: reg.departmentsStatus(actor),
      });
    }

    const range = url.searchParams.get('range') || 'today';
    if (!['today', 'week', 'month'].includes(range)) return jsonReply(400, { error: '请选择今天、本周或本月' });
    const timezone = profile?.()?.timezone || 'Asia/Shanghai';
    const at = now();
    const window = boardWindow(at, range, timezone);
    const query = {
      range,
      timezone,
      asOf: new Date(at).toISOString(),
      period: { from: window.from, to: window.to },
      scope: actor.scopeOf?.('boss:board') || actor.dataScope || 'ALL',
    };
    const allPeople = people ? people() : [];
    const roster = allPeople.filter(person => canAccessOwner(actor, person.personId, 'boss:board'));
    const snapshot = Object.freeze({
      schemaVersion: 1,
      range,
      timezone,
      asOf: query.asOf,
      scope: query.scope,
      from: window.from,
      to: window.to,
      personIds: Object.freeze([...new Set(roster.map(row => row.personId))].sort()),
    });

    const salesScope = actor.scopeOf?.('sales:board:read') ?? actor.dataScope ?? query.scope;

    async function loadDepartment(id) {
      const meta = reg.departmentMeta(id);
      try {
        const deptSnapshot = id === 'sales' && query.scope === 'ALL' && salesScope === 'ALL'
          ? Object.freeze({ ...snapshot, companyRollup: true })
          : snapshot;
        const result = await reg.readDepartment(id, deptSnapshot, actor);
        if (id === 'sales') {
          if (['forbidden', 'unconfigured'].includes(result?.status)) {
            return base(id, meta.label, query, result.status);
          }
          return enrichSalesBoard(base(id, meta.label, query, result?.status || 'ok'), result, actor, url.pathname);
        }
        return externalBoard(id, meta.label, query, result, roster, actor);
      } catch (error) {
        if (error?.status === 401 || error?.status === 403) throw error;
        return base(id, meta.label, query, 'delayed');
      }
    }

    // Recheck the original session after fan-out, before even projecting a summary.
    async function respond(salesBoard, project) {
      const allowed = await actor.verifyBoardResponse?.(query.asOf);
      await actor.assertCurrent?.();
      if (salesBoard && allowed !== true) delete salesBoard.cohort;
      return jsonReply(200, project());
    }

    // Sales-only short-circuit: ZERO synchronous remote calls to HR / AM / Production
    if ([bossBoardSalesApiPath, '/sales/team-api/boss-board-sales'].includes(url.pathname)) {
      const salesBoard = await loadDepartment('sales');
      if (summary) return respond(salesBoard, () => summaryDepartment(salesBoard));
      const cachedHr = reg.cachedAttendance(snapshot, actor);
      overlayAttendance(salesBoard, cachedHr, actor);
      return respond(salesBoard, () => salesBoard);
    }

    if (summary) {
      const ids = ['sales', 'hr'].filter(id => canActor(actor, id + ':board:read') &&
        (id === 'sales' || reg.departmentMeta(id).configured));
      const boards = await Promise.all(ids.map(loadDepartment));
      return respond(boards.find(row => row.department === 'sales'), () => summaryBoard(query, boards));
    }
    const ids = reg.listDepartmentIds();
    const results = await Promise.all(ids.map(loadDepartment));
    const salesBoard = results.find(row => row.department === 'sales');
    const hrBoard = results.find(row => row.department === 'hr');
    if (salesBoard) overlayAttendance(salesBoard, hrBoard, actor);

    const members = new Map();
    for (const board of results.filter(row => row.department !== 'sales').reverse()) {
      for (const row of board.members) members.set(row.personId, mergeMember(members.get(row.personId), row));
    }
    if (salesBoard) {
      for (const row of salesBoard.members) {
        members.set(row.personId, mergeMember(members.get(row.personId), row));
      }
    }

    const activeDepts = results.filter(row => row.status !== 'forbidden');
    return respond(salesBoard, () => ({
      ...base('all', '老板看板', query, 'ok'),
      watermark: activeDepts.map(row => row.watermark).filter(Boolean).sort()[0] ?? null,
      coverage: {
        departments: results.length,
        ready: results.filter(row => row.status === 'ok').length,
        configured: results.filter(row => !['unconfigured', 'forbidden'].includes(row.status)).length,
      },
      metrics: results.flatMap(board => board.metrics.map(row => ({ ...row, department: board.department }))),
      alerts: results.flatMap(board => board.alerts.map(row => ({ ...row, department: board.department }))),
      members: [...members.values()],
      departments: results,
    }));
  };
}
