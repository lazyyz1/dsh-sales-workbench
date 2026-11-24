import { randomUUID } from 'node:crypto';
import { readBody, reply } from './core/http.mjs';

export function createHarnessTranscription(getTools) {
  const name = 'audio_transcribe';
  return async request => {
    const tools = getTools();
    if (!tools?.get(name)) return reply(503, { error: '当前运行方式不支持录音转写' });
    const body = await readBody(request, 64000);
    if (!body?.arguments || typeof body.arguments !== 'object' || Array.isArray(body.arguments)) {
      return reply(400, { error: '请提供录音转写工具需要的参数' });
    }
    const result = await tools.execute({
      callId: randomUUID(), name, arguments: body.arguments,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(90000)]),
    });
    return result.isError
      ? reply(422, { error: result.error.message || '录音转写未完成' })
      : reply(200, { result: result.value });
  };
}
