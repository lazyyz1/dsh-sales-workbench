import { shiftBusinessDate } from '../../sales-inbox/business-clock.mjs';
import { shanghaiDay } from './customer-logic.js';

export const followupKinds = Object.freeze({ call: '回电', paper: '发资料', message: '发消息', check: '核实' });
export const followupBuckets = Object.freeze({
  active: '我的待办', late: '尚未登记', soon: '近 60 分钟', later: '今天稍后', free: '未定时',
  review: '待确认', retry: '待重排', future: '以后', hold: '已暂停', done: '今日完成', conflict: '时间冲突',
});

export function followupQueuePath({ bucket = 'active', q, kind, cursor, wecomAccount }) {
  const params = new URLSearchParams({ bucket });
  if (q?.trim()) params.set('q', q.trim());
  if (kind) params.set('kind', kind);
  if (cursor) params.set('cursor', cursor);
  if (wecomAccount) params.set('wecomAccount', wecomAccount);
  return '/customers/followups?' + params;
}

export function followupTomorrow(task, now) {
  return {kind:task.kind, title:task.title, day:shiftBusinessDate(shanghaiDay(Date.parse(now)),1),
    start:task.start ?? null, end:task.end ?? null, leadMinutes:task.leadMinutes ?? null,
    ...(task.purchaseId !== undefined && {purchaseId:task.purchaseId}),
    ...(task.channel !== undefined && {channel:task.channel}),
    ...(task.actionType && {actionType:task.actionType}),
    ...(task.origin === 'evidence' && {reason:'销售一键顺延至明日跟进'})};
}

export function followupTime(item, now) {
  if (!item.day && !item.start) return '未定时';
  const day = item.day === shanghaiDay(Date.parse(now)) ? '今天' : item.day || '待定日期';
  return day + (item.start ? ' ' + item.start + (item.end ? '–' + item.end : '') : ' · 未定时');
}

export function followupDisplayTitle(task) {
  const kind = followupKinds[task.kind];
  const title = task.title?.trim() || '';
  if (!title) return kind;
  if (task.origin === 'legacy' || title.includes(kind) ||
    (task.kind === 'paper' && /^发送/.test(title)) || (task.kind === 'check' && /^核对/.test(title))) return title;
  return kind + ' · ' + title;
}

export function followupDisplayReason(task) {
  if (task.origin === 'legacy' || !task.reason) return '';
  if (task.state !== 'review' && task.origin === 'evidence' &&
    /待确认|待核对|请核对新时间|请核对原安排/.test(task.reason)) return '';
  return task.reason;
}

export function followupActions(task, { canEdit, restriction }, readOnly) {
  if (readOnly || canEdit !== true || task?.readOnly || task?.origin === 'legacy') return [];
  const blocked = (restriction && (restriction !== 'text' || task?.kind === 'call')) ||
    ['stop', 'wait', 'text', 'closed'].includes(task?.holdCode);
  if (!task) return !restriction || restriction === 'text' ? ['create'] : [];
  if (task.state === 'done' || task.state === 'cancel') return [];
  if (task.state === 'review') return blocked || task.holdCode ? ['ignore'] : ['accept', 'adjust', 'ignore'];
  if (task.state === 'hold') return blocked ? ['cancel'] : ['resume', 'cancel'];
  if (blocked) return ['cancel'];
  if (task.state === 'retry') return ['retry', 'cancel'];
  if (task.state !== 'open') return [];
  const outcomes = task.kind === 'call' ? ['miss', 'partial', 'talked'] : [task.kind === 'check' ? 'checked' : 'sent'];
  return [...outcomes, 'edit', 'pause', 'cancel'];
}

export function followupMutation(task, intent, fields, requestId) {
  const outcome = ['miss', 'partial', 'talked', 'sent', 'checked'].includes(intent);
  const action = outcome ? 'result' : intent === 'adjust' ? 'accept' : intent;
  return {
    action, requestId,
    ...(task && { id: task.id, version: task.version }),
    ...(outcome && { result: intent }),
    ...fields,
  };
}

export function followupPageMerge(current, page) {
  const items = new Map(current.map(item => [item.id, item]));
  for (const item of page) items.set(item.id, item);
  return [...items.values()];
}

// 个人队列和客户面板共用。已过期的响应不能覆盖后一次改期或切客后的内容。
export function followupReadScope(request, signal, denied) {
  let current;
  function cancel() {
    current?.abort();
    current = null;
  }
  signal.addEventListener('abort', cancel, { once: true });
  return {
    cancel,
    async read(path) {
      if (signal.aborted) return;
      cancel();
      const cycle = new AbortController();
      current = cycle;
      try {
        const data = await request(path, { signal: cycle.signal });
        if (cycle.signal.aborted) return;
        if (!Array.isArray(data?.items) || !Number.isFinite(Date.parse(data.serverNow))) return null;
        return data;
      } catch (error) {
        if (cycle.signal.aborted) return;
        if ([401, 403, 404, 405, 501].includes(error.status)) {
          if ([401, 403].includes(error.status)) denied?.();
          return null;
        }
        throw error;
      } finally {
        if (cycle === current) current = null;
      }
    },
  };
}

export function watchFollowups(signal, refresh) {
  let timer;
  function schedule(delay = 30000) {
    clearTimeout(timer);
    if (signal.aborted || document.visibilityState === 'hidden') return;
    timer = setTimeout(() => {
      schedule();
      refresh();
    }, delay);
  }
  function wake() { schedule(200); }
  window.addEventListener('focus', wake, { signal });
  window.addEventListener('online', wake, { signal });
  document.addEventListener('visibilitychange', wake, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  schedule();
  return data => {
    const until = Date.parse(data?.nextChangeAt) - Date.parse(data?.serverNow);
    schedule(until > 0 ? Math.max(1200, Math.min(30000, until + 250)) : 30000);
  };
}
