import { scanTextRedlines } from '../evidence-guard/redline.mjs';

export function checkPromisesFromRedlines(promises, context) {
  return promises.flatMap((text, index) => scanTextRedlines(text, context).hits.map(({ category, level }) =>
    ({ index, rule: category, level: level === 'P0' ? 'block' : 'warn' })));
}

// 客户读取来自工作台，证据库的选择留给装配方。
export function confirmedBatchFromEvidence(evidenceStore, { tenantKey, getCustomer = id => evidenceStore.getCustomer(id) }) {
  return ({ personId, bindingId, customerId, batchId }) => {
    try {
      const row = getCustomer(customerId, personId);
      const corpId = (row?.body ?? row)?.wecom?.corpId;
      if (!corpId) return null;
      if (bindingId === undefined) return null;
      const messages = evidenceStore.getConfirmedBatch({ tenantKey, corpId, customerId, batchId, personId, bindingId });
      if (!messages?.length) return null;
      const directions = { incoming: '客户', outgoing: '我方', unknown: '方向未知' };
      return { text: messages.flatMap(({ direction, content }) =>
        content.split(/\r?\n/).map(line => (directions[direction] ?? '方向未知') + '：' + line)).join('\n') };
    } catch (error) {
      if ([400, 403].includes(error.status)) return null;
      throw error;
    }
  };
}
