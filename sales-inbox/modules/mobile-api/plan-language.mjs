import { createHash } from 'node:crypto';
import { isQuickNote, visibleCustomerEvent } from '../../customer-lifecycle.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { futurePlan, planSchedule } from './plan-suggestions.mjs';

// Sales notes are not verified customer speech. Never use them as evidence for
// grading, consent, cancelling a promise, marking a result or lifting a hold.
const day = /今天|今日|今晚|明天|明早|明晚|后天|(?:下|本|这)?(?:周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?|\d{4}-\d{2}-\d{2}/;
const reminder = /(?:提前\s*(?:半个?小时|一刻钟|一个?小时|\d{1,4}\s*(?:分钟?|个?小时))(?:\s*提醒我?)?|不(?:用|要)?提醒|到点提醒)/;
const noAction = /取消|别(?:再|打|发|联系)|不(?:用|必|要|再|许|能|方便|同意)|暂停|停止|勿扰|拒绝|等(?:他|她|对方|客户|我)(?:自己|主动)?(?:来|打|发|确认|联系|通知|回)|(?:对方|客户|他|她)(?:说|会|主动|自己|来|再|要)*(?:回我|联系我|给我打|打给我|发给我)|(?:已|刚|刚刚|已经)(?:给.{0,8})?(?:发|打|回|交|接|聊|通知|确认|安排|核对)|未接|没接|发过|发完|打过|打完|接通|谈过|回电了|收到|联系过|回复了|如果|假如|可能|要不要|打不通|能否|是否|[?？]/;
const material = /排期表|课程表|课表|时间表|报价单|报价表|价格表|师资介绍|课程介绍|课程说明|合同|方案|案例|文档|清单|视频|资料|材料|手册|课件|PDF|PPT/i;
const call = /回电|致电|回访电话|电话(?:回访|确认|跟进|沟通|联系)|打(?:个|通|下|一通|一(?:个|次))?电话|打给|通话|拨打/;
const message = /(?:发|回复?|用|通过)(?:个|条|一条)?(?:微信|企微|消息|文字|短信)|(?:微信|企微|短信|文字)(?:回复?|跟进|确认|联系|沟通|提醒)|回复(?:客户|对方)/;
const check = /核对|核实|确认|准备|复核|整理|查一下|跟进|回访|再联系|问一下|约(?:见|时间)|跟一下|提醒我/;
const normalize = text => text.normalize('NFKC').trim().replace(/[ \t]+/g, ' ');
const compact = text => normalize(text).replace(/\s+/gu, '');
const noteKey = values => 'note_' + createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0,24);
const nonEmpty = s => typeof s === 'string' && Boolean(s.trim());
export const unsafePlanIntent = text => noAction.test(compact(text)) || /先别|不打|别回|不用再|不想|不联系|勿联系|不发|不需要|等我|等客户|已经|过去了/.test(compact(text));

export function reminderMinutes(raw) {
  const setting = compact(raw).match(reminder)?.[0];
  if (!setting) return 10;
  if (setting.startsWith('不')) return null;
  if (setting.startsWith('到点')) return 0;
  if (setting.includes('半')) return 30;
  if (setting.includes('一刻')) return 15;
  const value = (Number(setting.match(/\d+/)?.[0] ?? 1)) * (setting.includes('小时') ? 60 : 1);
  return value <= 1440 ? value : null;
}

function actionOf(text) {
  if (material.test(text) && /发|传|给.{0,8}送|提供|分享|寄|交付/.test(text)) return 'paper';
  if (call.test(text)) return 'call';
  if (message.test(text)) return 'message';
  if (check.test(text)) return 'check';
  return null;
}

// Split coordinated actions. A date can carry forward within a sentence, a
// phone time cannot be silently copied to an attachment or vice versa.
function splitActions(input) {
  const result = [];
  for (const sentence of input.split(/[。\n;；!！]+/u)) {
    let date = '', prefix = '';
    for (const raw of sentence.split(/[,，、]|(?:然后|随后|接着)|再(?=(?:发|打|回电|致电|微信|下午|明天|后天|\d+:))/u)) {
      const text = compact(raw);
      if (!text) continue;
      const setting = text.match(reminder)?.[0];
      const body = text.replace(reminder, '');
      if (!body || /^(?:记得|要|麻烦|请|帮我)?提醒我?$/.test(body)) {
        if (setting && result.length) result.at(-1).setting = setting;
        continue;
      }
      const nextDate = body.match(day)?.[0];
      if (unsafePlanIntent(body) || /(?:客户|校长|老师|对方|他|她).{0,10}(?:会|主动|来|给我)(?:打电话|回电|联系我|回复我|打给我)/.test(body)) {
        prefix = ''; date = ''; continue;
      }
      if (!actionOf(body)) {
        if (nextDate || /(?:点|\d:\d\d)/.test(body)) prefix = text;
        else if (/^(?:到|至|最晚)/.test(body)) prefix = '';
        continue;
      }
      const combined = (nextDate ? '' : prefix) + text;
      prefix = '';
      const mentioned = combined.match(day)?.[0];
      result.push({ text: combined.replace(reminder, ''), setting: setting || combined.match(reminder)?.[0],
        sharedDay: mentioned ? '' : date });
      if (mentioned) date = mentioned;
    }
  }
  return result;
}

