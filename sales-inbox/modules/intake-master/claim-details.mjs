import { createWeComContactApi } from '../../wecom-contact-api.mjs';
import { RequestError } from '../../core/request-error.mjs';

// When a member list was unavailable, require independent customer-side proof.
// Do not use the display helper that silently filters malformed followers.
async function onlyFollower(api, external, user, enteredAt) {
  let cursor, match = false;
  const visited = new Set();
  do {
    const page = await api.get('/externalcontact/get', { external_userid:external, ...(cursor && { cursor }) });
    if ((!cursor || page.external_contact) && page.external_contact?.external_userid !== external) return false;
    if (!Array.isArray(page.follow_user)) return false;
    for (const row of page.follow_user) {
      if (match || row?.userid !== user || !Number.isSafeInteger(row.createtime) || row.createtime <= 0 ||
          row.createtime * 1000 !== Date.parse(enteredAt)) return false;
      match = true;
    }
    cursor = page.next_cursor;
    if ((cursor != null && typeof cursor !== 'string') || visited.has(cursor) || visited.size >= 100) return false;
    visited.add(cursor);
  } while (cursor);
  return match;
}

export async function verifyClaimDetails(pending, corp, user, config, fetchImpl, signal, { requireComplete = false } = {}) {
  const verified = new Map();
  if (!pending.size) return verified;
  const unavailable = () => new RequestError(409, '无法核实企微接待关系，请稍后重新预览');
  if (!fetchImpl || config?.corpId !== corp || !config.secret) throw unavailable();
  const deadline = AbortSignal.timeout(35000);
  const api = createWeComContactApi({corpId:corp,secret:config.secret}, {
    fetchImpl: (url, options) => fetchImpl(url, { ...options,
      signal:AbortSignal.any([deadline, options.signal, signal].filter(Boolean)) }),
  });
  try { await api.accessToken(); } catch { throw unavailable(); }
  const queue = pending.entries();
  let failed = 0;
  async function worker() {
    for (const [external, relation] of queue) {
      if (deadline.aborted || signal?.aborted) throw unavailable();
      try {
        if (await onlyFollower(api, external, user, relation.enteredAt))
          verified.set(external, relation.fingerprint);
      } catch { failed++; }
    }
  }
  await Promise.all(Array.from({length:Math.min(3,pending.size)},worker));
  if (deadline.aborted || signal?.aborted || failed === pending.size || (requireComplete && failed)) throw unavailable();
  return verified;
}
