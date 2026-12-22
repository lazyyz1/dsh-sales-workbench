import { readFileSync } from 'node:fs';

// Deployment-owned inputs only, never accepted from a salesperson's request.
// A missing/invalid historical index suspends external creation, not local intake.
export function archivePolicy({ env, cloud, requireHistory, tenant, target, now }) {
  const path = env.DSH_SALES_ARCHIVE_HISTORY_FILE;
  // The cutover is explicit. A missing or unreadable legacy tree alone must
  // never switch off duplicate detection or cause an all-customer backfill.
  const scope = env.DSH_SALES_ARCHIVE_ACTIVE_SCOPE;
  const activeOnly = scope !== undefined;
  const [company, space, root, since, extra] = String(scope ?? '').split('|');
  const validScope = !!company && !!space && !!root && extra === undefined &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?(Z|[+-]\d\d:\d\d)$/.test(since) && Number.isFinite(Date.parse(since));
  const required = !!path || cloud && requireHistory;
  const start = now();
  let history;
  if (path && !activeOnly) {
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
    if (activeOnly) {
      if (path || !validScope) return '现行档案配置有冲突或缺少提交起始时间，已暂停飞书建档';
      return company===tenant() && space===current?.space && root===current?.rootNode ?
        '' : '现行档案的公司、空间或根目录不匹配，已暂停写入';
    }
    if (!required) return '';
    if (!history) return '历史档案索引未就绪，已暂停飞书建档';
    if (history.tenant!==tenant() || history.space!==current?.space || history.rootNode!==current.rootNode)
      return '公司或根目录已变化，请重新核对历史档案';
    return '';
  }
  return {
    activeOnly,
    since:activeOnly ? (validScope ? Date.parse(since) : start) : history ? Date.parse(history.since) : required ? start : -Infinity,
    issue,
    historyFor(current) {
      if (issue(current)) throw Object.assign(new Error(issue(current)),{status:409});
      return activeOnly ? null : history;
    },
    allowed:id=>!issue() && (!allowed || allowed.has(id)),
    pilot:!!allowed,
  };
}
