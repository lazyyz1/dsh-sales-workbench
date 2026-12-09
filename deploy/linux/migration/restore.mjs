import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join, resolve } from 'node:path';
import { discardBackup } from './backup.mjs';
import {
  inspectDatabase, readBackupManifest, invoked, manifestName,
  regularFile, resolveSafeMediaPath, verifyBackup, verifyMediaDirectories,
} from './verify.mjs';

export async function restoreWorkbench(source, destination) {
  const dest = resolve(destination);
  const checkDestination = () => {
    try { lstatSync(dest); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    throw new Error('Restore destination must be a new directory: ' + dest);
  };
  checkDestination();
  const sourceManifest = readBackupManifest(source);
  await verifyMediaDirectories(source, sourceManifest);
  const stage = mkdtempSync(join(dirname(dest), '.' + basename(dest) + '-restore-'));
  try {
    chmodSync(stage, 0o700);
    function stageFile(file) {
      const from = join(source, file);
      regularFile(from);
      copyFileSync(from, join(stage, file));
      chmodSync(join(stage, file), 0o600);
    }
    stageFile(manifestName);
    const input = readBackupManifest(stage);
    for (const file of Object.keys(input.databases)) stageFile(file);
    if (input.media) {
      for (const [dirName, entries] of Object.entries(input.media)) {
        const outDir = join(stage, dirName);
        mkdirSync(outDir, { mode: 0o700 });
        for (const [relPath, meta] of Object.entries(entries)) {
          const { absPath } = resolveSafeMediaPath(source, dirName, relPath);
          const targetFile = join(outDir, ...relPath.split('/'));
          mkdirSync(dirname(targetFile), { recursive: true, mode: 0o700 });
          copyFileSync(absPath, targetFile);
          chmodSync(targetFile, 0o600);
          const ts = new Date(meta.mtimeMs);
          utimesSync(targetFile, ts, ts);
        }
      }
    }
    const manifest = await verifyBackup(stage);
    if (Object.hasOwn(manifest.databases, 'intake-master.sqlite')) {
      const db = new DatabaseSync(join(stage, 'intake-master.sqlite'));
      try {
        db.exec('CREATE TABLE IF NOT EXISTS master_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
        db.prepare("INSERT OR REPLACE INTO master_meta(key,value) VALUES ('instance_epoch',?)").run(randomUUID());
        db.exec('PRAGMA journal_mode=DELETE');
      } finally { db.close(); }
      manifest.databases['intake-master.sqlite'] = await inspectDatabase(join(stage, 'intake-master.sqlite'));
      writeFileSync(join(stage, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flush: true });
      await verifyBackup(stage);
    }
    checkDestination();
    renameSync(stage, dest);
    return manifest;
  } finally {
    if (existsSync(stage)) discardBackup(stage);
  }
}

if (invoked(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node restore.mjs BACKUP_DIR NEW_DATA_DIR');
    await restoreWorkbench(resolve(process.argv[2]), resolve(process.argv[3]));
    console.log('Verified SQLite restore published at ' + resolve(process.argv[3]));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
