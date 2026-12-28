#!/usr/bin/env bash
set -euo pipefail
umask 077
# Usage: verify-restore.sh --snapshot <snapshot-dir> [--work-dir <empty-temp-dir>] [--json]
# Use the workbench's Node 24 on both Linux and Git Bash. Never source an env file.
unset NODE_OPTIONS NODE_PATH NODE_COMPILE_CACHE NODE_V8_COVERAGE
node=${NODE_BIN:-node}
exec "$node" --no-warnings --input-type=commonjs - "$@" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const args = process.argv.slice(2);
const json = args.includes('--json');
const report = {
  status: 'failed', filesVerified: 0, sqliteChecked: 0,
  databases: [], staticArchiveChecked: false, errors: [],
};
const windows = process.platform === 'win32';
const key = name => windows ? name.toLowerCase() : name;
const sums = 'SHA256SUMS';
const core = ['customers', 'people', 'evidence_messages', 'directives', 'brain_conversations'];
const magic = Buffer.from('SQLite format 3');
const buffer = Buffer.alloc(256 * 1024);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Only fixed diagnostics reach the caller. OS, JSON and SQLite errors can contain secrets.
class CheckError extends Error {}
function check(ok, code) {
  if (!ok) throw new CheckError(code);
}

function options() {
  const values = new Map();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    check(['--json', '--snapshot', '--work-dir'].includes(flag) && !values.has(flag), 'INVALID_ARGUMENTS');
    const value = flag === '--json' ? 'yes' : args[++i];
    check(value && !value.startsWith('--'), 'INVALID_ARGUMENTS');
    values.set(flag, value);
  }
  check(values.has('--snapshot'), 'INVALID_ARGUMENTS');
  return [values.get('--snapshot'), values.get('--work-dir')];
}

function directory(input, error) {
  const absolute = path.resolve(input);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    check(stat?.isDirectory() && !stat.isSymbolicLink(), error);
  }
  return fs.realpathSync.native(absolute);
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function safeWorkPath(dir) {
  const normalized = dir.replaceAll('\\', '/');
  check(!/(?:^|\/)(?:var\/lib\/dsh-sales|etc\/dsh-sales|backup)(?:\/|$)/i.test(normalized),
    'UNSAFE_WORK_DIR');
}

function workspace(requested, sources) {
  const base = requested ?? tmpdir();
  safeWorkPath(path.resolve(base));
  const dir = directory(base, 'UNSAFE_WORK_DIR');
  safeWorkPath(dir);
  for (const { root } of sources) {
    check(!inside(root, dir) && !(requested && inside(dir, root)), 'WORK_DIR_OVERLAP');
  }
  if (!requested) return fs.mkdtempSync(path.join(dir, 'dsh-verify-'));
  check(fs.readdirSync(dir).length === 0, 'WORK_DIR_NOT_EMPTY');
  return dir;
}

function safeName(name) {
  check(typeof name === 'string' && !/[\p{Cc}\\:]/u.test(name), 'UNSAFE_PATH');
  for (const part of name.split('/')) {
    check(part && part !== '.' && part !== '..', 'UNSAFE_PATH');
    if (windows) {
      check(!/[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part), 'UNSAFE_PATH');
    }
  }
  return name;
}

