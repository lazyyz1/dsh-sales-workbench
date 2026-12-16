import { createHash } from 'node:crypto';
import { weComOwnerId } from './sales-wecom-login.mjs';
import { INTERNAL_TRANSFER_ADD_WAYS } from './modules/intake-master/acquisition.mjs';

export const weComCustomerId = (corpId, externalId) =>
  'WECOM-' + createHash('sha256').update(corpId + ':' + externalId).digest('hex').slice(0, 24);
export const isWeComCustomerId = value => typeof value === 'string' && /^WECOM-[a-f0-9]{24}$/.test(value);
export const isLocalWeComCustomerId = value => typeof value === 'string' && value.startsWith('local-wecom-');
export const validWeComId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
export const validWeComName = value => typeof value === 'string' && !!value.trim() && value.length <= 200;

// A workbench poll has no M1 epoch. Use the exact WeCom member + creation time,
// within this customer's card, to match another observation without inventing an epoch.
function matchingClues(body, existing, at) {
  if (!body.matchingClues || typeof body.matchingClues !== 'object') return {};
  const input = body.matchingClues;
  const relations = new Map((existing?.relations ?? []).map(row => [JSON.stringify([row.memberId, row.enteredAt]), row]));
  for (const item of Array.isArray(input.relations) ? input.relations : []) {
    if (!validWeComId(item?.memberId) || !Number.isSafeInteger(item.createtime) || item.createtime <= 0 ||
        !Number.isFinite(+new Date(item.createtime * 1000))) continue;
    const enteredAt = new Date(item.createtime * 1000).toISOString();
    const key = JSON.stringify([item.memberId, enteredAt]);
    const prev = relations.get(key);
    const way = Number.isSafeInteger(item.addWay) && item.addWay >= 0 ? item.addWay : null;
    const state = typeof item.state === 'string' ? item.state.trim().slice(0, 500) : '';
    relations.set(key, { memberId: item.memberId, enteredAt, observedAt: prev?.observedAt ?? at,
      addWay: prev?.addWay || way, state: prev?.state || state,
      ...(prev?.conflict || prev?.addWay && way && prev.addWay !== way ? { conflict: true } : {}) });
  }
  const strings = ['name', 'corpName', 'remark', 'description', 'remark_corp_name'];
  return {
    ...(relations.size && { relations: [...relations.values()] }),
    ...Object.fromEntries(strings.map(key => [key, typeof input[key] === 'string' ? input[key].trim().slice(0, 500) : ''])),
    remark_mobiles: Array.isArray(input.remark_mobiles) ? input.remark_mobiles
      .filter(value => typeof value === 'string').slice(0, 30).map(value => value.slice(0, 80)) : [],
    createtime: Number.isSafeInteger(input.createtime) && input.createtime > 0 ? input.createtime : null,
  };
}

export function prepareWeComImport(body, at, existing, RequestError, resolveOwner) {
  const { corpId, externalId, name, memberId, ownerName, enteredAt, addWay, backfill } = body;
  if (!validWeComId(corpId) || !validWeComId(externalId) || !validWeComId(memberId) ||
      !validWeComName(name) || !validWeComName(ownerName) || !Number.isFinite(Date.parse(enteredAt))) {
    throw new RequestError(400, '企微客资缺少有效的客户、接待人或添加时间。');
  }
  const id = weComCustomerId(corpId, externalId);
  const owner = resolveOwner ? resolveOwner(corpId, memberId, ownerName.trim()) :
    { id: weComOwnerId(corpId, memberId), name: ownerName.trim() };
  if (existing?.owner && (existing.wecomOwnerId ?? existing.owner.id) !== owner.id) {
    throw new RequestError(409, '该客户已归属其他接待人，请先核对企微。');
  }
  const lead = existing ? { ...existing } : {
    id, name: name.trim(), contact: '',
    source: backfill === true ? '企微存量导入' : addWay === 1 ? '企微扫码' : addWay === 10 ? '视频号添加' : addWay === 16 ? '获客链接' : '企微客户联系',
    note: backfill === true ? '从企微同步的存量客户。' : '企微新增客户，等待接待人记录首联。', enteredAt, nextAt: '',
    events: [{ type: 'import', id: 'wecom-import:' + id, at, actor: '企业微信',
      text: (backfill === true ? '存量客户直接归属 ' : '新增客户直接归属 ') + owner.name,
      ...(backfill === true || INTERNAL_TRANSFER_ADD_WAYS.has(addWay) ? {} :
        { wecomNotice: { type: 'assigned', ...(resolveOwner ? { recipient: owner.id } : { memberId }) } }) }],
  };
  if (!lead.owner) {
    lead.owner = owner;
    lead.stage = '待首联';
  }
  // memberName：企微里的接待员工显示名。飞书原客户表的「接待员工」和表上的自动化依赖它，不能用人员姓名代替。
  lead.wecom = { ...(typeof lead.wecom === 'object' ? lead.wecom : {}), corpId, externalId, memberId, memberName: ownerName.trim(),
    ...matchingClues(body, lead.wecom, at),
    ...(!existing && { addedMemberId: memberId, addWay: Number.isSafeInteger(addWay) ? addWay : null,
      state: typeof body.state === 'string' ? body.state.trim().slice(0, 500) : '' }),
    ...(!existing && backfill === true ? { backfill: true } : {}) };
  return lead;
}

