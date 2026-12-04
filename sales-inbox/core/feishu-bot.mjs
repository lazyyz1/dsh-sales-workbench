import { createFeishuEventCallback, isEmployeeDirectoryEvent } from '../feishu-event-callback.mjs';
import { classifyBotIntent, isUntrustedInstruction, parseIntentV1 } from '../feishu-bot-intent.mjs';
import { requestBotReply } from '../profile.mjs';
import { validChatId } from '../feishu-notify.mjs';
import { createFeishuWs } from '../feishu-ws.mjs';
import { botHash, createFeishuBotEvents, replyUuid } from '../store/feishu-bot-events.mjs';
import { withReadProjectionSync } from '../store/projection.mjs';
import { withBrowserWrite } from './authorization.mjs';
import { createFeishuBotActions } from './feishu-bot-actions.mjs';
import { validBotOpenId } from './feishu-bot-config.mjs';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const messageId = value => typeof value === 'string' && /^om_[A-Za-z0-9_-]{1,125}$/.test(value);
const configured = cfg => Boolean(cfg.tenant && cfg.appId && cfg.appSecret &&
  (cfg.allowDm || (cfg.botOpenId && cfg.chatIds.length)));
const callbackReady = cfg => Boolean(cfg.encryptKey && cfg.verificationToken);
const canAddress = (cfg, inGroup, chatId) => inGroup ? Boolean(cfg.botOpenId && cfg.chatIds.includes(chatId)) : cfg.allowDm;

