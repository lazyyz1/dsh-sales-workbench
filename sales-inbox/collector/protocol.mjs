export const normalInterval = 5 * 60000;
export const urgentInterval = 60000;
export const policyPoll = 15000;
export const defaultCollectorMode = 'daily_once';
export const defaultDailyCollectAt = '18:30';
export const dailyTimePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const dailyRetryDelayMs = 15 * 60000;
export const uploadRetryDelayMs = 2 * 60000;
export const circuitBreakerThreshold = 2;
export const globalCircuitTripDevices = 2;
// Three scheduled opportunities, matching the existing 3-minute first-response SLA in urgent mode.
export const urgentFreshness = 3 * urgentInterval;
export const normalFreshness = 2 * normalInterval;
export const maxPackageBytes = 256 * 1024 * 1024;
export const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const wecomVersionPattern = /^\d+(?:\.\d+){1,5}$/;
export const maxApprovedWeComVersions = 50;
export const packageHashPattern = /^[a-f0-9]{64}$/;

export function normalizeWeComVersion(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= 64 && wecomVersionPattern.test(text) ? text : '';
}
// M1b is the cutoff. Older assistants retain pairing, heartbeat and update access.
export const collectorProtocolVersion = 2;
// V4 waits for a durable server receipt before leaving first collection.
export const collectorDeviceProtocolVersion = 4;
export const obsoleteCollector = { code: 'COLLECTOR_UPGRADE_REQUIRED', error: '请升级采集助手后再同步聊天' };
export const disabledCollector = Object.freeze({ code: 'COLLECTOR_DISABLED', error: '公司已停用桌面采集' });
export const maxBatchBytes = 57000;
export const maxBatchRows = 100;
export const maxAccountSample = 24;

// 每天定时采集必须在日报截点之后，否则当天的聊天证据盖不到截点，日报只能拖到第二天才传
export const collectAfterCutoffMinutes = 5;
export function collectAfterCutoff(dailyAt, cutoff, gap = collectAfterCutoffMinutes) {
  const toMinutes = value => { const match = dailyTimePattern.exec(String(value || '').trim()); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };
  const at = toMinutes(dailyAt) ?? toMinutes(defaultDailyCollectAt);
  const end = toMinutes(cutoff);
  if (end === null || at >= end + gap) return String(dailyAt || defaultDailyCollectAt).trim();
  const next = Math.min(end + gap, 23 * 60 + 59);
  return String(Math.floor(next / 60)).padStart(2, '0') + ':' + String(next % 60).padStart(2, '0');
}

export function normalizeCollectorSettings(raw = {}) {
  const collector = raw?.collector && typeof raw.collector === 'object' ? raw.collector : {};
  const notify = raw?.notify && typeof raw.notify === 'object' ? raw.notify : {};
  const mode = collector.mode === 'realtime' ? 'realtime' : defaultCollectorMode;
  const dailyAt = typeof collector.dailyAt === 'string' && dailyTimePattern.test(collector.dailyAt.trim())
    ? collector.dailyAt.trim() : defaultDailyCollectAt;
  const catchupMissedDay = collector.catchupMissedDay !== false;
  const firstResponseAlerts = notify.firstResponseAlerts !== undefined
    ? notify.firstResponseAlerts === true : mode === 'realtime';
  const followupResponseAlerts = notify.followupResponseAlerts !== undefined
    ? notify.followupResponseAlerts === true : mode === 'realtime';
  const approvedWeComVersions = Array.isArray(collector.approvedWeComVersions)
    ? [...new Set(collector.approvedWeComVersions.map(normalizeWeComVersion).filter(Boolean))].slice(0, maxApprovedWeComVersions)
    : [];
  return {
    enabled: collector.enabled !== false,
    mode,
    dailyAt,
    catchupMissedDay,
    firstResponseAlerts,
    followupResponseAlerts,
    circuitBreakerEnabled: collector.circuitBreakerEnabled !== false,
    approvedWeComVersions,
  };
}

export const collectorStatuses = Object.freeze({
  ok: ['正常', '采集助手会每天定时自动同步一次，采完即退，平时不触碰企业微信。', 'green'],
  'wecom-closed': ['企微没打开', '打开电脑上的企业微信。', 'yellow'],
  'wecom-login': ['企微没登录', '在电脑的企业微信里登录你的工作账号。', 'yellow'],
  'wrong-account': ['登录的不是你的账号', '请切回你在工作台绑定的企业微信账号，再重试。', 'red'],
  'account-confirmation': ['等待确认本机企微', '请核对本机企微姓名和公司，再在工作台确认。', 'yellow'],
  'account-identify': ['本机账号尚未识别', '请确认桌面企业微信已登录自己的工作账号，再点「立即采集」。', 'yellow'],
  incompatible: ['企微版本不兼容', '请联系管理员核对企业微信和采集助手版本。', 'red'],
  'circuit-open': ['安全熔断已暂停', '检测到企业微信版本更新或本机采集接口拒绝，已自动停止采集以防封号。请管理员排查兼容性后再解除熔断。', 'red'],
  offline: ['网络连不上工作台', '请检查网络，试着在浏览器里打开工作台。助手连上后会恢复。', 'red'],
  revoked: ['令牌被吊销', '在工作台重新下载采集助手，安装并确认配对。', 'red'],
  pairing: ['等待配对', '在打开的浏览器页面登录工作台，确认电脑属于你。', 'yellow'],
  busy: ['正在采集', '企业微信记录正在读取，采完后会自动退出采集组件。', 'yellow'],
  'collect-failed': ['读取失败', '确认企业微信已登录后，可稍后重试或联系管理员排查。', 'red'],
  'archive-start-failed': ['采集组件未启动', '可能被杀毒软件或 Windows 安全中心拦截，请把采集助手加入信任后等待下次自动采集', 'yellow'],
  'upload-failed': ['上传待重试', '本机记录已抓取完成，网络恢复后会自动断点续传，不会重复读取企微。', 'yellow'],
  'waiting-import': ['等待定时采集', '助手在线，到达每日定时时间后会自动采集一次。', 'green'],
  'upgrade-required': ['采集助手需要升级', '请在工作台下载新版采集助手。', 'yellow'],
  'review-required': ['部分会话待核对', '请核对工作台的待认领会话或联系管理员。', 'yellow'],
  'pending-repair': ['部分消息待补', '其他可同步消息会继续入库。请联系管理员核对本机归档。', 'yellow'],
});

export function collectorGuide(state, detail) {
  const guide = collectorStatuses[state][1];
  return state === 'archive-start-failed' && detail ? guide + '（' + detail + '）' : guide;
}

export function isNewerVersion(next, current) {
  if (!versionPattern.test(next) || !versionPattern.test(current)) return false;
  const old = current.split('.').map(Number);
  const parts = next.split('.').map(Number);
  const index = parts.findIndex((part, i) => part !== old[i]);
  return index !== -1 && parts[index] > old[index];
}
