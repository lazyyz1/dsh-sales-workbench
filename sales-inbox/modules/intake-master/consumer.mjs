import { types } from 'node:util';
import { INTAKE_EVENT_TYPES, validateIntakeEvent, weComCustomerId } from '../shared/contracts.mjs';
import { immediate, prefixHash } from './schema.mjs';

export function ensureConsumerSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intake_consumer_state (
      source_key TEXT PRIMARY KEY,
      instance_epoch TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      last_event_key TEXT NOT NULL DEFAULT '',
      last_prefix_hash TEXT NOT NULL DEFAULT '',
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
  const columns = new Set(db.prepare('PRAGMA table_info(intake_consumer_state)').all().map(row => row.name));
  if (!columns.has('last_event_key') || !columns.has('last_prefix_hash')) {
    for (const column of ['last_event_key', 'last_prefix_hash']) {
      if (!columns.has(column)) db.exec(`ALTER TABLE intake_consumer_state ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }
    // Establish a verified prefix by replaying the retained event-key receipts.
    db.exec("UPDATE intake_consumer_state SET last_seq=0,last_event_key='',last_prefix_hash=''");
  }
}

const localCardOnly = Object.freeze({ writeBitable: false, sendGroupNotice: false });

// applyEvent must write synchronously
// on this db connection and leave both Feishu publications to the authoritative publisher.
function requireSync(applyEvent) {
  if (typeof applyEvent !== 'function' || types.isAsyncFunction(applyEvent)) {
    throw new TypeError('applyEvent must be synchronous');
  }
}

export function createIntakeEventConsumer(options) {
  requireSync(options.applyEvent);
  const consumer = createIntakeConsumer(options);
  return { ...consumer, syncOnce: () => consumer.pollOnce({
    applyEvent: (event, db) => options.applyEvent(event, localCardOnly, db),
  }) };
}

export function createIntakeConsumer({ db, sourceKey = 'default', fetchEvents, limit = 200, now = Date.now,
  readDb = work => work(db), runTransaction = work => immediate(db, () => work(db)) }) {
  const stamp = () => new Date(now()).toISOString();
  runTransaction(tx => {
    ensureConsumerSchema(tx);
    tx.prepare(`INSERT INTO intake_consumer_state(source_key,instance_epoch,updated_at) VALUES (?,'',?)
      ON CONFLICT(source_key) DO NOTHING`).run(sourceKey, stamp());
  });
  const readState = tx => tx.prepare('SELECT * FROM intake_consumer_state WHERE source_key=?').get(sourceKey);
  const state = () => readDb(readState);
  const update = (tx, epoch, seq, key, hash) => tx.prepare(`UPDATE intake_consumer_state SET instance_epoch=?,
    last_seq=?, last_event_key=?, last_prefix_hash=?, updated_at=? WHERE source_key=?`)
    .run(epoch, seq, key, hash, stamp(), sourceKey);

  function resetCursor(instanceEpoch) {
    return runTransaction(tx => {
      update(tx, instanceEpoch ?? readState(tx).instance_epoch, 0, '', '');
      return readState(tx);
    });
  }

  // A different worker or a manual reset may move the cursor while the fetch is in flight.
  function matches(epoch, seq, key, hash, tx) {
    const current = tx ? readState(tx) : state();
    return current.instance_epoch === epoch && current.last_seq === seq && current.last_event_key === key && current.last_prefix_hash === hash;
  }

  async function pollOnce({ applyEvent }) {
    requireSync(applyEvent);
    for (;;) {
      const { instance_epoch, last_seq, last_event_key, last_prefix_hash } = state();
      const { instanceEpoch, watermark, checkpointEventKey, checkpointPrefixHash, events } = await fetchEvents({
        afterSeq: last_seq, checkpointSeq: last_seq, limit, includeProfileUpdates: true,
      });
      if (typeof instanceEpoch !== 'string' || !instanceEpoch.trim() ||
          !Number.isSafeInteger(watermark) || watermark < 0 || !Array.isArray(events)) {
        throw new Error('Invalid intake event page');
      }
      if (instanceEpoch !== instance_epoch || watermark < last_seq ||
          (last_seq > 0 && (!last_prefix_hash || (checkpointPrefixHash && checkpointPrefixHash !== last_prefix_hash))) ||
          (last_seq > 0 && last_event_key && checkpointEventKey !== undefined && checkpointEventKey !== last_event_key)) {
        const reset = runTransaction(tx => {
          if (!matches(instance_epoch, last_seq, last_event_key, last_prefix_hash, tx)) return false;
          update(tx, instanceEpoch, 0, '', '');
          return true;
        });
        // A page already fetched from zero can be used with the new epoch.
        if (!reset || last_seq !== 0) continue;
      }
      let cursor = last_seq, cursorKey = last_event_key, cursorHash = last_prefix_hash;
      for (const raw of events) {
        if (!validateIntakeEvent(raw, { allowUnknownMetadata: true }) || raw.seq <= cursor || raw.seq > watermark) throw new Error('Invalid intake event or sequence');
        const { seq, eventKey, corpId, externalId } = raw;
        const customerId = weComCustomerId(corpId, externalId);
        if (Object.hasOwn(raw, 'customerId') && raw.customerId !== customerId) throw new Error('Invalid intake event customerId');
        const event = { ...raw, customerId };
        const nextHash = raw.prefixHash || prefixHash(cursorHash, seq, eventKey);
        const advanced = runTransaction(tx => {
          if (!matches(instanceEpoch, cursor, cursorKey, cursorHash, tx)) return false;
          const at = stamp();
          if (!tx.prepare('SELECT 1 FROM intake_consumed_events WHERE event_key=?').get(eventKey)) {
            if (INTAKE_EVENT_TYPES.includes(event.type)) {
              const result = applyEvent(event, tx);
              if (typeof result?.then === 'function') throw new TypeError('applyEvent returned a Promise');
            }
            tx.prepare(`INSERT INTO intake_consumed_events(event_key,seq,corp_id,customer_id,consumed_at)
              VALUES (?,?,?,?,?)`).run(eventKey, seq, corpId, customerId, at);
          }
          update(tx, instanceEpoch, seq, eventKey, nextHash);
          return true;
        });
        if (!advanced) break;
        cursor = seq;
        cursorKey = eventKey;
        cursorHash = nextHash;
      }
      if (!matches(instanceEpoch, cursor, cursorKey, cursorHash)) continue;
      if (cursor === watermark) return state();
      if (!events.length) throw new Error('Empty intake event page below watermark');
    }
  }

  return { pollOnce, state, resetCursor };
}
