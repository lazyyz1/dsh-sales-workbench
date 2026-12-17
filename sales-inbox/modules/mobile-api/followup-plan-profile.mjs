import { dateInTimezone, shiftBusinessDate } from '../../business-clock.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { crmStages } from '../crm-v2/legacy-mapping.mjs';
import { evidenceRows } from './plan-suggestions.mjs';
import { containsContact } from './shared.mjs';

const fieldMap = {
  city: 'region', org: 'company', need: 'focus', worry: 'concerns', buyer: 'decision', preference: 'contact',
};
const text = value => typeof value === 'string' ? value.trim() : '';
export const organization = lead => redactFollowupText(text(lead.wecom?.remark_corp_name) || text(lead.wecom?.corpName), 120);

// 只认已有档案的有效字段。号码、账号和地址不是联系偏好，不能充当画像完整度。
function preference(value) {
  if (containsContact(value) || /号码|手机号|电话号|微信号|邮箱|地址|\d{5}/.test(value)) return '';
  return /勿扰|联系|回电|电话|通话|微信|文字|信息|消息|语音/.test(value) &&
    /只|勿|不要|别|优先|偏好|适合|方便|联系我|再联系|打扰|可以|希望|喜欢|上午|下午|晚上|周[一二三四五六日末]|[点时]/.test(value) ? value : '';
}

export function customerProfile(lead, dossiers) {
  let fields;
  try { fields = dossiers?.view(lead)?.fields; }
  catch { /* 档案暂不可用时仍可展示计划和已有企微资料。 */ }
  const profile = {}, profileSources = {};
  for (const [key, name] of Object.entries(fieldMap)) {
    let field = fields?.[name];
    if (key === 'need' && (!field || field.state === 'unknown')) field = fields?.needs;
    const evidence = field?.source ?? field?.items?.at(-1);
    let value = field?.state === 'value' ? text(field.value) : '';
    let source = field?.manual ? '销售手动确认' : evidence?.excerpt ? '沟通材料提取' : '';
    if (field?.state !== 'cleared' && !value && key === 'org') {
      value = organization(lead);
      source = '企微客户资料';
    }
    if (key === 'preference' && field?.state !== 'cleared') {
      if (!value || !source) {
        value = text(lead.contactRestriction);
        source = '客户联系限制';
      }
      value = preference(value);
    }
    profile[key] = value && source ? redactFollowupText(value, 240) : '';
    if (profile[key]) profileSources[key] = {
      source,
      at: source === '沟通材料提取' ? evidence.at ?? null : null,
      excerpt: source === '沟通材料提取' ? redactFollowupText(evidence.excerpt, 240) : '',
    };
  }
  const reached = new Set();
  const add = value => { if (crmStages.includes(value)) reached.add(value); };
  for (const entry of [...(lead.crmV2.audit ?? [])].reverse()) {
    const stage = entry?.changes?.stage;
    if (Array.isArray(stage) && stage.length === 2) {
      add(stage[0]);
      add(stage[1]);
    }
  }
  add(lead.crmV2.stage);
  return { profile, profileSources, reachedStages: [...reached] };
}

export function interactionStart(at) {
  return Date.parse(shiftBusinessDate(dateInTimezone(at), -6) + 'T00:00:00+08:00');
}

// 每格展示最后一条有明确方向和真实发生时间的材料。一次通话多个片段，每个方向只计一次。
export function interactionDays({ lead, week }, at) {
  const today = dateInTimezone(at);
  const days = Array.from({ length: 7 }, (_, offset) => ({
    day: shiftBusinessDate(today, offset - 6), customer: null, sales: null,
  }));
  const index = new Map(days.map(day => [day.day, day]));
  const calls = new Set();
  for (const row of evidenceRows(lead.id, week.messages, week.recordings)) {
    if (!row.timed || !row.sourceAt || Date.parse(row.sourceAt) > at || !row.text.trim()) continue;
    const direction = row.direction === 'incoming' ? 'customer' : row.direction === 'outgoing' ? 'sales' : null;
    if (!direction) continue;
    const day = index.get(dateInTimezone(row.sourceAt));
    if (!day) continue;
    const message = ['text', 'markdown', 'mixed'].includes(row.msgType);
    const file = ['file', 'doc', 'document', 'attachment'].includes(row.msgType);
    const type = row.recordingId ? 'call' : file ? 'paper' : message ? 'message' : null;
    if (!type) continue;
    const key = row.recordingId && JSON.stringify([day.day, direction, row.recordingId]);
    const count = (day[direction]?.count ?? 0) + (key && calls.has(key) ? 0 : 1);
    if (key) calls.add(key);
    day[direction] = {
      type, id: row.recordingId ?? row.sourceId, at: row.sourceAt, excerpt: redactFollowupText(row.text, 240),
      version: row.sourceVersion, count, source: row.sourceType,
    };
  }
  return days;
}
