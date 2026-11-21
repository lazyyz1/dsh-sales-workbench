import { setTimeout as delay } from 'node:timers/promises';
import { createReviewData } from './communication-review.mjs';

const required = {
  同步键: 'text', 统计日期: 'datetime', 销售: 'text', 跟进记录: 'number', 电话客户: 'number',
  成功加微: 'number', 有效沟通: 'number', 预约: 'number', 实际完成诊断: 'number',
};
const additions = ['成功加微', '有效沟通', '预约', '实际完成诊断'];
const columns = Object.keys(required);

export class DailyUploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createDailyUpload({ file, table, url, callFeishu, dateFor }) {
  const { load, store } = createReviewData(file);
  const running = new Set();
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
      if (columns.some(name => (!additions.includes(name) || fields.has(name)) && fields.get(name) !== required[name])) {
        throw new DailyUploadError(409, '飞书人员日报的字段类型有变化，请核对表格');
      }
      const missing = additions.filter(name => !fields.has(name)).map(name => ({ name, type: required[name] }));
      if (missing.length) {
        await callFeishu('+field-create', ['--json', JSON.stringify(missing)], table);
        const updated = await fieldTypes();
        if (columns.some(name => updated.get(name) !== required[name])) throw new DailyUploadError(502, '飞书日报字段尚未准备好');
      }
    })().catch(error => {
      schema = undefined;
      throw error;
    });
    return schema;
  }

  async function lookup(key) {
    const condition = JSON.stringify({ logic: 'and', conditions: [['同步键', '==', key]] });
    const result = await callFeishu('+record-list', ['--limit', '2', '--format', 'json', '--filter-json', condition,
      ...columns.flatMap(name => ['--field-id', name])], table);
    if (!Array.isArray(result.fields) || !Array.isArray(result.data) || !Array.isArray(result.record_id_list) ||
        result.record_id_list.length !== result.data.length || !columns.every(name => result.fields.includes(name))) {
      throw new DailyUploadError(502, '无法核对飞书人员日报的记录');
    }
    if (result.record_id_list.length > 1 || result.has_more) throw new DailyUploadError(409, '这个销售和日期有重复日报，请先核对');
    if (!result.record_id_list.length) return null;
    const id = result.record_id_list[0];
    const fields = Object.fromEntries(columns.map(name => [name, result.data[0][result.fields.indexOf(name)]]));
    if (fields.同步键 !== key || !/^rec[A-Za-z0-9_]+$/.test(id)) throw new DailyUploadError(409, '飞书返回的日报同步键不一致');
    return { id, fields };
  }

  async function upload(person, date, readReport) {
    const key = keyFor(person.id, date);
    if (running.has(key)) throw new DailyUploadError(409, '这份日报正在上传');
    running.add(key);
    try {
      await prepare();
      const row = await lookup(key);
      if (!row && load()[key]?.pendingCreate) throw new DailyUploadError(409, '上次新增结果待确认，请先核对飞书原表');
      const { metrics, activity } = readReport();
      const fields = {
        同步键: key, 销售: person.name, 统计日期: date + 'T00:00:00+08:00',
        成功加微: metrics.wechatAdded, 有效沟通: metrics.communicationConfirmed,
        预约: metrics.appointmentConfirmed, 实际完成诊断: metrics.diagnosisConfirmed,
        跟进记录: activity.followEvents, 电话客户: activity.phoneCustomers,
      };
      if (!row) store(key, { pendingCreate: true });
      await callFeishu('+record-upsert', [...(row ? ['--record-id', row.id] : []), '--json', JSON.stringify(fields)], table);
      for (const wait of [0, 350, 900]) {
        if (wait) await delay(wait);
        const check = await lookup(key);
        if (!check || (row && check.id !== row.id)) continue;
        const same = columns.every(name => name === '统计日期'
          ? dateFor(check.fields[name]) === date
          : check.fields[name] === fields[name]);
        if (!same) continue;
        const record = new URL(url);
        record.searchParams.set('record', check.id);
        const receipt = { date, recordId: check.id, created: !row, at: new Date().toISOString(), url: record.href };
        store(key, { pendingCreate: false, receipt });
        return receipt;
      }
      throw new DailyUploadError(502, '飞书暂未读回预期日报，请稍后核对');
    } catch (error) {
      if (error instanceof DailyUploadError) throw error;
      schema = undefined;
      throw new DailyUploadError(502, '飞书日报上传未确认，请核对表格权限后重试');
    } finally {
      running.delete(key);
    }
  }

  return { upload, receipt: (id, date) => load()[keyFor(id, date)]?.receipt ?? null };
}
