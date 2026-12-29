import { coachMaxTempScreenshots, coachReplyHistory, coachReplyStarters, coachScreenshotOcrPath, mergeCoachTempScreenshots, recognizeCoachScreenshots } from '../coach-screenshot-ocr.js';
import { coachChatBuildRequest, coachChatCreateTurn, coachChatFinish, coachChatReduce, coachChatRetryRequest, coachDraftNeedsPriceCheck, coachDraftPlainText, coachExtractPastedImages, coachHistoryToMessages, coachIsEnterSend, coachIsNoKnowledgeFallback, coachIsOfficialDirect, coachLimits, coachLockCodes, coachMarkdownToPlainText, coachParseInlineTokens, coachParseMarkdownBlocks, coachResolveCitations, coachRevokeClearCodes, coachSameCitations, coachStageLabels, coachWarningText, createSseParser, screenshotCoachEligible } from '../coach-logic.js';
import { copyDraftText, draftLength } from '../draft-logic.js';
import { errorMessages, invalidatesSession, streamRevocation } from '../errors.js';
import { appendVoiceText, createCoachVoice } from '../voice/recording-logic.js';
import { profilePartitionGroups } from '../profile-facts.js';
import { pageConfirm } from '../page-dialog.js';
import { recordingUploadError } from '../recording-compress.js';
import { mobileAudioAccept, mobileAudioExtension, uploadRecordingFile } from '../recording-logic.js';
import { savedText, uploadReceipt } from '../screenshot-logic.js';
import { isTranscriptFile, openSpeakerReview } from '../speaker-review.js';
import { actionButton, element, iconSvg, toast } from '../ui.js';
import { reviewScreenshots, sendScreenshots, shotJobStrip } from './screenshot-import.js';

// 对话式 AI 军师共用组件：企微侧栏、客户页抽屉 / /c/:id/coach、通用入口 /sales/m/coach 三处共用。

function coachTextNode(value) {
  return typeof document.createTextNode === 'function'
    ? document.createTextNode(String(value))
    : element('span', String(value));
}

function coachRenderInlineNodes(tokens) {
  const nodes = [];
  for (const token of tokens) {
    if (token.type === 'text') {
      nodes.push(coachTextNode(token.text));
    } else if (token.type === 'code') {
      nodes.push(element('code', token.text, 'mc-md-code'));
    } else if (token.type === 'link') {
      const a = element('a', undefined, 'mc-md-link');
      a.href = token.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.append(...coachRenderInlineNodes(token.children));
      nodes.push(a);
    } else if (token.type === 'boldItalic') {
      const strong = element('strong');
      const em = element('em');
      em.append(...coachRenderInlineNodes(token.children));
      strong.append(em);
      nodes.push(strong);
    } else if (token.type === 'bold') {
      const strong = element('strong');
      strong.append(...coachRenderInlineNodes(token.children));
      nodes.push(strong);
    } else if (token.type === 'del') {
      const del = element('del');
      del.append(...coachRenderInlineNodes(token.children));
      nodes.push(del);
    } else if (token.type === 'italic') {
      const em = element('em');
      em.append(...coachRenderInlineNodes(token.children));
      nodes.push(em);
    }
  }
  return nodes;
}

/** 严格使用 DOM API 渲染 Markdown（加粗、列表、表格等），绝不使用 innerHTML 拼接模型内容。 */
export function coachRenderMarkdownDom(rawText, { streaming = false } = {}) {
  const blocks = coachParseMarkdownBlocks(rawText, { streaming });
  const out = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      const h = element(block.level <= 2 ? 'h3' : 'h4', undefined, 'mc-md-h mc-md-h' + Math.min(block.level, 4));
      h.append(...coachRenderInlineNodes(coachParseInlineTokens(block.text, { streaming: streaming && block.isLast })));
      out.push(h);
    } else if (block.type === 'code') {
      const pre = element('pre', undefined, 'mc-md-pre');
      pre.append(element('code', block.lines.join('\n')));
      out.push(pre);
    } else if (block.type === 'hr') {
      out.push(element('hr', undefined, 'mc-md-hr'));
    } else if (block.type === 'blockquote') {
      const q = element('blockquote', undefined, 'mc-md-quote');
      block.lines.forEach((line, idx) => {
        if (idx > 0) q.append(element('br'));
        q.append(...coachRenderInlineNodes(coachParseInlineTokens(line, {
          streaming: streaming && block.isLast && idx === block.lines.length - 1,
        })));
      });
      out.push(q);
    } else if (block.type === 'ul') {
      const ul = element('ul', undefined, 'mc-md-ul');
      block.items.forEach((item, idx) => {
        const li = element('li');
        li.append(...coachRenderInlineNodes(coachParseInlineTokens(item, {
          streaming: streaming && block.isLast && idx === block.items.length - 1,
        })));
        ul.append(li);
      });
      out.push(ul);
    } else if (block.type === 'ol') {
      const ol = element('ol', undefined, 'mc-md-ol');
      if (block.start !== 1) ol.setAttribute('start', String(block.start));
      block.items.forEach((item, idx) => {
        const li = element('li');
        li.append(...coachRenderInlineNodes(coachParseInlineTokens(item, {
          streaming: streaming && block.isLast && idx === block.items.length - 1,
        })));
        ol.append(li);
      });
      out.push(ol);
    } else if (block.type === 'table') {
      const wrap = element('div', undefined, 'mc-md-table-wrap');
      const table = element('table', undefined, 'mc-md-table');
      const thead = element('thead');
      const headTr = element('tr');
      for (const cell of block.headers) {
        const th = element('th');
        th.append(...coachRenderInlineNodes(coachParseInlineTokens(cell, { streaming: false })));
        headTr.append(th);
      }
      thead.append(headTr);
      table.append(thead);
      if (block.rows.length) {
        const tbody = element('tbody');
        block.rows.forEach((row, rIdx) => {
          const tr = element('tr');
          row.forEach((cell, cIdx) => {
            const td = element('td');
            td.append(...coachRenderInlineNodes(coachParseInlineTokens(cell, {
              streaming: streaming && block.isLast && rIdx === block.rows.length - 1 && cIdx === row.length - 1,
            })));
            tr.append(td);
          });
          tbody.append(tr);
        });
        table.append(tbody);
      }
      wrap.append(table);
      out.push(wrap);
    } else {
      const p = element('p', undefined, 'mc-md-p');
      block.lines.forEach((line, idx) => {
        if (idx > 0) p.append(element('br'));
        p.append(...coachRenderInlineNodes(coachParseInlineTokens(line, {
          streaming: streaming && block.isLast && idx === block.lines.length - 1,
        })));
      });
      out.push(p);
    }
  }
  return out;
}

