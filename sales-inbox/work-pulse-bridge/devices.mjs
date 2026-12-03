import { RequestError } from '../core/request-error.mjs';

export function createPulseDevices({ storage, now = Date.now }) {
  const cache = storage.doc('work-pulse-device-status');
  return {
    devices(tenant) {
      const saved = cache.get(tenant);
      return saved && now() - saved.at <= 120000 ? saved.devices : [];
    },
    save(tenant, rows) {
      if (!Array.isArray(rows) || rows.length > 5000) throw new RequestError(400, '设备列表无效');
      const devices = rows.map(d => {
        if (!d || d.tenantId && d.tenantId !== tenant || typeof d.personId !== 'string' || typeof d.deviceId !== 'string' ||
            ![d.online, d.paused, d.l1Enabled, d.l2Enabled].every(v => typeof v === 'boolean') ||
            d.lastHeartbeatAt != null && !Number.isFinite(Date.parse(d.lastHeartbeatAt)) ||
            typeof d.l2Status !== 'string' || d.l2Status.length > 80) throw new RequestError(400, '设备状态无效');
        return { personId: d.personId, deviceId: d.deviceId, online: d.online, paused: d.paused, l1Enabled: d.l1Enabled,
          l2Enabled: d.l2Enabled, l2Status: d.l2Status, lastHeartbeatAt: d.lastHeartbeatAt ?? null };
      });
      cache.set(tenant, { at: now(), devices });
      return { ok: true, count: devices.length };
    },
  };
}
