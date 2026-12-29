import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { types } from 'node:util';
import { RequestError } from './core/request-error.mjs';
import { validBotOpenId } from './core/feishu-bot-config.mjs';
import { validMessageId } from './modules/directives/notifications/feishu-card.mjs';
import { REDLINE_ACTIONS } from './modules/shared/contracts.mjs';

export const feishuCardPath = '/sales/callback/feishu-card';

function sameSecret(value, expected) {
  if (typeof value !== 'string' || typeof expected !== 'string') return false;
  const actualBytes = Buffer.from(value);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function decode(raw, key) {
  const body = JSON.parse(raw.toString('utf8'));
  if (!body.encrypt) return { data:body, encrypted:false };
  const encrypted = Buffer.from(body.encrypt, 'base64');
  const secret = createHash('sha256').update(key).digest();
  const cipher = createDecipheriv('aes-256-cbc', secret, encrypted.subarray(0, 16));
  return { data:JSON.parse(Buffer.concat([cipher.update(encrypted.subarray(16)), cipher.final()]).toString('utf8')),
    encrypted:true };
}

export function createFeishuCardCallback({ readConfig, appId, companyIdentity, onRedlineResolve, onBossDirectiveCard = null,
  processEvent, requireEventId = Boolean(processEvent), now = Date.now }) {
  function executeAction(data, { skipToken = false, encrypted = false } = {}) {
    const { header, event, schema } = data || {};
    const tenant = companyIdentity()?.tenantKey;
    const cfg = readConfig().notify?.cardCallback;
    if (!tenant || !header?.app_id || schema !== '2.0' || header.app_id !== appId() ||
        header?.tenant_key !== tenant || event?.operator?.tenant_key !== tenant ||
        ((!skipToken || (cfg?.verificationToken && header.token !== undefined)) &&
          !sameSecret(header.token, cfg?.verificationToken))) throw new RequestError(403, '飞书回调身份有误');
    if (header.event_type !== 'card.action.trigger') throw new RequestError(400, '飞书卡片事件有误');
    const value = event.action?.value;
    const messageId = event.context?.open_message_id;
    if (value?.action === 'boss-directive-confirm' || value?.action === 'boss-directive-cancel') {
      // Legacy callbacks still accept signed plaintext. New HTTP actions require the AES envelope.
      if (!skipToken && !encrypted) throw new RequestError(403, '交办卡片回调须加密');
      const { action, directiveId, expectedVersion, expiresAt, actionToken } = value;
      const eventId = header.event_id, operatorOpenId = event.operator.open_id;
      if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(eventId) ||
          !validBotOpenId(operatorOpenId) || !validMessageId(messageId) ||
          typeof directiveId !== 'string' || !/^DIR-[0-9a-f]{24}$/.test(directiveId) ||
          ![expectedVersion,expiresAt].every(n => Number.isSafeInteger(n) && n > 0) ||
          typeof actionToken !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(actionToken))
        throw new RequestError(400, '交办卡片操作有误');
      if (!onBossDirectiveCard || !processEvent) throw new RequestError(403, '飞书交办未启用');
      if (types.isAsyncFunction(onBossDirectiveCard)) throw new TypeError('交办卡片必须同步处理');
      const command = { tenantKey:tenant, appId:header.app_id, eventId, operatorOpenId, openMessageId:messageId,
        chatId:event.context?.open_chat_id, action, directiveId, expectedVersion, expiresAt, actionToken };
      const actionHash = createHash('sha256').update(JSON.stringify(command)).digest('hex');
      try {
        return processEvent({ tenant, appId:header.app_id, eventId, actionHash, processedAt:new Date(now()).toISOString() }, () => {
          const result = onBossDirectiveCard(command);
          if (typeof result?.then === 'function') throw new TypeError('交办卡片必须同步处理');
          return result;
        }, { busyTimeoutMs:800 });
      } catch (error) {
        if (error.errcode === 5 || error.code === 'SQLITE_BUSY')
          return { toast:{ type:'warning', content:'系统繁忙，操作未完成，请稍后重试' } };
        if (!skipToken && error instanceof RequestError && error.status === 409)
          return { toast:{ type:'warning', content:error.message } };
        throw error;
      }
    }
    if (value?.action === 'redline-resolve') {
      const { alertId, expectedVersion, expectedEvidenceVersion, decision } = value;
      const eventId = header.event_id;
      const operatorOpenId = event.operator.open_id;
      if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(eventId) ||
          typeof operatorOpenId !== 'string' || !operatorOpenId.trim() || !/^om_[A-Za-z0-9_-]+$/.test(messageId || '') ||
          typeof alertId !== 'string' || !alertId.trim() || !REDLINE_ACTIONS.includes(decision) ||
          ![expectedVersion, expectedEvidenceVersion].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new RequestError(400, '红线卡片操作有误');
      }
      if (!onRedlineResolve || !processEvent) throw new RequestError(503, '红线卡片处置尚未配置');
      if (types.isAsyncFunction(onRedlineResolve)) throw new TypeError('红线卡片处置必须在事务中同步完成');
      const command = { tenantKey: tenant, appId: header.app_id, operatorOpenId, messageId,
        alertId, expectedVersion, expectedEvidenceVersion, decision, eventId };
      const actionHash = createHash('sha256').update(JSON.stringify([value.action, command])).digest('hex');
      return processEvent({ tenant, appId: header.app_id, eventId, actionHash, processedAt: new Date(now()).toISOString() }, () => {
        const result = onRedlineResolve(command);
        if (typeof result?.then === 'function') throw new TypeError('红线卡片处置必须在事务中同步完成');
        return { toast: { type: 'success', content: '已记录红线处置' } };
      });
    }
    if (['first-response', 'followup-response'].includes(value?.action)) {
      if (typeof value.customerId !== 'string' || !/^om_[A-Za-z0-9_-]+$/.test(messageId || '')) {
        throw new RequestError(400, '飞书卡片操作有误');
      }
      const eventId = header.event_id;
      if ((requireEventId || eventId !== undefined) && (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(eventId))) {
        throw new RequestError(400, '飞书卡片事件标识有误');
      }
      return { toast: { type: 'info', content: '响应考核已下线' } };
    }
    throw new RequestError(400, '飞书卡片操作有误');
  }

  const handler = async request => {
    if (request.method !== 'POST') throw new RequestError(405, '操作方式不支持');
    const cfg = readConfig().notify?.cardCallback;
    if (cfg?.enabled !== true) throw new RequestError(404, '找不到此操作');
    if (!cfg.encryptKey || !cfg.verificationToken || !appId()) throw new RequestError(503, '飞书卡片回调配置不完整');
    const raw = Buffer.from(await request.arrayBuffer());
    const stamp = request.headers.get('x-lark-request-timestamp') || '';
    const nonce = request.headers.get('x-lark-request-nonce') || '';
    const signature = request.headers.get('x-lark-signature');
    const verified = /^\d{10}$/.test(stamp) && Math.abs(now() - Number(stamp) * 1000) <= 300000 &&
      nonce && nonce.length <= 128 && sameSecret(signature, createHash('sha256')
        .update(stamp + nonce + cfg.encryptKey).update(raw).digest('hex'));
    if (signature && !verified) throw new RequestError(403, '飞书回调签名有误');
    let data, encrypted;
    try { ({ data, encrypted } = decode(raw, cfg.encryptKey)); }
    catch (error) {
      throw new RequestError(verified ? 400 : 403, verified ? '飞书回调内容有误' : '飞书回调身份有误', { cause: error });
    }
    if (data?.type === 'url_verification' && sameSecret(data.token, cfg.verificationToken) &&
        typeof data.challenge === 'string' && data.challenge.length <= 1024) {
      return Response.json({ challenge: data.challenge });
    }
    if (!verified) throw new RequestError(403, '飞书回调身份有误');
    return Response.json(await executeAction(data, { encrypted }));
  };
  handler.handleWs = data => executeAction(data, { skipToken: true });
  return handler;
}
