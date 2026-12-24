import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { validateFeishuOAuth } from './core/feishu-oauth.mjs';
import { callbackUrl } from './modules/auth/mobile-auth-routes.mjs';
import { readSalesGateway } from './sales-team-gateway.mjs';
import { validClockTime } from './business-clock.mjs';
import { readWorkJournalTarget } from '../company/shared/work-journal-target.mjs';

export function readServiceConfig(file, processEnv = process.env) {
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { throw new Error('无法读取独立服务 JSON 配置', { cause: error }); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('独立服务配置须为 JSON 对象');
  if (config.office?.salesGovernance !== undefined) {
    const tenant = config.office.salesGovernance?.tenantKey;
    if (typeof tenant !== 'string' || !tenant.trim() || tenant !== tenant.trim() ||
        (config.company?.tenantKey && config.company.tenantKey !== tenant))
      throw new Error('销售分级管理须指定本公司的飞书租户');
    const roles = Object.values(config.office.employeeRoles ?? {});
    if (!roles.some(row => row?.sales === 'admin') || roles.some(row => row?.company === 'sales_delegate'))
      throw new Error('请明确配置销售超级管理员，普通管理员须由超级管理员任命');
  }
  if (config.office?.singleReception !== undefined) {
    const trial = config.office.singleReception;
    const ids = trial?.employeeIds;
    if (typeof trial?.enabled !== 'boolean' || !Array.isArray(ids) ||
        (trial.guardOnly !== undefined && typeof trial.guardOnly !== 'boolean') || (trial.enabled && trial.guardOnly) ||
        ids.some(id => typeof id !== 'string' || !/^P-[A-Za-z0-9_-]{1,120}$/.test(id)) ||
        new Set(ids).size !== ids.length || ((trial.enabled || trial.guardOnly) && (!ids.length || !config.office.salesGovernance?.tenantKey)))
      throw new Error('一人一号试点须指定分级管理租户和不重复的员工编号');
    if (trial.retained !== undefined && (!Array.isArray(trial.retained) ||
        trial.retained.some(row => !ids.includes(row?.employeeId) ||
          ![row.corpId, row.userId].every(v => typeof v === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(v)) ||
          typeof row.boundAt !== 'string' || !Number.isFinite(Date.parse(row.boundAt))) ||
        new Set(trial.retained.map(row => row.employeeId)).size !== trial.retained.length))
      throw new Error('沿用的接待关系须逐人指定唯一的企业、成员和原绑定时间');
  }
  if (config.offboarding?.wecomInherit !== undefined && !['confirm', 'auto'].includes(config.offboarding.wecomInherit)) {
    throw new Error('offboarding.wecomInherit 须为 confirm 或 auto');
  }
  if (config.offboarding?.reconcileAt !== undefined && !validClockTime(config.offboarding.reconcileAt)) {
    throw new Error('offboarding.reconcileAt 须为 24 小时制时刻 HH:mm');
  }
  if (config.workerHome) config.workerHome = resolve(dirname(file), config.workerHome);
  for (const key of ['syncDaemon', 'prepareHost', 'cloud', 'salesEnabled']) {
    if (config[key] !== undefined && typeof config[key] !== 'boolean') throw new Error(key + ' 须为布尔值');
  }
  const env = config.env || {};
  if (typeof env !== 'object' || Array.isArray(env) || Object.entries(env).some(([key, value]) =>
    !/^(DSH_SALES_[A-Z_]+|SALES_PROFILE_MODEL|DEEPSEEK_API_KEY)$/.test(key) || typeof value !== 'string')) {
    throw new Error('env 仅接受工作台配置项及字符串值');
  }
  config.env = { ...processEnv, ...env };
  const intake = config.intakeMaster;
  if (intake?.eventsUrl !== undefined) {
    const url = URL.parse(intake.eventsUrl);
    if (!url || url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname) ||
        url.username || url.password || url.pathname !== '/internal/intake/events' || url.search || url.hash)
      throw new Error('M1 事件入口须使用本机 /internal/intake/events');
    intake.internalToken ??= config.env.DSH_SALES_INTAKE_EVENT_TOKEN;
    if (typeof intake.internalToken !== 'string' || !intake.internalToken.trim())
      throw new Error('M1 事件入口缺少内部凭据，请检查独立服务配置');
  }
  config.proxyToken ??= config.env.DSH_SALES_CORE_PROXY_TOKEN || undefined;
  if (config.proxyToken !== undefined && !/^[A-Za-z0-9_-]{32,256}$/.test(config.proxyToken)) {
    throw new Error('独立服务代理令牌格式有误');
  }
  if (config.gateway?.reverseProxy?.authSecretEnv) {
    const reverse = config.gateway.reverseProxy;
    reverse.authSecret = config.env[reverse.authSecretEnv];
    delete reverse.authSecretEnv;
  }
  if (config.gateway && !readSalesGateway(config.gateway)) throw new Error('团队入口或反向代理配置无效');
  if (config.mobileFeishu !== undefined) {
    const mobile = config.mobileFeishu;
    if (!mobile || typeof mobile !== 'object' || Array.isArray(mobile) || Object.keys(mobile).some(key => key !== 'redirect')) {
      throw new Error('mobileFeishu 须为只含 redirect 字段的对象');
    }
    const redirect = callbackUrl(mobile.redirect);
    if (!redirect) throw new Error('mobileFeishu.redirect 须为 HTTPS 的 /sales/m-api/auth/feishu/callback 地址，且不能带查询、片段或用户信息');
    if (config.gateway && redirect.origin !== config.gateway.origin) throw new Error('手机飞书回调与团队入口必须使用同一源');
  }
  if (config.feishuOAuth) {
    const oauth = config.feishuOAuth;
    if (oauth.appSecretEnv) {
      oauth.appSecret = config.env[oauth.appSecretEnv];
      delete oauth.appSecretEnv;
    }
    const redirect = validateFeishuOAuth(oauth);
    if (config.gateway && redirect.origin !== config.gateway.origin) throw new Error('飞书授权回调与团队入口必须使用同一源');
  }
  readWorkJournalTarget(config.feishuTargets, config.company?.tenantKey);
  return config;
}
