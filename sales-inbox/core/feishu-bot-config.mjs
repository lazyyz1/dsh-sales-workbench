import { validChatId } from '../feishu-notify.mjs';
import { validOpenId as validBotOpenId } from '../modules/shared/feishu-identifiers.mjs';
import { RequestError } from './request-error.mjs';

const modes = ['off', 'ws', 'callback'];
const aiModes = ['rules', 'deepseek', 'off'];
export { validBotOpenId };

export function botSettings(notify = {}) {
  const saved = notify.bot ?? {};
  return { mode: modes.includes(saved.mode) ? saved.mode : 'off',
    aiMode: aiModes.includes(saved.aiMode) ? saved.aiMode : 'rules',
    botOpenId: validBotOpenId(saved.botOpenId) ? saved.botOpenId : '',
    allowDm: saved.allowDm === true, requireGlobalConfirmation: saved.requireGlobalConfirmation === true };
}

export function updateBotSettings(notify, body, at) {
  const fields = { botMode: 'mode', botAiMode: 'aiMode', botOpenId: 'botOpenId',
    botAllowDm: 'allowDm', botRequireGlobalConfirmation: 'requireGlobalConfirmation' };
  const values = Object.entries(fields).filter(([key]) => Object.hasOwn(body, key));
  if (!values.length) return notify.bot;
  const old = botSettings(notify);
  const next = { ...notify.bot, ...old, ...Object.fromEntries(values.map(([key, field]) => [field, body[key]])) };
  if (!modes.includes(next.mode) || !aiModes.includes(next.aiMode) || (next.botOpenId !== '' && !validBotOpenId(next.botOpenId)) ||
      typeof next.allowDm !== 'boolean' || typeof next.requireGlobalConfirmation !== 'boolean') {
    throw new RequestError(400, '请核对飞书机器人的接收模式、AI 模式和账号设置', { code: 'INVALID_NOTIFY' });
  }
  if (next.mode !== 'off' && (old.mode === 'off' || !Number.isFinite(Date.parse(next.enabledAt)))) next.enabledAt = new Date(at).toISOString();
  return next;
}

export function readBotConfig(notify = {}, { credentials, tenant, chatIds, env }) {
  const saved = notify.bot ?? {};
  const enabledAt = Number.isSafeInteger(saved.enabledAt) ? saved.enabledAt : Date.parse(saved.enabledAt);
  return { ...botSettings(notify), ...credentials, tenant, enabledAt,
    chatIds: [...new Set((Array.isArray(saved.chatIds) ? saved.chatIds : chatIds).filter(id => typeof id === 'string' && validChatId(id)))],
    encryptKey: saved.callback?.encryptKey || env.DSH_SALES_FEISHU_EVENT_ENCRYPT_KEY,
    verificationToken: saved.callback?.verificationToken || env.DSH_SALES_FEISHU_EVENT_VERIFICATION_TOKEN };
}
