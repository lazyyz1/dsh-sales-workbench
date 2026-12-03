import { createHash } from 'node:crypto';
import { readBody, reply } from '../core/http.mjs';
import { RequestError } from '../core/request-error.mjs';
import { validBusinessDate } from '../business-clock.mjs';
import { readChangePage } from './facts.mjs';

export const bridgePrefix = '/internal/sales/work-pulse-bridge/';
const features = ['daily-attach', 'sales-facts', 'plan-sync', 'device-status', 'sales-report-context'];
const guard = (ok, code, message) => { if (!ok) throw new RequestError(code, message); };
const fingerprint = value => createHash('sha256').update(JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item)).digest('hex');

export function createSalesWorkPulseBridge({ storage, tenantId, personFor, facts, plansFor, applyPlan, checkPlanOwner, attachDaily,
  readDevices, saveDevices, canWritePlan, assertWritable = () => {}, now = Date.now }) {
  const ledger = storage.doc('work-pulse-commands');
  const inFlight = new Map();
  function authorizeOwner(grant, owner) {
    guard(grant && grant.tenantId === tenantId() && grant.personId === owner &&
      Array.isArray(grant.permissions) && grant.permissions.includes('work-pulse:self') &&
      (grant.expiresAt == null || Date.parse(grant.expiresAt) > now()) && canWritePlan(owner),
    403, '跟进计划授权无效');
  }
  function command(action, body, tenant) {
    guard(body && typeof body.commandId === 'string' && /^[\w-]{1,128}$/.test(body.commandId), 400, '命令编号无效');
    guard(!body.origin || body.origin === 'work-pulse', 409, '命令来源无效');
    const key = JSON.stringify([tenant, body.commandId]);
    const hash = fingerprint([action, body]);
    function previous() {
      const row = ledger.get(key);
      guard(!row || row.hash === hash, 409, '命令编号已被使用');
      return row;
    }
    assertWritable();
    if (action === 'apply-plan') return storage.transaction(() => {
      const row = previous();
      if (row?.result) {
        checkPlanOwner(body, authorizeOwner);
        return row.result;
      }
      const result = applyPlan(body, authorizeOwner);
      ledger.set(key, { hash, result });
      return result;
    });
    const prior = storage.transaction(() => {
      const row = previous();
      if (!row) ledger.set(key, { hash });
      return row;
    });
    if (prior?.result) return prior.result;
    if (inFlight.has(key)) return inFlight.get(key);
    const write = async () => {
      const person = personFor(body.personId);
      const date = body.businessDate || body.date;
      guard(person && validBusinessDate(date), 400, '日报人员或日期无效');
      const result = await attachDaily(person, date, body.fields ?? body, { allowLocked: body.allowLocked === true, commandKey: key });
      return ledger.update(key, row => ({ hash, result: row?.result ?? result })).result;
    };
    const task = write().finally(() => inFlight.delete(key));
    inFlight.set(key, task);
    return task;
  }
  return async function handle(request) {
    try {
      const url = new URL(request.url);
      const action = url.pathname.slice(bridgePrefix.length);
      const devicePush = action === 'device-status' && request.method === 'POST';
      const writes = devicePush || ['apply-plan', 'attach-daily'].includes(action);
      guard(writes || ['capabilities', 'changes', 'device-status', 'sales-report-context'].includes(action), 404, '操作不存在');
      guard(request.method === (writes ? 'POST' : 'GET'), 405, '操作方式不支持');
      if (action === 'capabilities') return reply(200, { connected: true, version: 1, features });
      const tenant = tenantId();
      guard(tenant, 503, '销售工作台尚未绑定租户');
      const body = writes ? await readBody(request, devicePush ? 1024 * 1024 : 16384) : {};
      guard(body && typeof body === 'object' && !Array.isArray(body), 400, '命令格式无效');
      for (const supplied of [url.searchParams.get('tenantId'), body.tenantId]) {
        guard(supplied == null || supplied === tenant, 403, '工作台租户不符');
      }
      if (devicePush) {
        guard(body.tenantId === tenant, 403, '工作台租户不符');
        return reply(200, saveDevices(tenant, body.devices));
      }
      if (writes) return reply(200, await command(action, body, tenant));
      if (action === 'device-status') {
        const person = url.searchParams.get('personId');
        const devices = await readDevices(tenant);
        return reply(200, { devices: person ? devices.filter(device => device.personId === person) : devices });
      }
      if (action === 'changes') {
        const cursor = url.searchParams.get('cursor') || '0', limit = url.searchParams.get('limit') ?? '100';
        guard(/^\d+$/.test(cursor) && Number.isSafeInteger(Number(cursor)) && /^\d+$/.test(limit) &&
          Number(limit) >= 1 && Number(limit) <= 500, 400, '游标或分页大小无效');
        return reply(200, readChangePage(storage, tenant, facts(), Number(cursor), Number(limit)));
      }
      const personId = url.searchParams.get('personId');
      const date = url.searchParams.get('businessDate') || url.searchParams.get('date');
      const from = url.searchParams.get('from') || date, to = url.searchParams.get('to') || date;
      guard(personFor(personId) && validBusinessDate(from) && validBusinessDate(to) && from <= to &&
        Date.parse(to) - Date.parse(from) < 366 * 86400000, 400, '日报人员或日期无效');
      const latest = new Map(facts().filter(e => e.personId === personId && e.businessDate >= from && e.businessDate <= to)
        .map(e => [e.sourceId, e]));
      const events = [...latest.values()].filter(e => !e.revoked);
      const metrics = Object.fromEntries([['newLeads', 'wecom-lead'], ['progressions', 'grade'], ['completedCalls', 'call'],
        ['confirmedDeals', 'deal']].map(([key, prefix]) => [key, events.filter(e => e.sourceId.startsWith(prefix + ':')).length]));
      return reply(200, { tenantId: tenant, personId, from, to, events, metrics, plans: plansFor(personId) });
    } catch (error) {
      if (error.status) return reply(error.status, { error: error.message });
      throw error;
    }
  };
}
