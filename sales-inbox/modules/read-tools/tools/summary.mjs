import { dailyWindow } from '../../../daily-metrics.mjs';
import { can } from '../../../platform/authorization.mjs';
import { boardWindow, salesBoardProjection } from '../../../platform/boss-board.mjs';
import { collectSalesBoardV2Signals } from '../../../platform/boss-board-v2-signals.mjs';

// F1 owns the transaction and pins all storage reads to this connection.
export function execute({ db, context, args, deps }) {
  const { profile, allowedPersonIds, tenantKey, canReviewOwner } = context;
  const at = Date.parse(context.asOf);
  const { from, to, dates } = boardWindow(at, args.range, profile.timezone);
  const businessWindows = dates.map(date => {
    const { start, end } = dailyWindow(date, profile);
    return { date, start, end };
  });
  const period = { from, to, businessWindows };
  if (!deps.daily?.aggregate || !deps.configuredCorps) return { period };

  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  const scoped = id => allowedPersonIds.has(id);
  const company = context.scopeLevel === 'ALL';
  const reviewAllowed = can(context.actor, 'quality:review');
  const v2Signals = collectSalesBoardV2Signals({
    storage: deps.storage, tenantKey, at, dates, profile, accounts: deps.accounts,
    configuredCorps: deps.configuredCorps(), allowedPersonIds, scoped, reviewAllowed, canReviewOwner,
    customerFactsCompact: deps.customerFactsCompact,
    fullDirectory: company && context.fullDirectory, companyRollup: company && context.companyRollup,
  });
  if (!v2Signals) return { period };

  // Use the same daily rows for the funnel and per-person sales. Omit the
  // separate reviewRows query used solely for yesterday's missing-report alerts.
  const daily = deps.daily.aggregate(dates, scoped, false, at);
  const board = salesBoardProjection({
    daily: { aggregate: () => daily }, v2Signals, allowedPersonIds, profile, reviewAllowed,
    at, dates, scoped, radar: null, quality: () => [], customerDetails: false,
  });
  const salesByPerson = new Map();
  if (args.groupBy === 'sales') {
    for (const { preview } of daily.reports) {
      for (const row of preview.rows) {
        if (scoped(row.id)) salesByPerson.set(row.id, (salesByPerson.get(row.id) ?? 0) + row.sales);
      }
    }
  }
  return { period, board, salesByPerson, tables };
}
