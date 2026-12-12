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
