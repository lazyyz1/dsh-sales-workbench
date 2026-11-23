import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanupLegacyArchive } from '../sales-inbox/real-data-archive-cleanup.mjs';

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'real-archive-cleanup-'));
  const archivePath = join(folder, 'archive.db');
  const backups = join(folder, 'backups');
  const db = new DatabaseSync(archivePath);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY, display_name TEXT, conversation_type TEXT);
    CREATE TABLE messages (stable_message_id TEXT, source_instance_id TEXT, conversation_id TEXT,
      sent_at TEXT, direction TEXT, message_type TEXT, body_text TEXT,
      PRIMARY KEY (source_instance_id, stable_message_id));
    INSERT INTO conversations VALUES ('thread-04', '沈嘉', 'direct'), ('real-conversation', '测试客户', 'direct');`);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  return { folder, archivePath, backups, db };
}

const retiredMessage = ['thread-04-m0', 'desktop-a', 'thread-04', '2026-11-18T09:40:00+08:00',
  'incoming', 'text', '方便给我一个团队版大概方案吗？'];

test('missing archive is left absent', t => {
  const folder = mkdtempSync(join(tmpdir(), 'absent-archive-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const archive = join(folder, 'archive.db');
  assert.equal(cleanupLegacyArchive(archive, join(folder, 'backups')).removedMessages, 0);
  assert.equal(existsSync(archive), false);
  assert.deepEqual(readdirSync(folder), []);
});

test('mixed archive keeps real messages, names and near matches; backup includes WAL and retry is inert', t => {
  const { db, archivePath, backups } = setup(t);
  const insert = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(...retiredMessage);
  insert.run('real-message', 'real-account', 'real-conversation', '2026-11-18T09:41:00+08:00',
    'incoming', 'text', '这是客户要求的测试订单，请保留真实记录。');
  insert.run(...retiredMessage.map((value, index) => index === 1 ? 'desktop-b' : value));
  const before = db.prepare('SELECT * FROM messages').all();
  const result = cleanupLegacyArchive(archivePath, backups);
  assert.equal(result.removedMessages, 1);
  assert.equal(result.removedConversations, 0);
  assert.deepEqual(db.prepare('SELECT * FROM messages').all(), before.slice(1));
  assert.equal(db.prepare('SELECT count(*) AS count FROM conversations').get().count, 2);
  const backup = new DatabaseSync(join(result.backupDirectory, 'archive.db'), { readOnly: true });
  try { assert.deepEqual(backup.prepare('SELECT * FROM messages').all(), before); }
  finally { backup.close(); }
  assert.equal(cleanupLegacyArchive(archivePath, backups).backupDirectory, null);
  assert.equal(readdirSync(backups).length, 1);
});

test('only the empty conversation belonging to a removed exact fixture is removed', t => {
  const { db, archivePath, backups } = setup(t);
  db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)').run(...retiredMessage);
  const result = cleanupLegacyArchive(archivePath, backups);
  assert.equal(result.removedMessages, 1);
  assert.equal(result.removedConversations, 1);
  assert.deepEqual(db.prepare('SELECT conversation_id FROM conversations').all().map(row => row.conversation_id), ['real-conversation']);
});

test('a revised message with the old fixture identity is preserved', t => {
  const { db, archivePath, backups } = setup(t);
  db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(...retiredMessage.slice(0, 6), '用户已经替换为自己的真实沟通记录');
  assert.equal(cleanupLegacyArchive(archivePath, backups).removedMessages, 0);
  assert.equal(existsSync(backups), false);
  assert.equal(db.prepare('SELECT count(*) AS count FROM messages').get().count, 1);
});

test('a database constraint failure rolls back the cleanup and leaves a backup', t => {
  const { db, archivePath, backups } = setup(t);
  db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)').run(...retiredMessage);
  db.exec("CREATE TRIGGER keep_message BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'fixture constraint'); END");
  assert.throws(() => cleanupLegacyArchive(archivePath, backups), /旧演练归档清理未完成/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM messages').get().count, 1);
  assert.equal(readdirSync(backups).length, 1);
});
