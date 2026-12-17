import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { transcodeForAsr } from './recording-media.mjs';

const defaultBaseUrl = 'https://api.siliconflow.cn/v1';
const defaultModel = 'FunAudioLLM/SenseVoiceSmall';

function normalizeEndpoint(raw) {
  const url = URL.parse(String(raw || defaultBaseUrl).trim().replace(/\/+$/, '') + '/audio/transcriptions');
  const loopback = url && url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!url || (!loopback && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('语音转写接口地址必须为有效的 HTTPS 地址');
  }
  return url.href;
}

export function createSiliconFlowTranscription({ apiKey, baseUrl = defaultBaseUrl, model = defaultModel,
  fetchImpl = fetch, compress = true, transcode = transcodeForAsr, timeoutMs = 180000 } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) return undefined;
  const endpoint = normalizeEndpoint(baseUrl);
  const targetModel = String(model || defaultModel).trim() || defaultModel;

  return async function transcribe(readMedia, signal) {
    const folder = await mkdtemp(join(tmpdir(), 'sales-sf-asr-'));
    const deadline = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const media = await readMedia();
      if (!media?.ok || !media.body) throw Object.assign(new Error('media unavailable'), { code: 'MEDIA_UNAVAILABLE' });
      const disposition = media.headers?.get?.('content-disposition') || '';
      const extMatch = /filename="[^"]*\.([a-z0-9]{2,5})"/i.exec(disposition);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'audio';
      const sourcePath = join(folder, 'input.' + ext);
      await pipeline(Readable.fromWeb(media.body), createWriteStream(sourcePath, { flags: 'wx', mode: 0o600 }),
        { signal: requestSignal });
      let uploadPath = sourcePath;
      let uploadType = media.headers?.get?.('content-type') || 'application/octet-stream';
      let uploadName = 'recording.' + ext;
      if (compress) {
        uploadPath = join(folder, 'output.mp3');
        await transcode(sourcePath, uploadPath, { signal: requestSignal });
        uploadType = 'audio/mpeg';
        uploadName = 'recording.mp3';
      }
      const bytes = await readFile(uploadPath);
      const form = new FormData();
      form.append('model', targetModel);
      form.append('file', new Blob([bytes], { type: uploadType }), uploadName);
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: requestSignal,
        headers: { authorization: 'Bearer ' + key },
        body: form,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw Object.assign(new Error('ASR HTTP ' + response.status), { code: 'TRANSCRIPTION_FAILED' });
      }
      const payload = await response.json();
      const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
      const segments = Array.isArray(payload?.segments) && payload.segments.length ? payload.segments : undefined;
      if (!text && !segments) throw Object.assign(new Error('empty ASR result'), { code: 'INVALID_TRANSCRIPT' });
      return segments ? { text, segments } : { text };
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
