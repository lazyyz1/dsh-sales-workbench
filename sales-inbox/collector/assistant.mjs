import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createAutomaticCollection, createCollectionLock } from './automatic-collection.mjs';
import { defaultCollectionHours } from './collection-hours.mjs';
import { maxAccountSample } from './account-check.mjs';
import { circuitBreakerThreshold, collectorProtocolVersion, collectorStatuses } from './protocol.mjs';
import { createCollectionSchedule } from './schedule.mjs';
import { stageUpdate } from './update.mjs';
import { httpsOrigin, writeJson } from './device-storage.mjs';
import { pinnedFetch } from './pinned-https.mjs';
import { collectorReleaseKey } from './release-signature.mjs';

const updatePeriod = 60 * 60000;
const pairingPoll = 3000;
const hardRejectCodes = new Set(['ARCHIVE_REJECTED', 'ARCHIVE_START_FAILED', 'ARCHIVE_STAGE_ERROR', 'COLLECTION_TIMEOUT', 'INCOMPATIBLE']);
const classify = {
  'wecom-closed': 'wecom-closed', 'wecom-login': 'wecom-login', 'wrong-account': 'wrong-account',
  'account-confirmation': 'account-confirmation', 'account-identify': 'account-identify',
  'waiting-import': 'waiting-import', 'office-offline': 'offline', 'collector-busy': 'busy', 'manual-busy': 'busy',
  'collector-unavailable': 'incompatible', 'collect-failed': 'collect-failed', 'source-unconfirmed': 'wrong-account',
  'team-session': 'upload-failed', 'upload-failed': 'upload-failed', 'device-revoked': 'revoked',
  'upgrade-required': 'upgrade-required', 'circuit-open': 'circuit-open',
};

export async function loadDevice(root, storage) {
  const file = join(root, 'collector.json');
  if (!existsSync(file)) return storage.read();
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const origin = httpsOrigin(config.origin);
  if (config.pairingCode !== undefined ? typeof config.pairingCode !== 'string' || config.pairingCode.length !== 80 : !config.tls) {
    throw new Error('请重新下载采集助手');
  }
  if (config.tls) pinnedFetch(origin, config.tls);
  if (config.releasePublicKey) collectorReleaseKey(config.releasePublicKey);
  const existing = await storage.read().catch(() => null);
  const reuse = existing && !existing.revoked && existing.origin === origin && existing.pairingCode === config.pairingCode;
  if (reuse && existing.releasePublicKey && existing.releasePublicKey !== config.releasePublicKey) {
    throw new Error('安装包发布公钥发生变化，请重新配对');
  }
  const trust = { tls: config.tls, releasePublicKey: config.releasePublicKey };
  const device = reuse ? { ...existing, ...trust } : { origin, pairingCode: config.pairingCode, ...trust,
    ...(config.pairingCode && config.waitInWorkbench === true && { waitInWorkbench: true }),
    installation: randomUUID(), nonce: randomBytes(32).toString('base64url') };
  await storage.write(device);
  rmSync(file, { force: true });
  return device;
}

