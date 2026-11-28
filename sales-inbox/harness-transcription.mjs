import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { transcodeForAsr } from './recording-media.mjs';

const toolName = 'audio_transcribe';
const localFields = ['input', 'audio_path', 'audioPath', 'file_path', 'filePath', 'path', 'file', 'audio_file'];
const mediaTypes = new Map([
  ['audio/mpeg', 'mp3'], ['audio/wav', 'wav'], ['audio/mp4', 'm4a'],
  ['audio/ogg', 'ogg'], ['audio/aac', 'aac'], ['audio/amr', 'amr'],
]);
const failure = code => Object.assign(new Error(code), { code });
const compressionThreshold = 8 * 1024 * 1024;

export function createHarnessTranscription(getTools, { pathField, compress = true, transcode = transcodeForAsr } = {}) {
  if (pathField && !localFields.includes(pathField)) throw new Error('不支持的 Harness 录音路径参数');
  async function transcribe(readMedia, signal) {
    const tools = getTools();
    const tool = tools?.get(toolName);
    if (!tool) throw failure('TOOL_UNAVAILABLE');
    const schema = tool.inputSchema ?? tool.parameters ?? tool.definition?.inputSchema ?? tool.definition?.parameters;
    const field = pathField || (schema?.properties && localFields.find(key => Object.hasOwn(schema.properties, key))) ||
      (!schema?.properties && 'file_path');
    if (!field || schema?.required?.some(key => key !== field)) throw failure('TOOL_UNAVAILABLE');
    let response;
    try { response = await readMedia(); } catch { throw failure('MEDIA_UNAVAILABLE'); }
    const extension = mediaTypes.get(response.headers.get('content-type'));
    if (!response.ok || !response.body || !extension) {
      await response.body?.cancel();
      throw failure('MEDIA_UNAVAILABLE');
    }
    const directory = await mkdtemp(join(tmpdir(), 'sales-asr-'));
    const file = join(directory, 'audio.' + extension);
    const compressed = join(directory, 'audio-asr.mp3');
    try {
      await pipeline(response.body, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
      let input = file;
      if (compress !== false && (extension !== 'mp3' || (await stat(file)).size > compressionThreshold)) {
        try {
          await transcode(file, compressed, { signal });
          if ((await stat(compressed)).size > 0) input = compressed;
        } catch (error) {
          signal?.throwIfAborted();
          if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error;
        }
      }
      signal?.throwIfAborted();
      const result = await tools.execute({ callId: randomUUID(), name: toolName, arguments: { [field]: input }, signal });
      if (result?.isError) throw failure('TRANSCRIPTION_FAILED');
      return result?.value;
    } finally {
      await Promise.all([file, compressed].map(path => rm(path, { force: true })));
      await rmdir(directory);
    }
  }
  return transcribe;
}
