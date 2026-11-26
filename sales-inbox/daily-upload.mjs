import { createVersionedUpload } from './versioned-upload.mjs';

export const dailyUploadFields = {
  同步键: 'text', 统计日期: 'datetime', 销售: 'text', 跟进记录: 'number', 电话客户: 'number',
  成功加微: 'number', 有效沟通: 'number', 预约: 'number', 实际完成诊断: 'number',
  新增线索: 'number', 成交: 'number', 付款: 'number', 退款: 'number', 事实版本: 'text',
  统计状态: 'text', 待核及复核: 'number', 来源说明: 'text',
};
export const dailyFirstResponseFields = {
  已首响数: 'number', 平均首响分钟: 'number', 首响中位分钟: 'number', 首响超时数: 'number', 首响未知数: 'number',
  首响进线批次: 'number', 首响接管批次: 'number', 首响按时批次: 'number', 首响未达标批次: 'number',
};

export class DailyUploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createDailyUpload({ file, table, url, callFeishu, dateFor, aliasesFor = () => [], firstResponseColumns = false,
  preflight, fieldMapping = {}, atDate }) {
  const required = { ...dailyUploadFields, ...(firstResponseColumns && dailyFirstResponseFields) };
  const columns = Object.keys(required);
  const remoteName = name => fieldMapping[name] || name;
  const encode = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [remoteName(key), value]));
  const coreColumns = ['同步键', '统计日期', '销售'];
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
    const pending = (metrics.communicationPending || 0) + (metrics.appointmentPending || 0) +
      (metrics.diagnosisPending || 0) + (metrics.reviewNeeded || 0);
    const coverage = Object.entries({ lead: '新增线索', sale: '成交', payment: '付款' }).map(([kind, name]) => {
      const value = metrics.coverage?.[kind];
      return name + (value?.missing !== false ? '缺来源' : '可统计') + '（覆盖自 ' + (value?.start ?? '未登记') + '）';
    });
    return {
        同步键: keyFor(person.id, date), 销售: person.name, 统计日期: atDate ? atDate(date) : date + 'T00:00:00+08:00',
        成功加微: metrics.wechatAdded, 有效沟通: metrics.communicationConfirmed,
        预约: metrics.appointmentConfirmed, 实际完成诊断: metrics.diagnosisConfirmed,
        新增线索: metrics.newLeads ?? 0, 成交: metrics.sales ?? 0, 付款: metrics.payments ?? 0, 退款: metrics.refunds ?? 0,
        事实版本: metrics.factVersion ?? 'legacy',
        跟进记录: activity.followEvents, 电话客户: activity.phoneCustomers,
        统计状态: mode === 'withdrawn' ? '已撤回' : pending ? '待核' : metrics.unknownAddedDates ? '含未知添加日期' : '已核',
        待核及复核: pending,
        来源说明: [...(metrics.unknownAddedDates ? ['部分客户添加日期未知'] : []), ...coverage].join('；'),
        ...(firstResponseColumns && {
          已首响数: activity.firstResponse?.replied ?? 0, 平均首响分钟: activity.firstResponse?.averageMinutes ?? null,
          首响中位分钟: activity.firstResponse?.medianMinutes ?? null, 首响超时数: activity.firstResponse?.overdue ?? 0,
          首响未知数: activity.firstResponse?.unknown ?? 0,
          首响进线批次: activity.firstResponse?.cohort?.intake ?? 0, 首响接管批次: activity.firstResponse?.cohort?.handoff ?? 0,
          首响按时批次: activity.firstResponse?.cohort?.withinSla ?? 0, 首响未达标批次: activity.firstResponse?.cohort?.missed ?? 0,
        }),
    };
  }

  const filterActive = fields => Object.fromEntries(activeColumns.map(name => [name, fields[name]]));
  const matches = (row, fields) => activeColumns.every(name => name === '统计日期'
    ? dateFor(row.fields[name]) === dateFor(fields[name]) : row.fields[name] === fields[name]);
  const transfer = createVersionedUpload({ file, target: ['daily', table, url], url, ErrorType: DailyUploadError, lookup, prepare, preflight,
    send: (id, fields) => callFeishu('+record-upsert', [...(id ? ['--record-id', id] : []), '--json', JSON.stringify(encode(filterActive(fields)))], table),
    matches,
    recoverMatches: (row, fields) => matches({ ...row, fields: { ...row.fields, 同步键: fields.同步键 } }, fields),
  });
  return {
    upload(person, date, readReport, { beforeWrite, mode } = {}) {
      return transfer.upload(keyFor(person.id, date), reportFields(person, date, readReport(), mode), { date, beforeWrite, mode,
        beforeSubmit(receipt, remote, operation) {
          if (mode === 'automatic' && [receipt?.mode, operation?.mode].some(mode => ['withdrawn', 'manual'].includes(mode))) {
            throw new DailyUploadError(409, '人工定版或撤回已锁定日报');
          }
          if (mode === 'withdrawn' && !remote) throw new DailyUploadError(409, '这一天还没有可撤回的飞书日报');
        } });
    },
    recover: (person, date) => transfer.recover(keyFor(person.id, date)),
    status(person, date, report) {
      const { receipt, syncState, operation } = transfer.state(keyFor(person.id, date), reportFields(person, date, report));
      return { receipt, syncState, ...(operation?.state === 'unknown' && { operationPending: true,
        operationExistingRecord: Boolean(operation.recordId), operationMode: operation.mode || null }) };
    },
  };
}
