import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/linux/backup/verify-restore.sh', import.meta.url));
const windows = process.platform === 'win32';
const shellPath = path => windows ? path.replaceAll('\\', '/') : path;
const dbName = 'data/data/workbench.sqlite';
const audio = 'data/data/recordings/录音 01.m4a';
const placeholder = 'SYNTHETIC_CONFIG_CANARY';
const body = 'SYNTHETIC_CUSTOMER_CANARY';
const vault = 'sales-static-1223-v1';
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function findBash() {
  if (!windows) return 'bash';
  // Avoid the System32 WSL launcher. Git's cmd/ may be the only Git folder on PATH.
  const candidates = [process.env.GIT_BASH, process.env.BASH_EXE];
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    const dir = folder.replaceAll('"', '');
    if (existsSync(join(dir, 'git.exe'))) candidates.push(join(dir, '../bin/bash.exe'));
    if (!/system32/i.test(dir)) candidates.push(join(dir, 'bash.exe'));
  }
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
    if (base) candidates.push(join(base, 'Git/bin/bash.exe'), join(base, 'Programs/Git/bin/bash.exe'));
  }
  return candidates.find(candidate => candidate && existsSync(candidate));
}

const bash = findBash();
const probe = bash && spawnSync(bash, ['--version'], { encoding: 'utf8' });
const skip = !probe || probe.error || probe.status !== 0
  ? 'Bash unavailable (' + (probe?.error?.code ?? probe?.status ?? 'not found') + ')' : false;
const bashTest = (name, fn) => test(name, { skip }, fn);

function put(root, name, data) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

function tree(root, prefix = '') {
  const result = {};
  const stat = lstatSync(join(root, prefix), { bigint: true });
  result[prefix] = [stat.mtimeNs, stat.isFile() ? digest(join(root, prefix)) : null];
  if (stat.isDirectory()) {
    for (const child of readdirSync(join(root, prefix)).sort()) {
      Object.assign(result, tree(root, prefix ? prefix + '/' + child : child));
    }
  }
  return result;
}

function seal(root) {
  const rows = Object.entries(tree(root))
    .filter(([name, [, hash]]) => hash && name !== 'SHA256SUMS')
    .map(([name, [, hash]]) => hash + '  ./' + name + '\n');
  put(root, 'SHA256SUMS', rows.join(''));
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'verify restore '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshot = join(root, 'dsh-sales', '20261229-003654');
  const work = join(root, 'empty work');
  const temp = join(root, 'auto');
  mkdirSync(work);
  mkdirSync(temp);
  const media = Buffer.alloc(600_001, 0xa5);
  media[0] = 1;
  media[media.length - 1] = 2;
  put(snapshot, audio, media);
  put(snapshot, 'etc/core.json', JSON.stringify({ fixture: placeholder }));
  const db = new DatabaseSync(join(snapshot, dbName));
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE customers(note); CREATE TABLE people(id);' +
      'CREATE TABLE evidence_messages(id); CREATE TABLE directives(id);' +
      'CREATE TABLE brain_conversations(id); CREATE TABLE other(id);' +
      'INSERT INTO people VALUES(1),(2); INSERT INTO evidence_messages VALUES(1),(2),(3);' +
      'INSERT INTO brain_conversations VALUES(1),(2),(3),(4)');
    db.prepare('INSERT INTO customers VALUES(?)').run(body);
  } finally {
    db.close();
  }
  seal(snapshot);
  return { root, snapshot, work, temp };
}

function invoke(f, args, expectedStatus) {
  const result = spawnSync(bash, [shellPath(script), '--snapshot', shellPath(f.snapshot), ...args], {
    cwd: f.root, encoding: 'utf8', timeout: 30000,
    env: {
      ...process.env, NODE_BIN: shellPath(process.execPath),
      TMPDIR: shellPath(f.temp), TMP: shellPath(f.temp), TEMP: shellPath(f.temp),
    },
  });
  assert.ifError(result.error);
  for (const canary of [placeholder, body, f.root, shellPath(f.root)]) {
    assert.equal((result.stdout + result.stderr).includes(canary), false, 'sensitive output');
  }
  assert.equal(result.stderr, '');
  assert.equal(result.status, expectedStatus, result.stdout);
  assert.deepEqual(readdirSync(f.temp), [], 'automatic sandbox must be removed even after failure');
  return result.stdout;
}

