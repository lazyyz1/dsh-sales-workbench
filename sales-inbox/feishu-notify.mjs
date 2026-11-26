import { createHash } from 'node:crypto';
import { createFeishuApi } from './feishu-api.mjs';

const validOpen = value => /^ou_[A-Za-z0-9_-]{1,125}$/.test(value || '');
const validUnion = value => /^on_[A-Za-z0-9_-]{1,125}$/.test(value || '');
const validUser = value => /^[A-Za-z0-9_.@-]{1,128}$/.test(value || '') && value !== 'all';
export const validChatId = value => /^oc_[A-Za-z0-9_-]{1,125}$/.test(value || '');
const plain = content => ({ tag: 'plain_text', content });

export function noticeCredentials(notify = {}, env = {}) {
  const custom = notify.feishu?.appId || notify.feishu?.appSecret;
  return { appId: custom ? notify.feishu.appId || '' : env.DSH_SALES_FEISHU_APP_ID || '',
    appSecret: custom ? notify.feishu.appSecret || '' : env.DSH_SALES_FEISHU_APP_SECRET || '' };
}

export function feishuNoticeRecipient(person, appId, tenant, lookupOpenId, preferUserId = false) {
  if (!appId || !tenant || person?.status !== 'active' || person.feishu_tenant !== tenant ||
      ['pending-verify', 'mismatch'].includes(person.wecom_binding_status)) return null;
  const openId = lookupOpenId(person.id, appId, tenant) || (person.feishu_app_id === appId ? person.feishu_open_id : '');
  if (validOpen(openId)) return { type: 'open_id', id: openId };
  if (!preferUserId && validUnion(person.feishu_union_id)) return { type: 'union_id', id: person.feishu_union_id };
  if (validUser(person.feishu_user_id)) return { type: 'user_id', id: person.feishu_user_id };
  return null;
}

export function noticeLink(base, leadId, action) {
  if (!URL.canParse(base || '')) return '';
  const origin = new URL(base);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) return '';
  const target = new URL('/sales/team', origin);
  if (leadId) target.searchParams.set('customer', leadId);
  if (action) target.searchParams.set('firstResponse', action);
  return target.href;
}

export function firstResponseCardRevision(response) {
  if (response?.state === 'replied') return ['replied', response.at, response.source].join(':');
  return response?.reason === 'possible-reply' ? 'possible-reply' : 'unconfirmed';
}

export function buildFeishuNoticeCard({ title, body, base, leadId, response, mention, callback = false, allowReply = false }) {
  const done = response?.state === 'replied';
  const possible = response?.reason === 'possible-reply';
  const heading = done ? '已首响 · 用时 ' + response.minutes + (response.workingMinutes == null ? ' 分钟' : ' 工作分钟') : title;
  const details = [body, possible ? '可能已回复（待匹配）' : '',
    done ? ({ manual: '点击确认', backfill: '实际回复补录', chat: '聊天记录' }[response.source] || '已核验') +
      ' · ' + response.at : ''].filter(Boolean).join('\n');
  const urlButton = (text, url) => url ? [{ tag: 'button', text: plain(text), type: 'default', url }] : [];
  const actions = urlButton(leadId ? '打开客户卡' : '打开工作台', noticeLink(base, leadId));
  if (allowReply && !done) {
    if (callback) actions.push({ tag: 'button', text: plain('我已回复'), type: 'primary',
      value: { action: 'first-response', customerId: leadId } });
    else actions.push(...urlButton('我已回复', noticeLink(base, leadId, 'confirm')));
  }
  if (possible) actions.push(...urlButton('确认是这位客户', noticeLink(base, leadId, 'match')));
  return {
    config: { update_multi: true, enable_forward: false },
    header: { template: done ? 'green' : 'blue', title: plain(heading) },
    elements: [{ tag: 'div', text: plain(details) },
      ...(mention && !done ? [{ tag: 'markdown', content: '<at id=' + mention + '></at>' }] : []),
      ...(actions.length ? [{ tag: 'action', actions }] : [])],
  };
}

