import { bucketLabels, bucketReasons, createCustomerList, filterParams, gradeMarks, gradeLabels, readFilters, stageLabels } from '../customer-logic.js';
import { avatarInitial, avatarTone, compactDate, gradeBadge, statusBadge } from '../customer-presentation.js';
import { actionButton, actionLink, choiceSelect, element, emptyState } from '../ui.js';
import { homePath } from '../router.js';

export function customerCard(card) {
  const link = element('a', undefined, 'customer-card');
  link.href = homePath + 'c/' + encodeURIComponent(card.id);
  const { bucket, reason, dueDate } = card.actionBucket;
  if (bucket === 'P0_URGENT') link.classList.add('awaiting-reply');
  const avatar = element('span', avatarInitial(card.name), 'customer-avatar');
  avatar.setAttribute('aria-hidden', 'true');
  avatar.dataset.tone = String(avatarTone(card.name));
  const body = element('div', undefined, 'customer-summary');
  const heading = element('div', undefined, 'card-heading');
  heading.append(element('strong', card.name || '未命名客户'), gradeBadge(card.grade?.grade), ...gradeMarks(card.grade).map(label => element('span', label, 'attention')),
    element('span', stageLabels[card.stage], 'stage-label'));
  const description = [bucketReasons[reason] || reason, card.nextStep?.trim()].filter(Boolean).join(' · ');
  body.append(heading, element('p', description, 'row-description'));
  const badges = element('div', undefined, 'badges');
  if (card.grade?.decayed) badges.append(element('span', '已降级'));
  if (card.contactRestricted) badges.append(element('span', '限制联系', 'attention'));
  if (card.gradeSuggestion || card.aiPendingSuggestion) badges.append(element('span', 'AI 建议待确认', 'attention'));
  // 只是提示：沟通中的重点客户 7 天没上传聊天截图，不拦截任何操作
  if (card.screenshotUpload?.suggested) badges.append(element('span', '建议上传截图'));
  if (badges.childElementCount) body.append(badges);
  const side = element('div', undefined, 'customer-aside');
  side.append(statusBadge(bucket));
  const date = compactDate(dueDate || card.nextFollowAt);
  if (date) side.append(element('small', '下次 ' + date));
  link.append(avatar, body, side);
  return link;
}

