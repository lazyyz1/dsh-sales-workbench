import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const fixtureSource = 'src-fixture';
export const fixtureOwn = '12345';
export const fixturePeer = '1234567890123456';
export const fixtureAt = '2026-11-24T02:00:00.000Z';

export function syntheticArchive(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-archive-fixture-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const archiveHome = join(folder, 'archive');
  const directory = join(archiveHome, 'serverData');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'archive.db');
  const write = action => {
    const db = new DatabaseSync(file);
    try { return action(db); } finally { db.close(); }
  };
  function initialize() {
    write(db => db.exec(`
      CREATE TABLE collection_batches (batch_id TEXT PRIMARY KEY, source_instance_id TEXT, collected_at TEXT, status TEXT);
      CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY, display_name TEXT, conversation_type TEXT, last_message_at TEXT);
      CREATE TABLE participants (participant_id TEXT PRIMARY KEY, display_name TEXT, participant_kind TEXT, metadata_json TEXT);
      CREATE TABLE messages (stable_message_id TEXT, source_instance_id TEXT, conversation_id TEXT, sender_id TEXT,
        sent_at TEXT, direction TEXT, message_type TEXT, body_text TEXT, payload_json TEXT, raw_type INTEGER,
        PRIMARY KEY (source_instance_id, stable_message_id));
      CREATE TABLE media (media_id TEXT PRIMARY KEY);
      CREATE TABLE message_media (stable_message_id TEXT, media_id TEXT);
      INSERT INTO participants VALUES ('${fixtureOwn}', '测试销售', NULL, '{"organization":"测试公司"}'),
        ('${fixturePeer}', '测试客户', NULL, '{"english_name":"Fixture","organization":"客户公司","mobile":"13800138001"}'),
        ('12345678901234567', '陌生会话', NULL, NULL), ('66666', '测试机器人', 'bot', NULL);
      INSERT INTO conversations VALUES ('contact', '测试客户', 'direct', NULL), ('unknown', '陌生会话', 'direct', NULL),
        ('bot', '测试机器人', 'direct', NULL), ('group', '测试群', 'group', NULL),
        ('document', '测试文档', 'document', NULL), ('system', '系统通知', 'system', NULL);
    `));
  }
  initialize();
  function message(id, { conversation = 'contact', from = fixturePeer, at = fixtureAt, direction = 'incoming',
    type = 'text', body = '合成正文', payload = null, raw = null, source = fixtureSource } = {}) {
    write(db => db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, source, conversation, from, at, direction, type, body, payload, raw));
  }
  function collected(id, at = fixtureAt, source = fixtureSource) {
    write(db => db.prepare("INSERT INTO collection_batches VALUES (?, ?, ?, 'completed')").run(id, source, at));
  }
  return { folder, archiveHome, file, write, initialize, message, collected };
}
