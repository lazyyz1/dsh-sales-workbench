import { existsSync, readFileSync } from 'node:fs';

export function conversationFields(source, chat) {
  return { source: source.key, conversation: chat.conversation, legacy: chat.legacy, name: chat.name,
    ...(chat.externalId ? { externalId: chat.externalId } : {}),
    ...(chat.displayName ? { displayName: chat.displayName } : {}),
    ...(chat.participantId ? { participantId: chat.participantId, metadata: chat.metadata } : {}),
    ...(chat.firstAt ? { firstAt: chat.firstAt } : {}),
    ...(chat.firstOutgoingAt ? { firstOutgoingAt: chat.firstOutgoingAt } : {}),
    ...(chat.addedAt ? { addedAt: chat.addedAt } : {}) };
}

export function messageBatches(prefix, messages, batchKey) {
  const batches = [];
  let rows = [];
  const push = () => {
    if (!rows.length) return;
    batches.push({ ...prefix, batch: batchKey(batches.length, rows), messages: rows });
    rows = [];
  };
  for (const row of messages) {
    if (rows.length >= 100 || Buffer.byteLength(JSON.stringify([...rows, row])) > 57000) push();
    rows.push(row);
  }
  push();
  return batches;
}

export function readOnboardingState(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

