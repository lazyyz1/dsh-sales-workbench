import { screenshotCall } from '../../customer-media.mjs';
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
      const evidence = messages.map(({ id, direction, content }) => ({ id,
        text: screenshotCall(content) ? '系统：' + content + '（内容以关联录音为准）' :
          content.split(/\r?\n/).map(line => (directions[direction] ?? '方向未知') + '：' + line).join('\n') }));
      return { text: evidence.map(row => row.text).join('\n'), ...(evidence.every(row => row.id) && { evidence }) };
    } catch (error) {
      if ([400, 403].includes(error.status)) return null;
      throw error;
    }
  };
}
