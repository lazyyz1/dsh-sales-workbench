import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RequestError } from './core/request-error.mjs';
import {
  collectorDeviceProtocolVersion,
  collectorGuide,
  collectorStatuses,
  globalCircuitTripDevices,
  isNewerVersion,
  maxApprovedWeComVersions,
  maxPackageBytes,
  normalFreshness,
  normalInterval,
  normalizeWeComVersion,
  packageHashPattern,
  urgentFreshness,
  urgentInterval,
  versionPattern,
} from './collector/protocol.mjs';
import { addCollectorConfig, appendZipEntries, collectorPackageVersion } from './collector/zip.mjs';
import { wecomBindingStatus, wecomMismatchMessage } from './people.mjs';
import { windowsInstaller } from './setup/staff-installer.mjs';
import { rateLimit } from './core/trusted-web.mjs';
import { revokeDevice } from './core/revocation.mjs';
import { collectorReleaseKey, verifyRelease } from './collector/release-signature.mjs';
import { projectionValue } from './store/projection.mjs';

const pairingLifetime = 15 * 60000;
const manualCollectionLifetime = 3 * 60000;
const manualCollectionRunLifetime = 15 * 60000;
const staleBusyMs = 2 * 60_000;
const keyPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[a-f0-9-]{36}$/;
const sourcePattern = /^[a-f0-9]{64}$/;
// Pure WeCom version changes stay single-device canary checks; only real incompatibility/rejection escalates globally.
const highConfidenceTrips = new Set(['archive-rejected', 'incompatible']);
const random = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const equal = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
const reply = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });

