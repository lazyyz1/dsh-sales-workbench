import { dateInTimezone } from '../../business-clock.mjs';
import { createCustomerDeals, summarizeConfirmedDeals } from '../../customer-deals.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { executeDealCommand } from '../crm-v2/deal-command.mjs';
import { DEFAULT_LIMITS } from '../shared/contracts.mjs';
import { authorizeWrite, fields, invalid, jsonBody, missing, versionConflict, wrongMethod } from './shared.mjs';
import { viewSnapshot } from './view-audit.mjs';

export const dealsRouteSpec = { path: '/sales/m-api/customers/:id/deals', kind: 'exact', transport: 'web', access: 'team',
  methods: ['GET', 'POST'], bodyLimit: DEFAULT_LIMITS.customerJsonMaxBytes, matcher: /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/deals$/ };
export const revokeDealRouteSpec = { ...dealsRouteSpec, path: dealsRouteSpec.path + '/revoke',
  methods: ['POST'], matcher: /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/deals\/revoke$/ };

function confirmedView(rows, canRevoke, accountName = '') {
  const { count, amount, paid } = summarizeConfirmedDeals(rows);
  const items = rows.map(row => ({
    id: row.id, product: row.product ?? '', amount: row.amount, paid: row.paid ?? 0, date: row.date ?? '',
    confirmedAt: row.confirmedAt ?? row.createdAt ?? null, ownerName: row.ownerName ?? '',
    wecomAccountName: row.wecomAccountName || row.wecomAccountId || accountName, canRevoke,
  }));
  return { items, summary: { count, amount, paid, latest: items[0] ?? null } };
}

export function createDealRegistration({ storage, card, now }) {
  const deals = createCustomerDeals({ storage, now, dateFor: dateInTimezone, ErrorType: RequestError });
  return async (request, id, identity, revoke) => {
    if (!revoke && request.method === 'GET') return viewSnapshot(storage, () => {
      identity.actor.assertCurrent();
      const row = storage.getCustomer(id);
      const access = identity.customerAccess.snapshot(identity).viewed(row?.body, 'deals');
      if (!access) throw missing();
      const { canEdit, readOnly } = access;
      return reply(200, { version: row.version, canEdit, readOnly,
        ...confirmedView(deals.confirmed(id), canEdit, access.access.wecomAccountName) });
    });
    if (request.method !== 'POST') throw wrongMethod();
    const body = await jsonBody(request);
    const authorize = lead => authorizeWrite(lead, identity);
    return storage.transaction(() => {
      const lead = storage.getCustomer(id)?.body;
      authorize(lead);
      fields(body, revoke ? ['version', 'requestId', 'dealId', 'reason'] :
        ['version', 'requestId', 'amount', 'paid', 'date', 'product', 'suggestionSignature']);
      if (body.suggestionSignature !== undefined && typeof body.suggestionSignature !== 'string') throw invalid();
      const result = executeDealCommand({ storage, deals, now, lead, authorize, body, revoke,
        actor: { id: identity.actor.realActorId, name: identity.person.name },
        present(deal, updated) {
          const customer = card(updated.body), version = updated.version;
          if (revoke) {
            const { summary } = confirmedView(deals.confirmed(id), true, lead.wecom?.memberName || lead.wecom?.memberId);
            return { deal: { id: deal.id, status: deal.status, revokedAt: deal.revokedAt }, version, customer, summary };
          }
          const { amount, paid, date, product } = deal;
          return { deal: { id: deal.id, amount, paid, date, product }, version, customer, suggestionResolved: false };
        },
      });
      return result.conflict !== undefined ? versionConflict(result.conflict) : reply(200, result);
    });
  };
}
