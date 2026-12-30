import { followupBuckets, followupKinds, followupPageMerge, followupQueuePath, followupReadScope, followupTime, watchFollowups } from '../followups.js';
import { actionButton, choiceSelect, element, iconSvg } from '../ui.js';
import { homePath } from '../router.js';

export function followupQueue({ request, signal, pulseSlot, agenda, sync }) {
  let account = sync?.account || '';
  const root = element('section', undefined, 'fu-panel');
  root.hidden = true;
  const reads = followupReadScope(request, signal);
  const saved = !agenda && history.state?.followupQueue;
  let bucket = saved?.bucket || 'active';
  let expanded = Boolean(saved);
  let page = null, loading = false, unavailable = false, debounce, generation = 0, paged = false;
  const headline = element('button', undefined, 'fu-summary');
  headline.type = 'button';
  const dueBar = element('div', undefined, 'fu-reminder');
  dueBar.setAttribute('role', 'status');
  const attentionBar = element('div', undefined, 'fu-attention');
  const body = element('div', undefined, 'fu-queue');
  const tabs = element('div', undefined, 'fu-tabs');
  const search = element('input');
  search.type = 'search';
  search.maxLength = 40;
  search.placeholder = '查客户或计划';
  search.setAttribute('aria-label', '搜索我的计划');
  search.value = saved?.q || '';
  const kind = choiceSelect(followupKinds, saved?.kind || '', '全部类型');
  kind.setAttribute('aria-label', '任务类型');
  const filters = element('div', undefined, 'fu-filters');
  const rows = element('div');
  const status = element('div', undefined, 'fu-status');
  status.setAttribute('role', 'status');
  const more = actionButton('加载更多', () => load(true));
  const refresh = actionButton('刷新', () => load());
  filters.append(search, kind, refresh);
  body.append(tabs, filters, rows, status, more);
  root.append(headline, dueBar, attentionBar, body);
  function setOpen(next) {
    expanded = next;
    body.hidden = !next;
    headline.setAttribute('aria-expanded', String(next));
    attentionBar.hidden = next;
    if (!agenda && !next && history.state?.followupQueue) {
      const { followupQueue, ...rest } = history.state;
      history.replaceState(rest, '');
    }
  }
  setOpen(expanded);
  headline.addEventListener('click', () => {
    setOpen(!expanded);
    if (!expanded && (search.value || kind.value || bucket !== 'active')) {
      search.value = kind.value = '';
      bucket = 'active';
      void load();
    }
  });
  function customerLink(item, style) {
    const link = element('a', undefined, style);
    link.href = homePath + 'c/' + encodeURIComponent(item.customerId) + '?plan=' + encodeURIComponent(item.id);
    link.addEventListener('click', () => {
      if (!agenda && expanded) history.replaceState({ ...history.state, followupQueue: { bucket, q: search.value, kind: kind.value } }, '');
    });
    return link;
  }
  // 全量提醒由服务端跨分页计算，不能按当前筛选页的任务数推断。
  function drawReminder(due) {
    const first = due?.first;
    if (!first || !(due.count > 0)) {
      dueBar.replaceChildren();
      return;
    }
    const link = customerLink(first, 'fu-due');
    link.append(iconSvg('alert', 14), element('strong', '到点提醒 ' + due.count),
      element('span', (first.customerName || '客户') + ' · ' + first.title), iconSvg('arrowRight', 14));
    if (dueBar.textContent !== link.textContent || dueBar.firstElementChild?.href !== link.href) dueBar.replaceChildren(link);
  }
  function draw() {
    const counts = page.counts;
    scheduleRefresh(page);
    if (agenda && !kind.value && !search.value) agenda.update(page);
    if (sync && !kind.value && !search.value) sync.update?.(page);
    pulseSlot.hidden = true;
    root.hidden = false;
    const active = element('span', (kind.value || search.value ? '筛选后 ' : '待办 ') + counts.active + ' 件 · ' + counts.people + ' 人');
    const attention = counts.late ? '尚未登记 ' + counts.late : counts.soon ? '临近 ' + counts.soon : '完成 ' + counts.done;
    headline.replaceChildren(element('strong', '我的计划'), active,
      element('span', attention, counts.late ? 'fu-late' : 'fu-emphasis'), iconSvg('arrowRight', 14));
    attentionBar.replaceChildren();
    for (const key of ['review', 'retry', 'conflict']) {
      if (counts[key]) attentionBar.append(actionButton(followupBuckets[key] + ' ' + counts[key], () => {
        bucket = key;
        setOpen(true);
        void load();
      }));
    }
    const left = tabs.scrollLeft;
    tabs.replaceChildren();
    for (const [key, label] of Object.entries(followupBuckets)) {
      if (!Number.isFinite(counts[key])) continue;
      const button = actionButton(label + ' ' + counts[key], () => {
        bucket = key;
        void load();
      });
      button.setAttribute('aria-pressed', String(key === bucket));
      tabs.append(button);
    }
    tabs.scrollLeft = left;
    const selected = tabs.querySelector('[aria-pressed="true"]');
    if (selected && expanded) tabs.scrollLeft = Math.max(0, selected.offsetLeft - tabs.offsetLeft - 10);
    rows.replaceChildren();
    for (const item of page.items) {
      const link = customerLink(item, 'fu-row');
      const name = element('div', undefined, 'fu-label');
      name.append(element('strong', item.customerName || '未命名客户'), element('span', item.title));
      if (item.state === 'review' && item.quote) name.append(element('small','“' + item.quote.slice(0,60) + '”'));
      if (item.bucket === 'late') name.append(element('small','尚未登记，已处理可点开登记'));
      const time = element('div', undefined, 'fu-when');
      time.append(element('span', followupTime(item, page.serverNow), item.bucket === 'late' ? 'fu-late' : ''),
        element('small', followupKinds[item.kind] + (item.conflictCount > 1 ? ' · 时间冲突' : '')));
      if (agenda) {
        const slot = item.start && item.day === page.today?.day ? item.start : item.day === page.today?.day || !item.day ? '未定时' : followupTime(item, page.serverNow);
        const when = element('span', slot, item.bucket === 'late' ? 'fu-late' : 'fu-emphasis');
        when.classList.add('chat-slot');
        link.append(when, iconSvg(item.kind, 15), name, iconSvg('chev', 13));
      } else link.append(name, time);
      rows.append(link);
    }
    more.hidden = !page.nextCursor;
    const updated = new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    status.textContent = (page.items.length ? '' : '这个分组暂无计划 · ') + '计划更新 ' + updated;
  }
  async function load(append = false, background = false) {
    if (signal.aborted || unavailable || append && (!page?.nextCursor || loading)) return;
    const cycle = ++generation;
    clearTimeout(debounce);
    loading = true;
    more.disabled = true;
    if (!background) {
      root.setAttribute('aria-busy','true');
      if (!page) {
        root.hidden=false;
        headline.replaceChildren(element('i',undefined,'mobile-spinner'),element('span','正在读取我的计划…'));
        agenda?.loading?.();
      }
      status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span',append ? '正在加载更多计划…' : '正在更新…'));
    }
    const query = { bucket, wecomAccount:account, kind: kind.value, q: search.value, cursor: append ? page.nextCursor : '' };
    try {
      const data = await reads.read(followupQueuePath(query));
      if (data === undefined || cycle !== generation) return;
      if (!data?.counts) {
        unavailable = true;
        agenda?.update(null);
        root.hidden = true;
        pulseSlot.hidden = false;
        return;
      }
      drawReminder(data.due);
      // 翻到后续页时不因轮询跳回第一页。保留已展开列表，让用户选择何时重置分页。
      if (background && expanded && paged) {
        scheduleRefresh(data);
        status.replaceChildren(actionButton('重新载入最新计划', () => load()));
        return;
      }
      paged = append;
      page = { ...data, items: append ? followupPageMerge(page.items, data.items) : data.items };
      draw();
    } catch (error) {
      if (signal.aborted || cycle !== generation) return;
      if (append && error.code === 'CURSOR_INVALID') return load();
      if (!append && !background) {
        rows.replaceChildren();
        page = null;
        more.hidden = true;
      }
      root.hidden = false;
      dueBar.replaceChildren();
      agenda?.failed?.(()=>load());
      headline.replaceChildren(element('strong', '我的计划'), element('span', '暂未更新，点开重试'));
      status.replaceChildren(element('span', error.message || '计划读取失败'), actionButton('重试', () => load(append)));
    } finally {
      if (cycle === generation) {
        loading = false;
        root.setAttribute('aria-busy','false');
        more.disabled = false;
      }
    }
  }
  search.addEventListener('input', event => {
    clearTimeout(debounce);
    if (!event.isComposing) debounce = setTimeout(() => load(), 300);
  });
  signal.addEventListener('abort', () => clearTimeout(debounce), { once: true });
  kind.addEventListener('change', () => load());
  const scheduleRefresh = watchFollowups(signal, () => {
    if (!loading && !search.matches(':focus')) void load(false, true);
  });
  if (agenda) {
    setOpen(true);
    headline.hidden = true;
    agenda.open = key => {
      search.value = kind.value = '';
      bucket = key;
      void load();
    };
    agenda.refresh = () => load(false, true);
  }
  if (sync) sync.setAccount = next => {
    if (account === next) return;
    account = next;
    paged = false;
    void load();
  };
  void load();
  return root;
}
