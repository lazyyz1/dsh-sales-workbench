import { createHash, randomUUID } from 'node:crypto';
import { createFeishuApi } from './feishu-api.mjs';

const validOpen = value => /^ou_[A-Za-z0-9_-]{1,125}$/.test(value || '');
const validUnion = value => /^on_[A-Za-z0-9_-]{1,125}$/.test(value || '');
const validUser = value => /^[A-Za-z0-9_.@-]{1,128}$/.test(value || '') && value !== 'all';
export const validChatId = value => /^oc_[A-Za-z0-9_-]{1,125}$/.test(value || '');
export const groupTimeoutType = type => /^(?:first-response-(?:5|15|30)|followup-response-(?:30|60))$/.test(type);
export const collectorSecurityNotice = type => type === 'collector-circuit-open';
const groupCacheMs = 5 * 60000;
const plain = content => ({ tag: 'plain_text', content });

export function noticeCredentials(notify = {}, env = {}) {
  const custom = notify.feishu?.appId || notify.feishu?.appSecret;
  return { appId: custom ? notify.feishu.appId || '' : env.DSH_SALES_FEISHU_APP_ID || '',
    appSecret: custom ? notify.feishu.appSecret || '' : env.DSH_SALES_FEISHU_APP_SECRET || '' };
}

export function feishuNoticeRecipient(person, appId, tenant, lookupOpenId, preferUserId = false, securityNotice = false) {
  if (!appId || !tenant || person?.status !== 'active' || person.feishu_tenant !== tenant ||
      (!securityNotice && ['pending-verify', 'mismatch'].includes(person.wecom_binding_status))) return null;
  const openId = lookupOpenId(person.id, appId, tenant) || (person.feishu_app_id === appId ? person.feishu_open_id : '');
  if (validOpen(openId)) return { type: 'open_id', id: openId };
  if (!preferUserId && validUnion(person.feishu_union_id)) return { type: 'union_id', id: person.feishu_union_id };
  if (validUser(person.feishu_user_id)) return { type: 'user_id', id: person.feishu_user_id };
  return null;
}

export function noticeLink(base, leadId, action, roundId) {
  if (!URL.canParse(base || '')) return '';
  const origin = new URL(base);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) return '';
  const target = new URL('/sales/team', origin);
  if (leadId) target.searchParams.set('customer', leadId);
  if (action) target.searchParams.set('firstResponse', action);
  if (roundId) target.searchParams.set('followupRound', roundId);
  return target.href;
}

export function firstResponseCardRevision(response) {
  if (response?.state === 'replied') return ['replied', response.at, response.source].join(':');
  return response?.reason === 'possible-reply' ? 'possible-reply' : 'unconfirmed';
}

const validTemplates = new Set(['blue', 'wathet', 'turquoise', 'green', 'yellow', 'orange', 'red', 'carmine', 'violet', 'purple', 'indigo', 'grey']);

export function buildFeishuNoticeCard({ title, body, base, leadId, response, mention, mentions = [], followup = false, roundId,
  callback = false, allowReply = false, completedTitle, template = 'blue' }) {
  const done = response?.state === 'replied';
  const possible = response?.reason === 'possible-reply';
  const heading = done ? completedTitle || (followup ? '客户消息已回复' : '新客已回复') + ' · 用时 ' +
    (response.workingMinutes ?? response.minutes) + (response.workingMinutes == null ? ' 分钟' : ' 工作分钟') : title;
  const headerTemplate = done ? 'green' : validTemplates.has(template) ? template : 'blue';
  const atTags = [...new Set([mention, ...mentions].filter(validOpen))];
  const details = [body, possible ? '可能已回复（待匹配）' : '',
    done && (response.repliedAt || response.at) ? ({ manual: '点击确认', backfill: '实际回复补录', chat: '聊天记录' }[response.source] || '已核验') +
      ' · ' + (response.repliedAt || response.at) : ''].filter(Boolean).join('\n');
  const urlButton = (text, url) => url ? [{ tag: 'button', text: plain(text), type: 'default', url }] : [];
  const actions = urlButton(leadId ? '打开客户卡' : '打开工作台', noticeLink(base, leadId));
  if (allowReply && !done) {
    if (callback) actions.push({ tag: 'button', text: plain('我已回复'), type: 'primary',
      value: followup ? { action: 'followup-response', customerId: leadId, ...(roundId && { roundId }) } : { action: 'first-response', customerId: leadId } });
    else actions.push(...urlButton('我已回复', noticeLink(base, leadId, followup ? 'followup' : 'confirm', roundId)));
  }
  if (possible) actions.push(...urlButton('确认是这位客户', noticeLink(base, leadId, 'match')));
  return {
    config: { update_multi: true, enable_forward: false },
    header: { template: headerTemplate, title: plain(heading) },
    elements: [{ tag: 'div', text: plain(details) },
      ...(atTags.length && !done ? [{ tag: 'markdown', content: atTags.map(id => '<at id=' + id + '></at>').join(' ') }] : []),
      ...(actions.length ? [{ tag: 'action', actions }] : [])],
  };
}

