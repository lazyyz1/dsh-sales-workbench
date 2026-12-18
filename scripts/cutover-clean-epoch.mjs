// Offline maintenance. Stop writers and back up both databases and ai-table-fill.json before --apply.
import { existsSync, renameSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { acquireSchedulerLease } from '../sales-inbox/core/scheduler.mjs';
import { createCrmCommand } from '../sales-inbox/modules/crm-v2/command.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { ensureConsumerSchema } from '../sales-inbox/modules/intake-master/consumer.mjs';
import { requireIntakeRunning } from '../sales-inbox/modules/intake-master/rollback.mjs';
import { prefixHash } from '../sales-inbox/modules/intake-master/schema.mjs';

const reset = new Set([
  'customer-followup-bindings', 'customer-followup-outbox', 'customer-followup-acl-audit',
  'customer-followup-write-denials', 'customer-followup-create-claims', 'customer-followup-tasks',
  'customer-followup-versions', 'customer-followup', 'customer-followup-memo-receipts',
  'customer-followup-overview-backups', 'followup-owner-locations', 'followup-folder-claims',
  'daily-team-runs', 'daily-team-notices', 'daily-team-notices-pending', 'daily-scheduler-log',
]);
const has = (db, name) => db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name);
const count = (db, table) => db.prepare('SELECT count(*) n FROM ' + table).get().n;
const day = 86400000;

function databaseUri(file, write) {
  if (!statSync(file).isFile()) throw Error('Expected database file');
  const url = pathToFileURL(file);
  url.searchParams.set('mode', write ? 'rw' : 'ro');
  // Avoid creating WAL/SHM sidecars on closed databases during preview.
  if (!write) {
    if (!statSync(file + '-wal', { throwIfNoEntry: false })?.size) url.searchParams.set('immutable', '1');
    else if (!existsSync(file + '-shm')) throw Error('WAL without shared index. Preview a consistent SQLite snapshot');
  }
  return url.href;
}

function hibernate(db, cutoff, days, wakeDays, apply) {
  const time = Date.parse(cutoff), today = dateInTimezone(time), wakeAt = dateInTimezone(time + wakeDays * day);
  const active = new Set(db.prepare(`SELECT body->>'$.customerId' id FROM documents
    WHERE namespace='customer-deals' AND body->>'$.status'='confirmed'`).all().map(r => r.id));
  const recent = at => at && !(Date.parse(at) < time - days * day);
  if (has(db, 'evidence_messages')) {
    for (const row of db.prepare('SELECT customer_id, occurred_at, observed_at FROM evidence_messages WHERE revoked_at IS NULL').iterate())
      if (recent(row.occurred_at) || recent(row.observed_at)) active.add(row.customer_id);
  }
  if (has(db, 'phone_recordings')) {
    for (const row of db.prepare("SELECT customer_id, occurred_at, body->>'$.uploadedAt' uploaded FROM phone_recordings WHERE body->>'$.revokedAt' IS NULL").iterate())
      if (recent(row.occurred_at) || recent(row.uploaded)) active.add(row.customer_id);
  }
  if (has(db, 'confirmed_screenshot_batches')) {
    for (const row of db.prepare('SELECT customer_id FROM confirmed_screenshot_batches WHERE revoked_at IS NULL AND committed_at>=?')
      .iterate(time - days * day)) active.add(row.customer_id);
  }
  const changes = [];
  for (const { id, body, version } of db.prepare('SELECT id,body,version FROM customers').iterate()) {
    const lead = JSON.parse(body);
    if (active.has(id) || !(lead.enteredAt || lead.wecom?.addedAt) ||
        [lead.enteredAt, lead.wecom?.addedAt, lead.lastFollowAt, lead.lastEvidenceAt, lead.crmV2?.lastEvidenceAt].some(recent) ||
        lead.events?.some(e => !e.revokedAt && recent(e.at))) continue;
    lead.crmV2 ??= legacyToCrmV2({ lead, today }).crmV2;
    if (lead.crmV2.terminalType || ['won','lost','sleeping'].includes(lead.crmV2.stage) ||
        ['won','已成交','已结束'].includes(lead.stage)) continue;
    // Use the normal CRM command for validation, audit, and the legacy queue/plan mirror.
    const storage = { updateCustomer: (_, update) => {
      const updated = update(lead);
      changes.push([JSON.stringify(updated), cutoff, id, version]);
      return { id, version: version + 1, body: updated };
    } };
    createCrmCommand({ storage, now: () => time }).apply({ id, expectedVersion: version,
      actor: { id: 'clean-epoch', name: '切换休眠' }, patch: { stage: 'sleeping', wakeAt } });
  }
  if (apply) {
    const save = db.prepare('UPDATE customers SET body=?, updated_at=?, version=version+1 WHERE id=? AND version=?');
    for (const args of changes) if (save.run(...args).changes !== 1) throw Error('Customer version changed');
  }
  return changes.length;
}

