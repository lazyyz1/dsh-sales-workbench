import { firstResponseTiming, trackedLead } from '../first-response.mjs';
import { archiveNameConflicts, archiveScopeConflicts, checkArchiveAccount, confirmableArchiveAccount } from '../collector/account-check.mjs';
import { collectAfterCutoff, collectorDeviceProtocolVersion, collectorProtocolVersion, disabledCollector, normalInterval, normalizeCollectorSettings, obsoleteCollector, urgentInterval } from '../collector/protocol.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus, wecomMismatchMessage } from '../people.mjs';
import { requestPeer } from './trusted-web.mjs';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

// v4 includes its idle counters alongside the breaker. Accept only its control envelope.
const circuitReportFields = new Set(['action', 'state', 'collectorProtocolVersion', 'uploaded', 'pendingClaim',
  'reviewRequired', 'pendingRepair', 'manualRunId', 'wecomVersion', 'circuitBreaker']);
const breakerFields = new Set(['tripped', 'reported', 'resetSeq', 'reason', 'detail', 'wecomVersion', 'previousVersion', 'trippedAt']);
function isCircuitAcknowledgement(body) {
  const breaker = body.circuitBreaker;
  return body.action === 'report' && body.state === 'circuit-open' && breaker?.tripped === true &&
    (body.uploaded ?? 0) === 0 && (body.pendingClaim ?? 0) === 0 &&
    Object.entries(body).every(([key, value]) => circuitReportFields.has(key) &&
      (key === 'circuitBreaker' || value === null || typeof value !== 'object')) &&
    Object.entries(breaker).every(([key, value]) => breakerFields.has(key) && typeof value !== 'object');
}

