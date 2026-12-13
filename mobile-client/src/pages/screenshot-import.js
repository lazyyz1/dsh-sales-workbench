import { screenshotSelectionError } from '../coach-logic.js';
import { draftPayload, draftProblem, draftRows, shotMismatchReasons, savedText } from '../screenshot-logic.js';
import { actionButton, element, iconSvg, toast } from '../ui.js';

// 聊天截图入档：选图 → 识别 → 微信气泡核对修改 → 确认归属当前客户后保存。
export function screenshotImport({ request, customerId, customerName, signal, onSaved, controls }) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots';
  const box = element('div', undefined, 'shot-import glass-card');
  const input = element('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.multiple = true;
  input.hidden = true;
  const pick = actionButton('', () => input.click());
  pick.classList.add('primary');
  const setPickState = busyFlag => {
    pick.replaceChildren(iconSvg('camera', 14), element('span', busyFlag ? '正在识别截图…' : '上传聊天截图'));
  };
  setPickState(false);
  box.append(input, pick, element('p', '支持多张长截图（自动去重首尾重叠）；识别后先核对再归档。', 'muted'));
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    void upload(files);
  });

  if (controls) {
    controls.pick = () => pick.click();
    controls.upload = upload;
  }
  async function upload(files) {
    if (pick.disabled || signal.aborted) return;
    const problem = screenshotSelectionError(files);
    if (problem) return toast(problem);
    const body = new FormData();
    for (const file of files) body.append('images', file, file.name || 'screenshot');
    pick.disabled = true;
    controls?.busy?.(true);
    setPickState(true);
    try {
      const draft = await request(path, { method: 'POST', body, signal, timeoutMs: 90000 });
      if (!signal.aborted) await reviewScreenshots({ request, path, signal, customerName, draft: { ...draft, multiImage: files.length > 1 }, onSaved });
    } catch (error) {
      if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message);
    } finally {
      pick.disabled = false;
      controls?.busy?.(false);
      setPickState(false);
    }
  }

  return box;
}

