import { readFileSync } from 'node:fs';

// Deployment-owned inputs only, never accepted from a salesperson's request.
// A missing/invalid historical index suspends external creation, not local intake.
export function archivePolicy({ env, cloud, requireHistory, tenant, target, now }) {
  const path = env.DSH_SALES_ARCHIVE_HISTORY_FILE;
  const required = !!path || cloud && requireHistory;
  const start = now();
  let history;
  if (path) {
    try {
      const data = JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
      const entries = Object.values(data.records);
      if (data.schema===1 && data.tenant && data.rootNode && data.space && data.oldRoot && data.oldRoot!==data.rootNode &&
          data.count>0 && entries.filter(r=>r.binding).length===data.count &&
          entries.every(r=>r.review || r.binding?.documentId && r.binding.nodeToken && r.binding.parent &&
            r.binding.ledger?.anchors?.length && r.binding.space===data.space) &&
          Number.isFinite(Date.parse(data.since))) history=data;
    } catch { /* report a redacted status instead of failing Core startup */ }
  }
  const pilot = env.DSH_SALES_ARCHIVE_PILOT;
  const allowed = pilot == null ? null : new Set(pilot.split(',').map(id=>id.trim()).filter(Boolean));
  function issue(current = target()) {
    if (!required) return '';
    if (!history) return '历史档案索引未就绪，已暂停飞书建档';
    if (history.tenant!==tenant() || history.space!==current?.space || history.rootNode!==current.rootNode)
      return '公司或根目录已变化，请重新核对历史档案';
    return '';
  }
  return {
    since:history ? Date.parse(history.since) : required ? start : -Infinity,
    issue,
    historyFor(current) {
      if (issue(current)) throw Object.assign(new Error(issue(current)),{status:409});
      return history;
    },
    allowed:id=>!issue() && (!allowed || allowed.has(id)),
    pilot:!!allowed,
  };
}
