import { RequestError } from './core/request-error.mjs';

const feishuReads = [
  /^\/open-apis\/auth\/v3\/tenant_access_token\/internal$/,
  /^\/open-apis\/authen\/v2\/oauth\/token$/, /^\/oauth\/v1\/device_authorization$/,
  /^\/open-apis\/(?:bitable\/v1\/apps\/[\w-]+(?:\/tables(?:\/[\w-]+\/fields)?)?|wiki\/v2\/spaces\/(?:[\w-]+\/nodes|get_node)|docx\/v1\/documents\/[\w-]+(?:\/(?:raw_content|blocks))?|tenant\/v2\/tenant\/query|im\/v1\/chats(?:\/[\w-]+)?|contact\/v3\/users\/[\w-]+|authen\/v1\/user_info)$/,
  /^\/open-apis\/im\/v1\/chats\/oc_[\w-]+\/(?:members|moderation)$/,
];
const wecomReads = /^\/cgi-bin\/(?:gettoken|get_jsapi_ticket|get_api_domain_ip|user\/(?:get|getuserinfo)|auth\/getuserinfo|externalcontact\/(?:get_follow_user_list|list|get))$/;
const safeQuery = /^(?:access_token|corpsecret|secret|code|client_secret|device_code|code_verifier|app_secret|appSecret|agentSecret|apiKey|authorization)$/i;

export class SandboxBlocked extends RequestError {
  constructor() {
    super(409, '测试实例已拦截此请求，请查看拦截记录');
    this.code = 'SANDBOX_BLOCKED';
    this.definitelyNotSent = true;
    this.retryable = true;
  }
}

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, child]) => [key, safeQuery.test(key) ? '[已隐藏]' : scrub(child)]));
  return value;
}

function bodyFor(body) {
  if (body instanceof URLSearchParams) return scrub(Object.fromEntries(body));
  if (typeof body !== 'string') return body == null ? null : String(body);
  try { return scrub(JSON.parse(body)); }
  catch { return body; }
}

export function createSandbox({ readConfig, storage, now = Date.now, feishuReadOnly = false }) {
  const settings = () => {
    const config = readConfig() || {};
    return { enabled: config.enabled === true, allowReads: config.allowReads === true, allowModel: config.allowModel !== false };
  };
  if (!storage.readOnly) storage.transaction(() => storage.read(db => db.exec(
    'CREATE TABLE IF NOT EXISTS sandbox_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, target TEXT, action TEXT, summary TEXT, payload TEXT)')));
  function check(target, read, action, payload) {
    if (feishuReadOnly && target === 'feishu' && !read) {
      throw Object.assign(new RequestError(409, '画像验收期间，飞书仅允许读取和预览。'), {
        code: 'FEISHU_READ_ONLY', definitelyNotSent: true,
      });
    }
    const config = settings();
    if (!config.enabled || (target === 'model' ? config.allowModel : read && config.allowReads)) return;
    const at = new Date(now()).toISOString();
    if (!storage.readOnly) storage.transaction(() => storage.read(db => db.prepare(
      'INSERT INTO sandbox_log (at, target, action, summary, payload) VALUES (?, ?, ?, ?, ?)')
      .run(at, target, action, '测试实例已拦截' + action, JSON.stringify(scrub(payload)))));
    throw new SandboxBlocked();
  }
  function guard(fetchImpl) {
    return (resource, init = {}) => {
      const url = new URL(resource instanceof Request ? resource.url : resource);
      const host = url.hostname;
      const path = url.pathname;
      const method = (init.method || (resource instanceof Request ? resource.method : 'GET')).toUpperCase();
      const target = /(?:^|\.)feishu\.cn$/.test(host) ? 'feishu'
        : /(?:^|\.)weixin\.qq\.com$/.test(host) ? 'wecom'
        : /(?:^|\.)deepseek\.com$/.test(host) ? 'model' : null;
      if (target) {
        const read = target === 'feishu'
          ? method === 'GET' && feishuReads.some(rule => rule.test(path)) ||
            method === 'POST' && (feishuReads.slice(0, 3).some(rule => rule.test(path)) ||
              /^\/open-apis\/bitable\/v1\/apps\/[\w-]+\/tables\/[\w-]+\/records\/search$/.test(path))
          : target === 'wecom' && method === 'GET' && (wecomReads.test(path) ||
            path === '/cgi-bin/ticket/get' && url.searchParams.getAll('type').length === 1 &&
            url.searchParams.get('type') === 'agent_config');
        const action = target === 'model' ? '调用模型' : read ? '读取数据'
          : /\/messages?(?:\/|$)/.test(path) ? '发消息' : path.includes('/bitable/') ? '写表格' : '写入数据';
        check(target, read, action, {
          method, url: url.origin + path, query: scrub(Object.fromEntries(url.searchParams)), body: bodyFor(init.body),
        });
        return fetchImpl(resource, { ...init, redirect: 'error' });
      }
      return fetchImpl(resource, init);
    };
  }
  function cli(args) {
    const read = ['+record-list', '+field-list', '+node-list', '+fetch'].includes(args[1]);
    check('feishu', read, read ? '读取数据' : '写表格', { args });
  }
  function list(url) {
    const config = settings();
    const rawLimit = Number(url.searchParams.get('limit') || 50);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 50;
    const before = url.searchParams.get('before');
    if (before !== null && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)))) {
      throw Object.assign(new RequestError(400, '拦截记录游标有误'), { code: 'INVALID_CURSOR' });
    }
    const rows = config.enabled && !storage.readOnly ? storage.read(db => db.prepare(
      'SELECT * FROM sandbox_log WHERE (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?')
      .all(before, before, limit + 1)) : [];
    const entries = rows.slice(0, limit).map(row => ({ ...row, id: String(row.id), payload: JSON.parse(row.payload) }));
    return { ...config, entries, next: rows.length > limit ? entries.at(-1).id : null };
  }
  return { settings, guard, cli, list, check };
}
