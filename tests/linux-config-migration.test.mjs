import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backupWorkbench } from '../deploy/linux/migration/backup.mjs';
import { restoreWorkbench } from '../deploy/linux/migration/restore.mjs';
import { databaseFiles, verifyBackup } from '../deploy/linux/migration/verify.mjs';
import { renderFollowupGraphics } from '../sales-inbox/followup-graphics.mjs';
import { recordingMedia, stageRecording } from '../sales-inbox/recording-media.mjs';
import { createWorkbenchConfig, reEncryptWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'batch2-migration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('both SQLite snapshots include committed WAL rows, verify integrity, and restore as one staged pair', async t => {
  const root = temp(t);
  const snapshot = join(root, 'snapshot');
  const restored = join(root, 'restored');
  const handles = databaseFiles.map((file, index) => {
    const db = new DatabaseSync(join(root, file));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE sample (value INTEGER)');
    db.prepare('INSERT INTO sample VALUES (?)').run(index + 1);
    return db;
  });
  t.after(() => handles.forEach(db => { if (db.isOpen) db.close(); }));
  assert.ok(databaseFiles.every(file => existsSync(join(root, file + '-wal'))));
  const manifest = await backupWorkbench(root, snapshot);
  assert.deepEqual(await verifyBackup(snapshot), manifest);
  for (const file of databaseFiles) {
    assert.deepEqual(manifest.databases[file].rowCounts, { sample: 1 });
    assert.deepEqual(manifest.databases[file].quickCheck, ['ok']);
    assert.deepEqual(manifest.databases[file].foreignKeyCheck, []);
  }
  for (const db of handles) db.close();
  await restoreWorkbench(snapshot, restored);
  assert.deepEqual(await verifyBackup(restored), manifest);
  await assert.rejects(restoreWorkbench(snapshot, restored), /new directory/);
  appendFileSync(join(snapshot, databaseFiles[1]), 'tampered');
  await assert.rejects(restoreWorkbench(snapshot, join(root, 'rejected')), /SHA-256 or size mismatch/);
  assert.equal(existsSync(join(root, 'rejected')), false);
  assert.equal(readdirSync(root).some(name => name.includes('-restore-')), false);
});

test('key rotation commits all sections together, preserves AAD, and rolls all changes back on failure', t => {
  const folder = temp(t);
  const oldKey = '1'.repeat(64);
  const nextKey = '2'.repeat(64);
  const rotate = { env: { DSH_SALES_CONFIG_KEY: nextKey, DSH_SALES_OLD_CONFIG_KEY: oldKey } };
  const config = createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: oldKey } });
  const values = { company: { tenantKey: 'tt-fixture' }, feishuTargets: { groups: {} }, worker: { corpId: 'wwFixture' } };
  config.setMany(values);
  config.clear();
  const db = new DatabaseSync(join(folder, databaseFiles[0]));
  try {
    const all = () => db.prepare('SELECT * FROM workbench_config ORDER BY section').all();
    const initial = all();
    const update = db.prepare('UPDATE workbench_config SET payload = ? WHERE section = ?');
    update.run('invalid.payload.data', 'worker');
    const corrupted = all();
    assert.throws(() => reEncryptWorkbenchConfig(folder, rotate));
    assert.deepEqual(all(), corrupted);
    update.run(initial.at(-1).payload, 'worker');
    assert.equal(reEncryptWorkbenchConfig(folder, rotate), Object.keys(values).length);
    for (const [index, row] of all().entries()) {
      assert.equal(row.section, initial[index].section);
      assert.notEqual(row.payload.split('.')[0], initial[index].payload.split('.')[0]);
    }
    const open = key => createWorkbenchConfig(folder, { env: { DSH_SALES_CONFIG_KEY: key }, readOnly: true });
    const updated = open(nextKey);
    for (const [name, expected] of Object.entries(values)) {
      assert.deepEqual(updated.get(name), expected);
      assert.throws(() => open(oldKey).get(name));
    }
    updated.clear();
  } finally { db.close(); }
});

test('Linux graphics generate both SVGs and pass them to a Linux rasterizer only', async () => {
  const commands = [];
  const result = await renderFollowupGraphics({
    name: '测试客户', picture: { purchases: [] }, notes: [{ title: '首次沟通' }],
  }, { platform: 'linux', execute(command, args) {
    commands.push(command);
    const svg = readFileSync(args.at(-1), 'utf8');
    assert.match(svg, /<svg\b[^>]*>[\s\S]*<\/svg>/);
    assert.match(svg, commands.length === 1 ? /测试客户/ : /首次沟通/);
    writeFileSync(args[args.indexOf('-o') + 1], 'fixture-png-' + commands.length);
  } });
  assert.deepEqual(commands, ['rsvg-convert', 'rsvg-convert']);
  assert.equal(result.degraded, false);
  assert.match(result.specs.summaryCard.headline, /测试客户/);
  assert.equal(result.specs.journeyFlow.steps[0].label, '首次沟通');
  assert.equal(result.summaryPng.buffer.toString(), 'fixture-png-1');
  assert.equal(result.journeyPng.buffer.toString(), 'fixture-png-2');
});

test('Linux renderer failure keeps graphic specs and degrades without partial images', async () => {
  const commands = [];
  const result = await renderFollowupGraphics({ picture: { purchases: [] }, notes: [{ title: '首次沟通' }] },
    { platform: 'linux', execute(command, args) {
      commands.push(command);
      if (commands.length === 2) throw new Error('journey render failed');
      writeFileSync(args[args.indexOf('-o') + 1], 'fixture-summary');
    } });
  assert.deepEqual(commands, ['rsvg-convert', 'rsvg-convert']);
  assert.equal(result.degraded, true);
  assert.equal(result.reason, 'render-failed');
  assert.equal(result.summaryPng, null);
  assert.equal(result.journeyPng, null);
  assert.ok(result.specs.summaryCard);
});

test('missing ffprobe or ffmpeg rejects new audio and already-stored bytes still support Range', async t => {
  const folder = temp(t);
  const bytes = Buffer.from('RIFF0000WAVEfixture-bytes');
  const url = 'http://fixture.invalid/recording';
  for (const missing of ['ffprobe', 'ffmpeg']) {
    const request = new Request(url, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: bytes });
    await assert.rejects(stageRecording(request, folder, 'wav', undefined, {
      execute(binary) {
        if (binary === missing) throw Object.assign(new Error('Fixture executable not found'), { code: 'ENOENT' });
        return { stdout: JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le' }] }) };
      },
    }), { status: 503, code: 'MEDIA_TOOLS_MISSING' });
    assert.deepEqual(readdirSync(folder), []);
  }
  const path = join(folder, 'existing.wav');
  writeFileSync(path, bytes);
  const ranged = recordingMedia(path, { size: bytes.length, type: 'audio/wav', extension: 'wav' },
    new Request(url, { headers: { range: 'bytes=4-7' } }));
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 4-7/' + bytes.length);
  assert.equal(await ranged.text(), '0000');
});
