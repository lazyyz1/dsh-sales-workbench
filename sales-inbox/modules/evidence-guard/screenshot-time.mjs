import { dateInTimezone, instantForDate, shiftBusinessDate, validBusinessDate, validClockTime } from '../../business-clock.mjs';

export function isoTimestamp(value) {
  if (typeof value !== 'string') return null;
  const iso = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(value);
  if (!iso || !validBusinessDate(iso[1]) || !validClockTime(iso[2])) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function parseScreenshotTime(value, at) {
  if (typeof value !== 'string') return null;
  const match = /^(?:(昨天|前天|(?:星期|周)[一二三四五六日天])|(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日)?\s*(上午|下午|晚上)?\s*(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [, relative, year, month, day, period, hour, minute] = match;
  let h = Number(hour);
  if (period) {
    if (h < 1 || h > 12) return null;
    h = h % 12 + (period === '上午' ? 0 : 12);
  }
  const clock = String(h).padStart(2, '0') + ':' + minute;
  if (!validClockTime(clock)) return null;
  const today = dateInTimezone(at);
  let date = today;
  if (relative) {
    let ago = relative === '昨天' ? 1 : relative === '前天' ? 2 : null;
    if (ago === null) {
      const weekday = '日一二三四五六'.indexOf(relative.at(-1).replace('天', '日'));
      ago = (new Date(today).getUTCDay() - weekday + 7) % 7 || 7;
    }
    date = shiftBusinessDate(today, -ago);
  } else if (month) {
    const suffix = '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
    date = (year ?? today.slice(0, 4)) + suffix;
    if (!year && (date > today || date === today && instantForDate(date, clock) > at)) {
      date = String(Number(today.slice(0, 4)) - 1) + suffix;
    }
  }
  if (!validBusinessDate(date)) return null;
  const instant = instantForDate(date, clock);
  return !relative && !month && instant > at ? instantForDate(shiftBusinessDate(today, -1), clock) : instant;
}

function legacyTime(value, at) {
  if (typeof value === 'number') return Number.isFinite(+new Date(value)) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const iso = isoTimestamp(text);
  if (iso !== null) return iso;
  const local = /^(?:(?:(\d{4})-)?(\d\d-\d\d)[ T])?(\d\d:\d\d)(?::([0-5]\d))?$/.exec(text);
  if (!local || !validClockTime(local[3])) return null;
  const today = dateInTimezone(at);
  const date = local[2] ? (local[1] ?? today.slice(0, 4)) + '-' + local[2] : today;
  if (!validBusinessDate(date)) return null;
  const ms = instantForDate(date, local[3]) + Number(local[4] ?? 0) * 1000;
  return !local[2] && ms > at ? ms - 86400000 : ms;
}

// 开头没有时间时以首个可读时标为锚，避免上传时刻盖过整批历史时间。
export function screenshotMessageTimes(messages, at) {
  const parsed = messages.map(row => parseScreenshotTime(row.timeText, at) ??
    legacyTime(row.occurredAt, at) ?? legacyTime(row.approxTime, at));
  let previous = parsed.find(ms => ms !== null) ?? at;
  return parsed.map((ms, i) => {
    previous = Math.max(previous, ms ?? previous);
    const raw = messages[i].timeText;
    return { occurredAt: new Date(previous).toISOString(), timeText: typeof raw === 'string' && raw.trim() ? raw : null,
      timeEstimated: ms === null };
  });
}
