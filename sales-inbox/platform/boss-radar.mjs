import { RequestError } from '../core/request-error.mjs';

// 调用方在同一写事务中核验权限和告警范围。
export function updateRadar(doc, tenant, body, actorName, at = Date.now()) {
  const current = { ...doc.get(tenant) };
  const stamp = new Date(at).toISOString();
  const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 240;
  if (body?.action === 'mark') {
    if (!validId(body.id)) throw new RequestError(400, '缺少有效的预警编号');
    current[body.id] = { at: stamp, by: actorName, label: String(body.label || '').slice(0, 160) };
  } else if (body?.action === 'mark-many') {
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 200) throw new RequestError(400, '请选择有效的预警项');
    for (const item of body.items) {
      if (validId(item?.id)) current[item.id] = { at: stamp, by: actorName, label: String(item.label || '').slice(0, 160) };
    }
  } else if (body?.action === 'unmark') {
    if (!validId(body.id)) throw new RequestError(400, '缺少有效的预警编号');
    delete current[body.id];
  } else if (body?.action === 'clear-all') {
    for (const key of Object.keys(current)) delete current[key];
  } else {
    throw new RequestError(400, '请选择有效的雷达处理操作');
  }
  const trimmed = Object.fromEntries(Object.entries(current)
    .sort(([, a], [, b]) => String(b?.at || '').localeCompare(String(a?.at || ''))).slice(0, 500));
  doc.set(tenant, trimmed);
  return trimmed;
}
