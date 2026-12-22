import { isTranscriptFile, openSpeakerReview } from './speaker-review.js';
import { screenshotCall } from '../../sales-inbox/customer-media.mjs';
import { mobileAudioAccept, mobileAudioExtension, uploadRecordingFile } from './recording-logic.js';
import { pageAlert, pageConfirm } from './page-dialog.js';

export function callLabel(slot) {
  return ({ pending:'待补录', later:'稍后补录', none:'无录音', noted:'已速记', ready:'已补全',
    processing:'转写中', review:'待核对发言人', failed:'转写失败' })[slot?.status] || '待补录';
}
export function callTime(iso) {
  return new Date(Date.parse(iso) + 8*3600000).toISOString().slice(0,16).replace('T',' ');
}
export function callDuration(seconds) {
  const total = Math.round(seconds);
  return total > 0 ? (total >= 60 ? Math.floor(total/60)+'分' : '')+(total%60)+'秒' : '时长未知';
}

// Timeline-only placement. Preserve the independent attachment list and the original rows.
export function positionRows(rows, slots = []) {
  if (!slots.length) return rows;
  const groups = new Map(), audio = new Map(), bound = new Set();
  for (const slot of slots) {
    if (!groups.has(slot.anchor)) groups.set(slot.anchor,[]);
    groups.get(slot.anchor).push(slot);
    slot.recordingIds.forEach(id => bound.add(id));
  }
  for (const row of rows) {
    const rec = row.rec || row.recording;
    if (rec) audio.set(rec.recordingId,row);
  }
  const result = [];
  for (const row of rows) {
    if (bound.has((row.rec || row.recording)?.recordingId)) continue;
    const message = row.message || row;
    const items = groups.get(message.id) || [];
    function append(slot) {
      result.push({ key:'slot:'+slot.id, slot, original:message, at:slot.at, occurredAt:slot.at });
      for (const id of slot.recordingIds) if (audio.has(id)) {
        result.push({ ...audio.get(id), at:slot.at, occurredAt:slot.at, positioned:true });
      }
    }
    items.filter(s => s.side === 'before').forEach(append);
    if (!items.some(s => s.side === 'at')) result.push(row);
    items.filter(s => s.side !== 'before').forEach(append);
  }
  return result;
}

export function fileCallDate(name) {
  const m = /(?:^|\D)(20\d\d)[_.年-]?(\d\d)[_.月-]?(\d\d)[日_T .-]*(\d\d)[:._-]?(\d\d)(?:[:._-]?(\d\d))?(?!\d)/.exec(name || '');
  if (!m) return '';
  const local = m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5];
  const stamp = Date.parse(local+':'+(m[6]||'00')+'+08:00');
  return Number.isFinite(stamp) && callTime(new Date(stamp).toISOString()).replace(' ','T') === local ? local : '';
}

export function callMatch(slot, seconds, iso) {
  const delta = seconds && slot.seconds ? Math.abs(seconds-slot.seconds) : null;
  const dayMismatch = iso && callTime(iso).slice(0,10) !== callTime(slot.at).slice(0,10);
  const gap = iso && !slot.estimated ? Math.abs(Date.parse(iso)-Date.parse(slot.at))/60000 : null;
  const warnings = [];
  if (dayMismatch) warnings.push('日期不同');
  if (gap > 30 && !dayMismatch) warnings.push('时间相差超过半小时');
  if (delta > 10) warnings.push('时长相差约 '+Math.round(delta)+' 秒');
  return { score:(dayMismatch ? 100000 : 0) + (delta ?? 1000) + Math.min(gap ?? 10,240),
    hint:warnings.join('，') || (delta != null ? '时长相差约 '+Math.round(delta)+' 秒' : '请核实时间和内容'), warn:!!warnings.length };
}

