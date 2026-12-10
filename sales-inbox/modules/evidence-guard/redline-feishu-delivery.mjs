import { createHash } from 'node:crypto';
import { REDLINE_ACTIONS } from '../shared/contracts.mjs';

const MESSAGE_ID_RE = /^om_[A-Za-z0-9_-]+$/;
const OPEN_ID_RE = /^ou_[A-Za-z0-9_-]+$/;

const ACTION_META = Object.freeze({
  confirm: { label: '确认违规', type: 'danger', statusLabel: '已确认违规' },
  remediate: { label: '已整改', type: 'primary', statusLabel: '已整改处理' },
  dismiss: { label: '误报驳回', type: 'default', statusLabel: '已驳回（误报）' },
});

const redactDigits = value => String(value ?? '').replace(/(?<!\d)\d(?:[ -]?\d){10,18}(?!\d)/g, match => {
  const digits = match.replace(/\D/g, '');
  return digits.slice(0, 3) + '****' + digits.slice(-4);
});
const safeScalar = (value, max = 160) => typeof value === 'string'
  ? redactDigits(value).replace(/[\r\n]+/g, ' ').trim().slice(0, max)
  : '';
// 不转义 '_'，兼容诸如 ou_manager 类的标识断言
const safeMd = (value, max = 160) => safeScalar(value, max).replace(/([\\*~[\]()<>])/g, '\\$1');

function idempotencyUuid(alertId, openId) {
  return createHash('sha256').update(JSON.stringify(['redline-alert', alertId, openId])).digest('hex').slice(0, 48);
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
  const reasonMd = safeMd(alert?.reason, 120) || '触发合规红线';
  const levelMd = safeMd(alert?.level, 16) || 'P0';
  const quoteRedactedMd = safeMd(alert?.quoteRedacted, 200) || '（已脱敏）';
  const ownerLabelMd = safeMd(alert?.ownerName || alert?.ownerId, 60) || '未分配';
  const customerLabelMd = safeMd(alert?.customerName || alert?.customerId, 80) || '未知客户';
  const createdAtMd = safeMd(alert?.createdAt, 40);
  const resolvedMeta = ACTION_META[alert?.resolvedAction];
  const isDone = Boolean(resolved || (alert?.status && alert.status !== 'open'));

  const lines = [
    `**风险级别**：${levelMd} · ${reasonMd}`,
    `**责任销售**：${ownerLabelMd}`,
    `**涉及客户**：${customerLabelMd}`,
    `**脱敏摘录**：${quoteRedactedMd}`,
  ];
  if (createdAtMd) lines.push(`**触发时间**：${createdAtMd}`);

  const elements = [{ tag: 'markdown', content: lines.join('\n') }];

  if (isDone) {
    const statusText = resolvedMeta?.statusLabel || '已处置';
    const resolverMd = safeMd(alert?.resolvedByName || alert?.resolvedBy, 60);
    const resolvedAtMd = safeMd(alert?.resolvedAt, 40);
    const summaryParts = [`**处置结果**：${statusText}`];
    if (resolverMd) summaryParts.push(`**处置人**：${resolverMd}`);
    if (resolvedAtMd) summaryParts.push(`**处置时间**：${resolvedAtMd}`);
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
 * 每位命中的审核人单独收卡。红线服务随告警提供同库回执，供重启后的补发复用。
 */
export function createRedlineFeishuDelivery({
  feishuApi, sendCard, patchCard, resolveReviewers, grayscaleOpenIds = [], enabled = true, logger = console,
} = {}) {
  const allowlist = [...new Set(
    (Array.isArray(grayscaleOpenIds) ? grayscaleOpenIds : [])
      .filter(id => typeof id === 'string' && OPEN_ID_RE.test(id.trim()))
      .map(id => id.trim()),
  )];
  if (allowlist.length > 5) {
    throw Object.assign(new RangeError('Redline Feishu allowlist supports at most five open_ids'), {
      code: 'REDLINE_GRAYSCALE_LIMIT',
    });
  }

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

  async function onAlert(alert, cardStore) {
    if (!enabled || !allowlist.length) {
      throw Object.assign(new Error('Redline Feishu delivery is disabled or grayscale allowlist is empty'), {
        code: 'REDLINE_DELIVERY_DISABLED',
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
    const card = buildRedlineCard(alert, { resolved: false });
    const receipts = cardStore?.list(alert.id) ?? [];
    const sent = new Set(receipts.map(row => row.openId));
    let firstMessageId = alert.cardMessageId || receipts[0]?.messageId;
    let firstError;
    for (const openId of matches) {
      if (sent.has(openId)) continue;
      try {
        const result = await dispatchCard({ openId, card, uuid: idempotencyUuid(alert.id, openId), alert });
        const rawId = typeof result === 'string' ? result : (result?.messageId ?? result?.data?.message_id);
        const messageId = typeof rawId === 'string' ? rawId.trim() : '';
        if (!MESSAGE_ID_RE.test(messageId)) {
          throw Object.assign(new Error('Feishu did not return a valid message_id'), { code: 'MISSING_MESSAGE_ID' });
        }
        const current = cardStore?.record(alert.id, openId, messageId);
        firstMessageId ||= current?.cardMessageId || messageId;
        // A reviewer can resolve the first card while another POST is in flight.
        if (current && current.status !== 'open') await patchResolved(messageId, buildRedlineCard(current, { resolved: true }), current);
      } catch (error) {
        firstError ??= error || new Error('Feishu redline delivery failed');
      }
    }
    if (firstError) throw firstError;
    return { messageId: firstMessageId };
  }

  async function patchResolved(messageId, card, alert) {
    try { await updateCard({ messageId, card, alert }); }
    catch (error) { logger.warn('[sales-inbox] 红线处置卡片更新失败', alert.id, messageId, error?.code ?? error?.name); }
  }

  async function onResolve(resolvedAlert, cards = []) {
    const ids = new Set([resolvedAlert?.cardMessageId, ...cards.map(card => card.messageId)]
      .filter(id => typeof id === 'string').map(id => id.trim()).filter(id => MESSAGE_ID_RE.test(id)));
    if (!ids.size) return null;
    const card = buildRedlineCard(resolvedAlert, { resolved: true });
    await Promise.all([...ids].map(id => patchResolved(id, card, resolvedAlert)));
    return { messageId: ids.values().next().value };
  }

  return {
    isEnabled: Boolean(enabled && allowlist.length),
    onAlert,
    onResolve,
  };
}
