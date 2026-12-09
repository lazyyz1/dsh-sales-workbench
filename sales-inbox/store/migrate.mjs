import { existsSync, fsyncSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, renameSync,
  rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { connect, databaseName, ensureSchema, immediate, insertCustomer, legacyChatDatabaseName, putDocument } from './schema.mjs';
import { entriesFor, files, parseJson, sha256 } from './layout.mjs';

const migration = 'json-and-employee-chats-v1';
const journalName = 'workbench.sqlite.migration';
const chatTables = ['local_chats', 'local_chat_messages', 'local_chat_revisions', 'first_backfill_messages', 'employee_chat_sources',
  'employee_chat_active', 'employee_chat_threads', 'employee_chat_batches', 'customer_dossier_jobs',
  'employee_chat_claims', 'employee_chat_claim_events', 'employee_chat_legacy_links', 'employee_chat_participants',
  'employee_chat_device_sources', 'employee_chat_admissions', 'employee_chat_projection_repairs'];
const quote = name => '"' + name.replaceAll('"', '""') + '"';
const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
const completed = db => hasTable(db, 'workbench_migrations') &&
  !!db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?').get(migration);

function readRegular(file) {
  if (!lstatSync(file).isFile()) throw new Error('迁移源必须是普通文件：' + file);
  return readFileSync(file);
}

function recoverJournal(folder, restore) {
  const journal = join(folder, journalName);
  if (!existsSync(journal)) return new Map();
  const records = parseJson(readRegular(journal));
  if (!Array.isArray(records)) throw new Error('迁移恢复日志无效');
  const retired = new Map();
  for (const { name, hash } of records) {
    if (!Object.hasOwn(files, name) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('迁移恢复日志条目无效');
    const source = join(folder, name);
    const archive = source + '.migrated';
    if (!existsSync(archive)) {
      if (!existsSync(source)) throw new Error('找不到迁移原文件：' + name);
      continue;
    }
    if (existsSync(source) || sha256(readRegular(archive)) !== hash) throw new Error('无法安全恢复迁移原文件：' + name);
    if (restore) renameSync(archive, source);
    else retired.set(name, archive);
  }
  if (restore) rmSync(journal);
  return retired;
}

function snapshot(folder, retired = new Map()) {
  return Object.keys(files).flatMap(name => {
    const path = retired.get(name) ?? join(folder, name);
    if (!existsSync(path)) return [];
    const bytes = readRegular(path);
    try {
      const value = parseJson(bytes);
      const rows = entriesFor(name, value);
      return [{ name, bytes, value, rows, namespace: files[name] }];
    } catch (error) {
      throw new Error('迁移源格式不正确：' + name + '（' + error.message + '）', { cause: error });
    }
  });
}

function verify(name, actual, expected) {
  if (actual.length !== expected.length || actual.some((row, index) =>
    sha256(JSON.stringify(row)) !== sha256(JSON.stringify(expected[index])))) {
    throw new Error('迁移数量或内容哈希不匹配：' + name);
  }
}

function importFile(db, { name, namespace, rows }) {
  if (name === 'leads.json') {
    for (const [, lead] of rows) insertCustomer(db, lead);
    verify(name, db.prepare('SELECT id, body FROM customers ORDER BY rowid').all().map(row => [row.id, JSON.parse(row.body)]), rows);
  } else {
    for (const [key, value] of rows) putDocument(db, namespace, key, value);
    verify(name, db.prepare('SELECT key, body FROM documents WHERE namespace = ? ORDER BY rowid').all(namespace)
      .map(row => [row.key, JSON.parse(row.body)]), rows);
  }
}

function copyEmployeeChats(db, folder) {
  const filename = join(folder, legacyChatDatabaseName);
  if (!existsSync(filename)) return [];
  const source = connect(filename, true);
  try {
    source.exec('BEGIN');
    for (const table of chatTables) {
      const schema = source.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
      if (!schema) continue;
      db.exec(schema.sql);
      const rows = source.prepare('SELECT * FROM ' + quote(table) + ' ORDER BY rowid').all();
      const columns = source.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(table).map(row => row.name);
      const insert = db.prepare('INSERT INTO ' + quote(table) + ' VALUES (' + columns.map(() => '?').join(', ') + ')');
      for (const row of rows) insert.run(...columns.map(column => row[column]));
      verify(table, db.prepare('SELECT * FROM ' + quote(table) + ' ORDER BY rowid').all(), rows);
      for (const { sql } of source.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table)) {
        db.exec(sql);
      }
    }
    if (hasTable(source, 'employee_chat_leads')) {
      const rows = source.prepare('SELECT id, owner, body FROM employee_chat_leads ORDER BY rowid').all();
      const read = db.prepare('SELECT id, owner_id owner, body FROM customers WHERE id = ?');
      for (const row of rows) {
        const lead = JSON.parse(row.body);
        if (!lead?.id || lead.id !== row.id || lead.owner?.id !== row.owner) throw new Error('本机客资 ID 或归属不一致');
        insertCustomer(db, lead);
        verify('employee_chat_leads', [read.get(row.id)], [{ ...row, body: JSON.stringify(lead) }]);
      }
    }
    return hasTable(source, 'customer_identity_files')
      ? source.prepare('SELECT name, body FROM customer_identity_files ORDER BY name').all() : [];
  } finally { source.close(); }
}

function replayLegacyProjection(db, staged, localIds) {
  for (const { name, body } of staged) {
    if (!Object.hasOwn(files, name)) throw new Error('旧身份迁移暂存文件名无效');
    if (name === 'leads.json') {
      const remove = db.prepare('DELETE FROM customers WHERE id = ?');
      for (const { id } of db.prepare('SELECT id FROM customers').all()) if (!localIds.has(id)) remove.run(id);
    } else {
      db.prepare('DELETE FROM documents WHERE namespace = ?').run(files[name]);
    }
    const rows = entriesFor(name, parseJson(Buffer.from(body)));
    if (name === 'leads.json') {
      for (const [, lead] of rows) insertCustomer(db, lead);
      const read = db.prepare('SELECT body FROM customers WHERE id = ?');
      verify(name, rows.map(([id]) => [id, JSON.parse(read.get(id).body)]), rows);
    } else importFile(db, { name, namespace: files[name], rows });
  }
}

function writeDurably(file, bytes) {
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

export function hasCompletedMigration(folder) {
  const filename = join(folder, databaseName);
  if (!existsSync(filename)) return false;
  // A checkpointed database can be inspected without creating WAL sidecars.
  // A live WAL must be consulted if present.
  const db = existsSync(filename + '-wal') ? connect(filename, true)
    : new DatabaseSync(new URL('?immutable=1', pathToFileURL(filename)), { readOnly: true });
  try { return completed(db); } finally { db.close(); }
}

export function migrateJsonToSqlite(folder, { apply = false, now = Date.now } = {}) {
  if (hasCompletedMigration(folder)) return { status: 'completed', files: [] };
  const overview = rows => rows.map(({ name, namespace, rows, bytes }) =>
    ({ file: name, namespace, count: rows.length, sha256: sha256(bytes) }));
  if (!apply) return { status: 'dry-run', files: overview(snapshot(folder, recoverJournal(folder, false))) };

  const filename = join(folder, databaseName);
  mkdirSync(folder, { recursive: true });
  const db = connect(filename);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL');
    return immediate(db, () => {
      if (completed(db)) return { status: 'completed', files: [] };
      recoverJournal(folder, true);
      ensureSchema(db);
      const source = snapshot(folder);
      for (const { name } of source) {
        if (existsSync(join(folder, name + '.migrated'))) throw new Error('迁移归档文件已存在：' + name);
      }
      const filesReport = overview(source);
      let backup = null;
      if (source.length) {
        backup = join(folder, 'workbench-backups', new Date(now()).toISOString().replaceAll(':', '-') + '-' + randomUUID());
        mkdirSync(backup, { recursive: true });
        for (const { name, bytes } of source) {
          const path = join(backup, name);
          writeDurably(path, bytes);
          if (!readFileSync(path).equals(bytes)) throw new Error('迁移备份核对失败：' + name);
        }
        writeDurably(join(backup, 'manifest.json'), JSON.stringify(filesReport, null, 2) + '\n');
      }
      for (const file of source) importFile(db, file);
      const jsonIds = new Set(db.prepare('SELECT id FROM customers').all().map(row => row.id));
      const staged = copyEmployeeChats(db, folder);
      const localIds = new Set(db.prepare('SELECT id FROM customers').all().map(row => row.id).filter(id => !jsonIds.has(id)));
      replayLegacyProjection(db, staged, localIds);
      if (!source.some(file => file.name === 'leads.json') && !staged.some(row => row.name === 'leads.json')) {
        const previous = staged.find(row => row.name === 'lead.json');
        const legacy = previous ? parseJson(Buffer.from(previous.body)) : source.find(file => file.name === 'lead.json')?.value;
        if (legacy?.id) {
          insertCustomer(db, legacy);
          const actual = db.prepare('SELECT body FROM customers WHERE id = ?').get(legacy.id);
          verify('lead.json', [JSON.parse(actual.body)], [legacy]);
        }
      }
      db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run(migration, new Date(now()).toISOString());
      if (source.length) {
        for (const { name, bytes } of source) {
          if (!readRegular(join(folder, name)).equals(bytes)) throw new Error('迁移期间原文件发生变化：' + name);
        }
        const temporary = join(backup, 'rename-journal');
        writeDurably(temporary, JSON.stringify(filesReport.map(({ file, sha256 }) => ({ name: file, hash: sha256 }))));
        renameSync(temporary, join(folder, journalName));
        for (const { name } of source) renameSync(join(folder, name), join(folder, name + '.migrated'));
      }
      return { status: 'applied', files: filesReport, backup };
    });
  } catch (error) {
    // Reacquire the same lock before compensating for completed filesystem renames.
    try { immediate(db, () => { if (!completed(db)) recoverJournal(folder, true); }); }
    catch (recoveryError) { throw new AggregateError([error, recoveryError], '迁移失败且原文件恢复遇到错误'); }
    throw error;
  } finally { db.close(); }
}
