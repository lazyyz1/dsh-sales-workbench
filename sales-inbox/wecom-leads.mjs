import { createHash } from 'node:crypto';
import { weComOwnerId } from './sales-wecom-login.mjs';

export const weComCustomerId = (corpId, externalId) =>
  'WECOM-' + createHash('sha256').update(corpId + ':' + externalId).digest('hex').slice(0, 24);
export const isWeComCustomerId = value => typeof value === 'string' && /^WECOM-[a-f0-9]{24}$/.test(value);
export const validWeComId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
export const validWeComName = value => typeof value === 'string' && !!value.trim() && value.length <= 200;

export function prepareWeComImport(body, at, existing, RequestError) {
  const { corpId, externalId, name, memberId, ownerName, enteredAt, addWay, backfill } = body;
  if (!validWeComId(corpId) || !validWeComId(externalId) || !validWeComId(memberId) ||
      !validWeComName(name) || !validWeComName(ownerName) || !Number.isFinite(Date.parse(enteredAt))) {
    throw new RequestError(400, '企微客资缺少有效的客户、接待人或添加时间。');
  }
  const id = weComCustomerId(corpId, externalId);
  const owner = { id: weComOwnerId(corpId, memberId), name: ownerName.trim() };
  if (existing?.owner && (existing.wecomOwnerId ?? existing.owner.id) !== owner.id) {
    throw new RequestError(409, '该客户已归属其他接待人，请先核对企微。');
  }
  const lead = existing ? { ...existing } : {
    id, name: name.trim(), contact: '',
    source: backfill === true ? '企微存量导入' : addWay === 1 ? '企微扫码' : addWay === 10 ? '视频号添加' : '企微客户联系',
    note: backfill === true ? '从企微同步的存量客户。' : '企微新增客户，等待接待人记录首联。', enteredAt, nextAt: '',
    events: [{ type: 'import', id: 'wecom-import:' + id, at, actor: '企业微信',
      text: (backfill === true ? '存量客户直接归属 ' : '新增客户直接归属 ') + owner.name,
      ...(backfill === true ? {} : { wecomNotice: { type: 'assigned', memberId } }) }],
  };
  if (!lead.owner) {
    lead.owner = owner;
    lead.stage = '待首联';
  }
  lead.wecom = { ...(typeof lead.wecom === 'object' ? lead.wecom : {}), corpId, externalId, memberId,
    ...(!existing && backfill === true ? { backfill: true } : {}) };
  return lead;
}

export function applyWeComLifecycle(lead, body, at, RequestError) {
  const { corpId, externalId, kind, memberId, ownerName, operationId } = body;
  if (!validWeComId(corpId) || !validWeComId(externalId) || !validWeComId(operationId) ||
      !['removed', 'restored', 'owner-changed'].includes(kind) ||
      (kind === 'owner-changed' && (!validWeComId(memberId) || !validWeComName(ownerName)))) {
    throw new RequestError(400, '企微客户状态变更资料有误。');
  }
  if (!lead?.wecom || lead.wecom?.local || lead.id !== weComCustomerId(corpId, externalId)) {
    throw new RequestError(404, '找不到该企微客户。');
  }
  const event = { id: operationId, at, actor: '企业微信' };
  const events = lead.events || [];
  if (events.some(row => row.id === operationId)) return lead;
  let next;
  if (kind === 'owner-changed') {
    const owner = { id: weComOwnerId(corpId, memberId), name: ownerName.trim() };
    if ((lead.wecomOwnerId ?? lead.owner?.id) === owner.id) return lead;
    next = { ...lead, owner, initialOwnerId: lead.initialOwnerId ?? lead.owner?.id,
      wecomOwnerId: owner.id, wecom: { ...lead.wecom, corpId, externalId, memberId } };
    Object.assign(event, { type: 'handoff', fromOwner: lead.owner, toOwner: owner,
      text: '企微客户转交至 ' + owner.name, wecomNotice: { type: 'handoff', memberId } });
  } else {
    const removed = kind === 'removed';
    if (Boolean(lead.wecom.removed) === removed) return lead;
    next = { ...lead, queueOverride: removed ? 'closed' : 'following',
      wecom: { ...lead.wecom, corpId, externalId, removed } };
    Object.assign(event, { type: 'wecom-' + kind, text: removed ? '客户已不在企微好友列表' : '客户重新出现在企微好友列表' });
  }
  next.events = [event, ...events];
  return next;
}
