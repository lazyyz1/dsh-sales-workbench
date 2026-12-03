import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dates, fail, iso } from './db.mjs';

// Bundled installations export the contract by package name. A source worktree has sibling packages.
const require = createRequire(import.meta.url);
let contractPath;
try {
  contractPath = require.resolve('dsh-boss-board/contract');
} catch (e) {
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
  contractPath = require.resolve('../../../boss-board/contract.mjs');
}
const { verifyDepartmentSnapshotRequest, validateDepartmentSnapshot, validateSnapshotQuery } = await import(
  pathToFileURL(contractPath)
);
export { verifyDepartmentSnapshotRequest };
export function createBossSnapshots({ store, now, analytics, config }) {
  function snapshot(department, query) {
    validateSnapshotQuery(query);
    if (!['work-pulse', 'am', 'production'].includes(department)) fail(404, 'UNKNOWN_BOARD_DEPARTMENT');
    dates(query.from, query.to);
    const accepted = department === 'work-pulse' ? (config.workPulseBoardDepartments ?? ['general']) : [department];
    const asOf = iso(Math.min(now(), Date.parse(query.asOf))),
      t = query.tenantId;
    const v11 = query.schemaRevision === '1.1';
    const members = [];
    let active = 0;
    for (const p of query.personIds) {
      const profile = store.one(
        "SELECT department_id,display_name FROM wp_profiles WHERE tenant_id=? AND person_id=? AND status='active' AND created_at<=?",
        t,
        p,
        asOf,
      );
      if (!profile || !accepted.includes(profile.department_id)) continue;
      const metrics = analytics.measure(t, p, query.from, query.to, { asOf });
      const report = store.one(
        `SELECT id,headline_summary FROM wp_reports WHERE tenant_id=? AND person_id=? AND department_id=? AND
        is_official_daily=1 AND from_date BETWEEN ? AND ? AND withdrawn_at IS NULL AND updated_at<=? ORDER BY from_date DESC LIMIT 1`,
        t,
        p,
        profile.department_id,
        query.from,
        query.to,
        asOf,
      );
      active += metrics.activeSeconds;
      const member = { personId: p, attendance: 'unknown' };
      if (v11)
        Object.assign(member, {
          name: profile.display_name,
          department: profile.department_id,
          attributes: {
            'wp.active_seconds': metrics.activeSeconds,
            'wp.headline': report?.headline_summary.slice(0, 120) ?? '',
            'wp.report_ref': report?.id ?? null,
          },
        });
      members.push(member);
    }
    return validateDepartmentSnapshot(
      {
        schemaVersion: 1,
        ...(v11 && { schemaRevision: '1.1' }),
        department,
        status: 'ok',
        watermark: asOf,
        coverage: { sampleSize: members.length },
        metrics: [{ metricId: 'wp.active_seconds', value: active, unit: '秒' }],
        members,
      },
      department,
      query,
      { allowV11: v11 },
    );
  }
  function verified(department, authorization, body) {
    let tenant;
    try {
      tenant = JSON.parse(body).tenantId;
    } catch {
      fail(401, 'INVALID_SNAPSHOT');
    }
    const cfg =
      config.bossBoard?.tenants?.[tenant] ??
      ((config.bossBoard?.tenantId ?? config.tenantId) === tenant ? config.bossBoard : null);
    if (!cfg) fail(401, 'UNTRUSTED_SNAPSHOT_TENANT');
    const { query } = verifyDepartmentSnapshotRequest({
      authorization,
      body,
      issuer: cfg.issuer,
      audience: cfg.audiences?.[department] ?? cfg.audience,
      tenantId: tenant,
      department,
      keyFor: (kid) => (cfg.publicKeys instanceof Map ? cfg.publicKeys.get(kid) : cfg.publicKeys?.[kid]),
      now,
    });
    return snapshot(department, query);
  }
  return { snapshot, verified };
}
