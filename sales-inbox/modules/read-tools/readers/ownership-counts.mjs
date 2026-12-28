import { dateInTimezone } from '../../../business-clock.mjs';
import { collectSalesBoardV2Signals } from '../../../platform/boss-board-v2-signals.mjs';
import { forbidden } from '../scope.mjs';

export function readOwnershipCounts({ context, args, deps }) {
  if (context.scopeLevel !== 'ALL') {
    if (args.categories?.includes('ownershipAndIntake')) throw forbidden();
    return undefined;
  }
  const { asOf, tenantKey, profile, allowedPersonIds } = context;
  const at = Date.parse(asOf);
  // Same window as the board's today view. The observer selects the acquisition-only
  // path, skipping all evidence, customer pipeline and alert projections.
  const signals = collectSalesBoardV2Signals({
    storage:deps.storage, accounts:deps.accounts, configuredCorps:deps.configuredCorps(),
    tenantKey, profile, at, dates:[dateInTimezone(at, profile.timezone)],
    allowedPersonIds, scoped:id => allowedPersonIds.has(id),
    fullDirectory:true, companyRollup:true, reviewAllowed:false, onCohortWinner() {},
  });
  if (!signals) return null;
  const { takeoverHeld, unclaimedHeld, conflictHeld, pending } = signals.acquisitions;
  return { takeoverHeld, unclaimedHeld, conflictHeld, pendingAcquisitions:pending };
}
