export const normalInterval = 5 * 60000;
export const urgentInterval = 60000;
export const policyPoll = 15000;
// Three scheduled opportunities, matching the existing 3-minute first-response SLA in urgent mode.
export const urgentFreshness = 3 * urgentInterval;
export const normalFreshness = 2 * normalInterval;
export const maxPackageBytes = 256 * 1024 * 1024;
export const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const packageHashPattern = /^[a-f0-9]{64}$/;

export const collectorStatuses = Object.freeze({
  ok: ['正常', '采集助手会自动同步，电脑开机后打开企业微信即可。', 'green'],
  'wecom-closed': ['企微没打开', '打开电脑上的企业微信。', 'yellow'],
  'wecom-login': ['企微没登录', '在电脑的企业微信里登录你的工作账号。', 'yellow'],
  'wrong-account': ['登录的不是你的账号', '请登录你自己的企业微信。若已登录，请联系管理员核对工作台绑定和存量客户。', 'red'],
  incompatible: ['企微版本不兼容', '请联系管理员核对企业微信和采集助手版本。', 'red'],
  offline: ['网络连不上工作台', '请检查网络，试着在浏览器里打开工作台。助手连上后会恢复。', 'red'],
  revoked: ['令牌被吊销', '在工作台重新下载采集助手，安装并确认配对。', 'red'],
  pairing: ['等待配对', '在打开的浏览器页面登录工作台，确认电脑属于你。', 'yellow'],
  busy: ['正在采集', '企业微信记录正在读取，助手会自动继续。', 'yellow'],
  'waiting-import': ['等待导入存量客户', '请管理员在待认领页面导入企微存量客户。', 'yellow'],
});

export function isNewerVersion(next, current) {
  if (!versionPattern.test(next) || !versionPattern.test(current)) return false;
  const old = current.split('.').map(Number);
  const parts = next.split('.').map(Number);
  const index = parts.findIndex((part, i) => part !== old[i]);
  return index !== -1 && parts[index] > old[index];
}