export function createCollectorDevices({ storage, directory, tenant, corpId, publicOrigin, publicTls = () => undefined,
  releaseDir, releasePublicKey, firstBackfill, approvedWeComVersions: configuredApprovedVersions = () => [],
  requireSigned = false, now = Date.now }) {
  const releaseKey = releasePublicKey && collectorReleaseKey(releasePublicKey);
  const records = storage.doc('collector-devices');
  const anonymous = storage.doc('collector-anonymous-pairing');
  const circuitStore = storage.doc('collector-circuit-breaker');
  const globalBreakerFor = tenantKey => tenantKey ? (circuitStore.get(tenantKey) || null) : null;
  const approvedVersionsFor = tenantKey => {
    const configured = Array.isArray(configuredApprovedVersions?.()) ? configuredApprovedVersions() : [];
    const stored = tenantKey ? (globalBreakerFor(tenantKey)?.approvedWeComVersions || []) : [];
    return [...new Set([...configured, ...stored].map(normalizeWeComVersion).filter(Boolean))].slice(-maxApprovedWeComVersions);
  };
  const isApprovedWeComVersion = (tenantKey, version) => {
    const normalized = normalizeWeComVersion(version);
    return Boolean(normalized && approvedVersionsFor(tenantKey).includes(normalized));
  };
  function approveWeComVersionInternal(tenantKey, rawVersion, at, { approvedBy, clearTripped = true, retryOnline = false } = {}) {
    const version = normalizeWeComVersion(rawVersion);
    if (!tenantKey || !version) return { approved: false, version: '', clearedDeviceIds: [], retryQueuedCount: 0 };
    const existing = globalBreakerFor(tenantKey);
    const prevList = Array.isArray(existing?.approvedWeComVersions)
      ? existing.approvedWeComVersions.map(normalizeWeComVersion).filter(Boolean)
      : [];
    const nextList = [...prevList.filter(item => item !== version), version].slice(-maxApprovedWeComVersions);
    let seq = existing?.resetSerial || 0;
    const clearedDeviceIds = [];
    let retryQueuedCount = 0;
    if (clearTripped) {
      for (const [deviceId, row] of records.entries()) {
        if (row.tenant !== tenantKey || !current(row)) continue;
        if (!row.circuitBreaker?.tripped || row.circuitBreaker.reason !== 'wecom-version-changed') continue;
        const trippedVersion = normalizeWeComVersion(row.circuitBreaker.wecomVersion || row.wecomVersion);
        if (trippedVersion !== version) continue;
        seq = Math.max(seq, row.circuitResetSeq || 0) + 1;
        let manualCollection = row.manualCollection;
        if (retryOnline && !existing?.tripped && row.signingKey && !deviceOffline(row)) {
          manualCollection = manualSyncRequested(row)
            ? row.manualCollection
            : { id: randomUUID(), expiresAt: at + manualCollectionLifetime };
          retryQueuedCount++;
        }
        records.set(deviceId, {
          ...row,
          circuitBreaker: undefined,
          circuitResetAt: at,
          ...(approvedBy && { circuitResetBy: approvedBy }),
          circuitResetSeq: seq,
          wecomVersion: version,
          state: row.state === 'circuit-open' ? 'waiting-import' : row.state,
          manualCollection,
        });
        clearedDeviceIds.push(deviceId);
      }
    }
    const listChanged = prevList.length !== nextList.length || prevList.some((item, idx) => item !== nextList[idx]);
    if (listChanged || clearedDeviceIds.length > 0) {
      circuitStore.set(tenantKey, {
        ...existing,
        approvedWeComVersions: nextList,
        ...(clearedDeviceIds.length > 0 && { resetSerial: seq }),
      });
    }
    return { approved: true, version, approvedWeComVersions: approvedVersionsFor(tenantKey), clearedDeviceIds, retryQueuedCount };
  }
  function revokeApprovedWeComVersion(tenantKey, rawVersion) {
    const version = normalizeWeComVersion(rawVersion);
    if (!tenantKey || !version) return;
    const existing = globalBreakerFor(tenantKey);
    const prevList = Array.isArray(existing?.approvedWeComVersions) ? existing.approvedWeComVersions : [];
    if (!prevList.includes(version)) return;
    circuitStore.set(tenantKey, { ...existing, approvedWeComVersions: prevList.filter(item => item !== version) });
  }
  const cleanCircuit = (raw, wecomVersion, at, globalResetSeq) => ({
    id: randomUUID(),
    tripped: true,
    reason: typeof raw?.reason === 'string' ? raw.reason.slice(0, 64) : 'unknown',
    detail: String(raw?.detail || '本机采集触发安全熔断').slice(0, 240),
    wecomVersion: String(raw?.wecomVersion || wecomVersion || '').slice(0, 64),
    previousVersion: String(raw?.previousVersion || '').slice(0, 64),
    trippedAt: at,
    globalResetSeq,
  });
  if (!storage.readOnly) storage.transaction(() => {
    for (const [id, row] of records.entries()) {
      if (!row.anonymous || row.personId || row.signingKey) continue;
      if (row.expiresAt > now()) anonymous.set(id, row);
      records.delete(id);
    }
  });
  const anonymousAllowed = rateLimit(now, { limit: 16, capacity: 512, duration: 60000 });
  const names = storage.doc('collector-member-names');
  const installKey = randomBytes(32);
  const installCode = id => id + '.' + createHmac('sha256', installKey).update(id).digest('base64url');
  const installerUrl = id => '/sales/team-api/collector?installer=' + encodeURIComponent(id);
  const nameKey = row => JSON.stringify([row.personId, row.corpId, row.userId]);
  function identityFor(person, userId) {
    if (!person) throw new RequestError(409, '请先使用员工身份登录');
    const accounts = person.wecomAccounts ?? [{ corpId: person.wecom_corp_id, userId: person.wecom_user_id,
      primary: true, bindingStatus: wecomBindingStatus(person) }];
    const selected = accounts.find(account => (!corpId() || account.corpId === corpId()) &&
      (userId == null ? account.primary : account.userId === userId));
    if (!selected?.userId) throw new RequestError(409, userId == null ? '请先绑定企业微信' : '请选择自己名下有效的企业微信账号');
    if (selected.bindingStatus === 'mismatch') throw new RequestError(409, wecomMismatchMessage);
    return { personId: person.id, tenant: person.feishu_tenant, corpId: selected.corpId, userId: selected.userId };
  }
  function current(row) {
    if (!row || row.revokedAt != null) return false;
    const person = directory?.get(row.personId);
    const ownsAccount = person?.wecomAccounts ? person.wecomAccounts.some(account => account.corpId === row.corpId && account.userId === row.userId)
      : person?.wecom_corp_id === row.corpId && person?.wecom_user_id === row.userId;
    return Boolean(row.tenant === tenant() && person?.status === 'active' && person.feishu_tenant === row.tenant &&
      (!corpId() || row.corpId === corpId()) && ownsAccount);
  }

  function issue(person, installSession, userId) {
    return storage.transaction(() => {
      const selection = identityFor(person, userId);
      for (const [id, row] of records.entries()) {
        if (row.pairedAt == null && !row.signingKey && (row.expiresAt <= now() ||
          installSession && row.installSession === installSession && row.personId === person.id &&
            row.corpId === selection.corpId && row.userId === selection.userId)) records.delete(id);
      }
      const id = randomUUID();
      const code = installSession ? installCode(id) : id + '.' + random();
      const row = { ...selection, expiresAt: now() + pairingLifetime, code: hash(code),
        ...(installSession && { installSession }) };
      if (!row.corpId || !row.userId || !current(row)) throw new RequestError(409, '请先绑定企业微信');
      records.set(id, row);
      return code;
    });
  }

  const unavailable = () => new RequestError(410, '配对码已过期或已用过，请重新下载采集助手');
  function pending(id) {
    const row = typeof id === 'string' && idPattern.test(id) && (records.get(id) || anonymous.get(id));
    if (!(row?.anonymous && !row.personId || current(row)) || row.expiresAt <= now()) throw unavailable();
    return row;
  }
  const signature = (id, row, nonce) => createHmac('sha256', row.signingKey).update(id + '.' + nonce).digest('base64url');

  function begin({ code, nonce, name } = {}, peer = 'unknown') {
    if (typeof nonce !== 'string' || !keyPattern.test(nonce) ||
      typeof name !== 'string' || !name.trim() || name.length > 100) throw unavailable();
    return storage.transaction(() => {
      if (code === undefined) {
        const proof = hash(nonce);
        let active = 0;
        for (const [id, row] of anonymous.entries()) {
          if (row.expiresAt <= now()) {
            anonymous.delete(id);
            continue;
          }
          if (equal(row.nonce, proof)) return { id };
          active++;
        }
        if (active >= 256 || !anonymousAllowed(peer)) throw new RequestError(429, '待确认的电脑过多，请稍后再试');
        const id = randomUUID();
        anonymous.set(id, { anonymous: true, nonce: proof, name: name.trim(), expiresAt: now() + pairingLifetime });
        return { id };
      }
      if (typeof code !== 'string' || code.length !== 80) throw unavailable();
      const id = code.split('.')[0];
      const row = pending(id);
      if (!row.personId || !equal(row.code, hash(code)) || (row.nonce && !equal(row.nonce, hash(nonce)))) throw unavailable();
      if (!row.nonce) records.set(id, { ...row, nonce: hash(nonce), name: name.trim() });
      return { id };
    });
  }

  function pairing(id, personId, confirm = false, sessionKey, userId) {
    const operation = () => {
      const existing = idPattern.test(id || '') && records.get(id);
      if (existing?.signingKey) {
        if (existing.personId !== personId || !current(existing)) throw new RequestError(404, '找不到这台电脑');
        return { name: existing.name, confirmed: true };
      }
      const row = pending(id);
      if (!row.nonce || row.personId && row.personId !== personId ||
        row.installSession && row.installSession !== sessionKey) throw new RequestError(404, '找不到这台待配对的电脑');
      if (confirm && !row.signingKey) {
        const person = directory.get(personId);
        if (row.userId && userId != null && row.userId !== userId) throw new RequestError(409, '配对码属于另一个企微账号');
        const selected = identityFor(person, row.userId || userId);
        if (!current(selected)) {
          throw new RequestError(409, '请先选定你的企业微信账号');
        }
        const time = now();
        for (const [otherId, other] of records.entries()) {
          if (otherId === id || !other.signingKey || other.revokedAt != null || other.personId !== person.id ||
              other.tenant !== person.feishu_tenant || other.name !== row.name ||
              other.corpId !== selected.corpId || other.userId !== selected.userId) continue;
          if (other.circuitBreaker?.tripped) throw new RequestError(409, '这台电脑已触发安全熔断，请先联系管理员排查并解除熔断。');
          if (other.firstSuccessAt == null && other.lastSuccessAt == null) records.set(otherId, revokeDevice(other, time));
        }
        records.set(id, { ...row, ...selected, anonymous: false, code: null, signingKey: random(), pairedAt: time, state: 'waiting-import',
          ...(row.installSession && { expiresAt: time + pairingLifetime }) });
        if (row.anonymous) anonymous.delete(id);
      }
      return { name: row.name, confirmed: confirm || Boolean(row.signingKey) };
    };
    return confirm ? storage.transaction(operation) : operation();
  }

  function installProgress(id, personId, sessionKey) {
    const row = idPattern.test(id || '') && records.get(id);
    if (!row || !row.installSession || row.installSession !== sessionKey || row.personId !== personId ||
      !current(row) || !row.signingKey && (row.expiresAt <= now() || !row.nonce && row.code !== hash(installCode(id)))) {
      return { phase: 'expired' };
    }
    if (row.signingKey) return { phase: 'paired', name: row.name };
    if (row.nonce) return { phase: 'confirm', name: row.name };
    return { phase: 'waiting', url: installerUrl(id) };
  }

  function claim({ id, nonce } = {}) {
    if (typeof nonce !== 'string' || !keyPattern.test(nonce)) throw unavailable();
    const row = pending(id);
    if (!equal(row.nonce, hash(nonce))) throw unavailable();
    return row.signingKey ? { token: [id, nonce, signature(id, row, nonce)].join('.') } : { waiting: true };
  }

  const revoked = () => new RequestError(401, '令牌被吊销', { code: 'DEVICE_REVOKED' });
  const invalidToken = () => new RequestError(401, '设备凭据无效', { code: 'INVALID_DEVICE_TOKEN' });
  function bindingFor(person, row) {
    return person?.wecomAccounts ? person.wecomAccounts.find(account => account.corpId === row.corpId && account.userId === row.userId)?.bindingStatus
      : wecomBindingStatus(person);
  }
  function authenticate(header) {
    const parts = /^Bearer ([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(header || '');
    if (!parts) throw invalidToken();
    const [, id, nonce, check] = parts;
    const row = records.get(id);
    if (row?.revokedAt != null) throw revoked();
    if (!row?.signingKey || !equal(row.nonce, hash(nonce)) || !equal(signature(id, row, nonce), check)) throw invalidToken();
    if (!current(row)) throw revoked();
    const employee = directory.get(row.personId);
    const account = employee.wecomAccounts?.find(account => account.corpId === row.corpId && account.userId === row.userId);
    const person = account ? { ...employee, wecom_corp_id: account.corpId, wecom_user_id: account.userId,
      wecom_binding_status: account.bindingStatus } : employee;
    return { id, person, row, actor: { tenant: row.tenant, employee: row.personId, owner: row.personId,
      name: person.name, deviceId: id, assertCurrent() {
        const active = authenticate(header);
        if (active.row.personId !== row.personId || active.row.userId !== row.userId || active.row.corpId !== row.corpId) throw revoked();
        return active;
      } } };
  }

  function revoke(personId, id) {
    storage.transaction(() => {
      const row = idPattern.test(id || '') && records.get(id);
      if ((!row?.signingKey && row?.pairedAt == null) || row.personId !== personId) throw new RequestError(404, '找不到这台设备');
      if (row.revokedAt == null) records.set(id, revokeDevice(row, now()));
    });
  }

  function devicesNeedingRetry(tenantKey) {
    return records.entries().filter(([, row]) => row.tenant === tenantKey && current(row) &&
      (row.state === 'archive-start-failed' || row.state === 'wrong-account' || row.state === 'account-confirmation' || row.state === 'account-identify' || busyIsStale(row)) && !row.circuitBreaker?.tripped)
      .map(([id, row]) => ({ id, name: row.name, state: row.state, personName: directory.get(row.personId)?.name,
        guide: row.lastFailure?.detail || collectorGuide(row.state, row.lastFailure?.detail),
        lastFailureDetail: row.lastFailure?.detail || '',
        offline: deviceOffline(row), manualCollection: manualCollectionView(row.manualCollection) }));
  }

  // Only active credentials matching the live directory binding may receive a cloud request.
  function installed(tenantKey) {
    return records.entries().filter(([, row]) => row.tenant === tenantKey && row.signingKey && current(row))
      .map(([id, row]) => ({ id, person: row.personId, name: row.name, source: row.verifiedSource || null, corpId: row.corpId, userId: row.userId,
        online: !deviceOffline(row), state: row.circuitBreaker?.tripped ? 'circuit-open' : row.state || 'pairing',
        wecomState: bindingFor(directory.get(row.personId), row), pairedAt: row.pairedAt, heartbeat: heartbeatAt(row) }))
      .sort((a, b) => Number(b.online) - Number(a.online) || b.heartbeat - a.heartbeat || a.id.localeCompare(b.id));
  }

  function list(personId) {
    return records.entries().filter(([, row]) => row.personId === personId && (row.signingKey || row.pairedAt != null)).map(([id, row]) => {
      const state = current(row) ? row.circuitBreaker?.tripped ? 'circuit-open' : row.state || 'pairing' : 'revoked';
      const display = state === 'ok' ? row.pendingRepair ? 'pending-repair' : row.reviewRequired ? 'review-required' : state : state;
      const disconnected = state !== 'revoked' && state !== 'circuit-open' && deviceOffline(row);
      const visible = disconnected ? 'offline' : display;
      const [status, , tone] = collectorStatuses[visible];
      const guide = visible === 'offline' ? '请在电脑右下角或开始菜单打开「销售采集助手」，或重新运行安装包。' : collectorGuide(visible, row.lastFailure?.detail);
      return { id, name: row.name, state: disconnected ? 'offline' : state, status, guide, color: tone,
        pairedAt: row.pairedAt, lastReportAt: row.lastReportAt, lastHeartbeatAt: heartbeatAt(row),
        lastSuccessAt: row.lastSuccessAt, evidenceCutoffAt: row.evidenceCutoffAt ?? null,
        firstSuccessAt: Object.hasOwn(row, 'firstSuccessAt') ? row.firstSuccessAt : row.lastSuccessAt, lastCompletedAt: row.lastCompletedAt ?? row.lastSuccessAt,
        lastUploaded: row.lastUploaded ?? (row.lastSuccessAt != null && row.state === 'ok' ? row.uploaded : undefined),
        uploaded: row.uploaded,
        wecomVersion: row.wecomVersion || '',
        canForceRetry: state === 'busy' && !disconnected && !globalBreakerFor(row.tenant)?.tripped && busyIsStale(row),
        ...(row.lastFailure && { lastFailure: row.lastFailure, lastFailureDetail: row.lastFailure.detail }),
        ...(row.circuitBreaker?.tripped && { circuitBreaker: row.circuitBreaker }),
        pendingClaim: row.pendingClaim, pendingRepair: row.pendingRepair, reviewRequired: row.reviewRequired,
        manualCollection: manualCollectionView(row.manualCollection),
        ...(state !== 'revoked' && row.accountCandidate?.until > now() && !approved(row, row.accountCandidate) && {
          accountConfirmation: { challenge: row.accountCandidate.challenge, name: row.accountCandidate.name,
            organization: row.accountCandidate.organization },
        }) };
    });
  }

  const heartbeatAt = row => row.lastHeartbeatAt ?? row.lastReportAt ?? row.pairedAt;
  const deviceOffline = row => now() - heartbeatAt(row) >
    (row.interval === urgentInterval ? urgentFreshness : normalFreshness);
  const manualPending = run => Boolean(run && run.finishedAt == null && run.expiresAt > now());
  const manualSyncRequested = row => manualPending(row.manualCollection) && row.manualCollection.startedAt == null;
  const busyIsStale = row => {
    const startedAt = row.manualCollection?.finishedAt == null ? row.manualCollection?.startedAt : null;
    return row.state === 'busy' && now() - (startedAt ?? row.lastReportAt ?? 0) >= staleBusyMs;
  };

  function manualCollectionView(run) {
    if (!run) return undefined;
    if (run.finishedAt == null && !manualPending(run)) return { id: run.id, status: 'failed', message: '采集助手暂未回传结果，请稍后重试。' };
    if (run.finishedAt == null) return { id: run.id, status: run.startedAt != null ? 'running' : 'queued' };
    if (run.outcome !== 'ok') return { id: run.id, status: 'failed', message: run.errorDetail || collectorStatuses[run.outcome][1] };
    return { id: run.id, status: 'done', uploaded: run.uploaded, pendingClaim: run.pendingClaim, at: run.finishedAt };
  }

  function requestSync(personId, id, { isAdmin = false, force = false } = {}) {
    return storage.transaction(() => {
      const row = idPattern.test(id || '') && records.get(id);
      const key = tenant();
      const actor = isAdmin ? directory.get(personId) : null;
      const adminAllowed = Boolean(isAdmin && key && actor?.status === 'active' && actor.feishu_tenant === key && row?.tenant === key);
      if (!row?.signingKey || (!adminAllowed && row.personId !== personId) || !current(row)) {
        throw new RequestError(404, '找不到这台已配对电脑。');
      }
      const globalBreaker = globalBreakerFor(row.tenant);
      if (row.circuitBreaker?.tripped || globalBreaker?.tripped) {
        throw new RequestError(409, '安全熔断已触发，已暂停采集以防封号。请排查企业微信兼容性并先解除熔断。');
      }
      if (deviceOffline(row)) throw new RequestError(409, '这台电脑的采集助手离线，请打开后重试。');
      const replace = force === true || busyIsStale(row);
      if (!replace && manualPending(row.manualCollection)) return manualCollectionView(row.manualCollection);
      if (!replace && row.state === 'busy') throw new RequestError(409, '这台电脑正在采集，请等待本轮完成或使用强制重新采集。');
      const run = { id: randomUUID(), expiresAt: now() + manualCollectionLifetime };
      records.set(id, { ...row, ...(row.state === 'busy' && { state: 'waiting-import' }), manualCollection: run });
      return manualCollectionView(run);
    });
  }

  function recordManualCollection(run, state, at, uploaded, pendingClaim, errorDetail) {
    if (!manualPending(run)) return run;
    if (state === 'busy') return run.startedAt != null ? run : { ...run, startedAt: at, expiresAt: at + manualCollectionRunLifetime };
    if (run.startedAt != null) return { ...run, outcome: state, finishedAt: at, uploaded, pendingClaim, ...(errorDetail && { errorDetail }) };
    return run;
  }

  const approved = (row, candidate) => Boolean(candidate && row.approvedAccount?.source === candidate.source &&
    row.approvedAccount.fingerprint === candidate.fingerprint && row.approvedAccount.name === candidate.name &&
    row.approvedAccount.organization === candidate.organization);

  function conflictOwnerName(row, fingerprint) {
    if (!fingerprint) return '';
    const match = records.entries().find(([, other]) => other.personId !== row.personId && other.tenant === row.tenant &&
      other.corpId === row.corpId && (other.accountFingerprint === fingerprint ||
        other.approvedAccount?.fingerprint === fingerprint) && current(other));
    if (!match) return '';
    const [, other] = match;
    return directory.get(other.personId)?.name || other.personId;
  }

  function canUseAccount(row, fingerprint) {
    return !conflictOwnerName(row, fingerprint);
  }

  function acceptAdminTrustedAccount(auth, source, observed) {
    if (!sourcePattern.test(source || '')) throw new RequestError(400, '本机来源有误');
    return storage.transaction(() => {
      const { row } = auth.actor.assertCurrent();
      const at = now();
      const validFingerprint = sourcePattern.test(observed?.fingerprint || '');
      const fingerprint = validFingerprint ? observed.fingerprint : '';
      const alreadyTrusted = Boolean(row.approvedAccount?.adminApproved === true &&
        row.approvedAccount.source === source &&
        (!row.approvedAccount.fingerprint || !fingerprint || row.approvedAccount.fingerprint === fingerprint));
      const pendingTrust = Boolean(row.adminAccountTrust?.until > at);
      if (!alreadyTrusted && !pendingTrust) return { ok: false };
      if (fingerprint) {
        const owner = conflictOwnerName(row, fingerprint);
        if (owner) return { ok: false, conflictOwner: owner };
      }
      if (pendingTrust || (alreadyTrusted && fingerprint && !row.approvedAccount.fingerprint)) {
        records.set(auth.id, {
          ...row,
          adminAccountTrust: undefined,
          accountCandidate: undefined,
          lastFailure: undefined,
          approvedAccount: {
            source,
            fingerprint,
            name: String(observed?.name || '').trim().slice(0, 100),
            organization: String(observed?.organization || '').trim().slice(0, 120),
            adminApproved: true,
          },
        });
      }
      return { ok: true };
    });
  }

  function trustDeviceAccount(adminPersonId, id, { isAdmin = false, retry = true } = {}) {
    if (!isAdmin) throw new RequestError(403, '请使用管理员账号确认本机企微账号');
    return storage.transaction(() => {
      const key = tenant();
      const admin = directory.get(adminPersonId);
      if (!key || admin?.status !== 'active' || admin.feishu_tenant !== key) {
        throw new RequestError(403, '无法管理此公司的采集设备');
      }
      const row = idPattern.test(id || '') && records.get(id);
      if (!row?.signingKey || row.tenant !== key || !current(row)) {
        throw new RequestError(404, '找不到这台已配对电脑。');
      }
      const globalBreaker = globalBreakerFor(row.tenant);
      if (row.circuitBreaker?.tripped || globalBreaker?.tripped) {
        throw new RequestError(409, '安全熔断已触发，请先解除熔断后再确认本机账号。');
      }
      const owner = directory.get(row.personId);
      if (bindingFor(owner, row) !== 'verified') {
        directory.setBindingStatus(row.personId, adminPersonId, 'verified', { manual: true, deviceId: id });
      }
      const at = now();
      let manualCollection = row.manualCollection;
      let retryQueued = false;
      let retryNote = '';
      if (retry) {
        if (deviceOffline(row)) {
          retryNote = '这台电脑当前离线，采集助手上线后将自动核验并重新采集。';
        } else {
          const run = manualSyncRequested(row)
            ? row.manualCollection
            : { id: randomUUID(), expiresAt: at + manualCollectionLifetime };
          manualCollection = run;
          retryQueued = true;
        }
      }
      records.set(id, {
        ...row,
        state: ['wrong-account', 'account-identify', 'account-confirmation', 'busy'].includes(row.state) ? 'waiting-import' : row.state,
        verifiedState: false,
        accountCandidate: undefined,
        approvedAccount: undefined,
        lastFailure: undefined,
        adminAccountTrust: { by: adminPersonId, at, until: at + 15 * 60_000 },
        manualCollection,
      });
      return {
        ok: true,
        id,
        retryQueued,
        ...(retryNote && { retryNote }),
        ...(retryQueued && { manualCollection: manualCollectionView(manualCollection) }),
      };
    });
  }

  function observeAccount(auth, source, profile) {
    if (!sourcePattern.test(source || '')) throw new RequestError(400, '本机来源有误');
    return storage.transaction(() => {
      const { row } = auth.actor.assertCurrent();
      const conflictOwner = conflictOwnerName(row, profile.fingerprint);
      if (conflictOwner) {
        records.set(auth.id, {
          ...row,
          verifiedState: false,
          lastFailure: { state: 'wrong-account', source: 'verify', detail: `此本机企微账号指纹已关联其他在职员工（${conflictOwner}）`, at: now() },
        });
        return 'wrong-account';
      }
      const candidate = { ...profile, source };
      if (approved(row, candidate)) return 'ok';
      const previous = row.accountCandidate;
      const same = previous?.source === source && previous.fingerprint === profile.fingerprint &&
        previous.name === profile.name && previous.organization === profile.organization;
      records.set(auth.id, { ...row, verifiedState: false, accountCandidate: {
        ...candidate, challenge: same ? previous.challenge : randomUUID(), until: now() + normalFreshness,
      } });
      return 'account-confirmation';
    });
  }

  function approveAccount(personId, id, challenge) {
    storage.transaction(() => {
      const row = idPattern.test(id || '') && records.get(id);
      const candidate = row?.accountCandidate;
      if (!row?.signingKey || row.personId !== personId || !current(row)) throw new RequestError(404, '找不到这台设备');
      if (!candidate || candidate.challenge !== challenge || candidate.until <= now() ||
        !canUseAccount(row, candidate.fingerprint)) throw new RequestError(409, '本机账号已变化，请刷新后核对。');
      const { source, fingerprint, name, organization } = candidate;
      records.set(id, { ...row, state: 'busy', approvedAccount: { source, fingerprint, name, organization } });
    });
  }

  const accountSyncRequested = row => Boolean(row.accountCandidate?.until > now() && approved(row, row.accountCandidate));

  function authorizeSource(auth, source, fingerprint, archiveCutoffAt) {
    if (!sourcePattern.test(source || '')) throw new RequestError(400, '本机来源有误');
    storage.transaction(() => {
      const { row } = auth.actor.assertCurrent();
      const validFingerprint = sourcePattern.test(fingerprint || '');
      if (validFingerprint && !canUseAccount(row, fingerprint)) {
        throw new RequestError(409, '此本机企微账号已关联其他员工', { code: 'SOURCE_CONFLICT' });
      }
      const at = now();
      records.set(auth.id, { ...row, accountCandidate: undefined, verifiedSource: source, verifiedState: true, sourceConfirmed: false,
        ...(validFingerprint && { accountFingerprint: fingerprint }), verifiedAt: at, verifiedUntil: at + normalFreshness,
        verifiedArchiveCutoffAt: Number.isSafeInteger(archiveCutoffAt) && archiveCutoffAt <= at && archiveCutoffAt > 0 ? archiveCutoffAt : null });
    });
  }

  function confirmSource(auth) {
    storage.transaction(() => {
      const active = auth.actor.assertCurrent().row;
      if (active.verifiedState && active.verifiedAt === auth.row.verifiedAt && active.verifiedSource === auth.row.verifiedSource) {
        records.update(auth.id, row => ({ ...row, sourceConfirmed: true }));
      }
    });
  }

  function rejectSource(auth, interval, lockBinding, detail = '') {
    return storage.transaction(() => {
      const result = report(auth, { state: 'wrong-account', uploaded: 0, pendingClaim: 0 }, interval);
      if (detail) {
        records.update(auth.id, row => ({
          ...row,
          lastFailure: { state: 'wrong-account', source: 'verify', detail: String(detail).slice(0, 240), at: now() },
        }));
      }
      if (lockBinding && bindingFor(directory.get(auth.person.id), auth.row) === 'pending-verify') {
        directory.setBindingStatus(auth.person.id, auth.person.id, 'mismatch', { deviceId: auth.id });
        for (const [id, row] of records.entries()) {
          if (row.personId === auth.person.id && row.corpId === auth.row.corpId && row.userId === auth.row.userId) {
            records.set(id, { ...row, verifiedState: false, evidenceCutoffAt: null, lastSuccessAt: null });
          }
        }
      }
      return result;
    });
  }

  function heartbeat(auth, interval, supported, recoverIdle = false) {
    return storage.transaction(() => {
      const { row: active } = auth.actor.assertCurrent();
      const at = now();
      const trippedVersion = active.circuitBreaker?.tripped && active.circuitBreaker.reason === 'wecom-version-changed'
        ? normalizeWeComVersion(active.circuitBreaker.wecomVersion || active.wecomVersion)
        : '';
      const autoHealTripped = Boolean(trippedVersion && !globalBreakerFor(active.tenant)?.tripped &&
        isApprovedWeComVersion(active.tenant, trippedVersion));
      let nextSeq;
      if (autoHealTripped) {
        const existing = globalBreakerFor(active.tenant);
        nextSeq = Math.max(existing?.resetSerial || 0, active.circuitResetSeq || 0) + 1;
        circuitStore.set(active.tenant, { ...existing, resetSerial: nextSeq });
      }
      const interrupted = supported && recoverIdle && active.state === 'busy' && !circuitStatus(active.tenant, active).circuitOpen;
      records.update(auth.id, row => ({ ...row, interval, lastHeartbeatAt: at,
        ...(autoHealTripped
          ? { circuitBreaker: undefined, circuitResetAt: at, circuitResetSeq: nextSeq, wecomVersion: trippedVersion, state: 'waiting-import' }
          : row.circuitBreaker?.tripped ? { state: 'circuit-open' } : !supported ? { state: 'upgrade-required' }
          : interrupted || !row.state || ['pairing', 'offline', 'upgrade-required'].includes(row.state) ? { state: 'waiting-import' } : {}),
        ...(interrupted && manualPending(row.manualCollection) && row.manualCollection.startedAt != null &&
          { manualCollection: { id: row.manualCollection.id, expiresAt: at + manualCollectionLifetime } }) }));
      return records.get(auth.id);
    });
  }

  function report(auth, body, interval = normalInterval) {
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const { state, uploaded, pendingClaim, pendingRepair, evidenceCutoffAt, reviewRequired = false } = body || {};
    if (!Object.hasOwn(collectorStatuses, state) || !count(uploaded) || !count(pendingClaim) ||
        (pendingRepair != null && !count(pendingRepair)) || (evidenceCutoffAt != null && !count(evidenceCutoffAt)) ||
        typeof reviewRequired !== 'boolean' || (state === 'archive-start-failed' && body.detail !== undefined && typeof body.detail !== 'string')) {
      throw new RequestError(400, '采集状态有误');
    }
    const success = state === 'ok';
    return storage.transaction(() => {
      const { row: active, person } = auth.actor.assertCurrent();
      if (state === 'busy' && manualPending(active.manualCollection) && Object.hasOwn(body, 'manualRunId') &&
          body.manualRunId !== active.manualCollection.id) return reply({ ok: true });
      if (success && (active.circuitBreaker?.tripped || globalBreakerFor(active.tenant)?.tripped)) {
        return reply({ ok: true, ...circuitStatus(active.tenant, active), dailyReady: false });
      }
      const binding = bindingFor(person, active);
      if (success && binding === 'mismatch') throw new RequestError(403, wecomMismatchMessage);
      const replay = firstBackfill?.replay(auth, body);
      if (replay) return reply(replay);
      if (success && (!active.verifiedState || active.verifiedUntil <= now() || !Number.isFinite(active.verifiedAt))) {
        throw new RequestError(403, '请重新核对本机企业微信账号', { code: 'VERIFICATION_EXPIRED' });
      }
      if (success && !active.sourceConfirmed) {
        throw new RequestError(409, '本轮采集尚未确认本机来源', { code: 'SOURCE_UNCONFIRMED' });
      }
      const at = now();
      const wecomVersion = typeof body.wecomVersion === 'string' && body.wecomVersion.trim()
        ? body.wecomVersion.trim().slice(0, 64) : undefined;
      const reportedSeq = body.circuitBreaker?.resetSeq;
      if (state === 'circuit-open' && active.circuitResetSeq && reportedSeq !== active.circuitResetSeq) {
        return reply({ ok: true, ...circuitStatus(active.tenant, active) });
      }
      const reportedVersion = normalizeWeComVersion(body.circuitBreaker?.wecomVersion || wecomVersion);
      const autoHealApprovedVersion = state === 'circuit-open' &&
        body.circuitBreaker?.reason === 'wecom-version-changed' &&
        (!active.circuitBreaker?.tripped || active.circuitBreaker.reason === 'wecom-version-changed') &&
        !globalBreakerFor(active.tenant)?.tripped &&
        Boolean(reportedVersion && isApprovedWeComVersion(active.tenant, reportedVersion));
      if (autoHealApprovedVersion) {
        const existing = globalBreakerFor(active.tenant);
        const seq = Math.max(existing?.resetSerial || 0, active.circuitResetSeq || 0, Number.isSafeInteger(reportedSeq) ? reportedSeq : 0) + 1;
        circuitStore.set(active.tenant, { ...existing, resetSerial: seq });
        records.update(auth.id, row => ({
          ...row,
          state: 'waiting-import',
          wecomVersion: reportedVersion,
          circuitBreaker: undefined,
          circuitResetAt: at,
          circuitResetSeq: seq,
          interval,
          lastReportAt: at,
          lastHeartbeatAt: at,
          ...(manualPending(row.manualCollection) && row.manualCollection.startedAt != null &&
            { manualCollection: { id: row.manualCollection.id, expiresAt: at + manualCollectionLifetime } }),
        }));
        return reply({ ok: true, autoHealedVersion: reportedVersion, ...circuitStatus(active.tenant, records.get(auth.id)) });
      }
      const batchReceipt = firstBackfill?.report({ ...auth, row: active }, body);
      const clean = success && !pendingClaim && !pendingRepair && !reviewRequired && batchReceipt?.collectionConfirmed !== false;
      // A first scan can prove yesterday's cutoff even when the archive was verified today.
      // Only an ordinary daily receipt can advance coverage beyond the frozen history.
      const coverageMatches = body.firstBackfill
        ? batchReceipt?.collectionConfirmed && evidenceCutoffAt === body.firstBackfill.cutoff && evidenceCutoffAt <= active.verifiedArchiveCutoffAt
        : evidenceCutoffAt === active.verifiedArchiveCutoffAt;
      const cutoff = clean && coverageMatches && evidenceCutoffAt > 0 && body.collectorProtocolVersion === collectorDeviceProtocolVersion ? evidenceCutoffAt : null;
      const newTrip = state === 'circuit-open' && !active.circuitBreaker?.tripped;
      const existing = newTrip ? globalBreakerFor(active.tenant) : null;
      const globalResetSeq = existing?.circuitResetSeq || 0;
      const breaker = newTrip ? cleanCircuit(body.circuitBreaker, wecomVersion, at, globalResetSeq)
        : active.circuitBreaker?.tripped && active.circuitBreaker;
      records.update(auth.id, row => ({ ...row, state: breaker ? 'circuit-open' : state, uploaded,
        pendingClaim: success ? pendingClaim : pendingClaim || row.pendingClaim || 0,
        reviewRequired: success ? reviewRequired || Boolean(batchReceipt?.outstandingClaims) : reviewRequired || Boolean(row.reviewRequired), pendingRepair: pendingRepair ?? row.pendingRepair,
        interval, lastReportAt: at, lastHeartbeatAt: at,
        ...(state === 'archive-start-failed' && { lastFailure: { state, detail: (body.detail || '').slice(0, 240), at } }),
        ...(state === 'wrong-account' && !(row.lastFailure?.source === 'verify' && at - (row.lastFailure.at || 0) <= 60_000) && {
          lastFailure: {
            state,
            source: 'local',
            detail: '本机采集未产出匹配的企微批次（未进入云端账号核验）。可能电脑存在多个企微数据目录，或新版企微本地聊天库未被归档组件读取到。',
            at,
          },
        }),
        ...(success && { lastFailure: undefined }),
        ...(wecomVersion && { wecomVersion }),
        ...(newTrip && { circuitBreaker: breaker }),
        manualCollection: Object.hasOwn(body, 'manualRunId') && body.manualRunId !== row.manualCollection?.id
          ? row.manualCollection : recordManualCollection(row.manualCollection, breaker ? 'circuit-open' : state, at, uploaded, pendingClaim,
            state === 'archive-start-failed' ? (body.detail || '').slice(0, 240) : undefined),
        ...(['wrong-account', 'account-identify'].includes(state) && { accountCandidate: undefined }),
        firstSuccessAt: row.firstSuccessAt ?? (!Object.hasOwn(row, 'firstSuccessAt') && row.lastSuccessAt || null) ?? (clean ? at : null),
        lastCompletedAt: success ? at : row.lastCompletedAt ?? row.lastSuccessAt,
        lastUploaded: success ? uploaded : row.lastUploaded ?? (row.state === 'ok' ? row.uploaded : undefined),
        lastSuccessAt: success ? at : row.lastSuccessAt,
        evidenceCutoffAt: row.evidenceSource === row.verifiedSource
          ? (Math.max(cutoff || 0, row.evidenceCutoffAt || 0) || null) : cutoff,
        evidenceSource: row.verifiedSource,
        verifiedState: ['wecom-closed', 'wecom-login', 'wrong-account', 'account-identify', 'account-confirmation'].includes(state)
          ? false : row.verifiedState }));
      if (newTrip && breaker.reason === 'incompatible' && breaker.wecomVersion && active.tenant) {
        revokeApprovedWeComVersion(active.tenant, breaker.wecomVersion);
      }
      if (newTrip && highConfidenceTrips.has(breaker.reason) && active.tenant) {
        const recentTripped = records.entries().filter(([, row]) =>
          row.tenant === active.tenant && current(row) && row.circuitBreaker?.tripped &&
          highConfidenceTrips.has(row.circuitBreaker.reason) && row.circuitBreaker.trippedAt <= at &&
          row.circuitBreaker.trippedAt >= at - 24 * 60 * 60000 &&
          (row.circuitBreaker.globalResetSeq != null ? row.circuitBreaker.globalResetSeq === globalResetSeq
            : existing?.resetAt == null || row.circuitBreaker.trippedAt > existing.resetAt));
        const distinctDevices = new Set(recentTripped.map(([id]) => id));
        if (distinctDevices.size >= globalCircuitTripDevices) {
          if (!existing?.tripped) {
            circuitStore.set(active.tenant, {
              ...existing,
              id: randomUUID(),
              tripped: true,
              reason: 'multi-device-trip',
              detail: `24 小时内已有 ${distinctDevices.size} 台员工电脑触发安全熔断（最新企微版本 ${breaker.wecomVersion || '未知'}），已自动开启全公司全局熔断暂停所有设备采集。`,
              wecomVersion: breaker.wecomVersion || '',
              trippedAt: at,
              deviceIds: [...distinctDevices],
            });
          }
        }
      }
      if (success && wecomVersion && active.tenant && !active.circuitBreaker?.tripped && !globalBreakerFor(active.tenant)?.tripped) {
        approveWeComVersionInternal(active.tenant, wecomVersion, at, { clearTripped: true, retryOnline: false });
      }
      if (success && binding === 'pending-verify') directory.setBindingStatus(person.id, person.id, 'verified', { deviceId: auth.id });
      return reply({ ok: true, ...batchReceipt, ...(state === 'circuit-open' && circuitStatus(active.tenant, records.get(auth.id))) });
    });
  }

  function circuitStatus(tenantKey, deviceRow) {
    const globalBreaker = globalBreakerFor(tenantKey);
    const localTripped = Boolean(deviceRow?.circuitBreaker?.tripped);
    const globalTripped = Boolean(globalBreaker?.tripped);
    const circuitOpen = localTripped || globalTripped;
    const circuitReason = globalTripped ? globalBreaker.detail : localTripped ? deviceRow.circuitBreaker.detail : '';
    const resetAt = Math.max(Number(deviceRow?.circuitResetAt || 0), Number(globalBreaker?.resetAt || 0));
    const approvedWeComVersions = approvedVersionsFor(tenantKey);
    return {
      circuitOpen,
      ...(circuitReason && { circuitReason }),
      approvedWeComVersions,
      circuitResetSeq: Math.max(deviceRow?.circuitResetSeq || 0, globalBreaker?.circuitResetSeq || 0),
      deviceCircuitResetSeq: deviceRow?.circuitResetSeq || 0,
      deviceCircuitResetAt: deviceRow?.circuitResetAt || 0,
      ...(resetAt > 0 && { circuitResetAt: resetAt }),
      ...(globalTripped && { globalCircuitBreaker: globalBreaker }),
    };
  }

  function approveWeComVersion(personId, version, { isAdmin = false, retry = true } = {}) {
    if (!isAdmin) throw new RequestError(403, '请使用管理员账号放行企业微信版本');
    const normalized = normalizeWeComVersion(version);
    if (!normalized) throw new RequestError(400, '企业微信版本号格式有误。');
    return storage.transaction(() => {
      const key = tenant();
      const person = directory.get(personId);
      if (!key || person?.status !== 'active' || person.feishu_tenant !== key) {
        throw new RequestError(403, '无法管理此公司的企业微信版本白名单');
      }
      return approveWeComVersionInternal(key, normalized, now(), { approvedBy: personId, clearTripped: true, retryOnline: retry });
    });
  }

  function resetCircuitBreaker(personId, id, { isAdmin = false, global = false, clearDevices = false, retry = false } = {}) {
    if (!isAdmin) throw new RequestError(403, '请使用管理员账号解除采集熔断');
    return storage.transaction(() => {
      const key = tenant();
      const person = directory.get(personId);
      if (!key || person?.status !== 'active' || person.feishu_tenant !== key) {
        throw new RequestError(403, '无法管理此公司的采集熔断');
      }
      const at = now();
      const existing = globalBreakerFor(key);
      const seq = (existing?.resetSerial || 0) + 1;
      const resetDevice = (deviceId, row, extra = {}) => records.set(deviceId, { ...row, circuitBreaker: undefined,
        circuitResetAt: at, circuitResetBy: personId, circuitResetSeq: seq,
        state: row.state === 'circuit-open' ? 'waiting-import' : row.state, ...extra });
      if (global) {
        circuitStore.set(key, { ...existing, tripped: false, resetAt: at, resetBy: personId, circuitResetSeq: seq, resetSerial: seq });
        if (clearDevices) {
          for (const [deviceId, row] of records.entries()) {
            if (row.tenant === key && (row.signingKey || row.circuitBreaker?.tripped)) resetDevice(deviceId, row);
          }
        }
        return { ok: true, resetAt: at, circuitResetSeq: seq, global: true };
      }
      const row = idPattern.test(id || '') && records.get(id);
      if (!row || row.tenant !== key) throw new RequestError(404, '找不到这台电脑。');
      let manualCollection;
      let retryQueued = false;
      let retryNote = '';
      if (retry) {
        if (existing?.tripped) retryNote = '全公司全局熔断仍开启，请先解除全局熔断后再重新采集。';
        else if (!row.signingKey || !current(row)) retryNote = '这台电脑已解除配对，无法重新采集。';
        else if (deviceOffline(row)) retryNote = '这台电脑当前离线，采集助手上线后即可重新采集。';
        else {
          const run = manualSyncRequested(row)
            ? row.manualCollection
            : { id: randomUUID(), expiresAt: at + manualCollectionLifetime };
          manualCollection = manualCollectionView(run);
          retryQueued = true;
          resetDevice(id, row, { manualCollection: run });
        }
      }
      if (!retryQueued) resetDevice(id, row);
      circuitStore.set(key, { ...existing, resetSerial: seq });
      return { ok: true, resetAt: at, circuitResetSeq: seq, id, ...(retry && { retryQueued, ...(retryNote && { retryNote }), ...(manualCollection && { manualCollection }) }) };
    });
  }

  function trippedDevices(tenantKey) {
    return records.entries().filter(([, row]) => row.tenant === tenantKey && current(row) && row.circuitBreaker?.tripped)
      .map(([id, row]) => ({ id, name: row.name, personId: row.personId, personName: directory.get(row.personId)?.name || row.personId,
        wecomVersion: row.circuitBreaker.wecomVersion || row.wecomVersion || '', circuitBreaker: row.circuitBreaker,
        offline: deviceOffline(row) }));
  }

  function circuitAlerts(tenantKey) {
    if (!tenantKey) return [];
    const list = [];
    const globalBreaker = globalBreakerFor(tenantKey);
    if (globalBreaker?.tripped) {
      list.push({
        id: 'global:' + (globalBreaker.id || globalBreaker.trippedAt),
        scope: 'global',
        tenant: tenantKey,
        reason: globalBreaker.reason,
        detail: globalBreaker.detail,
        wecomVersion: globalBreaker.wecomVersion || '',
        trippedAt: globalBreaker.trippedAt,
      });
    }
    for (const { id, name, personId, personName, wecomVersion, circuitBreaker } of trippedDevices(tenantKey)) {
      list.push({
        id: id + ':' + (circuitBreaker.id || circuitBreaker.trippedAt),
        deviceId: id,
        deviceName: name,
        personId,
        personName,
        scope: 'device',
        tenant: tenantKey,
        reason: circuitBreaker.reason,
        detail: circuitBreaker.detail,
        wecomVersion,
        trippedAt: circuitBreaker.trippedAt,
      });
    }
    return list;
  }

  function evidence(tenantKey, account) {
    const latest = new Map();
    const inScope = row => !account || (row.corpId === account.corpId && row.userId === account.userId);
    const tripped = new Map(trippedDevices(tenantKey).filter(device => inScope(records.get(device.id))).map(row => [row.personId, row.circuitBreaker]));
    const globalBreaker = globalBreakerFor(tenantKey);
    for (const [, row] of records.entries()) {
      if (row.tenant !== tenantKey || !inScope(row) || !row.signingKey && row.pairedAt == null) continue;
      const authorized = current(row);
      const verified = authorized && bindingFor(directory.get(row.personId), row) === 'verified';
      const lastSuccessAt = verified ? row.lastSuccessAt || 0 : 0;
      const lastReportAt = row.lastReportAt ?? row.pairedAt;
      const lastHeartbeatAt = heartbeatAt(row);
      const evidenceCutoffAt = verified ? row.evidenceCutoffAt ?? null : null;
      const previous = latest.get(row.personId);
      if (previous && (previous.paired && !authorized ||
        previous.paired === authorized && ((previous.evidenceCutoffAt || 0) > (evidenceCutoffAt || 0) ||
          previous.evidenceCutoffAt === evidenceCutoffAt && previous.lastHeartbeatAt > lastHeartbeatAt))) continue;
      const state = authorized ? row.state || 'pairing' : 'revoked';
      const localBreaker = tripped.get(row.personId);
      const circuitOpen = Boolean(authorized && (localBreaker || globalBreaker?.tripped));
      latest.set(row.personId, { paired: authorized, lastSuccessAt, lastReportAt, lastHeartbeatAt, evidenceCutoffAt,
        outcome: state === 'ok' ? 'success' : 'skipped',
        lastFailureAt: state === 'ok' ? undefined : lastReportAt,
        failureReason: state === 'ok' ? '' : collectorStatuses[state][0],
        circuitOpen,
        ...(circuitOpen && { circuitDetail: (globalBreaker?.tripped ? globalBreaker.detail : localBreaker?.detail) || '' }),
        ...(row.wecomVersion && { wecomVersion: row.wecomVersion }),
        reviewRequired: Boolean(row.reviewRequired), uploaded: row.uploaded || 0, pendingClaim: row.pendingClaim || 0, pendingRepair: row.pendingRepair || 0 });
    }
    return latest;
  }

  const notPublished = { state: 'not-published', message: '管理员尚未发布采集助手，请联系管理员。' };
  const invalidPackage = { state: 'invalid-package', message: '安装包缺失或校验失败，请联系管理员重新发布。' };
  const originUnavailable = { state: 'origin-unavailable', message: '工作台 HTTPS 入口尚未配置，请联系管理员。' };
  let cachedRelease;
  function inspectRelease() {
    return projectionValue([inspectRelease], readReleaseStatus);
  }
  function readReleaseStatus() {
    let raw;
    try {
      raw = readFileSync(join(releaseDir, 'release.json'), 'utf8');
    } catch (error) { return error.code === 'ENOENT' ? notPublished : invalidPackage; }
    try {
      const manifest = JSON.parse(raw);
      if (!versionPattern.test(manifest?.version || '') || !packageHashPattern.test(manifest?.sha256 || '') ||
        manifest.autoUpdateFrom !== undefined && !versionPattern.test(manifest.autoUpdateFrom)) return invalidPackage;
      const file = join(releaseDir, 'collector-' + manifest.version + '.zip');
      const stats = statSync(file, { bigint: true });
      const size = Number(stats.size);
      if (!stats.isFile() || size === 0 || size > maxPackageBytes) return invalidPackage;
      const key = [raw, size, stats.ino, stats.mtimeNs, stats.ctimeNs].join(':');
      if (cachedRelease?.key === key) return cachedRelease.result;
      if ((requireSigned && !releaseKey) || (releaseKey && !verifyRelease(manifest, releaseKey))) return invalidPackage;
      const row = { version: manifest.version, sha256: manifest.sha256, file, size, staffInstaller: manifest.staffInstaller,
        inlineInstaller: manifest.inlineInstaller === 1, autoUpdateFrom: manifest.autoUpdateFrom,
        ...(releaseKey && { signature: manifest.signature }) };
      Object.defineProperty(row, 'verificationStamp', { value: key });
      let result;
      try { readRelease(row); result = { state: 'ready', row }; }
      catch { result = invalidPackage; }
      cachedRelease = { key, result };
      return result;
    } catch { return invalidPackage; }
  }
  const release = () => inspectRelease().row || null;
  function downloadStatus() {
    if (storage.readOnly) return { state: 'storage-unavailable', message: '工作台暂时无法配对设备，请联系管理员。' };
    const result = inspectRelease();
    if (!result.row) return result;
    if (URL.parse(publicOrigin() || '')?.protocol !== 'https:') return originUnavailable;
    const { version, size } = result.row;
    return { state: 'ready', format: 'zip', filename: 'SalesCollector.zip', version, size,
      type: 'download', url: '/sales/team-api/collector?download=1', label: '下载 Windows 安装包（ZIP）',
      ...(result.row.inlineInstaller && { inlineInstaller: true }) };
  }
  const zipResponse = (zip, download = false) => new Response(zip, { headers: {
    'cache-control': 'no-store', 'content-type': 'application/zip', 'content-length': String(zip.length),
    ...(download ? { 'content-disposition': 'attachment; filename="SalesCollector.zip"' } : {}),
  } });
  function readRelease(row) {
    try {
      const zip = readFileSync(row.file);
      if (zip.length === row.size && hash(zip) === row.sha256 && collectorPackageVersion(zip) === row.version) return zip;
    } catch {}
    throw new RequestError(503, invalidPackage.message);
  }

  function download(person, userId) {
    const availability = downloadStatus();
    if (availability.state !== 'ready') throw new RequestError(503, availability.message);
    const origin = publicOrigin();
    const row = release();
    if (!row) throw new RequestError(503, invalidPackage.message);
    const zip = readRelease(row);
    const config = { origin, pairingCode: issue(person, undefined, userId), tls: row.staffInstaller === 1 || releaseKey ? publicTls() : undefined,
      ...(releaseKey && { releasePublicKey }) };
    return zipResponse(addCollectorConfig(zip, config), true);
  }
  function prepareInstaller(person, sessionKey, userId) {
    const availability = downloadStatus();
    if (!availability.inlineInstaller) throw new RequestError(503, availability.message || '单文件安装器尚未发布，请下载 ZIP 安装包。');
    if (!sessionKey) throw new RequestError(401, '请重新登录销售工作台');
    const id = issue(person, sessionKey, userId).split('.')[0];
    return { id, url: installerUrl(id) };
  }

  function downloadInstaller(id, person, sessionKey) {
    if (installProgress(id, person.id, sessionKey).phase !== 'waiting') throw unavailable();
    const availability = downloadStatus();
    const row = release();
    if (!availability.inlineInstaller || !row?.inlineInstaller) throw new RequestError(503, '单文件安装器暂不可用。');
    const config = { origin: publicOrigin(), pairingCode: installCode(id), tls: publicTls(), waitInWorkbench: true,
      ...(releaseKey && { releasePublicKey }) };
    const file = windowsInstaller(appendZipEntries(readRelease(row), new Map([['collector.json', Buffer.from(JSON.stringify(config))]])),
      { verifyPayload: Boolean(releaseKey) });
    return new Response(file, { headers: {
      'cache-control': 'no-store', 'content-type': 'application/octet-stream', 'content-length': String(file.length),
      'content-disposition': "attachment; filename=SalesCollectorSetup.cmd; filename*=UTF-8''" + encodeURIComponent('安装采集助手.cmd'),
    } });
  }
  function update(version, downloadVersion) {
    const row = release();
    if (downloadVersion) {
      if (row?.version !== downloadVersion) throw new RequestError(404, '找不到这个版本的采集助手');
      return zipResponse(readRelease(row));
    }
    const supported = !row?.autoUpdateFrom || !isNewerVersion(row.autoUpdateFrom, version);
    return reply({ release: row && supported && isNewerVersion(row.version, version) ? {
      version: row.version, sha256: row.sha256, ...(row.signature && { signature: row.signature }),
    } : null });
  }
  return { issue, begin, pairing, claim, authenticate, revoke, list, authorizeSource, confirmSource, rejectSource, heartbeat, report, evidence, download, update,
    observeAccount, approveAccount, acceptAdminTrustedAccount, trustDeviceAccount, accountSyncRequested, installed, requestSync, manualSyncRequested,
    circuitStatus, resetCircuitBreaker, approveWeComVersion, approvedWeComVersions: approvedVersionsFor,
    circuitAlerts, globalBreakerFor, trippedDevices, devicesNeedingRetry,
    release, readRelease, downloadStatus, prepareInstaller, downloadInstaller, installProgress,
    memberName: row => directory?.get(row.personId)?.wecomAccounts?.find(account => account.corpId === row.corpId && account.userId === row.userId)?.name || names.get(nameKey(row)),
  };
}
