import { RequestError } from '../../core/request-error.mjs';
import { COACH_SCREENSHOT_MAX_BYTES, screenshotMime } from './coach-upload.mjs';

const invalid = () => new RequestError(400, '截图格式有误，请重新选择图片', { code:'COACH_SCREENSHOT_INVALID_IMAGE' });
const tooLarge = () => new RequestError(413, '截图不能超过 6 MiB', { code:'COACH_SCREENSHOT_TOO_LARGE' });
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');

function matchesImage(buffer, mimeType) {
  if (buffer.length < 16) return false;
  if (mimeType === 'image/png') return buffer.subarray(0, 8).equals(png);
  if (mimeType === 'image/jpeg') return buffer.subarray(0, 3).equals(jpeg);
  return mimeType === 'image/webp' && buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP';
}

export async function withScreenshotBody(request, handle) {
  const mimeType = screenshotMime(request.headers.get('content-type'));
  if (!mimeType) throw new RequestError(415, '请提交 PNG、JPEG 或 WebP 截图', { code:'UNSUPPORTED_MEDIA_TYPE' });
  if (Number(request.headers.get('content-length')) > COACH_SCREENSHOT_MAX_BYTES) throw tooLarge();
  const chunks = [];
  let size = 0;
  let buffer;
  try {
    for await (const chunk of request.body ?? []) {
      chunks.push(chunk);
      size += chunk.byteLength;
      if (size > COACH_SCREENSHOT_MAX_BYTES) throw tooLarge();
    }
    buffer = Buffer.concat(chunks, size);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw invalid();
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
  try {
    if (!matchesImage(buffer, mimeType)) throw invalid();
    return await handle({ mimeType, buffer });
  } finally {
    buffer.fill(0);
  }
}

export function screenshotTranscript(parsed) {
  if (!parsed?.messages?.length) throw new RequestError(422, '未在截图中识别到聊天文字，请换一张清晰的对话截图',
    { code:'COACH_SCREENSHOT_EMPTY' });
  const title = parsed.title?.trim() || '';
  const lines = title ? ['[聊天对象：' + title + ']'] : [];
  // The shared VLM parser uses content/timeText. Never expose its evidence metadata.
  const messages = parsed.messages.map(({ direction, content, timeText, text = content, time = timeText }) => {
    const role = direction === 'incoming' ? '客户' : direction === 'outgoing' ? '我方' : '方向不明';
    lines.push((time ? '[' + time + '] ' : '') + role + '：' + text);
    return { direction, text, ...(time && { time }) };
  });
  const text = [...lines.join('\n')].slice(0, 6000).join('');
  return { schemaVersion:1, title, messageCount:messages.length, text, messages };
}
