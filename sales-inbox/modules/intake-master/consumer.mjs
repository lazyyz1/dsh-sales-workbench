import { types } from 'node:util';
import { validateIntakeEvent, weComCustomerId } from '../shared/contracts.mjs';
import { immediate } from './schema.mjs';

export function ensureConsumerSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intake_consumer_state (
      source_key TEXT PRIMARY KEY,
      instance_epoch TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS intake_consumed_events (
      event_key TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      corp_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      consumed_at TEXT NOT NULL
    );
  `);
}

const localCardOnly = Object.freeze({ writeBitable: false, sendGroupNotice: false });

// fetchEvents(cursor) follows store.listEventsSince. applyEvent must write synchronously
// on this db connection and leave both Feishu publications to the authoritative publisher.
export function createIntakeEventConsumer({ db, sourceKey = 'default', fetchEvents, applyEvent, now = Date.now }) {
  if (typeof applyEvent !== 'function' || types.isAsyncFunction(applyEvent)) {
    throw new TypeError('applyEvent must be synchronous');
  }
  ensureConsumerSchema(db);
  const stamp = () => new Date(now()).toISOString();
  db.prepare(`INSERT INTO intake_consumer_state(source_key,instance_epoch,updated_at) VALUES (?,'',?)
    ON CONFLICT(source_key) DO NOTHING`).run(sourceKey, stamp());
  const read = db.prepare('SELECT * FROM intake_consumer_state WHERE source_key=?');
  const state = () => read.get(sourceKey);
  const update = db.prepare('UPDATE intake_consumer_state SET instance_epoch=?, last_seq=?, updated_at=? WHERE source_key=?');
  const seen = db.prepare('SELECT 1 FROM intake_consumed_events WHERE event_key=?');
  const record = db.prepare(`INSERT INTO intake_consumed_events(event_key,seq,corp_id,customer_id,consumed_at)
    VALUES (?,?,?,?,?)`);

  function resetCursor(instanceEpoch) {
    return immediate(db, () => {
      update.run(instanceEpoch ?? state().instance_epoch, 0, stamp(), sourceKey);
      return state();
    });
  }

  // A different worker or a manual reset may move the cursor while the fetch is in flight.
  function matches(epoch, seq) {
    const current = state();
    return current.instance_epoch === epoch && current.last_seq === seq;
  }

  async function syncOnce() {
    for (;;) {
      const { instance_epoch, last_seq } = state();
      const { instanceEpoch, watermark, events } = await fetchEvents(last_seq);
      if (typeof instanceEpoch !== 'string' || !instanceEpoch.trim() ||
          !Number.isSafeInteger(watermark) || watermark < 0 || !Array.isArray(events)) {
        throw new Error('Invalid intake event page');
      }
      if (instanceEpoch !== instance_epoch || watermark < last_seq) {
        const reset = immediate(db, () => {
          if (!matches(instance_epoch, last_seq)) return false;
          update.run(instanceEpoch, 0, stamp(), sourceKey);
          return true;
        });
        // A page already fetched from zero can be used with the new epoch.
        if (!reset || last_seq !== 0) continue;
      }
      let cursor = last_seq;
      for (const event of events) {
        if (!validateIntakeEvent(event) || event.customerId !== weComCustomerId(event.corpId, event.externalId) ||
            event.seq <= cursor || event.seq > watermark) throw new Error('Invalid intake event or sequence');
        const { seq, eventKey, corpId, customerId } = event;
        const advanced = immediate(db, () => {
          if (!matches(instanceEpoch, cursor)) return false;
          const at = stamp();
          if (!seen.get(eventKey)) {
            const result = applyEvent(event, localCardOnly);
            if (typeof result?.then === 'function') throw new TypeError('applyEvent returned a Promise');
            record.run(eventKey, seq, corpId, customerId, at);
          }
          update.run(instanceEpoch, seq, at, sourceKey);
          return true;
        });
        if (!advanced) break;
        cursor = seq;
      }
      if (!matches(instanceEpoch, cursor)) continue;
      if (cursor === watermark) return state();
      if (!events.length) throw new Error('Empty intake event page below watermark');
    }
  }

  return { syncOnce, state, resetCursor };
}