function coachCitationsNode(items) {
  if (!Array.isArray(items) || !items.length) return null;
  const details = element('details', undefined, 'mc-cites');
  const summary = element('summary', undefined, 'mc-cites-summary');
  summary.append(element('span', '参考来源（' + items.length + ' 篇）'), iconSvg('chev', 13));
  const list = element('ul', undefined, 'mc-cites-list');
  for (const item of items) {
    const li = element('li');
    if (item.url) {
      const a = element('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = '打开知识库原文：' + item.name;
      a.append(element('span', item.name), iconSvg('external', 12));
      li.append(a);
    } else {
      li.append(element('span', item.name));
    }
    list.append(li);
  }
  details.append(summary, list);
  return details;
}

function coachInstallViewportSync(rootEl, streamEl, isStickBottom, signal) {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv || !rootEl?.style) return;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  let lastH = 0;
  const sync = () => {
    if (signal.aborted) return;
    const h = Math.round(vv.height || 0);
    if (h < 120) return;
    const winH = Math.round(window.innerHeight || h);
    const kbOpen = winH - h > 80;
    rootEl.style.setProperty?.('--mc-vv-height', h + 'px');
    rootEl.dataset.kbOpen = kbOpen ? 'true' : 'false';
    docEl?.style?.setProperty?.('--mc-vv-height', h + 'px');
    if (kbOpen && vv.offsetTop > 0 && typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
    if (lastH && h < lastH && isStickBottom() && streamEl) {
      streamEl.scrollTop = streamEl.scrollHeight || 0;
    }
    lastH = h;
  };
  sync();
  vv.addEventListener?.('resize', sync, { signal });
  vv.addEventListener?.('scroll', sync, { signal });
  window.addEventListener?.('resize', sync, { signal });
  signal.addEventListener('abort', () => {
    docEl?.style?.removeProperty?.('--mc-vv-height');
  }, { once: true });
}

export function createCoachChat({
  request,
  openStream,
  signal: parentSignal,
  currentToken = () => null,
  revokeSession = () => {},
  customerId = null,
  coachMode = 'knowledge',
  canUploadTempScreenshot = false,
  recentSlot = null,
  customerName = '',
  canUploadScreenshot = false,
  canUploadRecording = false,
  canCreatePlan = () => false,
  onCreatePlan = null,
  onViewPlan = null,
  getPlanData = () => null,
  isContactBlocked = () => false,
  restrictedReason = '',
  readOnly = false,
  wecomSendText = null,
  verifyContact = null,
  onPostSendFollowup = null,
  draftStore = null,
  draftKey = '',
  transitionNote = '',
  enablePasteImages = false,
  enableDropFiles = false,
  autoAskToggle = null,
  onScreenshotSaved = null,
  onAutoAsk = null,
  onAudioSaved = null,
  onEvidenceRevoked = null,
  onCustomerGone = null,
  onConversationChange = null,
  onRevoked = null,
  onOpenHistory = null,
  onOpenPicker = null,
  toolbarSlot = null,
  showInlineHeader = false,
  isInsideDrawer = false,
}) {
  const cid = typeof customerId === 'string' && customerId.trim() ? customerId.trim() : null;
  const unlinked = !cid && coachMode === 'reply';
  const tempEnabled = unlinked && canUploadTempScreenshot && !readOnly;
  const tempShots = [];
  const tempToken = unlinked ? currentToken() : null;
  let ocrCtrl = null;
  let previewId = null;
  const scope = new AbortController();
  const signal = scope.signal;
  if (parentSignal?.aborted) scope.abort();
  else parentSignal?.addEventListener('abort', () => scope.abort(), { once: true });

  let messages = [];
  let conversationId = '';
  let suggestions = [];
  let profileGap = null;
  const batches = [];
  const contextBatches = [];
  const draftChoiceMap = new Map();
  const planReceiptMap = new Map();
  const msgNodes = new Map();

  let running = false;
  let uploading = false;
  let locked = restrictedReason || '';
  let gone = false;
  let revoked = false;
  let generation = 1;
  let stickBottom = true;
  let composing = false;
  let attachOpen = false;
  let pasteOpen = false;
  let streamCtrl = null;
  let sugCtrl = null;
  let staleCtrl = null;
  let prevMediaRev = getPlanData()?.mediaRevision ?? null;
  let latchedRev = null;
  let pendingStaleSync = false;
  let receiptText = '';
  let noticeState = null;
  let voiceDraft = false;
  const voice = createCoachVoice();
  signal.addEventListener('abort', voice.cancel, { once: true });

  const live = () => !signal.aborted;
  // 切到别的客户时页面会整体重建；仍停在本页说明没读到当前联系人，要说清楚为什么没反应。
  async function contactConfirmed() {
    if (!verifyContact || await verifyContact()) return true;
    if (live()) setNotice('没有确认到当前客户，请回到与客户的单聊后重试。', true);
    return false;
  }

  const root = element('div', undefined, 'mc-chat' + (isInsideDrawer ? ' is-drawer' : ''));

  // 可选：抽屉内顶条（历史对话 + 新对话）
  let inlineHistoryBtn = null;
  let inlineNewBtn = null;
  if (showInlineHeader) {
    const bar = element('div', undefined, 'mc-chat-inline-bar');
    bar.append(element('span', customerName ? '与军师聊「' + customerName + '」' : 'AI 军师', 'mc-chat-inline-title'));
    const ops = element('div', undefined, 'mc-chat-inline-ops');
    inlineHistoryBtn = actionButton('', () => onOpenHistory?.());
    inlineHistoryBtn.className = 'mc-icon-btn';
    inlineHistoryBtn.setAttribute('aria-label', '历史对话');
    inlineHistoryBtn.title = '历史对话';
    inlineHistoryBtn.append(iconSvg('history', 17));
    inlineNewBtn = actionButton('', () => startNewChat());
    inlineNewBtn.className = 'mc-icon-btn';
    inlineNewBtn.setAttribute('aria-label', '新对话');
    inlineNewBtn.title = '新对话';
    inlineNewBtn.append(iconSvg('plus', 17));
    ops.append(inlineHistoryBtn, inlineNewBtn);
    bar.append(ops);
    root.append(bar);
  }
  if (toolbarSlot) root.append(toolbarSlot);

  // 消息流区域
  const streamWrap = element('div', undefined, 'mc-stream');
  streamWrap.setAttribute('role', 'log');
  streamWrap.setAttribute('aria-live', 'polite');
  streamWrap.setAttribute('aria-relevant', 'additions text');
  streamWrap.setAttribute('aria-label', '军师对话记录');
  const streamInner = element('div', undefined, 'mc-stream-inner');
  streamWrap.append(streamInner);

  const jumpBtn = actionButton('', () => {
    stickBottom = true;
    jumpBtn.hidden = true;
    streamWrap.scrollTop = streamWrap.scrollHeight || 0;
  });
  jumpBtn.className = 'mc-jump-bottom';
  jumpBtn.hidden = true;
  jumpBtn.append(iconSvg('chevDown', 14), element('span', '回到底部'));

  streamWrap.addEventListener('scroll', () => {
    const sh = Number(streamWrap.scrollHeight) || 0;
    const st = Number(streamWrap.scrollTop) || 0;
    const ch = Number(streamWrap.clientHeight) || 0;
    const nearBottom = sh <= ch || (sh - st - ch) <= 48;
    stickBottom = nearBottom;
    jumpBtn.hidden = nearBottom || !messages.length;
  });

  // 底部输入区
  const dock = element('div', undefined, 'mc-dock');

  const shotSlot = element('div', undefined, 'mc-shot-slot');
  const receiptSlot = element('div', undefined, 'mc-receipt-slot');
  receiptSlot.hidden = true;

  // H5 推荐问题紧跟空态标题。企微侧栏保留输入区横向列表。
  const showQuestionCards = !cid || Boolean(onOpenPicker);
  const suggestionsWrap = element('div', undefined, 'mc-suggestions');
  suggestionsWrap.setAttribute('role', 'region');
  suggestionsWrap.setAttribute('aria-label', '推荐问题');
  suggestionsWrap.hidden = true;

  // 粘贴聊天文本抽屉（点附件菜单后展开）
  const pastePanel = element('div', undefined, 'mc-paste-panel');
  pastePanel.hidden = true;
  const pasteHead = element('div', undefined, 'mc-paste-head');
  const pasteTitle = element('strong');
  pasteTitle.append(iconSvg('paper', 14), element('span', '粘贴聊天文本'));
  const pasteOps = element('div', undefined, 'mc-paste-ops');
  const pasteCounter = element('small', '0/' + coachLimits.pastedText + ' 字', 'field-count');
  const pasteClearBtn = actionButton('清空', () => {
    pastedInput.value = '';
    syncDraftStore();
    syncPasteUi();
    syncComposerState();
  });
  pasteClearBtn.classList.add('quiet', 'inline-mini-btn');
  const pasteCloseBtn = actionButton('收起', () => {
    pasteOpen = false;
    pastePanel.hidden = true;
  });
  pasteCloseBtn.classList.add('quiet', 'inline-mini-btn');
  pasteOps.append(pasteCounter, pasteClearBtn, pasteCloseBtn);
  pasteHead.append(pasteTitle, pasteOps);
  const pastedInput = element('textarea', undefined, 'mc-paste-input');
  pastedInput.rows = 3;
  pastedInput.placeholder = cid ? '粘贴尚未录入工作台的聊天记录作为本轮参考…' : '粘贴需要参考的对话或文字材料…';
  pastedInput.setAttribute('aria-label', '粘贴聊天文本');
  pastePanel.append(pasteHead, pastedInput);

  // 错误/校验轻提示
  const noticeEl = element('p', '', 'mc-notice');
  noticeEl.hidden = true;

  // 附件标签条（已添加截图/复用历史截图/粘贴文本）
  const attChips = element('div', undefined, 'mc-att-chips');
  attChips.hidden = true;

  // 隐藏文件选择器（复用现有截图与录音流程）
  const imagePicker = element('input');
  Object.assign(imagePicker, { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true });
  const audioPicker = element('input');
  Object.assign(audioPicker, { type: 'file', accept: mobileAudioAccept + ',.md', hidden: true });

  // 单一附件按钮 + 弹出菜单
  const attachWrap = element('div', undefined, 'mc-attach-wrap');
  const attachBtn = element('button', undefined, 'mc-icon-btn mc-attach-btn');
  attachBtn.type = 'button';
  attachBtn.setAttribute('aria-label', '添加附件');
  attachBtn.setAttribute('aria-haspopup', 'menu');
  attachBtn.setAttribute('aria-expanded', 'false');
  attachBtn.title = '添加附件';
  attachBtn.append(iconSvg('paperclip', 18));

  const attachMenu = element('div', undefined, 'mc-attach-menu');
  attachMenu.setAttribute('role', 'menu');
  attachMenu.setAttribute('aria-label', '添加材料');
  attachMenu.hidden = true;

  const shotMenuItem = element('button', undefined, 'mc-attach-item');
  shotMenuItem.type = 'button';
  shotMenuItem.setAttribute('role', 'menuitem');
  shotMenuItem.append(iconSvg('camera', 16), element('span', '聊天截图'));
  if (!canUploadScreenshot) shotMenuItem.append(element('small', '当前不可用'));
  shotMenuItem.addEventListener('click', () => {
    setAttachOpen(false);
    if (!cid || !canUploadScreenshot || readOnly || running || uploading || locked || gone) return;
    const busyMsg = shotStrip?.blocked?.();
    if (busyMsg) return void toast(busyMsg);
    imagePicker.click();
  });

  const pasteMenuItem = element('button', undefined, 'mc-attach-item');
  pasteMenuItem.type = 'button';
  pasteMenuItem.setAttribute('role', 'menuitem');
  pasteMenuItem.append(iconSvg('paper', 16), element('span', '粘贴聊天文本'));
  function openPaste() {
    setAttachOpen(false);
    if (running || locked || gone) return;
    if (previewId !== null) {
      previewId = null;
      renderAttachmentChips();
    }
    pasteOpen = true;
    pastePanel.hidden = false;
    pastedInput.focus?.();
  }
  pasteMenuItem.addEventListener('click', openPaste);

  if (cid) attachMenu.append(shotMenuItem);
  if (cid && onOpenPicker) {
    const swap = actionButton('切换客户', () => { setAttachOpen(false); onOpenPicker(); });
    swap.className = 'mc-attach-item';
    swap.setAttribute('role', 'menuitem');
    swap.prepend(iconSvg('user', 16));
    attachMenu.append(swap);
  }
  attachMenu.append(pasteMenuItem);

  let audioMenuItem = null;
  if (cid && canUploadRecording && !readOnly) {
    audioMenuItem = element('button', undefined, 'mc-attach-item');
    audioMenuItem.type = 'button';
    audioMenuItem.setAttribute('role', 'menuitem');
    audioMenuItem.append(iconSvg('mic', 16), element('span', '通话录音'));
    audioMenuItem.addEventListener('click', () => {
      setAttachOpen(false);
      if (running || uploading || locked || gone) return;
      audioPicker.click();
    });
    attachMenu.append(audioMenuItem);
  }

  attachBtn.addEventListener('click', () => {
    if (attachBtn.disabled) return;
    setAttachOpen(!attachOpen);
  });
  attachWrap.append(attachBtn, attachMenu);

  // 自动增高多行输入框
  const questionInput = element('textarea', undefined, 'mc-input');
  questionInput.rows = 1;
  questionInput.setAttribute('aria-label', cid ? '向军师提问关于 ' + (customerName || '当前客户') : '向军师提问');
  // 窄侧栏给附件、语音和发送按钮留出空间。
  questionInput.placeholder = cid || unlinked ? '问问怎么回复或推进…' : '输入产品、报价、交付或合规制度问题…';
  if (cid && enablePasteImages) questionInput.title = '支持 Ctrl+V 粘贴聊天截图';

  const voiceBar = element('div', undefined, 'mc-voice-bar');
  voiceBar.hidden = true;
  const voiceStatus = element('span');
  voiceStatus.setAttribute('role', 'status');
  const cancelVoice = element('button', '取消', 'mc-voice-cancel');
  cancelVoice.type = 'button';
  cancelVoice.addEventListener('click', voice.cancel);
  voiceBar.append(voiceStatus, cancelVoice);
  const voiceBtn = element('button', undefined, 'mc-voice-btn');
  voiceBtn.type = 'button';
  voiceBtn.setAttribute('aria-label', '语音输入');
  voiceBtn.append(iconSvg('mic', 19));
  voiceBtn.addEventListener('click', () => {
    if (voiceBtn.disabled || !live() || running || uploading || locked || gone || revoked || readOnly || isContactBlocked()) return;
    if (voice.busy) return void voice.stop();
    const token = currentToken();
    if (!token) return setNotice('登录已失效，请重新登录。', true);
    const path = '/coach/voice-transcribe';
    setNotice('');
    setAttachOpen(false);
    voice.start({
      isCurrent: () => live() && !revoked && !locked && !gone && !isContactBlocked() && currentToken() === token,
      onState(state) {
        if (!live()) return;
        voiceBar.hidden = !state;
        voiceStatus.textContent = state?.label || '';
        const phase = state?.phase || '';
        if (voiceBtn.dataset.phase === phase) return;
        voiceBtn.dataset.phase = phase;
        const recording = phase === 'recording';
        voiceBtn.setAttribute('aria-label', recording ? '停止录音' : '语音输入');
        voiceBtn.replaceChildren(iconSvg(recording ? 'stop' : 'mic', 19));
        syncComposerState();
      },
      async transcribe(body, voiceSignal) {
        const result = await request(path, { method: 'POST', body, contentType: 'audio/wav', token, signal: voiceSignal, timeoutMs: 35000 });
        if (!verifyContact || voiceSignal.aborted) return result;
        const confirmed = await verifyContact();
        if (!confirmed && !voiceSignal.aborted) {
          voice.cancel();
          setNotice('未确认当前客户，请回到对应的单聊后重试。', true);
        }
        return result;
      },
      onText(text) {
        const next = appendVoiceText(questionInput.value, text, coachLimits.question);
        voiceDraft = voiceDraft || next.value !== questionInput.value;
        questionInput.value = next.value;
        resizeTextarea();
        syncComposerState();
        syncDraftStore();
        if (next.truncated) setNotice('提问已达字数上限，部分语音未填入。', true);
        questionInput.focus?.();
      },
      onError(error, message) {
        const { code, status } = error || {};
        const rev = streamRevocation(code);
        if (rev || status === 401 || status === 403 || coachRevokeClearCodes.has(code)) {
          const reason = errorMessages[code] || '登录或权限已变更，请重新打开军师。';
          clearAndRevoke(code, reason, rev || 'session');
          if (invalidatesSession(status, code, path) || rev === 'session') revokeSession(token, reason);
        } else setNotice(message, true);
      },
    });
  });

  // 发送 / 停止 共用一个位置
  const sendStopBtn = element('button', undefined, 'mc-send-btn');
  sendStopBtn.type = 'submit';
  sendStopBtn.setAttribute('aria-label', '发送');
  sendStopBtn.append(iconSvg('arrowUp', 18));
  sendStopBtn.addEventListener('click', event => {
    if (!running) return;
    event.preventDefault();
    streamCtrl?.abort();
  });

  const qCountHint = element('small', '', 'mc-q-count');
  qCountHint.hidden = true;

  const composerForm = element('form', undefined, 'mc-composer');
  composerForm.setAttribute('aria-label', '向 AI 军师提问');
  composerForm.noValidate = true;

  const composerRow = element('div', undefined, 'mc-composer-row');
  if (cid) composerRow.append(attachWrap);
  composerRow.append(questionInput, voiceBtn, sendStopBtn);
  const tempUpload = actionButton('上传聊天截图', () => imagePicker.click());
  const tempPaste = actionButton('粘贴聊天文本', openPaste);
  const tempBind = onOpenPicker ? actionButton('关联已有客户', onOpenPicker) : null;
  const tempPreview = element('div', undefined, 'mc-temp-preview');
  const truncation = element('small', '截图和聊天文本合计超过 6,000 字，仅发送前 6,000 字。', 'mc-truncation');
  const progress = element('div', undefined, 'mc-ocr-progress');
  if (tempEnabled) {
    progress.setAttribute('role', 'status');
    progress.hidden = true;
    progress.append(element('span', '正在识别聊天截图…'), actionButton('取消识别', () => {
      cancelOcr();
      syncComposerState();
    }));
    const tools = element('div', undefined, 'mc-temp-tools');
    tempUpload.prepend(iconSvg('camera', 15));
    tempPaste.prepend(iconSvg('paper', 15));
    tools.append(tempUpload, tempPaste);
    if (tempBind) {
      tempBind.prepend(iconSvg('user', 15));
      tools.append(tempBind);
    }
    composerForm.append(tools, progress, tempPreview, truncation);
    signal.addEventListener('abort', clearTempShots, { once: true });
  }
  composerForm.append(attChips, voiceBar, composerRow);

  // 企微侧栏底部轻工具行：拖入提示 + 传完截图自动问军师开关（不放进对话页「挖出痛点」）
  const footBar = element('div', undefined, 'mc-dock-foot');
  const lockHint = element('small', undefined, 'mc-foot-hint');
  lockHint.append(iconSvg('lock', 12), element('span', cid ? '未核价草稿不可复制或发送 · 不会自动回复客户' : unlinked ? '临时截图仅用于本次分析，不写入客户档案 · 未核价草稿不可复制或发送' : '仅查知识库，不读取客户资料'));
  footBar.append(lockHint);
  let autoAskCheckbox = null;
  if (autoAskToggle && cid && canUploadScreenshot && !readOnly) {
    const toggleLabel = element('label', undefined, 'mc-auto-ask');
    autoAskCheckbox = element('input');
    autoAskCheckbox.type = 'checkbox';
    autoAskCheckbox.checked = Boolean(autoAskToggle.get());
    autoAskCheckbox.addEventListener('change', () => { autoAskToggle.set(autoAskCheckbox.checked); });
    toggleLabel.append(autoAskCheckbox, element('span', '截图后问军师'));
    footBar.append(toggleLabel);
  }

  dock.append(jumpBtn, shotSlot, receiptSlot);
  if (!showQuestionCards) dock.append(suggestionsWrap);
  dock.append(pastePanel, noticeEl, composerForm, footBar);
  if (cid || tempEnabled) dock.append(imagePicker);
  if (cid) dock.append(audioPicker);
  root.append(streamWrap, dock);

  // 后台截图识别状态条
  const shotStrip = cid && canUploadScreenshot && !readOnly
    ? shotJobStrip({
      request,
      customerId: cid,
      customerName: customerName || '客户',
      signal,
      onReceipt: receipt => void afterScreenshots(receipt),
      onEvidenceRevoked: batchId => handleEvidenceRevoked(batchId),
    })
    : null;
  if (shotStrip) shotSlot.append(shotStrip.root);

  // 恢复未发送的输入
  if (draftStore && draftKey && !locked && !readOnly && !isContactBlocked()) {
    const saved = draftStore.get(draftKey);
    if (saved) {
      voiceDraft = Boolean(saved.voiceDraft && saved.question);
      if (typeof saved.question === 'string' && saved.question) questionInput.value = saved.question;
      if (typeof saved.pasted === 'string' && saved.pasted) {
        pastedInput.value = saved.pasted;
        pasteOpen = true;
        pastePanel.hidden = false;
      }
    }
  }

  function setAttachOpen(open) {
    attachOpen = Boolean(open);
    attachMenu.hidden = !attachOpen;
    attachBtn.setAttribute('aria-expanded', String(attachOpen));
  }

  function resizeTextarea() {
    if (!questionInput.style) return;
    questionInput.style.height = 'auto';
    if (questionInput.value) {
      const sh = Number(questionInput.scrollHeight) || 40;
      questionInput.style.height = Math.max(40, Math.min(sh, 132)) + 'px';
    }
  }

  function syncDraftStore() {
    if (!questionInput.value) voiceDraft = false;
    if (!draftStore || !draftKey) return;
    if (locked || gone || revoked || readOnly || isContactBlocked()) {
      draftStore.delete(draftKey);
      return;
    }
    const q = questionInput.value;
    const p = pastedInput.value;
    if (q || p) draftStore.set(draftKey, { question: q, pasted: p, ...(voiceDraft && { voiceDraft: true }) });
    else draftStore.delete(draftKey);
  }

  function syncPasteUi() {
    const len = draftLength(pastedInput.value);
    pasteCounter.textContent = len + '/' + coachLimits.pastedText + ' 字';
    pasteCounter.classList?.toggle?.('over', len > coachLimits.pastedText);
    pasteClearBtn.hidden = !pastedInput.value;
    renderAttachmentChips();
  }

  function setNotice(text, isError = false) {
    noticeState = text ? { text, error: isError } : null;
    if (!noticeState) {
      noticeEl.hidden = true;
      noticeEl.textContent = '';
      noticeEl.removeAttribute?.('role');
      return;
    }
    noticeEl.hidden = false;
    noticeEl.dataset.error = isError ? 'true' : 'false';
    noticeEl.setAttribute('role', isError ? 'alert' : 'status');
    noticeEl.textContent = noticeState.text;
  }

  function renderReceipt() {
    receiptSlot.replaceChildren();
    if (!receiptText) {
      receiptSlot.hidden = true;
      return;
    }
    receiptSlot.hidden = false;
    const bar = element('div', undefined, 'sidebar-receipt');
    bar.setAttribute('role', 'status');
    bar.append(iconSvg('check', 13), element('span', receiptText));
    receiptSlot.append(bar);
  }

  function renderAttachmentChips() {
    attChips.replaceChildren();
    const disabled = running || uploading || Boolean(locked) || gone;
    if (tempEnabled) {
      const preview = tempShots.find(shot => shot.id === previewId);
      tempPreview.hidden = !preview;
      tempPreview.textContent = preview?.text || '';
      truncation.hidden = !mergeCoachTempScreenshots(tempShots, pastedInput.value).truncated;
      tempShots.forEach((shot, i) => {
        const chip = element('span', undefined, 'mc-att-chip');
        const open = actionButton('临时截图（' + shot.messageCount + ' 条对话）', () => {
          pasteOpen = false;
          pastePanel.hidden = true;
          previewId = previewId === shot.id ? null : shot.id;
          renderAttachmentChips();
        });
        open.className = 'mc-att-chip-open';
        open.setAttribute('aria-expanded', String(previewId === shot.id));
        const rm = actionButton('×', () => {
          tempShots.splice(i, 1);
          syncComposerState();
        });
        rm.className = 'chip-remove';
        rm.setAttribute('aria-label', '移除临时截图 ' + (i + 1));
        rm.disabled = disabled;
        chip.append(open, rm);
        attChips.append(chip);
      });
    }
    if (cid && contextBatches.length) {
      const chip = element('span', undefined, 'mc-att-chip');
      chip.append(iconSvg('camera', 12), element('span', '复用截图 ' + contextBatches.length + ' 批'));
      const rm = element('button', '×', 'chip-remove');
      rm.type = 'button';
      rm.disabled = disabled;
      rm.setAttribute('aria-label', '移除历史截图');
      rm.addEventListener('click', () => { contextBatches.length = 0; renderAttachmentChips(); syncComposerState(); });
      chip.append(rm);
      attChips.append(chip);
    }
    if (cid) {
      batches.forEach((batch, idx) => {
        const chip = element('span', undefined, 'mc-att-chip');
        chip.append(iconSvg('camera', 12), element('span', '截图 ' + batch.count + ' 条'));
        const rm = element('button', '×', 'chip-remove');
        rm.type = 'button';
        rm.disabled = disabled;
        rm.setAttribute('aria-label', '移除这批截图');
        rm.addEventListener('click', () => { batches.splice(idx, 1); renderAttachmentChips(); syncComposerState(); });
        chip.append(rm);
        attChips.append(chip);
      });
    }
    if (pastedInput.value.trim()) {
      const len = draftLength(pastedInput.value);
      const chip = element('span', undefined, 'mc-att-chip');
      const openBtn = element('button', '聊天文本 ' + len + ' 字', 'mc-att-chip-open');
      openBtn.type = 'button';
      openBtn.addEventListener('click', openPaste);
      const rm = element('button', '×', 'chip-remove');
      rm.type = 'button';
      rm.disabled = disabled;
      rm.setAttribute('aria-label', '移除粘贴文本');
      rm.addEventListener('click', () => { pastedInput.value = ''; syncDraftStore(); syncPasteUi(); syncComposerState(); });
      chip.append(iconSvg('paper', 12), openBtn, rm);
      attChips.append(chip);
    }
    attChips.hidden = !attChips.childElementCount;
  }

  function renderSuggestions() {
    suggestionsWrap.replaceChildren();
    if (locked || gone || messages.length > 0 || (!suggestions.length && !profileGap)) {
      suggestionsWrap.hidden = true;
      return;
    }
    suggestionsWrap.hidden = false;
    const list = element('div', undefined, 'mc-suggestions-list');
    for (const item of profileGap ? [...suggestions.slice(0, 3), profileGap] : suggestions) {
      const chip = element('button', item.label || item.question, 'mc-sug-chip');
      chip.type = 'button';
      chip.disabled = running || uploading || voice.busy || Boolean(locked) || gone;
      chip.title = item.question;
      chip.addEventListener('click', () => {
        void sendTurn({ overrideQuestion: item.question, suggestionId: item.id });
      });
      list.append(chip);
    }
    suggestionsWrap.append(list);
  }

  function syncComposerState() {
    const blockedNow = Boolean(locked) || gone || revoked || readOnly || isContactBlocked();
    voiceBtn.disabled = blockedNow || running || uploading || (voice.busy && voiceBtn.dataset.phase !== 'recording');
    dock.hidden = blockedNow;
    if (inlineHistoryBtn) inlineHistoryBtn.disabled = Boolean(revoked || gone);
    if (inlineNewBtn) inlineNewBtn.disabled = Boolean(blockedNow);
    if (blockedNow) {
      voice.cancel();
      setAttachOpen(false);
      return;
    }
    const qLen = draftLength(questionInput.value);
    const pLen = draftLength(pastedInput.value);
    const overLimit = qLen > coachLimits.question || (!unlinked && pLen > coachLimits.pastedText);
    const hasInput = Boolean(questionInput.value.trim() || pastedInput.value.trim() || tempShots.length || (cid && (batches.length || contextBatches.length)));

    if (qLen > 1500) {
      qCountHint.hidden = false;
      qCountHint.textContent = qLen + '/' + coachLimits.question;
      qCountHint.classList?.toggle?.('over', qLen > coachLimits.question);
      if (!composerForm.contains?.(qCountHint)) composerForm.append(qCountHint);
    } else {
      qCountHint.hidden = true;
    }

    questionInput.disabled = running;
    pastedInput.disabled = running;
    attachBtn.disabled = running || uploading || voice.busy;
    shotMenuItem.disabled = running || uploading || !cid || !canUploadScreenshot || readOnly;
    pasteMenuItem.disabled = running;
    if (tempEnabled) {
      tempUpload.disabled = attachBtn.disabled || tempShots.length >= coachMaxTempScreenshots;
      tempPaste.disabled = running;
      if (tempBind) tempBind.disabled = running;
    }
    if (audioMenuItem) audioMenuItem.disabled = running || uploading || !cid || !canUploadRecording || readOnly;

    if (running) {
      sendStopBtn.type = 'button';
      sendStopBtn.disabled = false;
      sendStopBtn.dataset.mode = 'stop';
      sendStopBtn.setAttribute('aria-label', '停止生成');
      sendStopBtn.title = '停止生成';
      sendStopBtn.replaceChildren(iconSvg('stop', 16));
    } else {
      sendStopBtn.type = 'submit';
      sendStopBtn.disabled = uploading || voice.busy || !hasInput || overLimit;
      sendStopBtn.dataset.mode = 'send';
      sendStopBtn.setAttribute('aria-label', '发送');
      sendStopBtn.title = '发送';
      sendStopBtn.replaceChildren(iconSvg('arrowUp', 18));
    }
    renderSuggestions();
    renderAttachmentChips();
  }

  function scrollToBottomIfStuck() {
    if (stickBottom) streamWrap.scrollTop = streamWrap.scrollHeight || 0;
  }

  function buildUserBubble(msg) {
    const article = element('article', undefined, 'mc-msg mc-msg-user');
    article.setAttribute('aria-label', '我的提问');
    const bubble = element('div', undefined, 'mc-bubble mc-bubble-user');
    const pastedChars = Number(msg.attachments?.pastedChars) || 0;
    const screenshotCount = Number(msg.attachments?.screenshotCount) || 0;
    if (pastedChars > 0 || screenshotCount > 0) {
      const att = element('div', undefined, 'mc-msg-att');
      if (screenshotCount > 0) {
        const tag = element('span', undefined, 'mc-att-pill is-shot');
        tag.append(iconSvg('camera', 12), element('span', '附截图 ' + screenshotCount + ' 批'));
        att.append(tag);
      }
      if (pastedChars > 0) {
        const tag = element('span', undefined, 'mc-att-pill');
        tag.append(iconSvg('paper', 12), element('span', '附聊天文本 ' + pastedChars + ' 字'));
        att.append(tag);
      }
      bubble.append(att);
    }
    const body = String(msg.text || '').trim();
    bubble.append(element('p', body ? msg.text : '已发送附带材料', 'mc-msg-text' + (body ? '' : ' is-muted')));
    article.append(bubble);
    return article;
  }

  function buildDraftCard(msg, validDrafts, answerCitations, isLatest, effectiveStale) {
    const prevChoice = draftChoiceMap.get(msg.id) || 0;
    const safeIndex = prevChoice % validDrafts.length;
    const selected = validDrafts[safeIndex];
    const draftKeyId = selected.id || String(safeIndex);
    const draftText = coachDraftPlainText(selected.text);
    const msgReceipts = planReceiptMap.get(msg.id) || {};
    const savedReceipt = msgReceipts[draftKeyId] || null;
    const livePlan = getPlanData();
    const booked = savedReceipt && (livePlan?.items?.find(item => item.id === savedReceipt.id) || savedReceipt);

    const priceBlocked = coachDraftNeedsPriceCheck(selected) ||
      (draftText !== selected.text && coachDraftNeedsPriceCheck({ ...selected, text: draftText }));
    const warnings = [...new Set([
      ...(Array.isArray(selected.warnings) ? selected.warnings : []),
      ...(Array.isArray(selected.redline) ? selected.redline : []),
    ].map(coachWarningText).filter(Boolean))];
    const canSwap = validDrafts.length > 1 || (isLatest && !locked && !running && !effectiveStale);
    const draftCitations = coachResolveCitations(msg.knowledge, selected.refs);
    const showDraftCitations = draftCitations.length > 0 && !coachSameCitations(draftCitations, answerCitations);

    const card = element('article', undefined, 'mc-draft');
    card.setAttribute('aria-label', '回复草稿');
    if (effectiveStale) card.dataset.stale = 'true';

    const head = element('div', undefined, 'mc-draft-head');
    const titleGroup = element('div', undefined, 'mc-draft-title');
    titleGroup.append(element('strong', '回复草稿'));
    if (validDrafts.length > 1) titleGroup.append(element('span', (safeIndex + 1) + ' / ' + validDrafts.length, 'mc-draft-idx'));
    titleGroup.append(element('small', draftLength(draftText) + ' 字'));
    head.append(titleGroup);
    card.append(head);

    if (warnings.length) {
      const warn = element('div', undefined, 'redline-warn-bar');
      warn.setAttribute('role', 'alert');
      warn.append(iconSvg('shield', 13), element('span', '发送前请核对：' + warnings.join('；')));
      card.append(warn);
    }

    const bodyEl = element('p', draftText, 'mc-draft-text');
    card.append(bodyEl);

    if (showDraftCitations) {
      const citeNode = coachCitationsNode(draftCitations);
      if (citeNode) card.append(citeNode);
    }

    const ops = element('div', undefined, 'mc-draft-ops');
    if (effectiveStale) {
      ops.append(element('span', '材料已失效 · 不可复制', 'mc-pill-warn'));
    } else if (priceBlocked) {
      const warn = element('div', undefined, 'redline-warn-bar mc-price-warn');
      warn.append(iconSvg('shield', 13), element('span', '待核价 · 请核对产品与价格依据，暂不可复制、发送或转计划'));
      card.append(warn);
    } else {
      if (wecomSendText && !readOnly && !isContactBlocked()) {
        const sendBtn = actionButton('发到聊天', async () => {
          if (sendBtn.disabled) return;
          sendBtn.disabled = true;
          try {
            const confirmed = await pageConfirm(
              '将直接发送到「' + (customerName || '当前客户') + '」的单聊会话，发送前请核对收件人与内容：\n\n' + draftText,
              { title: '确认发送到当前聊天', okLabel: '确认发送', signal }
            );
            if (!confirmed || signal.aborted || locked || gone || revoked || isContactBlocked() ||
                msg.stale === true || priceBlocked || !bodyEl.isConnected) return;
            if (!await contactConfirmed()) return;
            if (signal.aborted || locked || gone || revoked || isContactBlocked() ||
                msg.stale === true || !bodyEl.isConnected) return;
            sendBtn.textContent = '正在发送…';
            await wecomSendText(draftText);
            if (!signal.aborted && bodyEl.isConnected) {
              toast('已发送到当前聊天');
              onPostSendFollowup?.(card);
            }
          } catch (err) {
            if (!signal.aborted && bodyEl.isConnected) toast(err?.message || '发送失败');
          } finally {
            sendBtn.disabled = false;
            sendBtn.textContent = '发到聊天';
          }
        });
        sendBtn.classList.add('primary', 'mc-draft-btn');
        ops.append(sendBtn);
      }

      const copyBtn = actionButton('复制', async () => {
        if (signal.aborted || locked || gone || revoked || isContactBlocked() || msg.stale === true || priceBlocked || !bodyEl.isConnected) return;
        const status = await copyDraftText(draftText, navigator.clipboard, () => {
          if (signal.aborted || !bodyEl.isConnected || typeof document.createRange !== 'function') return;
          const range = document.createRange();
          range.selectNodeContents(bodyEl);
          const selection = window.getSelection?.();
          selection?.removeAllRanges?.();
          selection?.addRange?.(range);
        });
        if (!signal.aborted && bodyEl.isConnected) {
          toast(status === 'copied' ? '已复制' : '已选中，请长按复制');
        }
      });
      copyBtn.classList.add('mc-draft-btn');
      if (!wecomSendText) copyBtn.classList.add('primary');
      ops.append(copyBtn);

      if (cid && onCreatePlan && canCreatePlan() && !booked) {
        const planBtn = actionButton('转为内部计划', () => {
          if (signal.aborted || locked || gone || revoked || isContactBlocked() || msg.stale === true || priceBlocked || !canCreatePlan()) {
            if (!signal.aborted) toast('客户状态已变化，请重新核对。');
            return;
          }
          onCreatePlan(draftText, created => {
            if (!created || signal.aborted || locked || gone || revoked || isContactBlocked()) return;
            const current = planReceiptMap.get(msg.id) || {};
            planReceiptMap.set(msg.id, { ...current, [draftKeyId]: created });
            updateSingleMessage(msg);
          });
        });
        planBtn.classList.add('mc-draft-btn');
        ops.append(planBtn);
      }
    }

    if (canSwap) {
      const swapBtn = actionButton('换一条', () => {
        if (validDrafts.length > 1) {
          draftChoiceMap.set(msg.id, (safeIndex + 1) % validDrafts.length);
          updateSingleMessage(msg);
        } else if (isLatest && !locked && !running && !effectiveStale) {
          void sendTurn({ overrideQuestion: '请换一个角度，重新写一条更自然的回复草稿。' });
        }
      });
      swapBtn.classList.add('mc-draft-btn');
      ops.append(swapBtn);
    }

    if (ops.childElementCount) card.append(ops);

    if (booked) {
      const saved = element('div', undefined, 'mc-saved-plan');
      saved.setAttribute('role', 'status');
      const line = element('div', undefined, 'mc-saved-head');
      const okLabel = element('strong', undefined, 'mc-ok');
      okLabel.append(iconSvg('check', 14), element('span',
        booked.state === 'cancel' ? '计划已取消' : booked.state === 'done' ? '计划已完成' : '已转为内部计划'));
      line.append(okLabel);
      if (onViewPlan) {
        const viewBtn = actionButton('查看计划', () => onViewPlan());
        viewBtn.classList.add('quiet', 'inline-mini-btn');
        line.append(viewBtn);
      }
      saved.append(line, element('p', booked.title || ''));
      card.append(saved);
    }

    return card;
  }

  function buildAssistantBubble(msg, isLatest) {
    const effectiveStale = msg.stale === true;
    const streaming = msg.status === 'streaming';
    const failed = msg.status === 'error';
    const done = msg.status === 'done';
    const liveRev = getPlanData()?.mediaRevision;
    const hasNewMaterial = Boolean(!effectiveStale && done && cid &&
      msg.mediaRevision != null && liveRev != null && msg.mediaRevision !== liveRev);

    const answerText = done ? String(msg.text || '') : String(msg.streamingText || '');
    const plainAnswerText = done ? coachMarkdownToPlainText(answerText) : answerText;
    const answerPriceBlocked = done && (
      coachDraftNeedsPriceCheck({ text: answerText, priceVerification: msg.priceVerification }) ||
      (plainAnswerText !== answerText && coachDraftNeedsPriceCheck({ text: plainAnswerText, priceVerification: msg.priceVerification }))
    );
    const validDrafts = done
      ? (Array.isArray(msg.drafts) ? msg.drafts : []).filter(d => typeof d?.text === 'string' && coachDraftPlainText(d.text).length > 0)
      : [];
    const answerCitations = done ? coachResolveCitations(msg.knowledge, msg.refs) : [];
    const isOfficialDirect = done && !effectiveStale && !answerPriceBlocked && coachIsOfficialDirect(msg);
    const knowledgeNote = done && msg.knowledgeStatus && msg.knowledgeStatus !== 'matched'
      ? (msg.knowledgeStatus === 'partial'
        ? '仅参考了部分知识库资料，请核对后使用。'
        : coachIsNoKnowledgeFallback(answerText, plainAnswerText, { citationsCount: answerCitations.length, draftsCount: validDrafts.length })
          ? ''
          : '暂无已匹配的知识库依据，请核对后使用。')
      : '';

    const article = element('article', undefined, 'mc-msg mc-msg-ai');
    article.setAttribute('aria-label', '军师回答');
    const avatar = element('div', undefined, 'mc-ai-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    avatar.append(iconSvg('sparkles', 15));

    const bubble = element('div', undefined, 'mc-bubble mc-bubble-ai');
    if (effectiveStale) bubble.dataset.stale = 'true';

    if (streaming) {
      const statusRow = element('div', undefined, 'mc-stream-status');
      statusRow.setAttribute('role', 'status');
      statusRow.append(element('i', undefined, 'mobile-spinner'), element('span', coachStageLabels[msg.stage] || '正在思考…'));
      bubble.append(statusRow);
    }

    if (effectiveStale && done) {
      const staleNote = element('div', undefined, 'mc-stale-note');
      staleNote.setAttribute('role', 'status');
      staleNote.append(iconSvg('info', 14), element('span', '依据的材料已变更，本条仅供参考，不能复制、发送或转计划。'));
      bubble.append(staleNote);
    }

    if (isOfficialDirect) {
      const directBadge = element('div', undefined, 'mc-direct-badge');
      directBadge.setAttribute('data-answer-mode', 'official_direct');
      directBadge.append(
        element('span', '官方知识直出', 'mc-direct-pill'),
        element('span', answerCitations.length ? '已核对 ' + answerCitations.length + ' 份官方出处' : '官方核准口径', 'mc-direct-meta'),
      );
      bubble.append(directBadge);
    }

    if (answerText.trim()) {
      const mdWrap = element('div', undefined, 'mc-md' + (failed ? ' is-dim' : ''));
      mdWrap.append(...coachRenderMarkdownDom(answerText, { streaming }));
      bubble.append(mdWrap);

      if (done) {
        const answerBar = element('div', undefined, 'mc-answer-bar');
        if (effectiveStale) {
          answerBar.append(element('span', '材料已失效 · 不可复制', 'mc-pill-warn'));
        } else if (answerPriceBlocked) {
          answerBar.append(element('span', '待核价 · 暂停复制', 'mc-pill-warn'));
        } else {
          const copyAnsBtn = actionButton('复制回答', async () => {
            if (signal.aborted || locked || gone || revoked || isContactBlocked() || msg.stale === true || answerPriceBlocked || !mdWrap.isConnected) return;
            const status = await copyDraftText(plainAnswerText, navigator.clipboard, () => {
              if (signal.aborted || !mdWrap.isConnected || typeof document.createRange !== 'function') return;
              const range = document.createRange();
              range.selectNodeContents(mdWrap);
              const selection = window.getSelection?.();
              selection?.removeAllRanges?.();
              selection?.addRange?.(range);
            });
            if (!signal.aborted && mdWrap.isConnected) {
              toast(status === 'copied' ? '已复制回答' : '已选中，请长按复制');
            }
          });
          copyAnsBtn.classList.add('quiet', 'mc-copy-ans');
          answerBar.append(copyAnsBtn);
        }
        bubble.append(answerBar);
      }
    }

    if (done && validDrafts.length) {
      bubble.append(buildDraftCard(msg, validDrafts, answerCitations, isLatest, effectiveStale));
    }

    if (done && answerCitations.length) {
      const citeNode = coachCitationsNode(answerCitations);
      if (citeNode) bubble.append(citeNode);
    }

    if (hasNewMaterial) {
      const note = element('small', undefined, 'mc-note-line');
      note.append(iconSvg('info', 13), element('span', '此后有新沟通材料，如需结合最新内容可继续提问。'));
      bubble.append(note);
    }
    if (done && msg.invalidatedReason) {
      const note = element('small', undefined, 'mc-note-line');
      note.append(iconSvg('info', 13), element('span', '沟通材料已变化，本次已按最新资料回答。'));
      bubble.append(note);
    }
    if (done && msg.missingCalls > 0) {
      const note = element('small', undefined, 'mc-note-line is-warn');
      note.append(iconSvg('alert', 13), element('span', '有 ' + msg.missingCalls + ' 次通话缺少完整转写，涉及约定请先核实。'));
      bubble.append(note);
    }
    if (knowledgeNote) {
      const note = element('small', undefined, 'mc-note-line');
      note.append(iconSvg('info', 13), element('span', knowledgeNote));
      bubble.append(note);
    }

    if (failed) {
      const errBox = element('div', undefined, 'mc-error-box');
      const errMsg = element('p', msg.error?.message || '生成未完成，请重试。');
      errMsg.setAttribute('role', 'alert');
      errBox.append(errMsg);
      if (!locked && !gone && !running) {
        const retryBtn = actionButton('重试', () => void sendTurn({ retryMsg: msg }));
        retryBtn.classList.add('mc-retry-btn');
        errBox.append(retryBtn);
      }
      bubble.append(errBox);
    }

    article.append(avatar, bubble);
    return article;
  }

  function buildDividerNode(msg) {
    const div = element('div', undefined, 'mc-divider');
    div.setAttribute('role', 'status');
    div.append(element('span', msg.text));
    return div;
  }

  function lastAssistantMessageId() {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return '';
  }

  function updateSingleMessage(msg) {
    const existing = msgNodes.get(msg.id);
    if (!existing) {
      renderStream();
      return;
    }
    const isLatest = msg.id === lastAssistantMessageId();
    const nextNode = msg.role === 'divider'
      ? buildDividerNode(msg)
      : msg.role === 'user'
        ? buildUserBubble(msg)
        : buildAssistantBubble(msg, isLatest);
    msgNodes.set(msg.id, nextNode);
    if (typeof existing.replaceWith === 'function') {
      existing.replaceWith(nextNode);
    } else {
      const idx = streamInner.children ? Array.from(streamInner.children).indexOf(existing) : -1;
      if (idx >= 0) {
        streamInner.children[idx] = nextNode;
        nextNode.parent = streamInner;
      } else {
        renderStream();
        return;
      }
    }
    scrollToBottomIfStuck();
  }

  function renderStream() {
    msgNodes.clear();
    streamInner.replaceChildren();
    if (gone) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(element('strong', '无法继续提问'),
        element('p', '这位客户已不在你名下，或已转交给别人。请刷新客户列表。'));
      streamInner.append(card);
      jumpBtn.hidden = true;
      return;
    }
    if (transitionNote) {
      const banner = element('div', undefined, 'mc-transition');
      banner.setAttribute('role', 'status');
      banner.append(iconSvg('info', 13), element('span', transitionNote));
      streamInner.append(banner);
    }
    if (locked) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(element('strong', '暂不可使用 AI 军师'), element('p', locked));
      streamInner.append(card);
      jumpBtn.hidden = true;
      return;
    }
    if (!messages.length) {
      const empty = element('div', undefined, 'mc-empty');
      const iconBox = element('div', undefined, 'mc-empty-icon');
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.append(iconSvg('sparkles', 20));
      empty.append(
        iconBox,
        element('h2', cid ? '和军师聊聊「' + (customerName || '当前客户') + '」' : unlinked ? '直接上传聊天截图，或输入对话帮你出话术' : '想核对哪项业务？'),
        element('p', cid
          ? '可以问如何破冰、回应顾虑或约定下一步。'
          : unlinked ? '每轮最多 4 张，识别后可预览，确认发送再分析。' : '查官方口径、适用条件和原文出处。')
      );
      if (tempEnabled) {
        empty.classList.add('mc-temp-empty');
        if (recentSlot) empty.append(recentSlot);
      }
      streamInner.append(empty);
      if (showQuestionCards) streamInner.append(suggestionsWrap);
      jumpBtn.hidden = true;
      return;
    }
    const latestAiId = lastAssistantMessageId();
    for (const msg of messages) {
      const node = msg.role === 'divider'
        ? buildDividerNode(msg)
        : msg.role === 'user'
          ? buildUserBubble(msg)
          : buildAssistantBubble(msg, msg.id === latestAiId);
      msgNodes.set(msg.id, node);
      streamInner.append(node);
    }
    scrollToBottomIfStuck();
  }

  function clearAndRevoke(code, message, kind) {
    voice.cancel();
    clearTempShots();
    voiceDraft = false;
    streamCtrl?.abort();
    streamCtrl = null;
    sugCtrl?.abort();
    sugCtrl = null;
    staleCtrl?.abort();
    staleCtrl = null;
    pendingStaleSync = false;
    if (revoked) return;
    revoked = true;
    generation += 1;
    running = false;
    messages = [];
    conversationId = '';
    suggestions = [];
    batches.length = 0;
    contextBatches.length = 0;
    questionInput.value = '';
    pastedInput.value = '';
    pasteOpen = false;
    pastePanel.hidden = true;
    setAttachOpen(false);
    setNotice('');
    receiptText = '';
    renderReceipt();
    draftStore?.delete?.(draftKey);
    onConversationChange?.('');
    if (kind === 'customer') {
      gone = true;
      onCustomerGone?.();
    } else {
      locked = message || (Object.hasOwn(errorMessages, code) ? errorMessages[code] : '当前会话或权限已变更，暂不可使用 AI 军师。');
    }
    onRevoked?.(code, locked);
    renderStream();
    syncComposerState();
  }

  async function syncConversationStale(targetConvId) {
    if (!cid || !targetConvId || !live() || revoked || locked || gone) return;
    const reqGen = generation;
    staleCtrl?.abort();
    const ctrl = new AbortController();
    staleCtrl = ctrl;
    const onScopeAbort = () => ctrl.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    try {
      const res = await request('/coach/conversations/' + encodeURIComponent(targetConvId), { signal: ctrl.signal });
      if (ctrl.signal.aborted || !live() || revoked || reqGen !== generation) return;
      if (!res || res.conversationId !== targetConvId || (res.customerId || null) !== cid || !Array.isArray(res.messages)) return;
      const staleById = new Map();
      for (const item of res.messages) {
        if (item && item.role === 'assistant' && item.messageId != null) {
          staleById.set(String(item.messageId), item.stale === true);
        }
      }
      if (!staleById.size) return;
      for (const msg of messages) {
        if (msg.role !== 'assistant' || msg.status !== 'done') continue;
        const key = msg.messageId ? String(msg.messageId) : '';
        if (!key || !staleById.has(key)) continue;
        const serverStale = staleById.get(key);
        if (Boolean(msg.stale) !== serverStale) {
          msg.stale = serverStale;
          updateSingleMessage(msg);
        }
      }
    } catch (failure) {
      if (ctrl.signal.aborted || !live() || revoked) return;
      const code = failure?.code;
      const rev = streamRevocation(code);
      if (rev === 'customer') clearAndRevoke(code, failure.message, 'customer');
      else if (rev === 'session') {
        const tok = currentToken();
        clearAndRevoke(code, failure.message, 'session');
        revokeSession(tok, failure.message);
      } else if (coachRevokeClearCodes.has(code)) {
        clearAndRevoke(code, failure.message, 'session');
      }
      // 其余临时不可达错误静默保留既有每条消息的 stale 状态
    } finally {
      signal.removeEventListener('abort', onScopeAbort);
      if (staleCtrl === ctrl) staleCtrl = null;
    }
  }

  async function loadProfileGap() {
    try {
      const profile = await request('/customers/' + encodeURIComponent(cid) + '/profile', { signal });
      if (!live() || revoked || !profile?.groups || (profile.id && profile.id !== cid)) return;
      const { missing } = profilePartitionGroups(profile.groups);
      const gap = ['decision', 'budget', 'needs', 'scale'].map(key => missing.find(item => item.key === key)).find(Boolean);
      if (!gap) return;
      profileGap = { label: '怎么问' + gap.label + '？', question: '请结合现有画像，用自然不生硬的方式向客户了解「' + gap.label + '」，不要像查户口' };
      renderSuggestions();
    } catch (error) {
      if (!live() || revoked) return;
      const kind = streamRevocation(error.code);
      if (kind || coachRevokeClearCodes.has(error.code)) {
        const token = currentToken();
        clearAndRevoke(error.code, error.message, kind || 'session');
        if (kind === 'session') revokeSession(token, error.message);
      }
    }
  }

  async function loadSuggestions() {
    if (locked || gone || revoked || readOnly || isContactBlocked() || !live()) {
      suggestions = [];
      renderSuggestions();
      return;
    }
    if (unlinked) {
      suggestions = coachReplyStarters;
      renderSuggestions();
      return;
    }
    sugCtrl?.abort();
    const ctrl = new AbortController();
    sugCtrl = ctrl;
    const onScopeAbort = () => ctrl.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    const path = cid ? '/coach/suggestions?customerId=' + encodeURIComponent(cid) : '/coach/suggestions';
    try {
      const res = await request(path, { signal: ctrl.signal });
      if (ctrl.signal.aborted || !live() || revoked) return;
      suggestions = (Array.isArray(res?.items) ? res.items : [])
        .filter(item => item && typeof item.id === 'string' && typeof item.question === 'string' && item.question.trim())
        .filter(item => ['catalog', 'compare', 'policy'].includes(item.id) === !cid)
        .slice(0, 5)
        .map(item => ({
          id: item.id,
          label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : item.question.trim(),
          question: item.question.trim(),
        }));
      if (!cid) suggestions.push({ label: '交付流程与边界', question: '各课程如何交付？哪些服务不在交付范围内？' });
      renderSuggestions();
    } catch (failure) {
      if (ctrl.signal.aborted || !live() || revoked) return;
      const code = failure?.code;
      const rev = streamRevocation(code);
      if (rev === 'customer') clearAndRevoke(code, failure.message, 'customer');
      else if (rev === 'session') {
        const tok = currentToken();
        clearAndRevoke(code, failure.message, 'session');
        revokeSession(tok, failure.message);
      } else if (coachRevokeClearCodes.has(code)) {
        clearAndRevoke(code, failure.message, 'session');
      } else {
        suggestions = [];
        renderSuggestions();
      }
    } finally {
      signal.removeEventListener('abort', onScopeAbort);
      if (sugCtrl === ctrl) sugCtrl = null;
    }
  }

  function startNewChat() {
    if (revoked || gone || !live()) return;
    voice.cancel();
    clearTempShots();
    voiceDraft = false;
    streamCtrl?.abort();
    streamCtrl = null;
    staleCtrl?.abort();
    staleCtrl = null;
    pendingStaleSync = false;
    generation += 1;
    running = false;
    conversationId = '';
    messages = [];
    draftChoiceMap.clear();
    planReceiptMap.clear();
    questionInput.value = '';
    pastedInput.value = '';
    pasteOpen = false;
    pastePanel.hidden = true;
    setAttachOpen(false);
    setNotice('');
    batches.length = 0;
    contextBatches.length = 0;
    draftStore?.delete?.(draftKey);
    stickBottom = true;
    jumpBtn.hidden = true;
    onConversationChange?.('');
    resizeTextarea();
    syncPasteUi();
    renderStream();
    syncComposerState();
    questionInput.focus?.();
  }

  function hydrateConversation(conv) {
    if (!conv || !live() || revoked || gone) return;
    if ((conv.customerId || null) !== cid || (!cid && coachReplyHistory(conv) !== unlinked)) return;
    voice.cancel();
    clearTempShots();
    voiceDraft = false;
    streamCtrl?.abort();
    streamCtrl = null;
    staleCtrl?.abort();
    staleCtrl = null;
    pendingStaleSync = false;
    generation += 1;
    running = false;
    conversationId = conv.conversationId || '';
    messages = coachHistoryToMessages(conv.messages);
    questionInput.value = '';
    pastedInput.value = '';
    pasteOpen = false;
    pastePanel.hidden = true;
    draftStore?.delete?.(draftKey);
    resizeTextarea();
    syncPasteUi();
    draftChoiceMap.clear();
    planReceiptMap.clear();
    setAttachOpen(false);
    setNotice('');
    batches.length = 0;
    contextBatches.length = 0;
    stickBottom = true;
    jumpBtn.hidden = true;
    onConversationChange?.(conversationId);
    renderStream();
    syncComposerState();
  }

  async function sendTurn({ overrideQuestion = null, suggestionId = '', retryMsg = null, fromAutoShot = false } = {}) {
    // 截图回执可能在录音期间或回填后到达，语音草稿必须由本人点击发送。
    if (voice.busy || (fromAutoShot && voiceDraft)) return;
    if (running || streamCtrl || uploading || locked || gone || revoked || readOnly || isContactBlocked() || !live()) return;
    const token = currentToken();
    if (unlinked && (!token || token !== tempToken)) return clearAndRevoke('MOBILE_LOGOUT', '登录已变更，请重新打开军师。', 'session');
    if (!token) return;
    if (!await contactConfirmed()) return;
    if (voice.busy || (fromAutoShot && voiceDraft)) return;
    if (!live() || uploading || running || streamCtrl || locked || gone || revoked || isContactBlocked()) return;

    let json;
    let reqGen;
    const isMismatchRetry = Boolean(retryMsg && retryMsg.error?.code === 'COACH_CONVERSATION_MISMATCH');
    if (retryMsg) {
      json = coachChatRetryRequest(retryMsg);
      if (!json) return;
      reqGen = isMismatchRetry
        ? generation
        : (Number.isSafeInteger(json.generation) ? json.generation : generation);
      if (isMismatchRetry) json = { ...json, generation: reqGen };
    } else {
      reqGen = generation;
      const includeAttachments = overrideQuestion === null || Boolean(suggestionId) || fromAutoShot;
      try {
        json = coachChatBuildRequest({
          customerId: cid,
          conversationId,
          question: overrideQuestion !== null ? overrideQuestion : questionInput.value,
          pastedText: includeAttachments ? (unlinked ? mergeCoachTempScreenshots(tempShots, pastedInput.value).text : pastedInput.value) : '',
          batchIds: includeAttachments && cid ? batches.map(b => b.batchId) : [],
          contextBatchIds: includeAttachments && cid ? contextBatches : [],
          suggestionId,
          generation: reqGen,
        });
        if (unlinked) json.mode = 'reply';
      } catch (validationError) {
        setNotice(validationError.message, true);
        return;
      }
    }

    const controller = new AbortController();
    const leave = () => controller.abort();
    signal.addEventListener('abort', leave, { once: true });
    streamCtrl = controller;
    running = true;
    setNotice('');
    setAttachOpen(false);
    stickBottom = true;
    jumpBtn.hidden = true;

    latchedRev = cid ? (getPlanData()?.mediaRevision ?? null) : null;
    let assistantState = coachChatCreateTurn({
      requestJson: json,
      customerId: cid,
      generation: reqGen,
      mediaRevision: latchedRev,
    });
    if (unlinked && json.pastedText) {
      assistantState.tempShotIds = retryMsg ? retryMsg.tempShotIds : tempShots.map(shot => shot.id);
    }
    const withLiveRev = next => {
      if (!cid || !next || next.mediaRevision != null) return next;
      const latched = latchedRev ?? getPlanData()?.mediaRevision;
      if (latched != null) {
        latchedRev = latched;
        return { ...next, mediaRevision: latched };
      }
      return next;
    };

    if (retryMsg && !isMismatchRetry) {
      draftChoiceMap.delete(assistantState.id);
      planReceiptMap.delete(assistantState.id);
      const idx = messages.findIndex(m => m.id === retryMsg.id);
      if (idx >= 0) messages[idx] = assistantState;
      else messages.push(assistantState);
      renderStream();
    } else {
      const userMsg = {
        id: 'u:' + json.requestId,
        role: 'user',
        text: json.question || '',
        attachments: {
          pastedChars: json.pastedText ? draftLength(json.pastedText) : 0,
          screenshotCount: (json.batchIds?.length || 0) + (json.contextBatchIds?.length || 0),
        },
        at: new Date().toISOString(),
      };
      if (isMismatchRetry) {
        messages = messages.filter(m => m.id !== retryMsg.id && m.id !== 'u:' + retryMsg.requestId);
      }
      messages.push(userMsg, assistantState);
      if (!retryMsg && (overrideQuestion === null || Boolean(suggestionId) || fromAutoShot)) {
        if (overrideQuestion === null) {
          questionInput.value = '';
          voiceDraft = false;
        }
        pastedInput.value = '';
        pasteOpen = false;
        pastePanel.hidden = true;
        batches.length = 0;
        contextBatches.length = 0;
        if (voiceDraft) syncDraftStore();
        else draftStore?.delete?.(draftKey);
        resizeTextarea();
        syncPasteUi();
      }
      renderStream();
    }
    syncComposerState();

    const isCurrent = () => live() && reqGen === generation && !revoked;
    const syncAssistant = () => {
      if (!isCurrent()) return;
      const idx = messages.findIndex(m => m.id === assistantState.id);
      if (idx >= 0) messages[idx] = assistantState;
      updateSingleMessage(assistantState);
    };

    const parser = createSseParser(item => {
      if (!isCurrent()) { controller.abort(); return; }
      assistantState = withLiveRev(coachChatReduce(assistantState, item));
      if (assistantState.status === 'error' && streamRevocation(assistantState.error?.code)) {
        controller.abort();
      }
      syncAssistant();
    });

    try {
      await openStream('/coach/chat', { json, signal: controller.signal, token, onChunk: chunk => parser.feed(chunk) });
      assistantState = coachChatFinish(assistantState);
    } catch (failure) {
      if (assistantState.status === 'streaming') {
        assistantState = {
          ...assistantState,
          status: 'error',
          stage: '',
          error: {
            code: failure.code,
            message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message,
          },
        };
      }
    } finally {
      signal.removeEventListener('abort', leave);
      if (streamCtrl === controller) streamCtrl = null;
    }

    if (!isCurrent()) return;
    assistantState = withLiveRev(assistantState);
    running = false;
    const code = assistantState.error?.code;

    // 权限或勿扰在生成中途变化时，立刻清空草稿与对话
    if (isContactBlocked()) {
      clearAndRevoke('CONTACT_RESTRICTED', '当前不宜主动联系，军师已暂停主动跟进建议。', 'session');
      return;
    }

    // 仅在轮次完整结束（done）时持久化 conversationId；首轮未成功绝不携带临时 conversationId
    if (assistantState.status === 'done') {
      if (assistantState.tempShotIds?.length) {
        for (let i = tempShots.length - 1; i >= 0; i--) {
          if (assistantState.tempShotIds.includes(tempShots[i].id)) tempShots.splice(i, 1);
        }
      }
      const hadPriorConv = Boolean(conversationId);
      if (assistantState.conversationId) {
        conversationId = assistantState.conversationId;
        onConversationChange?.(conversationId);
      }
      syncAssistant();
      syncComposerState();
      if (cid && hadPriorConv && assistantState.invalidatedReason && assistantState.conversationId) {
        void syncConversationStale(assistantState.conversationId);
      } else if (pendingStaleSync && assistantState.conversationId) {
        pendingStaleSync = false;
        void syncConversationStale(assistantState.conversationId);
      }
      return;
    }

    if (code === 'BATCH_NOT_CONFIRMED' || code === 'EVIDENCE_REVOKED') {
      batches.length = 0;
      contextBatches.length = 0;
      renderAttachmentChips();
      if (code === 'EVIDENCE_REVOKED' && conversationId) {
        void syncConversationStale(conversationId);
      }
    }
    const rev = streamRevocation(code);
    if (rev === 'customer') {
      clearAndRevoke(code, assistantState.error?.message, 'customer');
      return;
    }
    if (rev === 'session') {
      const msgText = assistantState.error?.message;
      clearAndRevoke(code, msgText, 'session');
      revokeSession(token, msgText);
      return;
    }
    if (coachRevokeClearCodes.has(code)) {
      clearAndRevoke(code, assistantState.error?.message, 'session');
      return;
    }
    if (coachLockCodes.has(code)) {
      locked = assistantState.error?.message || '当前暂不可使用 AI 军师。';
      syncAssistant();
      renderStream();
      syncComposerState();
      return;
    }
    if (code === 'COACH_CONVERSATION_MISMATCH') {
      conversationId = '';
      onConversationChange?.('');
      const idx = messages.findIndex(m => m.id === assistantState.id);
      if (idx >= 0) messages[idx] = assistantState;
      const hasPriorDone = messages.some(m => m.role === 'assistant' && m.status === 'done');
      const lastItem = messages[messages.length - 1];
      if (hasPriorDone && lastItem?.role !== 'divider') {
        messages.push({
          id: 'div:' + assistantState.requestId,
          role: 'divider',
          text: '以上对话已无法继续，接下来将开启新对话（不再沿用前文）',
        });
      }
      renderStream();
      syncComposerState();
      return;
    }
    syncAssistant();
    syncComposerState();
  }

  function cancelOcr() {
    if (!ocrCtrl) return;
    ocrCtrl.abort();
    ocrCtrl = null;
    uploading = false;
    progress.hidden = true;
  }

  function clearTempShots() {
    if (!tempEnabled) return;
    cancelOcr();
    tempShots.length = 0;
    previewId = null;
    tempPreview.textContent = '';
    tempPreview.hidden = true;
    attChips.replaceChildren();
  }

  async function uploadTempShots(files) {
    if (!tempEnabled || !live() || running || uploading || locked || gone || revoked || isContactBlocked()) return;
    if (!tempToken || tempToken !== currentToken()) return clearAndRevoke('MOBILE_LOGOUT', '登录已变更，请重新打开军师。', 'session');
    const ctrl = new AbortController();
    ocrCtrl = ctrl;
    uploading = true;
    progress.hidden = false;
    setNotice('');
    syncComposerState();
    try {
      const warning = await recognizeCoachScreenshots(files, tempShots.length, request,
        { token: tempToken, signal: ctrl.signal }, shot => {
          if (tempToken !== currentToken()) return clearAndRevoke('MOBILE_LOGOUT', '登录已变更，请重新打开军师。', 'session');
          tempShots.push(shot);
          renderAttachmentChips();
        });
      if (!ctrl.signal.aborted && warning) setNotice(warning, true);
    } catch (error) {
      if (ctrl.signal.aborted || !live()) return;
      if (streamRevocation(error.code) || [401, 403].includes(error.status) || coachRevokeClearCodes.has(error.code) || currentToken() !== tempToken) {
        clearAndRevoke(error.code, error.message, 'session');
        if (tempToken === currentToken() && (streamRevocation(error.code) === 'session' ||
            invalidatesSession(error.status, error.code, coachScreenshotOcrPath))) revokeSession(tempToken, error.message);
      } else setNotice(error.message || '截图识别失败，请重试。', true);
    } finally {
      if (ocrCtrl === ctrl) {
        ocrCtrl = null;
        uploading = false;
        progress.hidden = true;
        syncComposerState();
      }
    }
  }

  async function handleScreenshots(files) {
    if (voice.busy) return toast('请先结束语音输入。');
    if (tempEnabled) return uploadTempShots(files);
    if (!cid || !canUploadScreenshot || readOnly || uploading || running || locked || gone || !live()) return;
    const busyMsg = shotStrip?.blocked?.();
    if (busyMsg) return void toast(busyMsg);
    let result = null;
    uploading = true;
    syncComposerState();
    try {
      const path = '/customers/' + encodeURIComponent(cid) + '/screenshots';
      result = await sendScreenshots({ request, path, files, signal });
      if (!result || signal.aborted) return;
      for (const id of uploadReceipt(result).contextBatchIds) {
        if (!contextBatches.includes(id)) contextBatches.push(id);
      }
      renderAttachmentChips();
      if (['recognizing', 'all_reused'].includes(result.status)) {
        syncComposerState();
        return;
      }
      if (result.status === 'pending_confirmation') {
        if (!Array.isArray(result.messages)) return;
        result = await reviewScreenshots({
          request,
          path,
          signal,
          customerName: customerName || '客户',
          draft: { ...result, multiImage: files.length > 1, originals: files },
          onEvidenceRevoked: batchId => handleEvidenceRevoked(batchId),
        });
      }
    } catch (error) {
      if (signal.aborted) return;
      const rev = streamRevocation(error?.code);
      if (rev === 'customer') return clearAndRevoke(error.code, error.message, 'customer');
      if (rev === 'session') {
        const tok = currentToken();
        clearAndRevoke(error.code, error.message, 'session');
        return revokeSession(tok, error.message);
      }
      toast(error?.message || '截图上传失败');
      return;
    } finally {
      uploading = false;
      if (live()) syncComposerState();
    }
    await afterScreenshots(result);
  }

  async function afterScreenshots(result) {
    if (!result || signal.aborted || locked || gone || revoked) return;
    onScreenshotSaved?.(result);
    const mayAsk = screenshotCoachEligible(result);
    const inserted = Number(result.insertedCount) || 0;
    const dedup = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
    if (result.batchId && !batches.some(b => b.batchId === result.batchId)) {
      batches.push({ batchId: result.batchId, count: inserted + dedup });
    }
    receiptText = savedText(result, { painPoint: result.painPointRecorded === true });
    if (!mayAsk && autoAskToggle?.get() && !isContactBlocked()) receiptText += ' · 可手动问军师';
    renderReceipt();
    renderAttachmentChips();
    syncComposerState();
    toast(receiptText);
    if (mayAsk && autoAskToggle?.get() && !voice.busy && !voiceDraft && !isContactBlocked() && !uploading && !running && live()) {
      if (!verifyContact || await verifyContact()) {
        if (live() && !voice.busy && !voiceDraft && !running && !uploading && !locked && !gone && !isContactBlocked()) {
          onAutoAsk?.();
          void sendTurn({ fromAutoShot: true });
        }
      }
    }
  }

  async function handleAudioFile(file) {
    if (voice.busy) return toast('请先结束语音输入。');
    if (!file || !cid || readOnly || !canUploadRecording || uploading || running || locked || gone || !live()) return;
    if (isTranscriptFile(file)) {
      return openSpeakerReview({
        id: cid,
        request,
        signal,
        file,
        onSaved: () => {
          receiptText = '多人转写已保存入档';
          renderReceipt();
          onAudioSaved?.();
        },
      });
    }
    let ext;
    try { ext = mobileAudioExtension(file); } catch (error) { return toast(error.message); }
    uploading = true;
    receiptText = '正在上传通话录音…';
    renderReceipt();
    syncComposerState();
    try {
      const uploaded = await uploadRecordingFile({
        file,
        extension: ext,
        id: cid,
        request,
        signal,
        occurredAt: new Date().toISOString(),
        progress: stage => {
          if (live()) { receiptText = stage; renderReceipt(); }
        },
      });
      if (signal.aborted) return;
      receiptText = '通话录音已上传，处理状态可在客户档案查看';
      renderReceipt();
      onAudioSaved?.(uploaded);
      toast('通话录音已上传入档');
    } catch (error) {
      if (live()) {
        receiptText = '';
        renderReceipt();
        toast(recordingUploadError(error));
      }
    } finally {
      uploading = false;
      if (live()) syncComposerState();
    }
  }

  function handleEvidenceRevoked(batchId) {
    if (batchId) {
      for (let i = batches.length - 1; i >= 0; i -= 1) {
        if (batches[i].batchId === batchId) batches.splice(i, 1);
      }
      for (let i = contextBatches.length - 1; i >= 0; i -= 1) {
        if (contextBatches[i] === batchId) contextBatches.splice(i, 1);
      }
    } else {
      batches.length = 0;
      contextBatches.length = 0;
    }
    renderAttachmentChips();
    syncComposerState();
    onEvidenceRevoked?.(batchId);
    if (cid && conversationId) {
      if (running) pendingStaleSync = true;
      else void syncConversationStale(conversationId);
    }
  }

  function notifyContextChanged() {
    // 已锁定时保留最初的原因（例如同事只读），不改写成「不宜主动联系」。
    if (!live() || revoked || locked) return;
    if (isContactBlocked()) {
      clearAndRevoke('CONTACT_RESTRICTED', '当前不宜主动联系，军师已暂停主动跟进建议。', 'session');
      return;
    }
    if (!cid) return;
    const rev = getPlanData()?.mediaRevision;
    if (rev == null) return;
    if (streamCtrl && latchedRev == null) latchedRev = rev;
    for (const msg of messages) {
      if (msg.role === 'assistant' && !msg.fromHistory && msg.mediaRevision == null) {
        msg.mediaRevision = rev;
      }
    }
    const changed = prevMediaRev != null && prevMediaRev !== rev;
    prevMediaRev = rev;
    if (changed) {
      if (running) pendingStaleSync = true;
      else if (conversationId) void syncConversationStale(conversationId);
      // 刷新「此后有新沟通材料」轻提示（不锁草稿）
      for (const msg of messages) {
        if (msg.role === 'assistant' && msg.status === 'done') updateSingleMessage(msg);
      }
    }
  }

  // 事件监听
  questionInput.addEventListener('compositionstart', () => { composing = true; });
  questionInput.addEventListener('compositionend', () => { composing = false; });
  questionInput.addEventListener('input', () => {
    resizeTextarea();
    syncDraftStore();
    syncComposerState();
  });
  questionInput.addEventListener('keydown', event => {
    if (coachIsEnterSend(event, composing)) {
      event.preventDefault();
      if (!sendStopBtn.disabled && !running) void sendTurn();
    }
  });
  pastedInput.addEventListener('input', () => {
    syncDraftStore();
    syncPasteUi();
    syncComposerState();
  });
  composerForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!running) void sendTurn();
  });

  imagePicker.addEventListener('change', () => {
    const files = Array.from(imagePicker.files || []);
    imagePicker.value = '';
    if (files.length) void handleScreenshots(files);
  });
  audioPicker.addEventListener('change', () => {
    const file = audioPicker.files?.[0];
    audioPicker.value = '';
    if (file) void handleAudioFile(file);
  });

  // 关闭附件菜单（点外部或 Esc）
  document.addEventListener?.('click', event => {
    if (!attachOpen) return;
    if (typeof attachWrap.contains === 'function' && attachWrap.contains(event.target)) return;
    setAttachOpen(false);
  }, { signal });
  document.addEventListener?.('keydown', event => {
    if (attachOpen && event.key === 'Escape') setAttachOpen(false);
  }, { signal });

  // Ctrl+V 贴图。当前会话决定走临时识别还是客户入档。
  if ((enablePasteImages || tempEnabled) && !readOnly) {
    const onPaste = event => {
      if (event.defaultPrevented || locked || gone || revoked || running || uploading || isContactBlocked()) return;
      if (!cid && (!root.isConnected || event.target?.closest?.('dialog') ||
          (isInsideDrawer && !root.contains(event.target)))) return;
      const files = coachExtractPastedImages(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      if (tempEnabled) return void handleScreenshots(files);
      if (!cid) {
        setNotice('请切到聊单回复助手，可直接粘贴聊天截图。', true);
        return;
      }
      if (!canUploadScreenshot) {
        setNotice('当前客户暂不支持上传聊天截图，可改为粘贴聊天文本。', true);
        return;
      }
      setNotice('');
      void handleScreenshots(files);
    };
    window.addEventListener?.('paste', onPaste, { signal });
  }

  // 拖拽截图或录音（企微侧栏）
  if (enableDropFiles && cid && !readOnly) {
    root.addEventListener('dragover', event => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      root.classList?.add?.('sidebar-drop-active');
    }, { signal });
    root.addEventListener('dragleave', event => {
      if (event.relatedTarget && typeof root.contains === 'function' && root.contains(event.relatedTarget)) return;
      root.classList?.remove?.('sidebar-drop-active');
    }, { signal });
    root.addEventListener('drop', event => {
      root.classList?.remove?.('sidebar-drop-active');
      const dropped = Array.from(event.dataTransfer?.files || []);
      if (!dropped.length) return;
      event.preventDefault();
      const imgs = dropped.filter(f => /^image\/(jpeg|png|webp)$/i.test(f.type));
      const audio = dropped.find(f => /^audio\//i.test(f.type) || /\.(m4a|mp3|wav|aac|amr|ogg|md)$/i.test(f.name || ''));
      if (imgs.length && canUploadScreenshot) void handleScreenshots(imgs);
      else if (audio && canUploadRecording) void handleAudioFile(audio);
      else toast('请拖入 JPG/PNG/WebP 聊天截图或通话录音文件');
    }, { signal });
  }

  // visualViewport 软键盘适配
  coachInstallViewportSync(root, streamWrap, () => stickBottom, signal);

  // 初始化渲染与拉取推荐问题
  if (readOnly && !locked) {
    locked = '同事负责的客户（只读），仅负责人本人可使用 AI 军师。';
  } else if (isContactBlocked() && !locked) {
    locked = '客户已设勿扰或限制联系，军师已暂停主动跟进建议。';
  }
  resizeTextarea();
  syncPasteUi();
  renderStream();
  syncComposerState();
  void loadSuggestions();
  if (cid && onOpenPicker && !locked && !readOnly) void loadProfileGap();

  return {
    root,
    startNewChat,
    hydrateConversation,
    askQuestion(text, opts = {}) {
      return sendTurn({ overrideQuestion: text, ...opts });
    },
    triggerAutoScreenshot(receipt) {
      if (!screenshotCoachEligible(receipt) || signal.aborted || running || uploading || locked || gone || isContactBlocked()) return;
      if (receipt.batchId && !batches.some(b => b.batchId === receipt.batchId)) {
        batches.push({ batchId: receipt.batchId, count: Number(receipt.insertedCount) || 0 });
        renderAttachmentChips();
      }
      return sendTurn({ fromAutoShot: true });
    },
    handleEvidenceRevoked,
    notifyContextChanged,
    syncRestriction(blocked, reason) {
      if (blocked) clearAndRevoke('CONTACT_RESTRICTED', reason || '当前不宜主动联系，军师已暂停主动跟进建议。', 'session');
    },
    getConversationId: () => conversationId,
    isRunning: () => running || uploading,
    cancelVoice: voice.cancel,
    dispose: () => scope.abort(),
  };
}
