import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { workbenchFor } from '../store/index.mjs';
import { RequestError } from '../core/request-error.mjs';

// Mirrors the C0 contract inside the standalone Sales package.
export const SALES_DAILY_ATTACH_FIELDS = Object.freeze({ 工作详报: 'url', 有效办公时长: 'number', 核心产出摘要: 'text' });

function cells({ docUrl, docTitle, activeHours, headlineSummary }) {
  const fields = {};
  if (docUrl) {
    const url = typeof docUrl === 'string' && URL.parse(docUrl);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new RequestError(400, '详报链接无效');
    if (docTitle != null && typeof docTitle !== 'string') throw new RequestError(400, '详报标题无效');
    fields.工作详报 = { text: docTitle || '查看工作详报', link: docUrl };
  }
  if (activeHours != null) {
    if (!Number.isFinite(activeHours) || activeHours < 0) throw new RequestError(400, '办公时长无效');
    fields.有效办公时长 = activeHours;
  }
  if (typeof headlineSummary === 'string' && headlineSummary.trim()) fields.核心产出摘要 = headlineSummary;
  return fields;
}

export function attachWorkPulseFields(base, { file, table, url, attachmentTenant, preflight, fieldTypes, prepare,
  lookup, keyFor, aliasesFor, state, callFeishu, syncColumn }) {
  const store = () => workbenchFor(dirname(file));
  const pending = () => store().doc('work-pulse-daily-attachments');
  const queueKey = key => JSON.stringify([attachmentTenant, table, url, key]);
  const running = new Map();
  const baseWrites = new Map();
  const keysFor = (person, date) => [...new Set([...aliasesFor(person.id), person.id])].map(id => keyFor(id, date));
  let schema, expires = 0;
  function types() {
    if (!schema || Date.now() >= expires) {
      expires = Date.now() + 60_000;
      schema = fieldTypes().catch(error => { schema = undefined; throw error; });
    }
    return schema;
  }
  function serialize(keys, work) {
    const next = Promise.allSettled(keys.flatMap(key => [running.get(key), ...(baseWrites.get(key) || [])])).then(work);
    for (const key of keys) running.set(key, next);
    return next.finally(() => { for (const key of keys) if (running.get(key) === next) running.delete(key); });
  }
  async function apply(key, fields, allowLocked) {
    const remoteTypes = await types();
    const matching = Object.keys(SALES_DAILY_ATTACH_FIELDS).filter(name => remoteTypes.get(name) === SALES_DAILY_ATTACH_FIELDS[name]);
    if (!matching.length) return { status: 'skipped-no-columns' };
    const values = Object.fromEntries(matching.filter(name => Object.hasOwn(fields, name)).map(name => [name, fields[name]]));
    const names = Object.keys(values);
    if (!names.length) return { status: 'skipped-no-values' };
    await prepare();
    const remote = await lookup(key);
    const [date, id] = key.split('|');
    const locked = [key, ...aliasesFor(id).map(alias => keyFor(alias, date))].some(k => {
      const { receipt, operation } = state(k);
      return [receipt?.mode, operation?.mode].some(mode => ['withdrawn', 'manual'].includes(mode));
    });
    if (!allowLocked && (locked || ['已撤回', '人工定版', '已人工定版'].includes(remote?.fields.数据状态))) return { status: 'skipped-locked' };
    preflight?.(['daily', table, url], key, values);
    if (!remote) return { status: 'queued-awaiting-base-row' };
    await callFeishu('+record-upsert', ['--record-id', remote.id, '--json', JSON.stringify(values)], table);
    const condition = { logic: 'and', conditions: [[syncColumn, '==', remote.fields.同步键]] };
    const read = await callFeishu('+record-list', ['--limit', '2', '--format', 'json', '--filter-json', JSON.stringify(condition),
      ...names.flatMap(name => ['--field-id', name])], table);
    if (read.has_more || read.record_id_list?.length !== 1 || read.record_id_list[0] !== remote.id || !names.every(name => {
      const value = read.data?.[0]?.[read.fields.indexOf(name)];
      return name === '工作详报' ? value?.link === values[name].link && value.text === values[name].text : value === values[name];
    })) throw new RequestError(502, '飞书尚未读回日报补充字段');
    return { status: 'attached', recordId: remote.id };
  }
  async function flush(person, date, requested) {
    const key = keyFor(person.id, date);
    let outcome;
    for (const k of keysFor(person, date)) {
      const queued = pending().get(queueKey(k));
      if (!queued) continue;
      for (const job of queued.jobs) {
        const result = await apply(key, job.fields, job.allowLocked);
        if (result.status === 'queued-awaiting-base-row') return result;
        if (job.id === requested) outcome = result;
        store().transaction(() => {
          if (job.commandKey) store().doc('work-pulse-commands').update(job.commandKey, row => row && { ...row, result });
          const rest = pending().get(queueKey(k)).jobs.slice(1);
          if (rest.length) pending().set(queueKey(k), { ...queued, jobs: rest });
          else pending().delete(queueKey(k));
        });
      }
    }
    return outcome;
  }
  function baseWrite(person, date, work) {
    const keys = keysFor(person, date);
    const attachments = keys.map(key => running.get(key)).filter(Boolean);
    if (attachments.length) return Promise.allSettled(attachments).then(() => baseWrite(person, date, work));
    const write = work(); // Keep synchronous base validation and its existing concurrent-upload guard.
    for (const key of keys) {
      if (!baseWrites.has(key)) baseWrites.set(key, new Set());
      baseWrites.get(key).add(write);
    }
    return write.finally(() => {
      for (const key of keys) {
        const writes = baseWrites.get(key);
        writes.delete(write);
        if (!writes.size) baseWrites.delete(key);
      }
    }).then(async receipt => {
      if (receipt) await serialize(keys, () => flush(person, date)).catch(() => {});
      return receipt; // An attachment failure leaves the verified base receipt and queued job intact.
    });
  }
  return { ...base,
    upload(person, date, ...args) {
      return baseWrite(person, date, () => base.upload(person, date, ...args));
    },
    recover(person, date) { return baseWrite(person, date, () => base.recover(person, date)); },
    attachExtensions(person, date, values, { allowLocked = false, commandKey } = {}) {
      const key = keyFor(person.id, date);
      return serialize(keysFor(person, date), async () => {
        const fields = cells(values);
        const id = commandKey || randomUUID();
        pending().update(queueKey(key), prior => {
          if (prior?.jobs.some(j => j.id === id)) return prior;
          return { personId: person.id, date, jobs: [...(prior?.jobs || []), { id, fields, allowLocked: allowLocked === true, commandKey }] };
        });
        return flush(person, date, id);
      });
    },
    async retryAttachments(stopped) {
      let failure;
      for (const [k, job] of pending().entries()) {
        if (stopped()) break;
        const key = keyFor(job.personId, job.date);
        if (k !== queueKey(key)) continue;
        const person = { id: job.personId };
        try { await serialize(keysFor(person, job.date), () => flush(person, job.date)); }
        catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    },
  };
}