function verify(f, error, work) {
  const args = work ? ['--work-dir', shellPath(work), '--json'] : ['--json'];
  const report = JSON.parse(invoke(f, args, error ? 1 : 0));
  assert.equal(report.status, error ? 'failed' : 'ok');
  assert.deepEqual(report.errors, error ? [error] : []);
  return report;
}

test('restore verifier has a Bash shebang, strict mode, private umask and LF only', () => {
  const source = readFileSync(script, 'utf8');
  assert.match(source, /^#!\/usr\/bin\/env bash\nset -euo pipefail\numask 077\n/);
  assert.ok(source.endsWith('\n') && !source.includes('\r'));
});

bashTest('restore verifier passes bash -n', () => {
  const result = spawnSync(bash, ['-n', shellPath(script)], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

bashTest('isolated WAL-mode restore verifies every file, counts only core rows and leaves the source unchanged', t => {
  const f = fixture(t);
  const before = tree(f.snapshot);
  const expected = {
    status: 'ok', filesVerified: 3, sqliteChecked: 1,
    databases: [{
      path: dbName, integrity: 'ok', tableCount: 6,
      keyTableCounts: { customers: 1, people: 2, evidence_messages: 3, directives: 0, brain_conversations: 4 },
    }],
    staticArchiveChecked: false, errors: [],
  };
  assert.deepEqual(verify(f, null, f.work), expected);
  const restored = join(f.work, 'restored');
  assert.deepEqual(readdirSync(join(restored, 'data/data')).sort(), ['recordings', 'workbench.sqlite']);
  for (const name of [dbName, audio, 'etc/core.json']) {
    assert.equal(digest(join(restored, name)), before[name][1]);
  }
  put(restored, audio, 'isolated copy');
  assert.deepEqual(verify(f), expected);
  assert.match(invoke(f, [], 0), /integrity_check=ok.*"customers":1/);
  assert.deepEqual(tree(f.snapshot), before);
});

bashTest('one changed byte fails SHA-256 before SQLite verification', t => {
  const f = fixture(t);
  for (const name of [audio, dbName]) {
    const bytes = readFileSync(join(f.snapshot, name));
    bytes[bytes.length - 1] ^= 1;
    put(f.snapshot, name, bytes);
    const before = tree(f.snapshot);
    assert.equal(verify(f, 'SHA256_MISMATCH').sqliteChecked, 0);
    assert.deepEqual(tree(f.snapshot), before);
    bytes[bytes.length - 1] ^= 1;
    put(f.snapshot, name, bytes);
  }
});

bashTest('missing files, unlisted files and missing manifest fail before any copy', t => {
  const f = fixture(t);
  put(f.snapshot, 'extra', 'orphan');
  verify(f, 'UNLISTED_FILE', f.work);
  rmSync(join(f.snapshot, 'extra'));
  rmSync(join(f.snapshot, audio));
  verify(f, 'MISSING_FILE', f.work);
  rmSync(join(f.snapshot, 'SHA256SUMS'));
  verify(f, 'MISSING_MANIFEST', f.work);
  mkdirSync(join(f.snapshot, 'SHA256SUMS'));
  verify(f, 'MISSING_MANIFEST', f.work);
  assert.deepEqual(readdirSync(f.work), []);
});

bashTest('manifest rejects traversal, absolute paths, controls, duplicate names and malformed hashes before copying', t => {
  const f = fixture(t);
  const original = readFileSync(join(f.snapshot, 'SHA256SUMS'), 'utf8');
  for (const invalid of ['../outside', '/etc/passwd', 'C:/Windows', 'C:\\test', './a/../b', 'a\0b', 'a\tb']) {
    put(f.snapshot, 'SHA256SUMS', original + 'a'.repeat(64) + '  ' + invalid + '\n');
    verify(f, 'UNSAFE_PATH', f.work);
  }
  put(f.snapshot, 'SHA256SUMS', original + 'a'.repeat(64) + '  ' + audio + '\n');
  verify(f, 'DUPLICATE_OR_SELF_REFERENCE', f.work);
  put(f.snapshot, 'SHA256SUMS', 'A' + original.slice(1));
  verify(f, 'INVALID_MANIFEST', f.work);
  assert.deepEqual(readdirSync(f.work), []);
  assert.equal(existsSync(join(f.work, 'outside')), false);
});

bashTest('a resealed database with a damaged b-tree fails integrity_check even with a valid header', t => {
  const f = fixture(t);
  const bytes = readFileSync(join(f.snapshot, dbName));
  bytes[bytes.readUInt16BE(16)] = 0; // Invalid page type at the root of the first user table.
  put(f.snapshot, dbName, bytes);
  seal(f.snapshot);
  assert.equal(verify(f, 'SQLITE_INTEGRITY_CHECK_FAILED').filesVerified, 3);
});

bashTest('rejects all SQLite sidecars even if listed and correctly hashed', t => {
  const f = fixture(t);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    put(f.snapshot, dbName + suffix, '');
    seal(f.snapshot);
    verify(f, 'SQLITE_SIDECAR', f.work);
    rmSync(join(f.snapshot, dbName + suffix));
  }
  assert.deepEqual(readdirSync(f.work), []);
});

bashTest('rejects linked snapshots, work directories and entries, including Windows junctions', t => {
  const f = fixture(t);
  const type = windows ? 'junction' : 'dir';
  const link = join(f.root, 'link');
  symlinkSync(f.work, link, type);
  verify(f, 'UNSAFE_WORK_DIR', link);
  const point = join(f.root, 'point');
  symlinkSync(f.snapshot, point, type);
  verify({ ...f, snapshot: point }, 'INVALID_SNAPSHOT', f.work);
  rmSync(join(f.snapshot, audio));
  symlinkSync(f.temp, join(f.snapshot, audio), type);
  verify(f, 'LINK_OR_SPECIAL_FILE', f.work);
  rmSync(join(f.snapshot, 'SHA256SUMS'));
  symlinkSync(f.temp, join(f.snapshot, 'SHA256SUMS'), type);
  verify(f, 'MISSING_MANIFEST', f.work);
  assert.deepEqual(readdirSync(f.work), []);
});

bashTest('static sibling archive is bound to its manifest, merged without conflicts and checked as SQLite', t => {
  const f = fixture(t);
  const archive = join(f.root, vault);
  const historical = 'data/data/workbench.sqlite.bak-2026-12-08T09-00-48-862Z';
  const config = 'data/pre-cand-20261214-0938/etc-dsh-sales/core.json.pre-work-journal';
  put(archive, historical, readFileSync(join(f.snapshot, dbName)));
  put(archive, config, placeholder);
  seal(archive);
  function reference(name = vault, sha256 = digest(join(archive, 'SHA256SUMS'))) {
    put(f.snapshot, 'STATIC.json', JSON.stringify({
      archive: name, sha256, paths: [historical.slice(5), 'pre-cand-20261214-0938'],
    }));
    seal(f.snapshot);
  }
  mkdirSync(join(f.snapshot, 'STATIC.json'));
  verify(f, 'INVALID_STATIC_REFERENCE', f.work);
  rmSync(join(f.snapshot, 'STATIC.json'), { recursive: true });
  reference();
  const before = tree(archive);
  const report = verify(f);
  assert.equal(report.staticArchiveChecked, true);
  assert.equal(report.filesVerified, 6);
  assert.equal(report.sqliteChecked, 2);
  assert.deepEqual(report.databases.map(db => db.path), [dbName, historical]);
  assert.deepEqual(tree(archive), before);
  reference('../' + vault);
  verify(f, 'INVALID_STATIC_REFERENCE', f.work);
  reference('missing');
  verify(f, 'MISSING_OR_UNSAFE_STATIC_ARCHIVE', f.work);
  reference(vault, '0'.repeat(64));
  verify(f, 'STATIC_MANIFEST_MISMATCH', f.work);
  put(f.snapshot, historical, 'conflict');
  reference();
  verify(f, 'RESTORE_PATH_CONFLICT', f.work);
  assert.deepEqual(readdirSync(f.work), []);
  rmSync(join(f.snapshot, historical));
  reference();
  put(archive, config, 'tampered');
  verify(f, 'SHA256_MISMATCH');
});

bashTest('rejects nonempty, overlapping and production-like work directories without changing them', t => {
  const f = fixture(t);
  put(f.work, '.keep', 'existing');
  verify(f, 'WORK_DIR_NOT_EMPTY', f.work);
  assert.equal(readFileSync(join(f.work, '.keep'), 'utf8'), 'existing');
  const nested = join(f.snapshot, 'empty');
  mkdirSync(nested);
  const before = tree(f.snapshot);
  verify(f, 'WORK_DIR_OVERLAP', nested);
  for (const name of ['var/lib/dsh-sales', 'etc/dsh-sales', 'backup/dsh-sales']) {
    const dir = join(f.root, name);
    mkdirSync(dir, { recursive: true });
    verify(f, 'UNSAFE_WORK_DIR', dir);
    assert.deepEqual(readdirSync(dir), []);
  }
  assert.deepEqual(tree(f.snapshot), before);
});
