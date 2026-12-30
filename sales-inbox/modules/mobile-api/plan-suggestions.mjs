import { explicitPlanLimit } from '../../plan-contact.mjs';
import { contactType } from '../../customer-fact-materials.mjs';
import { createHash } from 'node:crypto';
import { dateInTimezone, shiftBusinessDate, validBusinessDate, validClockTime } from '../../business-clock.mjs';

// Only project the caller's authorised, current evidence. No network, writes or implicit clock.
const iso = value => {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ||
      !validBusinessDate(value.slice(0, 10)) || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
};
const key = values => 'sug_' + createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 24);
const pad = n => String(n).padStart(2, '0');
const normalize = value => value.normalize('NFKC').replace(/\s+/gu, '');
const customer = /^(?:客户|customer)$/i;
const sales = /^(?:销售|sales|agent)$/i;

export function evidenceRows(customerId, messages, recordings) {
  const rows = [];
  for (const m of messages) {
    if (!m?.id || m.revokedAt != null || (m.customerId && m.customerId !== customerId) ||
        !['screenshot_vlm', 'wecom_archive'].includes(m.source) || typeof m.content !== 'string') continue;
    rows.push({ sourceId: m.id, sourceType: m.source, sourceVersion: m.version ?? 1, batch: m.batchId,
      sourceAt: iso(m.occurredAt), direction: m.direction, text: m.content, msgType: m.msgType,
      timed: m.timeEstimated === 0 || m.timeEstimated === false || (m.source === 'wecom_archive' && m.timeEstimated == null),
      observedAt: iso(m.observedAt) });
  }
  for (const r of recordings) {
    if (!r?.id || r.revokedAt != null || r.state !== 'ready' || (r.customerId && r.customerId !== customerId)) continue;
    const lines = r.transcript?.segments?.length ? r.transcript.segments : [{ text: r.transcript?.text }];
    if (!Array.isArray(lines)) continue;
    const corrected = typeof r.editor === 'string' && r.editor.trim() && r.editor !== 'system';
    for (const [index, line] of lines.entries()) {
      if (line?.excluded || typeof line?.text !== 'string') continue;
      const role = corrected ? line.speaker : null;
      const at = iso(r.occurredAt);
      const offset = Number.isFinite(line.startSec) && line.startSec >= 0 && line.startSec <= (r.duration ?? 86400)
        ? line.startSec * 1000 : 0;
      rows.push({ sourceId: 'recording:' + r.id + ':' + index, sourceType: 'phone_asr', sourceVersion: r.transcriptVersion, recordingId: r.id,
        callAt: at, sourceAt: at && new Date(Date.parse(at) + offset).toISOString(), observedAt: iso(r.uploadedAt),
        direction: customer.test(role) ? 'incoming' : sales.test(role) ? 'outgoing' : 'unknown', text: line.text,
        // A successful upload may merely have defaulted occurredAt to the upload clock.
        timed: r.timeEstimated === false || r.occurredAtConfirmed === true || Boolean(r.manualCallId) });
    }
  }
  return rows.sort((a, b) => (a.sourceAt ?? '').localeCompare(b.sourceAt ?? '') ||
    (a.observedAt ?? '').localeCompare(b.observedAt ?? '') || a.sourceId.localeCompare(b.sourceId));
}

const dayWords = /今天|今日|今晚|明天|明早|明晚|后天|(?:下|本|这)?(?:周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?|\d{4}-\d{2}-\d{2}/g;
function resolveDay(token, base) {
  if (/^(?:今天|今日|今晚)$/.test(token)) return base;
  if (/^(?:明天|明早|明晚|后天)$/.test(token)) return shiftBusinessDate(base, token === '后天' ? 2 : 1);
  if (/周|星期/.test(token)) {
    const delta = '一二三四五六日'.indexOf(token.at(-1).replace('天', '日')) - (new Date(base).getUTCDay() + 6) % 7;
    return shiftBusinessDate(base, delta + (token.startsWith('下') ? 7 : 0));
  }
  const parts = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})/.exec(token);
  const date = parts ? [parts[1] || base.slice(0, 4), pad(parts[2]), pad(parts[3])].join('-') : token;
  return validBusinessDate(date) ? date : null;
}

