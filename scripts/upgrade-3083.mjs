#!/usr/bin/env node
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { connect, databaseName } from '../sales-inbox/store/schema.mjs';
import { parseJson, sha256 } from '../sales-inbox/store/layout.mjs';
import { hasCompletedMigration, migrateJsonToSqlite } from '../sales-inbox/store/migrate.mjs';
import { hasTable } from '../sales-inbox/customer-identity-db.mjs';
import { isWeComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createWorkbenchConfig, masterKeyFile, readLegacyConfig, readLegacyDeployment, readOptionalConfig } from '../sales-inbox/workbench-config.mjs';
import { migratePeople } from './migrate-people.mjs';
import { migrateCustomerIdentity } from './migrate-customer-identity.mjs';

const lockName = '.upgrade-3083.lock';
const journalName = '.upgrade-3083-recovery.json';
const completedName = '.upgrade-3083-report.json';
const backupRoot = '.upgrade-3083-backups';
const chatName = 'employee-wecom-chats.sqlite';
const ignored = new Set([lockName, journalName, backupRoot]);
const managed = name => name === masterKeyFile || name === completedName ||
  /\.(?:json|sqlite)(?:-wal|-shm|\.migrated|\.migration)?$/.test(name);
const tracked = folder => readdirSync(folder).filter(name => !ignored.has(name) && managed(name)).sort();
const save = (file, content) => {
  const staging = file + '.upgrade-tmp';
  writeFileSync(staging, content, { mode: 0o600, flush: true });
  renameSync(staging, file);
};
const json = value => JSON.stringify(value, null, 2) + '\n';
const fingerprints = folder => new Map(tracked(folder).map(name => {
  const path = join(folder, name);
  if (!lstatSync(path).isFile()) throw new Error('升级数据只接受普通文件');
  return [name, sha256(readFileSync(path))];
}));
const same = (before, after) => before.size === after.size && [...before].every(([name, hash]) => after.get(name) === hash);
const read = (folder, name) => parseJson(readFileSync(join(folder, name)));

function copyFiles(source, target, names) {
  for (const name of names) writeFileSync(join(target, name), readFileSync(join(source, name)), { mode: 0o600, flush: true });
}

function withLock(folder, work) {
  const path = join(folder, lockName);
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('升级锁无效');
    try { process.kill(pid, 0); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      rmSync(path);
    }
  }
  try { writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600, flush: true }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('另一个升级进程正在使用此目录');
  }
  try { return work(); } finally { rmSync(path); }
}

function backup(folder, before) {
  const dir = join(folder, backupRoot, randomUUID());
  const originals = join(dir, 'originals');
  mkdirSync(originals, { recursive: true, mode: 0o700 });
  copyFiles(folder, originals, before.keys());
  if (!same(before, fingerprints(originals))) throw new Error('升级备份核对失败');
  const check = mkdtempSync(join(tmpdir(), 'sales-upgrade-snapshot-'));
  try {
    copyFiles(originals, check, before.keys());
    mkdirSync(join(dir, 'sqlite'), { mode: 0o700 });
    for (const name of before.keys()) if (name.endsWith('.sqlite')) {
      const db = connect(join(check, name), true);
      try { db.prepare('VACUUM INTO ?').run(join(dir, 'sqlite', name)); }
      finally { db.close(); }
    }
  } finally { rmSync(check, { force: true, recursive: true }); }
  save(join(dir, 'manifest.json'), json({ folder, files: [...before] }));
  return dir;
}

function manifest(folder, dir) {
  if (!existsSync(dir) || dirname(realpathSync.native(dir)) !== realpathSync.native(join(folder, backupRoot))) {
    throw new Error('备份目录须来自当前数据目录的升级备份');
  }
  const value = read(dir, 'manifest.json');
  if (typeof value.folder !== 'string' || realpathSync.native(value.folder) !== folder || !Array.isArray(value.files) || value.files.some(row =>
    !Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || basename(row[0]) !== row[0] ||
    ignored.has(row[0]) || !managed(row[0]) || !/^[0-9a-f]{64}$/.test(row[1]))) throw new Error('升级备份清单无效');
  if (!same(new Map(value.files), fingerprints(join(dir, 'originals')))) throw new Error('升级备份内容校验失败');
  return value;
}

