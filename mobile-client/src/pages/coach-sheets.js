import { coachReplyHistory } from '../coach-screenshot-ocr.js';
import { businessTimestamp } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { streamRevocation } from '../errors.js';
import { actionButton, element, iconSvg } from '../ui.js';
import { chatSheet } from './chat-workspace.js';

function coachSheetCustomerTitle(item) {
  const name = item?.name || '未命名客户';
  const short = name.split(/\s+·\s+/u)[0];
  return item?.organization && !short.includes(item.organization) ? short + ' · ' + item.organization : name;
}

function coachHistoryTime(iso) {
  if (!iso) return '';
  return businessTimestamp(iso);
}

/**
 * 历史对话抽屉：支持分页加载、打开续聊、404 自动移除；
 * 当 lockCustomer 为 true 时仅列出当前客户的对话，禁止切客。
 */
export function openCoachHistorySheet({
  request,
  signal,
  currentCustomerId = null,
  activeConversationId = '',
  lockCustomer = false,
  onPick,
  onRevoked,
}) {
  const sheet = chatSheet('历史对话', signal, true);
  sheet.dialog.classList.add('mc-history-sheet');

  const sheetCtrl = new AbortController();
  const sheetSignal = sheetCtrl.signal;
  const onParentAbort = () => sheetCtrl.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  sheet.dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', onParentAbort);
    sheetCtrl.abort();
  }, { once: true });

  let filter = 'all';
  let items = [];
  let nextCursor = '';
  let loading = false;
  let loadingMore = false;
  let openingId = '';
  let errorText = '';
  let listCtrl = null;
  let openCtrl = null;

  const tabsWrap = element('div', undefined, 'mc-sheet-tabs');
  tabsWrap.setAttribute('role', 'group');
  tabsWrap.setAttribute('aria-label', '历史对话筛选');

  const errorBox = element('div', undefined, 'mc-sheet-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const content = element('div', undefined, 'mc-sheet-list-wrap');

  const showTabs = !lockCustomer;
  if (showTabs) sheet.body.append(tabsWrap);
  sheet.body.append(errorBox, content);

  function effectiveCustomerFilter() {
    return lockCustomer ? currentCustomerId || '' : '';
  }

  function renderTabs() {
    if (!showTabs) return;
    tabsWrap.replaceChildren();
    for (const [key, label] of [['all', '全部'], ['kb', '知识库问答'], ['reply', '聊单回复']]) {
      const btn = actionButton(label, () => {
        if (filter === key || openingId) return;
        filter = key;
        renderTabs();
        renderBody();
      });
      btn.classList.add('mc-sheet-tab');
      btn.setAttribute('aria-pressed', String(filter === key));
      tabsWrap.append(btn);
    }
  }

  function renderError() {
    errorBox.replaceChildren();
    if (!errorText) {
      errorBox.hidden = true;
      return;
    }
    errorBox.hidden = false;
    const retry = actionButton('重试', () => void loadFirst());
    retry.classList.add('quiet', 'mc-sheet-retry');
    errorBox.append(element('span', errorText), retry);
  }

  function renderBody() {
    renderError();
    content.replaceChildren();
    if (!errorText && loading) {
      const st = element('div', '正在读取历史对话…', 'mc-sheet-state');
      st.setAttribute('role', 'status');
      content.append(st);
      return;
    }
    const visible = items.filter(item => filter === 'all' || (coachReplyHistory(item) ? 'reply' : 'kb') === filter);
    if (!errorText && !loading && !visible.length) {
      const hint = nextCursor ? '已加载的对话中没有此分类，可继续加载。'
        : effectiveCustomerFilter() ? '这位客户还没有历史对话。' : '暂无此类历史对话。';
      content.append(element('div', hint, 'mc-sheet-state'));
    }
    if (visible.length) {
      const ul = element('ul', undefined, 'mc-history-list');
      for (const item of visible) {
        const li = element('li');
        const btn = element('button', undefined, 'mc-history-item');
        btn.type = 'button';
        btn.disabled = Boolean(openingId);
        if (item.conversationId === activeConversationId) btn.dataset.active = 'true';
        const title = element('span', item.title || '未命名对话', 'mc-history-title');
        const meta = element('span', undefined, 'mc-history-meta');
        const badge = element('span', coachReplyHistory(item) ? '聊单' : '知识库',
          'mc-history-tag' + (coachReplyHistory(item) ? ' is-customer' : ''));
        const time = element('small', openingId === item.conversationId ? '正在打开…' : coachHistoryTime(item.updatedAt));
        meta.append(badge);
        if (coachReplyHistory(item)) meta.append(element('span', item.customerName || '未绑客户', 'mc-history-name'));
        meta.append(time);
        btn.append(title, meta);
        btn.addEventListener('click', () => void openConversation(item));
        li.append(btn);
        ul.append(li);
      }
      content.append(ul);
    }
    if (nextCursor && !errorText) {
      const foot = element('div', undefined, 'mc-sheet-foot');
      const moreBtn = actionButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore());
      moreBtn.disabled = loadingMore || loading;
      foot.append(moreBtn);
      content.append(foot);
    }
  }

  async function loadFirst() {
    listCtrl?.abort();
    const ctrl = new AbortController();
    listCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loading = true;
    loadingMore = false;
    errorText = '';
    renderBody();
    try {
      const params = new URLSearchParams({ limit: '20' });
      const cid = effectiveCustomerFilter();
      if (cid) params.set('customerId', cid);
      const res = await request('/coach/conversations?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      items = Array.isArray(res?.items) ? res.items : [];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      items = [];
      nextCursor = '';
      errorText = failure?.message || '读取历史对话失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (listCtrl === ctrl) listCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loading = false;
        renderBody();
      }
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore || loading || sheetSignal.aborted) return;
    listCtrl?.abort();
    const ctrl = new AbortController();
    listCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loadingMore = true;
    renderBody();
    try {
      const params = new URLSearchParams({ limit: '20', cursor: nextCursor });
      const cid = effectiveCustomerFilter();
      if (cid) params.set('customerId', cid);
      const res = await request('/coach/conversations?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      const extra = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(items.map(x => x.conversationId));
      items = [...items, ...extra.filter(x => x?.conversationId && !seen.has(x.conversationId))];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      errorText = failure?.message || '加载更多失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (listCtrl === ctrl) listCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loadingMore = false;
        renderBody();
      }
    }
  }

  async function openConversation(item) {
    if (!item?.conversationId || openingId || sheetSignal.aborted) return;
    openCtrl?.abort();
    const ctrl = new AbortController();
    openCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    openingId = item.conversationId;
    errorText = '';
    renderBody();
    try {
      const data = await request('/coach/conversations/' + encodeURIComponent(item.conversationId), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (data?.conversationId !== item.conversationId || coachReplyHistory(data) !== coachReplyHistory(item) || (data.customerId || null) !== (item.customerId || null) ||
          lockCustomer && (data.customerId || null) !== (currentCustomerId || null)) {
        errorText = '历史对话与所选客户或模式不一致，请重新读取。';
        return;
      }
      sheet.close();
      onPick?.(data);
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      if (failure?.status === 404) {
        items = items.filter(row => row.conversationId !== item.conversationId);
        errorText = '该对话不存在或已无权查看。';
      } else {
        errorText = failure?.message || '打开对话失败，请重试。';
      }
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (openCtrl === ctrl) openCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        openingId = '';
        renderBody();
      }
    }
  }

  renderTabs();
  sheet.open();
  void loadFirst();
  return sheet;
}

