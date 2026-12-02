import { connectionStatus, probeWecom } from '../status.mjs';
import { reply } from './http.mjs';
import { RequestError } from './request-error.mjs';

export function createConnectionRoutes({ configView, load, aiTableStatus, checkFeishu, notices, intakeStatus, newFriendStatus, notifySettings, customerAnalysis,
  collectionEmployees, readSyncConfig, writeSyncConfig, restartSyncDaemon, ensureSyncDaemon, payload,
  fetchImpl, archiveHome, workerHome, workerPort, workerLogStatus, syncStatus, hostArchiveCollection = true }) {
  async function status() {
    const [services, feishu] = await Promise.all([
      connectionStatus({ leads: load(), aiTable: aiTableStatus?.(), fetchImpl, archiveHome, workerHome, workerLogStatus, readSyncConfig, hostCollection: hostArchiveCollection, syncStatus }), checkFeishu(),
    ]);
    return { ...services, feishu: { ...services.feishu, ...feishu },
      notifications: notices.status(), intake: intakeStatus(), analysisCalls: customerAnalysis.status(),
      collectionEmployees: collectionEmployees(), newFriendGroup: newFriendStatus() };
  }
  const routes = [
    ['/sales/api/config', async (request) => {
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      const view = new URL(request.url).searchParams.get('view');
      if (view === 'notify-groups') return reply(200, { groups: await notifySettings.groups() });
      return reply(200, { ...configView(), notify: notifySettings.view() });
    }],
    ['/sales/api/status', async (request) => {
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      try {
        return reply(200, await status());
      } catch (error) {
        return reply(error.status ?? 500, { error: error.message || '读不到连接状态' });
      }
    }],
  ];

  async function handleAction(body) {
    if (body.action === 'save-notify') return reply(200, notifySettings.save(body));
    if (body.action === 'check-notify') return reply(200, await notifySettings.check(body));
    if (body.action === 'test-notify') return reply(200, await notifySettings.testNotify());
    if (body.action === 'save-config') {
      const next = { ...readSyncConfig() };
      if (typeof body.corpId === 'string') next.corpId = body.corpId.trim();
      // 带掩码的传入值表示「没改」，保留原 Secret
      if (typeof body.secret === 'string' && body.secret.trim() && !body.secret.includes('••')) {
        next.secret = body.secret.trim();
      }
      if (body.intervalSec !== undefined && Number.isFinite(Number(body.intervalSec))) {
        next.intervalSec = Math.max(30, Math.min(3600, Number(body.intervalSec)));
      }
      if (typeof body.egressIp === 'string') next.egressIp = body.egressIp.trim();
      next.workbenchPort = workerPort?.() || Number(next.workbenchPort) || 3083;
      if (!next.corpId || !next.secret) throw new RequestError(400, '企业 ID 与 Secret 都要填');
      writeSyncConfig(next);
      const restarted = await restartSyncDaemon();
      return reply(200, { ...payload(load()), config: configView(), restarted });
    }
    if (body.action === 'test-config') {
      const current = readSyncConfig();
      const corpId = typeof body.corpId === 'string' && body.corpId.trim() ? body.corpId.trim() : current.corpId;
      const secret = typeof body.secret === 'string' && body.secret.trim() && !body.secret.includes('••')
        ? body.secret.trim()
        : current.secret;
      const probe = await probeWecom({ corpId, secret }, { fetchImpl, workerHome });
      return reply(200, { probe });
    }
    if (body.action === 'sync-now') {
      // 手动确认同步器在跑；插件启动时已自动拉起，这里是兜底
      const status = await ensureSyncDaemon();
      return reply(200, { ...payload(load()), syncStatus: status });
    }
  }
  return { routes, handleAction, status };
}
