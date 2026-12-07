import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createAutomaticCollection, createCollectionLock } from './automatic-collection.mjs';
import { defaultCollectionHours } from './collection-hours.mjs';
import { maxAccountSample } from './account-check.mjs';
import { circuitBreakerThreshold, collectorDeviceProtocolVersion, collectorGuide, collectorStatuses } from './protocol.mjs';
import { createCollectionSchedule } from './schedule.mjs';
import { stageUpdate } from './update.mjs';
import { httpsOrigin, writeJson } from './device-storage.mjs';
import { pinnedFetch } from './pinned-https.mjs';
import { collectorReleaseKey } from './release-signature.mjs';

const updatePeriod = 60 * 60000;
const pairingPoll = 3000;
const hardFailureReason = error => {
  if (error?.code === 'INCOMPATIBLE') return 'incompatible';
  if (error?.code === 'ARCHIVE_REJECTED') return 'archive-rejected';
  return '';
};
const classify = {
  'wecom-closed': 'wecom-closed', 'wecom-login': 'wecom-login', 'wrong-account': 'wrong-account',
  'account-confirmation': 'account-confirmation', 'account-identify': 'account-identify',
  'waiting-import': 'waiting-import', 'office-offline': 'offline', 'collector-busy': 'busy', 'manual-busy': 'busy',
  'collector-unavailable': 'incompatible', 'collect-failed': 'collect-failed', 'source-unconfirmed': 'wrong-account',
  'team-session': 'upload-failed', 'upload-failed': 'upload-failed', 'device-revoked': 'revoked',
  'upgrade-required': 'upgrade-required', 'circuit-open': 'circuit-open',
  'pending-repair': 'pending-repair', 'archive-start-failed': 'archive-start-failed',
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
  let collectorDisabled = false;
  let serverCircuitOpen = false;
  let circuitBreakerEnabled = true;
  let approvedWeComVersions = new Set();
  let policyRequest;
  let recoverIdle = true;
  let collecting = false;
  let manualRunId;
  let circuitReport;
  let pairing = false;
  let browserOpened = false;
  let nextUpdate = now();
  let lastPairing = -Infinity;
  let lastOnlineState = device.circuitBreaker?.tripped ? 'circuit-open' : 'waiting-import';
  let lastOnlineDetail;
  let pendingRepair = 0;
  let reviewRequired = false;
  let status = device.revoked ? 'revoked' : device.circuitBreaker?.tripped ? 'circuit-open' : device.token ? 'waiting-import' : 'pairing';
  const statusFile = join(root, 'status.json');
  function publish(state, detail) {
    status = state;
    if (!['offline', 'revoked'].includes(state)) {
      lastOnlineState = state;
      lastOnlineDetail = detail;
    }
    const display = state === 'ok' ? pendingRepair ? 'pending-repair' : reviewRequired ? 'review-required' : state : state;
    const [label, defaultGuide, color] = collectorStatuses[display];
    const guide = state === 'archive-start-failed' ? collectorGuide(state, detail) : detail || (state === 'circuit-open' && device.circuitBreaker?.detail
      ? `${defaultGuide}（${device.circuitBreaker.wecomVersion ? '企微 ' + device.circuitBreaker.wecomVersion + '：' : ''}${device.circuitBreaker.detail}）`
      : defaultGuide);
    const pairingId = state !== 'revoked' && (device.pairingId || device.token?.split('.')[0]);
    writeJson(statusFile, { state, label, guide, color, origin, at: now(), pendingRepair, reviewRequired,
      ...(state === 'archive-start-failed' && detail && { detail }),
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
  const post = async (action, body, timeout) =>
    (await api('', { action, collectorProtocolVersion: collectorDeviceProtocolVersion, ...body }, timeout)).json();

  function unavailable(error) {
    if (device.revoked || error.status === 410) publish('revoked');
    else if (error.code === 'COLLECTOR_UPGRADE_REQUIRED') publish('upgrade-required');
    else if (isCircuitOpen()) publish('circuit-open');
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
        publish('waiting-import');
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

  async function report(state, { uploaded = 0, pendingClaim = 0, pendingRepair: repair, needsReview, evidenceCutoffAt,
    firstBackfill, circuitBreaker, wecomVersion, detail, manualRunId: runId = manualRunId } = {}) {
    if (device.revoked || stopped) return;
    pendingRepair = repair ?? pendingRepair;
    if (state === 'ok' || firstBackfill) reviewRequired = Boolean(needsReview);
    if (state !== 'ok') publish(state, detail);
    try {
      const receipt = await post('report', {
        state, uploaded, pendingClaim, reviewRequired, pendingRepair, evidenceCutoffAt, firstBackfill,
        ...(runId !== undefined && { manualRunId: runId }),
        ...(state === 'archive-start-failed' && detail && { detail }),
        ...(circuitBreaker && { circuitBreaker }),
        ...(wecomVersion && { wecomVersion }),
      });
      if (state === 'ok' && receipt?.ok) publish(receipt.circuitOpen ? 'circuit-open' : state);
      return receipt;
    } catch (error) {
      if (collecting && state !== 'busy') recoverIdle = true;
      if (state === 'ok' || firstBackfill) { unavailable(error); throw error; }
      unavailable(error);
    }
  }

  const isCircuitOpen = () => serverCircuitOpen || Boolean(device.circuitBreaker?.tripped);
  const circuitError = detail => Object.assign(new Error(detail || '安全熔断已触发'), { collectionReason: 'circuit-open', code: 'CIRCUIT_OPEN' });
  async function stopReading() {
    try { await stopArchive(); }
    catch (error) { log('采集组件未能退出', error.code || error.name); }
  }

  async function reportCircuit() {
    const breaker = device.circuitBreaker;
    if (collectorDisabled || !breaker?.tripped || breaker.reported === true) return;
    if (!circuitReport) {
      circuitReport = (async () => {
        const receipt = await report('circuit-open', {
          circuitBreaker: { ...breaker, resetSeq: breaker.resetSeq ?? device.deviceCircuitResetSeq ?? 0 },
          wecomVersion: breaker.wecomVersion,
        });
        if (receipt?.ok && device.circuitBreaker === breaker) {
          breaker.reported = true;
          await storage.write(device);
        }
        return receipt;
      })().finally(() => { circuitReport = undefined; });
    }
    return circuitReport;
  }

  async function tripCircuit(reason, detail, wecomVersion = '') {
    const breaker = {
      tripped: true,
      reported: false,
      resetSeq: device.deviceCircuitResetSeq ?? 0,
      reason,
      detail: String(detail || '企业微信版本更新或本机采集接口拒绝').slice(0, 240),
      wecomVersion: String(wecomVersion || '').slice(0, 64),
      previousVersion: String(device.lastWeComVersion || '').slice(0, 64),
      trippedAt: now(),
    };
    device.circuitBreaker = breaker;
    device.consecutiveCollectFailures = 0;
    publish('circuit-open');
    await Promise.all([storage.write(device), stopReading()]);
    await reportCircuit();
    return breaker;
  }

  async function checkArchiveVersion() {
    if (isCircuitOpen()) throw circuitError();
    const currentVersion = String(await readWeComVersion().catch(() => '') || '').trim();
    if (isCircuitOpen()) throw circuitError();
    if (circuitBreakerEnabled && currentVersion && device.lastWeComVersion && currentVersion !== device.lastWeComVersion) {
      if (approvedWeComVersions.has(currentVersion)) {
        device.lastWeComVersion = currentVersion;
        await storage.write(device).catch(() => {});
        return currentVersion;
      }
      const detail = `检测到企微版本由 ${device.lastWeComVersion} 变更为 ${currentVersion}`;
      await tripCircuit('wecom-version-changed', detail, currentVersion);
      throw circuitError(detail);
    }
    return currentVersion;
  }

  async function recordArchiveFailure(error, currentVersion) {
    if (isCircuitOpen()) throw circuitError();
    if (['ARCHIVE_START_FAILED', 'ARCHIVE_PORT_IN_USE', 'ARCHIVE_LOOPBACK_BLOCKED'].includes(error?.code)) {
      throw Object.assign(error, { collectionReason: 'archive-start-failed' });
    }
    if (!circuitBreakerEnabled || error?.code === 'COLLECTOR_BUSY') throw error;
    const reason = hardFailureReason(error);
    device.consecutiveCollectFailures = (device.consecutiveCollectFailures || 0) + 1;
    if (reason || device.consecutiveCollectFailures >= circuitBreakerThreshold) {
      const detail = String(error?.message || error?.code || '本机采集连续失败');
      await tripCircuit(reason || 'repeated-collect-failure', detail, currentVersion);
      throw circuitError(detail);
    }
    await storage.write(device);
    throw error;
  }

  async function guardedCollect(sourceRoot) {
    const currentVersion = await checkArchiveVersion();
    try {
      const result = await collect(sourceRoot);
      if (isCircuitOpen()) throw circuitError();
      if (currentVersion && currentVersion !== device.lastWeComVersion) {
        device.lastWeComVersion = currentVersion;
      }
      device.consecutiveCollectFailures = 0;
      await storage.write(device).catch(() => {});
      return result;
    } catch (error) {
      await recordArchiveFailure(error, currentVersion);
    } finally {
      await stopReading();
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
        if (result.reason === 'circuit-open' || isCircuitOpen()) return;
        return report(result.outcome === 'success' ? 'ok' : classify[result.reason] || 'incompatible', {
          ...result, pendingRepair: result.outcome === 'success' || result.pendingRepair ? result.pendingRepair : undefined,
          wecomVersion: device.lastWeComVersion || undefined,
        });
      },
    }),
    checkOffice: async () => !officeCheck || (await fetchImpl(origin + '/sales/team', {
      method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(4000),
    })).ok,
    checkClient,
    async checkCollector() {
      const currentVersion = await checkArchiveVersion();
      try { return await checkCollector(); }
      catch (error) { return recordArchiveFailure(error, currentVersion); }
    },
    discoverAccounts, collect: guardedCollect, now, log,
  });

  let stageReady = false;
  let checkingUpdate = false;
  async function applyCircuitPolicy(result) {
    circuitBreakerEnabled = result.circuitBreakerEnabled ?? circuitBreakerEnabled;
    if (Array.isArray(result.approvedWeComVersions)) {
      approvedWeComVersions = new Set(result.approvedWeComVersions.filter(v => typeof v === 'string' && v.trim()));
    }
    serverCircuitOpen = result.circuitOpen === true;
    if (serverCircuitOpen) await stopReading();
    const breaker = device.circuitBreaker;
    const resetSeq = result.deviceCircuitResetSeq ?? result.circuitResetSeq;
    const resetAt = result.deviceCircuitResetAt ?? result.circuitResetAt;
    const baseline = breaker?.resetSeq ?? device.deviceCircuitResetSeq ?? device.circuitResetSeq;
    const reset = breaker?.tripped && (Number.isSafeInteger(resetSeq) && Number.isSafeInteger(baseline)
      ? resetSeq > baseline : !serverCircuitOpen && resetAt > breaker.trippedAt);
    if (reset) {
      if (breaker.reason === 'wecom-version-changed' && breaker.wecomVersion) device.lastWeComVersion = breaker.wecomVersion;
      delete device.circuitBreaker;
      device.consecutiveCollectFailures = 0;
    }
    if (reset || Number.isSafeInteger(resetSeq) && resetSeq !== device.deviceCircuitResetSeq) {
      if (Number.isSafeInteger(resetSeq)) device.deviceCircuitResetSeq = resetSeq;
      await storage.write(device);
    }
    if (isCircuitOpen()) publish('circuit-open', result.circuitReason);
    else if (reset || status === 'circuit-open') publish('waiting-import');
    else if (status === 'offline') publish(lastOnlineState, lastOnlineDetail);
  }

  async function fetchPolicy() {
    const recovering = recoverIdle && !collecting && !isCircuitOpen();
    const result = await post('policy', {
      supportsFirstImportReview: true,
      ...(recovering && { recoverIdle: true }),
      ...(device.lastWeComVersion && { wecomVersion: device.lastWeComVersion }),
      ...(device.circuitBreaker?.tripped && { circuitOpen: true }),
    }, 4000);
    if (recovering) recoverIdle = false;
    collectorDisabled = result?.enabled === false;
    await applyCircuitPolicy(result);
    if (collectorDisabled) return result;
    const receipt = await reportCircuit();
    if (typeof receipt?.circuitOpen === 'boolean') await applyCircuitPolicy(receipt);
    return device.revoked ? null : result;
  }
  function policy() {
    policyRequest ??= fetchPolicy().finally(() => { policyRequest = undefined; });
    return policyRequest;
  }
  const schedule = createCollectionSchedule({
    async policy() {
      const settings = await policy();
      // If the server committed a final before the connection broke, it may already be
      // organising. Acknowledge that final locally even while scans are suspended.
      if (settings?.firstState && !isCircuitOpen()) {
        const replay = await automatic.replay();
        if (replay?.reason === 'upload-failed') return null;
      }
      return settings;
    },
    jitterMs: deviceJitter,
    isCircuitOpen,
    getState: () => device.scheduleState,
    setState: next => {
      device.scheduleState = next;
      return storage.write(device);
    },
    async collect(policy, manual) {
      if (isCircuitOpen()) {
        publish('circuit-open', policy.circuitReason);
        return { outcome: 'circuit-open', reason: 'circuit-open' };
      }
      if (policy.backfill) {
        collecting = true;
        manualRunId = policy.manualRunId ?? null;
        try {
          await report('busy');
          const outcome = await automatic.tick(manual ? 'manual' : 'automatic', policy);
          if (isCircuitOpen() || outcome?.reason === 'circuit-open') {
            return { outcome: 'circuit-open', reason: 'circuit-open' };
          }
          if (outcome?.reason === 'upload-failed' && lastOnlineState === 'busy') await report('upload-failed');
          return outcome;
        } catch (error) {
          if (!isCircuitOpen() && !device.revoked && lastOnlineState === 'busy') {
            recoverIdle = true;
            const code = /^[A-Z][A-Z0-9_]{0,48}$/.test(error?.code) ? '（' + error.code + '）' : '';
            const receipt = await report('archive-start-failed', { detail: '本轮采集意外中断' + code + '，采集助手将自动重试。' });
            if (receipt?.ok) recoverIdle = false;
          }
          throw error;
        } finally {
          collecting = false;
          manualRunId = undefined;
        }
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
