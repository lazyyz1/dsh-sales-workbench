import { randomUUID } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { isMasterCustomer } from '../../customer-master.mjs';
import { customerFlags } from '../mobile-api/customer-access.mjs';
import { recordView, viewSnapshot } from '../mobile-api/view-audit.mjs';
import { parseMultipartImages } from '../evidence-guard/screenshots.mjs';
import { customerTenant, fields, invalid, jsonBody, missing, parameters, wrongMethod } from '../mobile-api/shared.mjs';
import { DEFAULT_LIMITS, REDLINE_CATEGORIES, REDLINE_LEVELS } from '../shared/contracts.mjs';
import { evidenceActor } from './evidence-services.mjs';

function operation(path, method, contentType, bodyLimit) {
  const full = '/sales/m-api/' + path;
  return { path: full, kind: 'exact', transport: 'web', access: 'team', methods: [method],
    matcher: new RegExp('^' + full.replace(':id', '([A-Za-z0-9_.-]{1,128})') + '$'),
    ...(contentType && { contentType, bodyLimit }) };
}
const evidence = operation('customers/:id/evidence', 'GET');
const upload = operation('customers/:id/screenshots', 'POST', 'multipart/form-data', DEFAULT_LIMITS.screenshotRequestMaxBytes);
const confirm = operation('customers/:id/screenshots/confirm', 'POST', 'application/json', DEFAULT_LIMITS.screenshotConfirmMaxBytes);
const discard = operation('customers/:id/screenshots/discard', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
const alerts = operation('redline/alerts', 'GET');
const resolve = operation('redline/alerts/:id/resolve', 'POST', 'application/json', DEFAULT_LIMITS.customerJsonMaxBytes);
export const evidenceRouteSpecs = [evidence, upload, confirm, discard, alerts, resolve];

function pageLimit(value) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw invalid();
  return Number(value);
}

function customerTitles(customer) {
  return [customer.name, customer.wecom?.name, customer.wecom?.remark ?? customer.remark]
    .map(value => typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '');
}

// -> 保留原始 JSON 字符串字面量，再由单字段 JSON.parse 解码，避免孤立 UTF-16 代理项在 SQLite ->> 中失真。
function textField(path) {
  return `CASE coalesce(json_type(body, '${path}'), 'null')
    WHEN 'text' THEN body->'${path}' WHEN 'null' THEN NULL ELSE '""' END`;
}

function decodeJsonText(raw) {
  return raw === null ? null : JSON.parse(raw);
}

const nameCandidates = `SELECT id, owner_id, ${textField('$.name')} AS name,
    ${textField('$.wecom.name')} AS wecomName, ${textField('$.wecom.remark')} AS wecomRemark,
    ${textField('$.remark')} AS remark, ${textField('$.tenantKey')} AS tenantKey,
    (body->>'$.feishuPilot') NOT IN (0, '') AS feishuPilot, ${textField('$.owner.id')} AS ownerId
  FROM customers WHERE body->>'$.wecom.corpId' = ? AND id <> ? AND json_type(body, '$.id') = 'text'`;

function ambiguousName(db, customer, tenant, ownerTenantFor) {
  const titles = new Set(customerTitles(customer).filter(Boolean));
  if (!titles.size) return false;
  for (const row of db.prepare(nameCandidates).iterate(customer.wecom.corpId, customer.id)) {
    if (!isMasterCustomer(row)) continue;
    const candidate = {
      name: decodeJsonText(row.name),
      remark: decodeJsonText(row.remark),
      wecom: { name: decodeJsonText(row.wecomName), remark: decodeJsonText(row.wecomRemark) },
      tenantKey: decodeJsonText(row.tenantKey),
      owner: { id: decodeJsonText(row.ownerId) },
    };
    if (customerTitles(candidate).some(title => titles.has(title)) && customerTenant(candidate, ownerTenantFor) === tenant) {
      return true;
    }
  }
  return false;
}

