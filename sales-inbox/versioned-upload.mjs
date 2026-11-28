import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createReviewData } from './communication-review.mjs';

export const uploadVersion = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

export function createVersionedUpload({ file, target, url, ErrorType, lookup, send, preflight, matches, recoverMatches = matches,
  prepare = async () => {} }) {
  const data = createReviewData(file);
  const running = new Set();
  const targetKey = uploadVersion(target);
  const scoped = key => targetKey + ':' + key;
  const failure = (status, message, code, retryable) => Object.assign(new ErrorType(status, message), { code, retryable });

  function state(key, fields) {
    const saved = data.get(scoped(key)) ?? {};
    const legacy = data.get(key);
    const receipt = saved.receipt ?? (!saved.operation ? legacy?.receipt : null) ?? null;
    const operation = saved.operation;
    const identityRecordId = saved.identityRecordId || legacy?.identityRecordId || null;
    const syncState = operation?.state === 'unknown' || (!operation && legacy?.pendingCreate) ? 'needs-review'
      : operation?.state === 'not-sent' ? 'retryable' : !receipt ? 'not-uploaded'
        : receipt.targetKey !== targetKey ? 'needs-review'
          : fields !== undefined && receipt.version === uploadVersion(fields) ? 'synced' : 'updated';
    return { receipt, syncState, operation, protections: saved.protections || {}, identityRecordId, saved, legacy };
  }

  function verified(key, id, operation, expected) {
    const urlForRecord = new URL(url);
    urlForRecord.searchParams.set('record', id);
    const receipt = { recordId: id, url: urlForRecord.href, at: new Date().toISOString(), created: !operation.recordId,
      written: Object.keys(operation.fields).length > 0,
      confirmedFields: { ...operation.previousFields, ...operation.fields },
      protectedCount: Object.keys(operation.protections || {}).length,
      version: operation.version, targetKey, target: url, date: operation.date, operationId: operation.id,
      ...(operation.mode && { mode: operation.mode }),
      ...(operation.revision && { revision: operation.revision }) };
    const changed = Object.entries(operation.fields).flatMap(([field, value]) => !isDeepStrictEqual(value, operation.previousFields[field]) ?
      [{ field, before: operation.previousFields[field] ?? null, after: value }] : []);
    saveIfCurrent(scoped(key), expected, { receipt, protections: operation.protections || {},
      ...(operation.mode && { revisions: [...(expected.revisions || []).slice(-31),
        { at: receipt.at, version: receipt.version, mode: receipt.mode, revision: receipt.revision, changed }] }),
      operation: { ...operation, state: 'confirmed', recordId: id } });
    return receipt;
  }

  function saveIfCurrent(id, expected, patch) {
    const updated = data.update(id, current => {
      if (!isDeepStrictEqual(current ?? {}, expected)) throw failure(409, '上传状态已更新，请重新核对原行', 'UPLOAD_BUSY', true);
      return { ...current, ...patch };
    });
    return JSON.parse(JSON.stringify(updated));
  }

  async function recover(key) {
    const id = scoped(key);
    if (running.has(id)) return null;
    const saved = data.get(id);
    if (saved?.operation?.state !== 'unknown') return null;
    running.add(id);
    try {
      await prepare();
      const remote = await lookup(key);
      const operation = saved.operation;
      if (remote && (!operation.recordId || remote.id === operation.recordId) && recoverMatches(remote, operation.fields)) {
        return verified(key, remote.id, operation, saved);
      }
      return null;
    } finally { running.delete(id); }
  }

  async function upload(key, fields, { date, stamp, beforeWrite, planWrite, mode, beforeSubmit } = {}) {
    const id = scoped(key);
    if (running.has(id)) throw failure(409, '这条记录正在上传', 'UPLOAD_BUSY', true);
    running.add(id);
    const version = uploadVersion(fields);
    try {
      preflight?.(target, key, fields);
      await prepare();
      const before = state(key, fields);
      let lastReceipt = before.receipt;
      let expected = before.saved;
      const remote = await lookup(key);
      if (before.identityRecordId && before.identityRecordId !== remote?.id) {
        throw new ErrorType(409, '迁移前的飞书原行暂未匹配，请先核对原行与统一客户 ID。');
      }
      if (before.syncState === 'needs-review' && before.operation?.state === 'unknown') {
        const previousId = before.operation.recordId;
        if (remote && (!previousId || remote.id === previousId) && recoverMatches(remote, before.operation.fields)) {
          data.transaction(() => {
            lastReceipt = verified(key, remote.id, before.operation, expected);
            expected = data.get(id);
          });
          if (lastReceipt.version === version && (!mode || lastReceipt.mode === mode)) return lastReceipt;
        } else if (!previousId || remote?.id !== previousId) {
          throw failure(409, '上次提交的结果待核对，目前不能确定远端是否完成。稍后会重新核对原行。', 'UPLOAD_UNVERIFIED', true);
        }
      } else if (before.syncState === 'needs-review' && !remote && before.legacy?.pendingCreate) {
        throw new ErrorType(409, '旧建行结果还未查到，请核对远端原表；当前保留待核状态。');
      }
      if (!planWrite && before.syncState === 'synced' && (!mode || before.receipt.mode === mode) &&
          remote && remote.id === before.receipt.recordId && matches(remote, fields)) {
        return before.receipt;
      }
      if (before.receipt?.targetKey === targetKey && before.receipt.recordId !== remote?.id) {
        throw new ErrorType(409, '飞书上的原记录已变化，请先核对，避免另建一行。');
      }
      await beforeWrite?.(remote);
      beforeSubmit?.(lastReceipt, remote, before.operation);
      const previousFields = lastReceipt?.confirmedFields || (before.operation?.state === 'confirmed' ? before.operation.fields : {});
      const plan = planWrite?.({ remote, fields, previousFields, protections: before.protections }) || { fields };
      const pending = plan.fields;
      const noChange = remote && (planWrite ? !Object.keys(pending).length
        : mode === 'manual' && lastReceipt?.version === version && lastReceipt.recordId === remote.id && matches(remote, fields));
      const payload = noChange ? {} : stamp ? stamp(pending) : pending;
      const operation = { id: randomUUID(), businessKey: key, target, recordId: remote?.id ?? null,
        version, fields: payload, date, state: 'unknown', submittedAt: new Date().toISOString(),
        previousFields, protections: plan.protections || before.protections,
        ...(mode && { mode, revision: (lastReceipt?.revision || Number(Boolean(lastReceipt))) + 1 }) };
      if (noChange) return verified(key, remote.id, operation, expected);
      expected = saveIfCurrent(id, expected, { operation, protections: operation.protections });
      try { await send(remote?.id, payload); }
      catch (error) {
        if (error.definitelyNotSent) saveIfCurrent(id, expected, { operation: { ...operation, state: 'not-sent' } });
        else throw new ErrorType(502, '上传结果待核对。可以重试核对远端原行，不会盲目新增。');
        throw new ErrorType(502, '本次未发送到飞书，可以安全重试。');
      }
      for (const pause of [0, 350, 900]) {
        if (pause) await delay(pause);
        const row = await lookup(key);
        if (row && (!remote || row.id === remote.id) && matches(row, payload)) return verified(key, row.id, operation, expected);
      }
      throw new ErrorType(502, '飞书还未读回本次内容，已保存待核状态。');
    } finally { running.delete(id); }
  }
  return { upload, state, recover };
}