/**
 * 可搜索的客户选择器（仅用于通用入口 /sales/m/coach）：
 * 查询 /customers?scope=mine&planBucket=all&archived=1&q=，支持分页与键盘操作。
 */
export function openCoachCustomerPicker({
  request,
  signal,
  currentId = '',
  hasConversation = false,
  onSelect,
  onClear,
  onRevoked,
}) {
  const sheet = chatSheet('选择客户', signal);
  sheet.dialog.classList.add('mc-picker-sheet');

  const sheetCtrl = new AbortController();
  const sheetSignal = sheetCtrl.signal;
  const onParentAbort = () => sheetCtrl.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  sheet.dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', onParentAbort);
    sheetCtrl.abort();
    clearTimeout(debounceTimer);
  }, { once: true });

  let query = '';
  let items = [];
  let nextCursor = '';
  let asOf = '';
  let loading = false;
  let loadingMore = false;
  let errorText = '';
  let activeIdx = 0;
  let composing = false;
  let debounceTimer = null;
  let reqCtrl = null;

  const hint = element('p', hasConversation
    ? '切换客户会开始新对话，原对话可在「历史对话」中查看。'
    : '选择客户后将结合客户画像与聊天记录回答；更换客户会开始新对话。', 'mc-picker-hint');

  const searchWrap = element('label', undefined, 'mc-picker-search');
  const searchInput = element('input');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索客户姓名或机构…';
  searchInput.setAttribute('aria-label', '搜索我的客户');
  searchWrap.append(iconSvg('search', 15), searchInput);

  const clearBtn = currentId ? actionButton('', () => {
    sheet.close();
    onClear?.();
  }) : null;
  if (clearBtn) {
    clearBtn.classList.add('mc-picker-clear');
    clearBtn.append(element('span', '切到「业务知识库问答」'));
  }

  const errorBox = element('div', undefined, 'mc-sheet-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const listWrap = element('div', undefined, 'mc-sheet-list-wrap');

  sheet.body.append(hint, searchWrap, ...(clearBtn ? [clearBtn] : []), errorBox, listWrap);

  function render() {
    errorBox.replaceChildren();
    if (errorText) {
      errorBox.hidden = false;
      const retry = actionButton('重试', () => void loadFirst());
      retry.classList.add('quiet', 'mc-sheet-retry');
      errorBox.append(element('span', errorText), retry);
    } else {
      errorBox.hidden = true;
    }
    listWrap.replaceChildren();
    if (errorText) return;
    if (loading) {
      const st = element('div', '正在查找客户…', 'mc-sheet-state');
      st.setAttribute('role', 'status');
      listWrap.append(st);
      return;
    }
    if (!items.length) {
      listWrap.append(element('div', query.trim() ? '没有找到匹配的客户，这里只列已生成档案的客户。' : '还没有已生成档案的客户。上传聊天截图、录音或写跟进记录，生成档案后会显示在这里。', 'mc-sheet-state'));
      return;
    }
    const safeIdx = Math.min(activeIdx, items.length - 1);
    const ul = element('ul', undefined, 'mc-picker-list');
    ul.setAttribute('role', 'listbox');
    ul.setAttribute('aria-label', '我的客户');
    items.forEach((item, idx) => {
      const li = element('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(item.id === currentId));
      const btn = element('button', undefined, 'mc-picker-item');
      btn.type = 'button';
      if (idx === safeIdx) btn.dataset.active = 'true';
      if (item.id === currentId) btn.dataset.selected = 'true';
      const nameSpan = element('span', coachSheetCustomerTitle(item), 'mc-picker-name');
      const badges = element('span', undefined, 'mc-picker-badges');
      if (item.contactRestricted) badges.append(element('span', '勿扰', 'mc-pill-warn'));
      if (item.grade?.grade) badges.append(gradeBadge(item.grade.grade));
      if (item.id === currentId) badges.append(element('span', '当前', 'mc-pill-blue'));
      btn.append(nameSpan, badges);
      btn.addEventListener('click', () => {
        sheet.close();
        onSelect?.(item);
      });
      li.append(btn);
      ul.append(li);
    });
    listWrap.append(ul);
    if (nextCursor) {
      const foot = element('div', undefined, 'mc-sheet-foot');
      const more = actionButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore());
      more.disabled = loadingMore || loading;
      foot.append(more);
      listWrap.append(foot);
    }
  }

  async function loadFirst() {
    reqCtrl?.abort();
    const ctrl = new AbortController();
    reqCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loading = true;
    loadingMore = false;
    errorText = '';
    render();
    try {
      const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', archived: '1', q: query.trim() });
      const res = await request('/customers?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      items = Array.isArray(res?.items) ? res.items : [];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
      asOf = typeof res?.asOf === 'string' ? res.asOf : '';
      activeIdx = 0;
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      items = [];
      nextCursor = '';
      errorText = failure?.message || '读取客户列表失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (reqCtrl === ctrl) reqCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loading = false;
        render();
      }
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore || loading || sheetSignal.aborted) return;
    reqCtrl?.abort();
    const ctrl = new AbortController();
    reqCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loadingMore = true;
    render();
    try {
      const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', archived: '1', q: query.trim(), cursor: nextCursor });
      if (asOf) params.set('asOf', asOf);
      const res = await request('/customers?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      const extra = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(items.map(x => x.id));
      items = [...items, ...extra.filter(x => x?.id && !seen.has(x.id))];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
      if (typeof res?.asOf === 'string') asOf = res.asOf;
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      errorText = failure?.message || '加载更多失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (reqCtrl === ctrl) reqCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loadingMore = false;
        render();
      }
    }
  }

  function scheduleSearch() {
    clearTimeout(debounceTimer);
    if (composing) return;
    query = searchInput.value;
    debounceTimer = setTimeout(() => { void loadFirst(); }, 180);
  }

  searchInput.addEventListener('compositionstart', () => { composing = true; });
  searchInput.addEventListener('compositionend', () => { composing = false; scheduleSearch(); });
  searchInput.addEventListener('input', scheduleSearch);
  searchInput.addEventListener('keydown', event => {
    if (!items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activeIdx = (activeIdx + 1) % items.length;
      render();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      activeIdx = (activeIdx - 1 + items.length) % items.length;
      render();
    } else if (event.key === 'Enter' && !composing && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      const pick = items[Math.min(activeIdx, items.length - 1)];
      if (pick) {
        sheet.close();
        onSelect?.(pick);
      }
    }
  });

  sheet.open();
  searchInput.focus?.();
  void loadFirst();
  return sheet;
}
