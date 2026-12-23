import { callLabel, callDuration, callRowContext, openCallEditor, positionRows } from '../call-timeline.js';
import { transcriptionLabel } from '../../../sales-inbox/customer-media.mjs';
import { actionButton, element, iconSvg, toast } from '../ui.js';
import { businessTimestamp, shanghaiDay } from '../customer-logic.js';
import { evidenceNotice, evidenceSide, evidenceSourceLabels, evidenceText } from '../evidence-logic.js';

export function chatFiles({ recordings = [], messages = [] }) {
  const images = new Map();
  for (const msg of messages) {
    if (msg.imageUrl) images.set(msg.imageUrl, msg);
  }
  return [...recordings.map(recording => ({ recording, occurredAt: recording.occurredAt })), ...images.values()];
}

export function chatRows({ recordings = [], messages = [] }, events = []) {
  const audio = new Map(recordings.map(recording => [recording.recordingId, { recording, occurredAt: recording.occurredAt, lines: [] }]));
  const rows = events.filter(event => event.type === 'follow' && ['note','paste'].includes(event.source) &&
    !event.revokedAt && Number.isFinite(Date.parse(event.at))).map(note => ({ note, occurredAt:note.at }));
  for (const msg of messages) {
    const recordingId = msg.recordingId || (msg.source === 'phone_asr' && /^recording:([^:]+):/.exec(msg.nativeId)?.[1]);
    const rec = recordingId && audio.get(recordingId);
    if (rec) rec.lines.push(msg);
    else rows.push(msg);
  }
  return rows.concat([...audio.values()]).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

function callEntry(row, options) {
  const rec = row.recording || row;
  const card = element('li', undefined, 'chat-call');
  const title = element('div', undefined, 'chat-call-heading');
  if(rec.kind==='markdown'){
    title.append(iconSvg('call',15),element('strong',rec.phoneTranscript?'MD · 通话转录（按通话去重）':'MD 转写文档 · 未计通话'),
      actionButton('查看转写',()=>options.onTranscript(rec)));
    card.append(title);
    return card;
  }
  const url = rec.mediaUrl || rec.audioUrl || rec.signedAudioUrl;
  const timeline = element('span', undefined, 'chat-audio-rule');
  timeline.setAttribute('aria-hidden', 'true');
  const play = actionButton('', async () => {
    if (!options.request.fetchBlob) return toast('当前环境不支持播放加密录音');
    play.disabled = true;
    try {
      const blob = await options.request.fetchBlob(url, { signal: options.signal, customerId:options.customer?.id });
      if (options.signal.aborted || !card.isConnected) return;
      const audio = element('audio');
      const local = URL.createObjectURL(blob);
      options.urls.add(local);
      audio.controls = true;
      audio.addEventListener('timeupdate', () => {
        if (audio.duration) timeline.style.setProperty('--played', Math.round(100 * audio.currentTime / audio.duration) + '%');
      });
      audio.src = local;
      card.append(audio);
      play.disabled = false;
      play.replaceWith(element('span', '通话录音'));
      void audio.play().catch(() => {});
    } catch (error) {
      play.disabled = false;
      if (!options.signal.aborted) toast(error.code === 'MEDIA_LINK_INVALID' ? '录音链接已过期，请刷新后重试' : error.message);
    }
  });
  const stamp = businessTimestamp(rec.occurredAt || row.occurredAt);
  play.setAttribute('aria-label', '加载播放录音 ' + stamp);
  play.append(iconSvg('call', 15), element('strong', '通话录音'), element('span', stamp.slice(11)));
  play.disabled = !url;
  const length = Math.round(rec.duration);
  const clock = Number.isFinite(length) ? String(Math.floor(length / 60)).padStart(2, '0') + ':' + String(length % 60).padStart(2, '0') : '';
  const transcript = row.lines?.map(line => evidenceText(line)).join('\n') || rec.transcript || (!row.recording && evidenceText(rec));
  const notes = element('div', transcript || '未读取到转写，请稍后在录音中查看。', 'chat-transcript');
  notes.hidden = true;
  const details = actionButton((options.canPosition && rec.speakerReviewPending) ? '核对发言人' : rec.state ? (!rec.asrConfigured && rec.state === 'queued' ? '转写未启用' : transcriptionLabel(rec.state)) : '转写摘录', () => {
    if (rec.state && options.onTranscript) { options.onTranscript(rec); return; }
    notes.hidden = !notes.hidden;
    details.setAttribute('aria-expanded', String(!notes.hidden));
  });
  details.append(iconSvg('chev', 14));
  details.setAttribute('aria-expanded', 'false');
  title.append(play, timeline, element('small', clock), details);
  card.append(title, notes);
  return card;
}

function chatEntry(row, options) {
  const side = evidenceSide(row.direction);
  const sender = side === 'customer' ? options.customer.name || '客户' : side === 'sales' ? '我' : '待核对';
  const item = element('li', undefined, 'chat-entry ' + side);
  const group = element('div', undefined, 'chat-copy');
  const info = element('div', undefined, 'chat-sender');
  const time = businessTimestamp(row.occurredAt);
  const stamp = element('time', time.slice(11) || time);
  stamp.title = time;
  stamp.setAttribute('aria-label', time);
  info.append(element('span', sender.split(' · ')[0]), stamp);
  const label = evidenceSourceLabels[row.source] || '其他来源';
  if (row.imageUrl) {
    const link = actionButton(label, () => options.image(row.imageUrl));
    link.className = 'chat-image';
    link.prepend(iconSvg('picture', 15));
    link.title = '查看原图';
    info.append(link);
  } else {
    const source = element('small', label);
    if (row.source === 'screenshot_vlm') source.prepend(iconSvg('picture', 15));
    info.append(source);
  }
  const text = evidenceText(row);
  const message = element('p', undefined, 'chat-bubble');
  if (side !== 'customer') message.textContent = text;
  else {
    // 仅突出客户的原文片段，不据此推断预约时间或自动落任务。
    const highlights = /(?:(?:上午|下午|中午|晚上|早上)?(?:[零一二三四五六七八九十两\d]{1,3}点(?:半|[零一二三四五六七八九十\d]{1,3}分)?|\d{1,2}[:：]\d{2})|(?:[零一二三四五六七八九十两\d]+个?(?:校区|班级|班)的)?(?:排期表|排课表|课程表|报价单|报价表|师资介绍|招生简章|课程资料))/gu;
    let from = 0;
    for (const match of text.matchAll(highlights)) {
      message.append(text.slice(from, match.index), element('mark', match[0]));
      from = match.index + match[0].length;
    }
    message.append(text.slice(from));
  }
  group.append(info, message);
  item.append(element('span', Array.from(sender)[0], 'chat-avatar'), group);
  return item;
}

export function renderChatTimeline(state, options) {
  const rows = options.files ? chatFiles(state) : positionRows(chatRows(state,options.customer?.events),state.positions);
  const edit = (slot,anchor,side,files) => openCallEditor({request:options.request,id:options.customer.id,
    signal:options.signal,slot,anchor,side,files,onDone:options.onCallSaved,
    context:slot ? callRowContext(state.messages,slot) : anchor.content.slice(0,100)});
  const list = element('ol', undefined, 'chat-list');
  const notice = !options.files && evidenceNotice(state);
  if (notice) list.append(element('li',notice,'coverage warn'));
  const today = shanghaiDay(options.serverNow ? Date.parse(options.serverNow) : Date.now());
  const onlyToday = rows.every(row => businessTimestamp(row.occurredAt).slice(0,10) === today);
  let lastDay;
  for (const row of rows) {
    const day = businessTimestamp(row.occurredAt).slice(0, 10);
    if (!onlyToday && day !== lastDay) {
      list.append(element('li', /^\d{4}-/.test(day) ? Number(day.slice(5,7)) + ' 月 ' + Number(day.slice(8)) + ' 日' : '时间待核对', 'chat-day-mark'));
      lastDay = day;
    }
    let item;
    if(row.slot) {
      const slot=row.slot;
      item=element('li',undefined,'chat-call');
      const head=element('div',undefined,'call-line');
      head.append(iconSvg('call',15),element('strong',slot.channel),
        element('small',(slot.seconds ? callDuration(slot.seconds)+' · ':'')+callLabel(slot)));
      if(slot.side==='at' && row.original.imageUrl)head.append(actionButton('原图',()=>options.image(row.original.imageUrl)));
      if(options.canPosition){
        const button=actionButton(slot.recordingIds.length?'管理录音':'补录音',()=>edit(slot));
        button.className='call-drop';head.append(button);
        if(slot.side==='at'){
          const more=actionButton('＋',()=>{
            const actions=item.querySelector('.call-insert');
            actions.hidden=!actions.hidden;
          });
          more.setAttribute('aria-label','在这次通话前后插入');
          const actions=element('div',undefined,'call-line call-insert');
          actions.hidden=true;
          actions.append(actionButton('之前插入',()=>edit(null,row.original,'before')),
            actionButton('之后插入',()=>edit(null,row.original,'after')));
          head.append(more,actions);
        }
        item.ondragover=e=>e.preventDefault();
        item.ondrop=e=>{e.preventDefault();e.stopPropagation();edit(slot,null,null,[...e.dataTransfer.files]);};
      }
      item.append(head);
      if(slot.note)item.append(element('small','销售速记 · '+slot.note));
    } else if (row.note) {
      item = element('li',undefined,'chat-private-note');
      if (row.note.id != null) item.dataset.noteId = String(row.note.id);
      if (row.note.at) item.dataset.noteAt = String(row.note.at);
      const head = element('small', '内部记录 · ' + businessTimestamp(row.occurredAt).slice(11));
      head.prepend(iconSvg('lock',12));
      item.append(head,element('div',[row.note.text,...(row.note.quickTags || [])].filter(Boolean).join(' · ')));
    } else if (row.recording || row.source === 'phone_asr' || row.audioUrl || row.signedAudioUrl) {
      item = callEntry(row, options);
    } else if (options.files) {
      item = element('li');
      const button = actionButton('聊天截图 · ' + businessTimestamp(row.occurredAt), () => options.image(row.imageUrl));
      button.prepend(iconSvg('picture', 14));
      item.append(button);
    } else {
      item = chatEntry(row, options);
      if(options.canPosition) {
        const add=actionButton('＋',()=>{
          const actions=item.querySelector('.call-insert');
          actions.hidden=!actions.hidden;
        });
        add.setAttribute('aria-label','在此处插入通话');
        add.className='chat-image';
        item.querySelector('.chat-sender').append(add);
        const actions=element('div',undefined,'call-line call-insert');
        actions.hidden=true;
        actions.append(actionButton('之前插入',()=>edit(null,row,'before')),actionButton('之后插入',()=>edit(null,row,'after')));
        item.querySelector('.chat-copy').append(actions);
        let held;
        item.addEventListener('pointerdown',e=>{
          if(e.target.closest('button'))return;
          held=setTimeout(()=>{actions.hidden=false;},550);
        });
        for(const type of ['pointercancel','pointermove','pointerup','pointerleave'])item.addEventListener(type,()=>clearTimeout(held));
      }
    }
    item.dataset.evidenceId = String(row.id ?? row.recording?.recordingId ?? row.slot?.anchor ?? row.note?.id ?? '');
    list.append(item);
  }
  if (!rows.length && !options.error) list.append(element('li', state.loaded ?
    (options.files ? '已加载的记录中暂无附件' : '暂时没有可查看的聊天或录音') : '正在读取记录…', 'list-state'));
  return list;
}
