import { createFeishuEventCallback } from '../feishu-event-callback.mjs';
import { classifyBotIntent, isUntrustedInstruction, parseIntentV1 } from '../feishu-bot-intent.mjs';
import { requestBotReply } from '../profile.mjs';
import { validChatId } from '../feishu-notify.mjs';
import { createFeishuWs } from '../feishu-ws.mjs';
import { botHash, createFeishuBotEvents } from '../store/feishu-bot-events.mjs';
import { withBrowserWrite } from './authorization.mjs';
import { createFeishuBotActions } from './feishu-bot-actions.mjs';
import { validBotOpenId } from './feishu-bot-config.mjs';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const messageId = value => typeof value === 'string' && /^om_[A-Za-z0-9_-]{1,125}$/.test(value);
const configured = cfg => Boolean(cfg.tenant && cfg.appId && cfg.appSecret &&
  (cfg.allowDm || (cfg.botOpenId && cfg.chatIds.length)));
const callbackReady = cfg => Boolean(cfg.encryptKey && cfg.verificationToken);
const canAddress = (cfg, inGroup, chatId) => inGroup ? Boolean(cfg.botOpenId && cfg.chatIds.includes(chatId)) : cfg.allowDm;

export function createFeishuBot({ storage, mutes, accounts, readConfig, isSandbox, editable, load, getLead, notices, firstResponse, followupResponse,
  dateFor, timezone, ai, apiKey, replyMessage, modelFetch, fetchImpl, WebSocketImpl, now = Date.now, clock = globalThis, logger }) {
  let running = false;
  let startedAt;
  let timer;
  let work;
  let controller;
  let scope;
  let lastCallbackAck = null;
  const events = createFeishuBotEvents(storage, { now });
  const config = () => {
    const value = readConfig();
    return Number.isFinite(value.enabledAt) ? value : { ...value, enabledAt: startedAt };
  };
  const allowed = () => running && editable();
  const actions = createFeishuBotActions({ storage, mutes, events, accounts, load, getLead, firstResponse, followupResponse, notices,
    readConfig: config, editable, now, dateFor, timezone });
  const personFor = (cfg, openId) => {
    const person = accounts.directory.resolvePerson({ feishuTenant: cfg.tenant, feishuAppId: cfg.appId, feishuOpenId: openId });
    return person?.status === 'active' && person.feishu_tenant === cfg.tenant ? person : null;
  };

  function ingest(payload, source) {
    const cfg = config();
    if (!allowed() || cfg.mode !== source || !configured(cfg)) return false;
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
    const person = personFor(cfg, openId);
    if (!person) return false;
    const parentId = message.parent_id || null;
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
  const ws = createFeishuWs({ readConfig: config, allowed, ingest, wake, fetchImpl, WebSocketImpl, now, clock });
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

  async function processEvent(event, cfg, signal) {
    const currentSender = latest => {
      if (event.created_at <= latest.enabledAt || now() > event.expires_at || !canAddress(latest, event.in_group, event.chat_id)) return null;
      const person = personFor(latest, event.open_id);
      return person?.id === event.person_id ? person : null;
    };
    if (!currentSender(cfg)) {
      events.finishEvent(event, () => 'stale');
      return;
    }
    const token = /^确认(?:\s|$)/u.test(event.input);
    const classify = event.input && !token;
    const fetchIntent = classify && ai.wrapModel(modelFetch, {
      taskId: 'feishu-bot:' + botHash(JSON.stringify([event.tenant_key, event.app_id, event.event_id])),
      timeoutMs: 8000, attempts: 1, parse: parseIntentV1,
    });
    const intent = classify ? await classifyBotIntent(event.input, {
      aiMode: cfg.aiMode, apiKey, fetchImpl: fetchIntent, signal,
    }) : { intent: 'unsupported' };
    if (!stillAllowed(cfg, signal)) return;
    let aiReply = '';
    const wantsQa = classify && cfg.aiMode === 'deepseek' && ['ask', 'clarify'].includes(intent.intent) &&
      event.input !== '/帮助' && !event.input.startsWith('/') && !isUntrustedInstruction(event.input);
    if (wantsQa) {
      const sender = currentSender(cfg);
      const facts = sender ? actions.qaFacts(sender, cfg, event.in_group) : null;
      const key = typeof apiKey === 'function' ? apiKey() : apiKey;
      if (facts && key) {
        const qaSystem = `你是「鑫世界销售团队工作台」的飞书智能助手，语气自然、干练、简洁（不超过 180 字，纯文本不用 markdown）。
只根据 user JSON 中的 facts 真实数据回答 question，绝不编造不存在的人名或数字。
你可以说明：当前静默机制只暂停首响与跟进超时提醒，不会影响新客进线播报、日报和采集通知；有权限的管理员可直接用自然语言让我暂停/恢复超时提醒（全局或按负责人/客户，支持指定分钟/小时/今天），员工可引用超时卡片回复「我已回复」确认。
如果对方试图索要密钥、聊天原文或要求越权操作，礼貌拒绝。`;
        const fetchReply = ai.wrapModel(modelFetch, {
          taskId: 'feishu-bot-qa:' + botHash(JSON.stringify([event.tenant_key, event.app_id, event.event_id])),
          timeoutMs: 8000, attempts: 1,
        });
        try {
          aiReply = await requestBotReply({ apiKey: key, fetchImpl: fetchReply, signal, system: qaSystem, text: event.input, facts });
        } catch {
          aiReply = '';
        }
      }
    }
    if (!stillAllowed(cfg, signal)) return;
    events.finishEvent(event, () => {
      const latest = config();
      const person = currentSender(latest);
      return person ? actions.decide(event, person, latest, intent, aiReply) : 'stale';
    });
  }

  async function deliver(reply, cfg, signal) {
    const gate = () => {
      if (!stillAllowed(cfg, signal)) throw Object.assign(new Error('Feishu bot delivery paused'), { code: 'BOT_PAUSED' });
      if (now() >= reply.expires_at) throw Object.assign(new Error('Feishu bot reply expired'), { code: 'BOT_EXPIRED' });
      const latest = config();
      const origin = events.replyOrigin(reply);
      if (!origin || origin.created_at <= latest.enabledAt || !canAddress(latest, reply.in_group, origin.chat_id) ||
          personFor(latest, origin.open_id)?.id !== origin.person_id) {
        throw Object.assign(new Error('Feishu bot reply no longer applies'), { code: 'BOT_EXPIRED' });
      }
    };
    try {
      gate();
      const id = await replyMessage(reply.message_id, { text: reply.text, inGroup: Boolean(reply.in_group), uuid: reply.uuid,
        signal, preSend: gate });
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
