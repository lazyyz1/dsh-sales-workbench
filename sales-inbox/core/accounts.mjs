import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSalesAccounts } from '../sales-accounts.mjs';
import { createWeComLogin, readWeComLoginConfig } from '../sales-wecom-login.mjs';
import { readSalesGateway } from '../sales-team-gateway.mjs';

export function createAccountServices({ folder, storage, readSyncConfig, settings, disableGateway, fetchImpl = fetch, now = Date.now }) {
  const accounts = createSalesAccounts({
    file: join(folder, 'sales-accounts.json'),
    storage, now,
  });
  function wecomLoginConfig() {
    const login = settings ? settings.get('login') : storage.readFile('sales-wecom-login.json', null);
    return readWeComLoginConfig(login, readSyncConfig());
  }
  const wecomLogin = accounts && createWeComLogin({ accounts, getConfig: wecomLoginConfig, fetchImpl, now });
  function companyIdentity() {
    if (settings) {
      const value = settings.get('company');
      return /^[A-Za-z0-9_-]{4,128}$/.test(value?.tenantKey || '') ? value : null;
    }
    try {
      const data = JSON.parse(readFileSync(join(folder, 'sales-feishu-company.json'), 'utf8'));
      return /^[A-Za-z0-9_-]{4,128}$/.test(data.tenantKey || '') ? data : null;
    } catch {
      return null;
    }
  }
  const gatewayFile = join(folder, 'sales-team-access.json');
  const localChatSourcesFile = join(folder, 'sales-local-chat-sources.json');
  const localChatSources = () => {
    if (!existsSync(localChatSourcesFile)) return undefined;
    try {
      const { sources } = JSON.parse(readFileSync(localChatSourcesFile, 'utf8'));
      return Array.isArray(sources) && sources.every(source => typeof source === 'string' && source.trim())
        ? sources : [];
    } catch {
      return [];
    }
  };
  const gatewayConfig = () => disableGateway ? null : readSalesGateway(settings ? settings.get('gateway') : gatewayFile);
  return { accounts, wecomLogin, wecomLoginConfig, companyIdentity, localChatSources, gatewayConfig };
}

export function createAccountsRoute({ accounts, gatewayConfig, feishuLogin, wecomLoginConfig, companyIdentity,
  readOnlyResponse, readSyncConfig, storage, settings }) {
  return {
      path: '/api/sales/sales-accounts',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store' };
        if (request.method === 'GET') {
          const publicOrigin = gatewayConfig()?.origin;
          const teamAppId = await feishuLogin.teamAppId();
          const { enabled, required, redirectUrl, agentId } = wecomLoginConfig();
          return Response.json({ people: accounts.list(), teamFeishuReady: Boolean(teamAppId && companyIdentity()),
            upgradeMessage: storage.peopleUnavailable ? storage.unavailable().message : undefined,
            wecomSetup: { enabled, required, redirectUrl, agentId: agentId || 1000003 },
            loginUrl: publicOrigin ? new URL('/sales/team', publicOrigin).href : '/sales/team',
          }, { headers });
        }
        try {
          const rejected = readOnlyResponse(request);
          if (rejected) return rejected;
          if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error();
          const body = await request.json();
          if (body?.action === 'configure-feishu-team-app') {
            try {
              await feishuLogin.configureTeamApp(body.appId, body.appSecret);
              return Response.json({ ok: true }, { headers });
            } catch (error) {
              return Response.json({ error: error.message }, { status: 400, headers });
            }
          }
          if (body?.action === 'configure-wecom-login') {
            const setup = readWeComLoginConfig({
              agentId: String(body.agentId || '').trim(),
              redirectUrl: typeof body.redirectUrl === 'string' ? body.redirectUrl.trim() : '',
              required: body.required === true,
            }, readSyncConfig());
            if (!setup.enabled) return Response.json({
              error: '请填写有效的 AgentId 和 HTTPS 回调地址。地址须以 /sales/wecom-return 结尾。',
            }, { status: 400, headers });
            const login = { ...settings?.stored('login'),
              agentId: setup.agentId, redirectUrl: setup.redirectUrl, required: setup.required };
            if (settings) settings.setMany({ login });
            else storage.writeFile('sales-wecom-login.json', login);
            return Response.json({ ok: true }, { headers });
          }
          if (body?.action === 'set-team-owner') {
            const ok = accounts.setTeamOwner(body.id, await feishuLogin.teamAppId(), companyIdentity()?.tenantKey);
            return Response.json(ok ? { ok: true } : { error: '请先让对应员工通过公司飞书登录一次' },
              { status: ok ? 200 : 400, headers });
          }
          return Response.json({ error: '请刷新账号设置页' }, { status: 400, headers });
        } catch {
          return Response.json({ error: '无法保存销售账号设置' }, { status: 400, headers });
        }
      },
  };
}
