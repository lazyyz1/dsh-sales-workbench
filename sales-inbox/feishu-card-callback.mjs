import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { types } from 'node:util';
import { RequestError } from './core/request-error.mjs';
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
  if (!body.encrypt) return body;
  const encrypted = Buffer.from(body.encrypt, 'base64');
  const secret = createHash('sha256').update(key).digest();
  const cipher = createDecipheriv('aes-256-cbc', secret, encrypted.subarray(0, 16));
  return JSON.parse(Buffer.concat([cipher.update(encrypted.subarray(16)), cipher.final()]).toString('utf8'));
}

export function createFeishuCardCallback({ readConfig, appId, companyIdentity, directory, receiptFor, confirm, confirmFollowup, onRedlineResolve, cardFor, processEvent, requireEventId = Boolean(processEvent), now = Date.now }) {
  function executeAction(data, { skipToken = false } = {}) {
    const { header, event, schema } = data || {};
    const tenant = companyIdentity()?.tenantKey;
    const cfg = readConfig().notify?.cardCallback;
    if (!tenant || schema !== '2.0' || header?.app_id !== appId() ||
        header?.tenant_key !== tenant || event?.operator?.tenant_key !== tenant ||
        (!skipToken && !sameSecret(header?.token, cfg?.verificationToken))) throw new RequestError(403, '飞书回调身份有误');
    if (header.event_type !== 'card.action.trigger') throw new RequestError(400, '飞书卡片事件有误');
    const value = event.action?.value;
    const messageId = event.context?.open_message_id;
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
    const isFollowup = value?.action === 'followup-response';
    if (!['first-response', 'followup-response'].includes(value?.action) || typeof value.customerId !== 'string' ||
        !/^om_[A-Za-z0-9_-]+$/.test(messageId || '')) throw new RequestError(400, '飞书卡片操作有误');
    const { open_id, union_id, user_id } = event.operator;
    const eventId = header.event_id;
    if ((requireEventId || eventId !== undefined) && (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(eventId))) {
      throw new RequestError(400, '飞书卡片事件标识有误');
    }
    const process = () => {
      const receipt = receiptFor(messageId);
      const allowedTypes = isFollowup
        ? ['followup-response-30', 'followup-response-60']
        : ['assigned', 'first-response-5', 'first-response-15', 'first-response-30'];
      if (receipt?.lead !== value.customerId || receipt?.card_app !== header.app_id ||
          !allowedTypes.includes(receipt.type)) {
        throw new RequestError(403, '飞书卡片与客户记录不匹配');
      }
      const person = directory?.resolvePerson({ feishuOpenId: open_id, feishuAppId: header.app_id, feishuTenant: tenant }) ||
        directory?.resolvePerson({ feishuUnionId: union_id, feishuTenant: tenant }) ||
        directory?.resolvePerson({ feishuUserId: user_id, feishuTenant: tenant });
      const expectedOwner = receipt.owner_id || receipt.recipient;
      if (person?.status !== 'active' || !person.wecom_user_id || person.id !== expectedOwner) {
        throw new RequestError(403, '请使用当前负责人的飞书账号操作');
      }
      const response = isFollowup
        ? (() => {
          if (!confirmFollowup || !receipt.batch || !Number.isFinite(Date.parse(receipt.round_since))) {
            throw new RequestError(409, '该跟进轮次暂不支持直接确认，请打开工作台处理');
          }
          return confirmFollowup(value.customerId, person.id, receipt.batch, { expectedSince: receipt.round_since });
        })()
        : confirm(value.customerId, person.id, { fastClick: true,
          ...(receipt.type === 'assigned' ? { intakeOnly: true } : { batch: receipt.batch }) });
      const card = cardFor?.(receipt, response);
      return { toast: { type: 'success', content: isFollowup ? '已记录跟进回复' : '已记录首响' }, ...(card && { card: { type: 'raw', data: card } }) };
    };
    const actionHash = createHash('sha256').update(JSON.stringify([
      value.action, value.customerId, messageId, open_id, union_id, user_id,
    ])).digest('hex');
    return processEvent ? processEvent({
      tenant, appId: header.app_id, eventId: eventId ?? 'legacy:' + actionHash, actionHash, processedAt: new Date(now()).toISOString(),
    }, process) : process();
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
    let data;
    try { data = decode(raw, cfg.encryptKey); }
    catch (error) {
      throw new RequestError(verified ? 400 : 403, verified ? '飞书回调内容有误' : '飞书回调身份有误', { cause: error });
    }
    if (data?.type === 'url_verification' && sameSecret(data.token, cfg.verificationToken) &&
        typeof data.challenge === 'string' && data.challenge.length <= 1024) {
      return Response.json({ challenge: data.challenge });
    }
    if (!verified) throw new RequestError(403, '飞书回调身份有误');
    return Response.json(executeAction(data));
  };
  handler.handleWs = data => executeAction(data, { skipToken: true });
  return handler;
}
