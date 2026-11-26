import { randomUUID } from 'node:crypto';

export function createOutbox(storage, { now = Date.now } = {}) {
  const write = operation => storage.transaction(() => storage.read(operation));
  function init() {
    write(db => db.exec(`
      CREATE TABLE IF NOT EXISTS platform_outbox (
        id TEXT PRIMARY KEY, plugin TEXT NOT NULL, topic TEXT NOT NULL, dedupe_key TEXT NOT NULL,
        payload TEXT NOT NULL CHECK (json_valid(payload)), created_at INTEGER NOT NULL, UNIQUE (plugin, topic, dedupe_key)
      );
      CREATE TABLE IF NOT EXISTS platform_outbox_deliveries (
        event_id TEXT NOT NULL REFERENCES platform_outbox(id), subscriber TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, delivered_at INTEGER,
        PRIMARY KEY (event_id, subscriber)
      );
      CREATE INDEX IF NOT EXISTS platform_outbox_pending ON platform_outbox_deliveries (next_at)
        WHERE delivered_at IS NULL;`));
  }
  function publish(plugin, topic, dedupeKey, payload, subscribers) {
    if (typeof dedupeKey !== 'string' || !dedupeKey) throw new TypeError('Outbox requires a deduplication key');
    const encoded = JSON.stringify(payload);
    return write(db => {
      db.prepare('INSERT INTO platform_outbox VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(plugin, topic, dedupe_key) DO NOTHING')
        .run(randomUUID(), plugin, topic, dedupeKey, encoded, now());
      const event = db.prepare('SELECT id, payload FROM platform_outbox WHERE plugin = ? AND topic = ? AND dedupe_key = ?')
        .get(plugin, topic, dedupeKey);
      if (event.payload !== encoded) throw new Error('Outbox deduplication key already refers to a different payload');
      for (const subscriber of subscribers) db.prepare('INSERT OR IGNORE INTO platform_outbox_deliveries (event_id, subscriber) VALUES (?, ?)')
        .run(event.id, subscriber);
      return event.id;
    });
  }
  let draining;
  function drain(resolveSubscriber, stopped = () => false) {
    return draining ??= (async () => {
      const pending = storage.read(db => db.prepare(`SELECT e.*, d.subscriber, d.attempts
        FROM platform_outbox_deliveries d JOIN platform_outbox e ON e.id = d.event_id
        WHERE d.delivered_at IS NULL AND d.next_at <= ? ORDER BY d.next_at, e.rowid LIMIT 100`).all(now()));
      for (const row of pending) {
        if (stopped()) break;
        const handler = resolveSubscriber(row.subscriber, row.topic);
        if (!handler) continue;
        try {
          // Consumers use the stable event ID to deduplicate external side effects.
          await handler({ id: row.id, topic: row.topic, payload: JSON.parse(row.payload), createdAt: row.created_at });
          write(db => db.prepare('UPDATE platform_outbox_deliveries SET delivered_at = ? WHERE event_id = ? AND subscriber = ?')
            .run(now(), row.id, row.subscriber));
        } catch {
          write(db => db.prepare('UPDATE platform_outbox_deliveries SET attempts = attempts + 1, next_at = ? WHERE event_id = ? AND subscriber = ?')
            .run(now() + Math.min(300000, 1000 * 2 ** Math.min(10, row.attempts)), row.id, row.subscriber));
        }
      }
    })().finally(() => { draining = undefined; });
  }
  function replay(eventId, subscriber) {
    return write(db => db.prepare(`UPDATE platform_outbox_deliveries SET next_at = 0
      WHERE event_id = ? AND subscriber = ? AND delivered_at IS NULL`).run(eventId, subscriber).changes);
  }
  return { init, publish, drain, replay };
}
