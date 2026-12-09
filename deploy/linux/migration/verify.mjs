import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const databaseFiles = Object.freeze(['workbench.sqlite', 'wecom-notifications.sqlite']);
export const optionalDatabaseFiles = Object.freeze(['intake-master.sqlite']);
export const optionalMediaDirectories = Object.freeze(['sales-screenshots', 'recordings']);
export const manifestName = 'manifest.json';
export const sqlIdentifier = value => '"' + value.replaceAll('"', '""') + '"';

export function regularFile(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Expected a regular file: ' + path);
  return info;
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function normalizeRelativeMediaPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\\') || relPath.includes('\0') || relPath.startsWith('/')) {
    throw new Error('Invalid media path: ' + String(relPath));
  }
  const parts = relPath.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new Error('Invalid media path: ' + relPath);
  }
  return parts.join('/');
}

export function assertRealDirectory(dirPath) {
  let info;
  try { info = lstatSync(dirPath); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Expected a real directory: ' + dirPath);
  return info;
}

export function walkMediaDirectory(folder, dirName) {
  const base = join(folder, dirName);
  if (!assertRealDirectory(base)) return null;
  const entries = [];
  function visit(currentDir, prefix) {
    const children = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of children) {
      const nextRel = prefix ? prefix + '/' + dirent.name : dirent.name;
      normalizeRelativeMediaPath(nextRel);
      const abs = join(currentDir, dirent.name);
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink()) throw new Error('Symbolic link not permitted in media backup: ' + abs);
      if (stat.isDirectory()) {
        visit(abs, nextRel);
      } else if (stat.isFile()) {
        entries.push({ relPath: nextRel, absPath: abs, stat });
      } else {
        throw new Error('Unsupported file type in media backup: ' + abs);
      }
    }
  }
  visit(base, '');
  return entries;
}

export function resolveSafeMediaPath(folder, dirName, relPath) {
  const clean = normalizeRelativeMediaPath(relPath);
  const base = join(folder, dirName);
  if (!assertRealDirectory(base)) throw new Error('Missing media directory: ' + dirName);
  const parts = clean.split('/');
  let current = base;
  for (let i = 0; i < parts.length - 1; i++) {
    current = join(current, parts[i]);
    const dirStat = lstatSync(current);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new Error('Expected real subdirectory: ' + current);
  }
  const target = join(current, parts.at(-1));
  const stat = regularFile(target);
  return { absPath: target, stat, relPath: clean };
}

export async function inspectMediaDirectories(folder) {
  const media = {};
  let anyDir = false;
  for (const dirName of optionalMediaDirectories) {
    const entries = walkMediaDirectory(folder, dirName);
    if (!entries) continue;
    anyDir = true;
    const files = {};
    for (const entry of entries) {
      files[entry.relPath] = {
        size: entry.stat.size,
        sha256: await sha256File(entry.absPath),
        mtimeMs: Math.trunc(entry.stat.mtimeMs),
      };
    }
    media[dirName] = files;
  }
  return anyDir ? media : null;
}

export async function inspectDatabase(path) {
  const stat = regularFile(path);
  const sha256 = await sha256File(path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const quickCheck = db.prepare('PRAGMA quick_check').all().map(row => row.quick_check);
    const foreignKeyCheck = db.prepare('PRAGMA foreign_key_check').all();
    if (quickCheck.length !== 1 || quickCheck[0] !== 'ok' || foreignKeyCheck.length) {
      throw new Error('SQLite integrity check failed: ' + path);
    }
    const rows = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all();
    const rowCounts = Object.fromEntries(rows.map(({ name }) => [
      name, db.prepare('SELECT count(*) AS count FROM ' + sqlIdentifier(name)).get().count,
    ]));
    return { size: stat.size, sha256, quickCheck, foreignKeyCheck, rowCounts };
  } finally { db.close(); }
}

