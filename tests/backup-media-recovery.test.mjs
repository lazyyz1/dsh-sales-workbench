import assert from 'node:assert/strict';
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backupWorkbench, discardBackup } from '../deploy/linux/migration/backup.mjs';
import { restoreWorkbench } from '../deploy/linux/migration/restore.mjs';
import {
  databaseFiles, optionalDatabaseFiles, optionalMediaDirectories, readBackupManifest, verifyBackup,
} from '../deploy/linux/migration/verify.mjs';

function makeTemp(t, prefix = 'media-recovery-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('full rehearsal: WAL SQLite + intake-master + nested sales-screenshots (with mtime) + recordings backup, verify, restore & re-verify', async t => {
  const root = makeTemp(t);
  const dataDir = join(root, 'data');
  const backupDir = join(root, 'backup-snap');
  const restoreDir = join(root, 'restored-data');
  mkdirSync(dataDir);

  const handles = [...databaseFiles, ...optionalDatabaseFiles].map((file, idx) => {
    const db = new DatabaseSync(join(dataDir, file));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT)');
    db.prepare('INSERT INTO items VALUES (?, ?)').run(idx + 1, 'row-' + file);
    return db;
  });
  t.after(() => handles.forEach(db => { if (db.isOpen) db.close(); }));

  // Near-30d expiry screenshot + nested screenshot + audio recording
  const shotsDir = join(dataDir, 'sales-screenshots', 'tenantA', 'batch01');
  const recDir = join(dataDir, 'recordings', 'tenantA', '2026-11');
  mkdirSync(shotsDir, { recursive: true });
  mkdirSync(recDir, { recursive: true });

  const oldShot = join(shotsDir, '000.png');
  const freshShot = join(shotsDir, '001.jpg');
  const callAudio = join(recDir, 'call-001.m4a');
  writeFileSync(oldShot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
  writeFileSync(freshShot, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]));
  writeFileSync(callAudio, Buffer.from('FAKE-M4A-AUDIO-BYTES'));

  const oldMtimeMs = Date.parse('2026-11-10T08:15:30.000Z');
  const freshMtimeMs = Date.parse('2026-12-08T19:45:12.000Z');
  utimesSync(oldShot, new Date(oldMtimeMs), new Date(oldMtimeMs));
  utimesSync(freshShot, new Date(freshMtimeMs), new Date(freshMtimeMs));

  assert.deepEqual(optionalMediaDirectories, ['sales-screenshots', 'recordings']);

  const manifest = await backupWorkbench(dataDir, backupDir);
  for (const db of handles) db.close();

  assert.equal(manifest.format, 1);
  assert.ok(manifest.media);
  assert.equal(manifest.media['sales-screenshots']['tenantA/batch01/000.png'].mtimeMs, oldMtimeMs);
  assert.equal(manifest.media['sales-screenshots']['tenantA/batch01/001.jpg'].mtimeMs, freshMtimeMs);
  assert.ok(manifest.media.recordings['tenantA/2026-11/call-001.m4a'].sha256);

  // Check backup mtime preservation as well
  assert.equal(Math.trunc(statSync(join(backupDir, 'sales-screenshots', 'tenantA', 'batch01', '000.png')).mtimeMs), oldMtimeMs);
  assert.deepEqual(await verifyBackup(backupDir), manifest);

  // Restore into brand-new directory and verify
  const restoredManifest = await restoreWorkbench(backupDir, restoreDir);
  // Restore rotates intake-master epoch but preserves media metadata identically
  assert.deepEqual(restoredManifest.media, manifest.media);
  assert.deepEqual(await verifyBackup(restoreDir), restoredManifest);

  const restoredOldShot = join(restoreDir, 'sales-screenshots', 'tenantA', 'batch01', '000.png');
  const restoredAudio = join(restoreDir, 'recordings', 'tenantA', '2026-11', 'call-001.m4a');
  assert.deepEqual(readFileSync(restoredOldShot), readFileSync(oldShot));
  assert.deepEqual(readFileSync(restoredAudio), readFileSync(callAudio));
  // Crucial 30-day retention protection: original mtimeMs preserved across backup AND restore
  assert.equal(Math.trunc(statSync(restoredOldShot).mtimeMs), oldMtimeMs);
  assert.equal(Math.trunc(statSync(join(restoreDir, 'sales-screenshots', 'tenantA', 'batch01', '001.jpg')).mtimeMs), freshMtimeMs);

  // Verify intake-master instance_epoch was rotated and WAL data survived
  const restoredMaster = new DatabaseSync(join(restoreDir, 'intake-master.sqlite'), { readOnly: true });
  try {
    assert.ok(restoredMaster.prepare("SELECT value FROM master_meta WHERE key='instance_epoch'").get()?.value);
    assert.equal(restoredMaster.prepare('SELECT val FROM items WHERE id=3').get().val, 'row-intake-master.sqlite');
  } finally {
    restoredMaster.close();
  }
});

