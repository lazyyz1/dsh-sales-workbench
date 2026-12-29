import { salesVoicePath, VOICE_INPUT_MAX_BYTES, isWavContentType } from '../voice-input/contract.mjs';

export const salesCoachScreenshotPath = '/sales/m-api/coach/screenshot-ocr';
export const COACH_SCREENSHOT_MAX_BYTES = 6 * 1024 * 1024;

export function screenshotMime(type) {
  const mime = type?.split(';', 1)[0].trim().toLowerCase();
  if (mime === 'image/jpg') return 'image/jpeg';
  return ['image/png', 'image/jpeg', 'image/webp'].includes(mime) ? mime : null;
}

// Both public gateways must apply the same limits before forwarding raw bytes.
const voice = {
  limit:VOICE_INPUT_MAX_BYTES, mime:type => isWavContentType(type) ? 'audio/wav' : null,
  unsupported:'请提交 WAV 语音', tooLarge:'VOICE_TOO_LARGE', sizeMessage:'语音文件过大',
};
const screenshot = {
  limit:COACH_SCREENSHOT_MAX_BYTES, mime:screenshotMime, timeout:65_000,
  unsupported:'请提交 PNG、JPEG 或 WebP 截图', tooLarge:'COACH_SCREENSHOT_TOO_LARGE', sizeMessage:'截图不能超过 6 MiB',
};

export function coachUpload(path) {
  if (path === salesVoicePath) return voice;
  if (path === salesCoachScreenshotPath) return screenshot;
}
