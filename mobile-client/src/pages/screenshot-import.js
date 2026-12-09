import { screenshotSelectionError } from '../coach-logic.js';
import { draftPayload, draftProblem, draftRows, shotMismatchReasons, savedText } from '../screenshot-logic.js';
import { actionButton, element, toast } from '../ui.js';

// 聊天截图入档：选图 → 识别 → 全屏核对修改 → 保存到聊天记录。哪些客户值得上传由销售自己判断。
export function screenshotImport({ request, customerId, customerName, signal, onSaved }) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots';
  const box = element('div', undefined, 'shot-import');
  const input = element('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.multiple = true;
  input.hidden = true;
  const pick = actionButton('上传聊天截图', () => input.click());
  pick.classList.add('primary');
  box.append(input, pick, element('p', '沟通多的客户才需要上传。识别后先核对再保存。', 'muted'));
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    void upload(files);
  });

  async function upload(files) {
    const problem = screenshotSelectionError(files);
    if (problem) return toast(problem);
    const body = new FormData();
    for (const file of files) body.append('images', file, file.name || 'screenshot');
    pick.disabled = true;
    pick.textContent = '正在识别…';
    try {
      const draft = await request(path, { method: 'POST', body, signal, timeoutMs: 90000 });
      if (!signal.aborted) review(draft);
    } catch (error) {
      if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message);
    } finally {
      pick.disabled = false;
      pick.textContent = '上传聊天截图';
    }
  }

  function review(draft) {
    let rows = draftRows(draft.messages);
    const dialog = element('dialog', undefined, 'customer-editor shot-review');
    dialog.setAttribute('aria-label', '核对截图识别结果');
    const heading = element('h2');
    const warn = element('p', '', 'form-error');
    warn.setAttribute('role', 'alert');
    const list = element('ol', undefined, 'shot-rows');
    const alert = element('p', '', 'form-error');
    alert.setAttribute('role', 'alert');
    const save = actionButton('保存到聊天记录', () => void commit());
    save.classList.add('primary');
    const discard = actionButton('放弃这批', () => void drop());
    const actions = element('div', undefined, 'editor-actions');
    actions.append(discard, save);
    dialog.append(heading, warn, list, alert, actions);
    if (draft.mismatchWarning) {
      warn.textContent = (shotMismatchReasons[draft.mismatchReason] || '截图和当前客户需要确认') + '。截图聊天对象：' +
        (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || customerName) + '。确认是这位再保存。';
    }
    let busy = false;
    function setBusy(value) {
      busy = value;
      save.disabled = discard.disabled = value || !rows.length;
      discard.disabled = value;
      for (const control of list.querySelectorAll('select, input, textarea, button')) control.disabled = value;
    }
    function draw() {
      heading.textContent = '核对识别结果 · ' + rows.length + ' 条';
      const unknown = rows.filter(row => !row.direction).length;
      alert.textContent = unknown ? '有 ' + unknown + ' 条识别不出是谁说的，请选「客户」或「我方」。' : '';
      list.replaceChildren(...rows.map(row => {
        const item = element('li', undefined, 'shot-row' + (row.direction ? '' : ' missing'));
        const who = element('select');
        who.setAttribute('aria-label', '谁说的');
        for (const [value, label] of [['', '谁说的？'], ['incoming', '客户'], ['outgoing', '我方']]) {
          const option = element('option', label);
          option.value = value;
          who.append(option);
        }
        who.value = row.direction;
        who.addEventListener('change', () => { row.direction = who.value; draw(); });
        const time = element('input');
        time.type = 'datetime-local';
        time.value = row.time;
        time.setAttribute('aria-label', '时间');
        time.addEventListener('change', () => { row.time = time.value; row.estimated = false; });
        const remove = actionButton('删除', () => { rows = rows.filter(item => item !== row); draw(); });
        const head = element('div', undefined, 'shot-row-head');
        head.append(who, time, remove);
        const text = element('textarea');
        text.value = row.content;
        text.maxLength = 2000;
        text.rows = Math.min(6, Math.max(2, Math.ceil(row.content.length / 18)));
        text.setAttribute('aria-label', '消息内容');
        text.addEventListener('input', () => { row.content = text.value; });
        item.append(head);
        if (row.timeText || row.estimated) {
          item.append(element('small', row.estimated ? '截图上没看到时间，按前一条推算，请核对' : '截图上的时间：' + row.timeText, 'muted'));
        }
        item.append(text);
        return item;
      }));
      setBusy(busy);
    }
    async function commit() {
      const problem = draftProblem(rows);
      if (problem) { alert.textContent = problem; return; }
      setBusy(true);
      try {
        const result = await request(path + '/confirm', { method: 'POST', json: { pendingBatchId: draft.pendingBatchId, messages: draftPayload(rows) }, signal });
        if (signal.aborted) return;
        dialog.close();
        toast(savedText(result) + '。');
        onSaved?.(result);
      } catch (error) {
        if (!signal.aborted) alert.textContent = error.message;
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
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    // 返回键不直接关掉：草稿还在服务端，误关后可以重新上传；保存中不许关。
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    document.body.append(dialog);
    draw();
    dialog.showModal();
  }
  return box;
}
