import { createHash, randomUUID } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { assertActorCurrent } from '../../platform/authorization.mjs';
import { sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { customerFlags } from './customer-access.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';
import { authorizeWrite, boundedText, fields, invalid, jsonBody, missing, readSnapshot, timeline, versionConflict, wrongMethod } from './shared.mjs';

export const handoffBodyLimit = 32 * 1024;

// 姓名随员工目录更新，并限制在已验证的当前租户内，避免跨租户泄露。
const packetFields = '*, (SELECT name FROM people WHERE id = handoff_packets.created_by AND feishu_tenant = ?) AS created_by_name';

function inputHash({ promises, notes, customerVersion }) {
  return createHash('sha256').update(JSON.stringify([promises, notes, customerVersion])).digest('hex');
}

function packet(row) {
  return { id: row.id, customerId: row.customer_id, version: row.version, idempotencyKey: row.idempotency_key,
    body: JSON.parse(row.body), createdBy: row.created_by, createdByName: row.created_by_name?.trim() || null, createdAt: row.created_at };
}

export function createHandoffs({ storage, deals, checkPromises = () => [], now }) {
  function precondition(id, identity, customerVersion, key, digest) {
    const row = storage.getCustomer(id);
    authorizeWrite(row?.body, identity);
    const saved = storage.read(db => db.prepare(`SELECT ${packetFields} FROM handoff_packets WHERE customer_id=? AND idempotency_key=?`).get(identity.workspaceTenant(), id, key));
    if (saved) {
      // v1 packets already contain the three normalized inputs.
      if ((saved.input_hash ?? inputHash(JSON.parse(saved.body))) !== digest) {
        throw new RequestError(409, '该幂等键已用于不同的交接内容', { code: 'IDEMPOTENCY_KEY_REUSED' });
      }
      return { response: reply(200, packet(saved)) };
    }
    if (row.body.crmV2?.terminalType !== 'won') throw new RequestError(409, '客户尚未成交', { code: 'NOT_WON' });
    if (row.version !== customerVersion) return { response: versionConflict(row.version) };
    return { lead: row.body };
  }

  return async function handoffs(request, id, identity) {
    if (request.method === 'GET') {
      return viewSnapshot(storage, () => {
        assertActorCurrent(identity.actor);
        const access = identity.customerAccess.snapshot(identity).access(storage.getCustomer(id)?.body);
        if (!access) throw missing();
        recordView(storage, identity, id, access, 'detail', 'handoffs', now());
        const rows = storage.read(db => db.prepare(`SELECT ${packetFields} FROM handoff_packets WHERE customer_id=? ORDER BY version DESC`).all(identity.workspaceTenant(), id));
        return reply(200, { items: rows.map(packet), ...customerFlags(access) });
      });
    }
    if (request.method !== 'POST') throw wrongMethod();
    const input = await jsonBody(request, handoffBodyLimit);
    fields(input, ['customerVersion', 'idempotencyKey', 'promises', 'notes']);
    const { customerVersion, idempotencyKey } = input;
    if (!Number.isSafeInteger(customerVersion) || customerVersion < 0 || typeof idempotencyKey !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(idempotencyKey) || !Array.isArray(input.promises) || input.promises.length > 20) throw invalid();
    const promises = input.promises.map(value => boundedText(value, 200));
    const notes = boundedText(input.notes === undefined ? '' : input.notes, 2000, true);
    const digest = inputHash({ promises, notes, customerVersion });
    const first = readSnapshot(storage, () => precondition(id, identity, customerVersion, idempotencyKey, digest));
    if (first.response) return first.response;
    const createdBy = identity.actor.realActorId;
    const hits = await checkPromises([...promises], { customerId: id, customerVersion, ownerId: first.lead.owner?.id,
      corpId: first.lead.wecom.corpId, actorId: createdBy });
    if (!Array.isArray(hits) || hits.some(hit => !hit || !Number.isInteger(hit.index) || hit.index < 0 ||
        hit.index >= promises.length || typeof hit.rule !== 'string' || typeof hit.level !== 'string')) {
      throw new Error('红线核对结果格式有误');
    }
    // 钩子可能异步执行，落库前须在同一写事务中复核权限、版本和幂等键。
    return storage.transaction(() => {
      const { lead, response } = precondition(id, identity, customerVersion, idempotencyKey, digest);
      if (response) return response;
      const confirmed = deals.forLead(id).filter(row => row.status === 'confirmed');
      const at = now();
      const body = { customerVersion, customerName: lead.name ?? '', owner: { id: lead.owner?.id ?? null, name: lead.owner?.name ?? '' },
        deals: confirmed.map(({ id, product, amount }) => ({ id, product: product ?? '', amount: amount ?? null })),
        dealMissing: confirmed.length === 0, tags: lead.crmV2.tags ?? [], grade: sabcGradeView(lead.crmV2, at),
        promises, notes, timeline: timeline(lead, 10), redlineHits: hits.map(({ index, rule, level }) => ({ index, rule, level })) };
      const row = storage.read(db => db.prepare(`INSERT INTO handoff_packets
        (id, customer_id, version, idempotency_key, input_hash, body, created_by, created_at)
        SELECT ?, ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ? FROM handoff_packets WHERE customer_id=?
        RETURNING ${packetFields}`).get(randomUUID(), id, idempotencyKey, digest, JSON.stringify(body), createdBy, new Date(at).toISOString(), id, identity.workspaceTenant()));
      return reply(201, packet(row));
    });
  };
}
