import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Work Pulse's Sales port. Credentials travel only to the configured loopback/TLS origin. */
export function createSalesBridge({ salesCoreUrl, token, fetchImpl = fetch }) {
  const endpoint = new URL(salesCoreUrl);
  if (endpoint.href !== endpoint.origin + '/' || endpoint.username || endpoint.password ||
      !(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) ||
      !/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) throw new Error('Invalid Sales bridge configuration');
  async function call(action, input = {}, method = 'GET') {
    const url = new URL('/internal/sales/work-pulse-bridge/' + action, endpoint);
    const headers = { authorization: 'Bearer ' + token };
    const options = { headers, method, redirect: 'error', signal: AbortSignal.timeout(30000) };
    if (method === 'GET') {
      for (const [k, v] of Object.entries(input)) if (v != null) url.searchParams.set(k, v);
    } else {
      headers['content-type'] = 'application/json';
      options.body = JSON.stringify(input);
    }
    const response = await fetchImpl(url, options);
    if (!response.ok) throw Object.assign(new Error('Sales bridge ' + action + ' returned ' + response.status), { status: response.status });
    return response.json();
  }
  return {
    capabilities: input => call('capabilities', input),
    readChanges: input => call('changes', input),
    readFacts: input => call('sales-report-context', input),
    readSalesReportContext: input => call('sales-report-context', input),
    applyPlan: input => call('apply-plan', input, 'POST'),
    readDeviceStatus: input => call('device-status', input),
    publishDeviceStatus: input => call('device-status', input, 'POST'),
    async attachDaily(input) {
      const { tenantId, personId, businessDate, reportId, revision, activeSeconds } = input;
      if (!input.commandId && (!reportId || !Number.isSafeInteger(revision))) throw new Error('Missing Sales attachment revision');
      const commandId = input.commandId || createHash('sha256').update(JSON.stringify([tenantId, personId, businessDate, reportId, revision])).digest('hex');
      const result = await call('attach-daily', { tenantId, commandId, personId, businessDate: businessDate ?? input.date,
        fields: input.fields ?? { docUrl: input.docUrl, docTitle: input.docTitle, headlineSummary: input.headlineSummary ?? input.headline,
          activeHours: input.activeHours ?? (activeSeconds == null ? undefined : activeSeconds / 3600) },
        allowLocked: input.allowLocked === true }, 'POST');
      // A verified legacy schema has no attachment step. A pending row still needs a receipt.
      return result.status === 'skipped-no-columns' ? { ...result, ok: true } : result;
    },
  };
}

function verifyBearer(token) {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token || '')) throw new Error('Invalid Work Pulse gateway token');
  const expected = Buffer.from('Bearer ' + token);
  return headers => {
    const actual = Buffer.from(headers.authorization || '');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
}

export function verifyGatewayIdentity(token) {
  const valid = verifyBearer(token);
  return (body, headers) => {
    if (!valid(headers) || typeof body.tenantId !== 'string' || typeof body.personId !== 'string') return null;
    if (body.employmentEpoch !== undefined && !(Number.isSafeInteger(body.employmentEpoch) && body.employmentEpoch >= 0)) return null;
    return { tenantId: body.tenantId, personId: body.personId,
      ...(body.employmentEpoch !== undefined && { employmentEpoch: body.employmentEpoch }) };
  };
}

export function verifyOfficeOffboarding(token, tenantId) {
  const valid = verifyBearer(token);
  return ({ method, path, headers }) => method === 'POST' && path === '/internal/work-pulse/v1/offboard' &&
    !headers.cookie && !headers.origin && !headers['sec-fetch-site'] && valid(headers) ?
    { tenantId, permissions: ['offboard'] } : null;
}

export async function startIntegratedCore({ env = process.env, logger = console, startServer } = {}) {
  const config = env.WORK_PULSE_CONFIG ? JSON.parse(readFileSync(env.WORK_PULSE_CONFIG, 'utf8')) : {};
  if (env.WORK_PULSE_PROXY_TOKEN) config.verifyGatewaySession = verifyGatewayIdentity(env.WORK_PULSE_PROXY_TOKEN);
  const token = env.WORK_PULSE_SALES_BRIDGE_TOKEN;
  if (token && token === env.WORK_PULSE_PROXY_TOKEN) throw new Error('Work Pulse and Sales require distinct credentials');
  const salesBridge = token && createSalesBridge({ token, salesCoreUrl: env.DSH_SALES_CORE_URL || 'http://127.0.0.1:3093' });
  if (salesBridge && !config.tenantId) throw new Error('Binding a Sales bridge requires a tenantId');
  if (salesBridge) config.verifyInternalRequest = verifyOfficeOffboarding(token, config.tenantId);
  startServer ??= (await import('../../plugins/dsh-work-pulse/service/index.mjs')).startWorkPulseServer;
  const server = await startServer({ host: '127.0.0.1', port: Number(env.WORK_PULSE_PORT || 3494),
    dataDir: env.WORK_PULSE_DATA_DIR || '/var/lib/dsh-work-pulse', config, salesBridge, logger });
  if (!salesBridge) return server;
  let flight;
  async function sync() {
    const tenantId = config.tenantId;
    const rows = server.core.store.all(`SELECT person_id personId, device_id deviceId, last_heartbeat_at lastHeartbeatAt,
      paused, l2_enabled l2Enabled, l2_status l2Status FROM wp_devices WHERE tenant_id=? AND revoked_at IS NULL`, tenantId);
    const devices = rows.map(row => ({ ...row, online: Date.parse(row.lastHeartbeatAt) > Date.now() - 300000,
      paused: Boolean(row.paused), l1Enabled: !row.paused, l2Enabled: Boolean(row.l2Enabled) }));
    const results = await Promise.allSettled([salesBridge.publishDeviceStatus({ tenantId, devices }),
      server.core.timelineTasks.sync(tenantId, 'sales')]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  const tick = () => flight ??= sync().catch(error => logger.warn('Work Pulse Sales sync failed', error.status || error.code || error.name))
    .finally(() => { flight = undefined; });
  const timer = setInterval(tick, 60000);
  timer.unref();
  tick();
  return { ...server, async close() { clearInterval(timer); await flight; await server.close(); } };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = await startIntegratedCore();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void server.close());
}