const timeWords = /(?<!\d)(凌晨|早上|上午|中午|下午|晚上|今晚|明晚|明早)?(\d{1,2}|十[一二]?|[一二两三四五六七八九])(?::(\d{2})|[点时](半|一刻|三刻|\d{1,2}分?|[二三四五]?十[一二三四五六七八九]?分?|零?[一二三四五六七八九]分)?)(?!\d)/g;
function minuteValue(suffix) {
  if (!suffix) return 0;
  if (suffix === '半') return 30;
  if (suffix === '一刻') return 15;
  if (suffix === '三刻') return 45;
  if (/^\d/.test(suffix)) return parseInt(suffix, 10);
  const digits = '零一二三四五六七八九';
  const [before, after] = suffix.replace(/分$/, '').split('十');
  if (after === undefined) return digits.indexOf(before.at(-1));
  return (before ? digits.indexOf(before) : 1) * 10 + digits.indexOf(after);
}
function clock(match, inheritedPeriod) {
  const [, period = inheritedPeriod, hour, minute, suffix] = match;
  let h = Number(hour) || '零一二三四五六七八九'.indexOf(hour.replace('两', '二'));
  if (/^十/.test(hour)) h = 10 + (hour.length === 1 ? 0 : hour.endsWith('一') ? 1 : 2);
  if (/^0+$/.test(hour)) h = 0;
  if (h < 12 && (/下午|晚上|今晚|明晚/.test(period) || period === '中午' && h <= 3)) h += 12;
  if (h === 12 && /凌晨/.test(period)) h = 0;
  const m = minute ?? minuteValue(suffix);
  return pad(h) + ':' + pad(m);
}

export function futurePlan(item, today, now) {
  return Boolean(item.day && (item.day > today || item.day === today && item.start &&
    Date.parse(item.day + 'T' + item.start + ':00+08:00') > now));
}

