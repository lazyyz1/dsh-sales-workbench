import { recordArchiveChange } from '../../followup-submissions.mjs';
import { setupSpeakerStore } from './speaker-store.mjs';
import { setupCallPositions, decorateCalls } from './call-positions.mjs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { RequestError } from '../../core/request-error.mjs';
import { recordMediaTouch } from '../crm-v2/touch.mjs';
import { createEvidenceStore, lastScreenshotCommit, readChatMessages } from '../evidence-guard/evidence.mjs';
import { createRedlineService } from '../evidence-guard/redline.mjs';
import { createScreenshotService } from '../evidence-guard/screenshots.mjs';
import { authorizeWrite, missing } from '../mobile-api/shared.mjs';
import { confirmedBatchFromEvidence } from './callbacks.mjs';
import { createScreenshotVlm } from './screenshot-vlm.mjs';
import { createScreenshotJobs } from './screenshot-jobs.mjs';

export function evidenceActor({ actor, person, session, ownerTenantFor, customerAccess }) {
  return { ...actor, ownerTenantFor, customerAccess, sessionCorpId: session.corpId, personId: person.id, personName: person.name, sessionKind: session.sessionKind, corpId: session.corpId,
    bindingId: session.bindingId, sessionEpoch: session.credentialEpoch, expiresAt: session.expiresAt };
}

