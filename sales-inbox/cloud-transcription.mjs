import { readBody } from './core/http.mjs';

// The approved provider accepts raw audio and returns the transcript contract.
export function createCloudTranscription(config, fetchImpl = fetch) {
  if (config?.enabled !== true) return;
  const url = URL.parse(config.endpoint || '');
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !Array.isArray(config.approvedCustomers) || !config.approvedCustomers.length ||
      config.approvedCustomers.some(row => typeof row?.tenant !== 'string' || !row.tenant ||
        typeof row?.customerId !== 'string' || !row.customerId) || typeof config.approvalId !== 'string' || !config.approvalId.trim()) {
    throw new Error('云端 ASR 需要 HTTPS 地址、审批编号和明确的租户客户范围');
  }
  const approved = new Set(config.approvedCustomers.map(row => JSON.stringify([row.tenant, row.customerId])));
  return async ({ tenant, customerId }, readMedia, signal) => {
    if (!approved.has(JSON.stringify([tenant, customerId]))) return;
    signal = AbortSignal.any([signal, AbortSignal.timeout(70000)]);
    const media = await readMedia();
    const response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal, duplex: 'half', body: media.body,
      headers: { 'content-type': media.headers.get('content-type'), 'content-length': media.headers.get('content-length'),
        ...(config.token && { authorization: 'Bearer ' + config.token }) } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('ASR provider failed');
    }
    return readBody(response, 1024 * 1024);
  };
}
