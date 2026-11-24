import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Fingerprints of the retired workspace-demo archive, never message seeds.
// Matching requires the exact ID, source, conversation, timestamp, direction,
// type and body together. A similar name or a test-related word is not enough.
const messageFields = ["stable_message_id","source_instance_id","conversation_id","sent_at","direction","message_type","body_text"];
const legacyMessages = new Map([
  [
    "thread-01-m0",
    "931c485ba089e2fcde48ab4df63b4cb92d9aaa52aa45bf168d541b8760db2a24"
  ],
  [
    "thread-01-m1",
    "168d019dc3a1388e52d8cf1243a5eefad4a67131cc88036c9dc920d802ec6bfd"
  ],
  [
    "thread-01-m2",
    "09414c622bff9bf2c23b37c8bc759c45d1401d91f01cfdbf08e385619c083dc2"
  ],
  [
    "thread-01-m3",
    "e61670ad0389e19019e234d8e462326573e0335d3ce189f449906d510b82b1cb"
  ],
  [
    "thread-01-m4",
    "aa76e7df91392e1d6c7a6cb9a39c2344aaa3c91d975e609aa9e1c378b2957aeb"
  ],
  [
    "thread-02-m0",
    "d1e8302665a447aa8de22088b657e80e2db0429f74d6287cd1acdf747eb29be2"
  ],
  [
    "thread-02-m1",
    "f7969eec219321ac029038e17a7c2131d3ce214a55c02ce341cdbf5c83e89bf4"
  ],
  [
    "thread-02-m2",
    "316fcd54813a8ffa66b2be2d49845c71357d9f5566a1c224b9a811e52d492175"
  ],
  [
    "thread-03-m0",
    "86be371e13d4f06036bd7f5113315b105c2fbc73b7ee60e931ad6f868ddee611"
  ],
  [
    "thread-03-m1",
    "ece1a9fea0f0eb894213f37b797d248f6eeec5188f12c0b0a7c0a08214f09ec5"
  ],
  [
    "thread-03-m2",
    "b9d6ee45b42f66a162d663bad1243b6a35eb431d8944c15c1f0002bc4a4200b6"
  ],
  [
    "thread-04-m0",
    "8b2f0051d253ecfc8d285e90c59a74ae3988eff19bf16c828147a090182f93ad"
  ],
  [
    "thread-05-m0",
    "b5300b858be44d23386c7eba91b7b3821142b3f3dffb81939f6ef6d8a848cd96"
  ],
  [
    "thread-05-m1",
    "c0697b251e7902e515b62e882c53d3208f854fb6a071f0326777c39b01abb085"
  ]
]);
const legacyConversations = new Map([
  [
    "thread-01",
    "许知远"
  ],
  [
    "thread-02",
    "方可"
  ],
  [
    "thread-03",
    "许知远"
  ],
  [
    "thread-04",
    "沈嘉"
  ],
  [
    "thread-05",
    "梁雨桐"
  ]
]);
const fingerprint = row => createHash('sha256').update(JSON.stringify(messageFields.map(key => row[key]))).digest('hex');

export function cleanupLegacyArchive(archivePath, backupRoot) {
  const result = { removedMessages: 0, removedConversations: 0, backupDirectory: null, warnings: [] };
  if (!existsSync(archivePath)) return result;
  const db = new DatabaseSync(archivePath);
  let transaction = false;
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON');
    const columns = db.prepare('PRAGMA table_info(messages)').all().map(row => row.name);
    if (!messageFields.every(field => columns.includes(field))) return result;
    const placeholders = [...legacyMessages].map(() => '?').join(', ');
    const rows = db.prepare(`SELECT ${messageFields.join(', ')} FROM messages WHERE stable_message_id IN (${placeholders})`)
      .all(...legacyMessages.keys()).filter(row => legacyMessages.get(row.stable_message_id) === fingerprint(row));
    if (!rows.length) return result;

    // VACUUM INTO makes a consistent SQLite snapshot, including committed WAL data.
    // Keep it outside the active archive so no normal reader can ingest it again.
    const directory = join(backupRoot, 'archive-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
    mkdirSync(directory, { recursive: true });
    const backupPath = join(directory, 'archive.db');
    db.exec("VACUUM INTO '" + backupPath.replaceAll("'", "''") + "'");
    result.backupDirectory = directory;

    db.exec('BEGIN IMMEDIATE');
    transaction = true;
    const remove = db.prepare('DELETE FROM messages WHERE ' + messageFields.map(field => field + ' = ?').join(' AND '));
    const touched = new Set();
    for (const row of rows) {
      // Re-check every field in the write, so a concurrent revision is preserved.
      const count = Number(remove.run(...messageFields.map(field => row[field])).changes);
      result.removedMessages += count;
      if (count) touched.add(row.conversation_id);
    }
    const conversationColumns = db.prepare('PRAGMA table_info(conversations)').all().map(row => row.name);
    if (['conversation_id', 'display_name', 'conversation_type'].every(field => conversationColumns.includes(field))) {
      const removeConversation = db.prepare("DELETE FROM conversations WHERE conversation_id = ? AND display_name = ? " +
        "AND conversation_type = 'direct' AND NOT EXISTS (SELECT 1 FROM messages WHERE messages.conversation_id = conversations.conversation_id)");
      for (const id of touched) {
        result.removedConversations += Number(removeConversation.run(id, legacyConversations.get(id)).changes);
      }
    }
    db.exec('COMMIT');
    transaction = false;
    writeFileSync(join(directory, 'cleanup.json'), JSON.stringify({
      version: 1, at: new Date().toISOString(), removedMessages: result.removedMessages,
      removedConversations: result.removedConversations,
    }, null, 2) + '\n', 'utf8');
    return result;
  } catch (error) {
    if (transaction) {
      db.exec('ROLLBACK');
      result.removedMessages = 0;
      result.removedConversations = 0;
    }
    throw new Error('旧演练归档清理未完成，原始数据已保留或备份：' + error.message, { cause: error });
  } finally {
    db.close();
  }
}

