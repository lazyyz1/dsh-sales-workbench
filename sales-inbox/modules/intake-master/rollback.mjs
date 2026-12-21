import { createHash, randomUUID } from 'node:crypto';
import { immediate, prefixHash } from './schema.mjs';

const tables = ['intake_consumer_state', 'intake_consumed_events', 'intake_event_facts',
  'intake_replay_facts', 'intake_replay_receipts'];
const exists = (db, name) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
function active(db) {
  return exists(db, 'intake_pauses') && db.prepare('SELECT * FROM intake_pauses WHERE resumed_at IS NULL').get();
}

export function requireIntakeRunning(db) {
  if (active(db)) throw Error('M1 consumption paused for rollback');
}

function fingerprint(db) {
  const hash = createHash('sha256');
  for (const name of tables) {
    if (!exists(db, name)) continue;
    hash.update(name);
    for (const row of db.prepare('SELECT * FROM ' + name + (name === 'intake_consumer_state' ? ' ORDER BY source_key' : ' ORDER BY event_key')).iterate()) {
      hash.update(JSON.stringify(row));
    }
  }
  return hash.digest('hex');
}

// Validate the complete consumed prefix, allowing new events to accumulate upstream.
export function checkPrefix(db, source) {
  const state = db.prepare("SELECT * FROM intake_consumer_state WHERE source_key='default'").get();
  const epoch = source.prepare("SELECT value FROM master_meta WHERE key='instance_epoch'").get()?.value;
  if (!epoch || state?.instance_epoch !== epoch) throw Error('M1 source epoch mismatch');
  const receipt = db.prepare('SELECT * FROM intake_consumed_events WHERE event_key=?');
  let seq = 0, key = '', hash = '';
  for (const row of source.prepare(`SELECT seq,event_key,corp_id,customer_id,prefix_hash
      FROM intake_events WHERE seq<=? ORDER BY seq`).iterate(state.last_seq)) {
    key = row.event_key;
    hash = prefixHash(hash, ++seq, key);
    const r = receipt.get(key);
    if (row.seq !== seq || row.prefix_hash !== hash || r?.seq !== seq ||
        r.corp_id !== row.corp_id || r.customer_id !== row.customer_id) throw Error('M1 receipt or prefix mismatch');
  }
  if (seq !== state.last_seq || key !== state.last_event_key || hash !== state.last_prefix_hash ||
      db.prepare('SELECT count(*) n FROM intake_consumed_events').get().n !== seq)
    throw Error('M1 checkpoint mismatch');
  return seq;
}

export function verifyPause(db) {
  const row = active(db);
  if (!row || row.fingerprint !== fingerprint(db)) throw Error('Missing or changed M1 rollback checkpoint');
  return { token:row.token, cursor:row.cursor };
}

export function pauseIntake(db, source) {
  return immediate(db, () => {
    const cursor = checkPrefix(db, source);
    if (active(db)) return verifyPause(db);
    db.exec(`CREATE TABLE IF NOT EXISTS intake_pauses(token TEXT PRIMARY KEY, cursor INTEGER NOT NULL,
      fingerprint TEXT NOT NULL, paused_at TEXT NOT NULL, resumed_at TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS intake_one_pause ON intake_pauses((1)) WHERE resumed_at IS NULL`);
    db.prepare('INSERT INTO intake_pauses VALUES(?,?,?,?,NULL)').run(randomUUID(), cursor, fingerprint(db), new Date().toISOString());
    // Also stop older or in-flight writers that do not know about this checkpoint.
    for (const table of tables) if (exists(db, table)) {
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS pause_${table}_${op}
        BEFORE ${op} ON ${table} WHEN EXISTS(SELECT 1 FROM intake_pauses WHERE resumed_at IS NULL)
        BEGIN SELECT RAISE(ABORT,'M1 consumption paused for rollback'); END`);
    }
    return verifyPause(db);
  });
}

export function resumeIntake(db, source, token) {
  return immediate(db, () => {
    const pause = verifyPause(db);
    if (pause.token !== token) throw Error('M1 pause token mismatch');
    if (pause.cursor !== checkPrefix(db, source)) throw Error('M1 checkpoint moved');
    db.prepare('UPDATE intake_pauses SET resumed_at=? WHERE token=?').run(new Date().toISOString(), token);
    return { cursor:pause.cursor };
  });
}