export function planSchedule(text, sourceAt, now, { inferDay = false } = {}) {
  // “今天 15:30 的电话改到明天下午两点” contains both the old and new date.
  const replacement = text.split(/改到|改为|改成|改约到?|推迟到|提前到|挪到/).at(-1);
  if (replacement !== text && replacement.match(dayWords)) text = replacement;
  const dates = text.match(dayWords) ?? [];
  const clockText = text.replace(/\d{4}-\d{2}-\d{2}/g, ' ');
  const times = [...clockText.matchAll(timeWords)];
  const base = dateInTimezone(sourceAt);
  let day = dates.length ? resolveDay(dates[0], base) : null;
  const start = times[0] ? clock(times[0]) : null;
  const end = times[1] ? clock(times[1], times[0][1]) : null;
  const joiner = end && clockText.slice(times[0].index + times[0][0].length, times[1].index);
  if (dates.length > 1 || (dates.length && !day) || times.length > 2 || (start && !validClockTime(start)) ||
      (end && (!validClockTime(end) || end <= start || !/^(?:到|至|[-~—–])$/.test(joiner)))) {
    return { issue: '时间冲突或无效，请核对原话' };
  }
  if (start && !day) {
    const hour = Number(start.slice(0, 2));
    const period = times[0][1];
    const clear = !period ? hour >= 13 : /凌晨|早上|上午/.test(period) ? hour < 12 :
      period === '中午' ? hour >= 11 && hour <= 15 : hour >= 13;
    if (!inferDay || !clear || /昨天|前天|昨晚|后日|明日|周|星期|下月|下个|月底|号|[日天]|月|\d[./-]\d/.test(text) ||
        Date.parse(base + 'T' + start + ':00+08:00') <= Date.parse(sourceAt)) {
      return { issue: '只提到钟点，请确认日期' };
    }
    day = base;
  }
  // “三点有空，可以打电话/给我回电”是定点许可。“有空再打”仍是条件句。
  const compactText = text.replace(/[，,]/g,'');
  const exactFree = start && times[0][0] + '有空';
  const wording = exactFree && compactText.includes(exactFree)
    ? compactText.replace(new RegExp(exactFree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=(?:可以|能|麻烦|请|你)?(?:给我?|给您)?(?:打|回|致电))'), '')
    : text;
  if (/改天|过几天|过段时间|有空|左右|大概|大约|前后|下周(?![一二三四五六日天])|下星期(?![一二三四五六日天])|下次再|稍后/.test(wording) ||
      (times[0] && !times[0][1] && !times[0][3] && Number(start.slice(0, 2)) < 12) ||
      (!start && /上午|下午|早上|晚上|明早|明晚|今晚|中午/.test(text))) return { issue: '只有大致时间，先内部核对' };
  if (day && (day < dateInTimezone(now) || start && Date.parse(day + 'T' + start + ':00+08:00') <= now)) {
    return { issue: '原话时间已过，请核对实际结果', expired: true, day, start, end };
  }
  return { day, start, end };
}

// Negative evidence is never inferred from a missing upload or lack of a reply.
const stop = /勿扰|别再联系|不要(?:再)?(?:跟我)?联系|不用(?:再)?联系|停止联系|不想再?被?打扰|别再打扰|不要再?打扰|不再联系我|别联系我/;
const wait = /等我(?:看完|确认|回复|答复|消息|通知|联系|回电|回你)|我(?:再|会|主动|到时|晚点|来|明天|后天|下午|上午|晚上)*(?:联系你|给你打电话|给你回电|打给你|通知你|回复你)/;
const textOnly = /只(?:要|用|收|能|发|聊|接受|通过)?(?:文字|微信|企微|短信|消息)|(?:别|不要|不用|不方便|禁止)(?:再)?(?:给我)?(?:打|接)(?:我)?电话|电话不方便|不接电话/;
const call = /回电|电话(?!号|费|是|多少|机)|通话|致电|打给我|打给您|打给你|给我打|给你打|给您打|打过来|回个电/;
const paper = /排期表|排期|课表|课程表|时间表|师资介绍|课程介绍|课程安排|课程说明|课程计划|报价单|报价表|价格表|价目表|合同|方案|资料|材料|案例|清单|课件|样本|电子版|文档|手册|介绍信|PDF|PPT/i;
const send = /发|给我|给您|给你|传我|传给|提供|要一份|来一份|寄|补一份|分享/;
const finished = /已(?:经)?(?:发|传|打|接|聊|收)|发过了|发(?:给你|给您|给我|完)?了|收到(?:了|啦)|接通了|打过了|刚打过|打完了|未接通|没接到/;
const cancelCall = /(?:不用|不要|别|取消|不必|先不|暂时不)(?:再)?(?:给我)?(?:打|回电|通话|电话)|(?:回电|电话|通话)(?:先)?(?:取消|不用打|别打|不打)/;
const cancelPaper = /(?:不用|不要|别|不必|先不|暂时不)(?:再)?(?:给我)?发|(?:资料|排期表|方案|合同|材料)(?:取消|不需要|不用了|不要了)/;
const reschedule = /改(?:到|为|成|约|在|期|下时间)|推迟|提前到|换到|挪到/;
const vague = /再看|再说|再聊|回头再|下次联系|再联系|再跟进|再商量/;
const channel = /(?:发|回|给我发)(?:个|条)?(?:消息|微信|短信)|微信联系/;
const rank = { text: 1, wait: 2, stop: 3, closed: 4 };
const movedCallback = text => /(?:今天|现在|这次|下午|上午)(?:先)?(?:不用|别|不要|不)打/.test(text) &&
  /明天|后天|改到|改约|下周|明早|明晚/.test(text);

// Historical rows can still pause an active plan, even outside the recent evidence window.
export function mayChangePlan(raw) {
  if (typeof raw !== 'string') return false;
  const text = normalize(raw);
  const limit = explicitPlanLimit(text);
  return Boolean(limit.target || limit.textOnly) || contactType(text) === 'allowCall' || movedCallback(text) || [stop, wait, textOnly, cancelCall, cancelPaper, reschedule].some(pattern => pattern.test(text));
}

// Split coordinated actions without copying the call's time onto a prerequisite document.
function* clauses(text) {
  for (const match of text.matchAll(/[^，,。；;！？!?、\n]+/gu)) {
    const raw = match[0];
    const connector = /然后|接着|随后|并在|再(?=在|给我打|打电话|回电)/.exec(raw);
    if (connector) {
      const before = raw.slice(0, connector.index);
      const after = raw.slice(connector.index);
      if (paper.test(before) && send.test(before) && call.test(after)) {
        yield { raw: before, index: match.index };
        const day = after.match(dayWords) ? null : before.match(dayWords)?.[0];
        yield { raw: after, index: match.index + before.length, ...(day && { sharedDay: day, quote: raw }) };
        continue;
      }
    }
    yield { raw, index: match.index };
  }
}

function visibleCandidates(values, restriction) {
  // Do not silently pair two different documents or choose between several appointments.
  const visible = new Map();
  const groups = new Map();
  for (const item of values) {
    if (restriction && item.kind !== 'check' && !(restriction === 'text' && item.kind !== 'call')) continue;
    const action = item.changeKind ?? item.kind;
    const group = action === 'paper' ? item.quote.match(paper)?.[0] ?? action : action;
    const prior = groups.get(group) ?? [];
    if (item.change && prior.length === 1 && prior[0].sourceAt < item.sourceAt) {
      visible.delete(prior.pop().id);
    }
    prior.push(item);
    groups.set(group, prior);
    visible.set(item.id, item);
  }
  return [...visible.values()];
}

// A customer may send “明天 15:30” and “给我回个电” separately. Join
// adjacent messages only when there is exactly one possible action. Both
// source versions stay bound to the suggestion, never silently reschedule it.
function adjacentTimes(rows, items, now) {
  if (rows.length < 2 || !items.length) return;
  const actions = Map.groupBy(items, it => it.sourceId);
  const usable = row => row?.direction === 'incoming' && row.timed && row.sourceAt &&
    Date.parse(row.sourceAt) <= now && row.sourceType !== 'phone_asr';
  const joins = new Map();
  for (let i = 0; i < rows.length; i++) {
    const time = rows[i];
    if (!usable(time) || actions.has(time.sourceId)) continue;
    const content = normalize(time.text);
    if (content.length > 38 || !content.match(timeWords) ||
        !/^(?:那就|就|定在|时间是|时间)?(?:到|至|[-~—–，,。!！]?)(?:吧|钟)?$/.test(content.replace(dayWords,'').replace(timeWords,''))) continue;
    const candidates = [rows[i-1],rows[i+1]].filter(row =>
      usable(row) && row.sourceType === time.sourceType && row.batch === time.batch &&
      Math.abs(Date.parse(time.sourceAt) - Date.parse(row.sourceAt)) <= 120000 &&
      dateInTimezone(time.sourceAt) === dateInTimezone(row.sourceAt) && actions.has(row.sourceId));
    if (candidates.length !== 1) continue;
    const [row] = candidates;
    const group = actions.get(row.sourceId);
    const [item] = group;
    if (group.length !== 1 || item.change || item.kind === 'check' || item.start) continue;
    const requested = planSchedule(normalize(item.quote) + content, row.sourceAt, Date.parse(row.sourceAt));
    if (!requested.day || !requested.start || requested.issue) continue;
    if (joins.has(item)) joins.set(item,null);
    else joins.set(item, {time,requested});
  }
  for (const [item, pair] of joins) {
    if (!pair) continue;
    const {time,requested} = pair;
    const timeLink = {sourceId:time.sourceId, sourceVersion:time.sourceVersion, sourceAt:time.sourceAt};
    Object.assign(item,requested,{ leadMinutes:10, timeLink, timeQuote:time.text.trim(), actionKey:item.id,
      id:key([item.id,timeLink,time.text]),reason:'时间来自相邻消息，请逐条核对' });
    if (!futurePlan(requested, dateInTimezone(now), now)) {
      Object.assign(item,{ hasIssue:true, kind:'check', day:null, start:null, end:null, leadMinutes:null,
        title:'核对跟进安排', reason:'相邻消息中的时间已过，请先核对实际结果' });
    }
  }
}

/** Candidates only. Actual changes, including replacing a manual plan, require an authorised decision. */
export function suggestPlans({ customerId, messages = [], recordings = [], now, contactRestricted = false, saved = [] }) {
  const instant = new Date(now).getTime();
  if (!customerId || !Number.isFinite(instant)) throw new TypeError('缺少客户编号或计划核对时间');
  const rows = evidenceRows(customerId, messages, recordings);
  let restriction = contactRestricted === 'closed' ? 'closed' : contactRestricted ? 'stop' : null;
  let restrictionSource = null;
  const refused = new Set();
  const candidates = new Map();
  const bound = new Set(saved.flatMap(item => [item.id, item.actionKey].filter(Boolean)));
  const quotes = new Map(), timeQuotes = new Map();
  let latestCall = 0;
  for (const row of rows) {
    const { sourceId, sourceType, sourceVersion, sourceAt, direction } = row;
    const incoming = direction === 'incoming';
    const reliable = (incoming || direction === 'outgoing') && row.timed && sourceAt && Date.parse(sourceAt) <= instant;
    const source = { sourceId, sourceType, sourceVersion, sourceAt, direction };
    const utterance = normalize(row.text);
    if (!utterance) continue;
    if (sourceType === 'phone_asr' && reliable) latestCall = Math.max(latestCall, Date.parse(row.callAt));
    const movedCall = movedCallback(utterance);
    if (incoming && reliable) {
      // Only a later, unambiguous customer statement can lift a channel restriction.
      if (restriction === 'text' && contactType(utterance) === 'allowCall' &&
          Date.parse(sourceAt) > Date.parse(restrictionSource?.sourceAt)) {
        restriction = null;
        restrictionSource = null;
      }
      // A question or a temporary difficulty in another sentence cannot cancel a refusal.
      let onlyText = false;
      for (const phrase of utterance.split(/(?<=[。；;！？!?])/u).filter(Boolean)) {
        const limit = explicitPlanLimit(phrase);
        if (limit.target) refused.add(limit.target);
        if (!limit.uncertain && (limit.textOnly || textOnly.test(phrase))) onlyText = true;
      }
      const mode = stop.test(utterance) ? 'stop' : wait.test(utterance) ? 'wait' :
        onlyText && !movedCall ? 'text' : null;
      if (mode && (!restriction || rank[mode] >= rank[restriction])) {
        restriction = mode;
        restrictionSource = { ...source, quote: row.text.trim().slice(0, 200) };
      }
    }
    // Retain offsets so a two-part time/request quotes the actual source, including its punctuation.
    let previousTime = null;
    for (const match of clauses(row.text)) {
      const clause = match.raw;
      const part = normalize(clause);
      const quote = match.quote || row.text.slice(previousTime ?? match.index, match.index + clause.length).trim();
      const quoted = { ...source, quote: quote.slice(0, 200) };
      const text = match.sharedDay ? match.sharedDay + part : normalize(quote);
      previousTime = null;
      const document = part.match(paper)?.[0];
      const cancel = cancelPaper.test(part) ? 'paper' : cancelCall.test(part) ? 'call' : null;
      const moved = movedCall && !cancel && part.match(dayWords);
      const change = incoming && (reschedule.test(part) || moved);
      const kinds = [];
      if (cancel && incoming && !movedCall && !textOnly.test(part)) kinds.push(cancel);
      if (!cancel && document && (send.test(part) || change)) kinds.push('paper');
      if (!cancel && (call.test(part) || (moved && !document)) && !textOnly.test(part)) kinds.push('call');
      if (!kinds.length && channel.test(part)) kinds.push('message');
      if (!kinds.length && (change || vague.test(part) || (!reliable && (stop.test(part) || wait.test(part) || textOnly.test(part))))) kinds.push('check');
      if (!kinds.length) {
        if (!cancel && (part.match(timeWords) || part.match(dayWords)) && !finished.test(part) &&
            /[,，、]/.test(row.text[match.index + clause.length])) previousTime = match.index;
        continue;
      }
      if ((!cancel && finished.test(part)) || (cancel && direction === 'outgoing') ||
          (incoming && reliable && (stop.test(part) || wait.test(part)))) continue;
      if (direction === 'outgoing' && !/我|给您|给你|会发|稍后发|答应/.test(part)) continue;
      const when = reliable ? planSchedule(text, sourceAt, instant, { inferDay:true }) : { issue: '说话人或发生时间待核对' };
      for (const action of kinds) {
        const issue = when.issue || (action === 'check' ? '意向不明确，先内部核对' : null);
        const kind = issue ? 'check' : action;
        const day = issue ? null : when.day;
        const start = issue ? null : when.start;
        const end = issue ? null : when.end;
        // An expired replacement can only prompt verification. It never reactivates the old appointment.
        const update = (issue && !when.expired) || action === 'check' ? null : cancel ? 'cancel' : change ? 'reschedule' : null;
        const title = issue ? '核对跟进安排' : update === 'cancel' ? (kind === 'call' ? '核对取消回电' : '核对取消发资料') :
          kind === 'paper' ? '发送' + (document || '资料') : kind === 'call' ? '回电' : '文字回复';
        // Preserve a tentative reading for the *editor* only. The actionable
        // projection stays an untimed check until the rep confirms both the
        // speaker and the calendar day shown with the source.
        const tentative = !reliable && action !== 'check' && !cancel && !change &&
          sourceAt && Date.parse(sourceAt) <= instant && ![stop,wait,textOnly,finished,reschedule].some(rule => rule.test(utterance))
          ? planSchedule(text,sourceAt,instant) : null;
        const proposed = tentative?.day && tentative.start && !tentative.issue ? { ...tentative,
          sourceDay:dateInTimezone(sourceAt), kind:action, leadMinutes:10,
          title: action === 'paper' ? '发送' + (document || '资料') : action === 'call' ? '回电' : '文字回复' } : null;
        const unique = JSON.stringify([direction, sourceAt?.slice(0, 16), text, action]);
        const id = key([customerId, sourceId, sourceVersion, action, text]);
        const quoteText = moved ? row.text.trim().slice(0, 200) : quoted.quote;
        // Index before deduplication. Another copy of the same minute cannot revoke the saved source.
        quotes.set(id, quoteText);
        if (candidates.has(unique) && !bound.has(id)) continue;
        const doubtful = /如果|假如|可能|能否|是否|要不要|再看|再聊|再说|到时候|不方便|不打|不发|不回电|有时间再/.test(text) ||
          /[?？]/.test(row.text[match.index + clause.length] || '');
        candidates.set(unique, { ...quoted, quote:quoteText, id, customerId, version: 1, kind, title, day, start, end,
          hasIssue:Boolean(issue || doubtful), sourceDay:sourceAt ? dateInTimezone(sourceAt) : null,
          leadMinutes: start ? 10 : null, state: 'review', bucket: 'review', origin: 'evidence',
          ...(proposed && { proposed }),
          ...(update && { change: update }),
          ...(update && when.expired && { changeKind: action }),
          reason: issue || (update === 'cancel' ? '客户提出取消，请核对原安排' : update === 'reschedule' ?
            '客户提出改约，请核对新时间' : (incoming ? '客户原话' : '我方安排') + '，待确认') });
      }
    }
  }
  // Suppression by contact preference or supersession does not revoke the underlying source.
  const all = [...candidates.values()];
  adjacentTimes(rows,all,instant);
  for (const item of all) if (item.timeLink) {
    quotes.set(item.id, item.quote);
    timeQuotes.set(item.id, item.timeQuote);
  }
  // Historical linked plans bind both versions, even if a later import changed adjacency.
  for (const item of saved) {
    if (!item.timeLink || !quotes.has(item.actionKey) || quotes.has(item.id)) continue;
    const time = rows.find(row => row.sourceId === item.timeLink.sourceId);
    if (!time) continue;
    const link = { sourceId:time.sourceId, sourceVersion:time.sourceVersion, sourceAt:time.sourceAt };
    if (key([item.actionKey, link, time.text]) !== item.id) continue;
    quotes.set(item.id, quotes.get(item.actionKey));
    timeQuotes.set(item.id, time.text.trim());
  }
  return { items: visibleCandidates(all, restriction), restriction, restrictionSource, refused:[...refused],
    sourceIds:[...quotes.keys()], quotes, timeQuotes, latestCall };
}