export function customersPage({ request, signal, show, logout }) {
  const main = emptyState('客户列表');
  main.className = 'crm-page';
  const tabs = element('nav', undefined, 'bucket-tabs');
  tabs.setAttribute('aria-label', '待办分组');
  const filters = readFilters(location.search);
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索客户称呼、企微名称或备注';
  search.setAttribute('aria-label', '搜索客户');
  search.value = filters.q;
  const panel = element('details', undefined, 'filter-panel');
  const summary = element('summary', '筛选', 'action');
  const stage = choiceSelect(stageLabels, filters.stage, '全部阶段');
  const grade = choiceSelect(gradeLabels, filters.grade, '全部评级');
  panel.append(summary);
  for (const [text, select] of [['阶段', stage], ['评级', grade]]) {
    const label = element('label', text);
    label.append(select);
    panel.append(label);
  }
  const refresh = actionButton('刷新', () => reset());
  // 朋友圈文案与客户无关，放在列表工具行，和筛选、刷新同级，一眼可见。
  const moments = actionLink('朋友圈文案', homePath + 'moments');
  const tools = element('div', undefined, 'list-tools');
  tools.append(panel, refresh, moments, logout);
  const results = element('section', undefined, 'results');
  results.setAttribute('aria-label', '客户列表');
  const tail = element('div', undefined, 'list-tail');
  const searchBox = element('div', undefined, 'search-box');
  searchBox.append(search);
  main.append(searchBox, tools, tabs, results, tail);

  let list, cycle, observer, debounce, scrollTimer, busy;
  let restoring = true;
  const saved = history.state?.customerList;
  history.scrollRestoration = 'manual';
  function remember() {
    if (!restoring && !signal.aborted) history.replaceState({ ...history.state, customerList: { y: window.scrollY, pages: list.pageCount } }, '');
  }
  function syncUrl() {
    const url = new URL(location.href);
    for (const key of ['bucket', 'stage', 'grade', 'q']) url.searchParams.delete(key);
    for (const [key, value] of filterParams(filters)) url.searchParams.set(key, value);
    history.replaceState(history.state, '', url);
  }
  window.addEventListener('scroll', () => {
    if (!scrollTimer && !restoring) scrollTimer = setTimeout(() => { scrollTimer = null; remember(); }, 500);
  }, { signal, passive: true });
  main.addEventListener('click', remember, { capture: true, signal });
  window.addEventListener('pagehide', remember, { signal, capture: true });
  signal.addEventListener('abort', () => {
    cycle?.abort();
    observer?.disconnect();
    clearTimeout(debounce);
    clearTimeout(scrollTimer);
  }, { once: true });

  function drawTabs(counts) {
    tabs.replaceChildren();
    for (const [key, label] of Object.entries(bucketLabels)) {
      const button = actionButton(label, () => { filters.bucket = key; reset(); });
      button.classList.add('filter-pill');
      button.append(element('span', counts?.[key] ?? '—'));
      button.setAttribute('aria-pressed', String(key === filters.bucket));
      tabs.append(button);
    }
  }
  function drawPage() {
    const { page } = list;
    drawTabs(page.counts);
    results.replaceChildren(...page.items.map(customerCard));
    if (!page.items.length) results.append(element('p', '当前分组没有符合条件的客户。', 'list-state'));
    tail.replaceChildren();
    observer?.disconnect();
    if (!page.nextCursor) return;
    const more = actionButton('加载更多', () => load(true));
    tail.append(more);
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting) && more.isConnected) load(true);
      });
      observer.observe(more);
    }
  }
  async function load(append, restore) {
    if (busy || signal.aborted) return;
    const current = cycle;
    busy = true;
    observer?.disconnect();
    if (append) tail.replaceChildren(element('p', '加载中…'));
    try {
      await (append && list.page ? list.more() : list.first());
      if (current.signal.aborted) return;
      Object.assign(filters, list.filters);
      syncUrl();
      // 只保存页数和位置，返回时重新验权读取，不把客户资料写进浏览器历史。
      while (restore?.y > 0 && list.pageCount < restore.pages && list.page.nextCursor) {
        await list.more();
        if (current.signal.aborted) return;
        if (list.pageCount === 1) break;
      }
      drawPage();
      if (restore) window.scrollTo(0, restore.y || 0);
      restoring = false;
      remember();
    } catch (error) {
      if (current.signal.aborted) return;
      if (!append) results.replaceChildren();
      tail.replaceChildren(element('p', error.message), actionButton('重试', () => load(append, restore)));
    } finally {
      if (!current.signal.aborted) busy = false;
    }
  }
  function reset(restore) {
    clearTimeout(debounce);
    observer?.disconnect();
    cycle?.abort();
    cycle = new AbortController();
    busy = false;
    filters.q = Array.from(search.value).slice(0, 40).join('');
    search.value = filters.q;
    filters.stage = stage.value;
    filters.grade = grade.value;
    summary.textContent = [stageLabels[filters.stage], gradeLabels[filters.grade]].filter(Boolean).join(' · ') || '筛选';
    list = createCustomerList(request, filters, cycle.signal);
    restoring = true;
    if (!restore) {
      window.scrollTo(0, 0);
      history.replaceState({ ...history.state, customerList: { y: 0, pages: 1 } }, '');
    }
    syncUrl();
    drawTabs();
    results.replaceChildren(element('div', '正在加载客户…', 'skeleton'));
    tail.replaceChildren();
    load(false, restore);
  }
  function refilter() {
    filters.bucket = '';
    reset();
  }
  function scheduleSearch(event) {
    clearTimeout(debounce);
    if (!event.isComposing) debounce = setTimeout(refilter, 300);
  }
  search.addEventListener('input', scheduleSearch);
  search.addEventListener('compositionend', scheduleSearch);
  for (const select of [stage, grade]) select.addEventListener('change', refilter);
  let touch;
  main.addEventListener('touchstart', event => {
    touch = window.scrollY <= 0 && event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  main.addEventListener('touchend', event => {
    const end = event.changedTouches[0];
    if (touch && end.clientY - touch.clientY > 80 && Math.abs(end.clientX - touch.clientX) < 50 && window.scrollY <= 0) reset();
    touch = null;
  }, { passive: true });
  // 朋友圈文案在列表工具行；红线处置（F9）在底栏。
  const redline = actionLink('红线处置', homePath + 'redline');
  redline.classList.add('nav-link');
  show(main, redline);
  reset(saved);
}
