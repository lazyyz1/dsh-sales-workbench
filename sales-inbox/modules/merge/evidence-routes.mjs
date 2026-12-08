import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { isMasterCustomer } from '../../customer-master.mjs';
import { canReadOwner } from '../../platform/authorization.mjs';
import { parseMultipartImages } from '../evidence-guard/screenshots.mjs';
import { customerTenant, fields, inScope, invalid, jsonBody, missing, parameters, wrongMethod } from '../mobile-api/shared.mjs';
import { DEFAULT_LIMITS, SESSION_KINDS } from '../shared/contracts.mjs';
import { evidenceActor } from './evidence-services.mjs';

function operation(path, method, contentType, bodyLimit) {
  const full = '/sales/m-api/' + path;
  return { path: full, kind: 'exact', transport: 'web', access: 'team', methods: [method],
    matcher: new RegExp('^' + full.replace(':id', '([A-Za-z0-9_.-]{1,128})') + '$'),
    ...(contentType && { contentType, bodyLimit }) };
}
const evidence = operation('customers/:id/evidence', 'GET');
const upload = operation('customers/:id/screenshots', 'POST', 'multipart/form-data', DEFAULT_LIMITS.screenshotRequestMaxBytes);
const confirm = operation('customers/:id/screenshots/confirm', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
const alerts = operation('redline/alerts', 'GET');
const resolve = operation('redline/alerts/:id/resolve', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
export const evidenceRouteSpecs = [evidence, upload, confirm, alerts, resolve];

function pageLimit(value) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw invalid();
  return Number(value);
}

function customerTitles(customer) {
  return [customer.name, customer.wecom?.name, customer.wecom?.remark ?? customer.remark]
    .map(value => typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '');
}

function ambiguousName(storage, customer, tenant, ownerTenantFor) {
  const titles = new Set(customerTitles(customer).filter(Boolean));
  return storage.listCustomers().some(({ body }) => body.id !== customer.id && isMasterCustomer(body) &&
    body.wecom?.corpId === customer.wecom.corpId && customerTitles(body).some(title => titles.has(title)) &&
    customerTenant(body, ownerTenantFor) === tenant);
}

export function createEvidenceRoutes({ mobile, storage, mobileAuth, tenantKey }) {
  async function handle(spec, request) {
    const url = new URL(request.url);
    const match = spec.matcher.exec(url.pathname);
    if (!match) throw missing();
    if (!spec.methods.includes(request.method)) throw wrongMethod();
    const review = spec === alerts || spec === resolve;
    const identity = review ? mobileAuth(request) : mobileAuth(request, { sessionKind: SESSION_KINDS.SALES_WECOM });
    const actor = evidenceActor(identity);
    const tenant = tenantKey();
    const { db, redline, screenshots, evidence: store } = mobile.services();
    if (review) {
      if (spec === alerts) {
        const { status, limit } = parameters(url.searchParams, ['status', 'limit']);
        if (status !== undefined && !['open', 'confirmed', 'dismissed', 'remediated'].includes(status)) throw invalid();
        return mobile.snapshot(() => redline.listAlerts({ actor, tenantKey: tenantKey(), status, limit: pageLimit(limit) }));
      }
      parameters(url.searchParams, []);
      const body = await jsonBody(request);
      fields(body, ['expectedVersion', 'expectedEvidenceVersion', 'action', 'note']);
      if (![body.expectedVersion, body.expectedEvidenceVersion].every(n => Number.isSafeInteger(n) && n > 0) ||
          (body.note !== undefined && typeof body.note !== 'string')) throw invalid();
      return redline.resolveAlert({ ...body, actor, tenantKey: tenantKey(), alertId: match[1] });
    }
    const customerId = match[1];
    const scope = { tenantId: tenant, corpId: actor.corpId, customerId };
    if (spec === evidence) {
      const { cursor, limit } = parameters(url.searchParams, ['cursor', 'limit']);
      // 同一读快照内检查当前负责人和证据，避免客户转交时越权。
      return mobile.snapshot(() => {
        actor.assertCurrent();
        const lead = storage.getCustomer(customerId)?.body;
        if (tenant !== tenantKey() || !lead?.crmV2 || !inScope(lead, identity, canReadOwner, tenant)) throw missing();
        return store.listForCustomer({ ...scope, cursor, limit: pageLimit(limit) });
      });
    }
    parameters(url.searchParams, []);
    mobile.assertCanWrite(db, actor, scope);
    if (spec === confirm) {
      const body = await jsonBody(request);
      fields(body, ['pendingBatchId']);
      return mobile.screenshot(request, actor, scope, () => screenshots.confirm({ ...actor, customerId, pendingBatchId: body.pendingBatchId }));
    }
    mobile.requireVlm();
    const files = await parseMultipartImages(request);
    return mobile.screenshot(request, actor, scope, () => {
      const customer = mobile.assertCanWrite(db, actor, scope);
      const originalTitles = customerTitles(customer);
      return screenshots.upload({ ...actor, files, customer: { ...customer, remark: customer.wecom.remark ?? customer.remark },
        reviewCustomer: () => storage.runOn(db, () => {
          const latest = mobile.assertCanWrite(db, actor, scope);
          const titles = customerTitles(latest);
          return { name: latest.name, remark: latest.wecom.remark ?? latest.remark,
            titlesChanged: titles.some((title, index) => title !== originalTitles[index]),
            ambiguousName: ambiguousName(storage, latest, tenant, identity.ownerTenantFor) };
        }) });
    });
  }
  return evidenceRouteSpecs.map(spec => [spec.path, async request => {
    try { return reply(200, await handle(spec, request)); }
    catch (error) {
      if (!(error instanceof RequestError)) throw error;
      return reply(error.status, { error: error.message, code: error.status === 413 ? 'BODY_TOO_LARGE' : error.code ?? null });
    }
  }]);
}
