import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { basename, dirname, join, resolve } from 'node:path';
import { discardBackup } from './backup.mjs';
import { requireOfflinePair, verifyContinuity } from './continuity.mjs';
import {
  inspectDatabase, readBackupManifest, invoked, manifestName,
  regularFile, resolveSafeMediaPath, verifyBackup, verifyMediaDirectories,
} from './verify.mjs';

// 同源恢复的目标是新目录里的配套 Core。若另有已运行的目标，传入该端停写后的备份作下界。
export async function restoreWorkbench(source, destination, { continuity = 'rotate', referenceDir } = {}) {
  if (!['rotate', 'same-source'].includes(continuity) || referenceDir !== undefined &&
      (continuity !== 'same-source' || typeof referenceDir !== 'string' || !referenceDir.trim()))
    throw new Error('Invalid restore continuity options');
  const dest = resolve(destination);
  const checkDestination = () => {
    try { lstatSync(dest); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    throw new Error('Restore destination must be a new directory: ' + dest);
  };
  checkDestination();
  const sourceManifest = readBackupManifest(source);
  if (continuity === 'same-source') {
    if (!sourceManifest.databases['intake-master.sqlite']) throw Error('Same-source restore requires an M1 backup');
    requireOfflinePair(source);
    if (referenceDir) requireOfflinePair(referenceDir);
  }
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
    if (continuity === 'same-source') {
      const reference = referenceDir && await verifyBackup(referenceDir);
      const audit = verifyContinuity(stage, manifest, referenceDir, reference);
      // 审计与三库一起发布，不修改任何业务表、游标、发布回执或原始备份。
      manifest.restoreAudit = [...(manifest.restoreAudit ?? []), audit];
      writeFileSync(join(stage, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flush: true });
      await verifyBackup(stage);
    } else if (Object.hasOwn(manifest.databases, 'intake-master.sqlite')) {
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
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      'same-source': { type: 'boolean' }, 'reference-dir': { type: 'string' },
    } });
    if (positionals.length !== 2) throw new Error('Usage: node restore.mjs BACKUP_DIR NEW_DATA_DIR [--same-source [--reference-dir TARGET_BACKUP_DIR]]');
    const [source, destination] = positionals.map(path => resolve(path));
    await restoreWorkbench(source, destination, { continuity: values['same-source'] ? 'same-source' : 'rotate',
      referenceDir: values['reference-dir'] });
    console.log('Verified SQLite restore published at ' + destination);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
