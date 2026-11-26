import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { archiveMessageTypes, archivePayloadColumns, serializeArchiveMessage } from './archive-messages.mjs';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// The raw system types classified by the 0.0.18 parser, including old stubs tagged unsupported.
const systemRawTypes = new Set([38, 40, 501, 503, 671, 10000, 1001, 1002, 1004, 1006, 1017, 1018, 1022, 1051, 1052, 1055, 1073, 2063]);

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

export function sourceIdentity(db, source) {
  const own = db.prepare(`SELECT DISTINCT sender_id id FROM messages WHERE source_instance_id = ?
    AND direction = 'outgoing' AND sender_id IS NOT NULL AND message_type IN (${archiveMessageTypes}) LIMIT 2`).all(source);
  const person = own.length === 1
    ? db.prepare('SELECT display_name, metadata_json FROM participants WHERE participant_id = ?').get(own[0].id) : null;
  const info = metadata(person);
  return { sender: own.length === 1 ? own[0].id : undefined, label: person?.display_name || '',
    organization: info.organization || '', userId: typeof info.wecom_userid === 'string' ? info.wecom_userid : '',
    corpId: typeof info.corp_id === 'string' ? info.corp_id : undefined };
}

const databaseFiles = ['message.db', 'session.db', 'user.db'];
const localDrivePath = /^(?:\\\\\?\\)?[A-Z]:\\[^\\]/i;

function localRoot(path) {
  if (process.platform === 'win32' && !localDrivePath.test(path)) return null;
  try {
    const resolved = realpathSync.native(path).replace(/^\\\\\?\\(?=[A-Z]:\\)/i, '');
    return process.platform !== 'win32' || localDrivePath.test(resolved) ? resolved : null;
  } catch { return null; }
}

export function discoverArchiveAccounts(archiveHome, roots) {
  const accounts = new Map();
  const visited = new Map();
  function scan(directory, depth) {
    if (!depth || /(?:^|[/\\])backup(?:[/\\]|$)/i.test(directory) || (visited.get(directory) || 0) >= depth) return;
    visited.set(directory, depth);
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    const names = new Map(entries.filter(entry => entry.isFile()).map(entry => [entry.name.toLowerCase(), entry.name]));
    if (databaseFiles.every(name => names.has(name))) {
      // Keep the same identity as the native collector, including its ASCII-only case folding.
      const normalized = directory.replaceAll('/', '\\').replace(/[A-Z]/g, letter => letter.toLowerCase());
      const id = 'src-' + createHash('sha256').update(normalized).digest('hex').slice(0, 20);
      try {
        const lastAt = new Date(statSync(join(directory, names.get('message.db'))).mtimeMs).toISOString();
        accounts.set(id, { id, directory, code: id.slice(-6).toUpperCase(), lastAt });
      } catch { accounts.delete(id); }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) scan(join(directory, entry.name), depth - 1);
    }
  }
  for (const path of roots.filter(Boolean)) {
    const directory = localRoot(path);
    if (directory) scan(directory, 6);
  }
  const identities = read(archiveHome, db => new Map([...accounts.keys()].map(id => [id, sourceIdentity(db, id)])), new Map());
  return [...accounts.values()].map(account => {
    const identity = identities.get(account.id);
    return { ...account, label: identity?.label || '本机企微账号', organization: identity?.organization || '' };
  }).sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.id.localeCompare(b.id));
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

function changedSources(archiveHome, previousBatches, expectedSource) {
  const before = new Map(previousBatches.map(row => [row.id, row.at]));
  const sources = [...new Set(collectedBatches(archiveHome).filter(batch => before.get(batch.id) !== batch.at)
    .map(batch => batch.source).filter(Boolean))];
  return expectedSource && (sources.length !== 1 || sources[0] !== expectedSource) ? [] : sources;
}

export function matchedArchiveSource(archiveHome, previousBatches, expectedSource) {
  return Boolean(expectedSource && changedSources(archiveHome, previousBatches, expectedSource).length);
}

export function latestArchiveSources(archiveHome, previousBatches, installation, { externalIds = new Set(), expectedSource } = {}) {
  const sources = changedSources(archiveHome, previousBatches, expectedSource);
  if (!sources.length) return [];
  return read(archiveHome, db => sources.map(source => archiveSource(db, source, installation, externalIds)), []);
}

function isContactAddition(row) {
  const phrase = /已添加.{0,40}(?:联系人|好友)|通过了.{0,20}(?:朋友|好友|联系人).{0,10}验证|现在(?:我们)?可以开始聊天/;
  if (phrase.test(row.body_text || '')) return true;
  try {
    const payload = JSON.parse(row.payload_json || 'null');
    return ['text', 'content', 'title', 'description', 'body'].some(key =>
      typeof payload?.[key] === 'string' && phrase.test(payload[key]));
  } catch { return false; }
}