function restore(folder, dir) {
  const { files } = manifest(folder, dir);
  const before = new Set(files.map(([name]) => name));
  for (const name of tracked(folder)) if (!before.has(name)) rmSync(join(folder, name));
  for (const name of before) save(join(folder, name), readFileSync(join(dir, 'originals', name)));
  rmSync(join(folder, journalName), { force: true });
  return { restoredFiles: before.size };
}

function counts(folder) {
  const consolidated = hasCompletedMigration(folder);
  const data = { json: 0, sqlite: 0, people: 0, customers: 0, contacts: 0, messages: 0, pending: 0, tables: {} };
  for (const file of tracked(folder)) if (file.endsWith('.json') && file !== completedName) {
    const value = read(folder, file);
    data.tables[file] = Array.isArray(value) ? value.length : Object.keys(value || {}).length;
    data.json += data.tables[file];
  }
  const sqliteFiles = tracked(folder).filter(file => file.endsWith('.sqlite') && !(file === chatName && consolidated));
  for (const file of sqliteFiles) {
    const db = connect(join(folder, file), true);
    try {
      for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
        const count = db.prepare('SELECT count(*) n FROM "' + name.replaceAll('"', '""') + '"').get().n;
        data.tables[file + '/' + name] = count;
        data.sqlite += count;
      }
      if (file === databaseName && hasTable(db, 'customers')) {
        data.customers = data.tables[file + '/customers'];
        data.contacts = db.prepare('SELECT id FROM customers').all().filter(row => isWeComCustomerId(row.id)).length;
      }
      if (file === chatName) data.customers += data.tables[file + '/employee_chat_leads'] || 0;
      data.messages += data.tables[file + '/local_chat_messages'] || 0;
      data.pending += data.tables[file + '/employee_chat_claims'] || 0;
      data.people += data.tables[file + '/people'] || 0;
    } finally { db.close(); }
  }
  if (!consolidated) {
    const leads = readOptionalConfig(folder, 'leads.json', []);
    data.customers += leads.length;
    data.contacts = leads.filter(row => isWeComCustomerId(row.id)).length;
  }
  return data;
}

function backfillCheck(stage) {
  const state = readOptionalConfig(stage, 'wecom-sync.state.json');
  const count = Object.values(state.seen || {}).filter(row => row.baseline === true).length;
  return { remaining: count, completed: Number(Boolean(state.backfillDone) && count === 0),
    checkpointAvailable: Number(existsSync(join(stage, 'wecom-sync.state.json'))) };
}

