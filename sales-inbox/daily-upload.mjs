import { basename, dirname } from 'node:path';
import { createDailyViews } from './daily-views.mjs';
import { workbenchFor } from './store/index.mjs';
import { files } from './store/layout.mjs';
import { createVersionedUpload, uploadVersion } from './versioned-upload.mjs';
import { attachWorkPulseFields } from './work-pulse-bridge/daily-attachments.mjs';
export { attachWorkPulseFields };

// 人员日报（飞书「客户跟进档案（工作台）」知识库里的「人员日报」表）：一个接待企微号一天一行，只留看得懂、有数据来源的列。
export const dailyUploadFields = {
  同步键: 'text', 日期: 'datetime', 销售: 'text',
  新加好友: 'number', 有效沟通: 'number', 打电话: 'number',
  成交单数: 'number', 成交金额: 'number', 收款金额: 'number',
  数据状态: 'text',
};
export class DailyUploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createDailyUpload({ file, table, url, callFeishu, dateFor, aliasesFor = () => [],
  viewOptions, preflight, fieldMapping = {}, atDate, attachmentTenant = '' }) {
  const required = dailyUploadFields;
  const columns = Object.keys(required);
  const remoteName = name => fieldMapping[name] || name;
  const encode = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [remoteName(key), value]));
  const coreColumns = columns;
  let activeColumns = columns;
  let schema;
  const keyFor = (id, date) => date + '|' + id;

  async function fieldTypes() {
    const result = await callFeishu('+field-list', [], table);
    if (!Array.isArray(result.fields)) throw new DailyUploadError(502, '无法读取飞书人员日报的字段');
    return new Map(result.fields.map(field => [field.name, field.type]));
  }

  function prepare() {
    schema ??= (async () => {
      const fields = await fieldTypes();
      const wrongType = columns.filter(name => fields.has(remoteName(name)) && fields.get(remoteName(name)) !== required[name]);
      const missingCore = coreColumns.filter(name => !fields.has(remoteName(name)));
      const mismatch = [...missingCore, ...wrongType];
      if (mismatch.length) {
        throw new DailyUploadError(409, '请核对飞书日报字段及类型：' + mismatch.join('、'));
      }
      activeColumns = columns.filter(name => fields.get(remoteName(name)) === required[name]);
    })().catch(error => {
      schema = undefined;
      throw error;
    });
    return schema;
  }

  async function lookupExact(key) {
    const condition = JSON.stringify({ logic: 'and', conditions: [[remoteName('同步键'), '==', key]] });
    const result = await callFeishu('+record-list', ['--limit', '2', '--format', 'json', '--filter-json', condition,
      ...activeColumns.flatMap(name => ['--field-id', remoteName(name)])], table);
    if (!Array.isArray(result.fields) || !Array.isArray(result.data) || !Array.isArray(result.record_id_list) ||
        result.record_id_list.length !== result.data.length || !activeColumns.every(name => result.fields.includes(remoteName(name)))) {
      throw new DailyUploadError(502, '无法核对飞书人员日报的记录');
    }
    if (result.record_id_list.length > 1 || result.has_more) throw new DailyUploadError(409, '这个销售和日期有重复日报，请先核对');
    if (!result.record_id_list.length) return null;
    const id = result.record_id_list[0];
    const fields = Object.fromEntries(activeColumns.map(name => [name, result.data[0][result.fields.indexOf(remoteName(name))]]));
    if (fields.同步键 !== key || !/^rec[A-Za-z0-9_]+$/.test(id)) throw new DailyUploadError(409, '飞书返回的日报同步键不一致');
    return { id, fields };
  }

  async function lookup(key) {
    const direct = await lookupExact(key);
    const split = key.indexOf('|');
    if (key.slice(split + 1).startsWith('WA-')) return direct;
    const oldKeys = aliasesFor(key.slice(split + 1)).map(id => key.slice(0, split + 1) + id);
    let remote = direct;
    for (const old of oldKeys) {
      const row = await lookupExact(old);
      if (remote && row && remote.id !== row.id) throw new DailyUploadError(409, '人员合并前后存在多条飞书日报，请先核对');
      remote ||= row;
    }
    return remote;
  }

  function reportFields(person, date, { metrics, activity }, mode) {
    return {
      同步键: keyFor(person.id, date), 销售: person.name, 日期: atDate ? atDate(date) : date + 'T00:00:00+08:00',
      新加好友: metrics.wechatAdded ?? 0, 有效沟通: metrics.communicationConfirmed ?? 0, 打电话: metrics.phoneCalls ?? activity.phoneCalls ?? 0,
      成交单数: metrics.sales ?? 0, 成交金额: metrics.saleAmount ?? 0, 收款金额: metrics.paymentAmount ?? 0,
      数据状态: mode === 'withdrawn' ? '已撤回' : '已确认',
    };
  }

  const filterActive = fields => Object.fromEntries(activeColumns.map(name => [name, fields[name]]));
  const matches = (row, fields) => activeColumns.every(name => {
    if (name !== '日期') return row.fields[name] === fields[name];
    const expected = fields[name], actual = row.fields[name];
    const instant = value => typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
    return Number.isFinite(instant(expected)) && Number.isFinite(instant(actual)) &&
      dateFor(actual) === dateFor(expected) && Boolean(dateFor(expected));
  });
  const target = ['daily', table, url];
  const transfer = createVersionedUpload({ file, target, url, ErrorType: DailyUploadError, lookup, prepare, preflight,
    send: (id, fields) => callFeishu('+record-upsert', [...(id ? ['--record-id', id] : []), '--json', JSON.stringify(encode(filterActive(fields)))], table),
    matches,
    recoverMatches: (row, fields) => matches({ ...row, fields: { ...row.fields, 同步键: fields.同步键 } }, fields),
  });
  function visibleReceipt(receipt) {
    if (!receipt?.confirmedFields) return receipt;
    const confirmedFields = Object.fromEntries(Object.entries(receipt.confirmedFields)
      .filter(([name]) => Object.hasOwn(dailyUploadFields, name)));
    return { ...receipt, confirmedFields };
  }
  const base = {
    url, ensureViews: viewOptions && createDailyViews({ ...viewOptions, callFeishu, table, fieldMapping }),
    upload(person, date, readReport, { beforeWrite, mode } = {}) {
      return transfer.upload(keyFor(person.id, date), reportFields(person, date, readReport(), mode), { date, beforeWrite, mode,
        beforeSubmit(receipt, remote, operation) {
          if (['automatic', 'backfill'].includes(mode) && [receipt?.mode, operation?.mode].some(mode => ['withdrawn', 'manual'].includes(mode))) {
            throw new DailyUploadError(409, '人工定版或撤回已锁定日报');
          }
          if (mode === 'withdrawn' && !remote) throw new DailyUploadError(409, '这一天还没有可撤回的飞书日报');
        } }).then(visibleReceipt);
    },
    recover: (person, date) => transfer.recover(keyFor(person.id, date)).then(visibleReceipt),
    // 只取当前目标当天的按号键，兼容旧的无前缀键。是否确有回执仍交给 receipt 判断。
    accountIds(date) {
      const storage = workbenchFor(dirname(file));
      if (storage.readOnly && !storage.sqlite) return;
      const namespace = files[basename(file)] || basename(file);
      const pattern = keyFor('WA-*', date);
      return storage.read(db => {
        const keys = db.prepare(`SELECT substr(key, instr(key, '|') + 1) AS id FROM documents WHERE namespace=? AND key GLOB ?`);
        return [...keys.all(namespace, uploadVersion(target) + ':' + pattern), ...keys.all(namespace, pattern)].map(row => row.id);
      });
    },
    receipt: (personId, date) => visibleReceipt(transfer.state(keyFor(personId, date)).receipt),
    status(person, date, report) {
      const fields = reportFields(person, date, report);
      const { receipt, syncState, operation } = transfer.state(keyFor(person.id, date), fields);
      const visible = visibleReceipt(receipt);
      const unchanged = syncState === 'updated' && receipt?.confirmedFields &&
        uploadVersion(visible.confirmedFields) === uploadVersion(fields);
      return { receipt: visible, syncState: unchanged ? 'synced' : syncState, ...(operation?.state === 'unknown' && { operationPending: true,
        operationExistingRecord: Boolean(operation.recordId), operationMode: operation.mode || null }) };
    },
  };
  return attachWorkPulseFields(base, { file, table, url, attachmentTenant, preflight, fieldTypes, prepare,
    lookup, keyFor, aliasesFor, state: transfer.state, callFeishu, syncColumn: remoteName('同步键') });
}
