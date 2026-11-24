import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const files = Object.freeze({
  'leads.json': 'customers',
  'lead.json': 'legacy-lead',
  'sales-grade-suggestions.json': 'sales-grade-suggestions',
  'communication-reviews.json': 'communication-reviews',
  'appointment-reviews.json': 'appointment-reviews',
  'diagnosis-reviews.json': 'diagnosis-reviews',
  'customer-dossiers.json': 'customer-dossiers',
  'customer-long-term-facts.json': 'customer-long-term-facts',
  'chat-workspace.json': 'chat-workspace',
  'chat-product-notes.json': 'chat-product-notes',
  'customer-master-sync.json': 'customer-master-sync',
  'customer-dossier-sync.json': 'customer-dossier-sync',
  'personnel-feishu-sync.json': 'personnel-feishu-sync',
  'sales-accounts.json': 'sales-accounts',
  'sales-team-owner.json': 'sales-team-owner',
  'sales-wecom-login.json': 'sales-wecom-login',
  'customer-dossier-target.json': 'customer-dossier-target',
  'wecom-sync.state.json': 'wecom-sync.state',
  'wecom-test-notices.json': 'wecom-test-notices',
  'daily-feishu-simulation.json': 'daily-feishu-simulation',
  'feishu-manual-test.json': 'feishu-manual-test',
});

const singles = new Set(['legacy-lead', 'sales-team-owner', 'chat-product-notes', 'wecom-sync.state',
  'daily-feishu-simulation', 'feishu-manual-test']);
export const isSingle = namespace => singles.has(namespace);
export const singletonKey = 'value';
export const parseJson = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
export const readLegacyJson = file => parseJson(readFileSync(file));
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function entriesFor(file, value) {
  const namespace = files[file];
  if (isSingle(namespace)) {
    if (file === 'chat-product-notes.json' && !Array.isArray(value)) throw new Error(file + ' 应为数组');
    return [[singletonKey, value]];
  }
  if (file === 'leads.json') {
    if (!Array.isArray(value)) throw new Error(file + ' 应为客户数组');
    const ids = new Set();
    return value.map(lead => {
      if (typeof lead?.id !== 'string' || !lead.id || ids.has(lead.id)) throw new Error(file + ' 存在缺失或重复的客户 ID');
      ids.add(lead.id);
      return [lead.id, lead];
    });
  }
  if (value === null && file === 'customer-dossier-target.json') return [[singletonKey, value]];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(file + ' 应为对象');
  return Object.entries(value);
}
