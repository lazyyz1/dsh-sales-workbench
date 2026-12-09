import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectionDatabase, projectionValue } from './store/projection.mjs';
import { ensureClaimTables, hasTable, tableColumns } from './customer-identity-db.mjs';
import { isLocalWeComCustomerId, isWeComCustomerId } from './wecom-leads.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const messageFingerprint = (at, direction, body) => hash([Date.parse(at), direction, body.trim()]);

export function openLocalWeComDatabase(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
    db.exec(`
    CREATE TABLE IF NOT EXISTS local_chats (
      owner TEXT NOT NULL, lead TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (owner, lead), UNIQUE (owner, source)
    );
    CREATE TABLE IF NOT EXISTS local_chat_messages (
      owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL,
      sent_at TEXT NOT NULL, direction TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (owner, lead, id)
    );
    CREATE INDEX IF NOT EXISTS local_chat_timeline ON local_chat_messages (owner, lead, sent_at);
    CREATE INDEX IF NOT EXISTS local_chat_customer ON local_chat_messages (lead, sent_at);
    CREATE INDEX IF NOT EXISTS local_chat_customer_message ON local_chat_messages (lead, id);
    CREATE TABLE IF NOT EXISTS local_chat_revisions (
      owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      PRIMARY KEY (owner, lead, id, fingerprint)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_sources (
      tenant TEXT NOT NULL, source TEXT NOT NULL, employee TEXT NOT NULL, label TEXT NOT NULL,
      PRIMARY KEY (tenant, source)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_active (
      tenant TEXT NOT NULL, employee TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (tenant, employee)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_device_sources (
      tenant TEXT NOT NULL, device TEXT NOT NULL, source TEXT NOT NULL, employee TEXT NOT NULL,
      PRIMARY KEY (tenant, device, source), UNIQUE (tenant, source)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_threads (
      tenant TEXT NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL,
      owner TEXT NOT NULL, lead TEXT NOT NULL, last_name TEXT NOT NULL,
      PRIMARY KEY (tenant, source, conversation)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_leads (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_chat_batches (
      tenant TEXT NOT NULL, source TEXT NOT NULL, batch TEXT NOT NULL,
      payload TEXT NOT NULL, receipt TEXT NOT NULL,
      PRIMARY KEY (tenant, source, batch)
    );
    CREATE TABLE IF NOT EXISTS employee_chat_admissions (
      tenant TEXT NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL,
      token TEXT NOT NULL, owner TEXT NOT NULL, lead TEXT NOT NULL, start_at INTEGER NOT NULL,
      participant TEXT NOT NULL, legacy_source TEXT NOT NULL,
      PRIMARY KEY (tenant, source, conversation)
    );
    CREATE TABLE IF NOT EXISTS first_backfill_messages (
      batch TEXT NOT NULL, owner TEXT NOT NULL, lead TEXT NOT NULL, conversation TEXT NOT NULL, id TEXT NOT NULL,
      PRIMARY KEY (batch, owner, lead, id, conversation)
    );
    CREATE TABLE IF NOT EXISTS customer_dossier_jobs (
      lead TEXT PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER,
      attempts INTEGER NOT NULL, issue TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_chat_projection_repairs (lead TEXT PRIMARY KEY);`);
    const columns = tableColumns(db, 'local_chat_messages');
    if (!columns.has('kind')) db.exec("ALTER TABLE local_chat_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'link', 'placeholder'))");
    if (!columns.has('raw_type')) db.exec('ALTER TABLE local_chat_messages ADD COLUMN raw_type INTEGER');
    if (!columns.has('chat_source')) db.exec("ALTER TABLE local_chat_messages ADD COLUMN chat_source TEXT NOT NULL DEFAULT ''");
    if (!columns.has('chat_key')) db.exec("ALTER TABLE local_chat_messages ADD COLUMN chat_key TEXT NOT NULL DEFAULT ''");
    if (!tableColumns(db, 'employee_chat_batches').has('conversation')) {
      db.exec("ALTER TABLE employee_chat_batches ADD COLUMN conversation TEXT NOT NULL DEFAULT ''");
    }
    ensureClaimTables(db);
    db.exec('COMMIT');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createLocalWeComChats(folder, { storage } = {}) {
  const legacy = join(folder, 'employee-wecom-chats.sqlite');
  const filename = storage?.readOnly && !storage.sqlite ? legacy : storage?.filename || legacy;
  function readExisting(callback, fallback) {
    return projectionDatabase(filename, callback, fallback);
  }

  const readTable = (db, table) => projectionValue([hasTable, db, table], () => hasTable(db, table));
  const columnsFor = (db, table) => projectionValue([tableColumns, db, table], () => tableColumns(db, table));
  const statementFor = (db, sql) => projectionValue([statementFor, db, sql], () => db.prepare(sql));

  function importedLeads() {
    return readExisting(db => hasTable(db, 'employee_chat_leads')
      ? db.prepare('SELECT body FROM employee_chat_leads ORDER BY rowid').all().map(row => JSON.parse(row.body))
      : [], []);
  }

  function summary(lead, includeMessages = false, limit = 250, includeSender = false, through) {
    const owner = lead?.owner?.id;
    const empty = { count: 0, lastAt: '', messages: [] };
    if (!owner || through !== undefined && !Number.isFinite(Date.parse(through))) return empty;
    return projectionValue([summary, lead.id, owner, includeMessages, limit, includeSender, through], () => readExisting(db => {
      if (!readTable(db, 'local_chat_messages')) return empty;
      const canonical = isWeComCustomerId(lead.id) || (storage && isLocalWeComCustomerId(lead.id));
      const target = canonical ? 'lead = ?' : 'lead = ? AND owner = ?';
      const params = canonical ? [lead.id] : [lead.id, owner];
      const window = through === undefined ? target : target + ' AND julianday(sent_at) <= julianday(?)';
      const windowParams = through === undefined ? params : [...params, through];
      const { count, lastAt, firstOutgoingAt } = statementFor(db,
        "SELECT count(DISTINCT id) count, max(sent_at) lastAt, min(CASE WHEN direction = 'outgoing' THEN sent_at END) firstOutgoingAt FROM local_chat_messages WHERE " + window
      ).get(...windowParams);
      const columns = includeMessages && count ? columnsFor(db, 'local_chat_messages') : null;
      const messages = columns ? statementFor(db,
        `SELECT id, sent_at at, direction, body text, owner sender,
          ${columns.has('kind') ? 'kind' : "'text'"} kind, ${columns.has('raw_type') ? 'raw_type' : 'NULL'} raw_type FROM (
          SELECT *, row_number() OVER (PARTITION BY id ORDER BY owner = ? DESC, sent_at DESC, owner) AS position
          FROM local_chat_messages WHERE ${window}
        ) WHERE position = 1 ORDER BY sent_at DESC, id DESC LIMIT ?`
      ).all(owner, ...windowParams, limit).reverse().map(({ raw_type, kind, sender, ...row }) => ({ ...row, source: 'employee-local', type: kind,
        ...(includeSender && row.direction === 'outgoing' ? { senderOwnerId: sender } : {}),
        ...(kind === 'text' ? {} : { kind }), ...(raw_type == null ? {} : { raw_type }) })) : [];
      const revisions = through === undefined && includeMessages && count && readTable(db, 'local_chat_revisions')
        ? statementFor(db, 'SELECT DISTINCT id, fingerprint FROM local_chat_revisions WHERE ' + target).all(...params) : [];
      return { count, lastAt: lastAt || '', firstOutgoingAt, messages, revisions };
    }, empty));
  }

  function latestSummary(lead) {
    const empty = { count: 0, incomingCount: 0, outgoingCount: 0, lastAt: '', firstOutgoingAt: '',
      lastOutgoingAt: '', lastIncomingAt: '', latest: null };
    const owner = lead?.owner?.id;
    if (!owner) return empty;
    return projectionValue([latestSummary, lead.id, owner], () => readExisting(db => {
      if (!readTable(db, 'local_chat_messages')) return empty;
      // Match summary's choice for a message mirrored across owners after a transfer.
      // Most rows belong to the current owner and bypass the indexed mirror lookup.
      const canonical = isWeComCustomerId(lead.id) || (storage && isLocalWeComCustomerId(lead.id));
      const target = canonical ? `m.lead = ? AND (m.owner = ? OR m.owner = (
        SELECT p.owner FROM local_chat_messages p WHERE p.lead = m.lead AND p.id = m.id
        ORDER BY p.owner = ? DESC, p.sent_at DESC, p.owner LIMIT 1))` : 'm.lead = ? AND m.owner = ?';
      const params = canonical ? [lead.id, owner, owner] : [lead.id, owner];
      const rows = ' FROM local_chat_messages m WHERE ' + target;
      const columns = columnsFor(db, 'local_chat_messages');
      // Both reads use the same SQLite snapshot, including concurrent database updates.
      const result = statementFor(db, `WITH stats AS (SELECT count(DISTINCT id) count,
        count(CASE WHEN direction = 'incoming' THEN 1 END) incomingCount,
        count(CASE WHEN direction = 'outgoing' THEN 1 END) outgoingCount,
        max(sent_at) lastAt, min(CASE WHEN direction = 'outgoing' THEN sent_at END) firstOutgoingAt,
        max(CASE WHEN direction = 'outgoing' THEN sent_at END) lastOutgoingAt,
        max(CASE WHEN direction = 'incoming' THEN sent_at END) lastIncomingAt ${rows}),
        latest AS (SELECT id, sent_at at, direction, body text, owner sender,
          ${columns.has('kind') ? 'kind' : "'text'"} kind, ${columns.has('raw_type') ? 'raw_type' : 'NULL'} raw_type
          ${rows} ORDER BY sent_at DESC, id DESC LIMIT 1)
        SELECT stats.*, latest.* FROM stats CROSS JOIN latest`).get(...params, ...params);
      if (!result) return empty;
      const { id, at, direction, text, sender, kind, raw_type, ...stats } = result;
      return { ...stats, firstOutgoingAt: stats.firstOutgoingAt || '', lastOutgoingAt: stats.lastOutgoingAt || '',
        lastIncomingAt: stats.lastIncomingAt || '', latest: { id, at, direction, text, source: 'employee-local', type: kind,
          ...(direction === 'outgoing' && { senderOwnerId: sender }), ...(kind !== 'text' && { kind }),
          ...(raw_type != null && { raw_type }) } };
    }, empty));
  }

  function claimEvents(id) {
    return projectionValue([claimEvents, id], () => readExisting(db => readTable(db, 'employee_chat_claim_events') ?
      db.prepare('SELECT lead, body FROM employee_chat_claim_events' + (id === undefined ? '' : ' WHERE lead = ?') +
        ' ORDER BY rowid DESC').all(...(id === undefined ? [] : [id]))
        .map(row => [row.lead, JSON.parse(row.body)]) : [], []));
  }

  function ownerLatest() {
    return readExisting(db => hasTable(db, 'local_chat_messages') ? new Map(db.prepare(
      'SELECT owner, max(sent_at) last FROM local_chat_messages GROUP BY owner').all().map(row => [row.owner, Date.parse(row.last)])) : new Map(), new Map());
  }

  return { summary, latestSummary, importedLeads, claimEvents, ownerLatest };
}
