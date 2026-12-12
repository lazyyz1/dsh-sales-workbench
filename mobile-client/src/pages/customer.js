import { bucketLabels, bucketReasons, businessTimestamp, createCustomerDetail, customerErrorAction, detailFieldText, endReasons, extractTagGroups, gradeLabels, gradeMarks, lastUploadHint, planRestriction, stageLabels } from '../customer-logic.js';
import { gradeBadge, statusBadge } from '../customer-presentation.js';
import { createEvidenceList, evidenceCoverageText, evidenceSide, evidenceSourceLabels, evidenceText, hasWeComEvidence } from '../evidence-logic.js';
import { quickDateChips, segmentedTabs, tagPillBar } from '../components.js';
import { actionButton, actionLink, detailRow, element, emptyState, iconSvg, loading, pageBack, readOnlyBanner, toast } from '../ui.js';
import { homePath } from '../router.js';
import { customerEditor, editorTitles } from './customer-forms.js';
import { customerFollowups } from './followup-panel.js';
import { mobileAudioAccept, mobileAudioExtension } from '../recording-logic.js';
import { screenshotImport } from './screenshot-import.js';

const eventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
  handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注',
  'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
  'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
  'identity-claim': '客户身份认领', memo: '客户备注', touch: '触达记录',
};

const quickNoteTags = ['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量'];
const portraitFieldSpecs = Object.freeze([
  ['city', '所在城市'],
  ['subject', '经营科目'],
  ['scale', '校区与学员规模'],
  ['needDirection', '核心需求方向'],
  ['blocker', '未转化卡点/顾虑'],
  ['decision', '决策人关系'],
]);

export function customerTimeline(events) {
  const section = element('section', undefined, 'detail-card glass-card');
  section.append(element('h2', '最近动态'));
  if (!events.length) section.append(element('p', '暂无动态', 'list-state'));
  const list = element('ol', undefined, 'timeline');
  for (const event of events.slice(0, 25)) {
    const row = element('li');
    row.append(
      element('small', businessTimestamp(event.at) + ' · ' + (event.actor || '未记录操作人')),
      element('strong', eventNames[event.type] || (/[\u3400-\u9fff]/.test(event.type) ? event.type : '客户动态')),
      element('p', event.text || '未记录内容')
    );
    list.append(row);
  }
  section.append(list);
  return section;
}

