import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { workbenchFor } from '../store/index.mjs';
import { RequestError } from '../core/request-error.mjs';
import { dailyAccountDirectory } from '../daily-accounts.mjs';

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
  const commands = () => store().doc('work-pulse-commands');
  const accounts = () => store().read(db => dailyAccountDirectory(db, attachmentTenant).accounts);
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
  // 队列与命令仍按人，补写和基础上传共用工作号的锁。等在途上传结束后再选首个有回执的号。
  function serialize(person, date, work, directory = accounts()) {
    const rows = [...directory].filter(([, a]) => a.tenant === attachmentTenant && a.employeeId === person.id && !a.ignored)
      .sort(([a], [b]) => a.localeCompare(b)).map(([id]) => keyFor(id, date));
    const keys = [...keysFor(person, date), ...rows];
    const next = Promise.allSettled(keys.flatMap(key => [running.get(key), ...(baseWrites.get(key) || [])]))
      .then(() => work(rows.find(key => state(key).receipt)));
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
    const { receipt, operation } = state(key);
    const locked = [receipt?.mode, operation?.mode].some(mode => ['withdrawn', 'manual'].includes(mode));
    if (!allowLocked && (locked || ['已撤回', '人工定版', '已人工定版'].includes(remote?.fields.数据状态))) return { status: 'skipped-locked' };
    preflight?.(['daily', table, url], key, values);
    if (!remote || remote.id !== receipt?.recordId) return { status: 'queued-awaiting-base-row' };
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
  async function flush(person, date, key, requested) {
    if (!key) return { status: 'queued-awaiting-base-row' };
    let outcome;
    for (const k of keysFor(person, date)) {
      const queued = pending().get(queueKey(k));
      if (!queued) continue;
      for (const job of queued.jobs) {
        const result = await apply(key, job.fields, job.allowLocked);
        if (result.status === 'queued-awaiting-base-row') return result;
        if (job.id === requested) outcome = result;
        store().transaction(() => {
          if (job.commandKey) commands().update(job.commandKey, row => ({ ...row, result }));
          const rest = pending().get(queueKey(k)).jobs.slice(1);
          if (rest.length) pending().set(queueKey(k), { ...queued, jobs: rest });
          else pending().delete(queueKey(k));
        });
      }
    }
    return outcome;
  }
  async function flushAfterUpload(account, date) {
    if (!attachmentTenant || !account.id.startsWith('WA-') || !pending().entries().some(([, job]) => job.date === date)) return;
    const directory = accounts();
    const id = directory.get(account.id)?.employeeId;
    if (!id) return;
    const person = { id };
    await serialize(person, date, key => flush(person, date, key), directory);
  }
  function baseWrite(account, date, work) {
    const key = keyFor(account.id, date);
    const attachment = running.get(key);
    if (attachment) return attachment.catch(() => {}).then(() => baseWrite(account, date, work));
    const write = work(); // Keep synchronous base validation and its existing concurrent-upload guard.
    const writes = baseWrites.get(key) || new Set();
    writes.add(write);
    baseWrites.set(key, writes);
    return write.finally(() => {
      writes.delete(write);
      if (!writes.size) baseWrites.delete(key);
    }).then(async receipt => {
      if (receipt) await flushAfterUpload(account, date).catch(() => {});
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
      return serialize(person, date, async rowKey => {
        const previous = commandKey && commands().get(commandKey)?.result;
        if (previous && previous.status !== 'queued-awaiting-base-row') return previous;
        const fields = cells(values);
        const id = commandKey || randomUUID();
        pending().update(queueKey(key), prior => {
          if (prior?.jobs.some(j => j.id === id)) return prior;
          return { personId: person.id, date, jobs: [...(prior?.jobs || []), { id, fields, allowLocked: allowLocked === true, commandKey }] };
        });
        return flush(person, date, rowKey, id);
      });
    },
    async retryAttachments(stopped) {
      let failure;
      for (const [k, job] of pending().entries()) {
        if (stopped()) break;
        const key = keyFor(job.personId, job.date);
        if (k !== queueKey(key)) continue;
        const person = { id: job.personId };
        try { await serialize(person, job.date, key => flush(person, job.date, key)); }
        catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    },
  };
}
