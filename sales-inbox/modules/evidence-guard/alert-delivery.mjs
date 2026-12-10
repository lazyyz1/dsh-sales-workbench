import { randomUUID } from 'node:crypto';
import { immediate } from '../../store/schema.mjs';

// Both callers supply a fixed local table name. A lease lets another worker recover after a crash.
export function ensureAlertDelivery(db, table) {
  const migrate = () => {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
    for (const [name, type] of Object.entries({
      delivery_status: "TEXT NOT NULL DEFAULT 'pending'", delivery_error: 'TEXT', delivered_at: 'INTEGER',
      delivery_token: 'TEXT', delivery_lease_until: 'INTEGER',
      delivery_message_id: 'TEXT', delivery_attempts: 'INTEGER NOT NULL DEFAULT 0', next_retry_at: 'INTEGER NOT NULL DEFAULT 0',
    })) {
      if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    if (!columns.has('delivery_status') || !columns.has('delivery_message_id')) {
      const history = table === 'redline_alerts' ? "status <> 'open' OR coalesce(card_message_id,'') <> ''"
        : (!columns.has('delivery_status') ? '1' : "coalesce(delivery_message_id,'') <> ''");
      db.exec(`UPDATE ${table} SET delivery_status='sent', delivery_token=NULL, delivery_lease_until=NULL
        WHERE ${history}`);
      if (table === 'redline_alerts') db.exec(`UPDATE redline_alerts SET delivery_message_id=card_message_id
        WHERE delivery_message_id IS NULL AND coalesce(card_message_id,'') <> ''`);
    }
    if (table === 'redline_alerts') {
      db.exec(`CREATE TABLE IF NOT EXISTS redline_alert_cards (
        alert_id TEXT NOT NULL REFERENCES redline_alerts(id),
        open_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        PRIMARY KEY(alert_id,open_id)
      )`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS ${table}_retry ON ${table}(delivery_status,next_retry_at)`);
  };
  if (db.isTransaction) migrate();
  else immediate(db, migrate);
}

export function createAlertDelivery(db, table, { onAlert, loadAlert, now }) {
  const redline = table === 'redline_alerts';
  const sendable = "delivery_status IN ('pending','failed') AND coalesce(delivery_message_id,'')=''" +
    (redline ? ` AND status='open' AND (coalesce(card_message_id,'')='' OR EXISTS
      (SELECT 1 FROM redline_alert_cards WHERE alert_id=redline_alerts.id))` : '');
  const eligible = sendable + ' AND next_retry_at<=? AND (delivery_lease_until IS NULL OR delivery_lease_until<=?)';
  const pending = db.prepare(`SELECT id FROM ${table} WHERE ${eligible}`);
  const claim = db.prepare(`UPDATE ${table} SET delivery_token=?, delivery_lease_until=? WHERE id=? AND ${eligible}
    RETURNING delivery_attempts`);
  const stillClaimed = db.prepare(`SELECT 1 FROM ${table} WHERE id=? AND delivery_token=? AND ${sendable}`);
  const sent = db.prepare(`UPDATE ${table} SET delivery_status='sent',delivery_error=NULL,delivered_at=?,
    delivery_token=NULL,delivery_lease_until=NULL,next_retry_at=0,delivery_message_id=?
    ${redline ? ",card_message_id=coalesce(nullif(card_message_id,''),?)" : ''} WHERE id=? AND delivery_token=?`);
  const failed = db.prepare(`UPDATE ${table} SET delivery_status='failed',delivery_attempts=delivery_attempts+1,
    delivery_error=?,next_retry_at=?,delivery_token=NULL,delivery_lease_until=NULL WHERE id=? AND delivery_token=?`);
  const running = new Map();
  function deliver(id, at = now()) {
    if (db.isTransaction || !onAlert || running.has(id)) return running.get(id);
    const token = randomUUID();
    const row = claim.get(token, at + 300000, id, at, at);
    if (!row) return;
    const work = Promise.resolve().then(async () => {
      if (!stillClaimed.get(id, token)) return;
      let messageId;
      try {
        const receipt = await onAlert(loadAlert(id));
        const value = typeof receipt === 'string' ? receipt : receipt?.messageId;
        messageId = typeof value === 'string' && value.trim() ? value.trim() : null;
        if (redline && !messageId) throw new Error('Missing delivery messageId');
      } catch (error) {
        const delay = Math.min(30_000 * 2 ** row.delivery_attempts, 3_600_000);
        failed.run(String(error?.message ?? error).slice(0, 512), now() + delay, id, token);
        return;
      }
      sent.run(now(), messageId, ...(redline ? [messageId] : []), id, token);
    })
      .catch(error => process.emitWarning(error))
      .finally(() => running.delete(id));
    running.set(id, work);
    return work;
  }
  async function retryPendingAlerts(at = now()) {
    if (db.isTransaction || !onAlert) return;
    for (const { id } of pending.all(at, at)) deliver(id, at);
    await Promise.all(running.values());
  }
  return { deliver, retryPendingAlerts };
}

export function startAlertDeliveryLoop({ services, intervalMs = 30_000, now = Date.now,
  onError = error => process.emitWarning(error), clock = globalThis }) {
  let stopped = false, running;
  function tick() {
    if (stopped || running) return;
    running = Promise.allSettled(services.map(async service => {
      try { await service.drainPendingScans?.(); }
      catch (error) { onError(error); }
      await service.retryPendingAlerts?.(now());
    }))
      .then(results => {
        for (const result of results) if (result.status === 'rejected') onError(result.reason);
      }).finally(() => { running = undefined; });
  }
  tick();
  const timer = clock.setInterval(tick, intervalMs);
  timer?.unref?.();
  return {
    health: () => ({ running: !stopped, inFlight: Number(Boolean(running)) }),
    stop() {
      if (!stopped) clock.clearInterval(timer);
      stopped = true;
      return running;
    },
  };
}