export function applyWeComLifecycle(lead, body, at, RequestError, resolveOwner) {
  const { corpId, externalId, kind, memberId, ownerName, operationId } = body;
  if (!validWeComId(corpId) || !validWeComId(externalId) || !validWeComId(operationId) ||
      !['removed', 'restored', 'owner-changed', 'matching-clues', 'transfer-failed'].includes(kind) ||
      (kind === 'transfer-failed' && !validWeComId(memberId)) ||
      (kind === 'matching-clues' && (!validWeComId(memberId) || !body.matchingClues)) ||
      (kind === 'owner-changed' && (!validWeComId(memberId) || !validWeComName(ownerName)))) {
    throw new RequestError(400, '企微客户状态变更资料有误。');
  }
  if (!lead?.wecom || lead.wecom?.local || lead.id !== weComCustomerId(corpId, externalId)) {
    throw new RequestError(404, '找不到该企微客户。');
  }
  if (kind === 'matching-clues') {
    const handingOff = lead.wecom.memberId === memberId && lead.events?.some(e => e.reason === '员工离职自动交接');
    if (!handingOff) {
      const ownerId = resolveOwner ? resolveOwner(corpId, memberId, lead.owner?.name).id : weComOwnerId(corpId, memberId);
      if ((lead.wecomOwnerId ?? lead.owner?.id) !== ownerId) throw new RequestError(409, '客户负责人已变化，请重新获取匹配资料。');
    }
    const wecom = { ...lead.wecom, memberId, ...matchingClues(body, lead.wecom, at) };
    return JSON.stringify(wecom) === JSON.stringify(lead.wecom) ? lead : { ...lead, wecom };
  }
  const event = { id: operationId, at, actor: '企业微信' };
  const events = lead.events || [];
  if (events.some(row => row.id === operationId)) return lead;
  if (kind === 'transfer-failed') {
    return { ...lead, events: [{ ...event, type: 'wecom-transfer-failed',
      text: '企微客户接替失败', reason: String(body.reason || '').slice(0, 100), memberId }, ...events] };
  }
  let next;
  if (kind === 'owner-changed') {
    const observations = Array.isArray(body.matchingClues?.relations) ? body.matchingClues.relations : [];
    const seen = observations.find(r => r.memberId === memberId);
    const previousAssignment = events.find(e => e.type === 'handoff');
    const needsReview = Boolean(lead.wecom.pendingInheritance) || new Set(observations.map(r=>r.memberId)).size > 1 ||
      (seen && INTERNAL_TRANSFER_ADD_WAYS.has(seen.addWay)) ||
      (previousAssignment && previousAssignment.actor !== '企业微信');
    if (needsReview) {
      // A poll is evidence of a relationship, never confirmation of an internal transfer.
      const wecom = { ...lead.wecom, ...matchingClues(body,lead.wecom,at),
        transferReview:{ from:lead.wecom.memberId, to:memberId,
          reason: observations.length > 1 ? 'multiple' : previousAssignment ? 'manual' : 'unverified' } };
      return JSON.stringify(wecom) === JSON.stringify(lead.wecom) ? lead : { ...lead, wecom };
    }
    const owner = resolveOwner ? resolveOwner(corpId, memberId, ownerName.trim()) :
      { id: weComOwnerId(corpId, memberId), name: ownerName.trim() };
    if ((lead.wecomOwnerId ?? lead.owner?.id) === owner.id) {
      const wecom = { ...lead.wecom, memberId, memberName: ownerName.trim(), ...matchingClues(body, lead.wecom, at) };
      return JSON.stringify(wecom) === JSON.stringify(lead.wecom) ? lead : { ...lead, wecom };
    }
    next = { ...lead, owner, initialOwnerId: lead.initialOwnerId ?? lead.owner?.id,
      wecomOwnerId: owner.id, wecom: { ...lead.wecom, corpId, externalId, memberId, memberName: ownerName.trim(),
        ...matchingClues({ matchingClues: body.matchingClues || {} }, lead.wecom, at) } };
    const takeover = next.wecom.createtime * 1000;
    const previous = Math.max(Date.parse(lead.enteredAt), ...events.filter(row => row.type === 'handoff')
      .map(row => Date.parse(row.handoffAt || row.at)).filter(Number.isFinite));
    const handoffAt = takeover > previous && takeover <= Date.parse(at) ? new Date(takeover).toISOString() : at;
    // 接手的人不用自己安排：自动排一条今天的下一步，原来的计划也带上
    if (lead.queueOverride !== 'closed' && lead.stage !== '已结束' && !lead.nextAt && !lead.nextStep && !lead.crmV2?.nextFollowAt) {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(at));
      next.nextAt = today;
      if (!lead.crmV2?.contactRestricted && !lead.crmV2?.terminalType)
        next.nextStep = ('刚从 ' + (lead.owner?.name || '同事') + ' 接手，请先核对以往的沟通记录。').slice(0, 200);
    }
    Object.assign(event, { type: 'handoff', handoffAt, fromOwner: lead.owner, toOwner: owner,
      text: '企微客户转交至 ' + owner.name,
      wecomNotice: { type: 'handoff', ...(resolveOwner ? { recipient: owner.id } : { memberId }) } });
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
