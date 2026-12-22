import { callPendingList, openPendingCall } from '../call-timeline.js';
import { addBusinessDays, endReasons, extractTagGroups, nextBusinessDay, planRestriction, shanghaiDay, stageLabels } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { streamRevocation } from '../errors.js';
import { hasWeComEvidence } from '../evidence-logic.js';
import { pagePrompt } from '../page-dialog.js';
import { segmentedTabs, tagPillBar } from '../components.js';
import { actionButton, actionLink, element, emptyState, iconSvg, loading, pageBack, toast } from '../ui.js';
import { homePath } from '../router.js';
import { connectWecom, inWecomClient, loadWecomSdk } from '../wecom.js';
import { chatSheet } from './chat-workspace.js';
import { createCoachChat } from './coach-chat.js';
import { openCoachHistorySheet } from './coach-sheets.js';
import { customerFollowups } from './followup-panel.js';

// 企微侧栏（360px）、客户页军师抽屉与 /c/:id/coach 共用入口：
// 企微侧栏自动识别当前单聊客户并监测切客；首屏即对话式 AI 军师，画像、缺口提问、速记、标签和计划收在第二页签。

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

async function sidebarIdentifyContact({ request, signal, url }) {
  if (inWecomClient(navigator.userAgent)) {
    const ww = await loadWecomSdk();
    return connectWecom({ ww, request, href: location.href, signal });
  }
  const corpId = url?.searchParams?.get('corpId');
  const externalId = url?.searchParams?.get('externalId');
  if (corpId && externalId) return { corpId, externalId, sendText: null };
  return null;
}

