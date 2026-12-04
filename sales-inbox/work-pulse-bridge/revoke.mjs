export function createWorkPulseRevoker(env = process.env, fetchImpl = fetch) {
  if (!env.WORK_PULSE_CORE_URL) return undefined;
  return async ({ tenantId, personId, employmentEpoch, detectedAt }) => {
    const url = URL.parse(env.WORK_PULSE_CORE_URL);
    const token = env.WORK_PULSE_SALES_BRIDGE_TOKEN || env.DSH_SALES_WORK_PULSE_BRIDGE_TOKEN;
    if (!url || url.href !== url.origin + '/' || url.username || url.password ||
        !(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) ||
        !/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) throw new Error('请核对工作脉搏核心地址和现有销售服务凭据');
    const response = await fetchImpl(new URL('/internal/work-pulse/v1/offboard', url), {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, personId, employmentEpoch, detectedAt }), redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('工作脉搏撤权暂未完成（HTTP ' + response.status + '）');
    const { disabled, sessions, devices, pairings } = await response.json();
    if (typeof disabled !== 'boolean' || ![sessions, devices, pairings].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('工作脉搏撤权回执无效');
    }
    return { disabled, sessions, devices, pairings };
  };
}
