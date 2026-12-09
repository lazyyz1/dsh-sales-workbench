import { createHash } from 'node:crypto';
import { REDLINE_ACTIONS } from '../shared/contracts.mjs';

const MESSAGE_ID_RE = /^om_[A-Za-z0-9_-]+$/;
const OPEN_ID_RE = /^ou_[A-Za-z0-9_-]+$/;

const ACTION_META = Object.freeze({
  confirm: { label: '确认违规', type: 'danger', statusLabel: '已确认违规' },
  remediate: { label: '已整改', type: 'primary', statusLabel: '已整改处理' },
  dismiss: { label: '误报驳回', type: 'default', statusLabel: '已驳回（误报）' },
});

const safeScalar = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function idempotencyUuid(alertId) {
  return createHash('sha256').update('redline-alert:' + String(alertId || '')).digest('hex').slice(0, 48);
}

/**
 * 构造红线告警飞书卡片（仅包含严格白名单字段，不含原始聊天原文、完整手机号或自由处置备注）。
 * @param {object} alert
 * @param {object} [options]
 * @param {boolean} [options.resolved]
 */
export function buildRedlineCard(alert, { resolved = false } = {}) {
  const level = safeScalar(alert?.level, 16) || 'P0';
  const reason = safeScalar(alert?.reason, 120) || '触发合规红线';
  const quoteRedacted = safeScalar(alert?.quoteRedacted, 200) || '（已脱敏）';
  const ownerLabel = safeScalar(alert?.ownerName || alert?.ownerId, 60) || '未分配';
  const customerLabel = safeScalar(alert?.customerName || alert?.customerId, 80) || '未知客户';
  const createdAt = safeScalar(alert?.createdAt, 40);
  const resolvedMeta = ACTION_META[alert?.resolvedAction];
  const isDone = Boolean(resolved || (alert?.status && alert.status !== 'open'));

  const lines = [
    `**风险级别**：${level} · ${reason}`,
    `**责任销售**：${ownerLabel}`,
    `**涉及客户**：${customerLabel}`,
    `**脱敏摘录**：${quoteRedacted}`,
  ];
  if (createdAt) lines.push(`**触发时间**：${createdAt}`);

  const elements = [{ tag: 'markdown', content: lines.join('\n') }];

  if (isDone) {
    const statusText = resolvedMeta?.statusLabel || '已处置';
    const resolver = safeScalar(alert?.resolvedByName || alert?.resolvedBy, 60);
    const resolvedAt = safeScalar(alert?.resolvedAt, 40);
    const summaryParts = [`**处置结果**：${statusText}`];
    if (resolver) summaryParts.push(`**处置人**：${resolver}`);
    if (resolvedAt) summaryParts.push(`**处置时间**：${resolvedAt}`);
    elements.push({ tag: 'markdown', content: summaryParts.join(' · ') });
  } else {
    const columns = REDLINE_ACTIONS.map(decision => {
      const meta = ACTION_META[decision] || { label: decision, type: 'default' };
      return {
        tag: 'column',
        width: 'weighted',
        weight: 1,
        elements: [{
          tag: 'button',
          text: { tag: 'plain_text', content: meta.label },
          type: meta.type,
          behaviors: [{
            type: 'callback',
            value: {
              action: 'redline-resolve',
              alertId: alert.id,
              expectedVersion: alert.version,
              expectedEvidenceVersion: alert.evidenceVersion,
              decision,
            },
          }],
        }],
      };
    });
    elements.push({ tag: 'column_set', flex_mode: 'none', background_style: 'default', columns });
  }

  return {
    schema: '2.0',
    header: {
      template: isDone ? (alert?.resolvedAction === 'dismiss' ? 'green' : 'grey') : (level === 'P0' ? 'red' : 'orange'),
      title: {
        tag: 'plain_text',
        content: isDone
          ? `红线告警已处置 · ${resolvedMeta?.statusLabel || '已完成'}`
          : `【${level} 红线告警】${reason}`,
      },
    },
    body: { elements },
  };
}

