#!/usr/bin/env node
import { humanOutgoing } from '../sales-inbox/collector/archive-messages.mjs';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { bindParticipant, boundChatLeads, hasTable, migratedChatId, moveLocalChatIdentity, tableColumns } from '../sales-inbox/customer-identity-db.mjs';
import { flushIdentityFiles, identityFiles, mergeIdentityLeads, planIdentityFiles, readIdentityJson,
  rewriteIdentityReferences, stageIdentityFiles } from '../sales-inbox/customer-identity-data.mjs';
import { messageFingerprint, openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { isWeComCustomerId, validWeComId } from '../sales-inbox/wecom-leads.mjs';
import { matchConversation } from '../sales-inbox/conversation-matcher.mjs';
import { hasCompletedMigration } from '../sales-inbox/store/migrate.mjs';
import { databaseName, insertCustomer, putDocument } from '../sales-inbox/store/schema.mjs';
import { entriesFor, files, isSingle } from '../sales-inbox/store/layout.mjs';
import { mergeFollowupIdentity } from '../sales-inbox/followup-identity.mjs';

const chatFile = 'employee-wecom-chats.sqlite';
const noticeFile = 'wecom-notifications.sqlite';
const oldId = id => typeof id === 'string' && id.startsWith('local-wecom-');
const chatKeys = ['local_chat_messages', 'local_chat_revisions', 'local_chats', 'employee_chat_threads',
  'employee_chat_legacy_links', 'employee_chat_claim_events', 'employee_chat_participants', 'customer_dossier_jobs'];
function withRead(file, read, fallback) {
  if (!existsSync(file)) return fallback;
  // Opening the original database read-only can still write its WAL shared-memory file.
  const directory = mkdtempSync(join(tmpdir(), 'sales-identity-read-'));
  const copy = join(directory, 'data.sqlite');
  try {
    copyFileSync(file, copy);
    if (existsSync(file + '-wal')) copyFileSync(file + '-wal', copy + '-wal');
    const db = new DatabaseSync(copy, { readOnly: true });
    try { return read(db); } finally { db.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

function findOldReferences(data, ids) {
  if (!data || typeof data !== 'object') return;
  for (const [key, value] of Object.entries(data)) {
    const possible = key.replace(/^(?:[a-f0-9]{64}:|\d{4}-\d{2}-\d{2}\|)/, '');
    if (oldId(possible)) ids.add(possible);
    if (['id', 'lead', 'leadId', 'customerId', 'reviewLeadId', 'businessKey', 'local'].includes(key) && oldId(value)) ids.add(value);
    findOldReferences(value, ids);
  }
}

function scanLocal(db) {
  const ids = new Set();
  const tables = [];
  function scan(table, column, condition = '') {
    if (!hasTable(db, table)) return;
    for (const row of db.prepare(`SELECT DISTINCT ${column} id FROM ${table} ${condition}`).all()) {
      if (oldId(row.id)) { ids.add(row.id); if (!tables.includes(table)) tables.push(table); }
    }
  }
  for (const table of chatKeys) scan(table, 'lead', "WHERE lead GLOB 'local-wecom-*'");
  scan('employee_chat_leads', 'id', "WHERE id GLOB 'local-wecom-*'");
  scan('employee_chat_batches', "json_extract(receipt, '$.customerId')");
  scan('employee_chat_batches', "json_extract(receipt, '$.legacyCustomerId')");
  scan('employee_chat_claims', 'target', "WHERE target GLOB 'local-wecom-*'");
  const stored = hasTable(db, 'employee_chat_leads') ? db.prepare('SELECT id, owner, body FROM employee_chat_leads').all() : [];
  const threads = hasTable(db, 'employee_chat_threads') ? db.prepare("SELECT * FROM employee_chat_threads WHERE lead GLOB 'local-wecom-*' ORDER BY rowid").all() : [];
  const links = hasTable(db, 'local_chats') ? db.prepare("SELECT * FROM local_chats WHERE lead GLOB 'local-wecom-*' ORDER BY rowid").all() : [];
  const owners = new Map();
  for (const table of ['local_chat_messages', 'local_chat_revisions', 'employee_chat_legacy_links']) {
    if (hasTable(db, table)) for (const row of db.prepare(`SELECT DISTINCT lead, owner FROM ${table} WHERE lead GLOB 'local-wecom-*'`).all()) {
      if (row.owner && !owners.has(row.lead)) owners.set(row.lead, row.owner);
    }
  }
  const staged = hasTable(db, 'customer_identity_files') ?
    db.prepare('SELECT name FROM customer_identity_files ORDER BY name').all().map(row => row.name) : [];
  const firstAt = new Map(hasTable(db, 'local_chat_messages') ? db.prepare(`
    SELECT lead, sent_at, min(julianday(sent_at)) FROM local_chat_messages
    WHERE lead GLOB 'local-wecom-*' GROUP BY lead`).all().map(row => [row.lead, row.sent_at]) : []);
  const firstOutgoing = new Map();
  if (hasTable(db, 'local_chat_messages')) {
    const columns = tableColumns(db, 'local_chat_messages');
    for (const row of db.prepare(`SELECT lead, owner, direction, sent_at at,
      ${columns.has('kind') ? 'kind' : "'text'"} kind, ${columns.has('raw_type') ? 'raw_type' : 'NULL'} raw_type
      FROM local_chat_messages WHERE lead GLOB 'local-wecom-*' AND direction = 'outgoing' ORDER BY julianday(sent_at)`).all()) {
      if (humanOutgoing(row) && Number.isFinite(Date.parse(row.at))) {
        const key = JSON.stringify([row.owner, row.lead]);
        if (!firstOutgoing.has(key)) firstOutgoing.set(key, row.at);
      }
    }
  }
  return { ids, tables, stored, threads, links, owners, staged, firstAt, firstOutgoing, bound: boundChatLeads(db) };
}

function validateVerified(config, canonical, local) {
  const byLocal = new Map();
  const warnings = [];
  for (const [id, entry] of Object.entries(config?.verifiedDialogue || {})) {
    if (!oldId(entry?.local)) continue;
    const origin = local.get(entry.local);
    const row = config.rows?.[id];
    if (!canonical.has(id) || (row && entry.recordId && row !== entry.recordId) ||
        (origin?.owner?.id && entry.owner && entry.owner !== origin.owner.id)) {
      warnings.push(`${entry.local} 的原验收映射不一致，使用其他可验证的归属依据。`);
      continue;
    }
    if (byLocal.has(entry.local) && byLocal.get(entry.local) !== id) {
      byLocal.set(entry.local, null);
      warnings.push(`${entry.local} 的原验收映射指向多个客户，转为待认领。`);
      continue;
    }
    byLocal.set(entry.local, id);
  }
  return { byLocal, warnings };
}

function readConsolidated(db, name, fallback) {
  if (name === 'leads.json') return db.prepare('SELECT body FROM customers ORDER BY rowid').all().map(row => JSON.parse(row.body));
  const namespace = files[name];
  const rows = db.prepare('SELECT key, body FROM documents WHERE namespace = ? ORDER BY rowid').all(namespace);
  if (!rows.length) return fallback;
  if (isSingle(namespace)) return JSON.parse(rows[0].body);
  if (rows.length === 1 && rows[0].key === 'value' && rows[0].body === 'null') return null;
  return Object.fromEntries(rows.map(row => [row.key, JSON.parse(row.body)]));
}

function plan(folder, at, consolidated = null) {
  const dbName = consolidated ? databaseName : chatFile;
  const read = (name, fallback) => consolidated && Object.hasOwn(files, name) ? readConsolidated(consolidated, name, fallback)
    : readIdentityJson(join(folder, name), fallback);
  const file = join(folder, dbName);
  const scan = withRead(file, scanLocal, { ids: new Set(), tables: [], stored: [], threads: [], links: [], owners: new Map(),
    staged: [], firstAt: new Map(), firstOutgoing: new Map(), bound: new Set() });
  const ids = scan.ids;
  const notices = withRead(join(folder, noticeFile), db => hasTable(db, 'wecom_notifications')
    ? db.prepare("SELECT DISTINCT lead FROM wecom_notifications WHERE lead GLOB 'local-wecom-*'").all().map(row => row.lead) : [], []);
  for (const id of notices) ids.add(id);

  const existing = read('leads.json', []);
  const legacy = read('lead.json', null);
  const target = read('customer-dossier-target.json', null);
  const configuredTenant = read('sales-feishu-company.json', null)?.tenantKey || '';
  for (const name of identityFiles) findOldReferences(read(name, null), ids);
  const sqlite = new Map(scan.stored.map(row => {
    const lead = JSON.parse(row.body);
    return [row.id, { ...lead, id: row.id, owner: { id: row.owner, name: lead.owner?.name || row.owner } }];
  }));
  const contacts = new Map(existing.map(row => [row.id, row]));
  if (legacy?.id && ((!consolidated && !existsSync(join(folder, 'leads.json'))) || oldId(legacy.id)) &&
      !contacts.has(legacy.id)) contacts.set(legacy.id, legacy);
  const all = new Map([...contacts, ...sqlite]);
  const canonical = new Map([...all].filter(([id, lead]) => isWeComCustomerId(id) && lead.wecom));
  const { byLocal, warnings } = validateVerified(target, canonical, all);
  const bound = new Set([...scan.bound, ...byLocal.values(),
    ...(read('chat-workspace.json', null)?.bindings || []).map(row => row.leadId)]);
  const threadsById = Map.groupBy(scan.threads, row => row.lead);
  const firstLink = new Map(scan.links.map(row => [row.lead, row]));
  const moves = [];
  for (const from of [...ids].sort()) {
    const lead = all.get(from);
    const threads = threadsById.get(from) || [];
    const source = threads[0] || firstLink.get(from);
    const owner = lead?.owner?.id || source?.owner || scan.owners.get(from) || '';
    const name = lead?.name || threads[0]?.last_name || '历史企微会话';
    const verified = byLocal.get(from);
    const metadata = lead?.metadata ?? lead?.wecom?.metadata;
    const history = Array.isArray(lead?.profile?.chats) ? lead.profile.chats : [];
    const firstAt = [scan.firstAt.get(from), lead?.firstAt, ...history.map(row => row.at)]
      .filter(value => Number.isFinite(Date.parse(value))).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    let match = !verified && owner ? matchConversation({ name, displayName: threads[0]?.last_name,
      metadata, firstAt, firstOutgoingAt: scan.firstOutgoing.get(JSON.stringify([owner, from])), addedAt: lead?.addedAt ?? lead?.wecom?.addedAt }, [...canonical.values()],
    { ownerId: owner, boundLeadIds: bound }) : { decision: 'none', suggestions: [] };
    if (verified === null && match.decision === 'bind') match = { decision: 'suggest', suggestions: match.suggestions };
    const targetId = verified || (match.decision === 'bind' ? match.leadId : '');
    const tenants = [...new Set(threads.map(row => row.tenant).filter(Boolean))];
    if (tenants.length > 1) throw new Error(`${from} 关联了多个公司来源，请先人工核对归属。`);
    const candidate = lead?.participantId ?? lead?.wecom?.participantId;
    const location = { tenant: tenants[0] || configuredTenant, source: source?.source || '',
      participant: threads.length <= 1 && validWeComId(candidate) ? candidate : '' };
    if (targetId) {
      const current = all.get(targetId);
      const merged = lead ? mergeIdentityLeads(current, lead, at) : current;
      all.set(targetId, merged);
      (sqlite.has(targetId) ? sqlite : contacts).set(targetId, merged);
      bound.add(targetId);
      moves.push({ from, to: targetId, name, owner: merged.owner?.id || '', method: verified ? 'verified' : 'matched',
        match: verified ? null : match, ...location });
    } else {
      moves.push({ from, to: migratedChatId(from), name, owner, method: 'pending',
        match, ...location, conversation: source?.conversation || '',
        ownerName: lead?.owner?.name || owner || '未确认负责人',
        legacy: lead ? rewriteIdentityReferences(lead, from, migratedChatId(from)) : {} });
    }
    contacts.delete(from);
    sqlite.delete(from);
  }
  const legacyMove = moves.find(move => move.from === legacy?.id);
  const targetIds = new Set(moves.filter(move => move.method !== 'pending').map(move => move.to));
  const duplicates = Map.groupBy(existing, row => row.id);
  for (const id of targetIds) if (duplicates.get(id)?.length > 1 || (duplicates.has(id) && sqlite.has(id))) {
    throw new Error(`${id} 有多份主客户记录，请先人工核对。`);
  }
  const leads = moves.length ? [
    ...existing.filter(row => !oldId(row.id)).map(row => targetIds.has(row.id) ? contacts.get(row.id) : row),
    ...[...contacts.values()].filter(row => !duplicates.has(row.id)),
  ] : undefined;
  const updatedLegacy = legacyMove ? legacyMove.method === 'pending' ? null : all.get(legacyMove.to) : undefined;
  let updatedTarget;
  if (target?.verifiedDialogue && moves.length) {
    const migrated = new Set(moves.map(move => move.from));
    const kept = Object.fromEntries(Object.entries(target.verifiedDialogue).filter(([, entry]) => !migrated.has(entry?.local)));
    if (Object.keys(kept).length !== Object.keys(target.verifiedDialogue).length) {
      updatedTarget = { ...target };
      if (Object.keys(kept).length) updatedTarget.verifiedDialogue = kept;
      else delete updatedTarget.verifiedDialogue;
    }
  }
  const changes = planIdentityFiles(folder, moves, { leads, dossierTarget: updatedTarget, legacyLead: updatedLegacy, read });
  return { moves, sqlite, notices, changes, staged: scan.staged,
    report: { counts: Object.fromEntries(['verified', 'matched', 'pending']
      .map(method => [method, moves.filter(move => move.method === method).length])),
      customers: moves.map(({ from, to, method, match, name, owner }) => ({ from, to, method, match, name, owner })),
      json: [...changes.keys()], sqlite: {
        ...(moves.length ? { [dbName]: [...new Set([...scan.tables, 'employee_chat_claims', 'employee_chat_participants',
          'customer_identity_files'])] } : {}),
        ...(notices.length ? { [noticeFile]: ['wecom_notifications', 'wecom_notification_identity_history'] } : {}),
      }, warnings, staged: scan.staged } };
}

function backup(folder, planned, at) {
  const directory = join(folder, '.customer-identity-backups', at.replaceAll(/[:.]/g, '-') + '-' + randomUUID());
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const copied = [];
  const created = [];
  for (const name of new Set([...planned.changes.keys(), ...Object.keys(planned.report.sqlite)])) {
    const source = join(folder, name);
    const destination = join(directory, name);
    if (!existsSync(source)) { created.push(name); continue; }
    if (name.endsWith('.sqlite')) withRead(source, db => db.prepare('VACUUM INTO ?').run(destination));
    else copyFileSync(source, destination);
    copied.push(name);
  }
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ at, copied, created }, null, 2) + '\n', { mode: 0o600 });
  return directory;
}

function saveConsolidated(db, planned) {
  const documents = {
    transaction: work => work(),
    doc(namespace) {
      return {
        get(key) {
          const row = db.prepare('SELECT body FROM documents WHERE namespace = ? AND key = ?').get(namespace, key);
          return row && JSON.parse(row.body);
        },
        entries: () => db.prepare('SELECT key, body FROM documents WHERE namespace = ?').all(namespace)
          .map(row => [row.key, JSON.parse(row.body)]),
        set: (key, value) => putDocument(db, namespace, key, value),
        delete: key => db.prepare('DELETE FROM documents WHERE namespace = ? AND key = ?').run(namespace, key),
      };
    },
  };
  for (const move of planned.moves) {
    mergeFollowupIdentity(documents, move.from, move.to, new Date().toISOString());
    db.prepare('DELETE FROM customers WHERE id = ?').run(move.from);
  }
  for (const [name, body] of planned.changes) {
    const rows = entriesFor(name, JSON.parse(body));
    if (name === 'leads.json') {
      const read = db.prepare('SELECT body FROM customers WHERE id = ?');
      const update = db.prepare(`UPDATE customers SET owner_id = ?, body = ?, version = version + 1, updated_at = ?
        WHERE id = ?`);
      for (const [id, lead] of rows) {
        const current = read.get(id);
        if (!current) insertCustomer(db, lead);
        else if (current.body !== JSON.stringify(lead)) update.run(lead.owner?.id ?? null, JSON.stringify(lead), new Date().toISOString(), id);
      }
    } else {
      const namespace = files[name];
      const keep = new Set(rows.map(([key]) => key));
      for (const { key } of db.prepare('SELECT key FROM documents WHERE namespace = ?').all(namespace)) {
        if (!keep.has(key)) db.prepare('DELETE FROM documents WHERE namespace = ? AND key = ?').run(namespace, key);
      }
      for (const [key, row] of rows) putDocument(db, namespace, key, row);
    }
  }
}

function moveNotices(db, planned) {
  db.exec(`CREATE TABLE IF NOT EXISTS notice.wecom_notification_identity_history (
    type TEXT, lead TEXT, batch TEXT, recipient TEXT, body TEXT,
    PRIMARY KEY (type, lead, batch, recipient)
  )`);
  const select = db.prepare('SELECT * FROM notice.wecom_notifications WHERE lead = ?');
  const save = db.prepare(`INSERT INTO notice.wecom_notifications
    (type, lead, batch, recipient, body, status, reason, attempts, next_at, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(type, lead, batch, recipient) DO UPDATE SET status = excluded.status, reason = excluded.reason,
      next_at = NULL, attempts = max(attempts, excluded.attempts), updated = max(updated, excluded.updated)
    WHERE excluded.status IN ('sent', 'dry-run') AND status NOT IN ('sent', 'dry-run')`);
  for (const move of planned.moves) {
    for (const row of select.all(move.from)) {
      db.prepare('INSERT OR IGNORE INTO notice.wecom_notification_identity_history VALUES (?, ?, ?, ?, ?)')
        .run(row.type, move.to, row.batch, row.recipient, JSON.stringify({ ...row, lead: move.to }));
      const status = row.next_at != null ? 'skipped' : row.status;
      save.run(row.type, move.to, row.batch, row.recipient, row.body, status,
        status !== row.status ? '客户身份已迁移，原通知停止发送' : row.reason, row.attempts, null, row.updated);
    }
    db.prepare('DELETE FROM notice.wecom_notifications WHERE lead = ?').run(move.from);
  }
}

export function migrateCustomerIdentity(folder, { apply = false, now = Date.now } = {}) {
  const unified = hasCompletedMigration(folder);
  const at = new Date(now()).toISOString();
  const path = join(folder, unified ? databaseName : chatFile);
  let planned = unified ? withRead(path, db => plan(folder, at, db)) : plan(folder, at);
  if (!apply) return { mode: 'dry-run', ...planned.report };
  if (!unified && planned.staged.length) {
    const recovery = new DatabaseSync(path);
    try { flushIdentityFiles(recovery, folder); } finally { recovery.close(); }
    planned = plan(folder, at);
  }
  if (!planned.moves.length) return { mode: 'apply', backup: null, ...planned.report };

  // Apply only with the workbench stopped. All changed originals are snapshotted before any mutation.
  const backupDirectory = backup(folder, planned, at);
  const db = openLocalWeComDatabase(path);
  try {
    if (planned.notices.length) db.prepare('ATTACH DATABASE ? AS notice').run(join(folder, noticeFile));
    db.exec('BEGIN IMMEDIATE');
    for (const move of planned.moves) {
      if (move.method === 'pending') {
        db.prepare(`INSERT INTO employee_chat_claims
          (id, tenant, source, conversation, name, owner, owner_name, legacy, participant_id, suggestions)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(move.to, move.tenant, move.source, move.conversation,
          move.name, move.owner, move.ownerName, JSON.stringify(move.legacy), move.participant, JSON.stringify(move.match.suggestions));
      }
      moveLocalChatIdentity(db, move.from, move.to, messageFingerprint);
      if (move.method !== 'pending' && !bindParticipant(db, { ...move, lead: move.to, method: 'migration', at })) {
        throw new Error(`${move.from} 的参与者已关联另一位客户，请先核对旧数据。`);
      }
      db.prepare('DELETE FROM employee_chat_leads WHERE id = ?').run(move.from);
    }
    for (const id of new Set(planned.moves.map(move => move.to))) {
      const lead = planned.sqlite.get(id);
      if (lead) db.prepare('UPDATE employee_chat_leads SET body = ? WHERE id = ?').run(JSON.stringify(lead), id);
    }
    if (planned.notices.length) moveNotices(db, planned);
    if (unified) saveConsolidated(db, planned);
    else stageIdentityFiles(db, planned.changes);
    db.exec('COMMIT');
    if (!unified) flushIdentityFiles(db, folder);
  } catch (error) {
    throw new Error(`客户身份迁移未完整结束。备份目录：${backupDirectory}。原因：${error.message}`, { cause: error });
  } finally { db.close(); }
  return { mode: 'apply', backup: backupDirectory, ...planned.report };
}

function main(argv) {
  const flags = new Set();
  let folder;
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (['--apply', '--dry-run'].includes(value)) flags.add(value);
    else if (value === '--data-dir' && argv[index + 1] && !argv[index + 1].startsWith('--')) folder = argv[++index];
    else throw new Error('用法：node scripts/migrate-customer-identity.mjs --data-dir <数据目录> [--dry-run | --apply]');
  }
  if (flags.size > 1) throw new Error('请只指定 --dry-run 或 --apply。');
  folder ||= process.env.DSH_SALES_LAB_DATA;
  if (!folder || !existsSync(folder)) throw new Error('请通过 --data-dir 指定已存在的工作台数据目录。');
  console.log(JSON.stringify(migrateCustomerIdentity(resolve(folder), { apply: flags.has('--apply') }), null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
