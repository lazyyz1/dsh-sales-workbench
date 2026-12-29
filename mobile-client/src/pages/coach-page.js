import { coachReplyHistory } from '../coach-screenshot-ocr.js';
import { stageLabels } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { streamRevocation } from '../errors.js';
import { hasWeComEvidence } from '../evidence-logic.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, element, iconSvg, pageBack } from '../ui.js';
import { chatSheet } from './chat-workspace.js';
import { createCoachChat } from './coach-chat.js';
import { openCoachCustomerPicker, openCoachHistorySheet } from './coach-sheets.js';
import { customerFollowups } from './followup-panel.js';

// H5 菜单、客户详情和画像抽屉共用。企微侧栏仍由 sidebarPage 锁定当前联系人。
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
  customerId: originId = '',
  insideDrawer = false,
  ...drawer
}) {
  if (pageSignal.aborted) return;

  const scope = new AbortController();
  const signal = scope.signal;
  pageSignal.addEventListener('abort', () => scope.abort(), { once: true, signal });

  let currentId = originId;
  let reply = Boolean(originId);
  const atOrigin = () => insideDrawer && currentId === originId;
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
    if (insideDrawer && customerScope) {
      drawer.onAskReady?.(null);
      drawer.ready?.(null);
      drawer.onContextReady?.(null);
    }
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
    return Boolean(detail?.readOnly || detail?.canEdit !== true || card?.readOnly || card?.canEdit === false);
  }

  function currentRestricted() {
    const card = detail?.customer;
    const actions = detail?.access?.actions;
    return Boolean(detailGone || card?.contactRestricted || planRestricted || actions?.coach !== true || (atOrigin() && drawer.contactBlocked?.()));
  }

  function openPicker() {
    if (signal.aborted || hostLocked) return;
    openCoachCustomerPicker({
      request,
      signal,
      currentId,
      hasConversation: Boolean(activeConversationId),
      onSelect: item => selectCustomer(item),
      onClear: () => switchMode(false),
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
    if (signal.aborted || hostLocked || !nextId || nextId === currentId) return;
    reply = true;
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

  function switchMode(nextReply) {
    if (signal.aborted || hostLocked || nextReply === reply) return;
    reply = nextReply;
    currentId = '';
    currentLabel = '';
    detail = null;
    detailError = '';
    detailGone = false;
    activeConversationId = '';
    pendingHydrate = null;
    transitionNote = '';
    mountGeneralOrCustomer();
  }

  function openHistoryConversation(conv) {
    if (!conv || signal.aborted || hostLocked) return;
    const targetCid = typeof conv.customerId === 'string' && conv.customerId ? conv.customerId : '';
    transitionNote = '';
    activeConversationId = conv.conversationId || '';
    const sameMode = reply === coachReplyHistory(conv);
    reply = coachReplyHistory(conv);
    if (sameMode && targetCid === currentId && chatSession && !detailGone && !planRestricted) {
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
    const isCustomer = Boolean(currentId && detail?.customer?.id === currentId);
    if (cs.aborted || (currentId && (!isCustomer || currentReadOnly() || currentRestricted()))) return;
    const unlinked = reply && !currentId;
    const embedded = atOrigin();
    const card = isCustomer ? detail.customer : null;
    const actions = detail?.access?.actions;
    const screenshotsAllowed = Boolean(isCustomer && hasWeComEvidence(currentId) &&
      actions?.uploadScreenshot === true && actions?.confirmScreenshot === true);
    const recordingAllowed = Boolean(isCustomer && actions?.uploadRecording === true);

    if (embedded) {
      plans = { refresh: drawer.refreshPlans };
    } else if (isCustomer) {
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
          if (cs.aborted) return;
          planData = data;
          chatSession?.notifyContextChanged();
        },
        onRestriction(mode) {
          const blocked = ['stop', 'wait', 'closed'].includes(mode);
          if (!blocked || planRestricted || cs.aborted) return;
          planRestricted = true;
          chatSession?.syncRestriction(true, '客户已设勿扰或限制联系，军师已暂停主动跟进建议。');
          draw();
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
      coachMode: reply ? 'reply' : 'knowledge',
      canUploadTempScreenshot: unlinked,
      recentSlot: unlinked ? recentCustomers(cs) : null,
      customerName: card ? coachPageTitle(card) : '',
      canUploadScreenshot: screenshotsAllowed,
      canUploadRecording: recordingAllowed,
      canCreatePlan: () => embedded ? drawer.canPlan?.() : Boolean(isCustomer && !currentReadOnly() && !currentRestricted() && planData?.canEdit && !planData?.restriction),
      onCreatePlan: embedded ? drawer.onNextStep : isCustomer ? openPlanModal : null,
      onViewPlan: embedded ? drawer.onProfile : isCustomer ? openPlanOverview : null,
      getPlanData: () => embedded ? drawer.getContext?.() : planData,
      onOpenPicker: reply ? openPicker : null,
      isInsideDrawer: insideDrawer,
      isContactBlocked: () => Boolean(isCustomer && (currentRestricted() || currentReadOnly())),
      readOnly: isCustomer ? currentReadOnly() : false,
      draftStore: unlinked ? null : coachDrafts,
      draftKey: isCustomer ? currentId : '__general__',
      transitionNote,
      enablePasteImages: screenshotsAllowed || !currentId,
      onScreenshotSaved: receipt => {
        if (cs.aborted) return;
        if (Number.isSafeInteger(receipt?.customerVersion) && detail) {
          detail = { ...detail, version: receipt.customerVersion };
        }
        void plans?.refresh?.();
      },
      onAudioSaved: uploaded => {
        if (cs.aborted) return;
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
      onConversationChange: id => { if (!cs.aborted) activeConversationId = id; },
      onRevoked: (code, message) => {
        if (cs.aborted) return;
        if (unlinked || streamRevocation(code) === 'session') hostLocked = message || '登录已失效，请重新登录。';
        else if (code === 'READ_ONLY' && detail) detail.readOnly = true;
        else if (code === 'CONTACT_RESTRICTED') planRestricted = true;
        draw();
      },
      onOpenHistory: openHistory,
    });

    if (embedded) {
      // 回调只持有本次档案会话。切客后迟到的截图和画像问题不能发给新客户。
      const session = chatSession;
      drawer.onContextReady?.(() => session.notifyContextChanged());
      drawer.onAskReady?.(question => session.askQuestion(question));
      drawer.ready?.(receipt => session.triggerAutoScreenshot(receipt));
    }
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
        element('p', '客户可能已转交或已移除，无法继续提问。')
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
      const restricted = Boolean(detail.customer.contactRestricted || planRestricted || atOrigin() && drawer.contactBlocked?.());
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      if (restricted) {
        card.append(
          element('strong', '客户已设勿扰 / 限制联系'),
          element('p', '已暂停该客户的军师建议与话术生成。')
        );
      } else if (isRo) {
        card.append(
          element('strong', '同事负责的客户（只读）'),
          element('p', '仅负责人本人可对该客户使用 AI 军师。')
        );
      } else {
        card.append(
          element('strong', '当前客户暂不可使用 AI 军师'),
          element('p', '当前会话或权限不支持对该客户提问。')
        );
      }
      inner.append(card);
    }
    if (!hostLocked && !detailLoading) {
      const actions = element('div', undefined, 'mc-block-actions');
      actions.append(actionButton('切换其他客户', openPicker), actionButton('切到「业务知识库问答」', () => switchMode(false)));
      inner.append(actions);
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

  function renderModes() {
    const modes = element('div', undefined, 'mc-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'AI 军师功能分区');
    for (const [isReply, name, badge, hint] of [
      [false, '业务知识库问答', '查业务', '查产品、报价、政策与红线 · 不绑客户'],
      [true, '聊单回复助手', '帮聊单', '上传聊天截图或关联客户，帮你写回复'],
    ]) {
      const btn = actionButton('', () => switchMode(isReply));
      btn.className = 'mc-mode';
      btn.dataset.kind = isReply ? 'reply' : 'kb';
      btn.setAttribute('aria-pressed', String(reply === isReply));
      btn.setAttribute('aria-label', name);
      btn.append(element('strong', name), element('b', badge), element('small', hint));
      modes.append(btn);
    }
    return modes;
  }

  function recentCustomers(cs) {
    const strip = element('div', undefined, 'mc-recent-strip');
    const token = currentToken();
    request('/customers?scope=mine&planBucket=all&archived=1&sort=recentTouch&limit=12', { signal: cs })
      .then(res => {
        if (cs.aborted || currentToken() !== token) return;
        const items = (res.items || []).filter(item => item.id && !item.readOnly && item.canEdit !== false &&
          !item.contactRestricted && item.access?.actions?.coach !== false && !item.planRestriction).slice(0, 4);
        if (!items.length) return;
        strip.append(element('small', '最近跟进'));
        for (const item of items) {
          const btn = actionButton(coachPageTitle(item), () => { if (!cs.aborted) selectCustomer(item); });
          btn.classList.add('mc-recent');
          strip.append(btn);
        }
      })
      .catch(error => {
        if (cs.aborted || currentToken() !== token || streamRevocation(error.code) !== 'session') return;
        hostLocked = error.message || '登录已失效，请重新登录。';
        customerScope.abort();
        draw();
        revokeSession(token, hostLocked);
      });
    return strip;
  }

  function renderContextBar() {
    const bar = element('div', undefined, 'mc-context-bar');
    if (!reply) {
      bar.append(element('strong', '仅检索公司官方知识库'),
        actionButton('要帮具体客户写回复？切到聊单助手 →', () => switchMode(true)));
      const scopes = element('div', undefined, 'mc-scopes');
      for (const text of ['官方价目与档位', '课程与交付方案', '销售制度与红线']) scopes.append(element('span', text));
      bar.append(scopes);
    } else if (!currentId) {
      bar.append(element('strong', '未绑客户 · 临时聊单分析'), actionButton('关联客户', openPicker));
      const scopes = element('div', undefined, 'mc-scopes');
      for (const text of ['直接传聊天截图', '官方知识库 + 实战打法', '不写入客户档案']) scopes.append(element('span', text));
      bar.append(scopes);
    } else {
      const card = detail?.customer;
      bar.append(element('strong', '当前聊单客户：' + (detailGone ? '已失去访问权限' : currentLabel || (detailLoading ? '正在核验' : '无法读取')), 'mc-name'));
      if (card && !detailGone && !currentReadOnly() && !currentRestricted()) {
        bar.append(gradeBadge(card.grade?.grade), element('span', stageLabels[card.stage] || '阶段待核', 'stage-label'),
          actionButton('切换客户', openPicker));
        if (!atOrigin()) bar.append(actionLink('档案', homePath + 'c/' + encodeURIComponent(currentId)));
        bar.append(element('small', '已结合：客户画像 · 官方知识库 · 成交案例战法'));
      }
    }
    return bar;
  }

  function draw() {
    if (signal.aborted) return;
    const main = element('main', undefined, 'coach-shell coach-standalone');

    main.dataset.mode = reply ? 'reply' : 'kb';
    const head = element('section', undefined, 'mc-coach-head');
    const headLeft = element('div', undefined, 'mc-coach-head-left');
    if (back) {
      const backBtn = pageBack('返回', back);
      backBtn.setAttribute('aria-label', originId ? '回客户详情' : '返回客户列表');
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
    const blocked = Boolean(currentId && (detailLoading || detailError || currentReadOnly() || currentRestricted()));
    newBtn.disabled = Boolean(hostLocked || !chatSession || blocked);
    newBtn.append(iconSvg('plus', 17));

    headOps.append(historyBtn, newBtn);
    head.append(headLeft, headOps);

    main.append(head);
    if (!hostLocked) {
      main.append(renderModes());
      main.append(renderContextBar());
    }
    main.append(hostLocked || blocked ? renderBlockedBody() : chatSession.root);
    show(main);
  }

  mountGeneralOrCustomer();
  return () => {
    if (insideDrawer && originId && currentId !== originId && !hostLocked && !signal.aborted) {
      selectCustomer({ id: originId });
    }
  };
}
