export const salesVoicePath = '/sales/m-api/coach/voice-transcribe';
export const VOICE_INPUT_MAX_BYTES = 2 * 1024 * 1024 + 4096;
export const VOICE_INPUT_CONTENT_TYPES = new Set(['audio/wav', 'audio/wave', 'audio/x-wav']);
export const isWavContentType = type => typeof type === 'string' &&
  VOICE_INPUT_CONTENT_TYPES.has(type.split(';', 1)[0].trim().toLowerCase());
