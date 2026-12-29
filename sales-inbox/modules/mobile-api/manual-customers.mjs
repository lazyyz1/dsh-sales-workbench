import { createHash, randomUUID } from 'node:crypto';
import { isManualCustomer, manualCustomerId, validWeComId } from '../../customer-keys.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { can, canWriteOwner } from '../../platform/authorization.mjs';
import { stageDefaults } from '../crm-v2/auto-stage.mjs';
import { boundedText, fields, invalid, jsonBody, missing, parameters, readOnly, versionConflict } from './shared.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

// Hide revoked access at both token verification and the post-body transaction check.
export function deleteAccess(check) {
  try { return check(); }
  catch (error) {
    if (error instanceof RequestError && ['MOBILE_ACCESS_REVOKED', 'MOBILE_SALES_REVOKED',
      'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED', 'MOBILE_PERSON_INACTIVE'].includes(error.code)) throw missing();
    throw error;
  }
}

function parse(body) {
  fields(body, ['name', 'organization', 'contact', 'sourceNote', 'idempotencyKey']);
  const text = (value, max, optional = true) =>
    boundedText(typeof value === 'string' ? value.trim() : value, max, optional);
  const { name, organization = '', contact = '', sourceNote = '', idempotencyKey } = body;
  if (idempotencyKey !== undefined) boundedText(idempotencyKey, 128);
  return { name: text(name, 60, false), organization: text(organization, 80),
    contact: text(contact, 80), sourceNote: text(sourceNote, 300) };
}

function account(storage, { actor, session }, configuredCorps) {
  const binding = storage.read(db => db.prepare(`SELECT a.corp_id, a.user_id, a.name
    FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
    WHERE a.employee_id=? AND p.feishu_tenant=? AND a.status='active' AND a.binding_status='verified'
    ORDER BY a.is_primary DESC, a.id DESC`).all(actor.realActorId, actor.tenantId)
    .find(row => validWeComId(row.corp_id) && validWeComId(row.user_id)));
  if (binding) return { corpId: binding.corp_id, memberId: binding.user_id, memberName: binding.name };
  // A namespace for evidence, never a reception binding or an external contact.
  const corpId = validWeComId(session.corpId) ? session.corpId :
    configuredCorps().find(validWeComId) || 'manual-' + hash(actor.tenantId).slice(0, 16);
  return { corpId, memberId: null, memberName: '' };
}

function newLead({ actor, person }, { name, ...metadata }, wecom, at) {
  const employeeId = actor.realActorId;
  const source = '手动添加';
  const text = ['手动添加客资', metadata.organization, metadata.sourceNote].filter(Boolean).join(' · ');
  return {
    id: manualCustomerId(), tenantKey: actor.tenantId, name, source, enteredAt: at,
    owner: { id: employeeId, name: person.name }, initialOwnerId: employeeId,
    manualEntry: { origin: 'manual', createdBy: employeeId, createdByName: person.name, createdAt: at, ...metadata },
    wecom: { ...wecom, externalId: null, name: '', remark: '', manual: true, addedAt: at },
    crmV2: { schema: 1, stage: 'new', stageSource: 'auto', stageBasis: stageDefaults.new,
      sabcGrade: 'pending', gradeSource: null, tags: [{ kind: 'channel', value: source }],
      contactRestricted: false, nextFollowAt: null, nextStep: '', terminalType: null, terminalReason: '',
      terminalAt: null, wakeAt: null, aiPendingSuggestion: null, audit: [{ at, source: 'create', employeeId, changes: {} }] },
    events: [{ id: randomUUID(), type: 'import', at, actor: person.name, employeeId, source: 'manual', text }],
  };
}

export function manualCustomers({ storage, configuredCorps = () => [], manualNotices, aiTable, deals, now, detailBody }) {
  const receipts = storage.doc('manual-customer-receipts');
  const enqueueDeletion = aiTable?.enqueueDeletion ?? manualNotices?.enqueueDeletion;
  async function create(request, identity, params) {
    parameters(params, []);
    const { actor, session, customerAccess } = identity;
    if (!['sales_wecom', 'sales_pc', 'sales_feishu'].includes(session.sessionKind)) throw readOnly();
    const body = await jsonBody(request);
    const input = parse(body);
    return storage.transaction(() => {
      actor.assertCurrent();
      if (!actor.realActorId || !can(actor, 'customers:read') || !canWriteOwner(actor, actor.realActorId)) throw readOnly();
      const time = now();
      const key = body.idempotencyKey && JSON.stringify([actor.tenantId, actor.realActorId, body.idempotencyKey]);
      const digest = hash(JSON.stringify(input));
      const saved = key && receipts.get(key);
      let row, feishuNotice;
      if (saved) {
        if (saved.digest !== digest) throw new RequestError(409, '该幂等键已用于其他客资', { code: 'IDEMPOTENCY_KEY_REUSED' });
        row = storage.getCustomer(saved.customerId);
        if (!isManualCustomer(row?.body)) throw missing();
        feishuNotice = saved.feishuNotice;
      } else {
        storage.doc('manual-customer-rate').update(JSON.stringify([actor.tenantId, actor.realActorId]), (times = []) => {
          const recent = times.filter(at => at > time - 60_000);
          if (recent.length >= 20) throw new RequestError(429, '添加客资过于频繁，请稍后再试', { code: 'RATE_LIMITED' });
          return [...recent, time];
        });
        const lead = newLead(identity, input, account(storage, identity, configuredCorps), new Date(time).toISOString());
        row = storage.insertCustomer(lead);
        feishuNotice = manualNotices?.enqueue(lead) ?? { queued: false, chatConfigured: false };
        if (key) receipts.set(key, { digest, customerId: lead.id, feishuNotice });
      }
      customerAccess.authorize(row.body, identity);
      const access = customerAccess.snapshot(identity).access(row.body);
      return reply(201, { ...detailBody(row, access, identity), feishuNotice });
    });
  }

  async function remove(request, identity, params, id) {
    const query = parameters(params, ['version']);
    const body = await jsonBody(request, undefined, { optional: true });
    fields(body, ['version']);
    if (query.version !== undefined && (body.version !== undefined || !/^[0-9]+$/.test(query.version))) throw invalid();
    const version = query.version === undefined ? body.version : Number(query.version);
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 0)) throw invalid();
    return storage.transaction(() => {
      deleteAccess(() => identity.actor.assertCurrent());
      const row = storage.getCustomer(id);
      identity.customerAccess.authorize(row?.body, identity, 'deleteManualCustomer');
      if (!isManualCustomer(row.body)) throw new RequestError(403, '仅手动添加的客资支持删除，企微或系统同步客资不可删除',
        { code: 'MANUAL_CUSTOMER_ONLY' });
      if (deals.confirmed(id).length) throw new RequestError(409, '该客户已有有效成交记录，请先撤销成交后再删除',
        { code: 'ACTIVE_DEAL_BLOCKS_DELETE' });
      if (version !== undefined && version !== row.version) return versionConflict(row.version);
      // Synchronous target snapshot + intent. Both must roll back with the customer.
      enqueueDeletion?.(row.body);
      storage.deleteCustomer(id, { expectedVersion: row.version });
      storage.afterCommit(() => {
        if (manualNotices?.deleted) manualNotices.deleted(id);
        else if (aiTable) void Promise.resolve().then(() => aiTable.deleteRow(id))
          .catch(() => console.warn('[sales-inbox] 手动客资总表删行待补偿'));
      });
      return reply(200, { deleted: true, id });
    });
  }
  return { create, remove };
}