// Ignore atime. Hard-linked recordings are allowed, but never linked into the restore.
function stamp(stat) {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function inventory(root) {
  const entries = new Map();
  function visit(name) {
    const full = path.join(root, name);
    const stat = fs.lstatSync(full, { bigint: true });
    check(stat.isDirectory() || stat.isFile(), 'LINK_OR_SPECIAL_FILE');
    entries.set(name, { directory: stat.isDirectory(), stamp: stamp(stat) });
    if (stat.isDirectory()) {
      for (const part of fs.readdirSync(full).sort()) {
        visit(safeName(name ? name + '/' + part : part));
      }
    }
  }
  visit('');
  return entries;
}

function readFile(root, name, entry, action) {
  const full = path.join(root, name);
  const stat = fs.lstatSync(full, { bigint: true });
  check(stat.isFile() && (!entry || stamp(stat) === entry.stamp), 'FILE_CHANGED');
  check(key(fs.realpathSync.native(full)) === key(full), 'LINK_OR_SPECIAL_FILE');
  const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    check(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(stat), 'FILE_CHANGED');
    return action(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function manifest(root, expected) {
  // Reject a missing/linked manifest or a stale archive reference before walking the tree.
  const stat = fs.lstatSync(path.join(root, sums), { bigint: true, throwIfNoEntry: false });
  check(stat?.isFile(), 'MISSING_MANIFEST');
  const entry = { stamp: stamp(stat) };
  const raw = readFile(root, sums, entry, fd => fs.readFileSync(fd));
  if (expected) {
    check(createHash('sha256').update(raw).digest('hex') === expected, 'STATIC_MANIFEST_MISMATCH');
  }
  const hashes = new Map();
  for (const line of utf8.decode(raw).replace(/\n$/, '').split('\n')) {
    const row = /^([a-f0-9]{64})  (.+)$/u.exec(line);
    check(row, 'INVALID_MANIFEST');
    const name = safeName(row[2].replace(/^\.\//, ''));
    check(name !== sums && !hashes.has(name), 'DUPLICATE_OR_SELF_REFERENCE');
    hashes.set(name, row[1]);
  }
  const entries = inventory(root);
  check(entries.get(sums)?.stamp === entry.stamp, 'FILE_CHANGED');
  for (const name of hashes.keys()) {
    check(entries.get(name)?.directory === false, 'MISSING_FILE');
  }
  for (const [name, item] of entries) {
    check(item.directory || name === sums || hashes.has(name), 'UNLISTED_FILE');
  }
  return { root, entries, hashes };
}

function staticArchive(point) {
  const name = 'STATIC.json';
  const raw = readFile(point.root, name, point.entries.get(name), fd => fs.readFileSync(fd));
  check(createHash('sha256').update(raw).digest('hex') === point.hashes.get(name), 'SHA256_MISMATCH');
  const ref = JSON.parse(utf8.decode(raw));
  check(typeof ref?.archive === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(ref.archive)
    && !ref.archive.includes('..') && typeof ref.sha256 === 'string'
    && /^[a-f0-9]{64}$/.test(ref.sha256), 'INVALID_STATIC_REFERENCE');
  if (ref.paths !== undefined) {
    check(Array.isArray(ref.paths), 'INVALID_STATIC_REFERENCE');
    for (const item of ref.paths) safeName(item);
  }
  // backup_observe.py: <disk>/dsh-sales/<stamp> and <disk>/<archive>/data.
  const disk = path.dirname(path.dirname(point.root));
  const root = directory(path.join(disk, safeName(ref.archive)), 'MISSING_OR_UNSAFE_STATIC_ARCHIVE');
  check(!inside(root, point.root) && !inside(point.root, root), 'STATIC_OVERLAP');
  const archive = manifest(root, ref.sha256);
  for (const file of archive.hashes.keys()) check(file.startsWith('data/'), 'INVALID_STATIC_PATH');
  return archive;
}

function restorePlan(sources) {
  const files = new Map();
  const kinds = new Map();
  for (const source of sources) {
    for (const [name, item] of source.entries) {
      if (name === sums) continue;
      const prior = kinds.get(key(name));
      check(prior === undefined || (prior && item.directory), 'RESTORE_PATH_CONFLICT');
      kinds.set(key(name), item.directory);
      if (item.directory) continue;
      // The observer explicitly retains this old configuration, not a SQLite sidecar.
      if (name !== 'data/pre-cand-20261214-0938/etc-dsh-sales/core.json.pre-work-journal') {
        check(!/-(wal|shm|journal)$/i.test(name), 'SQLITE_SIDECAR');
      }
      files.set(name, source);
    }
  }
  return files;
}

function copyFiles(files, restored) {
  fs.mkdirSync(restored, { mode: 0o700 });
  const dirs = new Set(['']);
  for (const [name, source] of files) {
    let parent = '';
    for (const part of name.split('/').slice(0, -1)) {
      parent = parent ? parent + '/' + part : part;
      if (!dirs.has(parent)) {
        fs.mkdirSync(path.join(restored, parent), { mode: 0o700 });
        dirs.add(parent);
      }
    }
    readFile(source.root, name, source.entries.get(name), input => {
      const output = fs.openSync(path.join(restored, name), 'wx', 0o600);
      try {
        let n;
        while ((n = fs.readSync(input, buffer)) > 0) {
          fs.writeFileSync(output, buffer.subarray(0, n));
        }
      } finally {
        fs.closeSync(output);
      }
    });
  }
}

function verifyHashes(files, restored) {
  const databases = [];
  for (const name of [...files.keys()].sort()) {
    readFile(restored, name, null, fd => {
      const hash = createHash('sha256');
      let n = fs.readSync(fd, buffer);
      if (name.startsWith('data/') && n >= magic.length && buffer.subarray(0, magic.length).equals(magic)) {
        databases.push(name);
      }
      while (n > 0) {
        hash.update(buffer.subarray(0, n));
        n = fs.readSync(fd, buffer);
      }
      check(hash.digest('hex') === files.get(name).hashes.get(name), 'SHA256_MISMATCH');
      report.filesVerified++;
    });
  }
  return databases;
}

function verifyDatabase(restored, name) {
  // immutable prevents SQLite from creating -wal/-shm even for a WAL-mode backup.
  const uri = pathToFileURL(path.join(restored, name)).href + '?mode=ro&immutable=1';
  const db = new DatabaseSync(uri, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY');
    const rows = db.prepare('PRAGMA integrity_check').all();
    check(rows.length === 1 && rows[0].integrity_check === 'ok', 'SQLITE_INTEGRITY_CHECK_FAILED');
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all();
    const keyTableCounts = {};
    for (const table of core) {
      if (tables.some(row => row.name.toLowerCase() === table)) {
        keyTableCounts[table] = db.prepare('SELECT count(*) AS n FROM "' + table + '"').get().n;
      }
    }
    report.databases.push({ path: name, integrity: 'ok', tableCount: tables.length, keyTableCounts });
    report.sqliteChecked++;
  } finally {
    db.close();
  }
}

function run() {
  const [snapshot, requested] = options();
  const point = manifest(directory(snapshot, 'INVALID_SNAPSHOT'));
  const sources = [point];
  if (point.entries.has('STATIC.json')) {
    check(point.hashes.has('STATIC.json'), 'INVALID_STATIC_REFERENCE');
    sources.push(staticArchive(point));
  }
  const files = restorePlan(sources);
  const sandbox = workspace(requested, sources);
  try {
    const restored = path.join(sandbox, 'restored');
    copyFiles(files, restored);
    const databases = verifyHashes(files, restored);
    report.staticArchiveChecked = sources.length === 2;
    for (const name of databases) {
      try {
        verifyDatabase(restored, name);
      } catch {
        throw new CheckError('SQLITE_INTEGRITY_CHECK_FAILED');
      }
    }
  } finally {
    if (!requested) fs.rmSync(sandbox, { recursive: true });
    for (const { root, entries } of sources) {
      const after = inventory(root);
      check(after.size === entries.size, 'SOURCE_CHANGED');
      for (const [name, item] of entries) check(after.get(name)?.stamp === item.stamp, 'SOURCE_CHANGED');
    }
  }
}

try {
  run();
  report.status = 'ok';
} catch (error) {
  report.errors.push(error instanceof CheckError ? error.message : 'INVALID_METADATA_OR_IO_ERROR');
  process.exitCode = 1;
}

if (json) {
  console.log(JSON.stringify(report));
} else {
  console.log('恢复校验 ' + report.status + '  已校验文件 ' + report.filesVerified +
    '  SQLite ' + report.sqliteChecked + '  静态归档 ' + (report.staticArchiveChecked ? '已核验' : '未核验'));
  for (const db of report.databases) {
    console.log(db.path, 'integrity_check=' + db.integrity, '表数=' + db.tableCount, JSON.stringify(db.keyTableCounts));
  }
  for (const code of report.errors) console.log('校验失败 ' + code);
  if (report.errors.includes('INVALID_ARGUMENTS')) {
    console.log('Usage: verify-restore.sh --snapshot <snapshot-dir> [--work-dir <empty-temp-dir>] [--json]');
  }
}
NODE
