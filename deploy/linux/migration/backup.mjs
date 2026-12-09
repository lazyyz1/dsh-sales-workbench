import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, rmdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { acquireSchedulerLease } from '../../../sales-inbox/core/scheduler.mjs';
import {
  databaseFiles, inspectDatabase, invoked, manifestName, optionalDatabaseFiles,
  optionalMediaDirectories, regularFile, sha256File, walkMediaDirectory,
} from './verify.mjs';

function isSameOrInside(candidate, parent) {
  const rel = relative(resolve(parent), resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function discardBackup(folder) {
  for (const name of [manifestName, ...databaseFiles, ...optionalDatabaseFiles].flatMap(file => [file, file + '-journal', file + '-wal', file + '-shm'])) {
    try { unlinkSync(join(folder, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const dirName of optionalMediaDirectories) {
    rmSync(join(folder, dirName), { recursive: true, force: true });
  }
  rmdirSync(folder);
}

export async function backupWorkbench(source, output) {
  for (const file of databaseFiles) regularFile(join(source, file));
  for (const dirName of optionalMediaDirectories) {
    const mediaRoot = join(source, dirName);
    if (existsSync(mediaRoot) && isSameOrInside(output, mediaRoot)) {
      throw new Error('Backup output directory cannot be inside managed media directory: ' + dirName);
    }
  }
  mkdirSync(output, { mode: 0o700 });
  try {
    const databases = {};
    for (const file of [...databaseFiles, ...optionalDatabaseFiles.filter(name => existsSync(join(source, name)))]) {
      regularFile(join(source, file));
      const target = join(output, file);
      const db = new DatabaseSync(join(source, file), { readOnly: true });
      try { await backup(db, target); } finally { db.close(); }
      chmodSync(target, 0o600);
      const snapshot = new DatabaseSync(target);
      try { snapshot.exec('PRAGMA journal_mode = DELETE'); } finally { snapshot.close(); }
      databases[file] = await inspectDatabase(target);
    }
    const media = {};
    let hasMedia = false;
    for (const dirName of optionalMediaDirectories) {
      const entries = walkMediaDirectory(source, dirName);
      if (!entries) continue;
      hasMedia = true;
      const outDir = join(output, dirName);
      mkdirSync(outDir, { mode: 0o700 });
      const files = {};
      for (const entry of entries) {
        const destFile = join(outDir, ...entry.relPath.split('/'));
        mkdirSync(dirname(destFile), { recursive: true, mode: 0o700 });
        copyFileSync(entry.absPath, destFile);
        chmodSync(destFile, 0o600);
        const mtimeMs = Math.trunc(entry.stat.mtimeMs);
        const ts = new Date(mtimeMs);
        utimesSync(destFile, ts, ts);
        files[entry.relPath] = {
          size: entry.stat.size,
          sha256: await sha256File(destFile),
          mtimeMs,
        };
      }
      media[dirName] = files;
    }
    const manifest = { format: 1, createdAt: new Date().toISOString(), databases, ...(hasMedia && { media }) };
    writeFileSync(join(output, manifestName), JSON.stringify(manifest, null, 2) + '\n',
      { mode: 0o600, flag: 'wx', flush: true });
    return manifest;
  } catch (error) {
    discardBackup(output);
    throw error;
  }
}

if (invoked(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node backup.mjs DATA_DIR NEW_BACKUP_DIR');
    const dataDir = resolve(process.argv[2]);
    const release = acquireSchedulerLease(dataDir);
    try { await backupWorkbench(dataDir, resolve(process.argv[3])); } finally { release(); }
    console.log('SQLite backup verified and manifest written');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
