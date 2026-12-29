import { callPendingList, openPendingCall } from '../call-timeline.js';
import { customerPlanLabels, bucketLabels, bucketReasons, createCustomerList, extractTagGroups, filterParams, gradeLabels, lastUploadHint, readFilters, stageLabels } from '../customer-logic.js';
import { avatarInitial, avatarTone, compactDate, gradeBadge, statusBadge } from '../customer-presentation.js';
import { actionButton, actionLink, bossBottomDock, choiceSelect, element, emptyState, iconSvg, readOnlyBanner, toast } from '../ui.js';
import { customerEditor } from './customer-forms.js';
import { directiveEntry } from './directives.js';
import { followupKinds } from '../followups.js';
import { followupQueue } from './followup-queue.js';
import { authStart, homePath, returnPath } from '../router.js';
import { shotJobs, shotProgressText } from '../shot-jobs.js';

export function mobilePlanLine(card) {
  const first = card.planSummary?.first;
  const actions = card.planSummary?.actions || [];
  const group = card.planBucket;
  if (card.contactRestricted || group === 'stop') return { status:'勿扰',description:'暂停主动联系',tone:'' };
  if (card.planRestriction === 'closed') return { status:'已结案',description:stageLabels[card.stage] || '已结案',tone:'' };
  const known = first && ['review','retry','hold'].includes(first.state);
  const status = known ? { review:'待确认',retry:'待重排',hold:'已暂停' }[first.state] :
    group === 'done' ? '已完成' : group === 'late' ? '逾期' + (first?.start ? ' ' + first.start : '') :
    group === 'today' ? first?.start || '未定时' : group === 'wait' ? compactDate(first?.day) || '等待' : '未安排';
  const steps = actions.map(item => item.state === 'done' ? (item.kind === 'paper' ? '已发资料' : '已完成') :
    item.state === 'retry' ? '待重排' : item.title || followupKinds[item.kind]);
  const description = steps.join(' → ') || (group === 'done' ? '任务已完成' : card.nextStep || '暂无安排');
  return { status,description,tone:group === 'late' ? 'danger' : known ? 'warn' : group === 'today' ? 'today' : group === 'done' ? 'done' : '' };
}