function callElement(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function callButton(label, run, cls) {
  const button = callElement('button',label,cls);
  button.type = 'button';
  button.addEventListener('click',e => { e.stopPropagation(); run(e); });
  return button;
}
function callDialog(title,signal) {
  const dialog = callElement('dialog',null,'call-edit');
  const head = callElement('div',null,'call-line');
  const close = callButton('关闭',()=>dialog.close());
  const body = callElement('div',null,'call-form');
  const error = callElement('small');
  error.setAttribute('role','alert');
  head.append(callElement('strong',title),close);
  dialog.append(head,body,error);
  (document.querySelector('.sales-native') || document.body).append(dialog);
  const leave = () => dialog.close();
  signal?.addEventListener('abort',leave,{once:true});
  dialog.addEventListener('close',()=>{
    signal?.removeEventListener('abort',leave);
    dialog.remove();
  },{once:true});
  dialog.addEventListener('cancel',event=>{if(close.disabled)event.preventDefault();});
  dialog.showModal();
  async function busy(work) {
    if (close.disabled || signal?.aborted) return;
    const controls = [...dialog.querySelectorAll('input,select,button,textarea')].filter(item=>!item.disabled);
    controls.forEach(item=>{item.disabled=true;});
    error.textContent = '';
    try { await work(); }
    catch (failure) { error.textContent = failure.message || '保存失败，请重试'; }
    finally { controls.forEach(item=>{item.disabled=false;}); }
  }
  return {dialog,body,error,busy};
}

async function saveCall({request,id,signal}, input, file, occurredAt, progress) {
  const base = '/customers/'+encodeURIComponent(id);
  if(input.speakerReview){
    const {speakerReview,...position}=input;
    return request(base+'/speaker-review',{method:'POST',json:{...speakerReview,position},signal,timeoutMs:75000});
  }
  if (file) {
    const result = await uploadRecordingFile({request,id,signal,file,extension:mobileAudioExtension(file),occurredAt,progress});
    input = {...input, recordingId:result.recording.recordingId};
  }
  try {
    return await request(base+'/call-positions',{method:'POST',json:input,signal});
  } catch (error) {
    if (file) throw new Error('录音已入档，位置未保存。请刷新后从已有录音关联。'+error.message);
    throw error;
  }
}

export async function finishDraftCalls(rows,receipt,options) {
  const failures = [];
  for (const {index,anchor} of receipt.callAnchors || []) {
    const row = rows[index], staged = row?.callDraft;
    if (!staged || !screenshotCall(row.content) || options.signal?.aborted) continue;
    try {
      await saveCall(options,{ ...staged.input,id:'shot:'+anchor,version:0 },staged.file,staged.occurredAt);
    } catch (error) { failures.push(error.message); }
  }
  for (const [index,row] of rows.entries()) {
    if (!row.insertDraft || options.signal?.aborted) continue;
    const {input,file,occurredAt}=row.insertDraft;
    const anchor=receipt.messageAnchors?.[index];
    if(!anchor){failures.push('请在已入档的聊天记录中手动插入通话。');continue;}
    try { await saveCall(options,{...input,anchor},file,occurredAt); }
    catch(error){failures.push(error.message);}
  }
  if (failures.length && !options.signal?.aborted) {
    void pageAlert('截图已入档。'+failures.length+' 条通话未补全，可从聊天记录继续添加。'+failures[0],{signal:options.signal});
  }
}

export function openCallEditor(options) {
  const { request,id,signal,slot,anchor,side,files,stage,onDone,staged } = options;
  if (signal?.aborted) return;
  const {dialog,body,busy,error} = callDialog(slot ? slot.channel+' · '+callLabel(slot) : '插入沟通记录',signal);
  const channel = callElement('select');
  for (const name of ['手机通话','座机通话','线下沟通','其他录音']) channel.add(new Option(name,name));
  channel.setAttribute('aria-label','沟通方式');
  if(staged?.input?.channel)channel.value=staged.input.channel;
  if (!slot) body.append(channel);
  const stamp = slot?.at || anchor?.occurredAt || anchor?.originalTime;
  if(!stamp || !Number.isFinite(Date.parse(stamp))) {
    error.textContent='请先核对聊天记录时间';
    return;
  }
  const location=callElement('select');
  if(!slot && stage) {
    location.setAttribute('aria-label','插入位置');
    location.add(new Option('在这条消息之后','after'));
    location.add(new Option('在这条消息之前','before'));
    location.value=staged?.input?.side || 'after';
    body.append(location);
  }
  dialog.setAttribute('aria-label',slot ? '补充'+slot.channel : '插入沟通记录');
  const where = callElement('small',(slot?.seconds ? '截图时长 '+callDuration(slot.seconds)+' · ' : '')+
    '对话位置 '+callTime(stamp)+(slot?.estimated || !slot ? '（约）':''));
  body.append(where);
  if (options.context) body.append(callElement('small',options.context));
  const preview = callElement('audio');
  preview.controls = true;
  preview.hidden = true;
  let url, file, seconds;
  const release = () => { preview.pause(); if (url) URL.revokeObjectURL(url); url=null; };
  dialog.addEventListener('close',release,{once:true});
  const when = callElement('input');
  when.type = 'datetime-local';
  when.setAttribute('aria-label','实际通话时间（北京时间）');
  const hint = callElement('small');
  const attach = callButton(stage ? '确认选用，随截图提交' : '确认上传并关联',()=>submit('link',{file}),'primary');
  const choose = callElement('input');
  choose.type = 'file'; choose.accept = mobileAudioAccept+',.md';
  choose.setAttribute('aria-label','选择录音');
  const filename = callButton('点击选择或拖入录音 / MD 转写文档',()=>choose.click(),'call-drop');
  const info = callElement('div',null,'call-form');
  info.hidden = true;
  const localIso = () => when.value && new Date(when.value+':00+08:00').toISOString();
  function check() {
    const match = callMatch(slot || {at:stamp,estimated:true},seconds,localIso());
    hint.textContent = (seconds ? '录音 '+callDuration(seconds)+' · ':'')+match.hint;
    hint.dataset.warn = String(match.warn);
  }
  function pick(fileList) {
    if (!fileList?.length) return;
    if (fileList.length !== 1) { error.textContent='请为此位置选择一个文件，多段录音可依次追加。'; return; }
    if(isTranscriptFile(fileList[0])) {
      const position=slot?.id?{id:slot.id,version:slot.version}:anchor?
        {version:0,anchor:anchor.id,side:stage?location.value:side,channel:channel.value}:{version:0};
      openSpeakerReview({id,request,signal,file:fileList[0],position:stage?null:position,
        stage:stage?review=>{
          stage({label:fileList[0].name,review,input:{...position,speakerReview:review.input}});
          dialog.close();
        }:null,onSaved:()=>{dialog.close();onDone?.();}});
      return;
    }
    try { mobileAudioExtension(fileList[0]); } catch (e) { error.textContent=e.message; return; }
    release();
    file=fileList[0]; seconds=null;
    filename.textContent=file.name;
    error.textContent='';
    when.value=fileCallDate(file.name) || callTime(stamp).replace(' ','T');
    preview.onloadedmetadata=()=>{ if(Number.isFinite(preview.duration)) { seconds=preview.duration; check(); } };
    url=URL.createObjectURL(file); preview.src=url; preview.hidden=false;
    info.hidden=false; check();
  }
  choose.onchange=()=>pick(choose.files);
  dialog.ondragover=e=>{e.preventDefault();e.stopPropagation();};
  dialog.ondrop=e=>{e.preventDefault();e.stopPropagation();if(!choose.disabled)pick(e.dataTransfer.files);};
  when.onchange=check;
  info.append(preview,callElement('small','核实实际通话时间（北京时间），可修改文件名或聊天位置提供的参考时间'),when,hint,attach);
  body.append(filename,choose,info);
  if(staged?.review && stage)body.append(callButton('继续核对 MD 发言人',()=>openSpeakerReview({
    id,request,signal,staged:staged.review,stage:review=>{
      stage({...staged,review,input:{...staged.input,speakerReview:review.input}});dialog.close();
    }})));
  if (files?.length) pick(files);
  else if (staged?.file) {pick([staged.file]);when.value=callTime(staged.occurredAt).replace(' ','T');check();}
  function submit(action, extra={}) {
    void busy(async()=>{
      const input = {action, version:slot?.version || 0,...(slot?.id ? {id:slot.id} :
        anchor ? {anchor:anchor.id,side:stage?location.value:side,channel:channel.value} : {}),...extra};
      delete input.file;
      if (action==='link' && note.value.trim()) input.note=note.value.trim();
      const occurredAt = extra.file ? localIso() : null;
      if (extra.file && !occurredAt) throw new Error('请核实通话时间');
      if (extra.file && !await pageConfirm('确认关联 '+extra.file.name+'？\n'+callTime(occurredAt)+' · '+hint.textContent,
        {okLabel:'确认关联',signal})) return;      if (stage) stage({input,file:extra.file,occurredAt,label:extra.file?.name || (extra.recordingId ? '已选已有录音' : '') ||
        ({none:'无录音',later:'稍后补录',note:'已填速记',pending:'待补录'})[action]});
      else {
        delete input.label;
        error.textContent='正在保存，请勿离开…';
        await saveCall(options,input,extra.file,occurredAt,text=>{error.textContent=text;});
        onDone?.();
      }
      dialog.close();
    });
  }
  const existing = callElement('div',null,'call-form');
  body.append(existing);
  const current = slot?.recordingIds || [];
  if(slot?.status==='failed')existing.append(callButton('重试失败的转写',()=>void busy(async()=>{
    const base='/customers/'+encodeURIComponent(id)+'/followups/transcript';
    for(const recordingId of current) {
      const row=await request(base+'?recordingId='+encodeURIComponent(recordingId),{signal});
      if(row.state!=='failed')continue;
      if(!row.canRetry)throw new Error('当前转写不可重试，请核实配置');
      await request(base,{method:'POST',json:{recordingId,version:row.version,action:'retry'},signal});
    }
    dialog.close();onDone?.();
  })));
  for (const [i,recordingId] of current.entries()) existing.append(callButton('解除第 '+(i+1)+' 段关联',async()=>{
    if (await pageConfirm('仅解除关联，原录音仍保留在客户附件中。',{okLabel:'解除关联',signal})) submit('unlink',{recordingId});
  }));
  const lookup=callButton('关联已有录音',()=>void busy(async()=>{
    const data = await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=1',{signal});
    const used=new Set((data.positions||[]).flatMap(p=>p.recordingIds));
    const matches=(data.recordings||[]).filter(r=>!used.has(r.recordingId)).map(rec=>({
      rec,...callMatch(slot||{at:stamp,estimated:true},rec.duration,rec.occurredAt)
    })).sort((a,b)=>a.score-b.score);
    // Use only this customer's authorized transcript excerpts. Topic overlap is a hint, never proof.
    const topics = ['招生','获客','预算','报名','演示','试听','课程','价格','定金','付款','合伙人','校区','老师','时间','短视频','培训','合同'];
    const relevant=topics.filter(word=>options.context?.includes(word));
    if (relevant.length) {
      await Promise.all(matches.slice(0,5).map(async item=>{
        if(item.rec.state!=='ready')return;
        try {
          const excerpt=await request('/customers/'+encodeURIComponent(id)+'/followups/transcript?recordingId='+
            encodeURIComponent(item.rec.recordingId),{signal});
          const shared=relevant.filter(word=>excerpt.lines.some(line=>line.text.includes(word)));
          if(shared.length){item.hint+=' · 话题相符：'+shared.join('、');item.score-=Math.min(20,shared.length*5);}
        }catch { /* keep time and duration matching when a transcript cannot be read */ }
      }));
      matches.sort((a,b)=>a.score-b.score);
    }
    const list=callElement('div',null,'call-form');
    for (const {rec,hint} of matches) {
      const label=callTime(rec.occurredAt)+' · '+(rec.kind==='markdown'?'MD 转写':callDuration(rec.duration));
      list.append(callButton(label+' · '+hint,async()=>{
        if(await pageConfirm('确认关联此录音？\n'+label+'\n'+hint,{okLabel:'确认关联',signal})) submit('link',{recordingId:rec.recordingId});
      }));
    }
    if (!matches.length) list.append(callElement('small','暂无未关联录音'));
    lookup.replaceWith(list);
  }));
  body.append(lookup);
  const note=callElement('textarea');
  note.maxLength=1000; note.rows=2; note.placeholder='销售速记（仅作背景，不能作为客户原话）';
  note.value=staged?.input?.note ?? slot?.note ?? '';
  body.append(note,callButton('保存速记',()=>submit('note',{note:note.value})));
  const buttons=callElement('div',null,'call-line');
  if (!current.length) buttons.append(callButton('稍后补录',()=>submit('later')),callButton('无录音',()=>submit('none')));
  if (slot?.id && slot.side !== 'at') {
    buttons.append(callButton('调整位置',()=>void busy(async()=>{
      const list=callElement('div',null,'call-form');
      body.append(list);
      let cursor='';
      const more=callButton('更早的记录',()=>void busy(load));
      async function load() {
        const data=await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=30'+(cursor ? '&cursor='+encodeURIComponent(cursor) : ''),{signal});
        for(const msg of data.messages) {
          const row=callElement('div',null,'call-line');
          row.append(callElement('small',callTime(msg.occurredAt)+' '+msg.content.slice(0,40)));
          for (const side of ['before','after']) row.append(callButton(side==='before'?'之前':'之后',()=>submit('move',{anchor:msg.id,side})));
          list.append(row);
        }
        cursor=data.nextCursor;
        if (cursor) list.append(more); else more.remove();
      }
      await load();
    })));
    if (!current.length) buttons.append(callButton('移除此占位',async()=>{
      if(await pageConfirm('确认移除这条手动记录及其速记？',{okLabel:'确认移除',signal}))submit('remove');
    }));
  }
  if(stage && staged)buttons.append(callButton('清除选择',()=>{stage(null);dialog.close();}));
  body.append(buttons);
}

export function callDraftSlot(row) {
  return {...screenshotCall(row.content),at:row.time && Number.isFinite(Date.parse(row.time)) ?
    new Date(row.time).toISOString() : row.originalTime, estimated:row.estimated,recordingIds:[]};
}

export function callRowContext(messages,slot) {
  const i=messages.findIndex(row=>row.id===slot.anchor);
  if(i<0) return '';
  const before=messages[i-(slot.side==='after'?0:1)], after=messages[i+(slot.side==='before'?0:1)];
  return [before && '前一句 · '+before.content.slice(0,80),after && '后一句 · '+after.content.slice(0,80)].filter(Boolean).join('  /  ');
}

export function batchCalls({rows,stage,signal,files}) {
  const {body,busy,dialog,error}=callDialog('批量添加录音 · 核对后随截图提交',signal);
  const options=rows.filter(r=>screenshotCall(r.content)&&!r.callDraft);
  if(!options.length){body.append(callElement('small','本批通话均已选择，请在对应气泡修改。'));return;}
  const picker=callElement('input');
  picker.type='file';picker.multiple=true;picker.accept=mobileAudioAccept;
  const list=callElement('div',null,'call-form');
  const confirm=callButton('确认选用',()=>{
    const used=new Set(), chosen=[];
    for(const {select,file,when} of pairs) {
      if (!select.value) continue;
      if (used.has(select.value)) {error.textContent='同一次通话选了多个文件，请核对后逐段追加。';return;}
      if (!when.value) {error.textContent='请核对实际通话时间';return;}
      used.add(select.value);
      chosen.push([options[Number(select.value)],{input:{action:'link'},file,label:file.name,
        occurredAt:new Date(when.value+':00+08:00').toISOString()}]);
    }
    if(!chosen.length){error.textContent='请先选择对应的通话';return;}
    for(const [row,value] of chosen)stage(row,value);
    dialog.close();
  },'primary');
  body.append(callElement('small','选择或拖入录音。按时长和文件名时间推荐，核对北京时间和上下文后确认。'),picker,list,confirm);
  let pairs=[];
  function pair(input) {
    void busy(async()=>{
      list.replaceChildren();pairs=[];
      for (const file of input) {
        mobileAudioExtension(file);
        const player=callElement('audio');
        player.controls=true;
        const url=URL.createObjectURL(file);
        dialog.addEventListener('close',()=>{player.pause();URL.revokeObjectURL(url);},{once:true});
        const ready=new Promise(resolve=>{
          player.onloadedmetadata=player.onerror=()=>resolve();
          setTimeout(resolve,2500);
        });
        player.src=url;
        await ready;
        if(!dialog.open)return;
        const time=fileCallDate(file.name);
        const seconds=Number.isFinite(player.duration)?player.duration:null;
        const ranked=options.map((row,i)=>({row,i,...callMatch(callDraftSlot(row),seconds,time&&time+':00+08:00')}))
          .sort((a,b)=>a.score-b.score);
        const select=callElement('select'),when=callElement('input');
        when.type='datetime-local';
        select.add(new Option('跳过，稍后补录',''));
        for(const {row,i,hint} of ranked) {
          const prev=rows[rows.indexOf(row)-1]?.content || '首条';
          select.add(new Option(callTime(callDraftSlot(row).at)+' · '+row.content+' · '+prev.slice(0,18)+' · '+hint,String(i)));
        }
        if (ranked.length && seconds && ranked[0].row && screenshotCall(ranked[0].row.content).seconds &&
            !ranked[0].warn && (!ranked[1] || ranked[1].score-ranked[0].score>5)) select.value=String(ranked[0].i);
        select.onchange=()=>{when.value=time || (select.value ? callTime(callDraftSlot(options[+select.value]).at).replace(' ','T'):'');};
        select.onchange();
        pairs.push({select,file,when});
        list.append(callElement('strong',file.name+' · '+callDuration(seconds)),player,select,when);
      }
    });
  }
  picker.onchange=()=>pair([...picker.files]);
  dialog.ondragover=e=>e.preventDefault();
  dialog.ondrop=e=>{e.preventDefault();pair([...e.dataTransfer.files]);};
  if(files?.length)pair(files);
}

export async function openPendingCall(slot,request,signal,onDone) {
  try {
    const id=slot.customerId;
    const messages=[];
    let cursor, current;
    do {
      const data=await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=100'+
        (cursor?'&cursor='+encodeURIComponent(cursor):''),{signal});
      current=data.positions?.find(s=>s.id===slot.id);
      if(!current) throw new Error('通话记录已变化，请刷新');
      messages.unshift(...data.messages.reverse());
      cursor=data.nextCursor;
    } while(cursor && messages.findIndex(m=>m.id===slot.anchor)<1 && !signal?.aborted);
    if(signal?.aborted)return;
    openCallEditor({request,signal,id,slot:current,context:slot.name+' · '+callRowContext(messages,current),onDone});
  } catch(e) { if(!signal?.aborted)void pageAlert(e.message || '通话记录读取失败，请重试。',{signal}); }
}

export function callPendingList({request,signal,onSelect,customerId}) {
  const {dialog,body,busy} = callDialog('待补录音',signal);
  void busy(async()=>{
    const data = await request(customerId ? '/customers/'+encodeURIComponent(customerId)+'/evidence?limit=1':'/pending-calls',{signal});
    const items = customerId ? (data.positions || []).filter(s=>['pending','later','failed'].includes(s.status))
      .map(s=>({...s,customerId,name:'当前客户'})) : data.items;
    if(!items.length) body.append(callElement('small','没有待补录音'));
    for(const slot of items) body.append(callButton(slot.name+' · '+callTime(slot.at)+' · '+slot.channel+' · '+
      (slot.seconds ? callDuration(slot.seconds)+' · ':'')+callLabel(slot),()=>{
        dialog.close();
        onSelect(slot);
      }));
  });
}
