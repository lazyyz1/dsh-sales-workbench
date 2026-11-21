import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const dailyColumns = {
  name: '销售', date: '统计日期', newCustomers: '新接客资', followed: '有效跟进客户',
  phoneCustomers: '电话客户', followEvents: '跟进记录', due: '今日到期', overdue: '逾期',
};
const focusColumns = {
  name: '客户称呼', grade: '分级', stage: '跟进阶段', owner: '当前负责人',
  nextStep: '下一步跟进', nextAt: '计划日期', status: '待办状态', focus: '重点状态',
};

function tablePlan(id, title, columns, rows, previous, labelFields) {
  const stored = new Map(previous.map(row => [row.key, row]));
  const planned = rows.map(({ key, fields }) => {
    const prior = stored.get(key);
    const changes = prior ? Object.keys(columns).flatMap(field => fields[field] === prior.fields[field] ? [] : [{
      field, label: columns[field], from: prior.fields[field], to: fields[field],
    }]) : [];
    return {
      key, fields, changes, label: labelFields.map(field => fields[field]).join(' · '),
      recordId: prior?.recordId || 'sim-' + createHash('sha256').update(id + ':' + key).digest('hex').slice(0, 16),
      action: !prior ? 'create' : changes.length ? 'update' : 'same',
    };
  });
  return { id, title, columns, rows: planned };
}

export function createDailyFeishuSimulation({ file, makeReport, dateFor, useBackfillBaseline = false }) {
  const read = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;

  function makeRows(leads, people, at, history, previous) {
    const today = dateFor(at);
    const priorDaily = new Map((previous.daily || []).map(row => [row.key, row.fields]));
    const daily = makeReport(leads, people, at).rows.map(({ id, ...fields }) => ({
      key: today + '|' + id, fields: { ...fields, date: today },
    }));
    for (const [date, employees] of history) {
      if (date === today) continue;
      const report = makeReport(leads, people, date + 'T23:59:59+08:00');
      for (const { id, ...row } of report.rows) {
        const key = date + '|' + id;
        if (!employees.has(id)) continue;
        const prior = priorDaily.get(key);
        daily.push({ key, fields: { ...row, date, due: prior?.due ?? null, overdue: prior?.overdue ?? null } });
      }
    }
    const stillTracked = new Set((previous.focus || []).map(row => row.key));
    const focus = leads.flatMap(lead => {
      const hasPlan = Boolean(lead.nextAt);
      const status = !hasPlan ? '未安排' : lead.nextAt < today ? '逾期' : lead.nextAt === today ? '今日到期' : '已安排';
      const isFocus = ['S', 'A'].includes(lead.grade) || ['逾期', '今日到期'].includes(status);
      if (!isFocus && !stillTracked.has(lead.id)) return [];
      return [{ key: lead.id, fields: {
        name: lead.name, grade: lead.grade || '待分级', stage: lead.stage || '待跟进', owner: lead.owner?.name || '未分派',
        nextStep: lead.nextStep || null, nextAt: hasPlan ? lead.nextAt : null,
        status, focus: isFocus ? '重点客户' : '已移出重点',
      } }];
    });
    return { daily, focus };
  }

  function preview(leads, people, at, state) {
    const history = new Map();
    let latestBackfill;
    function track(date, employee) {
      if (!date || !employee) return;
      if (!history.has(date)) history.set(date, new Set());
      history.get(date).add(employee);
    }
    for (const row of state?.tables.daily || []) {
      const [date, employee] = row.key.split('|');
      track(date, employee);
    }
    for (const lead of leads) for (const event of lead.events || []) {
      if (event.type !== 'follow' || event.revokedAt || !event.recordedBy || !event.occurredAt || !event.recordedAt) continue;
      track(dateFor(event.occurredAt), event.employeeId);
      if (useBackfillBaseline && (!latestBackfill || event.recordedAt > latestBackfill.event.recordedAt)) latestBackfill = { lead, event };
    }
    let previous = state?.tables || {};
    if (!state && latestBackfill) {
      const { lead, event } = latestBackfill;
      const baselineLeads = leads.map(row => row === lead ? { ...lead, events: lead.events.filter(item => item !== event) } : row);
      const baseline = makeRows(baselineLeads, people, at, history, {});
      previous = {
        daily: tablePlan('daily', '人员日报', dailyColumns, baseline.daily, [], ['date', 'name']).rows,
        focus: tablePlan('focus', '重点客户', focusColumns, baseline.focus, [], ['name', 'owner']).rows,
      };
    }
    const rows = makeRows(leads, people, at, history, previous);
    return {
      at, auto: state?.auto || false, baseline: state ? 'local' : latestBackfill ? 'backfill' : 'empty',
      receipt: state?.receipt || null,
      tables: [
        tablePlan('daily', '人员日报', dailyColumns, rows.daily, previous.daily || [], ['date', 'name']),
        tablePlan('focus', '重点客户', focusColumns, rows.focus, previous.focus || [], ['name', 'owner']),
      ],
    };
  }

  function save(state) {
    const temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(temp, file);
  }

  function upload(leads, people, at, state) {
    const plan = preview(leads, people, at, state);
    const changes = plan.tables.flatMap(table => table.rows.filter(row => row.action !== 'same').map(row => ({
      table: table.title, key: row.key, recordId: row.recordId, label: row.label, action: row.action, changes: row.changes,
    })));
    const tables = Object.fromEntries(plan.tables.map(table => {
      const rows = new Map((state?.tables[table.id] || []).map(row => [row.key, row]));
      for (const { key, recordId, fields } of table.rows) rows.set(key, { key, recordId, fields });
      return [table.id, [...rows.values()]];
    }));
    const receipt = changes.length || !state?.receipt ? { at, changes } : state.receipt;
    if (changes.length || !state?.auto) save({ auto: true, tables, receipt });
    return preview(leads, people, at, { auto: true, tables, receipt });
  }

  return {
    preview: (leads, people, at) => preview(leads, people, at, read()),
    start: (leads, people, at) => upload(leads, people, at, read()),
    stop(leads, people, at) {
      const state = read();
      if (state?.auto) save({ ...state, auto: false });
      return preview(leads, people, at, state ? { ...state, auto: false } : null);
    },
    afterSave(leads, people, at) {
      const state = read();
      if (state?.auto) upload(leads, people, at, state);
    },
  };
}