export function createMobileEvidence({ enqueuePrivateReview, storage, folder, tenantKey, env, screenshotVlm, uploadFeedback, mobileAi, modelOptions, ai, sandbox, fetchImpl, now,
  queueDossier, reconcileAutoStage, onRedlineAlert, onRedlineResolve, reviewOwnerForCard, resolveSalesTask }) {
  const screenshotParser = createScreenshotVlm({ screenshotVlm, mobileAi, modelOptions, fetchImpl, ai, sandbox });
  const { requireVlm, parse } = screenshotParser;
  let pool;
  const byConnection = new WeakMap();
  const pending = new Set();
  let lifetime = new AbortController();

  function assertCanWrite(db, actor, scope) {
    return storage.runOn(db, () => {
      const lead = storage.getCustomer(scope.customerId)?.body;
      if (scope.tenantId !== actor.tenantId || scope.corpId !== lead?.wecom?.corpId) throw missing();
      authorizeWrite(lead, { actor, session: { sessionKind: actor.sessionKind, corpId: actor.sessionCorpId },
        customerAccess: actor.customerAccess, workspaceTenant: tenantKey, ownerTenantFor: actor.ownerTenantFor });
      return lead;
    });
  }
  function onConnection(db) {
    if (storage.readOnly) throw storage.unavailable();
    if (byConnection.has(db)) return byConnection.get(db);
    const evidence = createEvidenceStore(db, { now, onBatchRevoked(id) {
      storage.runOn(db, () => storage.afterCommit(() => reconcileAutoStage?.(id)));
    } });
    setupCallPositions(db);
    setupSpeakerStore(db);
    const redline = createRedlineService(db, { evidenceStore: evidence, now, reviewOwnerForCard, onAlert: onRedlineAlert,
      onResolve: onRedlineResolve, afterCommit: storage.afterCommit });
    const screenshots = createScreenshotService({ sourceEnv: env, enqueuePrivateReview, db, evidenceStore: evidence, redlineService: redline, assertCanWrite, now,
      requireAutomaticGuard: true,
      // 回执版本包含规则评级和阶段变更。独立截图写事务结束后再唤醒模型队列。
      onFiled: id => reconcileAutoStage?.(id),
      queueDossier(id, connection, event) {
        if (event) storage.runOn(connection, () => recordArchiveChange(storage, id, 'screenshot', event.sourceId, event.at));
        queueDossier?.(id, connection);
      },
      canRead: (actor, id, corpId) => storage.runOn(db, () => {
        const lead = storage.getCustomer(id)?.body;
        return lead?.wecom?.corpId === corpId && Boolean(actor.customerAccess.snapshot({
          actor, workspaceTenant: tenantKey, ownerTenantFor: actor.ownerTenantFor, session: { sessionKind: actor.sessionKind },
        }).access(lead));
      }),
      recordTouch: (id, event) => storage.runOn(db, () => {
        recordMediaTouch(storage, id, event);
        reconcileAutoStage?.(id, { triggerGrade:false, inspect:true, evidenceChanged:true });
      }),
      recordPainPoint: (id, event) => storage.runOn(db, () => {
        const follow = { ...event, id: randomUUID(), type: 'follow', occurredAt: event.at, recordedAt: event.at,
          channel: '截图', text: '截图确认：挖出痛点', quickTags: ['挖出痛点'], nextAt: '' };
        return storage.updateCustomer(id, lead => ({ ...lead, events: [{ ...follow, workMemberId:lead.wecom?.memberId }, ...(lead.events ?? [])] }),
          { crmV2Written: true });
      }),
      customerVersion: id => storage.runOn(db, () => storage.getCustomer(id)?.version),
      storageDir: join(folder, 'sales-screenshots') });
    const value = { db, evidence, redline, screenshots };
    byConnection.set(db, value);
    return value;
  }
  function services(connection) {
    const value = onConnection(connection ?? storage.open());
    if (!connection) {
      pool ??= createScreenshotJobs({ db: value.db, storage, screenshots: value.screenshots, config: screenshotVlm, env, uploadFeedback,
        now, parse, requireVlm, assertCanWrite, resolveActor: (person, grant) => evidenceActor(resolveSalesTask(person, grant)) });
      value.jobs = pool;
    }
    return value;
  }
  function snapshot(read) {
    const { db } = services();
    if (db.isTransaction) return storage.runOn(db, read);
    db.exec('BEGIN');
    try { return storage.runOn(db, read); } finally { db.exec('END'); }
  }
  async function screenshot(request, work, { background = false } = {}) {
    // 异步上传已完整读完 multipart，之后的落盘和入队只随 Core 停服取消。
    const signal = background ? lifetime.signal : AbortSignal.any([request.signal, lifetime.signal]);
    if (signal.aborted) throw new RequestError(499, '截图请求已取消', { code: 'CLIENT_DISCONNECTED' });
    const operation = work(signal);
    pending.add(operation);
    try { return await operation; }
    catch (error) {
      if (signal.aborted) throw new RequestError(499, '截图请求已取消', { code: 'CLIENT_DISCONNECTED' });
      throw error;
    } finally { pending.delete(operation); }
  }
  function confirmedBatch(input) {
    return snapshot(() => {
      const tenant = tenantKey();
      if (!tenant || !input.bindingId || !input.personId) return null;
      const binding = storage.read(db => db.prepare(`SELECT b.corp_id FROM employee_wecom_accounts b
        JOIN people p ON p.id=b.employee_id WHERE p.feishu_tenant=? AND p.id=? AND b.id=?
        AND b.status='active' AND b.binding_status='verified'`).get(tenant, input.personId, input.bindingId));
      if (!binding) return null;
      return confirmedBatchFromEvidence(services().evidence, { tenantKey: tenant, getCustomer(id) {
        const row = storage.getCustomer(id);
        return row?.body.wecom?.corpId === binding.corp_id && (row.body.tenantKey == null || row.body.tenantKey === tenant) ? row : null;
      } })(input);
    });
  }
  function forLead(lead, read, fallback) {
    const tenant = tenantKey();
    if (!tenant || !lead.wecom?.corpId || (lead.tenantKey != null && lead.tenantKey !== tenant) ||
        (storage.readOnly && !storage.sqlite)) return fallback;
    return storage.read(db => read(db, tenant, lead.wecom.corpId, lead.id));
  }
  function queueMaterial(id, db) {
    queueDossier?.(id, db);
    storage.afterCommit(() => reconcileAutoStage?.(id, { evidenceChanged:true }));
  }
  return { queueDossier:queueMaterial, screenshotMessages: lead => forLead(lead, (db,...args) =>
    decorateCalls(db,...args,readChatMessages(db,...args)), []),
    submittedMessages: (lead,since) => forLead(lead, (db,...args) =>
      decorateCalls(db,...args,readChatMessages(db,...args,since)), []),
    lastScreenshotAt: lead => forLead(lead, lastScreenshotCommit, null),
    services, snapshot, confirmedBatch, assertCanWrite, requireVlm, screenshot, screenshotParser,
    start() {
      const { redline, jobs } = services();
      if (lifetime.signal.aborted) lifetime = new AbortController();
      jobs.start();
      setImmediate(() => Promise.resolve().then(() => redline.drainPendingScans()).catch(error => process.emitWarning(error)));
    },
    async stop() {
      lifetime.abort();
      await pool?.stop();
      await Promise.allSettled(pending);
      pool = undefined;
      // 启动恢复和提交后的扫描都在下一轮执行，关闭主库前等它们结束。
      await new Promise(resolve => setImmediate(resolve));
    },
    cleanup() {
      const { jobs, screenshots } = services();
      jobs.cleanup();
      return screenshots.cleanupExpired();
    } };
}
