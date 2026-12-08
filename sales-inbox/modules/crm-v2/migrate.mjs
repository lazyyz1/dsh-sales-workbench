// crmV2 存量迁移：给还没有 crmV2 的客户卡补上新 3 维状态。
// - 默认试运行：只算不写，返回报告；
// - 正式运行：一个事务内写完全部客户并登记 crm-v2-v1，任何一张卡出错整体回滚；
// - 重复运行安全：已有 crmV2 的卡跳过（除非标了 needsResync），已登记过迁移直接返回。
// 报告里只放客户编号、负责人编号和标记，不放客户姓名或聊天内容。
import { dateInTimezone } from '../../business-clock.mjs';
import { legacyToCrmV2 } from './legacy-mapping.mjs';
import { appendAudit, crmV2MigrationName } from './sync.mjs';

const tally = (map, key) => { map[key] = (map[key] || 0) + 1; };

export function crmV2CompletedAt(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workbench_migrations'").get()) return null;
  return db.prepare('SELECT completed_at FROM workbench_migrations WHERE name=?').get(crmV2MigrationName)?.completed_at ?? null;
}

/**
 * @param {object} deps
 * @param {object} deps.storage 工作台存储
 * @param {(id: string) => object} deps.contextFor 给定客户编号，返回 legacyToCrmV2 需要的输入（lead 必填，其余可缺省）
 * @param {() => number} [deps.now]
 */
export function createCrmV2Migration({ storage, contextFor, now = Date.now }) {
  const applied = () => storage.read(crmV2CompletedAt);

  function plan(rows, today) {
    const results = [];
    const report = { total: rows.length, toWrite: 0, skipped: 0, resync: 0, contextFallback: 0,
      stages: {}, grades: {}, notes: {}, suggestions: {}, restricted: 0, customers: [] };
    for (const row of rows) {
      const current = row.body?.crmV2;
      if (current && !current.needsResync) { report.skipped++; continue; }
      if (current?.needsResync) report.resync++;
      let input, fallback = false;
      try {
        input = contextFor(row.id);
        if (!input?.lead) throw new Error('missing lead');
      } catch {
        // 取不到评级、成交或聊天上下文时，按客户卡本身迁移并在报告里标出来，之后由巡检补算
        input = { lead: row.body };
        fallback = true;
        report.contextFallback++;
      }
      const { crmV2, notes } = legacyToCrmV2({ ...input, lead: input.lead, today });
      if (fallback) notes.push('context_unavailable');
      report.toWrite++;
      tally(report.stages, crmV2.stage);
      tally(report.grades, crmV2.sabcGrade);
      if (crmV2.contactRestricted) report.restricted++;
      if (crmV2.aiPendingSuggestion) tally(report.suggestions, crmV2.aiPendingSuggestion.type);
      for (const note of notes) tally(report.notes, note);
      if (notes.length) report.customers.push({ id: row.id, ownerId: row.owner_id ?? null, stage: crmV2.stage, notes });
      results.push({ id: row.id, version: row.version, crmV2, notes, previousAudit: current?.audit });
    }
    return { results, report };
  }

  /**
   * @param {{ apply?: boolean, force?: boolean }} [options] apply=false 为试运行；force 在已登记后仍补算未迁移的卡
   */
  function run({ apply = false, force = false } = {}) {
    if (storage.readOnly && (apply || !storage.previewOnly)) throw Object.assign(new Error('工作台为只读模式，不能迁移'), { status: 503 });
    const time = now();
    const at = new Date(time).toISOString();
    const today = dateInTimezone(time);
    const completedAt = applied();
    if (completedAt && !force) return { alreadyApplied: true, completedAt, applied: false };
    if (!apply) {
      const { report } = plan(storage.listCustomers(), today);
      return { alreadyApplied: Boolean(completedAt), applied: false, at, report };
    }
    return storage.transaction(() => {
      // 事务内重新读取，避免试运行之后到正式写入之间的变更被覆盖
      const { results, report } = plan(storage.listCustomers(), today);
      for (const { id, version, crmV2, notes, previousAudit } of results) {
        const entry = { at, source: 'migration', changes: {}, ...(notes.length && { notes }) };
        const audit = appendAudit({ audit: previousAudit }, entry);
        storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...crmV2, audit } }), { expectedVersion: version });
      }
      storage.read(db => db.prepare('INSERT OR REPLACE INTO workbench_migrations VALUES (?, ?)').run(crmV2MigrationName, at));
      return { alreadyApplied: Boolean(completedAt), applied: true, at, report };
    });
  }

  return { run, applied };
}