export function reviewScreenshots({ request, path, signal, customerName, draft, onSaved }) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    let rows = draftRows(draft.messages);
    const dialog = element('dialog', undefined, 'customer-editor shot-review decision-sheet');
    dialog.dataset.tone = draft.mismatchWarning ? 'amber' : 'cyan';
    dialog.setAttribute('aria-label', '核对截图识别结果');

    const head = element('div', undefined, 'sheet-head');
    const heading = element('h2');
    const closeBtn = element('button', undefined, 'sheet-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.append(iconSvg('x', 13));
    head.append(heading, closeBtn);

    const confirmBox = element('div', undefined, 'glass-well shot-confirm-box');
    const warn = element('p', '', 'form-error');
    warn.setAttribute('role', 'alert');
    let matchConfirmed = !draft.mismatchWarning;
    const matchCheckbox = element('input');
    matchCheckbox.type = 'checkbox';
    matchCheckbox.checked = matchConfirmed;

    const dupCount = Array.isArray(draft.duplicateImages) ? draft.duplicateImages.length : 0;
    const hasNotices = draft.mismatchWarning || draft.candidateCustomers?.length || dupCount > 0 || draft.alreadyUploaded;
    if (hasNotices) {
      if (draft.mismatchWarning) {
        warn.textContent = (shotMismatchReasons[draft.mismatchReason] || '截图与当前客户需人工核对')
          + '。截图对象：' + (draft.partnerTitle || '未识别')
          + '；当前客户：' + (draft.customerName || customerName) + '。';
        confirmBox.append(warn);
      }
      if (dupCount > 0) {
        confirmBox.append(element('small', '本批检测到 ' + dupCount + ' 张重复截图，已自动跳过重复识别。', 'muted'));
      }
      if (draft.alreadyUploaded) {
        confirmBox.append(element('small', '提示：部分截图之前已上传入档，请核对下方内容避免重复。', 'form-error'));
      }
      if (Array.isArray(draft.candidateCustomers) && draft.candidateCustomers.length) {
        const hint = draft.candidateCustomers.map(c => c.name || c.id).filter(Boolean).slice(0, 4).join('、');
        if (hint) confirmBox.append(element('small', '系统参考候选客户：' + hint + '（请人工确认后再保存）', 'muted'));
      }
      if (draft.mismatchWarning) {
        const label = element('label', undefined, 'shot-confirm-check');
        label.append(matchCheckbox, element('span', '我已核对聊天内容，确认归属给「' + (draft.customerName || customerName) + '」'));
        confirmBox.append(label);
      }
    } else {
      confirmBox.hidden = true;
    }

    const list = element('ol', undefined, 'shot-rows');
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');

    const save = actionButton('确认入档 →', () => void commit());
    save.classList.add('primary', 'sheet-btn-primary');
    const discard = actionButton('放弃这批', () => void drop());
    discard.classList.add('sheet-btn-danger');
    const actions = element('div', undefined, 'sheet-actions');
    actions.append(discard, save);

    // 勾选后随确认一起记一次「挖出痛点」，计入当天有效沟通。
    const painCheckbox = element('input');
    painCheckbox.type = 'checkbox';
    const painLabel = element('label', undefined, 'shot-confirm-check');
    painLabel.append(painCheckbox, element('span', '这批聊天里挖出了客户痛点'));

    dialog.append(head, confirmBox, list, painLabel, alertNode, actions);

    let receipt = null;
    let busy = false;
    function setBusy(value) {
      busy = value;
      discard.disabled = closeBtn.disabled = value;
      save.disabled = value || !rows.length || !matchConfirmed;
      matchCheckbox.disabled = painCheckbox.disabled = value;
      for (const control of list.querySelectorAll('select, input, textarea, button')) control.disabled = value;
    }

    matchCheckbox.addEventListener('change', () => {
      matchConfirmed = matchCheckbox.checked;
      setBusy(busy);
    });

    function draw() {
      heading.textContent = '核对截图消息 · ' + rows.length + ' 条';
      const unknown = rows.filter(row => !row.direction).length;
      alertNode.textContent = unknown ? '有 ' + unknown + ' 条未识别发言方，请点选「客户」或「我方」。' : '';
      list.replaceChildren(...rows.map(row => {
        const sideClass = row.direction === 'incoming' ? ' is-incoming' : row.direction === 'outgoing' ? ' is-outgoing' : ' missing';
        const item = element('li', undefined, 'shot-row' + sideClass);

        const who = element('select');
        who.setAttribute('aria-label', '谁说的');
        for (const [value, label] of [['', '谁说的？'], ['incoming', '客户'], ['outgoing', '我方']]) {
          const option = element('option', label);
          option.value = value;
          who.append(option);
        }
        who.value = row.direction;
        who.addEventListener('change', () => { row.direction = who.value; draw(); });

        const pills = element('div', undefined, 'shot-speaker-pills');
        for (const [val, label] of [['incoming', '客户'], ['outgoing', '我方']]) {
          const pill = element('button', label, 'shot-speaker-pill');
          pill.type = 'button';
          pill.setAttribute('aria-pressed', String(row.direction === val));
          pill.addEventListener('click', () => {
            row.direction = val;
            draw();
          });
          pills.append(pill);
        }

        const time = element('input');
        time.type = 'datetime-local';
        time.value = row.time;
        time.setAttribute('aria-label', '时间');
        time.addEventListener('change', () => { row.time = time.value; row.estimated = false; });

        const remove = actionButton('删除', () => { rows = rows.filter(r => r !== row); draw(); });
        const rowHead = element('div', undefined, 'shot-row-head');
        if (draft.multiImage) rowHead.append(element('small', Number.isInteger(row.imageIndex) ? '图 ' + (row.imageIndex + 1) : '原图待核对'));
        rowHead.append(pills, who, time, remove);

        const text = element('textarea');
        text.value = row.content;
        text.maxLength = 2000;
        text.rows = Math.min(6, Math.max(2, Math.ceil(row.content.length / 18)));
        text.setAttribute('aria-label', '消息内容');
        text.addEventListener('input', () => { row.content = text.value; });

        item.append(rowHead);
        if (row.alreadyUploaded) {
          item.append(element('small', '此图此前已上传过（确认时重复消息将自动跳过）', 'muted'));
        }
        if (row.timeText || row.estimated) {
          item.append(element('small', row.estimated ? '未识别到时间（按前条推算），请核对' : '截图时间：' + row.timeText, 'muted'));
        }
        item.append(text);
        return item;
      }));
      setBusy(busy);
    }

    async function commit() {
      if (!matchConfirmed) {
        alertNode.textContent = '请先勾选确认此批截图归属当前客户。';
        return;
      }
      const problem = draftProblem(rows, draft);
      if (problem) { alertNode.textContent = problem; return; }
      setBusy(true);
      try {
        const result = await request(path + '/confirm', {
          method: 'POST',
          json: { pendingBatchId: draft.pendingBatchId, ...(draft.confirmationSchema === 2 && { confirmationSchema: 2 }),
            messages: draftPayload(rows, draft.confirmationSchema), ...(painCheckbox.checked && { painPoint: true }) },
          signal,
        });
        if (signal.aborted) return;
        // painPointRecorded 只在本端使用，让侧栏回执也能说明已记痛点。
        receipt = painCheckbox.checked ? { ...result, painPointRecorded: true } : result;
        dialog.close();
        if (onSaved) toast(savedText(receipt, { painPoint: painCheckbox.checked }) + '。');
        onSaved?.(receipt);
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error.message;
      } finally {
        if (dialog.open) setBusy(false);
      }
    }

    async function drop() {
      dialog.close();
      toast('已放弃这批截图');
      await request(path + '/discard', { method: 'POST', json: { pendingBatchId: draft.pendingBatchId }, signal }).catch(() => undefined);
    }

    const close = () => { if (dialog.open) dialog.close(); };
    closeBtn.addEventListener('click', () => { if (!busy) close(); });
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); resolve(receipt); }, { once: true });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    document.body.append(dialog);
    draw();
    dialog.showModal();
  });
}
