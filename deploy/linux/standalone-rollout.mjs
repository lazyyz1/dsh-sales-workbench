// A rollout selects the page host only. Core still decides identity and access.
// Never default a missing list in an otherwise configured rollout to everyone.
const invalid = () => new Error('独立工作台灰度名单格式不正确');
const snapshots = new WeakSet();

export function normalizeStandaloneRollout(value) {
  if (snapshots.has(value)) return value;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.hasOwn(value, 'tenantId') || typeof value.tenantId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(value.tenantId) ||
      Object.keys(value).some(key => !['tenantId', 'sales', 'boss'].includes(key))) throw invalid();
  function members(key) {
    const ids = Object.hasOwn(value, key) ? value[key] : [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^P-[A-Za-z0-9_-]{1,78}$/.test(id)) ||
        new Set(ids).size !== ids.length) throw invalid();
    return Object.freeze([...ids]);
  }
  const snapshot = Object.freeze({ tenantId: value.tenantId, sales: members('sales'), boss: members('boss') });
  snapshots.add(snapshot);
  return snapshot;
}
