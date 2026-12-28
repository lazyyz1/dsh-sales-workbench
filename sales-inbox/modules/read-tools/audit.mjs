import { createHash, randomUUID } from 'node:crypto';

export function startAudit(logger, tool) {
  const start = performance.now();
  const requestId = randomUUID();
  return {
    finish(status) {
      const actorRef = this.personId
        ? createHash('sha256').update('sales_read_tool:' + this.personId).digest('hex') : null;
      try {
        const write = logger?.info ?? logger?.log;
        write?.call(logger, { event: 'sales_read_tool', requestId, tool, actorRef,
          scopeLevel: this.scopeLevel ?? null, decision: status === 200 ? 'allow' : status >= 500 ? 'error' : 'deny',
          status, durationMs: Math.round(performance.now() - start), modelCalls: 0 });
      } catch { /* A logging failure must never forward the original error or the request. */ }
    },
  };
}
