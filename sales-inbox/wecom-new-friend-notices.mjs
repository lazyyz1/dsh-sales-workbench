import { createHash } from 'node:crypto';
import { validChatId } from './feishu-notify.mjs';
import { isWeComCustomerId } from './wecom-leads.mjs';

export const newFriendNoticeLedger = 'wecom-new-friend-notices';
const retryDelay = 60000;
// Feishu's send idempotency window is one hour.
const retryWindow = 55 * 60000;
const closed = status => ['existing', 'sent', 'needs-review'].includes(status);
const businessTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const plain = value => String(value ?? '').replace(/[<>\r\n]/g, ' ').trim().slice(0, 90);

export const newFriendNoticeKey = (chatId, customerId) =>
  '3083-' + createHash('sha256').update(chatId + '|' + customerId).digest('hex').slice(0, 32);

export function newFriendRecordLink(receipt, baseUrl, table) {
  if (!table || !/^rec[A-Za-z0-9_]+$/.test(receipt?.recordId || '')) return '';
  const base = URL.parse(baseUrl || '');
  const record = URL.parse(receipt.url || '');
  if (!base || !record || record.protocol !== 'https:' || record.username || record.password ||
    record.origin !== base.origin || record.pathname !== base.pathname ||
    record.searchParams.get('table') !== table || record.searchParams.get('record') !== receipt.recordId) return '';
  return record.href;
}

/**
 * 新客群提醒的开关与起算时间。
 * 本机「客户档案原表」模式沿用已保存的新客群设置；云端（显式 feishuTargets）没有原表，
 * 配了新客群就开启，从第一次看到这个群起算，避免把历史客户补发一遍。
 */
export function newFriendReminder({ original, cloud, chatId, stored, routed, linesSince, groupSince }) {
  if (original) return stored?.enabled === true ? stored : { enabled: routed, enabledAt: linesSince };
  if (!cloud || (!validChatId(chatId) && !routed)) return null;
  return { enabled: true, enabledAt: validChatId(chatId) ? groupSince(chatId) : linesSince };
}

function formatNotice(lead, url) {
  return [
    '<at user_id="all"></at>',
    '企微新增好友',
    '加微时间　' + businessTime.format(new Date(lead.enteredAt)) + '（业务时间）',
    '接待账号　' + plain(lead.wecom.memberName || lead.owner.name),
    '客户称呼　' + plain(lead.name),
    '添加方式　' + plain(lead.source),
    '查看客资　' + url,
  ].join('\n');
}

