import { actionButton, element, iconSvg, toast } from '../ui.js';
import { followupActions } from '../followups.js';
import { mobileAudioAccept, mobileAudioExtension } from '../recording-logic.js';
import { chatIcon } from './chat-workspace.js';
import { screenshotImport } from './screenshot-import.js';

export function taskButtons(data, readOnly = false) {
  const open = data?.items?.filter(task => task.state === 'open' && followupActions(task, data, readOnly)
    .some(action => action === 'miss' || action === 'sent')) || [];
  const only = kind => {
    const matches = open.filter(task => task.kind === kind);
    return matches.length === 1 ? matches[0] : null;
  };
  return { call: only('call'), paper: only('paper'), ambiguous: open.some(task => ['call','paper'].includes(task.kind) && !only(task.kind)) };
}

export function reminderAction(data) {
  const editable = data?.items?.filter(item => followupActions(item, data).includes('edit')) || [];
  if (!editable.length) return { label: '设提醒', task: null, intent: 'create' };
  if (editable.length === 1) return { label: '改提醒', task: editable[0], intent: 'edit' };
  return { label: '改提醒', task: null, intent: 'select' };
}

export function chatComposer({ id, customerName, signal, request, wecom, saveNote, afterMedia, menu, plan, noteOptions }) {
  const root = element('div', undefined, 'chat-composer');
  const tasks = element('div', undefined, 'chat-quick');
  const form = element('form');
  const notes = element('textarea');
  notes.rows = 2;
  notes.maxLength = 2000;
  notes.placeholder = '记录跟进，添加截图或录音…';
  notes.setAttribute('aria-label', '记录内部跟进');
  const bar = element('div', undefined, 'chat-bar');
  const save = element('button', '记录跟进', 'action primary');
  save.type = 'submit';
  const status = element('span', undefined, 'chat-private');
  status.setAttribute('role', 'status');
  const audioInput = element('input');
  Object.assign(audioInput, { type: 'file', accept: mobileAudioAccept, hidden: true });
  let busy = false;
  const upload = { busy: value => sync(value ? '识别中…' : '') };
  const extras = chatIcon('plus', '速记标签与客户操作', menu);
  const mic = chatIcon('mic', '上传通话录音（≤50 MB）', () => audioInput.click());
  const photo = chatIcon('picture', '上传聊天截图', () => upload.pick?.());
  const sheet = wecom ? screenshotImport({ request, customerId: id, customerName, signal, controls: upload, onSaved: afterMedia }) : null;
  if (sheet) {
    sheet.hidden = true;
    root.append(sheet);
  }
  function updateSave() { save.disabled = busy || !notes.value.trim(); }
  function sync(progress) {
    busy = Boolean(progress);
    photo.disabled = mic.disabled = extras.disabled = busy;
    status.replaceChildren(iconSvg('lock', 12), element('span', progress || '仅存内部'));
    updateSave();
  }
  notes.addEventListener('input', updateSave);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !notes.value.trim()) return;
    const original = notes.value;
    sync('保存中…');
    try {
      await saveNote(original.trim());
      if (notes.value === original) notes.value = '';
    } catch (error) {
      if (!signal.aborted) toast(error.message || '保存失败，内容已保留');
    } finally { sync(''); }
  });
  const tag = actionButton('速记', noteOptions);
  tag.classList.add('chat-note');
  bar.append(extras);
  if (sheet) bar.append(photo);
  bar.append(mic, status, save);
  form.append(notes, bar, audioInput);
  root.append(tasks, form);
  sync('');

  async function sendAudio(file) {
    if (!file || busy || signal.aborted) return;
    let extension;
    try { extension = mobileAudioExtension(file); } catch (error) { return toast(error.message); }
    sync('上传中…');
    try {
      const query = new URLSearchParams({ extension });
      const uploaded = await request('/customers/' + encodeURIComponent(id) + '/recordings?' + query, {
        method: 'POST', body: file, signal, timeoutMs: 120000,
      });
      if (signal.aborted) return;
      toast('录音已上传，可在附件查看');
      afterMedia(uploaded);
    } catch (error) {
      if (!signal.aborted) toast(error.message || '录音上传失败');
    } finally { sync(''); }
  }
  audioInput.addEventListener('change', () => {
    const file = audioInput.files?.[0];
    audioInput.value = '';
    void sendAudio(file);
  });
  function drop(files) {
    if (busy) return toast('请等待上一批材料处理完成');
    if (!files.length) return;
    const images = files.filter(file => /^image\//i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name));
    if (images.length === files.length) return wecom ? upload.upload(images) : toast('仅企微客户支持上传聊天截图');
    if (files.length > 1) return toast('可一次上传多张截图或一段录音，请分开上传');
    void sendAudio(files[0]);
  }
  root.addEventListener('dragover', event => { event.preventDefault(); root.classList.add('dragging'); });
  root.addEventListener('dragleave', () => root.classList.remove('dragging'));
  root.addEventListener('drop', event => {
    event.preventDefault();
    root.classList.remove('dragging');
    drop(Array.from(event.dataTransfer?.files || []));
  });
  window.addEventListener('paste', event => {
    if (!root.isConnected || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (files.length) { event.preventDefault(); drop(files); }
  }, { signal });
  function render(data) {
    tasks.replaceChildren();
    const { call, paper, ambiguous } = taskButtons(data);
    function add(label, task, intent) {
      const button = actionButton(label, () => plan(task, intent));
      if (task) button.title = task.title;
      tasks.append(button);
    }
    if (call) add('未接通', call, 'miss');
    if (paper) add('已发资料', paper, 'sent');
    if (call) add('已接通', call, 'talked');
    if (ambiguous) add('选任务', null, 'select');
    if (!tasks.childElementCount) tasks.append(tag);
    if (data?.canEdit && (!data.restriction || data.restriction === 'text')) {
      const reminder = reminderAction(data);
      const next = actionButton(reminder.label, () => plan(reminder.task, reminder.intent));
      next.prepend(iconSvg('calendarClock', 15));
      next.classList.add('chat-next');
      tasks.append(next);
    }
  }
  render(null);
  return { root, render, drop, notes };
}