function alignTarget(db, { apply, cutoff, base, table }) {
  const corps = db.prepare(`SELECT corp_id, feishu_base, feishu_table, cutoff_at
    FROM m1.wecom_corps WHERE status='active'`).all();
  const newKey = JSON.stringify([base, table]);
  // Match hasPublisherAuthority precedence, retaining the winning key to distinguish an explicit conflict.
  const authority = db.prepare(`SELECT target_key, owner FROM m1.publisher_authority
    WHERE corp_id=? AND target_key IN (?, '*') ORDER BY (target_key=?) DESC LIMIT 1`);
  const grants = [], changes = [];
  for (const { corp_id: id, feishu_base: oldBase, feishu_table: oldTable, cutoff_at: oldCutoff } of corps) {
    if (oldBase !== base || oldTable !== table || oldCutoff !== cutoff) changes.push(id);
    const current = authority.get(id, newKey, newKey);
    if (current?.target_key === newKey && current.owner !== 'm1')
      throw Error(`Target publisher_authority conflict for ${id}: owned by ${current.owner}`);
    if (current?.owner === 'm1' || !oldBase || !oldTable) continue;
    const oldKey = JSON.stringify([oldBase, oldTable]);
    if (authority.get(id, oldKey, oldKey)?.owner === 'm1') grants.push(id);
  }
  if (apply) {
    const grant = db.prepare(`INSERT INTO m1.publisher_authority(corp_id,target_key,owner,updated_at)
      VALUES (?,?,'m1',?)`);
    for (const id of grants) grant.run(id, newKey, Date.parse(cutoff));
    const update = db.prepare('UPDATE m1.wecom_corps SET feishu_base=?,feishu_table=?,cutoff_at=?,updated_at=? WHERE corp_id=?');
    for (const id of changes) update.run(base, table, cutoff, cutoff, id);
  }
  return { base, table, updatedCorps: changes.length, updatedAuthorities: grants.length };
}

function align(db, { apply, cutoff, base, table }) {
  requireIntakeRunning(db);
  const epoch = db.prepare("SELECT value FROM m1.master_meta WHERE key='instance_epoch'").get()?.value;
  if (!epoch?.trim()) throw Error('Missing M1 instance_epoch');
  let seq = 0, key = '', hash = '';
  for (const event of db.prepare('SELECT seq,event_key,prefix_hash FROM m1.intake_events ORDER BY seq').iterate()) {
    key = event.event_key;
    hash = prefixHash(hash, ++seq, key);
    if (!key || event.seq !== seq || hash !== event.prefix_hash) throw Error('Invalid M1 event prefix');
  }
  const current = has(db, 'intake_consumer_state') &&
    db.prepare("SELECT * FROM intake_consumer_state WHERE source_key='default'").get();
  if (current?.instance_epoch && current.instance_epoch !== epoch) throw Error('M1 instance changed');
  if (current?.last_seq > seq) throw Error('M1 watermark behind Core');
  const receipts = has(db, 'intake_consumed_events');
  if (receipts && db.prepare(`SELECT 1 FROM intake_consumed_events r LEFT JOIN m1.intake_events e
    USING(event_key) WHERE e.seq IS NULL OR e.seq<>r.seq OR e.corp_id<>r.corp_id OR e.customer_id<>r.customer_id LIMIT 1`).get())
    throw Error('M1 receipt conflicts with source');
  const missing = seq - (receipts ? count(db, 'intake_consumed_events') : 0);
  const target = base ? alignTarget(db, { apply, cutoff, base, table }) : null;
  if (apply) {
    ensureConsumerSchema(db);
    db.prepare(`INSERT INTO intake_consumed_events(event_key,seq,corp_id,customer_id,consumed_at)
      SELECT event_key,seq,corp_id,customer_id,? FROM m1.intake_events WHERE true ON CONFLICT(event_key) DO NOTHING`).run(cutoff);
    db.prepare(`INSERT INTO intake_consumer_state(source_key,instance_epoch,last_seq,last_event_key,last_prefix_hash,updated_at)
      VALUES ('default',?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET instance_epoch=excluded.instance_epoch,
      last_seq=excluded.last_seq,last_event_key=excluded.last_event_key,last_prefix_hash=excluded.last_prefix_hash,
      updated_at=excluded.updated_at WHERE instance_epoch<>excluded.instance_epoch OR last_seq<>excluded.last_seq
      OR last_event_key<>excluded.last_event_key OR last_prefix_hash<>excluded.last_prefix_hash`).run(epoch, seq, key, hash, cutoff);
  }
  return { instanceEpoch: epoch, lastSeq: seq, lastEventKey: key, lastPrefixHash: hash, addedReceipts: missing, target };
}

