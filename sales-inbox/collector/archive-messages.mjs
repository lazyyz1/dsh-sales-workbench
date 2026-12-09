export const archiveMessageTypes = "'text', 'link', 'unsupported'";
export const nonTextPlaceholder = '[非文本消息]';
export const systemArchiveTypes = Object.freeze([38, 40, 501, 503, 671, 10000, 1001, 1002, 1004,
  1006, 1017, 1018, 1022, 1051, 1052, 1055, 1073, 2063]);
export const maxMessageCharacters = 7500;
export const maxMessageBytes = 16000;
const truncation = '…[已截断]';
const humanKinds = new Set(['text', 'link', 'image', 'voice', 'video', 'file', 'sticker']);

export function outgoingMessageKind(message) {
  if (message.direction !== 'outgoing' && message.from !== '我') return 'other';
  if (message.system || message.autoWelcome || message.automated ||
      systemArchiveTypes.includes(Number(message.raw_type))) return 'system';
  const kind = message.kind || message.type || 'text';
  return humanKinds.has(kind) ? 'human' : ['placeholder', 'unsupported'].includes(kind) ? 'unknown' : 'other';
}

export function limitArchiveText(text) {
  if (text.length <= maxMessageCharacters && Buffer.byteLength(text) <= maxMessageBytes) return text;
  let chars = 0;
  let bytes = 0;
  for (const value of text) {
    bytes += Buffer.byteLength(value);
    if (chars + value.length + truncation.length > maxMessageCharacters ||
        bytes + Buffer.byteLength(truncation) > maxMessageBytes) break;
    chars += value.length;
  }
  return text.slice(0, chars) + truncation;
}

export function archivePayloadColumns(columns, prefix = '') {
  return ['payload_json', 'raw_type'].map(key => (columns.has(key) ? prefix + key : 'NULL') + ' AS ' + key).join(', ');
}

function linkFields(payload) {
  let root;
  try { root = JSON.parse(payload); }
  catch { return {}; }
  const queue = [root];
  let title = '';
  let description = '';
  let url = '';
  for (let index = 0; index < queue.length && index < 32; index++) {
    const item = queue[index];
    if (!item || typeof item !== 'object') continue;
    for (const [key, value] of Object.entries(item).slice(0, 32)) {
      if (value && typeof value === 'object' && queue.length < 32) queue.push(value);
      if (typeof value !== 'string') continue;
      const clean = value.trim();
      if (/^(?:title|link_title)$/i.test(key)) title ||= clean;
      if (/^(?:description|desc)$/i.test(key)) description ||= clean;
      if (/^(?:url|link|href|link_url)$/i.test(key) && /^https?:\/\/[^\s]+$/i.test(clean) && URL.canParse(clean)) url ||= clean;
    }
  }
  return { title: title || description, url };
}

export function serializeArchiveMessage(row) {
  if (!['incoming', 'outgoing'].includes(row.direction) || !Number.isFinite(Date.parse(row.at))) return null;
  const raw = typeof row.raw_type === 'string' && /^-?\d+$/.test(row.raw_type) ? Number(row.raw_type) : row.raw_type;
  const sourceType = Number.isSafeInteger(raw) ? { raw_type: raw } : {};
  if (row.type === 'unsupported' || systemArchiveTypes.includes(raw)) {
    return { text: nonTextPlaceholder, kind: 'placeholder', ...sourceType };
  }
  if (row.type === 'text') return typeof row.body === 'string' && row.body.trim() ? { text: limitArchiveText(row.body) } : null;
  if (row.type !== 'link') return null;
  const { title, url } = linkFields(row.payload_json);
  const details = [title, url].filter(Boolean).join(' ') || (typeof row.body === 'string' ? row.body.trim() : '');
  const text = details ? (/^\[链接\](?:\s|$)/.test(details) ? details : '[链接] ' + details) : '[链接]';
  return { text: limitArchiveText(text), kind: 'link' };
}

export function humanOutgoing(message) {
  return outgoingMessageKind(message) === 'human';
}
