import { callPendingList, openPendingCall } from '../call-timeline.js';
import { mountCallTranscript } from '../call-transcript.js';
import { bucketLabels, bucketReasons, businessTimestamp, createCustomerDetail, customerErrorAction, detailFieldText, endReasons, extractTagGroups, gradeLabels, lastUploadHint, planRestriction, stageLabels } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { timelineActor } from '../actor-name.js';
import { createEvidenceList, hasWeComEvidence } from '../evidence-logic.js';
import { quickDateChips, tagPillBar } from '../components.js';
import { actionButton, actionLink, choiceSelect, detailRow, element, emptyState, iconSvg, loading, pageBack, readOnlyBanner, toast } from '../ui.js';
import { homePath } from '../router.js';
import { pageConfirm } from '../page-dialog.js';
import { shotJobs } from '../shot-jobs.js';
import { customerEditor, editorTitles } from './customer-forms.js';
import { customerFollowups } from './followup-panel.js';
import { chatHeader, chatIcon, chatInteractionCard, chatPlanOrder, chatPlanSummary, chatProfileCard, chatSheet, manualCustomerOverview, mobileAgenda } from './chat-workspace.js';
import { chatComposer } from './chat-composer.js';
import { screenshotCoachEligible } from '../coach-logic.js';
import { chatFiles, renderChatTimeline } from './chat-timeline.js';
import { createProfileReviewTracker, loadCustomerProfileWithFallback, profileCanEditPortrait, profileFindNoteEvent, profileMessageMatches, profileIsReadOnly, profileIsRetryableError, profileResolveEvidence } from '../profile-facts.js';
import { openFactsEvidenceSheet, renderFactsProfileError, renderFactsProfilePanel, renderGradeReviewHint } from '../profile-panel.js';

const eventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
  handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注',
  'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
  'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
  'identity-claim': '客户身份认领', memo: '客户备注', touch: '触达记录',
};

const quickNoteTags = ['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量'];
const dispositionReasons = Object.freeze({
  wrong_contact: '加错好友',
  non_buyer: '非咨询客户',
  duplicate_intake: '重复进线',
  no_need_now: '暂无需跟进',
});
const portraitFieldSpecs = Object.freeze([
  ['city', '所在城市'],
  ['subject', '经营科目'],
  ['scale', '校区与学员规模'],
  ['needDirection', '核心需求方向'],
  ['blocker', '未转化卡点/顾虑'],
  ['decision', '决策人关系'],
]);

export function customerTimeline(events, customer, viewer) {
  const section = element('section', undefined, 'detail-card glass-card');
  section.append(element('h2', '最近动态'));
  if (!events.length) section.append(element('p', '暂无动态', 'list-state'));
  const list = element('ol', undefined, 'timeline');
  for (const event of events.slice(0, 25)) {
    const row = element('li');
    if (event.id != null) row.dataset.noteId = String(event.id);
    if (event.at) row.dataset.noteAt = String(event.at);
    row.append(
      element('small', businessTimestamp(event.at) + ' · ' + timelineActor(event,customer,viewer)),
      element('strong', eventNames[event.type] || (/[\u3400-\u9fff]/.test(event.type) ? event.type : '客户动态')),
      element('p', event.text || '未记录内容')
    );
    list.append(row);
  }
  section.append(list);
  return section;
}

