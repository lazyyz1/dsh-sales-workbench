import { AsyncLocalStorage } from 'node:async_hooks';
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

export function evidenceActor({ actor, person, session, ownerTenantFor, customerAccess }) {
  return { ...actor, ownerTenantFor, customerAccess, sessionCorpId: session.corpId, personId: person.id, personName: person.name, sessionKind: session.sessionKind, corpId: session.corpId,
    bindingId: session.bindingId, sessionEpoch: session.credentialEpoch, expiresAt: session.expiresAt };
}

export function createMobileEvidence({ storage, folder, tenantKey, screenshotVlm, mobileAi, modelOptions, ai, sandbox, fetchImpl, now,
  queueDossier, onRedlineAlert, onRedlineResolve, reviewOwnerForCard }) {
  const { requireVlm, parse } = createScreenshotVlm({ screenshotVlm, mobileAi, modelOptions, fetchImpl, ai, sandbox });
  const operations = new AsyncLocalStorage();
  const byConnection = new WeakMap();
  const pending = new Set();
  let lifetime = new AbortController();

  function assertCanWrite(db, actor, scope) {
    operations.getStore()?.signal.throwIfAborted();
    return storage.runOn(db, () => {
      const lead = storage.getCustomer(scope.customerId)?.body;
      if (scope.tenantId !== actor.tenantId || scope.corpId !== lead?.wecom?.corpId) throw missing();
      authorizeWrite(lead, { actor, session: { sessionKind: actor.sessionKind, corpId: actor.sessionCorpId },
        customerAccess: actor.customerAccess, workspaceTenant: tenantKey, ownerTenantFor: actor.ownerTenantFor });
      return lead;
    });
  }
  function services(connection) {
    if (storage.readOnly) throw storage.unavailable();
    const db = connection ?? storage.open();
    if (byConnection.has(db)) return byConnection.get(db);
    const evidence = createEvidenceStore(db, { now });
    const redline = createRedlineService(db, { evidenceStore: evidence, now, reviewOwnerForCard, onAlert: onRedlineAlert,
      onResolve: onRedlineResolve, afterCommit: storage.afterCommit });
    const screenshots = createScreenshotService({ db, evidenceStore: evidence, redlineService: redline, assertCanWrite, queueDossier, now,
      recordTouch: (id, event) => storage.runOn(db, () => recordMediaTouch(storage, id, event)),
      recordPainPoint: (id, event) => storage.runOn(db, () => {
        const follow = { ...event, id: randomUUID(), type: 'follow', occurredAt: event.at, recordedAt: event.at,
          channel: '截图', text: '截图确认：挖出痛点', quickTags: ['挖出痛点'], nextAt: '' };
        return storage.updateCustomer(id, lead => ({ ...lead, events: [follow, ...(lead.events ?? [])] }),
          { crmV2Written: true });
      }),
      customerVersion: id => storage.runOn(db, () => storage.getCustomer(id)?.version),
      storageDir: join(folder, 'sales-screenshots'), parseWithVlm({ images }) {
        const { signal, actor, scope } = operations.getStore();
        // 落原图期间权限可能变化，发送给模型前再核对一次。
        assertCanWrite(db, actor, scope);
        return parse(images, signal);
      } });
    const value = { db, evidence, redline, screenshots };
    byConnection.set(db, value);
    return value;
  }
  function snapshot(read) {
    const { db } = services();
    if (db.isTransaction) return storage.runOn(db, read);
    db.exec('BEGIN');
    try { return storage.runOn(db, read); } finally { db.exec('END'); }
  }
  async function screenshot(request, actor, scope, work) {
    const signal = AbortSignal.any([request.signal, lifetime.signal]);
    if (signal.aborted) throw new RequestError(499, '截图请求已取消', { code: 'CLIENT_DISCONNECTED' });
    const operation = operations.run({ signal, actor, scope }, work);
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
  return { screenshotMessages: lead => forLead(lead, readChatMessages, []),
    lastScreenshotAt: lead => forLead(lead, lastScreenshotCommit, null),
    services, snapshot, confirmedBatch, assertCanWrite, requireVlm, screenshot,
    start() {
      const { redline } = services();
      if (lifetime.signal.aborted) lifetime = new AbortController();
      setImmediate(() => Promise.resolve().then(() => redline.drainPendingScans()).catch(error => process.emitWarning(error)));
    },
    async stop() {
      lifetime.abort();
      await Promise.allSettled(pending);
      // 启动恢复和提交后的扫描都在下一轮执行，关闭主库前等它们结束。
      await new Promise(resolve => setImmediate(resolve));
    },
    cleanup: () => services().screenshots.cleanupExpired() };
}
