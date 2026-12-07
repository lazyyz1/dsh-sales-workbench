// 同一进程可能打开多个工作台，撤权只作用于同一数据库的流。
const streams = new Set();
const fields = ['personId', 'tokenHash', 'bindingId', 'customerId'];

export function activeStreamsFor(storage, now = Date.now) {
  const database = storage.filename;
  function register({ personId, tokenHash, bindingId = null, customerId = null, expiresAt }) {
    if (!personId || !tokenHash) throw new TypeError('流需要员工 ID 和会话哈希');
    expiresAt ??= storage.doc('sales-accounts').get(personId)?.mobileSessions?.find(s => s.tokenHash === tokenHash)?.expiresAt;
    if (expiresAt !== undefined && !Number.isSafeInteger(expiresAt)) throw new TypeError('无效的会话到期时间');
    const controller = new AbortController();
    let timer;
    const entry = { database, personId, tokenHash, bindingId, customerId, stop };
    function release() {
      clearTimeout(timer);
      streams.delete(entry);
    }
    function stop(reason) {
      release();
      controller.abort(reason);
    }
    function expire() {
      const remaining = expiresAt - now();
      if (remaining <= 0) stop('MOBILE_SESSION_EXPIRED');
      else timer = setTimeout(expire, Math.min(remaining, 2 ** 31 - 1)).unref();
    }
    streams.add(entry);
    if (expiresAt !== undefined) expire();
    return { signal: controller.signal, release };
  }

  function abort(filter, reason) {
    const keys = Object.keys(filter);
    if (!keys.length || keys.some(key => !fields.includes(key) || filter[key] == null)) {
      throw new TypeError('断流需要有效的筛选条件');
    }
    for (const entry of [...streams]) {
      if (entry.database !== database || !keys.every(key => entry[key] === filter[key])) continue;
      try { entry.stop(reason); } catch { /* 单个流退出失败时仍需中断其余流。 */ }
    }
  }
  return { register, abort };
}
