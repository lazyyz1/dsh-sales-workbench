import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const toolName = 'audio_transcribe';
const localFields = ['input', 'audio_path', 'audioPath', 'file_path', 'filePath', 'path', 'file', 'audio_file'];
const mediaTypes = new Map([
  ['audio/mpeg', 'mp3'], ['audio/wav', 'wav'], ['audio/mp4', 'm4a'],
  ['audio/ogg', 'ogg'], ['audio/aac', 'aac'], ['audio/amr', 'amr'],
]);
const failure = code => Object.assign(new Error(code), { code });

export function createHarnessTranscription(getTools, { pathField } = {}) {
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
    try {
      await pipeline(response.body, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
      const result = await tools.execute({ callId: randomUUID(), name: toolName, arguments: { [field]: file }, signal });
      if (result?.isError) throw failure('TRANSCRIPTION_FAILED');
      return result?.value;
    } finally {
      try { await unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await rmdir(directory);
    }
  }
  return transcribe;
}
