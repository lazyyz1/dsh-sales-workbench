// Source-only support for the retired deal-dependent flow. Not imported by main.js.
import { draftLength } from './draft-logic.js';

export function submitterLabel(packet, personId) {
  if (packet.createdByName?.trim()) return packet.createdByName;
  return personId && personId === packet.createdBy ? '我' : '同事';
}

export function handoffFields(promises, notes = '') {
  if (!Array.isArray(promises) || promises.length > 20) throw new Error('最多可添加 20 条承诺。');
  const lines = promises.map((value, index) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('请填写或移除第 ' + (index + 1) + ' 条空承诺。');
    if (draftLength(value) > 200) throw new Error('第 ' + (index + 1) + ' 条承诺超过 200 字。');
    return value.trim();
  });
  if (draftLength(notes) > 2000) throw new Error('备注不能超过 2000 字。');
  return { promises: lines, notes: notes.trim() };
}

export function markedPromises(body) {
  return body.promises.map((text, index) => {
    const hits = body.redlineHits.filter(hit => hit.index === index);
    const level = hits.some(hit => hit.level === 'block') ? 'block' : hits.some(hit => hit.level === 'warn') ? 'warn' : '';
    return { number: index + 1, text, hits, level };
  });
}

export function createHandoffDraft({ request, path, version, signal, key = crypto.randomUUID() }) {
  let customerVersion = version;
  let unconfirmed;
  async function refreshCustomer() {
    customerVersion = null;
    const detail = await request(path, { signal });
    if (detail.customer.terminalType !== 'won') throw Object.assign(new Error('仅已成交客户可生成交接'), { code: 'NOT_WON', status: 409 });
    customerVersion = detail.version;
    return detail;
  }
  async function submit(promises, notes) {
    const fields = handoffFields(promises, notes);
    if (customerVersion === null) throw new Error('请先刷新客户信息。');
    if (unconfirmed && JSON.stringify(fields) !== unconfirmed) throw new Error('上次保存结果未确认，请用原内容重试。');
    try {
      return await request(path + '/handoffs', { method: 'POST', signal, json: { customerVersion, idempotencyKey: key, ...fields } });
    } catch (error) {
      if (error.status === 409 && error.code === 'VERSION_CONFLICT') {
        await refreshCustomer();
      } else if (!error.status || error.status >= 500 || error.code === 'INVALID_RESPONSE') {
        // 可能已落库，保留原表单内容和键供人工重试。
        unconfirmed = JSON.stringify(fields);
      }
      throw error;
    }
  }
  return { submit, refreshCustomer, get version() { return customerVersion; }, get uncertain() { return Boolean(unconfirmed); } };
}
