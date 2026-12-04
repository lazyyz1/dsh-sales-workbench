import { createWeComSync } from '../wecom-sync.mjs';

export function createWeComApiSync({ readConfig, discoverMembers, listLeads, ingestNewCustomer, applyLifecycle, storage,
  fetchImpl, logger, now, enabled }) {
  const states = storage.doc('wecom-api-sync');
  let current, inFlight, lastPoll, errorCode, due = 0;
  let active = false;
  function health() {
    const config = readConfig();
    const configured = /^ww[A-Za-z0-9]+$/.test(config.corpId || '') &&
      typeof config.secret === 'string' && config.secret.length >= 20;
    const allowed = enabled();
    const running = active && allowed && configured;
    const status = !allowed ? 'disabled' : !configured ? 'unconfigured' : running ? 'running' : 'stopped';
    return { mode: 'core', status, running, configured,
      polling: Boolean(inFlight), lastPoll, ...(errorCode && { errorCode }) };
  }
  async function poll(force = false) {
    if (inFlight) { await inFlight; return health(); }
    if (!health().running || (!force && now() < due)) return health();
    const config = readConfig();
    const key = JSON.stringify(config);
    if (current?.key !== key) {
      const ensureCurrent = () => {
        if (!active || !enabled() || JSON.stringify(readConfig()) !== key) {
          throw Object.assign(new Error('企微同步配置已变更'), { code: 'WECOM_SYNC_CHANGED' });
        }
      };
      const intakeSince = Number.isFinite(Date.parse(config.intakeSince)) ? config.intakeSince : undefined;
      current = { key, sync: createWeComSync({
        config, fetchImpl, now, intakeSince, strictRemoval: true, recoverSinceOnBaseline: true, listLeads,
        discoverMembers: discoverMembers && ((corpId, members) => { ensureCurrent(); discoverMembers(corpId, members); }),
        ingestNewCustomer(body) { ensureCurrent(); return ingestNewCustomer(body, new Date(now()).toISOString()); },
        applyLifecycle(body) { ensureCurrent(); return applyLifecycle(body, new Date(now()).toISOString()); },
        persistence: {
          load: () => states.get(config.corpId),
          save(state) { ensureCurrent(); states.set(config.corpId, state); },
        },
        log: () => {},
        warn: () => logger.warn?.('[sales-inbox] 企微同步有待重试项目'),
      }) };
    }
    due = now() + Math.max(30, Math.min(3600, Number(config.intervalSec) || 60)) * 1000;
    inFlight = current.sync.tick().then(() => {
      lastPoll = new Date(now()).toISOString();
      errorCode = undefined;
    }, error => {
      errorCode = error.code || 'WECOM_SYNC_FAILED';
      if (errorCode !== 'WECOM_SYNC_CHANGED') logger.warn?.('[sales-inbox] 企微同步失败', errorCode);
    }).finally(() => { inFlight = undefined; });
    await inFlight;
    return health();
  }
  return { state: () => { const id = readConfig().corpId; return typeof id === 'string' && id ? states.get(id) || {} : {}; }, start() { active = true; }, async stop() { active = false; await inFlight; },
    async restart() { await inFlight; due = 0; return health(); },
    ensure: () => poll(true), tick: () => poll(), health };
}