export function createFeishuNotify({ readConfig, env, fetchImpl, now, directory, companyIdentity, sandbox }) {
  let entry;
  const credentials = () => noticeCredentials(readConfig().notify, env);
  function client() {
    const config = credentials();
    const key = JSON.stringify(config);
    if (entry?.key !== key) entry = { key, api: createFeishuApi({ ...config, fetchImpl, now, sandbox }), mentions: new Map() };
    return entry;
  }
  function address(personId) {
    const cfg = readConfig().notify?.feishu;
    const company = companyIdentity();
    const { appId } = credentials();
    const person = directory?.get(personId);
    const provider = company?.feishuProviders?.[appId] ?? company?.providerId;
    const union = person && directory.feishuUnionIdFor ? directory.feishuUnionIdFor(personId, company?.tenantKey, provider) :
      provider ? undefined : person?.feishu_union_id;
    return feishuNoticeRecipient(person && { ...person, feishu_union_id: union }, appId, company?.tenantKey,
      (id, app, tenant) => directory.feishuOpenIdFor(id, app, tenant), cfg?.idType === 'user_id');
  }
  async function mentionFor(personId) {
    const recipient = address(personId);
    if (!recipient) throw Object.assign(new Error('负责人缺少本应用可用的飞书身份'), { retryable: true });
    if (recipient.type !== 'union_id') return recipient.id;
    const { api, mentions } = client();
    if (mentions.has(recipient.id)) return mentions.get(recipient.id);
    const result = await api.authorized('/contact/v3/users/' + encodeURIComponent(recipient.id) + '?user_id_type=union_id');
    const id = result.data?.user?.open_id;
    if (!validOpen(id)) throw Object.assign(new Error('飞书通讯录未返回负责人在通知应用中的 open_id'), { retryable: true });
    mentions.set(recipient.id, id);
    return id;
  }
  async function send(row, card) {
    const recipient = validChatId(row.recipient) && row.type === 'first-response-15'
      ? { type: 'chat_id', id: row.recipient } : address(row.recipient);
    if (!recipient) throw Object.assign(new Error('收件人缺少本应用可用的飞书身份或已停用'), { retryable: true });
    const uuid = createHash('sha256').update(JSON.stringify([row.type, row.lead, row.batch, row.recipient])).digest('hex').slice(0, 48);
    let result;
    try {
      result = await client().api.authorized('/im/v1/messages?receive_id_type=' + recipient.type, {
        method: 'POST', payload: { receive_id: recipient.id, msg_type: 'interactive', content: JSON.stringify(card), uuid },
      });
    } catch (error) {
      throw Object.assign(error, { retryable: error.status === 429 || error.status === 503 ||
        (error.definitelyNotSent && !error.forbidden), unknown: !error.definitelyNotSent });
    }
    const id = result.data?.message_id;
    if (!/^om_[A-Za-z0-9_-]+$/.test(id || '')) throw Object.assign(new Error('飞书未返回可更新的消息 ID'), { unknown: true });
    return id;
  }
  async function update(id, card) {
    await client().api.authorized('/im/v1/messages/' + encodeURIComponent(id), {
      method: 'PATCH', payload: { content: JSON.stringify(card) },
    });
  }
  async function groups() {
    const found = new Map();
    const seen = new Set();
    let page;
    do {
      const query = new URLSearchParams({ page_size: 100, ...(page ? { page_token: page } : {}) });
      const { data } = await client().api.authorized('/im/v1/chats?' + query);
      if (!Array.isArray(data?.items)) throw new Error('飞书返回的群列表有误');
      for (const row of data.items) {
        if (validChatId(row.chat_id) && typeof row.name === 'string' && row.name.trim()) {
          found.set(row.chat_id, { id: row.chat_id, name: row.name });
        }
      }
      page = data.has_more ? data.page_token : undefined;
      if ((data.has_more && !page) || (page && seen.has(page))) throw new Error('飞书群列表分页有误');
      seen.add(page);
    } while (page);
    return [...found.values()];
  }
  return { send, update, groups, mentionFor, appId: () => credentials().appId,
    configured: () => Boolean(credentials().appId && credentials().appSecret) };
}
