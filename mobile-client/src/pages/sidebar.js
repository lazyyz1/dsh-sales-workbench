import { isTranscriptFile, openSpeakerReview } from '../speaker-review.js';
import { callPendingList, openPendingCall } from '../call-timeline.js';
import { applyCoachEvent, coachDraftNeedsPriceCheck, coachErrorAction, screenshotCoachEligible, coachLimits, coachPresets, coachRequest, coachRequestId, coachRetryBody, createCoachState, createSseParser, finishCoach } from '../coach-logic.js';
import { addBusinessDays, endReasons, extractTagGroups, nextBusinessDay, planRestriction, shanghaiDay, stageLabels } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { copyDraftText, draftLength, redlineLabel } from '../draft-logic.js';
import { streamRevocation } from '../errors.js';
import { reviewScreenshots, sendScreenshots, shotJobStrip } from './screenshot-import.js';
import { savedText, uploadReceipt } from '../screenshot-logic.js';
import { pageConfirm, pagePrompt } from '../page-dialog.js';
import { hasWeComEvidence } from '../evidence-logic.js';
import { segmentedTabs, tagPillBar } from '../components.js';
import { actionButton, actionLink, element, emptyState, iconSvg, loading, pageBack, toast } from '../ui.js';
import { homePath } from '../router.js';
import { customerFollowups } from './followup-panel.js';
import { recordingUploadError } from '../recording-compress.js';
import { mobileAudioAccept, mobileAudioExtension, uploadRecordingFile } from '../recording-logic.js';
import { connectWecom, inWecomClient, loadWecomSdk } from '../wecom.js';

// 360px 企微聊天工具栏「智能副驾」& 客户 AI 军师 v2：
// 无感切客监测 → 极简顶条 → 待处理 AI 建议一键采纳 → 置顶 1 秒投喂栏（Ctrl+V 贴图 / 拖拽 / 300MB 录音 / 传完自动出建议）
// → 双 Tab（AI 军师 + 6 维画像缺口雷达反推话术 | 6 维画像与 30 秒速记排期）→ 发完顺手排下次跟进日。
// 侧栏首屏固定是 AI 军师。完整客户档案（聊天、附件、动态）从顶条「客户档案」进入，返回后保留军师草稿。

