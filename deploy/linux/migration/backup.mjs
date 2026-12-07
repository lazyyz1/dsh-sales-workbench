import { chmodSync, existsSync, mkdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { acquireSchedulerLease } from '../../../sales-inbox/core/scheduler.mjs';
import { databaseFiles, inspectDatabase, invoked, manifestName, optionalDatabaseFiles, regularFile } from './verify.mjs';

export function discardBackup(folder) {
  for (const name of [manifestName, ...databaseFiles, ...optionalDatabaseFiles].flatMap(file => [file, file + '-journal', file + '-wal', file + '-shm'])) {
    try { unlinkSync(join(folder, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  rmdirSync(folder);
}

export async function backupWorkbench(source, output) {
  for (const file of databaseFiles) regularFile(join(source, file));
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
    const manifest = { format: 1, createdAt: new Date().toISOString(), databases };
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
