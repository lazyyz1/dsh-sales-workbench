import { randomUUID } from 'node:crypto';
import { immediate } from '../../store/schema.mjs';

// Both callers supply a fixed local table name. A lease lets another worker recover after a crash.
export function ensureAlertDelivery(db, table) {
  const migrate = () => {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
    for (const [name, type] of Object.entries({
      delivery_status: "TEXT NOT NULL DEFAULT 'pending'", delivery_error: 'TEXT', delivered_at: 'INTEGER',
      delivery_token: 'TEXT', delivery_lease_until: 'INTEGER',
    })) {
      if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS ${table}_delivery ON ${table}(delivery_status,delivery_lease_until)`);
  };
  if (db.isTransaction) migrate();
  else immediate(db, migrate);
}

export function createAlertDelivery(db, table, { onAlert, loadAlert, now }) {
  const eligible = "delivery_status IN ('pending','failed') AND (delivery_lease_until IS NULL OR delivery_lease_until<=?)";
  const pending = db.prepare(`SELECT id FROM ${table} WHERE ${eligible}`);
  const claim = db.prepare(`UPDATE ${table} SET delivery_token=?, delivery_lease_until=? WHERE id=? AND ${eligible}`);
  const finish = db.prepare(`UPDATE ${table} SET delivery_status=?, delivery_error=?, delivered_at=?,
    delivery_token=NULL, delivery_lease_until=NULL WHERE id=? AND delivery_token=?`);
  const running = new Map();
  function deliver(id) {
    if (!onAlert || running.has(id)) return running.get(id);
    const token = randomUUID(), at = now();
    if (!claim.run(token, at + 300000, id, at).changes) return;
    const work = Promise.resolve().then(() => onAlert(loadAlert(id)))
      .then(() => finish.run('sent', null, now(), id, token),
        error => finish.run('failed', String(error?.message ?? error).slice(0, 512), null, id, token))
      .catch(error => process.emitWarning(error))
      .finally(() => running.delete(id));
    running.set(id, work);
    return work;
  }
  async function retryPendingAlerts() {
    for (const { id } of pending.all(now())) deliver(id);
    await Promise.all(running.values());
  }
  return { deliver, retryPendingAlerts };
}
