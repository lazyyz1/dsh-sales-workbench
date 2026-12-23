import { createExternalSigner, isMediaHotDisabled, mediaOrigin, grantPath, revokePath, logoutPath } from './external-proof.mjs';

const statuses = new Set(['applied', 'ignored_stale_epoch', 'already_converged', 'ignored_stale_grant']);

// The Core lease has one owner. A crash after delivery replays the same bytes
// with a new short-lived signature. SQLite is never held across network I/O.
export function createExternalDelivery({ storage, env, now = Date.now, fetchImpl = fetch, alert, reconcile }) {
  const origin = mediaOrigin(env.OFFICE_MEDIA_ORIGIN);
  const issue = createExternalSigner(env, 'event');
  const query = (sql, ...args) => storage.transaction(() => storage.read(db => db.prepare(sql).run(...args)));
  let timer, pending, stopping = false;
  function notify(detail) {
    // A broken monitoring hook must not stop the delivery loop.
    Promise.resolve().then(() => alert?.(detail)).catch(() => {});
  }
  async function deliver(row) {
    const event = JSON.parse(row.payload);
    const path = event.eventType === 'office.employment-revoked' ? revokePath :
      event.eventType === 'office.session-revoked' ? logoutPath : grantPath;
    let failure = 'unavailable';
    try {
      const result = await fetchImpl(origin + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500), body: row.payload,
        headers: { 'content-type': 'application/json', 'x-office-assertion': issue(path, row.payload) },
      });
      failure = 'http-' + result.status;
      const receipt = await result.json();
      if (result.status === 200 && receipt.eventId === row.event_id && receipt.employmentEpoch === event.employmentEpoch &&
          statuses.has(receipt.status)) {
        const { eventId, employmentEpoch, status } = receipt;
        const summary = { eventId, employmentEpoch, status };
        for (const field of ['revokedSessions','cancelledJobs','invalidatedGrants']) {
          if (Number.isSafeInteger(receipt[field])) summary[field] = receipt[field];
        }
        query(`UPDATE office_external_outbox SET receipt=?,delivered_at=?,attempts=attempts+1,last_error=NULL
          WHERE event_id=? AND receipt IS NULL`, JSON.stringify(summary), now(), row.event_id);
        return;
      }
      if (['EVENT_CONFLICT','GRANT_CONFLICT','EPOCH_REVOKED'].includes(receipt?.error)) failure = receipt.error;
    } catch { /* Never log request material or upstream errors. */ }
    const attempts = row.attempts + 1;
    // Semantic conflicts need operator review. A manual replay can release the hold.
    const conflict = failure.endsWith('CONFLICT') || failure === 'EPOCH_REVOKED';
    const retryAt = conflict ? Number.MAX_SAFE_INTEGER : now() + Math.min(300000, 1000 * 2 ** Math.min(9, attempts - 1));
    query('UPDATE office_external_outbox SET attempts=?,retry_at=?,last_error=? WHERE event_id=? AND receipt IS NULL',
      attempts, retryAt, failure, row.event_id);
    if (attempts >= 3 || conflict) notify({ eventId: row.event_id, attempts, failure });
  }
  async function drain() {
    reconcile?.();
    const rows = storage.read(db => db.prepare(`SELECT * FROM office_external_outbox
      WHERE receipt IS NULL AND retry_at<=? ORDER BY retry_at,rowid LIMIT 24`).all(now()));
    for (const row of rows) {
      if (stopping || isMediaHotDisabled(env, now)) break;
      await deliver(row);
    }
  }
  function tick() {
    if (stopping || isMediaHotDisabled(env, now)) return;
    return pending ??= drain().finally(() => { pending = null; });
  }
  return {
    tick,
    replay(eventId) {
      return query('UPDATE office_external_outbox SET retry_at=0 WHERE event_id=? AND receipt IS NULL', eventId).changes;
    },
    start() {
      stopping = false;
      timer ??= setInterval(() => tick()?.catch(() => notify({ failure: 'delivery' })), 1000);
      timer.unref();
    },
    stop() {
      stopping = true;
      clearInterval(timer);
      timer = undefined;
      return pending;
    },
  };
}
