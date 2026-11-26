export const normalInterval = 5 * 60000;
export const urgentInterval = 60000;
export const policyPoll = 15000;
// Three scheduled opportunities, matching the existing 3-minute first-response SLA in urgent mode.
export const urgentFreshness = 3 * urgentInterval;
export const normalFreshness = 2 * normalInterval;
export const maxPackageBytes = 256 * 1024 * 1024;
export const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const packageHashPattern = /^[a-f0-9]{64}$/;
// M1b is the cutoff. Older assistants retain pairing, heartbeat and update access.
export const collectorProtocolVersion = 2;
export const obsoleteCollector = { code: 'COLLECTOR_UPGRADE_REQUIRED', error: '请升级采集助手后再同步聊天' };
export const maxBatchBytes = 57000;
export const maxBatchRows = 100;

export const collectorStatuses = Object.freeze({
  ok: ['正常', '采集助手会自动同步，电脑开机后打开企业微信即可。', 'green'],
  'wecom-closed': ['企微没打开', '打开电脑上的企业微信。', 'yellow'],
  'wecom-login': ['企微没登录', '在电脑的企业微信里登录你的工作账号。', 'yellow'],
  'wrong-account': ['登录的不是你的账号', '请切回你在工作台绑定的企业微信账号，再重试。', 'red'],
  'account-confirmation': ['等待确认本机企微', '请核对本机企微姓名和公司，再在工作台确认。', 'yellow'],
  'account-identify': ['本机账号尚未识别', '请确认桌面企业微信已登录自己的工作账号，再点「立即采集」。', 'yellow'],
  incompatible: ['企微版本不兼容', '请联系管理员核对企业微信和采集助手版本。', 'red'],
  offline: ['网络连不上工作台', '请检查网络，试着在浏览器里打开工作台。助手连上后会恢复。', 'red'],
  revoked: ['令牌被吊销', '在工作台重新下载采集助手，安装并确认配对。', 'red'],
  pairing: ['等待配对', '在打开的浏览器页面登录工作台，确认电脑属于你。', 'yellow'],
  busy: ['正在采集', '企业微信记录正在读取，助手会自动继续。', 'yellow'],
  'collect-failed': ['读取失败', '确认企业微信已登录后，从采集助手托盘菜单点「立即采集」。', 'red'],
  'upload-failed': ['上传失败', '工作台还没有确认上传。检查网络后，从采集助手托盘菜单点「立即采集」。', 'red'],
  'waiting-import': ['等待同步', '请刷新连接状态后重试。', 'yellow'],
  'upgrade-required': ['采集助手需要升级', '请在工作台下载新版采集助手。', 'yellow'],
  'review-required': ['部分会话待核对', '请核对工作台的待认领会话或联系管理员。', 'yellow'],
  'pending-repair': ['部分消息待补', '其他可同步消息会继续入库。请联系管理员核对本机归档。', 'yellow'],
});

export function isNewerVersion(next, current) {
  if (!versionPattern.test(next) || !versionPattern.test(current)) return false;
  const old = current.split('.').map(Number);
  const parts = next.split('.').map(Number);
  const index = parts.findIndex((part, i) => part !== old[i]);
  return index !== -1 && parts[index] > old[index];
}
