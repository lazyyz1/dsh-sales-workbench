import { reply } from './core/http.mjs';

export function createWorkbenchProxy(address, token, fetchImpl = fetch) {
  const base = new URL(address);
  const port = Number(base.port);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(base.hostname) ||
      port < 1024 || port === 3083 || base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
    throw new Error('DSH_SALES_CORE_URL 必须指向独立服务的本机 HTTP 端口');
  }
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) throw new Error('请配置与独立服务一致的 DSH_SALES_CORE_PROXY_TOKEN');
  base.hostname = '127.0.0.1';

  return async (spec, request, manager = false) => {
    const incoming = new URL(request?.url || spec.path, base);
    const target = new URL(base);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const headers = new Headers();
    for (const name of ['cookie', 'content-type', 'sec-fetch-site', 'sec-fetch-dest', 'accept']) {
      const value = request?.headers.get(name);
      if (value) headers.set(name, value);
    }
    const origin = request?.headers.get('origin');
    if (origin) {
      if (origin !== incoming.origin) return reply(403, { error: '请在当前工作台内操作' });
      headers.set('origin', base.origin);
    }
    if (manager) headers.set('authorization', 'Bearer ' + token);
    if (spec.access === 'worker' && request.headers.has('x-sales-pilot')) {
      headers.set('x-sales-pilot', request.headers.get('x-sales-pilot'));
    }
    try {
      const method = request?.method || spec.methods[0];
      return await fetchImpl(target, {
        method, headers, redirect: 'manual',
        ...(request?.body ? { body: request.body, duplex: 'half' } : {}),
        signal: AbortSignal.timeout(95000),
      });
    } catch {
      return reply(503, { error: '无法连接独立销售工作台服务，请检查服务是否正在运行' });
    }
  };
}
