import { errorMessages, invalidatesSession } from './errors.js';
import { coachScreenshotOcrPath } from './coach-screenshot-ocr.js';
import { readSessionMedia } from '../../sales-inbox/customer-media.mjs';

export class MobileRequestError extends Error {
  constructor(message, code, status = 0, details = null) {
    super(message);
    Object.assign(this, { code, status, details });
  }
}

// base 默认是手机端接口；老板汇总走老板看板接口（同一个手机 Bearer），那边 401 一律视为登录失效。
export function createApi({ session, onInvalidSession, fetchImpl = fetch, timeoutMs = 20000, base = '/sales/m-api', revokeOn401 = false }) {
  // 只给二进制 Blob 透传类型，FormData 的 multipart 边界由浏览器设置。
  // token 可显式指定：登出等动作要绑定到发起时页面所属的会话，不能临时读到另一页刚换的令牌。
  async function request(path, { method = 'GET', json, body, contentType, authenticated = true, token: bound, signal, timeoutMs: deadline = timeoutMs } = {}) {
    const token = authenticated ? (bound || session.read()?.token || null) : null;
    if (authenticated && !token) {
      const error = new MobileRequestError(errorMessages.MOBILE_SESSION_INVALID, 'MOBILE_SESSION_INVALID', 401);
      if (!signal?.aborted) onInvalidSession?.(error);
      throw error;
    }
    if (path === coachScreenshotOcrPath && (signal?.aborted || token !== session.read()?.token)) {
      throw new MobileRequestError('会话已变更，已取消截图识别。', 'PAGE_LEFT');
    }
    const headers = new Headers({ accept: 'application/json' });
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (json !== undefined) headers.set('content-type', 'application/json');
    else if (contentType && body instanceof Blob) headers.set('content-type', contentType);
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), deadline);
    try {
      const response = await fetchImpl(base + path, {
        method, headers, body: json !== undefined ? JSON.stringify(json) : body, signal: controller.signal, redirect: 'error',
        // Only this browser-bound start needs to accept its WeCom OAuth flow cookie.
        credentials: method === 'POST' && path.split('?')[0] === '/auth/wecom/start' ? 'same-origin' : 'omit',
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
      if (authenticated && !controller.signal.aborted && (invalidatesSession(response.status, code, path) || (revokeOn401 && response.status === 401)) && session.read()?.token === token) {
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
  }
  request.fetchBlob = async function fetchBlob(url, { signal, timeoutMs: deadline = 30000, customerId } = {}) {
    return readSessionMedia(url, { customerId, request, signal, load: target => fetchMedia(target,signal,deadline) });
  };
  async function fetchMedia(target,signal,deadline) {
    const token = session.read()?.token || null;
    if (!token) {
      const error = new MobileRequestError(errorMessages.MOBILE_SESSION_INVALID, 'MOBILE_SESSION_INVALID', 401);
      if (!signal?.aborted) onInvalidSession?.(error);
      throw error;
    }
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), deadline);
    try {
      const response = await fetchImpl(target, {
        method: 'GET',
        headers: new Headers({ authorization: 'Bearer ' + token }),
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
      });
      if (response.ok) return await response.blob();
      let data = null;
      try { data = JSON.parse(await response.text()); } catch {}
      const code = data?.code || (response.status === 410 ? 'MEDIA_EXPIRED' : response.status === 403 ? 'MEDIA_LINK_INVALID' : null);
      const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '媒体加载失败，请刷新重试。';
      throw new MobileRequestError(message, code, response.status, data);
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已离开页面。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('媒体加载超时，请重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接失败，请稍后重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  }
  return request;
}

// 读取失败响应的 JSON 错误体，转成与 request 相同的错误对象。
async function streamFailure(response) {
  let data = null;
  try { data = JSON.parse(await response.text()); } catch { /* 非 JSON 错误体按通用提示处理。 */ }
  const code = data?.code;
  const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '请求失败，请稍后重试。';
  return new MobileRequestError(message, code, response.status, data);
}

/**
 * 以 POST + Bearer 打开 SSE 流，逐块把文本交给 onChunk。
 * 首个字节前的拒绝按 JSON 错误处理；之后的结果由调用方按事件判定。
 * 首个字节之前按 firstByteMs 等待（服务端要先读客户、检索知识库，比心跳间隔长）；
 * 之后 idleMs 内没有任何数据（含心跳）视为断流；signal 中止时同时取消上游。
 */
export function createEventStream({ session, onInvalidSession, fetchImpl = fetch, idleMs = 40000, firstByteMs = 75000 }) {
  return async function openStream(path, { json, signal, onChunk, token: bound }) {
    const token = bound || session.read()?.token;
    if (!token) {
      const error = new MobileRequestError(errorMessages.MOBILE_SESSION_INVALID, 'MOBILE_SESSION_INVALID', 401);
      if (!signal?.aborted) onInvalidSession?.(error);
      throw error;
    }
    const headers = new Headers({ accept: 'text/event-stream', 'content-type': 'application/json' });
    headers.set('authorization', 'Bearer ' + token);
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    let timer;
    const arm = (ms = idleMs) => { clearTimeout(timer); timer = setTimeout(() => controller.abort('timeout'), ms); };
    arm(firstByteMs);
    try {
      const response = await fetchImpl('/sales/m-api' + path, {
        method: 'POST', headers, body: JSON.stringify(json), signal: controller.signal, redirect: 'error', credentials: 'omit',
      });
      if (!response.ok) {
        const error = await streamFailure(response);
        if (!controller.signal.aborted && invalidatesSession(response.status, error.code, path) && session.read()?.token === token) {
          session.clear();
          onInvalidSession(error);
        }
        throw error;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          onChunk(decoder.decode(value, { stream: true }));
        }
        const rest = decoder.decode();
        if (rest) onChunk(rest);
      } catch (streamError) {
        await reader.cancel().catch(() => {});
        throw streamError;
      } finally {
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已停止。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('长时间没有收到回答，请重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接中断，请重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  };
}
