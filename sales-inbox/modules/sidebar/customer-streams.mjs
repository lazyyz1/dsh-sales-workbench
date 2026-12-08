import { activeStreamsFor } from '../auth/active-streams.mjs';

export function withCustomerStreamAbort(storage, syncCustomer) {
  const streams = activeStreamsFor(storage);
  return (before, after, previous = { ownerId: before?.owner?.id, removed: before?.wecom?.removed }) => {
    const next = syncCustomer(before, after, previous);
    // owner_id 来自写入前的行，旧调用方也可能原地修改 owner。
    if (before && (!next || (previous.ownerId ?? null) !== (next.owner?.id ?? null) || (!previous.removed && next.wecom?.removed))) {
      const customerId = before.id;
      storage.afterCommit(() => streams.abort({ customerId }, 'CUSTOMER_ACCESS_REVOKED'));
    }
    return next;
  };
}