export function customerPage({ id, noteDrafts, request, signal: pageSignal, show, back, person, bossViewer = false, coachDrawer, inWecom = false, receptionState }) {
  const scope = new AbortController();
  const signal = scope.signal;
  if (pageSignal.aborted) scope.abort();
  else pageSignal.addEventListener('abort', () => scope.abort(), { once: true });

  let restoreY = Number.isFinite(history.state?.detailScrollY) ? history.state.detailScrollY : null;
  const restoreTab = history.state?.detailTab || (history.state?.detailEvidencePages > 0 ? 'evidence' : '');
  if (restoreY !== null) {
    const { detailScrollY, detailEvidencePages, detailTab, ...rest } = history.state;
    history.replaceState(Object.keys(rest).length ? rest : null, '');
  }
  const evidence = createEvidenceList(request, id, signal);
  let activeTab = ['evidence', 'recordings', 'activity'].includes(restoreTab) ? restoreTab : 'evidence';
  const channel = element('div', undefined, 'chat-feed');
  const attachmentsTab = actionButton('附件', () => displayTab('recordings'));
  const chain = actionButton('查看跟进计划', () => openView('profile'));
  chain.className = 'chat-chain';
  const rail = chatSheet('画像与计划', signal, true);
  if (bossViewer) rail.dialog.classList.add('chat-boss-rail');
  const profile = element('div', undefined, 'chat-profile-stack');
  const work = element('div', undefined, 'chat-business');
  const notes = element('div', undefined, 'chat-work-tools');
  const agenda = bossViewer ? null : mobileAgenda(request, signal);
  let composer, planData, coaching, profilePlan, tabBar, metaLine, gradeHintSlot;
  let focusId = new URLSearchParams(location.search).get('plan');
  let selectedEvidence, pendingSuggestion, submitScreenshot, titleLabel, updateCoach, focusCoach, askCoachQuestion, pendingGapQuestion;
  let autoSuggest = true;
  let tagSuggestions = null;
  let tagSuggestionsLoaded = false;
  let portraitData = null;
  let profileMode = 'loading';
  let factsProfile = null;
  let profileError = null;
  let profileStarted = false;
  let profileTicket = 0;
  let portraitBusy = false;
  let profileNotice = null;
  let dealsState = { status: 'idle', data: null, error: '' };
  let dealsTicket = 0;
  let dispositionBusy = false;
  const expandedFields = new Set();
  let expandedChanges = false;
  let expandedMissing = false;
  const reviewTracker = createProfileReviewTracker();
  signal.addEventListener('abort', () => reviewTracker.reset(), { once: true });

  async function loadProfile(force = false) {
    if (profileStarted && !force) return;
    profileStarted = true;
    const ticket = ++profileTicket;
    if (force && profileMode === 'error') {
      profileMode = 'loading';
      profileError = null;
      if (model.detail) renderPlan();
    }
    const res = await loadCustomerProfileWithFallback({ id, request, signal, loadLegacyPortrait: true });
    if (signal.aborted || ticket !== profileTicket || res.mode === 'aborted') return;
    if (res.mode === 'facts') {
      profileMode = 'facts';
      factsProfile = res.profile;
      portraitData = null;
      profileError = null;
    } else if (res.mode === 'legacy') {
      profileMode = 'legacy';
      factsProfile = null;
      portraitData = res.portrait;
      profileError = null;
    } else {
      profileMode = 'error';
      factsProfile = null;
      portraitData = null;
      profileError = res.error;
    }
    if (model.detail) draw();
  }

  async function mutatePortrait(changes, msg) {
    const version = profileMode === 'facts' ? factsProfile?.version : portraitData?.version;
    if (!version || portraitBusy || !canWriteCustomer() || !may('portrait')) return;
    portraitBusy = true;
    profileNotice = null;
    if (profileMode === 'facts') renderPlan();
    try {
      const updated = await request('/customers/' + encodeURIComponent(id) + '/portrait', {
        method: 'POST', json: { version, changes }, signal,
      });
      if (signal.aborted) return;
      if (profileMode === 'facts') {
        toast(msg);
        await loadProfile(true);
      } else {
        portraitData = updated;
        toast(msg);
        draw();
      }
      void plans.refresh();
      updateCoach?.();
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 409) {
        profileNotice = { error: true, text: '画像刚被更新，已自动刷新，请核对后再保存。' };
        await loadProfile(true);
        toast('画像已更新，请核对后重试');
      } else {
        profileNotice = { error: true, text: error?.message || '画像保存失败' };
        toast(error?.message || '画像保存失败');
        if (profileMode === 'facts') renderPlan();
      }
    } finally {
      if (!signal.aborted) {
        portraitBusy = false;
        if (profileMode === 'facts' && model.detail) renderPlan();
      }
    }
  }

  async function submitFactsReview(item, decision) {
    if (!factsProfile?.version || !item?.id || portraitBusy || profileIsReadOnly({ detail: model.detail, profile: factsProfile, bossViewer })) return;
    const version = factsProfile.version;
    const requestId = reviewTracker.requestIdFor(version, item.id, decision);
    const ticket = ++profileTicket;
    portraitBusy = true;
    profileNotice = null;
    renderPlan();
    try {
      const updated = await request('/customers/' + encodeURIComponent(id) + '/profile/review', {
        method: 'POST',
        json: { version, id: item.id, decision, requestId, ...(decision==='correct' && {value:item.correction}) },
        signal,
      });
      if (signal.aborted || ticket !== profileTicket) return;
      if (updated?.id && String(updated.id) !== String(id)) return;
      reviewTracker.complete(version, item.id, decision);
      factsProfile = updated;
      profileMode = 'facts';
      profileNotice = null;
      toast(decision==='correct' ? '画像已修正' : decision === 'accept' ? '已确认该条事实' : '已标记为不对');
      draw();
      void plans.refresh();
      updateCoach?.();
    } catch (error) {
      if (signal.aborted || ticket !== profileTicket) return;
      if (error?.status === 409) {
        reviewTracker.complete(version, item.id, decision);
        profileNotice = { error: true, text: '画像刚有变化，已刷新，请重新核对。' };
        toast('画像刚有变化，已刷新，请重新核对');
        await loadProfile(true);
      } else if (error?.status === 403 || error?.code === 'READ_ONLY') {
        reviewTracker.reset();
        profileNotice = { error: true, text: error?.message || '当前为只读模式，无法操作。' };
        toast(profileNotice.text);
        void refreshDetail();
        await loadProfile(true);
      } else if (profileIsRetryableError(error)) {
        // 网络/5xx 重试保留同一个 requestId
        profileNotice = {
          error: true,
          text: (error?.message || '网络异常，提交未确认') + '，可重试。',
          retry: () => void submitFactsReview(item, decision),
        };
        toast(error?.message || '提交失败，请重试');
        renderPlan();
      } else {
        reviewTracker.complete(version, item.id, decision);
        profileNotice = { error: true, text: error?.message || '操作失败，请稍后重试。' };
        toast(profileNotice.text);
        renderPlan();
      }
    } finally {
      if (!signal.aborted) {
        portraitBusy = false;
        if (model.detail) renderPlan();
      }
    }
  }

  function openPortraitEditor(key, label, currentVal) {
    const dialog = element('dialog', undefined, 'customer-editor');
    dialog.setAttribute('aria-label', '编辑' + label);
    const form = element('form');
    const input = element('input');
    input.type = 'text';
    input.maxLength = 60;
    input.value = currentVal || '';
    input.placeholder = '输入 1–60 字内容（如需还原请点恢复 AI）';
    input.required = true;
    const fld = element('label', label);
    fld.append(input);
    const cancel = actionButton('取消', () => dialog.close());
    const saveBtn = element('button', '保存', 'action primary');
    saveBtn.type = 'submit';
    const ops = element('div', undefined, 'editor-actions');
    ops.append(cancel, saveBtn);
    form.append(element('h2', '编辑 · ' + label), fld, ops);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const cleaned = input.value.trim();
      if (!cleaned) {
        toast('请输入 1–60 字内容；如需还原请点「恢复 AI 提取」');
        input.focus();
        return;
      }
      dialog.close();
      await mutatePortrait({ [key]: { value: cleaned } }, label + '已保存');
    });
    dialog.append(form);
    document.body.append(dialog);
    const close = () => dialog.close();
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    input.focus();
  }

  async function loadTagSuggestions() {
    if (tagSuggestionsLoaded) return;
    tagSuggestionsLoaded = true;
    try {
      const data = await request('/tags/suggestions', { signal });
      if (!signal.aborted && data) {
        tagSuggestions = data;
        if (model.detail) draw();
      }
    } catch { /* 接口未就绪或无权限时仅本地编辑 */ }
  }

  async function loadEvidence() {
    const older = evidence.state.loaded;
    const height = channel.scrollHeight, y = channel.scrollTop;
    const pending = evidence.load();
    if (!older) renderEvidencePane();
    try {
      await pending;
      if (signal.aborted) return;
      renderEvidencePane();
      if (older) channel.scrollTop = y + channel.scrollHeight - height;
      else if (!selectedEvidence) channel.scrollTop = channel.scrollHeight;
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (customerErrorAction(error) === 'missing') return failure(error);
      renderEvidencePane(error);
    }
  }

  const activeBlobUrls = new Set();
  signal.addEventListener('abort', () => {
    for (const url of activeBlobUrls) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    activeBlobUrls.clear();
  }, { once: true });

  async function openImageLightbox(imageUrl) {
    if (!request.fetchBlob) return toast('当前环境不支持预览原图');
    const dialog = element('dialog', undefined, 'decision-sheet media-lightbox');
    dialog.setAttribute('aria-label', '查看聊天截图原图');
    const head = element('div', undefined, 'sheet-head');
    head.append(element('h2', '截图原图'));
    const closeBtn = element('button', undefined, 'sheet-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.append(iconSvg('x', 13));
    head.append(closeBtn);
    const body = element('div', undefined, 'lightbox-body');
    body.append(element('p', '正在加载加密原图…', 'list-state'));
    dialog.append(head, body);

    let objUrl = null;
    const cleanup = () => {
      if (objUrl) {
        try { URL.revokeObjectURL(objUrl); } catch {}
        activeBlobUrls.delete(objUrl);
        objUrl = null;
      }
      signal.removeEventListener('abort', close);
      dialog.remove();
    };
    const close = () => { if (dialog.open) dialog.close(); };
    closeBtn.addEventListener('click', close);
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', cleanup, { once: true });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');

    try {
      const blob = await request.fetchBlob(imageUrl, { signal, customerId:id });
      if (signal.aborted || !dialog.isConnected) return;
      objUrl = URL.createObjectURL(blob);
      activeBlobUrls.add(objUrl);
      const img = element('img', undefined, 'lightbox-img');
      img.alt = '聊天截图原图';
      img.src = objUrl;
      body.replaceChildren(img);
    } catch (err) {
      if (signal.aborted || !dialog.isConnected) return;
      const msg = err?.code === 'MEDIA_EXPIRED' ? '原图已过 30 天留存期，保留聊天文字记录。'
        : err?.code === 'MEDIA_LINK_INVALID' ? '原图链接已过期，请刷新聊天记录后重开。'
          : err?.message || '原图加载失败';
      body.replaceChildren(element('p', msg, 'coverage warn'));
    }
  }

  function displayTab(key) {
    if (key === activeTab) return;
    activeTab = key;
    ensureChatLoaded();
    for (const button of tabBar.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', String(button.dataset.tab === key));
    renderEvidencePane();
    channel.scrollTop = key === 'evidence' ? channel.scrollHeight : 0;
  }

  function ensureChatLoaded() {
    if (activeTab !== 'activity' && !evidence.state.loaded && !evidence.state.loading) void loadEvidence();
  }

  function renderEvidencePane(error) {
    if (!model.detail || signal.aborted) return;
    for (const node of channel.querySelectorAll('audio')) {
      node.pause();
      URL.revokeObjectURL(node.src);
      activeBlobUrls.delete(node.src);
    }
    const state = evidence.state;
    const count = chatFiles(state).length;
    attachmentsTab.textContent = '附件' + (count ? ' ' + count : '');
    if (activeTab === 'activity') {
      channel.replaceChildren(customerTimeline(model.detail.customer.events || [],model.detail.customer,person));
      return;
    }
    const parts = [];
    const pending=(state.positions||[]).filter(slot=>['pending','later','failed'].includes(slot.status));
    if(activeTab==='evidence' && pending.length && canWriteCustomer() && may('uploadRecording')) {
      parts.push(actionButton('通话 '+state.positions.length+' 次 · 待处理 '+pending.length+' 次',()=>
        callPendingList({request,customerId:id,signal,onSelect:slot=>void openPendingCall(slot,request,signal,()=>afterMedia({}))})));
    }
    if (state.nextCursor && !error) parts.push(actionButton('更早的记录', () => loadEvidence()));
    const list = renderChatTimeline(state, {
      files: activeTab === 'recordings', request, signal, image: openImageLightbox, urls: activeBlobUrls,
      serverNow: planData?.serverNow, onTranscript:showTranscript,
      canPosition:canWriteCustomer() && may('uploadRecording'),onCallSaved:()=>afterMedia({}),
      customer: model.detail.customer, error,
    });
    parts.push(list);
    if (error) parts.push(element('p', error.message, 'coverage danger'), actionButton('重试', () => loadEvidence()));
    channel.replaceChildren(...parts);
  }

  const model = createCustomerDetail(request, id, signal);
  const plans = customerFollowups({
    request, id, signal, focusId, drawer: true, onSource: locateSource,
    onSnapshot(data) {
      const old = planData;
      planData = data;
      updateCoach?.();
      renderPlan();
      if (old && old.mediaRevision !== data.mediaRevision) {
        selectedEvidence = null;
        evidence.reset();
        ensureChatLoaded();
      }
      if (!busy && model.detail && data.customerVersion > model.detail.version) void refreshDetail(true);
      if (focusId) { focusId = null; openView('profile'); }
    },
    onChanged() { agenda?.refresh(); },
    onAccessLost() {
      if (signal.aborted) return;
      noteDrafts?.delete(id);
      scope.abort();
      show(emptyState('客户权限已变化', '请回列表重新打开客户。'), listButton());
    },
  });
  let busy = false;
  let registered;
  const listButton = () => pageBack('回客户列表', back);

  function failure(error) {
    if (signal.aborted) return;
    const missing = customerErrorAction(error) === 'missing';
    if (missing) { noteDrafts?.delete(id); scope.abort(); }
    const state = missing ? emptyState('客户不存在或无权查看') : emptyState('客户详情加载失败', error.message);
    state.prepend(listButton());
    if (missing) show(state);
    else show(state, actionButton('重试', readDetail));
  }

  async function readDetail() {
    show(loading('正在加载客户详情…'));
    try {
      await model.load();
      if (!signal.aborted) draw();
    } catch (error) { failure(error); }
  }

  async function loadDeals(force = false) {
    if (!force && (dealsState.status === 'loading' || dealsState.status === 'ready')) return;
    const ticket = ++dealsTicket;
    dealsState = { status: 'loading', data: dealsState.data, error: '' };
    if (model.detail) draw();
    try {
      const data = await request('/customers/' + encodeURIComponent(id) + '/deals', { signal });
      if (signal.aborted || ticket !== dealsTicket) return;
      dealsState = { status: 'ready', data, error: '' };
    } catch (error) {
      if (signal.aborted || ticket !== dealsTicket) return;
      dealsState = { status: 'error', data: null, error: error?.message || '成交记录读取失败' };
    }
    if (!signal.aborted && model.detail) draw();
  }

  function openRevokeDealDialog(deal) {
    if (busy || !canWriteCustomer()) return;
    const dialog = element('dialog', undefined, 'customer-editor');
    dialog.setAttribute('aria-label', '撤销成交');
    const form = element('form');
    const reason = element('textarea');
    reason.rows = 3;
    reason.maxLength = 200;
    reason.required = true;
    reason.placeholder = '请说明撤销原因（如退款、登记错误等）';
    const fld = element('label', '撤销原因（必填）');
    fld.append(reason);
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');
    const cancel = actionButton('取消', () => dialog.close());
    const confirmBtn = element('button', '确认撤销', 'action primary');
    confirmBtn.type = 'submit';
    const ops = element('div', undefined, 'editor-actions');
    ops.append(cancel, confirmBtn);
    form.append(element('h2', '撤销成交 · ¥' + Number(deal.amount || 0).toLocaleString('zh-CN')), fld, alertNode, ops);
    dialog.append(form);
    const close = () => { if (dialog.open) dialog.close(); };
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    const requestId = crypto.randomUUID();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const text = reason.value.trim();
      if (!text) { alertNode.textContent = '请填写撤销原因。'; return; }
      alertNode.textContent = '';
      confirmBtn.disabled = cancel.disabled = true;
      try {
        await request('/customers/' + encodeURIComponent(id) + '/deals/revoke', {
          method: 'POST',
          json: { version: dealsState.data?.version ?? model.detail.version, requestId, dealId: deal.id, reason: text },
          signal,
        });
        if (signal.aborted) return;
        close();
        toast('成交已撤销');
        await model.load().catch(() => undefined);
        await loadDeals(true);
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error?.message || '撤销失败，请刷新重试';
      } finally {
        if (dialog.open) confirmBtn.disabled = cancel.disabled = false;
      }
    });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    reason.focus();
  }

  async function resumeDisposition(customer) {
    if (dispositionBusy || !canWriteCustomer()) return;
    const expectedVersion = Number.isSafeInteger(customer.dispositionVersion)
      ? customer.dispositionVersion
      : customer.disposition?.version;
    dispositionBusy = true;
    draw();
    try {
      await request('/customers/' + encodeURIComponent(id) + '/disposition', {
        method: 'POST',
        json: { action: 'resume', expectedVersion, idempotencyKey: crypto.randomUUID() },
        signal,
      });
      if (signal.aborted) return;
      toast('已撤销本次无需上传');
      await model.load().catch(() => undefined);
    } catch (error) {
      if (!signal.aborted) toast(error?.message || '操作失败，请刷新核对');
    } finally {
      dispositionBusy = false;
      if (!signal.aborted && model.detail) draw();
    }
  }

  function openDispositionDialog(customer) {
    if (dispositionBusy || !canWriteCustomer() || !Number.isSafeInteger(customer.dispositionVersion)) return;
    const dialog = element('dialog', undefined, 'customer-editor');
    dialog.setAttribute('aria-label', '标记本次无需上传');
    const form = element('form');
    const reasonSelect = choiceSelect(dispositionReasons, customer.disposition?.reasonCode || 'wrong_contact');
    const reasonFld = element('label', '原因');
    reasonFld.append(reasonSelect);
    const note = element('textarea');
    note.rows = 3;
    note.maxLength = 500;
    note.value = customer.disposition?.note || '';
    note.placeholder = '补充说明（选填，最多 500 字）';
    const noteFld = element('label', '备注（选填）');
    noteFld.append(note);
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');
    const cancel = actionButton('取消', () => dialog.close());
    const saveBtn = element('button', '确认标记', 'action primary');
    saveBtn.type = 'submit';
    const ops = element('div', undefined, 'editor-actions');
    ops.append(cancel, saveBtn);
    form.append(element('h2', '标记本次无需上传'), reasonFld, noteFld, alertNode, ops);
    dialog.append(form);
    const close = () => { if (dialog.open) dialog.close(); };
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    const idempotencyKey = crypto.randomUUID();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      alertNode.textContent = '';
      saveBtn.disabled = cancel.disabled = true;
      try {
        await request('/customers/' + encodeURIComponent(id) + '/disposition', {
          method: 'POST',
          json: {
            action: 'waive',
            reasonCode: reasonSelect.value,
            note: note.value.trim(),
            expectedVersion: customer.dispositionVersion,
            idempotencyKey,
          },
          signal,
        });
        if (signal.aborted) return;
        close();
        toast('已标记本次无需上传');
        await model.load().catch(() => undefined);
        if (!signal.aborted) draw();
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error?.message || '标记失败，请重试';
      } finally {
        if (dialog.open) saveBtn.disabled = cancel.disabled = false;
      }
    });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function edit(type, suggestion) {
    if (busy) return;
    let dealSaved = false;
    customerEditor({
      type,
      card: model.detail.customer,
      signal,
      suggestion,
      async save(data, close) {
        if (data.openDeal) { close(); edit('deal'); return; }
        await submit(async () => {
          if (type === 'wake') return decide(suggestion, 'accept', data);
          if (type !== 'deal') return model.write('crm', data);
          const receipt = await model.write('deals', suggestion ? { ...data, suggestionSignature: suggestion.signature } : data);
          dealSaved = true;
          dealsState = { status: 'idle', data: null, error: '' };
          if (suggestion && !signal.aborted) {
            registered = { signature: suggestion.signature, dealId: receipt.deal.id };
            if (receipt.suggestionResolved === undefined && receipt.customer?.aiPendingSuggestion?.signature === suggestion.signature) {
              await decide(suggestion, 'accept', { dealId: receipt.deal.id });
            }
          }
        }, close, type === 'deal' ? '成交已登记' : '已保存', true, () => dealSaved);
      },
    });
  }

  function decide(suggestion, decision, fields = {}) {
    return model.write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
  }

  async function submit(task, close, success, inForm = false, isDealSaved = () => false) {
    if (busy) return;
    busy = true;
    let showCustomer = true;
    draw();
    try {
      await task();
      if (signal.aborted) return;
      close?.();
      draw();
      toast(success);
      try { await model.load(); }
      catch (error) {
        if (customerErrorAction(error) === 'missing') { showCustomer = false; failure(error); return; }
        if (!signal.aborted) toast(success + '，最近动态暂未刷新。');
      }
    } catch (error) {
      if (signal.aborted) return;
      const action = customerErrorAction(error);
      const dealSaved = isDealSaved();
      if (!model.detail || action === 'missing') {
        showCustomer = false;
        close?.();
        failure(error);
        if (dealSaved) toast('成交已登记，请勿重复登记。');
        return;
      }
      const message = error.code === 'VERSION_CONFLICT' ? '客户已被更新，已刷新' : error.message;
      if (dealSaved || action === 'refreshDetail') close?.();
      else if (inForm) throw error;
      toast((dealSaved ? '成交已登记。' : '') + message);
    } finally {
      busy = false;
      if (!signal.aborted && showCustomer && model.detail) draw();
    }
  }

  function openQuickNote() {
    if (busy) return;
    const dialog = element('dialog', undefined, 'decision-sheet');
    dialog.dataset.tone = 'cyan';
    dialog.setAttribute('aria-label', '30秒跟进速记');

    const head = element('div', undefined, 'sheet-head');
    const titleWrap = element('div', undefined, 'sheet-title-wrap');
    const badge = element('span', '30秒速记', 'status-badge');
    badge.dataset.tone = 'cyan';
    titleWrap.append(badge, element('h2', '记一条跟进'));
    const closeIcon = element('button', undefined, 'sheet-close');
    closeIcon.type = 'button';
    closeIcon.setAttribute('aria-label', '关闭');
    closeIcon.append(iconSvg('x', 13));
    head.append(titleWrap, closeIcon);

    const form = element('form');
    const textWrap = element('label', '本次沟通要点（记入已首联与跟进动态，不触发 SABC 升级）');
    const textarea = element('textarea');
    textarea.maxLength = 2000;
    textarea.rows = 4;
    textarea.placeholder = '例如：刚通完电话，校长关注师资和收费，下周三发对比方案（也可仅点选下方标签）…';
    textWrap.append(textarea);

    const selectedTags = new Set();
    const chipBox = element('div', undefined, 'tag-suggest-chips');
    for (const label of quickNoteTags) {
      const chip = element('button', label, 'tag-suggest-chip');
      chip.type = 'button';
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', () => {
        if (selectedTags.has(label)) selectedTags.delete(label);
        else selectedTags.add(label);
        const active = selectedTags.has(label);
        chip.setAttribute('aria-pressed', String(active));
        chip.classList.toggle('is-product', active);
      });
      chipBox.append(chip);
    }

    const callAction = model.detail.capabilities?.quickNoteAction === 1 && !planRestriction(model.detail.customer)
      ? choiceSelect({ attempt: '未接通 · 保留原约定', connected: '已接通 · 记录通话' }, '', '普通速记') : null;
    let pendingNote;
    const followWrap = element('label', '下次跟进日（选填）');
    const followInput = element('input');
    followInput.type = 'date';
    followWrap.append(followInput, quickDateChips({ input: followInput }));

    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');

    const actions = element('div', undefined, 'sheet-actions');
    const cancelBtn = actionButton('取消', () => dialog.close());
    cancelBtn.classList.add('sheet-btn-muted');
    const submitBtn = element('button', '保存跟进 →', 'action primary sheet-btn-primary');
    submitBtn.type = 'submit';
    actions.append(cancelBtn, submitBtn);

    if (callAction) {
      callAction.setAttribute('aria-label','通话结果');
      callAction.addEventListener('change', () => { followWrap.hidden = callAction.value === 'attempt'; });
    }
    form.append(textWrap, chipBox, ...(callAction ? [callAction] : []), followWrap, alertNode, actions);
    dialog.append(head, form);

    const close = () => { if (dialog.open) dialog.close(); };
    closeIcon.addEventListener('click', () => { if (!submitBtn.disabled) close(); });
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('cancel', event => { if (submitBtn.disabled) event.preventDefault(); });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submitBtn.disabled) return;
      const text = textarea.value.trim();
      if (!text && !selectedTags.size && !callAction?.value) {
        alertNode.textContent = '请填写沟通要点或至少选择一个快捷标签';
        return;
      }
      alertNode.textContent = '';
      submitBtn.disabled = cancelBtn.disabled = closeIcon.disabled = true;
      try {
        const payload = { version: model.detail.version, text, source: 'note' };
        if (selectedTags.size) payload.quickTags = [...selectedTags];
        if (followInput.value && callAction?.value !== 'attempt') payload.nextFollowAt = followInput.value;
        if (model.detail.capabilities?.quickNoteAction === 1) {
          payload.action = callAction?.value || 'note';
          const key = JSON.stringify(payload);
          if (pendingNote?.key !== key) pendingNote = { key, value: crypto.randomUUID() };
          payload.idempotencyKey = pendingNote.value;
        }
        await request('/customers/' + encodeURIComponent(id) + '/quick-note', { method: 'POST', json: payload, signal });
        if (signal.aborted) return;
        close();
        toast('已记入跟进动态');
        await model.load().catch(() => undefined);
        if (!signal.aborted) draw();
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error?.message || '保存失败，请重试';
      } finally {
        if (dialog.open) submitBtn.disabled = cancelBtn.disabled = closeIcon.disabled = false;
      }
    });

    document.body.append(dialog);
    dialog.showModal();
    textarea.focus();
  }

  function suggestionCard(suggestion, isReadOnly) {
    const box = element('section', undefined, 'detail-card suggestion-card');
    const title = element('h2', undefined, 'card-heading');
    const badge = element('span', 'AI 建议', 'ai-label');
    title.append(badge, element('span', suggestion.type === 'grade' ? '建议改为 ' + suggestion.grade + ' 级' : stageLabels[suggestion.type] || '待确认'));
    box.append(title);
    if (suggestion.reason || !suggestion.quote) box.append(element('p', endReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'));
    if (suggestion.quote) {
      const quoteWell = element('div', undefined, 'glass-well');
      quoteWell.append(element('blockquote', '“' + suggestion.quote + '”'));
      box.append(quoteWell);
    }
    if (suggestion.wakeAt) box.append(element('p', '建议唤醒日 · ' + suggestion.wakeAt));
    if (!isReadOnly) {
      const accept = actionButton('采纳', () => {
        if (suggestion.type === 'sleeping') return edit('wake', suggestion);
        if (suggestion.type === 'won' && registered?.signature !== suggestion.signature) return edit('deal', suggestion);
        const fields = suggestion.type === 'won' ? { dealId: registered.dealId } : {};
        submit(() => decide(suggestion, 'accept', fields), null, '已采纳');
      });
      const dismiss = actionButton('忽略', () => submit(() => decide(suggestion, 'dismiss'), null, '已忽略'));
      accept.classList.add('cobalt-soft');
      dismiss.classList.add('quiet');
      accept.disabled = dismiss.disabled = busy || !suggestion.signature;
      if (!suggestion.signature) box.append(element('p', '建议缺少签名，暂时无法确认。'));
      const actions = element('div', undefined, 'inline-actions');
      actions.append(accept, dismiss);
      box.append(actions);
    }
    return box;
  }

  function editButton(type, label, isReadOnly) {
    const button = actionButton(label, () => edit(type));
    button.disabled = busy || isReadOnly || (type === 'plan' && Boolean(planRestriction(model.detail.customer)));
    if (label === '改') button.setAttribute('aria-label', '修改' + ({ stage: '阶段', plan: '跟进计划', grade: '评级', tags: '标签' })[type]);
    if (type === 'deal') button.classList.add('primary');
    return button;
  }

  function statusCard(card, isReadOnly) {
    const section = element('section', undefined, 'detail-card glass-card');
    const rows = element('dl');
    const bucket = card.actionBucket;
    const mod = type => isReadOnly ? null : editButton(type, '改', false);
    const reviewHint = factsProfile?.grade?.reviewHint || card.grade?.reviewHint || null;
    rows.append(
      detailRow('阶段', stageLabels[card.stage], mod('stage')),
      detailRow('评级', (gradeLabels[card.grade.grade] || '待评估') + (card.grade.decayed ? ' · 已降级' : ''), mod('grade')),
      ...(reviewHint ? [detailRow('评级复核提示', '', renderGradeReviewHint(reviewHint, locateFactsEvidence))] : []),
      detailRow('待办分组', bucketLabels[bucket.bucket]),
      detailRow('分组原因', bucketReasons[bucket.reason] || bucket.reason),
      card.stage === 'sleeping'
        ? detailRow('唤醒日', detailFieldText('wakeAt', card.wakeAt))
        : detailRow('原跟进日期', card.nextFollowAt ? detailFieldText('nextFollowAt', card.nextFollowAt) : '—'),
      detailRow('原跟进事项', card.nextStep ? detailFieldText('nextStep', card.nextStep) : '—', mod('plan'))
    );
    if (!isReadOnly && !card.terminalType && /^[SABC]$/.test(card.grade.grade)) {
      const confirm = actionButton('确认等级不变', () => submit(() => model.write('crm/confirm-grade', {}), null, '已确认等级'));
      confirm.disabled = busy;
      rows.append(detailRow('等级复核', card.grade.decayed || '', confirm));
    }
    if (card.terminalReason) {
      rows.append(detailRow('结案原因', endReasons[card.terminalReason]
        || ({ legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' })[card.terminalReason] || card.terminalReason));
    }
    if (card.contactRestricted) rows.append(detailRow('联系许可', '限制联系'));
    section.append(element('h2', '客户状态'), rows);
    return section;
  }

  function portraitCard(isReadOnly) {
    if (!portraitData?.fields) return null;
    const wrap = element('section', undefined, 'detail-card');
    wrap.setAttribute('aria-label', '6 维客户画像');
    const filled = portraitFieldSpecs.filter(([k]) => Boolean(portraitData.fields[k]?.value)).length;
    const pHead = element('div', undefined, 'card-heading');
    pHead.append(element('h2', '6 维客户画像'), element('span', 'AI 已提取 ' + filled + '/6', 'status-badge ' + (filled >= 4 ? 'ok' : 'info')));
    wrap.append(pHead);
    if (portraitData.summary) wrap.append(element('p', portraitData.summary, 'detail-meta'));
    const grid = element('div', undefined, 'portrait-grid');
    for (const [key, fallbackLabel] of portraitFieldSpecs) {
      const f = portraitData.fields[key] || {};
      const label = f.label || fallbackLabel;
      const cell = element('div', undefined, 'portrait-cell');
      const head = element('div', undefined, 'portrait-cell-head');
      const lbl = element('span', undefined, 'card-heading');
      lbl.append(element('span', label));
      if (f.value) lbl.append(element('span', f.manual ? '手动' : 'AI', 'status-badge ' + (f.manual ? '' : 'info')));
      head.append(lbl);
      if (!isReadOnly) {
        const ops = element('span', undefined, 'inline-actions');
        if (f.manual) {
          const rst = actionButton('还原', () => void mutatePortrait({ [key]: { restore: true } }, '已恢复 AI 提取'));
          rst.classList.add('quiet', 'inline-mini-btn');
          ops.append(rst);
        }
        const ed = actionButton('改', () => openPortraitEditor(key, label, f.value || ''));
        ed.classList.add('quiet', 'inline-mini-btn');
        ops.append(ed);
        head.append(ops);
      }
      cell.append(head);
      cell.append(element('div', f.value || '待沟通明确', 'portrait-val' + (f.value ? '' : ' empty')));
      if (f.quote) cell.append(element('div', '“' + f.quote + '”', 'portrait-quote'));
      const cands = Array.isArray(f.candidates) ? f.candidates.filter(c => c?.value && c.value !== f.value) : [];
      if (cands.length && !isReadOnly) {
        const candRow = element('div', undefined, 'portrait-cand');
        candRow.append(element('span', 'AI 发现：' + cands[0].value));
        const adopt = actionButton('采纳', () => void mutatePortrait({ [key]: { value: cands[0].value } }, '已采纳 AI 发现'));
        adopt.classList.add('quiet', 'inline-mini-btn');
        candRow.append(adopt);
        cell.append(candRow);
      }
      grid.append(cell);
    }
    wrap.append(grid);
    return wrap;
  }

  const may = action => model.detail?.access?.actions?.[action] !== false;
  function canWriteCustomer() {
    const detail = model.detail, customer = detail?.customer;
    return !!customer && !bossViewer && !detail.readOnly && detail.canEdit !== false &&
      !customer.readOnly && customer.canEdit !== false;
  }

  function canDeleteManualCustomer() {
    const detail = model.detail;
    return canWriteCustomer() && detail.customer.id === id && detail.customer.manualEntry === true &&
      detail.access?.actions?.deleteManualCustomer === true && Number.isSafeInteger(detail.version) && detail.version >= 0;
  }

  let deleteButton;
  async function deleteManualCustomer() {
    if (signal.aborted || busy || deleteButton.disabled || !canDeleteManualCustomer()) return;
    const { customer, version } = model.detail;
    deleteButton.disabled = true;
    try {
      const confirmed = await pageConfirm('确定删除「' + customer.name + '」吗？删除后不可恢复。若有有效成交需先撤销成交。',
        { title: '删除手动客资', okLabel: '确认删除', signal });
      if (!confirmed || signal.aborted) return;
      rail.close();
      if (busy || !canDeleteManualCustomer() || model.detail.version !== version) {
        toast('客户状态已变化，请重新核对后再删除。');
        return;
      }
      const result = await request('/customers/' + encodeURIComponent(id) + '?version=' + encodeURIComponent(version),
        { method: 'DELETE', signal });
      if (signal.aborted) return;
      if (result?.deleted !== true || result.id !== id) return toast('未能确认删除结果，请刷新后核对。');
      scope.abort();
      noteDrafts?.delete(id);
      shotJobs.forgetCustomer(id);
      toast('已删除手动客资');
      back();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'VERSION_CONFLICT') {
        toast('客户已更新，正在刷新，请重新核对后再删除。');
        await refreshDetail();
      } else {
        toast(error.message || '删除失败，请稍后重试。');
      }
    } finally {
      deleteButton.disabled = false;
    }
  }

  function inspect(entry, name) {
    const sheet = chatSheet(name || '客户原话', signal);
    sheet.body.append(element('p', entry.excerpt || entry.quote || '暂无可查看的原文', 'pre-line'));
    const at = entry.at || entry.sourceAt;
    if (at) sheet.body.append(element('small', businessTimestamp(at)));
    sheet.open();
  }

  function showFact({key, label, value, source, meta}) {
    const sheet = chatSheet(label, signal);
    const body = sheet.body;
    body.classList.add('chat-fact-edit');
    body.append(element('strong', value || '待确认'), element('small', source?.source || '暂无已核实资料'));
    if (source?.excerpt) body.append(element('blockquote',source.excerpt));
    if (source?.underlying) body.append(element('small', '原资料 · ' + source.underlying));
    if (!canWriteCustomer() || !meta?.editable?.includes(key)) {
      sheet.open();
      return;
    }
    function field(label,node) {
      const wrapper = element('label',label);
      wrapper.append(node);
      body.append(wrapper);
      return node;
    }
    function select(label,options,selected) {
      const labels = Object.fromEntries(options.map(v=>[v,v]));
      return field(label,choiceSelect(labels,options.includes(selected) ? selected : '', '未指定'));
    }
    const preference = key === 'preference';
    let channel, period, text;
    if (preference) {
      channel = select('沟通方式',meta.channels,meta.selected?.channel);
      period = select('方便时段',meta.periods,meta.selected?.period);
      body.append(element('small','偏好不会改变客户的联系权限或新建提醒。'));
    } else {
      text = field('修改' + label,element('input'));
      text.value = value || '';
      text.maxLength = 60;
    }
    const notice = element('span',undefined,'fu-late');
    notice.setAttribute('role','alert');
    const actions = element('div',undefined,'inline-actions');
    let sending = false;
    async function submit(restore) {
      if (sending || !canWriteCustomer() || signal.aborted) return;
      if (!restore && (preference ? !channel.value && !period.value : !text.value.trim())) {
        notice.textContent = '请填写内容或选择偏好。'; return;
      }
      if (restore && !await pageConfirm('移除人工修改，重新按当前可用资料展示？', { okLabel: '恢复自动值', signal })) return;
      if (sending || !canWriteCustomer() || signal.aborted) return;
      sending = actions.inert = true;
      try {
        const updated = await request('/customers/' + encodeURIComponent(id) + '/followups/profile', {
          method:'POST', signal, json:{ field:key, version:meta.version,
            ...(restore ? {restore:true} : {value: preference ? {channel:channel.value,period:period.value} : text.value.trim()}) },
        });
        if (signal.aborted) return;
        planData = { ...planData, ...updated };
        updateCoach?.();
        renderPlan();
        sheet.close();
        toast(label + '已更新');
        void loadProfile(true);
        void plans.refresh();
      } catch (error) {
        if (signal.aborted) return;
        if ([401,403,404].includes(error.status)) return failure({status:404});
        if (error.status === 409) {
          save.disabled = true;
          notice.textContent = '其他页面已修改，保留了你的输入。请重新打开对照最新资料。';
          void plans.refresh();
        } else notice.textContent = error.message || '保存失败，内容已保留。';
      } finally { sending = actions.inert = false; }
    }
    const save = actionButton('保存修改', () => void submit(false));
    save.classList.add('primary');
    actions.append(save);
    if (meta.manual.includes(key)) actions.append(actionButton('恢复自动值', () => void submit(true)));
    body.append(notice,actions);
    sheet.open();
  }

  function showTranscript(recording) {
    const sheet = chatSheet('通话转写',signal);
    sheet.head.remove();
    sheet.body.className = 'call-replay-host';
    for (const node of channel.querySelectorAll('audio')) node.pause();
    const player = mountCallTranscript(sheet.body, {
      id, recording, request, formatTime:businessTimestamp,
      close:sheet.close,
      refresh:()=>{
        void plans.refresh();
        void loadProfile(true);
        evidence.reset();
        ensureChatLoaded();
        void refreshDetail();
        updateCoach?.();
      },
      plan:()=>({canEdit:canWriteCustomer() && planData?.canEdit !== false, items:planData?.items}),
      adjust:item=>{
        sheet.close();
        selectTask(item,item.state === 'review' ? 'adjust' : 'edit');
      },
      async fetchAudio(readSignal) {
        let source = recording.mediaUrl || evidence.state.recordings.find(r=>r.recordingId===recording.recordingId)?.mediaUrl;
        if (!source) {
          const data = await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=1',{signal:readSignal});
          source = data.recordings?.find(r=>r.recordingId===recording.recordingId)?.mediaUrl;
        }
        if (!source) throw Error('录音暂不可用');
        return request.fetchBlob(source,{signal:readSignal,customerId:id,timeoutMs:120000});
      },
      revoked:()=>{ sheet.close(); void failure({status:404}); },
    });
    signal.addEventListener('abort',player.dispose,{once:true});
    sheet.dialog.addEventListener('close',()=>{
      signal.removeEventListener('abort',player.dispose);
      player.dispose();
    },{once:true});
    sheet.open();
  }

  function inspectInteraction(entry, name) {
    const sheet = chatSheet(name,signal);
    sheet.body.append(element('p',entry.excerpt || '已记录互动','pre-line'),
      actionButton('定位沟通记录', () => {
        sheet.close();
        void locateSource({ ...entry, sourceId:entry.id, sourceType:entry.source, sourceVersion:entry.version });
      }));
    sheet.open();
  }

  async function locateSource(task) {
    // Never highlight a different message just because it contains the same text.
    const audio = task.sourceType === 'phone_asr';
    const clip = audio && /^recording:(.+):(\d+)$/.exec(task.sourceId);
    if (clip) return showTranscript({recordingId:clip[1],selected:Number(clip[2]),transcriptVersion:task.sourceVersion});
    const key = task.sourceId;
    const find = () => audio ? evidence.state.recordings.find(row => row.recordingId === key)
      : evidence.state.messages.find(msg => String(msg.id) === String(key));
    let match = find();
    for (let page=0; !match && page<3 && (!evidence.state.loaded || evidence.state.nextCursor); page++) {
      try { await evidence.load(); }
      catch (error) {
        if (signal.aborted) return;
        if ([401,403,404].includes(error.status)) return failure({status:404});
        break;
      }
      if (signal.aborted) return;
      match = find();
    }
    if (!match) return inspect(task, '未定位到材料，请核对原记录');
    if (!audio && ((task.sourceType && match.source !== task.sourceType) ||
        (task.sourceVersion != null && match.version !== task.sourceVersion))) {
      return inspect({excerpt:'材料版本已变化，请刷新记录后重试。'},'来源已更新');
    }
    selectedEvidence = key;
    if (activeTab === 'evidence') renderEvidencePane(); else displayTab('evidence');
    const node = [...channel.querySelectorAll('[data-evidence-id]')].find(row => row.dataset.evidenceId === String(key));
    if (!node) return inspect(task, '核对原记录');
    rail.close();
    node.scrollIntoView({block:'center'});
    node.classList.add('spotlight');
    setTimeout(() => node.classList.remove('spotlight'), 2200);
  }

  async function locateFactsEvidence(source) {
    const target = profileResolveEvidence(source, factsProfile);
    if (!target) { toast('未找到可定位的原文信息。'); return; }
    if (target.origin === 'recording' || target.origin === 'markdown') {
      rail.close();
      showTranscript({ recordingId: target.recordingId, selected: target.turnIndex, transcriptVersion: target.transcriptVersion });
      return;
    }
    if (target.origin === 'chat' || target.origin === 'unknown') {
      const findChat = () => evidence.state.messages.find(msg => profileMessageMatches(msg, target.messageId));
      let match = findChat();
      for (let page = 0; !match && page < 20 && (!evidence.state.loaded || evidence.state.nextCursor); page++) {
        try { await evidence.load(); }
        catch (error) {
          if (signal.aborted) return;
          if ([401, 403, 404].includes(error?.status)) return failure({ status: 404 });
          break;
        }
        if (signal.aborted) return;
        match = findChat();
      }
      if (match) {
        selectedEvidence = match.id;
        if (activeTab === 'evidence') renderEvidencePane(); else displayTab('evidence');
        const node = [...channel.querySelectorAll('[data-evidence-id]')].find(row => row.dataset.evidenceId === String(match.id));
        if (node) {
          rail.close();
          node.scrollIntoView?.({ block: 'center' });
          node.classList.add('spotlight');
          setTimeout(() => node.classList.remove('spotlight'), 2200);
          return;
        }
      }
      if (target.origin === 'chat') {
        toast('对应聊天原文已不存在或已撤回。');
        return;
      }
    }
    const matchedNote = profileFindNoteEvent(model.detail?.customer?.events || [], target);
    if (!matchedNote) {
      toast('对应原文已不存在或已撤回。');
      return;
    }
    const inChat = ['note', 'paste'].includes(matchedNote.source);
    if (inChat) {
      if (activeTab === 'evidence') renderEvidencePane(); else displayTab('evidence');
    } else {
      if (activeTab === 'activity') renderEvidencePane(); else displayTab('activity');
    }
    const matchNode = [...channel.querySelectorAll('[data-note-id],[data-note-at]')].find(row =>
      (matchedNote.id != null && row.dataset.noteId === String(matchedNote.id)) ||
      (matchedNote.at && row.dataset.noteAt === String(matchedNote.at)));
    rail.close();
    if (matchNode) {
      matchNode.scrollIntoView?.({ block: 'center' });
      matchNode.classList.add('spotlight');
      setTimeout(() => matchNode.classList.remove('spotlight'), 2200);
    } else {
      toast('已定位到动态列表，请查看对应速记。');
    }
  }

  function askCoachGap(label) {
    if (!canWriteCustomer() || !may('coach') || model.detail?.customer?.contactRestricted || ['stop', 'closed', 'wait'].includes(planData?.restriction)) return;
    const question = '请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口';
    if (coachDrawer) {
      openView('coach');
      if (askCoachQuestion) askCoachQuestion(question);
      else pendingGapQuestion = question;
    } else {
      location.href = homePath + 'c/' + encodeURIComponent(id) + '/coach';
    }
  }

  function renderPlan() {
    if (!model.detail || signal.aborted) return;
    const customer = model.detail.customer;
    const data = planData;
    const readOnly = profileIsReadOnly({ detail: model.detail, profile: factsProfile, bossViewer });
    const owner = !canWriteCustomer() ? (customer.ownerName || '') + ' · 只读' :
      customer.ownerId === person?.id || !customer.ownerName ? '我负责' : customer.ownerName + '负责';
    if (titleLabel) {
      const name = customer.name || '未命名客户';
      const short = name.split(/\s+·\s+/u)[0];
      titleLabel.textContent = data?.profile?.org && !short.includes(data.profile.org) ? short + ' · ' + data.profile.org : name;
      titleLabel.title = titleLabel.textContent;
    }
    if (gradeHintSlot) {
      const hint = factsProfile?.grade?.reviewHint || customer.grade?.reviewHint || null;
      const hintNode = renderGradeReviewHint(hint, locateFactsEvidence);
      gradeHintSlot.replaceChildren(...(hintNode ? [hintNode] : []));
      gradeHintSlot.hidden = !hintNode;
    }
    if (metaLine) metaLine.textContent = [customer.manualEntry === true && '手动添加', customer.wecomAccountName || data?.wecomAccountName, owner,
      data?.profile?.city ?? portraitData?.fields?.city?.value, ...(data?.profileTopics || [portraitData?.fields?.scale?.value])].filter(Boolean).join(' · ');
    const ordered = chatPlanOrder(data?.items || []).filter(item => ['open','review','retry'].includes(item.state));
    const copy = data ? chatPlanSummary(data) : customer.nextStep || '查看画像与计划';
    const steps = element('span', undefined, 'chat-steps');
    const labels = ordered.length > 1 ? copy.split(' → ') : [copy];
    labels.forEach((label, index) => {
      if (index) steps.append(iconSvg('arrowRight', 14));
      const point = element('span');
      point.append(iconSvg(ordered[index]?.kind || 'calendar', 14), element('span', label));
      steps.append(point);
    });
    chain.replaceChildren(steps, iconSvg('chev', 15));
    chain.setAttribute('aria-label', '画像与计划 · ' + copy);
    if (composer) composer.render(canWriteCustomer() ? data : null);
    const blocks = [];
    const manual = manualCustomerOverview(customer);
    if (manual) blocks.push(manual);
    if (profileMode === 'facts' && factsProfile) {
      const canAsk = !readOnly && may('coach') && !customer.contactRestricted && !['stop', 'closed', 'wait'].includes(data?.restriction);
      blocks.push(renderFactsProfilePanel({
        request, signal: signal, profile: factsProfile,
        readOnly,
        canEditPortrait: profileCanEditPortrait({ detail: model.detail, profile: factsProfile, bossViewer }),
        busy: portraitBusy,
        notice: profileNotice,
        expandedFields,
        expandedChanges,
        expandedMissing,
        onToggleField: key => {
          if (expandedFields.has(key)) expandedFields.delete(key);
          else expandedFields.add(key);
          renderPlan();
        },
        onToggleChanges: () => { expandedChanges = !expandedChanges; renderPlan(); },
        onToggleMissing: () => { expandedMissing = !expandedMissing; renderPlan(); },
        onReview: (item, decision) => void submitFactsReview(item, decision),
        onEditField: (_fieldKey, portraitKey, label, currentVal) => openPortraitEditor(portraitKey, label, currentVal),
        onRestoreField: (_fieldKey, portraitKey, label) => void mutatePortrait({ [portraitKey]: { restore: true } }, label + '已恢复 AI 提取'),
        onAskGap: canAsk ? askCoachGap : null,
        onInspectField: (fieldView, entry) => openFactsEvidenceSheet({
          request, profile:factsProfile, fieldView,
          focusEntry: entry,
          readOnly,
          busy: portraitBusy,
          signal,
          formatTime: businessTimestamp,
          onReview: (item, decision) => void submitFactsReview(item, decision),
          onLocate: item => void locateFactsEvidence(item),
        }),
        onLocateEvidence: item => void locateFactsEvidence(item),
      }));
    } else if (profileMode === 'error') {
      blocks.push(renderFactsProfileError(profileError, () => void loadProfile(true)));
    } else if (profileMode === 'loading') {
      const loadingCard = element('section', undefined, 'detail-card facts-profile');
      loadingCard.append(element('h2', '客户画像'), element('p', '正在读取客户画像…', 'list-state'));
      blocks.push(loadingCard);
    } else if (data?.profile) {
      blocks.push(chatProfileCard(data, customer, inspect, showFact));
    }
    if (data?.interactionDays?.length) blocks.push(chatInteractionCard(data.interactionDays, inspectInteraction));
    profile.replaceChildren(...blocks);
  }

  function selectTask(task, intent, seed) {
    if (!canWriteCustomer()) return;
    if (['create','select','edit','adjust','retry'].includes(intent)) {
      openView('profile');
      if (intent !== 'select') plans.perform(task, intent, seed);
      return;
    }
    const sheet = chatSheet(task.title, signal);
    const result = (label, value) => actionButton(label, () => {
      sheet.close();
      plans.perform(task, value);
      if (['miss','partial'].includes(value)) openView('profile');
    });
    const actions = element('div', undefined, 'chat-result-actions');
    if (intent === 'talked') actions.append(result('已接通未谈完', 'partial'), result('完成回电', 'talked'));
    else if (intent === 'miss') actions.append(result('记录未接通', 'miss'));
    else actions.append(result('确认已发', 'sent'));
    sheet.body.append(element('p', (model.detail.customer.name || '客户') + ' · ' + (task.day || '未定日期') +
      ' ' + (task.start || '') + ' · 仅记录结果'), actions);
    sheet.open();
  }

  function openView(key) {
    if (!model.detail || signal.aborted) return;
    if (key === 'coach' && (!canWriteCustomer() || !may('coach'))) return;
    const tabs = element('div', undefined, 'chat-rail-tabs');
    for (const [name, label] of [['profile','画像与计划'],['coach','AI 军师']]) {
      if (name === 'coach' && (!may('coach') || !canWriteCustomer() || !coachDrawer)) continue;
      const tab = actionButton(label, () => openView(name));
      tab.setAttribute('aria-pressed', String(key === name));
      if (name === 'coach') tab.prepend(iconSvg('sparkles', 14));
      tabs.append(tab);
    }
    rail.heading.replaceChildren(tabs);
    if (key === 'profile') rail.body.replaceChildren(profilePlan, profile, work);
    if (key === 'tools') {
      rail.heading.textContent = '客户操作';
      rail.body.replaceChildren(notes);
    }
    if (key === 'coach') {
      if (!coaching) {
        coaching = element('div', undefined, 'chat-coach-view');
        focusCoach = coachDrawer({ signal, customerId: id, insideDrawer: true, refreshPlans: plans.refresh,
          getContext:() => planData,
          onProfile:() => openView('profile'),
          onQuote:entry => inspect(entry,'客户最近的沟通'),
          onContextReady(fn) { updateCoach = fn; },
          onAskReady(fn) {
            askCoachQuestion = fn;
            if (!fn) pendingGapQuestion = null;
            else if (pendingGapQuestion) {
              const q = pendingGapQuestion;
              pendingGapQuestion = null;
              queueMicrotask(() => fn(q));
            }
          },
          onNextStep(text,onCreated) {
            if (!canWriteCustomer() || !planData?.canEdit || planData.restriction) return;
            selectTask(null,'create',{ suggestion:true, onCreated, choices:[{ kind:'check',
              title:text.trim().split(/[。\n]/)[0].trim().slice(0,100) || '核对军师建议',
              reason:'来自军师的建议，保存前可修改。默认仅内部核对。' }] });
          },
          canPlan: () => canWriteCustomer() && planData?.canEdit && !planData.restriction,
          contactBlocked: () => !may('coach') || !canWriteCustomer() || model.detail?.customer?.contactRestricted || ['stop','closed','wait'].includes(planData?.restriction),
          ready(send) {
            submitScreenshot = send;
            if (!send) pendingSuggestion = null;
            else if (pendingSuggestion) {
              const receipt = pendingSuggestion;
              pendingSuggestion = null;
              queueMicrotask(() => send(receipt));
            }
          }, show: view => {
          if (!signal.aborted) coaching.replaceChildren(view);
        } });
      } else focusCoach?.();
      updateCoach?.();
      rail.body.replaceChildren(coaching);
    }
    rail.open();
  }

  async function saveInternal(text) {
    if (!canWriteCustomer() || !may('quickNote') || busy) throw new Error('暂时无法保存，请先核对客户状态');
    const payload = { version: model.detail.version, text, source: 'note' };
    let updated;
    try { updated = await request('/customers/' + encodeURIComponent(id) + '/quick-note', { method: 'POST', json: payload, signal }); }
    catch (error) {
      if (error.status === 409) await model.load().catch(() => {});
      if (error.status === 403 || error.status === 404) failure({ status: 404 });
      throw error;
    }
    if (signal.aborted) return;
    model.syncVersion(updated.version);
    toast('已保存至内部跟进记录');
    await refreshDetail(false,true);
  }

  async function refreshDetail(fromPoll = false, savedNote = false) {
    try { await model.load(); }
    catch (error) {
      if (error.status === 403 || error.status === 404) return failure({ status: 404 });
      return;
    }
    if (signal.aborted) return;
    draw();
    if (activeTab === 'activity' || activeTab === 'evidence' && (fromPoll || savedNote)) {
      const atBottom = channel.scrollTop + channel.clientHeight >= channel.scrollHeight - 8;
      renderEvidencePane();
      if (savedNote || atBottom) channel.scrollTop = channel.scrollHeight;
    }
    if (!fromPoll) void plans.refresh();
    agenda?.refresh();
  }

  function afterMedia(result) {
    if (signal.aborted) return;
    model.syncVersion(result?.customerVersion || result?.version);
    evidence.reset();
    void loadEvidence();
    void refreshDetail();
    void loadProfile(true);
    updateCoach?.();
    if (inWecom && autoSuggest && may('coach') && canWriteCustomer() && screenshotCoachEligible(result) &&
        !model.detail.customer.contactRestricted && !['stop','closed','wait'].includes(planData?.restriction)) {
      openView('coach');
      if (!submitScreenshot) pendingSuggestion = result;
      else submitScreenshot(result);
    }
  }

  function draw() {
    if (signal.aborted || !model.detail) return;
    const customer = model.detail.customer;
    const isReadOnly = !canWriteCustomer();
    if (isReadOnly) { noteDrafts?.delete(id); if (composer) composer.notes.value = ''; }
    if (!isReadOnly && !tagSuggestionsLoaded) void loadTagSuggestions();
    if (!profileStarted) void loadProfile();
    const previous = channel.scrollTop;
    const state = emptyState(customer.name || '未命名客户');
    state.className = 'chat-workspace';
    state.workbenchHeader = chatHeader(back, () => openView('profile'), () => openView('tools'), () => {
      evidence.reset();
      ensureChatLoaded();
      void refreshDetail();
      void loadProfile(true);
    });
    const heading = element('div', undefined, 'chat-customer');
    const title = element('div', undefined, 'chat-customer-title');
    titleLabel = state.querySelector('h1');
    title.append(titleLabel, gradeBadge(customer.grade?.grade),
      element('span', stageLabels[customer.stage] || customer.stage || '待确认', 'chat-stage'));
    title.append(chatIcon('drawer', '画像与计划', () => openView('profile')), chatIcon('more', '客户操作', () => openView('tools')));
    gradeHintSlot = element('div', undefined, 'facts-grade-hint-slot');
    gradeHintSlot.hidden = true;
    metaLine = element('p', '', 'chat-meta');
    heading.append(title, gradeHintSlot, metaLine, chain);
    if (agenda) state.append(agenda.strip);
    if (bossViewer) state.append(readOnlyBanner({ label: customer.ownerName, onBack: back }));
    state.append(heading);

    const toolbar = element('div', undefined, 'chat-tabs');
    tabBar = toolbar;
    const evidenceTab = actionButton('聊天与录音', () => displayTab('evidence'));
    const eventTab = actionButton('全部动态', () => displayTab('activity'));
    for (const [key, button] of [['evidence', evidenceTab], ['activity', eventTab], ['recordings', attachmentsTab]]) {
      button.dataset.tab = key;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeTab === key));
      toolbar.append(button);
    }
    if (!isReadOnly && may('coach')) {
      const coach = actionLink('问 AI 军师', homePath + 'c/' + encodeURIComponent(id) + '/coach', true);
      coach.replaceChildren(iconSvg('sparkles', 15), element('span','AI 军师'));
      coach.setAttribute('aria-label', '问 AI 军师');
      coach.addEventListener('click', event => {
        if (coachDrawer) { event.preventDefault(); openView('coach'); }
        else history.replaceState({ ...history.state, detailScrollY: channel.scrollTop, detailTab: activeTab }, '');
      });
      toolbar.append(coach);
    }
    state.append(toolbar, channel);
    const { systemTags, productTags, customTags } = extractTagGroups(customer);
    const tagEditor = tagPillBar({
      systemTags, productTags, customTags, suggestions: tagSuggestions, readOnly: isReadOnly,
      onSave: ({ customTags, productTags }) => submit(() => model.write('crm', { customTags, productTags }), null, '标签已更新'),
    });
    const details = element('details', undefined, 'chat-details');
    details.append(element('summary', '客户档案与标签'), statusCard(customer, isReadOnly),
      element('p', [detailFieldText('source', customer.source), '入池 ' + detailFieldText('enteredAt', customer.enteredAt),
        lastUploadHint(customer)?.text].filter(Boolean).join(' · '), 'detail-meta'), tagEditor);
    if (customer.disposition !== undefined) {
      const waived = customer.disposition?.status === 'waived';
      const dispCard = element('div', undefined, 'mc-disposition-card' + (waived ? ' is-waived' : ''));
      const dispHead = element('div', undefined, 'mc-disposition-head');
      if (waived) {
        dispHead.append(element('strong', '本次无需上传 · ' + (dispositionReasons[customer.disposition.reasonCode] || customer.disposition.reasonCode || '已标记')));
        if (!isReadOnly && Number.isSafeInteger(customer.dispositionVersion)) {
          const undo = actionButton(dispositionBusy ? '处理中…' : '撤销无需上传', () => void resumeDisposition(customer));
          undo.disabled = dispositionBusy;
          dispHead.append(undo);
        }
        dispCard.append(dispHead);
        if (customer.disposition.note) dispCard.append(element('p', customer.disposition.note, 'mc-disposition-note'));
      } else if (!isReadOnly && Number.isSafeInteger(customer.dispositionVersion)) {
        dispHead.append(element('span', '如属于加错好友、广告号或重复进线，可标记本次无需上传。'),
          actionButton('标记无需上传', () => openDispositionDialog(customer)));
        dispCard.append(dispHead);
      }
      if (dispCard.children.length) details.append(dispCard);
    }
    if (customer.transfer || customer.archive) {
      const block = element('div',undefined,'mc-transfer');
      const title = { review:'接待关系待核对',waiting:'企微接替中',assigned:'工作台已交接',inherited:'企微已接替' }[customer.transfer];
      const status = {verified:'档案权限已核验',bound:'已绑定原档案','acl-review-needed':'档案权限待核对',
        'permission-denied':'档案编辑权限不足'}[customer.archive?.status];
      const progress={pending:'已保存，待整理',transcribing:'录音已保存，转写中',publishing:'已建档，待同步',
        failed:'整理失败，记录已保存',review:'档案待核对',synced:'档案已同步'}[customer.archive?.progress];
      if (customer.archive?.progress==='synced' && customer.archive.url &&
          /^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]+$/i.test(customer.archive.url))
        block.append(actionLink('查看飞书档案',customer.archive.url));
      for (const label of [title,status,progress].filter(Boolean)) block.append(element('span',label));
      details.append(block);
    }
    const dealsDetails = element('details', undefined, 'chat-details mc-deals-details');
    if (dealsState.status !== 'idle') dealsDetails.open = true;
    const dealsCount = dealsState.data?.summary?.count;
    dealsDetails.append(element('summary', '成交记录' + (Number.isFinite(dealsCount) ? '（' + dealsCount + ' 单）' : '')));
    dealsDetails.addEventListener('toggle', () => {
      if (dealsDetails.open && dealsState.status === 'idle') void loadDeals(false);
    });
    if (dealsState.status === 'loading') {
      dealsDetails.append(element('p', '正在读取成交记录…', 'list-state'));
    } else if (dealsState.status === 'error') {
      dealsDetails.append(element('p', dealsState.error, 'form-error'), actionButton('重试', () => void loadDeals(true)));
    } else if (dealsState.status === 'ready' && dealsState.data) {
      const sum = dealsState.data.summary || { count: 0, amount: 0, paid: 0 };
      const items = Array.isArray(dealsState.data.items) ? dealsState.data.items : [];
      if (items.length) {
        const sumBox = element('div', undefined, 'mc-deals-summary');
        for (const [lbl, val] of [
          ['确认成交', sum.count + ' 单'],
          ['成交总额', '¥' + Number(sum.amount || 0).toLocaleString('zh-CN')],
          ['已收款', '¥' + Number(sum.paid || 0).toLocaleString('zh-CN')],
        ]) {
          const cell = element('div');
          cell.append(element('small', lbl), element('strong', val));
          sumBox.append(cell);
        }
        const ul = element('ul', undefined, 'mc-deals-list');
        for (const item of items) {
          const li = element('li', undefined, 'mc-deal-row');
          const mainCol = element('div', undefined, 'mc-deal-main');
          mainCol.append(element('strong', item.product || '已登记成交'),
            element('small', [item.date, item.ownerName, '已收 ¥' + Number(item.paid || 0).toLocaleString('zh-CN')].filter(Boolean).join(' · ')));
          const sideCol = element('div', undefined, 'mc-deal-side');
          sideCol.append(element('strong', '¥' + Number(item.amount || 0).toLocaleString('zh-CN')));
          if (item.canRevoke && !isReadOnly) sideCol.append(actionButton('撤销', () => openRevokeDealDialog(item)));
          li.append(mainCol, sideCol);
          ul.append(li);
        }
        dealsDetails.append(sumBox, ul);
      } else {
        dealsDetails.append(element('p', '暂无已确认的成交记录。', 'list-state'));
      }
    }
    const portrait = profileMode === 'legacy' ? portraitCard(isReadOnly || !may('portrait')) : null;
    if (portrait) details.append(portrait);
    work.replaceChildren(details, dealsDetails);
    for (const suggested of [customer.aiPendingSuggestion, customer.gradeSuggestion]) {
      if (suggested) work.prepend(suggestionCard(suggested, isReadOnly));
    }
    notes.replaceChildren(actionButton('画像与计划', () => openView('profile')));
    if (!isReadOnly) {
      if (may('quickNote')) notes.append(actionButton('速记与标签', openQuickNote));
      if (receptionState === 'missing' || receptionState === 'conflict') {
        notes.append(actionLink('上传截图前请核验接待号', homePath));
      }
      for (const type of ['stage', 'plan', 'grade', 'tags', 'deal']) notes.append(editButton(type, editorTitles[type], false));
      if (customer.disposition !== undefined && Number.isSafeInteger(customer.dispositionVersion)) {
        notes.append(customer.disposition?.status === 'waived'
          ? actionButton('撤销无需上传', () => void resumeDisposition(customer))
          : actionButton('本次无需上传', () => openDispositionDialog(customer)));
      }
    }
    if (inWecom) {
      notes.append(actionLink('打开客户详情', homePath + 'c/' + encodeURIComponent(id)));
      if (!isReadOnly && may('coach') && may('uploadScreenshot') && may('confirmScreenshot')) {
        const setting = element('label', '截图后问军师');
        const toggle = element('input');
        toggle.type = 'checkbox';
        toggle.checked = autoSuggest;
        toggle.addEventListener('change', () => { autoSuggest = toggle.checked; });
        setting.prepend(toggle);
        notes.append(setting);
      }
    }
    if (canDeleteManualCustomer()) {
      deleteButton ??= actionButton('删除客资', deleteManualCustomer);
      deleteButton.classList.add('danger-outline');
      notes.append(deleteButton);
    }
    profilePlan = plans.mount(bossViewer ? { ...model.detail, readOnly: true } : model.detail);
    const canRecord = may('uploadRecording');
    const wecom = hasWeComEvidence(id) && may('uploadScreenshot') && may('confirmScreenshot');
    if (!isReadOnly && may('quickNote')) {
      if (composer && composer.permissions !== [canRecord, wecom].join()) composer = null;
      composer ??= chatComposer({
        id, signal, request, noteDrafts, customerName: customer.name, wecom, canRecord, saveNote: saveInternal,
        afterMedia, menu: () => openView('tools'), plan: selectTask, noteOptions: openQuickNote,
      });
      composer.permissions = [canRecord, wecom].join();
      state.append(composer.root);
    } else state.append(element('div', '只读 · 仅可查阅记录', 'chat-readonly'));
    renderPlan();
    show(state);
    ensureChatLoaded();
    if (activeTab === 'activity') renderEvidencePane();
    if (restoreY !== null || previous) channel.scrollTop = restoreY ?? previous;
    restoreY = null;
  }

  window.scrollTo(0, 0);
  readDetail();
}
