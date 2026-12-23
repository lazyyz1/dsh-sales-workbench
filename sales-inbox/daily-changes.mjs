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
      if (db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('transcript_materials','speaker_reviews')").get().n===2) {
        sources.push(['speaker_reviews', r=>stamp('(SELECT created_at FROM transcript_materials m WHERE m.id='+r+'.id AND m.tenant='+r+'.tenant AND m.corp='+r+'.corp AND m.customer='+r+'.customer)'),
          null, r=>r+".id LIKE 'md-%' AND "+r+".body->'$.callAssessment' IS NOT NULL"]);
      }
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
      // Audio supersedes a same-minute document even when it was uploaded on
      // another business day. Recalculate that document's original window too.
      if (db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('transcript_materials','phone_recordings','speaker_reviews')").get().n===3) {
        for (const event of ['INSERT','UPDATE','DELETE']) {
          const ref=event==='DELETE'?'OLD':'NEW';
          db.exec(`CREATE TRIGGER IF NOT EXISTS daily_md_audio_${event} AFTER ${event} ON phone_recordings
            BEGIN UPDATE daily_run_windows SET revision=revision+1 WHERE EXISTS (
              SELECT 1 FROM transcript_materials m JOIN speaker_reviews s ON s.id=m.id AND s.tenant=m.tenant
              WHERE m.tenant=${ref}.tenant AND m.customer=${ref}.customer_id
              AND s.body->>'$.callFingerprint' IS NOT NULL
              AND unixepoch(m.occurred_at)/60=unixepoch(${ref}.body->>'$.occurredAt')/60
              AND start<=unixepoch(m.created_at,'subsec')*1000 AND end>unixepoch(m.created_at,'subsec')*1000);
            END`);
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
        // Confirmation may happen after the cutoff. Invalidate the original
        // upload window as well as the receipt window, without resending a card.
        if (db.prepare("SELECT 1 FROM pragma_table_info('evidence_messages') WHERE name='observed_at'").get()) {
          for (const event of ['INSERT','UPDATE','DELETE']) {
            const ref=event==='DELETE'?'OLD':'NEW';
            db.exec(`CREATE TRIGGER IF NOT EXISTS daily_shot_upload_${event} AFTER ${event} ON confirmed_screenshot_batches
              BEGIN UPDATE daily_run_windows SET revision=revision+1 WHERE EXISTS (
                SELECT 1 FROM evidence_messages e WHERE e.batch_id=${ref}.batch_id AND e.customer_id=${ref}.customer_id
                  AND e.tenant_key=${ref}.tenant_id AND e.corp_id=${ref}.corp_id
                  AND ${stamp('e.observed_at')}>=start AND ${stamp('e.observed_at')}<end);
              END`);
          }
          db.exec(`CREATE TRIGGER IF NOT EXISTS daily_uploaded_evidence_revoke AFTER UPDATE OF revoked_at ON evidence_messages
            WHEN OLD.revoked_at IS NOT NEW.revoked_at AND NEW.source='screenshot_vlm'
            BEGIN UPDATE daily_run_windows SET revision=revision+1
              WHERE ${stamp('NEW.observed_at')}>=start AND ${stamp('NEW.observed_at')}<end; END`);
        }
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
