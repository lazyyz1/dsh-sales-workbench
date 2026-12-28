import { aiTableColumn, aiTableDefaults, aiTableOutputColumns } from '../ai-table-fill.mjs';
import { legacyRetiredTable } from '../retired-tables.mjs';

const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const httpsUrl = value => {
  const url = typeof value === 'string' && URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
};
const tableNames = ['leads', 'wecom', 'master', 'daily', 'focus'];

export function createFeishuTargets({ readConfig, tenantKey, legacy = true, legacyEnv = {}, legacyAi = () => false }) {
  function scoped(name) {
    const config = readConfig();
    const value = config?.[name];
    const tenant = tenantKey();
    return value && typeof value === 'object' && value.enabled !== false && token(tenant) &&
      (!config.tenantKey || config.tenantKey === tenant) && (value.tenantKey ?? config.tenantKey) === tenant ? value : null;
  }
  const legacyEnabled = () => readConfig() == null && legacy;
  function table(name) {
    const row = scoped(name);
    if (!tableNames.includes(name) || !token(row?.base) || !token(row?.table)) return null;
    const url = new URL(httpsUrl(row.url) || 'https://open.feishu.cn/base/' + row.base);
    url.searchParams.set('table', row.table);
    return { base: row.base, table: row.table, url: url.href };
  }
  function aiTable() {
    if (legacyEnabled() && legacyAi()) return aiTableDefaults;
    const row = scoped('aiTable');
    if (row?.enabled !== true || !token(row.base) || !token(row.table) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.at || '') || retired(row.base, row.table).status === 'retired') return null;
    const mapping = row.fieldMap ?? {};
    if (typeof mapping !== 'object' || Array.isArray(mapping) ||
        Object.values(mapping).some(value => typeof value !== 'string')) return null;
    const fieldMap = Object.fromEntries(Object.entries(mapping).map(([key, value]) => [key, value.trim()]));
    const names = [...new Set([...aiTableOutputColumns, '第一次回复', ...Object.keys(fieldMap)])].map(name => aiTableColumn(fieldMap, name));
    if (names.some(name => !name || name.length > 100) || new Set(names).size !== names.length) return null;
    return { base: row.base, table: row.table, at: row.at, tenantKey: tenantKey(), fieldMap };
  }
  function retired(base, tableId) {
    if (legacyEnabled() && legacyAi()) return legacyRetiredTable(tableId);
    const rows = readConfig()?.retiredTables;
    const tenant = tenantKey();
    const row = token(tenant) && token(base) && token(tableId) && Array.isArray(rows) &&
      rows.find(entry => (entry?.tenantKey ?? entry?.tenant) === tenant && entry.base === base && entry.table === tableId);
    return row ? { status: 'retired', replacementUrl: httpsUrl(row.replacementUrl) } : { status: 'unconfigured' };
  }
  function group(name, fallback) {
    if (legacyEnabled()) return fallback;
    const row = scoped('groups');
    const chatId = row?.[name];
    return typeof chatId === 'string' && /^oc_[A-Za-z0-9_-]+$/.test(chatId) ? chatId : '';
  }
  function knowledge() {
    const row = scoped('knowledge');
    if (!row) return null;
    const slots = new Map();
    for (const slot of Array.isArray(row.slots) ? row.slots : []) {
      if (typeof slot?.key !== 'string' || !/^(company|pricing|cases|faq|scripts|custom[1-3])$/.test(slot?.key) || slots.has(slot.key) ||
          !token(slot.token) || typeof slot.title !== 'string' || !slot.title.trim()) continue;
      slots.set(slot.key, { key: slot.key, title: slot.title.trim(), token: slot.token });
    }
    const root = token(row.playbookRoot) ? row.playbookRoot : undefined;
    const conflict = !!root && [row.product,row.industry,row.principles].includes(root);
    const publicNode = value => token(value) && value !== root ? value : undefined;
    return { ...(root && { playbookRoot: root }), ...(conflict && { playbookConflict: true }),
      ...(token(row.playbookParentNode) && { playbookParentNode: row.playbookParentNode }),
      ...(slots.size && { slots: [...slots.values()] }), tenantKey: tenantKey(), url: httpsUrl(row.url), space: token(row.space) ? row.space : undefined,
      product: publicNode(row.product),
      industry: publicNode(row.industry),
      principles: publicNode(row.principles) };
  }
  function value(name, fallback) {
    return legacyEnabled() ? fallback : scoped(name);
  }
  const variables = {
    DSH_SALES_FEISHU_BASE_TOKEN: () => (table('leads') || table('wecom') || table('master') || table('focus'))?.base,
    DSH_SALES_FEISHU_BASE_URL: () => (table('leads') || table('wecom') || table('master') || table('focus'))?.url,
    DSH_SALES_FEISHU_LEADS_TABLE: () => table('leads')?.table,
    DSH_SALES_FEISHU_WECOM_REPORT_TABLE: () => table('wecom')?.table,
    DSH_SALES_FEISHU_MASTER_TABLE: () => table('master')?.table,
    DSH_SALES_FEISHU_DAILY_TABLE: () => table('daily')?.table,
    DSH_SALES_FEISHU_DAILY_BASE: () => table('daily')?.base,
    DSH_SALES_FEISHU_DAILY_URL: () => table('daily')?.url,
    DSH_SALES_FEISHU_FOCUS_TABLE: () => table('focus')?.table,
    DSH_SALES_FEISHU_WIKI_SPACE: () => knowledge()?.space,
    DSH_SALES_FEISHU_WIKI_URL: () => knowledge()?.url,
    DSH_SALES_FEISHU_PRODUCT_NODE: () => knowledge()?.product,
    DSH_SALES_FEISHU_INDUSTRY_NODE: () => knowledge()?.industry,
    DSH_SALES_FEISHU_PRINCIPLES_NODE: () => knowledge()?.principles,
  };
  const env = new Proxy(legacyEnv, { get(target, name) {
    return !legacyEnabled() && Object.hasOwn(variables, name) ? variables[name]() : target[name];
  } });
  return { table, aiTable, retired, group, knowledge, value, env, legacyEnabled };
}