export function createFeishuNotify({ readConfig, env, fetchImpl, now = Date.now, directory, wecomName, companyIdentity, sandbox }) {
  let entry;
  const credentials = () => noticeCredentials(readConfig().notify, env);
  function client() {
    const config = credentials();
    const key = JSON.stringify(config);
    if (entry?.key !== key) entry = { key, api: createFeishuApi({ ...config, fetchImpl, now, sandbox }),
      mentions: new Map(), groups: new Map() };
    return entry;
  }
  function address(personId, securityNotice = false) {
    const cfg = readConfig().notify?.feishu;
    const company = companyIdentity();
    const { appId } = credentials();
    const person = directory?.get(personId);
    const provider = company?.feishuProviders?.[appId] ?? company?.providerId;
    const union = person && directory.feishuUnionIdFor ? directory.feishuUnionIdFor(personId, company?.tenantKey, provider) :
      provider ? undefined : person?.feishu_union_id;
    return feishuNoticeRecipient(person && { ...person, feishu_union_id: union }, appId, company?.tenantKey,
      (id, app, tenant) => directory.feishuOpenIdFor?.(id, app, tenant), cfg?.idType === 'user_id', securityNotice);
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
  async function groupMembers(chatId, { fresh = false } = {}) {
    if (!validChatId(chatId)) throw new Error('请选择有效的飞书群');
    const { api, groups } = client();
    const cached = groups.get(chatId);
    if (!fresh && cached && (cached.expiresAt === undefined || cached.expiresAt > now())) return cached.result;
    const pending = {};
    pending.result = (async () => {
      const members = new Map();
      const seen = new Set();
      let page;
      do {
        const query = new URLSearchParams({ member_id_type: 'open_id', page_size: 100, ...(page && { page_token: page }) });
        const { data } = await api.authorized('/im/v1/chats/' + chatId + '/members?' + query);
        if (!Array.isArray(data?.items)) throw new Error('飞书返回的群成员列表有误');
        for (const row of data.items) if (validOpen(row.member_id)) members.set(row.member_id, row);
        page = data.has_more ? data.page_token : undefined;
        if ((data.has_more && !page) || (page && seen.has(page))) throw new Error('飞书群成员分页有误');
        seen.add(page);
      } while (page);
      pending.expiresAt = now() + groupCacheMs;
      return [...members.values()];
    })().catch(error => {
      pending.expiresAt = now() + 15000;
      throw error;
    });
    groups.set(chatId, pending);
    return pending.result;
  }
  function invalidateGroupCache(chatId) {
    if (chatId) entry?.groups.delete(chatId);
    else entry?.groups.clear();
  }
  async function groupInfo(chatId) {
    if (!validChatId(chatId)) throw new Error('请选择有效的飞书群');
    const { api } = client();
    const { data } = await api.authorized('/im/v1/chats/' + chatId);
    if (!data) throw new Error('飞书未返回群详情');
    if (data.moderation_permission) return data;
    const moderation = await api.authorized('/im/v1/chats/' + chatId + '/moderation');
    return { ...data, moderation_permission: moderation.data?.moderation_setting };
  }
  async function resolveGroupMentions(chatId, personIds, { fresh = false, names = new Map() } = {}) {
    const ids = [...new Set(personIds.filter(Boolean))];
    if (!ids.length) return new Map();
    let members;
    try { members = await groupMembers(chatId, { fresh }); } catch { members = null; }
    const { corpId } = readConfig();
    const tenant = companyIdentity()?.tenantKey;
    const { appId } = credentials();
    const openIds = new Set(members?.map(row => row.member_id));
    return new Map(ids.map(id => {
      const person = directory?.get(id);
      const unavailable = reason => [id, { openId: null, inGroup: false, reason }];
      if (!members) return unavailable('members-unavailable');
      if (!person || ['disabled', 'dismissed'].includes(person.status) || (person.feishu_tenant && person.feishu_tenant !== tenant) ||
          (!person.feishu_tenant && (!corpId || person.wecom_corp_id !== corpId))) return unavailable('person-unavailable');
      const bound = appId && tenant && person.feishu_tenant === tenant &&
        (directory.feishuOpenIdFor?.(id, appId, tenant) || (person.feishu_app_id === appId ? person.feishu_open_id : ''));
      if (bound) return openIds.has(bound)
        ? [id, { openId: bound, matchedBy: 'open_id', inGroup: true }]
        : unavailable('not-in-group');
      const candidates = new Set([person.name, wecomName?.(person), person.wecom_name, names.get(id)]
        .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()));
      const matches = members.filter(row => typeof row.name === 'string' && candidates.has(row.name.trim()));
      if (matches.length === 1) return [id, { openId: matches[0].member_id, matchedBy: 'name', inGroup: true }];
      return unavailable(matches.length ? 'ambiguous-name' : 'not-in-group');
    }));
  }
  const resolveGroupMention = async (chatId, personId) => (await resolveGroupMentions(chatId, [personId])).get(personId);

  async function send(row, card, { preSend, onReceipt } = {}) {
    const securityNotice = collectorSecurityNotice(row.type);
    const group = groupTimeoutType(row.type) || row.type === 'test-notify' || (securityNotice && validChatId(row.recipient));
    const recipient = group ? (validChatId(row.recipient) ? { type: 'chat_id', id: row.recipient } : null) : address(row.recipient, securityNotice);
    if (!recipient) throw Object.assign(new Error('收件人缺少本应用可用的飞书身份或已停用'), { retryable: true });
    const uuid = createHash('sha256').update(JSON.stringify([row.type, row.lead, row.batch, row.recipient])).digest('hex').slice(0, 48);
    let result;
    try {
      result = await client().api.authorized('/im/v1/messages?receive_id_type=' + recipient.type, {
        method: 'POST', preSend, payload: { receive_id: recipient.id, msg_type: 'interactive', content: JSON.stringify(card), uuid },
      });
    } catch (error) {
      throw Object.assign(error, { retryable: error.status === 429 || error.status === 503 ||
        (error.definitelyNotSent && !error.forbidden), unknown: !error.definitelyNotSent });
    }
    const id = result.data?.message_id;
    if (!/^om_[A-Za-z0-9_-]+$/.test(id || '')) throw Object.assign(new Error('飞书未返回可更新的消息 ID'), { unknown: true });
    onReceipt?.({ chatId: group ? recipient.id : validChatId(result.data?.chat_id) ? result.data.chat_id : null });
    return id;
  }
  async function update(id, card) {
    await client().api.authorized('/im/v1/messages/' + encodeURIComponent(id), {
      method: 'PATCH', payload: { content: JSON.stringify(card) },
    });
  }
  async function sendTestCard(chatId, actorId) {
    const mention = await resolveGroupMention(chatId, actorId);
    const mentioned = mention?.inGroup === true;
    const mentionNote = mentioned ? '已识别当前操作人并 @' : '暂未在群内识别到当前操作人的飞书账号';
    const title = '【演练】销售工作台超时提醒测试';
    const body = '这条演练用于验证播报卡片发送和原卡更新。' + '\n' + mentionNote;
    const messageId = await send({ type: 'test-notify', lead: '', batch: randomUUID(), recipient: chatId },
      buildFeishuNoticeCard({ title, body, mention: mention?.openId }));
    let patched = false;
    try {
      await update(messageId, buildFeishuNoticeCard({ title, body, response: { state: 'replied' }, completedTitle: title + ' · 更新成功' }));
      patched = true;
    } catch { /* Keep the send receipt when the edit fails. */ }
    return { ok: patched, messageId, patched, mentioned, mentionNote };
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
  return { send, update, groups, groupInfo, groupMembers, resolveGroupMention, resolveGroupMentions, invalidateGroupCache, sendTestCard,
    mentionFor, application: () => client().api, appId: () => credentials().appId, tenantKey: () => companyIdentity()?.tenantKey,
    configured: () => Boolean(credentials().appId && credentials().appSecret) };
}
