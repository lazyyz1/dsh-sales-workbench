import { gradeBadge } from '../customer-presentation.js';
import { streamRevocation } from '../errors.js';
import { hasWeComEvidence } from '../evidence-logic.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, element, iconSvg, pageBack } from '../ui.js';
import { chatSheet } from './chat-workspace.js';
import { createCoachChat } from './coach-chat.js';
import { openCoachCustomerPicker, openCoachHistorySheet } from './coach-sheets.js';
import { customerFollowups } from './followup-panel.js';

// 通用 AI 军师入口（/sales/m/coach）：
// 不选客户时只查知识库；支持可搜索的客户选择器（仅自己的客户），选、换、移除客户都开启新对话。
// 勿扰、同事只读、已转走客户严格提示限制原因，绝不自动改成无客户提问。

function coachPageTitle(item) {
  const name = item?.name || '未命名客户';
  const short = name.split(/\s+·\s+/u)[0];
  return item?.organization && !short.includes(item.organization) ? short + ' · ' + item.organization : name;
}

export function coachStandalonePage({
  request,
  openStream,
  signal: pageSignal,
  show,
  back,
  currentToken = () => null,
  revokeSession = () => {},
  coachDrafts = null,
}) {
  if (pageSignal.aborted) return;

  const scope = new AbortController();
  const signal = scope.signal;
  pageSignal.addEventListener('abort', () => scope.abort(), { once: true, signal });

  let currentId = '';
  let currentLabel = '';
  let detail = null;
  let detailLoading = false;
  let detailError = '';
  let detailGone = false;
  let planRestricted = false;
  let planData = null;
  let plans = null;
  let chatSession = null;
  let customerScope = null;
  let activeConversationId = '';
  let transitionNote = '';
  let pendingHydrate = null;
  let hostLocked = '';
  let planSheet = null;

  function resetCustomerScope() {
    customerScope?.abort();
    customerScope = new AbortController();
    const cs = customerScope;
    signal.addEventListener('abort', () => cs.abort(), { once: true, signal: cs.signal });
    chatSession = null;
    plans = null;
    planData = null;
    planRestricted = false;
    return cs.signal;
  }

  function currentReadOnly() {
    const card = detail?.customer;
    return Boolean(detail?.readOnly || detail?.canEdit === false || card?.readOnly || card?.canEdit === false);
  }

  function currentRestricted() {
    const card = detail?.customer;
    const actions = detail?.access?.actions;
    return Boolean(card?.contactRestricted || planRestricted || actions?.coach === false);
  }

  function openPicker() {
    if (signal.aborted || hostLocked) return;
    openCoachCustomerPicker({
      request,
      signal,
      currentId,
      hasConversation: Boolean(activeConversationId),
      onSelect: item => selectCustomer(item),
      onClear: () => removeCustomer(),
      onRevoked: (_code, msg) => revokeSession(currentToken(), msg),
    });
  }

  function openHistory() {
    if (signal.aborted || hostLocked) return;
    openCoachHistorySheet({
      request,
      signal,
      currentCustomerId: currentId || null,
      activeConversationId,
      lockCustomer: false,
      onPick: conv => openHistoryConversation(conv),
      onRevoked: (_code, msg) => revokeSession(currentToken(), msg),
    });
  }

  function startNewChat() {
    if (signal.aborted || hostLocked) return;
    transitionNote = '';
    pendingHydrate = null;
    activeConversationId = '';
    if (chatSession) {
      chatSession.startNewChat();
      draw();
    } else {
      mountGeneralOrCustomer();
    }
  }

  function selectCustomer(item) {
    const nextId = item?.id || '';
    if (!nextId || nextId === currentId) return;
    currentId = nextId;
    currentLabel = coachPageTitle(item);
    detail = null;
    detailError = '';
    detailGone = false;
    activeConversationId = '';
    pendingHydrate = null;
    transitionNote = '已切换为「' + currentLabel + '」，已开始新对话';
    mountGeneralOrCustomer();
  }

  function removeCustomer() {
    if (!currentId) return;
    currentId = '';
    currentLabel = '';
    detail = null;
    detailError = '';
    detailGone = false;
    activeConversationId = '';
    pendingHydrate = null;
    transitionNote = '已移除客户，改为仅查知识库的新对话';
    mountGeneralOrCustomer();
  }

  function openHistoryConversation(conv) {
    if (!conv || signal.aborted) return;
    const targetCid = typeof conv.customerId === 'string' && conv.customerId ? conv.customerId : '';
    transitionNote = '';
    activeConversationId = conv.conversationId || '';
    if (targetCid === currentId && chatSession) {
      chatSession.hydrateConversation(conv);
      return;
    }
    currentId = targetCid;
    currentLabel = conv.customerName || '';
    detail = null;
    detailError = '';
    detailGone = false;
    pendingHydrate = conv;
    mountGeneralOrCustomer();
  }

  function openPlanModal(text, onCreated) {
    if (!plans?.perform || !detail?.customer || currentReadOnly() || currentRestricted()) return;
    const cs = customerScope?.signal || signal;
    const sheet = planSheet = chatSheet('转为内部计划', cs);
    sheet.body.append(plans.mount(detail));
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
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
    if (!plans?.mount || !detail) return;
    const cs = customerScope?.signal || signal;
    const sheet = planSheet = chatSheet('跟进计划', cs);
    sheet.body.append(plans.mount(detail));
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
    }, { once: true });
    sheet.open();
  }

  function mountChatForCurrent(cs) {
    const isCustomer = Boolean(currentId && detail?.customer);
    const card = isCustomer ? detail.customer : null;
    const actions = detail?.access?.actions;
    const screenshotsAllowed = Boolean(isCustomer && hasWeComEvidence(currentId) &&
      actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false);
    const recordingAllowed = Boolean(isCustomer && actions?.uploadRecording !== false);

    if (isCustomer) {
      plans = customerFollowups({
        request,
        id: currentId,
        signal: cs,
        onAccessLost() {
          if (cs.aborted) return;
          detailGone = true;
          chatSession?.syncRestriction(true, '这位客户已不在你名下，或已转交给别人。');
          draw();
        },
        onSnapshot(data) {
          planData = data;
          chatSession?.notifyContextChanged();
        },
        onRestriction(mode) {
          const blocked = ['stop', 'wait', 'closed'].includes(mode);
          if (blocked === planRestricted || cs.aborted) return;
          planRestricted = blocked;
          if (blocked) {
            chatSession?.syncRestriction(true, '客户已设勿扰或限制联系，军师已暂停主动跟进建议。');
            draw();
          }
        },
      });
      plans.mount(detail);
    }

    chatSession = createCoachChat({
      request,
      openStream,
      signal: cs,
      currentToken,
      revokeSession,
      customerId: isCustomer ? currentId : null,
      customerName: card ? coachPageTitle(card) : '',
      canUploadScreenshot: screenshotsAllowed,
      canUploadRecording: recordingAllowed,
      canCreatePlan: () => Boolean(isCustomer && !currentReadOnly() && !currentRestricted() && planData?.canEdit && !planData?.restriction),
      onCreatePlan: isCustomer ? openPlanModal : null,
      onViewPlan: isCustomer ? openPlanOverview : null,
      getPlanData: () => planData,
      isContactBlocked: () => Boolean(isCustomer && (currentRestricted() || currentReadOnly())),
      readOnly: isCustomer ? currentReadOnly() : false,
      draftStore: coachDrafts,
      draftKey: isCustomer ? currentId : '__general__',
      transitionNote,
      enablePasteImages: !isCustomer || !currentReadOnly(),
      onScreenshotSaved: receipt => {
        if (Number.isSafeInteger(receipt?.customerVersion) && detail) {
          detail = { ...detail, version: receipt.customerVersion };
        }
        void plans?.refresh?.();
      },
      onAudioSaved: uploaded => {
        if (Number.isSafeInteger(uploaded?.version) && detail) {
          detail = { ...detail, version: uploaded.version };
        }
        void plans?.refresh?.();
      },
      onCustomerGone() {
        if (cs.aborted) return;
        detailGone = true;
        draw();
      },
      onConversationChange: id => { activeConversationId = id; },
      onRevoked: (code, message) => {
        if (streamRevocation(code) === 'session') hostLocked = message;
      },
      onOpenHistory: openHistory,
    });

    if (pendingHydrate && (pendingHydrate.customerId || '') === (isCustomer ? currentId : '')) {
      const conv = pendingHydrate;
      pendingHydrate = null;
      chatSession.hydrateConversation(conv);
    }
    draw();
  }

  function mountGeneralOrCustomer() {
    const cs = resetCustomerScope();
    if (!currentId) {
      detailLoading = false;
      detailError = '';
      detailGone = false;
      mountChatForCurrent(cs);
      return;
    }
    detailLoading = true;
    detailError = '';
    detailGone = false;
    draw();
    request('/customers/' + encodeURIComponent(currentId), { signal: cs })
      .then(res => {
        if (cs.aborted || signal.aborted) return;
        if (!res?.customer || res.customer.id !== currentId) {
          detailLoading = false;
          detailError = '客户资料不一致，请重新读取。';
          draw();
          return;
        }
        detail = res;
        currentLabel = coachPageTitle(res.customer);
        detailLoading = false;
        const canCoach = !currentReadOnly() && !currentRestricted();
        if (!canCoach) {
          // 勿扰、同事只读等限制客户不挂载提问会话，绝不自动改成无客户提问
          chatSession = null;
          draw();
          return;
        }
        mountChatForCurrent(cs);
      })
      .catch(failure => {
        if (cs.aborted || signal.aborted) return;
        detailLoading = false;
        const rev = streamRevocation(failure?.code);
        if (rev === 'session') {
          hostLocked = failure.message || '登录状态已失效，请重新登录。';
          revokeSession(currentToken(), hostLocked);
          draw();
          return;
        }
        if (rev === 'customer' || failure?.status === 404) {
          detailGone = true;
          draw();
          return;
        }
        detailError = failure?.message || '读取客户资料失败，请重试。';
        draw();
      });
  }

  function renderBlockedBody() {
    const body = element('div', undefined, 'mc-chat');
    const stream = element('div', undefined, 'mc-stream');
    const inner = element('div', undefined, 'mc-stream-inner');

    if (hostLocked) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(element('strong', '暂不可使用 AI 军师'), element('p', hostLocked));
      inner.append(card);
    } else if (detailLoading) {
      const card = element('section', undefined, 'mc-state-card');
      card.setAttribute('role', 'status');
      const row = element('div', undefined, 'mc-stream-status');
      row.append(element('i', undefined, 'mobile-spinner'), element('span', '正在核验客户资料与军师权限…'));
      card.append(row);
      inner.append(card);
    } else if (detailGone) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(
        element('strong', '这位客户已不在你名下'),
        element('p', '客户可能已转交或已移除，无法继续提问。如需查询通用知识，请手动移除当前客户。')
      );
      inner.append(card);
    } else if (detailError) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(
        element('strong', '读取客户资料失败'),
        element('p', detailError),
        actionButton('重新读取', () => mountGeneralOrCustomer())
      );
      inner.append(card);
    } else if (detail?.customer) {
      const isRo = currentReadOnly();
      const restricted = Boolean(detail.customer.contactRestricted || planRestricted);
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      if (restricted) {
        card.append(
          element('strong', '客户已设勿扰 / 限制联系'),
          element('p', '已暂停该客户的军师建议与话术生成。如需查询通用知识，请手动移除当前客户。')
        );
      } else if (isRo) {
        card.append(
          element('strong', '同事负责的客户（只读）'),
          element('p', '仅负责人本人可对该客户使用 AI 军师。如需查询通用知识，请手动移除当前客户。')
        );
      } else {
        card.append(
          element('strong', '当前客户暂不可使用 AI 军师'),
          element('p', '当前会话或权限不支持对该客户提问。如需查询通用知识，请手动移除当前客户。')
        );
      }
      inner.append(card);
    }
    stream.append(inner);

    const dock = element('div', undefined, 'mc-dock');
    const fakeForm = element('div', undefined, 'mc-composer is-disabled');
    const row = element('div', undefined, 'mc-composer-row');
    const input = element('textarea', undefined, 'mc-input');
    input.rows = 1;
    input.disabled = true;
    input.readOnly = true;
    input.setAttribute('aria-label', '当前客户不可提问');
    input.placeholder = detailLoading ? '正在核验客户资料…'
      : detailGone ? '客户已不在你名下，无法提问'
        : currentReadOnly() ? '同事负责的客户为只读，无法提问'
          : '当前客户不可向军师提问';
    const sendBtn = element('button', undefined, 'mc-send-btn');
    sendBtn.type = 'button';
    sendBtn.disabled = true;
    sendBtn.setAttribute('aria-label', '发送');
    sendBtn.append(iconSvg('arrowUp', 18));
    row.append(input, sendBtn);
    fakeForm.append(row);
    dock.append(fakeForm);

    body.append(stream, dock);
    return body;
  }

  function renderContextBar() {
    const bar = element('div', undefined, 'mc-context-bar');
    if (!currentId) {
      const pickBtn = actionButton('', openPicker);
      pickBtn.className = 'action mc-pick-cust-btn';
      pickBtn.disabled = Boolean(hostLocked);
      pickBtn.append(iconSvg('plus', 15), element('span', '选择客户'));
      bar.append(pickBtn, element('small', '未选客户 · 仅查知识库', 'mc-context-hint'));
      return bar;
    }

    const chip = element('span', undefined, 'mc-cust-chip');
    if (detailGone || detail?.customer?.contactRestricted || planRestricted || currentReadOnly()) {
      chip.dataset.warn = 'true';
    }
    const chipLabel = element('span', undefined, 'mc-cust-chip-name');
    chipLabel.append(iconSvg('user', 14), element('span', currentLabel || '已选客户'));
    if (detail?.customer?.grade?.grade) chipLabel.append(gradeBadge(detail.customer.grade.grade));

    const rmBtn = element('button', undefined, 'mc-cust-chip-remove');
    rmBtn.type = 'button';
    rmBtn.disabled = Boolean(hostLocked);
    rmBtn.setAttribute('aria-label', '移除客户，开始新对话');
    rmBtn.title = '移除客户（改为仅查知识库的新对话）';
    rmBtn.append(iconSvg('x', 14));
    rmBtn.addEventListener('click', removeCustomer);
    chip.append(chipLabel, rmBtn);

    const swapBtn = actionButton('换客户', openPicker);
    swapBtn.classList.add('quiet', 'mc-swap-btn');
    swapBtn.disabled = Boolean(hostLocked);

    bar.append(chip, swapBtn);
    if (detail?.customer && !detailGone) {
      const archiveLink = actionLink('档案', homePath + 'c/' + encodeURIComponent(currentId));
      archiveLink.classList.add('quiet', 'mc-swap-btn');
      bar.append(archiveLink);
    }
    return bar;
  }

  function draw() {
    if (signal.aborted) return;
    const main = element('main', undefined, 'coach-shell coach-standalone');

    const head = element('section', undefined, 'mc-coach-head');
    const headLeft = element('div', undefined, 'mc-coach-head-left');
    if (back) {
      const backBtn = pageBack('返回', back);
      backBtn.setAttribute('aria-label', '返回客户列表');
      headLeft.append(backBtn);
    }
    const titleWrap = element('div', undefined, 'mc-coach-head-title');
    titleWrap.append(iconSvg('sparkles', 16), element('h1', 'AI 军师'));
    headLeft.append(titleWrap);

    const headOps = element('div', undefined, 'mc-coach-head-ops');
    const historyBtn = actionButton('', openHistory);
    historyBtn.className = 'mc-icon-btn';
    historyBtn.setAttribute('aria-label', '历史对话');
    historyBtn.title = '历史对话';
    historyBtn.disabled = Boolean(hostLocked);
    historyBtn.append(iconSvg('history', 17));

    const newBtn = actionButton('', startNewChat);
    newBtn.className = 'mc-icon-btn';
    newBtn.setAttribute('aria-label', '新对话');
    newBtn.title = '新对话';
    newBtn.disabled = Boolean(hostLocked) || Boolean(currentId && !chatSession);
    newBtn.append(iconSvg('plus', 17));

    headOps.append(historyBtn, newBtn);
    head.append(headLeft, headOps);

    main.append(head, renderContextBar(), chatSession && !hostLocked ? chatSession.root : renderBlockedBody());
    show(main);
  }

  mountGeneralOrCustomer();
}
