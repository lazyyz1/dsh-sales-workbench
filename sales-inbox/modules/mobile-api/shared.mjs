import { isQuickNote, visibleCustomerEvent } from '../../customer-lifecycle.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { assertActorCurrent } from '../../platform/authorization.mjs';
import { redactConversationText } from '../../sales-grading.mjs';
import { CrmCommandError } from '../crm-v2/command.mjs';

export const bodyLimit = 16 * 1024;
export const invalid = () => new RequestError(400, '请求参数有误', { code: 'INVALID_ARGUMENT' });
export const missing = () => new RequestError(404, '找不到该客户', { code: 'CUSTOMER_NOT_FOUND' });
export const wrongMethod = () => new RequestError(405, '操作方式不支持', { code: 'METHOD_NOT_ALLOWED' });
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const versionConflict = version => reply(409, { error: '客户已被更新，请刷新', code: 'VERSION_CONFLICT', version });
export const readOnly = () => new RequestError(403, '当前数据只能查看', { code: 'READ_ONLY' });

export const tenantForbidden = () => new RequestError(403, '当前工作台租户与销售会话不符', { code: 'MOBILE_SCOPE_FORBIDDEN' });

export function assertSalesTenant(identity, denied = missing) {
  const tenant = identity.workspaceTenant?.();
  if (typeof tenant !== 'string' || !tenant.trim() || identity.actor.tenantId !== tenant) throw denied();
}

export function mobileTenantRoute(mobileAuth, handle, tenantError = tenantForbidden) {
  return async request => {
    try {
      const identity = mobileAuth(request);
      assertSalesTenant(identity, tenantError);
      // 读请求体、检索知识或等待模型期间，工作台可能切换公司。
      const actor = Object.freeze({ ...identity.actor, assertCurrent() {
        assertSalesTenant(identity, tenantError);
        return assertActorCurrent(identity.actor);
      } });
      return await handle(request, { ...identity, actor }, new URL(request.url));
    } catch (error) {
      if (!(error instanceof RequestError || error instanceof CrmCommandError)) throw error;
      return reply(error.status, { error: error.message, ...(error.code && { code: error.code }), ...error.customerFlags });
    }
  };
}

export function salesRoute(mobileAuth, handle, tenantError = missing) {
  return mobileTenantRoute(request => {
    const identity = mobileAuth(request);
    if (identity.session.sessionKind !== 'sales_wecom') {
      throw new RequestError(403, '当前登录方式没有客户权限', { code: 'MOBILE_SCOPE_FORBIDDEN' });
    }
    return identity;
  }, handle, tenantError);
}

// Pin customer ownership and the requested resource to the same SQLite snapshot.
export function readSnapshot(storage, read) {
  return storage.read(db => storage.runOn(db, () => {
    if (db.isTransaction) return read();
    db.exec('BEGIN');
    try { return read(); } finally { db.exec('ROLLBACK'); }
  }));
}

export function customerTenant(lead, ownerTenantFor) {
  if (lead.tenantKey != null) return lead.tenantKey;
  const id = lead.owner?.id;
  return typeof id === 'string' && id ? ownerTenantFor?.(id) : undefined;
}

export function authorizeWrite(lead, identity, operation) {
  assertActorCurrent(identity.actor);
  identity.customerAccess.authorize(lead, identity, operation);
}

export function parameters(params, allowed) {
  const result = Object.create(null);
  for (const [key, value] of params) {
    if (!allowed.includes(key) || Object.hasOwn(result, key)) throw invalid();
    result[key] = value;
  }
  return result;
}

export function fields(body, allowed) {
  if (Object.keys(body).some(key => !allowed.includes(key))) throw invalid();
}

export function boundedText(value, max, allowEmpty = false) {
  if (typeof value !== 'string' || [...value].length > max || (!allowEmpty && !value.trim())) throw invalid();
  return value.trim();
}

export function containsContact(value) {
  const text = value.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '');
  const phone = /1[3-9](?:[\s()-]*\d){9}|0\d{2,3}[- )]*\d{7,8}|\+\d{1,3}(?:[\s()-]*\d){7,14}|(?:电话|座机|QQ)\s*[:号]?\s*\d{5,}/i;
  const wechat = /(?:wxid_|(?:微信|微讯|[v微]信|wechat|vx|wx|加\s*[微V]|V(?=\s*[:号]))\s*(?:号(?:码)?|id)?\s*(?:是|为)?\s*[:=_-]?\s*)[a-z0-9][a-z0-9_-]{4,}/i;
  return phone.test(text) || wechat.test(text) || /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:https?:\/\/|www\.)\S+/i.test(text);
}

export async function jsonBody(request, limit = bodyLimit, { optional = false } = {}) {
  const json = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json';
  if (!json && !optional) throw invalid();
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) throw new RequestError(413, '提交内容太长', { code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (optional && !size) return {};
  if (!json) throw invalid();
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw invalid(); }
  if (!object(body)) throw invalid();
  return body;
}

export function timeline(lead, limit = 20) {
  return (lead.events ?? []).filter(event => visibleCustomerEvent(event) && !event.revokedAt && Number.isFinite(Date.parse(event.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit)
    .map(event => {
      const { id, type, at, occurredAt, text, actor, employeeId, channel, source, quickTags, nextAt } = event;
      const quick = isQuickNote(event);
      return { ...(id && { id }), type, at, ...(occurredAt && { occurredAt }), text: redactConversationText(text, quick ? text.length : undefined), actor: typeof actor === 'string' ? actor : '',
        ...(quick && { employeeId, channel, source, quickTags, nextAt }) };
    });
}
