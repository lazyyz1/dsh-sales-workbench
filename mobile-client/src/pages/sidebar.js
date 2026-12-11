import { applyCoachEvent, coachErrorAction, coachLimits, coachPresets, coachRequest, coachSectionLabels, createCoachState, createSseParser, finishCoach, mismatchReasons, screenshotSelectionError } from '../coach-logic.js';
import { extractTagGroups, stageLabels } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { copyDraftText, draftLength, redlineLabel } from '../draft-logic.js';
import { streamRevocation } from '../errors.js';
import { hasWeComEvidence } from '../evidence-logic.js';
import { tagPillBar } from '../components.js';
import { actionButton, actionLink, element, emptyState, iconSvg, loading, pageBack, toast } from '../ui.js';
import { homePath } from '../router.js';
import { connectWecom, inWecomClient, loadWecomSdk } from '../wecom.js';

// 360px 企微聊天工具栏侧边栏 & 客户 AI 军师 v2：
// 极简顶条（姓名+评级+阶段+一客一档）→ 默认收起的画像与标签抽屉 → 5 个官方快捷场景 → 折叠粘贴/选图 → 流式军师建议与 180 字草稿。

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

export function sidebarPage({ request, openStream, signal: pageSignal, show, url, customerId, back, currentToken = () => null, revokeSession = () => {} }) {
  show(loading(customerId ? '正在读取客户…' : '正在识别当前客户…'));
  let bridge, detail;
  const scope = new AbortController();
  const signal = scope.signal;
  if (pageSignal.aborted) scope.abort();
  else pageSignal.addEventListener('abort', () => scope.abort(), { once: true });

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

  async function start() {
    try {
      if (customerId) {
        bridge = { sendText: null };
        detail = await request('/customers/' + encodeURIComponent(customerId), { signal });
        if (signal.aborted) return;
        return draw();
      }
      bridge = await identifyContact({ request, signal, url });
      if (signal.aborted) return;
      if (!bridge) return unavailable('请在企业微信里打开', '在与客户的单聊里，点聊天工具栏的「销售工作台」即可使用 AI 军师。',
        actionLink('打开客户列表', homePath));
      detail = await request('/customers/by-external?' + new URLSearchParams({ corpId: bridge.corpId, externalId: bridge.externalId }), { signal });
      if (signal.aborted) return;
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

  function draw() {
    const customer = detail.customer;
    const main = element('main', undefined, 'crm-page sidebar-page');
    if (back) main.append(pageBack('回客户详情', back));
    main.append(element('h1', (customer.name || '客户') + ' · AI 军师', 'sr-only'));

    // 1. 极简 64px 客户顶条（360px 侧边栏减法：不再塞整张大卡片）
    const strip = element('section', undefined, 'sidebar-strip');
    const stripMain = element('div', undefined, 'sidebar-strip-main');
    const nameRow = element('div', undefined, 'sidebar-strip-name');
    nameRow.append(
      element('strong', customer.name || '未命名客户'),
      gradeBadge(customer.grade?.grade),
      element('span', stageLabels[customer.stage] || '', 'stage-label')
    );
    const summaryLine = detail.portraitSummary || customer.nextStep?.trim() || customer.wecomAccountName || '自动结合 6 维画像与最近通话';
    stripMain.append(nameRow, element('p', summaryLine, 'sidebar-strip-sub'));
    strip.append(stripMain);
    if (!customerId) {
      const detailLink = actionLink('一客一档', homePath + 'c/' + encodeURIComponent(customer.id));
      detailLink.classList.add('readonly-back');
      strip.append(detailLink);
    }

    // 2. 默认收起的画像与标签抽屉（不占 360px 首屏空间）
    const isReadOnly = Boolean(detail?.readOnly || customer.readOnly || customer.canEdit === false);
    const { systemTags, productTags, customTags } = extractTagGroups(customer);
    const tagTotal = systemTags.length + productTags.length + customTags.length;
    const drawer = element('details', undefined, 'sidebar-drawer');
    drawer.append(element('summary', '画像摘要与标签（' + tagTotal + ' 个）'));
    const drawerBody = element('div', undefined, 'sidebar-drawer-body');
    if (detail.portraitSummary) drawerBody.append(element('p', detail.portraitSummary, 'detail-meta'));
    if (customer.nextStep?.trim()) drawerBody.append(element('p', '下一步：' + customer.nextStep.trim(), 'detail-meta'));
    drawerBody.append(tagPillBar({
      systemTags,
      productTags,
      customTags,
      readOnly: isReadOnly,
      onSave: async ({ customTags: nextCustom, productTags: nextProducts }) => {
        try {
          const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm', {
            method: 'POST',
            json: { version: detail.version, customTags: nextCustom, productTags: nextProducts },
            signal,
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
    drawer.append(drawerBody);

    const screenshotsAllowed = hasWeComEvidence(customer.id);

    // 3. AI 军师 v2 核心交互区
    const form = element('form', undefined, 'detail-card sidebar-ask');
    form.noValidate = true;
    const askHead = element('div', undefined, 'sidebar-ask-head');
    askHead.append(element('h2', 'AI 军师 v2'), element('small', '草稿限 180 字', 'stage-label'));
    form.append(askHead);

    const isRestricted = Boolean(customer.contactRestricted);
    if (isRestricted) {
      form.append(element('p', '客户已设勿扰，军师已暂停主动跟进建议（仍可粘贴聊天后点击「顺便记跟进」留档）。', 'coverage warn'));
    }
    if (detail.evidenceCoverage === 'none' && !isRestricted) {
      form.append(element('p', '暂无存档聊天，可展开下方粘贴聊天' + (screenshotsAllowed ? '或选截图' : '') + '，判断更准。', 'coverage'));
    }

    // Batch 3 官方 5 快捷场景（点选直接带 preset）
    let activePreset = '';
    const presetRow = element('div', undefined, 'quick-chips');
    presetRow.setAttribute('role', 'group');
    presetRow.setAttribute('aria-label', '军师快捷场景');
    const presetButtons = [];
    for (const [key, label] of coachPresets) {
      const chip = actionButton(label, () => {
        activePreset = activePreset === key ? '' : key;
        for (const item of presetButtons) item.btn.setAttribute('aria-pressed', String(item.key === activePreset));
      });
      chip.classList.add('quick-chip');
      chip.setAttribute('aria-pressed', 'false');
      chip.disabled = isRestricted;
      presetButtons.push({ key, btn: chip });
      presetRow.append(chip);
    }

    const question = element('input');
    Object.assign(question, { type: 'text', placeholder: '补充问题（选填，优先于快捷场景）', maxLength: 600 });
    const questionCount = lengthCounter(question, coachLimits.question);
    const questionLabel = element('label', '想问什么');
    questionLabel.append(question, questionCount.note);

    // 折叠粘贴聊天 & 选截图（默认收起，释放 360px 黄金区）
    const attach = element('details', undefined, 'sidebar-attach');
    attach.append(element('summary', '粘贴聊天或选截图（选填）'));
    const attachBody = element('div', undefined, 'sidebar-attach-body');
    const pasted = element('textarea');
    Object.assign(pasted, { rows: 3, placeholder: '把最近的微信聊天粘贴进来…' });
    const pastedCount = lengthCounter(pasted, coachLimits.pastedText);
    const pastedLabel = element('label', '聊天内容');
    pastedLabel.append(pasted, pastedCount.note);

    const batches = [];
    const shots = element('div', undefined, 'screenshot-row');
    const picker = element('input');
    Object.assign(picker, { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true });
    const pick = actionButton('选截图', () => picker.click());
    const shotList = element('ul', undefined, 'screenshot-batches');
    shots.append(pick, element('small', '最多 9 张，识别后作为依据'), picker);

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
    }

    let uploading = false;
    let running = null;
    const submit = actionButton('', () => {});
    submit.type = 'submit';
    submit.classList.add('primary');
    submit.append(iconSvg('sparkles', 13), element('span', '问军师'));
    if (isRestricted) {
      submit.dataset.locked = 'true';
      submit.disabled = true;
    }

    function syncSubmitState() {
      submit.disabled = Boolean(running) || uploading || submit.dataset.locked === 'true';
    }

    async function confirmMismatch(result) {
      const dialog = element('dialog');
      const heading = element('h2', '确认截图里的客户');
      heading.id = 'sidebar-mismatch-title';
      dialog.setAttribute('aria-labelledby', heading.id);
      dialog.append(heading,
        element('p', mismatchReasons[result.mismatchReason] || '截图与当前客户需要确认'),
        element('p', '截图聊天对象：' + (result.partnerTitle || '未识别') + '\n当前客户：' + (result.customerName || customer.name), 'pre-line'));
      const cancel = actionButton('不是这位', () => dialog.close());
      const ok = actionButton('是这位，继续', () => dialog.close('confirm'));
      ok.classList.add('primary');
      const actions = element('div', undefined, 'editor-actions');
      actions.append(cancel, ok);
      dialog.append(actions);
      document.body.append(dialog);
      const leave = () => dialog.close();
      signal.addEventListener('abort', leave, { once: true });
      const confirmed = await new Promise(resolve => {
        dialog.addEventListener('close', () => {
          signal.removeEventListener('abort', leave);
          dialog.remove();
          resolve(dialog.returnValue === 'confirm');
        }, { once: true });
        dialog.showModal();
      });
      if (!confirmed || signal.aborted) return null;
      return request('/customers/' + encodeURIComponent(customer.id) + '/screenshots/confirm',
        { method: 'POST', json: { pendingBatchId: result.pendingBatchId }, signal });
    }

    async function confirmSendDraft(recipient, content) {
      const dialog = element('dialog', undefined, 'customer-editor');
      dialog.setAttribute('aria-label', '确认发送到当前聊天');
      dialog.append(
        element('h2', '确认发送到当前聊天'),
        element('p', '将直接发送到「' + (recipient || '当前客户') + '」的单聊会话，发送前请核对收件人与内容：'),
        element('blockquote', content, 'pre-line redline-quote'),
      );
      const cancel = actionButton('取消', () => dialog.close());
      const ok = actionButton('确认发送', () => dialog.close('confirm'));
      ok.classList.add('primary');
      const actions = element('div', undefined, 'editor-actions');
      actions.append(cancel, ok);
      dialog.append(actions);
      document.body.append(dialog);
      const closeOnLeave = () => dialog.close();
      signal.addEventListener('abort', closeOnLeave, { once: true });
      return new Promise(resolve => {
        dialog.addEventListener('close', () => {
          signal.removeEventListener('abort', closeOnLeave);
          dialog.remove();
          resolve(dialog.returnValue === 'confirm');
        }, { once: true });
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else resolve(window.confirm('确认直接发送给「' + (recipient || '当前客户') + '」？\n\n' + content));
      });
    }

    picker.addEventListener('change', async () => {
      const files = Array.from(picker.files || []);
      picker.value = '';
      const problem = screenshotSelectionError(files);
      if (problem) return toast(problem);
      const body = new FormData();
      for (const file of files) body.append('images', file, file.name || 'screenshot');
      uploading = true;
      pick.disabled = true;
      pick.textContent = '正在识别…';
      syncSubmitState();
      try {
        let result = await request('/customers/' + encodeURIComponent(customer.id) + '/screenshots',
          { method: 'POST', body, signal, timeoutMs: 90000 });
        if (result.status === 'pending_confirmation') {
          result = result.mismatchWarning ? await confirmMismatch(result)
            : await request('/customers/' + encodeURIComponent(customer.id) + '/screenshots/confirm',
              { method: 'POST', json: { pendingBatchId: result.pendingBatchId }, signal });
        }
        if (!result || signal.aborted) return;
        if (Number.isSafeInteger(result.customerVersion) && detail) {
          detail = { ...detail, version: result.customerVersion };
        }
        const dedup = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
        batches.push({ batchId: result.batchId, count: (result.insertedCount || 0) + dedup });
        drawBatches();
        toast('截图已识别，可以问军师了');
      } catch (error) {
        if (signal.aborted) return;
        if (streamRevocation(error.code) === 'customer') return customerGone();
        toast(error.message);
      } finally {
        uploading = false;
        pick.disabled = false;
        pick.textContent = '选截图';
        syncSubmitState();
      }
    });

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
        if (!signal.aborted) toast('已顺便记入跟进动态');
      } catch (error) {
        if (!signal.aborted) toast(error.message || '跟进记入失败');
      } finally {
        if (!signal.aborted) quickSave.disabled = isReadOnly;
      }
    });
    quickSave.disabled = isReadOnly;
    quickSave.append(iconSvg('bolt', 13), element('span', '顺便记跟进'));

    attachBody.append(pastedLabel);
    if (screenshotsAllowed) attachBody.append(shots, shotList);
    attach.append(attachBody);

    const stop = actionButton('停止', () => running?.abort());
    stop.hidden = true;
    const formActions = element('div', undefined, 'inline-actions');
    formActions.append(submit);
    if (!isReadOnly) formActions.append(quickSave);
    formActions.append(stop);

    form.append(presetRow, questionLabel, attach, formActions);

    // 4. 流式回答与 180 字草稿区
    const answer = element('section', undefined, 'sidebar-answer');
    answer.setAttribute('aria-live', 'polite');

    function renderAnswer(state) {
      const parts = [];
      if (state.meta?.preset) {
        const label = coachPresets.find(([k]) => k === state.meta.preset)?.[1] || state.meta.preset;
        parts.push(element('span', '场景 · ' + label, 'status-badge info'));
      }
      if (state.meta?.knowledgeStatus === 'partial') {
        parts.push(element('p', '部分知识库文档未读取，已参考已连通资料给出建议。', 'coverage warn'));
      } else if (state.meta?.knowledgeStatus && state.meta.knowledgeStatus !== 'matched') {
        parts.push(element('p', '未匹配到知识库，下面是通用建议。', 'coverage'));
      }
      for (const name of ['diagnosis', 'approach']) {
        const text = state.text[name];
        if (!text && state.section !== name) continue;
        const card = element('article', undefined, 'coach-section');
        card.append(element('h3', coachSectionLabels[name]), element('p', text, 'pre-line' + (state.status === 'streaming' && state.section === name ? ' typing' : '')));
        parts.push(card);
      }
      if (state.status === 'streaming' && !state.section) parts.push(element('p', '军师正在结合画像、录音与聊天思考…', 'list-state'));
      const knowledge = state.meta?.knowledge || [];
      state.drafts.forEach((draft, index) => {
        const card = element('article', undefined, 'detail-card draft-card');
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
        const actions = element('div', undefined, 'inline-actions');
        if (bridge.sendText) {
          const send = actionButton('发到聊天', async () => {
            send.disabled = true;
            try {
              const confirmed = await confirmSendDraft(customer.name, draft.text);
              if (!confirmed || signal.aborted) return;
              await bridge.sendText(draft.text);
              if (!signal.aborted && content.isConnected) toast('已发送到当前聊天');
            } catch (error) { if (!signal.aborted && content.isConnected) toast(error.message); }
            finally { send.disabled = false; }
          });
          send.classList.add('primary');
          actions.append(send);
        }
        actions.append(actionButton('复制', async () => {
          const status = await copyDraftText(draft.text, navigator.clipboard, () => {
            if (signal.aborted || !content.isConnected) return;
            const range = document.createRange();
            range.selectNodeContents(content);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          });
          if (!signal.aborted && content.isConnected) toast(status === 'copied' ? '已复制' : '已选中，请长按复制');
        }));
        card.append(actions);
        parts.push(card);
      });
      if (state.status === 'error') {
        const box = element('div', undefined, 'coverage danger');
        box.append(element('p', state.error.message));
        parts.push(box);
      }
      answer.replaceChildren(...parts);
    }

    async function ask(event) {
      event.preventDefault();
      if (running || uploading) return;
      const token = currentToken();
      if (!token) return;
      const { body, error } = coachRequest({
        customerId: customer.id,
        pastedText: pasted.value,
        question: question.value,
        preset: activePreset,
        batchIds: batches.map(batch => batch.batchId),
      });
      if (error) return toast(error);
      running = new AbortController();
      const stopOnLeave = () => running?.abort();
      signal.addEventListener('abort', stopOnLeave, { once: true });
      syncSubmitState();
      stop.hidden = false;
      const state = createCoachState();
      const parser = createSseParser(item => {
        applyCoachEvent(state, item);
        if (state.status === 'error' && streamRevocation(state.error?.code)) return running?.abort();
        renderAnswer(state);
      });
      renderAnswer(state);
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
        if (action === 'screenshots') { batches.length = 0; drawBatches(); }
      } finally {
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
        submit.dataset.locked = 'true';
        syncSubmitState();
      }
      renderAnswer(state);
    }
    form.addEventListener('submit', ask);

    main.append(strip, drawer, form, answer);
    show(main);
  }

  start();
}
