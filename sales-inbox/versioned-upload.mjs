import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createReviewData } from './communication-review.mjs';

export const uploadVersion = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

export function createVersionedUpload({ file, target, url, ErrorType, lookup, send, matches, prepare = async () => {} }) {
  const { load, store } = createReviewData(file);
  const running = new Set();
  const targetKey = uploadVersion(target);
  const scoped = key => targetKey + ':' + key;

  function state(key, fields) {
    const records = load();
    const saved = records[scoped(key)] ?? {};
    const receipt = saved.receipt ?? (!saved.operation ? records[key]?.receipt : null) ?? null;
    const operation = saved.operation;
    const syncState = operation?.state === 'unknown' || (!operation && records[key]?.pendingCreate) ? 'needs-review'
      : operation?.state === 'not-sent' ? 'retryable' : !receipt ? 'not-uploaded'
        : receipt.targetKey !== targetKey ? 'needs-review'
          : receipt.version === uploadVersion(fields) ? 'synced' : 'updated';
    return { receipt, syncState, operation };
  }

  function verified(key, id, operation) {
    const urlForRecord = new URL(url);
    urlForRecord.searchParams.set('record', id);
    const receipt = { recordId: id, url: urlForRecord.href, at: new Date().toISOString(), created: !operation.recordId,
      version: operation.version, targetKey, target: url, date: operation.date, operationId: operation.id };
    store(scoped(key), { receipt, operation: { ...operation, state: 'confirmed', recordId: id } });
    return receipt;
  }

  async function upload(key, fields, { date, stamp, beforeWrite } = {}) {
    const id = scoped(key);
    if (running.has(id)) throw new ErrorType(409, '这条记录正在上传');
    running.add(id);
    const version = uploadVersion(fields);
    try {
      await prepare();
      const before = state(key, fields);
      const remote = await lookup(key);
      if (before.syncState === 'needs-review' && before.operation?.state === 'unknown') {
        const previousId = before.operation.recordId;
        if (remote && (!previousId || remote.id === previousId) && matches(remote, before.operation.fields)) {
          const recovered = verified(key, remote.id, before.operation);
          if (recovered.version === version) return recovered;
        } else if (!previousId || remote?.id !== previousId) {
          throw new ErrorType(409, '上次提交的结果待核对，目前不能确定远端是否完成。请稍后重新核对原行。');
        }
      } else if (before.syncState === 'needs-review' && !remote && load()[key]?.pendingCreate) {
        throw new ErrorType(409, '旧建行结果还未查到，请核对远端原表；当前保留待核状态。');
      }
      if (before.syncState === 'synced' && remote && remote.id === before.receipt.recordId && matches(remote, fields)) {
        return before.receipt;
      }
      if (before.receipt?.targetKey === targetKey && before.receipt.recordId !== remote?.id) {
        throw new ErrorType(409, '飞书上的原记录已变化，请先核对，避免另建一行。');
      }
      await beforeWrite?.(remote);
      const payload = stamp ? stamp(fields) : fields;
      const operation = { id: randomUUID(), businessKey: key, target, recordId: remote?.id ?? null,
        version, fields: payload, date, state: 'unknown', submittedAt: new Date().toISOString() };
      store(id, { operation });
      try { await send(remote?.id, payload); }
      catch (error) {
        if (error.definitelyNotSent) store(id, { operation: { ...operation, state: 'not-sent' } });
        else throw new ErrorType(502, '上传结果待核对。可以重试核对远端原行，不会盲目新增。');
        throw new ErrorType(502, '本次未发送到飞书，可以安全重试。');
      }
      for (const pause of [0, 350, 900]) {
        if (pause) await delay(pause);
        const row = await lookup(key);
        if (row && (!remote || row.id === remote.id) && matches(row, payload)) return verified(key, row.id, operation);
      }
      throw new ErrorType(502, '飞书还未读回本次内容，已保存待核状态。');
    } finally { running.delete(id); }
  }
  return { upload, state };
}
