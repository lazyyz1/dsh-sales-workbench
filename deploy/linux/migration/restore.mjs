import { chmodSync, copyFileSync, existsSync, lstatSync, mkdtempSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { discardBackup } from './backup.mjs';
import { databaseFiles, invoked, manifestName, regularFile, verifyBackup } from './verify.mjs';

export async function restoreWorkbench(source, destination) {
  const dest = resolve(destination);
  const checkDestination = () => {
    try { lstatSync(dest); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    throw new Error('Restore destination must be a new directory: ' + dest);
  };
  checkDestination();
  const stage = mkdtempSync(join(dirname(dest), '.' + basename(dest) + '-restore-'));
  try {
    chmodSync(stage, 0o700);
    for (const file of [manifestName, ...databaseFiles]) {
      const from = join(source, file);
      regularFile(from);
      copyFileSync(from, join(stage, file));
      chmodSync(join(stage, file), 0o600);
    }
    const manifest = await verifyBackup(stage);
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
