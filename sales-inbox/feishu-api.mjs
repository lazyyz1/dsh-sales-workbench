import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://open.feishu.cn/open-apis';
const refreshEarlyMs = 5 * 60_000;
const frequencyCodes = new Set([99991400, 1254290]);
const expiredCodes = new Set([99991663, 99991665, 99991677]);
const permissionCodes = new Set([99991672, 99991676, 99991679, 1254302, 1254304, 131006, 1770032, 91403]);
export const isFeishuPermissionDenied = failure => failure?.status === 403 || failure?.forbidden === true ||
  permissionCodes.has(Number(failure?.code));
const revisionCodes = new Set([1770021]);
const connectionErrors = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENETDOWN', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED']);
const clientCodes = new Set([400,401,403,404,409,422,429,10010,23001,230001,99992402,
  ...expiredCodes,...permissionCodes,...frequencyCodes,...revisionCodes]);

export function feishuInterrupted(error) {
  const { cause, diagnostic } = error ?? {};
  if (diagnostic?.stage === 'json' || error?.interrupted === true ||
      [408,504].includes(error?.httpStatus ?? diagnostic?.httpStatus ?? error?.status)) return true;
  return [error?.name,cause?.name,diagnostic?.causeName,error?.code,cause?.code,
    diagnostic?.causeCode,error?.message,cause?.message]
    .some(value => /TIMED?\s*OUT|ECONNRESET|ABORT|超时/i.test(value));
}

// Only explicit client rejections qualify. Never infer the business error class from a numeric prefix.
export function feishuResponseRejected({ httpStatus, code, invalidToken, forbidden, limited, conflict }) {
  if (httpStatus === 200) return Boolean(invalidToken || forbidden || limited || conflict || clientCodes.has(code));
  return httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408;
}
const typeNames = new Map([[1, 'text'], [2, 'number'], [3, 'select'], [4, 'select'], [5, 'datetime'], [7, 'checkbox'],
  [11, 'user'], [13, 'phone'], [15, 'url'], [17, 'attachment'], [18, 'link'], [19, 'lookup'], [20, 'formula'],
  [21, 'link'], [22, 'location'], [23, 'group_chat'], [1001, 'created_at'], [1002, 'updated_at'],
  [1003, 'created_by'], [1004, 'updated_by'], [1005, 'auto_number']]);
