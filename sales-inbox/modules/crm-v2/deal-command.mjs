import { dateInTimezone } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { createCrmCommand } from './command.mjs';

const fail = (status, code, message) => { throw new RequestError(status, message, { code }); };

// 两端在同一写事务内取得客户和当前权限。旧日报允许省略版本和请求号，仍用事务内最新版本写卡。
export function executeDealCommand({ storage, deals, now, lead, actor, authorize, body, revoke, present, legacy = false }) {
  const { id } = lead;
  const row = storage?.getCustomer(id);
  const current = row?.body ?? lead;
  authorize(current);
  if (row && !current.crmV2) fail(409, 'CRM_NOT_MIGRATED', '客户数据还没升级，请稍后再试');
  const { requestId, version, dealId } = body;
  if ((!legacy || requestId !== undefined) &&
      (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId))) {
    fail(400, 'INVALID_ARGUMENT', '请求编号有误');
  }
  if ((!legacy || version !== undefined) && (!Number.isSafeInteger(version) || version < 0)) {
    fail(400, 'INVALID_ARGUMENT', '请提供客户版本');
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (revoke && (!reason || [...reason].length > 200 || typeof dealId !== 'string' || !dealId.trim())) {
    fail(400, 'INVALID_ARGUMENT', '请选择成交并填写 1 至 200 字的撤销理由');
  }
  const key = JSON.stringify([id, requestId]);
  const receipts = requestId && storage?.doc(legacy ? (revoke ? 'daily-deal-revoke-receipts' : 'daily-deal-receipts') :
    revoke ? 'mobile-deal-revoke-receipts' : 'mobile-deal-receipts');
  const saved = receipts?.get(key);
  if (saved && revoke) {
    if (saved.dealId !== dealId || saved.reason !== reason) {
      fail(409, 'IDEMPOTENCY_KEY_REUSED', '该请求编号已用于其他操作');
    }
    return saved.result;
  }
  if (revoke) {
    const target = deals.get(dealId);
    if (target?.customerId !== id || !['confirmed', 'revoked'].includes(target.status)) {
      fail(404, 'DEAL_NOT_FOUND', '找不到这笔成交');
    }
    if (target.status === 'revoked') fail(409, 'ALREADY_RESOLVED', '这笔成交已经撤销');
  }
  if (!saved && version !== undefined && version !== row?.version) {
    return { conflict: row?.version };
  }
  let deal;
  if (revoke) {
    deal = deals.revoke(actor.name, dealId, reason);
  } else {
    // 跨日重试沿用首次登记日，旧回执（含 suggestionResolved）原样返回。
    const input = body.date === undefined && !legacy ? { ...body, date: saved?.deal.date ?? dateInTimezone(now()) } : body;
    try {
      if (saved) {
        const values = deals.details(input);
        if (Object.keys(values).some(k => values[k] !== saved.deal[k])) {
          fail(409, 'DEAL_REQUEST_CONFLICT', '该请求编号已用于另一笔登记');
        }
        return saved;
      }
      deal = deals.add(actor.name, current, input);
      if (deal.status !== 'confirmed') fail(409, 'DEAL_REQUEST_CONFLICT', '该请求编号对应的成交已撤销');
    } catch (error) {
      if (!(error instanceof RequestError) || error.code) throw error;
      fail(error.status, error.status === 400 ? 'INVALID_ARGUMENT' : 'DEAL_REQUEST_CONFLICT', error.message);
    }
  }
  // 即使撤销的是旧单，最新一笔的金额未变，也要递增客户版本。
  const updated = current.crmV2 ? createCrmCommand({ storage, deals, now }).syncRegisteredDeal({
    id, expectedVersion: row.version, authorize, actorId: actor.id, legacyDealId: deal.id,
  }) : row;
  const result = present(deal, updated);
  receipts?.set(key, revoke ? { reason, dealId, result } : result);
  return result;
}
