import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { isMasterCustomer } from '../../customer-master.mjs';
import { assertActorCurrent, canReadOwner, canWriteOwner } from '../../platform/authorization.mjs';
import { redactConversationText } from '../../sales-grading.mjs';
import { withReadProjectionSync } from '../../store/projection.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { createCrmCommand, CrmCommandError } from '../crm-v2/command.mjs';
import { crmStages, sabcGrades, sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { bucketCounts, bucketOrder, crmCardView } from '../crm-v2/view.mjs';

const root = '/sales/m-api/customers';
const bodyLimit = 16 * 1024;
export const mobileCustomersRouteSpec = { path: root, kind: 'prefix', transport: 'web', access: 'team', bodyLimit };

const invalid = () => new RequestError(400, '请求参数有误', { code: 'INVALID_ARGUMENT' });
const badCursor = () => new RequestError(400, '分页已失效，请刷新列表', { code: 'CURSOR_INVALID' });
const missing = () => new RequestError(404, '找不到该客户', { code: 'CUSTOMER_NOT_FOUND' });
const normalize = value => String(value ?? '').replace(/\s+/gu, '').toLowerCase();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parameters(params, allowed) {
  const result = Object.create(null);
  for (const [key, value] of params) {
    if (!allowed.includes(key) || Object.hasOwn(result, key)) throw invalid();
    result[key] = value;
  }
  return result;
}

function listQuery(params) {
  const { bucket = '', stage = '', grade = '', q = '', limit = '20', asOf, cursor } =
    parameters(params, ['bucket', 'stage', 'grade', 'q', 'limit', 'asOf', 'cursor']);
  if ((bucket && !bucketOrder.includes(bucket)) || (stage && !crmStages.includes(stage)) ||
      (grade && !sabcGrades.includes(grade)) || Array.from(q).length > 40 ||
      !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw invalid();
  return { bucket, stage, grade, q: normalize(q), limit: Math.min(Number(limit), 50), asOf, cursor };
}

function createCursors(storage) {
  const secrets = storage.doc('mobile-customer-cursors');
  let key;
  function sign(payload) {
    // 首次翻页才建密钥；多进程在同一工作台事务中取得同一把钥匙。
    key ??= secrets.get('hmac') ?? secrets.update('hmac', saved => saved ?? randomBytes(32).toString('hex'));
    return createHmac('sha256', Buffer.from(key, 'hex')).update(payload).digest('base64url');
  }
  function encode(asOf, query, last) {
    const payload = Buffer.from(JSON.stringify({ asOf, query, last })).toString('base64url');
    return payload + '.' + sign(payload);
  }
  function decode(token, query, asOf, now) {
    if (token.length > 2048) throw badCursor();
    const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!parts || !timingSafeEqual(Buffer.from(parts[2]), Buffer.from(sign(parts[1])))) throw badCursor();
    const saved = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const age = now - Date.parse(saved.asOf);
    if (saved.query !== query || (asOf !== undefined && asOf !== saved.asOf) ||
        !Number.isFinite(age) || age < 0 || age > 86_400_000) throw badCursor();
    return saved;
  }
  return { encode, decode };
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function compareKeys(a, b) {
  // 业务日期升序、来信毫秒数降序；两列的空值都排在有值之后。
  return compare(a[0], b[0]) || compare(a[1] ?? '\uffff', b[1] ?? '\uffff') ||
    compare(b[2] ?? -Infinity, a[2] ?? -Infinity) || compare(a[3], b[3]);
}

function inScope(lead, { actor, session }, permission) {
  return isMasterCustomer(lead) && lead.wecom?.corpId === session.corpId && permission(actor, lead.owner?.id);
}

async function jsonBody(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid();
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > bodyLimit) throw new RequestError(413, '提交内容太长', { code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw invalid(); }
  if (!object(body)) throw invalid();
  return body;
}

function timeline(lead) {
  return (lead.events ?? []).filter(event => event && !event.revokedAt && Number.isFinite(Date.parse(event.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 20)
    .map(({ type, at, text, actor }) => ({ type, at, text: redactConversationText(text), actor: typeof actor === 'string' ? actor : '' }));
}

export function createMobileCustomersRoutes({ storage, mobileAuth, customerFactsCompact, now = Date.now }) {
  const cursors = createCursors(storage);
  const command = createCrmCommand({ storage, now });
  const card = lead => crmCardView(lead, customerFactsCompact(lead), { now: now() });

  function list(params, identity) {
    const { bucket, stage, grade, q, limit, cursor, asOf: requested } = listQuery(params);
    const time = now();
    const { actor, session } = identity;
    const query = createHash('sha256').update(JSON.stringify([actor.realActorId, session.corpId, bucket, stage, grade, q, limit])).digest('hex');
    const saved = cursor === undefined ? null : cursors.decode(cursor, query, requested, time);
    if (!saved && requested !== undefined) throw invalid();
    const asOf = saved?.asOf ?? new Date(time).toISOString();
    const instant = Date.parse(asOf);
    const rows = storage.listCustomers(actor.dataScope === 'SELF' ? { ownerId: actor.realActorId } : {});
    const cards = [];
    for (const { body: lead } of rows) {
      if (!lead.crmV2 || !inScope(lead, identity, canReadOwner) || (stage && stage !== lead.crmV2.stage)) continue;
      if (q && ![lead.name, lead.wecom.name, lead.wecom.remark].some(name => normalize(name).includes(q))) continue;
      if (grade && sabcGradeView(lead.crmV2, instant).grade !== grade) continue;
      const facts = customerFactsCompact(lead);
      const customer = crmCardView(lead, facts, { now: instant });
      const incoming = Date.parse(facts?.lastIncomingAt);
      cards.push({ customer, actionBucket: customer.actionBucket, key: [bucketOrder.indexOf(customer.actionBucket.bucket),
        customer.actionBucket.dueDate, Number.isFinite(incoming) ? incoming : null, customer.id] });
    }
    const counts = bucketCounts(cards);
    const matches = cards.filter(row => (!bucket || row.actionBucket.bucket === bucket) &&
      (!saved || compareKeys(row.key, saved.last) > 0)).sort((a, b) => compareKeys(a.key, b.key));
    const page = matches.slice(0, limit);
    return reply(200, { asOf, counts, items: page.map(row => row.customer),
      nextCursor: matches.length > limit ? cursors.encode(asOf, query, page.at(-1).key) : null });
  }

  function detail(id, identity, externalId) {
    const row = storage.getCustomer(id);
    const lead = row?.body;
    if (!inScope(lead, identity, canReadOwner) || !lead.crmV2 ||
        (externalId !== undefined && lead.wecom.externalId !== externalId)) throw missing();
    const customer = card(lead);
    return reply(200, { version: row.version, customer: { ...customer, source: lead.source ?? '', enteredAt: lead.enteredAt ?? null,
      wecom: { corpId: lead.wecom.corpId, externalId: lead.wecom.externalId ?? null }, events: timeline(lead) },
      evidenceCoverage: customer.actionBucket.evidenceCoverage });
  }

  function write(id, identity, body, suggestion) {
    const { actor, person } = identity;
    function authorize(lead) {
      assertActorCurrent(actor);
      if (!inScope(lead, identity, canWriteOwner)) throw missing();
    }
    const result = storage.transaction(() => {
      const row = storage.getCustomer(id);
      // 存储层先判版本，必须先验权才能向调用方暴露当前版本。
      authorize(row?.body);
      if (!Number.isSafeInteger(body.version) || body.version < 0) throw invalid();
      if (body.version !== row.version) return { conflict: row.version };
      const input = { id, expectedVersion: body.version, actor: { id: actor.realActorId, name: person.name }, authorize };
      if (suggestion) {
        const { decision, signature, wakeAt, dealId } = body;
        command.resolveSuggestion({ ...input, decision, signature, wakeAt, dealId });
      } else {
        let { patch } = body;
        if (object(patch)) {
          if (patch.tags === null) patch = { ...patch, tags: [] };
          if (typeof patch.dealId === 'string' && !patch.dealId.trim()) patch = { ...patch, dealId: null };
        }
        command.apply({ ...input, patch });
      }
      return storage.getCustomer(id);
    });
    if (result.conflict !== undefined) return reply(409, { error: '客户已被更新，请刷新', code: 'VERSION_CONFLICT', version: result.conflict });
    return reply(200, { version: result.version, customer: card(result.body) });
  }

  return async function handle(request) {
    try {
      const identity = mobileAuth(request);
      if (identity.session.sessionKind !== 'sales_wecom') {
        throw new RequestError(403, '当前登录方式没有客户权限', { code: 'MOBILE_SCOPE_FORBIDDEN' });
      }
      const { pathname, searchParams } = new URL(request.url);
      if (pathname !== root && !pathname.startsWith(root + '/')) throw missing();
      const suffix = pathname.slice(root.length);
      const route = /^\/([A-Za-z0-9_.-]{1,128})(\/crm(?:\/suggestion)?)?$/.exec(suffix);
      if (suffix && !route) throw missing();
      const mutation = route?.[2];
      if (request.method !== (mutation ? 'POST' : 'GET')) throw new RequestError(405, '操作方式不支持', { code: 'METHOD_NOT_ALLOWED' });
      if (!suffix) return withReadProjectionSync(() => list(searchParams, identity));
      if (suffix === '/by-external') {
        const { corpId, externalId } = parameters(searchParams, ['corpId', 'externalId']);
        if (!validWeComId(corpId) || !validWeComId(externalId)) throw invalid();
        if (corpId !== identity.session.corpId) throw missing();
        return detail(weComCustomerId(corpId, externalId), identity, externalId);
      }
      parameters(searchParams, []);
      if (mutation) return write(route[1], identity, await jsonBody(request), mutation === '/crm/suggestion');
      return detail(route[1], identity);
    } catch (error) {
      if (!(error instanceof RequestError || error instanceof CrmCommandError)) throw error;
      return reply(error.status, { error: error.message, ...(error.code && { code: error.code }) });
    }
  };
}