const sidebarPortraitSpecs = Object.freeze([
  ['city', '所在城市'],
  ['subject', '经营科目'],
  ['scale', '校区与学员规模'],
  ['needDirection', '核心需求方向'],
  ['blocker', '未转化卡点/顾虑'],
  ['decision', '决策人关系'],
]);
const sidebarQuickTags = Object.freeze(['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量']);
const sidebarShiftDays = (dateStr, days) => new Date(Date.parse(dateStr + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

async function identifyContact({ request, signal, url }) {
  if (inWecomClient(navigator.userAgent)) {
    const ww = await loadWecomSdk();
    return connectWecom({ ww, request, href: location.href, signal });
  }
  const corpId = url.searchParams.get('corpId'), externalId = url.searchParams.get('externalId');
  if (corpId && externalId) return { corpId, externalId, sendText: null };
  return null;
}

function lengthCounter(control, limit) {
  const note = element('small', '0/' + limit + ' 字', 'field-count');
  const update = () => {
    const length = draftLength(control.value);
    note.textContent = length + '/' + limit + ' 字';
    note.classList.toggle('over', length > limit);
  };
  control.addEventListener('input', update);
  return { note, update };
}

function sidebarReferences(knowledge, refs) {
  const list = element('ul', undefined, 'knowledge-refs');
  const byRef = new Map(knowledge.map(item => [item.ref, item]));
  for (const ref of refs) {
    const source = byRef.get(ref);
    if (!source) continue;
    const item = element('li');
    let url;
    try { url = new URL(source.url); } catch { /* 无有效链接时只显示标题。 */ }
    if (url && ['https:', 'http:'].includes(url.protocol)) {
      const link = element('a', source.title || ref);
      Object.assign(link, { href: url.href, target: '_blank', rel: 'noopener noreferrer' });
      item.append(link);
    } else item.textContent = source.title || ref;
    list.append(item);
  }
  return list;
}

function mobileCoachContext(data, options) {
  const profile = data?.profile || {};
  const block = element('section',undefined,'mc-context');
  block.setAttribute('aria-label','当前客户重点');
  const head = element('div',undefined,'mc-line');
  const title = element('strong');
  title.append(iconSvg('people',15),element('span','客户重点'));
  const count = ['city','org','need','worry','buyer','preference'].filter(k => profile[k]).length;
  const text = data ? '画像 ' + count + '/6' : '查看画像';
  const indicator = options.onProfile ? actionButton(text,options.onProfile) : element('small',text);
  if (options.onProfile) indicator.append(iconSvg('chev',13));
  head.append(title,indicator);
  block.append(head);
  const recent = data?.interactionDays?.slice().reverse().find(row => row?.customer?.excerpt)?.customer;
  if (recent) {
    const quote = options.onQuote ? actionButton('',() => options.onQuote(recent)) : element('div');
    quote.classList.add('mc-quote');
    quote.append(iconSvg('quote',15),element('span',recent.excerpt));
    if (options.onQuote) quote.append(iconSvg('chev',15));
    block.append(quote);
  }
  for (const [name,value] of [['需求',profile.need],['顾虑',profile.worry]]) {
    if (!value) continue;
    const fact = element('div',undefined,'mc-fact');
    fact.append(element('small',name),element('span',value));
    block.append(fact);
  }
  if (!recent && !profile.need && !profile.worry)
    block.append(element('small','可补充最近的聊天，或从破冰场景开始。'));
  return block;
}

function mobileCoachProgress(state,stop) {
  const done = state.status === 'done', failed = state.status === 'error';
  const step = done ? 3 : state.drafts.length || state.section === 'approach' ? 2 : state.meta || state.section ? 1 : 0;
  const block = element('div',undefined,'mc-progress');
  const head = element('div',undefined,'mc-line');
  const label = element('strong',undefined,done ? 'mc-ok' : failed ? 'mc-failed' : 'mc-now');
  label.setAttribute('role','status');
  const text = done ? '已生成建议' : failed ? (state.error?.code === 'PAGE_LEFT' ? '已停止' : '生成未完成') :
    ['正在读取客户信息','正在分析沟通重点','正在整理建议与草稿'][step];
  label.append(done || failed ? iconSvg(done ? 'check' : 'alert') : element('i',undefined,'mobile-spinner'),element('span',text));
  head.append(label);
  if (!failed && !done) head.append(stop);
  const track = element('div',undefined,'mc-flow');
  for (const [i,name] of ['读取资料','分析需求','生成建议'].entries()) {
    const node = element('span',name,i < step ? 'past' : i === step ? failed ? 'failed' : 'now' : '');
    if (i === step) node.setAttribute('aria-current','step');
    track.append(node);
  }
  block.append(head,track);
  return block;
}

export function sidebarPage(options) {
  const { request: fetchData, openStream, signal: pageSignal, show, url, customerId, back, currentToken = () => null, revokeSession = () => {} } = options;
  if (pageSignal.aborted) return;
  show(loading(customerId ? '正在读取客户…' : '正在识别当前客户…'));
  let bridge, detail, plans, planRestricted = false;
  // 只在当前客户的生命周期内保留输入。切客后中止旧请求，销毁草稿与截图批次。
  const batches = [], contextBatches = [];
  // 多轮对话只在当前客户内有效，切客后随页面一起销毁。
  let conversationId = '', lastTurn = null, archive = null;
  let uploading = false, running = null, activePreset = '';
  const noteDraft = { text: '', tags: new Set(), day: '' };
  const coachDraft = { question: '', pasted: '' };
  let portraitData = null;
  let lastAnswer, contextData, refreshContext;
  let selectedDraft = 0;
  let coachLocked = false;
  let portraitLoaded = false;
  let portraitBusy = false;
  let activeSidebarTab = 'coach';
  let autoChainCoach = true;
  let lastReceiptText = '';
  let lastContactCheckAt = 0;

  const scope = new AbortController();
  const signal = scope.signal;
  pageSignal.addEventListener('abort', () => scope.abort(), { once: true, signal });
  function restart() {
    if (signal.aborted) return;
    scope.abort();
    sidebarPage(options);
  }
  async function verifyContact() {
    if (signal.aborted) return false;
    if (!bridge?.readCurrentContact) return true;
    const current = await bridge.readCurrentContact();
    if (signal.aborted || !current) return false;
    if (current === bridge.externalId) return true;
    restart();
    return false;
  }
  async function request(path, options) {
    if (options?.method === 'POST' && !await verifyContact()) throw new Error('未确认当前客户，请重试');
    return fetchData(path, options);
  }

  request.fetchBlob = fetchData.fetchBlob;

  function customerGone() {
    if (pageSignal.aborted) return;
    scope.abort();
    if (customerId) return unavailable('找不到这位客户', '客户可能已转交或不在你名下，请回到客户列表刷新。');
    unavailable('这位客户已不在你名下', '客户可能已转交给别人，请在电脑端确认。', actionLink('打开客户列表', homePath));
  }

  function unavailable(title, text, ...actions) {
    const state = emptyState(title, text);
    state.className = 'crm-page sidebar-page';
    if (back) state.prepend(pageBack('回客户详情', back));
    if (actions.length) {
      const row = element('div', undefined, 'inline-actions');
      row.append(...actions);
      state.append(row);
    }
    show(state);
  }

  async function loadSidebarPortrait(cid) {
    if (!cid || portraitLoaded) return;
    portraitLoaded = true;
    try {
      const data = await request('/customers/' + encodeURIComponent(cid) + '/portrait', { signal });
      if (!signal.aborted && data?.fields) {
        portraitData = data;
        if (detail && !running && !uploading) draw();
      }
    } catch { /* 画像接口未启用时静默忽略 */ }
  }

  async function checkWecomContactSwitch() {
    if (signal.aborted || customerId || !bridge?.readCurrentContact) return;
    const nowMs = Date.now();
    if (nowMs - lastContactCheckAt < 1500) return;
    lastContactCheckAt = nowMs;
    const nextExt = await bridge.readCurrentContact();
    if (!signal.aborted && nextExt && nextExt !== bridge.externalId) {
      toast('检测到切换了客户，正在同步档案…');
      restart();
    }
  }
  window.addEventListener('focus', () => void checkWecomContactSwitch(), { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkWecomContactSwitch();
  }, { signal });

  async function start() {
    try {
      if (customerId) {
        bridge = { sendText: null };
        detail = await request('/customers/' + encodeURIComponent(customerId), { signal });
        if (options.boundBridge) bridge = options.boundBridge;
        if (signal.aborted) return;
        portraitData = null;
        portraitLoaded = false;
        void loadSidebarPortrait(detail.customer?.id);
        return draw();
      }
      bridge = await identifyContact({ request, signal, url });
      if (signal.aborted) return;
      if (!bridge) return unavailable('请在企业微信里打开', '在与客户的单聊里，点聊天工具栏的「销售工作台」即可使用智能副驾。',
        actionLink('打开客户列表', homePath));
      detail = await request('/customers/by-external?' + new URLSearchParams({ corpId: bridge.corpId, externalId: bridge.externalId }), { signal });
      if (signal.aborted) return;
      portraitData = null;
      portraitLoaded = false;
      void loadSidebarPortrait(detail.customer?.id);
      draw();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'CUSTOMER_NOT_FOUND' && customerId) {
        return unavailable('找不到这位客户', '客户可能已转交或不在你名下，请回到客户列表刷新。');
      }
      if (error.code === 'CUSTOMER_NOT_FOUND') {
        return unavailable('这位客户还不在工作台里', '可能是刚加的好友还在同步，或不在你名下。稍后再试，或在电脑端认领。',
          actionButton('重新识别', start));
      }
      unavailable('暂时无法使用', error.message, actionButton('重试', start));
    }
  }

  let drawCleanup = null;

  // 客户档案在本页展开。切客检测和写入前的客户核对仍由侧栏负责，切客会连同档案一起重建。
  function openArchive() {
    if (signal.aborted || archive) return;
    if (uploading || running) return toast('请等待当前操作结束后切换');
    drawCleanup?.();
    drawCleanup = null;
    const view = archive = new AbortController();
    signal.addEventListener('abort', () => view.abort(), { once: true, signal: view.signal });
    const coachDrawer = inner => sidebarPage({ ...options, ...inner, request, boundBridge: bridge, renderWorkbench: null });
    options.renderWorkbench({
      request, signal: view.signal, show, id: detail.customer.id, inWecom: true, coachDrawer, noteDrafts: options.noteDrafts,
      back: () => void closeArchive(view),
    });
  }
  async function closeArchive(view) {
    if (signal.aborted || archive !== view) return;
    view.abort();
    show(loading('正在返回 AI 军师…'));
    try {
      const latest = await request('/customers/' + encodeURIComponent(detail.customer.id), { signal });
      if (latest?.customer) detail = latest;
    } catch (error) {
      if (signal.aborted) return;
      if (streamRevocation(error.code) === 'customer') return customerGone();
      toast(error.message);
    }
    if (signal.aborted) return;
    archive = null;
    draw();
  }

  function draw(runCoach = false) {
    if (signal.aborted || archive) return;
    drawCleanup?.();
    const viewController = new AbortController();
    const viewSignal = viewController.signal;
    const onScopeAbort = () => viewController.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    drawCleanup = () => {
      signal.removeEventListener('abort', onScopeAbort);
      viewController.abort();
    };

    const customer = detail.customer;
    const isReadOnly = Boolean(detail?.readOnly || detail?.canEdit === false || customer.readOnly || customer.canEdit === false);
    const actions = detail.access?.actions;
    const isRestricted = Boolean(actions?.coach === false || customer.contactRestricted || planRestricted || options.contactBlocked?.());
    if (isRestricted || isReadOnly) { lastAnswer = null; running?.abort(); }
    const screenshotsAllowed = hasWeComEvidence(customer.id) && actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false;
    const blockedPlan = planRestricted || planRestriction(customer);

    const main = element('main', undefined, 'crm-page sidebar-page');
    if (back) main.append(pageBack('回客户详情', back));
    main.append(element('h1', (customer.name || '客户') + ' · 企微智能副驾', 'sr-only'));

    // 1. 极简 62px 客户顶条（姓名+评级+阶段+直达客户档案）
    const strip = element('section', undefined, 'sidebar-strip');
    const stripMain = element('div', undefined, 'sidebar-strip-main');
    const nameRow = element('div', undefined, 'sidebar-strip-name');
    nameRow.append(
      element('strong', customer.name || '未命名客户'),
      gradeBadge(customer.grade?.grade),
      element('span', stageLabels[customer.stage] || '', 'stage-label')
    );
    const summaryLine = portraitData?.summary || detail.portraitSummary || customer.nextStep?.trim() || customer.wecomAccountName || '自动结合 6 维画像与最近通话';
    stripMain.append(nameRow, element('p', summaryLine, 'sidebar-strip-sub'));
    strip.append(stripMain);
    const stripOps = element('div', undefined, 'inline-actions');
    if (!customerId) {
      const archiveEntry = options.renderWorkbench ? actionButton('客户档案', openArchive)
        : actionLink('客户档案', homePath + 'c/' + encodeURIComponent(customer.id));
      archiveEntry.classList.add('readonly-back');
      stripOps.append(archiveEntry);
      strip.append(stripOps);
    }
    if (isReadOnly) nameRow.append(element('span', '只读', 'meta-flag'));
    main.append(strip);
    if (options.insideDrawer) plans = { refresh: options.refreshPlans };
    else plans ??= customerFollowups({
      request, id: customer.id, signal, onAccessLost: customerGone,
      onSnapshot(data) { contextData = data; refreshContext?.(); },
      onRestriction(mode) {
        const blocked = ['stop', 'wait', 'closed'].includes(mode);
        if (blocked === planRestricted || signal.aborted) return;
        planRestricted = blocked;
        if (blocked) running?.abort();
        draw();
      },
    });
    // 企微侧栏把跟进计划放到军师下方，首屏留给军师。
    const planPanel = options.insideDrawer ? null : plans.mount(detail);
    if (planPanel && customerId) main.append(planPanel);

    // 2. 待处理 AI 建议条（升级 S/A、休眠、成交建议直接在侧边栏一键采纳）
    const pendingSuggestions = [customer.aiPendingSuggestion, customer.gradeSuggestion].filter(Boolean);
    for (const suggestion of pendingSuggestions) {
      const sCard = element('section', undefined, 'detail-card suggestion-card');
      const sHead = element('div', undefined, 'card-heading');
      const titleText = suggestion.type === 'grade'
        ? '建议改为 ' + suggestion.grade + ' 级'
        : stageLabels[suggestion.type] || '待确认建议';
      sHead.append(element('span', 'AI 建议', 'ai-label'), element('strong', titleText));
      sCard.append(sHead);
      if (suggestion.reason) sCard.append(element('p', endReasons[suggestion.reason] || suggestion.reason));
      if (suggestion.quote) sCard.append(element('p', '“' + suggestion.quote + '”', 'portrait-quote'));
      if (!isReadOnly && suggestion.signature) {
        const sOps = element('div', undefined, 'inline-actions');
        const adoptBtn = actionButton(suggestion.type === 'won' ? '去登记成交 →' : '一键采纳', async () => {
          if (suggestion.type === 'won' || (suggestion.type === 'sleeping' && !suggestion.wakeAt)) {
            location.href = homePath + 'c/' + encodeURIComponent(customer.id);
            return;
          }
          adoptBtn.disabled = true;
          try {
            const payload = {
              version: detail.version,
              signature: suggestion.signature,
              decision: 'accept',
              ...(suggestion.type === 'sleeping' && suggestion.wakeAt ? { wakeAt: suggestion.wakeAt } : {}),
            };
            const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm/suggestion', {
              method: 'POST', json: payload, signal,
            });
            if (signal.aborted) return;
            detail = { ...detail, version: res.version, customer: { ...detail.customer, ...res.customer } };
            toast('已采纳 AI 建议');
            draw();
          } catch (err) {
            if (!signal.aborted) toast(err.message || '采纳失败');
          } finally {
            if (!signal.aborted) adoptBtn.disabled = false;
          }
        });
        adoptBtn.classList.add('cobalt-soft', 'inline-mini-btn');
        const skipBtn = actionButton('忽略', async () => {
          skipBtn.disabled = true;
          try {
            const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm/suggestion', {
              method: 'POST', json: { version: detail.version, signature: suggestion.signature, decision: 'dismiss' }, signal,
            });
            if (signal.aborted) return;
            detail = { ...detail, version: res.version, customer: { ...detail.customer, ...res.customer } };
            toast('已忽略建议');
            draw();
          } catch (err) {
            if (!signal.aborted) toast(err.message || '操作失败');
          } finally {
            if (!signal.aborted) skipBtn.disabled = false;
          }
        });
        skipBtn.classList.add('quiet', 'inline-mini-btn');
        sOps.append(adoptBtn, skipBtn);
        sCard.append(sOps);
      }
      main.append(sCard);
    }

    // 3. 截图和录音入口。只有服务端确认有合格的新发言才自动提问。
    const shotList = element('ul', undefined, 'screenshot-batches');
    const receiptSlot = element('div');

    function drawReceipt() {
      receiptSlot.replaceChildren();
      if (!lastReceiptText) return;
      const bar = element('div', undefined, 'sidebar-receipt');
      bar.setAttribute('role', 'status');
      bar.append(iconSvg('check', 13), element('span', lastReceiptText));
      receiptSlot.append(bar);
    }
    drawReceipt();

    function drawBatches() {
      shotList.replaceChildren(...batches.map((batch, index) => {
        const item = element('li', undefined, 'status-badge info');
        item.append(element('span', '截图 ' + batch.count + ' 条'));
        const remove = element('button', '×', 'chip-remove');
        Object.assign(remove, { type: 'button', ariaLabel: '移除这批截图' });
        remove.addEventListener('click', () => { batches.splice(index, 1); drawBatches(); });
        item.append(remove);
        return item;
      }));
      if (!contextBatches.length) return;
      const reused = element('li', undefined, 'status-badge info');
      reused.append(element('span', '复用历史截图 ' + contextBatches.length + ' 批'));
      const clear = element('button', '×', 'chip-remove');
      Object.assign(clear, { type: 'button', ariaLabel: '不带历史截图' });
      clear.addEventListener('click', () => { contextBatches.length = 0; drawBatches(); });
      reused.append(clear);
      shotList.append(reused);
    }

    drawBatches();
    const picker = element('input');
    Object.assign(picker, { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true });
    const audioPicker = element('input');
    Object.assign(audioPicker, { type: 'file', accept: mobileAudioAccept+',.md', hidden: true });

    const pickBtn = actionButton('', () => picker.click());
    pickBtn.classList.add('sidebar-feed-btn');
    pickBtn.append(iconSvg('camera', 13), element('span', '贴图 / 选截图'));
    const audioBtn = actionButton('', () => audioPicker.click());
    audioBtn.classList.add('sidebar-feed-btn');
    audioBtn.append(iconSvg('mic', 13), element('span', '传录音'));

    // 截图后台识别的状态条：识别中、待核对、失败都在投喂区里处理，核对保存后照常走回执和问军师。
    const shotStrip = screenshotsAllowed && !isReadOnly && !options.insideDrawer
      ? shotJobStrip({ request, customerId: customer.id, customerName: customer.name, signal: viewSignal,
        onReceipt: receipt => void afterScreenshots(receipt) })
      : null;
    if (!isReadOnly && !options.insideDrawer) {
      const feedBar = element('section', undefined, 'sidebar-feed-bar');
      feedBar.setAttribute('aria-label', '快捷投喂区');
      const feedBtns = element('div', undefined, 'sidebar-feed-actions');
      if (screenshotsAllowed) feedBtns.append(pickBtn, picker);
      if (actions?.uploadRecording !== false) feedBtns.append(audioBtn, audioPicker);
      if (screenshotsAllowed && actions?.uploadRecording !== false) feedBtns.append(actionButton('待补录音',()=>
        callPendingList({request,signal:viewSignal,customerId:customer.id,
          onSelect:slot=>void openPendingCall(slot,request,viewSignal,()=>draw())})));

      const feedFoot = element('div', undefined, 'sidebar-feed-foot');
      feedFoot.append(element('small', '支持 Ctrl+V 直接贴图或拖入截图/录音'));
      if (screenshotsAllowed && !isRestricted) {
        const chainLabel = element('label', undefined, 'sidebar-chain-toggle');
        const chainBox = element('input');
        chainBox.type = 'checkbox';
        chainBox.checked = autoChainCoach;
        chainBox.addEventListener('change', () => { autoChainCoach = chainBox.checked; });
        chainLabel.append(chainBox, element('span', '截图后问军师'));
        feedFoot.append(chainLabel);
      }
      feedBar.append(feedBtns, feedFoot, ...(shotStrip ? [shotStrip.root] : []), shotList, receiptSlot);
      main.append(feedBar);
    }

    // 4. 双 Tab 切换：[ AI 军师 | 画像与速记 ]
    const tabBar = segmentedTabs({
      ariaLabel: '侧边栏功能切换',
      activeKey: activeSidebarTab,
      items: [
        { key: 'coach', label: 'AI 军师' },
        { key: 'profile', label: '画像与速记' },
      ],
      onChange(next) {
        if (uploading || running) return toast('请等待当前操作结束后切换');
        activeSidebarTab = next;
        draw();
      },
    });
    if (!options.insideDrawer) main.append(tabBar);

    // ==================== 共用函数：上传截图 & 上传录音 ====================
    let askTrigger = null;
    const submit = actionButton('', () => {});
    submit.type = 'submit';
    submit.classList.add('primary');
    submit.append(iconSvg('sparkles', 13), element('span', '生成建议与草稿'));
    if (isRestricted || isReadOnly || coachLocked) {
      submit.dataset.locked = 'true';
      submit.disabled = true;
    }
    function syncSubmitState() {
      submit.disabled = Boolean(running) || uploading || submit.dataset.locked === 'true';
    }

    async function handleScreenshots(files) {
      if (!screenshotsAllowed || isReadOnly || uploading || running) return;
      const busy = shotStrip?.blocked();
      if (busy) return void toast(busy);
      let result = null;
      uploading = true;
      pickBtn.disabled = true;
      pickBtn.replaceChildren(iconSvg('camera', 13), element('span', '正在上传…'));
      syncSubmitState();
      try {
        const path = '/customers/' + encodeURIComponent(customer.id) + '/screenshots';
        // 后台识别时服务端立即返回「识别中」，识别好了由状态条打开核对。
        result = await sendScreenshots({ request, path, files, signal });
        if (!result || signal.aborted) return;
        // 服务端复核过的历史批次，自动带进下一轮军师。
        for (const id of uploadReceipt(result).contextBatchIds) if (!contextBatches.includes(id)) contextBatches.push(id);
        drawBatches();
        if (['recognizing', 'all_reused'].includes(result.status)) return;
        if (result.status === 'pending_confirmation') {
          if (!Array.isArray(result.messages)) return;
          result = await reviewScreenshots({ request, path,
            signal: viewSignal, customerName: customer.name, draft: { ...result, multiImage: files.length > 1, originals: files } });
        }
      } catch (error) {
        if (signal.aborted) return;
        if (streamRevocation(error.code) === 'customer') return customerGone();
        toast(error.message);
        return;
      } finally {
        uploading = false;
        pickBtn.disabled = false;
        pickBtn.replaceChildren(iconSvg('camera', 13), element('span', '贴图 / 选截图'));
        syncSubmitState();
      }
      // ask 会检查上传锁，必须在 finally 解锁后再启动。
      await afterScreenshots(result);
    }

    // 截图入档后：更新版本、记批次和回执、刷新计划，符合条件时接着问军师。
    async function afterScreenshots(result) {
      if (!result || signal.aborted) return;
      if (Number.isSafeInteger(result.customerVersion) && detail) {
        detail = { ...detail, version: result.customerVersion };
      }
      const mayAsk = screenshotCoachEligible(result);
      const inserted = Number(result.insertedCount) || 0;
      const dedup = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
      if (result.batchId && !batches.some(b => b.batchId === result.batchId)) batches.push({ batchId: result.batchId, count: inserted + dedup });
      drawBatches();
      lastReceiptText = savedText(result, { painPoint: result.painPointRecorded === true });
      if (!mayAsk && !isRestricted && autoChainCoach) lastReceiptText += ' · 可手动问军师';
      drawReceipt();
      void plans.refresh();
      toast(lastReceiptText);
      if (mayAsk && autoChainCoach && !isRestricted && !planRestricted && !uploading && !running && !signal.aborted && await verifyContact()) {
        if (activeSidebarTab !== 'coach' || viewSignal.aborted) {
          activeSidebarTab = 'coach';
          draw(true);
        } else void askTrigger?.();
      }
    }

    async function handleAudioFile(file) {
      if (!file || isReadOnly || actions?.uploadRecording === false || uploading) return;
      let ext;
      if(isTranscriptFile(file))return openSpeakerReview({id:customer.id,request,signal:viewSignal,file,
        onSaved:()=>{void plans.refresh();draw();}});
      try { ext = mobileAudioExtension(file); } catch (error) { return toast(error.message); }
      uploading = true;
      audioBtn.disabled = true;
      audioBtn.replaceChildren(iconSvg('mic', 13), element('span', '上传中…'));
      syncSubmitState();
      try {
        const uploaded = await uploadRecordingFile({ file, extension: ext, id: customer.id, request, signal,
          occurredAt: new Date().toISOString(), progress: stage => {
            if (!signal.aborted) audioBtn.replaceChildren(iconSvg('mic', 13), element('span', stage));
          } });
        if (signal.aborted) return;
        if (Number.isSafeInteger(uploaded?.version)) detail = { ...detail, version: uploaded.version };
        void plans.refresh();
        lastReceiptText = '通话录音已上传，处理状态可在客户档案查看';
        drawReceipt();
        toast('通话录音已上传入档');
      } catch (error) {
        if (!signal.aborted) toast(recordingUploadError(error));
      } finally {
        uploading = false;
        audioBtn.disabled = false;
        audioBtn.replaceChildren(iconSvg('mic', 13), element('span', '传录音'));
        syncSubmitState();
      }
    }

    picker.addEventListener('change', () => {
      const files = Array.from(picker.files || []);
      picker.value = '';
      if (files.length) void handleScreenshots(files);
    });
    audioPicker.addEventListener('change', () => {
      const file = audioPicker.files?.[0];
      audioPicker.value = '';
      if (file) void handleAudioFile(file);
    });

    // 全局 Ctrl+V 贴图 + 拖拽截图/录音投喂
    if (!isReadOnly && !options.insideDrawer) {
      window.addEventListener('paste', event => {
        if (!screenshotsAllowed || uploading || running) return;
        const items = Array.from(event.clipboardData?.items || []);
        const imgs = items.filter(item => item.kind === 'file' && /^image\/(jpeg|png|webp)$/i.test(item.type))
          .map(item => item.getAsFile()).filter(Boolean);
        if (!imgs.length) return;
        event.preventDefault();
        void handleScreenshots(imgs);
      }, { signal: viewSignal });

      main.addEventListener('dragover', event => {
        if (!event.dataTransfer?.types?.includes('Files')) return;
        event.preventDefault();
        main.classList.add('sidebar-drop-active');
      }, { signal: viewSignal });
      main.addEventListener('dragleave', event => {
        if (event.relatedTarget && main.contains(event.relatedTarget)) return;
        main.classList.remove('sidebar-drop-active');
      }, { signal: viewSignal });
      main.addEventListener('drop', event => {
        main.classList.remove('sidebar-drop-active');
        const dropped = Array.from(event.dataTransfer?.files || []);
        if (!dropped.length) return;
        event.preventDefault();
        const imgs = dropped.filter(f => /^image\/(jpeg|png|webp)$/i.test(f.type));
        const audio = dropped.find(f => /^audio\//i.test(f.type) || /\.(m4a|mp3|wav|aac|amr|ogg|md)$/i.test(f.name || ''));
        if (imgs.length) void handleScreenshots(imgs);
        else if (audio) void handleAudioFile(audio);
        else toast('请拖入 JPG/PNG/WebP 聊天截图或通话录音文件');
      }, { signal: viewSignal });
    }

    // ==================== TAB 1: AI 军师 + 画像缺口雷达 ====================
    if (activeSidebarTab === 'coach') {
      const form = element('form', undefined, 'detail-card sidebar-ask');
      form.noValidate = true;
      const context = element('div');
      const revision = () => (options.getContext?.() || contextData)?.mediaRevision;
      const outdated = state => state?.mediaRevision && revision() && state.mediaRevision !== revision();
      let refreshResult;
      refreshContext = () => {
        if (viewSignal.aborted) return;
        if (isRestricted !== Boolean(actions?.coach === false || customer.contactRestricted || planRestricted || options.contactBlocked?.())) return draw();
        const data = options.getContext?.() || contextData;
        if (data || options.onProfile) context.replaceChildren(mobileCoachContext(data,options));
        if (lastAnswer && !lastAnswer.invalidated && outdated(lastAnswer)) refreshResult?.(lastAnswer);
      };
      options.onContextReady?.(refreshContext);
      refreshContext();
      if (!isRestricted && !isReadOnly) form.append(context);
      const askHead = element('div', undefined, 'sidebar-ask-head');
      askHead.append(element('h2', '想怎么跟进？'), element('small', '可直接提问', 'stage-label'));
      form.append(askHead);

      if (isRestricted) {
        form.append(element('p', '当前不宜主动联系，军师已暂停主动跟进建议。', 'coverage warn'));
      }
      if (detail.evidenceCoverage === 'none' && !isRestricted) {
        form.append(element('p', '暂无存档聊天。可先在聊天区上传截图，或在下方粘贴聊天文本。', 'coverage'));
      }

      // 6 维画像缺口雷达：点缺口维度直接让军师生成自然过渡套话！
      const missingDims = portraitData?.fields
        ? sidebarPortraitSpecs.filter(([k]) => !portraitData.fields[k]?.value)
        : [];
      const question = element('textarea');
      Object.assign(question, { rows: 2, placeholder: '客户想先试用，怎么约下次沟通？', maxLength: 600 });
      const questionCount = lengthCounter(question, coachLimits.question);
      question.value = coachDraft.question;
      questionCount.update();
      question.addEventListener('input', () => { coachDraft.question = question.value; });

      const gaps = element('div');
      if (missingDims.length && !isRestricted && !isReadOnly) {
        const gapBox = element('div', undefined, 'sidebar-gaps');
        gapBox.append(element('small', '还可以问'));
        const gapRow = element('div', undefined, 'quick-chips');
        for (const [, label] of missingDims.slice(0, 4)) {
          const gBtn = actionButton('+ 问' + label.replace(/与.*|\/.*/, ''), () => {
            question.value = '请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口';
            coachDraft.question = question.value;
            questionCount.update();
            void ask();
          });
          gBtn.classList.add('quick-chip', 'gap-chip');
          gapRow.append(gBtn);
        }
        gapBox.append(gapRow);
        gaps.append(gapBox);
      }

      // Batch 3 官方 5 快捷场景
      const presetRow = element('div', undefined, 'mc-scenes');
      presetRow.setAttribute('role', 'group');
      presetRow.setAttribute('aria-label', '军师快捷场景');
      const presetButtons = [];
      const sceneIcons = {icebreak:'message',pain_call:'call',objection:'shield',group_lock:'people',after_call:'mic'};
      for (const [key, label] of [...coachPresets,['','自由提问']]) {
        const chip = actionButton(label, () => {
          activePreset = activePreset === key ? '' : key;
          if (!key) question.focus?.();
          for (const item of presetButtons) item.btn.setAttribute('aria-pressed', String(item.key === activePreset));
        });
        chip.replaceChildren(iconSvg(sceneIcons[key] || 'edit',15),element('span',label));
        chip.setAttribute('aria-pressed', String(activePreset === key));
        chip.disabled = isRestricted || isReadOnly;
        presetButtons.push({ key, btn: chip });
        presetRow.append(chip);
      }

      const questionLabel = element('label','补充问题（选填）','mc-question');
      questionLabel.append(question, questionCount.note);

      // 折叠粘贴文本备用（截图与录音已提到顶部 1 秒投喂栏）
      const attach = element('details', undefined, 'sidebar-attach');
      attach.append(element('summary', '粘贴文字聊天记录（选填）'));
      const attachBody = element('div', undefined, 'sidebar-attach-body');
      const pasted = element('textarea');
      Object.assign(pasted, { rows: 3, placeholder: '把最近的微信聊天文字粘贴进来…' });
      const pastedCount = lengthCounter(pasted, coachLimits.pastedText);
      pasted.value = coachDraft.pasted;
      pastedCount.update();
      attach.open = Boolean(pasted.value);
      pasted.addEventListener('input', () => { coachDraft.pasted = pasted.value; });
      const pastedLabel = element('label', '聊天文本');
      pastedLabel.append(pasted, pastedCount.note);
      attachBody.append(pastedLabel);
      attach.append(attachBody);

      const quickSave = actionButton('', async () => {
        const text = pasted.value.trim();
        if (!text) {
          attach.open = true;
          pasted.focus();
          return toast('请先粘贴聊天内容再记入跟进');
        }
        if (Array.from(text).length > 2000) return toast('速记内容请控制在 2000 字以内');
        quickSave.disabled = true;
        try {
          const updated = await request('/customers/' + encodeURIComponent(customer.id) + '/quick-note', {
            method: 'POST', json: { version: detail.version, text, quickTags: [], source: 'paste' }, signal,
          });
          if (!signal.aborted && updated?.customer) detail = updated;
          if (!signal.aborted) { toast('已顺便记入跟进动态'); void plans.refresh(); }
        } catch (error) {
          if (!signal.aborted) toast(error.message || '跟进记入失败');
        } finally {
          if (!signal.aborted) quickSave.disabled = isReadOnly;
        }
      });
      quickSave.disabled = isReadOnly;
      quickSave.append(iconSvg('bolt', 13), element('span', '顺便记跟进'));

      const stop = actionButton('停止', () => running?.abort());
      stop.hidden = true;
      const formActions = element('div', undefined, 'inline-actions');
      formActions.append(submit);
      if (!isReadOnly && actions?.quickNote !== false) attachBody.append(quickSave);

      form.append(presetRow, questionLabel, attach, formActions);
      const security = element('small',undefined,'mc-hint');
      security.append(iconSvg('lock',13),element('span','仅供内部参考，不会自动回复客户'));
      form.append(security);
      if (missingDims.length) form.append(gaps);

      const answer = element('section', undefined, 'sidebar-answer');
      answer.setAttribute('aria-label','军师的回答');
      const revise = element('div',undefined,'mc-line mc-revise');
      const editLabel = () => conversationId ? '继续追问' : '调整问题';
      const edit = actionButton('调整问题',() => {
        form.hidden = !form.hidden;
        edit.textContent = form.hidden ? editLabel() : '收起问题';
        edit.setAttribute('aria-expanded',String(!form.hidden));
        if (!form.hidden) question.focus?.({preventScroll:true});
      });
      const retry = actionButton('重新生成',event => void ask(event));
      const fresh = actionButton('开启新对话',() => {
        if (running || signal.aborted) return;
        conversationId = '';
        lastTurn = lastAnswer = null;
        coachDraft.question = '';
        draw();
      });
      fresh.hidden = true;
      revise.append(edit,retry,fresh);
      answer.hidden = true;
      revise.hidden = true;

      function confirmSendDraft(recipient, content) {
        return pageConfirm('将直接发送到「' + (recipient || '当前客户') + '」的单聊会话，发送前请核对收件人与内容：\n\n' + content,
          { title: '确认发送到当前聊天', okLabel: '确认发送', signal });
      }

      function attachPostFollowPrompt(card) {
        if (isReadOnly || blockedPlan || card.querySelector('.sidebar-post-follow')) return;
        const today = shanghaiDay();
        const bar = element('div', undefined, 'sidebar-post-follow');
        bar.append(element('small', '顺手排下次跟进？'));
        const row = element('div', undefined, 'quick-chips');
        const opts = [
          ['明天', nextBusinessDay()],
          ['+3工作日', addBusinessDays(today, 3)],
          ['+7天', sidebarShiftDays(today, 7)],
        ];
        for (const [label, day] of opts) {
          const b = actionButton(label, async () => {
            b.disabled = true;
            try {
              const updated = await request('/customers/' + encodeURIComponent(customer.id) + '/quick-note', {
                method: 'POST',
                json: { version: detail.version, text: '已发送 AI 军师回复话术', quickTags: [], source: 'note', nextFollowAt: day },
                signal,
              });
              if (!signal.aborted && updated?.customer) detail = updated;
              if (!signal.aborted) {
                bar.replaceChildren(element('small', '✓ 已排期至 ' + day));
                void plans.refresh();
                toast('已排下次跟进：' + day);
              }
            } catch (err) {
              if (!signal.aborted) { b.disabled = false; toast(err.message || '排期失败'); }
            }
          });
          b.classList.add('quick-chip');
          row.append(b);
        }
        bar.append(row);
        card.append(bar);
      }

      function renderAnswer(state) {
        if (viewSignal.aborted || signal.aborted || options.contactBlocked?.() || planRestricted || isRestricted || isReadOnly) return;
        const parts = [mobileCoachProgress(state,stop)];
        form.hidden = true;
        answer.hidden = false;
        revise.hidden = state.status === 'streaming' || coachLocked;
        edit.textContent = editLabel();
        fresh.hidden = !conversationId;
        edit.setAttribute('aria-expanded','false');
        retry.textContent = state.status === 'error' ? '重试' : '重新生成';
        if (state.status !== 'done') {
          if (state.status === 'error') {
            const error = element('p',state.error.message,'coverage danger');
            error.setAttribute('role','alert');
            parts.push(error);
          }
          answer.replaceChildren(...parts);
          return;
        }
        if (state.invalidated || outdated(state)) {
          state.invalidated = true;
          parts.push(element('p','沟通材料已更新，上一版草稿已收起，请重新生成。','coverage warn'));
          if (state.planReceipt && options.onProfile) parts.push(actionButton('查看已保存的计划',options.onProfile));
          answer.replaceChildren(...parts);
          return;
        }
        const reasons = [];
        if (state.meta?.invalidatedReason) parts.push(element('p','沟通材料已变化，之前的对话不再沿用，本次已按最新资料回答。','coverage warn'));
        if (state.meta?.missingCalls > 0) reasons.push(element('p','有 '+state.meta.missingCalls+
          ' 次通话缺少完整转写，涉及约定请先核实。','coverage warn'));
        if (state.meta?.preset) {
          const label = coachPresets.find(([k]) => k === state.meta.preset)?.[1] || state.meta.preset;
          reasons.push(element('span', '场景 · ' + label, 'status-badge info'));
        }
        if (state.meta?.knowledgeStatus === 'partial') {
          reasons.push(element('p', '部分知识库文档未读取，已参考已连通资料给出建议。', 'coverage warn'));
        } else if (state.meta?.knowledgeStatus && state.meta.knowledgeStatus !== 'matched') {
          reasons.push(element('p','未匹配到知识库，请核对后使用。','coverage'));
        }
        for (const name of ['approach', 'diagnosis']) {
          const text = state.text[name];
          if (!text && state.section !== name) continue;
          const card = element('article', undefined, 'coach-section');
          card.append(element('h3', name === 'approach' ? '下一步' : '判断依据'), element('p', text, 'pre-line' + (state.status === 'streaming' && state.section === name ? ' typing' : '')));
          if (name === 'approach' && state.status === 'done' && text?.trim() && options.onNextStep && options.canPlan?.() &&
              !isReadOnly && !isRestricted && !coachDraftNeedsPriceCheck({text})) {
            if (state.planReceipt) {
              card.append(element('strong','已转为内部计划','mc-ok'),
                element('small',state.planReceipt.title,'detail-meta'),
                actionButton('查看计划',options.onProfile));
            } else card.append(actionButton('转为内部计划', () => {
              if (!signal.aborted && !planRestricted && options.canPlan?.()) options.onNextStep(text,changed=>{
                if (signal.aborted || state !== lastAnswer || options.contactBlocked?.()) return;
                state.planReceipt=changed;
                if (!viewSignal.aborted) renderAnswer(state);
                else draw();
              });
              else if (!signal.aborted) toast('客户状态已变化，请重新核对。');
            }));
          }
          reasons.push(card);
        }
        const knowledge = state.meta?.knowledge || [];
        const drafts = state.drafts.filter(item => item.text.trim());
        if (!drafts.length) parts.push(element('p','本次没有可用的回复草稿，可调整问题再试。','coverage'));
        if (drafts.length > 1) {
          const choices = element('div',undefined,'mc-options');
          choices.setAttribute('role','group');
          choices.setAttribute('aria-label','切换回复草稿');
          drafts.forEach((draft,i) => {
            const choice = actionButton('草稿 ' + (i+1),() => {selectedDraft = i; renderAnswer(state);});
            choice.setAttribute('aria-pressed',String(selectedDraft === i));
            choices.append(choice);
          });
          parts.push(choices);
        }
        drafts.forEach((draft, index) => {
          const card = element('article', undefined, 'detail-card draft-card');
          card.hidden = index !== selectedDraft;
          const content = element('p', draft.text, 'draft-text pre-line');
          card.append(element('h3', '回复草稿 ' + (index + 1)));
          if (Array.isArray(draft.redline) && draft.redline.length) {
            const warn = element('div', undefined, 'redline-warn-bar');
            const labels = draft.redline.map(r => (r.level || '提醒') + ' · ' + redlineLabel(r.category || '')).join('、');
            warn.append(iconSvg('shield', 13), element('span', '合规提醒：' + labels + '，发送前请微调措辞'));
            card.append(warn);
          }
          card.append(content);
          if (draft.refs.length) card.append(sidebarReferences(knowledge, draft.refs));
          if (coachDraftNeedsPriceCheck(draft)) {
            const warning = element('div', undefined, 'redline-warn-bar');
            warning.append(iconSvg('shield', 13), element('span', '待核价 · 请核对产品与价格依据，此条不能快捷复制或发送'));
            card.append(warning);
            parts.push(card);
            return;
          }
          const actions = element('div', undefined, 'inline-actions');
          if (bridge.sendText && !isReadOnly && !isRestricted) {
            const send = actionButton('发到聊天', async () => {
              send.disabled = true;
              try {
                const confirmed = await confirmSendDraft(customer.name, draft.text);
                if (!confirmed || signal.aborted || planRestricted || options.contactBlocked?.() || !content.isConnected || coachDraftNeedsPriceCheck(draft)) return;
                if (!await verifyContact() || signal.aborted || planRestricted || options.contactBlocked?.() || !content.isConnected || state.invalidated || outdated(state)) return;
                send.textContent = '正在发送…';
                await bridge.sendText(draft.text);
                if (!signal.aborted && content.isConnected) {
                  toast('已发送到当前聊天');
                  attachPostFollowPrompt(card);
                }
              } catch (error) { if (!signal.aborted && content.isConnected) toast(error.message); }
              finally { send.disabled = false; send.textContent = '发到聊天'; }
            });
            send.classList.add('primary');
            actions.append(send);
          }
          actions.append(actionButton('复制', async () => {
            if (signal.aborted || viewSignal.aborted || planRestricted || options.contactBlocked?.() || state.invalidated || outdated(state)) return;
            const status = await copyDraftText(draft.text, navigator.clipboard, () => {
              if (signal.aborted || !content.isConnected) return;
              const range = document.createRange();
              range.selectNodeContents(content);
              const selection = window.getSelection();
              selection.removeAllRanges();
              selection.addRange(range);
            });
            if (!signal.aborted && content.isConnected) {
              toast(status === 'copied' ? '已复制' : '已选中，请长按复制');
            }
          }));
          card.append(actions);
          parts.push(card);
        });
        answer.replaceChildren(...parts,...reasons,security);
      }

      async function ask(event) {
        event?.preventDefault?.();
        if (viewSignal.aborted || running || uploading || isReadOnly || isRestricted || options.contactBlocked?.() || submit.dataset.locked === 'true' || signal.aborted) return;
        const token = currentToken();
        if (!token) return;
        const { body: input, error } = coachRequest({
          customerId: customer.id,
          pastedText: pasted.value,
          question: question.value,
          preset: activePreset,
          batchIds: batches.map(batch => batch.batchId),
          contextBatchIds: contextBatches,
          conversationId,
          requestId: coachRequestId(),
        });
        if (error) return toast(error);
        const body = coachRetryBody(lastTurn, input);
        selectedDraft = 0;
        lastAnswer = null;
        running = new AbortController();
        const stopOnLeave = () => running?.abort();
        signal.addEventListener('abort', stopOnLeave, { once: true });
        syncSubmitState();
        stop.hidden = false;
        const state = createCoachState();
        state.expectedCustomerId=customer.id;
        state.expectedRequestId=body.requestId;
        state.mediaRevision=revision();
        let rendered = '';
        const parser = createSseParser(item => {
          applyCoachEvent(state, item);
          if (state.status === 'error' && streamRevocation(state.error?.code)) return running?.abort();
          const page = [state.status,state.section,!!state.meta,!!state.drafts.length].join('|');
          if (rendered !== page && state.status === 'streaming') renderAnswer(state);
          rendered = page;
        });
        renderAnswer(state);
        if (answer.isConnected) answer.scrollIntoView?.({block:'nearest'});
        try {
          await openStream('/sidebar/coach', { json: body, signal: running.signal, token, onChunk: chunk => parser.feed(chunk) });
          finishCoach(state);
        } catch (failure) {
          if (state.status === 'streaming') {
            state.status = 'error';
            state.error = { code: failure.code, message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message };
          }
          const action = coachErrorAction(failure.code);
          if (action === 'disable') submit.dataset.locked = 'true';
          if (action === 'screenshots') { batches.length = contextBatches.length = 0; drawBatches(); }
        } finally {
          if (state.meta?.conversationId) conversationId = state.meta.conversationId;
          // 会话或材料已失效时，下一次提问从新对话开始。
          if (['INVALID_ARGUMENT', 'EVIDENCE_REVOKED', 'BATCH_NOT_CONFIRMED'].includes(state.error?.code)) conversationId = '';
          lastTurn = { body, code: state.error?.code };
          signal.removeEventListener('abort', stopOnLeave);
          running = null;
          stop.hidden = true;
          syncSubmitState();
          submit.replaceChildren(iconSvg('sparkles', 13), element('span', '重新生成'));
        }
        if (signal.aborted) return;
        const revoke = streamRevocation(state.error?.code);
        if (revoke === 'session') return revokeSession(token, state.error.message);
        if (revoke === 'customer') return customerGone();
        if (state.error?.code && coachErrorAction(state.error.code) === 'disable') {
          coachLocked = true;
          submit.dataset.locked = 'true';
          syncSubmitState();
        }
        if (planRestricted || options.contactBlocked?.() || isRestricted || isReadOnly) return;
        lastAnswer = state;
        if (viewSignal.aborted) draw();
        else renderAnswer(state);
      }
      askTrigger = ask;
      if (options.insideDrawer) options.ready?.(receipt => {
        if (!screenshotCoachEligible(receipt) || signal.aborted || running || uploading) return;
        if (receipt.batchId && !batches.some(batch => batch.batchId === receipt.batchId)) {
          batches.push({ batchId: receipt.batchId, count: receipt.insertedCount });
        }
        void ask();
      });
      form.addEventListener('submit', ask);
      refreshResult = renderAnswer;
      main.append(answer,revise,form);
      if (lastAnswer && !isRestricted && !isReadOnly) renderAnswer(lastAnswer);
    } else {
      // ==================== TAB 2: 6 维画像 + 三层标签 + 30 秒速记排期 ====================
      if (!isReadOnly && actions?.quickNote !== false) {
        const noteCard = element('form', undefined, 'detail-card');
        noteCard.append(element('h2', '30 秒跟进速记'));
        const selectedTags = noteDraft.tags;
        const chipRow = element('div', undefined, 'quick-chips');
        for (const tag of sidebarQuickTags) {
          const btn = actionButton(tag, () => {
            if (selectedTags.has(tag)) selectedTags.delete(tag);
            else selectedTags.add(tag);
            btn.setAttribute('aria-pressed', String(selectedTags.has(tag)));
          });
          btn.classList.add('quick-chip');
          btn.setAttribute('aria-pressed', String(selectedTags.has(tag)));
          chipRow.append(btn);
        }
        let pickedDate = noteDraft.day;
        const dateRow = element('div', undefined, 'quick-chips');
        if (!blockedPlan) {
          const today = shanghaiDay();
          const dateBtns = [];
          for (const [label, day] of [['明天', nextBusinessDay()], ['+3工作日', addBusinessDays(today, 3)], ['+7天', sidebarShiftDays(today, 7)]]) {
            const db = actionButton('下次 ' + label, () => {
              noteDraft.day = pickedDate = pickedDate === day ? '' : day;
              for (const item of dateBtns) item.btn.setAttribute('aria-pressed', String(item.day === pickedDate));
            });
            db.classList.add('quick-chip');
            db.setAttribute('aria-pressed', String(pickedDate === day));
            dateBtns.push({ day, btn: db });
            dateRow.append(db);
          }
        }
        const noteInput = element('textarea');
        noteInput.rows = 2;
        noteInput.value = noteDraft.text;
        noteInput.addEventListener('input', () => { noteDraft.text = noteInput.value; });
        noteInput.maxLength = 2000;
        noteInput.placeholder = '记一条跟进要点（可仅点标签 + 排期）…';
        const saveNoteBtn = element('button', '保存跟进', 'action primary');
        saveNoteBtn.type = 'submit';
        noteCard.append(chipRow, ...(blockedPlan ? [] : [dateRow]), noteInput, saveNoteBtn);
        noteCard.addEventListener('submit', async event => {
          event.preventDefault();
          const text = noteInput.value.trim();
          if (!text && !selectedTags.size) return toast('请填写跟进内容或点选至少一个标签');
          saveNoteBtn.disabled = true;
          try {
            const updated = await request('/customers/' + encodeURIComponent(customer.id) + '/quick-note', {
              method: 'POST',
              json: {
                version: detail.version,
                text,
                quickTags: [...selectedTags],
                source: 'note',
                ...(pickedDate && !blockedPlan ? { nextFollowAt: pickedDate } : {}),
              },
              signal,
            });
            if (!signal.aborted && updated?.customer) detail = updated;
            if (!signal.aborted) {
              toast(pickedDate ? '已保存并排期至 ' + pickedDate : '跟进速记已保存');
              noteDraft.text = noteDraft.day = '';
              selectedTags.clear();
              draw();
            }
          } catch (err) {
            if (!signal.aborted) toast(err.message || '保存失败');
          } finally {
            if (!signal.aborted) saveNoteBtn.disabled = false;
          }
        });
        main.append(noteCard);
      }

      // Live 6-Dim Portrait inside Sidebar
      const pCard = element('section', undefined, 'detail-card');
      const pFields = portraitData?.fields || {};
      const filled = sidebarPortraitSpecs.filter(([k]) => Boolean(pFields[k]?.value)).length;
      const pHead = element('div', undefined, 'card-heading');
      pHead.append(element('h2', '6 维客户画像'), element('span', 'AI 已提取 ' + filled + '/6', 'status-badge ' + (filled >= 4 ? 'ok' : 'info')));
      pCard.append(pHead);
      const pGrid = element('div', undefined, 'portrait-grid');
      for (const [key, fallbackLabel] of sidebarPortraitSpecs) {
        const f = pFields[key] || {};
        const label = f.label || fallbackLabel;
        const cell = element('div', undefined, 'portrait-cell');
        const ch = element('div', undefined, 'portrait-cell-head');
        const lbl = element('span', undefined, 'card-heading');
        lbl.append(element('span', label));
        if (f.value) lbl.append(element('span', f.manual ? '手动' : 'AI', 'status-badge ' + (f.manual ? '' : 'info')));
        ch.append(lbl);
        if (!isReadOnly && actions?.portrait !== false && portraitData?.version) {
          const ed = actionButton('改', async () => {
            if (portraitBusy) return;
            const cleaned = await pagePrompt('修改「' + label + '」（1–60 字）', f.value || '', { maxLength: 60, okLabel: '保存', signal: viewSignal });
            if (cleaned === null || portraitBusy || signal.aborted) return;
            portraitBusy = true;
            request('/customers/' + encodeURIComponent(customer.id) + '/portrait', {
              method: 'POST', json: { version: portraitData.version, changes: { [key]: { value: cleaned } } }, signal,
            }).then(updated => {
              if (!signal.aborted) { portraitData = updated; toast(label + '已保存'); draw(); }
            }, err => { if (!signal.aborted) toast(err.message || '保存失败'); }).finally(() => { portraitBusy = false; });
          });
          ed.classList.add('quiet', 'inline-mini-btn');
          ch.append(ed);
        }
        cell.append(ch, element('div', f.value || '待沟通明确', 'portrait-val' + (f.value ? '' : ' empty')));
        if (f.quote) cell.append(element('div', '“' + f.quote + '”', 'portrait-quote'));
        pGrid.append(cell);
      }
      pCard.append(pGrid);
      main.append(pCard);

      // 3-Layer Tags
      const { systemTags, productTags, customTags } = extractTagGroups(customer);
      const tagCard = element('section', undefined, 'detail-card');
      tagCard.append(element('h2', '三层标签'));
      tagCard.append(tagPillBar({
        systemTags,
        productTags,
        customTags,
        readOnly: isReadOnly,
        onSave: async ({ customTags: nextCustom, productTags: nextProducts }) => {
          try {
            const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm', {
              method: 'POST', json: { version: detail.version, customTags: nextCustom, productTags: nextProducts }, signal,
            });
            if (signal.aborted) return;
            detail = { ...detail, version: res.version, customer: { ...detail.customer, ...res.customer } };
            toast('标签已更新');
            draw();
          } catch (error) {
            if (!signal.aborted) toast(error.message || '标签保存失败');
          }
        },
      }));
      main.append(tagCard);
    }

    if (planPanel && !customerId) main.append(planPanel);
    show(main);
    if (runCoach) void askTrigger?.();
  }

  start();
}
