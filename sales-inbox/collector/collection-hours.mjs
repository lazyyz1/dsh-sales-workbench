export const defaultCollectionHours = '08:30-21:30';
const minute = 60000;
const day = 1440 * minute;
const businessOffset = 8 * 60 * minute;
const range = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function validCollectionHours(value) {
  return typeof value === 'string' && range.test(value) && value.slice(0, 5) !== value.slice(6);
}

export function collectionWindow(at, hours = defaultCollectionHours) {
  const [, startHour, startMinute, endHour, endMinute] = range.exec(hours);
  const open = (+startHour * 60 + +startMinute) * minute;
  const close = (+endHour * 60 + +endMinute) * minute;
  const midnight = Math.floor((at + businessOffset) / day) * day - businessOffset;
  let start = midnight + open;
  if (at < start) start -= day;
  const end = start + close - open + (close < open ? day : 0);
  return { start, end, working: at >= start && at < end };
}

export const collectionIssues = Object.freeze({
  'manual-busy': '手动采集或同步正在进行',
  'office-offline': '办公室网络或公司工作台暂不可达',
  'team-session': '工作台会话无效或已过期',
  'source-unconfirmed': '本机企微来源尚未确认或当前账号已变化',
  'wecom-closed': '企业微信客户端未运行',
  'wecom-login': '无法确认企业微信已登录',
  'collector-busy': '本机采集器仍在运行',
  'collector-unavailable': '本机采集器暂不可用',
  'circuit-open': '公司或本机已暂停归档读取',
  'pending-repair': '部分归档消息等待修复',
  'collect-failed': '本机采集或读取未完成',
  'upload-failed': '公司工作台未确认聊天上传',
  'upgrade-required': '需要升级采集助手',
  'device-revoked': '采集设备已撤权',
  'report-failed': '公司工作台未确认采集状态',
});
