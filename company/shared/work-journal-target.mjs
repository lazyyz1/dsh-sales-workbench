const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const configuredToken = value => token(value) && !value.startsWith('REPLACE_');
const tableId = value => configuredToken(value) && /^tbl/.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function invalid(message) {
  throw new Error('feishuTargets.workJournal ' + message);
}

function https(value) {
  const url = typeof value === 'string' && URL.parse(value);
  return url?.protocol === 'https:' && !url.port && !url.username && !url.password &&
    (url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn')) ? url : null;
}

export const dailyTableColumns = Object.freeze({
  同步键: 1, 日期: 5, 部门: 1, 人员: 1, 有效办公时长: 2, 专注时长: 2,
  核心产出: 1, 明日计划: 1, 业务摘要: 1, 工作详报: 15,
});

export function readWorkJournalTarget(targets, companyTenant, key = 'workJournal') {
  const value = targets?.[key];
  if (value === undefined) return null;
  if (!object(value) || typeof value.enabled !== 'boolean') invalid(key + '.enabled 须为布尔值');
  if (!value.enabled) return null;
  const { tenantKey, dailyTable, archive } = value;
  if (!configuredToken(tenantKey) || targets.tenantKey && targets.tenantKey !== tenantKey ||
      companyTenant !== undefined && companyTenant !== tenantKey) invalid('租户须与公司飞书身份一致');
  if (!configuredToken(dailyTable?.base) || !tableId(dailyTable?.table)) invalid('须配置 Base 和数据表 ID');
  const base = https(dailyTable.url ?? 'https://open.feishu.cn/base/' + dailyTable.base);
  if (!base || base.pathname !== '/base/' + dailyTable.base || base.hash ||
      base.searchParams.has('table') && base.searchParams.get('table') !== dailyTable.table) invalid('全员表链接与目标不符');
  base.searchParams.set('table', dailyTable.table);
  const origin = https(archive?.origin);
  if (!configuredToken(archive?.spaceId) || !configuredToken(archive?.parentNodeToken) || !origin ||
      origin.href !== origin.origin + '/') invalid('须配置知识库空间、父节点和飞书 HTTPS 源');
  const employeeParents = archive.employeeParents ?? {};
  if (!object(employeeParents) || Object.entries(employeeParents).some(([id, node]) => !token(id) || !configuredToken(node))) {
    invalid('员工目录须以飞书员工 user_id 映射节点 token');
  }
  if (new Set(Object.values(employeeParents)).size !== Object.keys(employeeParents).length ||
      Object.values(employeeParents).includes(archive.parentNodeToken)) invalid('员工目录须独立');
  return { tenantKey, dailyTable: { base: dailyTable.base, table: dailyTable.table, url: base.href },
    archive: { spaceId: archive.spaceId, parentNodeToken: archive.parentNodeToken, origin: origin.origin, employeeParents } };
}
