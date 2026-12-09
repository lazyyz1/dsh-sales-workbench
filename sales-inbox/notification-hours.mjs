export const defaultWorkHours = '08:30-21:30';
const minute = 60000;
const day = 1440 * minute;
const businessOffset = 8 * 60 * minute;
const range = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function validWorkHours(value) {
  return typeof value === 'string' && range.test(value) && value.slice(0, 5) !== value.slice(6);
}

export function workWindow(at, hours = defaultWorkHours) {
  const [, startHour, startMinute, endHour, endMinute] = range.exec(hours);
  const open = (+startHour * 60 + +startMinute) * minute;
  const close = (+endHour * 60 + +endMinute) * minute;
  const midnight = Math.floor((at + businessOffset) / day) * day - businessOffset;
  let start = midnight + open;
  if (at < start) start -= day;
  const end = start + close - open + (close < open ? day : 0);
  return { start, end, working: at >= start && at < end };
}