export function archiveSource(db, source, installation, externalIds, selectDelta, onlyConversation) {
  const chats = db.prepare(`SELECT c.conversation_id id, c.display_name name, max(m.sent_at) lastAt
    FROM messages m JOIN conversations c ON c.conversation_id = m.conversation_id
    WHERE m.source_instance_id = ? AND c.conversation_type = 'direct'
      AND (m.message_type = 'system' OR m.message_type IN (${archiveMessageTypes}))
    GROUP BY c.conversation_id, c.display_name ORDER BY lastAt DESC`).all(source);
  const participants = db.prepare('SELECT participant_id, display_name, participant_kind, metadata_json FROM participants WHERE participant_id = ?');
  const senders = db.prepare(`SELECT DISTINCT sender_id id FROM messages WHERE source_instance_id = ?
    AND conversation_id = ? AND direction = 'incoming' AND sender_id IS NOT NULL AND message_type IN (${archiveMessageTypes})`);
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(row => row.name));
  const filter = `FROM messages WHERE source_instance_id = ? AND conversation_id = ?
    AND message_type IN (${archiveMessageTypes})`;
  const projection = `SELECT stable_message_id id, sent_at at, direction, body_text body, message_type type, ${archivePayloadColumns(columns)}`;
  const allMessages = !selectDelta && db.prepare(projection + ' ' + filter + ' ORDER BY sent_at, stable_message_id');
  let messageById;
  let versionRows;
  if (selectDelta) {
    messageById = db.prepare(projection + ' ' + filter + ' AND stable_message_id = ?');
    // Archives without a message update timestamp still expose backdated edits through their row fingerprints.
    db.function('dsh_message_version', { deterministic: true }, (at, direction, type, body, payload, raw) =>
      digest([at, direction, type, body, payload, raw]));
    versionRows = db.prepare(`SELECT id, at, direction, type, raw_type, dsh_message_version(at, direction, type, body, payload_json, raw_type) version
      FROM (${projection} ${filter}) ORDER BY at, id`);
  }
  const addition = db.prepare(`SELECT sent_at at, body_text, ${archivePayloadColumns(columns)} FROM messages
    WHERE source_instance_id = ? AND conversation_id = ? AND message_type = 'system' ORDER BY sent_at`);
  const identity = sourceIdentity(db, source);
  const peers = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversation_participants'").get()
    ? db.prepare('SELECT participant_id id FROM conversation_participants WHERE conversation_id = ? AND participant_id <> ? LIMIT 2')
    : null;
  const key = digest([installation, source]);
  const conversations = [];
  const serialize = row => {
    const body = row?.id && serializeArchiveMessage(row);
    return body ? { id: digest([source, row.id]), at: row.at, direction: row.direction, ...body } : null;
  };
  for (const chat of chats) {
    const keyForChat = digest([key, chat.id]);
    if (onlyConversation && keyForChat !== onlyConversation) continue;
    let contacts = senders.all(source, chat.id);
    if (contacts.length === 0 && identity.sender && peers) contacts = peers.all(chat.id, identity.sender);
    const peer = contacts.length === 1 && contacts[0].id !== identity.sender
      ? participants.get(contacts[0].id) ?? { participant_id: contacts[0].id } : null;
    const kind = classify(peer, externalIds);
    if (kind === 'exclude' || /^(文件传输助手|企业微信团队|系统通知)$/.test(peer?.display_name || chat.name || '')) continue;
    const selected = selectDelta ? selectDelta(keyForChat, versionRows.all(source, chat.id),
      id => serialize(messageById.get(source, chat.id, id)), id => digest([source, id]))
      : { messages: allMessages.all(source, chat.id).map(serialize).filter(Boolean) };
    const timeline = (selected.times || selected.messages).filter(row => Number.isFinite(Date.parse(row.at)));
    const firstAt = timeline.reduce((first, row) => !first || Date.parse(row.at) < Date.parse(first) ? row.at : first, '');
    const firstOutgoingAt = timeline.filter(row => row.direction === 'outgoing' &&
      !systemRawTypes.has(Number(row.raw_type)) &&
      (!(row.kind === 'placeholder' || row.type === 'unsupported') || (row.raw_type != null && /^-?\d+$/.test(row.raw_type)))).reduce(
      (first, row) => !first || Date.parse(row.at) < Date.parse(first) ? row.at : first, '');
    const { times, ...selection } = selected;
    const addedAt = addition.iterate(source, chat.id).find(row => Number.isFinite(Date.parse(row.at)) &&
      isContactAddition(row))?.at;
    if (!firstAt && !addedAt && !selection.repair?.length) continue;
    const info = metadata(peer);
    conversations.push({
      conversation: keyForChat, legacy: digest([source, chat.id]),
      name: (peer?.display_name || chat.name || '').slice(0, 140), lastAt: chat.lastAt, kind, ...selection,
      ...(chat.name && chat.name !== peer?.display_name ? { displayName: chat.name.slice(0, 140) } : {}),
      ...(peer ? { participantId: String(peer.participant_id),
        metadata: Object.fromEntries(['mobile', 'english_name', 'organization'].flatMap(field =>
          typeof info[field] === 'string' ? [[field, info[field].slice(0, 200)]] : [])) } : {}),
      firstAt, ...(firstOutgoingAt ? { firstOutgoingAt } : {}), ...(addedAt ? { addedAt } : {}),
      ...(externalIds.has(peer?.participant_id) ? { externalId: peer.participant_id } : {}),
    });
  }
  return {
    key, label: identity.label || '本机来源 ' + key.slice(0, 6), hasName: Boolean(identity.label),
    organization: identity.organization, userId: identity.userId, corpId: identity.corpId,
    fingerprint: identity.sender ? digest(['wecom-archive-account', identity.sender]) : '',
    lastAt: chats[0]?.lastAt || '', conversations,
  };
}