function run(folder, source, { apply, links, env, beforePublish }) {
  if (existsSync(join(folder, journalName))) {
    if (!apply) throw new Error('发现上次升级中断，请停服后重新执行 --apply 恢复');
    restore(folder, read(folder, journalName).backup);
  }
  if (existsSync(join(folder, completedName))) return {
    report: { ...read(folder, completedName), alreadyApplied: 1 }, backup: null,
  };
  const before = fingerprints(folder);
  const stage = mkdtempSync(join(tmpdir(), 'sales-upgrade-3083-'));
  try {
    const saved = apply ? backup(folder, before) : null;
    copyFiles(folder, stage, before.keys());
    if (!same(before, fingerprints(stage))) throw new Error('升级副本与源不一致');
    const beforeCounts = counts(stage);
    const workHome = [source, join(source, 'sales-inbox')].find(dir => existsSync(join(dir, 'wecom-sync.config.json'))) || stage;
    const legacy = readLegacyConfig({ folder: stage, workerHome: existsSync(join(stage, 'wecom-sync.config.json')) ? stage : workHome,
      deployment: readLegacyDeployment(source), env });
    const configure = () => createWorkbenchConfig(stage, { env, legacy: () => legacy });
    // R1 rewrites the consolidated schema in its own scratch directory.
    // Import the configuration before that rewrite and finalize C1 after identity checks.
    const settings = configure();
    let stagedWorker = false;
    if (!existsSync(join(stage, 'wecom-sync.config.json')) && Object.keys(legacy.worker).length) {
      save(join(stage, 'wecom-sync.config.json'), json(legacy.worker));
      stagedWorker = true;
    }
    if (!existsSync(join(stage, 'wecom-sync.state.json'))) {
      const state = [source, join(source, 'sales-inbox')].map(dir => join(dir, 'wecom-sync.state.json')).find(existsSync);
      if (state) cpSync(state, join(stage, 'wecom-sync.state.json'));
    }
    const people = migratePeople(stage, { apply: true, links });
    if (stagedWorker) rmSync(join(stage, 'wecom-sync.config.json'));
    const baseline = backfillCheck(stage);
    const identity = migrateCustomerIdentity(stage, { apply: true });
    if (identity.warnings.length) throw new Error('客户身份迁移发现需要核对的旧数据，升级已停止');
    migrateJsonToSqlite(stage, { apply: true });
    const db = connect(join(stage, databaseName), true);
    let dossier;
    try {
      const rows = db.prepare("SELECT key, body FROM documents WHERE namespace = 'customer-dossier-target'").all();
      dossier = rows.length === 1 && rows[0].key === 'value' ? JSON.parse(rows[0].body)
        : rows.length ? Object.fromEntries(rows.map(row => [row.key, JSON.parse(row.body)])) : undefined;
    } finally { db.close(); }
    if (dossier !== undefined) settings.setMany({ dossier });
    const after = counts(stage);
    if (beforeCounts.messages !== after.messages || beforeCounts.contacts !== after.contacts) {
      throw new Error('升级前后的企微客户或消息数量不一致');
    }
    const { verified, matched, pending } = identity.counts;
    const total = verified + matched + pending;
    beforeCounts.people ||= people.before;
    const report = {
      before: beforeCounts, after, people: { linked: people.linked || 0, pendingLogin: people.pending, unverified: people.unverifiedWeCom },
      backfill: baseline, identity: { verified, matched, pending, total, matchRate: total ? (verified + matched) / total : 0 },
      alreadyApplied: 0,
    };
    if (!apply) return { report, backup: null };
    save(join(stage, completedName), json(report));
    if (!same(before, fingerprints(folder))) throw new Error('升级期间数据发生变化，请先停服');
    save(join(folder, journalName), json({ backup: saved }));
    try {
      const afterFiles = new Set(tracked(stage).filter(name => !name.endsWith('-shm')));
      const all = [...new Set([...afterFiles, ...before.keys()])];
      for (const [index, name] of all.entries()) {
        beforePublish(index, name);
        if (afterFiles.has(name)) {
          const bytes = readFileSync(join(stage, name));
          if (sha256(bytes) !== before.get(name)) save(join(folder, name), bytes);
        } else rmSync(join(folder, name), { force: true });
      }
      rmSync(join(folder, journalName));
    } catch (error) {
      restore(folder, saved);
      throw error;
    }
    return { report, backup: saved };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export function upgrade3083({ source, dataDir, apply = false, links = [], rollback, env = process.env, beforePublish = () => undefined }) {
  const folder = realpathSync.native(dataDir);
  if (!lstatSync(folder).isDirectory()) throw new Error('请指定有效的工作台数据目录');
  if (rollback) return withLock(folder, () => {
    const dir = resolve(rollback);
    manifest(folder, dir);
    save(join(folder, journalName), json({ backup: dir }));
    return { report: restore(folder, dir), backup: null };
  });
  const plugin = realpathSync.native(source);
  if (!lstatSync(plugin).isDirectory()) throw new Error('请指定有效的旧插件目录');
  const execute = () => run(folder, plugin, { apply, links, env, beforePublish });
  return apply ? withLock(folder, execute) : execute();
}

function main(args) {
  const { values } = parseArgs({ args, options: {
    source: { type: 'string' }, 'data-dir': { type: 'string' }, 'dry-run': { type: 'boolean' },
    apply: { type: 'boolean' }, link: { type: 'string', multiple: true }, rollback: { type: 'string' },
  } });
  if (!values['data-dir'] || !values.rollback && !values.source ||
      [values.rollback, values.apply, values['dry-run']].filter(Boolean).length > 1) {
    throw new Error('用法：node scripts/upgrade-3083.mjs --source <插件目录> --data-dir <数据目录> [--dry-run|--apply] [--link <飞书>=<企微>]，或 --data-dir <数据目录> --rollback <备份目录>');
  }
  const result = upgrade3083({ source: values.source, dataDir: values['data-dir'], apply: values.apply, links: values.link, rollback: values.rollback });
  console.log(json(result.report).trimEnd());
  if (result.backup) console.error('升级备份目录 ' + result.backup);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error('升级失败：' + error.message);
    process.exitCode = 1;
  }
}
