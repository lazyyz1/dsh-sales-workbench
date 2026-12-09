import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectionDatabase, projectionValue } from './store/projection.mjs';
import { workbenchFor } from './store/index.mjs';
import { immediate } from './store/schema.mjs';
import { bindParticipant, boundChatLeads, ensureClaimTables, hasTable, isPendingChatId, moveLocalChatIdentity, pendingChatId,
  tableColumns } from './customer-identity-db.mjs';
import { flushIdentityFiles, mergeIdentityLeads, planIdentityFiles, readIdentityJson, rewriteIdentityReferences,
  stageIdentityFiles } from './customer-identity-data.mjs';
import { isLocalWeComCustomerId, isWeComCustomerId, validWeComId, weComCustomerId } from './wecom-leads.mjs';
import { matchConversation } from './conversation-matcher.mjs';
import { maxMessageBytes, maxMessageCharacters, nonTextPlaceholder } from './collector/archive-messages.mjs';
import { collectorProtocolVersion, maxBatchBytes, maxBatchRows, obsoleteCollector } from './collector/protocol.mjs';
import { mergeFollowupIdentity } from './followup-identity.mjs';

const digest = /^[a-f0-9]{64}$/;
const isDigest = value => typeof value === 'string' && digest.test(value);
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const messageFingerprint = (at, direction, body) => hash([Date.parse(at), direction, body.trim()]);
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function parseRows(messages, rejected) {
  if (!Array.isArray(messages) || !messages.length || messages.length > maxBatchRows) return null;
  const rows = [];
  for (const [index, row] of messages.entries()) {
    const kind = row?.kind === undefined ? 'text' : row.kind;
    if (typeof row?.id !== 'string' || !digest.test(row.id) ||
        typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) ||
        !['incoming', 'outgoing'].includes(row.direction) ||
        typeof row.text !== 'string' || !row.text.trim() ||
        row.text.length > maxMessageCharacters || Buffer.byteLength(row.text) > maxMessageBytes ||
        !['text', 'link', 'placeholder'].includes(kind) ||
        (row.raw_type != null && (kind !== 'placeholder' || !Number.isSafeInteger(row.raw_type)))) {
      if (!rejected) return null;
      rejected.push({ index, code: 'INVALID_MESSAGE' });
      continue;
    }
    rows.push({ id: row.id, at: new Date(row.at).toISOString(), direction: row.direction,
      text: kind === 'placeholder' ? nonTextPlaceholder : row.text, kind, rawType: row.raw_type ?? null });
  }
  return rows;
}

function upsertMessages(db, owner, lead, rows, source = '', conversation = '') {
  const read = db.prepare('SELECT sent_at, direction, body, kind, raw_type FROM local_chat_messages WHERE owner = ? AND lead = ? AND id = ?');
  const update = db.prepare(`INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body, kind, raw_type, chat_source, chat_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner, lead, id) DO UPDATE SET sent_at = excluded.sent_at, direction = excluded.direction,
      body = excluded.body, kind = excluded.kind, raw_type = excluded.raw_type`);
  const remember = db.prepare('INSERT OR IGNORE INTO local_chat_revisions VALUES (?, ?, ?, ?)');
  const result = { newMessages: 0, existingMessages: 0, revisedMessages: 0 };
  for (const row of rows) {
    const previous = read.get(owner, lead, row.id);
    if (!previous) result.newMessages++;
    else {
      result.existingMessages++;
      if (previous.sent_at === row.at && previous.direction === row.direction && previous.body === row.text &&
          previous.kind === row.kind && previous.raw_type === row.rawType) continue;
      remember.run(owner, lead, row.id, messageFingerprint(previous.sent_at, previous.direction, previous.body));
      result.revisedMessages++;
    }
    update.run(owner, lead, row.id, row.at, row.direction, row.text, row.kind, row.rawType, source, conversation);
  }
  return result;
}

const problem = (status, code, error) => reply({ code, error }, status);
const ignoredReply = () => reply({ eligible: false, code: 'CONVERSATION_IGNORED' });
const startOfOwnership = (lead, owner) => (lead.events || []).reduce((latest, event) => {
  const at = event.type === 'handoff' && event.toOwner?.id === owner ? Date.parse(event.at) : NaN;
  return Number.isFinite(at) ? Math.max(latest, at) : latest;
}, 0);

function purgeIgnored(db, id) {
  const target = id ? '= ?' : "IN (SELECT id FROM employee_chat_claims WHERE status = 'ignored')";
  const params = id ? [id] : [];
  for (const [table, key] of [['local_chat_messages', 'lead'], ['local_chat_revisions', 'lead'],
    ['customer_dossier_jobs', 'lead'], ['employee_chat_batches', "json_extract(receipt, '$.claimId')"]]) {
    db.prepare(`DELETE FROM ${table} WHERE ${key} ${target}`).run(...params);
  }
  db.prepare(`UPDATE employee_chat_threads SET last_name = '' WHERE last_name <> '' AND lead ${target}`).run(...params);
  db.prepare(`UPDATE employee_chat_claims SET name = '', owner_name = '', external_id = '', target = NULL,
    reason = NULL, legacy = NULL, match_clues = NULL, suggestions = '[]', clues_only = 1 WHERE id ${target}
    AND (name <> '' OR owner_name <> '' OR external_id <> '' OR target IS NOT NULL OR reason IS NOT NULL
      OR legacy IS NOT NULL OR match_clues IS NOT NULL OR suggestions <> '[]' OR clues_only <> 1)`).run(...params);
}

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

