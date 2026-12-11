import { errorMessages } from './errors.js';

export const draftLength = value => Array.from(value).length;
const redlineLabels = Object.freeze({
  private_contact: '引导私下联系',
  private_payment: '引导向个人账户付款',
  illegal_promise: '绝对化或违规承诺',
  outcome_promise: '承诺效果',
  ad_absolute: '广告法极限词',
  service_attitude: '辱骂或人身攻击',
});

export function redlineLabel(rule) {
  return Object.hasOwn(redlineLabels, rule) ? redlineLabels[rule] : rule;
}

export function submitterLabel(packet, personId) {
  if (packet.createdByName?.trim()) return packet.createdByName;
  return personId && personId === packet.createdBy ? '我' : '同事';
}

export const momentScenes = Object.freeze({ new_product: '新品介绍', customer_case: '客户案例', promotion: '优惠活动', daily_share: '日常分享', holiday: '节日问候' });
export const momentColumns = Object.freeze([
  { key: 'video_forward', label: '视频号转发', note: '营销引流 · 养号期禁用' },
  { key: 'case', label: '脱敏客户案例', note: '信任背书 · 占比目标 20%' },
  { key: 'insight', label: '教培干货认知', note: '专业形象 · 占比目标 40%' },
  { key: 'daily', label: '日常人设状态', note: '生活温度 · 养号期主力' },
]);

export function momentColumnFields(column, styles, productId, extra) {
  if (!momentColumns.some(c => c.key === column)) throw new Error('请选择栏目。');
  if (styles.length > 3 || styles.some(value => !value.trim() || draftLength(value) > 40)) throw new Error('最多可选 3 种风格，每种限 40 字。');
  if (draftLength(productId) > 128) throw new Error('产品编号不能超过 128 字。');
  if (draftLength(extra) > 500) throw new Error('补充说明不能超过 500 字。');
  const body = { column };
  if (styles.length) body.styles = styles.map(value => value.trim());
  if (productId.trim()) body.productId = productId.trim();
  if (extra.trim()) body.extra = extra.trim();
  return body;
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

export function momentsFields(scene, styles, productId, extra) {
  if (!Object.hasOwn(momentScenes, scene)) throw new Error('请选择场景。');
  if (styles.length > 3 || styles.some(value => !value.trim() || draftLength(value) > 40)) throw new Error('最多可选 3 种风格，每种限 40 字。');
  if (draftLength(productId) > 128) throw new Error('产品编号不能超过 128 字。');
  if (draftLength(extra) > 500) throw new Error('补充说明不能超过 500 字。');
  return { scene, styles: styles.map(value => value.trim()), productId: productId.trim(), extra: extra.trim() };
}

export function momentsError(error) {
  const { code, status } = error;
  if (code === 'AI_DISABLED') return { message: '手机端 AI 暂未开启，请联系管理员', disabled: true, retry: false };
  if (code === 'AI_QUOTA_EXCEEDED') return { message: '今天的 AI 次数已用完，明天再试', disabled: false, retry: false };
  if (code === 'MODEL_LIMIT') return { message: '全局模型额度已用完，请稍后再试', disabled: false, retry: false };
  if (code === 'NURTURE_MODE') return { message: '当前处于 14 天养号期，视频号转发已暂停，请改选日常或干货栏目。', disabled: false, retry: false };
  if (code === 'DRAFTS_BLOCKED') return { message: '本次生成文案全部命中合规红线已拦截，请调整角度后重试。', disabled: false, retry: true };
  return { message: Object.hasOwn(errorMessages, code) ? errorMessages[code] : error.message, disabled: false,
    retry: code === 'AI_TIMEOUT' || status === 502 || code === 'REQUEST_TIMEOUT' || code === 'NETWORK_ERROR' };
}

export async function copyDraftText(text, clipboard, selectText) {
  try {
    if (typeof clipboard?.writeText === 'function') {
      await clipboard.writeText(text);
      return 'copied';
    }
  } catch { /* 部分企微浏览器提供剪贴板接口，但拒绝写入。 */ }
  selectText();
  return 'selected';
}
