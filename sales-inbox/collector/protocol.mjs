export const normalInterval = 5 * 60000;
export const maxPackageBytes = 256 * 1024 * 1024;
export const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const packageHashPattern = /^[a-f0-9]{64}$/;
export const disabledCollector = Object.freeze({ code: 'COLLECTOR_DISABLED', error: '桌面采集已停用，请在客户详情上传聊天截图' });

export function isNewerVersion(next, current) {
  if (!versionPattern.test(next) || !versionPattern.test(current)) return false;
  const old = current.split('.').map(Number);
  const parts = next.split('.').map(Number);
  const index = parts.findIndex((part, i) => part !== old[i]);
  return index !== -1 && parts[index] > old[index];
}
