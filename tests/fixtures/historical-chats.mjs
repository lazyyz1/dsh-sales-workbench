import { join } from 'node:path';
import { openLocalWeComDatabase, messageFingerprint } from '../../sales-inbox/local-wecom-chats.mjs';

export function seedHistoricalChats(folder, lead, messages, queue) {
  const db = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  try {
    db.exec('BEGIN IMMEDIATE');
    const insert = db.prepare('INSERT OR REPLACE INTO local_chat_messages(owner,lead,id,sent_at,direction,body,kind,raw_type) VALUES(?,?,?,?,?,?,?,?)');
    const prior = db.prepare('SELECT * FROM local_chat_messages WHERE owner=? AND lead=? AND id=?');
    for (const row of messages) {
      const keys = [lead.owner.id, lead.id, row.id];
      const old = prior.get(...keys);
      if (old) db.prepare('INSERT OR IGNORE INTO local_chat_revisions VALUES(?,?,?,?)').run(...keys, messageFingerprint(old.sent_at, old.direction, old.body));
      insert.run(...keys, row.at, row.direction, row.text, row.kind || 'text', row.raw_type ?? null);
    }
    queue?.queueDossier(lead.id, db);
    db.exec('COMMIT');
  } finally { db.close(); }
}
