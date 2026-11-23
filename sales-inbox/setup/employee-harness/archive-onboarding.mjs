import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function read(archiveHome, callback, empty) {
  const file = join(archiveHome, 'serverData', 'archive.db');
  if (!existsSync(file)) return empty;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return callback(db); } finally { db.close(); }
}

export function collectedBatches(archiveHome) {
  return read(archiveHome, db => db.prepare(`SELECT batch_id id, source_instance_id source, collected_at at
    FROM collection_batches WHERE status = 'completed'`).all(), []);
}

function metadata(participant) {
  try { return JSON.parse(participant?.metadata_json || '{}') ?? {}; } catch { return {}; }
}

function classify(participant, externalIds) {
  if (!participant) return 'unknown';
  const info = metadata(participant);
  const kind = String(participant.participant_kind || info.contact_type || '').toLowerCase();
  if (['internal', 'employee', 'colleague', 'bot', 'system', 'robot'].includes(kind) || info.is_external === false) return 'exclude';
  if (['external', 'external_contact', 'customer'].includes(kind) || info.is_external === true ||
      externalIds.has(participant.participant_id)) return 'external';
  return 'unknown';
}

export function latestArchiveSources(archiveHome, previousBatches, installation, { externalIds = new Set() } = {}) {
  const before = new Map(previousBatches.map(row => [row.id, row.at]));
  const sources = [...new Set(collectedBatches(archiveHome).filter(batch => before.get(batch.id) !== batch.at)
    .map(batch => batch.source).filter(Boolean))];
  if (!sources.length) return [];
  return read(archiveHome, db => sources.map(source => {
    const chats = db.prepare(`SELECT c.conversation_id id, c.display_name name, max(m.sent_at) lastAt
      FROM messages m JOIN conversations c ON c.conversation_id = m.conversation_id
      WHERE m.source_instance_id = ? AND c.conversation_type = 'direct'
        AND m.direction IN ('incoming', 'outgoing') AND m.message_type = 'text'
      GROUP BY c.conversation_id, c.display_name ORDER BY lastAt DESC`).all(source);
    const participants = db.prepare('SELECT participant_id, display_name, participant_kind, metadata_json FROM participants WHERE participant_id = ?');
    const senders = db.prepare(`SELECT DISTINCT sender_id id FROM messages WHERE source_instance_id = ?
      AND conversation_id = ? AND direction = 'incoming' AND sender_id IS NOT NULL`);
    const texts = db.prepare(`SELECT stable_message_id id, sent_at at, direction, body_text body
      FROM messages WHERE source_instance_id = ? AND conversation_id = ?
      AND direction IN ('incoming', 'outgoing') AND message_type = 'text'
      ORDER BY sent_at, stable_message_id`);
    const own = db.prepare(`SELECT DISTINCT sender_id id FROM messages WHERE source_instance_id = ?
      AND direction = 'outgoing' AND sender_id IS NOT NULL LIMIT 2`).all(source);
    const person = own.length === 1 ? participants.get(own[0].id) : null;
    const key = digest([installation, source]);
    const conversations = [];
    for (const chat of chats) {
      const contacts = senders.all(source, chat.id);
      const peer = contacts.length === 1 && contacts[0].id !== own[0]?.id
        ? participants.get(contacts[0].id) ?? { participant_id: contacts[0].id } : null;
      const kind = classify(peer, externalIds);
      if (kind === 'exclude' || /^(文件传输助手|企业微信团队|系统通知)$/.test(peer?.display_name || chat.name || '')) continue;
      const messages = texts.all(source, chat.id)
        .filter(row => row.id && typeof row.body === 'string' && row.body.trim() && Number.isFinite(Date.parse(row.at)))
        .map(row => ({ id: digest([source, row.id]), at: row.at, direction: row.direction, text: row.body }));
      if (messages.length) conversations.push({
        conversation: digest([key, chat.id]), legacy: digest([source, chat.id]),
        name: (peer?.display_name || chat.name || '').slice(0, 140), lastAt: chat.lastAt, kind, messages,
        ...(externalIds.has(peer?.participant_id) ? { externalId: peer.participant_id } : {}),
      });
    }
    return {
      key, label: person?.display_name || '本机来源 ' + key.slice(0, 6),
      organization: metadata(person).organization || '', lastAt: chats[0]?.lastAt || '', conversations,
    };
  }), []);
}
