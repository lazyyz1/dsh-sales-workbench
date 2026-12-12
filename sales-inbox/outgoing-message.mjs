export const systemArchiveTypes = Object.freeze([38, 40, 501, 503, 671, 10000, 1001, 1002, 1004,
  1006, 1017, 1018, 1022, 1051, 1052, 1055, 1073, 2063]);
const humanKinds = new Set(['text', 'link', 'image', 'voice', 'video', 'file', 'sticker']);

export function outgoingMessageKind(message) {
  if (message.direction !== 'outgoing' && message.from !== '我') return 'other';
  if (message.system || message.autoWelcome || message.automated ||
      systemArchiveTypes.includes(Number(message.raw_type))) return 'system';
  if (['截图', 'screenshot_vlm', 'employee-local'].includes(message.source)) return 'human';
  const kind = message.kind || message.type || 'text';
  return humanKinds.has(kind) ? 'human' : ['placeholder', 'unsupported'].includes(kind) ? 'unknown' : 'other';
}
