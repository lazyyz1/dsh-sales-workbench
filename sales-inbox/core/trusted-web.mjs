const wecomFrames = 'https://open.work.weixin.qq.com https://login.work.weixin.qq.com';
const requestPeers = new WeakMap();

export function publicHttpsOrigin(value) {
  const url = URL.parse(value || '');
  return url?.protocol === 'https:' && url.origin === value ? url.origin : null;
}

export function workbenchCsp(callbackOrigin, ancestors = "'none'") {
  const callback = publicHttpsOrigin(callbackOrigin);
  return "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; " +
    "frame-src 'self' " + wecomFrames + (callback ? ' ' + callback : '') +
    "; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors " + ancestors + "; object-src 'none'";
}

export function wecomReturnCsp(callbackOrigin, workbenchOrigin) {
  const parent = publicHttpsOrigin(workbenchOrigin);
  const ancestors = !parent || callbackOrigin === parent ? "'self'" : parent;
  return "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " + ancestors;
}

export function sanitizedHeaders(input) {
  const headers = new Headers(input);
  for (const name of headers.keys().toArray()) {
    if (name.startsWith('x-forwarded-') || name.startsWith('cf-') ||
        ['forwarded', 'x-real-ip', 'true-client-ip'].includes(name)) headers.delete(name);
  }
  return headers;
}

export function withRequestPeer(request, peer) {
  if (peer) requestPeers.set(request, peer);
  return request;
}

export const requestPeer = request => requestPeers.get(request);

export function rateLimit(now, { limit, capacity, duration }) {
  const entries = new Map();
  return key => {
    const time = now();
    const existing = entries.get(key);
    if (existing?.until > time && existing.count >= limit) return false;
    if (!existing && entries.size >= capacity) {
      for (const [ip, entry] of entries) if (entry.until <= time) entries.delete(ip);
      if (entries.size >= capacity) entries.delete(entries.keys().next().value);
    }
    const window = existing?.until > time ? existing : { count: 0, until: time + duration };
    entries.delete(key);
    entries.set(key, { ...window, count: window.count + 1 });
    return true;
  };
}