const permissionHints = {
  base: '多维表格无权限。请把应用添加为多维表格协作者，授予目标表和字段的权限，并在开放平台开通对应权限。',
  wiki: '知识库或文档无权限。请把应用添加为知识库成员，并授予目标节点和文档的阅读权限。',
};
const enc = encodeURIComponent;
const diagnosticToken = value => /^[A-Za-z0-9_.-]{1,100}$/.test(String(value ?? '')) ? String(value) : undefined;
const diagnosticSegments = new Set('auth v3 tenant_access_token internal bitable v1 apps tables fields records search batch_create batch_update im messages chats drive medias upload_all permissions members public docx documents raw_content blocks wiki v2 spaces nodes get_node'.split(' '));
const diagnosticPath = path => path.split('?')[0].split('/').map(part => !part || diagnosticSegments.has(part) ? part : ':id').join('/');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const tokenValue = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);
const invalidResponse = () => new FeishuApiError(502, '飞书开放平台返回的数据格式有误。');
const invalidArguments = message => new FeishuApiError(400, message, { definitelyNotSent: true });
const flag = (args, name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const flags = (args, name) => args.flatMap((value, index) => value === name ? [args[index + 1]] : []);

export class FeishuApiError extends Error {
  constructor(status, message, properties = {}) {
    super(message);
    this.status = status;
    Object.assign(this, properties);
  }
}

function fieldShape(field) {
  const type = typeNames.get(field.type) || field.ui_type || String(field.type);
  return { id: field.field_id, name: field.field_name, type, ...(type === 'select' ? {
    multiple: field.type === 4, options: (field.property?.options || []).map(({ id, name, color }) => ({ id, name, color })),
  } : {}) };
}

function readCell(field, value) {
  if (value == null) return null;
  if (field.type === 1 && Array.isArray(value) && value.every(part => typeof part?.text === 'string')) {
    return value.map(part => part.text).join('');
  }
  if (field.type === 3 && typeof value === 'string') return [value];
  if (field.type === 5 && typeof value === 'number' && Number.isFinite(new Date(value).getTime())) return new Date(value).toISOString();
  return value;
}

function writeCell(field, value) {
  if (value == null) return null;
  if (field.type === 3 && Array.isArray(value)) {
    if (value.length > 1) throw invalidArguments('飞书单选字段只能填写一个选项。');
    return value[0] ?? null;
  }
  if (field.type === 5) {
    const local = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(value);
    const milliseconds = typeof value === 'number' ? value : Date.parse(local ? value.replace(' ', 'T') + '+08:00' : value);
    if (!Number.isFinite(milliseconds)) throw invalidArguments('飞书的日期时间字段格式有误。');
    return milliseconds;
  }
  return value;
}

const operators = { '==': 'is', '!=': 'isNot', '>': 'isGreater', '>=': 'isGreaterEqual',
  '<': 'isLess', '<=': 'isLessEqual', intersects: 'contains', empty: 'isEmpty', non_empty: 'isNotEmpty' };

function adaptFilter(raw, resolveField) {
  if (!raw) return undefined;
  const filter = JSON.parse(raw);
  if (!['and', 'or'].includes(filter?.logic) || !Array.isArray(filter.conditions)) throw invalidArguments('飞书筛选格式有误。');
  return { conjunction: filter.logic, conditions: filter.conditions.map(condition => {
    if (!Array.isArray(condition)) throw invalidArguments('飞书筛选条件格式有误。');
    const [name, op, value] = condition;
    const operator = Object.hasOwn(operators, op) && operators[op];
    if (!operator) throw invalidArguments('飞书筛选运算符不受支持。');
    return { field_name: resolveField(name).field_name, operator,
      value: value === undefined ? [] : (Array.isArray(value) ? value : [value]).map(String) };
  }) };
}

const xmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escapeXml = text => text.replace(/[&<>"']/g, value => xmlEscapes[value]);
const blockTags = { text: 'p', bullet: 'li', ordered: 'li', quote: 'blockquote',
  ...Object.fromEntries(Array.from({ length: 6 }, (_, index) => ['heading' + (index + 1), 'h' + (index + 1)])) };

function renderDocumentBlocks(blocks) {
  const byId = new Map(blocks.map(block => [block.block_id, block]));
  const visited = new Set();
  const fragments = [];
  function visit(block) {
    const id = block?.block_id;
    if (!tokenValue(id) || visited.has(id)) return;
    visited.add(id);
    if (block.table) {
      const columns = block.table.property?.column_size;
      const cells = block.table.cells?.length ? block.table.cells : block.children || [];
      if (!Number.isInteger(columns) || columns < 1 || cells.length % columns) throw invalidResponse();
      fragments.push('<table id="' + id + '">');
      for (let i = 0; i < cells.length; i++) {
        const tag = i < columns ? 'th' : 'td';
        if (i % columns === 0) fragments.push('<tr>');
        const cell = byId.get(cells[i]);
        if (!cell || !tokenValue(cell.block_id)) throw invalidResponse();
        fragments.push('<' + tag + ' id="' + cell.block_id + '">');
        visit(cell);
        fragments.push('</' + tag + '>');
        if ((i + 1) % columns === 0) fragments.push('</tr>');
      }
      fragments.push('</table>');
      return;
    }
    const style = Object.keys(blockTags).find(key => Array.isArray(block[key]?.elements));
    if (style) {
      const content = block[style].elements.map(part => part.text_run?.content ?? part.equation?.content ?? '').join('');
      const tag = blockTags[style];
      if (content.trim()) fragments.push('<' + tag + ' id="' + id + '">' + escapeXml(content) + '</' + tag + '>');
    }
    for (const child of block.children || []) visit(byId.get(child));
  }
  for (const block of blocks) if (!byId.has(block.parent_id)) visit(block);
  for (const block of blocks) visit(block);
  return fragments.join('\n');
}

function excerpt(content, keyword, after) {
  if (!keyword) return content;
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex(line => line.includes(keyword));
  return start < 0 ? '' : lines.slice(start, start + after + 1).join('\n');
}

export function createFeishuApi({ appId: configuredAppId, appSecret, fetchImpl = fetch, now = Date.now, sleep = delay, sandbox } = {}) {
  const appId = typeof configuredAppId === 'string' ? configuredAppId.trim() || null : null;
  let cachedToken;
  let loadingToken;
  let lastTokenResult = null;
  const schemas = new Map();
  let nextSchemaSweep = 0;
  const permissions = new Map();

  async function exchange(path, { method = 'GET', payload, rawBody, headers: extraHeaders, token, preSend, signal, retryLimit = 3 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const started = now();
      const requestDiagnostic = () => ({ method, path: diagnosticPath(path), elapsedMs: Math.max(0, now() - started) });
      let response;
      preSend?.();
      try {
        const hasBody = rawBody !== undefined || payload !== undefined;
        response = await fetchImpl(origin + path, {
          method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}),
            ...(rawBody !== undefined ? extraHeaders : payload === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(hasBody ? { body: rawBody !== undefined ? rawBody : JSON.stringify(payload) } : {}),
          signal: AbortSignal.any([AbortSignal.timeout(rawBody !== undefined ? 30000 : 15000), ...(signal ? [signal] : [])]), redirect: 'error',
        });
      } catch (error) {
        if (error.code === 'SANDBOX_BLOCKED') throw error;
        const interrupted = feishuInterrupted(error);
        const definitelyNotSent = !interrupted && connectionErrors.has(error.cause?.code ?? error.code);
        throw new FeishuApiError(502, definitelyNotSent ? '无法连接飞书开放平台，请检查网络。' : '飞书请求结果未确认。', {
          interrupted, definitelyNotSent, hasMessageId:false, code:diagnosticToken(error.cause?.code ?? error.code),
          diagnostic: { ...requestDiagnostic(), stage: 'fetch',
            causeCode: diagnosticToken(error.cause?.code ?? error.code),
            causeName: diagnosticToken(error.cause?.name ?? error.name) },
        });
      }
      let body;
      const lengthHeader = response.headers.get('content-length');
      const declaredLength = lengthHeader && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null;
      const copy = declaredLength == null ? response.clone?.() : null;
      try { body = await response.json(); }
      catch {
        const raw = copy && await copy.arrayBuffer().catch(() => null);
        const diagnostic = { ...requestDiagnostic(), stage: 'json', httpStatus: response.status,
          contentType: response.headers.get('content-type')?.split(';', 1)[0].trim().slice(0, 100),
          requestId: diagnosticToken(response.headers.get('x-tt-logid') || response.headers.get('x-request-id')),
          bodyLength: raw?.byteLength ?? declaredLength };
        throw Object.assign(invalidResponse(), { diagnostic, httpStatus:response.status,
          hasMessageId:false, definitelyNotSent:false });
      } finally {
        if (copy && !copy.bodyUsed) void copy.body?.cancel().catch(() => {});
      }
      const code = typeof body?.code === 'number' ? body.code : undefined;
      const limited = response.status === 429 || frequencyCodes.has(code);
      const hasMessageId = body?.data?.message_id != null || body?.message_id != null;
      const invalidToken = response.status === 401 || expiredCodes.has(code);
      const forbidden = response.status === 403 || permissionCodes.has(code) || Boolean(body?.error?.permission_violations?.length);
      const conflict = response.status === 409 || path.startsWith('/docx/') && revisionCodes.has(code);
      const rejection = { httpStatus:response.status, code:code ?? response.status, invalidToken, forbidden, limited, conflict };
      const definitelyNotSent = !hasMessageId && feishuResponseRejected(rejection);
      if (limited && definitelyNotSent && attempt < retryLimit) {
        const hint = response.headers.get('retry-after') || response.headers.get('x-ogw-ratelimit-reset');
        const wait = hint && (Number.isFinite(Number(hint)) ? Number(hint) * 1000 : Date.parse(hint) - now());
        await sleep(Math.min(30000, Math.max(250 * 2 ** attempt, Number.isFinite(wait) ? wait : 0)));
        continue;
      }
      if (response.ok && code === 0) return body;
      const status = limited ? 429 : invalidToken ? 401 : forbidden ? 403 : conflict ? 409 : 502;
      const reason = limited ? '飞书请求频率过高，请稍后重试。'
        : invalidToken ? '飞书应用访问凭证已失效。' : forbidden ? '飞书应用访问权限不足。' : '飞书开放平台操作失败。';
      const missingScopes = forbidden && Array.isArray(body?.error?.permission_violations)
        ? body.error.permission_violations.map(v => v?.subject).filter(s => typeof s === 'string' && /^[a-z][a-z0-9_.:-]{2,90}$/.test(s)) : [];
      throw new FeishuApiError(status, reason + '（飞书错误码 ' + (code ?? response.status) + '）', {
        ...rejection, hasMessageId, definitelyNotSent,
        ...(missingScopes.length && { missingScopes }),
        ...(limited && { retrySeconds:Number(response.headers.get('retry-after') || response.headers.get('x-ogw-ratelimit-reset')) || 1 }),
        ...(response.status === 404 && { missing:true }),
      });
    }
  }

  function accessToken(rejected) {
    if (rejected && cachedToken?.value === rejected) cachedToken = undefined;
    if (cachedToken && now() < cachedToken.refreshAt) return Promise.resolve(cachedToken.value);
    if (loadingToken) return loadingToken;
    loadingToken = Promise.resolve().then(async () => {
      try {
        if (!appId || !appSecret) throw new FeishuApiError(503, '请配置飞书应用 ID 和 Secret。');
        const start = now();
        const result = await exchange('/auth/v3/tenant_access_token/internal', {
          method: 'POST', payload: { app_id: appId, app_secret: appSecret },
        });
        if (typeof result.tenant_access_token !== 'string' || !result.tenant_access_token ||
            !Number.isFinite(result.expire) || result.expire <= 0) throw invalidResponse();
        cachedToken = { value: result.tenant_access_token, refreshAt: start + result.expire * 1000 - refreshEarlyMs };
        lastTokenResult = { ok: true, at: new Date(now()).toISOString() };
        return cachedToken.value;
      } catch (error) {
        lastTokenResult = { ok: false, at: new Date(now()).toISOString(), message: error.message };
        throw Object.assign(error, { beforeMessageSend:true,
          definitelyNotSent:!error.hasMessageId && !feishuInterrupted(error) });
      }
    }).finally(() => { loadingToken = undefined; });
    return loadingToken;
  }

  async function authorized(path, options) {
    const method = options?.method;
    if (method && method !== 'GET' && !path.includes('/records/search?')) {
      const action = path.startsWith('/bitable/') ? '写表格' : path.startsWith('/im/v1/messages') ? '发消息' :
        path.startsWith('/drive/v1/medias/') ? '上传素材' : '写入数据';
      sandbox?.check('feishu', false, action, { path, method, body: options.rawBody !== undefined ? '[binary]' : (options.payload ?? null) });
    }
    let token = await accessToken();
    for (let attempt = 0; ; attempt++) {
      try {
        return await exchange(path, { ...options, token });
      } catch (error) {
        if (error.invalidToken && error.definitelyNotSent && attempt === 0) {
          if (options?.retryInvalidToken === false) {
            if (cachedToken?.value === token) cachedToken = undefined;
            throw error;
          }
          token = await accessToken(token);
          continue;
        }
        throw error;
      }
    }
  }

  async function replyMessage(messageId, { text, inGroup, uuid, preSend, signal }) {
    if (!/^om_[A-Za-z0-9_-]{1,125}$/.test(messageId) || !/^[0-9a-f]{48}$/.test(uuid)) throw new TypeError('Invalid Feishu reply identity');
    const result = await authorized('/im/v1/messages/' + encodeURIComponent(messageId) + '/reply', {
      method: 'POST', preSend, signal, retryLimit: 0, payload: { content: JSON.stringify({ text }), msg_type: 'text',
        reply_in_thread: Boolean(inGroup), uuid },
    });
    const id = result.data?.message_id;
    if (!/^om_[A-Za-z0-9_-]{1,125}$/.test(id || '')) throw invalidResponse();
    return id;
  }

  async function replyCardMessage(messageId, { card, inGroup = false, uuid, preSend, signal }) {
    if (typeof messageId !== 'string' || !/^om_[A-Za-z0-9_-]{1,125}$/.test(messageId) ||
        typeof uuid !== 'string' || !/^[0-9a-f]{48}$/.test(uuid) || !object(card) || card.schema !== '2.0')
      throw invalidArguments('飞书卡片或回复标识无效。');
    const result = await authorized('/im/v1/messages/' + enc(messageId) + '/reply', {
      method:'POST', preSend, signal, retryLimit:0, retryInvalidToken:false,
      payload:{ msg_type:'interactive', content:JSON.stringify(card), reply_in_thread:Boolean(inGroup), uuid },
    });
    const id = result.data?.message_id;
    if (typeof id !== 'string' || !/^om_[A-Za-z0-9_-]{1,125}$/.test(id)) throw invalidResponse();
    return id;
  }

  async function patchCardMessage(messageId, { card, preSend, signal }) {
    if (typeof messageId !== 'string' || !/^om_[A-Za-z0-9_-]{1,125}$/.test(messageId) ||
        !object(card) || card.schema !== '2.0') throw invalidArguments('飞书卡片或消息标识无效。');
    return authorized('/im/v1/messages/' + enc(messageId), {
      method:'PATCH', preSend, signal, retryLimit:0, retryInvalidToken:false,
      payload:{ content:JSON.stringify(card) },
    });
  }

  async function uploadMedia({ fileName, buffer, parentType = 'docx_image', parentNode, contentType = 'image/png' }) {
    if (!tokenValue(parentNode) || !fileName || !Buffer.isBuffer(buffer) || !buffer.length) {
      throw invalidArguments('飞书素材上传参数有误。');
    }
    const boundary = '----dshFeishuBoundary' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const safeName = String(fileName).replace(/["\r\n\\]/g, '_');
    const field = (name, value) => Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${contentType}\r\n\r\n`, 'utf8');
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const rawBody = Buffer.concat([
      field('file_name', safeName),
      field('parent_type', parentType),
      field('parent_node', parentNode),
      field('size', String(buffer.length)),
      head, buffer, tail,
    ]);
    const result = await authorized('/drive/v1/medias/upload_all', {
      method: 'POST', rawBody,
      headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
    });
    const fileToken = result?.data?.file_token;
    if (!tokenValue(fileToken)) throw invalidResponse();
    return fileToken;
  }

  function followupPermissions(accessTokenFor) {
    const path = (resource, suffix, query = {}) => '/drive/v1/permissions/' + enc(resource.token) + suffix + '?' +
      new URLSearchParams({ type: resource.type, ...query });
    async function permission(url, options) {
      const result = await authorized(url, options);
      if (!object(result.data)) throw invalidResponse();
      return result.data;
    }
    return {
      async members(resource) {
        const scopes = resource.type === 'wiki' ? ['container', 'single_page'] : [null];
        const results = await Promise.all(scopes.map(async scope => {
          const members = [], cursors = new Set();
          let cursor;
          do {
            const page = await permission(path(resource, '/members', {
              ...(scope && { perm_type:scope }), ...(cursor && {page_token:cursor}) }));
            if (!Array.isArray(page.items)) throw invalidResponse();
            members.push(...page.items.map(item => ({ ...item, ...(scope && { perm_type:item.perm_type || scope }) })));
            cursor = page.has_more && page.page_token;
            if (page.has_more && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) throw invalidResponse();
            if (cursor) cursors.add(cursor);
          } while (cursor);
          return members;
        }));
        return results.flat();
      },
      revoke(resource, member) {
        return authorized(path(resource, '/members/' + enc(member.member_id), { member_type: member.member_type }), { method: 'DELETE',
          ...(member.perm_type && { payload: { perm_type: member.perm_type } }) });
      },
      grant(resource, member, existing) {
        return permission(path(resource, existing ? '/members/' + enc(member.member_id) : '/members'), {
          method: existing ? 'PUT' : 'POST', payload: { member_id: member.member_id, member_type: member.member_type,
            perm: 'edit', ...(resource.type === 'wiki' && { perm_type: 'container' }) },
        });
      },
      async linkSharing(resource) {
        return (await permission(path(resource, '/public'))).permission_public?.link_share_entity;
      },
      async probeAccess(resource, personId, action = 'view') {
        const token = await accessTokenFor?.(personId);
        if (!token) return 'unverified';
        try {
          const result = await exchange(path(resource, '/members/auth', { action }), { token });
          if (typeof result.data?.auth_result === 'boolean') return result.data.auth_result ? 'allowed' : 'denied';
        } catch {
          // An expired token, missing scope or transport failure is not a denial of the link.
        }
        return 'unverified';
      },
    };
  }

  async function request(path, options, resource, operation) {
    const area = resource.startsWith('base:') ? 'base' : 'wiki';
    const permissionKey = resource + ':' + operation;
    try {
      const response = await authorized(path, options);
      permissions.delete(permissionKey);
      if (!object(response.data)) throw invalidResponse();
      return response.data;
    } catch (error) {
      if (error.forbidden) {
        permissions.set(permissionKey, permissionHints[area]);
        error.message = permissionHints[area] + '（飞书错误码 ' + error.code + '）';
      }
      throw error;
    }
  }

  async function allPages(path, params, resource, operation) {
    const items = [];
    const cursors = new Set();
    let cursor;
    do {
      const query = new URLSearchParams({ ...params, ...(cursor ? { page_token: cursor } : {}) });
      const data = await request(path + '?' + query, {}, resource, operation);
      if (!Array.isArray(data.items) && !(data.items == null && !data.has_more)) throw invalidResponse();
      items.push(...(data.items || []));
      cursor = data.has_more ? data.page_token : null;
      if (data.has_more && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) throw invalidResponse();
      cursors.add(cursor);
    } while (cursor);
    return items;
  }

  function fieldsFor(path, resource, refresh = false) {
    const previous = schemas.get(path);
    const at = now();
    if (!refresh && previous && previous.until > at) return previous.promise;
    if (!previous && at >= nextSchemaSweep) {
      nextSchemaSweep = at + 60_000;
      for (const [key, entry] of schemas) {
        if (entry.settled && entry.until <= at) schemas.delete(key);
      }
    }
    const info = { until: at + 60_000, settled: false };
    info.promise = allPages(path + '/fields', { page_size: '100' }, resource, 'fields').then(fields => {
      if (fields.some(field => typeof field?.field_name !== 'string' || !tokenValue(field.field_id))) throw invalidResponse();
      info.settled = true;
      return fields;
    }).catch(error => {
      if (schemas.get(path) === info) schemas.delete(path);
      throw error;
    });
    schemas.set(path, info);
    return info.promise;
  }

  async function base(action, args) {
    const app = flag(args, '--base-token');
    const table = flag(args, '--table-id');
    if (!tokenValue(app) || !tokenValue(table)) throw invalidArguments('请配置飞书 Base 和数据表标识。');
    const path = '/bitable/v1/apps/' + enc(app) + '/tables/' + enc(table);
    const resource = 'base:' + app + ':' + table;
    if (action === '+field-list') {
      const fields = (await fieldsFor(path, resource, true)).map(fieldShape);
      return { fields, total: fields.length };
    }
    if (action !== '+record-list' && action !== '+record-upsert') throw invalidArguments('飞书多维表格操作不受支持。');
    let fields;
    try { fields = await fieldsFor(path, resource); }
    catch (error) { throw Object.assign(error, { definitelyNotSent: true }); }
    const byName = new Map(fields.flatMap(field => [[field.field_name, field], [field.field_id, field]]));
    const resolveField = name => {
      const field = byName.get(name);
      if (!field) throw invalidArguments('飞书数据表找不到字段，请核对表结构：' + name);
      return field;
    };
    if (action === '+record-list') {
      const selected = flags(args, '--field-id');
      const projection = selected.length ? selected.map(resolveField) : fields;
      const fieldNames = projection.map(field => field.field_name);
      const limit = Number(flag(args, '--limit') || 100);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw invalidArguments('飞书记录查询的条数有误。');
      const data = await request(path + '/records/search?page_size=' + limit, {
        method: 'POST', payload: { field_names: fieldNames, filter: adaptFilter(flag(args, '--filter-json'), resolveField) },
      }, resource, 'search');
      const items = data.items ?? (data.total === 0 && data.has_more === false ? [] : undefined);
      if (!Array.isArray(items) || typeof data.has_more !== 'boolean' ||
          items.some(item => !/^rec[A-Za-z0-9_]+$/.test(item?.record_id ?? '') || !object(item.fields))) throw invalidResponse();
      return { fields: fieldNames, field_id_list: projection.map(field => field.field_id),
        field_type_list: projection.map(field => fieldShape(field).type),
        record_id_list: items.map(item => item.record_id), data: items.map(item =>
          projection.map(field => readCell(field, Object.hasOwn(item.fields, field.field_name) ? item.fields[field.field_name] : null))),
        has_more: data.has_more, ...(data.has_more ? { next_offset: items.length } : {}) };
    }
    const recordId = flag(args, '--record-id');
    const submitted = JSON.parse(flag(args, '--json') || 'null');
    if ((recordId !== undefined && !/^rec[A-Za-z0-9_]+$/.test(recordId)) || !object(submitted)) {
      throw invalidArguments('飞书记录写入参数有误。');
    }
    const payload = Object.fromEntries(Object.entries(submitted).map(([name, value]) => {
      const field = resolveField(name);
      return [field.field_name, writeCell(field, value)];
    }));
    const data = await request(path + '/records' + (recordId ? '/' + enc(recordId) : ''), {
      method: recordId ? 'PUT' : 'POST', payload: { fields: payload },
    }, resource, 'write');
    const record = data.record;
    if (!/^rec[A-Za-z0-9_]+$/.test(record?.record_id ?? '') || (recordId && record.record_id !== recordId)) throw invalidResponse();
    return { record: { record_id: record.record_id, fields: Object.fromEntries(Object.entries(record.fields || {}).map(
      ([name, value]) => [name, byName.has(name) ? readCell(byName.get(name), value) : value])) },
      ...(recordId ? { updated: true } : { created: true }) };
  }

  async function wikiNodes(args) {
    const space = flag(args, '--space-id');
    if (!tokenValue(space)) throw invalidArguments('请配置飞书知识库空间标识。');
    const parent = flag(args,'--parent-node-token'), cursor = flag(args,'--page-token');
    const params = new URLSearchParams({ page_size:flag(args,'--page-size') || '50',
      ...(parent && { parent_node_token:parent }), ...(cursor && { page_token:cursor }) });
    const data = await request('/wiki/v2/spaces/' + enc(space) + '/nodes?' + params,
      {}, 'wiki:' + space, 'nodes');
    if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean') throw invalidResponse();
    return { nodes: data.items, has_more: data.has_more, ...(data.page_token ? { page_token: data.page_token } : {}) };
  }

  async function document(args) {
    const url = new URL(flag(args, '--doc'));
    const [, kind, key] = url.pathname.split('/');
    if (!['wiki', 'docx'].includes(kind) || !tokenValue(key)) throw invalidArguments('请配置有效的飞书知识库或新版文档链接。');
    const resource = 'wiki:document:' + key;
    let id = key;
    if (kind === 'wiki') {
      const { node } = await request('/wiki/v2/spaces/get_node?token=' + enc(key), {}, resource, 'node');
      if (!node || !tokenValue(node.obj_token)) throw invalidResponse();
      if (node.obj_type !== 'docx') throw invalidArguments('飞书知识库节点需要指向新版文档（docx）。');
      id = node.obj_token;
    }
    const path = '/docx/v1/documents/' + enc(id);
    const { document } = await request(path, {}, resource, 'metadata');
    if (!Number.isInteger(document?.revision_id)) throw invalidResponse();
    let content;
    const format = flag(args, '--doc-format');
    if (format === 'blocks' || format === 'xml') {
      const blocks = await allPages(path + '/blocks', { page_size: '500', document_revision_id: String(document.revision_id) }, resource, 'blocks');
      if (format === 'blocks' && blocks.some(block => block?.block_type !== 1 && !block?.page)) {
        return { document: { document_id: id, revision_id: document.revision_id, blocks } };
      }
      if (format === 'xml') content = renderDocumentBlocks(blocks);
    }
    if (content === undefined) {
      const data = await request(path + '/raw_content', {}, resource, 'content');
      if (typeof data.content !== 'string') throw invalidResponse();
      const keyword = flag(args, '--keyword');
      content = excerpt(data.content, keyword, Number(flag(args, '--context-after') || 0));
      if (keyword) content = '<fragment mode="keyword" keyword="' + escapeXml(keyword) + '">\n' + content + '\n</fragment>';
    }
    return { document: { document_id: id, revision_id: document.revision_id, content, reference_map: {} } };
  }

  async function call([service, action, ...args]) {
    try {
      if (service === 'base') return await base(action, args);
      if (service === 'wiki' && action === '+node-list') return await wikiNodes(args);
      if (service === 'docs' && action === '+fetch') return await document(args);
      throw invalidArguments('飞书应用模式暂不支持此操作。');
    } catch (error) {
      if (error instanceof SyntaxError || error.code === 'ERR_INVALID_URL') throw invalidArguments('飞书请求参数格式有误。');
      throw error;
    }
  }

  const api = { call, accessToken, authorized, replyMessage, replyCardMessage, patchCardMessage, uploadMedia, followupPermissions, status: () => ({ token: lastTokenResult,
    permissionHints: [...new Set(permissions.values())] }) };
  return Object.defineProperty(api, 'appId', { value: appId, enumerable: true });
}

export function createFeishuTransport({ env = process.env, cli, now = Date.now, ...options }) {
  let active;
  function client() {
    const appId = env.DSH_SALES_FEISHU_APP_ID?.trim();
    const appSecret = env.DSH_SALES_FEISHU_APP_SECRET?.trim();
    const mode = appId && appSecret && env.DSH_SALES_FEISHU_MODE?.trim() !== 'cli' ? 'app' : 'cli';
    const key = JSON.stringify([mode, appId, appSecret]);
    if (active?.key !== key) active = { key, mode, app: mode === 'app' ? createFeishuApi({ ...options, appId, appSecret, now }) : null };
    return active;
  }
  const status = () => {
    const { mode, app } = client();
    return { mode, ...(app?.status() || { token: null, permissionHints: [] }) };
  };
  return {
    call: (args, errorMessage) => {
      const { app } = client();
      if (app) return app.call(args);
      // CLI 的带锚点文档格式仍为 XML。
      const format = args.indexOf('--doc-format');
      return cli(format >= 0 && args[format + 1] === 'blocks' ? args.with(format + 1, 'xml') : args, errorMessage);
    },
    application: () => client().app,
    status,
    async check({ baseToken, tables = [], tableTargets = [], wikiSpace, docUrls = [] } = {}) {
      const owner = client();
      const { app } = owner;
      if (!app) return status();
      const targets = new Map([...(baseToken ? tables.map(table => ({ base: baseToken, table })) : []), ...tableTargets]
        .filter(row => row.base && row.table).map(row => [JSON.stringify([row.base, row.table]), row]));
      const target = JSON.stringify([[...targets.keys()], wikiSpace, docUrls]);
      if (owner.checked?.target !== target || now() >= owner.checked.until) {
        const promise = (async () => {
          try { await app.accessToken(); }
          catch { return; }
          const checks = [...targets.values()].map(({ base, table }) => app.call([
            'base', '+field-list', '--base-token', base, '--table-id', table,
          ]));
          const tableCount = checks.length;
          if (wikiSpace) checks.push(app.call(['wiki', '+node-list', '--space-id', wikiSpace, '--page-size', '1']));
          for (const url of docUrls) checks.push(app.call(['docs', '+fetch', '--doc', url, '--doc-format', 'xml', '--detail', 'with-ids']));
          const knowledge = (await Promise.allSettled(checks)).slice(tableCount);
          if (knowledge.some(item => item.status === 'rejected' && item.reason?.forbidden)) return 'denied';
          if (knowledge.length && knowledge.every(item => item.status === 'fulfilled')) return 'readable';
          return 'unverified';
        })();
        owner.checked = { target, until: now() + 60_000, promise };
      }
      const knowledgePermission = await owner.checked.promise || 'unverified';
      return { ...status(), knowledgePermission };
    },
  };
}