export function createLocalWeComChats(folder, { isCollectorEnabled = () => true, trackDossier = false, corpId = () => '', leadBusy = () => false,
  now = Date.now, storage, onClaimChanged, coveragePeople = () => [] } = {}) {
  const disabled = () => problem(409, 'COLLECTOR_DISABLED', '本机企微采集已停用');
  const unified = storage && !storage.readOnly ? storage : null;
  const filename = storage?.sqlite ? storage.filename : unified?.filename || join(folder, 'employee-wecom-chats.sqlite');
  const readFile = (name, fallback) => storage ? storage.readFile(name, fallback) : readIdentityJson(join(folder, name), fallback);
  const open = () => {
    if (storage?.readOnly) throw storage.unavailable();
    return openLocalWeComDatabase(filename);
  };
  const withDatabase = (db, work) => unified ? unified.runOn(db, work) : work();
  if (!storage?.readOnly && existsSync(filename)) {
    const db = open();
    try { immediate(db, () => purgeIgnored(db)); }
    finally { db.close(); }
  }

  function readExisting(callback, fallback) {
    return projectionDatabase(filename, callback, fallback);
  }

  const readTable = (db, table) => projectionValue([hasTable, db, table], () => hasTable(db, table));
  const columnsFor = (db, table) => projectionValue([tableColumns, db, table], () => tableColumns(db, table));
  const statementFor = (db, sql) => projectionValue([statementFor, db, sql], () => db.prepare(sql));

  function currentSource(actor) {
    return readExisting(db => hasTable(db, 'employee_chat_active') ? db.prepare(`SELECT a.source, s.label
      FROM employee_chat_active a JOIN employee_chat_sources s
      ON a.tenant = s.tenant AND a.source = s.source AND a.employee = s.employee
      WHERE a.tenant = ? AND a.employee = ?`).get(actor.tenant, actor.employee) ?? null : null, null);
  }

  function importedLeads() {
    return readExisting(db => hasTable(db, 'employee_chat_leads')
      ? db.prepare('SELECT body FROM employee_chat_leads ORDER BY rowid').all().map(row => JSON.parse(row.body))
      : [], []);
  }

  function markDossier(db, lead, force = false) {
    if (!trackDossier && !force) return;
    db.prepare(`INSERT INTO customer_dossier_jobs VALUES (?, 1, ?, 0, '')
      ON CONFLICT (lead) DO UPDATE SET generation = generation + 1,
        due = excluded.due, attempts = 0, issue = ''`)
      .run(lead, now() + 120000);
  }

  function queueDossier(lead, transactionDb, force = false) {
    if (!trackDossier && !force) return;
    if (transactionDb) return markDossier(transactionDb, lead, force);
    const db = open();
    try { immediate(db, () => markDossier(db, lead, force)); } finally { db.close(); }
  }

  function dossierJobs({ canonicalOnly = false, includeLocal = false, exclude = [] } = {}) {
    const canonical = "(length(lead) = 30 AND lead GLOB 'WECOM-*' AND substr(lead, 7) NOT GLOB '*[^a-f0-9]*')";
    const subject = canonicalOnly ? (includeLocal ? '(' + canonical + " OR lead GLOB 'local-wecom-*')" : canonical)
      : "lead NOT GLOB 'claim-*'";
    return readExisting(db => hasTable(db, 'customer_dossier_jobs')
      ? db.prepare(`SELECT * FROM customer_dossier_jobs WHERE due <= ? AND ${subject}
        AND lead NOT IN (SELECT value FROM json_each(?)) ORDER BY due LIMIT 4`).all(now(), JSON.stringify(exclude)) : [], []);
  }

  function dossierJob(lead) {
    return readExisting(db => hasTable(db, 'customer_dossier_jobs')
      ? db.prepare('SELECT issue, due FROM customer_dossier_jobs WHERE lead = ?').get(lead) || null : null, null);
  }

  function projectionPending(lead) {
    return readExisting(db => hasTable(db, 'employee_chat_projection_repairs') && Boolean(db.prepare(
      'SELECT 1 FROM employee_chat_projection_repairs WHERE lead = ?').get(lead)), false);
  }

  function finishProjection(job) {
    const db = open();
    try { immediate(db, () => db.prepare(`DELETE FROM employee_chat_projection_repairs WHERE lead = ? AND EXISTS
      (SELECT 1 FROM customer_dossier_jobs WHERE lead = ? AND generation = ?)`).run(job.lead, job.lead, job.generation)); }
    finally { db.close(); }
  }

  function finishDossier(job, error) {
    const db = open();
    try { immediate(db, () => {
      if (!error) db.prepare('DELETE FROM customer_dossier_jobs WHERE lead = ? AND generation = ?').run(job.lead, job.generation);
      else {
        const blocked = error.retryable === false || (error.status === 409 && error.retryable !== true);
        const delay = error.code === 'history-progress' ? 10000 : error.code === 'waiting-model' ? 60000 : null;
        const due = blocked ? null : now() + (delay ?? Math.min(3600000, 60000 * (2 ** Math.min(job.attempts, 6))));
        db.prepare('UPDATE customer_dossier_jobs SET due = ?, issue = ?, attempts = attempts + 1 WHERE lead = ? AND generation = ?')
          .run(due, error.code === 'waiting-model' ? 'waiting-model' : clean(error.message, 240), job.lead, job.generation);
      }
    }); } finally { db.close(); }
  }

  function saveImportedLeads(leads) {
    if (!leads.length) return;
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      const update = db.prepare('UPDATE employee_chat_leads SET body = ? WHERE id = ? AND owner = ?');
      for (const lead of leads) update.run(JSON.stringify(lead), lead.id, lead.owner?.id ?? '');
      db.exec('COMMIT');
    } finally { db.close(); }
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
      // Both reads use the same SQLite snapshot, including during collector writes.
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

  function legacyLink(db, owner, source) {
    return db.prepare(`SELECT lead FROM local_chats WHERE owner = ? AND source = ?
      UNION SELECT lead FROM employee_chat_legacy_links WHERE owner = ? AND source = ?`).get(owner, source, owner, source);
  }

  function firstResponseEvidence(owners) {
    return projectionValue([firstResponseEvidence, ...(owners || [])], () => readFirstResponseEvidence(owners));
  }

  function readFirstResponseEvidence(owners) {
    const byTarget = new Map();
    const unmatched = new Map();
    if (owners?.length === 0) return { byTarget, unmatched };
    const params = owners || [];
    const inOwners = owners ? ' IN (' + owners.map(() => '?').join(', ') + ')' : '';
    const where = owners ? ' WHERE owner' + inOwners : '';
    return readExisting(db => {
      const slot = (owner, lead) => {
        const key = JSON.stringify([owner, lead]);
        if (!byTarget.has(key)) byTarget.set(key, { messages: [], matched: true });
        return byTarget.get(key);
      };
      for (const table of ['local_chats', 'employee_chat_threads']) {
        if (!readTable(db, table)) continue;
        for (const row of db.prepare(`SELECT DISTINCT owner, lead FROM ${table}${where}`).all(...params)) slot(row.owner, row.lead);
      }
      if (readTable(db, 'local_chat_messages')) {
        const columns = columnsFor(db, 'local_chat_messages');
        for (const { lead, owner, ...message } of db.prepare(`SELECT lead, owner, sent_at at, direction,
          ${columns.has('kind') ? 'kind' : "'text'"} kind, ${columns.has('raw_type') ? 'raw_type' : 'NULL'} raw_type
          FROM local_chat_messages${where} ORDER BY sent_at`).all(...params)) slot(owner, lead).messages.push(message);
      }
      const claims = hasTable(db, 'employee_chat_claims') ? new Map(db.prepare(
        "SELECT id, owner FROM employee_chat_claims WHERE status = 'pending'" + (owners ? ' AND owner' + inOwners : '')
      ).all(...params).map(row => [row.id, row.owner])) : new Map();
      const locals = hasTable(db, 'customers') ? db.prepare(
        "SELECT id, owner_id owner FROM customers WHERE id GLOB 'local-wecom-*'" +
          (owners ? ' AND owner_id' + inOwners : '')).all(...params) : [];
      for (const { id, owner } of [...Array.from(claims, ([id, owner]) => ({ id, owner })), ...locals]) {
        const messages = byTarget.get(JSON.stringify([owner, id]))?.messages;
        if (!messages?.length) continue;
        if (!unmatched.has(owner)) unmatched.set(owner, []);
        unmatched.get(owner).push({ id, claim: claims.has(id), firstAt: messages[0].at, messages });
      }
      return { byTarget, unmatched };
    }, { byTarget, unmatched });
  }

  async function receive(request, context, leadsFor) {
    if (!isCollectorEnabled()) return disabled();
    const actor = actorId(context);
    if (hasAllScope(context)) return reply({ error: '请使用负责此客户的销售账号' }, 403);
    if (typeof context !== 'string') return reply(obsoleteCollector, 426);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: '上传格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return reply({ error: '上传格式有误' }, 400); }
    const rows = parseRows(body?.messages);
    if (typeof body?.source !== 'string' || !digest.test(body.source) || !rows) {
      return reply({ error: '上传的企微会话格式有误' }, 400);
    }
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      if (!isCollectorEnabled()) return disabled();
      withDatabase(db, () => assertActorCurrent(context));
      const lead = withDatabase(db, () => leadsFor(actor).find(row => row.id === body.leadId && row.wecom));
      if (!lead) return reply({ error: '找不到你负责的这位企微客户' }, 404);
      const ownerLink = db.prepare('SELECT source FROM local_chats WHERE owner = ? AND lead = ?').get(actor, lead.id);
      const sourceLink = legacyLink(db, actor, body.source);
      if ((ownerLink && ownerLink.source !== body.source && sourceLink?.lead !== lead.id) || (sourceLink && sourceLink.lead !== lead.id)) {
        db.exec('ROLLBACK');
        return reply({ error: '这个客户与本机单聊的关联有冲突，请核对账号和客户' }, 409);
      }
      if (!ownerLink) db.prepare('INSERT INTO local_chats VALUES (?, ?, ?)').run(actor, lead.id, body.source);
      const changes = upsertMessages(db, actor, lead.id, rows);
      if (changes.newMessages || changes.revisedMessages) markDossier(db, lead.id);
      const { count } = db.prepare('SELECT count(*) count FROM local_chat_messages WHERE owner = ? AND lead = ?').get(actor, lead.id);
      db.exec('COMMIT');
      return reply({ customer: lead.name, stored: count });
    } finally { db.close(); }
  }

  function readLegacyLead(db, owner, id) {
    if (!isLocalWeComCustomerId(id)) return null;
    const stored = (unified ? db.prepare('SELECT body FROM customers WHERE id = ? AND owner_id = ?')
      : db.prepare('SELECT body FROM employee_chat_leads WHERE id = ? AND owner = ?')).get(id, owner);
    return stored ? JSON.parse(stored.body) : null;
  }

  async function onboard(request, actor, leadsFor) {
    if (!isCollectorEnabled()) return disabled();
    if (!actor.tenant || !actor.employee || !actor.owner || hasAllScope(actor) || actor.owner === 'manager') {
      return reply({ error: '请使用公司的销售账号' }, 403);
    }
    if (request.method === 'GET') return reply({ source: currentSource(actor) });
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: '提交格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return reply({ error: '提交格式有误' }, 400); }
    if (typeof body?.source !== 'string' || !digest.test(body.source) || !['confirm', 'batch', 'identify', ...(actor.deviceId ? ['observe'] : [])].includes(body.action)) {
      return reply({ error: '本机来源格式有误' }, 400);
    }
    if (body.collectorProtocolVersion !== collectorProtocolVersion && (actor.deviceId || body.action !== 'confirm')) {
      return reply(obsoleteCollector, 426);
    }
    if (body.action !== 'batch' && Object.hasOwn(body, 'messages')) {
      return problem(400, 'INVALID_CLUES', '预检仅接受识别线索');
    }
    if (body.action === 'confirm') {
      const db = open();
      try {
        db.exec('BEGIN IMMEDIATE');
        if (!isCollectorEnabled()) return disabled();
        const authorized = withDatabase(db, () => actor.assertCurrent?.());
        if (actor.deviceId && (!authorized?.row.verifiedState || authorized.row.verifiedUntil <= now() || authorized.row.verifiedSource !== body.source)) {
          return reply({ error: '请登录你自己的企业微信' }, 403);
        }
        const binding = db.prepare('SELECT employee FROM employee_chat_sources WHERE tenant = ? AND source = ?')
          .get(actor.tenant, body.source);
        if (binding && binding.employee !== actor.employee) {
          return reply({ error: '此本机来源已由另一名员工确认，请在本机切换到自己的企微账号' }, 409);
        }
        db.prepare(`INSERT INTO employee_chat_sources VALUES (?, ?, ?, ?)
          ON CONFLICT (tenant, source) DO UPDATE SET label = excluded.label`)
          .run(actor.tenant, body.source, actor.employee, clean(body.label, 100) || '本机企微来源');
        if (actor.deviceId) {
          const source = db.prepare('SELECT device FROM employee_chat_device_sources WHERE tenant = ? AND source = ?')
            .get(actor.tenant, body.source);
          if (source && source.device !== actor.deviceId) return reply({ error: '此来源属于另一个采集助手' }, 409);
          db.prepare('INSERT OR IGNORE INTO employee_chat_device_sources VALUES (?, ?, ?, ?)')
            .run(actor.tenant, actor.deviceId, body.source, actor.employee);
        } else db.prepare(`INSERT INTO employee_chat_active VALUES (?, ?, ?)
          ON CONFLICT (tenant, employee) DO UPDATE SET source = excluded.source`).run(actor.tenant, actor.employee, body.source);
        db.exec('COMMIT');
        return reply({ source: actor.deviceId ? { source: body.source } : currentSource(actor) });
      } finally { db.close(); }
    }

    const batching = body.action === 'batch';
    if (!isDigest(body.conversation) || (batching && !isDigest(body.batch))) {
      return problem(400, 'INVALID_BATCH', '客户或消息格式有误');
    }
    if (batching && Buffer.byteLength(JSON.stringify(body)) > maxBatchBytes) {
      return problem(413, 'BATCH_TOO_LARGE', '本批消息超过传输上限');
    }
    const participant = validWeComId(body.participantId) ? body.participantId : '';
    const name = clean(body.name, 140);
    const clues = { name, displayName: clean(body.displayName, 140), firstAt: clean(body.firstAt, 40), addedAt: clean(body.addedAt, 40),
      firstOutgoingAt: clean(body.firstOutgoingAt, 40),
      metadata: Object.fromEntries(['mobile', 'english_name', 'organization'].map(key => [key, clean(body.metadata?.[key], 200)])) };
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      if (!isCollectorEnabled()) return disabled();
      const authorized = withDatabase(db, () => actor.assertCurrent?.());
      if (actor.deviceId && (!authorized?.row.verifiedState || authorized.row.verifiedUntil <= now() || authorized.row.verifiedSource !== body.source)) {
        return problem(403, 'VERIFICATION_EXPIRED', '请重新核对本机企业微信账号');
      }
      const active = actor.deviceId ? db.prepare(`SELECT source FROM employee_chat_device_sources
        WHERE tenant = ? AND device = ? AND source = ? AND employee = ?`).get(actor.tenant, actor.deviceId, body.source, actor.employee)
        : db.prepare('SELECT source FROM employee_chat_active WHERE tenant = ? AND employee = ?').get(actor.tenant, actor.employee);
      if (active?.source !== body.source) return problem(409, 'SOURCE_UNCONFIRMED', '请先确认当前本机企微来源');
      const scope = [actor.tenant, body.source, body.conversation];
      const thread = db.prepare('SELECT owner, lead, last_name FROM employee_chat_threads WHERE tenant = ? AND source = ? AND conversation = ?')
        .get(...scope);
      const admission = db.prepare('SELECT * FROM employee_chat_admissions WHERE tenant = ? AND source = ? AND conversation = ?')
        .get(...scope);
      const legacySource = isDigest(body.legacy) ? body.legacy : '';
      const claim = db.prepare(`SELECT * FROM employee_chat_claims WHERE tenant IN (?, '') AND owner = ? AND (
        (source = ? AND (conversation = ? OR (participant_id <> '' AND participant_id = ?))) OR id = ?
      ) ORDER BY status = 'ignored' DESC, conversation = ? DESC LIMIT 1`)
        .get(actor.tenant, actor.owner, body.source, body.conversation, participant || admission?.participant || '', thread?.lead || '', body.conversation);
      if (claim?.status === 'ignored') return batching
        ? problem(409, 'CONVERSATION_IGNORED', '此会话已忽略') : ignoredReply();

      const tenantCorp = authorized?.row.corpId || corpId();
      const inCorp = lead => !tenantCorp || (!isWeComCustomerId(lead.id) && lead.wecom?.corpId == null) || lead.wecom?.corpId === tenantCorp;
      const leads = withDatabase(db, () => leadsFor(actor.owner).filter(lead => lead.owner?.id === actor.owner && inCorp(lead) &&
        (!authorized?.row?.userId || !lead.wecom?.memberId || authorized.row.userId === lead.wecom.memberId)));
      const targetProblem = id => {
        const target = withDatabase(db, () => leadsFor('manager').find(lead => lead.id === id && inCorp(lead)));
        return target?.owner?.id && target.owner.id !== actor.owner
          ? problem(409, 'OWNERSHIP_CHANGED', '此客户已转接给其他负责人')
          : problem(409, 'BINDING_CONFLICT', '此会话关联已变化，请核对');
      };

      if (batching) {
        if (!admission || typeof body.admission !== 'string') {
          return problem(409, 'ADMISSION_REQUIRED', '请先核对会话准入');
        }
        const lead = leads.find(row => row.id === admission.lead && !row.wecom?.removed) ||
          readLegacyLead(db, actor.owner, admission.lead);
        if (!lead) return targetProblem(admission.lead);
        if (admission.token !== body.admission || admission.owner !== actor.owner || thread?.lead !== lead.id ||
            admission.start_at !== startOfOwnership(lead, actor.owner)) {
          return problem(409, 'ADMISSION_CHANGED', '会话关联已变化，请重新核对水位');
        }
        const { admission: _admission, ...payloadFields } = body;
        const payload = hash(payloadFields);
        const saved = db.prepare('SELECT payload, receipt FROM employee_chat_batches WHERE tenant = ? AND source = ? AND batch = ?')
          .get(actor.tenant, body.source, body.batch);
        if (saved) {
          if (saved.payload !== payload) return problem(409, 'BATCH_CHANGED', '此批次内容已变化，请重新读取');
          const receipt = JSON.parse(saved.receipt);
          // A V3 upload may have committed just before the assistant upgraded. Adopt only
          // its existing admitted rows, preserving the original receipt and message counts.
          if (actor.firstBatch && receipt.firstBackfill !== actor.firstBatch) {
            const remember = db.prepare(`INSERT OR IGNORE INTO first_backfill_messages
              SELECT ?, owner, lead, ?, id FROM local_chat_messages WHERE owner = ? AND lead = ? AND id = ?`);
            const rejected = new Set(receipt.rejectedMessages.map(row => row.index));
            for (const [index, row] of body.messages.entries()) {
              if (!rejected.has(index) && Date.parse(row.at) >= admission.start_at) {
                remember.run(actor.firstBatch, body.conversation, actor.owner, lead.id, row.id);
              }
            }
            receipt.firstBackfill = actor.firstBatch;
            db.exec('COMMIT');
          }
          return reply(receipt);
        }
        const rejectedMessages = [];
        const rows = parseRows(body.messages, rejectedMessages);
        if (!rows) return problem(400, 'INVALID_BATCH', '客户或消息格式有误');
        const accepted = rows.filter(row => Date.parse(row.at) >= admission.start_at);
        const legacyBinding = lead.id.startsWith('local-wecom-');
        const receipt = {
          ...(legacyBinding ? { legacyBinding: true } : { customerId: lead.id }),
          ...(actor.firstBatch && { firstBackfill: actor.firstBatch }),
          newCustomers: 0, updatedCustomers: 0, rejectedMessages, beforeOwnership: rows.length - accepted.length,
          ...upsertMessages(db, actor.owner, lead.id, accepted, body.source, body.conversation),
        };
        // Record acknowledged IDs in the same transaction as the canonical messages.
        // This also attributes deduplicated messages previously received from another device.
        if (actor.firstBatch) {
          const remember = db.prepare('INSERT OR IGNORE INTO first_backfill_messages VALUES (?, ?, ?, ?, ?)');
          for (const row of accepted) remember.run(actor.firstBatch, actor.owner, lead.id, body.conversation, row.id);
        }
        if (!legacyBinding && (receipt.newMessages || receipt.revisedMessages)) markDossier(db, lead.id);
        db.prepare('INSERT INTO employee_chat_batches (tenant, source, batch, payload, receipt, conversation) VALUES (?, ?, ?, ?, ?, ?)')
          .run(actor.tenant, body.source, body.batch, payload, JSON.stringify(receipt), body.conversation);
        db.exec('COMMIT');
        return reply(receipt);
      }

      const sourceBinding = participant && db.prepare(`SELECT lead, method FROM employee_chat_participants
        WHERE tenant = ? AND source = ? AND participant_id = ?`).get(actor.tenant, body.source, participant);
      const deviceBinding = !sourceBinding && participant && actor.employee && (() => {
        const rows = db.prepare(`SELECT DISTINCT p.lead, p.method FROM employee_chat_participants p
          JOIN employee_chat_device_sources d USING (tenant, source)
          WHERE p.tenant = ? AND d.employee = ? AND p.participant_id = ?`).all(actor.tenant, actor.employee, participant);
        return rows.length === 1 ? rows[0] : null;
      })();
      const binding = sourceBinding || deviceBinding;
      const legacy = legacySource && legacyLink(db, actor.owner, legacySource);
      const externalId = validWeComId(body.externalId) ? body.externalId : '';
      const external = externalId && !claim?.acted_by ? leads.filter(lead => isWeComCustomerId(lead.id) && !lead.wecom?.local &&
        !lead.wecom?.removed && lead.wecom?.externalId === externalId) : [];
      const explicit = [binding?.lead, claim?.target, thread?.lead, claim?.acted_by ? null : legacy?.lead, ...external.map(lead => lead.id)]
        .filter(id => id && !isPendingChatId(id));
      const ids = new Set(explicit);
      if (ids.size > 1 || (admission?.participant && participant && admission.participant !== participant)) {
        return problem(409, 'BINDING_CONFLICT', '此会话的客户关联存在冲突，请先核对');
      }
      const [existingId] = ids;
      let existing = leads.find(lead => lead.id === existingId && !lead.wecom?.removed);
      const legacyBinding = existingId?.startsWith('local-wecom-');
      if (!existing) existing = readLegacyLead(db, actor.owner, existingId);
      if (existingId && !existing) return targetProblem(existingId);

      // Previous releases could bind on time alone. Re-check those associations before issuing a first V2 grant.
      if (!admission && !claim?.acted_by && existing) {
        const weak = binding ? ['name+time', 'added-time'].includes(binding.method) : thread && db.prepare(
          "SELECT 1 FROM employee_chat_participants WHERE tenant = ? AND source = ? AND lead = ? AND method IN ('name+time', 'added-time') LIMIT 1"
        ).get(actor.tenant, body.source, thread.lead);
        if (weak && !external.some(lead => lead.id === existing.id)) {
          const checked = matchConversation(clues, leads, { ownerId: actor.owner });
          if (checked.decision !== 'bind' || checked.leadId !== existing.id) {
            return problem(409, 'BINDING_CONFLICT', '历史会话关联缺少佐证，请重新核对');
          }
        }
      }

      let matched;
      if (!existing) {
        const boundLeadIds = boundChatLeads(db, actor.tenant);
        for (const row of withDatabase(db, () => readFile('chat-workspace.json', {}))?.bindings || []) boundLeadIds.add(row.leadId);
        const candidates = leads.filter(lead => isWeComCustomerId(lead.id));
        matched = matchConversation(clues, candidates, { ownerId: actor.owner });
        if (matched.decision === 'bind' && boundLeadIds.has(matched.leadId)) {
          const selected = candidates.find(candidate => candidate.id === matched.leadId);
          const transferred = startOfOwnership(selected, actor.owner) && !db.prepare(
            'SELECT 1 FROM employee_chat_threads WHERE tenant = ? AND owner = ? AND lead = ? LIMIT 1')
            .get(actor.tenant, actor.owner, selected.id);
          const otherDevice = actor.deviceId && participant && db.prepare(`SELECT 1 FROM employee_chat_participants p
            JOIN employee_chat_device_sources d USING (tenant, source)
            WHERE p.tenant = ? AND p.lead = ? AND d.device <> ? AND d.employee = ? LIMIT 1`)
            .get(actor.tenant, matched.leadId, actor.deviceId, actor.employee);
          const thisDevice = actor.deviceId && db.prepare(`SELECT 1 FROM employee_chat_threads t
            JOIN employee_chat_device_sources d USING (tenant, source)
            WHERE t.tenant = ? AND t.lead = ? AND d.device = ? LIMIT 1`)
            .get(actor.tenant, matched.leadId, actor.deviceId);
          if (!transferred && (!otherDevice || thisDevice)) matched = { decision: 'suggest', suggestions: matched.suggestions };
        }
      }
      const automatic = !claim?.legacy && !claim?.acted_by && matched?.decision === 'bind' ? matched : null;
      const lead = existing || leads.find(row => row.id === automatic?.leadId);
      if (lead && body.expectedCustomerId && body.expectedCustomerId !== lead.id) {
        return problem(409, 'BINDING_CONFLICT', '此会话关联的是其他客户');
      }
      if (!lead || body.action === 'observe') {
        if (lead) return reply({ observed: true });
        const id = claim?.id || pendingChatId(actor.tenant, body.source, body.conversation);
        db.prepare(`INSERT INTO employee_chat_claims
          (id, tenant, source, conversation, name, owner, owner_name, external_id, participant_id, suggestions, clues_only, match_clues)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT (id) DO UPDATE SET suggestions = excluded.suggestions, match_clues = excluded.match_clues`).run(id, ...scope, name || '企微客户',
          actor.owner, actor.name || actor.owner, externalId, participant, JSON.stringify(matched?.suggestions || []), JSON.stringify(clues));
        db.prepare(`INSERT OR IGNORE INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)`)
          .run(...scope, actor.owner, id, name || '企微客户');
        db.exec('COMMIT');
        return reply({ eligible: false, code: 'REVIEW_REQUIRED', pendingClaim: 1, claimId: id });
      }

      const at = new Date(now()).toISOString();
      if (!legacyBinding && !bindParticipant(db, { tenant: actor.tenant, source: body.source, participant, lead: lead.id,
        method: automatic?.method || 'migration', at })) return problem(409, 'BINDING_CONFLICT', '参与者已关联其他客户');
      if (claim?.status === 'pending') {
        moveLocalChatIdentity(db, claim.id, lead.id, messageFingerprint);
        db.prepare("UPDATE employee_chat_claims SET status = 'attached', target = ?, acted_at = ? WHERE id = ?")
          .run(lead.id, at, claim.id);
        markDossier(db, lead.id);
      }
      const rename = lead.localWeComImported && thread && name && lead.name === thread.last_name && name !== lead.name;
      if (rename) {
        if (unified) withDatabase(db, () => unified.updateCustomer(lead.id, current => ({ ...current, name })));
        else db.prepare('UPDATE employee_chat_leads SET body = ? WHERE id = ? AND owner = ?')
          .run(JSON.stringify({ ...lead, name }), lead.id, actor.owner);
        markDossier(db, lead.id);
      }
      db.prepare(`INSERT INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (tenant, source, conversation) DO UPDATE SET last_name = excluded.last_name, owner = excluded.owner, lead = excluded.lead`)
        .run(...scope, actor.owner, lead.id, name || thread?.last_name || lead.name || '企微客户');
      const startAt = startOfOwnership(lead, actor.owner);
      const token = admission?.lead === lead.id && admission.owner === actor.owner && admission.start_at === startAt
        ? admission.token : randomUUID();
      db.prepare(`INSERT INTO employee_chat_admissions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (tenant, source, conversation) DO UPDATE SET token = excluded.token, owner = excluded.owner,
          lead = excluded.lead, start_at = excluded.start_at, participant = excluded.participant, legacy_source = excluded.legacy_source`)
        .run(...scope, token, actor.owner, lead.id, startAt, participant || admission?.participant || '', legacySource || admission?.legacy_source || '');
      db.exec('COMMIT');
      return reply({ eligible: true, admission: token, startAt, ...(rename && { updatedCustomers: 1 }),
        ...(legacyBinding ? { legacyBinding: true } : { customerId: lead.id }) });
    } finally { db.close(); }
  }

  function commitCustomerAnalysis(changes) {
    const target = storage || workbenchFor(folder);
    target.transaction(() => {
      for (const [name, body] of changes) target.writeFile(name, body);
    });
  }

  // Count only committed messages from this person's admitted archive through the frozen cutoff.
  function backfillEvidence(batch) {
    return readExisting(db => {
      const counts = db.prepare(`SELECT lead, count(*) AS count, sum(direction = 'incoming') AS incoming
        FROM local_chat_messages m WHERE owner = ? AND sent_at <= ? AND (chat_source = ? OR EXISTS (
          SELECT 1 FROM first_backfill_messages h WHERE h.batch = ? AND h.owner = m.owner AND h.lead = m.lead AND h.id = m.id
        )) GROUP BY lead`)
        .all(batch.person, new Date(batch.cutoff).toISOString(), batch.source, batch.id);
      const claims = db.prepare(`SELECT id, name, suggestions FROM employee_chat_claims
        WHERE tenant = ? AND owner = ? AND source = ? AND status = 'pending'
          AND NOT (coalesce(julianday(json_extract(match_clues, '$.firstAt')), julianday(json_extract(match_clues, '$.addedAt')), 0) > julianday(?)
            AND coalesce(julianday(json_extract(match_clues, '$.addedAt')), 1e20) > julianday(?))`)
        .all(batch.tenant, batch.person, batch.source, new Date(batch.cutoff).toISOString(), new Date(batch.cutoff).toISOString())
        .map(row => ({ id: row.id, name: row.name, candidates: JSON.parse(row.suggestions).map(item => item.leadId) }));
      const acknowledged = new Set(db.prepare(`SELECT DISTINCT b.conversation FROM employee_chat_batches b
        JOIN employee_chat_claims c USING (tenant, source, conversation)
        WHERE b.tenant = ? AND b.source = ? AND c.owner = ? AND c.target = json_extract(b.receipt, '$.customerId')
          AND json_array_length(json_extract(b.receipt, '$.rejectedMessages')) = 0`).all(batch.tenant, batch.source, batch.person)
        .map(row => row.conversation));
      return { messages: new Map(counts.map(row => [row.lead, row])), claims, acknowledged };
    }, { messages: new Map(), claims: [] });
  }

  function claimEvents(id) {
    return projectionValue([claimEvents, id], () => readExisting(db => readTable(db, 'employee_chat_claim_events') ?
      db.prepare('SELECT lead, body FROM employee_chat_claim_events' + (id === undefined ? '' : ' WHERE lead = ?') +
        ' ORDER BY rowid DESC').all(...(id === undefined ? [] : [id]))
        .map(row => [row.lead, JSON.parse(row.body)]) : [], []));
  }

  function coverage(tenant) {
    const rows = new Map(coveragePeople().map(({ id, name }) => [id, { ownerId: id, name, total: 0, bound: 0, suggested: 0, none: 0 }]));
    const ensure = (ownerId, name) => {
      if (!rows.has(ownerId)) rows.set(ownerId, { ownerId, name: name || ownerId, total: 0, bound: 0, suggested: 0, none: 0 });
      return rows.get(ownerId);
    };
    const count = (owner, name, key, amount = 1) => {
      const row = ensure(owner, name);
      row[key] += amount;
      row.total += amount;
    };
    readExisting(db => {
      if (hasTable(db, 'employee_chat_threads')) {
        for (const { owner, count: amount } of db.prepare(`SELECT owner, count(*) count FROM employee_chat_threads
          WHERE tenant IN (?, '') AND lead GLOB 'WECOM-*' GROUP BY owner`).all(tenant)) count(owner, null, 'bound', amount);
      }
      if (hasTable(db, 'local_chats')) {
        const uncounted = hasTable(db, 'employee_chat_threads') ? `AND NOT EXISTS
          (SELECT 1 FROM employee_chat_threads t WHERE t.owner = c.owner AND t.lead = c.lead AND t.tenant IN (?, ''))` : '';
        for (const { owner, lead } of db.prepare(`SELECT owner, lead FROM local_chats c
          WHERE (lead GLOB 'WECOM-*' OR lead GLOB 'local-wecom-*') ${uncounted}`).all(...(uncounted ? [tenant] : []))) {
          count(owner, null, isWeComCustomerId(lead) ? 'bound' : 'none');
        }
      }
      if (hasTable(db, 'employee_chat_threads')) {
        for (const { owner, count: amount } of db.prepare(`SELECT t.owner, count(*) count FROM employee_chat_threads t
          WHERE t.tenant IN (?, '') AND t.lead GLOB 'local-wecom-*' GROUP BY t.owner`).all(tenant)) count(owner, null, 'none', amount);
      }
      if (hasTable(db, 'employee_chat_claims')) {
        const column = tableColumns(db, 'employee_chat_claims').has('suggestions') ? 'suggestions' : "'[]'";
        for (const { owner, owner_name, suggestions } of db.prepare(`SELECT owner, owner_name, ${column} suggestions
          FROM employee_chat_claims WHERE tenant IN (?, '') AND status = 'pending'`).all(tenant)) {
          count(owner, owner_name, JSON.parse(suggestions).length ? 'suggested' : 'none');
        }
      }
    });
    return [...rows.values()];
  }

  function applyClaim(db, actor, leads, scope, params, body, bulk) {
    const manager = hasAllScope(actor) || actor.owner === 'manager';
    const reason = clean(body.reason, 500);
    const legacyProjection = name => {
      const staged = db.prepare('SELECT body FROM customer_identity_files WHERE name = ?').get(name);
      return staged ? JSON.parse(staged.body) : readFile(name);
    };
    const claim = db.prepare(`SELECT c.* FROM employee_chat_claims c WHERE ${scope} AND c.id = ?`).get(...params, body.id);
    if (!claim || (actor.dataScope === 'TEAM' && !canAccessOwner(actor, claim.owner, 'claims:manage'))) {
      return reply({ error: '找不到这条待认领会话' }, 404);
    }
    const state = { attach: 'attached', create: 'created', ignore: 'ignored' }[body.action];
    if (claim.status !== 'pending') {
      if (claim.status === state && (state !== 'attached' || claim.target === body.customerId)) {
        return reply({ ok: true, customerId: claim.target });
      }
      return reply({ error: '此会话已处理，请刷新列表' }, 409);
    }
    if (bulk && (JSON.parse(claim.suggestions)[0]?.leadId !== body.customerId ||
      !leads.some(lead => lead.id === body.customerId && lead.owner?.id === claim.owner && !lead.wecom?.removed))) {
      return reply({ error: '最可能的候选已变更，请刷新列表重新核对' }, 409);
    }
    const actedAt = new Date(now()).toISOString();
    const legacy = claim.legacy ? JSON.parse(claim.legacy) : null;
    let target;
    if (state === 'attached') {
      target = leads.find(lead => lead.id === body.customerId && isWeComCustomerId(lead.id));
      if (!target?.owner || (!manager && target.owner.id !== claim.owner)) return reply({ error: '请选择同一负责人名下的企微客户' }, 403);
    } else if (state === 'created') {
      if (!reason) return reply({ error: '请说明为什么需要建立独立客户' }, 400);
      if (!claim.owner) return reply({ error: '此会话负责人待确认，请先并入已有客户' }, 409);
      const tenantCorp = corpId();
      if (!/^ww[A-Za-z0-9]+$/.test(tenantCorp)) return reply({ error: '请先配置公司的企微 CorpID' }, 503);
      if (claim.external_id && leads.some(lead => !lead.wecom?.local && lead.wecom?.corpId === tenantCorp &&
        lead.wecom?.externalId === claim.external_id)) return reply({ error: '这个企微身份已有客资，请核对后并入' }, 409);
      const externalId = 'local-' + claim.id.slice(6);
      target = { id: weComCustomerId(tenantCorp, externalId), name: claim.name, owner: { id: claim.owner, name: claim.owner_name },
        source: '企微本机会话认领', enteredAt: null, importedAt: actedAt, stage: '待首联', events: [],
        wecom: { corpId: tenantCorp, externalId, local: true }, localWeComImported: true };
      if (leads.some(lead => lead.id === target.id)) return reply({ error: '此会话已有客户，请刷新列表' }, 409);
    }
    if (target) {
      if (leadBusy(target.id)) return reply({ error: '客户资料正在更新，请稍后重新认领' }, 409);
      if (state === 'attached' && !bindParticipant(db, { tenant: claim.tenant || actor.tenant, source: claim.source,
        participant: claim.participant_id, lead: target.id, method: 'manual-attach', at: actedAt })) {
        return reply({ error: '该参与者已关联其他客户，请先核对归属' }, 409);
      }
      moveLocalChatIdentity(db, claim.id, target.id, messageFingerprint);
      const merged = mergeIdentityLeads(target, legacy, actedAt);
      let changedLeads;
      if (unified) {
        withDatabase(db, () => {
          if (state === 'created') unified.insertCustomer(merged);
          else if (legacy) unified.updateCustomer(target.id, () => merged);
        });
      } else if (state === 'created') {
        db.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)').run(target.id, target.owner.id, JSON.stringify(merged));
      } else if (legacy && target.localWeComImported) {
        db.prepare('UPDATE employee_chat_leads SET body = ? WHERE id = ?').run(JSON.stringify(merged), target.id);
      } else if (legacy) {
        changedLeads = (legacyProjection('leads.json') || []).map(row => row.id === target.id ? merged : row);
      }
      const event = { id: claim.id, type: 'identity-claim', at: actedAt, actor: actor.name || actor.owner,
        employeeId: actor.employee || actor.owner, action: body.action,
        crossOwner: target.owner.id !== claim.owner, fromOwner: { id: claim.owner, name: claim.owner_name },
        text: state === 'created' ? '认领会话并建立独立客户 · ' + reason : '会话已并入客户', ...(reason ? { reason } : {}) };
      db.prepare('INSERT OR REPLACE INTO employee_chat_claim_events VALUES (?, ?, ?)').run(claim.id, target.id, JSON.stringify(event));
      if (unified) withDatabase(db, () => mergeFollowupIdentity(unified, claim.id, target.id, actedAt));
      if (legacy) {
        const move = [{ from: claim.id, to: target.id, owner: target.owner.id }];
        if (unified) withDatabase(db, () => {
          const files = planIdentityFiles(folder, move, { read: name => name === 'leads.json' ? undefined : readFile(name) });
          for (const [name, body] of files) unified.writeFile(name, JSON.parse(body));
          for (const { id, body } of unified.listCustomers()) {
            const updated = rewriteIdentityReferences(body, claim.id, target.id);
            if (JSON.stringify(updated) !== JSON.stringify(body)) unified.updateCustomer(id, () => updated);
          }
        });
        else stageIdentityFiles(db, planIdentityFiles(folder, move, { leads: changedLeads, read: legacyProjection }));
      }
      markDossier(db, target.id, true);
    }
    db.prepare(`UPDATE employee_chat_claims SET status = ?, target = ?, acted_by = ?, acted_at = ?, reason = ?
      WHERE id = ?`).run(state, target?.id ?? null, actor.employee || actor.owner, actedAt, reason, claim.id);
    if (state === 'ignored') purgeIgnored(db, claim.id);
    withDatabase(db, () => onClaimChanged?.(claim.tenant, claim.owner, claim.source, claim.conversation, Boolean(target?.owner.id === claim.owner && claim.clues_only)));
    return reply({ ok: true, customerId: target?.id ?? null });
  }

  function changeBinding(db, actor, leads, body, manager, scope, params) {
    const tenant = actor.tenant;
    const keys = [tenant, body.source, body.conversation];
    const thread = db.prepare(`SELECT * FROM employee_chat_threads WHERE tenant = ? AND source = ? AND conversation = ?`)
      .get(...keys);
    const allowedOwner = id => manager || (actor.dataScope === 'TEAM'
      ? canAccessOwner(actor, id, 'claims:manage') : id === actor.owner);
    if (!thread || !allowedOwner(thread.owner)) {
      return problem(404, 'BINDING_NOT_FOUND', '找不到此会话关联');
    }
    const oldClaim = db.prepare('SELECT * FROM employee_chat_claims WHERE tenant = ? AND source = ? AND conversation = ? LIMIT 1').get(...keys);
    if (isPendingChatId(thread.lead)) {
      if (!oldClaim?.acted_by || oldClaim.status !== 'pending') return problem(404, 'BINDING_NOT_FOUND', '找不到此会话关联');
      if (body.action === 'unbind') return reply({ ok: true, claimId: oldClaim.id, customerId: null });
      const target = leads.find(lead => lead.id === body.customerId && lead.owner?.id === thread.owner && !lead.wecom?.removed);
      if (!target) return problem(403, 'BINDING_FORBIDDEN', '请选择同一负责人名下的企微客户');
      const result = applyClaim(db, actor, leads, scope, params, { ...body, id: oldClaim.id, action: 'attach' }, false);
      if (result.ok) db.prepare('INSERT OR IGNORE INTO employee_chat_projection_repairs VALUES (?)').run(target.id);
      return result;
    }
    const current = leads.find(lead => lead.id === thread.lead);
    const target = body.action === 'rebind' && leads.find(lead => lead.id === body.customerId && isWeComCustomerId(lead.id) &&
      !lead.wecom?.removed && lead.owner?.id === thread.owner && lead.wecom?.corpId === current?.wecom?.corpId);
    if (!allowedOwner(current?.owner?.id) || (body.action === 'rebind' && !target)) {
      return problem(403, 'BINDING_FORBIDDEN', '请选择同一负责人名下的企微客户');
    }
    if (target?.id === thread.lead) return reply({ ok: true, customerId: target.id });
    if (leadBusy(thread.lead) || target && leadBusy(target.id)) return problem(409, 'BINDING_BUSY', '客户资料正在更新');
    const admission = db.prepare('SELECT * FROM employee_chat_admissions WHERE tenant = ? AND source = ? AND conversation = ?').get(...keys);
    const participant = admission?.participant || oldClaim?.participant_id || '';
    if (participant && db.prepare(`SELECT 1 FROM employee_chat_admissions WHERE tenant = ? AND source = ?
      AND participant = ? AND conversation <> ? AND lead = ? LIMIT 1`).get(tenant, body.source, participant, body.conversation, thread.lead)) {
      return problem(409, 'BINDING_HISTORY_AMBIGUOUS', '该参与者关联了多个会话，需先核对会话来源');
    }
    const sibling = db.prepare(`SELECT 1 FROM employee_chat_threads WHERE owner = ? AND lead = ?
      AND (tenant <> ? OR source <> ? OR conversation <> ?) LIMIT 1`).get(thread.owner, thread.lead, ...keys);
    const legacy = db.prepare(`SELECT source FROM local_chats WHERE owner = ? AND lead = ?
      UNION SELECT source FROM employee_chat_legacy_links WHERE owner = ? AND lead = ?`)
      .all(thread.owner, thread.lead, thread.owner, thread.lead);
    const ambiguous = sibling || legacy.some(row => row.source !== admission?.legacy_source);
    if (ambiguous && db.prepare("SELECT 1 FROM local_chat_messages WHERE owner = ? AND lead = ? AND chat_source = '' LIMIT 1")
      .get(thread.owner, thread.lead)) {
      return problem(409, 'BINDING_HISTORY_AMBIGUOUS', '历史正文来自多个关联，需先核对来源');
    }
    const ids = db.prepare(`SELECT id FROM local_chat_messages WHERE owner = ? AND lead = ?
      AND ((chat_source = ? AND chat_key = ?) OR (chat_source = '' AND ?))`)
      .all(thread.owner, thread.lead, body.source, body.conversation, ambiguous ? 0 : 1);
    const deleteMessage = db.prepare('DELETE FROM local_chat_messages WHERE owner = ? AND lead = ? AND id = ?');
    const deleteRevision = db.prepare('DELETE FROM local_chat_revisions WHERE owner = ? AND lead = ? AND id = ?');
    for (const { id } of ids) {
      deleteRevision.run(thread.owner, thread.lead, id);
      deleteMessage.run(thread.owner, thread.lead, id);
    }
    db.prepare('DELETE FROM employee_chat_admissions WHERE tenant = ? AND source = ? AND conversation = ?').run(...keys);
    db.prepare(`DELETE FROM employee_chat_batches WHERE tenant = ? AND source = ?
      AND (conversation = ? OR (conversation = '' AND json_extract(receipt, '$.customerId') = ?))`)
      .run(...keys, thread.lead);
    if (participant) db.prepare('DELETE FROM employee_chat_participants WHERE tenant = ? AND source = ? AND participant_id = ? AND lead = ?')
      .run(tenant, body.source, participant, thread.lead);
    for (const table of ['local_chats', 'employee_chat_legacy_links']) {
      db.prepare(`DELETE FROM ${table} WHERE owner = ? AND lead = ? AND source = ?`)
        .run(thread.owner, thread.lead, admission?.legacy_source || '');
    }
    const id = oldClaim?.id || pendingChatId(...keys);
    const at = new Date(now()).toISOString();
    db.prepare(`INSERT INTO employee_chat_claims
      (id, tenant, source, conversation, name, owner, owner_name, participant_id, acted_by, acted_at, reason, clues_only)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT (id) DO UPDATE SET status = 'pending', target = NULL, acted_by = excluded.acted_by,
        acted_at = excluded.acted_at, reason = excluded.reason, legacy = NULL, suggestions = '[]', clues_only = 1`)
      .run(id, ...keys, thread.last_name, thread.owner, current?.owner?.name || thread.owner,
        participant, actor.employee || actor.owner, at, clean(body.reason, 500));
    db.prepare('UPDATE employee_chat_threads SET lead = ? WHERE tenant = ? AND source = ? AND conversation = ?').run(id, ...keys);
    db.prepare('DELETE FROM employee_chat_claim_events WHERE claim = ?').run(id);
    markDossier(db, thread.lead, true);
    db.prepare('INSERT OR IGNORE INTO employee_chat_projection_repairs VALUES (?)').run(thread.lead);
    if (target) {
      const result = applyClaim(db, actor, leads, scope, params, { ...body, id, action: 'attach' }, false);
      if (!result.ok) return result;
      db.prepare('INSERT OR IGNORE INTO employee_chat_projection_repairs VALUES (?)').run(target.id);
    }
    return reply({ ok: true, claimId: id, customerId: target?.id || null, recompute: true });
  }

  // 页内「待认领」标签上的数字：销售只算自己的，老板算全部。
  // 自动认领复用首次识别的证据和阈值；旧记录只有名称时保留人工核对。
  // 系统会话和同事之间的会话直接忽略。
  const systemChat = /^(智能助理|企业邮箱|文件传输助手|微信团队|企业微信团队|微盘|日程|审批|打卡|汇报|公告)$/;
  const plainName = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, '') : '';
  function autoResolveClaims(leadsFor, { colleagues = [], tenant } = {}) {
    if (storage?.readOnly || !existsSync(filename)) return { attached: 0, ignored: 0 };
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      if (!hasTable(db, 'employee_chat_claims')) { db.exec('ROLLBACK'); return { attached: 0, ignored: 0 }; }
      const pending = db.prepare("SELECT id, name, owner, match_clues, acted_by, legacy FROM employee_chat_claims WHERE status = 'pending' AND (? IS NULL OR tenant = ?)")
        .all(tenant ?? null, tenant ?? null);
      if (!pending.length) { db.exec('ROLLBACK'); return { attached: 0, ignored: 0 }; }
      const leads = withDatabase(db, () => leadsFor('manager'));
      const staff = new Set([...colleagues, ...leads.flatMap(lead => [lead.owner?.name, lead.wecom?.memberName])].map(plainName).filter(Boolean));
      const bound = boundChatLeads(db);
      const actor = { owner: 'manager', employee: 'auto-claim', name: '系统自动认领', tenant: '' };
      let attached = 0, ignored = 0;
      for (const claim of pending) {
        if (claim.acted_by || claim.legacy) continue;
        const parts = String(claim.name || '').split('、').map(plainName).filter(part => part && !staff.has(part));
        const ignore = systemChat.test(String(claim.name || '').trim()) || !parts.length;
        if (ignore) {
          if (applyClaim(db, actor, leads, '1 = 1', [], { id: claim.id, action: 'ignore', reason: '系统或同事会话，自动忽略' }).ok) ignored++;
          continue;
        }
        const match = matchConversation(JSON.parse(claim.match_clues || 'null') || { name: claim.name },
          leads.filter(lead => isWeComCustomerId(lead.id) && (!corpId() || lead.wecom?.corpId === corpId())), { ownerId: claim.owner });
        if (match.decision !== 'bind' || bound.has(match.leadId) || leadBusy(match.leadId)) continue;
        if (applyClaim(db, actor, leads, '1 = 1', [], { id: claim.id, action: 'attach', customerId: match.leadId }).ok) {
          bound.add(match.leadId);
          attached++;
        }
      }
      db.exec('COMMIT');
      if (!unified) flushIdentityFiles(db, folder);
      return { attached, ignored };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 已经结束 */ }
      throw error;
    } finally { db.close(); }
  }

  // 每位销售最后一条同步进来的聊天时间，用来判断「几天没回」该算到哪天为止
  function ownerLatest() {
    return readExisting(db => hasTable(db, 'local_chat_messages') ? new Map(db.prepare(
      'SELECT owner, max(sent_at) last FROM local_chat_messages GROUP BY owner').all().map(row => [row.owner, Date.parse(row.last)])) : new Map(), new Map());
  }

  function pendingClaimCount(tenant, owner) {
    if (!tenant || !owner) return 0;
    if (owner.dataScope === 'TEAM') return readExisting(db => hasTable(db, 'employee_chat_claims') ?
      db.prepare("SELECT owner FROM employee_chat_claims WHERE tenant IN (?, '') AND status = 'pending'").all(tenant)
        .filter(row => canReadOwner(owner, row.owner)).length : 0, 0);
    const manager = hasAllScope(owner);
    return readExisting(db => hasTable(db, 'employee_chat_claims')
      ? db.prepare("SELECT count(*) n FROM employee_chat_claims c WHERE c.tenant IN (?, '') AND c.status = 'pending'" +
        (manager ? '' : ' AND c.owner = ?')).get(...(manager ? [tenant] : [tenant, actorId(owner)])).n : 0, 0);
  }

  async function claims(request, actor, leadsFor) {
    if (!actor.tenant || !actor.owner) return reply({ error: '请使用公司的销售账号' }, 403);
    const manager = hasAllScope(actor) || actor.owner === 'manager';
    const team = actor.dataScope === 'TEAM';
    const scope = "c.tenant IN (?, '')" + (manager || team ? '' : ' AND c.owner = ?');
    const params = manager || team ? [actor.tenant] : [actor.tenant, actor.owner];
    if (request.method === 'GET') {
      const visible = team ? new Set(leadsFor(actor).map(lead => lead.id)) : null;
      return reply({ ...(manager ? { coverage: coverage(actor.tenant) } : {}), claims: readExisting(db => hasTable(db, 'employee_chat_claims')
      ? db.prepare(`SELECT c.id, c.name, c.conversation, c.owner ownerId, c.owner_name ownerName,
          ${tableColumns(db, 'employee_chat_claims').has('suggestions') ? 'c.suggestions' : "'[]'"} suggestions,
          coalesce(s.label, nullif(c.source, ''), '历史会话') source,
          (SELECT count(*) FROM local_chat_messages WHERE lead = c.id) messageCount,
          (SELECT max(sent_at) FROM local_chat_messages WHERE lead = c.id) lastAt,
          (SELECT count(*) FROM local_chat_messages WHERE lead = c.id AND direction = 'incoming') incomingCount,
          (SELECT json_group_array(json_object('from', direction, 'text', substr(body, 1, 90), 'at', sent_at)) FROM
            (SELECT direction, body, sent_at FROM local_chat_messages WHERE lead = c.id ORDER BY sent_at DESC LIMIT 3)) preview
        FROM employee_chat_claims c LEFT JOIN employee_chat_sources s ON s.tenant = c.tenant AND s.source = c.source
        WHERE ${scope} AND c.status = 'pending' ORDER BY lastAt DESC, c.id`).all(...params)
        .filter(row => !team || canReadOwner(actor, row.ownerId))
        .map(({ suggestions, preview, ...row }) => ({ ...row, preview: JSON.parse(preview || '[]').reverse(),
          suggestions: JSON.parse(suggestions).filter(item => !visible || visible.has(item.leadId)) })) : [], []) });
    }
    if (request.method !== 'POST') return reply({ error: '操作方式不支持' }, 405);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: '提交格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return reply({ error: '提交格式有误' }, 400); }
    const bulk = body?.action === 'attach-bulk';
    const changing = ['unbind', 'rebind'].includes(body?.action);
    if (bulk && !manager) return reply({ error: '请使用老板账号批量认领' }, 403);
    const selections = bulk && Array.isArray(body.selections) ? body.selections : [body];
    if (changing ? (!isDigest(body.source) || !isDigest(body.conversation) || !clean(body.reason, 500))
      : selections.length === 0 || selections.length > 200 || !selections.every(item => isPendingChatId(item?.id) &&
      (bulk ? isWeComCustomerId(item.customerId) : ['attach', 'create', 'ignore'].includes(item.action)))) {
      return reply({ error: '请选择待认领会话和操作（每次最多 200 条）' }, 400);
    }
    if (bulk && (new Set(selections.map(item => item.id)).size !== selections.length ||
      new Set(selections.map(item => item.customerId)).size !== selections.length)) {
      return reply({ error: '同一客户被选中多次，请逐条核对这些会话' }, 409);
    }
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      withDatabase(db, () => assertActorCurrent(actor));
      const leads = withDatabase(db, () => leadsFor('manager'));
      if (changing) {
        const result = changeBinding(db, actor, leads, body, manager, scope, params);
        if (result.ok) db.exec('COMMIT');
        return result;
      }
      for (const item of selections) {
        const result = applyClaim(db, actor, leads, scope, params, bulk ? { ...item, action: 'attach' } : item, bulk);
        if (!result.ok) return result;
        if (!bulk) {
          db.exec('COMMIT');
          if (!unified) flushIdentityFiles(db, folder);
          return result;
        }
      }
      db.exec('COMMIT');
      if (!unified) flushIdentityFiles(db, folder);
      return reply({ ok: true, attached: selections.length });
    } finally { db.close(); }
  }

  return { summary, latestSummary, backfillEvidence, firstResponseEvidence, receive, onboard, claims, pendingClaimCount, autoResolveClaims, ownerLatest, claimEvents, importedLeads, saveImportedLeads,
    queueDossier, dossierJobs, dossierJob, finishDossier, projectionPending, finishProjection, commitCustomerAnalysis };
}
import { actorId, assertActorCurrent, canAccessOwner, canReadOwner, hasAllScope } from './core/authorization.mjs';
