import { disabledCollector, normalInterval } from '../collector/protocol.mjs';
import { reply } from './http.mjs';

export function createCollectorRoutes() {
  const disabled = () => reply(409, disabledCollector);
  const gone = () => reply(410, disabledCollector);
  async function deviceRoute(request) {
    if (request.method === 'GET') return gone();
    const body = await request.json().catch(() => null);
    if (body?.action !== 'policy') return disabled();
    return reply(200, { ...disabledCollector, interval: normalInterval, enabled: false, backfill: false,
      circuitOpen: true, circuitScope: 'company', circuitReason: disabledCollector.error,
      ...(body.circuitOpen === true && { circuitAcknowledged: true }) });
  }
  async function browserRoute(request) {
    const params = new URL(request.url).searchParams;
    if (params.has('installer') || params.has('download')) return gone();
    const body = request.method === 'POST' && await request.json().catch(() => null);
    return ['download', 'prepare-install', 'release'].includes(body?.action) ? gone() : disabled();
  }
  return { disabled, deviceRoute, browserRoute };
}