export function createEvidenceRoutes({ mobile, storage, mobileAuth, tenantKey, customerAccess, recordingLinks, screenshotLinks, now }) {
  async function handle(spec, request) {
    const url = new URL(request.url);
    const match = spec.matcher.exec(url.pathname);
    if (!match) throw missing();
    if (!spec.methods.includes(request.method)) throw wrongMethod();
    const review = spec === alerts || spec === resolve;
    const identity = { ...mobileAuth(request, { customer: !review }), customerAccess };
    const actor = evidenceActor(identity);
    const tenant = tenantKey();
    const { db, redline, screenshots, evidence: store } = mobile.services();
    if (review) {
      if (spec === alerts) {
        const { status, limit, level, category, ownerId, customerId, cursor, paged } = parameters(url.searchParams,
          ['status', 'limit', 'level', 'category', 'ownerId', 'customerId', 'cursor', 'paged']);
        if (status !== undefined && !['open', 'confirmed', 'dismissed', 'remediated'].includes(status)) throw invalid();
        if (level !== undefined && !REDLINE_LEVELS.includes(level)) throw invalid();
        if (category !== undefined && !Object.hasOwn(REDLINE_CATEGORIES, category)) throw invalid();
        return mobile.snapshot(() => {
          const { access } = customerAccess.snapshot(identity);
          const readableCorps = new Map();
          function canReadCustomer(id, corpId) {
            if (!readableCorps.has(id)) {
              const lead = storage.getCustomer(id)?.body;
              readableCorps.set(id, access(lead) ? lead.wecom.corpId : null);
            }
            return readableCorps.get(id) === corpId;
          }
          return redline.listAlerts({ actor, tenantKey: tenantKey(), status, limit: pageLimit(limit),
            level, category, ownerId, customerId, cursor, paged: paged === '1', canReadCustomer });
        });
      }
      parameters(url.searchParams, []);
      const authorizeAlert = () => {
        const alert = db.prepare('SELECT customer_id,corp_id FROM redline_alerts WHERE tenant_key=? AND id=?').get(tenant, match[1]);
        const lead = alert && storage.getCustomer(alert.customer_id)?.body;
        if (!lead || lead.wecom?.corpId !== alert.corp_id || !customerAccess.snapshot(identity).access(lead)) throw missing();
      };
      authorizeAlert();
      const body = await jsonBody(request);
      fields(body, ['expectedVersion', 'expectedEvidenceVersion', 'action', 'note']);
      if (![body.expectedVersion, body.expectedEvidenceVersion].every(n => Number.isSafeInteger(n) && n > 0) ||
          (body.note !== undefined && typeof body.note !== 'string')) throw invalid();
      return storage.transaction(() => {
        authorizeAlert();
        return redline.resolveAlert({ ...body, actor, tenantKey: tenantKey(), alertId: match[1] });
      });
    }
    const customerId = match[1];
    if (spec === evidence) {
      const { cursor, limit } = parameters(url.searchParams, ['cursor', 'limit']);
      // 同一读快照内检查当前负责人和证据，避免客户转交时越权。
      return viewSnapshot(storage, () => {
        actor.assertCurrent();
        const lead = storage.getCustomer(customerId)?.body;
        const access = customerAccess.snapshot(identity).access(lead);
        if (tenant !== tenantKey() || !access) throw missing();
        const page = store.listForCustomer({ tenantId: tenant, corpId: lead.wecom.corpId, customerId, cursor, limit: pageLimit(limit) });
        screenshotLinks.attach([...page.messages, page.latestActive], lead, identity);
        if (access.readOnly) {
          // Screenshot mediaRef is an internal storage reference, not a downloadable URL.
          for (const message of [...page.messages, page.latestActive]) if (message) message.mediaRef = null;
        }
        const recordings = recordingLinks.list(lead, identity);
        if (recordings.length) page.recordings = recordings;
        Object.assign(page, customerFlags(access));
        recordView(storage, identity, customerId, access, 'evidence', '', now());
        return page;
      });
    }
    parameters(url.searchParams, []);
    const scope = { tenantId: tenant, corpId: storage.getCustomer(customerId)?.body?.wecom?.corpId, customerId };
    mobile.assertCanWrite(db, actor, scope);
    // Screenshots use the customer's corporate account; bindingId still identifies the actual uploader.
    actor.corpId = scope.corpId;
    if (spec === confirm || spec === discard) {
      const body = await jsonBody(request, spec.bodyLimit);
      fields(body, spec === confirm ? ['pendingBatchId', 'messages', 'painPoint'] : ['pendingBatchId']);
      const { painPoint, ...batch } = body;
      if (painPoint !== undefined && typeof painPoint !== 'boolean') throw invalid();
      mobile.assertCanWrite(db, actor, scope);
      const resolveBatch = spec === confirm ? screenshots.confirm : screenshots.discard;
      const receipt = await mobile.screenshot(request, actor, scope, () => resolveBatch({ ...actor, ...batch, customerId }));
      // confirm 已拒绝重复批次。以提交时间归日，即使批内消息全部去重也保留人工标记。
      if (painPoint === true) {
        receipt.customerVersion = storage.transaction(() => {
          mobile.assertCanWrite(db, actor, scope);
          const { committed_at } = db.prepare('SELECT committed_at FROM confirmed_screenshot_batches WHERE batch_id=?').get(receipt.batchId);
          const at = new Date(committed_at).toISOString();
          const event = { id: randomUUID(), type: 'follow', at, occurredAt: at, recordedAt: at,
            actor: actor.personName, employeeId: actor.realActorId, source: 'screenshot', sourceId: receipt.batchId,
            channel: '截图', text: '截图确认：挖出痛点', quickTags: ['挖出痛点'], nextAt: '' };
          return storage.updateCustomer(customerId, lead => ({ ...lead, events: [event, ...(lead.events ?? [])] }),
            { crmV2Written: true }).version;
        });
      }
      return spec === confirm ? { ...receipt, dedupSkippedCount: receipt.dedupedCount } : receipt;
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
            ambiguousName: ambiguousName(db, latest, tenant, identity.ownerTenantFor) };
        }) });
    });
  }
  return evidenceRouteSpecs.map(spec => [spec.path, async request => {
    try { return reply(200, await handle(spec, request)); }
    catch (error) {
      if (!(error instanceof RequestError)) throw error;
      if (error.code === 'CURSOR_INVALID') return reply(400, { code: error.code });
      return reply(error.status, { error: error.message, code: error.status === 413 ? 'BODY_TOO_LARGE' : error.code ?? null, ...error.customerFlags });
    }
  }]);
}