export function customerCard(card) {
  const link = element('a', undefined, 'customer-card');
  link.href = homePath + 'c/' + encodeURIComponent(card.id);
  link.dataset.customerId = card.id;
  const { bucket, reason, dueDate } = card.actionBucket;
  const plan = card.planSummary && mobilePlanLine(card);
  let dotTone = '';
  if (plan) {
    dotTone = plan.tone === 'danger' ? 'danger' : plan.tone === 'warn' ? 'amber' : plan.tone === 'today' ? 'cyan' : '';
    if (dotTone === 'danger' || dotTone === 'amber') link.dataset.rim = dotTone;
  } else if (bucket === 'P0_URGENT') {
    link.classList.add('awaiting-reply');
    link.dataset.rim = 'amber';
    dotTone = 'amber';
  } else if (bucket === 'P1_OVERDUE') {
    link.dataset.rim = 'danger';
    dotTone = 'danger';
  } else if (card.grade?.reviewDue || card.gradeSuggestion || card.aiPendingSuggestion) {
    link.dataset.rim = 'amber';
    dotTone = 'amber';
  } else if (bucket === 'P1_DUE') {
    dotTone = 'cyan';
  }

  const avatar = element('span', avatarInitial(card.name), 'customer-avatar');
  avatar.setAttribute('aria-hidden', 'true');
  avatar.dataset.tone = String(avatarTone(card.name));

  const body = element('div', undefined, 'customer-summary');
  const heading = element('div', undefined, 'card-heading');
  const short = (card.name || '未命名客户').split(/\s+·\s+/u)[0];
  const displayName = card.organization && !short.includes(card.organization) ? short + ' · ' + card.organization : card.name;
  heading.append(
    element('strong', displayName || '未命名客户'),
    gradeBadge(card.grade?.grade),
    element('span', stageLabels[card.stage], 'stage-label')
  );

  const line2 = element('div', undefined, 'row-line-2');
  const dot = element('i', undefined, 'status-dot');
  if (dotTone) dot.dataset.tone = dotTone;
  const description = plan?.description || [bucketReasons[reason] || reason, card.nextStep?.trim()].filter(Boolean).join(' · ');
  line2.append(dot, element('p', description, 'row-description'));
  body.append(heading, line2);

  // 最多展示 3 枚微标，优先保留只读与联系限制。
  const badges = element('div', undefined, 'badges');
  const pushMicro = (text, cls = '') => {
    if (badges.childElementCount < 3) badges.append(element('span', text, cls));
  };
  if (card.readOnly || card.canEdit === false) pushMicro((card.ownerName || '同事') + ' · 只读', 'tag-mini');
  if (card.contactRestricted) pushMicro('限制联系', 'attention');
  if (card.disposition?.status === 'waived') pushMicro('无需上传', 'tag-mini');
  if (card.manualEntry === true) pushMicro('手动添加', 'tag-mini');
  if (card.grade?.reviewDue) pushMicro('待复核', 'attention');
  else if (card.gradeSuggestion || card.aiPendingSuggestion) pushMicro('AI 建议', 'attention');
  const uploadHint = lastUploadHint(card);
  if (uploadHint?.stale) pushMicro(uploadHint.text, 'attention');
  const { productTags, customTags } = extractTagGroups(card);
  for (const prod of productTags.slice(0, 1)) pushMicro(prod, 'tag-mini');
  for (const custom of customTags.slice(0, 1)) pushMicro(custom, 'tag-mini custom');
  if (badges.childElementCount) body.append(badges);

  const side = element('div', undefined, 'customer-aside');
  const badge = plan ? element('span',plan.status,'status-badge ' + plan.tone) : statusBadge(bucket);
  const inlineStatus = element('span', undefined, 'row-status-inline ' + (badge.className.replace('status-badge', '').trim()));
  const sideDot = element('i', undefined, 'status-dot');
  if (dotTone) sideDot.dataset.tone = dotTone;
  inlineStatus.append(sideDot, element('span', badge.textContent));
  side.append(inlineStatus);
  const subParts = [];
  if (card.wecomAccountName) subParts.push(card.wecomAccountName);
  const date = compactDate(dueDate || card.nextFollowAt);
  if (date && !plan) subParts.push('下次 ' + date);
  if (subParts.length) side.append(element('small', subParts.join(' · ')));

  link.append(avatar, body, side);
  return link;
}

// 客户列表上方的截图识别入口：识别中、待核对的批次，点一条进到该客户，识别好的直接打开核对。
export function shotTray({ navigate }) {
  const root = element('section', undefined, 'shot-tray glass-card');
  root.setAttribute('aria-label', '截图识别');
  root.hidden = true;
  function draw(items) {
    root.replaceChildren();
    if (!items.length) { root.hidden = true; return; }
    const running = items.filter(item => item.status === 'recognizing').length;
    const ready = items.length - running;
    const head = element('div', undefined, 'shot-tray-head');
    head.append(element('strong', '截图识别'),
      element('small', [running && '识别中 ' + running, ready && '待核对 ' + ready].filter(Boolean).join(' · ')));
    const list = element('div', undefined, 'shot-tray-list');
    for (const item of items) {
      const button = element('button', undefined, 'shot-tray-item');
      button.type = 'button';
      button.dataset.state = item.status === 'recognizing' ? 'busy' : 'ready';
      button.append(element('span', item.customerName || '客户'),
        element('small', item.status === 'recognizing' ? shotProgressText(item) : '待核对'));
      if (item.sameBinding === false) {
        button.disabled = true;
        button.title = '这批截图是用另一个企微号上传的，请切换到该企微号后核对';
      }
      button.addEventListener('click', () => {
        if (item.status === 'pending_confirmation') shotJobs.want(item.pendingBatchId);
        const href = homePath + 'c/' + encodeURIComponent(item.customerId);
        if (typeof navigate === 'function') navigate(href); else location.href = href;
      });
      list.append(button);
    }
    root.append(head, list);
    root.hidden = false;
  }
  return { root, draw };
}

