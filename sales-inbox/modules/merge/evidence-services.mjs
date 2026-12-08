import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { RequestError } from '../../core/request-error.mjs';
import { createEvidenceStore } from '../evidence-guard/evidence.mjs';
import { createRedlineService } from '../evidence-guard/redline.mjs';
import { createScreenshotService } from '../evidence-guard/screenshots.mjs';
import { authorizeWrite, missing } from '../mobile-api/shared.mjs';
import { confirmedBatchFromEvidence } from './callbacks.mjs';
import { screenshotVlmParser } from './screenshot-vlm.mjs';

export function evidenceActor({ actor, person, session }) {
  return { ...actor, personId: person.id, sessionKind: session.sessionKind, corpId: session.corpId,
    bindingId: session.bindingId, sessionEpoch: session.credentialEpoch, expiresAt: session.expiresAt };
}

export function createMobileEvidence({ storage, folder, tenantKey, screenshotVlm, sandbox, fetchImpl, now }) {
  const parse = screenshotVlmParser(screenshotVlm, { fetchImpl, sandbox });
  const operations = new AsyncLocalStorage();
  const byConnection = new WeakMap();
  const pending = new Set();
  let lifetime = new AbortController();

  function assertCanWrite(db, actor, scope) {
    operations.getStore()?.signal.throwIfAborted();
    return storage.runOn(db, () => {
      const lead = storage.getCustomer(scope.customerId)?.body;
      if (!scope.tenantId || scope.tenantId !== tenantKey() || actor.tenantId !== scope.tenantId ||
          actor.corpId !== scope.corpId || (lead?.tenantKey != null && lead.tenantKey !== scope.tenantId)) throw missing();
      authorizeWrite(lead, { actor, session: actor });
      return lead;
    });
  }
  function services() {
    if (storage.readOnly) throw storage.unavailable();
    const db = storage.open();
    if (byConnection.has(db)) return byConnection.get(db);
    const evidence = createEvidenceStore(db, { now });
    const redline = createRedlineService(db, { evidenceStore: evidence, now });
    const screenshots = createScreenshotService({ db, evidenceStore: evidence, assertCanWrite, now,
      storageDir: join(folder, 'sales-screenshots'), parseWithVlm({ images }) {
        const { signal, actor, scope } = operations.getStore();
        // 落原图期间权限可能变化，发送给模型前再核对一次。
        assertCanWrite(db, actor, scope);
        return parse(images, signal);
      },
      onCommitted({ tenantKey, corpId, customerId, messages }) {
        const ownerId = storage.getCustomer(customerId)?.body.owner?.id;
        for (const message of messages) redline.scanAndCreate({ tenantKey, corpId, customerId, ownerId, evidence: message });
      } });
    const value = { db, evidence, redline, screenshots };
    byConnection.set(db, value);
    return value;
  }
  function requireVlm() {
    if (!parse) throw new RequestError(503, '尚未配置截图识别服务', { code: 'VLM_UNCONFIGURED' });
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
      if (!tenant || storage.read(db => db.prepare('SELECT feishu_tenant FROM people WHERE id=?').get(input.personId)?.feishu_tenant) !== tenant) return null;
      return confirmedBatchFromEvidence(services().evidence, { tenantKey: tenant, getCustomer(id) {
        const row = storage.getCustomer(id);
        return row?.body.tenantKey && row.body.tenantKey !== tenant ? null : row;
      } })(input);
    });
  }
  return { services, snapshot, confirmedBatch, assertCanWrite, requireVlm, screenshot,
    start() { services(); if (lifetime.signal.aborted) lifetime = new AbortController(); },
    async stop() {
      lifetime.abort();
      await Promise.allSettled(pending);
      // A 在提交后用 setImmediate 扫描红线，关闭主库前等它结束。
      await new Promise(resolve => setImmediate(resolve));
    },
    cleanup: () => services().screenshots.cleanupExpired() };
}