export function readBackupManifest(folder) {
  const path = join(folder, manifestName);
  regularFile(path);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (manifest?.format !== 1 || typeof manifest.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(manifest.createdAt)) || !manifest.databases ||
      databaseFiles.some(file => !Object.hasOwn(manifest.databases, file)) ||
      Object.keys(manifest.databases).some(file => !databaseFiles.includes(file) && !optionalDatabaseFiles.includes(file))) {
    throw new Error('Invalid backup manifest');
  }
  if (Object.hasOwn(manifest, 'media')) {
    if (!manifest.media || typeof manifest.media !== 'object' || Array.isArray(manifest.media)) {
      throw new Error('Invalid backup manifest media');
    }
    for (const [dirName, entries] of Object.entries(manifest.media)) {
      if (!optionalMediaDirectories.includes(dirName) || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
        throw new Error('Invalid backup manifest media directory: ' + dirName);
      }
      for (const [relPath, meta] of Object.entries(entries)) {
        normalizeRelativeMediaPath(relPath);
        if (!meta || typeof meta !== 'object' || !/^[a-f0-9]{64}$/.test(meta.sha256 || '') ||
            !Number.isSafeInteger(meta.size) || meta.size < 0 ||
            !Number.isSafeInteger(meta.mtimeMs) || meta.mtimeMs < 0) {
          throw new Error('Invalid backup manifest media entry: ' + dirName + '/' + relPath);
        }
      }
    }
  }
  return manifest;
}

export async function verifyMediaDirectories(folder, manifest) {
  const actualDirs = new Map();
  for (const dirName of optionalMediaDirectories) {
    const entries = walkMediaDirectory(folder, dirName);
    if (entries) actualDirs.set(dirName, entries);
  }
  if (!Object.hasOwn(manifest, 'media')) {
    if (actualDirs.size > 0) {
      throw new Error('Unexpected unrecorded media directories: ' + [...actualDirs.keys()].join(', '));
    }
    return;
  }
  for (const dirName of actualDirs.keys()) {
    if (!Object.hasOwn(manifest.media, dirName)) {
      throw new Error('Unrecorded media directory in backup: ' + dirName);
    }
  }
  for (const [dirName, expectedEntries] of Object.entries(manifest.media)) {
    const actual = actualDirs.get(dirName);
    if (!actual) throw new Error('Missing media directory in backup: ' + dirName);
    const actualRelSet = new Set(actual.map(e => e.relPath));
    const expectedKeys = Object.keys(expectedEntries);
    if (actualRelSet.size !== expectedKeys.length) {
      throw new Error('Backup media file count mismatch in ' + dirName);
    }
    for (const relPath of expectedKeys) {
      if (!actualRelSet.has(relPath)) throw new Error('Missing media file in backup: ' + dirName + '/' + relPath);
      const { absPath, stat } = resolveSafeMediaPath(folder, dirName, relPath);
      const saved = expectedEntries[relPath];
      const sha256 = await sha256File(absPath);
      if (sha256 !== saved.sha256 || stat.size !== saved.size) {
        throw new Error('Backup media SHA-256 or size mismatch: ' + dirName + '/' + relPath);
      }
    }
  }
}

export async function verifyBackup(folder) {
  const manifest = readBackupManifest(folder);
  for (const filename of Object.keys(manifest.databases)) {
    const saved = manifest.databases[filename];
    if (!saved || !/^[a-f0-9]{64}$/.test(saved.sha256 || '')) throw new Error('Missing backup entry: ' + filename);
    const current = await inspectDatabase(join(folder, filename));
    if (current.sha256 !== saved.sha256 || current.size !== saved.size) throw new Error('Backup SHA-256 or size mismatch: ' + filename);
    if (JSON.stringify(current.rowCounts) !== JSON.stringify(saved.rowCounts) ||
        JSON.stringify(current.quickCheck) !== JSON.stringify(saved.quickCheck) ||
        JSON.stringify(current.foreignKeyCheck) !== JSON.stringify(saved.foreignKeyCheck)) {
      throw new Error('Backup integrity metadata mismatch: ' + filename);
    }
  }
  await verifyMediaDirectories(folder, manifest);
  return manifest;
}

export const invoked = url => process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === url;

if (invoked(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node verify.mjs BACKUP_DIR');
    console.log(JSON.stringify(await verifyBackup(resolve(process.argv[2])), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
