export const businessTimezone = 'Asia/Shanghai';
export const validClockTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function validBusinessDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const instant = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === value;
}

const formats = new Map();
function formatter(timezone) {
  if (!formats.has(timezone)) formats.set(timezone, new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }));
  return formats.get(timezone);
}

export function dateInTimezone(value, timezone = businessTimezone) {
  if (value == null || value === '') return null;
  const at = new Date(value);
  if (!Number.isFinite(+at)) return null;
  const parts = Object.fromEntries(formatter(timezone).formatToParts(at).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
}

// 纯日期和无偏移的业务时间沿用字面日期，带偏移的时间按上海时区换日。
export function crmBusinessDate(value) {
  if (typeof value !== 'string') return null;
  const date = value.slice(0, 10);
  if (!validBusinessDate(date)) return null;
  if (value === date) return date;
  if (!/^T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(value.slice(10))) return null;
  return dateInTimezone(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + '+08:00');
}

export function instantForDate(date, time = '00:00', timezone = businessTimezone) {
  const target = Date.parse(date + 'T' + time + ':00Z');
  let instant = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = Object.fromEntries(formatter(timezone).formatToParts(instant).map(({ type, value }) => [type, value]));
    const represented = Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + 'Z');
    if (represented === target) return instant;
    instant += target - represented;
  }
  return instant;
}

export const shiftBusinessDate = (date, days) =>
  new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

export function localBusinessInstant(value, dateFor) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
  if (!dateFor?.instant) return value + ':00+08:00';
  const time = dateFor.instant(value.slice(0, 10), value.slice(11));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