export function cutover(args) {
  const string = { type: 'string' }, flag = { type: 'boolean' };
  const { values: opts } = parseArgs({ args, options: { 'data-dir': string, 'intake-db': string, cutoff: string,
    'hibernate-stale': flag, 'hibernate-days': string, 'wake-days': string,
    'm1-base': string, 'm1-table': string, apply: flag, 'dry-run': flag } });
  const { apply = false, 'intake-db': intake, 'm1-base': base, 'm1-table': table } = opts;
  if (!opts['data-dir']?.trim() || (apply && opts['dry-run'])) throw Error('Require --data-dir and at most one mode');
  if ((base != null || table != null) && !(base?.trim() && table?.trim() && intake?.trim()))
    throw Error('Require --intake-db, --m1-base and --m1-table together to change target');
  const days = Number(opts['hibernate-days'] ?? 30);
  if (!Number.isSafeInteger(days) || days < 1) throw Error('Invalid --hibernate-days');
  const wakeDays = Number(opts['wake-days'] ?? days);
  if (!Number.isSafeInteger(wakeDays) || wakeDays < 1) throw Error('Invalid --wake-days');
  if (opts.cutoff != null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(opts.cutoff))
    throw Error('Expected an ISO timestamp with timezone for --cutoff');
  const cutoff = new Date(opts.cutoff ?? Date.now()).toISOString();
  const dir = resolve(opts['data-dir']);
  const release = apply ? acquireSchedulerLease(dir) : null;
  try {
    return runCutover({ dir, apply, intake, base, table, cutoff, days, wakeDays, hibernateStale: opts['hibernate-stale'] });
  } finally { release?.(); }
}

function runCutover({ dir, apply, intake, base, table, cutoff, days, wakeDays, hibernateStale }) {
  const state = join(dir, 'ai-table-fill.json');
  const archive = existsSync(state) ? 'ai-table-fill.pre-cutover-' + cutoff.replace(/[:.]/g, '-') + '.json' : null;
  if (archive && (!statSync(state).isFile() || existsSync(join(dir, archive)))) throw Error('Invalid state file or archive already exists');
  const db = new DatabaseSync(databaseUri(join(dir, 'workbench.sqlite'), apply), { readOnly: !apply });
  let archived = false;
  try {
    if (intake) db.prepare('ATTACH DATABASE ? AS m1').run(databaseUri(intake, apply && base));
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const watermark = intake ? align(db, { apply, cutoff, base, table }) : null;
    const preserved = { customers: count(db, 'customers'), people: has(db, 'people') ? count(db, 'people') : 0,
      documents: {}, ...(intake && { intake_ledger: count(db, 'm1.intake_ledger') }) };
    for (const table of ['people_access','employee_wecom_accounts','evidence_messages','phone_recordings']) {
      if (has(db, table)) preserved[table] = count(db, table);
    }
    const cleaned = { documents: {}, daily_run_windows: has(db, 'daily_run_windows') ? count(db, 'daily_run_windows') : 0 };
    for (const { namespace, n } of db.prepare('SELECT namespace,count(*) n FROM documents GROUP BY namespace').all()) {
      const dirty = reset.has(namespace) || namespace.startsWith('daily-views-');
      (dirty ? cleaned : preserved).documents[namespace] = n;
      if (dirty && apply) db.prepare('DELETE FROM documents WHERE namespace=?').run(namespace);
    }
    const hibernated = hibernateStale ? hibernate(db, cutoff, days, wakeDays, apply) : 0;
    if (apply && cleaned.daily_run_windows) db.exec('DELETE FROM daily_run_windows');
    if (apply && archive) {
      renameSync(state, join(dir, archive));
      archived = true;
    }
    db.exec('COMMIT');
    return { dryRun: !apply, cutoff, preserved, cleaned, archive, hibernated, watermark };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    if (archived) renameSync(join(dir, archive), state);
    throw error;
  } finally { db.close(); }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(cutover(process.argv.slice(2)), null, 2)); }
  catch (error) {
    console.error(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  }
}