export function createNewFriendNotices({ storage, readConfig, loadLeads, recordLink, send, isManagedByIntakeMaster = () => false, route = () => '', ownerEligible = () => true,
  readExternalNoticeReceipt = () => null, now = Date.now, onError = () => {} }) {
  const records = storage.doc(newFriendNoticeLedger);
  let running = false;

  function config() {
    const value = readConfig();
    const cutoff = Date.parse(value?.enabledAt);
    // routed：配了 B/C 业务线群时，没有默认群也照样发，按销售所属业务线选群
    const routed = value?.routed === true;
    return value?.enabled === true && (validChatId(value.chatId) || routed) && Number.isFinite(cutoff)
      ? { chatId: validChatId(value.chatId) ? value.chatId : '', chatName: plain(value.chatName), cutoff, targetKey: value.targetKey } : null;
  }

  function eligible(lead, cutoff) {
    const imported = (lead.events || []).find(event => event.type === 'import' && event.wecomNotice?.type === 'assigned');
    return isWeComCustomerId(lead.id) && Boolean(lead.wecom?.externalId) && !lead.wecom.local &&
      !lead.wecom.backfill && !lead.wecom.removed && Boolean(lead.owner?.name) &&
      lead.feishuSync === '已同步' && Date.parse(lead.enteredAt) >= cutoff && Date.parse(imported?.at) >= cutoff;
  }

  function claim(lead, chatId, url, active) {
    return storage.transaction(() => {
      if (isManagedByIntakeMaster(lead, { ...active, chatId })) return null;
      let previous = records.get(lead.id);
      if (closed(previous?.status)) return null;
      const at = now();
      const external = readExternalNoticeReceipt(lead, chatId);
      if (external && ['sent', 'needs-review'].includes(external.status)) {
        const { text: _, ...summary } = external;
        records.set(lead.id, { ...summary, chatId });
        return null;
      }
      if (external && ['sending', 'pending'].includes(external.status) &&
          (!previous || previous.idempotencyKey === external.idempotencyKey)) {
        const leaseUntil = external.status === 'sending' ? external.nextAttemptAt : 0;
        previous = { ...external, ...previous, chatId, text: previous?.text || external.text,
          firstAttemptAt: previous?.firstAttemptAt ?? external.firstAttemptAt,
          attempts: Math.max(previous?.attempts || 0, external.attempts || 0),
          nextAttemptAt: Math.max(previous?.nextAttemptAt || 0, leaseUntil || 0) };
        if (previous.firstAttemptAt != null) records.set(lead.id, previous);
      }
      if (previous && (previous.chatId !== chatId || (previous.firstAttemptAt != null && at - previous.firstAttemptAt >= retryWindow))) {
        const { text: _, ...summary } = previous;
        records.set(lead.id, { ...summary, status: 'needs-review' });
        return null;
      }
      if (!url || previous?.nextAttemptAt > at) return null;
      const attempt = { chatId, idempotencyKey: newFriendNoticeKey(chatId, lead.id), ...previous, firstAttemptAt: previous?.firstAttemptAt ?? at,
        text: previous?.text || formatNotice(lead, url),
        status: 'sending', nextAttemptAt: at + retryDelay, attempts: (previous?.attempts || 0) + 1 };
      records.set(lead.id, attempt);
      return attempt;
    });
  }

  async function deliver(lead, chatId, url, active) {
    const attempt = claim(lead, chatId, url, active);
    if (!attempt) return;
    try {
      const messageId = await send({ chatId, text: attempt.text, idempotencyKey: attempt.idempotencyKey });
      if (!/^om_[A-Za-z0-9_-]+$/.test(messageId || '')) throw new Error('飞书未确认群消息');
      storage.transaction(() => {
        const current = records.get(lead.id);
        if (current?.idempotencyKey !== attempt.idempotencyKey || current.status === 'sent') return;
        const { text: _, nextAttemptAt: _next, ...summary } = current;
        records.set(lead.id, { ...summary, status: 'sent', messageId, sentAt: now() });
      });
    } catch (error) { onError(error); }
  }

  async function tick(stopped = () => false) {
    const active = config();
    if (!active || running || stopped()) return;
    running = true;
    try {
      for (const lead of [...loadLeads()].sort((a, b) => Date.parse(a.enteredAt) - Date.parse(b.enteredAt))) {
        const current = config();
        if (stopped() || !current || current.chatId !== active.chatId ||
            current.cutoff !== active.cutoff || current.targetKey !== active.targetKey) break;
        if (!eligible(lead, active.cutoff) || closed(records.get(lead.id)?.status) || !ownerEligible(lead)) continue;
        const lineChat = route(lead);
        const chatId = validChatId(lineChat) ? lineChat : active.chatId;
        if (!validChatId(chatId) || isManagedByIntakeMaster(lead, { ...active, chatId })) continue;
        const url = recordLink(lead.id);
        await deliver(lead, chatId, url, active);
      }
    } finally { running = false; }
  }

  function status() {
    const active = config();
    if (!active) return { enabled: false };
    const rows = Array.from(records.entries(), ([, row]) => row);
    return { enabled: true, chatName: active.chatName, since: active.cutoff,
      sent: rows.filter(row => row.status === 'sent' && row.sentAt >= active.cutoff).length,
      awaitingReceipt: rows.filter(row => row.status === 'sending').length };
  }

  return { enabled: () => Boolean(config()), tick, status };
}