export function createCollectorAssistant({ root, archiveHome, device, storage, version, checkClient, checkCollector,
  discoverAccounts, collect, readWeComVersion = async () => '', stopArchive = async () => {}, jitterMs,
  openBrowser, officeCheck = false, fetchImpl, now = Date.now, log = console.warn }) {
  const origin = httpsOrigin(device.origin);
  fetchImpl ??= pinnedFetch(origin, device.tls);
  const releaseKey = device.releasePublicKey && collectorReleaseKey(device.releasePublicKey);
  const endpoint = origin + '/sales/team-api/collector-device';
  const deviceJitter = Number.isFinite(jitterMs) ? jitterMs
    : (parseInt((device.installation || '0').replace(/[^0-9a-f]/gi, '').slice(0, 6) || '0', 16) % 120) * 1000;
  let stopped = false;
  let pairing = false;
  let browserOpened = false;
  let nextUpdate = now();
  let lastPairing = -Infinity;
  let lastOnlineState = device.circuitBreaker?.tripped ? 'circuit-open' : 'waiting-import';
  let pendingRepair = 0;
  let reviewRequired = false;
  let status = device.revoked ? 'revoked' : device.circuitBreaker?.tripped ? 'circuit-open' : device.token ? 'waiting-import' : 'pairing';
  const statusFile = join(root, 'status.json');
  function publish(state, detail) {
    status = state;
    if (!['offline', 'revoked'].includes(state)) lastOnlineState = state;
    const display = state === 'ok' ? pendingRepair ? 'pending-repair' : reviewRequired ? 'review-required' : state : state;
    const [label, defaultGuide, color] = collectorStatuses[display];
    const guide = detail || (state === 'circuit-open' && device.circuitBreaker?.detail
      ? `${defaultGuide}（${device.circuitBreaker.wecomVersion ? '企微 ' + device.circuitBreaker.wecomVersion + '：' : ''}${device.circuitBreaker.detail}）`
      : defaultGuide);
    const pairingId = state !== 'revoked' && (device.pairingId || device.token?.split('.')[0]);
    writeJson(statusFile, { state, label, guide, color, origin, at: now(), pendingRepair, reviewRequired,
      ...(device.circuitBreaker?.tripped && { circuitBreaker: device.circuitBreaker }),
      ...(pairingId ? { pairingId } : {}) });
  }
  publish(status);

  async function api(path = '', body, timeout = 10000) {
    if (stopped || device.revoked) throw Object.assign(new Error('采集助手已停止'), { status: 401, code: 'DEVICE_REVOKED' });
    const response = await fetchImpl(endpoint + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { origin, ...(body ? { 'content-type': 'application/json' } : {}),
        ...(device.token ? { authorization: 'Bearer ' + device.token } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.ok) return response;
    const problem = await response.json().catch(() => ({}));
    if (device.token && [401, 403].includes(response.status) && problem?.code === 'DEVICE_REVOKED') {
      device.revoked = true;
      delete device.token;
      publish('revoked');
      await storage.write(device);
    }
    throw Object.assign(new Error(problem?.error || '工作台没有接受请求'), { status: response.status, code: problem?.code });
  }
  const post = async (action, body, timeout) => (await api('', { action, collectorProtocolVersion, ...body }, timeout)).json();

  function unavailable(error) {
    if (device.revoked || error.status === 410) publish('revoked');
    else if (error.code === 'COLLECTOR_UPGRADE_REQUIRED') publish('upgrade-required');
    else if (!error.status || error.status >= 500) publish('offline');
    else publish('upload-failed');
  }

  async function pair() {
    if (pairing || now() - lastPairing < pairingPoll) return;
    pairing = true;
    lastPairing = now();
    try {
      if (!device.pairingId) {
        const { id } = await post('begin', { code: device.pairingCode, nonce: device.nonce, name: device.name });
        device.pairingId = id;
        await storage.write(device);
      }
      if (!browserOpened && !device.waitInWorkbench) {
        openBrowser(origin + '/sales/team?collectorPair=' + encodeURIComponent(device.pairingId));
        browserOpened = true;
      }
      const result = await post('claim', { id: device.pairingId, nonce: device.nonce });
      if (result.token) {
        device.token = result.token;
        delete device.pairingCode;
        delete device.nonce;
        delete device.pairingId;
        await storage.write(device);
        publish('busy');
      } else publish('pairing');
    } catch (error) {
      if (error.status === 410) {
        if (device.pairingCode) device.revoked = true;
        else {
          delete device.pairingId;
          browserOpened = false;
        }
        await storage.write(device);
      }
      if (error.status === 410 && !device.revoked) publish('pairing');
      else unavailable(error);
    } finally { pairing = false; }
  }

  async function report(state, { uploaded = 0, pendingClaim = 0, pendingRepair: repair, needsReview, evidenceCutoffAt, circuitBreaker, wecomVersion } = {}) {
    if (device.revoked || stopped) return;
    pendingRepair = repair ?? pendingRepair;
    if (state === 'ok') reviewRequired = Boolean(needsReview);
    publish(state);
    try {
      await post('report', {
        state, uploaded, pendingClaim, reviewRequired, pendingRepair, evidenceCutoffAt,
        ...(circuitBreaker && { circuitBreaker }),
        ...(wecomVersion && { wecomVersion }),
      });
    } catch (error) {
      if (state === 'ok' && ['VERIFICATION_EXPIRED', 'SOURCE_UNCONFIRMED'].includes(error.code)) throw error;
      unavailable(error);
    }
  }

  async function tripCircuit(reason, detail, wecomVersion = '') {
    try { await stopArchive(); } catch {}
    const breaker = {
      tripped: true,
      reason,
      detail: String(detail || '企业微信版本更新或本机采集接口拒绝').slice(0, 240),
      wecomVersion: String(wecomVersion || '').slice(0, 64),
      previousVersion: String(device.lastWeComVersion || '').slice(0, 64),
      trippedAt: now(),
    };
    device.circuitBreaker = breaker;
    device.consecutiveCollectFailures = 0;
    await storage.write(device).catch(() => {});
    await report('circuit-open', { circuitBreaker: breaker, wecomVersion: breaker.wecomVersion });
    return breaker;
  }

  async function guardedCollect(sourceRoot) {
    if (device.circuitBreaker?.tripped) {
      throw Object.assign(new Error('安全熔断已触发'), { collectionReason: 'circuit-open', code: 'CIRCUIT_OPEN' });
    }
    const currentVersion = String(await readWeComVersion().catch(() => '') || '').trim();
    const versionChanged = Boolean(currentVersion && device.lastWeComVersion && currentVersion !== device.lastWeComVersion);
    try {
      const result = await collect(sourceRoot);
      if (currentVersion && currentVersion !== device.lastWeComVersion) {
        device.lastWeComVersion = currentVersion;
      }
      device.consecutiveCollectFailures = 0;
      await storage.write(device).catch(() => {});
      return result;
    } catch (error) {
      const hardReject = hardRejectCodes.has(error?.code) ||
        /不兼容|拒绝|refused|401|403|404|500|502|503|version|decrypt|key/i.test(String(error?.message || ''));
      device.consecutiveCollectFailures = (device.consecutiveCollectFailures || 0) + 1;
      await storage.write(device).catch(() => {});
      if (versionChanged || hardReject || device.consecutiveCollectFailures >= circuitBreakerThreshold) {
        const reason = versionChanged ? 'wecom-version-changed'
          : hardReject ? 'archive-rejected' : 'repeated-collect-failure';
        const detail = versionChanged
          ? `检测到企微版本由 ${device.lastWeComVersion} 变更为 ${currentVersion} 且采集失败：${error?.message || error?.code || ''}`
          : String(error?.message || error?.code || '本机采集连续失败');
        await tripCircuit(reason, detail, currentVersion);
        throw Object.assign(new Error(detail), { collectionReason: 'circuit-open', code: 'CIRCUIT_OPEN' });
      }
      throw error;
    } finally {
      try { await stopArchive(); } catch {}
    }
  }

  const automatic = createAutomaticCollection({
    archiveHome, stateFile: join(root, 'checkpoint.json'),
    config: { enabled: true, workHours: defaultCollectionHours },
    lock: createCollectionLock(),
    desktop: {
      installation: device.installation,
      async verify(_session, source, archiveCutoffAt) {
        const customers = source.userId || !source.fingerprint || !source.hasName ? [] :
          [...new Set(source.conversations.flatMap(row => row.participantId && row.name ? [row.name] : []))].slice(0, maxAccountSample);
        return post('verify', { source: source.key, observed: { name: source.hasName ? source.label : '',
          userId: source.userId, organization: source.organization, fingerprint: source.fingerprint, customers,
          corpId: source.corpId, deviceSource: source.key },
          ...(Number.isFinite(archiveCutoffAt) && { archiveCutoffAt }) });
      },
    },
    sessionFor: () => ({
      isCurrent: () => Boolean(device.token && !device.revoked && !stopped),
      onboard: payload => post('onboard', { payload }),
      report: result => {
        if (result.reason === 'circuit-open' || device.circuitBreaker?.tripped) return;
        return report(result.outcome === 'success' ? 'ok' : classify[result.reason] || 'incompatible', {
          ...result, pendingRepair: result.outcome === 'success' || result.pendingRepair ? result.pendingRepair : undefined,
          wecomVersion: device.lastWeComVersion || undefined,
        });
      },
    }),
    checkOffice: async () => !officeCheck || (await fetchImpl(origin + '/sales/team', {
      method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(4000),
    })).ok,
    checkClient, checkCollector, discoverAccounts, collect: guardedCollect, now, log,
  });

  let stageReady = false;
  let checkingUpdate = false;
  async function policy() {
    const result = await post('policy', {
      ...(device.lastWeComVersion && { wecomVersion: device.lastWeComVersion }),
      ...(device.circuitBreaker?.tripped && { circuitOpen: true }),
    }, 4000);
    if (result?.circuitResetAt && device.circuitBreaker?.tripped && result.circuitResetAt > device.circuitBreaker.trippedAt) {
      delete device.circuitBreaker;
      device.consecutiveCollectFailures = 0;
      await storage.write(device).catch(() => {});
      publish('waiting-import');
    } else if (result?.circuitOpen) {
      publish('circuit-open', result.circuitReason || '公司管理员或系统已触发全局安全熔断，已暂停采集以防封号。');
    } else if (status === 'offline') {
      publish(lastOnlineState);
    }
    return device.revoked ? null : result;
  }
  const schedule = createCollectionSchedule({
    policy,
    jitterMs: deviceJitter,
    isCircuitOpen: () => Boolean(device.circuitBreaker?.tripped),
    getState: () => device.scheduleState,
    setState: next => {
      device.scheduleState = next;
      void storage.write(device).catch(() => {});
    },
    async collect(policy, manual) {
      if (policy.circuitOpen || device.circuitBreaker?.tripped) {
        publish('circuit-open', policy.circuitReason);
        return { outcome: 'circuit-open', reason: 'circuit-open' };
      }
      if (policy.backfill) {
        await report('busy');
        const outcome = await automatic.tick(manual ? 'manual' : 'automatic');
        if (device.circuitBreaker?.tripped || outcome?.reason === 'circuit-open') {
          return { outcome: 'circuit-open', reason: 'circuit-open' };
        }
        return outcome;
      } else {
        await report(policy.code === 'COLLECTOR_UPGRADE_REQUIRED' ? 'upgrade-required' : 'waiting-import');
        return { outcome: 'skipped', reason: 'waiting-import' };
      }
    },
    unavailable, now,
  });

  async function update() {
    if (!device.token || checkingUpdate || stageReady || now() < nextUpdate || device.revoked) return;
    checkingUpdate = true;
    nextUpdate = now() + updatePeriod;
    try {
      const { release } = await (await api('?version=' + encodeURIComponent(version))).json();
      const failedFile = join(root, 'update-failed.json');
      const failed = existsSync(failedFile) ? JSON.parse(readFileSync(failedFile, 'utf8')) : null;
      if (release && failed?.version === release.version && now() - failed.at < 24 * updatePeriod) return;
      stageReady = await stageUpdate({ root, version, release, releaseKey,
        download: version => api('?release=' + encodeURIComponent(version), undefined, 120000) });
    } catch (error) { log('采集助手暂未更新', error.code || error.name); }
    finally { checkingUpdate = false; }
  }

  return {
    async tick(manual = false) {
      if (device.revoked || stopped) return;
      if (!device.token) return pair();
      await schedule.run(manual);
      return undefined;
    },
    update,
    async heartbeat() {
      if (!device.token || device.revoked || stopped) return;
      try { await policy(); }
      catch (error) { unavailable(error); }
    },
    get nextDue() { return device.token && !device.revoked ? schedule.nextDue : Infinity; },
    get updateReady() { return stageReady; },
    get status() { return status; },
    stop() { stopped = true; },
  };
}
