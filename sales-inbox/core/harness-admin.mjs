import { reply } from './http.mjs';

// Harness 0.2.1 里拿到管理链接的人都是 owner。人事等其他部门也用同一个 Harness，
// 销售管理接口要求销售超级管理员登录，看板另按显式授权检查。
// 首次部署（还没有超级管理员或还没配飞书登录）时放行，否则配置飞书前就把自己锁在外面了。
const openManagerPaths = new Set(['/api/sales/entry-mode', '/api/sales/workspace.css', '/api/sales/workspace.js']);

export function createHarnessAdminGate({ accounts, companyIdentity, teamAppId, office = false }) {
  return async function harnessAdminRejection(request, path = new URL(request.url).pathname) {
    if (openManagerPaths.has(path) || !accounts?.directory) return null;
    const tenant = companyIdentity()?.tenantKey;
    const appId = await teamAppId();
    const isAdmin = row => row?.status === 'active' && !row.sales_removed && row.feishu_tenant === tenant && accounts.rolesFor(row).includes('admin');
    if (!tenant || !appId) return null;
    // 公司启用员工身份后，最后一位管理员离职也不能重新打开首次部署入口。
    const initialized = accounts.members().some(row => office ? row.feishu_tenant === tenant && row.feishu_open_id : isAdmin(row));
    if (!initialized) return null;
    const session = accounts.teamSession(request?.headers.get('cookie'), appId, tenant);
    if (['/api/sales/boss-board', '/api/sales/boss-radar'].includes(path) && session?.configuredBoardRole && !session.salesView) return null;
    if (session && !session.salesRevoked && !session.salesView && isAdmin(accounts.directory.get(session.person.id))) {
      try {
        accounts.currentSession(session);
        return null;
      } catch { /* 会话已失效，按未登录处理 */ }
    }
    return reply(403, { error: '请先在「销售」页用超级管理员的飞书账号扫码登录', code: 'SALES_ADMIN_REQUIRED' });
  };
}
