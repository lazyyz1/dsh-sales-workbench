import { dateInTimezone } from '../../business-clock.mjs';
import { createCustomerDeals } from '../../customer-deals.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { canReadOwner } from '../../platform/authorization.mjs';
import { DEFAULT_LIMITS } from '../shared/contracts.mjs';
import { authorizeWrite, fields, inScope, invalid, jsonBody, missing, versionConflict, wrongMethod } from './shared.mjs';

export const dealsRouteSpec = { path: '/sales/m-api/customers/:id/deals', kind: 'exact', transport: 'web', access: 'team',
  methods: ['POST'], bodyLimit: DEFAULT_LIMITS.customerJsonMaxBytes, matcher: /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/deals$/ };

export function createDealRegistration({ storage, command, card, now }) {
  // 手机端固定用上海日校验，PC 仍可使用其业务档案配置的时区。
  const deals = createCustomerDeals({ storage, now, dateFor: dateInTimezone, ErrorType: RequestError });
  const receipts = storage.doc('mobile-deal-receipts');
  return async (request, id, identity) => {
    if (request.method !== 'POST') throw wrongMethod();
    const body = await jsonBody(request);
    const authorize = lead => {
      authorizeWrite(lead, identity);
      if (!inScope(lead, identity, canReadOwner)) throw missing();
    };
    return storage.transaction(() => {
      const row = storage.getCustomer(id);
      authorize(row?.body);
      fields(body, ['version', 'requestId', 'amount', 'paid', 'date', 'product', 'suggestionSignature']);
      if (!Number.isSafeInteger(body.version) || body.version < 0 || typeof body.requestId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(body.requestId)) throw invalid();
      if (body.suggestionSignature !== undefined && typeof body.suggestionSignature !== 'string') throw invalid();
      const key = JSON.stringify([id, body.requestId]);
      const saved = receipts.get(key);
      if (!saved && body.version !== row.version) return versionConflict(row.version);
      // 跨日重试沿用首次业务日；后续改卡也不改变登记回执。
      const input = { ...body, date: body.date === undefined ? saved?.deal.date ?? dateInTimezone(now()) : body.date };
      let deal;
      try {
        if (saved) {
          const values = deals.details(input);
          if (Object.keys(values).some(k => values[k] !== saved.deal[k])) throw new RequestError(409, '该请求编号已用于另一笔登记');
          return reply(200, saved);
        }
        deal = deals.add(identity.person.name, row.body, input);
        if (deal.status !== 'confirmed') throw new RequestError(409, '该请求编号对应的成交已撤销');
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        throw new RequestError(error.status, error.message, { code: error.status === 400 ? 'INVALID_ARGUMENT' : 'DEAL_REQUEST_CONFLICT' });
      }
      const signature = body.suggestionSignature;
      const suggestionResolved = Boolean(signature && signature === row.body.crmV2?.aiPendingSuggestion?.signature);
      let version = body.version;
      if (suggestionResolved) {
        ({ version } = command.resolveSuggestion({ id, expectedVersion: version, authorize,
          actor: { id: identity.actor.realActorId, name: identity.person.name }, signature, decision: 'accept', dealId: deal.id }));
      }
      // A confirmed deal is authoritative even when the accepted suggestion concerned another stage.
      const updated = suggestionResolved && row.body.crmV2.aiPendingSuggestion.type === 'won'
        ? storage.getCustomer(id)
        : command.syncRegisteredDeal({ id, expectedVersion: version, authorize, legacyDealId: signature === undefined ? deal.id : undefined });
      const { amount, paid, date, product } = deal;
      const result = { deal: { id: deal.id, amount, paid, date, product }, version: updated.version, customer: card(updated.body), suggestionResolved };
      receipts.set(key, result);
      return reply(200, result);
    });
  };
}