test('backup and restore reject unrecorded extra files, stripped manifest.media, tampered media, path traversal, symlinks, and recursive output', async t => {
  const root = makeTemp(t);
  const dataDir = join(root, 'data');
  const backupDir = join(root, 'backup');
  mkdirSync(join(dataDir, 'sales-screenshots', 't1'), { recursive: true });
  for (const file of databaseFiles) {
    const db = new DatabaseSync(join(dataDir, file));
    db.exec('CREATE TABLE t (x INT)');
    db.close();
  }
  const shot = join(dataDir, 'sales-screenshots', 't1', 'a.png');
  writeFileSync(shot, 'png-bytes');

  // Output directory inside managed media directory is rejected without corrupting source
  await assert.rejects(
    backupWorkbench(dataDir, join(dataDir, 'sales-screenshots', 'nested-out')),
    /inside managed media directory/,
  );

  const manifest = await backupWorkbench(dataDir, backupDir);
  assert.deepEqual(await verifyBackup(backupDir), manifest);

  // 1. Extra unrecorded file in source backup dir is rejected by BOTH verifyBackup & restoreWorkbench
  const rogue = join(backupDir, 'sales-screenshots', 't1', 'rogue.png');
  writeFileSync(rogue, 'unrecorded');
  await assert.rejects(verifyBackup(backupDir), /file count mismatch/);
  await assert.rejects(restoreWorkbench(backupDir, join(root, 'out-rogue')), /file count mismatch/);
  assert.equal(existsSync(join(root, 'out-rogue')), false);
  assert.equal(readdirSync(root).some(n => n.includes('-restore-')), false);
  rmSync(rogue);

  // 2. Stripping manifest.media while keeping media directory is rejected
  const savedManifestRaw = readFileSync(join(backupDir, 'manifest.json'), 'utf8');
  const withoutMedia = { ...manifest };
  delete withoutMedia.media;
  writeFileSync(join(backupDir, 'manifest.json'), JSON.stringify(withoutMedia));
  await assert.rejects(verifyBackup(backupDir), /Unexpected unrecorded media/);
  await assert.rejects(restoreWorkbench(backupDir, join(root, 'out-stripped')), /Unexpected unrecorded media/);
  assert.equal(existsSync(join(root, 'out-stripped')), false);

  // 3. Path traversal in manifest.media is rejected
  writeFileSync(join(backupDir, 'manifest.json'), JSON.stringify({
    ...manifest,
    media: { 'sales-screenshots': { '../escape.png': manifest.media['sales-screenshots']['t1/a.png'] } },
  }));
  await assert.rejects(verifyBackup(backupDir), /Invalid media path/);
  await assert.rejects(restoreWorkbench(backupDir, join(root, 'out-trav')), /Invalid media path/);
  writeFileSync(join(backupDir, 'manifest.json'), savedManifestRaw);

  // 4. Tampered media bytes rejected
  appendFileSync(join(backupDir, 'sales-screenshots', 't1', 'a.png'), 'tamper');
  await assert.rejects(verifyBackup(backupDir), /SHA-256 or size mismatch/);
  await assert.rejects(restoreWorkbench(backupDir, join(root, 'out-tamper')), /SHA-256 or size mismatch/);
  assert.equal(existsSync(join(root, 'out-tamper')), false);

  // 5. Legacy manifest without media dir & without manifest.media works unchanged, and discardBackup cleans nested media dirs cleanly
  const legacySrc = join(root, 'legacy-src');
  const legacyBak = join(root, 'legacy-bak');
  mkdirSync(legacySrc);
  for (const file of databaseFiles) {
    const db = new DatabaseSync(join(legacySrc, file));
    db.exec('CREATE TABLE t (x INT)');
    db.close();
  }
  const legacyManifest = await backupWorkbench(legacySrc, legacyBak);
  assert.equal(Object.hasOwn(legacyManifest, 'media'), false);
  assert.deepEqual(readBackupManifest(legacyBak), legacyManifest);
  await restoreWorkbench(legacyBak, join(root, 'legacy-restored'));
  assert.equal(existsSync(join(root, 'legacy-restored', 'workbench.sqlite')), true);

  // 6. Optional symlink test (run if OS permits creating symlinks without elevation)
  const symSrc = join(root, 'sym-src');
  mkdirSync(join(symSrc, 'sales-screenshots'), { recursive: true });
  for (const file of databaseFiles) {
    const db = new DatabaseSync(join(symSrc, file));
    db.exec('CREATE TABLE t (x INT)');
    db.close();
  }
  let createdSymlink = false;
  try {
    symlinkSync(shot, join(symSrc, 'sales-screenshots', 'link.png'));
    createdSymlink = lstatSync(join(symSrc, 'sales-screenshots', 'link.png')).isSymbolicLink();
  } catch { /* Windows without Developer Mode may throw EPERM */ }
  if (createdSymlink) {
    const symOut = join(root, 'sym-out');
    await assert.rejects(backupWorkbench(symSrc, symOut), /Symbolic link not permitted/);
    assert.equal(existsSync(symOut), false);
  }

  // 7. discardBackup removes nested media directories and leaves nothing behind
  const partialDir = join(root, 'partial-clean');
  mkdirSync(join(partialDir, 'sales-screenshots', 'nested'), { recursive: true });
  mkdirSync(join(partialDir, 'recordings', 'sub'), { recursive: true });
  writeFileSync(join(partialDir, 'sales-screenshots', 'nested', 'x.png'), 'x');
  writeFileSync(join(partialDir, 'recordings', 'sub', 'y.mp3'), 'y');
  writeFileSync(join(partialDir, 'manifest.json'), '{}');
  discardBackup(partialDir);
  assert.equal(existsSync(partialDir), false);
});