// 客户行右侧挂「截图识别中 / 截图待核对」，待核对优先。
export function paintShotFlags(results, items) {
  const states = new Map();
  for (const item of items) if (states.get(item.customerId) !== 'pending_confirmation') states.set(item.customerId, item.status);
  for (const card of results.querySelectorAll('.customer-card')) {
    card.querySelector('.shot-flag')?.remove();
    const state = states.get(card.dataset.customerId);
    if (!state) continue;
    const ready = state === 'pending_confirmation';
    const flag = element('small', ready ? '截图待核对' : '截图识别中', 'shot-flag' + (ready ? ' ready' : ''));
    (card.querySelector('.customer-aside') || card).append(flag);
  }
}

export function receptionPrompt({ active, request, currentToken, signal }) {
  const conflict = active.receptionState === 'conflict';
  const panel = element('details', undefined, 'mc-limits reception-notice');
  const summary = element('summary', conflict ? '接待号待核实' : '核验接待号');
  const note = element('p', conflict ? '接待号存在冲突，请联系销售管理员。已有客户可照常跟进。'
    : '请用本人企业微信核验接待号。确认后，新客户会自动分到你名下。暂不核验也可跟进已有客户。', 'detail-meta');
  const actions = element('div', undefined, 'inline-actions');
  const fallback = element('p', conflict ? '管理员处理完成后，请重新登录。' : '手机授权不便时，可在电脑工作台扫码核验。', 'detail-meta');
  fallback.setAttribute('role', 'status');
  const hideKey = 'reception-later:' + active.person.id;
  try { panel.open = sessionStorage.getItem(hideKey) !== '1'; } catch { panel.open = true; }
  const later = actionButton('稍后', () => {
    panel.open = false;
    try { sessionStorage.setItem(hideKey, '1'); } catch { /* Private browsing can disable storage. */ }
  });
  const next = () => returnPath(location.pathname + location.search + location.hash);
  if (!conflict) {
    const start = actionButton('核验接待号', async () => {
      if (start.disabled || currentToken() !== active.token) return;
      start.disabled = true;
      try {
        const result = await request('/auth/wecom/start?' + new URLSearchParams({ next: next() }),
          { method: 'POST', json: {}, signal, token: active.token });
        if (signal.aborted || currentToken() !== active.token) return;
        const dest = new URL(result.url);
        if (dest.origin !== 'https://open.weixin.qq.com' || dest.pathname !== '/connect/oauth2/authorize') throw new Error();
        location.assign(dest.href);
      } catch (error) {
        if (!signal.aborted) fallback.textContent = (error.message || '未能打开企业微信。') + '请改在电脑工作台扫码。';
      } finally { start.disabled = false; }
    });
    start.classList.add('primary');
    actions.append(start);
  }
  actions.append(later);
  const refresh = actionLink('重新用飞书登录', authStart('workbench', next()));
  refresh.addEventListener('click', () => { refresh.href = authStart('workbench', next()); });
  actions.append(refresh);
  panel.append(summary, note, actions, fallback);
  return panel;
}