export function sidebarPage(options) {
  const {
    request: fetchData,
    openStream,
    signal: pageSignal,
    show,
    url,
    customerId,
    back,
    currentToken = () => null,
    revokeSession = () => {},
    coachDrafts = null,
  } = options;
  if (pageSignal.aborted) return;
  show(loading(customerId ? '正在读取客户…' : '正在识别当前客户…'));

  let bridge = null;
  let detail = null;
  let plans = null;
  let planRestricted = false;
  let planData = null;
  let archive = null;
  let chatSession = null;
  let portraitData = null;
  let portraitLoaded = false;
  let portraitBusy = false;
  let activeSidebarTab = 'coach';
  let autoChainCoach = true;
  let lastContactCheckAt = 0;
  let planSheet = null;
  const noteDraft = { text: '', tags: new Set(), day: '' };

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

  async function request(path, reqOptions) {
    if (reqOptions?.method === 'POST' && !await verifyContact()) throw new Error('未确认当前客户，请重试');
    return fetchData(path, reqOptions);
  }
  request.fetchBlob = fetchData.fetchBlob;

  function customerGone() {
    if (pageSignal.aborted) return;
    if (detail?.customer?.id) coachDrafts?.delete?.(detail.customer.id);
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

  function currentReadOnly() {
    const customer = detail?.customer;
    return Boolean(detail?.readOnly || detail?.canEdit === false || customer?.readOnly || customer?.canEdit === false);
  }

  function currentRestricted() {
    const customer = detail?.customer;
    const actions = detail?.access?.actions;
    return Boolean(actions?.coach === false || customer?.contactRestricted || planRestricted || options.contactBlocked?.());
  }

  function currentRestrictionReason() {
    const customer = detail?.customer;
    if (currentReadOnly()) return '同事负责的客户（只读），仅负责人本人可使用 AI 军师。';
    if (customer?.contactRestricted || planRestricted || options.contactBlocked?.()) {
      return '客户已设勿扰或限制联系，军师已暂停主动跟进建议。';
    }
    if (detail?.access?.actions?.coach === false) return '当前会话或权限不支持对该客户使用 AI 军师。';
    return '';
  }

  async function loadSidebarPortrait(cid) {
    if (!cid || portraitLoaded) return;
    portraitLoaded = true;
    try {
      const data = await request('/customers/' + encodeURIComponent(cid) + '/portrait', { signal });
      if (!signal.aborted && data?.fields) {
        portraitData = data;
        if (detail && activeSidebarTab === 'profile' && !archive) draw();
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

  function attachPostFollowPrompt(card) {
    const customer = detail?.customer;
    if (!customer || currentReadOnly() || planRestricted || planRestriction(customer) || card.querySelector?.('.sidebar-post-follow')) return;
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
            void plans?.refresh?.();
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

  function openHistory() {
    if (signal.aborted || !detail?.customer?.id) return;
    openCoachHistorySheet({
      request,
      signal,
      currentCustomerId: detail.customer.id,
      activeConversationId: chatSession?.getConversationId?.() || '',
      lockCustomer: true,
      onPick: conv => {
        if (activeSidebarTab !== 'coach') {
          activeSidebarTab = 'coach';
          draw();
        }
        chatSession?.hydrateConversation(conv);
      },
      onRevoked: (_code, message) => revokeSession(currentToken(), message),
    });
  }

  function openPlanModal(text, onCreated) {
    if (!plans?.perform || !detail?.customer || currentReadOnly() || currentRestricted()) return;
    const sheet = planSheet = chatSheet('转为内部计划', signal);
    const panelNode = plans.mount(detail);
    sheet.body.append(panelNode);
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
      if (!signal.aborted && activeSidebarTab === 'profile' && !archive) draw();
    }, { once: true });
    sheet.open();
    plans.perform(null, 'create', {
      suggestion: true,
      onCreated: created => {
        onCreated?.(created);
        sheet.close();
      },
      choices: [{
        kind: 'check',
        title: text.trim().split(/[。\n]/)[0].trim().slice(0, 100) || '核对军师建议',
        reason: '来自军师的建议，保存前可修改。默认仅内部核对。',
      }],
    });
  }

  function openPlanOverview() {
    if (options.insideDrawer) {
      options.onProfile?.();
      return;
    }
    if (!customerId) {
      activeSidebarTab = 'profile';
      draw();
      return;
    }
    if (!plans?.mount || !detail) return;
    const sheet = planSheet = chatSheet('跟进计划', signal);
    sheet.body.append(plans.mount(detail));
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
    }, { once: true });
    sheet.open();
  }

  function ensurePlans() {
    if (plans || !detail?.customer?.id) return;
    const cid = detail.customer.id;
    if (options.insideDrawer) {
      plans = { refresh: options.refreshPlans };
      return;
    }
    plans = customerFollowups({
      request,
      id: cid,
      signal,
      onAccessLost: customerGone,
      onSnapshot(data) {
        planData = data;
        chatSession?.notifyContextChanged();
      },
      onRestriction(mode) {
        const blocked = ['stop', 'wait', 'closed'].includes(mode);
        if (blocked === planRestricted || signal.aborted) return;
        planRestricted = blocked;
        if (blocked) {
          chatSession?.syncRestriction(true, '客户已设勿扰或限制联系，军师已暂停主动跟进建议。');
        }
        if (!archive) draw();
      },
    });
    plans.mount(detail);
  }

  function ensureChatSession() {
    if (chatSession || !detail?.customer) return;
    const customer = detail.customer;
    const isReadOnly = currentReadOnly();
    const actions = detail.access?.actions;
    const screenshotsAllowed = hasWeComEvidence(customer.id) && actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false;
    const recordingAllowed = actions?.uploadRecording !== false;
    const isWecomSidebar = !customerId && !options.insideDrawer;

    chatSession = createCoachChat({
      request,
      openStream,
      signal,
      currentToken,
      revokeSession,
      customerId: customer.id,
      customerName: customer.name || '未命名客户',
      canUploadScreenshot: screenshotsAllowed,
      canUploadRecording: recordingAllowed,
      canCreatePlan: () => {
        if (options.insideDrawer) return Boolean(options.canPlan?.());
        return !currentReadOnly() && !currentRestricted() && Boolean(planData?.canEdit && !planData?.restriction);
      },
      onCreatePlan: (text, onCreated) => {
        if (options.insideDrawer) options.onNextStep?.(text, onCreated);
        else openPlanModal(text, onCreated);
      },
      onViewPlan: openPlanOverview,
      getPlanData: () => (options.insideDrawer ? options.getContext?.() : planData),
      isContactBlocked: () => currentRestricted() || currentReadOnly(),
      restrictedReason: currentRestrictionReason(),
      readOnly: isReadOnly,
      wecomSendText: bridge?.sendText || null,
      verifyContact: bridge?.readCurrentContact ? verifyContact : null,
      onPostSendFollowup: attachPostFollowPrompt,
      draftStore: coachDrafts,
      draftKey: customer.id,
      enablePasteImages: !isReadOnly && screenshotsAllowed,
      enableDropFiles: isWecomSidebar && !isReadOnly,
      autoAskToggle: isWecomSidebar && screenshotsAllowed ? {
        get: () => autoChainCoach,
        set: value => { autoChainCoach = Boolean(value); },
      } : null,
      onScreenshotSaved: receipt => {
        if (Number.isSafeInteger(receipt?.customerVersion) && detail) {
          detail = { ...detail, version: receipt.customerVersion };
        }
        void plans?.refresh?.();
      },
      onAutoAsk: () => {
        if (activeSidebarTab !== 'coach') {
          activeSidebarTab = 'coach';
          draw();
        }
      },
      onAudioSaved: uploaded => {
        if (Number.isSafeInteger(uploaded?.version) && detail) {
          detail = { ...detail, version: uploaded.version };
        }
        void plans?.refresh?.();
      },
      onCustomerGone: customerGone,
      onOpenHistory: openHistory,
      showInlineHeader: Boolean(options.insideDrawer),
      isInsideDrawer: Boolean(options.insideDrawer),
    });

    if (options.insideDrawer) {
      options.onContextReady?.(() => chatSession?.notifyContextChanged());
      options.ready?.(receipt => { void chatSession?.triggerAutoScreenshot(receipt); });
    }
  }

  let drawCleanup = null;

  // 客户档案在本页展开。切客检测和写入前的客户核对仍由侧栏负责，切客会连同档案一起重建。
  function openArchive() {
    if (signal.aborted || archive) return;
    if (chatSession?.isRunning?.()) return toast('请等待当前操作结束后切换');
    drawCleanup?.();
    drawCleanup = null;
    const view = archive = new AbortController();
    signal.addEventListener('abort', () => view.abort(), { once: true, signal: view.signal });
    const coachDrawer = inner => sidebarPage({ ...options, ...inner, request, boundBridge: bridge, renderWorkbench: null });
    options.renderWorkbench({
      request, signal: view.signal, show, id: detail.customer.id, inWecom: true, coachDrawer,
      noteDrafts: options.noteDrafts, back: () => void closeArchive(view),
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
    void plans?.refresh?.();
    if (currentRestricted() || currentReadOnly()) {
      chatSession?.syncRestriction(true, currentRestrictionReason());
    }
    draw();
  }

  function renderProfilePane(viewSignal) {
    const customer = detail.customer;
    const isReadOnly = currentReadOnly();
    const isRestricted = currentRestricted();
    const actions = detail.access?.actions;
    const blockedPlan = planRestricted || planRestriction(customer);
    const screenshotsAllowed = hasWeComEvidence(customer.id) && actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false;

    const pane = element('div', undefined, 'mc-sidebar-profile-pane');

    // 待处理 AI 建议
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
      pane.append(sCard);
    }

    // 6 维画像缺口提问：点缺口直接切回对话页向军师提问
    const missingDims = portraitData?.fields
      ? sidebarPortraitSpecs.filter(([k]) => !portraitData.fields[k]?.value)
      : [];
    if (missingDims.length && !isRestricted && !isReadOnly) {
      const gapCard = element('section', undefined, 'detail-card sidebar-gaps-card');
      gapCard.append(element('h2', '画像缺口提问'));
      const gapRow = element('div', undefined, 'quick-chips');
      for (const [, label] of missingDims.slice(0, 4)) {
        const gBtn = actionButton('+ 问' + label.replace(/与.*|\/.*/, ''), () => {
          activeSidebarTab = 'coach';
          draw();
          void chatSession?.askQuestion('请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口');
        });
        gBtn.classList.add('quick-chip', 'gap-chip');
        gapRow.append(gBtn);
      }
      gapCard.append(gapRow);
      pane.append(gapCard);
    }

    // 30 秒跟进速记（保留「挖出痛点」计入有效沟通）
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
            void plans?.refresh?.();
            draw();
          }
        } catch (err) {
          if (!signal.aborted) toast(err.message || '保存失败');
        } finally {
          if (!signal.aborted) saveNoteBtn.disabled = false;
        }
      });
      pane.append(noteCard);
    }

    // 6 维客户画像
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
    pane.append(pCard);

    // 三层标签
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
    pane.append(tagCard);

    // 待补录音 + 跟进计划
    if (!isReadOnly && screenshotsAllowed && actions?.uploadRecording !== false) {
      const pendingBtn = actionButton('查看待补录音', () => callPendingList({
        request, signal: viewSignal, customerId: customer.id,
        onSelect: slot => void openPendingCall(slot, request, viewSignal, () => { void plans?.refresh?.(); draw(); }),
      }));
      pane.append(pendingBtn);
    }
    if (plans?.mount) pane.append(plans.mount(detail));
    return pane;
  }

  function draw() {
    if (signal.aborted || archive || !detail?.customer) return;
    drawCleanup?.();
    const viewController = new AbortController();
    const viewSignal = viewController.signal;
    const onScopeAbort = () => viewController.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    drawCleanup = () => {
      signal.removeEventListener('abort', onScopeAbort);
      viewController.abort();
    };

    ensurePlans();
    ensureChatSession();

    const customer = detail.customer;
    const isReadOnly = currentReadOnly();
    const isWecomSidebar = !customerId && !options.insideDrawer;

    const main = element('main', undefined, 'coach-shell sidebar-page' + (options.insideDrawer ? ' is-drawer-host' : ''));
    main.append(element('h1', (customer.name || '客户') + ' · AI 军师', 'sr-only'));

    if (!options.insideDrawer) {
      const head = element('section', undefined, 'mc-coach-head');
      const headLeft = element('div', undefined, 'mc-coach-head-left');
      if (back) {
        const backBtn = pageBack('返回', back);
        backBtn.setAttribute('aria-label', '回客户详情');
        headLeft.append(backBtn);
      }
      const nameWrap = element('div', undefined, 'mc-coach-head-title');
      const stageText = stageLabels[customer.stage] || '';
      nameWrap.append(
        element('strong', customer.name || '未命名客户'),
        gradeBadge(customer.grade?.grade),
        ...(stageText ? [element('span', stageText, 'stage-label')] : [])
      );
      if (isReadOnly) nameWrap.append(element('span', '只读', 'meta-flag'));
      headLeft.append(nameWrap);

      const headOps = element('div', undefined, 'mc-coach-head-ops');
      const historyBtn = actionButton('', openHistory);
      historyBtn.className = 'mc-icon-btn';
      historyBtn.setAttribute('aria-label', '历史对话');
      historyBtn.title = '历史对话';
      historyBtn.append(iconSvg('history', 17));

      const newBtn = actionButton('', () => {
        if (activeSidebarTab !== 'coach') {
          activeSidebarTab = 'coach';
          draw();
        }
        chatSession?.startNewChat();
      });
      newBtn.className = 'mc-icon-btn';
      newBtn.setAttribute('aria-label', '新对话');
      newBtn.title = '新对话';
      newBtn.disabled = currentRestricted() || isReadOnly;
      newBtn.append(iconSvg('plus', 17));

      headOps.append(historyBtn, newBtn);
      if (isWecomSidebar) {
        const archiveEntry = options.renderWorkbench
          ? actionButton('客户档案', openArchive)
          : actionLink('客户档案', homePath + 'c/' + encodeURIComponent(customer.id));
        archiveEntry.classList.add('mc-archive-btn');
        headOps.append(archiveEntry);
      }
      head.append(headLeft, headOps);
      main.append(head);

      if (isWecomSidebar) {
        const pendingCount = [customer.aiPendingSuggestion, customer.gradeSuggestion].filter(Boolean).length;
        const tabWrap = element('div', undefined, 'mc-sidebar-tabs');
        tabWrap.append(segmentedTabs({
          ariaLabel: '侧边栏功能切换',
          activeKey: activeSidebarTab,
          items: [
            { key: 'coach', label: 'AI 军师' },
            { key: 'profile', label: '画像与速记', ...(pendingCount ? { count: pendingCount } : {}) },
          ],
          onChange(next) {
            if (chatSession?.isRunning?.()) return toast('请等待当前操作结束后切换');
            activeSidebarTab = next;
            draw();
          },
        }));
        main.append(tabWrap);
      }
    }

    if (options.insideDrawer || customerId || activeSidebarTab === 'coach') {
      main.append(chatSession.root);
    } else {
      main.append(renderProfilePane(viewSignal));
    }

    show(main);
  }

  async function start() {
    try {
      if (customerId) {
        bridge = { sendText: null };
        detail = await request('/customers/' + encodeURIComponent(customerId), { signal });
        if (options.boundBridge) bridge = options.boundBridge;
        if (signal.aborted) return;
        portraitData = null;
        portraitLoaded = false;
        return draw();
      }
      bridge = await sidebarIdentifyContact({ request, signal, url });
      if (signal.aborted) return;
      if (!bridge) {
        return unavailable('请在企业微信里打开', '在与客户的单聊里，点聊天工具栏的「销售工作台」即可使用 AI 军师。',
          actionLink('打开客户列表', homePath));
      }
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
      if (streamRevocation(error.code) === 'session') {
        return revokeSession(currentToken(), error.message);
      }
      unavailable('暂时无法使用', error.message, actionButton('重试', start));
    }
  }

  start();
}
