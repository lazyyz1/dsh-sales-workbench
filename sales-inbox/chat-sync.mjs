import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = dirname(fileURLToPath(import.meta.url));

const DEFAULT_ARCHIVE_HOME = join(HERE, 'archive');

function cleanText(raw) {
  return String(raw ?? '')
    .replace(/\[敏感数据已脱敏\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function readArchive(archiveHome, allowedSourceIds) {
  const dbFile = join(archiveHome, 'serverData', 'archive.db');
  if (!existsSync(dbFile)) throw new Error('未找到历史归档库，请在客户详情上传聊天截图');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const conversations = db.prepare(`
      select conversation_id as id,
             display_name    as name,
             conversation_type as type,
             last_message_at as lastAt
      from conversations
    `).all();
    const messages = db.prepare(`
      select conversation_id as convId,
             sender_id       as sender,
             sent_at         as at,
             direction       as direction,
             message_type    as msgType,
             body_text       as text
             ${Array.isArray(allowedSourceIds) ? ', source_instance_id as sourceId' : ''}
      from messages
      order by sent_at asc
    `).all();
    if (!Array.isArray(allowedSourceIds)) return { conversations, messages };
    const allowed = new Set(allowedSourceIds);
    const scopedMessages = messages.filter(item => allowed.has(item.sourceId));
    const conversationsWithMessages = new Set(scopedMessages.map(item => item.convId));
    return { conversations: conversations.filter(item => conversationsWithMessages.has(item.id)), messages: scopedMessages };
  } finally {
    db.close();
  }
}

/** 归档总览：会话列表 + 每会话消息数与最后一句预览，供「企微归档」页用。 */
export function listArchive(archiveHome = DEFAULT_ARCHIVE_HOME) {
  const { conversations, messages } = readArchive(archiveHome);
  const buckets = new Map();
  for (const message of messages) {
    if (!buckets.has(message.convId)) buckets.set(message.convId, []);
    buckets.get(message.convId).push(message);
  }
  const list = conversations.map((conversation) => {
    const rows = buckets.get(conversation.id) || [];
    const last = rows.length ? rows[rows.length - 1] : null;
    return {
      id: conversation.id,
      name: conversation.name,
      type: conversation.type,
      lastAt: conversation.lastAt,
      count: rows.length,
      lastFrom: last ? (last.direction === 'outgoing' ? '我' : '客户') : '',
      lastText: last ? String(last.text || '').slice(0, 60) : '',
    };
  }).sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
  return { conversations: list, totalMessages: messages.length };
}

/** 单个会话的全部消息。 */
export function readConversation(conversationId, archiveHome = DEFAULT_ARCHIVE_HOME) {
  const { conversations, messages } = readArchive(archiveHome);
  const conversation = conversations.find((item) => item.id === conversationId);
  if (!conversation) throw new Error('未找到这段会话，请在客户详情上传聊天截图');
  return {
    conversation: { id: conversation.id, name: conversation.name, type: conversation.type, lastAt: conversation.lastAt },
    messages: messages
      .filter((message) => message.convId === conversationId)
      .map((message) => ({
        at: message.at,
        from: message.direction === 'outgoing' ? '我' : '客户',
        text: cleanText(message.text),
        type: message.msgType,
      })),
  };
}
