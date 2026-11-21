import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export const wecomTestGroup = process.env.DSH_SALES_FEISHU_TEST_GROUP || '';
const intervalMs = 8000;
const retryDelayMs = 60000;
// Feishu's message idempotency window is one hour. Leave a margin for transport time.
const retryWindowMs = 55 * 60000;
const singaporeTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Singapore', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const plain = value => String(value ?? '').replace(/[<>\r\n]/g, ' ').trim().slice(0, 90);

export function formatNewWeComNotice(lead, recordUrl) {
  return [
    '<at user_id="all"></at>',
    '企微新增好友',
    '加微时间　' + singaporeTime.format(new Date(lead.enteredAt)) + '（新加坡时间）',
    '接待账号　' + plain(lead.owner.name),
    '客户称呼　' + plain(lead.name),
    '添加方式　' + plain(lead.source),
    '查看客资　' + recordUrl,
  ].join('\n');
}

export function createWeComTestNotices({ file, loadLeads, findRecordUrl, sendMessage, now = Date.now,
  onError = () => {} }) {
  let running = false;
  const load = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const iso = time => new Date(time).toISOString();

  function save(state) {
    const temporary = file + '.tmp';
    writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8');
    renameSync(temporary, file);
  }

  function put(id, entry) {
    const state = load();
    if (!state || state.entries[id]?.status === 'sent') return false;
    state.entries[id] = entry;
    save(state);
    return true;
  }

  async function deliver(lead) {
    const start = now();
    let entry = load()?.entries[lead.id];
    if (entry?.status === 'sent' || entry?.status === 'needs-review') return;
    if (entry && start - Date.parse(entry.firstAttemptAt) >= retryWindowMs) {
      const { text: _, ...summary } = entry;
      put(lead.id, { ...summary, status: 'needs-review', flaggedAt: iso(start) });
      return;
    }
    if (entry && Date.parse(entry.nextAttemptAt) > start) return;
    if (!entry) {
      const url = await findRecordUrl(lead.id);
      const latest = load();
      if (!url || !latest || latest.entries[lead.id]) return;
      const key = createHash('sha256').update(wecomTestGroup + '|' + lead.id).digest('hex').slice(0, 32);
      entry = { status: 'sending', idempotencyKey: '3083-' + key, firstAttemptAt: iso(now()),
        text: formatNewWeComNotice(lead, url), attempts: 0 };
    }
    const attempt = { ...entry, attempts: entry.attempts + 1, nextAttemptAt: iso(now() + retryDelayMs) };
    if (!put(lead.id, attempt)) return;
    try {
      const messageId = await sendMessage({
        chatId: wecomTestGroup, text: attempt.text, idempotencyKey: attempt.idempotencyKey,
      });
      if (!messageId) throw new Error('飞书发送结果未确认');
      const { text: _, nextAttemptAt: _next, ...summary } = attempt;
      put(lead.id, { ...summary, status: 'sent', messageId, sentAt: iso(now()) });
    } catch (error) {
      onError(error);
    }
  }

  async function run() {
    if (running) return;
    running = true;
    try {
      const state = load();
      if (!state) return;
      const cutoff = Date.parse(state.enabledAt);
      if (!Number.isFinite(cutoff) || !Array.isArray(state.excludedLeadIds) || !state.entries ||
          state.destination !== wecomTestGroup) {
        throw new Error('企微测试群通知配置无效');
      }
      if (now() < cutoff) return;
      if (!state.readyAt) save({ ...state, readyAt: iso(now()) });
      const excluded = new Set(state.excludedLeadIds);
      for (const lead of loadLeads()) {
        if (!lead.wecom || !/^WECOM-[a-f0-9]{24}$/.test(lead.id) || excluded.has(lead.id) ||
            !(Date.parse(lead.enteredAt) >= cutoff) || !lead.owner?.name || lead.feishuSync !== '已同步') continue;
        try {
          await deliver(lead);
        } catch (error) {
          onError(error);
        }
      }
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  }

  return {
    run,
    start() {
      const timer = setInterval(() => void run(), intervalMs);
      timer.unref();
      void run();
      return () => clearInterval(timer);
    },
  };
}
