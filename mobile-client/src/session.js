export const sessionKey = 'dsh-sales-m:session';

export const storageUnavailable = (cause) => {
  // 写满（QuotaExceededError）和被禁用是两种处理办法，提示分开。
  const full = cause?.name === 'QuotaExceededError' || cause?.code === 22;
  return Object.assign(new Error(full ? '浏览器存储空间已满，请清理此站点或浏览器缓存后刷新。' : '请允许此站点使用浏览器本地存储后刷新。'),
    { code: 'STORAGE_UNAVAILABLE', full });
};

export function createSession(storage, now = Date.now) {
  // 浏览器可能在运行中收回站点存储：读写失败统一成 STORAGE_UNAVAILABLE，清除失败不再抛错，错误页才能显示出来。
  const clear = () => { try { storage.removeItem(sessionKey); } catch { /* 存储已不可用，无可清除。 */ } };
  const getItem = () => { try { return storage.getItem(sessionKey); } catch (error) { throw storageUnavailable(error); } };
  function valid(data) {
    return typeof data?.token === 'string' && data.token && Number.isFinite(data.expiresAt) && data.expiresAt > now()
      && ['sales_wecom', 'sales_feishu', 'boss_feishu'].includes(data.sessionKind) && data.person?.id && typeof data.person.name === 'string';
  }
  return {
    clear,
    read() {
      const raw = getItem();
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
      const { token, expiresAt, sessionKind, person, receptionState } = data;
      try { storage.setItem(sessionKey, JSON.stringify({ token, expiresAt, sessionKind, person: { id: person.id, name: person.name },
        ...(sessionKind === 'boss_feishu' && data.boardSummaryOnly === true && { boardSummaryOnly:true }),
        ...(['missing', 'conflict', 'ready'].includes(receptionState) && { receptionState }) })); }
      catch (error) { throw storageUnavailable(error); }
    },
  };
}

export async function exchangeCode({ url, request, session, history, signal }) {
  if (!url.searchParams.has('code')) return false;
  const code = url.searchParams.get('code');
  // 交换码只能用一次：无论成败都先从地址栏拿掉，刷新不会再次提交。
  url.searchParams.delete('code');
  history.replaceState(history.state ?? null, '', url.pathname + url.search + url.hash);
  // 失败时不动已保存的会话：它可能是另一个标签页用同一链接刚登录成功的，不是本流程签发的。
  const data = await request('/auth/exchange', { method: 'POST', json: { code }, authenticated: false, signal });
  if (signal?.aborted) return false;
  session.save(data);
  return true;
}
