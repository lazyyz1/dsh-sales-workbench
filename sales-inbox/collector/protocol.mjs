export const maxPackageBytes = 256 * 1024 * 1024;
export const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const packageHashPattern = /^[a-f0-9]{64}$/;
export const disabledCollector = Object.freeze({ code: 'COLLECTOR_DISABLED', error: '桌面采集已停用，请在客户详情上传聊天截图' });