export function customersPage({ request, signal, show, logout, navigate, bossViewer = false, bossReturnHref = homePath + 'boss', active, currentToken }) {
  const pilot = !bossViewer && Boolean(active?.receptionState);
  const main = emptyState('客户列表');
  main.className = 'crm-page';
  const readonlySlot = element('div');
  const pulseSlot = element('div');
  const accountBar = element('div', undefined, 'account-pills');
  accountBar.hidden = true;
  accountBar.setAttribute('role', 'tablist');
  accountBar.setAttribute('aria-label', '企微接待号');

  const tabs = element('nav', undefined, 'bucket-tabs');
  tabs.setAttribute('aria-label', '待办分组');
  const filters = readFilters(location.search);
  const fromBoss = bossViewer;
  if (pilot) delete filters.wecomAccount;
  if (!fromBoss) delete filters.focus;
  if (fromBoss || filters.ownerId) { delete filters.planBucket; if (filters.scope !== 'all') delete filters.scope; }
  else if (!filters.bucket && !filters.planBucket) {
    filters.planBucket = 'all'; filters.scope = 'mine';
  }
  const scopeBar = element('div',undefined,'fu-scope');
  function addCustomer() {
    if (signal.aborted || bossViewer || filters.ownerId) return;
    customerEditor({
      type: 'manual', signal,
      async save(json, close) {
        const created = await request('/customers', { method: 'POST', json, signal });
        if (signal.aborted) return;
        close();
        toast(created.feishuNotice?.queued ? '已添加客资，正在同步飞书播报' : '已添加客资');
        navigate(homePath + 'c/' + encodeURIComponent(created.customer.id));
      },
    });
  }
  function drawScope() {
    scopeBar.replaceChildren();
    if (fromBoss || filters.ownerId) { scopeBar.hidden = true; return; }
    if (filters.planBucket || list?.groupingUnavailable || filters.scope === 'all') {
      for (const [scope,label] of [['mine','我的客户'],['all','全部客户']]) {
        const button = actionButton(label, () => {
          if ((filters.scope || (filters.planBucket ? 'all' : '')) === scope) return;
          filters.scope = scope; filters.bucket = ''; filters.planBucket = 'all'; reset();
        });
        button.setAttribute('aria-pressed',String((filters.scope || (filters.planBucket ? 'all' : '')) === scope));
        scopeBar.append(button);
      }
    }
    if (list?.groupingUnavailable) {
      scopeBar.append(element('small','计划分组暂不可用'),actionButton('重试分组',()=>{
        filters.bucket=''; filters.planBucket='all'; filters.scope='mine'; reset();
      }));
    } else if (!filters.planBucket) scopeBar.append(element('small','按原客户状态分组'));
    const add = actionButton('+ 添加客资', addCustomer);
    add.classList.add('primary', 'add-customer');
    scopeBar.append(add);
  }

  const search = element('input');
  search.type = 'search';
  search.placeholder = '客户、机构或下一步';
  search.setAttribute('aria-label', '搜索客户');
  search.value = filters.q;

  const panel = element('details', undefined, 'filter-panel');
  const summary = element('summary', '筛选', 'action');
  const stage = choiceSelect(stageLabels, filters.stage, '全部阶段');
  const grade = choiceSelect(gradeLabels, filters.grade, '全部评级');
  panel.append(summary);
  const mode = choiceSelect({ plan:'跟进计划分组',crm:'原客户状态分组' }, filters.planBucket ? 'plan' : 'crm');
  if (!fromBoss && !filters.ownerId) {
    const switcher = element('label','分组方式');
    switcher.append(mode);
    mode.addEventListener('change', () => {
      filters.planBucket = mode.value === 'plan' ? 'all' : '';
      filters.scope = filters.planBucket ? 'mine' : '';
      filters.bucket = '';
      panel.open = false;
      reset();
    });
    panel.append(switcher);
  }
  for (const [text, select] of [['阶段', stage], ['评级', grade]]) {
    const label = element('label', text);
    label.append(select);
    panel.append(label);
  }
  const refresh = actionButton('刷新', () => reset());
  const drawerOps = element('div', undefined, 'inline-actions');
  drawerOps.append(refresh, logout);
  const limitPanel = element('details',undefined,'mc-limits');
  limitPanel.hidden = true;
  // 销售列表的工作号筛选收进「筛选」，不再单独占一行。
  if (!bossViewer) {
    if (!pilot) panel.append(accountBar);
    panel.append(limitPanel);
  }
  panel.append(drawerOps);

  function showLimits() {
    const editable = accounts.filter(a => a.canEditRestriction && (!pilot || a.ownerId === active.person.id));
    if (bossViewer || !editable.length) return;
    limitPanel.hidden = false;
    const due = editable.filter(a => a.restriction?.reminder);
    limitPanel.replaceChildren(element('summary',(pilot ? '接待号限加' : '我的企微账号') + (due.length ? ' · ' + due.length + ' 条限加提醒' : '')),
      element('p','限加只影响新增好友。按北京时间填写，日期与时刻可留空。','detail-meta'));
    for (const account of editable) {
      const saved = account.restriction;
      const group = element('details',undefined,'mc-limit');
      group.open = !!saved?.reminder;
      const name = (account.displayName || account.name) + ' · ' + account.userId.slice(-6);
      group.append(element('summary',name + ' · ' + (saved?.label || '登记限加')));
      if (!pilot && account.previousNames?.length) group.append(element('small','曾用名 · '+account.previousNames.join('、')));
      if (!pilot && account.lastSyncedAt) group.append(element('small','同步于 '+new Date(account.lastSyncedAt).toLocaleString('zh-CN')));
      const field = (type, label, value) => {
        const wrap = element('label',label), input = element('input');
        input.type = type;
        input.value = value || '';
        wrap.append(input);
        group.append(wrap);
        return input;
      };
      const date = field('date','截止日期',saved?.until.slice(0,10));
      const time = field('time','截止时间',saved?.until.slice(11));
      const message = element('p','','detail-meta');
      const save = async action => {
        if (action === 'limit' && time.value && !date.value) { message.textContent = '请先选择日期'; return; }
        if (group.hasAttribute('aria-busy')) return;
        group.setAttribute('aria-busy','true');
        try {
          const data = await request('/wecom-accounts/' + encodeURIComponent(account.corpId) + '/' + encodeURIComponent(account.userId),
            { method:'POST',signal,json:{restriction:{action,version:saved?.version || 0,until:date.value + (time.value ? 'T'+time.value : '')}} });
          if (signal.aborted) return;
          account.restriction = data.restriction;
          showLimits();
          drawAccounts();
        } catch (error) { message.textContent = error.message || '保存失败，请刷新后重试'; }
        finally { group.removeAttribute('aria-busy'); }
      };
      group.append(actionButton('保存限加期限',()=>save('limit')));
      if (saved && saved.status !== 'normal') group.append(actionButton('确认已恢复',()=>save('restore')));
      group.append(message);
      limitPanel.append(group);
    }
  }

  const results = element('section', undefined, 'results');
  results.setAttribute('aria-label', '客户列表');
  const footerStrip = element('div', undefined, 'list-footer-strip');
  footerStrip.hidden = true;
  const tail = element('div', undefined, 'list-tail');
  const searchBox = element('div', undefined, 'search-box');
  searchBox.append(search);
  const searchRow = element('div', undefined, 'search-row');
  searchRow.append(searchBox);
  const sync = { account: filters.wecomAccount || '' };
  const tray = fromBoss ? null : shotTray({ navigate });
  if (fromBoss) {
    const tools = element('div', undefined, 'list-tools');
    tools.append(scopeBar, panel);
    main.append(readonlySlot, pulseSlot, searchRow, tools, accountBar, tabs, results, footerStrip, tail);
  } else {
    // 顶部标题与 AI 军师入口 → 搜索与分组 → 客户列表 → 底部轻提示（我的计划、截图识别）。
    main.classList.add('sales-list-page');
    const heading = main.querySelector('h1');
    const headBar = element('div', undefined, 'list-page-head');
    const coachEntry = actionLink('AI 军师', homePath + 'coach');
    coachEntry.classList.add('cobalt-soft', 'list-coach-entry');
    coachEntry.replaceChildren(iconSvg('sparkles', 15), element('span', 'AI 军师'));
    if (heading) headBar.append(heading);
    headBar.append(coachEntry);
    main.prepend(headBar);
    if (!bossViewer && active) directiveEntry({ headBar, active, currentToken, request, signal });
    if (active?.sessionKind === 'sales_feishu') main.append(receptionPrompt({ active, request, currentToken, signal }));
    searchRow.append(panel);
    const controls = element('section', undefined, 'list-controls');
    controls.setAttribute('aria-label', '搜索与分组');
    controls.append(searchRow, scopeBar, tabs);
    const hints = element('section', undefined, 'list-hints');
    hints.setAttribute('aria-label', '待办提示');
    hints.append(tray.root, followupQueue({ request, signal, pulseSlot, sync }));
    main.append(controls, results, footerStrip, tail, hints);
  }

  let accounts = [];
  let list, cycle, observer, debounce, scrollTimer, busy;
  let restoring = true;
  const saved = history.state?.customerList;
  history.scrollRestoration = 'manual';
  let scheduleKey;
  sync.update = page => {
    const key = JSON.stringify([page.counts,page.today]);
    const old = scheduleKey; scheduleKey = key;
    if (!old || old === key || busy || !filters.planBucket || !list?.page || signal.aborted) return;
    if (list.pageCount > 1) {
      if (!tail.querySelector('[data-sync]')) {
        const button = actionButton('计划有变化，刷新列表', () => reset());
        button.dataset.sync = 'true'; tail.prepend(button);
      }
      return;
    }
    const current = cycle;
    const latest = createCustomerList(request,filters,current.signal);
    void latest.first().then(() => {
      if (current.signal.aborted || busy || list.pageCount > 1 || !latest.page.planCounts) return;
      list = latest; drawPage();
    }).catch(() => { /* Continue displaying the last known page when offline. */ });
  };

  function remember() {
    if (!restoring && !signal.aborted) {
      history.replaceState({ ...history.state, customerList: { y: window.scrollY, pages: list.pageCount } }, '');
    }
  }
  function syncUrl() {
    const url = new URL(location.href);
    for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount', 'ownerId', 'tag','scope','planBucket','focus']) url.searchParams.delete(key);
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

  function drawSummary() {
    const account = !fromBoss && accounts.find(acc => acc.corpId + ':' + acc.userId === filters.wecomAccount);
    summary.textContent = [stageLabels[filters.stage], gradeLabels[filters.grade],
      account && (account.displayName || account.name || account.userId)].filter(Boolean).join(' · ') || '筛选';
  }

  function drawAccounts() {
    drawSummary();
    if (pilot || !accounts.length) {
      accountBar.hidden = true;
      return;
    }
    accountBar.hidden = false;
    accountBar.replaceChildren();
    const totalCount = accounts.reduce((sum, acc) => sum + (Number(acc.customerCount) || 0), 0);
    const allBtn = element('button', undefined, 'account-pill');
    allBtn.type = 'button';
    allBtn.setAttribute('aria-pressed', String(!filters.wecomAccount));
    allBtn.append(element('span', '全部企微号'), element('small', String(totalCount)));
    allBtn.addEventListener('click', () => {
      filters.wecomAccount = '';
      reset();
    });
    accountBar.append(allBtn);

    for (const acc of accounts) {
      const key = acc.corpId + ':' + acc.userId;
      const btn = element('button', undefined, 'account-pill');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(filters.wecomAccount === key));
      const title = acc.displayName || acc.name || acc.userId;
      btn.append(element('span', title));
      if (acc.restriction?.reminder && acc.canEditRestriction) btn.append(element('small',acc.restriction.label));
      if (Number.isFinite(acc.customerCount)) btn.append(element('small', String(acc.customerCount)));
      btn.addEventListener('click', () => {
        filters.wecomAccount = filters.wecomAccount === key ? '' : key;
        reset();
      });
      accountBar.append(btn);
    }
  }

  function drawTabs(counts) {
    tabs.replaceChildren();
    if (filters.focus) {
      for (const [key,label] of [['','跟进中 S/A'],['P1_OVERDUE','S/A 逾期']]) {
        const button = actionButton(label, () => { filters.bucket = key; reset(); });
        button.classList.add('filter-pill');
        button.setAttribute('aria-pressed', String(key === (filters.bucket || '')));
        tabs.append(button);
      }
      return;
    }
    const group = filters.planBucket ? 'planBucket' : 'bucket';
    for (const [key, label] of Object.entries(filters.planBucket ? customerPlanLabels : bucketLabels)) {
      const button = actionButton(label, () => { filters[group] = key; reset(); });
      button.classList.add('filter-pill');
      button.append(element('span', counts?.[key] ?? '—'));
      button.setAttribute('aria-pressed', String(key === filters[group]));
      tabs.append(button);
    }
  }

  function drawFooterStrip(page) {
    if (page.planCounts) {
      footerStrip.hidden = false;
      footerStrip.replaceChildren(element('span',page.items.length + ' / ' + page.planCounts[filters.planBucket] + ' 位客户'),
        element('span','逾期 ' + page.planCounts.late + ' 人 · 今天 ' + page.planCounts.today + ' 人'));
      return;
    }
    const counts = page?.counts || {};
    const total = Object.entries(counts).reduce((sum, [key, n]) => key === 'GRADE_UPDATE' ? sum : sum + (Number(n) || 0), 0);
    footerStrip.hidden = !page?.items?.length && !total;
    if (footerStrip.hidden) return;
    footerStrip.replaceChildren(
      element('span', (page.items.length || 0) + ' 位已加载 · 分组共 ' + total + ' 位'),
      element('span', '等我回 ' + (counts.P0_URGENT || 0) + ' · 逾期 ' + (counts.P1_OVERDUE || 0) + ' · 待更新 ' + (counts.GRADE_UPDATE || 0))
    );
  }

  function drawPulse(page) {
    const counts = page?.counts;
    pulseSlot.replaceChildren();
    if (!counts) return;
    const p0 = Number(counts.P0_URGENT) || 0;
    const p1o = Number(counts.P1_OVERDUE) || 0;
    const p1d = Number(counts.P1_DUE) || 0;
    const p2 = Number(counts.P2_WAITING) || 0;
    const p3 = Number(counts.P3_CLOSED) || 0;
    const reviewCount = Number(counts.GRADE_UPDATE) || 0;
    const staleUploads = (page?.items || []).filter(item => lastUploadHint(item)?.stale).length;
    const dueNow = p0 + p1o + p1d;
    const card = element('section', undefined, 'mobile-pulse-card');
    card.setAttribute('aria-label', '今日跟进脉搏');
    const top = element('div', undefined, 'mobile-pulse-top');
    const left = element('div', undefined, 'mobile-pulse-left');
    const copy = element('div', undefined, 'mobile-pulse-copy');
    copy.append(
      element('strong', '待跟进客户'),
      element('small', dueNow > 0 ? '等我回 ' + p0 + ' · 逾期 ' + p1o + ' · 今日到期 ' + p1d : '当前分组暂无紧急客户')
    );
    left.append(copy);
    const pill = element('span', dueNow > 0 ? '剩余 ' + dueNow + ' 位' : '暂无待办', 'status-badge ' + (dueNow === 0 ? 'ok' : p1o > 0 ? 'danger' : 'warn'));
    top.append(left, pill);
    card.append(top);
    const segs = [
      ['P0_URGENT', p0, '#d97706'],
      ['P1_OVERDUE', p1o, '#e5484d'],
      ['P1_DUE', p1d, '#7c5cff'],
      ['P2_WAITING', p2, '#266df0'],
      ['P3_CLOSED', p3, '#18a058'],
    ].filter(([, n]) => n > 0);
    if (segs.length) {
      const bar = element('div', undefined, 'mobile-pulse-bar');
      for (const [key, n, color] of segs) {
        const seg = element('button', undefined, 'mobile-pulse-seg');
        seg.type = 'button';
        seg.setAttribute('aria-label', (bucketLabels[key] || key) + ' ' + n);
        if (seg.style) { seg.style.flex = String(n); seg.style.background = color; }
        seg.addEventListener('click', () => { filters.bucket = key; reset(); });
        bar.append(seg);
      }
      card.append(bar);
    }
    if (reviewCount > 0 || staleUploads > 0) {
      const closure = element('div', undefined, 'quick-chips');
      if (reviewCount > 0) {
        const b = actionButton('待复核评级 ' + reviewCount + ' 位 →', () => { filters.bucket = 'GRADE_UPDATE'; reset(); });
        b.classList.add('quick-chip', 'gap-chip');
        closure.append(b);
      }
      if (staleUploads > 0) {
        const b2 = actionButton('本页 ' + staleUploads + ' 位建议补传截图', () => {
          const target = (page?.items || []).find(item => lastUploadHint(item)?.stale);
          if (target) {
            if (typeof navigate === 'function') navigate(homePath + 'c/' + encodeURIComponent(target.id));
            else location.href = homePath + 'c/' + encodeURIComponent(target.id);
          }
        });
        b2.classList.add('quick-chip');
        closure.append(b2);
      }
      card.append(closure);
    }
    pulseSlot.append(card);
  }

  function drawPage() {
    const { page } = list;
    const isReadOnly = fromBoss;
    readonlySlot.replaceChildren();
    if (isReadOnly) {
      const scopeName = filters.ownerId ? '指定销售视图' : filters.wecomAccount ? '企微号只读穿透' : '只读查看';
      readonlySlot.append(readOnlyBanner({
        label: scopeName,
        onBack: () => {
          if (typeof navigate === 'function') navigate(bossReturnHref);
          else location.href = bossReturnHref;
        },
      }));
    }
    // 销售列表的分组标签已带人数，脉搏卡只留给老板只读视图。
    if (fromBoss && !filters.focus) drawPulse(page);
    drawAccounts();
    drawScope();
    mode.value = filters.planBucket ? 'plan' : 'crm';
    tabs.setAttribute('aria-label',filters.planBucket ? '按计划分组的客户人数' : '原客户状态分组');
    drawTabs(page.planCounts || page.counts);
    results.replaceChildren(...page.items.map(customerCard));
    if (tray) paintShotFlags(results, shotJobs.items());
    if (!page.items.length) results.append(element('p', '当前分组没有符合条件的客户。', 'list-state'));
    drawFooterStrip(page);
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
    results.setAttribute('aria-busy','true');
    if (append) tail.replaceChildren(element('p','加载中…','list-state'));
    try {
      await (append && list.page ? list.more() : list.first());
      if (current.signal.aborted) return;
      Object.assign(filters, list.filters);
      syncUrl();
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
      tail.replaceChildren(element('p', filters.focus && error.status === 400 ? '当前服务暂不支持重点名单，请返回看板。' : error.message), actionButton('重试', () => load(append, restore)));
    } finally {
      if (!current.signal.aborted) { busy = false; results.setAttribute('aria-busy','false'); }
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
    sync.setAccount?.(filters.wecomAccount || '');
    list = createCustomerList(request, filters, cycle.signal);
    restoring = true;
    if (!restore) {
      window.scrollTo(0, 0);
      history.replaceState({ ...history.state, customerList: { y: 0, pages: 1 } }, '');
    }
    syncUrl();
    drawAccounts();
    drawScope();
    drawTabs();
    footerStrip.hidden = true;
    results.replaceChildren(element('div', '正在加载客户…', 'skeleton'));
    tail.replaceChildren();
    load(false, restore);
  }

  function refilter() {
    filters.bucket = '';
    if (filters.planBucket) filters.planBucket='all';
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

  // 非阻塞拉取动态企微工作号（老后端不存在此接口时静默降级）。
  if (!pilot || active.receptionState === 'ready') request('/wecom-accounts', { signal })
    .then(data => {
      if (signal.aborted || !Array.isArray(data?.accounts)) return;
      accounts = data.accounts;
      drawAccounts();
      showLimits();
    })
    .catch(() => undefined);

  const redline = actionLink('红线处置', homePath + 'redline');
  redline.classList.add('nav-link');
  if (fromBoss && typeof main.classList?.add === 'function') {
    main.classList.add('has-boss-dock');
    main.append(bossBottomDock('workbench', navigate));
  }
  if (fromBoss) show(main, redline);
  else show(main, actionButton('待补录音', () => callPendingList({ request, signal,
    onSelect: slot => void openPendingCall(slot, request, signal, () => reset(false)) })), redline);
  if (tray && active?.sessionKind !== 'sales_feishu') {
    const stop = shotJobs.subscribe(items => { tray.draw(items); paintShotFlags(results, items); });
    signal.addEventListener('abort', stop, { once: true });
    shotJobs.start();
  }
  reset(saved);
}