function conciseTitle(text, kind) {
  const clean = text.replace(day,'').replace(/(?:凌晨|上午|早上|下午|中午|晚上)?(?:\d{1,2}|[零一二两三四五六七八九十]{1,3})(?::\d{2}|[点时](?:半|一刻|三刻|[\d零一二三四五六七八九十]+分?)?)/g,'')
    .replace(/^(?:我|计划|安排|请|提醒我|需要|记得|要|先|再|给我|前|到|至|[-—~])+/, '').trim();
  if (clean && clean.length >= 2) return [...redactFollowupText(clean, 100)].slice(0, 100).join('');
  return { call:'回电', paper:'发送资料', message:'文字跟进', check:'核对后续安排' }[kind];
}

export function noteDrafts(text, sourceAt, now, { explicit = false } = {}) {
  if (!nonEmpty(text) || !Number.isFinite(Date.parse(sourceAt)) || Date.parse(sourceAt) > now) return [];
  const result = [];
  const seen = new Set();
  for (const part of splitActions(normalize(text))) {
    const raw = part.sharedDay + part.text;
    const kind = actionOf(part.text);
    // An undated observation in an internal note is not an instruction.
    if (!kind || !explicit && !day.test(raw) && !/(?:计划|下一步|记得|稍后|待办|准备|提醒我|要给|再发|下周|再约|已约|先发)/.test(raw)) continue;
    const when = planSchedule(raw, sourceAt, now, { inferDay:explicit });
    const uncertain = (explicit && when.expired ? null : when.issue) || (kind === 'call' && !when.day && !explicit ? '未约定回电日期，请先核对' : '');
    const title = conciseTitle(part.text, kind);
    const next = { kind: uncertain ? 'check' : kind, title: uncertain ? '核对 · ' + title : title,
      day: when.day ?? null, start: when.start ?? null, end: when.end ?? null,
      leadMinutes: when.start ? reminderMinutes(part.setting || '') : null,
      reason: when.issue || uncertain || '从销售速记提取，请核对', quote: redactFollowupText(text, 240) };
    const key = JSON.stringify([next.kind, next.day, next.start, next.title]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(next);
    if (result.length === 4) break;
  }
  return result;
}

export function samePlan(a,b) {
  if (a.kind !== b.kind || (a.start || null) !== (b.start || null) || (a.day || null) !== (b.day || null)) return false;
  if (a.kind === 'call' && a.start) return true;
  if (a.kind === 'paper') {
    const document = a.title.match(material)?.[0];
    if (document && document === b.title.match(material)?.[0]) return true;
  }
  return compact(a.title) === compact(b.title);
}

export function noteSuggestions(lead, saved, proposals, now, today) {
  const output = [], sources = new Map();
  const recent = now - 7 * 86400000;
  const resolved = new Set(saved.filter(task => task.origin === 'note').map(task => task.id));
  const tasks = [...proposals, ...saved.filter(it => it.state !== 'cancel')];
  for (const row of lead.events ?? []) {
    if (!isQuickNote(row) || !visibleCustomerEvent(row) || row.source !== 'note' || row.revokedAt || !row.id ||
        !row.employeeId || row.employeeId !== lead.owner?.id || !nonEmpty(row.text) || !Number.isFinite(Date.parse(row.at))) continue;
    const at = Date.parse(row.at);
    const sourceId = noteKey([lead.id, row.id, row.at, row.text]);
    sources.set(sourceId, redactFollowupText(row.text, 240));
    if (row.nextAt || at > now || at < recent) continue;
    for (const [index, next] of noteDrafts(row.text, row.at, now).entries()) {
      // Preserve the original index used by previously accepted/ignored suggestions.
      if (next.kind === 'check' || !futurePlan(next, today, now)) continue;
      const id = noteKey([sourceId, index]);
      if (resolved.has(id) || tasks.some(old => samePlan(next, old)) || output.some(old => samePlan(next,old))) continue;
      output.push({ ...next, id, version: 1, sourceId, sourceType: 'quick_note', sourceAt: row.at,
        origin: 'note', customerId: lead.id, state: 'review', bucket: 'review' });
    }
  }
  return { items: output, sources };
}
