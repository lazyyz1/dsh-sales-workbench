import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const databaseFiles = Object.freeze(['workbench.sqlite', 'wecom-notifications.sqlite']);
export const optionalDatabaseFiles = Object.freeze(['intake-master.sqlite']);
export const manifestName = 'manifest.json';
export const sqlIdentifier = value => '"' + value.replaceAll('"', '""') + '"';

export function regularFile(path) {
  const info = lstatSync(path);
  if (!info.isFile()) throw new Error('Expected a regular file: ' + path);
  return info;
}

export async function inspectDatabase(path) {
  const stat = regularFile(path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const sha256 = hash.digest('hex');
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
  return manifest;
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
  return manifest;
}

export const invoked = url => process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === url;

if (invoked(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node verify.mjs BACKUP_DIR');
    console.log(JSON.stringify(await verifyBackup(resolve(process.argv[2])), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
