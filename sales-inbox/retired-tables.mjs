// 已停用的飞书旧表：不再往里写任何东西。客户信息改由 ai-table-fill.mjs 写进「客户跟进总表」。
export const retiredTables = new Set(['tblX5nsnK6K7Bh4X']);
export const customerTableUrl = 'https://icnhcw4hetri.feishu.cn/base/UIX5bxioGa3d70sz3hqc1Sw0n6g?table=tblmR9Nnw69fpwK4';
export const retiredMessage = '旧客户表已停用，客户信息每天 18:30 自动写进「客户跟进总表」。';
export function legacyRetiredTable(table) {
  return retiredTables.has(String(table || '')) ? { status: 'retired', replacementUrl: customerTableUrl } : { status: 'unconfigured' };
}
export const isRetired = table => legacyRetiredTable(table).status === 'retired';