export function customerPage({ id, request, signal: pageSignal, show, back, person, bossViewer = false }) {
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
  let activeTab = restoreTab || 'overview';
  let evidenceBody = null;
  let recordingBody = null;
  let tagSuggestions = null;
  let tagSuggestionsLoaded = false;
  let portraitData = null;
  let portraitLoaded = false;
  let portraitBusy = false;

  async function loadPortrait() {
    if (portraitLoaded) return;
    portraitLoaded = true;
    try {
      const data = await request('/customers/' + encodeURIComponent(id) + '/portrait', { signal });
      if (!signal.aborted && data?.fields) {
        portraitData = data;
        if (model.detail) draw();
      }
    } catch { /* 未开通 6 维画像或接口降级时静默保留基础档案 */ }
  }

  async function mutatePortrait(changes, msg) {
    if (!portraitData?.version || portraitBusy) return;
    portraitBusy = true;
    try {
      const updated = await request('/customers/' + encodeURIComponent(id) + '/portrait', {
        method: 'POST', json: { version: portraitData.version, changes }, signal,
      });
      if (signal.aborted) return;
      portraitData = updated;
      toast(msg);
      draw();
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 409) {
        portraitLoaded = false;
        void loadPortrait();
        toast('画像已更新，请核对后重试');
      } else {
        toast(error?.message || '画像保存失败');
      }
    } finally {
      if (!signal.aborted) portraitBusy = false;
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
    const first = !evidence.state.loaded;
    const list = evidenceBody?.querySelector('.evidence-list');
    const before = list ? list.scrollHeight : 0;
    const pending = evidence.load();
    renderEvidencePane();
    renderRecordingPane();
    try {
      await pending;
      if (signal.aborted) return;
      renderEvidencePane();
      renderRecordingPane();
      const now = evidenceBody?.querySelector('.evidence-list');
      if (now && !first && before) window.scrollBy(0, now.scrollHeight - before);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (customerErrorAction(error) === 'missing') return failure(error);
      renderEvidencePane(error);
      renderRecordingPane(error);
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
      const blob = await request.fetchBlob(imageUrl, { signal });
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

  function renderEvidencePane(error) {
    if (!evidenceBody) return;
    const { messages, nextCursor, coverage, loaded, loading: fetching } = evidence.state;
    const parts = [];
    if (coverage) parts.push(element('p', evidenceCoverageText[coverage] || '', 'coverage' + (coverage === 'partial' ? ' warn' : '')));
    if (loaded && nextCursor) {
      const more = actionButton(fetching ? '正在加载…' : '更早的记录', () => loadEvidence());
      more.disabled = fetching;
      more.classList.add('evidence-more');
      parts.push(more);
    }
    if (messages.length) {
      const list = element('ol', undefined, 'evidence-list');
      for (const message of messages) {
        const item = element('li', undefined, 'evidence-item ' + evidenceSide(message.direction));
        item.append(element('p', evidenceText(message), 'evidence-bubble pre-line'));
        const metaRow = element('div', undefined, 'evidence-meta-row');
        metaRow.append(element('small', businessTimestamp(message.occurredAt) + ' · ' + (evidenceSourceLabels[message.source] || '其他来源')));
        if (message.imageUrl) {
          const viewImg = actionButton('查看原图', () => void openImageLightbox(message.imageUrl));
          viewImg.classList.add('quiet', 'inline-mini-btn');
          metaRow.append(viewImg);
        }
        item.append(metaRow);
        list.append(item);
      }
      parts.push(list);
    } else if (!loaded && !error) {
      parts.push(element('p', '正在读取聊天记录…', 'list-state'));
    } else if (!error) {
      parts.push(element('p', '暂无聊天记录，可在上方上传企微聊天截图。', 'list-state'));
    }
    if (error) {
      const retry = actionButton('重试', () => loadEvidence());
      const box = element('div', undefined, 'coverage danger');
      box.append(element('p', error.message), retry);
      parts.push(box);
    }
    evidenceBody.replaceChildren(...parts);
  }

  function renderRecordingPane(error) {
    if (!recordingBody) return;
    const { messages, recordings: signedRecordings = [], loaded, loading: fetching, nextCursor } = evidence.state;
    const byId = new Map();
    for (const rec of signedRecordings) {
      if (rec?.recordingId) byId.set(rec.recordingId, rec);
    }
    const asrMsgs = messages.filter(m =>
      ['recording', 'call', 'phone', 'audio', 'phone_asr'].includes(m.source) || m.type === 'recording' || m.audioUrl || m.signedAudioUrl
    );
    const items = [];
    for (const rec of signedRecordings) {
      const dur = Number.isFinite(rec.duration) ? Math.round(rec.duration) + ' 秒' : '';
      items.push({
        title: '通话录音' + (dur ? ' · ' + dur : ''),
        occurredAt: rec.occurredAt,
        mediaUrl: rec.mediaUrl,
        transcript: rec.transcript || '',
      });
    }
    for (const m of asrMsgs) {
      if (m.recordingId && byId.has(m.recordingId)) continue;
      items.push({
        title: evidenceSourceLabels[m.source] || '电话转写',
        occurredAt: m.occurredAt,
        mediaUrl: m.mediaUrl || m.signedAudioUrl || m.audioUrl || '',
        transcript: evidenceText(m),
      });
    }
    const parts = [];
    if (items.length) {
      for (const rec of items) {
        const card = element('div', undefined, 'glass-card recording-card');
        const head = element('div', undefined, 'recording-head');
        head.append(
          element('strong', rec.title),
          element('small', businessTimestamp(rec.occurredAt))
        );
        card.append(head);
        if (rec.mediaUrl) {
          const playerSlot = element('div', undefined, 'recording-player-slot');
          const playBtn = actionButton('加载播放录音', async () => {
            if (!request.fetchBlob) return toast('当前环境不支持播放加密录音');
            playBtn.disabled = true;
            playBtn.textContent = '加载音频中…';
            try {
              const blob = await request.fetchBlob(rec.mediaUrl, { signal });
              if (signal.aborted) return;
              const objUrl = URL.createObjectURL(blob);
              activeBlobUrls.add(objUrl);
              const audio = element('audio', undefined, 'audio-player');
              audio.controls = true;
              audio.autoplay = true;
              audio.src = objUrl;
              playerSlot.replaceChildren(audio);
            } catch (err) {
              if (signal.aborted) return;
              playBtn.disabled = false;
              playBtn.textContent = '重试播放';
              toast(err?.code === 'MEDIA_LINK_INVALID' ? '录音链接已过期，请刷新后重试' : err?.message || '录音加载失败');
            }
          });
          playBtn.classList.add('quiet');
          playerSlot.append(playBtn);
          card.append(playerSlot);
        }
        if (rec.transcript) card.append(element('p', rec.transcript, 'glass-well pre-line'));
        parts.push(card);
      }
    } else if (!loaded && !error) {
      parts.push(element('p', '正在读取通话录音与转写…', 'list-state'));
    } else if (!error) {
      parts.push(element('p', '暂无通话录音记录。', 'list-state'));
    }
    if (loaded && nextCursor) {
      const more = actionButton(fetching ? '正在加载…' : '加载更早记录中的录音', () => loadEvidence());
      more.disabled = fetching;
      more.classList.add('evidence-more');
      parts.push(more);
    }
    if (error) {
      const retry = actionButton('重试', () => loadEvidence());
      const box = element('div', undefined, 'coverage danger');
      box.append(element('p', error.message), retry);
      parts.push(box);
    }
    recordingBody.replaceChildren(...parts);
  }

  const model = createCustomerDetail(request, id, signal);
  const plans = customerFollowups({
    request, id, signal, focusId: new URLSearchParams(location.search).get('plan'),
    onAccessLost() {
      if (signal.aborted) return;
      scope.abort();
      show(emptyState('客户权限已变化', '请回列表重新打开客户。'), listButton());
    },
  });
  let busy = false;
  let uploadingAudio = false;
  let registered;
  const listButton = () => pageBack('回客户列表', back);

  function failure(error) {
    if (signal.aborted) return;
    const missing = customerErrorAction(error) === 'missing';
    if (missing) scope.abort();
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

    form.append(textWrap, chipBox, followWrap, alertNode, actions);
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
      if (!text && !selectedTags.size) {
        alertNode.textContent = '请填写沟通要点或至少选择一个快捷标签';
        return;
      }
      alertNode.textContent = '';
      submitBtn.disabled = cancelBtn.disabled = closeIcon.disabled = true;
      try {
        const payload = { version: model.detail.version, text, source: 'note' };
        if (selectedTags.size) payload.quickTags = [...selectedTags];
        if (followInput.value) payload.nextFollowAt = followInput.value;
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

  function createRecordingUploader(isReadOnly) {
    const box = element('div', undefined, 'recording-uploader glass-card');
    if (isReadOnly) return null;
    const input = element('input');
    input.type = 'file';
    input.accept = mobileAudioAccept;
    input.hidden = true;
    const pick = actionButton('', () => input.click());
    pick.classList.add('primary');
    pick.disabled = uploadingAudio || busy;
    const syncPickLabel = busyState => {
      pick.replaceChildren(iconSvg('mic', 14), element('span', busyState ? '正在上传录音…' : '上传通话录音（≤50 MB）'));
    };
    syncPickLabel(uploadingAudio);
    box.append(input, pick, element('small', '支持 M4A、MP3、WAV、AAC、AMR、OGG。'));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      let extension;
      try { extension = mobileAudioExtension(file); } catch (error) { return toast(error.message); }
      uploadingAudio = true;
      pick.disabled = true;
      syncPickLabel(true);
      try {
        const uploaded = await request('/customers/' + encodeURIComponent(id) + '/recordings?' + new URLSearchParams({ extension }), {
          method: 'POST', body: file, signal, timeoutMs: 120000,
        });
        if (signal.aborted) return;
        model.syncVersion?.(uploaded?.version);
        toast('录音已上传，可在录音列表查看处理状态');
        void plans.refresh();
        evidence.reset();
        void loadEvidence();
        await model.load().catch(() => undefined);
        if (!signal.aborted) draw();
      } catch (error) {
        if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message || '录音上传失败');
      } finally {
        uploadingAudio = false;
        if (!signal.aborted) {
          pick.disabled = busy;
          syncPickLabel(false);
        }
      }
    });
    return box;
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
    rows.append(
      detailRow('阶段', stageLabels[card.stage], mod('stage')),
      detailRow('评级', (gradeLabels[card.grade.grade] || '待评估') + (card.grade.decayed ? ' · 已降级' : ''), mod('grade')),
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

  function draw() {
    const { customer, evidenceCoverage } = model.detail;
    const isReadOnly = Boolean(bossViewer || model.detail?.readOnly || model.detail?.canEdit === false || customer.readOnly || customer.canEdit === false);
    if (!isReadOnly && !tagSuggestionsLoaded) void loadTagSuggestions();
    if (!portraitLoaded) void loadPortrait();

    const state = emptyState(customer.name || '未命名客户');
    state.className = 'crm-page customer-detail';
    state.prepend(listButton());
    if (isReadOnly && bossViewer) {
      state.prepend(readOnlyBanner({ label: customer.ownerName || customer.wecomAccountName || '', onBack: back }));
    }

    const headerCard = element('section', undefined, 'detail-card detail-header-card');
    const title = element('div', undefined, 'card-heading detail-heading');
    const st = statusBadge(customer.actionBucket.bucket);
    const statusChip = element('span', undefined, 'row-status-inline ' + st.className.replace('status-badge', '').trim());
    const sDot = element('i', undefined, 'status-dot');
    if (customer.actionBucket?.bucket === 'P0_URGENT') sDot.dataset.tone = 'amber';
    else if (customer.actionBucket?.bucket === 'P1_OVERDUE') sDot.dataset.tone = 'danger';
    statusChip.append(sDot, element('span', st.textContent));

    title.append(
      state.querySelector('h1'),
      gradeBadge(customer.grade.grade),
      statusChip,
      ...gradeMarks(customer.grade).map(label => element('span', label, 'meta-flag'))
    );

    if (isReadOnly && !bossViewer) title.append(element('span', '同事客户 · 只读', 'meta-flag'));
    const meta = [detailFieldText('source', customer.source), '入池 ' + detailFieldText('enteredAt', customer.enteredAt)];
    if (customer.wecomAccountName) meta.push(customer.wecomAccountName);
    if (customer.ownerName) meta.push('负责人 ' + customer.ownerName);
    else if (person?.id && customer.ownerId === person.id) meta.push('负责人 ' + (person.name || '我'));
    const uploadHint = lastUploadHint(customer);
    if (uploadHint) meta.push(uploadHint.text);

    const { systemTags, productTags, customTags } = extractTagGroups(customer);
    const tagEditor = tagPillBar({
      systemTags,
      productTags,
      customTags,
      suggestions: tagSuggestions,
      readOnly: isReadOnly,
      onSave: ({ customTags: nextCustom, productTags: nextProducts }) =>
        submit(() => model.write('crm', { customTags: nextCustom, productTags: nextProducts }), null, '标签已更新'),
    });

    headerCard.append(title, element('p', meta.join(' · '), 'detail-meta'), tagEditor);
    state.append(headerCard, plans.mount(bossViewer ? { ...model.detail, readOnly: true } : model.detail));

    if (evidenceCoverage === 'none') {
      state.append(element('p', '还没有聊天记录，判断仅供参考。沟通多的客户可以在「聊天证据」里上传截图。', 'coverage'));
    }
    if (customer.aiPendingSuggestion) state.append(suggestionCard(customer.aiPendingSuggestion, isReadOnly));
    if (customer.gradeSuggestion) state.append(suggestionCard(customer.gradeSuggestion, isReadOnly));

    const wecom = hasWeComEvidence(id);
    const nav = segmentedTabs({
      ariaLabel: '一客一档分页',
      activeKey: activeTab,
      items: [
        { key: 'overview', label: '概览档案' },
        { key: 'evidence', label: '聊天证据', count: evidence.state.loaded ? evidence.state.messages.length : '' },
        { key: 'recordings', label: '录音电话' },
        { key: 'activity', label: '动态与AI', count: (customer.events || []).length || '' },
      ],
      onChange(nextTab) {
        activeTab = nextTab;
        draw();
        if ((nextTab === 'evidence' || nextTab === 'recordings') && !evidence.state.loaded && !evidence.state.loading) {
          void loadEvidence();
        }
      },
    });
    state.append(nav);

    const pane = element('div', undefined, 'detail-tab-pane');
    if (activeTab === 'overview') {
      pane.append(statusCard(customer, isReadOnly));
      const pCard = portraitCard(isReadOnly);
      if (pCard) pane.append(pCard);
    } else if (activeTab === 'evidence') {
      evidenceBody = element('div', undefined, 'evidence-body');
      recordingBody = null;
      if (wecom && !isReadOnly) {
        pane.append(screenshotImport({
          request,
          customerId: id,
          customerName: customer.name,
          signal,
          onSaved(result) {
            model.syncVersion?.(result?.customerVersion);
            void plans.refresh();
            evidence.reset();
            void loadEvidence();
            void model.load().then(() => { if (!signal.aborted) draw(); }).catch(() => undefined);
          },
        }));
      } else if (!wecom) {
        pane.append(element('p', '非企微客户暂不支持上传截图，可用「30秒速记」或「问 AI 军师」粘贴聊天。', 'coverage'));
      }
      pane.append(evidenceBody);
      if (!evidence.state.loaded && !evidence.state.loading) void loadEvidence();
      else renderEvidencePane();
    } else if (activeTab === 'recordings') {
      evidenceBody = null;
      recordingBody = element('div', undefined, 'evidence-body');
      const uploader = createRecordingUploader(isReadOnly);
      if (uploader) pane.append(uploader);
      pane.append(recordingBody);
      if (!evidence.state.loaded && !evidence.state.loading) void loadEvidence();
      else renderRecordingPane();
    } else {
      evidenceBody = null;
      recordingBody = null;
      pane.append(customerTimeline(customer.events || []));
    }

    state.append(pane);

    const actions = [];
    if (!isReadOnly) {
      const coach = actionLink('问 AI 军师', homePath + 'c/' + encodeURIComponent(id) + '/coach', true);
      coach.addEventListener('click', () => history.replaceState({
        ...history.state,
        detailScrollY: window.scrollY,
        detailTab: activeTab,
        detailEvidencePages: evidence.state.loaded ? 1 : 0,
      }, ''));
      actions.push(coach);

      const quickNoteBtn = actionButton('', openQuickNote);
      quickNoteBtn.append(iconSvg('bolt', 13), element('span', '速记'));
      actions.push(quickNoteBtn);

      if (customer.terminalType === 'won') {
        actions.push(actionLink('成交交接', homePath + 'c/' + encodeURIComponent(id) + '/handoff'));
      }

      const menu = element('details', undefined, 'customer-actions');
      menu.append(element('summary', '客户操作', 'action'));
      const group = element('div', undefined, 'operation-grid');
      const restriction = planRestriction(customer);
      for (const type of ['stage', 'plan', 'grade', 'tags', 'deal']) {
        group.append(editButton(type, editorTitles[type], false));
      }
      menu.append(group);
      if (restriction) menu.append(element('p', restriction));
      actions.push(menu);
    } else if (!bossViewer && customer.terminalType === 'won') {
      actions.push(actionLink('查看成交交接', homePath + 'c/' + encodeURIComponent(id) + '/handoff'));
    }

    show(state, ...actions);

    if (restoreY !== null) {
      const y = restoreY;
      restoreY = null;
      if ((activeTab === 'evidence' || activeTab === 'recordings') && !evidence.state.loaded) {
        void loadEvidence().then(() => { if (!signal.aborted) window.scrollTo(0, y); });
      } else {
        window.scrollTo(0, y);
      }
    }
  }

  window.scrollTo(0, 0);
  readDetail();
}
