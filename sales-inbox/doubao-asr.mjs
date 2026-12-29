// Standard file ASR 2.0. Only the provider sees the short-lived media URL.
// The request ID is also the query ID. Never send the ASR key to the media host.
const endpoint = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/';
const resource = 'volc.seedasr.auc';
export const asrSourcePath = '/sales/asr-source';
const failure = code => Object.assign(new Error(code), { code });

function transcript(result) {
  const rows = result?.utterances;
  if (!Array.isArray(rows) || !rows.length) {
    if (typeof result?.text !== 'string' || !result.text.trim()) throw failure('INVALID_TRANSCRIPT');
    return { text: result.text };
  }
  if (rows.length > 20000) throw failure('INVALID_TRANSCRIPT');
  const segments = rows.map(row => {
    if (!Number.isSafeInteger(row?.start_time) || !Number.isSafeInteger(row.end_time) ||
        row.start_time < 0 || row.end_time < row.start_time || typeof row.text !== 'string' || !row.text.trim()) {
      throw failure('INVALID_TRANSCRIPT');
    }
    // A cluster number is never a business role, even if it is "1".
    const id = row.additions?.speaker ?? row.additions?.speaker_id ?? row.speaker_id;
    const speakerId = /^(?:0|[1-9]\d{0,5})$/.test(String(id)) ? String(id) : undefined;
    return { startSec: row.start_time / 1000, endSec: row.end_time / 1000, text: row.text,
      speaker: '未知', ...(speakerId && { speakerId }) };
  });
  return { segments };
}

export function createDoubaoAsr({ apiKey, origin, fetchImpl = fetch }) {
  const key = apiKey?.trim();
  if (!key) return;
  const url = URL.parse(origin || '');
  if (!url || url.protocol !== 'https:' || url.origin !== origin || /[\r\n]/.test(key)) {
    throw new Error('豆包转写需要有效的 HTTPS 销售网关和语音密钥');
  }
  async function call(operation, requestId, body, signal) {
    let response;
    try {
      response = await fetchImpl(endpoint + operation, {
        method: 'POST', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': key, 'X-Api-Resource-Id': resource,
          'X-Api-Request-Id': requestId, ...(operation === 'submit' && { 'X-Api-Sequence': '-1' }) },
        body: JSON.stringify(body),
      });
    } catch { throw failure('ASR_UNREACHABLE'); }
    const code = response.headers.get('x-api-status-code');
    if (response.ok && code === '20000000' && operation === 'query') {
      let data;
      try { data = await response.json(); } catch { throw failure('ASR_UNREACHABLE'); }
      return transcript(data?.result);
    }
    await response.body?.cancel().catch(() => {});
    if (response.ok && (code === '20000000' || code === '20000001' || code === '20000002')) return null;
    if (response.status === 401 || response.status === 403) throw failure('ASR_ACCESS');
    if (response.status === 429 || response.status >= 500 || code?.startsWith('55')) throw failure('ASR_UNREACHABLE');
    if (code === '45000006') throw failure('MEDIA_UNAVAILABLE');
    if (code === '20000003') throw failure('ASR_SILENCE');
    throw failure('TRANSCRIPTION_FAILED');
  }
  return {
    origin,
    submit(requestId, token, format, signal, voiceUid) {
      const source = new URL(asrSourcePath, origin);
      source.searchParams.set('token', token);
      return call('submit', requestId, {
        ...(voiceUid && { user: { uid: voiceUid } }),
        audio: { url: source.href, format },
        request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true,
          ...(!voiceUid && { enable_ddc: false, show_utterances: true, enable_speaker_info: true, ssd_version: '200' }) },
      }, signal);
    },
    query(requestId, signal) { return call('query', requestId, {}, signal); },
  };
}