export function createFeishuBot({ storage, mutes, accounts, readConfig, isSandbox, editable, load, gradeOf, getLead, notices, firstResponse, followupResponse,
  daily = null, collection = null, onCard = null, onDirectory = null, loginUrl = null,
  dateFor, timezone, ai, apiKey, replyMessage, modelFetch, fetchImpl, WebSocketImpl, now = Date.now, clock = globalThis, logger }) {
  let running = false;
  let startedAt;
  let timer;
  let work;
  let controller;
  let scope;
  let lastCallbackAck = null;
  const threadMemory = new Map();
  const messageThreads = new Map();
  const senderIds = new Map();
  const onboardingHints = new Map();
  const memoryTtlMs = 5 * 60000;
  const hintCooldownMs = 10 * 60000;
  const memoryKey = (tenant, app, chatId, threadId, personId) => JSON.stringify([tenant, app, chatId, threadId, personId]);
  function readHistory(key) {
    const at = now();
    for (const [k, v] of threadMemory) if (v.expires <= at) threadMemory.delete(k);
    return threadMemory.get(key)?.turns ?? [];
  }
  function rememberTurn(key, userText, assistantText) {
    const at = now();
    const prev = readHistory(key);
    const next = [...prev, { role: 'user', content: String(userText || '').slice(0, 200) },
      { role: 'assistant', content: String(assistantText || '').slice(0, 300) }].slice(-6);
    threadMemory.delete(key);
    threadMemory.set(key, { expires: at + memoryTtlMs, turns: next });
    if (threadMemory.size > 256) threadMemory.delete(threadMemory.keys().next().value);
  }
  const events = createFeishuBotEvents(storage, { now });
  const config = () => {
    const value = readConfig();
    return Number.isFinite(value.enabledAt) ? value : { ...value, enabledAt: startedAt };
  };
  const allowed = () => running && editable();
  const actions = createFeishuBotActions({ storage, mutes, events, accounts, load, gradeOf, getLead, firstResponse, followupResponse, notices,
    daily, collection, readConfig: config, editable, now, dateFor, timezone });
  const personFor = (cfg, sender) => {
    const ids = typeof sender === 'string' ? (senderIds.get(sender) || { open_id: sender }) : (sender || {});
    const openId = ids.open_id;
    const unionId = typeof ids.union_id === 'string' && /^on_[A-Za-z0-9_-]{1,125}$/.test(ids.union_id) ? ids.union_id : null;
    const userId = typeof ids.user_id === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(ids.user_id) ? ids.user_id : null;
    const person = (openId ? accounts.directory.resolvePerson({ feishuTenant: cfg.tenant, feishuAppId: cfg.appId, feishuOpenId: openId }) : null) ||
      (unionId ? accounts.directory.resolvePerson({ feishuTenant: cfg.tenant, feishuUnionId: unionId }) : null) ||
      (userId ? accounts.directory.resolvePerson({ feishuTenant: cfg.tenant, feishuUserId: userId }) : null);
    return person?.status === 'active' && !person.sales_removed && person.feishu_tenant === cfg.tenant ? person : null;
  };
  function maybeSendOnboardingHint(cfg, { messageId: msgId, chatId, openId, inGroup }) {
    if (!replyMessage || !allowed() || isSandbox() || storage.readOnly) return;
    const at = now();
    for (const [k, exp] of onboardingHints) if (exp <= at) onboardingHints.delete(k);
    const key = JSON.stringify([cfg.tenant, cfg.appId, chatId, openId]);
    if (onboardingHints.has(key)) return;
    onboardingHints.set(key, at + hintCooldownMs);
    if (onboardingHints.size > 256) onboardingHints.delete(onboardingHints.keys().next().value);
    const url = typeof loginUrl === 'function' ? loginUrl() : (typeof loginUrl === 'string' ? loginUrl : '');
    const linkPart = url ? `（登录地址：${url}）` : '';
    const text = `你好，我还无法识别你的销售工作台账号，暂时无法响应指令或查询数据。\n请先用飞书扫码登录一次销售工作台完成账号绑定${linkPart}，绑定成功后即可在群里或私聊直接 @我 使用。`;
    const uuid = replyUuid(cfg.tenant, cfg.appId, msgId, 'onboarding');
    const signal = controller?.signal;
    void Promise.resolve().then(() => replyMessage(msgId, { text, inGroup: Boolean(inGroup), uuid, signal })).catch(() => {});
  }

  function ingest(payload, source) {
    const cfg = config();
    if (!allowed() || cfg.mode !== source) return false;
    // 已认证长连接与签名 HTTP 共用同一个离职处理器，通讯录事件不进入机器人消息队列。
    if (isEmployeeDirectoryEvent(payload)) {
      return payload.header.app_id === cfg.appId && payload.header.tenant_key === cfg.tenant && Boolean(onDirectory?.(payload));
    }
    if (!configured(cfg)) return false;
    const { header, event, schema } = payload ?? {};
    if (schema !== '2.0' || header?.event_type !== 'im.message.receive_v1' || header.app_id !== cfg.appId ||
        header.tenant_key !== cfg.tenant || !validId(header.event_id)) return false;
    const { sender, message } = event ?? {};
    const openId = sender?.sender_id?.open_id;
    const group = message?.chat_type === 'group';
    if (sender?.sender_type !== 'user' || (sender.tenant_key !== undefined && sender.tenant_key !== cfg.tenant) ||
        !validBotOpenId(openId) || openId === cfg.botOpenId || message?.message_type !== 'text' || !messageId(message.message_id) ||
        typeof message.chat_id !== 'string' || !validChatId(message.chat_id) || (!group && message.chat_type !== 'p2p') ||
        !canAddress(cfg, group, message.chat_id) ||
        (message.parent_id != null && message.parent_id !== '' && !messageId(message.parent_id)) ||
        typeof message.content !== 'string' || message.content.length > 4096) return false;
    const stamp = message.create_time;
    const createdAt = typeof stamp === 'number' || (typeof stamp === 'string' && /^(?:0|[1-9]\d{0,14})$/.test(stamp)) ? Number(stamp) : NaN;
    const at = now();
    if (!Number.isSafeInteger(createdAt) || createdAt > at || at - createdAt > 300000 || !(createdAt > cfg.enabledAt)) return false;
    let text;
    try { text = JSON.parse(message.content)?.text; } catch { return false; }
    if (typeof text !== 'string' || !text.isWellFormed()) return false;
    if (group) {
      if (!cfg.botOpenId || !Array.isArray(message.mentions) || message.mentions.length > 64) return false;
      const mentions = message.mentions.filter(item => item?.id?.open_id === cfg.botOpenId &&
        typeof item.key === 'string' && /^@_user_[0-9]+$/.test(item.key));
      if (!mentions.length) return false;
      const keys = new Set(mentions.map(item => item.key));
      text = text.replace(/@_user_\d+/g, key => keys.has(key) ? '' : key);
    }
    text = text.trim();
    if (!text || text.length > 512) return false;
    const person = personFor(cfg, sender.sender_id);
    if (!person) {
      const existing = accounts.directory.resolvePerson({ feishuTenant: cfg.tenant, feishuAppId: cfg.appId, feishuOpenId: openId });
      if (sender.tenant_key === cfg.tenant && existing?.status !== 'disabled' && !existing?.sales_removed) {
        maybeSendOnboardingHint(cfg, { messageId: message.message_id, chatId: message.chat_id, openId, inGroup: group });
      }
      return false;
    }
    if (sender.sender_id?.union_id || sender.sender_id?.user_id) {
      senderIds.set(openId, { open_id: openId, union_id: sender.sender_id.union_id, user_id: sender.sender_id.user_id });
      if (senderIds.size > 512) senderIds.delete(senderIds.keys().next().value);
    }
    const parentId = message.parent_id || null;
    const rootId = messageId(message.root_id) ? message.root_id : null;
    if (group && (rootId || parentId)) {
      const resolvedThread = (rootId && messageThreads.get(rootId)) || rootId || (parentId && messageThreads.get(parentId)) || parentId;
      messageThreads.set(message.message_id, resolvedThread);
      if (messageThreads.size > 512) messageThreads.delete(messageThreads.keys().next().value);
    }
    const hash = botHash(JSON.stringify([message.message_id, message.chat_id, parentId, openId, createdAt, text]));
    const sensitive = [cfg.appSecret, cfg.encryptKey, cfg.verificationToken]
      .some(value => typeof value === 'string' && value.length >= 8 && text.includes(value));
    return events.ingest({ tenant: cfg.tenant, app: cfg.appId, eventId: header.event_id, messageId: message.message_id,
      parentId, chatId: message.chat_id, openId, personId: person.id, createdAt, inGroup: group, hash,
      text: sensitive || isUntrustedInstruction(text) ? '' : text });
  }

  function schedule(delay) {
    if (!running || (timer !== undefined && delay !== 0)) return;
    clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      timer = undefined;
      withBrowserWrite(null, run);
    }, delay);
    timer?.unref?.();
  }
  const wake = () => schedule(0);
  const ws = createFeishuWs({ readConfig: config, allowed, ingest,
    onCard: onCard ? payload => (allowed() ? onCard(payload) : { toast: { type: 'warning', content: '工作台当前处于只读或沙箱模式' } }) : undefined,
    wake, fetchImpl, WebSocketImpl, now, clock });
  const callback = createFeishuEventCallback({ readConfig: config, allowed, ingest,
    wake: () => { lastCallbackAck = now(); wake(); }, now });

  function reconcile() {
    if (!running) return;
    ws.reconcile();
    const cfg = config();
    const permitted = allowed();
    const key = JSON.stringify([cfg.mode, cfg.tenant, cfg.appId, cfg.appSecret, cfg.enabledAt, cfg.botOpenId, cfg.chatIds, cfg.allowDm, permitted]);
    if (scope !== key) {
      scope = key;
      lastCallbackAck = null;
      threadMemory.clear();
      messageThreads.clear();
      senderIds.clear();
      onboardingHints.clear();
      controller?.abort();
      controller = new AbortController();
      if (isSandbox() && cfg.tenant && cfg.appId && !storage.readOnly) events.suppress(cfg.tenant, cfg.appId);
      if (cfg.mode !== 'off') schedule(0);
    }
    if (cfg.mode === 'off') {
      clock.clearTimeout(timer);
      timer = undefined;
    }
  }

  function stillAllowed(cfg, signal) {
    if (signal.aborted || !allowed()) return false;
    const latest = config();
    return latest.mode === cfg.mode && latest.tenant === cfg.tenant && latest.appId === cfg.appId &&
      latest.appSecret === cfg.appSecret && latest.enabledAt === cfg.enabledAt && latest.botOpenId === cfg.botOpenId &&
      (latest.mode !== 'callback' || callbackReady(latest));
  }

  const activeEventPerson = (latest, openId, personId) => {
    const direct = personFor(latest, openId);
    if (direct?.id === personId) return direct;
    const saved = personId ? accounts.directory.get(personId) : null;
    return saved?.status === 'active' && saved.feishu_tenant === latest.tenant ? saved : null;
  };
  async function processEvent(event, cfg, signal) {
    const currentSender = latest => {
      if (event.created_at <= latest.enabledAt || now() > event.expires_at || !canAddress(latest, event.in_group, event.chat_id)) return null;
      return activeEventPerson(latest, event.open_id, event.person_id);
    };
    if (!currentSender(cfg)) {
      events.finishEvent(event, () => 'stale');
      return;
    }
    const threadId = event.in_group ? (messageThreads.get(event.message_id) || event.parent_id || event.message_id) : 'dm';
    const memKey = memoryKey(event.tenant_key, event.app_id, event.chat_id, threadId, event.person_id);
    const history = readHistory(memKey);
    const contextText = [event.input, ...history.map(item => item.content)].filter(Boolean).join('\n');
    const token = /^确认(?:\s|$)/u.test(event.input);
    const classify = event.input && !token;
    const fetchIntent = classify && ai.wrapModel(modelFetch, {
      taskId: 'feishu-bot:' + botHash(JSON.stringify([event.tenant_key, event.app_id, event.event_id])),
      timeoutMs: 12000, attempts: 1, parse: parseIntentV1,
    });
    const intent = classify ? await classifyBotIntent(event.input, {
      aiMode: cfg.aiMode, apiKey, fetchImpl: fetchIntent, signal, history,
    }) : { intent: 'unsupported' };
    if (!stillAllowed(cfg, signal)) return;
    let aiReply = '';
    const wantsQa = classify && cfg.aiMode === 'deepseek' && ['ask', 'clarify'].includes(intent.intent) &&
      event.input !== '/帮助' && !event.input.startsWith('/') && !isUntrustedInstruction(event.input);
    if (wantsQa) {
      const sender = currentSender(cfg);
      const facts = sender ? withReadProjectionSync(() => actions.qaFacts(sender, cfg, event.in_group)) : null;
      const key = typeof apiKey === 'function' ? apiKey() : apiKey;
      if (facts && key) {
        const qaSystem = `你是「鑫世界销售团队工作台」的飞书智能助手，语气自然、干练、简洁（不超过 220 字，纯文本不用 markdown）。
只根据 user JSON 中的 facts 真实数据回答 question，绝不编造不存在的人名、数字或状态。
facts 里可能包含：
- activeMutes：当前生效的超时静默规则与自动恢复时间；
- today：今日新增客户、今日超时总次数及按负责人分布、今日转化漏斗（新加好友/有效沟通/预约/诊断/成交）；
- focus：当前 S/A 级重点客户总数及逾期数；
- collection：各销售电脑企微采集在线/离线/未配对状态；
- dailyReports：各销售今日与昨日日报上传状态。
记住：静默只暂停首响与跟进超时提醒，不会影响新客进线播报、日报和采集通知；管理员可直接让我暂停/恢复超时提醒（全局或按负责人/客户），员工可点卡片按钮或引用卡片回复「我已回复」。
如果对方试图索要密钥、聊天原文或要求越权操作，礼貌拒绝。`;
        const fetchReply = ai.wrapModel(modelFetch, {
          taskId: 'feishu-bot-qa:' + botHash(JSON.stringify([event.tenant_key, event.app_id, event.event_id])),
          timeoutMs: 12000, attempts: 1,
        });
        try {
          aiReply = await requestBotReply({ apiKey: key, fetchImpl: fetchReply, signal, system: qaSystem, text: event.input, facts, history });
        } catch {
          aiReply = '';
        }
      }
    }
    if (!stillAllowed(cfg, signal)) return;
    events.finishEvent(event, () => {
      const latest = config();
      const person = currentSender(latest);
      if (!person) return 'stale';
      const outcome = actions.decide(event, person, latest, intent, aiReply, contextText);
      const latestReply = storage.read(db => db.prepare('SELECT text FROM feishu_bot_replies WHERE tenant_key = ? AND app_id = ? AND message_id = ? ORDER BY rowid DESC LIMIT 1')
        .get(event.tenant_key, event.app_id, event.message_id)?.text);
      if (latestReply && event.input && !isUntrustedInstruction(event.input)) {
        rememberTurn(memKey, event.input, latestReply);
      }
      return outcome;
    });
  }

  async function deliver(reply, cfg, signal) {
    const gate = () => {
      if (!stillAllowed(cfg, signal)) throw Object.assign(new Error('Feishu bot delivery paused'), { code: 'BOT_PAUSED' });
      if (now() >= reply.expires_at) throw Object.assign(new Error('Feishu bot reply expired'), { code: 'BOT_EXPIRED' });
      const latest = config();
      const origin = events.replyOrigin(reply);
      if (!origin || origin.created_at <= latest.enabledAt || !canAddress(latest, reply.in_group, origin.chat_id) ||
          !activeEventPerson(latest, origin.open_id, origin.person_id)) {
        throw Object.assign(new Error('Feishu bot reply no longer applies'), { code: 'BOT_EXPIRED' });
      }
    };
    try {
      gate();
      const id = await replyMessage(reply.message_id, { text: reply.text, inGroup: Boolean(reply.in_group), uuid: reply.uuid,
        signal, preSend: gate });
      if (reply.in_group && messageId(id)) {
        const threadRoot = messageThreads.get(reply.message_id) || reply.message_id;
        messageThreads.set(id, threadRoot);
        if (messageThreads.size > 512) messageThreads.delete(messageThreads.keys().next().value);
      }
      if (running && !storage.readOnly) events.finishReply(reply, 'sent', id);
    } catch (error) {
      if (!running || storage.readOnly) return;
      const state = isSandbox() || error.code === 'SANDBOX_BLOCKED' ? 'suppressed_sandbox' : error.code === 'BOT_EXPIRED' ? 'expired' :
        error.forbidden || [400, 403, 404].includes(error.status) ? 'failed' : 'retry';
      events.finishReply(reply, state);
    }
  }

  async function drain(cfg, signal) {
    for (let i = 0; i < 8 && stillAllowed(cfg, signal); i++) {
      const event = events.claimEvent(cfg.tenant, cfg.appId);
      if (event) await processEvent(event, cfg, signal);
      if (!stillAllowed(cfg, signal)) break;
      const reply = events.claimReply(cfg.tenant, cfg.appId);
      if (reply) await deliver(reply, cfg, signal);
      if (!event && !reply) break;
    }
  }

  function run() {
    if (!running) return;
    let cfg;
    try {
      reconcile();
      cfg = config();
    } catch (error) {
      logger?.warn('[sales-inbox] 飞书机器人配置暂不可读', error.code || error.name);
      schedule(1000);
      return;
    }
    if (cfg.mode === 'off') return;
    schedule(1000);
    if (work || !configured(cfg) || !allowed() || (cfg.mode === 'callback' && !callbackReady(cfg))) return;
    const signal = controller.signal;
    const current = Promise.resolve().then(() => drain(cfg, signal))
      .catch(error => logger?.warn('[sales-inbox] 飞书机器人处理暂缓', error.code || error.name))
      .finally(() => { if (work === current) work = undefined; });
    work = current;
  }

  function start() {
    if (running) return;
    running = true;
    startedAt = now();
    ws.start();
    reconcile();
  }

  async function stop() {
    running = false;
    ws.stop();
    scope = undefined;
    lastCallbackAck = null;
    threadMemory.clear();
    messageThreads.clear();
    senderIds.clear();
    onboardingHints.clear();
    controller?.abort();
    clock.clearTimeout(timer);
    timer = undefined;
    if (work) {
      let deadline;
      await Promise.race([work, new Promise(resolve => { deadline = setTimeout(resolve, 2000); })]);
      clearTimeout(deadline);
      work = undefined;
    }
  }

  function status() {
    const cfg = config();
    const transport = ws.status();
    const state = !running || cfg.mode === 'off' ? 'off' : !editable() ? 'suspended' :
      cfg.mode === 'ws' ? transport.state :
        configured(cfg) && callbackReady(cfg) ? 'listening' : 'blocked_config';
    return { mode: cfg.mode, aiMode: cfg.aiMode, state, lastAckAt: cfg.mode === 'ws' ? transport.lastAckAt : lastCallbackAck,
      failures: transport.failures, nextReconnectAt: transport.nextReconnectAt, pendingReplies: events.pendingReplies(cfg.tenant, cfg.appId) };
  }

  return { ingest, callback, start, stop, reconcile, status, unmute: actions.unmute, viewMutes: actions.viewMutes };
}
