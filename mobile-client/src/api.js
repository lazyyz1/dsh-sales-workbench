import { errorMessages, invalidatesSession } from './errors.js';

export class MobileRequestError extends Error {
  constructor(message, code, status = 0, details = null) {
    super(message);
    Object.assign(this, { code, status, details });
  }
}

export function createApi({ session, onInvalidSession, fetchImpl = fetch, timeoutMs = 20000 }) {
  return async function request(path, { method = 'GET', json, authenticated = true, signal, timeoutMs: deadline = timeoutMs } = {}) {
    const token = authenticated && session.read()?.token;
    const headers = new Headers({ accept: 'application/json' });
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (json !== undefined) headers.set('content-type', 'application/json');
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), deadline);
    try {
      const response = await fetchImpl('/sales/m-api' + path, {
        method, headers, body: JSON.stringify(json), signal: controller.signal, redirect: 'error',
      });
      if (response.status === 204) return null;
      const raw = await response.text();
      let data;
      try { data = JSON.parse(raw); } catch {
        if (response.ok) throw new MobileRequestError('服务返回的内容无法读取。', 'INVALID_RESPONSE', response.status);
      }
      if (response.ok) return data;
      const code = data?.code;
      const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '请求失败，请稍后重试。';
      const error = new MobileRequestError(message, code, response.status, data);
      // 旧请求的迟到响应不能注销另一页刚换到的新会话。
      if (authenticated && !controller.signal.aborted && invalidatesSession(response.status, code, path) && session.read()?.token === token) {
        session.clear();
        onInvalidSession(error);
      }
      throw error;
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已离开页面。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('请求超时，请稍后重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接失败，请检查网络后重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  };
}
