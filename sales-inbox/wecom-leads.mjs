import { createHash } from 'node:crypto';
import { weComOwnerId } from './sales-wecom-login.mjs';

export const weComCustomerId = (corpId, externalId) =>
  'WECOM-' + createHash('sha256').update(corpId + ':' + externalId).digest('hex').slice(0, 24);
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
