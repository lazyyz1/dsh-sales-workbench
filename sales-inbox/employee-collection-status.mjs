import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertActorCurrent, hasAllScope } from './core/authorization.mjs';
import { tableColumns } from './customer-identity-db.mjs';
import { collectionIssues, collectionWindow, defaultCollectionHours, validCollectionHours } from './setup/employee-harness/collection-hours.mjs';
import { businessDayKey, scheduledTimestamp } from './collector/schedule.mjs';

const staleAfter = 2 * 60 * 60 * 1000;
const dailyGraceAfter = 90 * 60 * 1000;
const dailyRecentWindow = 28 * 60 * 60 * 1000;
const count = value => Number.isSafeInteger(value) && value >= 0;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export function collectionFreshness(row, at, fallbackHours = defaultCollectionHours, collectorSettings = null) {
  if (row?.circuitOpen) return { ...row, freshness: 'circuit-open' };
  if (collectorSettings?.mode === 'daily_once') {
    const today = businessDayKey(at);
    const todayDue = scheduledTimestamp(today, collectorSettings.dailyAt || '18:30', 0);
    const lastSuccess = row.lastSuccessAt || 0;
    if (at >= todayDue + dailyGraceAfter) {
      return { ...row, freshness: lastSuccess >= todayDue ? 'fresh' : 'stale' };
    }
    if (lastSuccess >= todayDue || (lastSuccess > 0 && at - lastSuccess <= dailyRecentWindow)) {
      return { ...row, freshness: 'fresh' };
    }
    return { ...row, freshness: 'waiting' };
  }
  const window = collectionWindow(at, row.workHours || fallbackHours);
  const stale = window.working && at - Math.max(window.start, row.lastSuccessAt || 0) > staleAfter;
  return { ...row, freshness: !window.working ? 'off-hours' : stale ? 'stale'
    : row.lastSuccessAt >= window.start ? 'fresh' : 'waiting' };
}

export function createEmployeeCollectionStatus(folder, { now = Date.now, workPulseDevices, isCollectorEnabled = () => true } = {}) {
  const filename = join(folder, 'employee-collection.sqlite');

  const disabled = () => json({ code: 'COLLECTOR_DISABLED', error: '本机企微采集已停用' }, 409);
  async function receive(request, actor) {
    if (!isCollectorEnabled()) return disabled();
    if (!actor.tenant || !actor.employee || !actor.owner || hasAllScope(actor) || actor.owner === 'manager') {
      return json({ error: '请使用公司的销售账号上报' }, 403);
    }
    if (request.method !== 'POST') return json({ error: '操作方式不支持' }, 405);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '上报格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return json({ error: '上报格式有误' }, 400); }
    const success = body?.outcome === 'success';
    if (!['success', 'skipped', 'failed'].includes(body?.outcome) ||
        (success ? body.reason !== '' : !Object.hasOwn(collectionIssues, body.reason)) ||
        !count(body.uploaded) || !count(body.pendingClaim) || !validCollectionHours(body.workHours) ||
        (body.pendingRepair != null && !count(body.pendingRepair)) ||
        (body.evidenceCutoffAt != null && !count(body.evidenceCutoffAt))) {
      return json({ error: '采集状态有误' }, 400);
    }
    if (!isCollectorEnabled()) return disabled();
    const at = now();
    assertActorCurrent(actor);
    const db = new DatabaseSync(filename);
    try {
      db.exec(`PRAGMA busy_timeout = 3000;
        CREATE TABLE IF NOT EXISTS employee_collection (
          tenant TEXT NOT NULL, employee TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
          last_report INTEGER NOT NULL, last_success INTEGER, last_failure TEXT, last_failure_at INTEGER,
          outcome TEXT NOT NULL, uploaded INTEGER NOT NULL, pending INTEGER NOT NULL, hours TEXT NOT NULL,
          PRIMARY KEY (tenant, employee)
        );`);
      const columns = tableColumns(db, 'employee_collection');
      if (!columns.has('evidence_cutoff')) db.exec('ALTER TABLE employee_collection ADD COLUMN evidence_cutoff INTEGER');
      if (!columns.has('pending_repair')) db.exec('ALTER TABLE employee_collection ADD COLUMN pending_repair INTEGER');
      const cutoff = success && !body.pendingClaim && !body.pendingRepair && body.evidenceCutoffAt <= at ? body.evidenceCutoffAt : null;
      db.prepare(`INSERT INTO employee_collection (tenant, employee, owner, name, last_report, last_success, last_failure,
        last_failure_at, outcome, uploaded, pending, hours, evidence_cutoff, pending_repair)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (tenant, employee) DO UPDATE SET owner = excluded.owner, name = excluded.name,
          last_report = excluded.last_report, last_success = coalesce(excluded.last_success, last_success),
          last_failure = coalesce(excluded.last_failure, last_failure),
          last_failure_at = coalesce(excluded.last_failure_at, last_failure_at), outcome = excluded.outcome,
          uploaded = excluded.uploaded, pending = excluded.pending, hours = excluded.hours,
          evidence_cutoff = coalesce(max(evidence_cutoff, excluded.evidence_cutoff), excluded.evidence_cutoff, evidence_cutoff),
          pending_repair = coalesce(excluded.pending_repair, pending_repair)`)
        .run(actor.tenant, actor.employee, actor.owner, actor.name || actor.owner, at, success ? at : null,
          success ? null : body.reason, success ? null : at, body.outcome, body.uploaded, body.pendingClaim, body.workHours,
          cutoff, success || body.pendingRepair ? body.pendingRepair ?? 0 : null);
      return json({ ok: true, recordedAt: at });
    } finally { db.close(); }
  }

  function list(tenant, employees = [], hours = defaultCollectionHours) {
    if (!tenant) return [];
    const rows = new Map(employees.map(person => [person.employeeId, person]));
    if (existsSync(filename)) {
      const db = new DatabaseSync(filename, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout = 3000');
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'employee_collection'").get()) {
          const columns = tableColumns(db, 'employee_collection');
          const stored = db.prepare(`SELECT employee employeeId, owner ownerId, name, last_report lastReportAt,
            last_report lastHeartbeatAt, ${columns.has('evidence_cutoff') ? 'evidence_cutoff' : 'NULL'} evidenceCutoffAt,
            ${columns.has('pending_repair') ? 'pending_repair' : 'NULL'} pendingRepair,
            last_success lastSuccessAt, last_failure lastFailure, last_failure_at lastFailureAt,
            outcome, uploaded, pending pendingClaim, hours workHours FROM employee_collection WHERE tenant = ?`).all(tenant);
          for (const row of stored) {
            const person = rows.get(row.employeeId);
            rows.set(row.employeeId, { ...row, ...person, failureReason: collectionIssues[row.lastFailure] || '' });
          }
        }
      } finally { db.close(); }
    }
    const at = now();
    const pulse = workPulseDevices && Map.groupBy(workPulseDevices(tenant), row => row.personId);
    return [...rows.values()].map(row => collectionFreshness({ tenant, ...row,
      ...(pulse && { workPulse: { devices: pulse.get(row.ownerId) || [] } }) }, at, hours));
  }
  return { receive, list };
}
