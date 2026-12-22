import { createHash, randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { invalid } from '../mobile-api/shared.mjs';

export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const busy = () => new RequestError(409, '本轮军师正在回答，请稍后重试', { code:'COACH_REQUEST_IN_PROGRESS' });
export const changed = () => new RequestError(409, '参考资料已变化，请重新提问', { code:'VERSION_CONFLICT' });

// 单个 Core 内共享两个入口的幂等键。仅保留最近的已核价输出，不把聊天内容写进请求日志或文档库。
const stores = new WeakMap();
export function coachConversations(storage, now) {
  if (stores.has(storage)) return stores.get(storage);
  const requests = new Map(), conversations = new Map(), running = new Set();
  function prune(map, limit) {
    const cutoff = now() - 86_400_000;
    for (const [key, row] of map) {
      if (row.active || running.has(row.conversationId)) continue;
      if (map.size <= limit && row.at > cutoff) continue;
      map.delete(key);
    }
  }
  function begin(identity, input) {
    const { session, actor } = identity;
    const owner = [actor.tenantId, identity.person.id, session.sessionKind, session.bindingId ?? null,
      session.salesEpoch, session.credentialEpoch];
    const scope = fingerprint([owner, input.mode, input.customerId]);
    const key = fingerprint([owner, input.requestId]);
    const hash = fingerprint(input);
    prune(requests, 1024);
    prune(conversations, 512);
    const saved = requests.get(key);
    if (saved && saved.hash !== hash) {
      throw new RequestError(409, '请求编号已经用于其他内容', { code:'IDEMPOTENCY_KEY_REUSED' });
    }
    if (saved?.active) throw busy();
    const conversationId = saved?.conversationId ?? input.conversationId ?? randomUUID();
    const previous = conversations.get(conversationId);
    if (!saved && input.conversationId && previous?.scope !== scope) throw invalid();
    if (running.has(conversationId)) throw busy();
    running.add(conversationId);
    if (!saved) requests.set(key, { hash, conversationId, active:true });
    return {
      conversationId, previous, saved,
      finish({ events, sourceVersion, batchVersions, knowledgeVersion, searchTurns, history }) {
        const at = now();
        conversations.delete(conversationId);
        conversations.set(conversationId, { scope, at, conversationId, sourceVersion, batchVersions, history: history.slice(-6) });
        requests.set(key, { hash, conversationId, sourceVersion, batchVersions, knowledgeVersion, searchTurns, events, at });
      },
      release() {
        running.delete(conversationId);
        if (requests.get(key)?.active) requests.delete(key);
      },
    };
  }
  stores.set(storage, begin);
  return begin;
}