export function createCollectorRoutes({ storage, devices, ownedLeadsFor, localWeCom, readSyncConfig, firstResponse, firstBackfill, dailyCutoff, now }) {
  function collectorPolicyConfig() {
    const settings = normalizeCollectorSettings(readSyncConfig());
    if (dailyCutoff && settings.mode === 'daily_once') settings.dailyAt = collectAfterCutoff(settings.dailyAt, dailyCutoff());
    return settings;
  }

  function legacyReadRejection(tenant, version) {
    const cfg = collectorPolicyConfig();
    if (!cfg.enabled) return json(disabledCollector, 409);
    if (devices.globalBreakerFor(tenant)?.tripped) {
      return json({ code: 'CIRCUIT_OPEN', error: '公司已暂停企业微信采集' }, 409);
    }
    if (cfg.mode === 'daily_once' && version !== String(collectorDeviceProtocolVersion)) {
      return json(obsoleteCollector, 426);
    }
  }

  function intervalFor(leads) {
    const cfg = collectorPolicyConfig();
    if (cfg.mode !== 'realtime') return normalInterval;
    const at = now();
    const timing = firstResponseTiming(readSyncConfig().notify);
    const pending = leads.filter(lead => trackedLead(lead, at, timing));
    if (!pending.length) return normalInterval;
    const states = firstResponse.snapshot(pending, at);
    return pending.some(lead => ['waiting', 'unknown'].includes(states.get(lead.id)?.state)) ? urgentInterval : normalInterval;
  }

  async function deviceRoute(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      devices.authenticate(request.headers.get('authorization'));
      return devices.update(url.searchParams.get('version'), url.searchParams.get('release'));
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '提交格式有误' }, 415);
    const body = await request.json();
    if (body?.action === 'begin') return json(devices.begin(body, requestPeer(request)));
    if (body?.action === 'claim') return json(devices.claim(body));
    const auth = devices.authenticate(request.headers.get('authorization'));
    if (['onboard', 'verify', 'report'].includes(body?.action) && !collectorPolicyConfig().enabled) {
      if (isCircuitAcknowledgement(body)) {
        return json({ ok: true, enabled: false, circuitOpen: true, circuitAcknowledged: true, disabled: true });
      }
      return json(disabledCollector, 409);
    }
    const mismatch = wecomBindingStatus(auth.person) === 'mismatch';
    if (body?.action === 'onboard') {
      const { payload } = body;
      if (body.collectorProtocolVersion !== collectorDeviceProtocolVersion || payload?.collectorProtocolVersion !== collectorProtocolVersion) return json(obsoleteCollector, 426);
      if (mismatch) throw new RequestError(403, wecomMismatchMessage, { code: 'ACCOUNT_MISMATCH' });
      if (!auth.row.verifiedState || auth.row.verifiedUntil <= now() || payload?.source !== auth.row.verifiedSource ||
          !['identify', 'batch', 'observe', 'confirm'].includes(payload?.action)) {
        throw new RequestError(403, '请重新核对本机企业微信账号', { code: 'VERIFICATION_EXPIRED' });
      }
      const policy = firstBackfill?.policy(auth);
      if (['other-device', 'organising', 'ready-for-review'].includes(policy?.firstState)) throw new RequestError(409, '请等待首次整理完成');
      if (policy?.firstState === 'collecting' && firstBackfill.get(auth.row.tenant, auth.person.id, auth.row)?.device !== auth.id) {
        throw new RequestError(409, '请重新核验配对电脑');
      }
      if (policy?.firstState === 'collecting' && payload.action === 'batch' &&
          Array.isArray(payload.messages) && payload.messages.some(row => Date.parse(row?.at) > policy.firstCutoff)) {
        throw new RequestError(409, '请将截点后的消息留到日常采集', { code: 'BATCH_CHANGED' });
      }
      const response = await localWeCom.onboard(new Request(request.url, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }), {
        ...auth.actor,
        firstBatch: policy?.firstState === 'collecting' ? firstBackfill.get(auth.row.tenant, auth.person.id, auth.row)?.id : undefined,
        assertCurrent() {
          const current = auth.actor.assertCurrent();
          if (!collectorPolicyConfig().enabled) throw new RequestError(409, disabledCollector.error, disabledCollector);
          if (wecomBindingStatus(current.person) === 'mismatch') {
            throw new RequestError(403, wecomMismatchMessage, { code: 'ACCOUNT_MISMATCH' });
          }
          if (!current.row.verifiedState || current.row.verifiedUntil <= now() || current.row.verifiedSource !== payload.source) {
            throw new RequestError(403, '请重新核对本机企业微信账号', { code: 'VERIFICATION_EXPIRED' });
          }
          const latest = firstBackfill?.policy(current);
          if (latest?.firstState !== policy?.firstState || latest?.firstGeneration !== policy?.firstGeneration ||
              latest?.firstId !== policy?.firstId) {
            throw new RequestError(409, '首次整理批次已更新，请重新核对', { code: 'BACKFILL_CHANGED' });
          }
          return current;
        },
      }, ownedLeadsFor);
      if (response.ok && payload.action === 'confirm') devices.confirmSource(auth);
      return response;
    }
    const leads = () => ownedLeadsFor(auth.person.id).filter(lead => lead.wecom?.corpId === auth.row.corpId &&
      (!lead.wecom.memberId || lead.wecom.memberId === auth.row.userId));
    if (body?.action === 'policy') {
      const cfg = collectorPolicyConfig();
      const interval = cfg.enabled ? intervalFor(leads()) : normalInterval;
      const supported = body.collectorProtocolVersion === collectorDeviceProtocolVersion;
      const row = devices.heartbeat(auth, interval, supported, body.recoverIdle === true);
      if (!cfg.enabled) {
        // The deployed v4 scheduler checks circuitOpen before starting any kind of collection.
        return json({ interval, enabled: false, backfill: false, circuitOpen: true,
          circuitScope: 'company', circuitReason: disabledCollector.error, ...(body.circuitOpen === true && { circuitAcknowledged: true }) });
      }
      const circuit = devices.circuitStatus(row.tenant, row);
      const first = firstBackfill?.policy({ ...auth, row });
      return json({
        interval,
        ...first,
        // Deployed v4 schedulers only know the organising hold. Keep those PCs idle throughout review.
        ...(first?.firstState === 'ready-for-review' && body.supportsFirstImportReview !== true &&
          { firstState: 'organising', batchState: 'ready-for-review' }),
        mode: cfg.mode,
        dailyAt: cfg.dailyAt,
        catchupMissedDay: cfg.catchupMissedDay,
        circuitBreakerEnabled: cfg.circuitBreakerEnabled,
        backfill: supported && !circuit.circuitOpen,
        ...circuit,
        ...(!supported && obsoleteCollector),
        ...(supported && !circuit.circuitOpen && (devices.accountSyncRequested(row) || devices.manualSyncRequested(row)) && { syncNow: true }),
        ...(supported && !circuit.circuitOpen && devices.manualSyncRequested(row) && { manualRunId: row.manualCollection.id }),
      });
    }
    if (body?.action === 'report') {
      if (body.collectorProtocolVersion !== collectorDeviceProtocolVersion) return json(obsoleteCollector, 426);
      return devices.report(auth, body, intervalFor(leads()));
    }
    if (body?.action === 'verify') {
      if (body.collectorProtocolVersion !== collectorDeviceProtocolVersion) return json(obsoleteCollector, 426);
      const ownLeads = leads();
      if (mismatch) {
        devices.rejectSource(auth, intervalFor(ownLeads), false, '企微绑定状态为不匹配（mismatch），请管理员在工作台点「确认是本人账号并重新采集」重置绑定。');
        return json({ state: 'wrong-account', message: wecomMismatchMessage });
      }
      const memberName = devices.memberName(auth.row) || auth.person.name;
      const binding = wecomBindingStatus(auth.actor.assertCurrent().person);
      if (binding === 'mismatch') {
        devices.rejectSource(auth, intervalFor(ownLeads), false, '企微绑定状态为不匹配（mismatch），请管理员在工作台点「确认是本人账号并重新采集」重置绑定。');
        return json({ state: 'wrong-account', message: wecomMismatchMessage });
      }
      const observed = body.observed;
      const expected = { userId: auth.row.userId, name: memberName,
        tenant: auth.row.tenant, corpId: auth.row.corpId, deviceSource: body.source };
      const scopeConflict = archiveScopeConflicts(observed, expected);
      if (scopeConflict) {
        devices.rejectSource(auth, intervalFor(ownLeads), false, '本机企微企业 ID 或来源标识与工作台绑定不一致。');
        return json({ state: 'wrong-account', message: wecomMismatchMessage });
      }
      if (observed?.userId && observed.userId !== expected.userId) {
        devices.rejectSource(auth, intervalFor(ownLeads), true, `本机企微账号（${observed.userId}）与工作台绑定账号（${expected.userId}）不一致。`);
        return json({ state: 'wrong-account', message: wecomMismatchMessage });
      }
      const trusted = devices.acceptAdminTrustedAccount(auth, body.source, observed);
      if (trusted.conflictOwner) {
        devices.rejectSource(auth, intervalFor(ownLeads), false, `此本机企微账号指纹已关联其他在职员工（${trusted.conflictOwner}）。`);
        return json({ state: 'wrong-account', message: wecomMismatchMessage });
      }
      if (!trusted.ok) {
        if (archiveNameConflicts(observed, expected)) {
          devices.rejectSource(auth, intervalFor(ownLeads), false,
            `本机企微显示名「${observed.name}」与工作台绑定名「${memberName}」不一致（若是企微别名/昵称，管理员可点「确认是本人账号并重新采集」直接放行）。`);
          return json({ state: 'wrong-account', message: wecomMismatchMessage });
        }
        if (!checkArchiveAccount(observed, expected, ownLeads)) {
          const profile = confirmableArchiveAccount(observed, expected);
          if (!profile) return json({ state: 'account-identify' });
          const state = devices.observeAccount(auth, body.source, profile);
          if (state !== 'ok') return json({ state });
        }
      }
      const authorize = () => {
        devices.authorizeSource(auth, body.source, observed?.fingerprint, body.archiveCutoffAt);
        return firstBackfill?.start(auth, body.source, ownLeads);
      };
      const batch = storage ? storage.transaction(authorize) : authorize();
      return json({ state: 'ok', ...(batch && { firstBackfill: batch }), externalIds: ownLeads.map(lead => lead.wecom?.externalId).filter(Boolean) });
    }
    return json({ error: '找不到此操作' }, 404);
  }

  function browserPayload(person, isAdmin) {
    const cfg = collectorPolicyConfig();
    const globalBreaker = devices.globalBreakerFor(person.feishu_tenant);
    const issues = isAdmin && devices.devicesNeedingRetry(person.feishu_tenant);
    return {
      devices: devices.list(person.id),
      installation: devices.downloadStatus(),
      collectorPolicy: { mode: cfg.mode, dailyAt: cfg.dailyAt, catchupMissedDay: cfg.catchupMissedDay },
      canManageCircuit: Boolean(isAdmin),
      ...(isAdmin && {
        approvedWeComVersions: devices.approvedWeComVersions(person.feishu_tenant),
        trippedDevices: devices.trippedDevices(person.feishu_tenant),
        startupFailedDevices: issues.filter(item => item.state === 'archive-start-failed'),
        accountIssueDevices: issues.filter(item => ['wrong-account', 'account-confirmation', 'account-identify'].includes(item.state)),
        staleBusyDevices: issues.filter(item => item.state === 'busy') }),
      ...(globalBreaker?.tripped && { globalCircuitBreaker: globalBreaker }),
    };
  }

  function browserState(person, isAdmin) {
    return json(browserPayload(person, isAdmin));
  }

  async function browserRoute(request, person, sessionKey, assertCurrent = () => {}, isAdmin = false, bindingRequired) {
    const url = new URL(request.url);
    const id = url.searchParams.get('pair');
    if (request.method === 'GET') {
      if (bindingRequired && (!isAdmin || id || url.searchParams.has('installer') || url.searchParams.get('download') === '1')) return bindingRequired();
      if (url.searchParams.has('installer')) return devices.downloadInstaller(url.searchParams.get('installer'), person, sessionKey);
      if (url.searchParams.get('download') === '1') return devices.download(person, url.searchParams.get('userId'));
      if (id) return json(devices.pairing(id, person.id, false, sessionKey));
      return browserState(person, isAdmin);
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '提交格式有误' }, 415);
    const body = await request.json();
    assertCurrent();
    if (body?.action === 'trust-device-account') {
      if (!isAdmin) throw new RequestError(403, '请使用管理员账号确认本机企微账号');
      if (body.retry !== false && !collectorPolicyConfig().enabled) return json(disabledCollector, 409);
      const result = devices.trustDeviceAccount(person.id, body.id, { isAdmin, retry: body.retry !== false });
      return json({
        ...browserPayload(person, isAdmin),
        retryQueued: result.retryQueued,
        ...(result.retryNote && { retryNote: result.retryNote }),
        ...(result.manualCollection && { manualCollection: result.manualCollection }),
      });
    }
    if (body?.action === 'approve-wecom-version') {
      if (!isAdmin) throw new RequestError(403, '请使用管理员账号放行企业微信版本');
      if (body.retry !== false && !collectorPolicyConfig().enabled) return json(disabledCollector, 409);
      const result = devices.approveWeComVersion(person.id, body.version, {
        isAdmin, retry: body.retry !== false,
      });
      return json({
        ...browserPayload(person, isAdmin),
        approvedVersion: result.version,
        clearedCount: result.clearedDeviceIds.length,
        retryQueuedCount: result.retryQueuedCount,
      });
    }
    if (body?.action === 'reset-circuit') {
      if (!isAdmin) throw new RequestError(403, '请使用管理员账号解除采集熔断');
      if (body.retry === true && !collectorPolicyConfig().enabled) return json(disabledCollector, 409);
      const result = devices.resetCircuitBreaker(person.id, body.id, {
        isAdmin, global: body.global === true, clearDevices: body.clearDevices === true, retry: body.retry === true,
      });
      return json({
        ...browserPayload(person, isAdmin),
        ...(result.retryQueued !== undefined && { retryQueued: result.retryQueued }),
        ...(result.retryNote && { retryNote: result.retryNote }),
        ...(result.manualCollection && { manualCollection: result.manualCollection }),
      });
    }
    if (body?.action === 'request-sync') {
      if (bindingRequired && !isAdmin) return bindingRequired();
      if (!collectorPolicyConfig().enabled) return json(disabledCollector, 409);
      const manualCollection = devices.requestSync(person.id, body.id, { isAdmin, force: body.force === true });
      return json({ ...browserPayload(person, isAdmin), manualCollection }, 202);
    }
    if (bindingRequired) return bindingRequired();
    if (body?.action === 'download') return devices.download(person, body.userId);
    if (body?.action === 'prepare-install') return json(devices.prepareInstaller(person, sessionKey, body.userId), 201);
    if (body?.action === 'pair') return json(devices.pairing(body.id, person.id, true, sessionKey, body.userId));
    if (body?.action === 'confirm-account') {
      devices.approveAccount(person.id, body.id, body.challenge);
      return json({ devices: devices.list(person.id), installation: devices.downloadStatus() });
    }
    if (body?.action === 'revoke') {
      devices.revoke(person.id, body.id);
      return json({ devices: devices.list(person.id), installation: devices.downloadStatus() });
    }
    return json({ error: '找不到此操作' }, 404);
  }

  return { browserRoute, deviceRoute, legacyReadRejection };
}
