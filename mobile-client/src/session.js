export const sessionKey = 'dsh-sales-m:session';

export function createSession(storage, now = Date.now) {
  const clear = () => storage.removeItem(sessionKey);
  function valid(data) {
    return typeof data?.token === 'string' && data.token && Number.isFinite(data.expiresAt) && data.expiresAt > now()
      && ['sales_wecom', 'boss_feishu'].includes(data.sessionKind) && data.person?.id && typeof data.person.name === 'string';
  }
  return {
    clear,
    read() {
      const raw = storage.getItem(sessionKey);
      if (!raw) return null;
      try {
        const data = JSON.parse(raw);
        if (valid(data)) return data;
      } catch { /* 损坏的旧记录也需要重新登录。 */ }
      clear();
      return null;
    },
    save(data) {
      if (!valid(data)) throw new Error('登录结果无效或已到期，请重新登录。');
      const { token, expiresAt, sessionKind, person } = data;
      storage.setItem(sessionKey, JSON.stringify({ token, expiresAt, sessionKind, person: { id: person.id, name: person.name } }));
    },
  };
}

export async function exchangeCode({ url, request, session, history, signal }) {
  if (!url.searchParams.has('code')) return false;
  const code = url.searchParams.get('code');
  url.searchParams.delete('code');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  const data = await request('/auth/exchange', {
    method: 'POST', json: { code }, authenticated: false, signal,
  });
  if (signal?.aborted) return false;
  session.save(data);
  return true;
}
