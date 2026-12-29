import { validClientRequestId } from './contract.mjs';

const labels = {
  verifying_scope:'核验老板权限与业务日',
  planning:'理解问题与规划查询',
  calling_tools:'核对实时只读工具数据',
  synthesizing:'汇总脱敏真数卡片',
};
const scope = ['tenantKey','personId','salesEpoch','authVersion','contextId','businessDate'];
const keyFor = (actor, id) => JSON.stringify([actor.tenantKey, actor.personId, id]);

function snapshot(entry) {
  const { clientRequestId, state, stage, round, updatedAt } = entry;
  const steps = Object.entries(labels).map(([name, label]) => {
    let status = entry.visited.has(name) ? 'done' : 'pending';
    if (stage === name && state === 'running') status = 'active';
    if (stage === name && state === 'failed') status = 'failed';
    const step = { stage:name, label, status };
    if (name === 'calling_tools' && entry.tools.length)
      step.tools = entry.tools.map(({ toolId, department, title, status }) => ({ toolId, department, title, status }));
    return step;
  });
  return { schemaVersion:1, clientRequestId, state, stage, round, steps, updatedAt };
}

export function createBrainTurnProgress({ now = Date.now, terminalTtlMs = 5000, maxActiveMs = 60000 } = {}) {
  const entries = new Map();
  const ttl = Math.min(5000, Math.max(0, terminalTtlMs)) || 0;
  function prune(at) {
    for (const [key, entry] of entries) if (at >= entry.expiresAt) entries.delete(key);
  }

  function begin(actor, { clientRequestId, conversationId }) {
    const at = now();
    prune(at);
    if (!validClientRequestId(clientRequestId) || scope.some(field => actor[field] == null)) return null;
    const key = keyFor(actor, clientRequestId);
    if (entries.get(key)?.state === 'running') return null;
    if (!entries.has(key) && entries.size >= 256) {
      const oldest = [...entries].find(([, value]) => value.state !== 'running');
      if (!oldest) return null;
      entries.delete(oldest[0]);
    }
    const entry = {
      ...Object.fromEntries(scope.map(field => [field, actor[field]])), switchHash:actor.switchHash,
      clientRequestId, conversationId:conversationId ?? null, state:'running', stage:'verifying_scope',
      visited:new Set(['verifying_scope']), round:0, tools:[], updatedAt:at, expiresAt:at + maxActiveMs,
    };
    entries.set(key, entry);

    // Late callbacks from an expired lease must never affect a reused key.
    const owns = () => entries.get(key) === entry;
    function active() {
      return owns() && entry.state === 'running' && now() < entry.expiresAt;
    }
    function purge() {
      if (owns()) entries.delete(key);
    }
    return {
      purge,
      bindConversation(id) {
        if (active()) entry.conversationId = id;
      },
      stage(name, round = entry.round) {
        if (!active() || !Object.hasOwn(labels, name) || !Number.isSafeInteger(round) || round < entry.round) return;
        // A summary round may itself request additional tools.
        if (name === 'calling_tools') entry.visited.delete('synthesizing');
        entry.visited.add(name);
        Object.assign(entry, { stage:name, round, updatedAt:now() });
      },
      toolStart({ toolId, department, title }) {
        if (!active()) return;
        entry.tools.push({ toolId, department, title, status:'running' });
        entry.updatedAt = now();
      },
      toolEnd(toolId, status) {
        if (!active() || !['done','failed'].includes(status)) return;
        const tool = entry.tools.find(item => item.toolId === toolId && item.status === 'running');
        if (tool) {
          tool.status = status;
          entry.updatedAt = now();
        }
      },
      finish(state) {
        const at = now();
        prune(at);
        if (!owns() || entry.state !== 'running') return;
        if (!ttl || state === 'aborted') return purge();
        if (!['completed','degraded','failed'].includes(state)) return;
        Object.assign(entry, { state, updatedAt:at, expiresAt:at + ttl });
      },
    };
  }
  function read(actor, clientRequestId) {
    prune(now());
    const entry = entries.get(keyFor(actor, clientRequestId));
    if (!entry || scope.some(field => entry[field] !== actor[field]) || entry.switchHash !== actor.switchHash) return null;
    return snapshot(entry);
  }
  return { begin, read };
}
