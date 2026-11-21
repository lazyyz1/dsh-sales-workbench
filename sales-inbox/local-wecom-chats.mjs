import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const digest = /^[a-f0-9]{64}$/;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export function createLocalWeComChats(folder) {
  const filename = join(folder, 'employee-wecom-chats.sqlite');

  function open() {
    const db = new DatabaseSync(filename);
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS local_chats (
        owner TEXT NOT NULL, lead TEXT NOT NULL, source TEXT NOT NULL,
        PRIMARY KEY (owner, lead), UNIQUE (owner, source)
      );
      CREATE TABLE IF NOT EXISTS local_chat_messages (
        owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL,
        sent_at TEXT NOT NULL, direction TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (owner, lead, id)
      );
      CREATE INDEX IF NOT EXISTS local_chat_timeline ON local_chat_messages (owner, lead, sent_at);`);
    return db;
  }

  function summary(lead, includeMessages = false) {
    const owner = lead?.owner?.id;
    if (!owner || !existsSync(filename)) return { count: 0, lastAt: '', messages: [] };
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      const { count, lastAt } = db.prepare(
        'SELECT count(*) count, max(sent_at) lastAt FROM local_chat_messages WHERE owner = ? AND lead = ?'
      ).get(owner, lead.id);
      const messages = includeMessages && count ? db.prepare(
        'SELECT id, sent_at at, direction, body text FROM local_chat_messages WHERE owner = ? AND lead = ? ORDER BY sent_at DESC, id DESC LIMIT 250'
      ).all(owner, lead.id).reverse().map(row => ({ ...row, source: 'employee-local', type: 'text' })) : [];
      return { count, lastAt: lastAt || '', messages };
    } finally { db.close(); }
  }

  async function receive(request, actor, leadsFor) {
    if (actor === 'manager') return reply({ error: '请使用负责此客户的销售账号' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: '上传格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return reply({ error: '上传格式有误' }, 400); }
    const lead = body && leadsFor(actor).find(row => row.id === body.leadId && row.wecom);
    if (!lead) return reply({ error: '找不到你负责的这位企微客户' }, 404);
    if (typeof body.source !== 'string' || !digest.test(body.source) ||
        !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 100) {
      return reply({ error: '上传的企微会话格式有误' }, 400);
    }
    const rows = [];
    for (const row of body.messages) {
      if (typeof row?.id !== 'string' || !digest.test(row.id) ||
          typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) ||
          !['incoming', 'outgoing'].includes(row.direction) ||
          typeof row.text !== 'string' || !row.text.trim() || row.text.length > 8000) {
        return reply({ error: '上传的企微消息格式有误' }, 400);
      }
      rows.push({ ...row, at: new Date(row.at).toISOString() });
    }
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      const ownerLink = db.prepare('SELECT source FROM local_chats WHERE owner = ? AND lead = ?').get(actor, lead.id);
      const sourceLink = db.prepare('SELECT lead FROM local_chats WHERE owner = ? AND source = ?').get(actor, body.source);
      if ((ownerLink && ownerLink.source !== body.source) || (sourceLink && sourceLink.lead !== lead.id)) {
        db.exec('ROLLBACK');
        return reply({ error: '这个客户与本机单聊的关联有冲突，请核对账号和客户' }, 409);
      }
      if (!ownerLink) db.prepare('INSERT INTO local_chats VALUES (?, ?, ?)').run(actor, lead.id, body.source);
      const update = db.prepare(`INSERT INTO local_chat_messages VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (owner, lead, id) DO UPDATE SET sent_at = excluded.sent_at, direction = excluded.direction, body = excluded.body`);
      for (const row of rows) update.run(actor, lead.id, row.id, row.at, row.direction, row.text);
      const { count } = db.prepare('SELECT count(*) count FROM local_chat_messages WHERE owner = ? AND lead = ?').get(actor, lead.id);
      db.exec('COMMIT');
      return reply({ customer: lead.name, stored: count });
    } finally { db.close(); }
  }

  return { summary, receive };
}
