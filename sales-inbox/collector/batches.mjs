import { existsSync, readFileSync } from 'node:fs';
import { limitArchiveText } from './archive-messages.mjs';
import { collectorProtocolVersion, maxBatchBytes, maxBatchRows } from './protocol.mjs';

export function conversationFields(source, chat) {
  return { collectorProtocolVersion, source: source.key, conversation: chat.conversation, legacy: chat.legacy, name: chat.name,
    ...(chat.externalId ? { externalId: chat.externalId } : {}),
    ...(chat.displayName ? { displayName: chat.displayName } : {}),
    ...(chat.participantId ? { participantId: chat.participantId, metadata: chat.metadata } : {}),
    ...(chat.firstAt ? { firstAt: chat.firstAt } : {}),
    ...(chat.firstOutgoingAt ? { firstOutgoingAt: chat.firstOutgoingAt } : {}),
    ...(chat.addedAt ? { addedAt: chat.addedAt } : {}) };
}

export function messageBatches(prefix, messages, batchKey) {
  const envelopeBytes = Buffer.byteLength(JSON.stringify({ ...prefix, batch: '0'.repeat(64), messages: [] }));
  const batches = [];
  let rows = [];
  let bytes = envelopeBytes;
  const push = () => {
    if (!rows.length) return;
    batches.push({ ...prefix, batch: batchKey(batches.length, rows), messages: rows });
    rows = [];
    bytes = envelopeBytes;
  };
  for (const message of messages) {
    const row = typeof message?.text === 'string' ? { ...message, text: limitArchiveText(message.text) } : message;
    const rowBytes = Buffer.byteLength(JSON.stringify(row) ?? 'null');
    if (rows.length >= maxBatchRows || bytes + rowBytes + Number(Boolean(rows.length)) > maxBatchBytes) push();
    bytes += rowBytes + Number(Boolean(rows.length));
    rows.push(row);
  }
  push();
  return batches;
}

export function readOnboardingState(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}