/**
 * 创建单主管灰度红线飞书投递与处置回刷适配器。
 * - 空白名单视为停用，调用发送时抛错拒发。
 * - 已启用但授权主管与灰度白名单未形成唯一命中时，拒发并抛错进入退避队列。
 * - 飞书返回无效 message_id 时绝不标记为已发送。
 */
export function createRedlineFeishuDelivery({
  feishuApi, sendCard, patchCard, resolveReviewers, grayscaleOpenIds = [], enabled = true,
} = {}) {
  const allowlist = [...new Set(
    (Array.isArray(grayscaleOpenIds) ? grayscaleOpenIds : [])
      .filter(id => typeof id === 'string' && OPEN_ID_RE.test(id.trim()))
      .map(id => id.trim()),
  )];

  const dispatchCard = sendCard || (async ({ openId, card, uuid }) => {
    if (!feishuApi?.authorized) throw new Error('Missing feishuApi.authorized');
    return feishuApi.authorized('/im/v1/messages?receive_id_type=open_id', {
      method: 'POST',
      payload: { receive_id: openId, msg_type: 'interactive', content: JSON.stringify(card), uuid },
    });
  });

  const updateCard = patchCard || (async ({ messageId, card }) => {
    if (!feishuApi?.authorized) throw new Error('Missing feishuApi.authorized');
    return feishuApi.authorized('/im/v1/messages/' + encodeURIComponent(messageId), {
      method: 'PATCH',
      payload: { content: JSON.stringify(card) },
    });
  });

  async function onAlert(alert) {
    if (!enabled || !allowlist.length) {
      throw Object.assign(new Error('Redline Feishu delivery is disabled or grayscale allowlist is empty'), {
        code: 'REDLINE_DELIVERY_DISABLED',
      });
    }
    if (allowlist.length !== 1) {
      throw Object.assign(new Error('Single-supervisor grayscale requires exactly one allowlisted open_id'), {
        code: 'REDLINE_GRAYSCALE_AMBIGUOUS_TARGET',
      });
    }
    if (!alert?.id || !Number.isSafeInteger(alert.version) || !Number.isSafeInteger(alert.evidenceVersion)) {
      throw Object.assign(new Error('Invalid redline alert payload'), { code: 'INVALID_ALERT' });
    }
    const candidates = await resolveReviewers?.(alert);
    const seen = new Set();
    const matches = [];
    for (const row of Array.isArray(candidates) ? candidates : []) {
      const openId = typeof row === 'string' ? row.trim() : row?.openId?.trim();
      if (!openId || !OPEN_ID_RE.test(openId) || !allowlist.includes(openId) || seen.has(openId)) continue;
      seen.add(openId);
      matches.push(openId);
    }
    if (!matches.length) {
      throw Object.assign(new Error('No authorized reviewer matched grayscale allowlist'), {
        code: 'REDLINE_GRAYSCALE_NO_TARGET',
      });
    }
    if (matches.length > 1) {
      throw Object.assign(new Error('Redline grayscale matched multiple targets'), {
        code: 'REDLINE_GRAYSCALE_AMBIGUOUS_TARGET',
      });
    }
    const targetOpenId = matches[0];
    const card = buildRedlineCard(alert, { resolved: false });
    const uuid = idempotencyUuid(alert.id);
    const result = await dispatchCard({ openId: targetOpenId, card, uuid, alert });
    const rawId = typeof result === 'string' ? result : (result?.messageId ?? result?.data?.message_id);
    const messageId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!MESSAGE_ID_RE.test(messageId)) {
      throw Object.assign(new Error('Feishu did not return a valid message_id'), {
        code: 'MISSING_MESSAGE_ID',
      });
    }
    return { messageId };
  }

  async function onResolve(resolvedAlert) {
    const messageId = typeof resolvedAlert?.cardMessageId === 'string' ? resolvedAlert.cardMessageId.trim() : '';
    if (!MESSAGE_ID_RE.test(messageId)) return null;
    const card = buildRedlineCard(resolvedAlert, { resolved: true });
    await updateCard({ messageId, card, alert: resolvedAlert });
    return { messageId };
  }

  return {
    isEnabled: Boolean(enabled && allowlist.length === 1),
    onAlert,
    onResolve,
  };
}
