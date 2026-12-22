import { isTranscriptFile, openSpeakerReview } from '../speaker-review.js';
import { pageConfirm } from '../page-dialog.js';
import { actionButton, element, iconSvg, toast } from '../ui.js';
import { followupActions } from '../followups.js';
import { mobileAudioAccept, uploadMobileClips } from '../recording-logic.js';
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

export function chatComposer({ id, noteDrafts, customerName, signal, request, wecom, canRecord = true, saveNote, afterMedia, menu, plan, noteOptions }) {
  const root = element('div', undefined, 'chat-composer');
  const tasks = element('div', undefined, 'chat-quick');
  const form = element('form');
  const notes = element('textarea');
  notes.value = noteDrafts?.get(id) || '';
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
  Object.assign(audioInput, { type: 'file', accept: mobileAudioAccept+',.md', multiple:true, hidden:true });
  const pending = element('div',undefined,'chat-upload-errors');
  pending.setAttribute('aria-live','polite');
  const failures = [];
  let busy = false;
  const upload = { busy: value => sync(value ? '识别中…' : '') };
  const extras = chatIcon('plus', '速记标签与客户操作', menu);
  const mic = chatIcon('mic', '上传通话录音或 MD 转写文档', () => audioInput.click());
  const photo = chatIcon('picture', '上传聊天截图', () => upload.pick?.());
  const sheet = wecom ? screenshotImport({ request, customerId: id, customerName, signal, controls: upload, onSaved: afterMedia }) : null;
  if (sheet) {
    sheet.hidden = true;
    root.append(sheet);
  }
  let mayExtract = false;
  const extractPlan = actionButton('提取计划', () => {
    if (!busy && mayExtract && notes.value.trim()) plan(null,'create',{ sentence: notes.value.trim() });
  });
  extractPlan.classList.add('chat-plan-extract');
  extractPlan.title = '提取可修改的计划，保留内部草稿';
  function updateSave() {
    save.disabled = busy || !notes.value.trim();
    extractPlan.hidden = !mayExtract || save.disabled;
    status.hidden = !extractPlan.hidden;
  }
  function sync(progress) {
    busy = Boolean(progress);
    pending.inert = busy;
    photo.disabled = mic.disabled = extras.disabled = busy;
    status.replaceChildren(iconSvg('lock', 12), element('span', progress || '仅存内部'));
    updateSave();
  }
  notes.addEventListener('input', () => {
    if (signal.aborted) return;
    if (notes.value) noteDrafts?.set(id,notes.value);
    else noteDrafts?.delete(id);
    updateSave();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !notes.value.trim()) return;
    const original = notes.value;
    sync('保存中…');
    try {
      await saveNote(original.trim());
      if (!signal.aborted && notes.value === original) {
        notes.value = '';
        if (noteDrafts?.get(id) === original) noteDrafts.delete(id);
      }
    } catch (error) {
      if (!signal.aborted) toast(error.message || '保存失败，内容已保留');
    } finally { sync(''); }
  });
  const tag = actionButton('速记', noteOptions);
  tag.classList.add('chat-note');
  bar.append(extras);
  if (sheet) bar.append(photo);
  if (canRecord) bar.append(mic);
  bar.append(status, extractPlan, save);
  form.append(notes, bar, audioInput);
  // 截图后台识别的状态条放在输入区上方：识别中、待核对、失败都在这里处理。
  if (upload.strip) root.append(upload.strip);
  root.append(tasks,pending,form);
  sync('');

  function showFailures() {
    pending.replaceChildren();
    for (const row of failures) {
      const entry = element('div');
      const label = element('span',row.name + ' · ' + row.message);
      const remove = () => {
        const index = failures.indexOf(row);
        if (index >= 0) failures.splice(index,1);
        showFailures();
      };
      entry.append(label);
      if (row.file) entry.append(actionButton('重试',() => { if (!busy) { remove(); void sendAudio([row.file]); } }));
      entry.append(actionButton('移除',remove));
      pending.append(entry);
    }
  }
  async function sendAudio(files) {
    if (!canRecord) return toast('当前不可上传录音');
    if (busy || !files.length || signal.aborted) return;
    if(files.some(isTranscriptFile)){
      if(files.length!==1)return toast('请逐份核对 MD 文档，音频和图片请分开添加。');
      return openSpeakerReview({id,request,signal,file:files[0],onSaved:()=>afterMedia({})});
    }
    if (files.length + failures.length > 6) return toast('单批最多 6 段，请先处理未完成的录音');
    if (files.length > 1 && !await pageConfirm('将这 ' + files.length + ' 段录音上传到「' + customerName + '」的内部档案？',
      { okLabel: '确认上传', signal })) return;
    if (busy || signal.aborted) return;
    sync('上传中…');
    try {
      const {failed,saved} = await uploadMobileClips({ files,id,request,signal,
        progress: (n,total,stage = '上传') => sync(stage + ' ' + n + '/' + total) });
      if (signal.aborted) return;
      failures.push(...failed);
      showFailures();
      if (saved.length) afterMedia(saved.at(-1));
      toast('已收到 ' + saved.length + ' 段录音回执' + (failed.length ? '，' + failed.length + ' 段需处理' : '，可在附件中查看'));
    } catch (error) {
      if (!signal.aborted) {
        if ([401,403,404].includes(error.status)) {
          failures.length = 0;
          showFailures();
        }
        toast(error.message || '录音上传失败');
      }
    } finally { sync(''); }
  }
  audioInput.addEventListener('change', () => {
    const files = Array.from(audioInput.files || []);
    audioInput.value = '';
    void sendAudio(files);
  });
  function drop(files) {
    if (busy) return toast('请等待上一批材料处理完成');
    if (!files.length) return;
    const images = files.filter(file => /^image\//i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name));
    if (images.length === files.length) return wecom ? upload.upload(images) : toast('仅企微客户支持上传聊天截图');
    if (images.length) return toast('图片和录音请分两批添加，可多选同类文件');
    void sendAudio(files);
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
    mayExtract = Boolean(data?.canEdit && data.recognition?.available && (!data.restriction || data.restriction === 'text'));
    updateSave();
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
