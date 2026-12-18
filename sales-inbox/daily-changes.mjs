// Track only published (or in-flight) windows. Writes invalidate the relevant window
// in the same SQLite transaction, including changes from the mobile process.
export function createDailyChanges(storage) {
  let schemaVersion;
  function ensure() {
    const version = storage.read(db => db.prepare('PRAGMA schema_version').get().schema_version);
    if (schemaVersion === version) return;
    storage.transaction(() => storage.read(db => {
      db.exec(`CREATE TABLE IF NOT EXISTS daily_run_windows (
        day TEXT PRIMARY KEY, start INTEGER NOT NULL, end INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
        synced INTEGER NOT NULL DEFAULT 0)`);
      const stamp = expr => `round(unixepoch(${expr},'subsec') * 1000)`;
      const sources = [
        ['customers', r => stamp(`coalesce(${r}.body->>'$.wecom.addedAt',${r}.body->>'$.enteredAt')`),
          ['$.wecom.addedAt','$.enteredAt','$.owner.id','$.initialOwnerId','$.wecom.externalId','$.handoffAt']],
        ['documents', r => stamp(`coalesce(${r}.body->>'$.confirmedAt',${r}.body->>'$.createdAt')`),
          ['$.confirmedAt','$.createdAt','$.status','$.amount','$.paid','$.ownerId'], r => `${r}.namespace='customer-deals'`],
        ['phone_recordings', r => stamp(`${r}.body->>'$.uploadedAt'`), ['$.uploadedAt','$.businessOwner','$.uploadedBy','$.revokedAt']],
        ['intake_event_facts', r => stamp(r + '.occurred_at'), null, r => r + ".event_type IN ('added','re_added')"],
        ['confirmed_screenshot_batches', r => r + '.committed_at', null],
      ];
      for (const [table, time, keys, scope] of sources) {
        if (!db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(table)) continue;
        // A feature can create its source table after a report was published. Catch
        // changes committed between table creation and installation of these triggers.
        if (!db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get('daily_window_' + table + '_INSERT')) {
          db.exec(`UPDATE daily_run_windows SET revision=revision+1 WHERE EXISTS (
            SELECT 1 FROM ${table} src WHERE ${scope ? scope('src') + ' AND ' : ''}
            start<=${time('src')} AND end>${time('src')})`);
        }
        for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
          const refs = event === 'UPDATE' ? ['OLD', 'NEW'] : [event === 'DELETE' ? 'OLD' : 'NEW'];
          const predicates = [];
          if (scope) predicates.push('(' + refs.map(scope).join(' OR ') + ')');
          if (event === 'UPDATE' && keys) predicates.push('(' + keys.map(k =>
            `json_extract(OLD.body,'${k}') IS NOT json_extract(NEW.body,'${k}')`).join(' OR ') + ')');
          const condition = refs.map(r => `(start <= ${time(r)} AND end > ${time(r)})`).join(' OR ');
          db.exec(`CREATE TRIGGER IF NOT EXISTS daily_window_${table}_${event} AFTER ${event} ON ${table}
            ${predicates.length ? 'WHEN ' + predicates.join(' AND ') : ''}
            BEGIN UPDATE daily_run_windows SET revision=revision+1 WHERE ${condition}; END`);
        }
      }
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customers'").get()) {
        // A relation or quick note can arrive long after the customer. Check both
        // sides of edits so moving or revoking an event also dirties its old day.
        for (const [name, path, time] of [['relations', '$.wecom.relations', '$.enteredAt'], ['events', '$.events', '$.at']]) {
          const at = stamp("r.value->>'" + time + "'");
          for (const event of ['INSERT','DELETE','UPDATE']) {
            const changes = (row, other) => `EXISTS (SELECT 1 FROM json_each(${row}.body,'${path}') r
              WHERE start<=${at} AND end>${at}
                ${other ? `AND NOT EXISTS (SELECT 1 FROM json_each(${other}.body,'${path}') o WHERE o.value=r.value)` : ''})`;
            const when = event === 'UPDATE' ? `WHEN OLD.body->'${path}' IS NOT NEW.body->'${path}'` : '';
            const test = event === 'UPDATE' ? changes('NEW','OLD') + ' OR ' + changes('OLD','NEW') :
              changes(event === 'INSERT' ? 'NEW' : 'OLD');
            db.exec(`CREATE TRIGGER IF NOT EXISTS daily_window_${name}_${event} AFTER ${event} ON customers ${when}
              BEGIN UPDATE daily_run_windows SET revision=revision+1 WHERE ${test}; END`);
          }
        }
      }
      if (db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('evidence_messages','confirmed_screenshot_batches')").get().n === 2) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS daily_window_evidence_update
          AFTER UPDATE OF revoked_at,direction ON evidence_messages
          WHEN OLD.revoked_at IS NOT NEW.revoked_at OR OLD.direction IS NOT NEW.direction
          BEGIN UPDATE daily_run_windows SET revision=revision+1 WHERE EXISTS (
            SELECT 1 FROM confirmed_screenshot_batches b,json_each(b.evidence_ids_json) ref
            WHERE b.tenant_id=NEW.tenant_key AND b.corp_id=NEW.corp_id AND b.customer_id=NEW.customer_id
              AND b.committed_at>=start AND b.committed_at<end AND ref.value=NEW.id); END`);
      }
      schemaVersion = db.prepare('PRAGMA schema_version').get().schema_version;
    }));
  }
  return {
    dirty() {
      ensure();
      return storage.read(db => db.prepare('SELECT day FROM daily_run_windows WHERE synced<>revision ORDER BY day').all().map(r => r.day));
    },
    watch(date, { start, end }) {
      ensure();
      return storage.transaction(() => storage.read(db => {
        db.prepare('INSERT OR IGNORE INTO daily_run_windows(day,start,end) VALUES (?,?,?)').run(date,start,end);
        return db.prepare('SELECT revision FROM daily_run_windows WHERE day=?').get(date).revision;
      }));
    },
    current(date) {
      return storage.read(db => db.prepare('SELECT revision FROM daily_run_windows WHERE day=?').get(date)?.revision);
    },
    ack(date, version) {
      storage.transaction(() => storage.read(db =>
        db.prepare('UPDATE daily_run_windows SET synced=? WHERE day=?').run(version,date)));
    },
  };
}
