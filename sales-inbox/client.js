(() => {
const bundle = {
  id: 'dsh-sales-inbox',
  factory(require, options) {
    const teamMode = options?.team === true;
    const teamApi = '/sales/team-api/';
    function checkSession(response) {
      if (teamMode && response.status === 401) options.onSessionExpired();
      if (teamMode && response.status === 409) void response.clone().json().then(data => {
        if (data.code === 'WECOM_BINDING_REQUIRED') window.dispatchEvent(new Event('sales-binding-required'));
      }, () => undefined);
    }
    const { createElement: h, Fragment, useEffect, useRef, useState } = require('react');
    const mine = 'sales-mine';
// Shared by the desktop and H5 clients. A refreshed URL must refer to the
// exact same customer, media kind and resource. The server reauthorizes each read.
function customerMediaTarget(value, customerId, origin) {
  if (typeof value !== 'string' || !value || !origin) return null;
  let url;
  try { url = new URL(value,origin); } catch { return null; }
  const path = /^\/sales\/m-api\/customers\/([A-Za-z0-9_.-]{1,128})\/(recording|screenshot)-media$/.exec(url.pathname);
  if (!path || url.origin !== origin || url.username || url.password || (customerId && customerId !== path[1])) return null;
  const key = path[2] === 'recording' ? 'recordingId' : 'ref';
  const refs = url.searchParams.getAll(key);
  if (refs.length !== 1 || !refs[0]) return null;
  return { path:url.pathname + url.search, id:path[1], kind:path[2], ref:refs[0] };
}
function transcriptPath(customerId,recordingId,cursor) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/followups/transcript';
  if (!recordingId) return path;
  const query = new URLSearchParams({ recordingId });
  if (cursor?.version != null) query.set('version',cursor.version);
  if (cursor?.offset != null) query.set('offset',cursor.offset);
  return path + '?' + query;
}

function transcriptNotice(data) {
  if (data.state === 'ready') return '自动转写可能有误，请核对说话人和实际通话时间。';
  if (!data.asrConfigured) return '当前未启用转写，可继续播放录音或填写内部记录。';
  if (data.state === 'failed') return '转写失败，原录音仍保留。';
  return '录音已入档，转写完成后会更新。';
}

function transcriptPlans(items, recording, index) {
  const key = 'recording:' + recording.recordingId + ':' + index;
  return (items || []).filter(item => item.sourceId === key && item.sourceVersion === recording.version &&
    !item.readOnly && !item.holdCode && ['review','open'].includes(item.state));
}

function transcriptPosition(page, seconds) {
  const current = page.lines[0]?.index ?? 0;
  if (!Number.isFinite(seconds) || seconds < 0) return { offset:current, index:null };
  const starts = page.pageStarts;
  let offset = current;
  if (starts?.length && Number.isInteger(page.pageSize) && page.pageSize > 0) {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (Number.isFinite(starts[mid]) && starts[mid] <= seconds) lo = mid;
      else hi = mid;
    }
    offset = lo * page.pageSize;
  }
  if (offset === current) {
    for (let i = page.lines.length - 1; i >= 0; i--) {
      const item = page.lines[i];
      if (Number.isFinite(item.startSec) && item.startSec <= seconds &&
          (!Number.isFinite(item.endSec) || seconds < item.endSec)) return { offset, index:item.index };
    }
  }
  return { offset, index:null };
}

async function readSessionMedia(value, { customerId, request, load, signal, origin = window.location.origin }) {
  const target = customerMediaTarget(value,customerId,origin);
  if (!target) throw Object.assign(new Error('媒体地址与当前客户不匹配。'), {code:'MEDIA_PATH_INVALID'});
  try { return await load(target.path); }
  catch (error) {
    if (error.code !== 'MEDIA_LINK_INVALID' || signal?.aborted) throw error;
    if (target.kind === 'screenshot' && target.ref.startsWith('pending:')) {
      const result = await request('/customers/' + target.id + '/screenshots/pending', { signal });
      for (const draft of result.items || []) {
        if (draft.status !== 'pending_confirmation' || !draft.sameBinding) continue;
        for (const url of draft.originalUrls || []) {
          const fresh = customerMediaTarget(url, target.id, origin);
          if (fresh?.kind === target.kind && fresh.ref === target.ref && fresh.path !== target.path && !signal?.aborted) {
            return load(fresh.path);
          }
        }
      }
      throw error;
    }
    let cursor;
    for (let n = 0; n < 4; n++) {
      const query = new URLSearchParams({limit:'30'});
      if (cursor) query.set('cursor', cursor);
      const page = await request('/customers/' + target.id + '/evidence?' + query, { signal });
      if (signal?.aborted) throw error;
      const urls = target.kind === 'recording' ? page.recordings?.map(row => row.mediaUrl) :
        page.messages?.map(row => row.imageUrl);
      for (const text of urls || []) {
        const fresh = customerMediaTarget(text,target.id,origin);
        if (fresh?.kind === target.kind && fresh.ref === target.ref && fresh.path !== target.path) return load(fresh.path);
      }
      cursor = page.nextCursor;
      if (!cursor || target.kind === 'recording') break;
    }
    throw error;
  }
}

// 只匹配独立的系统通话气泡，聊天中提到打电话不算。
function screenshotCall(text) {
  const value = String(text ?? '').replace(/[\s\u200b]/gu, '').replaceAll('：', ':');
  const match = /^(?:\[?(?:微信|企微)?(语音通话|视频通话|通话时长|通话)\]?)(?:通话时长|时长)?[:，,]?((?:\d{1,2}:)?\d{1,3}:[0-5]\d|\d+分\d{1,2}秒|\d+秒)?$/.exec(value);
  if (!match || (!match[2] && !['语音通话', '视频通话'].includes(match[1]))) return null;
  const seconds = match[2]?.match(/\d+/g).reduce((sum, part) => sum * 60 + Number(part), 0);
  if (seconds === 0 || (seconds != null && (!Number.isSafeInteger(seconds) || seconds > 86400))) return null;
  return { channel: match[1] === '视频通话' ? '视频通话' : '语音通话', seconds: seconds ?? null };
}

function transcriptionLabel(state) {
  return ({ queued:'等待转写', running:'转写中', failed:'转写失败', ready:'查看转写' })[state] || '录音详情';
}
// 页内确认、提示和输入弹层，电脑端与手机端共用。企微和内嵌窗口会拦掉浏览器自带弹窗，因此不再使用。
function pageDialog(message, { title = '', input = false, notice = false, value = '', maxLength = 0,
  okLabel = '', cancelLabel = '取消', signal } = {}) {
  const dismissed = input ? null : false;
  if (signal?.aborted) return Promise.resolve(dismissed);
  return new Promise(resolve => {
    const make = (tag, text, cls) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      if (cls) node.className = cls;
      return node;
    };
    const dialog = make('dialog', null, 'page-dialog');
    dialog.setAttribute('aria-label', title || (notice ? '提示' : input ? '请填写' : '请确认'));
    dialog.append(make('style', pageDialogStyles()));
    if (title) dialog.append(make('strong', title, 'pd-title'));
    dialog.append(make('p', message, 'pd-text'));
    let done = false;
    const finish = result => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', leave);
      if (dialog.open) dialog.close?.();
      dialog.remove();
      resolve(result);
    };
    const leave = () => finish(dismissed);
    let field = null, problem = null;
    const accept = () => {
      if (!input) return finish(true);
      const text = field.value.trim();
      if (!text) {
        problem.textContent = '内容不能为空';
        field.focus();
        return;
      }
      finish(text);
    };
    if (input) {
      field = make('input', null, 'pd-input');
      field.type = 'text';
      field.value = value;
      if (maxLength) field.maxLength = maxLength;
      field.setAttribute('aria-label', message);
      field.onkeydown = event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        accept();
      };
      problem = make('small', null, 'pd-problem');
      problem.setAttribute('role', 'alert');
      dialog.append(field, problem);
    }
    const choice = (label, run, cls) => {
      const node = make('button', label, cls);
      node.type = 'button';
      node.onclick = event => { event?.stopPropagation?.(); run(); };
      return node;
    };
    const actions = make('div', null, 'pd-actions');
    const ok = choice(okLabel || (notice ? '知道了' : '确定'), accept, 'pd-ok');
    if (!notice) actions.append(choice(cancelLabel, leave, 'pd-cancel'));
    actions.append(ok);
    dialog.append(actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
    dialog.addEventListener('close', leave);
    signal?.addEventListener('abort', leave, { once: true });
    (document.querySelector('.sales-native') || document.body).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    (field || ok).focus();
  });
}

function pageConfirm(message, options) {
  return pageDialog(message, options);
}

function pageAlert(message, options) {
  return pageDialog(message, { ...options, notice: true });
}

function pagePrompt(message, value, options) {
  return pageDialog(message, { ...options, input: true, value });
}

function pageDialogStyles() {
  return `
dialog.page-dialog{box-sizing:border-box;width:min(400px,calc(100vw - 40px));max-height:85dvh;margin:auto;padding:18px;overflow:auto;
  border:1px solid var(--line-strong,#d5dae3);border-radius:14px;background:var(--bg,#fff);color:var(--ink,#111318);
  box-shadow:0 20px 56px rgba(17,19,24,.18);font:14px/1.65 var(--font,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif)}
dialog.page-dialog::backdrop{background:rgba(17,19,24,.32)}
.page-dialog .pd-title{display:block;margin:0 0 8px;font-size:15px;font-weight:600}
.page-dialog .pd-text{margin:0 0 14px;color:inherit;font-size:14px;white-space:pre-line;overflow-wrap:anywhere}
.page-dialog .pd-input{box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:1px solid var(--line-strong,#d5dae3);border-radius:8px;
  background:var(--bg,#fff);color:inherit;font:inherit;font-size:16px}
.page-dialog .pd-problem{display:block;min-height:20px;margin-bottom:6px;color:var(--red,#e5484d);font-size:12px}
.page-dialog .pd-actions{display:flex;justify-content:flex-end;gap:8px}
.page-dialog .pd-actions button{min-height:36px;padding:0 14px;border:1px solid var(--line-strong,#d5dae3);border-radius:8px;
  background:var(--bg,#fff);color:inherit;font:inherit;font-size:13px;cursor:pointer}
.page-dialog .pd-actions .pd-ok{border-color:var(--cta-bg,#111318);background:var(--cta-bg,#111318);color:var(--cta-fg,#fff)}
@media(pointer:coarse){.page-dialog .pd-actions button{min-height:42px}}
`;
}
// Shared by the PC workbench, H5 and WeCom. No markdown is rendered as HTML.
// The layout follows the screenshot review: notice, legend, chat bubbles on a grey well, actions at the foot.

function isTranscriptFile(file) { return /\.md$/i.test(file?.name || ''); }

function packSpeakers(lines) {
  const choices=[], byKey=new Map();
  const indices=lines.map(line=>{
    const row=[line.name,line.side,line.scene,!!line.primary,line.job || ''];
    const key=JSON.stringify(row);
    if(!byKey.has(key)){byKey.set(key,choices.length);choices.push(row);}
    return byKey.get(key);
  });
  return {choices,indices};
}

function openSpeakerReview({id,request,signal,file,recordingId,onSaved,position,stage,listen,initialIndex,staged}) {
  if(signal?.aborted)return;
  const path='/customers/'+encodeURIComponent(id)+'/speaker-review';
  const sides=['我方','客户方','第三方','待确认'];
  const scenes=['客户沟通','内部复盘','无关内容'];
  const sideKey={'我方':'out','客户方':'in','第三方':'third','待确认':'unknown'};
  const sceneKey={'客户沟通':'talk','内部复盘':'review','无关内容':'other'};
  const rawLabel=name=>/^(?:发言人|说话人|speaker)\s*\d+$/i.test(String(name||'').trim());
  const initial=name=>rawLabel(name) ? String(name).trim().match(/\d+$/)[0] : String(name||'?').trim().slice(0,1) || '?';
  function el(tag,text,cls) {
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  }
  function button(label,run,cls='sp-btn') {
    const node=el('button',label,cls);
    node.type='button';
    node.onclick=e=>{e?.stopPropagation?.();run(e);};
    return node;
  }
  function field(label,control) {
    const node=el('label',null,'sp-field');
    node.append(el('span',label),control);
    return node;
  }
  const dialog=el('dialog',null,'sp-review');
  dialog.setAttribute('aria-label','核对发言人');
  const head=el('div',null,'sp-head');
  const title=el('strong','核对发言人','sp-title');
  const close=button('✕',closeReview,'sp-close');
  close.setAttribute('aria-label','关闭');
  head.append(title,close);
  const scroll=el('div',null,'sp-scroll');
  // The editor stays docked above the foot, so reading or paging the conversation never discards it.
  const panel=el('section',null,'sp-panel');
  panel.setAttribute('aria-label','修改发言人或场景');
  panel.hidden=true;
  const pickBar=el('div',null,'sp-pickbar');
  pickBar.hidden=true;
  const foot=el('div',null,'sp-foot');
  const status=el('div',null,'sp-status');
  const error=el('small',null,'sp-alert');
  error.setAttribute('role','alert');
  const pending=button('先点修改面板里的「应用」或「取消」，才能保存 · 回到修改处',()=>{
    panel.scrollIntoView?.({block:'nearest'});
    panel.querySelector('input,select,button')?.focus();
  },'sp-link');
  pending.hidden=true;
  const resolve=button('载入最新版本并保留我的修改',()=>void reload(),'sp-link');
  resolve.hidden=true;
  status.append(error,pending,resolve);
  const actions=el('div',null,'sp-actions');
  const summary=el('small',null,'sp-summary');
  const undo=button('撤销',()=>undoLast(),'sp-btn');
  undo.hidden=true;
  const save=button(stage?'确认并随截图提交 →':recordingId?'保存核对结果 →':'确认并入档 →',()=>void submit(),'sp-btn sp-primary');
  save.disabled=true;
  actions.append(summary,undo,save);
  foot.append(status,actions);
  dialog.append(el('style',spReviewStyles()),head,scroll,panel,pickBar,foot);
  (document.querySelector('.sales-native')||document.body).append(dialog);
  const controller=new AbortController();
  const leave=()=>dialog.close();
  signal?.addEventListener('abort',leave,{once:true});
  dialog.addEventListener('close',()=>{
    signal?.removeEventListener('abort',leave);
    controller.abort();
    dialog.remove();
  },{once:true});
  // Esc goes through the same check as the close button; nothing is saved until confirm.
  dialog.addEventListener('cancel',e=>{e.preventDefault();closeReview();});
  dialog.showModal();
  const api=(json)=>request(path,{method:'POST',json,signal:controller.signal,timeoutMs:75000});
  const picked=new Set();
  const history=[];
  const size=60;
  let preview,lines,source,when,oddCursor=0,filter='',page=0,selectedRow=null,target=null,edit=null,draft=null,timeEdited=false;
  const atValue=iso=>new Date(Date.parse(iso)+28800000).toISOString().slice(0,16);
  const fields=({name,side,job,primary,scene,suspect,reason})=>({name,side,job,primary,scene,suspect,reason});
  const unsaved=()=>history.length>0||timeEdited||!!draft?.dirty();
  // One question at a time: Esc or a second tap while a question is open never stacks another dialog.
  let asking=false;
  async function ask(message,okLabel){
    if(asking)return false;
    asking=true;
    try{return await pageConfirm(message,{okLabel,signal:controller.signal});}
    finally{asking=false;}
  }
  async function closeReview(){
    if(close.disabled)return;
    if(unsaved() && !await ask('本次核对还没有提交，关闭后所有修改都会丢失。确定关闭吗？','放弃并关闭'))return;
    dialog.close();
  }
  // Nothing typed: callers continue in the same tick.
  const editorDirty=()=>!!draft?.dirty();
  const leaveEditor=()=>ask('下方的修改还没有应用，继续会丢掉这次修改。确定继续吗？','放弃修改');
  function remember(){history.push(lines.map(fields));}
  function undoLast(){
    const last=history.pop();
    if(!last)return;
    lines.forEach((row,i)=>Object.assign(row,last[i]));
    renderList();
  }
  function waiting(){
    const started=Date.now();
    const text=el('p',null,'sp-state-title');
    const tick=()=>{text.textContent='正在分析发言人和谈单分界… 已等待 '+Math.round((Date.now()-started)/1000)+' 秒';};
    tick();
    const timer=setInterval(tick,1000);
    controller.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
    const box=el('div',null,'sp-state');
    box.append(text,el('small','材料越长越慢，通常不超过 1 分钟。'),button('取消',()=>dialog.close()));
    scroll.replaceChildren(box);
    return ()=>clearInterval(timer);
  }
  async function load(){
    const stop=waiting();
    try{
      if(file && (!isTranscriptFile(file)||!file.size||file.size>1024*1024))
        throw Object.assign(Error('请选择不超过 1 MB 的 UTF-8 转写 MD 文档。'),{code:'TRANSCRIPT_FORMAT'});
      source=staged?.source || (file ? {markdown:await file.text()} : {recordingId});
      preview=staged?.preview || await api({action:'preview',...source});
      if(controller.signal.aborted)return;
      if(preview.recordingId)source={recordingId:preview.recordingId};
      lines=(staged?.lines || preview.lines).map(row=>({...row}));
      when=el('input');
      when.type='datetime-local';
      when.setAttribute('aria-label','沟通开始时间（北京时间）');
      when.value=staged?.when || (preview.occurredAt?atValue(preview.occurredAt):'');
      when.oninput=()=>{
        timeEdited=true;
        if(when.hasAttribute('aria-invalid')){when.removeAttribute('aria-invalid');error.textContent='';}
      };
      if (initialIndex!=null && lines[initialIndex]){
        page=Math.floor(initialIndex/size);selectedRow=target=initialIndex;edit={kind:'person',index:initialIndex};
      }
      render();
      if(target!=null)reveal(target);
    }catch(e){
      if(controller.signal.aborted)return;
      // A bad file stays bad; network, timeout and server hiccups can be retried in place.
      const box=el('div',null,'sp-state');
      box.append(el('p',e.message || '读取转写失败，请重试','sp-state-title sp-alert'));
      if(e.code!=='TRANSCRIPT_FORMAT')box.append(button('重试',()=>void load(),'sp-btn sp-primary'));
      box.append(button('关闭',()=>dialog.close()));
      scroll.replaceChildren(box);
    }finally{stop();}
  }
  // Consecutive turns with one scene form a section; a customer-talk section without any customer voice is suspicious.
  function sections(){
    const out=[];
    lines.forEach((row,i)=>{
      const last=out.at(-1);
      if(last && last.scene===row.scene){last.end=i;last.customer||=row.side==='客户方';}
      else out.push({start:i,end:i,scene:row.scene,customer:row.side==='客户方'});
    });
    for(const part of out)part.warn=out.length>1 && part.scene==='客户沟通' && !part.customer;
    return out;
  }
  const sectionOf=i=>sections().find(part=>i>=part.start&&i<=part.end);
  const span=part=>part.start===part.end?'第 '+(part.start+1)+' 段':'第 '+(part.start+1)+'–'+(part.end+1)+' 段';
  function groups(){
    const byLabel=new Map();
    lines.forEach((row,i)=>{
      const group=byLabel.get(row.label) || byLabel.set(row.label,{label:row.label,first:i,rows:[]}).get(row.label);
      group.rows.push(row);
    });
    const order=['客户方','我方','第三方','待确认'];
    return [...byLabel.values()].map(group=>{
      const names=[...new Set(group.rows.map(row=>row.name))];
      const lead=group.rows[0];
      return {...group,lead,names,side:group.rows.every(row=>row.side===lead.side)?lead.side:'待确认'};
    }).sort((a,b)=>order.indexOf(a.side)-order.indexOf(b.side) || b.rows.length-a.rows.length);
  }
  function reveal(n){
    target=n;
    const node=scroll.querySelector('[data-index="'+n+'"]');
    node?.scrollIntoView?.({block:'center'});
    setTimeout(()=>{if(target===n){target=null;node?.removeAttribute?.('data-target');}},1600);
  }
  function go(n,mode=''){
    filter=mode;selectedRow=null;
    const keys=visible();
    page=Math.max(0,Math.floor(Math.max(0,keys.indexOf(n))/size));
    target=n;renderList();reveal(n);
  }
  function visible(){
    return lines.flatMap((row,i)=>!filter||(filter==='?'?row.suspect:row.label===filter)?[i]:[]);
  }
  function render(){renderList();renderPanel();}
  function renderList(){
    const top=scroll.scrollTop;
    const parts=sections();
    title.textContent='核对发言人 · '+lines.length+' 段 · '+groups().length+' 位发言人';
    scroll.replaceChildren(...[noticeNode(parts),peopleNode(),legendNode(),rowsNode()].filter(Boolean));
    pickBar.hidden=!picked.size;
    pickBar.replaceChildren();
    if(picked.size){
      const first=Math.min(...picked);
      pickBar.append(el('b','已选 '+picked.size+' 段'),button('改发言人',()=>openPerson(first)),
        button('改场景',()=>openScene(first)),button('清空',()=>{picked.clear();renderList();draft?.sync();}));
    }
    const counted=lines.filter(row=>row.scene==='客户沟通').length;
    summary.textContent='进入客户分析 '+counted+' 段 · 不进入 '+(lines.length-counted)+' 段';
    undo.hidden=!history.length;
    save.disabled=!!edit;
    pending.hidden=!edit;
    scroll.scrollTop=top;
  }
  // Only what needs action: which document, when it happened, and what still looks wrong.
  function noticeNode(parts){
    const box=el('div',null,'sp-notice');
    const flagged=lines.flatMap((row,i)=>row.suspect?[i]:[]);
    const odd=parts.filter(part=>part.warn);
    // The warning pills sit at the right end of the last header row instead of taking a row of their own.
    let host=null;
    if(preview.document){
      const doc=el('div',null,'sp-doc');
      doc.append(el('b',preview.title||file?.name||'MD 转写'),el('small','仅作背景','sp-tag'));
      box.append(doc);host=doc;
      if(!source.recordingId){
        const row=el('div',null,'sp-when');
        const label=el('label');
        label.append(el('span','沟通时间'),when);
        row.append(label);
        box.append(row);host=row;
      }
    }
    const notes=[];
    if(preview.mode==='rules')notes.push(el('small','未获得 AI 结果，已按原始标签分组','sp-alert'));
    else if(preview.mode==='confirmed')notes.push(el('small',preview.duplicate?'该文档已入档，可继续修正':'已载入上次的核对结果','sp-muted'));
    if(flagged.length||odd.length){
      const warns=el('div',null,'sp-warns');
      if(flagged.length)warns.append(button(flagged.length+' 段归属存疑',()=>go(flagged[0],'?'),'sp-warn-pill'));
      if(odd.length){
        // Each click moves to the next customer-talk section that has no customer voice in it.
        const pill=button(odd.length+' 处客户沟通无客户发言',()=>go(odd[oddCursor++%odd.length].start),'sp-warn-pill');
        pill.title='可能是复盘里的引用，点击依次查看';
        warns.append(pill);
      }
      if(host){host.className+=' sp-row';host.append(warns);}
      else box.append(warns);
    }
    box.append(...notes);
    return box.children.length?box:null;
  }
  function avatarOf(side,name,cls){
    const node=el('span',initial(name),cls);
    node.dataset.side=sideKey[side];
    return node;
  }
  function peopleNode(){
    const box=el('div',null,'sp-block');
    const chips=el('div',null,'sp-chips');
    for(const group of groups()){
      const chip=button('',()=>openPerson(group.first,true),'sp-chip');
      chip.dataset.side=sideKey[group.side];
      if(edit?.group && lines[edit.index]?.label===group.label)chip.dataset.on='1';
      const name=group.names.length===1?group.names[0]:group.names[0]+' 等 '+group.names.length+' 人';
      const text=el('span',null,'sp-chip-text');
      text.append(el('b',name),el('small',[group.side,group.lead.job,group.rows.length+' 段'].filter(Boolean).join(' · ')));
      chip.append(avatarOf(group.side,name,'sp-dot'),text);
      chip.setAttribute('aria-label','修改 '+name+' 的全部发言');
      chips.append(chip);
    }
    box.append(chips);
    return box;
  }
  function legendNode(){
    const box=el('div',null,'sp-legend');
    const keys=el('span');
    for(const side of ['客户方','我方','第三方']){
      const key=el('i',null,'sp-key');key.dataset.side=sideKey[side];
      keys.append(key,side);
    }
    box.append(keys,el('span','点头像改发言人 · 点气泡看操作'));
    return box;
  }
  function rowsNode(){
    const list=el('ol',null,'sp-rows');
    const keys=visible();
    const pages=Math.max(1,Math.ceil(keys.length/size));
    page=Math.min(page,pages-1);
    const nav=()=>{
      const bar=el('li',null,'sp-nav');
      if(filter)bar.append(el('b',filter==='?'?'只看存疑':'只看「'+filter+'」'),button('查看全部',()=>go(keys[page*size]??0),'sp-small'));
      if(page>0)bar.append(button('上一页',()=>{page--;selectedRow=null;renderList();scroll.querySelector('.sp-rows')?.scrollIntoView?.({block:'start'});},'sp-small'));
      bar.append(el('small','第 '+(page+1)+' / '+pages+' 页 · 共 '+keys.length+' 段'));
      if(page<pages-1)bar.append(button('下一页',()=>{page++;selectedRow=null;renderList();scroll.querySelector('.sp-rows')?.scrollIntoView?.({block:'start'});},'sp-small'));
      return bar;
    };
    const shown=keys.slice(page*size,(page+1)*size);
    if(pages>1||filter)list.append(nav());
    let scene=null;
    for(const i of shown){
      if(lines[i].scene!==scene){list.append(separator(i));scene=lines[i].scene;}
      list.append(rowNode(i));
    }
    if(!shown.length)list.append(el('li','没有符合条件的发言','sp-empty'));
    if(pages>1)list.append(nav());
    return list;
  }
  function separator(i){
    const part=sectionOf(i);
    const item=el('li',null,'sp-sep');
    item.dataset.scene=sceneKey[part.scene];
    if(part.warn)item.dataset.warn='1';
    const label=span(part)+' · '+part.scene+(part.scene==='客户沟通'?' · 进入客户分析':' · 不进入客户分析')+(part.warn?' · 没有客户发言':'');
    const node=button(label,()=>openScene(i),'sp-sep-btn');
    node.setAttribute('aria-label',label+'，点击调整场景');
    item.append(node);
    return item;
  }
  function rowNode(i){
    const row=lines[i];
    const side=sideKey[row.side] || 'unknown';
    const item=el('li',null,'sp-row');
    item.dataset.index=String(i);
    item.dataset.side=side;
    if(row.scene!=='客户沟通')item.dataset.excluded='1';
    if(selectedRow===i)item.dataset.selected='1';
    if(picked.has(i))item.dataset.picked='1';
    if(target===i)item.dataset.target='1';
    item.onclick=()=>{
      if(picked.size){toggle(i);return;}
      selectedRow=selectedRow===i?null:i;renderList();
    };
    const body=el('div',null,'sp-body');
    const meta=el('div',null,'sp-meta');
    meta.append(el('b',row.name));
    if(row.job)meta.append(el('span',row.job));
    meta.append(el('span','#'+(i+1)));
    if(Number.isFinite(row.startSec))meta.append(el('span',clock(row.startSec)));
    if(row.primary)meta.append(el('small','客户本人','sp-tag sp-ok'));
    if(row.suspect)meta.append(el('small','归属存疑','sp-tag sp-warn'));
    if(side==='unknown')meta.append(el('small','没认出是谁说的','sp-tag sp-warn'));
    if(picked.has(i))meta.append(el('small','已选','sp-tag sp-on'));
    const bubble=el('div',row.text,'sp-bubble');
    body.append(meta,bubble);
    if(side==='unknown'){
      const pick=el('div',null,'sp-pick');
      const quick=(value)=>()=>{remember();Object.assign(row,{side:value,suspect:false,reason:'已人工调整'});renderList();};
      pick.append(button('← 客户方',quick('客户方'),'sp-pill'),button('我方 →',quick('我方'),'sp-pill sp-pill-out'),
        button('其他…',()=>openPerson(i),'sp-pill'));
      body.append(pick);
    }
    if(selectedRow===i && !picked.size){
      const tools=el('div',null,'sp-tools');
      tools.append(button('改发言人',()=>openPerson(i),'sp-small'),button('从这里改场景',()=>openScene(i),'sp-small'),
        button('多选',()=>toggle(i),'sp-small'));
      if(listen && Number.isFinite(row.startSec))tools.append(button('回听',()=>listen(row.startSec),'sp-small'));
      body.append(tools);
    }
    if(side!=='unknown'){
      const avatar=button(initial(row.name),()=>openPerson(i),'sp-avatar');
      avatar.dataset.side=side;
      avatar.setAttribute('aria-label','修改第 '+(i+1)+' 段的发言人');
      item.append(avatar);
    }
    item.append(body);
    return item;
  }
  const clock=sec=>Math.floor(sec/60)+':'+String(Math.floor(sec%60)).padStart(2,'0');
  function toggle(i){
    if(picked.has(i))picked.delete(i);else picked.add(i);
    selectedRow=null;renderList();draft?.sync();
  }
  // Reopening the form that is already docked keeps what was typed; switching to another one asks first.
  async function openPerson(i,group=false){
    if(edit?.kind==='person'&&edit.index===i&&!!edit.group===group)return void panel.querySelector('input')?.focus();
    if(editorDirty() && !await leaveEditor())return;
    edit={kind:'person',index:i,group};selectedRow=group?null:i;render();
    if(!group)scroll.querySelector('[data-index="'+i+'"]')?.scrollIntoView?.({block:'nearest'});
    panel.querySelector('input')?.focus();
  }
  async function openScene(i){
    if(edit?.kind==='scene'&&edit.index===i)return void panel.querySelector('button')?.focus();
    if(editorDirty() && !await leaveEditor())return;
    edit={kind:'scene',index:i};selectedRow=i;render();
    scroll.querySelector('[data-index="'+i+'"]')?.scrollIntoView?.({block:'nearest'});
  }
  function closePanel(){edit=null;draft=null;render();}
  function applyButton(){
    const node=el('button','应用','sp-btn sp-primary');
    node.type='submit';
    return node;
  }
  function segmented(values,value,onPick,label){
    const box=el('div',null,'sp-seg');
    box.setAttribute('role','radiogroup');
    box.setAttribute('aria-label',label);
    const nodes=values.map(v=>{
      const node=button(v,()=>{for(const n of nodes)n.removeAttribute('data-on');node.dataset.on='1';onPick(v);},'sp-seg-btn');
      node.setAttribute('role','radio');
      if(v===value)node.dataset.on='1';
      return node;
    });
    box.append(...nodes);
    return box;
  }
  function rangeSelect(options,initialIndex){
    const node=el('select');
    node.setAttribute('aria-label','应用到');
    for(const text of options)node.add(new Option(text,text));
    node.selectedIndex=Math.min(initialIndex,options.length-1);
    return node;
  }
  function syncPicked(range,base){
    const option=range.options[base];
    if(picked.size){
      if(option)option.text='已选的 '+picked.size+' 段';
      else range.add(new Option('已选的 '+picked.size+' 段'));
    }else if(option){
      if(range.selectedIndex===base)range.selectedIndex=0;
      option.remove();
    }
  }
  function renderPanel(){
    draft=null;
    panel.replaceChildren();
    panel.hidden=!edit;
    if(edit)panel.append(edit.kind==='scene'?sceneForm():personForm());
  }
  function personForm(){
    const i=edit.index,line=lines[i];
    const count=lines.filter(row=>row.label===line.label).length;
    const form=el('form',null,'sp-form');
    const top=el('div',null,'sp-form-head');
    top.append(el('b',edit.group?'修改「'+line.name+'」的全部发言':'修改第 '+(i+1)+' 段的发言人'),button('取消',closePanel,'sp-btn'),applyButton());
    form.append(top,el('small',(line.reason==='已人工调整'?'已人工调整':'AI 判断：'+(line.reason||'无'))+' · 原标签「'+line.label+'」共 '+count+' 段','sp-muted'));
    let side=line.side;
    const name=el('input');name.value=line.name;name.maxLength=80;name.required=true;name.placeholder='例如：王老师';
    const job=el('input');job.value=line.job || '';job.maxLength=30;job.placeholder='选填，例如：机构负责人';
    const primary=el('input');primary.type='checkbox';primary.checked=!!line.primary;
    const primaryLabel=el('label',null,'sp-check');primaryLabel.append(primary,' 已确认是客户本人（可作评级原话）');
    // Documents never count as customer quotes, so the switch only exists for recordings.
    const adjust=()=>{primaryLabel.hidden=preview.document||side!=='客户方';if(primaryLabel.hidden)primary.checked=false;};
    const sideBox=segmented(sides,side,value=>{side=value;adjust();},'所属方');
    const quick=el('div',null,'sp-chips sp-quick');
    const known=new Map();
    for(const p of [...lines,...(preview.contacts || [])])
      if(p.name && p.side!=='待确认' && !rawLabel(p.name) && !known.has(p.name))known.set(p.name,p);
    for(const [key,p] of known){
      const chip=button('',()=>{
        name.value=key;job.value=p.job||'';side=p.side;
        for(const n of sideBox.children){if(n.textContent===side)n.dataset.on='1';else n.removeAttribute('data-on');}
        primary.checked=!!p.primary;adjust();
      },'sp-chip sp-chip-sm');
      chip.dataset.side=sideKey[p.side];
      if(key===line.name)chip.dataset.on='1';
      chip.append(avatarOf(p.side,key,'sp-dot'),el('b',key),el('small',p.side));
      quick.append(chip);
    }
    adjust();
    const options=['仅这一段','原标签「'+line.label+'」的全部 '+count+' 段','从这段往后的「'+line.label+'」'];
    const range=rangeSelect(options,edit.group?1:picked.size?3:0);
    syncPicked(range,3);
    if(picked.size&&!edit.group)range.selectedIndex=3;
    if(known.size)form.append(field('选已有人员',quick));
    const pair=el('div',null,'sp-pair');
    pair.append(field('姓名',name),field('身份或职务',job));
    form.append(pair,field('所属方',sideBox),primaryLabel,field('应用到',range));
    if(edit.group)form.append(button('只看「'+line.label+'」的发言',async()=>{if(editorDirty() && !await leaveEditor())return;edit=null;draft=null;renderPanel();go(i,line.label);},'sp-link sp-link-blue'));
    const snapshot=()=>JSON.stringify([name.value.trim(),side,job.value.trim(),primary.checked]);
    const start=snapshot();
    draft={dirty:()=>snapshot()!==start,sync:()=>syncPicked(range,3)};
    form.onsubmit=e=>{
      e.preventDefault();
      if(!name.value.trim()){name.focus();return;}
      const mode=range.selectedIndex;
      remember();
      for(const [j,row] of lines.entries()){
        const update=mode===0?j===i:mode===3?picked.has(j):line.label===row.label&&(mode===1||j>=i);
        if(update)Object.assign(row,{name:name.value.trim(),side,job:job.value.trim(),primary:primary.checked,
          suspect:false,reason:'已人工调整'});
      }
      if(mode===3)picked.clear();
      closePanel();
    };
    return form;
  }
  function sceneForm(){
    const i=edit.index,row=lines[i],part=sectionOf(i);
    const form=el('form',null,'sp-form');
    const top=el('div',null,'sp-form-head');
    top.append(el('b','从第 '+(i+1)+' 段起调整场景'),button('取消',closePanel,'sp-btn'),applyButton());
    form.append(top,el('small','当前：'+span(part)+'是「'+part.scene+'」。只有客户沟通会进入客户分析。','sp-muted'));
    let scene=row.scene;
    const options=['从这段到本节结束（到第 '+(part.end+1)+' 段）','只改这一段'];
    const range=rangeSelect(options,picked.size?2:0);
    syncPicked(range,2);
    if(picked.size)range.selectedIndex=2;
    form.append(field('改为',segmented(scenes,scene,value=>{scene=value;},'场景')),field('应用到',range));
    draft={dirty:()=>scene!==row.scene,sync:()=>syncPicked(range,2)};
    form.onsubmit=e=>{
      e.preventDefault();
      const mode=range.selectedIndex;
      remember();
      for(const [j,line] of lines.entries()){
        const update=mode===0?j>=i&&j<=part.end:mode===1?j===i:picked.has(j);
        if(update)line.scene=scene;
      }
      if(mode===2)picked.clear();
      closePanel();
    };
    return form;
  }
  // The time field sits at the top of a long list: bring it into view when it blocks saving.
  function timeIssue(){
    if(source.recordingId)return '';
    const at=when.value?Date.parse(when.value+':00+08:00'):NaN;
    return !when.value?'请先填写沟通开始时间':!Number.isFinite(at)?'沟通开始时间无法识别，请重新选择':
      at>Date.now()+120000?'沟通开始时间不能晚于现在':'';
  }
  async function submit(){
    if(save.disabled || !preview)return;
    error.textContent='';resolve.hidden=true;
    const issue=timeIssue();
    if(issue){
      error.textContent=issue;
      when.setAttribute('aria-invalid','true');
      when.scrollIntoView?.({block:'center'});
      when.focus();
      return;
    }
    const input={...source,action:'confirm',version:preview.version,token:preview.token,...packSpeakers(lines),
      ...(!source.recordingId && {occurredAt:new Date(when.value+':00+08:00').toISOString()}),
      ...(position && {position})};
    save.disabled=close.disabled=true;scroll.inert=true;
    try{
      if(stage)stage({source,preview,lines,when:when.value,input});
      else {
        const receipt=await api(input);
        if(!controller.signal.aborted)onSaved?.(receipt);
      }
      dialog.close();
    }catch(e){
      if(e.code==='TRANSCRIPT_CHANGED'){
        error.textContent='材料刚被更新，这次没有保存。你的修改还在，可以载入最新版本后继续提交。';
        resolve.hidden=false;
      }else error.textContent=e.message || '保存失败';
    }finally{save.disabled=!!edit;close.disabled=false;scroll.inert=false;}
  }
  // Re-read the material after a 409. When the turns are unchanged, carry every manual decision over.
  async function reload(){
    const mine=lines;
    resolve.disabled=save.disabled=true;scroll.inert=true;
    error.textContent='正在载入最新版本…';
    try{
      const next=await api({action:'preview',...source});
      if(controller.signal.aborted)return;
      const same=next.lines.length===mine.length && next.lines.every((row,i)=>row.label===mine[i].label && row.text===mine[i].text);
      if(!same && !await ask('材料内容已经变化，之前的修改无法沿用。载入最新内容重新核对吗？','载入最新内容')){
        error.textContent='材料已变化，当前修改无法提交。';
        return;
      }
      preview=next;
      if(next.recordingId)source={recordingId:next.recordingId};
      lines=next.lines.map((row,i)=>same?{...row,...fields(mine[i])}:{...row});
      if(!same){history.length=0;timeEdited=false;picked.clear();}
      resolve.hidden=true;edit=null;
      render();
      error.textContent=same?'已载入最新版本并保留你的修改，请核对后再提交。':'已载入最新内容，请重新核对。';
    }catch(e){
      if(!controller.signal.aborted)error.textContent=e.message || '载入失败，请重试';
    }finally{
      resolve.disabled=false;scroll.inert=false;
      if(preview && !edit)save.disabled=false;
    }
  }
  void load();
}

function spReviewStyles(){
  return `
dialog.sp-review{--sp-out:#e3edfd;--sp-amber:var(--amber,var(--orange,#d97706));--sp-amber-soft:var(--amber-soft,var(--orange-soft,rgba(217,119,6,.1)));
  --sp-purple:var(--purple,#7c5cff);--sp-purple-soft:var(--purple-soft,rgba(124,92,255,.09));
  width:min(620px,96vw);max-width:96vw;height:min(90dvh,900px);max-height:94dvh;padding:0;margin:auto;overflow:hidden;
  border-radius:12px;border:1px solid var(--line-strong,#d5dae3);background:var(--bg,#fff);color:var(--ink,#111318);
  box-shadow:0 20px 56px rgba(17,19,24,.18);font:13px/1.55 var(--font,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif)}
[data-theme="dark"] dialog.sp-review{--sp-out:#19294a}
dialog.sp-review[open]{display:flex;flex-direction:column}
dialog.sp-review::backdrop{background:rgba(17,19,24,.32)}
.sp-review *{box-sizing:border-box;min-width:0}
.sp-review [hidden]{display:none!important}
.sp-review button{font:inherit;cursor:pointer;color:inherit}
.sp-review button:disabled{opacity:.45;cursor:not-allowed}
.sp-review p{margin:0}
.sp-review .sp-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px 10px}
.sp-review .sp-title{font-size:15.5px;font-weight:600;color:var(--heading,var(--ink))}
.sp-review .sp-close{width:28px;height:28px;flex:none;padding:0;border-radius:7px;border:1px solid var(--line,#e6e9ef);background:transparent;color:var(--muted,#5c6370);font-size:12px}
.sp-review .sp-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 12px;border-radius:7px;
  border:1px solid var(--line-strong,#d5dae3);background:var(--bg,#fff);color:var(--heading,var(--ink));font-size:12.5px;font-weight:500;white-space:nowrap}
.sp-review .sp-btn:hover:not(:disabled){background:var(--surface-hover,#f0f2f6)}
.sp-review .sp-btn.sp-primary{background:var(--cta-bg,#111318);border-color:var(--cta-bg,#111318);color:var(--cta-fg,#fff)}
.sp-review .sp-btn.sp-primary:hover:not(:disabled){opacity:.88;background:var(--cta-bg,#111318)}
.sp-review .sp-small{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:6px;border:1px solid var(--line,#e6e9ef);
  background:var(--bg,#fff);color:var(--muted,#5c6370);font-size:11.5px;white-space:nowrap}
.sp-review .sp-link{border:0;background:none;padding:1px 0;text-align:left;font-size:12px;color:var(--sp-amber);text-decoration:underline;text-underline-offset:2px}
.sp-review .sp-alert{color:var(--sp-amber)}
.sp-review .sp-muted{color:var(--muted,#5c6370);font-size:11.5px}
.sp-review .sp-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column}
.sp-review .sp-scroll>*{flex:none}
.sp-review .sp-state{margin:auto;padding:32px 20px;display:grid;gap:10px;justify-items:center;text-align:center;color:var(--muted,#5c6370)}
.sp-review .sp-state-title{font-size:13.5px;color:var(--ink,#111318)}
.sp-review .sp-notice{margin:0 16px 12px;padding:9px 11px;border-radius:9px;border:1px solid var(--line,#e6e9ef);display:grid;gap:5px;
  justify-items:start;font-size:12px;color:var(--muted,#5c6370)}
.sp-review .sp-doc{display:flex;align-items:center;gap:6px;min-width:0;max-width:100%}
.sp-review .sp-doc b{font-size:13px;color:var(--ink,#111318);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sp-review .sp-doc .sp-tag{flex:none;color:var(--muted,#5c6370)}
.sp-review .sp-when{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted,#5c6370)}
.sp-review .sp-when>label{display:flex;align-items:center;gap:8px;min-width:0}
.sp-review .sp-when input{height:30px}
.sp-review .sp-warns{display:flex;flex-wrap:wrap;gap:6px}
.sp-review .sp-row{justify-self:stretch;flex-wrap:wrap;row-gap:6px}
.sp-review .sp-row>.sp-warns{flex:1 1 150px;min-width:0;justify-content:flex-end}
.sp-review .sp-warn-pill{height:24px;padding:0 9px;border-radius:12px;border:1px solid var(--amber-stroke,rgba(217,119,6,.24));
  background:var(--sp-amber-soft);color:var(--sp-amber);font-size:11.5px}
.sp-review input:not([type=checkbox]),.sp-review select{height:32px;padding:0 9px;font:inherit;font-size:13px;color:var(--ink,#111318);
  background:var(--bg,#fff);border:1px solid var(--line-strong,#d5dae3);border-radius:7px;max-width:100%}
.sp-review input[aria-invalid="true"]{border-color:var(--sp-amber);box-shadow:0 0 0 2px var(--amber-stroke,rgba(217,119,6,.24))}
.sp-review .sp-block{padding:0 16px 12px}
.sp-review .sp-caption{display:block;margin:0 0 6px;font-size:11.5px;color:var(--subtle,#8b93a2)}
.sp-review .sp-chips{display:flex;flex-wrap:wrap;gap:6px}
.sp-review .sp-block>.sp-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}
.sp-review .sp-block>.sp-chips>.sp-chip{min-width:0}
.sp-review .sp-chip{flex:none}
.sp-review .sp-chip-text{min-width:0}
.sp-review .sp-chip{display:inline-flex;align-items:center;gap:7px;max-width:100%;padding:3px 11px 3px 3px;border-radius:999px;
  border:1px solid var(--line-strong,#d5dae3);background:var(--card,#fff);text-align:left}
.sp-review .sp-chip:hover{background:var(--surface-hover,#f0f2f6)}
.sp-review .sp-chip[data-on]{border-color:var(--blue,#266df0);box-shadow:0 0 0 2px var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-chip[data-side=unknown]{border-style:dashed;border-color:var(--sp-amber)}
.sp-review .sp-chip-text{display:grid;line-height:1.3}
.sp-review .sp-chip b{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sp-review .sp-chip small{font-size:10.5px;color:var(--subtle,#8b93a2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sp-review .sp-chip-sm{padding:2px 9px 2px 2px;gap:5px}
.sp-review .sp-chip-sm b{font-size:12px}
.sp-review .sp-dot,.sp-review .sp-avatar{display:grid;place-items:center;flex:none;font-weight:600;border:1px solid var(--line,#e6e9ef);
  background:var(--card,#fff);color:var(--muted,#5c6370)}
.sp-review .sp-dot{width:24px;height:24px;border-radius:50%;font-size:11px}
.sp-review .sp-avatar{width:34px;height:34px;padding:0;border-radius:7px;font-size:13px}
.sp-review [data-side=out]>.sp-dot,.sp-review .sp-avatar[data-side=out],.sp-review .sp-dot[data-side=out]{background:var(--blue,#266df0);border-color:var(--blue,#266df0);color:#fff}
.sp-review .sp-dot[data-side=third],.sp-review .sp-avatar[data-side=third]{background:var(--sp-purple-soft);border-color:var(--purple-stroke,rgba(124,92,255,.22));color:var(--sp-purple)}
.sp-review .sp-dot[data-side=unknown]{border-style:dashed;border-color:var(--sp-amber);color:var(--sp-amber)}
.sp-review .sp-legend{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 10px;padding:0 16px 8px;font-size:11.5px;color:var(--muted,#5c6370)}
.sp-review .sp-legend>span:first-child{display:inline-flex;align-items:center;gap:4px}
.sp-review .sp-key{width:10px;height:10px;border-radius:3px;border:1px solid var(--line-strong,#d5dae3);background:var(--card,#fff)}
.sp-review .sp-key+.sp-key,.sp-review .sp-key:not(:first-child){margin-left:8px}
.sp-review .sp-key[data-side=out]{background:var(--sp-out);border-color:var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-key[data-side=third]{background:var(--sp-purple-soft);border-color:var(--purple-stroke,rgba(124,92,255,.22))}
.sp-review .sp-rows{flex:1 0 auto;min-height:160px;margin:0;padding:4px 10px 12px;list-style:none;background:var(--surface,#f8f9fb);border-top:1px solid var(--line,#e6e9ef)}
.sp-review .sp-nav{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px 8px;margin:8px 0;font-size:11.5px;color:var(--subtle,#8b93a2)}
.sp-review .sp-nav b{font-size:11.5px;color:var(--blue,#266df0);font-weight:500}
.sp-review .sp-empty{padding:24px;text-align:center;color:var(--subtle,#8b93a2)}
.sp-review .sp-sep{text-align:center;margin:14px 0 10px}
.sp-review .sp-sep-btn{border:0;padding:2px 9px;border-radius:5px;font-size:11px;color:var(--subtle,#8b93a2);background:transparent}
.sp-review .sp-sep-btn:hover{background:var(--surface-hover,#f0f2f6)}
.sp-review .sp-sep:not([data-scene=talk]) .sp-sep-btn{background:var(--line-soft,#f0f2f6);color:var(--muted,#5c6370)}
.sp-review .sp-sep[data-warn] .sp-sep-btn{background:var(--sp-amber-soft);color:var(--sp-amber)}
.sp-review .sp-row{display:flex;gap:8px;align-items:flex-start;margin:0 0 12px;cursor:pointer}
.sp-review .sp-row[data-side=out]{flex-direction:row-reverse}
.sp-review .sp-row[data-side=unknown]{justify-content:center}
.sp-review .sp-body{max-width:74%;display:flex;flex-direction:column;align-items:flex-start}
.sp-review .sp-row[data-side=out] .sp-body{align-items:flex-end}
.sp-review .sp-row[data-side=unknown] .sp-body{max-width:86%;align-items:center}
.sp-review .sp-meta{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 6px;margin:0 2px 3px;font-size:11px;color:var(--subtle,#8b93a2)}
.sp-review .sp-row[data-side=out] .sp-meta{justify-content:flex-end}
.sp-review .sp-meta b{font-size:11.5px;font-weight:600;color:var(--muted,#5c6370)}
.sp-review .sp-tag{padding:0 5px;border-radius:4px;font-size:10.5px;background:var(--line-soft,#f0f2f6)}
.sp-review .sp-warn{color:var(--sp-amber);background:var(--sp-amber-soft)}
.sp-review .sp-ok{color:var(--green,#18a058);background:var(--green-soft,rgba(24,160,88,.09))}
.sp-review .sp-on{color:var(--blue,#266df0);background:var(--blue-soft,rgba(38,109,240,.09))}
.sp-review .sp-bubble{position:relative;min-width:40px;padding:8px 11px;border-radius:6px;font-size:14px;line-height:1.6;white-space:pre-wrap;
  overflow-wrap:anywhere;color:var(--ink,#111318);background:var(--card,#fff);border:1px solid var(--line,#e6e9ef)}
.sp-review .sp-bubble::before{content:"";position:absolute;top:11px;border:6px solid transparent}
.sp-review .sp-row:is([data-side=in],[data-side=third]) .sp-bubble::before{left:-12px;border-right-color:var(--card,#fff)}
.sp-review .sp-row[data-side=out] .sp-bubble{background:var(--sp-out);border-color:var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-row[data-side=out] .sp-bubble::before{right:-12px;border-left-color:var(--sp-out)}
.sp-review .sp-row[data-side=third] .sp-bubble{border-color:var(--purple-stroke,rgba(124,92,255,.22))}
.sp-review .sp-row[data-side=unknown] .sp-bubble{border:1.5px dashed var(--sp-amber)}
.sp-review .sp-row[data-excluded] .sp-bubble{opacity:.6}
.sp-review .sp-row[data-selected] .sp-bubble{box-shadow:0 0 0 2px var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-row[data-picked] .sp-bubble{box-shadow:0 0 0 2px var(--blue,#266df0)}
.sp-review .sp-row[data-target] .sp-bubble{box-shadow:0 0 0 3px var(--amber-stroke,rgba(217,119,6,.35))}
.sp-review .sp-tools{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
.sp-review .sp-pick{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:6px}
.sp-review .sp-pill{height:28px;padding:0 12px;border-radius:14px;border:1px solid var(--line-strong,#d5dae3);background:var(--bg,#fff);color:var(--muted,#5c6370);font-size:12px}
.sp-review .sp-pill-out{color:var(--blue,#266df0);border-color:var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-panel{flex:none;max-height:56%;overflow:auto;padding:12px 16px;border-top:1px solid var(--line-strong,#d5dae3);
  background:var(--bg,#fff);box-shadow:0 -8px 20px rgba(17,19,24,.06)}
.sp-review .sp-form{display:grid;gap:9px}
.sp-review .sp-form-head{position:sticky;top:-12px;z-index:1;display:flex;align-items:center;gap:8px;margin:-12px -16px 0;padding:12px 16px 6px;background:var(--bg,#fff)}
.sp-review .sp-form-head b{flex:1;font-size:13.5px}
.sp-review .sp-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px}
.sp-review .sp-quick{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding:2px;margin:-2px}
.sp-review .sp-quick>*{flex:none}
.sp-review .sp-link-blue{color:var(--blue,#266df0)}
.sp-review .sp-field{display:grid;gap:4px}
.sp-review .sp-field>span{font-size:11.5px;color:var(--muted,#5c6370)}
.sp-review .sp-field>input,.sp-review .sp-field>select{width:100%}
.sp-review .sp-check{display:flex;align-items:center;gap:6px;font-size:12.5px}
.sp-review .sp-seg{display:grid;grid-template-columns:repeat(auto-fit,minmax(64px,1fr));gap:4px}
.sp-review .sp-seg-btn{height:30px;border-radius:7px;border:1px solid var(--line,#e6e9ef);background:var(--bg,#fff);color:var(--muted,#5c6370);font-size:12.5px}
.sp-review .sp-seg-btn[data-on]{border-color:var(--blue,#266df0);background:var(--blue-soft,rgba(38,109,240,.09));color:var(--blue,#266df0);font-weight:600}
.sp-review .sp-pickbar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 16px;border-top:1px solid var(--blue-stroke,rgba(38,109,240,.22));
  background:var(--blue-soft,rgba(38,109,240,.09));font-size:12.5px}
.sp-review .sp-pickbar b{margin-right:auto;color:var(--blue,#266df0)}
.sp-review .sp-foot{flex:none;display:grid;gap:8px;padding:10px 16px 14px;border-top:1px solid var(--line,#e6e9ef)}
.sp-review .sp-status{display:grid;gap:2px;justify-items:start;font-size:12px}
.sp-review .sp-status:not(:has(:not([hidden]):not(:empty))){display:none}
.sp-review .sp-actions{display:flex;align-items:center;gap:8px}
.sp-review .sp-summary{flex:1;font-size:11.5px;color:var(--subtle,#8b93a2)}
@media(pointer:coarse){.sp-review .sp-btn{height:38px}.sp-review .sp-small{height:30px}
  .sp-review input:not([type=checkbox]),.sp-review select{height:38px;font-size:16px}}
@media(max-width:480px){dialog.sp-review{width:100vw;max-width:100vw;height:94dvh;margin:auto 0 0;border-radius:14px 14px 0 0}}
`;
}

// The desktop and H5 dialogs share the same timeline. The caller supplies
// either the authenticated PC audio URL or a session-bound H5 blob loader.
function mountCallTranscript(host, options) {
  const { id, recording, request, formatTime, mediaPath, fetchAudio, close, refresh, plan, adjust, revoked } = options;
  const { recordingId, selected, transcriptVersion } = recording;
  const controller = new AbortController();
  const { signal } = controller;
  const dialog = host.closest('dialog');
  dialog?.classList.add('ct-dialog');
  const icons = {
    call:'M22 17v3a2 2 0 0 1-2.2 1.9A20 20 0 0 1 2.1 4.2 2 2 0 0 1 4 2h3a2 2 0 0 1 2 1.7l.8 3.1a2 2 0 0 1-.5 2L8 10a16 16 0 0 0 6 6l1.2-1.3a2 2 0 0 1 2-.5l3.1.8A2 2 0 0 1 22 17ZM14 6a5 5 0 0 1 4 4M14 2a9 9 0 0 1 8 8',
    search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
    expand:'M9 4H4v5M15 4h5v5m0 6v5h-5M4 15v5h5',
    close:'m5 5 14 14M19 5 5 19',
    up:'m5.5 15 6.5-6.5 6.5 6.5', down:'m5.5 9 6.5 6.5L18.5 9',
    play:'M6 3 21 12 6 21Z', pause:'M5 4h5v16H5zM14 4h5v16h-5z',
    sound:'M11 4 6 9H2v6h4l5 5ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
    mute:'M11 4 6 9H2v6h4l5 5ZM16 9l6 6m0-6-6 6',
    back:'M3 10a9 9 0 1 1 1.5 7.5M3 4v6h6M14.6 8.5h-4l-.5 3.3c6-2.1 6 5.5.4 4.2l-.8-.4',
    forward:'M21 10a9 9 0 1 0-1.5 7.5M21 4v6h-6M14.6 8.5h-4l-.5 3.3c6-2.1 6 5.5.4 4.2l-.8-.4',
    repeat:'m16 2 4 4-4 4M20 6H7a4 4 0 0 0-4 4v1m5 11-4-4 4-4m-4 4h13a4 4 0 0 0 4-4v-1M11 10l1.5-1v6',
    info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.3',
  };
  function icon(key) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const path = document.createElementNS(ns,'path');
    path.setAttribute('d',icons[key]);
    svg.append(path);
    return svg;
  }
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(label, fn, cls = '', glyph, iconOnly = false) {
    const el = node('button','ct-button ' + cls);
    el.type = 'button';
    el.setAttribute('aria-label',label);
    if (glyph) el.append(icon(glyph));
    if (iconOnly) el.title = label;
    else el.append(node('span','',label));
    el.addEventListener('click',fn);
    return el;
  }
  function setIcon(el, glyph, label) {
    el.replaceChildren(icon(glyph));
    el.title = label;
    el.setAttribute('aria-label',label);
  }
  function stamp(seconds) {
    if (!Number.isFinite(seconds)) return '--:--';
    return [Math.floor(seconds/60),Math.floor(seconds%60)].map(v=>String(v).padStart(2,'0')).join(':');
  }
  const root = node('div','ct-view');
  const bar = node('div','ct-bar');
  const heading = node('div','ct-title');
  heading.append(icon('call'),'通话转写');
  const date = node('div','ct-stamp');
  const count = node('span','ct-count');
  const find = button('搜索转写',toggleSearch,'ct-push','search',true);
  const expand = button('放大窗口',()=>{
    const wide = dialog?.classList.toggle('ct-wide');
    expand.setAttribute('aria-pressed',String(wide));
    expand.title = wide ? '还原窗口' : '放大窗口';
  },'ct-expand','expand',true);
  bar.append(heading,node('i','ct-divider'),date,count,find,expand,node('i','ct-divider'),button('关闭通话转写',close,'','close',true));
  const search = node('div','ct-search');
  const input = node('input');
  input.type = 'search';
  input.maxLength = 80;
  input.placeholder = '搜索本页转写内容';
  input.setAttribute('aria-label',input.placeholder);
  const found = node('span','ct-help');
  found.setAttribute('role','status');
  search.hidden = true;
  search.append(input,found,button('上个结果',()=>findMatch(-1),'','up',true),
    button('下个结果',()=>findMatch(1),'','down',true),button('关闭搜索',toggleSearch,'','close',true));
  const player = node('div','ct-player');
  const audio = node('audio');
  audio.preload = 'none';
  const seekBar = node('div','ct-seek');
  const play = button('播放原音',togglePlayback,'ct-play','play',true);
  const track = node('div','ct-track');
  const base = node('div','ct-ruler'), fill = node('div','ct-ruler ct-done');
  // A time ruler, not decoded waveform data. Keep the original audio lazy.
  function resizeRuler() {
    const n = Math.max(12,Math.floor(track.clientWidth / 4.2));
    if (base.childElementCount === n) return;
    const ticks = document.createDocumentFragment();
    for (let i=0;i<n;i++) {
      const tick = node('i');
      tick.style.height = [16,24,19,30,18,10,15,27,32,21,12,7,18,26,19,12,30,24,14][i%19]+'px';
      ticks.append(tick);
    }
    fill.replaceChildren(ticks.cloneNode(true));
    base.replaceChildren(ticks);
  }
  const range = node('input');
  range.type = 'range'; range.min = '0'; range.step = '0.01'; range.value = '0';
  range.setAttribute('aria-label','播放位置');
  track.append(base,fill,node('i','ct-cursor'),range);
  const clock = node('div','ct-clock');
  const elapsed = node('time','','00:00'), total = node('span');
  clock.append(elapsed,total);
  const mute = button('静音',()=>{
    audio.muted = !audio.muted;
    setIcon(mute,audio.muted?'mute':'sound',audio.muted?'取消静音':'静音');
  },'ct-volume','sound',true);
  seekBar.append(play,track,clock,mute);
  const tools = node('div','ct-tools');
  const speed = node('select','ct-speed');
  speed.setAttribute('aria-label','播放倍速');
  for (const value of [0.75,1,1.25,1.5,2]) {
    const opt = node('option','',(value===1?'1.0':value)+' 倍速');
    opt.value = String(value); speed.append(opt);
  }
  speed.value = '1';
  speed.onchange = () => { audio.playbackRate = Number(speed.value); };
  const loop = button('单句复读',toggleRepeat,'ct-repeat','repeat');
  const follow = button('自动跟随',()=>setFollow(!autoFollow),'ct-push');
  follow.setAttribute('role','switch');
  follow.setAttribute('aria-checked','true');
  follow.append(node('i','ct-switch'));
  tools.append(button('后退 5 秒',()=>skip(-5),'ct-step','back'),button('快进 5 秒',()=>skip(5),'ct-step','forward'),
    node('i','ct-divider'),speed,loop,follow);
  player.append(audio,seekBar,tools);
  player.hidden = true;
  const note = node('div','ct-alert');
  note.hidden = true; note.setAttribute('role','status');
  const panel = node('div','ct-panel');
  const feed = node('div','ct-feed');
  feed.setAttribute('aria-label','通话对话');
  feed.setAttribute('role','list');
  const backTo = button('回到播放位置',()=>setFollow(true),'ct-return');
  backTo.hidden = true;
  panel.append(feed,backTo);
  const foot = node('div','ct-foot');
  const hint = node('div','ct-footer-note');
  hint.append(icon('info'),node('span','ct-quiet','自动转写可能有误，'),'点击气泡回听原音');
  hint.title = '自动转写可能有误，请核对说话人和实际通话时间。';
  const prev = button('上一句',()=>step(-1),'','up');
  const next = button('下一句',()=>step(1));
  next.append(icon('down'));
  const position = node('span','ct-pages ct-push');
  function review(index) {
    audio.pause();
    openSpeakerReview({id,recordingId,signal,request,initialIndex:index,
      listen:page?.kind==='markdown'?null:t=>void listen(t),
      onSaved:()=>{refresh();selectedIndex=null;active=null;void readPage();}});
  }
  const editSpeakers=button('核对发言人',()=>review());
  editSpeakers.hidden=true;
  foot.append(editSpeakers,hint,position,prev,node('i','ct-divider'),next);
  foot.hidden = true;
  root.append(bar,search,player,note,panel,foot);
  const css = node('style','',callTranscriptStyles());
  host.replaceChildren(css,root);
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(resizeRuler) : null;
  resize?.observe(track);

  let page, timer, fetching = false, loading = false, blobUrl = null, audioGeneration = 0;
  let seconds = 0, wanted = null, duration = recording.duration || 0, active = null, selectedIndex = selected;
  let autoFollow = true, detached = false, repeat = null, tracking = false, scrubbing = false, searchIndex = null;
  const cards = new Map();
  function notice(text) { note.textContent = text || ''; note.hidden = !text; }
  function offset() { return page?.lines[0]?.index ?? 0; }
  function lineAt(index) { return index == null ? null : page?.lines.find(l=>l.index===index); }
  function navigate(index, center = false) {
    const item = cards.get(index);
    if (!item) return;
    const rect = item.getBoundingClientRect(), area = feed.getBoundingClientRect();
    if (center || rect.top < area.top+8 || rect.bottom > area.bottom-12) {
      const top = feed.scrollTop + rect.top-area.top-Math.max(0,(area.height-rect.height)/2);
      const first = feed.querySelector('.ct-row');
      const firstTop = first ? first.getBoundingClientRect().top - area.top + feed.scrollTop : 0;
      feed.scrollTop = top < firstTop + 28 ? 0 : top;
    }
  }
  function controls() {
    const playing = !audio.paused && !audio.ended;
    root.classList.toggle('ct-playing',playing);
    setIcon(play,playing?'pause':'play',playing?'暂停':'播放原音');
    play.disabled = loading;
    const cursor = active ?? selectedIndex ?? offset();
    prev.disabled = fetching || cursor <= 0;
    next.disabled = fetching || cursor >= (page?.total ?? 0)-1;
    position.textContent = page?.total ? (cursor+1)+' / '+page.total : '';
    const line = lineAt(cursor);
    loop.disabled = !repeat && !(Number.isFinite(line?.startSec) && line.endSec > line.startSec);
    loop.setAttribute('aria-pressed',String(Boolean(repeat)));
    loop.lastChild.textContent = repeat ? '停止复读' : '单句复读';
    const caption = cards.get(active)?.querySelector('.ct-state span');
    if (caption) caption.textContent = playing ? '正在播放' : '当前句';
  }
  function highlight(index, force = false) {
    if (!force && index===active) return;
    const prior = cards.get(active);
    if (prior) { prior.dataset.active = 'false'; prior.removeAttribute('aria-current'); }
    active = index;
    const current = cards.get(index);
    if (current) {
      current.dataset.active='true'; current.setAttribute('aria-current','true');
      if (autoFollow && !detached) navigate(index);
    }
    controls();
  }
  function paintTime(t) {
    seconds = t;
    elapsed.textContent = stamp(t);
    total.textContent = ' / '+stamp(duration || NaN);
    range.disabled = !duration;
    range.max = String(duration || 1);
    range.value = String(t);
    range.setAttribute('aria-valuetext', stamp(t));
    track.style.setProperty('--ct-position',(duration ? Math.min(100,100*t/duration) : 0)+'%');
  }
  function setFollow(enabled) {
    autoFollow = enabled; detached = false;
    follow.setAttribute('aria-checked',String(enabled));
    backTo.hidden = true;
    if (enabled) { sync(); navigate(active,true); }
  }
  function detach() {
    if (autoFollow && tracking) { detached = true; backTo.hidden = false; }
  }
  feed.addEventListener('wheel',detach,{passive:true});
  feed.addEventListener('touchmove',detach,{passive:true});
  function sync() {
    if (signal.aborted || !tracking || loading || scrubbing || !page || wanted != null) return;
    const at = audio.currentTime;
    if (repeat && at >= repeat.endSec - .015) {
      audio.currentTime = repeat.startSec;
      if (audio.ended) playNow();
      return;
    }
    paintTime(at);
    if (!page.lines.length || fetching) return;
    const here = transcriptPosition(page,at);
    if (here.offset!==offset()) {
      if (autoFollow && !detached) void readPage({version:page.version,offset:here.offset});
      else highlight(null);
      return;
    }
    highlight(here.index);
  }
  function dropAudio() {
    audioGeneration++; loading = false; tracking = false; scrubbing = false; wanted = null; repeat = null;
    audio.pause();
    if (audio.hasAttribute('src')) { audio.removeAttribute('src'); audio.load(); }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  }
  function playNow() {
    audio.playbackRate = Number(speed.value);
    void audio.play().catch(error=>{
      if (!signal.aborted && error.name !== 'AbortError') {
        notice('请点击播放继续试听，或核对录音格式和登录状态。');
        controls();
      }
    });
  }
  function applyPosition() {
    if (wanted == null || !audio.readyState) return;
    const t = wanted;
    wanted = null;
    audio.currentTime = Math.max(0,Math.min(t,duration || t));
  }
  async function listen(t) {
    if (!page || signal.aborted) return;
    detached = false; backTo.hidden = true;
    selectedIndex = null;
    for (const card of cards.values()) card.classList.remove('ct-selected');
    tracking = true;
    wanted = Math.max(0,Math.min(t,duration || t));
    paintTime(wanted);
    if (loading) return;
    notice('');
    if (!audio.hasAttribute('src')) {
      if (mediaPath) audio.src = mediaPath;
      else {
        const generation = ++audioGeneration;
        loading = true; controls(); notice('正在加载原音…');
        try {
          const blob = await fetchAudio(signal);
          if (signal.aborted || generation!==audioGeneration) return;
          blobUrl = URL.createObjectURL(blob); audio.src = blobUrl;
          loading = false; notice('');
        } catch (e) {
          if (signal.aborted || generation!==audioGeneration) return;
          dropAudio(); notice(e.message || '原音加载失败，请重试。'); controls(); return;
        }
      }
    }
    applyPosition(); playNow();
  }
  function togglePlayback() {
    if (!audio.paused) audio.pause();
    else void listen(audio.ended || (duration && seconds>=duration) ? 0 : seconds);
  }
  function skip(amount) {
    repeat = null;
    const t = Math.max(0,Math.min(duration || Infinity,seconds+amount));
    paintTime(t);
    if (audio.hasAttribute('src')) { wanted = t; applyPosition(); }
    else if (loading) wanted = t;
    controls();
  }
  range.oninput = () => { scrubbing = true; repeat = null; paintTime(Number(range.value)); controls(); };
  range.onpointercancel = range.onblur = () => { scrubbing = false; sync(); };
  range.onchange = () => {
    scrubbing = false; detached = false; backTo.hidden = true;
    const t = Number(range.value);
    if (audio.hasAttribute('src') && audio.paused) { tracking = true; wanted = t; applyPosition(); }
    else void listen(t);
  };
  function toggleRepeat() {
    if (repeat) { repeat = null; controls(); return; }
    const part = lineAt(active ?? selectedIndex ?? offset());
    if (!part || !(part.endSec > part.startSec)) return;
    repeat = part;
    highlight(part.index);
    void listen(part.startSec);
  }
  audio.onloadedmetadata = () => {
    if (Number.isFinite(audio.duration) && audio.duration>0) duration = audio.duration;
    applyPosition(); paintTime(audio.currentTime);
  };
  audio.onplay = audio.onpause = controls;
  audio.ontimeupdate = audio.onseeked = sync;
  audio.onended = () => { if (repeat) void listen(repeat.startSec); else controls(); };
  audio.onerror = () => {
    if (!signal.aborted && audio.hasAttribute('src')) {
      dropAudio(); notice('原音无法播放，请核对登录状态和录音格式后重试。'); controls();
    }
  };
  function choose(line) {
    if (!line || !Number.isFinite(line.startSec)) return;
    repeat = null;
    highlight(line.index,true);
    void listen(line.startSec);
  }
  function step(direction) {
    const target = (active ?? selectedIndex ?? offset())+direction;
    if (fetching || target < 0 || target >= page.total) return;
    const line = lineAt(target);
    if (line) choose(line);
    else {
      const n = page.pageSize || 24;
      void readPage({version:page.version,offset:Math.floor(target/n)*n},target);
    }
  }
  function browse(position) {
    if (fetching) return;
    audio.pause(); repeat = null; tracking = false; active = null;
    selectedIndex = position;
    void readPage({version:page.version,offset:position});
  }
  const keyword = () => search.hidden ? '' : input.value.trim().toLowerCase();
  function textFor(el, line) {
    const word = keyword();
    const text = line.text + (line.truncated?'…':'');
    const start = word ? text.toLowerCase().indexOf(word) : -1;
    if (start<0) el.textContent = text;
    else el.replaceChildren(text.slice(0,start),node('mark','',text.slice(start,start+word.length)),text.slice(start+word.length));
    return start>=0;
  }
  function matches() {
    if (!page || !keyword()) return [];
    return page.lines.filter(line=>line.text.toLowerCase().includes(keyword()));
  }
  function showMatch(line) {
    cards.get(searchIndex)?.classList.remove('ct-selected');
    searchIndex = line?.index ?? null;
    if (line) {
      detach();
      cards.get(line.index)?.classList.add('ct-selected');
      navigate(line.index,true);
    }
    const list = matches();
    found.textContent = !keyword() ? '' : line ? (list.indexOf(line)+1)+' / '+list.length : '本页无匹配';
  }
  function updateSearch() {
    for (const line of page?.lines || []) textFor(cards.get(line.index).querySelector('.ct-bubble'),line);
    showMatch(matches()[0]);
  }
  function toggleSearch() {
    search.hidden = !search.hidden;
    find.setAttribute('aria-expanded',String(!search.hidden));
    if (search.hidden) { input.value = ''; updateSearch(); find.focus(); }
    else input.focus();
  }
  function findMatch(direction) {
    if (!page || !keyword() || fetching) return;
    const list = matches(), index = list.findIndex(x=>x.index===searchIndex);
    if (list[index+direction]) { showMatch(list[index+direction]); return; }
    showMatch(direction===1 ? list[0] : list.at(-1));
  }
  input.oninput = updateSearch;
  input.onkeydown = e=>{
    if (e.key==='Enter') { e.preventDefault(); findMatch(e.shiftKey ? -1 : 1); }
    if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); toggleSearch(); }
  };
  function rowView(line, previous) {
    const side = line.speaker==='客户' ? 'customer' : line.speaker==='销售' ? 'sales' : 'unknown';
    const same = side!=='unknown' && previous?.speaker===line.speaker && previous?.name===line.name &&
      previous?.scene===line.scene && previous?.job===line.job;
    const row = node('div','ct-row'+(same?' ct-same':''));
    row.setAttribute('role','listitem');
    row.dataset.side = side;
    row.dataset.index = String(line.index);
    if (line.index === selectedIndex) row.classList.add('ct-selected');
    const meta = node('div','ct-meta');
    if (line.scene && previous?.scene!==line.scene) row.append(node('small','ct-scene',line.scene));
    const person=line.name?[line.name,line.side,line.primary?'客户本人':line.job].filter(Boolean).join(' · '):
      side==='unknown' ? '说话人待核对' : line.speaker;
    if (!same) meta.append(node('b','',person));
    if(page.canReview && plan()?.canEdit)meta.append(button('修改归属',()=>review(line.index),'ct-edit-person'));
    const bars = node('i','ct-bars');
    for (let j=0;j<5;j++) bars.append(node('i'));
    const state = node('span','ct-state');
    state.append(bars,node('span','','当前句'));
    meta.append(node('time','',page.kind==='markdown'?'第'+(line.index+1)+'段':stamp(line.startSec)),state);
    const bubble = node('button','ct-bubble');
    bubble.type = 'button';
    textFor(bubble,line);
    bubble.disabled = page.kind==='markdown' || !Number.isFinite(line.startSec);
    if(page.kind==='markdown')bubble.classList.add('ct-document');
    bubble.setAttribute('aria-label', (bubble.disabled?'':'回听 '+stamp(line.startSec)+' ')+line.speaker+' '+line.text);
    bubble.onclick = ()=>choose(line);
    row.append(meta,bubble);
    const access = plan();
    const tasks = access?.canEdit ? transcriptPlans(access.items,page,line.index) : [];
    if (tasks.length) {
      const actions = node('div','ct-actions');
      for (const task of tasks) {
        const edit = button(task.state==='review'?'核对计划':'编辑计划',()=>{
          const current = plan();
          const item = transcriptPlans(current.items,page,line.index).find(x=>x.id===task.id);
          if (!current.canEdit || current.locked || !item) { notice('计划已更新，请重新打开核对。'); return; }
          adjust(item);
        });
        edit.disabled = Boolean(access.locked);
        actions.append(edit);
      }
      row.append(actions);
    }
    cards.set(line.index,row);
    return row;
  }
  function renderPage() {
    cards.clear(); feed.replaceChildren(); feed.scrollTop = 0;
    const ready = page.lines.length>0;
    duration = Number.isFinite(audio.duration) ? audio.duration : page.duration || recording.duration || 0;
    date.textContent = formatTime(page.occurredAt);
    count.textContent = '·  '+(ready ? page.total+' 段' : page.state==='failed'?'转写失败':page.state==='running'?'转写中':'等待转写');
    if(page.speakerReviewPending)notice('识别到多位发言人，请先核对身份和复盘分界，再用于客户分析。');
    const documentOnly=page.kind==='markdown';
    if(documentOnly)heading.textContent='转写文档';
    editSpeakers.hidden=!ready||!page.canReview||!plan()?.canEdit;
    hint.hidden=documentOnly || !editSpeakers.hidden;
    prev.hidden=next.hidden=documentOnly;
    player.hidden=documentOnly; foot.hidden = !ready; find.disabled = !ready;
    resizeRuler(); paintTime(seconds);
    if (!ready) {
      const blank = node('div','ct-blank');
      blank.append(node('span','',transcriptNotice(page)));
      if (page.canRetry && plan()?.canEdit) {
        const retry = button('重试转写',()=>void readPage(null,null,true));
        retry.disabled = Boolean(plan().locked);
        blank.append(retry);
      }
      if (page.state!=='ready') blank.append(button('刷新转写状态',()=>void readPage()));
      feed.append(blank);
      return;
    }
    const start = offset();
    if (start>0) feed.append(button('上一页',()=>browse(Math.max(0,start-(page.pageSize||24))),'ct-page','up'));
    page.lines.forEach((line,i)=>feed.append(rowView(line,page.lines[i-1])));
    if (page.nextOffset!=null) feed.append(button('下一页',()=>browse(page.nextOffset),'ct-page','down'));
    if (keyword()) updateSearch();
    else if (selectedIndex!=null) navigate(selectedIndex,true);
    highlight(lineAt(active)?.index ?? null,true);
  }
  async function readPage(cursor, jumpTo = null, retry = false) {
    if (signal.aborted || fetching) return;
    clearTimeout(timer); fetching = true; controls();
    const old = page;
    try {
      if (retry) {
        await request(transcriptPath(id),{method:'POST',signal,json:{recordingId,action:'retry',version:page.version}});
        if (!signal.aborted) refresh();
      }
      const result = await request(transcriptPath(id,recordingId,cursor),{signal});
      if (signal.aborted) return;
      if (result.recordingId!==recordingId) throw Error('请重新打开当前录音。');
      page = result;
      if(old?.speakerReviewPending && !page.speakerReviewPending)notice('');
      if (old && old.state!==page.state && ['failed','ready'].includes(page.state)) refresh();
      renderPage();
      if (page.asrConfigured && ['queued','running'].includes(page.state)) {
        const poll = ()=>{
          if (signal.aborted) return;
          if (document.hidden) timer = setTimeout(poll,6000);
          else void readPage();
        };
        timer = setTimeout(poll,6000);
      }
    } catch (error) {
      if (signal.aborted) return;
      page = null; dropAudio(); cards.clear(); notice('');
      foot.hidden = player.hidden = search.hidden = true; find.disabled = true;
      if (error.status===401 || error.code==='CUSTOMER_ACCESS_REVOKED') revoked?.();
      if ([401,403,404,409,410].includes(error.status)) refresh();
      const blank = node('div','ct-blank');
      blank.append(node('span','',error.message || '转写暂不可用'),button('重新读取',()=>{
        selectedIndex=null; active=null; seconds=0;
        void readPage();
      }));
      feed.replaceChildren(blank);
    } finally {
      fetching = false;
      if (!signal.aborted) controls();
    }
    if (signal.aborted || !page) return;
    if (jumpTo!=null) choose(lineAt(jumpTo));
    else if (tracking && page.lines.length) sync();
  }

  find.disabled = true;
  feed.append(node('div','ct-blank','正在读取转写…'));
  void readPage(selected == null ? null : {version:transcriptVersion,offset:Math.floor(selected/24)*24});
  function dispose() {
    if (signal.aborted) return;
    controller.abort(); clearTimeout(timer); resize?.disconnect();
    dropAudio(); dialog?.classList.remove('ct-dialog','ct-wide');
    host.replaceChildren();
  }
  return { dispose };
}

function callTranscriptStyles() {
  return `
dialog.sales-modal-box[data-variant="transcript"],dialog.chat-sheet.ct-dialog {
  padding:0; overflow:hidden; background:var(--bg,#fff); color:var(--ink,#18263b);
  width:min(826px,calc(100vw - 28px)); height:min(946px,90vh); height:min(946px,90dvh);
  max-height:94vh; max-height:94dvh; border-radius:15px;
}
dialog.chat-sheet.ct-dialog {width:min(100%,700px); border-radius:16px 16px 0 0;}
.call-replay-host {height:100%; width:100%; display:flex; min-height:0; flex:1; min-width:0;}
.ct-view {
  --ct-brand:#1967ed; --ct-soft:#d9eaff; --ct-sales:#152e50; --ct-feed:#f4f6f9; --ct-paper:#fff;
  --ct-ink:#18263b; --ct-sub:#536680; --ct-time:#6e809b; --ct-line:#e2e8f2; --ct-rail:#cbd6e6;
  --ct-uncertain:#915510; --ct-hint:#fff7e5; --ct-active:#1967ed;
  color:var(--ct-ink); background:var(--ct-paper); font-size:14px; line-height:1.55;
  display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;font-variant-numeric:tabular-nums;
  container-type:inline-size;text-align:left;position:relative;isolation:isolate;
}
[data-theme=dark] .ct-view, .dark .ct-view {
  --ct-feed:#161e2b; --ct-paper:#222d3d; --ct-ink:#ebf3ff; --ct-sub:#bdcce1; --ct-time:#a0b3cf;
  --ct-line:#364459; --ct-soft:#244675; --ct-sales:#e5f0ff; --ct-brand:#85b5ff; --ct-rail:#495c77;
  --ct-hint:#48351d; --ct-uncertain:#f8c572;
}
.ct-view * {box-sizing:border-box;}
.ct-view [hidden] {display:none!important;}
.ct-view .ct-bar,.ct-view .ct-meta,.ct-view .ct-title,.ct-view .ct-seek,.ct-view .ct-tools,.ct-view .ct-foot,
.ct-view .ct-state,.ct-view .ct-actions,.ct-view .ct-search {display:flex;align-items:center;gap:9px;min-width:0;}
.ct-view button.ct-button,.ct-view .ct-speed {
  min-height:30px;height:auto;border:none;background:transparent;color:var(--ct-sub);border-radius:6px;
  display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;
  padding:4px 6px;margin:0;box-shadow:none;white-space:nowrap;font:inherit;font-size:13px;line-height:1.5;
}
.ct-view button.ct-button:disabled {opacity:.42;cursor:default;}
.ct-view button.ct-button:hover:not(:disabled),.ct-view button.ct-button[aria-pressed=true] {
  background:var(--ct-soft);color:var(--ct-brand);
}
.ct-view button:focus-visible,.ct-view input:focus-visible,.ct-view select:focus-visible {outline:2px solid var(--ct-brand);outline-offset:1px;}
.ct-view svg {display:block;width:18px;height:18px;flex:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round;fill:none;}
.ct-view .ct-bar {padding:15px 22px;flex:none;border-bottom:1px solid var(--ct-line);gap:10px;}
.ct-view .ct-title {font-size:18px;font-weight:650;white-space:nowrap;flex:none;line-height:30px;}
.ct-view .ct-title svg {border-radius:10px;background:var(--ct-soft);padding:7px;width:35px;height:35px;color:var(--ct-brand);}
.ct-view .ct-divider {background:var(--ct-line);height:16px;width:1px;flex:none;}
.ct-view .ct-stamp,.ct-view .ct-count,.ct-view .ct-footer-note {font-size:13px;color:var(--ct-sub);white-space:nowrap;}
.ct-view .ct-push {margin-left:auto!important;}
.ct-view .ct-search {padding:7px 20px;border-bottom:1px solid var(--ct-line);font-size:12px;color:var(--ct-sub);}
.ct-view .ct-search input {color:var(--ct-ink);background:var(--ct-paper);border:1px solid var(--ct-line);min-width:40px;flex:1;width:auto;height:32px;border-radius:6px;padding:5px 9px;font:inherit;font-size:14px;}
.ct-view .ct-help {font-size:12px;color:var(--ct-sub);}
.ct-view .ct-player {flex:none;padding:16px 23px 11px;border-bottom:1px solid var(--ct-line);}
.ct-view .ct-seek {gap:16px;}
.ct-view button.ct-play,.ct-view button.ct-play:hover:not(:disabled) {
  border-radius:50%;background:var(--ct-active);color:white;width:44px;height:44px;flex:none;box-shadow:0 2px 8px #216ad829;
}
.ct-view .ct-play svg {width:21px;height:21px;stroke:none;fill:currentColor;}
.ct-view .ct-track {flex:1;height:44px;position:relative;min-width:0;--ct-position:0%;}
.ct-view .ct-track input {width:100%;height:100%;position:absolute;inset:0;opacity:0;cursor:pointer;margin:0;z-index:2;}
.ct-view .ct-track:focus-within {outline:2px solid var(--ct-brand);outline-offset:3px;border-radius:4px;}
.ct-view .ct-ruler {position:absolute;inset:0;display:flex;align-items:center;gap:2px;}
.ct-view .ct-ruler i {flex:1;background:var(--ct-rail);border-radius:2px;}
.ct-view .ct-ruler.ct-done {clip-path:inset(0 calc(100% - var(--ct-position)) 0 0);}
.ct-view .ct-done i {background:var(--ct-brand);}
.ct-view .ct-cursor {position:absolute;left:var(--ct-position);inset-block:0;width:2px;background:var(--ct-brand);box-shadow:0 0 0 2px var(--ct-paper);}
.ct-view .ct-cursor:before {content:"";display:block;width:7px;height:7px;position:absolute;left:-2.5px;top:0;border-radius:50%;background:var(--ct-brand);}
.ct-view .ct-clock {font:600 15px "Segoe UI",Arial,sans-serif;white-space:nowrap;font-variant-numeric:tabular-nums;}
.ct-view .ct-clock span {font-weight:400;font-size:14px;color:var(--ct-sub);}
.ct-view .ct-tools {gap:11px;margin-top:11px;}
.ct-view .ct-speed {max-width:112px;padding:3px 5px;background:var(--ct-paper);border:0;}
.ct-view .ct-switch {width:34px;height:20px;border-radius:16px;background:#abb8c9;display:inline-flex;align-items:center;padding:3px;}
.ct-view [aria-checked=true] .ct-switch {background:var(--ct-active);justify-content:flex-end;}
.ct-view .ct-switch:after {content:"";background:#fff;border-radius:50%;height:14px;width:14px;}
.ct-view .ct-panel {position:relative;flex:1;min-height:0;background:var(--ct-feed);}
.ct-view .ct-feed {position:absolute;inset:0;padding:18px 25px 24px;overflow:auto;overscroll-behavior:contain;scroll-padding:14px 0;scrollbar-width:thin;scrollbar-color:var(--ct-rail) transparent;}
.ct-view .ct-row {display:flex;align-items:flex-start;flex-direction:column;margin:0 0 16px;min-width:0;}
.ct-view .ct-row[data-side=sales] {align-items:flex-end;}
.ct-view .ct-row[data-side=unknown] {align-items:center;}
.ct-view .ct-row + .ct-row.ct-same {margin-top:-6px;}
.ct-view .ct-meta {font-size:13px;color:var(--ct-sub);min-height:20px;line-height:1.45;margin-bottom:5px;}
.ct-view .ct-meta time {font-size:12px;color:var(--ct-time);}
.ct-view [data-side=sales] .ct-meta {flex-direction:row-reverse;}
.ct-view [data-side=sales] .ct-meta b {color:var(--ct-brand);}
.ct-view [data-side=unknown] .ct-meta b {color:var(--ct-uncertain);}
.ct-view .ct-row .ct-bubble {
  font:inherit;font-size:15px;line-height:1.62;letter-spacing:.1px;color:var(--ct-ink);background:var(--ct-paper);
  max-width:74%;display:block;width:fit-content;height:auto;min-height:0;position:relative;text-align:left;
  padding:9px 15px;border:0;border-radius:10px;margin:0;white-space:pre-wrap;word-break:normal;overflow-wrap:anywhere;
  box-shadow:0 1px 2px #23395508,0 0 0 1px var(--ct-line);cursor:pointer;overflow:visible;
}
.ct-view .ct-row[data-side=sales] .ct-bubble {background:var(--ct-soft);color:var(--ct-sales);box-shadow:none;}
.ct-view .ct-row[data-side=unknown] .ct-bubble {background:var(--ct-hint);box-shadow:0 0 0 1px var(--ct-line);}
.ct-view .ct-row:not(.ct-same):not([data-side=unknown]) .ct-bubble:before {
  content:"";position:absolute;top:13px;left:-5px;width:11px;height:11px;transform:rotate(45deg);background:inherit;border-radius:2px;
}
.ct-view .ct-row[data-side=sales]:not(.ct-same) .ct-bubble:before {left:auto;right:-5px;}
.ct-view .ct-row button.ct-bubble:hover,.ct-view .ct-row.ct-selected .ct-bubble {box-shadow:0 0 0 1.5px var(--ct-brand);}
.ct-view .ct-row .ct-bubble:disabled {opacity:1;cursor:text;}
.ct-view .ct-row[data-active=true] .ct-bubble {color:white;background:var(--ct-active);box-shadow:0 4px 10px #1967ed1a;}
.ct-view .ct-row[data-active=true] time,.ct-view .ct-row[data-active=true] b {color:var(--ct-brand);}
.ct-view .ct-state {display:none;font-size:12px;color:var(--ct-brand);gap:5px;}
.ct-view [data-active=true] .ct-state {display:inline-flex;}
.ct-view .ct-bars {display:flex;align-items:center;height:14px;gap:2px;}
.ct-view .ct-bars i {display:block;width:2px;height:6px;border-radius:2px;background:currentColor;}
.ct-view .ct-bars i:nth-child(2) {height:13px;}
.ct-view .ct-bars i:nth-child(3) {height:9px;}
.ct-view .ct-bars i:nth-child(4) {height:15px;}
.ct-view.ct-playing [data-active=true] .ct-bars i {animation:ct-pulse .65s ease-in-out infinite alternate;}
.ct-view.ct-playing [data-active=true] .ct-bars i:nth-child(2n) {animation-delay:-.45s;}
@keyframes ct-pulse {from{transform:scaleY(.42)}to{transform:scaleY(1)}}
@media(prefers-reduced-motion:reduce){.ct-view .ct-bars i{animation:none!important}}
.ct-view .ct-actions {flex-wrap:wrap;margin-top:4px;}
.ct-view .ct-actions button {color:var(--ct-brand);}
.ct-view .ct-alert {padding:6px 16px;text-align:center;font-size:13px;color:var(--ct-uncertain);background:var(--ct-hint);}
.ct-view .ct-blank {display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;min-height:100%;padding:12px;color:var(--ct-sub);text-align:center;}
.ct-view button.ct-page,.ct-view .ct-blank button {display:flex;margin:3px auto 12px;color:var(--ct-brand);}
.ct-view .ct-foot {flex:none;min-height:52px;padding:7px 20px calc(7px + env(safe-area-inset-bottom,0px));border-top:1px solid var(--ct-line);}
.ct-view .ct-bubble.ct-document:disabled{opacity:1;cursor:text;user-select:text;}
.ct-view .ct-meta{flex-wrap:wrap;overflow-wrap:anywhere;}
.ct-view .ct-edit-person{font-size:11px;color:var(--ct-time);}
.ct-view .ct-scene{align-self:center;font-size:12px;color:var(--ct-time);margin:6px;}
.ct-view .ct-foot svg {height:15px;width:15px;}
.ct-view .ct-footer-note {font-size:12px;display:flex;align-items:center;gap:6px;}
.ct-view .ct-foot .ct-pages {color:var(--ct-time);font-size:12px;}
.ct-view button.ct-return {position:absolute;bottom:14px;right:24px;padding:7px 12px;color:var(--ct-brand);background:var(--ct-paper);box-shadow:0 1px 10px #172b4933;border-radius:25px;}
.ct-view mark {background:#ffe39a;color:#17283e;border-radius:3px;}
dialog.ct-dialog.ct-wide {width:min(1120px,97vw);height:95dvh;max-height:95dvh;}
@container (max-width:600px) {
  .ct-view .ct-bar {padding:10px 12px;gap:6px;}
  .ct-view .ct-title {font-size:16px;gap:6px;}
  .ct-view .ct-title svg {width:30px;height:30px;padding:6px;}
  .ct-view .ct-bar .ct-divider,.ct-view .ct-expand,.ct-view .ct-count,.ct-view .ct-quiet,.ct-view .ct-volume {display:none!important;}
  .ct-view .ct-stamp {font-size:11px;}
  .ct-view .ct-player {padding:10px 13px 6px;}
  .ct-view .ct-seek {gap:11px;}
  .ct-view button.ct-play {width:36px;height:36px;}
  .ct-view .ct-track {height:34px;}
  .ct-view .ct-clock,.ct-view .ct-clock span {font-size:12px;}
  .ct-view .ct-tools {justify-content:space-between;gap:3px;margin-top:4px;}
  .ct-view .ct-tools .ct-divider,.ct-view .ct-step span {display:none;}
  .ct-view .ct-tools .ct-button,.ct-view .ct-speed {padding:3px 2px;font-size:12px;min-height:36px;gap:4px;}
  .ct-view .ct-tools .ct-push {margin-left:0!important;}
  .ct-view .ct-step svg {width:20px;height:20px;}
  .ct-view .ct-step {width:30px;}
  .ct-view .ct-switch {width:28px;height:17px;padding:2px;}
  .ct-view .ct-switch:after {width:13px;height:13px;}
  .ct-view .ct-feed {padding:14px 16px 18px;}
  .ct-view .ct-row .ct-bubble {font-size:14px;line-height:1.6;max-width:83%;padding:9px 12px;}
  .ct-view .ct-meta {gap:6px;font-size:12px;}
  .ct-view .ct-foot {padding-inline:10px;gap:4px;min-height:44px;}
  .ct-view .ct-foot button.ct-button {font-size:12px;padding:3px;gap:3px;}
  .ct-view .ct-footer-note {font-size:11px;gap:3px;}
  .ct-view .ct-search {padding:5px 12px;gap:4px;}
}
@container (max-width:380px) {
  .ct-view .ct-tools .ct-repeat svg,.ct-view .ct-foot .ct-pages,.ct-view .ct-stamp .ct-year {display:none;}
  .ct-view .ct-foot button.ct-button {gap:0;}
  .ct-view .ct-tools .ct-speed {max-width:76px;}
}
@media(max-width:640px){dialog.sales-modal-box[data-variant="transcript"]{width:calc(100vw - 12px);height:95dvh;max-height:95dvh;}}
`;
}
// Only display an internal actor's name when an already authorized record
// matches the ID. A previous owner must not be relabeled as the current owner.
function resolveAgentName(actor, agents = []) {
  const value = typeof actor === 'string' ? actor.trim() : '';
  if (!value) return '未知操作人';
  const name = Array.isArray(agents) && agents.find(item =>
    item?.id === value && typeof item.name === 'string' && item.name.trim() && !/^P-/i.test(item.name.trim()))?.name;
  return name ? name.trim() : /^P-/i.test(value) ? '未知操作人' : value;
}

function timelineActor(event, customer, viewer) {
  const actor = event.actorName || event.actor;
  if (!actor) return '未记录操作人';
  return resolveAgentName(actor,[{id:customer?.ownerId,name:customer?.ownerName},viewer]);
}
// 上传前在本机压缩聊天截图：宽度超过 1080 的等比缩小，统一转 JPEG，减少上传和识别的数据量。
// 压不小、解不开或超出画布上限时原样上传；逐张处理，避免手机内存吃紧。
// 手机端和电脑端共用（电脑端构建时去掉 export），本文件不能有 import，顶层名字要带前缀免得和电脑端撞名。
const compressMaxWidth = 1080;
const compressQuality = 0.85;
const compressMaxPixels = 16_000_000;
const compressKeepBelow = 400 * 1024;

async function compressScreenshot(file) {
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file;
  if (file.type && !file.type.startsWith('image/')) return file;
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, compressMaxWidth / bitmap.width);
    if (scale === 1 && file.size <= compressKeepBelow) return file;
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    if (!width || !height || width * height > compressMaxPixels) return file;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', compressQuality));
    canvas.width = 0;
    canvas.height = 0;
    if (!blob || blob.size >= file.size) return file;
    const name = (file.name || 'screenshot').replace(/\.[^./]*$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close?.();
  }
}

async function compressScreenshots(files) {
  const ready = [];
  for (const file of Array.from(files || [])) ready.push(await compressScreenshot(file));
  return ready;
}
// 长截图切段：只切明显的长图，每段约 2000 像素高，尽量在气泡之间的纯色空白处下刀（不重叠，免得下一段带半截气泡）；
// 找不到空白时硬切，相邻段重叠 240 像素，保证每个气泡至少完整出现在一段里。
// 切出来的段只用来识别，原图照常上传留作证据。手机端和电脑端共用（电脑端构建时去掉 export）。
// 本文件不能有 import：电脑端是直接拼接源码的。
const sliceMinRatio = 2.4;
const sliceTarget = 2000;
const sliceSearch = 360;
const sliceGapRows = 10;
const sliceOverlapGap = 0;
const sliceOverlapBlind = 240;
const sliceMaxParts = 8;

// 中等高度的截图优先整图处理，避免多次模型调用；窄而长的聊天仍需切段。
function sliceNeeded(width, height) {
  return width > 0 && height > 0 && height / width >= sliceMinRatio && (height >= 3200 || height / width >= 4);
}

// 纯函数：给定原图高度和「在 [from, to) 里找一处空白、返回下刀位置或 null」，算出各段的纵向范围。
function planSlices(width, height, findGap) {
  if (!sliceNeeded(width, height)) return [];
  const count = Math.min(sliceMaxParts, Math.ceil(height / sliceTarget));
  const step = height / count;
  const cuts = [];
  for (let k = 1; k < count; k++) {
    const want = Math.round(step * k);
    const previous = cuts.length ? cuts[cuts.length - 1].y : 0;
    const from = Math.max(previous + sliceTarget / 2, want - sliceSearch);
    const to = Math.min(height - sliceTarget / 2, want + sliceSearch);
    const gap = from < to ? findGap(Math.round(from), Math.round(to), want) : null;
    cuts.push(gap == null ? { y: want, gap: false } : { y: gap, gap: true });
  }
  const parts = [];
  for (let k = 0; k <= cuts.length; k++) {
    const start = k === 0 ? 0 : cuts[k - 1].y - (cuts[k - 1].gap ? sliceOverlapGap : sliceOverlapBlind);
    const end = k === cuts.length ? height : cuts[k].y;
    parts.push({ top: Math.max(0, start), height: Math.min(height, end) - Math.max(0, start) });
  }
  return parts;
}

// 一行像素是否「空白」：横向抽样，和这一行左侧的底色相差都很小。
function sliceBlankRow(data, width, row) {
  const base = row * width * 4;
  const x0 = Math.floor(width * 0.04), x1 = Math.ceil(width * 0.96);
  const r = data[base + x0 * 4], g = data[base + x0 * 4 + 1], b = data[base + x0 * 4 + 2];
  for (let x = x0; x < x1; x += 3) {
    const i = base + x * 4;
    if (Math.abs(data[i] - r) > 6 || Math.abs(data[i + 1] - g) > 6 || Math.abs(data[i + 2] - b) > 6) return false;
  }
  return true;
}

// 在 [from, to) 里找连续空白行，返回离 want 最近的一段空白的中线；没有就返回 null。
function sliceFindGap(context, width, from, to, want) {
  const data = context.getImageData(0, from, width, to - from).data;
  let best = null, run = 0;
  for (let row = 0; row <= to - from; row++) {
    if (row < to - from && sliceBlankRow(data, width, row)) { run++; continue; }
    if (run >= sliceGapRows) {
      const middle = from + row - Math.ceil(run / 2);
      if (best == null || Math.abs(middle - want) < Math.abs(best - want)) best = middle;
    }
    run = 0;
  }
  return best;
}

// 把一张图切成若干段 JPEG；不是长图、解不开或浏览器不支持时返回空数组（只传原图）。
async function sliceScreenshot(file) {
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return [];
  let bitmap = null;
  const canvas = document.createElement('canvas');
  try {
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!sliceNeeded(width, height)) return [];
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return [];
    context.drawImage(bitmap, 0, 0);
    const plan = planSlices(width, height, (from, to, want) => sliceFindGap(context, width, from, to, want));
    const parts = [];
    const piece = document.createElement('canvas');
    piece.width = width;
    for (const [index, range] of plan.entries()) {
      piece.height = range.height;
      const target = piece.getContext('2d');
      target.fillStyle = '#fff';
      target.fillRect(0, 0, width, range.height);
      target.drawImage(canvas, 0, range.top, width, range.height, 0, 0, width, range.height);
      const blob = await new Promise(resolve => piece.toBlob(resolve, 'image/jpeg', 0.85));
      if (!blob) return [];
      const name = (file.name || 'screenshot').replace(/\.[^./]*$/, '') + '-part' + (index + 1) + '.jpg';
      parts.push({ file: new File([blob], name, { type: 'image/jpeg' }), part: index, parts: plan.length, top: range.top, height: range.height });
    }
    piece.width = piece.height = 0;
    return parts;
  } catch {
    return [];
  } finally {
    canvas.width = canvas.height = 0;
    bitmap?.close?.();
  }
}

// 一批原图依次切段，结果带上所属原图序号。逐张处理，避免手机内存吃紧。
async function sliceScreenshots(files) {
  const all = [];
  // Reserve space for multipart boundaries. A partial set of segments is
  // invalid, so an oversized image falls back to its full upload as a unit.
  const originals = Array.from(files || []);
  let remaining = 64 * 1024 * 1024 - 256 * 1024 - originals.reduce((n,file)=>n+file.size,0);
  for (const [image, file] of originals.entries()) {
    if (remaining <= 0) break;
    const pieces = await sliceScreenshot(file);
    const bytes = sliceUploadBytes(pieces, remaining);
    if (!bytes) continue;
    remaining -= bytes;
    for (const part of pieces) all.push({ ...part, image });
  }
  return all;
}

function sliceUploadBytes(pieces, remaining) {
  if (!pieces.length || pieces.length > sliceMaxParts) return 0;
  let bytes = 0;
  for (const { file } of pieces) {
    if (!(file.size > 0) || file.size > 10 * 1024 * 1024) return 0;
    bytes += file.size;
  }
  return bytes <= remaining ? bytes : 0;
}

// Do not infer the number of original files from the number of VLM calls.
function screenshotDraftImages(item, localFiles) {
  const remote = item.originalUrls || [];
  const count = item.originalCount ?? Math.max(remote.length, localFiles?.length || 0,
    ...(item.messages || []).map(m => Number.isInteger(m.imageIndex) ? m.imageIndex + 1 : 0));
  const originals = Array.from({length:count}, (_,i) => localFiles?.[i] || remote[i] || null);
  return { multiImage: count > 1, originals: originals.some(Boolean) ? originals : [] };
}
    const styles = `
      /* Attio / Linear Modern Light Precision CRM — Exact Twin of Boss Board */
      .sales-native {
        --bg: #ffffff;
        --surface: #f8f9fb;
        --surface-hover: #f3f5f8;
        --card: #ffffff;
        --panel: #ffffff;
        --glass-strong: #ffffff;
        --soft: #f8f9fb;
        --well: #f4f5f8;
        --well-hover: #eceef3;
        --ink: #111318;
        --heading: #1c1f26;
        --muted: #5c6370;
        --subtle: #8b93a2;
        --line: #eaecef;
        --line-soft: #f2f3f6;
        --line-strong: #d9dde5;
        --track: #eceef2;
        --cta-bg: #111318;
        --cta-fg: #ffffff;
        --pill-active-bg: #ffffff;
        --pill-active-shadow: 0 1px 2px rgba(17, 19, 24, 0.06);
        --blue: #266df0;
        --blue-soft: rgba(38, 109, 240, 0.08);
        --blue-stroke: rgba(38, 109, 240, 0.22);
        --green: #18a058;
        --green-soft: rgba(24, 160, 88, 0.08);
        --green-stroke: rgba(24, 160, 88, 0.22);
        --orange: #d97706;
        --orange-soft: rgba(217, 119, 6, 0.09);
        --orange-stroke: rgba(217, 119, 6, 0.24);
        --red: #e5484d;
        --red-soft: rgba(229, 72, 77, 0.08);
        --red-stroke: rgba(229, 72, 77, 0.24);
        --purple: #7c5cff;
        --purple-soft: rgba(124, 92, 255, 0.08);
        --purple-stroke: rgba(124, 92, 255, 0.22);
        --gold: #b45309;
        --gold-soft: rgba(245, 158, 11, 0.10);
        --gold-stroke: rgba(217, 119, 6, 0.28);
        --radius: 10px;
        --radius-sm: 7px;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        color-scheme: light;
        color: var(--ink);
        background: var(--bg);
        height: 100%;
        min-height: 100dvh;
        overflow: auto;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
        font-feature-settings: "cv02", "cv03", "cv04", "cv11";
      }

      /* Clean Neutral Charcoal Dark Toggle (Zero Glow — Full Surface Coverage) */
      .sales-native[data-theme="dark"] {
        color-scheme: dark;
        --bg: #0b0c0e;
        --surface: #111317;
        --surface-hover: #17191f;
        --card: #0b0c0e;
        --panel: #0b0c0e;
        --glass-strong: #111317;
        --soft: #111317;
        --well: #16181d;
        --well-hover: #1e2128;
        --ink: #f3f4f6;
        --heading: #e4e6eb;
        --muted: #98a0ad;
        --subtle: #6d7482;
        --line: #1e2128;
        --line-soft: #171a20;
        --line-strong: #2b303a;
        --track: #1f2229;
        --cta-bg: #f3f4f6;
        --cta-fg: #0b0c0e;
        --pill-active-bg: #22252d;
        --pill-active-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
        --blue: #5c9dff;
        --blue-soft: rgba(92, 157, 255, 0.12);
        --blue-stroke: rgba(92, 157, 255, 0.28);
        --green: #30c472;
        --green-soft: rgba(48, 196, 114, 0.12);
        --green-stroke: rgba(48, 196, 114, 0.28);
        --orange: #f59e0b;
        --orange-soft: rgba(245, 158, 11, 0.12);
        --orange-stroke: rgba(245, 158, 11, 0.28);
        --red: #f87171;
        --red-soft: rgba(248, 113, 113, 0.13);
        --red-stroke: rgba(248, 113, 113, 0.28);
        --purple: #a78bfa;
        --purple-soft: rgba(167, 139, 250, 0.12);
        --purple-stroke: rgba(167, 139, 250, 0.28);
        --gold: #fbbf24;
        --gold-soft: rgba(251, 191, 36, 0.13);
        --gold-stroke: rgba(251, 191, 36, 0.30);
      }
      .sales-native[data-theme="dark"] .sales-page,
      .sales-native[data-theme="dark"] .sales-cmdbar {
        background: #0b0c0e;
        color: #f3f4f6;
      }
      .sales-native[data-theme="dark"] input,
      .sales-native[data-theme="dark"] select,
      .sales-native[data-theme="dark"] textarea {
        color-scheme: dark;
      }
      .sales-native input[type="date"],
      .sales-native input[type="time"],
      .sales-native input[type="datetime-local"] {
        color-scheme: light;
      }
      .sales-native[data-theme="dark"] input[type="date"],
      .sales-native[data-theme="dark"] input[type="time"],
      .sales-native[data-theme="dark"] input[type="datetime-local"] {
        color-scheme: dark;
      }

      .sales-native *, .sales-native *::before, .sales-native *::after { box-sizing: border-box; }
      .sales-glyph { flex: none; display: inline-block; }

      /* Full-bleed architectural canvas — blends natively beside Harness left sidebar */
      .sales-page {
        width: 100%;
        min-height: 100%;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }

      /* Single-Row 48px Attio Sticky Command Topbar (Exact Boss Board Twin) */
      .sales-cmdbar {
        position: sticky;
        top: 0;
        z-index: 25;
        min-height: 48px;
        padding: 0 20px;
        background: var(--bg);
        border-bottom: 1px solid var(--line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      /* V3.1 轻量 5 模块兜底栏（仅在未接入 Harness 路线 1 侧栏或握手超时时显示） */
      .sales-fallback-bar {
        position: sticky;
        top: 0;
        z-index: 26;
        min-height: 44px;
        padding: 0 16px;
        background: var(--bg);
        border-bottom: 1px solid var(--line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .sales-fallback-nav {
        display: flex;
        align-items: center;
        gap: 4px;
        overflow-x: auto;
      }
      .sales-fallback-item {
        height: 30px;
        padding: 0 11px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--muted);
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        white-space: nowrap;
      }
      .sales-fallback-item:hover { background: var(--surface-hover); color: var(--ink); }
      .sales-fallback-item[aria-current="page"] { background: var(--blue-soft); color: var(--blue); font-weight: 600; }
      .sales-fallback-tools { display: flex; align-items: center; gap: 6px; flex: none; }
      .sales-module-shell {
        max-width: 1120px;
        width: 100%;
        margin: 0 auto;
        padding: 20px 24px 32px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .sales-module-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--line);
      }
      .sales-module-head h2 { margin: 0; font-size: 17px; font-weight: 600; color: var(--heading); }
      .sales-cmdbar-left { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; min-width: 0; }
      .sales-cmdbar-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .sales-brand-pill {
        display: inline-flex; align-items: center; gap: 7px;
        font-size: 13.5px; font-weight: 600; color: var(--ink); letter-spacing: -0.015em; white-space: nowrap;
      }
      .sales-brand-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); flex: none; }
      .sales-vdiv { width: 1px; height: 16px; background: var(--line); flex: none; }

      /* Attio Underline Primary Tabs (2 Main Views: 客户工作台 | 日报与总表) */
      .sales-tabs { display: flex; align-items: center; gap: 2px; }
      .sales-tab {
        position: relative;
        display: inline-flex; align-items: center; gap: 5px;
        height: 48px; padding: 0 11px;
        border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer;
        transition: color 120ms ease; white-space: nowrap;
      }
      .sales-tab:hover { color: var(--ink); }
      .sales-tab[aria-current="page"] { color: var(--ink); font-weight: 600; }
      .sales-tab[aria-current="page"]::after {
        content: "";
        position: absolute; left: 11px; right: 11px; bottom: 0;
        height: 2px; border-radius: 2px 2px 0 0; background: var(--ink);
      }

      .sales-acct-select {
        height: 28px; padding: 0 9px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg);
        color: var(--heading); font: inherit; font-size: 12px; font-weight: 500;
        cursor: pointer; max-width: 175px;
      }
      .sales-acct-select:hover { background: var(--surface); }
      .sales-acct-select option { background: var(--bg); color: var(--ink); }

      /* Precision Buttons */
      .sales-button {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        height: 30px; padding: 0 12px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg);
        color: var(--heading); font: inherit; font-size: 12px; font-weight: 500;
        text-decoration: none; cursor: pointer; transition: background 120ms ease; white-space: nowrap;
      }
      .sales-button:hover:not(:disabled) { background: var(--surface-hover); }
      .sales-button:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-primary {
        background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); font-weight: 500;
      }
      .sales-primary:hover:not(:disabled) { opacity: 0.88; background: var(--cta-bg); }
      .sales-small-button, .sales-quiet {
        height: 25px; padding: 0 9px; font-size: 11.5px; border-radius: 6px;
        border: 1px solid var(--line); background: var(--bg); color: var(--muted);
        font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      }
      .sales-small-button:hover:not(:disabled), .sales-quiet:hover:not(:disabled) {
        background: var(--surface); color: var(--ink); border-color: var(--line-strong);
      }
      .sales-quiet:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-link-button {
        border: 0; background: transparent; color: var(--blue); font: inherit; font-weight: 500;
        cursor: pointer; padding: 2px 4px; border-radius: 4px; text-align: left;
      }
      .sales-link-button:hover { background: var(--blue-soft); }

      .sales-cmd-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        height: 28px; padding: 0 10px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg);
        color: var(--heading); font: inherit; font-size: 12px; font-weight: 500;
        text-decoration: none; cursor: pointer; transition: background 120ms ease; white-space: nowrap;
      }
      .sales-cmd-btn:hover:not(:disabled) { background: var(--surface-hover); }
      .sales-cmd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-cmd-btn[data-icon-only="true"] { width: 28px; padding: 0; }
      .sales-cmd-btn[data-tone="primary"] { background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); }
      .sales-cmd-btn[data-tone="primary"]:hover:not(:disabled) { opacity: 0.88; background: var(--cta-bg); }
      .sales-cmd-btn[data-tone="danger"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-kbd {
        font-size: 10px; padding: 1px 4px; border-radius: 4px;
        background: var(--surface); border: 1px solid var(--line); color: var(--subtle);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .sales-icon-button {
        width: 28px; height: 28px; border-radius: 7px; border: 1px solid var(--line);
        background: transparent; color: var(--muted); display: inline-flex; align-items: center;
        justify-content: center; cursor: pointer; padding: 0;
      }
      .sales-icon-button:hover { background: var(--surface); color: var(--ink); }

      /* Attio Restrained 21px Badges & Grades */
      .sales-pill {
        display: inline-flex; align-items: center; gap: 4px;
        height: 21px; padding: 0 7px; border-radius: 6px;
        font-size: 11px; font-weight: 500;
        background: var(--surface); color: var(--muted); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-pill[data-tone="green"] { background: var(--green-soft); color: var(--green); border-color: var(--green-stroke); }
      .sales-pill[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-pill[data-tone="red"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-pill[data-tone="blue"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-pill[data-tone="purple"] { background: var(--purple-soft); color: var(--purple); border-color: var(--purple-stroke); }
      .sales-pill[data-tone="muted"] { opacity: 0.7; }

      .sales-grade {
        display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 5px;
        font-size: 11px; font-weight: 600; background: var(--surface); color: var(--muted); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-grade[data-grade="S"] { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-stroke); }
      .sales-grade[data-grade="A"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-grade[data-grade="B"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-grade[data-grade="C"] { background: var(--surface); color: var(--subtle); }

      /* Calm Neutral-First Tags (No Rainbow Soup!) */
      .sales-tag-pills { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
      .sales-tag-pill {
        display: inline-flex; align-items: center; gap: 4px;
        height: 22px; padding: 0 8px; border-radius: 6px; font-size: 11px;
        background: var(--well); color: var(--heading); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-tag-pill[data-kind="system"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-tag-pill[data-kind="product"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-tag-pill[data-kind="custom"] { background: var(--surface); color: var(--heading); border-color: var(--line-strong); }
      .sales-meta-flag {
        font-size: 11px; font-weight: 500; color: var(--muted);
        padding: 1px 6px; border-radius: 5px; background: var(--well); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-meta-flag[data-tone="warn"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-v2-chip-remove { border: 0; background: transparent; color: inherit; font-size: 13px; line-height: 1; padding: 0 2px; cursor: pointer; opacity: 0.65; }
      .sales-v2-chip-remove:hover { opacity: 1; }

      .sales-muted { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-warning { margin: 0; font-size: 12px; color: var(--orange); line-height: 1.5; }
      .sales-label { font-size: 11.5px; color: var(--subtle); }
      .sales-dot-state { width: 6px; height: 6px; border-radius: 50%; display: inline-block; margin-right: 7px; background: var(--subtle); flex: none; }
      .sales-dot-state[data-tone="red"] { background: var(--red); }
      .sales-dot-state[data-tone="orange"] { background: var(--orange); }
      .sales-dot-state[data-tone="green"] { background: var(--green); }
      .sales-feedback {
        margin: 0; padding: 8px 12px; border-radius: 7px;
        background: var(--green-soft); color: var(--green); border: 1px solid var(--green-stroke);
        font-size: 12px;
      }
      .sales-feedback[data-error="true"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-banner {
        margin: 0; padding: 8px 20px; border-bottom: 1px solid var(--orange-stroke);
        background: var(--orange-soft); color: var(--orange); font-size: 12px;
      }
      .sales-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .sales-empty { margin: 0; padding: 32px 16px; text-align: center; font-size: 12.5px; color: var(--subtle); }

      .sales-pipeline-receipt {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 9px 12px; border-radius: 8px; background: var(--green-soft);
        border: 1px solid var(--green-stroke); color: var(--green); font-size: 12px; font-weight: 500;
      }
      .sales-gap-ask-btn {
        height: 22px; padding: 0 7px; border-radius: 5px; font: inherit; font-size: 11px; font-weight: 500;
        border: 1px solid var(--blue-stroke); background: var(--blue-soft); color: var(--blue);
        cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
      }
      .sales-gap-ask-btn:hover { background: var(--blue); color: #fff; }


      /* Filters & Search */
      .sales-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-chips { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .sales-chip {
        display: inline-flex; align-items: center; gap: 4px;
        height: 24px; padding: 0 8px; border-radius: 6px;
        border: 1px solid var(--line); background: transparent;
        color: var(--muted); font: inherit; font-size: 11px; font-weight: 500; cursor: pointer;
        white-space: nowrap;
      }
      .sales-chip:hover { color: var(--ink); background: var(--surface); }
      .sales-chip[aria-pressed="true"] { background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); font-weight: 500; }
      .sales-chip small { font-variant-numeric: tabular-nums; opacity: 0.78; }
      .sales-date-chip { position: relative; overflow: hidden; }
      .sales-date-chip input[type="date"] { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
      .sales-date-chip[data-selected="true"] { background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); }

      .sales-search-field {
        display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 10px;
        border-radius: 7px; background: var(--surface); border: 1px solid var(--line);
        color: var(--subtle); width: 100%;
      }
      .sales-search-field:focus-within { border-color: var(--line-strong); background: var(--bg); }
      .sales-search-field input { border: 0; outline: 0; background: transparent; color: var(--ink); font: inherit; font-size: 12px; width: 100%; }

      /* Attio Queue Rows — Strict 3-Line Ceiling, Faint Cobalt Active Bar */
      .sales-items { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-customer-row {
        width: 100%; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto;
        align-items: start; gap: 10px; padding: 11px 14px;
        border: 0; border-bottom: 1px solid var(--line-soft);
        background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
        transition: background 100ms ease;
      }
      .sales-customer-row:hover { background: var(--surface); }
      .sales-customer-row[data-selected="true"] {
        background: var(--blue-soft);
        box-shadow: inset 2.5px 0 0 var(--blue);
      }
      .sales-tile {
        width: 28px; height: 28px; border-radius: 7px;
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 12px; font-weight: 600; flex: none;
        background: var(--well); color: var(--heading); border: 1px solid var(--line);
      }
      .sales-item-main { display: grid; gap: 2px; min-width: 0; }
      .sales-item-title > span:first-child { min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
      .sales-item-title { display: flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; color: var(--ink); }
      .sales-row-headline svg { vertical-align: -2px; margin-right: 4px; }
      .sales-row-headline { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-row-meta { font-size: 11px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-item-side { display: grid; justify-items: end; gap: 4px; font-size: 11px; color: var(--subtle); font-variant-numeric: tabular-nums; flex: none; }

      /* 1-Line Attio Borderless Inline Property Strip (Zero Heavy Box Bloat) */
      .sales-ctx-strip {
        display: flex; align-items: center; gap: 2px; flex-wrap: wrap;
        margin-left: -6px;
      }
      .sales-ctx-chip {
        position: relative;
        display: inline-flex; align-items: center; gap: 5px;
        min-height: 26px; padding: 2px 8px; border-radius: 6px;
        background: transparent; border: 1px solid transparent;
        font-size: 12px; color: var(--heading); max-width: 100%;
        transition: background 110ms ease, border-color 110ms ease;
      }
      .sales-ctx-chip + .sales-ctx-chip::before {
        content: ""; position: absolute; left: -1px; top: 6px; bottom: 6px;
        width: 1px; background: var(--line);
      }
      .sales-ctx-chip:hover { background: var(--surface); border-color: var(--line); }
      .sales-ctx-chip:hover::before, .sales-ctx-chip:hover + .sales-ctx-chip::before { opacity: 0; }
      .sales-ctx-k { color: var(--subtle); font-size: 11px; flex: none; }
      .sales-ctx-val { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; }
      .sales-ctx-btn {
        display: inline-flex; align-items: center; gap: 3px;
        border: 0; background: transparent; color: var(--ink); font: inherit; font-weight: 500;
        padding: 0 2px; border-radius: 4px; cursor: pointer; max-width: 240px;
      }
      .sales-ctx-btn span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-ctx-btn:hover { color: var(--blue); }
      .sales-ctx-caret { color: var(--subtle); font-size: 10px; opacity: 0.65; }

      .sales-composer-chips {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      }
      .sales-composer-dates {
        display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap;
      }

      .sales-rail-card { background: var(--bg); padding: 12px 13px; }

      /* Compact Single-Column 6-Dim Portrait inside 332px Rail */
      .sales-portrait-wrap { display: grid; gap: 8px; }
      .sales-portrait-summary-bar {
        padding: 10px 12px; border-radius: var(--radius); background: var(--bg); border: 1px solid var(--line);
        display: grid; gap: 4px;
      }
      .sales-portrait-summary-text { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
      .sales-portrait-grid {
        display: grid; grid-template-columns: 1fr;
        border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden;
        background: var(--bg);
      }
      .sales-portrait-card {
        padding: 10px 12px; border-bottom: 1px solid var(--line-soft);
        display: grid; gap: 4px; align-content: start;
        transition: background 110ms ease;
      }
      .sales-portrait-card:hover { background: var(--surface); }
      .sales-portrait-card:last-child { border-bottom: 0; }
      .sales-portrait-card.is-empty-card { background: transparent; }
      .sales-portrait-card.is-empty-card:hover { background: var(--surface); }
      .sales-portrait-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--subtle); }
      .sales-portrait-head .sales-actions { opacity: 0.35; transition: opacity 120ms ease; }
      .sales-portrait-card:hover .sales-portrait-head .sales-actions,
      .sales-portrait-card:focus-within .sales-portrait-head .sales-actions { opacity: 1; }
      .sales-portrait-label { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-portrait-val { font-size: 12.5px; font-weight: 500; line-height: 1.45; color: var(--ink); }
      .sales-portrait-val.is-empty { color: var(--subtle); font-weight: 400; font-size: 12px; }
      .sales-portrait-quote { font-size: 11px; color: var(--muted); padding-left: 8px; border-left: 2px solid var(--line-strong); }
      .sales-portrait-cand {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 8px; border-radius: 6px; background: var(--orange-soft); color: var(--orange);
        border: 1px solid var(--orange-stroke); font-size: 11px;
      }

      /* Restrained Sections, AI Strip (2px Cobalt Left Bar), Key Facts */
      .sales-soft-card, .sales-section {
        padding: 14px 16px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 10px;
      }
      .sales-redline-warn {
        display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
        padding: 6px 10px; border-radius: 6px;
        background: var(--orange-soft); color: var(--orange); border: 1px solid var(--orange-stroke);
        font-size: 11.5px; font-weight: 500;
      }

      /* Slim Inline AI Suggestion Strip (Cobalt Accent, No Giant Card Bloat) */
      .sales-ai-strip {
        display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
        padding: 10px 14px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line); border-left: 2.5px solid var(--blue);
      }
      .sales-ai-strip-body { display: grid; gap: 3px; min-width: 0; flex: 1; }
      .sales-ai-strip-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12.5px; color: var(--ink); }
      .sales-ai-badge {
        display: inline-flex; align-items: center; gap: 4px;
        font-size: 11px; font-weight: 600; color: var(--blue);
      }
      .sales-ai-strip-reason { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
      .sales-ai-strip-quote { font-size: 11.5px; color: var(--subtle); font-style: italic; }
      .sales-ai-strip-ops { display: flex; align-items: center; gap: 6px; flex: none; }
      .sales-ai-accept { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); height: 27px; padding: 0 11px; }
      .sales-ai-accept:hover:not(:disabled) { background: var(--blue); color: #fff; border-color: var(--blue); }

      .sales-quick-chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-quick-chip {
        height: 24px; padding: 0 9px; border-radius: 6px;
        border: 1px solid var(--line); background: var(--bg); color: var(--muted);
        font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer;
      }
      .sales-quick-chip:hover { color: var(--ink); border-color: var(--line-strong); background: var(--surface); }
      .sales-quick-chip[aria-pressed="true"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); font-weight: 600; }
      .sales-quick-note-row { display: flex; gap: 8px; align-items: center; }
      .sales-quick-note-row input {
        flex: 1; height: 34px; padding: 0 11px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink);
        font: inherit; font-size: 12.5px;
      }
      .sales-quick-note-row input:focus { outline: none; border-color: var(--blue); }
      .sales-quick-note-row .sales-primary { height: 34px; padding: 0 14px; }

      /* Tab 3 Inverted Compact Media Toolbar + Direct Stream */
      .sales-evidence-stream { display: grid; gap: 12px; }
      .sales-timeline-block { display: grid; gap: 10px; }

      .sales-form { display: grid; gap: 10px; }
      .sales-form label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      .sales-form input:not([type="checkbox"]):not([type="radio"]),
      .sales-form select,
      .sales-form textarea {
        width: 100%; padding: 7px 10px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink);
        font: inherit; font-size: 12.5px;
      }
      .sales-form input:focus, .sales-form select:focus, .sales-form textarea:focus { outline: none; border-color: var(--blue); }
      .sales-daily-plan { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }

      /* Disclosures, Evidence & Events */
      .sales-disclosure { padding: 12px 0; border-top: 1px solid var(--line-soft); display: grid; gap: 10px; }
      .sales-disclosure summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--heading); list-style: none; display: flex; align-items: center; justify-content: space-between; }
      .sales-disclosure summary::-webkit-details-marker { display: none; }
      .sales-disclosure summary::after { content: "▸"; color: var(--subtle); font-size: 12px; transition: transform 140ms ease; }
      .sales-disclosure[open] > summary::after { transform: rotate(90deg); }
      .sales-daily input[type="date"], .sales-daily select {
        height: 28px; padding: 0 9px; border-radius: 7px; border: 1px solid var(--line-strong);
        background: var(--bg); color: var(--ink); font: inherit; font-size: 12px;
      }
      .sales-v2-evidence { list-style: none; margin: 0; padding: 0; display: grid; gap: 15px; }
      .sales-v2-evidence li { max-width: 88%; font-size: 14px; line-height: 1.6; min-width: 0; display: grid; justify-items: start; justify-self: start; gap: 5px; }
      .sales-v2-evidence li[data-side="sales"] { justify-self: end; justify-items: end; }
      .sales-v2-evidence li p { margin: 0; padding: 8px 12px; border-radius: 2px 10px 10px 10px; background: var(--surface); border: 1px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; box-sizing: border-box; }
      .sales-v2-evidence li[data-side="sales"] p { background: var(--blue-soft); border-color: var(--blue-stroke); border-radius: 10px 2px 10px 10px; }
      .sales-v2-evidence li small { grid-row: 1; font-size: 11.5px; color: var(--muted); }
      .sales-v2-recordings { display: grid; gap: 7px; padding: 10px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line); }
      .sales-v2-recording-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12px; }
      .sales-v2-answer { display: grid; gap: 10px; }
      .sales-v2-text { margin: 0; font-size: 13px; line-height: 1.65; white-space: pre-wrap; color: var(--ink); }
      .sales-v2-draft-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-v2-refs { margin: 0; padding-left: 16px; font-size: 11.5px; color: var(--muted); display: grid; gap: 3px; }
      .sales-v2-refs a { color: var(--blue); text-decoration: none; }
      .sales-v2-refs a:hover { text-decoration: underline; }
      .sales-v2-redline blockquote { margin: 0; padding: 8px 12px; border-radius: 6px; background: var(--bg); border-left: 2.5px solid var(--red); font-size: 12.5px; }
      .sales-shot-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
      .sales-events { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 1px solid var(--line); display: grid; gap: 10px; }
      .sales-events li { position: relative; padding: 0; font-size: 12.5px; display: grid; gap: 2px; line-height: 1.5; }
      .sales-events li::before {
        content: ""; position: absolute; left: -18px; top: 6px;
        width: 7px; height: 7px; border-radius: 50%; background: var(--line-strong); border: 2px solid var(--bg);
      }
      .sales-events li:first-child::before { background: var(--blue); }

      /* ======================================================================
         Reports, Daily & Feishu Customer Master Workspace
         ====================================================================== */
      .sales-daily { padding: 18px 20px 36px; display: grid; gap: 16px; align-content: start; }
      .sales-daily-upload {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 10px 14px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line);
      }
      .sales-daily-table { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); }
      .sales-native table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .sales-native th {
        text-align: left; font-size: 11px; font-weight: 500; color: var(--subtle);
        background: var(--surface); padding: 8px 12px; border-bottom: 1px solid var(--line); white-space: nowrap;
      }
      .sales-native td { padding: 10px 12px; border-bottom: 1px solid var(--line-soft); font-variant-numeric: tabular-nums; }
      .sales-native tbody tr:last-child td, .sales-native tbody tr:last-child th { border-bottom: 0; }
      .sales-native tbody tr:hover td, .sales-native tbody tr:hover th { background: var(--surface); }
      .sales-native tfoot th, .sales-native tfoot td {
        border-top: 1px solid var(--line); border-bottom: 0; background: var(--surface); font-weight: 600;
      }

      /* Visual Reports Funnel Strip & Inline Cell Comparison Bars */
      .sales-report-funnel {
        padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius);
        background: var(--bg); display: grid; gap: 10px;
      }
      .sales-funnel-steps {
        display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px;
      }
      .sales-funnel-step {
        padding: 10px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 5px;
      }
      .sales-funnel-step-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; color: var(--muted); }
      .sales-funnel-step strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; color: var(--ink); }
      .ds-metric-label { display:inline-flex; align-items:center; color:var(--muted); font-size:13px; gap:6px; }
      .ds-metric-label svg { width:15px; height:15px; color:var(--blue); }
      .ds-setup-hint { display:grid; justify-items:start; gap:8px; padding:18px; background:var(--surface); border-radius:10px; border:1px solid var(--line); }
      .ds-setup-hint strong { font-size:14px; }
      .sales-cell-bar { display: grid; gap: 4px; min-width: 72px; }
      .sales-cell-bar-val { font-weight: 500; font-variant-numeric: tabular-nums; color: var(--ink); }
      .sales-cell-track { height: 4px; border-radius: 99px; background: var(--track); overflow: hidden; }
      .sales-cell-fill { height: 100%; border-radius: 99px; background: var(--blue); }
      .sales-cell-fill[data-tone="green"] { background: var(--green); }
      .sales-cell-fill[data-tone="purple"] { background: var(--purple); }
      .sales-cell-fill[data-tone="orange"] { background: var(--orange); }

      /* Clean Linear/iOS Toggle Switch for Slim Settings */
      .sales-switch-row {
        display: flex; align-items: center; justify-content: space-between; gap: 20px;
        min-height: 48px; padding: 11px 0; border-bottom: 1px solid var(--line-soft); cursor: pointer;
      }
      .sales-switch-row:last-child { border-bottom: 0; }
      .sales-switch-copy { display: grid; gap: 2px; min-width: 0; flex: 1; }
      .sales-switch-copy span { font-size: 13px; font-weight: 500; color: var(--ink); line-height: 1.4; }
      .sales-switch-copy small { font-size: 11.5px; color: var(--subtle); line-height: 1.45; }
      .sales-switch-input {
        appearance: none; -webkit-appearance: none; flex: none;
        width: 34px; height: 20px; border-radius: 99px; background: var(--line-strong);
        position: relative; cursor: pointer; transition: background 140ms ease; margin: 0;
      }
      .sales-switch-input::after {
        content: ""; position: absolute; top: 2px; left: 2px;
        width: 16px; height: 16px; border-radius: 50%; background: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); transition: transform 140ms ease;
      }
      .sales-switch-input:checked { background: var(--blue); }
      .sales-switch-input:checked::after { transform: translateX(14px); }
      .sales-switch-input:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-section-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .sales-section-title h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--heading); }
      .sales-sync-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .sales-sync-head h2 { margin: 0; font-size: 16px; font-weight: 600; }
      .sales-team-alert {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding: 9px 12px; border-bottom: 1px solid var(--line-soft); font-size: 12.5px;
      }
      .sales-team-person { display: inline-flex; align-items: center; gap: 8px; }
      .sales-team-person small { display: block; font-size: 11px; color: var(--subtle); font-weight: 400; }
      .sales-deals { display: grid; gap: 10px; }
      .sales-deals h2 { margin: 0; font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
      .sales-deals h2 small { font-size: 11.5px; font-weight: 400; color: var(--subtle); }
      .sales-deal-card { padding: 12px 14px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface); display: grid; gap: 8px; }
      .sales-deal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .sales-deal-form { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
      .sales-deal-form label { display: grid; gap: 3px; font-size: 11px; color: var(--muted); }
      .sales-deal-form input { padding: 6px 8px; border-radius: 6px; border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink); font: inherit; font-size: 12px; }
      .sales-deal-recent { padding: 10px 14px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--bg); }
      .sales-deal-recent summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--heading); }
      .sales-deal-recent ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; }
      .sales-deal-recent li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid var(--line-soft); font-size: 12.5px; }
      .sales-deal-recent li small { color: var(--subtle); margin-left: 6px; }
      .sales-facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; margin: 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); }
      .sales-facts dt { font-size: 11px; color: var(--subtle); }
      .sales-facts dd { margin: 2px 0 0; font-size: 13px; color: var(--ink); }
      .sales-transfer-tally { margin: 0; display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted); }

      /* ======================================================================
         Antigravity / Harness Native Flat-Row Overlay Modals & Settings Center
         ====================================================================== */
      .sales-modal-box {
        border: 1px solid var(--line-strong); border-radius: 12px; padding: 18px 20px;
        width: min(760px, calc(100vw - 32px)); max-height: 88vh; overflow: auto;
        background: var(--glass-strong); color: var(--ink);
        box-shadow: 0 20px 56px rgba(17, 19, 24, 0.16);
        outline: none;
      }
      .sales-modal-box:focus { outline: none; }
      .sales-native[data-theme="dark"] .sales-modal-box { box-shadow: 0 24px 64px rgba(0, 0, 0, 0.56); }
      .sales-modal-box::backdrop { background: rgba(17, 19, 24, 0.28); }
      .sales-native[data-theme="dark"] .sales-modal-box::backdrop { background: rgba(0, 0, 0, 0.56); }
      .sales-modal-box[data-variant="settings"] {
        width: min(940px, calc(100vw - 36px));
        height: min(690px, calc(100vh - 48px));
        padding: 0; overflow: hidden;
      }
      .sales-modal-box[data-variant="cmdk"] { width: min(540px, calc(100vw - 32px)); padding: 12px; }

      .sales-set { display: grid; grid-template-columns: 212px minmax(0, 1fr); height: 100%; min-height: 520px; }
      .sales-set-nav {
        padding: 16px 10px 14px; background: var(--surface); border-right: 1px solid var(--line);
        display: flex; flex-direction: column; gap: 1px; overflow-y: auto;
      }
      .sales-set-nav h2 { margin: 0 10px 6px; font-size: 13.5px; font-weight: 600; color: var(--ink); letter-spacing: -0.01em; }
      .sales-set-group { font-size: 11px; font-weight: 500; color: var(--subtle); padding: 12px 10px 4px; }
      .sales-set-item {
        display: flex; align-items: center; gap: 8px; height: 31px; padding: 0 10px;
        border-radius: 7px; border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; text-align: left; text-decoration: none;
        transition: background 110ms ease, color 110ms ease;
      }
      .sales-set-item svg { opacity: 0.72; flex: none; }
      .sales-set-item:hover { background: var(--well); color: var(--ink); }
      .sales-set-item:hover svg { opacity: 0.92; }
      /* Clean Harness / Antigravity flat neutral active pill — zero box border or drop shadow */
      .sales-set-item[aria-current="page"] {
        background: var(--well-hover); color: var(--ink); font-weight: 600;
        border: 0; box-shadow: none;
      }
      .sales-set-item[aria-current="page"] svg { opacity: 1; color: var(--ink); }
      .sales-set-badge { margin-left: auto; padding: 0 5px; height: 17px; border-radius: 5px; background: var(--orange-soft); color: var(--orange); font-size: 10.5px; font-weight: 600; display: inline-flex; align-items: center; }
      .sales-set-admin-link { margin-top: auto; padding-top: 0; }
      .sales-set-logout { margin-top: 2px; color: var(--red); }
      .sales-set-nav .sales-set-logout:first-of-type { margin-top: auto; }
      .sales-set-admin-link + .sales-set-logout { margin-top: 2px; }

      .sales-set-main {
        padding: 24px 32px 36px; overflow-y: auto; display: flex; flex-direction: column; gap: 0;
        background: var(--bg);
      }
      /* Universal clean form control normalization inside Settings — zero raw browser inputs */
      .sales-set-main input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
      .sales-set-main select,
      .sales-set-main textarea {
        height: 31px; padding: 0 10px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink);
        font: inherit; font-size: 12.5px; line-height: 1.4;
        transition: border-color 120ms ease, box-shadow 120ms ease;
      }
      .sales-set-main textarea { height: auto; padding: 7px 10px; line-height: 1.5; }
      .sales-set-main input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):focus,
      .sales-set-main select:focus,
      .sales-set-main textarea:focus {
        outline: none; border-color: var(--blue); box-shadow: 0 0 0 2.5px var(--blue-soft);
      }
      .sales-set-main input:disabled,
      .sales-set-main select:disabled,
      .sales-set-main textarea:disabled { opacity: 0.52; cursor: not-allowed; }

      .sales-set-head {
        display: grid; gap: 4px; position: relative;
        padding: 0 36px 16px 0; margin-bottom: 6px;
        border-bottom: 1px solid var(--line);
      }
      .sales-set-close { position: absolute; right: 0; top: -2px; }
      .sales-set-close .sales-icon-button { border: 0; background: transparent; color: var(--muted); }
      .sales-set-close .sales-icon-button:hover { background: var(--well); color: var(--ink); }
      .sales-set-crumb { border: 0; background: transparent; color: var(--blue); font: inherit; font-size: 12px; font-weight: 500; padding: 0; cursor: pointer; justify-self: start; }
      .sales-set-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-set-title h1 { margin: 0; font-size: 17px; font-weight: 600; color: var(--ink); letter-spacing: -0.02em; }
      .sales-set-head p { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.5; }

      /* Flat Native Hairline Section & Row Primitives (ZERO box-in-box nesting) */
      .sales-set-stack { display: grid; gap: 0; }
      .sales-nset-section { display: grid; gap: 0; }
      .sales-nset-section + .sales-nset-section,
      .sales-nset-section + .sales-nset-disclosure,
      .sales-nset-disclosure + .sales-nset-section { margin-top: 12px; }
      .sales-nset-heading {
        display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
        padding: 14px 0 8px; border-bottom: 1px solid var(--line);
      }
      .sales-nset-section:first-child > .sales-nset-heading { padding-top: 6px; }
      .sales-nset-heading h3 {
        margin: 0; font-size: 12px; font-weight: 600; color: var(--muted); letter-spacing: 0.01em;
      }
      .sales-nset-heading small { font-size: 11.5px; color: var(--subtle); font-weight: 400; }

      .sales-nset-row {
        display: flex; align-items: center; justify-content: space-between; gap: 20px;
        min-height: 50px; padding: 11px 0; border-bottom: 1px solid var(--line-soft);
      }
      .sales-nset-row:last-child { border-bottom: 0; }
      .sales-nset-row.is-top { align-items: flex-start; }
      .sales-nset-row.is-stack { flex-direction: column; align-items: stretch; gap: 8px; padding: 12px 0; }
      .sales-nset-row.is-clickable {
        width: 100%; border: 0; border-bottom: 1px solid var(--line-soft); background: transparent;
        color: var(--ink); font: inherit; text-align: left; cursor: pointer;
        border-radius: 0; transition: background 110ms ease;
      }
      .sales-nset-row.is-clickable:hover {
        background: var(--surface);
        box-shadow: -10px 0 0 var(--surface), 10px 0 0 var(--surface);
        border-radius: 6px;
      }
      .sales-nset-row.is-clickable:last-child { border-bottom: 0; }

      .sales-nset-meta { display: grid; gap: 2px; min-width: 0; flex: 1; }
      .sales-nset-label { font-size: 13px; font-weight: 500; color: var(--ink); line-height: 1.4; display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .sales-nset-sub { font-size: 11.5px; color: var(--subtle); line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
      .sales-nset-ctrl { display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }
      .sales-nset-val { font-size: 12.5px; color: var(--heading); font-weight: 500; text-align: right; }
      .sales-nset-input-md { width: 240px; max-width: 100%; }
      .sales-nset-input-sm { width: 240px; max-width: 100%; font-variant-numeric: tabular-nums; }
      .sales-nset-inline-form { display: flex; align-items: center; gap: 8px; width: 100%; }
      .sales-nset-inline-form input { flex: 1; min-width: 0; }

      .sales-nset-status {
        display: inline-flex; align-items: center; gap: 6px;
        font-size: 12px; font-weight: 500; color: var(--muted); white-space: nowrap;
      }
      .sales-nset-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--subtle); flex: none; }
      .sales-nset-status[data-tone="green"] { color: var(--green); }
      .sales-nset-status[data-tone="green"] .sales-nset-dot { background: var(--green); }
      .sales-nset-status[data-tone="orange"] { color: var(--orange); }
      .sales-nset-status[data-tone="orange"] .sales-nset-dot { background: var(--orange); }
      .sales-nset-status[data-tone="red"] { color: var(--red); }
      .sales-nset-status[data-tone="red"] .sales-nset-dot { background: var(--red); }
      .sales-nset-icon {
        width: 28px; height: 28px; border-radius: 7px; flex: none;
        display: inline-flex; align-items: center; justify-content: center;
        background: var(--surface); color: var(--heading);
      }
      .sales-nset-chev { color: var(--subtle); font-size: 14px; line-height: 1; margin-left: 2px; }
      .sales-nset-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px; color: var(--heading); background: var(--surface);
        padding: 3px 8px; border-radius: 6px; overflow-wrap: anywhere;
      }

      /* Clean Flat Tree Browser & Collapsible Disclosures (NO nested card chrome) */
      .sales-nset-tree {
        padding: 10px 0 6px; border-bottom: 1px solid var(--line-soft); display: grid; gap: 6px;
      }
      .sales-nset-tree-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        font-size: 11.5px; color: var(--subtle); padding: 4px 0;
      }
      .sales-nset-disclosure {
        padding: 11px 0; border-top: 1px solid var(--line-soft); border-bottom: 1px solid var(--line-soft);
        display: grid; gap: 8px;
      }
      .sales-nset-disclosure + .sales-nset-disclosure { border-top: 0; }
      .sales-nset-disclosure > summary {
        cursor: pointer; list-style: none; font-size: 12.5px; font-weight: 500; color: var(--heading);
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
      }
      .sales-nset-disclosure > summary::-webkit-details-marker { display: none; }
      .sales-nset-disclosure > summary::after { content: "▸"; color: var(--subtle); font-size: 12px; transition: transform 130ms ease; }
      .sales-nset-disclosure[open] > summary::after { transform: rotate(90deg); }
      .sales-nset-disclosure-body { padding: 4px 0 4px 12px; border-left: 2px solid var(--line-soft); display: grid; gap: 8px; }

      /* Flat Member / Account Rows (PeoplePanel & WecomAccountsManager) */
      .sales-nset-member {
        display: grid; gap: 6px; padding: 12px 0; border-bottom: 1px solid var(--line-soft);
        background: transparent; border-top: 0; border-left: 0; border-right: 0; border-radius: 0;
      }
      .sales-nset-member:last-of-type { border-bottom: 0; }
      .sales-nset-member-name { font-size: 13px; font-weight: 600; color: var(--ink); line-height: 1.35; }
      .sales-nset-member-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      }
      .sales-nset-member-controls {
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .sales-nset-member-controls label {
        display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted);
      }
      .sales-nset-acc-fields {
        display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) auto; gap: 8px; align-items: end;
      }
      .sales-nset-acc-fields label { display: grid; gap: 4px; font-size: 11px; line-height: 1.35; color: var(--subtle); }
      .sales-nset-acc-fields input, .sales-nset-acc-fields select { width: 100%; }
      .sales-work-id.sales-nset-member { margin:10px 0; padding:14px; border:1px solid var(--line); border-radius:12px; gap:11px; }
      .sales-work-id[data-alert=true] { border-left:3px solid #d97706; }
      .sales-work-id summary { color:var(--blue); cursor:pointer; font-size:12px; }
      .sales-work-id[data-alert=true] summary { color:#b96912; }
      .sales-work-id details .sales-nset-acc-fields { display:flex; gap:10px; flex-wrap:wrap; }
      .sales-work-id details label { flex:1 1 126px; }
      .sales-id-primary { padding:3px 7px; border-radius:6px; color:var(--blue); background:rgba(38,109,240,.08); }
      .sales-acl-stages { display:flex; gap:8px; flex-wrap:wrap; padding:12px 0 6px; font-size:12px; }
      .sales-acl-stages span { border-radius:7px; background:rgba(217,119,6,.1); color:#b96912; padding:5px 9px; }
      .sales-acl-stages [data-ok=true] { background:rgba(24,160,88,.09); color:#16905c; }
      .sales-acq { display:grid; grid-template-columns:repeat(auto-fit,minmax(128px,1fr)); gap:14px;
        margin:8px 0 16px; padding:16px; border-radius:12px; border:1px solid var(--line); background:var(--surface); }
      .sales-acq b { font-size:20px; margin-right:4px; font-variant-numeric:tabular-nums; }
      .sales-acq div:nth-child(2) b { color:var(--blue); }
      .sales-acq small:first-child { display:block; margin-bottom:6px; }
      .sales-acq small,.sales-acq p { color:var(--muted); font-size:12px; }
      .sales-acq p { grid-column:1/-1; margin:0; border-top:1px solid var(--line); padding-top:10px; }

      /* Segmented 2-option AI Mode Picker (Zero bulky card boxes) */
      .sales-nset-choices {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px 0 6px;
      }
      .sales-nset-choice {
        padding: 11px 13px; border-radius: 8px; border: 1px solid var(--line); background: transparent;
        color: var(--ink); font: inherit; text-align: left; display: grid; gap: 3px; cursor: pointer;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .sales-nset-choice:hover { background: var(--surface); border-color: var(--line-strong); }
      .sales-nset-choice[aria-pressed="true"] { border-color: var(--blue); background: var(--blue-soft); }
      .sales-nset-choice strong { font-size: 12.5px; font-weight: 600; color: var(--ink); }
      .sales-nset-choice small { font-size: 11.5px; color: var(--muted); line-height: 1.45; }

      /* Knowledge preview */
      .sales-nset-quote {
        margin: 8px 0 0; padding: 2px 0 2px 12px; border-left: 2px solid var(--line-strong);
        display: grid; gap: 5px;
      }
      .sales-nset-quote a { font-size: 12.5px; font-weight: 600; color: var(--blue); text-decoration: none; }
      .sales-nset-quote a:hover { text-decoration: underline; }
      .sales-nset-quote p { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.6; }

      .sales-nset-footer {
        display: flex; align-items: center; justify-content: flex-end; gap: 8px;
        margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line);
      }
      .sales-nset-hint { margin: 6px 0 0; font-size: 11.5px; color: var(--subtle); line-height: 1.5; }
      .sales-nset-rate { font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ink); }
      .sales-nset-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; padding: 10px 0; }
      .sales-nset-grid2 label { display: grid; gap: 4px; font-size: 11.5px; color: var(--muted); }
      .sales-nset-grid2 input, .sales-nset-grid2 select { width: 100%; }

      /* Keep backwards-compatible flat styling if legacy classes appear anywhere in Settings */
      .sales-set-card { padding: 0; border-radius: 0; background: transparent; border: 0; display: grid; gap: 0; }
      .sales-set-card h3 { margin: 0; padding: 14px 0 8px; border-bottom: 1px solid var(--line); font-size: 12px; font-weight: 600; color: var(--muted); }
      .sales-set-field { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      .sales-readonly { border: 0; padding: 0; margin: 0; }
      .sales-readonly-note { margin: 0 0 10px; padding: 8px 12px; border-radius: 7px; background: var(--orange-soft); color: var(--orange); font-size: 12px; }

      /* Command Palette (Ctrl+K) */
      .sales-cmdk-list { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 2px; max-height: 360px; overflow-y: auto; }
      .sales-cmdk-item {
        width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding: 8px 10px; border-radius: 7px; border: 0; background: transparent;
        color: var(--ink); font: inherit; font-size: 12.5px; cursor: pointer; text-align: left;
      }
      .sales-cmdk-item:hover, .sales-cmdk-item[data-active="true"] { background: var(--surface); }
      .sales-cmdk-foot {
        margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line);
        display: flex; align-items: center; gap: 14px; font-size: 11px; color: var(--subtle);
      }

      /* Onboarding */
      .sales-onboarding { min-height: 70vh; display: grid; place-items: center; padding: 24px; background: var(--surface); }
      .sales-onboarding-inner {
        width: min(460px, 100%); padding: 26px; border-radius: 12px;
        background: var(--bg); border: 1px solid var(--line); display: grid; gap: 12px;
      }

      @media (max-width: 1020px) {
        .sales-deal-form, .sales-funnel-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 680px) {
        .sales-deal-form, .sales-funnel-steps { grid-template-columns: 1fr; }
      }
      /* Follow-up queue and task-specific result controls. */
      .sales-plan-dialog small { color: var(--muted); font-size: 11.5px; font-weight: 400; }
      .sales-plan-row:hover { background: var(--surface-hover); }
      .sales-plan-row:disabled { opacity: .6; cursor: default; }
      .sales-plan-panel .sales-actions { flex-wrap: wrap; }
      .sales-plan-panel .sales-plan-item { padding: 12px; border-radius: 9px; background: var(--bg); border: 1px solid var(--line); }
      .sales-plan-panel .sales-plan-item .sales-toolbar { align-items: center; }
      .sales-plan-panel .sales-plan-item strong { font-size: 13.5px; }
      .sales-plan-panel .sales-plan-item summary { color: var(--blue); font-size: 12px; }
      .sales-native .sales-page[data-followups] { height: 100dvh; min-height: 0; overflow: hidden; }
      .sales-plan-warn { color: var(--orange); font-size: 12px; line-height: 1.5; }
      .sales-plan-alert {
        background: var(--blue-soft); color: var(--blue); padding: 6px 16px; font-size: 12px;
        display: flex; align-items: center; gap: 9px; flex-wrap: wrap; border-bottom: 1px solid var(--blue-stroke);
      }
      .sales-plan-alert strong { max-width: min(540px, 100%); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .sales-plan-dialog, .sales-plan-form { display: grid; gap: 12px; min-width: 0; }
      .sales-plan-dialog > *, .sales-plan-form > * { min-width: 0; }
      .sales-plan-dialog .sales-muted { margin: 0; }
      .sales-plan-filters { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-plan-filters [aria-pressed="true"] { color: var(--blue); border-color: var(--blue-stroke); background: var(--blue-soft); }
      .sales-plan-search { display: grid; grid-template-columns: minmax(0,1fr) minmax(108px, 22%); gap: 9px; }
      .sales-plan-form input, .sales-plan-form select, .sales-plan-search input, .sales-plan-search select {
        box-sizing: border-box; min-width: 0; width: 100%; font: inherit; font-size: 13px;
        padding: 7px 9px; background: var(--bg); color: var(--ink); border: 1px solid var(--line-strong); border-radius: 7px;
      }
      .sales-plan-rows { max-height: 47vh; overflow: auto; min-height: 60px; }
      .sales-plan-row {
        display: grid; grid-template-columns: 91px minmax(0,1fr) auto 12px; gap: 9px; align-items: center;
        padding: 12px 6px; text-align: left; width: 100%; border: 0; border-bottom: 1px solid var(--line);
        cursor: pointer; font: inherit; font-size: 13px; background: var(--bg); color: var(--ink);
        font-variant-numeric: tabular-nums; overflow-wrap: anywhere; white-space: normal; line-height: 1.5;
      }
      .sales-plan-row .sales-pill { justify-self: start; }
      .sales-plan-row > span:nth-child(2) { min-width: 0; }
      .sales-plan-row small.sales-plan-warn { display: block; color: var(--orange); }
      .sales-plan-row > svg { transform: rotate(-90deg); }
      .sales-modal-box[data-variant="plan-edit"] { width: min(470px, calc(100vw - 28px)); }
      .sales-modal-box[data-variant="plan-edit"] .v-plan-footer { position: sticky; bottom: -18px; z-index: 1;
        background: var(--bg); padding: 10px 0 16px; margin-bottom: -16px; border-top: 1px solid var(--line); }
      @media(max-height:850px) {
        .sales-modal-box[data-variant="plan-edit"] { max-height: calc(100dvh - 32px); }
        .sales-modal-box[data-variant="plan-edit"] .sales-plan-form { gap: 8px; }
      }
      .sales-plan-form .v-plan-smart { border: 1px solid var(--blue-stroke); border-radius: 10px; padding: 10px; display: grid; gap: 7px; background: var(--blue-soft); }
      .v-plan-smart > * { min-width: 0; }
      .sales-plan-form .v-plan-smart textarea { box-sizing: border-box; font: inherit; resize: vertical; min-width: 0; width: 100%; padding: 7px 9px; background: var(--bg); border: 1px solid var(--line); border-radius: 7px; font-size: 12px; color: var(--ink); }
      .sales-plan-form .v-choice { min-width: 0; justify-content: flex-start; font-size: 12px; }
      .sales-plan-form .v-choice[aria-pressed=true] { background: var(--blue-soft); border-color: var(--blue-stroke); color: var(--blue); }
      .v-plan-smart .v-draft-choices { display: grid; min-width: 0; gap: 4px; }
      .v-plan-smart .v-draft-choices .v-choice[aria-pressed=true] { background: var(--bg); }
      .sales-plan-form .v-due-tip { color: var(--blue); font-size: 12px; display: flex; align-items: center; gap: 6px; }
      .sales-plan-form .v-day-choices { justify-content: flex-end; flex-wrap: wrap; gap: 5px; margin-top: -5px; }
      .sales-plan-form .v-day-choices .v-choice { min-height: 24px; padding-block: 0; }
      .sales-visual .composeFoot .v-extract { color: var(--blue); gap: 3px; padding-inline: 4px; flex-shrink: 0; }
      @media (max-width: 464px) {
        .sales-plan-form .v-plan-smart .row { flex-wrap: wrap; }
        .sales-plan-form .v-plan-smart .row .txt { margin-left: auto; }
        .sales-visual .composeFoot .v-extract svg { display: none; }
        .sales-visual .composeFoot:has(.v-extract) small { display: none; }
      }
      .sales-plan-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
      .sales-plan-form label { display: grid; gap: 4px; min-width: 0; color: var(--muted); font-size: 12px; }
      .sales-plan-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
      .sales-plan-panel > .sales-toolbar strong { font-size: 13px; }
      .sales-plan-panel .sales-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 5px; }
      .sales-plan-panel summary, .sales-legacy-quick summary { font-size: 12px; cursor: pointer; color: var(--muted); }
      .sales-plan-panel .sales-muted { font-size: 12px; line-height: 1.6; margin: 0; }
      .sales-plan-item { border-top: 1px solid var(--line); padding-top: 10px; display: grid; gap: 6px; overflow-wrap: anywhere; }
      .sales-plan-panel .sales-plan-item[data-focused="true"] { border-color: var(--blue-stroke); box-shadow: inset 2px 0 var(--blue); }
      .sales-plan-item strong { flex: 1; min-width: 86px; font-size: 13px; line-height: 1.6; }
      .sales-plan-panel .sales-actions { gap: 5px; }
      .sales-plan-panel .sales-button { padding-inline: 7px; }
      .sales-plan-results { padding: 7px 0; border-top: 1px dashed var(--line-strong); }
      .sales-plan-label { display: flex; align-items: center; gap: 5px; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--heading); }
      .sales-plan-panel blockquote, .sales-plan-form blockquote { border-left: 2px solid var(--blue-stroke); margin: 5px 0; font-size: 12px; background: var(--surface); padding: 7px; color: var(--muted); overflow-wrap: anywhere; }
      .sales-legacy-quick[open] summary { margin-bottom: 8px; }
      @media (max-width: 600px) {
        .sales-plan-row { grid-template-columns: auto minmax(0,1fr); padding: 9px 1px; }
        .sales-plan-row > span:nth-child(3) { grid-column: 2; color: var(--muted); }
        .sales-plan-row > svg { display: none; }
      }
      .sales-view-switch-bar {
        display: flex; align-items: center; justify-content: flex-end; gap: 8px;
        padding: 4px 14px; border-bottom: 1px solid var(--line); background: var(--surface);
      }
    `;
    // UI v4 · 2026-12-12 可视化工作台。仅作用于销售工作台，不向宿主、日报和其它插件注入通用规则。
    const visualWorkbenchStyles = `
      /* 通话补录 */
      dialog.call-edit { box-sizing:border-box; width:min(430px,94vw); max-height:85dvh; margin:auto; padding:18px; overflow:auto; border:1px solid var(--line,#dce1e9); border-radius:14px; color:var(--ink,#243040); background:var(--bg,#fff); font:14px/1.55 system-ui,sans-serif; overflow-wrap:anywhere; }
      dialog.call-edit::backdrop { background:#13223752; }
      .call-form:not([hidden]) { display:grid; grid-template-columns:minmax(0,1fr); gap:9px; }
      .call-edit>.call-line { margin-bottom:12px; justify-content:space-between; }
      .call-line:not([hidden]) { display:flex; gap:7px; align-items:center; flex-wrap:wrap; }
      .call-edit :is(select,input,textarea,audio) { box-sizing:border-box; width:100%; min-width:0; }
      .call-edit :is(select,input,textarea,button),.call-line button,.call-drop { color:inherit; font:inherit; border:1px solid var(--line,#d9dfe8); border-radius:8px; padding:7px 9px; background:var(--bg,#fff); }
      .call-edit button,.call-line button,.call-drop { font-size:13px; color:var(--blue,#2165ca); cursor:pointer; white-space:normal; overflow-wrap:anywhere; }
      .call-edit button.primary { background:var(--blue,#2165ca); color:white; }
      .call-edit :is([role=alert],[data-warn=true]) { color:var(--red,#b84731); }
      .call-edit button:disabled { opacity:.6; }
      .call-drop { box-sizing:border-box; display:block; border-style:dashed; margin-block:4px; width:100%; max-width:100%; background:var(--blue-soft,#eef5ff); text-align:center; }
      .call-line .call-drop { width:auto; }
      @media(pointer:coarse){ .call-edit button,.call-line button,.call-drop { min-height:40px; } .call-edit :is(input,select,textarea) { font-size:16px; } }
      .sales-visual .call-gap { min-height:16px; flex:none; align-self:center; padding:0 12px; margin-block:-8px; font-size:11px; opacity:0; color:var(--blue); border:0; background:var(--bg); z-index:1; border-radius:6px; }
      .sales-visual .call-gap:is(:hover,:focus-visible,[data-drag]),.sales-visual .call-drop[data-drag] { opacity:1; background:var(--blue-soft); }
      .sales-visual .call-position { align-self:stretch; overflow-wrap:anywhere; }
      .sales-visual .call-position .call-line { justify-content:center; }
      @media(pointer:coarse){.sales-visual .call-gap { opacity:1; min-height:32px; margin-block:-4px; }}

      .sales-visual {
        --quiet: #606978; --focus: #195fcd; --warn: #ab5a03; --ok: #107946; --err: #ce313e;
        font-size: 13px; line-height: 1.54; background: var(--bg); color: var(--ink);
        font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased;
        display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative;
      }
      /* Keep the action surface compact; details and historical tools open on demand. */
      .sales-visual .v-title { background: none; border: 0; padding: 0; min-height: 0; text-align: left; color: var(--ink); }
      .sales-visual .v-title:hover { color: var(--focus); }
      .sales-visual .v-title.v-truncate { justify-content: flex-start; overflow: hidden; }
      .sales-visual .stepNode { padding: 0; }
      .sales-visual .v-no-time { margin: auto; z-index: 1; border-inline: 12px solid var(--bg); background: var(--bg); color: var(--muted); font-size: 12px; }
      .sales-visual .v-resume { padding: 4px 18px; border-bottom: 1px solid var(--line); }
      .sales-visual .v-account { max-width: 180px; }
      .sales-visual .v-next { width: 100%; padding: 10px; }
      .sales-visual .v-empty { grid-column: 2 / -1; }
      .sales-visual .v-more { position: relative; }
      .sales-visual .v-more > summary { text-align: center; width: 29px; height: 28px; list-style: none; display: grid; place-items: center; border-radius: 7px; cursor: pointer; }
      .sales-visual .v-more > summary::-webkit-details-marker { display: none; }
      .sales-visual .v-more[open] > summary, .sales-visual .v-more > summary:hover { background: var(--surface-hover); }
      .sales-visual .v-menu { z-index: 12; position: absolute; width: min(350px, 87vw); background: var(--bg); right: 0; top: 34px; border: 1px solid var(--line-strong); border-radius: 10px; padding: 8px 12px; max-height: 60dvh; overflow: auto; box-shadow: 0 8px 24px #14192019; }
      .sales-visual .v-menu .sales-ctx-strip { margin: 6px 0; }
      .sales-visual .v-menu .sales-tag-pills, .sales-visual .v-menu details { margin: 9px 0; }
      .sales-visual .v-menu .sales-quick-chips { flex-wrap: wrap; }
      .sales-visual .v-more .opt { gap: 8px; }
      .sales-visual .v-more .opt > svg:first-child { margin-left: 0; }
      .sales-visual .v-transcript-open { padding: 0; min-height: 20px; font-size: 12px; }
      .sales-visual .v-fact-origin { display: grid; gap: 4px; padding: 10px; border: 1px solid var(--line); background: var(--surface); border-radius: 9px; }
      .sales-visual .v-fact-origin b { font-size: 14px; overflow-wrap: anywhere; }
      .sales-visual .v-pop { margin-top: 12px; display: grid; gap: 12px; overflow-wrap: anywhere; }
      .sales-visual .sales-modal-box { font-size: 13px; }
      .sales-visual .v-new-plan { min-height: 21px; height: 21px; gap: 2px; padding: 0 5px; font-size: 11.5px; font-weight: 500;
        background: var(--blue-soft); border: 1px solid var(--blue-stroke); color: var(--focus); border-radius: 6px; }
      .sales-visual .v-new-plan svg { width: 13px; height: 13px; }
      .sales-visual .v-new-plan:hover { background: var(--blue); color: #fff; }
      .sales-visual .v-plan-overlap { padding: 8px 10px; margin: 0; background: var(--orange-soft, var(--surface)); border-radius: 8px; display: grid; gap: 6px; font-size: 12px; color: var(--warn); }
      .sales-visual .v-plan-overlap button { padding: 1px 6px; min-height: 24px; }
      .sales-visual .v-plan-advice { border-radius: 8px; background: var(--blue-soft); padding: 8px 10px; margin-top: 8px; overflow-wrap: anywhere; }
      .sales-visual .v-plan-advice small { display: block; margin-top: 5px; }
      .sales-visual .v-review-link { max-width: 100%; min-height: 24px; }
      .sales-visual .v-saved-plan { max-width: 100%; color: var(--ok); }
      .sales-visual .v-agenda-open { display: grid; place-items: center; }
      .sales-visual .v-agenda-open button.txt { min-height: 20px; padding: 0; }
      .sales-visual .v-source-note { display: block; max-width: 100%; margin-top: 2px; }
      .sales-visual .sales-plan-panel { padding: 0; border: 0; background: none; }
      .sales-visual .v-groups { flex-shrink: 0; }
      .sales-visual .v-flow { flex-basis: 0; }
      .sales-visual .v-flow .sales-plan-warn { margin: 4px 0; }
      .sales-visual .v-coach-content:not([hidden]) { display: grid; min-width: 0; gap: 10px; }
      .sales-visual .v-coach-content[hidden] { display: none; }
      .sales-visual aside > .tabs[role=tablist] { justify-content: flex-start; gap: 22px; }
      .sales-visual aside > .tabs > button.narrow { margin-left: auto; }
      .sales-visual .v-archive-link { display:inline-flex; align-items:center; gap:4px; padding:2px 6px; min-height:26px; border:0; font-size:12px; color:var(--focus); background:none; text-decoration:none; white-space:nowrap; }
      .sales-visual .v-archive-link svg { width:14px; height:14px; }
      .sales-visual .v-archive-link:hover { background:var(--blue-soft); border-radius:6px; }
      .sales-visual .v-archive-issue { color:var(--warn); }
      .sales-visual .v-archive-message { margin:16px 0; overflow-wrap:anywhere; }
      .sales-modal-box[data-variant=archive] { width:min(410px,calc(100vw - 24px)); }
      @media (max-width: 800px) {
        .sales-visual .v-archive-label,.sales-visual .v-archive-link svg:last-child:not(:only-child) { display:none; }
      }
      .sales-visual .v-people { overflow-anchor: none; }
      .sales-visual .v-outside { padding: 6px 12px; color: var(--muted); background: var(--surface); }
      .sales-visual .v-only-filter { margin-left: 0; }
      .sales-visual .v-people .rowTime { flex-shrink: 0; }
      @media(max-width:745px) {
        .sales-visual .v-empty { grid-column: 1; }
        .sales-visual .v-menu { right: -4px; }
      }
      [data-theme="dark"] .sales-visual {
        --quiet: #adb5c1; --focus: #82b1ff; --warn: #fcb44c; --ok: #52d794; --err: #fc8686;
      }
      :where(.sales-visual) * { box-sizing: border-box; }
      :where(.sales-visual) h1, :where(.sales-visual) h2, :where(.sales-visual) h3, :where(.sales-visual) p { margin: 0; }
      :where(.sales-visual) button, :where(.sales-visual) input, :where(.sales-visual) textarea, :where(.sales-visual) select { font: inherit; color: inherit; background: transparent; border: 0; border-radius: 7px; min-width: 0; }
      :where(.sales-visual) input, :where(.sales-visual) textarea, :where(.sales-visual) select { max-width: 100%; }
      :where(.sales-visual) button, :where(.sales-visual) select, :where(.sales-visual) summary { cursor: pointer; }
      :where(.sales-visual) button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; min-height: 28px; padding: 3px 9px; font-size: 12px; font-weight: 500; border: 1px solid var(--line-strong); background: var(--bg); }
      :where(.sales-visual) button:hover { background: var(--surface-hover); }
      :where(.sales-visual) button:active { transform: translateY(1px); }
      :where(.sales-visual) button:disabled { opacity: .48; cursor: default; transform: none; }
      .sales-visual button:focus-visible, .sales-visual input:focus-visible, .sales-visual textarea:focus-visible, .sales-visual summary:focus-visible, .sales-visual select:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
      :where(.sales-visual) svg { width: 16px; height: 16px; flex: none; stroke-width: 1.75; }
      :where(.sales-visual) b, :where(.sales-visual) h1, :where(.sales-visual) h2, :where(.sales-visual) h3, :where(.sales-visual) strong { font-weight: 600; }
      :where(.sales-visual) small, .sales-visual .minor { font-size: 12px; color: var(--muted); }
      .sales-visual .minor, :where(.sales-visual) strong, .sales-visual .break { overflow-wrap: anywhere; }
      :where(.sales-visual) h1 { font-size: 17px; line-height: 1.45; }
      :where(.sales-visual) h2 { font-size: 14px; }
      :where(.sales-visual) h3 { font-size: 13px; }
      .sales-visual .mono { font-family: ui-monospace,Consolas,monospace; font-size: 11px; }
      .sales-visual .row, .sales-visual .line, .sales-visual .controls, .sales-visual .top, .sales-visual .tabs, .sales-visual .name, .sales-visual .composeFoot, .sales-visual .file, .sales-visual .avatar { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .sales-visual .line { justify-content: space-between; }
      .sales-visual .grow { flex: 1; min-width: 0; }
      .sales-visual .push { margin-left: auto; }
      .sales-visual .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .sales-visual .wrap { flex-wrap: wrap; }
      .sales-visual .quiet { color: var(--muted); }
      .sales-visual .blue { color: var(--focus); }
      .sales-visual .good { color: var(--ok); }
      .sales-visual .red { color: var(--err); }
      .sales-visual .orange { color: var(--warn); }
      .sales-visual .primary { background: var(--cta-bg); color: var(--cta-fg); border-color: transparent; }
      .sales-visual .primary:hover { background: var(--cta-bg); opacity: .86; }
      .sales-visual .plain, .sales-visual .ico, .sales-visual .txt { background: none; border-color: transparent; }
      .sales-visual .ico { width: 29px; padding: 0; flex: none; }
      .sales-visual .txt { padding: 2px 4px; color: var(--focus); min-height: 24px; }
      .sales-visual .dot { height: 7px; width: 7px; display: inline-block; flex: none; background: var(--green); border-radius: 50%; }
      .sales-visual .sep { height: 16px; border-left: 1px solid var(--line-strong); margin: 0 5px; }
      .sales-visual .pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; white-space: nowrap; font-size: 11.5px; font-weight: 500; line-height: 17px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--quiet); }
      .sales-visual .pill svg { width: 12px; height: 12px; }
      .sales-visual .pill.blue { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .pill.green { background: var(--green-soft); color: var(--ok); border-color: var(--green-stroke); }
      .sales-visual .pill.red { background: var(--red-soft); color: var(--err); border-color: var(--red-stroke); }
      .sales-visual .pill.purple { background: var(--purple-soft); color: var(--purple); border-color: var(--purple-stroke); }
      .sales-visual .pill.orange { background: var(--orange-soft); color: var(--warn); border-color: var(--orange-stroke); }
      .sales-visual .pill.gold { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-stroke); }
      .sales-visual .top { min-height: 48px; padding: 0 19px; border-bottom: 1px solid var(--line); gap: 12px; }
      .sales-visual .brand { font-size: 14px; letter-spacing: .2px; white-space: nowrap; }
      .sales-visual .top .controls { gap: 6px; }
      .sales-visual .top .tabs { height: 47px; }
      .sales-visual .tabs { gap: 15px; flex: none; }
      .sales-visual .tabs button { background: none; position: relative; font-size: 13px; align-self: stretch; color: var(--muted); border: 0; border-radius: 0; padding: 0 5px; min-height: 32px; }
      .sales-visual .tabs button.on { color: var(--ink); font-weight: 600; }
      .sales-visual .tabs button.on:after { position: absolute; content: ""; height: 2px; bottom: -1px; left: 3px; right: 3px; background: var(--ink); border-radius: 2px; }
      .sales-visual .tabs button:not(.on):hover { color: var(--ink); }
      .sales-visual .container { display: grid; min-height: 0; flex: 1; grid-template-columns: var(--left,296px) minmax(0,1fr); position: relative; }
      .sales-visual .container.hideR { grid-template-columns: var(--left,296px) minmax(0,1fr); }
      .sales-visual .hideR aside { display: none; }
      .sales-visual .v-list-tools { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; }
      .sales-visual .v-list-tools select { flex: 1; height: 28px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 7px; background: var(--bg); font-size: 12px; color: var(--ink); }
      .sales-visual .v-exposed-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
      .sales-visual .v-exposed-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 26px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--line-strong); background: var(--surface); font-size: 12px; color: var(--heading); }
      .sales-visual .v-exposed-chip:hover { background: var(--surface-hover); border-color: var(--blue-stroke); }
      .sales-visual .v-exposed-chip strong { font-weight: 600; }
      .sales-visual .v-quick-bar { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); }
      .sales-visual .v-quick-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-visual .v-deals-stack { display: flex; flex-direction: column; gap: 12px; padding: 16px 22px; }
      .sales-visual .v-deals-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
      .sales-visual .v-deals-summary div { display: flex; flex-direction: column; gap: 2px; }
      .sales-visual .v-deals-summary small { font-size: 11.5px; color: var(--muted); }
      .sales-visual .v-deals-summary strong { font-size: 15px; color: var(--heading); }
      .sales-visual .v-deal-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
      .sales-visual .v-deal-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
      .sales-visual .v-deal-side { display: flex; align-items: center; gap: 10px; flex: none; }
      .sales-visual .v-profile-tab { padding: 16px 22px; display: flex; flex-direction: column; gap: 14px; }
      .sales-visual .v-transfer-list { display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .v-transfer-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); display: flex; flex-direction: column; gap: 6px; }
      .sales-visual .col { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--bg); position: relative; }
      .sales-visual .scroll { overflow-y: auto; min-height: 0; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; flex: 1; }
      .sales-visual .customers { border-right: 1px solid var(--line); }
      .sales-visual .leftTop { padding: 14px 13px 0; border-bottom: 1px solid var(--line); }
      .sales-visual .seg { display: flex; padding: 3px; background: var(--well); border: 1px solid var(--line); border-radius: 8px; gap: 2px; margin-bottom: 12px; }
      .sales-visual .seg button { border: 0; flex: 1; background: none; color: var(--muted); line-height: 18px; min-height: 25px; padding: 2px 6px; }
      .sales-visual .seg .on { background: var(--pill-active-bg); color: var(--ink); box-shadow: var(--pill-active-shadow); font-weight: 600; }
      .sales-visual .search { border: 1px solid var(--line-strong); height: 32px; font-size: 12px; color: var(--muted); padding: 0 9px; border-radius: 7px; gap: 6px; }
      .sales-visual .search:focus-within { border-color: var(--blue); }
      .sales-visual .search input { flex: 1; outline: none; color: var(--ink); width: 100%; }
      .sales-visual .search kbd { font: 11px inherit; color: var(--muted); white-space: nowrap; font-size: 10px; }
      .sales-visual .leftTop .tabs { height: 40px; gap: 0; justify-content: space-between; }
      .sales-visual .leftTop .tabs button { font-size: 12px; padding: 0 3px; }
      .sales-visual .person { display: flex; align-items: flex-start; white-space: normal; padding: 14px; border: 0; border-radius: 0; border-bottom: 1px solid var(--line-soft); width: 100%; gap: 10px; text-align: left; }
      .sales-visual .person.on { background: var(--blue-soft); box-shadow: inset 3px 0 var(--blue); }
      .sales-visual .person .name { gap: 6px; }
      .sales-visual .person b { font-size: 13px; }
      .sales-visual .person .detail { font-weight: 400; margin: 3px 0; color: var(--heading); }
      .sales-visual .person small { font-size: 11.5px; font-weight: 400; }
      .sales-visual .avatar { height: 31px; width: 31px; border-radius: 9px; background: var(--well); color: var(--muted); justify-content: center; flex: none; font-size: 13px; font-weight: 600; }
      .sales-visual .on .avatar { background: var(--blue-soft); color: var(--focus); }
      .sales-visual .afoot { border-top: 1px solid var(--line); padding: 7px 13px; font-size: 12px; color: var(--muted); }
      .sales-visual .sash { position: absolute; top: 0; bottom: 0; width: 7px; cursor: col-resize; touch-action: none; z-index: 2; }
      .sales-visual .sash:hover { background: var(--blue-soft); }
      .sales-visual .customers .sash { right: -4px; }
      .sales-visual aside .sash { left: -4px; }
      .sales-visual .chatTop { padding: 16px 21px 0; border-bottom: 1px solid var(--line); }
      .sales-visual .chatTop .row.meta { margin-top: 4px; font-size: 12px; color: var(--muted); gap: 8px; }
      .sales-visual .chatTop .tabs { height: 39px; margin-top: 5px; }
      .sales-visual .chatTop .tabs button { font-size: 12px; padding: 0 2px; }
      .sales-visual .chatTop .tabs button.on:after, .sales-visual aside .tabs .on:after { background: var(--blue); left: 0; right: 0; }
      .sales-visual .chatTop .tabs button.on { color: var(--focus); }
      .sales-visual .chatTop .name { gap: 8px; }
      .sales-visual .chatTop .line { gap: 5px; }
      .sales-visual .chatTop h1 { letter-spacing: -.2px; }
      .sales-visual .v-flow { padding: 12px 22px 16px; display: flex; flex-direction: column; gap: 15px; }
      .sales-visual .v-flow>* { flex: none; }
      .sales-visual .v-latest-day { display: flex; flex-direction: column; min-height: 100%; gap: inherit; }
      .sales-visual .v-latest-day>* { flex: none; }
      .sales-visual .dater { margin: 2px 0; display: flex; align-items: center; justify-content: center; font-size: 11.5px; color: var(--muted); gap: 12px; }
      .sales-visual .dater:before, .sales-visual .dater:after { content: ""; height: 1px; background: var(--line-soft); flex: 1; }
      .sales-visual .entry { display: flex; gap: 9px; align-items: flex-start; }
      .sales-visual .entry.mine { flex-direction: row-reverse; }
      .sales-visual .entry .avatar { border: 1px solid var(--line); background: var(--surface); }
      .sales-visual .mine .avatar { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .words { max-width: 82%; }
      .sales-visual .who { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 8px; min-height: 18px; margin-bottom: 4px; }
      .sales-visual .mine .who { justify-content: flex-end; }
      .sales-visual .who .txt { font-size: 11.5px; padding: 0 1px; min-height: 18px; color: var(--muted); }
      .sales-visual .who .txt:hover { color: var(--focus); }
      .sales-visual .bubble { padding: 9px 13px; color: var(--heading); font-size: 14px; line-height: 1.65; border: 1px solid var(--line); background: var(--surface); border-radius: 2px 10px 10px 10px; overflow-wrap: anywhere; white-space: pre-line; }
      .sales-visual .mine .bubble { border-color: var(--blue-stroke); background: var(--blue-soft); border-radius: 10px 2px 10px 10px; }
      .sales-visual .callout { width: min(90%,465px); margin: 1px auto; border: 1px solid var(--line); padding: 11px 13px; border-radius: 10px; background: var(--bg); }
      .sales-visual .sound { height: 23px; display: flex; align-items: center; gap: 2px; overflow: hidden; max-width: 170px; padding: 0 4px; }
      .sales-visual .sound i { flex: 1; min-width: 1px; border-radius: 2px; background: var(--blue); opacity: .63; }
      .sales-visual .callout summary { display: flex; align-items: center; gap: 7px; list-style: none; font-size: 12px; }
      .sales-visual .callout summary::marker { content: ""; }
      .sales-visual .callout summary>svg { color: var(--blue); }
      .sales-visual .callout .minor { margin-top: 7px; }
      .sales-visual .callout[open] .trans { margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--line); }
      .sales-visual .internal { margin: 0 25px; background: var(--surface); padding: 9px 13px; border-left: 2px solid var(--line-strong); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .sales-visual .internal svg { width: 14px; }
      .sales-visual .inputArea { padding: 4px 19px 15px; }
      .sales-visual .quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 6px 0 9px; }
      .sales-visual .quick button { font-size: 12px; min-height: 25px; padding: 2px 8px; color: var(--quiet); border-color: var(--line); }
      .sales-visual .quick button.on { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .box { border: 1px solid var(--line-strong); border-radius: 12px; box-shadow: 0 2px 6px #10182807; background: var(--bg); }
      .sales-visual .box:focus-within { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft); }
      .sales-visual .box textarea { display: block; width: 100%; min-height: 54px; max-height: 104px; resize: none; padding: 12px 14px 4px; outline: none; line-height: 1.55; font-size: 14px; }
      .sales-visual .composeFoot { padding: 7px 10px 9px; gap: 3px; flex-wrap: wrap; }
      .sales-visual .composeFoot small { margin-left: 6px; font-size: 11.5px; gap: 4px; }
      .sales-visual .composeFoot small svg { width: 13px; }
      .sales-visual .composeFoot .primary { min-height: 31px; padding-inline: 14px; }
      .sales-visual .composeFoot .ico { color: var(--quiet); width: 30px; }
      .sales-visual .attRow { padding: 7px 9px 0; display: flex; gap: 6px; overflow: auto; }
      .sales-visual .attRow:empty { display: none; }
      .sales-visual .file { border: 1px solid var(--line); border-radius: 7px; font-size: 12px; padding: 3px 5px; max-width: 240px; flex: none; gap: 4px; }
      .sales-visual .file .ico { min-height: 23px; width: 24px; }
      .sales-visual .file img { width: 26px; height: 26px; object-fit: cover; border-radius: 4px; }
      .sales-visual .file .txt { min-width: 0; display: block; }
      .sales-visual .ropad { padding: 14px 19px; border-top: 1px solid var(--line); color: var(--muted); background: var(--surface); font-size: 12px; }
      .sales-visual .overlayDrop { position: absolute; inset: 0; pointer-events: none; background: var(--blue-soft); backdrop-filter: blur(5px); border: 2px dashed var(--blue); display: grid; place-items: center; z-index: 5; }
      .sales-visual .overlayDrop b { background: var(--bg); font-size: 15px; padding: 16px 22px; border-radius: 12px; }
      .sales-visual .v-groups { height: 40px; justify-content: space-between; padding: 0 13px; border-bottom: 1px solid var(--line); gap: 0; }
      .sales-visual .v-groups button { font-size: 12px; padding: 0 3px; }
      .sales-visual .v-customer-sort { flex: none; padding: 2px 13px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line-soft); }
      .sales-visual .v-customer-sort select { color: var(--ink); background: var(--bg); height: 28px; text-align: right; }
      .sales-visual .person .v-entered { margin-top: 2px; font-variant-numeric: tabular-nums; }
      .sales-visual .ctaNext { display: none; }
      .sales-visual .person .name b { font-size: 13.5px; }
      .sales-visual .alert { color: var(--err); }
      .sales-visual aside { border-left: 1px solid var(--line); }
      .sales-visual aside .tabs { padding: 0 16px; height: 47px; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--line); }
      .sales-visual aside .tabs button.on { color: var(--focus); }
      .sales-visual .rs { background: var(--surface); padding: 12px; }
      .sales-visual .card, .sales-visual .item { border: 1px solid var(--line); border-radius: 10px; background: var(--bg); padding: 14px; margin-bottom: 11px; }
      .sales-visual .card:last-child { margin: 0; }
      .sales-visual .card p { font-size: 13px; line-height: 1.65; margin: 9px 0; white-space: pre-line; overflow-wrap: anywhere; }
      .sales-visual .txt.sm { font-size: 11.5px; }
      .sales-visual .quote { border-left: 2px solid var(--blue-stroke); padding: 7px 10px; color: var(--muted); background: var(--surface); font-size: 12px; border-radius: 0 6px 6px 0; margin-top: 9px; }
      .sales-visual .section { padding: 14px 0; border-top: 1px solid var(--line); }
      .sales-visual .opt { display: flex; width: 100%; min-height: 42px; text-align: left; justify-content: flex-start; border: 0; border-bottom: 1px solid var(--line-soft); padding: 10px 6px; white-space: normal; font-size: 13px; }
      .sales-visual .opt svg:last-child { margin-left: auto; color: var(--muted); }
      .sales-visual .opt>svg:first-child { margin-left: 0; }
      .sales-visual .empty { margin: auto; padding: 26px 14px; color: var(--muted); text-align: center; }
      .sales-visual .empty button { margin: 10px auto 0; }
      .sales-visual .fine { font-size: 12px; color: var(--quiet); line-height: 1.7; }
      .sales-visual .rin { display: none; }
      .sales-visual .mob, .sales-visual .narrow { display: none; }
      .sales-visual .scrim { display: none; }
      @media(max-width:1250px) {
        .sales-visual .container { grid-template-columns: var(--left,256px) minmax(0,1fr); }
        .sales-visual .top { padding: 0 11px; gap: 8px; }
        .sales-visual .top .tabs { gap: 11px; }
        .sales-visual .v-flow { padding: 11px 15px; gap: 12px; }
        .sales-visual .inputArea { padding-inline: 14px; }
        .sales-visual .chatTop { padding: 12px 15px 0; }
        .sales-visual .rs { padding: 10px; }
        .sales-visual .person { padding: 12px 11px; }
        .sales-visual .card { padding: 12px; }
        .sales-visual .wide { display: none; }
        .sales-visual .bubble { font-size: 13.5px; }
      }
      @media(max-height:820px) {
        .sales-visual .v-flow { gap: 10px; padding-block: 9px; }
        .sales-visual .person { padding-block: 10px; }
        .sales-visual .card { padding: 12px; }
        .sales-visual .chatTop { padding-top: 11px; }
        .sales-visual .inputArea { padding-bottom: 11px; }
        .sales-visual .box textarea { min-height: 45px; padding-top: 9px; }
        .sales-visual .callout { padding-block: 9px; }
      }
      @media(max-width:1070px) {
        .sales-visual .container, .sales-visual .container.hideR { grid-template-columns: 252px minmax(0,1fr); }
        .sales-visual aside.col { display: none; }
        .sales-visual .container.showR aside { display: flex; position: absolute; inset: 0 0 0 auto; width: min(354px,94%); z-index: 6; }
        .sales-visual .narrow { display: inline-flex; }
        .sales-visual .sash, .sales-visual .top .sep { display: none; }
        .sales-visual .container.showR .scrim { display: block; position: absolute; inset: 0; z-index: 5; background: #13182040; }
        .sales-visual .top .controls { gap: 2px; }
      }
      @media(max-width:810px) {
        .sales-visual .top .tabs { display: none; }
        .sales-visual .rin { display: inline-flex; }
        .sales-visual .box .composeFoot .ico { width: 27px; }
        .sales-visual .composeFoot small { font-size: 11px; }
        .sales-visual .person { padding-block: 13px; }
        .sales-visual .controls { gap: 2px; }
      }
      @media(max-width:745px) {
        .sales-visual .container, .sales-visual .container.hideR { grid-template-columns: minmax(0,1fr); }
        .sales-visual .customers { display: none; }
        .sales-visual .container.showL .customers { display: flex; position: absolute; inset: 0 auto 0 0; z-index: 6; width: min(340px,94%); }
        .sales-visual .container.showL .scrim { display: block; position: absolute; inset: 0; z-index: 5; background: #13182040; }
        .sales-visual .mob { display: inline-flex; }
        .sales-visual .desk { display: none!important; }
        .sales-visual .top { gap: 6px; min-height: 43px; padding: 0 10px; }
        .sales-visual .top .ico { width: 31px; min-height: 32px; }
        .sales-visual .brand { font-size: 13px; }
        .sales-visual .chatTop { padding: 12px 13px 0; }
        .sales-visual .chatTop h1 { font-size: 15px; }
        .sales-visual .chatTop .meta { gap: 5px!important; flex-wrap: wrap; font-size: 11.5px!important; }
        .sales-visual .chatTop .tabs { height: 35px; }
        .sales-visual .chatTop .name { gap: 6px; }
        .sales-visual .chatTop .ico { width: 27px; }
        .sales-visual .chatTop .name .pill { padding-inline: 4px; }
        .sales-visual .ctaNext { border: 1px solid var(--blue-stroke); background: var(--blue-soft); display: flex; justify-content: flex-start; width: 100%; padding: 7px 9px; font-size: 12px; color: var(--focus); margin-top: 9px; white-space: normal; text-align: left; }
        .sales-visual .inputArea { padding: 2px 10px calc(8px + env(safe-area-inset-bottom)); }
        .sales-visual .quick { margin: 4px 0 6px; gap: 5px; }
        .sales-visual .quick button { padding: 3px 7px; font-size: 11.5px; min-height: 29px; }
        .sales-visual .composeFoot { padding: 4px 6px 6px; }
        .sales-visual .composeFoot .primary { padding-inline: 10px; }
        .sales-visual .composeFoot .ico, .sales-visual .box .composeFoot .ico { width: 31px; height: 31px; }
        .sales-visual .composeFoot small { margin-left: 1px; }
        .sales-visual .box textarea { font-size: 13px; min-height: 42px; }
        .sales-visual .avatar { width: 25px; height: 25px; font-size: 12px; border-radius: 7px; }
        .sales-visual .entry { gap: 6px; }
        .sales-visual .words { max-width: 87%; }
        .sales-visual .v-flow { padding: 10px 12px 13px; gap: 13px; }
        .sales-visual .bubble { font-size: 13.5px; padding: 7px 10px; }
        .sales-visual .callout { width: 100%; padding: 10px; }
        .sales-visual .internal { margin-inline: 0; }
        .sales-visual .sound { max-width: 85px; gap: 1px; }
        .sales-visual .person .avatar { height: 31px; width: 31px; }
        .sales-visual .who { gap: 5px; }
        .sales-visual .col aside { width: 95%; }
        .sales-visual .tabs { gap: 14px; }
        .sales-visual .chatTop .txt { font-size: 11px; }
        .sales-visual .card { border-radius: 14px; }
        .sales-visual .leftTop .tabs button { min-height: 36px; }
      }
      @media(max-height:625px) and (max-width:745px) {
        .sales-visual .top { display: none; }
        .sales-visual .meta, .sales-visual .quick, .sales-visual .ctaNext { display: none!important; }
        .sales-visual .chatTop { padding-block: 4px 0; }
        .sales-visual .chatTop .tabs { margin-top: 0; }
      }
      @media(max-width:355px) {
        .sales-visual .brand { font-size: 12px; }
        .sales-visual .top .minor { display: none; }
        .sales-visual .composeFoot small { font-size: 10px; }
        .sales-visual .composeFoot .primary { padding-inline: 8px; }
        .sales-visual .quick { gap: 4px; }
        .sales-visual .quick button { padding-inline: 6px; }
      }
      .sales-visual [hidden] { display: none!important; }
      @media(min-width:746px) {
        .sales-visual .search kbd { font-family: ui-monospace,Consolas,monospace; }
        .sales-visual .leftTop .filter { display: none; }
        .sales-visual .afoot .plain { padding-inline: 4px; }
      }
      .sales-visual .afoot .plain:first-of-type { margin-left: auto; }
      .sales-visual .card h2 { font-size: 13px; }
      .sales-visual .entry.mine .bubble { background: var(--blue-soft); }
      @media(max-width:745px) {
        .sales-visual .chatTop .tabs { height: 37px; }
        .sales-visual .quick button { min-height: 31px; }
        .sales-visual .composeFoot .ico, .sales-visual .box .composeFoot .ico { height: 34px; width: 34px; }
        .sales-visual .composeFoot .primary { min-height: 34px; }
        .sales-visual .chatTop .name { flex: 1; }
        .sales-visual .narrow.txt { padding-right: 0; }
        .sales-visual .rs { padding-bottom: 18px; }
      }
      @media(max-height:620px) and (max-width:745px) {
        .sales-visual .top { display: flex; min-height: 35px; }
      }
      .sales-visual .dial { width: var(--sz); height: var(--sz); display: inline-grid; place-items: center; position: relative; flex: none; }
      .sales-visual .dial svg { width: 100%; height: 100%; position: absolute; inset: 0; transform: rotate(-.1deg); }
      .sales-visual .dial b { font-size: calc(var(--sz)*.245); letter-spacing: -.4px; font-weight: 650; }
      .sales-visual .dprogress { border: none; background: transparent; justify-content: flex-start; gap: 10px; padding: 0 6px; text-align: left; margin-right: 10px; }
      .sales-visual .progressHead { min-height: 78px; display: grid; grid-template-columns: var(--left,286px) minmax(0,1fr) auto; align-items: stretch; border-bottom: 1px solid var(--line); padding: 0 17px 0 0; flex: none; }
      .sales-visual .progressHead .dprogress { margin: 9px 0 9px 14px; padding-right: 20px; border-right: 1px solid var(--line); border-radius: 0; }
      .sales-visual .dialLegend { display: grid; line-height: 1.45; gap: 1px; }
      .sales-visual .dialLegend span { color: var(--muted); font-size: 12px; }
      .sales-visual .dialLegend strong { font-size: 20px; line-height: 1.25; }
      .sales-visual .dialLegend em { font-style: normal; font-size: 13px; color: var(--quiet); font-weight: 500; }
      .sales-visual .trackWrap { display: grid; align-content: center; padding: 0 24px; min-width: 0; overflow: hidden; }
      .sales-visual .trackTime { display: flex; position: relative; justify-content: space-evenly; align-items: stretch; height: 68px; gap: 2px; }
      .sales-visual .trackTime:before { content: ""; position: absolute; inset: 50% 0 auto; height: 2px; background: var(--line-strong); border-radius: 5px; }
      .sales-visual .tick { flex: 1; flex-direction: column; position: relative; border: none; background: none; gap: 0; height: 100%; line-height: 1.1; padding: 0; min-width: 0; color: var(--quiet); }
      .sales-visual .tick .nHead, .sales-visual .tick .nTail { font-size: 11.5px; font-weight: 500; display: block; line-height: 18px; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
      .sales-visual .tick .nHead { font-size: 12.5px; font-weight: 600; color: var(--ink); }
      .sales-visual .tick.conflict :is(.nHead, .nTail, .tickIcon) { color: var(--warn); font-weight: 600; }
      .sales-visual .tickIcon { display: inline-flex; align-items: center; justify-content: center; width: 25px; height: 25px; border: 1px solid var(--line-strong); border-radius: 50%; background: var(--bg); color: var(--muted); box-shadow: 0 0 0 3px var(--bg); margin: 1px 0; }
      .sales-visual .tickIcon svg { width: 14px; height: 14px; stroke-width: 2; }
      .sales-visual .tick.next .tickIcon { background: var(--blue); color: white; border-color: var(--blue); box-shadow: 0 0 0 4px var(--blue-soft); }
      .sales-visual .tick.next .nTail, .sales-visual .tick.next .nHead { color: var(--focus); font-weight: 600; }
      .sales-visual .tick.past .nHead, .sales-visual .tick.past .nTail { color: var(--err); }
      .sales-visual .tick.past .tickIcon { border-color: var(--red-stroke); color: var(--err); background: var(--bg); }
      .sales-visual .tick:hover { background: var(--blue-soft); }
      .sales-visual .tick.past:hover { background: var(--red-soft); }
      .sales-visual .now { flex: none; z-index: 1; display: grid; align-content: space-between; justify-items: center; padding: 2px 0; font-size: 10.5px; position: relative; color: var(--muted); }
      .sales-visual .now i { position: absolute; left: 50%; top: 19px; bottom: 19px; width: 1px; background: var(--subtle); }
      .sales-visual .now i:after { position: absolute; content: ""; left: -3px; top: calc(50% - 3px); width: 7px; height: 7px; background: var(--ink); border-radius: 100%; }
      .sales-visual .headTools { display: flex; align-items: center; gap: 12px; }
      .sales-visual .smallStack { display: grid; border-left: 1px solid var(--line); padding-left: 15px; }
      .sales-visual .smallStack button { min-height: 25px; justify-content: start; padding: 2px 6px; gap: 6px; }
      .sales-visual .smallStack button b { margin-left: auto; }
      .sales-visual .smallStack svg { height: 14px; width: 14px; }
      .sales-visual .dayBtn { min-height: 31px; }
      .sales-visual .mstrip { display: none; }
      .sales-visual .mstrip .dayBtn { border: 0; color: var(--focus); background: transparent; }
      .sales-visual .rowTime, .sales-visual .jobRow, .sales-visual .jobP { display: inline-flex; align-items: center; gap: 5px; }
      .sales-visual .rowTime svg, .sales-visual .jobP svg, .sales-visual .jobRow svg, .sales-visual .jobRow .row svg { width: 14px; height: 14px; }
      .sales-visual .jobRow { display: flex; height: 22px; gap: 7px; }
      .sales-visual .jobRow>svg { color: var(--subtle); width: 12px; height: 12px; }
      .sales-visual .jobRow .cut { font-size: 11.5px; }
      .sales-visual .person .jobP { font-weight: 500; flex: none; }
      .sales-visual .person .jobRow { margin: 3px 0 2px; }
      .sales-visual .person.on .jobP:not(.good) { color: var(--focus); }
      .sales-visual .jobP:not(.red, .sales-visual .good) svg { color: var(--focus); }
      .sales-visual .person .detail>.row { gap: 4px; }
      .sales-visual .person .muted { color: var(--muted); }
      .sales-visual .person { padding: 10px 14px; }
      .sales-visual .person .avatar { width: 30px; height: 30px; }
      .sales-visual .chatTop { padding-top: 12px; position: relative; }
      .sales-visual .chatTop .row.meta { font-size: 11.5px; }
      .sales-visual .chatTop .name .pill.red { line-height: 16px; }
      .sales-visual .journey { display: flex; align-items: center; justify-content: space-between; gap: 5px; max-width: 490px; margin-top: 6px; }
      .sales-visual .journey button { border: none; background: transparent; padding: 0; gap: 5px; line-height: 19px; font-size: 12px; color: var(--muted); min-height: 25px; }
      .sales-visual .journey button:not(:last-child) { flex: 1; }
      .sales-visual .journey button:not(:last-child):after { content: ""; flex: 1; border-bottom: 1px dashed var(--line-strong); margin: 0 5px; }
      .sales-visual .journey button.past:after { border-bottom: 1px solid var(--blue-stroke); }
      .sales-visual .journey i { display: grid; place-items: center; width: 15px; height: 15px; border-radius: 50%; border: 1px solid var(--line-strong); flex: none; }
      .sales-visual .journey .past i { color: var(--ok); background: var(--green-soft); border-color: var(--green-stroke); }
      .sales-visual .journey i svg { width: 11px; height: 11px; stroke-width: 2.6; }
      .sales-visual .journey .here i { background: var(--blue-soft); border-color: var(--blue); }
      .sales-visual .journey .here s { height: 7px; width: 7px; background: var(--blue); border-radius: 50%; }
      .sales-visual .journey .here, .sales-visual .journey button:hover { font-weight: 600; color: var(--focus); }
      .sales-visual .chatTop .tabs { margin: 2px 0 0; height: 34px; }
      .sales-visual .paused { display: flex; gap: 6px; align-items: center; color: var(--muted); margin-top: 10px; }
      .sales-visual mark { border-radius: 3px; color: var(--focus); font-weight: 500; background: var(--blue-soft); padding: 0 2px; }
      .sales-visual .planCard, .sales-visual .faceV, .sales-visual .calV { padding: 12px 13px; }
      .sales-visual .checkSteps, .sales-visual .micro6 { display: flex; gap: 3px; }
      .sales-visual .checkSteps i, .sales-visual .micro6 i { width: 13px; height: 5px; border-radius: 2px; display: block; background: var(--track); }
      .sales-visual .checkSteps i.checked { background: var(--green); }
      .sales-visual .micro6 i { width: 10px; height: 8px; background: var(--blue); opacity: .7; }
      .sales-visual .micro6 .blank { border: 1px dashed var(--orange); background: transparent; opacity: 1; }
      .sales-visual .stepsV { margin-top: 8px; }
      .sales-visual .stepV { display: flex; align-items: start; gap: 10px; position: relative; padding: 0 0 15px; }
      .sales-visual .stepV:last-child { padding-bottom: 0; }
      .sales-visual .stepV:not(:last-child):before { content: ""; position: absolute; left: 13px; top: 31px; bottom: 2px; border-left: 1px dashed var(--line-strong); }
      .sales-visual .stepV.complete:before { border-color: var(--green-stroke); }
      .sales-visual .stepNode { width: 28px; height: 28px; background: var(--surface); border: 1px solid var(--line); border-radius: 50%; flex: none; display: grid; place-items: center; color: var(--muted); }
      .sales-visual .primaryJob .stepNode { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .miss .stepNode { background: var(--red-soft); color: var(--err); border-color: var(--red-stroke); }
      .sales-visual .complete .stepNode { background: var(--green-soft); border-color: var(--green-stroke); color: var(--ok); }
      .sales-visual .complete .subLine { color: var(--ok); }
      .sales-visual .complete b { color: var(--muted); text-decoration: line-through; }
      .sales-visual .stepV .line { gap: 3px; }
      .sales-visual .stepV .line b { font-size: 13px; }
      .sales-visual .stepV .txt.sm { color: var(--muted); font-size: 11px; }
      .sales-visual .stepV .txt.sm svg { width: 13px; }
      .sales-visual .subLine { gap: 5px; color: var(--muted); font-size: 11.5px; }
      .sales-visual .subLine svg { width: 13px; height: 13px; }
      .sales-visual .miss .subLine { color: var(--err); }
      .sales-visual .acts { margin-top: 7px; }
      .sales-visual .acts button { min-height: 26px; padding-block: 2px; }
      .sales-visual .noticeOnly { color: var(--quiet); font-size: 12px; padding-top: 10px; }
      .sales-visual .factGrid { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; margin-top: 10px; background: var(--line); border: 1px solid var(--line); border-radius: 7px; overflow: hidden; }
      .sales-visual .fact { min-width: 0; display: block; text-align: left; padding: 7px 9px; white-space: normal; border: 0; border-radius: 0; overflow-wrap: anywhere; }
      .sales-visual .fact b { font-weight: 500; font-size: 12.5px; display: block; line-height: 19px; margin-top: 3px; }
      .sales-visual .fact .row { font-size: 11px; color: var(--muted); gap: 4px; }
      .sales-visual .fact svg { width: 13px; height: 13px; }
      .sales-visual .fact.missing { background: var(--surface); }
      .sales-visual .fact.missing b { color: var(--warn); }
      .sales-visual .fact.missing b:after { content: "  ›"; float: right; font-size: 17px; }
      .sales-visual .fact.filled b { color: var(--ok); }
      .sales-visual .fact:hover { background: var(--surface-hover); }
      .sales-visual .eGrid { display: grid; grid-template-columns: 33px repeat(7,minmax(0,1fr)); gap: 4px; align-items: center; margin-top: 5px; font-size: 11px; color: var(--muted); text-align: center; }
      .sales-visual .eGrid b { text-align: left; font-weight: 500; }
      .sales-visual .evt { padding: 0; min-height: 25px; border: 0; border-radius: 5px; }
      .sales-visual .evt svg { width: 15px; height: 15px; }
      .sales-visual .evt.them { background: var(--blue-soft); color: var(--focus); }
      .sales-visual .evt.us { background: var(--green-soft); color: var(--ok); }
      .sales-visual .evt.gapEvent { background: var(--surface); font-size: 14px; }
      .sales-visual .evt:hover { outline: 1px solid var(--blue); }
      .sales-visual .keyV { font-size: 10.5px; gap: 4px; margin-top: 10px; color: var(--quiet); }
      .sales-visual .keyV svg { width: 13px; height: 13px; }
      .sales-visual .keyV svg:not(:first-child) { margin-left: 3px; }
      @media(max-height:850px) and (min-width:746px) {
        .sales-visual .progressHead { min-height: 68px; }
        .sales-visual .trackTime { height: 66px; }
        .sales-visual .tickIcon { height: 23px; width: 23px; }
        .sales-visual .rs { padding: 9px; }
        .sales-visual .rs .card { padding: 10px 12px; margin-bottom: 9px; }
        .sales-visual .fact { padding-block: 5px; }
        .sales-visual .stepsV { margin-top: 5px; }
        .sales-visual .stepV { padding-bottom: 10px; }
        .sales-visual .factGrid { margin-top: 7px; }
        .sales-visual .keyV { margin-top: 7px; }
        .sales-visual .v-flow { gap: 8px; }
        .sales-visual .quick { margin-block: 4px 6px; }
        .sales-visual .chatTop { padding-top: 10px; }
        .sales-visual .bubble { padding: 6px 11px; }
        .sales-visual .chatTop .tabs { height: 31px; }
        .sales-visual .who { margin-bottom: 3px; }
        .sales-visual .person { padding-block: 8px; }
        .sales-visual .acts { margin-top: 5px; }
        .sales-visual aside.col>.tabs { height: 42px; }
        .sales-visual .dprogress { margin-block: 6px!important; }
      }
      @media(max-width:1250px) {
        .sales-visual .progressHead { grid-template-columns: var(--left,256px) minmax(0,1fr) auto; }
        .sales-visual .trackWrap { padding: 0 15px; }
        .sales-visual .headTools { gap: 7px; }
        .sales-visual .smallStack { padding-left: 9px; }
        .sales-visual .tick .nTail { font-size: 11px; }
        .sales-visual .controls .plain { padding-inline: 4px; }
      }
      @media(min-width:746px) and (max-width:1070px) {
        .sales-visual .progressHead { grid-template-columns: 178px minmax(0,1fr) auto; }
        .sales-visual .trackWrap { padding: 0 8px; }
        .sales-visual .smallStack { display: none; }
        .sales-visual .headTools { gap: 3px; }
        .sales-visual .tick .nTail { font-size: 10.5px; }
        .sales-visual .progressHead .dprogress { margin-left: 5px; padding-right: 8px; }
      }
      @media(max-width:900px) {
        .sales-visual .tick .nTail { font-size: 10px; }
        .sales-visual .progressHead { padding-right: 4px; grid-template-columns: 157px minmax(0,1fr) auto; }
        .sales-visual .progressHead .dprogress { gap: 4px; }
        .sales-visual .headTools .ico { display: none; }
        .sales-visual .dayBtn { padding: 4px 7px; }
      }
      @media(max-width:745px) {
        .sales-visual .progressHead, .sales-visual .journey, .sales-visual .paused { display: none; }
        .sales-visual .mstrip { display: flex; justify-content: space-between; gap: 2px; background: var(--surface); padding: 2px 10px; min-height: 41px; border-bottom: 1px solid var(--line); }
        .sales-visual .mstrip button { padding: 0 3px; min-height: 34px; gap: 4px; }
        .sales-visual .mstrip .dial { margin-right: 1px; }
        .sales-visual .mstrip .dial b { font-size: 9px; }
        .sales-visual .top .controls .mob { display: none; }
        .sales-visual .mstrip button>svg { height: 15px; width: 15px; }
        .sales-visual .chatTop { padding-top: 10px; }
        .sales-visual .chatTop .tabs { height: 34px; }
        .sales-visual .ctaNext { padding: 6px 8px; }
        .sales-visual .row.meta { margin-top: 2px; }
        .sales-visual .v-flow { gap: 11px; }
        .sales-visual .chatTop .line .tabs { margin-top: 0; }
        .sales-visual .fact { padding: 8px; }
        .sales-visual .evt { min-height: 30px; }
        .sales-visual .stepV .acts button { min-height: 32px; }
      }
      @media(max-width:355px) {
        .sales-visual .mstrip { padding-inline: 4px; }
        .sales-visual .fact { padding: 6px; }
        .sales-visual .chatTop h1 { font-size: 14px; }
        .sales-visual .stepV .line b { font-size: 12px; }
      }
      @media(max-height:660px) and (max-width:745px) {
        .sales-visual .mstrip { display: none; }
        .sales-visual .top .controls .mob { display: inline-flex; }
      }
      .sales-visual .fact b { text-wrap: balance; }
      .sales-visual .checkSteps i.checked { background: var(--green); }
      .sales-visual .dayBtn { font-variant-numeric: tabular-nums; }
      .sales-visual .jobRow .jobP span { white-space: nowrap; }
      @media(min-width:746px) {
        .sales-visual .fact b { font-size: 12px; }
        .sales-visual .dayBtn { padding-inline: 7px; }
        .sales-visual .top .seg { margin: 0; }
        .sales-visual .trackWrap { padding-inline: 17px; }
      }
      @media(min-width:746px) and (max-width:940px) {
        .sales-visual .trackWrap { padding-inline: 4px; }
        .sales-visual .tick .nTail { font-size: 10px; }
        .sales-visual .headTools { margin-left: 6px; }
        .sales-visual .tick { gap: 0; }
      }
      @media(max-width:745px) and (min-height:770px) {
        .sales-visual .v-flow { gap: 9px; padding-block: 7px 9px; }
        .sales-visual .bubble { padding-block: 6px; }
        .sales-visual .who { margin-bottom: 2px; }
        .sales-visual .callout { padding: 8px; }
        .sales-visual .chatTop { padding-top: 9px; }
      }
      @media(max-width:370px) {
        .sales-visual .entry .avatar { display: none; }
        .sales-visual .words { max-width: 96%; }
        .sales-visual .quick .push { margin-left: auto; }
        .sales-visual .composeFoot .ico, .sales-visual .box .composeFoot .ico { width: 28px; }
        .sales-visual .rowTime { font-size: 11px; }
      }
      @media(prefers-reduced-motion:reduce) {
        :where(.sales-visual) * { transition: none!important; animation: none!important; }
      }
      @media(max-width:745px) {
        .sales-visual .chat .v-flow>.dater:first-child, .sales-visual .chat .v-latest-day>.dater[data-today] { display: none; }
        .sales-visual .bubble { text-wrap: balance; }
        .sales-visual .evt { min-height: 29px; }
      }
      @media(min-width:746px) and (max-width:840px) {
        .sales-visual .trackWrap { padding-inline: 4px; }
        .sales-visual .trackTime { gap: 1px; }
        .sales-visual .now { font-size: 10px; }
        .sales-visual .tick .nTail { font-size: 10px; }
        .sales-visual .tick .nHead { font-size: 11px; }
        .sales-visual .progressHead { grid-template-columns: 145px minmax(0,1fr) auto; }
        .sales-visual .headTools .dayBtn svg { display: none; }
      }
      @media(max-width:340px) {
        .sales-visual .mstrip button { font-size: 11.5px; }
      }
    `;
    /* Tabler Icons 3.35.0
    MIT License

    Copyright (c) 2020-2025 Paweł Kuna

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

    */
    // Tabler outline artwork from the approved visual workbench. SVG elements are
    // static data, never constructed from customer or model-provided markup.
    const visualArtwork = {
      'menu-2': [["path",{"d":"M4 6l16 0"}],["path",{"d":"M4 12l16 0"}],["path",{"d":"M4 18l16 0"}]],
      'calendar-event': [["path",{"d":"M4 5m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"}],["path",{"d":"M16 3l0 4"}],["path",{"d":"M8 3l0 4"}],["path",{"d":"M4 11l16 0"}],["path",{"d":"M8 15h2v2h-2z"}]],
      'dots': [["path",{"d":"M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"}],["path",{"d":"M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"}],["path",{"d":"M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"}]],
      'phone': [["path",{"d":"M5 4h4l2 5l-2.5 1.5a11 11 0 0 0 5 5l1.5 -2.5l5 2v4a2 2 0 0 1 -2 2a16 16 0 0 1 -15 -15a2 2 0 0 1 2 -2"}]],
      'phone-call': [["path",{"d":"M5 4h4l2 5l-2.5 1.5a11 11 0 0 0 5 5l1.5 -2.5l5 2v4a2 2 0 0 1 -2 2a16 16 0 0 1 -15 -15a2 2 0 0 1 2 -2"}],["path",{"d":"M15 7a2 2 0 0 1 2 2"}],["path",{"d":"M15 3a6 6 0 0 1 6 6"}]],
      'phone-incoming': [["path",{"d":"M5 4h4l2 5l-2.5 1.5a11 11 0 0 0 5 5l1.5 -2.5l5 2v4a2 2 0 0 1 -2 2a16 16 0 0 1 -15 -15a2 2 0 0 1 2 -2"}],["path",{"d":"M15 9l5 -5"}],["path",{"d":"M15 5l0 4l4 0"}]],
      'message-circle': [["path",{"d":"M3 20l1.3 -3.9c-2.324 -3.437 -1.426 -7.872 2.1 -10.374c3.526 -2.501 8.59 -2.296 11.845 .48c3.255 2.777 3.695 7.266 1.029 10.501c-2.666 3.235 -7.615 4.215 -11.574 2.293l-4.7 1"}]],
      'file-description': [["path",{"d":"M14 3v4a1 1 0 0 0 1 1h4"}],["path",{"d":"M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"}],["path",{"d":"M9 17h6"}],["path",{"d":"M9 13h6"}]],
      'list-check': [["path",{"d":"M3.5 5.5l1.5 1.5l2.5 -2.5"}],["path",{"d":"M3.5 11.5l1.5 1.5l2.5 -2.5"}],["path",{"d":"M3.5 17.5l1.5 1.5l2.5 -2.5"}],["path",{"d":"M11 6l9 0"}],["path",{"d":"M11 12l9 0"}],["path",{"d":"M11 18l9 0"}]],
      'check': [["path",{"d":"M5 12l5 5l10 -10"}]],
      'circle-check': [["path",{"d":"M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"}],["path",{"d":"M9 12l2 2l4 -4"}]],
      'lock': [["path",{"d":"M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z"}],["path",{"d":"M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0"}],["path",{"d":"M8 11v-4a4 4 0 1 1 8 0v4"}]],
      'users': [["path",{"d":"M9 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"}],["path",{"d":"M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"}],["path",{"d":"M16 3.13a4 4 0 0 1 0 7.75"}],["path",{"d":"M21 21v-2a4 4 0 0 0 -3 -3.85"}]],
      'user': [["path",{"d":"M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0"}],["path",{"d":"M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"}]],
      'map-pin': [["path",{"d":"M9 11a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"}],["path",{"d":"M17.657 16.657l-4.243 4.243a2 2 0 0 1 -2.827 0l-4.244 -4.243a8 8 0 1 1 11.314 0z"}]],
      'alert-circle': [["path",{"d":"M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"}],["path",{"d":"M12 8v4"}],["path",{"d":"M12 16h.01"}]],
      'bell-off': [["path",{"d":"M9.346 5.353c.21 -.129 .428 -.246 .654 -.353a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3m-1 3h-13a4 4 0 0 0 2 -3v-3a6.996 6.996 0 0 1 1.273 -3.707"}],["path",{"d":"M9 17v1a3 3 0 0 0 6 0v-1"}],["path",{"d":"M3 3l18 18"}]],
      'plus': [["path",{"d":"M12 5l0 14"}],["path",{"d":"M5 12l14 0"}]],
      'calendar-check': [["path",{"d":"M11.5 21h-5.5a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v6"}],["path",{"d":"M16 3v4"}],["path",{"d":"M8 3v4"}],["path",{"d":"M4 11h16"}],["path",{"d":"M15 19l2 2l4 -4"}]],
      'calendar-plus': [["path",{"d":"M12.5 21h-6.5a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v5"}],["path",{"d":"M16 3v4"}],["path",{"d":"M8 3v4"}],["path",{"d":"M4 11h16"}],["path",{"d":"M16 19h6"}],["path",{"d":"M19 16v6"}]],
      'clock': [["path",{"d":"M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"}],["path",{"d":"M12 7v5l3 3"}]],
      'clock-exclamation': [["path",{"d":"M20.986 12.502a9 9 0 1 0 -5.973 7.98"}],["path",{"d":"M12 7v5l3 3"}],["path",{"d":"M19 16v3"}],["path",{"d":"M19 22v.01"}]],
      'brand-wechat': [["path",{"d":"M16.5 10c3.038 0 5.5 2.015 5.5 4.5c0 1.397 -.778 2.645 -2 3.47l0 2.03l-1.964 -1.178a6.649 6.649 0 0 1 -1.536 .178c-3.038 0 -5.5 -2.015 -5.5 -4.5s2.462 -4.5 5.5 -4.5z"}],["path",{"d":"M11.197 15.698c-.69 .196 -1.43 .302 -2.197 .302a8.008 8.008 0 0 1 -2.612 -.432l-2.388 1.432v-2.801c-1.237 -1.082 -2 -2.564 -2 -4.199c0 -3.314 3.134 -6 7 -6c3.782 0 6.863 2.57 7 5.785l0 .233"}],["path",{"d":"M10 8h.01"}],["path",{"d":"M7 8h.01"}],["path",{"d":"M15 14h.01"}],["path",{"d":"M18 14h.01"}]],
      'info-circle': [["path",{"d":"M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"}],["path",{"d":"M12 9h.01"}],["path",{"d":"M11 12h1v4h1"}]],
      'chevron-down': [["path",{"d":"M6 9l6 6l6 -6"}]],
      'chevron-up': [["path",{"d":"M6 15l6 -6l6 6"}]],
      'chevron-right': [["path",{"d":"M9 6l6 6l-6 6"}]],
      'search': [["path",{"d":"M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"}],["path",{"d":"M21 21l-6 -6"}]],
      'adjustments-horizontal': [["path",{"d":"M14 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"}],["path",{"d":"M4 6l8 0"}],["path",{"d":"M16 6l4 0"}],["path",{"d":"M8 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"}],["path",{"d":"M4 12l2 0"}],["path",{"d":"M10 12l10 0"}],["path",{"d":"M17 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"}],["path",{"d":"M4 18l11 0"}],["path",{"d":"M19 18l1 0"}]],
      'moon': [["path",{"d":"M12 3c.132 0 .263 0 .393 0a7.5 7.5 0 0 0 7.92 12.446a9 9 0 1 1 -8.313 -12.454z"}]],
      'sun': [["path",{"d":"M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"}],["path",{"d":"M3 12h1m8 -9v1m8 8h1m-9 8v1m-6.4 -15.4l.7 .7m12.1 -.7l-.7 .7m0 11.4l.7 .7m-12.1 -.7l-.7 .7"}]],
      'settings': [["path",{"d":"M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z"}],["path",{"d":"M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"}]],
      'x': [["path",{"d":"M18 6l-12 12"}],["path",{"d":"M6 6l12 12"}]],
      'history': [["path",{"d":"M12 8l0 4l2 2"}],["path",{"d":"M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"}]],
      'refresh': [["path",{"d":"M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4"}],["path",{"d":"M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"}]],
      'arrow-right': [["path",{"d":"M5 12l14 0"}],["path",{"d":"M13 18l6 -6"}],["path",{"d":"M13 6l6 6"}]],
      'building': [["path",{"d":"M3 21l18 0"}],["path",{"d":"M9 8l1 0"}],["path",{"d":"M9 12l1 0"}],["path",{"d":"M9 16l1 0"}],["path",{"d":"M14 8l1 0"}],["path",{"d":"M14 12l1 0"}],["path",{"d":"M14 16l1 0"}],["path",{"d":"M5 21v-16a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v16"}]],
      'calendar-time': [["path",{"d":"M11.795 21h-6.795a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v4"}],["path",{"d":"M18 18m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"}],["path",{"d":"M15 3v4"}],["path",{"d":"M7 3v4"}],["path",{"d":"M3 11h16"}],["path",{"d":"M18 16.496v1.504l1 1"}]],
      'photo': [["path",{"d":"M15 8h.01"}],["path",{"d":"M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z"}],["path",{"d":"M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"}],["path",{"d":"M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"}]],
      'quote': [["path",{"d":"M10 11h-4a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h3a1 1 0 0 1 1 1v6c0 2.667 -1.333 4.333 -4 5"}],["path",{"d":"M19 11h-4a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h3a1 1 0 0 1 1 1v6c0 2.667 -1.333 4.333 -4 5"}]],
      'microphone': [["path",{"d":"M9 2m0 3a3 3 0 0 1 3 -3h0a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h0a3 3 0 0 1 -3 -3z"}],["path",{"d":"M5 10a7 7 0 0 0 14 0"}],["path",{"d":"M8 21l8 0"}],["path",{"d":"M12 17l0 4"}]],
      'sparkles': [["path",{"d":"M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2zm0 -12a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2zm-7 12a6 6 0 0 1 6 -6a6 6 0 0 1 -6 -6a6 6 0 0 1 -6 6a6 6 0 0 1 6 6z"}]],
      'layout-sidebar-right': [["path",{"d":"M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"}],["path",{"d":"M15 4l0 16"}]],
      'upload': [["path",{"d":"M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"}],["path",{"d":"M7 9l5 -5l5 5"}],["path",{"d":"M12 4l0 12"}]],
      'file-music': [["path",{"d":"M14 3v4a1 1 0 0 0 1 1h4"}],["path",{"d":"M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"}],["path",{"d":"M11 16m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"}],["path",{"d":"M12 16l0 -5l2 1"}]],
      'edit': [["path",{"d":"M7 7h-1a2 2 0 0 0 -2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2 -2v-1"}],["path",{"d":"M20.385 6.585a2.1 2.1 0 0 0 -2.97 -2.97l-8.415 8.385v3h3l8.385 -8.415z"}],["path",{"d":"M16 5l3 3"}]],
      'shield-check': [["path",{"d":"M11.46 20.846a12 12 0 0 1 -7.96 -14.846a12 12 0 0 0 8.5 -3a12 12 0 0 0 8.5 3a12 12 0 0 1 -.09 7.06"}],["path",{"d":"M15 19l2 2l4 -4"}]],
      'arrow-up-right': [["path",{"d":"M17 7l-10 10"}],["path",{"d":"M8 7l9 0l0 9"}]],
      'arrow-up': [["path",{"d":"M12 5l0 14"}],["path",{"d":"M18 11l-6 -6"}],["path",{"d":"M6 11l6 -6"}]],
      'paperclip': [["path",{"d":"M15 7l-6.5 6.5a1.5 1.5 0 0 0 3 3l6.5 -6.5a3 3 0 0 0 -6 -6l-6.5 6.5a4.5 4.5 0 0 0 9 9l6.5 -6.5"}]],
      'copy': [["path",{"d":"M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"}],["path",{"d":"M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"}]],
      'player-stop': [["path",{"d":"M5 5m0 2a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2z"}]],
    };

    function visIcon(name, size = 16) {
      const lines = visualArtwork[name];
      if (!lines) return glyph(name, size);
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
        ...lines.map(([tag, attrs], key) => h(tag, { ...attrs, key })));
    }


    const httpsLink = value => {
      if (typeof value !== 'string') return null;
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
      } catch { return null; }
    };
    const timeFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    // 旧数据里有缺时间或时间写错的记录（如企微存量导入），格式化失败会让整页渲染中断，统一显示「时间未记录」。
    const safeDate = value => { const date = new Date(value ?? NaN); return Number.isNaN(date.getTime()) ? null : date; };
    const when = iso => { const date = safeDate(iso); return date ? timeFormat.format(date) : '时间未记录'; };
    const clockFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const clock = value => { const date = safeDate(value); return date ? clockFormat.format(date) : '--:--'; };
    const icon = path => ({ size = 16 } = {}) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d: path }));
    const salesIcon = icon('M4 19V9M10 19V5M16 19v-7M22 19H2');
    // SF Symbols 风格线性图标（与 workspace.js 同一套路径）：aria-hidden、无文字节点。
    const glyphPaths = {
      clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2',
      overview: 'M4 4.5h7v7H4zM13 4.5h7v4h-7zM13 10.5h7v9h-7zM4 13.5h7v6H4z',
      chat: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
      reply: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5zM12.5 8.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
      follow: 'M12 21a9 9 0 1 0-9-9M12 7v5l3 2M3 16v5h5',
      sparkle: 'M11 3.5l1.6 4.4 4.4 1.6-4.4 1.6L11 15.5l-1.6-4.4L5 9.5l4.4-1.6zM18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
      zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
      calendar: 'M4 5.5h16v15H4zM4 10h16M8.5 3v4M15.5 3v4',
      award: 'M12 15a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8.8 13.8 7.5 21l4.5-2.5 4.5 2.5-1.3-7.2',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
      message: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
      mic: 'M12 3.5a3 3 0 0 0-3 3V11a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3',
      note: 'M6 3.5h8.5l3.5 3.5v13.5H6zM14 3.5V7.5h4M9 12h6M9 15.5h4',
      quote: 'M6 7h4v4c0 3.2-1.4 5-4 6M14 7h4v4c0 3.2-1.4 5-4 6',
      desktop: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
      folder: 'M3.5 6.5h6l2 2h9v10h-17z',
      plug: 'M9 3.5v5M15 3.5v5M6.5 8.5h11V12a5.5 5.5 0 0 1-11 0zM12 17.5v3',
      sliders: 'M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 7h4',
      book: 'M5 4.5h10a3 3 0 0 1 3 3v12.5H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10',
      users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c1.8.7 3 2.6 3 5.2',
      shield: 'M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4',
      back: 'M15 5l-7 7 7 7',
      lock: 'M6 11h12v9.5H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
      user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5',
      refresh: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7',
      sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
      moon: 'M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z',
      camera: 'M4 8.5h3l1.5-2.5h7L17 8.5h3a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5V10A1.5 1.5 0 0 1 4 8.5zM12 16.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
      arrowUpRight: 'M7 17 17 7M9 7h8v8',
      search: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4',
      command: 'M7 7a2 2 0 1 1 2-2v14a2 2 0 1 1-2-2h10a2 2 0 1 1-2 2V5a2 2 0 1 1 2 2H7z',
      edit: 'M15.5 4.5l4 4L8 20H4v-4L15.5 4.5z',
      undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
      x: 'M18 6 6 18M6 6l12 12',
      check: 'M20 6 9 17l-5-5',
      upload: 'M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 17v2a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2',
      plus: 'M12 5v14M5 12h14',
      chevronDown: 'M6 9l6 6 6-6',
    };
    const glyph = (name, size = 16) => {
      const px = typeof size === 'object' && size !== null ? (size.size || 16) : size;
      return h('svg', {
        className: 'sales-glyph', width: px, height: px, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false',
      }, h('path', { d: glyphPaths[name] || glyphPaths.overview }));
    };
    // 按名字哈希出 0..4 的柔和头像色组，与 workspace.js 的 avatarTone 同一算法，列表与会话头像颜色一致。
    const avatarTone = name => {
      let hash = 0;
      for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
      return hash % 5;
    };
    const avatarTile = (name, className = 'sales-tile') => h('span', { className, 'data-tone': avatarTone(name), 'aria-hidden': true }, [...(name || '客')][0]);

    let customerRead;
    function getLead(payload, signal) {
      if (!teamMode || payload || signal) return fetchLead(payload, signal);
      return customerRead ??= fetchLead(null, AbortSignal.timeout(15000)).finally(() => { customerRead = undefined; });
    }

    async function fetchLead(payload, signal) {
      const request = payload ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      } : { signal };
      const endpoint = teamMode ? teamApi + (payload ? 'customers' : 'customers?view=list') : payload ? '/sales/api/lead' : '/api/sales/lead';
      const response = await fetch(endpoint, request);
      checkSession(response);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作暂时不可用');
      if (teamMode) return { ...result, agents: [result.person], dailyAgents: [result.person],
        chatWorkspaceReady: true, gradeSuggestionReady: true };
      return result;
    }

    const button = (label, props = {}) => h('button', { className: 'sales-button', type: 'button', ...props }, label);
    const caption = (text, props = {}) => h('p', { className: 'sales-muted', ...props }, text);
    const status = stage => h('span', { className: 'sales-status', 'data-stage': stage }, stage);
    const quietButton = (label, props = {}) => button(label, { className: 'sales-button sales-small-button', ...props });
    const eventLabel = { assign: '分派客资', follow: '记录跟进', import: '新增客户', handoff: '客户交接', grade: '调整等级',
      'purchase-grade': '事项评级', 'purchase-fact': '修改事项资料', 'purchase-decision': '确认购买事项',
      'queue-status': '更新状态', 'wecom-removed': '企微客户流失', 'wecom-restored': '企微客户恢复', 'identity-claim': '认领会话' };
    const queueLabels = { current: '全部在跟', first: '刚加上', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
    const queueLabel = item => queueLabels[item.queueStatus] || item.stage;
    const fact = (label, value) => h('div', { key: label }, h('dt', null, label), h('dd', null, value));
    function evidenceList(items, label) {
      return h('ol', { className: 'sales-grade-evidence', 'aria-label': label },
        ...items.map((item, idx) => h('li', { key: (item.label || '') + (item.ref || idx) },
          caption([item.label, item.source, item.from, item.at && when(item.at), item.ref].filter(Boolean).join(' · ')),
          h('span', null, item.text))));
    }

    const gradeLabel = value => h('span', { className: 'sales-grade', 'data-grade': value || '' }, value ? value + ' 级' : '待分级');
    const displayGrade = lead => lead.effectiveGrade ?? lead.grade;
    const businessTimeInput = (timeZone = 'Asia/Shanghai', date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
      timeZone, dateStyle: 'short', timeStyle: 'short',
    }).format(date).replace(' ', 'T');

    // 页面里自己画的确认框 / 填写框。
    // 工作台嵌在 DeepSeek Harness 和侧边栏里时，浏览器自带的 confirm / prompt 会被拦掉（直接当作「取消」），
    // 所以「办理离职」「解绑」「退出登录」这类要确认的操作一律用这个。
    function askDialog(message, { input = false, okLabel = '确定', placeholder = '' } = {}) {
      return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.setAttribute('aria-label', '请确认');
        dialog.style.cssText = 'border:0;border-radius:16px;padding:20px 22px 16px;width:min(420px,calc(100vw - 40px));' +
          'box-shadow:0 18px 48px rgba(15,17,21,.22);font:14px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
          'color:#0f1115;background:#fff;';
        const text = document.createElement('p');
        text.textContent = message;
        text.style.cssText = 'margin:0 0 14px;white-space:pre-line;';
        dialog.append(text);
        let field = null;
        if (input) {
          field = document.createElement('textarea');
          field.rows = 3;
          field.placeholder = placeholder;
          field.style.cssText = 'width:100%;box-sizing:border-box;margin:0 0 14px;padding:8px 10px;border:1px solid rgba(15,17,21,.16);' +
            'border-radius:10px;font:inherit;resize:vertical;';
          dialog.append(field);
        }
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
        const make = (label, primary) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.style.cssText = 'height:32px;padding:0 14px;border-radius:9px;font:inherit;cursor:pointer;' + (primary
            ? 'border:0;background:#0f1115;color:#fff;' : 'border:1px solid rgba(15,17,21,.16);background:#fff;color:#0f1115;');
          return button;
        };
        const cancel = make('取消', false);
        const ok = make(okLabel, true);
        row.append(cancel, ok);
        dialog.append(row);
        let done = false;
        const finish = value => {
          if (done) return;
          done = true;
          dialog.close();
          dialog.remove();
          resolve(value);
        };
        cancel.addEventListener('click', () => finish(input ? null : false));
        ok.addEventListener('click', () => {
          if (!input) return finish(true);
          const value = field.value.trim();
          if (!value) { field.focus(); field.style.borderColor = '#c92a2a'; return; }
          finish(value);
        });
        dialog.addEventListener('cancel', event => { event.preventDefault(); finish(input ? null : false); });
        document.body.append(dialog);
        dialog.showModal();
        (field || ok).focus();
      });
    }
    const askConfirm = (message, okLabel) => askDialog(message, { okLabel });
    const askText = (message, placeholder) => askDialog(message, { input: true, placeholder });

    async function dailyRequest(actor, payload, signal, view, id, date) {
      const options = payload ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
      } : { signal };
      const query = new URLSearchParams(teamMode ? {} : { actor });
      if (view) query.set('view', view);
      if (id) query.set('id', id);
      if (date) query.set('date', date);
      const response = await fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query, options);
      checkSession(response);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '日报暂不可用');
      return data;
    }

    function salesSettingsHash(hash) {
      const [path, query] = hash.split('?');
      const legacy = { '#sales-wecom': 'status', '#sales-conn': 'status', '#sales-team-accounts': 'accounts' };
      if (Object.hasOwn(legacy, path)) return '#sales-settings?section=' + legacy[path];
      if (path !== '#sales-settings') return '';
      const section = new URLSearchParams(query).get('section');
      return section ? '#sales-settings?section=' + encodeURIComponent(section) : '#sales-settings';
    }
    function linkedSettingsSection() {
      const hash = salesSettingsHash(window.location.hash);
      return hash ? new URLSearchParams(hash.split('?')[1]).get('section') || '' : null;
    }
    const reportHashes = ['#sales-deals', '#sales-daily', '#sales-feishu-master', '#sales-boss-board', '#sales-team', '#sales-reports', '#sales-settings', '#sales-coach', '#sales-redline'];

    const SALES_NAV_VERSION = 1;
    const SALES_NAV_MODULES = ['coach', 'customers', 'reports', 'redline', 'settings'];
    const SALES_NAV_PLAN_BUCKETS = new Set(['all', 'late', 'today', 'wait']);
    const SALES_NAV_SCOPES = new Set(['mine', 'all']);
    const SALES_NAV_SECTIONS = new Set(['', 'my-followup-location', 'accounts', 'connect', 'business', 'ai', 'knowledge', 'notify', 'quality', 'redline', 'feishu', 'wecom', 'status', 'people', 'followup']);
    const SALES_NAV_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
    const SALES_NAV_DATE_OK = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const at = new Date(value + 'T00:00:00Z');
      return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value;
    };
    const isPlainObj = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
    const isNavRequestId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 128 && !/[\x00-\x1f\x7f<>]/.test(value);
    const SALES_NAV_PARAM_KEYS = {
      coach: new Set(['customerId']),
      customers: new Set(['customerId', 'planBucket', 'scope']),
      reports: new Set(['date']),
      redline: new Set(['qualityId']),
      settings: new Set(['section']),
    };
    function validateSalesNavParams(module, rawParams) {
      if (rawParams === undefined) return { ok: true, params: {} };
      if (!isPlainObj(rawParams)) return { ok: false, params: {} };
      const allowed = Object.hasOwn(SALES_NAV_PARAM_KEYS, module) ? SALES_NAV_PARAM_KEYS[module] : null;
      if (!allowed) return { ok: false, params: {} };
      const out = {};
      for (const [key, value] of Object.entries(rawParams)) {
        if (value === undefined) continue;
        if (!allowed.has(key)) return { ok: false, params: {} };
        if (key === 'customerId' || key === 'qualityId') {
          if (typeof value !== 'string' || !SALES_NAV_ID_PATTERN.test(value)) return { ok: false, params: {} };
          out[key] = value;
        } else if (key === 'planBucket') {
          if (typeof value !== 'string' || !SALES_NAV_PLAN_BUCKETS.has(value)) return { ok: false, params: {} };
          out.planBucket = value;
        } else if (key === 'scope') {
          if (typeof value !== 'string' || !SALES_NAV_SCOPES.has(value)) return { ok: false, params: {} };
          out.scope = value;
        } else if (key === 'date') {
          if (!SALES_NAV_DATE_OK(value)) return { ok: false, params: {} };
          out.date = value;
        } else if (key === 'section') {
          if (typeof value !== 'string' || !SALES_NAV_SECTIONS.has(value)) return { ok: false, params: {} };
          out.section = value;
        }
      }
      return { ok: true, params: out };
    }
    function sanitizeSalesNavParams(module, rawParams) {
      const checked = validateSalesNavParams(module, rawParams);
      return checked.ok ? checked.params : {};
    }
    const SALES_NAV_ENVELOPE_KEYS = {
      SALES_READY: new Set(['version', 'type', 'generation', 'module', 'capabilities', 'salesAccess', 'badges']),
      SALES_STATE_SYNC: new Set(['version', 'type', 'generation', 'module', 'capabilities', 'salesAccess', 'badges']),
      SALES_HOST_ACK: new Set(['version', 'type', 'generation', 'submenuAvailable', 'activeModule']),
      SALES_NAVIGATE: new Set(['version', 'type', 'requestId', 'generation', 'module', 'params']),
      SALES_NAVIGATED: new Set(['version', 'type', 'requestId', 'generation', 'ok', 'module', 'reason']),
      SALES_LOGOUT: new Set(['version', 'type', 'requestId', 'generation']),
    };
    const SALES_CAPABILITY_KEYS = new Set(['viewTeamDaily', 'viewTeamDealDetails', 'backfillAllDaily', 'qualityReview']);
    function validateSalesNavEnvelope(msg) {
      if (!isPlainObj(msg) || msg.version !== SALES_NAV_VERSION || typeof msg.type !== 'string') return false;
      const keys = Object.hasOwn(SALES_NAV_ENVELOPE_KEYS, msg.type) ? SALES_NAV_ENVELOPE_KEYS[msg.type] : null;
      if (!keys) return false;
      for (const k of Object.keys(msg)) {
        if (!keys.has(k)) return false;
      }
      const hasPosGen = Number.isSafeInteger(msg.generation) && msg.generation > 0;
      if (msg.type === 'SALES_READY') {
        if (msg.generation !== undefined && (!Number.isSafeInteger(msg.generation) || msg.generation < 0)) return false;
        if (!SALES_NAV_MODULES.includes(msg.module)) return false;
        if (msg.salesAccess !== undefined && typeof msg.salesAccess !== 'boolean') return false;
        if (msg.capabilities !== undefined && !isPlainObj(msg.capabilities)) return false;
        if (msg.badges !== undefined && !isPlainObj(msg.badges)) return false;
        return true;
      }
      if (!hasPosGen) return false;
      if (msg.type === 'SALES_STATE_SYNC') {
        if (!SALES_NAV_MODULES.includes(msg.module)) return false;
        if (msg.salesAccess !== undefined && typeof msg.salesAccess !== 'boolean') return false;
        if (msg.capabilities !== undefined && !isPlainObj(msg.capabilities)) return false;
        if (msg.badges !== undefined && !isPlainObj(msg.badges)) return false;
        return true;
      }
      if (msg.type === 'SALES_HOST_ACK') {
        if (typeof msg.submenuAvailable !== 'boolean') return false;
        if (msg.activeModule !== undefined && !SALES_NAV_MODULES.includes(msg.activeModule)) return false;
        return true;
      }
      if (msg.type === 'SALES_NAVIGATE') {
        return isNavRequestId(msg.requestId) && SALES_NAV_MODULES.includes(msg.module);
      }
      if (msg.type === 'SALES_NAVIGATED') {
        if (!isNavRequestId(msg.requestId) || typeof msg.ok !== 'boolean' || !SALES_NAV_MODULES.includes(msg.module)) return false;
        if (msg.reason !== undefined && (typeof msg.reason !== 'string' || !['forbidden', 'invalid'].includes(msg.reason))) return false;
        return true;
      }
      if (msg.type === 'SALES_LOGOUT') {
        return isNavRequestId(msg.requestId);
      }
      return false;
    }
    function normalizeSalesCapabilities(data, { salesAccess = true, manager = false } = {}) {
      const caps = isPlainObj(data?.capabilities) ? data.capabilities : null;
      if (caps) {
        return {
          viewTeamDaily: caps.viewTeamDaily === true,
          viewTeamDealDetails: caps.viewTeamDealDetails === true,
          backfillAllDaily: caps.backfillAllDaily === true,
          qualityReview: caps.qualityReview === true,
        };
      }
      const legacyTeam = Boolean(salesAccess && (data?.person?.capabilities?.viewTeam === true || manager));
      const legacyAdmin = Boolean(salesAccess && (data?.role === 'admin' || data?.peopleAdmin === true || data?.settingsAdmin === true));
      return {
        viewTeamDaily: legacyTeam,
        viewTeamDealDetails: legacyTeam,
        backfillAllDaily: legacyAdmin,
        qualityReview: data?.qualityReview === true,
      };
    }
    function canAccessSalesModule(module, { salesAccess = true, boardOnly = false, capabilities = {} } = {}) {
      if (!SALES_NAV_MODULES.includes(module)) return false;
      if (module === 'coach' || module === 'customers') return Boolean(salesAccess && !boardOnly);
      if (module === 'reports') return Boolean(salesAccess && capabilities.viewTeamDaily === true);
      if (module === 'redline') return capabilities.qualityReview === true;
      return true;
    }

    const conversationLabels = { effective: '聊到了具体业务', insufficient: '提了一句，不确定算不算', none: '没聊业务' };
    const confidenceLabel = confidence => ({ high: '比较确定', medium: '不太确定', low: '拿不准' })[confidence] || '';

    function BusinessFactNote({ item, onEdit, onRevoke, locked }) {
      const fact = item.confirmation;
      if (!fact && !item.legacyIncomplete && !item.factHistory?.length) return null;
      return h('div', { className: 'sales-actions' },
        item.needsReview && caption(item.needsReview, { role: 'status' }),
        item.legacyIncomplete && caption('旧记录的时间或结果不完整，原记录已保留。'),
        item.factHistory?.length > 0 && h('details', null, h('summary', null, '以前的确认记录'),
          ...item.factHistory.map((row, index) => h('div', { key: row.eventId + ':' + index },
            caption([row.source, row.byName, row.at && when(row.at), row.confirmed ? '已确认' : '已撤销',
              row.confirmed ? row.reason : row.revokeReason]
              .filter(Boolean).join(' · ')),
            row.evidence?.length > 0 && evidenceList(row.evidence, '当时依据')))),
        item.canConfirm && (fact || item.revokedByOwner) && button(item.revokedByOwner ? '重新登记' :
          item.source === 'system' ? '改一下' : '修订记录', { disabled: locked, onClick: () => onEdit(item) }),
        item.canConfirm && fact && button('撤销确认', { disabled: locked, onClick: () => onRevoke(item) }));
    }

    const reviewKinds = {
      communication: { label: '有效沟通', positive: 'effective', yes: '算有效', no: '不算', suggest: '让 AI 看看',
        statuses: conversationLabels, none: '没有有效沟通' },
      appointment: { label: '预约', positive: 'ready', yes: '算约上了', no: '没约成', suggest: '让 AI 看看约没约',
        statuses: { ready: '客户同意了具体时间', pending: '约了但时间没定', none: '没约' }, none: '没约成' },
      diagnosis: { label: '完成诊断', positive: 'completed', yes: '算完成了', no: '没完成', suggest: '让 AI 看看',
        statuses: { completed: '有完成诊断的记录', scheduled: '只是约了或在准备', unclear: '说完成了，还要确认', none: '没有诊断记录' }, none: '没完成诊断' },
    };

    function reviewVerdict(kind, suggestion, decision) {
      return suggestion ? (suggestion.status === (decision === 'none' ? 'none' : reviewKinds[kind].positive) ? 'adopt' : 'override') : undefined;
    }

    function DailyReviewCard({ kind, item, date, role, onUpdate, onEdit, onRevoke, locked }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      const spec = reviewKinds[kind];
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      const confirmable = item.canConfirm && (!confirmed || item.stale) && Boolean(draft);
      const positive = draft?.status === spec.positive;
      const appointmentTime = kind === 'appointment' && draft?.scheduledAt;
      const evidence = draft?.evidence || [];
      const quote = evidence.find(row => row.from === '客户') || evidence[0];
      const confidence = confidenceLabel(draft?.confidence);
      async function run(operation, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action: kind + '-' + operation, id: item.id, date, version: item.version,
            decision, reason, ...(operation === 'confirm' && { aiVerdict: reviewVerdict(kind, draft, decision),
              onBehalfOf: item.onBehalfOf, eventId: item.factHistory?.at(-1)?.eventId || confirmed?.eventId, revision: item.factHistory?.at(-1)?.revision }) });
          onUpdate();
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      const disabled = busy || locked;
      const adopt = decision => ({ disabled, className: 'sales-button sales-small-button sales-primary',
        onClick: () => void run('confirm', decision) });
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name + ' · ' + spec.label },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-actions' }, h('strong', null, item.name), h('small', { className: 'sales-label' }, spec.label),
            role === 'manager' && item.owner?.name && h('small', { className: 'sales-label' },
              item.onBehalfOf ? '代办 · ' + item.owner.name : item.owner.name)),
          draft ? pill('AI 判断 · ' + (appointmentTime ? '已约 ' + appointmentTime.slice(5).replace('T', ' ').replace('-', '/') : spec.statuses[draft.status] || '未识别')
            + (confidence ? ' · ' + confidence : ''), 'blue')
            : item.sourceLabel && pill(item.sourceLabel)),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          draft.reason && caption(draft.reason),
          quote && h('p', { className: 'sales-review-quote' }, '“' + quote.text + '”',
            quote.at && h('span', { className: 'sales-label' }, ' · ' + clock(quote.at))),
          draft.completedOn && caption('实际完成日期 · ' + draft.completedOn))
          : h('div', { className: 'sales-actions' }, caption('当天有 ' + item.sourceCount + ' 条记录'),
            quietButton(busy ? '核对中…' : spec.suggest, { disabled, onClick: () => void run('suggest') })),
        item.source === 'manual' && caption(item.revokedByOwner ? '人工已撤销，未计入日报。'
          : confirmed?.decision === 'none' ? '人工认定未达成，未计入日报。' : '人工已确认，已计入日报。'),
        confirmed && caption([item.sourceLabel, confirmed.byName, confirmed.at && when(confirmed.at), confirmed.reason,
          confirmed.scheduledAt && '预约 ' + confirmed.scheduledAt.replace('T', ' ')].filter(Boolean).join(' · ')),
        draft && confirmable && h(Fragment, null,
          kind === 'communication' && !positive && draft.status !== 'none' && h('label', { className: 'sales-form' }, '觉得算有效的话，写一句当天聊了什么业务',
            h('input', { type: 'text', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) })),
          h('div', { className: 'sales-actions' },
            (positive || kind === 'communication' && draft.status !== 'none') && quietButton(
              appointmentTime ? '确认 ' + appointmentTime.slice(11, 16) : spec.yes, adopt(kind === 'communication' ? 'effective' : undefined)),
            draft.status === 'none' ? quietButton('确认' + spec.none, adopt('none'))
              : kind !== 'appointment' && quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') }),
            kind === 'appointment' ? quietButton('改时间 / 不算', { disabled, onClick: () => onEdit(item) })
              : quietButton('改一下', { disabled, onClick: () => onEdit(item) })),
          kind === 'communication' && positive && h('details', null, h('summary', null, '补充说明'),
            h('input', { type: 'text', 'aria-label': '补充说明', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) }))),
        kind === 'appointment' && draft && confirmable && draft.status !== 'none' &&
          h('details', null, h('summary', null, '直接记为没约成'),
            quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') })),
        item.aiRecognized && caption('已计入日报，可由负责销售修改。'),
        evidence.length > 0 && h('details', null, h('summary', null, '看聊天原话'), evidenceList(evidence, spec.label + '的原话')),
        h(BusinessFactNote, { item, onEdit, onRevoke, locked: disabled }));
    }

    function DossierFields({ dossier }) {
      if (!dossier) return null;
      const values = Object.values(dossier.fields).filter(item => item.value || item.manual || item.candidates?.length || item.withdrawn);
      const source = item => caption([when(item.at), item.actor === '销售' ? '销售记录' : '客户自述', '“' + item.excerpt + '”'].join(' · '));
      return h(Fragment, null,
        dossier.unresolvedIdentity && caption('以前有个同名客户，不确定是不是同一个人。', { role: 'status' }),
        values.length ? h('dl', { className: 'sales-facts sales-master-facts' },
          ...values.map(item => h('div', { key: item.label },
            h('dt', null, item.label), h('dd', null, item.value ? item.value + (item.manual ? ' · 人工修正' : '') :
              item.manual ? '已人工清空' : item.withdrawn ? '已撤回或未批准' : '待确认'),
            item.items?.length > 0 && h('details', null, h('summary', null, '查看各项依据（' + item.items.length + '）'),
              ...item.items.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))),
            item.candidates?.length > 0 && h('details', null, h('summary', null, item.manual ? '与人工值不同的聊天依据' : '可能是这几位'),
              ...item.candidates.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))))))
          : caption('聊天中暂未识别到明确的客户资料。'));
    }

    function CustomerMaster({ role, customers, initialId, onBack, onCustomer, configured, masterName }) {
      const [id, setId] = useState(() => customers.find(item => item.id === initialId)?.id ??
        [...customers].sort((a, b) => (Date.parse(b.chatFacts?.lastAt || b.lastChatAt) || 0) -
          (Date.parse(a.chatFacts?.lastAt || a.lastChatAt) || 0))[0]?.id ?? '');
      const [data, setData] = useState(null);
      const [fillPreview, setFillPreview] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (!id) return;
        const request = new AbortController();
        setError('');
        dailyRequest(role, null, request.signal, 'customer-master', id).then(result => {
          if (!request.signal.aborted) setData(result);
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, id, revision]);
      const customer = data?.id === id ? data : null;
      const selected = customers.find(item => item.id === id);
      async function upload() {
        if (busy || !configured || !selected?.capabilities?.edit || !customer) return;
        setBusy('upload');
        setError('');
        try {
          setData(await dailyRequest(role, { action: 'master-upload', id }));
          setFillPreview(null);
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      async function seeChanges() {
        if (busy || !customer || !configured) return;
        setBusy('preview');
        setError('');
        setFillPreview(null);
        try {
          const preview = await dailyRequest(role,null,undefined,'customer-fill-preview',id);
          if (preview?.id !== id) throw new Error('未取得这位客户的总表预览，请重新读取。');
          setFillPreview(preview);
        } catch (error) { setError(error.message); }
        finally { setBusy(false); }
      }
      const receipt = customer?.receipt;
      const syncLabel = customer?.queued?.issue || (customer?.queued ? '已排入自动同步' : null) ||
        { unconfigured: '飞书客户主表尚未配置', 'not-uploaded': '尚未上传',
        synced: receipt?.written === false ? '已核对，无需写入' : '已上传', updated: '有更新待上传',
        'needs-review': '上次同步情况待确认', retryable: '上次未发送，可重试' }[customer?.syncState];
      return h('section', { className: 'sales-daily', 'aria-label': masterName },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, masterName),
          button('返回客户工作台', { disabled: busy, onClick: onBack })),
        !configured && caption('飞书客户主表尚未配置，可以先查看本地客户资料。'),
        customers.length ? h('div', { className: 'sales-actions sales-master-actions' },
          h('label', null, '客户 ', h('select', { value: id, disabled: busy, onChange: event => {
            setData(null);
            setFillPreview(null);
            setId(event.target.value);
          } }, ...customers.map(item => h('option', { key: item.id, value: item.id },
            item.name + ((item.owner?.name || (typeof item.owner === 'string' && item.owner)) ?
              ' · ' + (item.owner.name || item.owner) : ''))))),
          configured && selected?.capabilities?.edit && button(busy === 'upload' ? '正在上传…' : '手动上传飞书', { disabled: busy || !customer,
            className: 'sales-button sales-primary', onClick: () => void upload() }),
          configured && button(busy === 'preview' ? '正在读取…' : customer?.tableName ? '查看总表记录' : '预览自动填充', { disabled: busy || !customer, onClick: () => void seeChanges() }),
          httpsLink(customer?.url) && h('a', { href: (receipt?.target === customer.url && httpsLink(receipt.url)) || httpsLink(customer.url),
            target: '_blank', rel: 'noreferrer' }, '打开' + masterName)) : caption('暂无客户'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }),
          !customer && button('重新读取', { onClick: () => setRevision(value => value + 1) })),
        syncLabel && h('p', { role: 'status', className: 'sales-master-receipt' },
          syncLabel + (receipt?.at ? ' · 上次检查 ' + when(receipt.at) : '') +
            (receipt?.protectedCount ? ' · 保留 ' + receipt.protectedCount + ' 项原值' : '')),
        fillPreview?.id === id && h('section', { className: 'sales-section', 'aria-label': '飞书填充差异' },
          h('h3', null, customer?.tableName ? '总表记录' : '飞书填充差异'),
          httpsLink(fillPreview.url) ? h('a', { href: httpsLink(fillPreview.url), target: '_blank', rel: 'noreferrer' }, '打开客户所在行') :
          !fillPreview.linked ? caption('还没找到这位客户对应的飞书原行。') : h(Fragment, null,
            fillPreview.changes.length ? h('dl', { className: 'sales-facts sales-master-facts' },
              ...fillPreview.changes.map(item => fact(item.field, (item.before ?? '空白') + ' → ' + (item.value ?? '清空'))))
              : caption('这条原行暂无需要写入的变化。'),
            fillPreview.protected.length > 0 && caption('保留原值 · ' + fillPreview.protected.join('、'))),
          fillPreview.formalCandidates?.length > 0 && h('details', null,
            h('summary', null, '23 列业务主表候选'),
            caption('候选来自当前档案。核实业务主表里的客户原行后才可同步。'),
            h('ol', { className: 'sales-grade-evidence' },
              ...fillPreview.formalCandidates.map(item => h('li', { key: item.field },
                caption([item.field, item.origin, item.at && when(item.at)].filter(Boolean).join(' · ')),
                h('span', null, item.field === '最近沟通时间' ? when(item.value) : item.value ?? '人工清空'),
                item.evidence && h('p', null, item.evidence)))))),
        id && !customer && !error && h(ReadStatus,{text:'正在读取客户…'}),
        customer && h(Fragment, null,
          h(DossierFields, { dossier: customer.dossier }),
          h('dl', { className: 'sales-facts sales-master-facts' },
            fact('当前进度', status(customer.stage)),
            fact('正式评级', h(Fragment, null, gradeLabel(customer.grade), customer.gradeSource && caption(customer.gradeSource + '评级'))),
            customer.gradeBasis && fact('评级依据', customer.gradeBasis),
            fact('最新跟进', customer.latest || '暂无跟进'),
            fact('下一步', customer.stage === '已结束' ? '无活动计划' : [customer.nextStep, customer.nextAt].filter(Boolean).join(' · ') || '待安排'),
            customer.portrait && fact('客户画像', customer.portrait),
            customer.suggestion && fact('评级建议', customer.suggestion)),
          h('details', { className: 'sales-personnel-sources' },
            h('summary', null, '跟进与分级历史（' + customer.history.length + '）'),
            customer.history.length ? h('ol', { className: 'sales-grade-evidence sales-master-history' },
              ...customer.history.map((item, index) => h('li', { key: item.type + item.at + index },
                caption(when(item.at) + ' · ' + item.type), h('span', null, item.detail)))) : caption('暂无历史记录')),
          h('div', { className: 'sales-actions' },
            button('打开客户卡', { disabled: busy, onClick: () => onCustomer(customer.id) }))));
    }

    // 成交：AI 从聊天里发现的「可能成交」等销售确认；下面列最近 30 天确认过的成交
    function DealsPanel({ role, onCustomer }) {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState('');
      const [edits, setEdits] = useState({});
      const [revision, setRevision] = useState(0);
      const currentRequest = useRef(null);
      const refresh = () => setRevision(value => value + 1);
      useEffect(() => {
        const controller = new AbortController();
        currentRequest.current = controller;
        setState(null);
        setEdits({});
        setBusy('');
        setError('');
        void dailyRequest(role, null, controller.signal, 'deals').then(result => {
          if (!controller.signal.aborted) setState({ role, ...result });
        }, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [role, revision]);
      async function act(body) {
        const signal = currentRequest.current?.signal;
        if (busy || signal?.aborted) return;
        setBusy(body.dealId);
        setError('');
        try {
          await dailyRequest(role, body, signal);
          if (signal?.aborted) return;
          refresh();
        } catch (failure) {
          if (!signal?.aborted) setError(failure.message);
        } finally {
          if (!signal?.aborted) setBusy('');
        }
      }
      const scoped = state?.role === role ? state : null;
      const pending = scoped?.pending || [];
      const recent = scoped?.recent || [];
      const edit = (id, key, value) => setEdits(current => ({ ...current, [id]: { ...current[id], [key]: value } }));
      const money = value => '¥' + Number(value || 0).toLocaleString('zh-CN');
      return h('section', { className: 'sales-daily sales-deals', 'aria-label': '成交管理' },
        h('div', { className: 'sales-section-title' },
          h('h3', null, '成交确认与近 30 天记录'),
          quietButton('刷新成交', { disabled: Boolean(busy), onClick: refresh })),
        !scoped && !error && h(ReadStatus,{text:'正在读取历史记录…',compact:true}),
        scoped && !pending.length && !recent.length && caption('近期暂无成交。新成交请在客户卡中登记。'),
        pending.length > 0 && h(Fragment, null,
          h('h2', null, '可能成交了', h('small', null, 'AI 从聊天中识别，确认后计入业绩')),
          ...pending.map(row => {
            const draft = { amount: row.amount ?? '', paid: '', product: row.product || '', date: row.date, ...edits[row.id] };
            return h('article', { key: row.id, className: 'sales-deal-card' },
              h('div', { className: 'sales-deal-head' },
                h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.customerId) }, row.customerName),
                h('small', null, [role === 'manager' && row.ownerName, row.date].filter(Boolean).join(' · '))),
              row.quote && h('blockquote', null, '客户说：「' + row.quote + '」'),
              row.canConfirm && h('div', { className: 'sales-deal-form' },
                h('label', null, '产品', h('input', { value: draft.product, onChange: event => edit(row.id, 'product', event.target.value) })),
                h('label', null, '成交金额', h('input', { inputMode: 'decimal', value: draft.amount, placeholder: '元', onChange: event => edit(row.id, 'amount', event.target.value) })),
                h('label', null, '已收款', h('input', { inputMode: 'decimal', value: draft.paid, placeholder: '没收写 0', onChange: event => edit(row.id, 'paid', event.target.value) })),
                h('label', null, '成交日期', h('input', { type: 'date', max: crmToday(), value: draft.date, onChange: event => edit(row.id, 'date', event.target.value) }))),
              row.canConfirm && h('div', { className: 'sales-actions' },
                button(busy === row.id ? '保存中…' : '确认成交', { className: 'sales-button sales-primary', disabled: Boolean(busy),
                  onClick: () => void act({ action: 'deal-confirm', dealId: row.id, ...draft }) }),
                quietButton('不是成交', { disabled: Boolean(busy), onClick: () => void act({ action: 'deal-dismiss', dealId: row.id }) })));
          })),
        recent.length > 0 && h('details', { className: 'sales-deal-recent', open: !pending.length },
          h('summary', null, '最近 30 天成交 ' + recent.length + ' 单 · ' + money(recent.reduce((sum, row) => sum + Math.round((row.amount || 0) * 100), 0) / 100)),
          h('ul', null, ...recent.map(row => h('li', { key: row.id },
            h('span', null, h('b', null, row.customerName), h('small', null, [row.date, role === 'manager' && row.ownerName, row.product,
              row.source === 'ai' ? 'AI 发现' : '手动登记'].filter(Boolean).join(' · '))),
            h('span', { className: 'sales-actions' }, h('strong', null, money(row.amount)),
              row.paid > 0 && h('small', null, '已收 ' + money(row.paid)),
              row.canRevoke && quietButton('撤销', { disabled: Boolean(busy), onClick: async () => {
                const reason = await askText('为什么撤销这笔成交？（比如退款、登记错了）');
                if (reason?.trim()) void act({ action: 'deal-revoke', dealId: row.id, reason });
              } })))))),
        error && caption(error, { role: 'alert' }));
    }

    function DailyBackfillCard({ onDone }) {
      const [preview, setPreview] = useState(null);
      const [from, setFrom] = useState('');
      const [to, setTo] = useState('');
      const [loading, setLoading] = useState(false);
      const [running, setRunning] = useState(false);
      const [progress, setProgress] = useState('');
      const [result, setResult] = useState(null);
      const [error, setError] = useState('');
      const cancelRef = useRef(false);

      async function loadPreview(nextFrom = from, nextTo = to) {
        setLoading(true);
        setError('');
        try {
          const query = new URLSearchParams({ view: 'backfill-preview' });
          if (!teamMode) query.set('actor', 'manager');
          if (nextFrom) query.set('from', nextFrom);
          if (nextTo) query.set('to', nextTo);
          const response = await fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query);
          checkSession(response);
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || '无法计算历史日报范围');
          setPreview(data);
          if (!nextFrom) setFrom(data.from || '');
          if (!nextTo) setTo(data.to || '');
        } catch (err) {
          setError(err.message);
        } finally {
          setLoading(false);
        }
      }

      useEffect(() => { void loadPreview('', ''); }, []);

      async function startBackfill() {
        if (running) return;
        cancelRef.current = false;
        setRunning(true);
        setError('');
        setResult(null);
        let cursor = from || preview?.from || '';
        let uploaded = 0;
        let skippedSynced = 0;
        let skippedLocked = 0;
        let failed = 0;
        const errors = [];
        try {
          while (!cancelRef.current) {
            setProgress('正在按天补传到飞书（从 ' + (cursor || '最早客资日期') + ' 起，已补 ' + uploaded + ' 条）…');
            const batch = await dailyRequest('manager', {
              action: 'daily-backfill',
              from: from || 'auto',
              to: to || 'auto',
              cursorDate: cursor || undefined,
              notify: false,
              maxUploads: 15,
            });
            uploaded += batch.uploaded || 0;
            skippedSynced += batch.skippedSynced || 0;
            skippedLocked += batch.skippedLocked || 0;
            failed += batch.failed || 0;
            if (Array.isArray(batch.errors)) errors.push(...batch.errors);
            if (batch.done || !batch.nextDate || (batch.nextDate === cursor && !batch.uploaded)) break;
            cursor = batch.nextDate;
          }
          setResult({ uploaded, skippedSynced, skippedLocked, failed, cancelled: cancelRef.current, errors: errors.slice(0, 8) });
          setProgress('');
          await loadPreview(from, to);
          onDone?.();
        } catch (err) {
          setError(err.message);
          setProgress('');
        } finally {
          setRunning(false);
        }
      }

      return h('section', { className: 'sales-soft-card', 'aria-label': '补传历史日报到飞书' },
        h('div', { className: 'sales-section-title' },
          h('h3', null, '不依赖销售 · 按天补传历史日报到飞书'),
          preview?.earliestDate && h('span', { className: 'sales-label' }, '最早客资记录：' + preview.earliestDate)),
        caption('补传已过统计截点的日报，按人、按日期更新飞书原记录。补传会跳过已锁定的日报，群里不发播报。'),
        h('div', { className: 'sales-actions' },
          h('label', null, '起始日期 ', h('input', {
            type: 'date', value: from, max: to || preview?.to || undefined, disabled: running || loading,
            onChange: event => { setFrom(event.target.value); void loadPreview(event.target.value, to); },
          })),
          h('label', null, '截止日期 ', h('input', {
            type: 'date', value: to, min: from || undefined, max: preview?.to || undefined, disabled: running || loading,
            onChange: event => { setTo(event.target.value); void loadPreview(from, event.target.value); },
          })),
          quietButton(loading ? '计算中…' : '重新计算范围', { disabled: running || loading, onClick: () => void loadPreview(from, to) })),
        preview && !preview.configured && caption('尚未配置飞书「人员日报」表，请先在「设置 → 连接 → 飞书表格」完成配置。', { role: 'alert' }),
        preview && preview.configured && caption(
          '覆盖 ' + preview.totalDays + ' 个有业务日期（' + preview.from + ' 至 ' + preview.to + '），共 ' + preview.totalRows +
          ' 条：待补传 ' + preview.toUpload + ' 条 · 已同步 ' + preview.alreadySynced + ' 条' +
          (preview.skippedLocked ? ' · 已锁定跳过 ' + preview.skippedLocked + ' 条' : '')),
        progress && caption(progress, { role: 'status' }),
        result && caption(
          (result.cancelled ? '已停止补传：' : '补传完成：') + '成功补传 ' + result.uploaded + ' 条，已同步跳过 ' + result.skippedSynced +
          ' 条' + (result.skippedLocked ? '，已锁定跳过 ' + result.skippedLocked + ' 条' : '') +
          (result.failed ? '，失败 ' + result.failed + ' 条' : '') + '。',
          { role: result.failed ? 'alert' : 'status' }),
        result?.errors?.length > 0 && caption('部分失败：' + result.errors.map(item => item.date + ' ' + item.personName + '（' + item.error + '）').join('；'), { role: 'alert' }),
        error && caption(error, { role: 'alert' }),
        h('div', { className: 'sales-actions' },
          button(running ? '正在按天补传…' : '一键按天补传到飞书' + (preview?.toUpload ? '（' + preview.toUpload + ' 条）' : ''), {
            className: 'sales-button sales-primary',
            disabled: running || loading || !preview?.configured || !preview?.toUpload,
            onClick: () => void startBackfill(),
          }),
          running && quietButton('停止', { onClick: () => { cancelRef.current = true; } })));
    }

    // These are different populations, not stages of a single conversion funnel.
    function reportMetrics(totals) {
      const metric = (key,alternate) => {
        const value = totals?.[key] ?? totals?.[alternate];
        return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
      };
      const count = (key,unit) => metric(key) === null ? '—' : metric(key).toLocaleString('zh-CN') + ' ' + unit;
      const amount = (key,alternate) => metric(key,alternate) === null ? '—' : '¥' + metric(key,alternate).toLocaleString('zh-CN');
      return [
        ['新加好友',count('wechatAdded','位'),'本期新增客户','users'],
        ['有效沟通',count('communicationConfirmed','位'),'按客户去重','message-circle'],
        ['通话录音',count('phoneCalls','通'),'本期已计入','phone-call'],
        ['确认成交',amount('saleAmount','salesAmount'),count('sales','单') + ' · 收款 ' + amount('paymentAmount','paidAmount'),'circle-check'],
      ];
    }
    function ReportMetrics({ totals, title = '当日数据', uploaded, total }) {
      return h('section',{className:'sales-report-funnel','aria-label':title},
        h('div',{className:'sales-toolbar'},
          h('strong',{style:{fontSize:'14px',color:'var(--heading)'}},title),
          total === 0 ? caption('暂无应传日报') : h(ReadCount,{title:'已传日报',value:uploaded,total})),
        h('div',{className:'sales-funnel-steps'},
          ...reportMetrics(totals).map(([name,value,desc,icon]) =>
            h('div',{key:name,className:'sales-funnel-step'},
              h('div',{className:'sales-funnel-step-head'},h('span',{className:'ds-metric-label'},visIcon(icon),name)),
              h('strong',null,value),h('span',{className:'sales-label'},desc)))));
    }

    function reportBarCell(val, maxVal, tone = '', isMoney = false) {
      if (val == null || val === '' || !Number.isFinite(Number(val))) return '—';
      const num = Number(val);
      const width = maxVal > 0 && num > 0 ? Math.max(6, Math.min(100, Math.round((num / maxVal) * 100))) : 0;
      return h('div', { className: 'sales-cell-bar' },
        h('span', { className: 'sales-cell-bar-val' }, isMoney ? '¥' + num.toLocaleString('zh-CN') : num),
        h('div', { className: 'sales-cell-track' },
          h('div', { className: 'sales-cell-fill', 'data-tone': tone || undefined, style: { width: width + '%' } })));
    }

    function checkedDailyPreview(report) {
      if (typeof report?.today !== 'string' || typeof report.window?.label !== 'string' ||
          !Array.isArray(report.metrics) || !Array.isArray(report.rows) ||
          (report.activity != null && !Array.isArray(report.activity))) {
        throw new Error('日报数据不完整，请重新读取。');
      }
      return report;
    }
    function DailyDealDetails({ date, accountId = '', accountName = '', onCustomer, onClose }) {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      useEffect(() => {
        const controller = new AbortController();
        setData(null);
        setLoading(true);
        setError('');
        const query = new URLSearchParams({ view: 'deal-details', date });
        if (accountId) query.set('accountId', accountId);
        fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query, { signal: controller.signal })
          .then(async response => {
            checkSession(response);
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || '成交明细暂不可用');
            const summaryOk = Boolean(result?.summary && typeof result.summary === 'object' && !Array.isArray(result.summary));
            const accountOk = accountId
              ? result?.accountId === accountId
              : (result?.accountId === null || result?.accountId === undefined || result?.accountId === '');
            const rowsOk = Array.isArray(result?.dealDetails) &&
              result.dealDetails.every(row => row && typeof row === 'object' && !Array.isArray(row));
            if (!result || typeof result !== 'object' || Array.isArray(result) ||
                typeof result.date !== 'string' || result.date !== date || !accountOk || !summaryOk || !rowsOk) {
              throw new Error('成交明细响应不完整或与筛选条件不匹配，请重试。');
            }
            return result;
          })
          .then(result => { if (!controller.signal.aborted) setData(result); })
          .catch(failure => { if (!controller.signal.aborted) setError(failure.message || '读取成交明细失败'); })
          .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
      }, [date, accountId]);
      const isNum = value => typeof value === 'number' && Number.isFinite(value);
      const money = value => isNum(value) ? '¥' + value.toLocaleString('zh-CN') : '—';
      const countText = value => isNum(value) ? String(value) : '—';
      const items = Array.isArray(data?.dealDetails) ? data.dealDetails : [];
      const summary = data?.summary || null;
      return h('section', { className: 'sales-soft-card', 'aria-label': '当日成交明细' },
        h('div', { className: 'sales-toolbar' },
          h('strong', { style: { fontSize: '13.5px', color: 'var(--heading)' } },
            date + ' 成交明细' + (accountName ? ' · ' + accountName : '（团队合计）')),
          quietButton('收起明细', { onClick: onClose })),
        loading && h(ReadStatus, { text: '正在读取当日成交明细…', compact: true }),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        data && summary && h(Fragment, null,
          caption('成交 ' + countText(summary.sales) + ' 单 · 金额 ' + money(summary.saleAmount) +
            ' · 收款 ' + countText(summary.payments) + ' 笔 · 已收 ' + money(summary.paymentAmount)),
          items.length > 0
            ? h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '团队当日成交明细' },
              h('thead', null, h('tr', null, ...['客户', '产品', '成交金额', '已收款', '成交日期', '登记销售', '当前负责人'].map(label =>
                h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, ...items.map(row => h('tr', { key: row.dealId },
                h('th', { scope: 'row' },
                  onCustomer
                    ? h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer(row.customerId) }, row.customerName || row.customerId)
                    : (row.customerName || row.customerId),
                  row.readOnly && h('span', { className: 'sales-pill', style: { marginLeft: '6px' } }, '只读')),
                h('td', null, row.product || '—'),
                h('td', null, money(row.amount)),
                h('td', null, money(row.paid)),
                h('td', null, row.date || '—'),
                h('td', null, row.confirmedOwnerName || '—'),
                h('td', null, row.currentOwnerName || '—'))))))
            : caption('该统计窗口内暂无确认成交记录。')));
    }

    function DailyDashboard({ role, leads = [], masterName, onCustomer, initialDate = '', canUploadDaily, canBackfillAllDaily, canViewDealDetails, onMaster, onSettings, timezone }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [requestedDate, setDate] = useState(initialDate || '');
      useEffect(() => { if (initialDate) setDate(initialDate); }, [initialDate]);
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [showBackfill, setShowBackfill] = useState(false);
      const [dealDetailScope, setDealDetailScope] = useState(null);
      const [ledger, setLedger] = useState(null);
      const [receivedAt,setReceivedAt] = useState(null);
      const [alertsError,setAlertsError] = useState('');
      const allowBackfill = canBackfillAllDaily != null ? Boolean(canBackfillAllDaily) : role === 'manager';
      const allowDealDetails = canViewDealDetails != null ? Boolean(canViewDealDetails) : role === 'manager';
      // Let the server choose today's business date, including the reporting cut-off.
      const today = report?.today || businessTimeInput(timezone).slice(0,10);
      const date = requestedDate || report?.date || today;
      const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      useEffect(() => {
        const request = new AbortController();
        setReport(null);
        setError('');
        setLedger(null);
        setAlertsError('');
        dailyRequest(role, null, request.signal, 'personnel-preview', null, requestedDate).then(data => {
          if (!request.signal.aborted) {
            if (requestedDate && data?.date && data.date !== requestedDate) throw new Error('返回的日报日期不匹配，请重试。');
            setReport(checkedDailyPreview(data));
            setReceivedAt(Date.now());
          }
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        if (role === 'manager' && teamMode) {
          salesApi('notification-status', null, request.signal).then(res => {
            if (!request.signal.aborted) setLedger(res);
          }, () => { if (!request.signal.aborted) setAlertsError('团队提醒暂时未能更新。'); });
        }
        return () => request.abort();
      }, [role, revision, requestedDate]);
      function chooseDate(day) {
        setUploadFeedback(null);
        setDate(day === today ? '' : day);
      }
      async function uploadDaily(action = 'daily-upload') {
        if (uploading) return;
        setUploading(true);
        setUploadFeedback(null);
        try {
          const { receipt, rows } = await dailyRequest(role,{action,date});
          if (!receipt || (Array.isArray(rows) && !rows.length)) throw new Error('没有取得日报回执，请核对工作号与飞书状态。');
          if (Array.isArray(rows) && rows.some(row => !row?.receipt)) throw new Error('部分工作号缺少日报回执，请刷新核对。');
          const text = receipt.mode === 'withdrawn' ? '飞书已读回撤回状态' :
            receipt.mode === 'manual' ? '已锁定' : receipt.created ? '已上传到飞书' : '飞书日报原行已更新';
          setUploadFeedback({ text });
          setRevision(value => value + 1);
        } catch (error) {
          setUploadFeedback({ text: error.message, error: true });
          setRevision(value => value + 1);
        } finally {
          setUploading(false);
        }
      }
      if (!report) return h('section', { className: 'sales-daily' },
        h(ReadStatus,{text:'正在读取' + (requestedDate || '今天') + '的人员日报…',error,retry:()=>setRevision(n=>n+1)}),
        error && button('返回今天', { onClick: () => {
          setDate('');
          setRevision(value => value + 1);
        } }));
      const activityById = new Map((report.activity || []).map(row => [row.id, row]));
      const maxByMetric = Object.fromEntries((report.metrics || []).map(({ id }) => [
        id,
        Math.max(1, ...(report.rows || []).map(row => Number(row[id] || 0))),
      ]));
      const metricTone = id => /amount|sales$/i.test(id) ? 'green' : /comm/i.test(id) ? 'purple' : /phone|call/i.test(id) ? 'orange' : '';
      const barMetrics = new Set(['wechatAdded', 'communicationConfirmed', 'phoneCalls', 'salesAmount', 'saleAmount']);
      const cells = (row, withBars = false) => (report.metrics || []).map(({ id }) => h('td', { key: id },
        withBars && barMetrics.has(id)
          ? reportBarCell(row[id], maxByMetric[id], metricTone(id), /amount/i.test(id))
          : (/amount/i.test(id) ? '¥' + Number(row[id] || 0).toLocaleString('zh-CN') : row[id])));
      const totals = report.totals || {};
      const uploadedCount = (report.activity || []).filter(row => row.receipt && row.receipt.mode !== 'withdrawn').length;
      const mgrAlerts = role === 'manager' ? teamAlerts({
        ledger, report,
        onSettings: s => onSettings?.(s),
        onReports: () => {},
      }).filter(a => a.key.startsWith('permission:') || a.key.startsWith('report:')) : [];
      const transfers = role === 'manager'
        ? (leads || []).flatMap(lead => (lead.transfers || []).map(row => ({ ...row, lead }))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        : [];
      const mdShort = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : ''; };
      return h('section', { className: 'sales-daily', 'aria-label': '团队日报' },
        h('div', { className: 'sales-toolbar sales-report-toolbar' },
          h('div', { className: 'sales-chips' },
            ...[[report.today, '今天 ' + report.today.slice(5).replace('-', '/')], [yesterday, '昨天']]
              .map(([day, label]) => button(label, { key: day, className: 'sales-chip', 'aria-pressed': day === date,
                disabled: uploading, onClick: () => chooseDate(day) })),
            h('label', { className: 'sales-chip sales-date-chip', 'data-selected': ![report.today, yesterday].includes(date) },
              [report.today, yesterday].includes(date) ? '选择日期' : date,
              h('input', { type: 'date', 'aria-label': '选择日期', value: date, max: report.today, disabled: uploading,
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch { /* native date control remains available */ } },
                onChange: event => { if (event.target.value) chooseDate(event.target.value); } }))),
          h('div', { className: 'sales-actions' },
            h('span', { className: 'sales-label' }, report.window.label),
            receivedAt && h('span',{className:'sales-label',role:'status'},'更新于 ' + syncClock(receivedAt)),
            onMaster && quietButton(masterName, { onClick: onMaster }),
            allowDealDetails && quietButton(dealDetailScope && !dealDetailScope.accountId ? '收起成交明细' : '当日成交明细', {
              onClick: () => setDealDetailScope(cur => cur && !cur.accountId ? null : { accountId: '', accountName: '' }),
            }),
            allowBackfill && quietButton(showBackfill ? '收起历史补传' : '补传历史日报', { onClick: () => setShowBackfill(v => !v) }),
            quietButton('刷新', { disabled: uploading, onClick: () => setRevision(value => value + 1) }))),

        report.acquisitions && h('div',{className:'sales-acq', 'aria-label':'获客口径核对'},
          ...[['实际加微','actual','次'],['日报新增','daily','位'],['首次新客','first','位'],['当前持有','held','位']].map(([label,key,unit])=>
            h('div',{key},h('small',null,label),h('b',null,report.acquisitions[key]),h('small',null,unit))),
          h('p',null,'按同一客户当天首次有效添加归账 · 待认领新增 ',report.acquisitions.unclaimed,
            ' 位 · 存量待认领 ',report.acquisitions.unclaimedHeld || 0,' 位 · 原号待接管 ',report.acquisitions.takeoverHeld || 0,
            ' 位 · 归属冲突 ',report.acquisitions.conflictHeld || 0,
            ' 位 · 待核 ',report.acquisitions.pending,' 条 · 首获历史待核 ',report.acquisitions.unknownFirst,' 位')),
        mgrAlerts.length > 0 && h('div', { className: 'sales-redline-warn', role: 'status' },
          glyph('shield', 13),
          h('span', null, '待处理提醒：' + mgrAlerts.slice(0, 3).map(a => a.text).join('；') + (mgrAlerts.length > 3 ? ' 等 ' + mgrAlerts.length + ' 项' : '')),
          mgrAlerts.some(a => a.key.startsWith('permission:')) && quietButton('查看企微权限', { onClick: () => onSettings?.('wecom') })),

        alertsError && h(ReadStatus,{error:alertsError,compact:true,retry:()=>setRevision(n=>n+1)}),
        h(ReportMetrics,{totals,title:'团队日报',uploaded:uploadedCount,total:report.rows.length}),

        canUploadDaily && h('div', { className: 'sales-daily-upload' },
          h('div', { className: 'sales-actions' },
            button(uploading ? '正在上传…' : '上传日报到飞书', {
              className: 'sales-button sales-primary', disabled: uploading, onClick: () => void uploadDaily(),
            }),
            h('span', { className: 'sales-label' }, '自动汇总当日入档新客、有效沟通、录音与成交')),
          h('div', { className: 'sales-actions' },
            quietButton('锁定日报', { disabled: uploading,
              onClick: async () => { if (await askConfirm('锁定后，系统不会再自动改这份日报。')) void uploadDaily('daily-finalize'); } }),
            report.receipt && report.receipt.mode !== 'withdrawn' && quietButton('撤回日报', { disabled: uploading,
              onClick: async () => { if (await askConfirm('将飞书原记录标记为已撤回。')) void uploadDaily('daily-withdraw'); } }))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),

        h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '人员日报' },
          h('thead', null, h('tr', null, ...['接待企微号 / 销售', ...report.metrics.map(m => m.label), '日报状态'].map(label =>
            h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...report.rows.map(row => {
            const { receipt, dailyStatus } = activityById.get(row.id) || {};
            const href = httpsLink(receipt?.url);
            const stTone = dailyStatus && dailyStatus.includes('已上传') ? 'green' : dailyStatus && dailyStatus !== '今天没业务' ? 'orange' : '';
            return h('tr', { key: row.id }, h('th', { scope: 'row' }, row.name), ...cells(row, true),
              h('td', null, h('span', { className: 'sales-pill', 'data-tone': stTone || undefined }, dailyStatus || '—'),
                allowDealDetails && Number(row.sales || 0) > 0 && quietButton('成交明细', {
                  style: { marginLeft: '6px' },
                  onClick: () => setDealDetailScope(cur => cur?.accountId === row.id ? null : { accountId: row.id, accountName: row.name }),
                }),
                href && h('a', { href, target: '_blank', rel: 'noreferrer', style: { marginLeft: '6px', color: 'var(--blue)', textDecoration: 'none' } }, '查看 ↗')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(totals, false), h('td'))))),

        allowDealDetails && dealDetailScope && h(DailyDealDetails, {
          key: date + ':' + (dealDetailScope.accountId || 'all'),
          date,
          accountId: dealDetailScope.accountId,
          accountName: dealDetailScope.accountName,
          onCustomer,
          onClose: () => setDealDetailScope(null),
        }),

        role === 'manager' && h('details', { className: 'sales-disclosure' },
          h('summary', null, '客户移交记录（' + transfers.length + ' 条）'),
          transfers.length
            ? h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '客户移交' },
              h('thead', null, h('tr', null, ...['时间', '客户', '原负责', '接手人', '途径'].map(label => h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, ...transfers.slice(0, 50).map(row => h('tr', { key: row.lead.id + row.at },
                h('td', null, mdShort(row.at)),
                h('th', { scope: 'row' }, h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.lead.id) }, row.lead.name)),
                h('td', null, row.from?.name || '?'), h('td', null, row.to?.name || '?'),
                h('td', null, row.via + (row.by ? ' · ' + row.by : '')))))))
            : caption('暂无客户移交记录。离职自动交接与工作台转交均会记录在此。')),
        allowBackfill && showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        caption('有效沟通取日报服务按客户去重的结果。截图已保存只表示材料入档。电话按录音计，成交与收款按登记时间计。'));
    }

    function teamAlerts({ ledger, report, onSettings, onReports }) {
      const actions = [];
      for (const row of ledger?.noContactPermission || []) {
        const name = row.name || row.memberId;
        actions.push({ key: 'permission:' + row.memberId, tone: 'red',
          text: name + ' 的企微账号没有「客户联系」权限，新客户进不来', label: '查看处理办法', run: () => onSettings('wecom') });
      }
      const unsubmitted = new Map();
      for (const row of report.overdueDaily || []) unsubmitted.set(row.id, row.name + ' 的昨日日报 · ' + row.dailyStatus);
      for (const row of report.activity || []) {
        if (row.hasBusiness && !row.receipt && !unsubmitted.has(row.id)) unsubmitted.set(row.id, row.name + ' 的今日日报尚未上传');
      }
      for (const [id, text] of unsubmitted) actions.push({ key: 'report:' + id, tone: 'orange',
        text, label: '查看日报', run: () => onReports('daily') });
      return actions;
    }

    function TeamDashboard({ data, admin, masterName, onCustomer, onSettings, onReports, onMaster }) {
      const [report, setReport] = useState(null);
      const [ledger, setLedger] = useState(null);
      const [directory, setDirectory] = useState([]);
      const [error, setError] = useState('');
      const [ledgerError, setLedgerError] = useState('');
      const [revision, setRevision] = useState(0);
      const [showBackfill, setShowBackfill] = useState(false);
      useEffect(() => {
        const request = new AbortController();
        const read = (promise, set, failure) => promise.then(result => {
          if (!request.signal.aborted) set(result);
        }, error => { if (!request.signal.aborted) failure?.(error.message); });
        setError('');
        setLedgerError('');
        setLedger(null); setDirectory([]); setReport(null);
        void read(dailyRequest('manager', null, request.signal, 'personnel-preview').then(checkedDailyPreview), setReport, setError);
        void read(salesApi('notification-status', null, request.signal), setLedger, setLedgerError);
        if (admin) void read(salesApi('people', null, request.signal), result => setDirectory(result.people || []),setLedgerError);
        return () => request.abort();
      }, [admin, revision, data.person?.id]);
      if (!report) return h('section', { className: 'sales-daily' },
        h(ReadStatus,{error,text:'正在读取团队数据…'}),
        error && button('重新读取', { onClick: () => setRevision(value => value + 1) }));
      const excluded = directory.filter(outsideSalesRoster);
      const gone = new Set(excluded.flatMap(person => [person.id, person.wecomUserId].filter(Boolean)));
      const directoryById = new Map(directory.map(person => [person.id, person]));
      const roster = new Map(report.rows.filter(person =>
        person.id !== 'manager' && !outsideSalesRoster(person) && !gone.has(person.id))
        .map(person => [person.id, { ...person, ...directoryById.get(person.id) }]));
      const activity = (report.activity || []).filter(row => roster.has(row.id));
      const alerts = teamAlerts({ leads: (data.leads || []).filter(lead => roster.has(lead.owner?.id)),
        ledger: { ...ledger, noContactPermission: ledger?.noContactPermission?.filter(row => !gone.has(row.memberId)) },
        report: { ...report, activity, overdueDaily: report.overdueDaily?.filter(row => roster.has(row.id)) },
        onCustomer, onSettings, onReports });
      const activityById = new Map(activity.map(row => [row.id, row]));
      const summaryRows = new Map(report.rows.map(row => [row.id, row]));
      const rosterList = [...roster.values()];
      const maxAdded = Math.max(1, ...rosterList.map(p => Number(summaryRows.get(p.id)?.wechatAdded || 0)));
      const maxComm = Math.max(1, ...rosterList.map(p => Number(summaryRows.get(p.id)?.communicationConfirmed || 0)));
      const uploadedTeam = activity.filter(row => row.receipt && row.receipt.mode !== 'withdrawn').length;
      return h('section', { className: 'sales-daily sales-team-overview', 'aria-label': '团队' },
        h(ReportMetrics,{totals:report.totals,title:'今日团队战报',uploaded:uploadedTeam,total:roster.size}),
        h('div', { className: 'sales-section-title' }, h('h3', null, '需要你处理')),
        (error || ledgerError) && h(ReadStatus,{error:error || ledgerError,retry:()=>setRevision(n=>n+1),compact:true}),
        alerts.length ? h('ul', { className: 'sales-items' }, ...alerts.map(row =>
          h('li', { className: 'sales-team-alert', key: row.key },
            h('span', null, h('i', { className: 'sales-dot-state', 'data-tone': row.tone, 'aria-hidden': true }), row.text),
            quietButton(row.label, { onClick: row.run })))) : !ledgerError && (ledger ? caption('没有要处理的事。') : h(ReadStatus,{text:'正在读取团队提醒…',compact:true})),
        h('div', { className: 'sales-section-title' }, h('h3', null, '今天每个人（横向对比）')),
        h('div', { className: 'sales-daily-table sales-team-table' }, h('table', { 'aria-label': '今天每个人' },
          h('thead', null, h('tr', null, ...['人员', '新客', '有效沟通', '日报']
            .map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...rosterList.map(person => {
            const row = activityById.get(person.id);
            const synced = row?.dailyStatus && row.dailyStatus.includes('已上传');
            const wecom = person.status === 'pending-login' ? '企微 · 未登录' : person.wecomBound ? '企微已绑定' : '';
            return h('tr', { key: person.id },
              h('th', { scope: 'row' }, h('span', { className: 'sales-team-person' },
                h('span', { className: 'sales-tile', 'aria-hidden': true }, [...person.name][0]),
                h('span', null, h('strong', null, person.name), wecom && h('small', null, wecom)))),
              h('td', null, reportBarCell(summaryRows.get(person.id)?.wechatAdded ?? 0, maxAdded)),
              h('td', null, reportBarCell(summaryRows.get(person.id)?.communicationConfirmed ?? 0, maxComm, 'purple')),
              h('td', null,
                h('span', { className: 'sales-pill', 'data-tone': synced ? 'green' : row?.dailyStatus && row.dailyStatus !== '今天没业务' ? 'orange' : undefined },
                  row?.dailyStatus || '—'),
                row?.aiRecognized > 0 && caption('AI 识别 ' + row.aiRecognized + ' 项')));
          })))),
        (() => {
          // 客户移交记录：企微后台移交的、工作台转交的，都在这里
          const md = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : ''; };
          const moves = (data.leads || []).flatMap(lead => (lead.transfers || []).map(row => ({ ...row, lead })))
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
          const tally = new Map();
          for (const row of moves) {
            for (const [who, key] of [[row.from, 'out'], [row.to, 'in']]) {
              const name = who?.name || '?';
              const entry = tally.get(name) || { name, in: 0, out: 0 };
              entry[key]++;
              tally.set(name, entry);
            }
          }
          return h(Fragment, null,
            h('div', { className: 'sales-section-title' }, h('h3', null, '客户移交'),
              h('span', { className: 'sales-label' }, moves.length ? '共 ' + moves.length + ' 次' : '')),
            moves.length ? h(Fragment, null,
              h('p', { className: 'sales-transfer-tally' }, ...[...tally.values()].map(entry =>
                h('span', { key: entry.name }, h('b', null, entry.name), ' 转进 ' + entry.in + ' · 转出 ' + entry.out))),
              h('div', { className: 'sales-daily-table sales-team-table sales-transfer-table' }, h('table', { 'aria-label': '客户移交' },
                h('thead', null, h('tr', null, ...['时间', '客户', '从', '给', '怎么转的'].map(label => h('th', { key: label, scope: 'col' }, label)))),
                h('tbody', null, ...moves.slice(0, 50).map(row => h('tr', { key: row.lead.id + row.at },
                  h('td', null, md(row.at)),
                  h('th', { scope: 'row' }, h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.lead.id) }, row.lead.name)),
                  h('td', null, row.from?.name || '?'), h('td', null, row.to?.name || '?'),
                  h('td', null, row.via + (row.by ? ' · ' + row.by : '')))))))) :
              caption('还没有客户移交记录。'),
            caption('管理员可在人员管理中批量转交已离职或已移出人员的客户。企微后台办理的客户继承也会同步到这里。'));
        })(),
        showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        h('div', { className: 'sales-actions' },
          quietButton(showBackfill ? '收起历史日报补传' : '补传历史日报到飞书', { onClick: () => setShowBackfill(v => !v) }),
          quietButton('团队日报明细', { onClick: () => onReports('daily') }),
          onMaster && quietButton(masterName, { onClick: onMaster }),
          quietButton('刷新团队', { onClick: () => setRevision(value => value + 1) })));
    }
    // Keep transport activity separate from customer outcomes and task completion.
    function ReadStatus({ text, retry, error, compact = false }) {
      return h('div',{ className:'ds-read' + (compact ? ' compact' : '') + (error ? ' failed' : ''),
        role:error ? 'alert' : 'status','aria-busy':!error },
        h('div',{className:'ds-read-title'}, !error && h('i',{className:'ds-spinner','aria-hidden':true}),
          h('span',null,error || text),
          error && retry && quietButton('重试',{onClick:retry})),
        !compact && !error && h('div',{className:'ds-lines','aria-hidden':true},h('i'),h('i'),h('i')));
    }

    function ReadCount({ title, value, total }) {
      if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(value) || value < 0 || value > total) return null;
      return h('div',{className:'ds-count',role:'status'},h('span',null,title),
        h('progress',{max:total,value,'aria-label':title}),h('span',null,value + ' / ' + total));
    }

    function syncClock(stamp) {
      const value = stamp ? new Date(stamp) : null;
      return value && Number.isFinite(value.getTime()) ?
        value.toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Shanghai'}) : '';
    }

    function DeskSync({ activity, onRefresh }) {
      const { loading,failed,stamp } = activity;
      const at = syncClock(stamp);
      const label = failed ? '更新未完成' : loading ? loading : at ? '计划更新 ' + at : '正在读取计划';
      return h('span',{className:'desk ds-sync',role:'status'},
        visButton(label,onRefresh,failed ? 'plain orange' : 'plain quiet',loading ? '' : 'refresh',{
          disabled:!!loading,'aria-label':label + '，刷新数据',
          title:failed || '上次读取个人计划的时间，点击刷新数据',
        }),loading && h('i',{className:'ds-spinner','aria-hidden':true}));
    }

    const progressStyles = `
      .sales-native .ds-read { display:grid; width:100%; min-width:0; gap:17px; padding:20px 16px; font-size:13px; color:var(--muted); align-content:start; }
      .sales-native .ds-read.compact { padding:4px 0; font-size:12px; }
      .sales-native .ds-read.failed { color:var(--red); }
      .sales-native .ds-read-title,.sales-native .ds-count { display:flex; align-items:center; gap:8px; overflow-wrap:anywhere; }
      .sales-native .ds-read .ds-spinner { color:var(--blue); }
      .sales-native .ds-lines { display:grid; gap:12px; max-width:640px; }
      .sales-native .ds-lines i { height:13px; border-radius:6px; background:var(--line); }
      .sales-native .ds-lines i:nth-child(2) { width:83%; }
      .sales-native .ds-lines i:nth-child(3) { width:62%; }
      .sales-native .ds-count { font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums; }
      .sales-native .ds-count progress { accent-color:var(--blue); width:80px; height:6px; min-width:0; border:0; }
      .sales-native .ds-count progress { border-radius:8px; overflow:hidden; background:var(--track); }
      .sales-native .ds-count progress::-webkit-progress-bar { background:var(--track); }
      .sales-native .ds-count progress::-webkit-progress-value { background:var(--blue); border-radius:8px; }
      .sales-visual .ds-sync { align-items:center; gap:4px; font-variant-numeric:tabular-nums; }
      .sales-visual .ds-sync button { font-size:11.5px; padding:0 3px; }
      .sales-visual .ds-sync svg { height:13px; width:13px; }
      .sales-visual .v-people[aria-busy=true] { cursor:progress; }
      .sales-visual .v-people[aria-busy=true] .person { opacity:.7; }
      .sales-visual .ds-empty { display:grid; width:100%; grid-column:2/-1; align-content:center; padding:0 12%; gap:10px; }
      .sales-visual .ds-empty>.ds-read { max-width:520px; margin:auto; }
      .sales-visual .ds-queue-note { font-size:12px; color:var(--muted); padding:6px 0; }
      @media(min-width:1020px){ .sales-visual .ds-sync { display:inline-flex; } }
      @media(max-width:1019px){ .sales-visual .ds-sync { display:none; } }
    `;
    // Match the six fields in the portrait. This counts available context,
    // never a predicted conversion score or a claim about model inputs.
    function coachContext(data, card) {
      const values = { ...data?.profile };
      if (!Object.hasOwn(values, 'org') && card) values.org = visName(card).organization;
      const fields = ['city', 'org', 'need', 'worry', 'buyer', 'preference'];
      const filled = fields.map(key => !!String(values[key] ?? '').trim());
      const recent = (data?.interactionDays || []).slice().reverse().find(day => day?.customer?.excerpt)?.customer;
      return { filled, count: filled.filter(Boolean).length, recent, values };
    }

    const coachPortraitLabels = [
      ['city', '城市'],
      ['org', '机构'],
      ['need', '需求'],
      ['worry', '顾虑'],
      ['buyer', '决策人'],
      ['preference', '偏好'],
    ];

    function CoachContextPopover({ data, card, error, onOpenCustomer, onChangeCustomer, onClose }) {
      const { filled, count, recent, values } = coachContext(data, card);
      const name = card ? visTitle(card) : '当前客户';
      return h('section', {
        id: 'coach-profile-popover',
        className: 'cx-popover cx-profile-pop',
        role: 'region',
        'aria-label': '客户画像与重点',
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } },
      },
      h('div', { className: 'cx-pop-head' },
        h('div', { className: 'row cut' },
          visIcon('user', 15),
          h('strong', { className: 'cut', title: name }, name),
          card && visGrade(card),
          h('span', { className: 'cx-micro-wrap', title: '已有内容的画像字段数' },
            h('span', { className: 'micro6', 'aria-hidden': true },
              ...filled.map((done, i) => h('i', { key: i, className: done ? '' : 'blank' }))),
            h('small', null, '画像 ' + (data ? count : '—') + '/6'))),
        h('div', { className: 'row' },
          onOpenCustomer && visButton('打开客户档案', onOpenCustomer, 'txt cx-pop-link', 'arrow-up-right'),
          onChangeCustomer && visButton('换客户', onChangeCustomer, 'txt cx-pop-link'),
          visTool('x', '收起画像', onClose, 'cx-pop-close'))),
      recent && h('button', {
        className: 'cx-quote', type: 'button',
        onClick: () => onOpenCustomer?.(), title: '打开客户档案查看沟通记录',
      }, visIcon('quote', 14), h('span', null, recent.excerpt), visIcon('arrow-right', 14)),
      h('dl', { className: 'cx-portrait-grid' },
        ...coachPortraitLabels.map(([key, label]) => h('div', { key, className: 'cx-portrait-item' },
          h('dt', null, label),
          h('dd', { className: values[key] ? undefined : 'empty', title: values[key] || undefined },
            String(values[key] ?? '').trim() || '待补充')))),
      !recent && count === 0 && h('small', { className: 'cx-pop-note' },
        error ? '画像暂未更新，可附带聊天记录后再提问。'
          : data ? '画像信息还较少，可在客户档案补充或直接提问。'
            : '正在读取客户画像…'));
    }

    function coachSafeUrl(url) {
      if (typeof url !== 'string') return null;
      const trimmed = url.trim();
      const https = httpsLink(trimmed);
      if (https) return https;
      try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' && !parsed.username && !parsed.password ? parsed.href : null;
      } catch { return null; }
    }

    function coachSanitizeStreamingLine(line) {
      let s = String(line || '');
      // 隐藏半截未闭合链接的 URL 片段：[文字](https://...
      s = s.replace(/\[([^\]\n]+)\]\([^)\n]*$/, '$1');
      // 处理流式半截反引号
      const ticks = (s.match(/`/g) || []).length;
      if (ticks % 2 === 1) {
        if (s.endsWith('`')) s = s.slice(0, -1);
        else s = s + '`';
      }
      // 处理流式半截加粗 ** 或 __
      const bolds = (s.match(/\*\*/g) || []).length;
      if (bolds % 2 === 1) {
        if (s.endsWith('**')) s = s.slice(0, -2);
        else s = s.replace(/\*$/, '') + '**';
      } else {
        const withoutBolds = s.replace(/\*\*/g, '');
        if ((withoutBolds.match(/\*/g) || []).length % 2 === 1 && s.endsWith('*')) {
          s = s.slice(0, -1);
        }
      }
      const underBolds = (s.match(/__/g) || []).length;
      if (underBolds % 2 === 1) {
        if (s.endsWith('__')) s = s.slice(0, -2);
        else s = s.replace(/_$/, '') + '__';
      }
      return s;
    }

    function coachRenderInline(raw, { streaming = false } = {}) {
      const text = streaming ? coachSanitizeStreamingLine(raw) : String(raw || '');
      const pattern = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g;
      const out = [];
      let last = 0;
      let key = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) out.push(text.slice(last, match.index));
        if (match[1] !== undefined) {
          out.push(h('code', { key: 'c' + (key++), className: 'cx-md-code' }, match[1]));
        } else if (match[2] !== undefined) {
          const safe = coachSafeUrl(match[3]);
          const labelNodes = coachRenderInline(match[2], { streaming: false });
          if (safe) {
            out.push(h('a', {
              key: 'a' + (key++),
              href: safe,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'cx-md-link',
            }, ...labelNodes));
          } else {
            out.push(...labelNodes);
          }
        } else if (match[4] !== undefined) {
          out.push(h('strong', { key: 'bi' + (key++) }, h('em', null, ...coachRenderInline(match[4], { streaming: false }))));
        } else if (match[5] !== undefined || match[6] !== undefined) {
          const inner = match[5] !== undefined ? match[5] : match[6];
          out.push(h('strong', { key: 'b' + (key++) }, ...coachRenderInline(inner, { streaming: false })));
        } else if (match[7] !== undefined) {
          out.push(h('del', { key: 'd' + (key++) }, ...coachRenderInline(match[7], { streaming: false })));
        } else if (match[8] !== undefined) {
          out.push(h('em', { key: 'i' + (key++) }, ...coachRenderInline(match[8], { streaming: false })));
        }
        last = pattern.lastIndex;
      }
      if (last < text.length) out.push(text.slice(last));
      return out.length ? out : [text];
    }

    function coachCleanInlinePlain(raw) {
      let s = String(raw || '');
      s = s.replace(/`([^`\n]+)`/g, '$1');
      s = s.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, '$1');
      for (let i = 0; i < 2; i += 1) {
        s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1');
        s = s.replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g, '$1');
        s = s.replace(/__([^_\n]+)__/g, '$1');
        s = s.replace(/~~([^~\n]+)~~/g, '$1');
      }
      s = s.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1');
      s = s.replace(/\*\*/g, '');
      return s;
    }

    const coachTableSepRe = /^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$|^\|?\s*:?-{2,}:?\s*\|$/;
    const coachPartialTableSepRe = /^\|?\s*[:\-|\s]+$/;
    const coachOlRe = /^\s*(\d+)(?:[.)]\s+|、\s*(?!\d))(.+)$/;
    const coachSplitTableRow = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
    const coachIsPipeRow = line => line.includes('|') && line.trim().replace(/\|/g, '').trim().length > 0;

    function coachParseMarkdownBlocks(rawText, { streaming = false } = {}) {
      const normalized = String(rawText || '').replace(/\r\n?/g, '\n');
      const lines = normalized.split('\n');
      const blocks = [];
      let i = 0;

      const isBlockBoundary = idx => {
        const line = lines[idx];
        const trimmed = line.trim();
        if (!trimmed) return true;
        if (/^```/.test(trimmed)) return true;
        if (/^#{1,6}\s+/.test(trimmed)) return true;
        if (streaming && idx === lines.length - 1 && /^(?:#{1,6}|[-*]{1,2}|`{1,2}|>|\d+[.、)])\s*$/.test(trimmed)) return true;
        if (/^\s*[-*•]\s+/.test(line)) return true;
        if (coachOlRe.test(line)) return true;
        if (/^\s*>\s?/.test(line)) return true;
        if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) return true;
        if (coachIsPipeRow(line) && idx + 1 < lines.length &&
            (coachTableSepRe.test(lines[idx + 1].trim()) ||
              (streaming && idx + 1 === lines.length - 1 && coachPartialTableSepRe.test(lines[idx + 1].trim()) &&
                (/^\|/.test(lines[idx + 1].trim()) || lines[idx + 1].includes('-'))))) {
          return true;
        }
        return false;
      };

      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        const isLast = i === lines.length - 1;
        if (!trimmed) { i += 1; continue; }

        // 流式末尾仅输出了半截标记（如 "#"、"-"、"1."、"--"）时先不闪出裸符号
        if (streaming && isLast && /^(?:#{1,6}|[-*]{1,2}|`{1,2}|>|\d+[.、)])\s*$/.test(trimmed)) {
          i += 1;
          continue;
        }

        // 代码块
        if (/^```/.test(trimmed)) {
          const codeLines = [];
          i += 1;
          while (i < lines.length && !/^```/.test(lines[i].trim())) {
            codeLines.push(lines[i]);
            i += 1;
          }
          if (i < lines.length && /^```/.test(lines[i].trim())) i += 1;
          if (codeLines.length) blocks.push({ type: 'code', lines: codeLines });
          continue;
        }

        // GFM 表格（含流式半截分隔行防闪烁）
        if (coachIsPipeRow(line) && i + 1 < lines.length) {
          const nextTrim = lines[i + 1].trim();
          const fullSep = coachTableSepRe.test(nextTrim);
          const partialSep = streaming && i + 1 === lines.length - 1 && coachPartialTableSepRe.test(nextTrim) &&
            (/^\|/.test(nextTrim) || nextTrim.includes('-'));
          if (fullSep || partialSep) {
            const headers = coachSplitTableRow(line);
            const rows = [];
            i += 2;
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
              const rowTrim = lines[i].trim();
              if (!coachTableSepRe.test(rowTrim) && !(streaming && i === lines.length - 1 && !coachIsPipeRow(lines[i]))) {
                const cells = coachSplitTableRow(lines[i]);
                while (cells.length < headers.length) cells.push('');
                rows.push(cells.slice(0, headers.length));
              }
              i += 1;
            }
            blocks.push({ type: 'table', headers, rows, isLast: i >= lines.length });
            continue;
          }
        }

        // 小标题
        const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
        if (headingMatch) {
          const headingText = headingMatch[2].trim().replace(/\s+#+\s*$/, '');
          if (headingText) blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingText, isLast });
          i += 1;
          continue;
        }

        // 分割线
        if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
          blocks.push({ type: 'hr' });
          i += 1;
          continue;
        }

        // 引用块
        if (/^\s*>\s?/.test(line)) {
          const quoteLines = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
            i += 1;
          }
          blocks.push({ type: 'blockquote', lines: quoteLines, isLast: i >= lines.length });
          continue;
        }

        // 无序列表
        if (/^\s*[-*•]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
            i += 1;
          }
          blocks.push({ type: 'ul', items, isLast: i >= lines.length });
          continue;
        }

        // 有序列表（支持 1. / 1) / 1、）
        const olFirst = coachOlRe.exec(line);
        if (olFirst) {
          const start = Number(olFirst[1]) || 1;
          const items = [];
          while (i < lines.length) {
            const m = coachOlRe.exec(lines[i]);
            if (!m) break;
            items.push(m[2]);
            i += 1;
          }
          blocks.push({ type: 'ol', start, items, isLast: i >= lines.length });
          continue;
        }

        // 普通段落
        const paraLines = [];
        while (i < lines.length && !isBlockBoundary(i)) {
          paraLines.push(lines[i]);
          i += 1;
        }
        if (paraLines.length) {
          blocks.push({ type: 'paragraph', lines: paraLines, isLast: i >= lines.length });
        } else {
          i += 1;
        }
      }
      return blocks;
    }

    function coachRenderMarkdown(rawText, { streaming = false } = {}) {
      const blocks = coachParseMarkdownBlocks(rawText, { streaming });
      return blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          const tag = block.level <= 2 ? 'h3' : 'h4';
          return h(tag, { key: 'h' + bIdx, className: 'cx-md-h cx-md-h' + Math.min(block.level, 4) },
            ...coachRenderInline(block.text, { streaming: streaming && block.isLast }));
        }
        if (block.type === 'code') {
          return h('pre', { key: 'pre' + bIdx, className: 'cx-md-pre' },
            h('code', null, block.lines.join('\n')));
        }
        if (block.type === 'hr') {
          return h('hr', { key: 'hr' + bIdx, className: 'cx-md-hr' });
        }
        if (block.type === 'blockquote') {
          return h('blockquote', { key: 'q' + bIdx, className: 'cx-md-quote' },
            ...block.lines.flatMap((line, lIdx) => [
              lIdx > 0 && h('br', { key: 'br' + lIdx }),
              ...coachRenderInline(line, { streaming: streaming && block.isLast && lIdx === block.lines.length - 1 }),
            ].filter(Boolean)));
        }
        if (block.type === 'ul') {
          return h('ul', { key: 'ul' + bIdx, className: 'cx-md-ul' },
            ...block.items.map((item, itIdx) => h('li', { key: 'li' + itIdx },
              ...coachRenderInline(item, { streaming: streaming && block.isLast && itIdx === block.items.length - 1 }))));
        }
        if (block.type === 'ol') {
          return h('ol', { key: 'ol' + bIdx, className: 'cx-md-ol', start: block.start !== 1 ? block.start : undefined },
            ...block.items.map((item, itIdx) => h('li', { key: 'li' + itIdx },
              ...coachRenderInline(item, { streaming: streaming && block.isLast && itIdx === block.items.length - 1 }))));
        }
        if (block.type === 'table') {
          return h('div', { key: 'tw' + bIdx, className: 'cx-md-table-wrap' },
            h('table', { className: 'cx-md-table' },
              h('thead', null, h('tr', null, ...block.headers.map((cell, cIdx) =>
                h('th', { key: 'th' + cIdx }, ...coachRenderInline(cell, { streaming: false }))))),
              block.rows.length > 0 && h('tbody', null, ...block.rows.map((row, rIdx) =>
                h('tr', { key: 'tr' + rIdx }, ...row.map((cell, cIdx) =>
                  h('td', { key: 'td' + cIdx }, ...coachRenderInline(cell, {
                    streaming: streaming && block.isLast && rIdx === block.rows.length - 1 && cIdx === row.length - 1,
                  }))))))));
        }
        return h('p', { key: 'p' + bIdx, className: 'cx-md-p' },
          ...block.lines.flatMap((line, lIdx) => [
            lIdx > 0 && h('br', { key: 'br' + lIdx }),
            ...coachRenderInline(line, { streaming: streaming && block.isLast && lIdx === block.lines.length - 1 }),
          ].filter(Boolean)));
      });
    }

    function coachMarkdownToPlainText(rawText) {
      const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
      const parts = [];
      for (const block of blocks) {
        if (block.type === 'heading') {
          parts.push(coachCleanInlinePlain(block.text));
        } else if (block.type === 'ul') {
          parts.push(block.items.map(item => '• ' + coachCleanInlinePlain(item)).join('\n'));
        } else if (block.type === 'ol') {
          parts.push(block.items.map((item, idx) => (block.start + idx) + '. ' + coachCleanInlinePlain(item)).join('\n'));
        } else if (block.type === 'table') {
          const rows = [block.headers, ...block.rows].map(row => row.map(coachCleanInlinePlain).join(' | '));
          parts.push(rows.join('\n'));
        } else if (block.type === 'code') {
          parts.push(block.lines.join('\n'));
        } else if (block.type === 'blockquote' || block.type === 'paragraph') {
          parts.push(block.lines.map(coachCleanInlinePlain).join('\n'));
        }
      }
      return parts.filter(Boolean).join('\n\n').trim();
    }

    // 回复草稿是发给客户的话：始终保持自然纯文本，不渲染 Markdown，也不残留格式符号
    function coachDraftPlainText(rawText) {
      const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
      const parts = [];
      for (const block of blocks) {
        if (block.type === 'heading') {
          parts.push(coachCleanInlinePlain(block.text));
        } else if (block.type === 'ul') {
          parts.push(block.items.map(coachCleanInlinePlain).join('\n'));
        } else if (block.type === 'ol') {
          parts.push(block.items.map((item, idx) => (block.start + idx) + '. ' + coachCleanInlinePlain(item)).join('\n'));
        } else if (block.type === 'table') {
          const rows = (block.rows.length ? block.rows : [block.headers])
            .map(row => row.map(coachCleanInlinePlain).filter(Boolean).join('：'));
          parts.push(rows.filter(Boolean).join('\n'));
        } else if (block.type === 'code') {
          parts.push(block.lines.join('\n'));
        } else if (block.type === 'blockquote' || block.type === 'paragraph') {
          parts.push(block.lines.map(coachCleanInlinePlain).join('\n'));
        }
      }
      return parts.filter(Boolean).join('\n\n').trim();
    }

    function coachDocKey(url, name) {
      if (url) {
        try {
          const parsed = new URL(url);
          parsed.hash = '';
          return 'url:' + parsed.href;
        } catch {}
      }
      return 'title:' + String(name || '').trim().toLowerCase();
    }

    function coachResolveCitations(knowledge, refs) {
      const byRef = new Map((Array.isArray(knowledge) ? knowledge : []).map(item => [item.ref, item]));
      const rows = [];
      const seenRef = new Set();
      const byDoc = new Map();
      const byNameNoUrl = new Map();
      for (const ref of Array.isArray(refs) ? refs : []) {
        if (seenRef.has(ref)) continue;
        seenRef.add(ref);
        const source = byRef.get(ref);
        if (!source) continue;
        const url = coachSafeUrl(source.url);
        const name = String(source.title || ref).trim() || ref;
        const docKey = coachDocKey(url, name);
        if (byDoc.has(docKey)) continue;
        const nameKey = name.toLowerCase();
        if (url && byNameNoUrl.has(nameKey)) {
          const existing = byNameNoUrl.get(nameKey);
          existing.url = url;
          existing.key = docKey;
          byDoc.set(docKey, existing);
          byNameNoUrl.delete(nameKey);
          continue;
        }
        if (!url && rows.some(item => item.name.toLowerCase() === nameKey)) continue;
        const entry = { key: docKey, ref, name, url };
        byDoc.set(docKey, entry);
        if (!url) byNameNoUrl.set(nameKey, entry);
        rows.push(entry);
      }
      return rows;
    }

    function coachSameCitations(a, b) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return false;
      const keys = new Set(b.map(item => item.key));
      return a.every(item => keys.has(item.key));
    }

    function coachIsNoKnowledgeFallback(rawText, plainText, { citationsCount = 0, draftsCount = 0 } = {}) {
      if (citationsCount > 0 || draftsCount > 0) return false;
      const compact = String(plainText || '').trim();
      if (!compact || v2Length(compact) > 140) return false;
      const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
      if (blocks.some(block => ['heading', 'ul', 'ol', 'table', 'code'].includes(block.type))) return false;
      if (/(?:建议先|可以先|先问|先确认|问客户|给客户|发给客户|约客户|邀约|跟进思路|跟进|推荐话术|回复思路|可以这样回|下一步|破冰|约电话|发案例|话术如下)/.test(compact)) {
        return false;
      }
      const kbNotReady = /(?:知识库.{0,12}(?:尚未就绪|未就绪|还没就绪|暂未就绪|未配置|暂未配置|尚未配置|不可用|暂不可用|不可读|暂不可读|读取失败|加载失败|未接入|为空)|(?:尚未|暂未|还未|还没|未)(?:配置|接入|就绪|启用).{0,6}知识库|(?:无法|暂无法|不能)(?:读取|访问|连接).{0,6}知识库)/;
      const kbNotFound = /(?:没有查到|没查到|未查到|查不到|没有找到|没找到|未找到|找不到|没有检索到|未检索到|没有匹配到|未匹配到|暂无(?:已)?匹配|暂无相关(?:知识|资料|内容|记录|依据)|知识库(?:里|中)?(?:暂无|没有|暂?未收录))/;
      return kbNotReady.test(compact) || kbNotFound.test(compact);
    }

    function CoachCitations({ knowledge, refs, items = null }) {
      const rows = Array.isArray(items) ? items : coachResolveCitations(knowledge, refs);
      if (!rows.length) return null;
      return h('div', { className: 'cx-cites', 'aria-label': '引用来源' },
        h('span', { className: 'cx-cites-label' }, '参考'),
        h('ul', { className: 'cx-cites-list' }, ...rows.map(item => h('li', { key: item.key },
          item.url
            ? h('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', title: '打开知识库原文：' + item.name },
              item.name, visIcon('arrow-up-right', 11))
            : h('span', null, item.name)))));
    }

    function CoachDraftCard({ drafts, knowledge, answerCitations = null, stale = false, canCreatePlan = false, canAnotherDraft = false, onAnotherDraft, onCreatePlan, onViewPlan, planData }) {
      const list = (Array.isArray(drafts) ? drafts : []).filter(item => typeof item?.text === 'string' && coachDraftPlainText(item.text).length > 0);
      const [choice, setChoice] = useState(0);
      const [copyNote, setCopyNote] = useState('');
      const [receipts, setReceipts] = useState({});
      const bodyRef = useRef(null);
      if (!list.length) return null;
      const safeIndex = choice % list.length;
      const selected = list[safeIndex];
      const draftKey = selected.id || String(safeIndex);
      const draftText = coachDraftPlainText(selected.text);
      const savedReceipt = receipts[draftKey] || null;
      const booked = savedReceipt && (planData?.items?.find(item => item.id === savedReceipt.id) || savedReceipt);
      const priceBlocked = coachDraftNeedsPriceCheck(selected) ||
        (draftText !== selected.text && coachDraftNeedsPriceCheck({ ...selected, text: draftText }));
      const warnings = [...new Set([
        ...(Array.isArray(selected.warnings) ? selected.warnings : []),
        ...(Array.isArray(selected.redline) ? selected.redline : []),
      ].map(coachWarningText).filter(Boolean))];
      const canSwap = list.length > 1 || (canAnotherDraft && !stale);
      const draftCitations = coachResolveCitations(knowledge, selected.refs);
      const showDraftCitations = draftCitations.length > 0 && !coachSameCitations(draftCitations, answerCitations);

      function handleSwap() {
        setCopyNote('');
        if (list.length > 1) {
          setChoice(cur => (cur + 1) % list.length);
        } else if (canAnotherDraft && !stale) {
          onAnotherDraft?.();
        }
      }

      return h('article', { className: 'cx-draft', 'data-stale': stale || undefined, 'aria-label': '回复草稿' },
        h('div', { className: 'cx-draft-head' },
          h('div', { className: 'row' },
            h('strong', null, '回复草稿'),
            list.length > 1 && h('span', { className: 'pill' }, (safeIndex + 1) + ' / ' + list.length),
            h('small', null, v2Length(draftText) + ' 字')),
          h('div', { className: 'cx-draft-ops' },
            copyNote && h('small', { role: 'status', className: 'cx-copy-note' }, copyNote),
            stale
              ? h('span', { className: 'pill orange' }, '材料已失效 · 不可复制')
              : priceBlocked
                ? h('span', { className: 'pill orange' }, '待核价 · 暂停复制')
                : visButton('复制', async () => setCopyNote(await copyDraft(draftText, bodyRef.current)), 'primary cx-draft-copy', 'copy'),
            canSwap && visButton('换一条', handleSwap, 'cx-draft-btn', 'refresh', {
              title: list.length > 1 ? '切换到下一条草稿' : '再生成一条不同角度的草稿',
            }),
            !stale && !priceBlocked && canCreatePlan && !booked && visButton('转为计划', () => {
              onCreatePlan?.(draftText, created => {
                if (created) setReceipts(cur => ({ ...cur, [draftKey]: created }));
              });
            }, 'cx-draft-btn', 'calendar-plus'))),
        warnings.length > 0 && h('div', { className: 'sales-redline-warn cx-draft-warn', role: 'alert' },
          glyph('shield', 13),
          h('span', null, '发送前请核对：' + warnings.join('；'))),
        h('p', { ref: bodyRef, className: 'cx-draft-text' }, draftText),
        showDraftCitations && h(CoachCitations, { items: draftCitations }),
        booked && h('div', { className: 'cx-saved', role: 'status' },
          h('div', { className: 'line' },
            h('strong', { className: 'row good' }, visIcon('circle-check', 14),
              booked.state === 'cancel' ? '计划已取消' : booked.state === 'done' ? '计划已完成' : '已转为内部计划'),
            onViewPlan && visButton('查看计划', onViewPlan, 'txt', 'arrow-right')),
          h('p', null, booked.title),
          h('small', null, planTime(booked, planData?.serverNow))));
    }

    function CoachUserBubble({ message }) {
      const pastedChars = Number(message.attachments?.pastedChars) || 0;
      const screenshotCount = Number(message.attachments?.screenshotCount) || 0;
      const hasAttach = pastedChars > 0 || screenshotCount > 0;
      const body = String(message.text || '').trim();
      return h('article', { className: 'cx-msg cx-msg-user', 'aria-label': '我的提问' },
        h('div', { className: 'cx-bubble cx-bubble-user' },
          hasAttach && h('div', { className: 'cx-msg-att' },
            screenshotCount > 0 && h('span', { className: 'pill blue' }, visIcon('photo', 12), '附截图 ' + screenshotCount + ' 批'),
            pastedChars > 0 && h('span', { className: 'pill' }, visIcon('file-description', 12), '附聊天文本 ' + pastedChars + ' 字')),
          body
            ? h('p', { className: 'cx-msg-text' }, message.text)
            : h('p', { className: 'cx-msg-text cx-msg-muted' }, '已发送附带材料')));
    }

    function CoachAssistantBubble({ message, isLatest, liveMediaRevision, customerId, locked, running, planData, onStop, onRetry, onAnotherDraft, onCreatePlan, onViewPlan }) {
      const bodyRef = useRef(null);
      const [copyNote, setCopyNote] = useState('');
      // 仅以服务端对该消息的 stale 判定作为锁定依据；仅新增材料时最多轻提示，绝不盲锁草稿
      const effectiveStale = message.stale === true;
      const streaming = message.status === 'streaming';
      const failed = message.status === 'error';
      const done = message.status === 'done';
      const hasNewMaterial = Boolean(!effectiveStale && done && customerId &&
        message.mediaRevision != null && liveMediaRevision != null && message.mediaRevision !== liveMediaRevision);
      const answerText = done ? String(message.text || '') : String(message.streamingText || '');
      const plainAnswerText = done ? coachMarkdownToPlainText(answerText) : answerText;
      const answerPriceBlocked = done && (
        coachDraftNeedsPriceCheck({ text: answerText, priceVerification: message.priceVerification }) ||
        (plainAnswerText !== answerText && coachDraftNeedsPriceCheck({ text: plainAnswerText, priceVerification: message.priceVerification }))
      );
      const stageText = coachStageLabels[message.stage] || '正在思考…';
      const validDrafts = done ? (Array.isArray(message.drafts) ? message.drafts : []).filter(d => typeof d?.text === 'string' && coachDraftPlainText(d.text).length > 0) : [];
      const answerCitations = done ? coachResolveCitations(message.knowledge, message.refs) : [];
      const knowledgeNote = done && message.knowledgeStatus && message.knowledgeStatus !== 'matched'
        ? (message.knowledgeStatus === 'partial'
          ? '仅参考了部分知识库资料，请核对后使用。'
          : coachIsNoKnowledgeFallback(answerText, plainAnswerText, { citationsCount: answerCitations.length, draftsCount: validDrafts.length })
            ? ''
            : '暂无已匹配的知识库依据，请核对后使用。')
        : '';

      return h('article', { className: 'cx-msg cx-msg-ai', 'aria-label': '军师回答' },
        h('div', { className: 'cx-ai-avatar', 'aria-hidden': true }, visIcon('sparkles', 15)),
        h('div', { className: 'cx-bubble cx-bubble-ai', 'data-stale': effectiveStale || undefined },
          streaming && h('div', { className: 'cx-stream-bar' },
            h('span', { className: 'row blue', role: 'status' }, h('i', { className: 'ds-spinner' }), stageText),
            visButton('停止', onStop, 'txt cx-stop-btn', 'player-stop')),
          effectiveStale && done && h('div', { className: 'cx-stale-note', role: 'status' },
            visIcon('info-circle', 14),
            h('span', null, '依据的材料已变更，本条仅供参考，草稿暂不可复制。')),
          answerText.trim() && h('div', {
            ref: bodyRef,
            className: 'cx-md' + (failed ? ' cx-msg-dim' : ''),
          }, ...coachRenderMarkdown(answerText, { streaming })),
          done && answerText.trim() && h('div', { className: 'cx-answer-bar' },
            answerPriceBlocked
              ? h('span', { className: 'pill orange' }, '待核价 · 暂停复制')
              : visButton(copyNote || '复制回答', async () => setCopyNote(await copyDraft(plainAnswerText, bodyRef.current)), 'txt cx-copy-answer', 'copy')),
          done && validDrafts.length > 0 && h(CoachDraftCard, {
            key: (message.messageId || message.id) + ':' + validDrafts.length,
            drafts: validDrafts,
            knowledge: message.knowledge,
            answerCitations,
            stale: effectiveStale,
            canCreatePlan: Boolean(customerId && onCreatePlan),
            canAnotherDraft: Boolean(isLatest && !locked && !running && onAnotherDraft),
            onAnotherDraft,
            onCreatePlan,
            onViewPlan,
            planData,
          }),
          done && answerCitations.length > 0 && h(CoachCitations, { items: answerCitations }),
          hasNewMaterial && h('small', { className: 'cx-note-line' },
            visIcon('info-circle', 13), '此后有新沟通材料，如需结合最新内容可继续提问。'),
          done && message.invalidatedReason && h('small', { className: 'cx-note-line' },
            visIcon('info-circle', 13), '沟通材料已变化，本次已按最新资料回答。'),
          done && message.missingCalls > 0 && h('small', { className: 'cx-note-line cx-note-warn' },
            visIcon('alert-circle', 13), '有 ' + message.missingCalls + ' 次通话缺少完整转写，涉及约定请先核实。'),
          knowledgeNote && h('small', { className: 'cx-note-line' }, visIcon('info-circle', 13), knowledgeNote),
          failed && h('div', { className: 'cx-error' },
            h('p', { role: 'alert' }, message.error?.message || '生成未完成，请重试。'),
            !locked && !running && visButton('重试', () => onRetry?.(message), 'cx-retry-btn', 'refresh'))));
    }

    function CoachSuggestions({ items, compact = false, disabled = false, onPick }) {
      if (!Array.isArray(items) || !items.length) return null;
      return h('div', {
        className: 'cx-suggestions' + (compact ? ' cx-suggestions-compact' : ''),
        role: 'region',
        'aria-label': '推荐问题',
      },
      !compact && h('small', { className: 'cx-suggestions-title' }, '可以这样问'),
      h('div', { className: 'cx-suggestions-list' },
        ...items.map(item => h('button', {
          key: item.id,
          type: 'button',
          className: 'cx-sug-chip',
          disabled,
          title: item.question,
          onClick: () => onPick?.(item),
        }, item.label || item.question))));
    }

    function CoachCustomerPicker({ open, currentId, hasConversation = false, onSelect, onClear, onClose }) {
      const [query, setQuery] = useState('');
      const [items, setItems] = useState([]);
      const [nextCursor, setNextCursor] = useState('');
      const [asOf, setAsOf] = useState('');
      const [loading, setLoading] = useState(false);
      const [loadingMore, setLoadingMore] = useState(false);
      const [error, setError] = useState('');
      const [activeIdx, setActiveIdx] = useState(0);
      const [retryTick, setRetryTick] = useState(0);
      const scopeRef = useRef(null);
      const moreRef = useRef(null);

      useEffect(() => {
        if (!open) {
          setQuery('');
          setActiveIdx(0);
          setError('');
          return;
        }
        const ctrl = new AbortController();
        scopeRef.current = ctrl;
        moreRef.current?.abort();
        moreRef.current = null;
        setLoading(true);
        setError('');
        const run = async () => {
          try {
            const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', q: query.trim() });
            const res = await v2Request('/customers?' + params.toString(), { signal: ctrl.signal });
            if (ctrl.signal.aborted) return;
            setItems(Array.isArray(res?.items) ? res.items : []);
            setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
            setAsOf(typeof res?.asOf === 'string' ? res.asOf : '');
            setActiveIdx(0);
          } catch (failure) {
            if (ctrl.signal.aborted) return;
            setItems([]);
            setNextCursor('');
            setError(failure.message || '读取客户列表失败');
          } finally {
            if (!ctrl.signal.aborted) setLoading(false);
          }
        };
        const delay = query.trim() ? 180 : 0;
        const timer = delay ? setTimeout(() => void run(), delay) : (void run(), null);
        return () => {
          if (timer) clearTimeout(timer);
          ctrl.abort();
          moreRef.current?.abort();
        };
      }, [open, query, retryTick]);

      async function loadMore() {
        if (!nextCursor || loadingMore || loading) return;
        const ctrl = new AbortController();
        moreRef.current?.abort();
        moreRef.current = ctrl;
        setLoadingMore(true);
        try {
          const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', q: query.trim(), cursor: nextCursor });
          if (asOf) params.set('asOf', asOf);
          const res = await v2Request('/customers?' + params.toString(), { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          const extra = Array.isArray(res?.items) ? res.items : [];
          setItems(prev => {
            const seen = new Set(prev.map(x => x.id));
            return [...prev, ...extra.filter(x => x?.id && !seen.has(x.id))];
          });
          setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
          if (typeof res?.asOf === 'string') setAsOf(res.asOf);
        } catch (failure) {
          if (!ctrl.signal.aborted) setError(failure.message || '加载更多失败');
        } finally {
          if (!ctrl.signal.aborted) setLoadingMore(false);
        }
      }

      if (!open) return null;
      const safeIdx = items.length ? Math.min(activeIdx, items.length - 1) : 0;
      return h('div', {
        className: 'cx-picker-backdrop',
        onClick: e => { if (e.target === e.currentTarget) onClose?.(); },
      },
      h('section', {
        className: 'cx-picker-dialog',
        role: 'dialog',
        'aria-label': '选择提问客户',
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } },
      },
      h('div', { className: 'cx-pop-head' },
        h('strong', null, '选择客户'),
        visTool('x', '关闭客户选择器', onClose, 'cx-pop-close')),
      h('p', { className: 'cx-picker-hint' },
        hasConversation ? '更换或移除客户会开始新对话，原对话可在「历史对话」中查看。' : '选择客户后将结合客户画像与聊天记录回答；更换客户会开始新对话。'),
      h('label', { className: 'cx-picker-search' },
        visIcon('search', 14),
        h('input', {
          type: 'search',
          autoFocus: true,
          value: query,
          'aria-label': '搜索我的客户',
          placeholder: '搜索客户姓名或机构…',
          onChange: e => setQuery(e.target.value),
          onKeyDown: e => {
            if (e.key === 'Escape') { e.preventDefault(); onClose?.(); return; }
            if (!items.length) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => (i + 1) % items.length); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => (i - 1 + items.length) % items.length); }
            else if (e.key === 'Enter' && !e.isComposing && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              const pick = items[safeIdx];
              if (pick) onSelect?.(pick);
            }
          },
        })),
      currentId && h('button', {
        type: 'button', className: 'cx-picker-clear',
        onClick: () => onClear?.(),
      }, visIcon('x', 14), h('span', null, '不选客户（仅查知识库，开始新对话）')),
      error && h('div', { className: 'cx-picker-error', role: 'alert' },
        h('span', null, error),
        visButton('重试', () => setRetryTick(n => n + 1), 'txt')),
      !error && loading && h('div', { className: 'cx-picker-state', role: 'status' }, '正在查找客户…'),
      !error && !loading && !items.length && h('div', { className: 'cx-picker-state' },
        query.trim() ? '没有找到匹配的客户。' : '你名下还没有客户，可直接提问查知识库。'),
      !error && items.length > 0 && h('ul', { className: 'cx-picker-list', role: 'listbox', 'aria-label': '客户列表' },
        ...items.map((item, idx) => h('li', { key: item.id, role: 'option', 'aria-selected': item.id === currentId },
          h('button', {
            type: 'button',
            className: 'cx-picker-item',
            'data-active': idx === safeIdx || undefined,
            'data-selected': item.id === currentId || undefined,
            onMouseEnter: () => setActiveIdx(idx),
            onClick: () => onSelect?.(item),
          },
          h('span', { className: 'cx-picker-name cut' }, visTitle(item)),
          h('span', { className: 'row' },
            item.contactRestricted && h('span', { className: 'pill orange' }, '勿扰'),
            item.grade?.grade && visGrade(item),
            item.id === currentId && h('span', { className: 'pill blue' }, '当前')))))),
      !error && nextCursor && h('div', { className: 'cx-picker-foot' },
        visButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore(), 'txt', null, { disabled: loadingMore }))));
    }

    function CoachHistoryDrawer({ open, currentId, activeConversationId, onPick, onClose, onRevoked }) {
      const [filter, setFilter] = useState('all');
      const [items, setItems] = useState([]);
      const [nextCursor, setNextCursor] = useState('');
      const [loading, setLoading] = useState(false);
      const [loadingMore, setLoadingMore] = useState(false);
      const [openingId, setOpeningId] = useState('');
      const [error, setError] = useState('');
      const [retryTick, setRetryTick] = useState(0);
      const openReqRef = useRef(null);
      const moreRef = useRef(null);
      const effectiveFilter = filter === 'customer' && currentId ? 'customer' : 'all';

      useEffect(() => {
        if (!open) {
          openReqRef.current?.abort();
          openReqRef.current = null;
          setOpeningId('');
          return;
        }
        const ctrl = new AbortController();
        moreRef.current?.abort();
        moreRef.current = null;
        setLoading(true);
        setError('');
        const params = new URLSearchParams({ limit: '20' });
        if (effectiveFilter === 'customer' && currentId) params.set('customerId', currentId);
        v2Request('/coach/conversations?' + params.toString(), { signal: ctrl.signal })
          .then(res => {
            if (ctrl.signal.aborted) return;
            setItems(Array.isArray(res?.items) ? res.items : []);
            setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
          })
          .catch(failure => {
            if (ctrl.signal.aborted) return;
            if (v2Revocation(failure.code) === 'session') { onRevoked?.(failure.code); onClose?.(); return; }
            setItems([]);
            setNextCursor('');
            setError(failure.message || '读取历史对话失败');
          })
          .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
        return () => {
          ctrl.abort();
          moreRef.current?.abort();
          openReqRef.current?.abort();
        };
      }, [open, effectiveFilter, currentId, retryTick]);

      async function loadMore() {
        if (!nextCursor || loadingMore || loading) return;
        const ctrl = new AbortController();
        moreRef.current?.abort();
        moreRef.current = ctrl;
        setLoadingMore(true);
        try {
          const params = new URLSearchParams({ limit: '20', cursor: nextCursor });
          if (effectiveFilter === 'customer' && currentId) params.set('customerId', currentId);
          const res = await v2Request('/coach/conversations?' + params.toString(), { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          const extra = Array.isArray(res?.items) ? res.items : [];
          setItems(prev => {
            const seen = new Set(prev.map(x => x.conversationId));
            return [...prev, ...extra.filter(x => x?.conversationId && !seen.has(x.conversationId))];
          });
          setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
        } catch (failure) {
          if (!ctrl.signal.aborted) setError(failure.message || '加载更多失败');
        } finally {
          if (!ctrl.signal.aborted) setLoadingMore(false);
        }
      }

      async function openConversation(item) {
        if (!item?.conversationId) return;
        openReqRef.current?.abort();
        const ctrl = new AbortController();
        openReqRef.current = ctrl;
        setOpeningId(item.conversationId);
        setError('');
        try {
          const data = await v2Request('/coach/conversations/' + encodeURIComponent(item.conversationId), { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          onPick?.(data);
        } catch (failure) {
          if (ctrl.signal.aborted) return;
          if (v2Revocation(failure.code) === 'session') { onRevoked?.(failure.code); onClose?.(); return; }
          if (failure.status === 404) {
            setItems(prev => prev.filter(row => row.conversationId !== item.conversationId));
            setError('该对话不存在或已无权查看。');
          } else {
            setError(failure.message || '打开对话失败，请重试。');
          }
        } finally {
          if (openReqRef.current === ctrl) openReqRef.current = null;
          if (!ctrl.signal.aborted) setOpeningId('');
        }
      }

      if (!open) return null;
      return h('div', {
        className: 'cx-drawer-backdrop',
        onClick: e => { if (e.target === e.currentTarget) onClose?.(); },
      },
      h('aside', {
        className: 'cx-drawer',
        role: 'dialog',
        'aria-label': '历史对话',
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } },
      },
      h('div', { className: 'cx-drawer-head' },
        h('strong', { className: 'row' }, visIcon('history', 16), '历史对话'),
        visTool('x', '关闭历史对话', onClose, 'cx-pop-close')),
      currentId && h('div', { className: 'cx-drawer-tabs', role: 'group', 'aria-label': '历史对话筛选' },
        visButton('全部对话', () => setFilter('all'), effectiveFilter === 'all' ? 'on' : '', null, { 'aria-pressed': effectiveFilter === 'all' }),
        visButton('当前客户', () => setFilter('customer'), effectiveFilter === 'customer' ? 'on' : '', null, { 'aria-pressed': effectiveFilter === 'customer' })),
      error && h('div', { className: 'cx-picker-error', role: 'alert' },
        h('span', null, error),
        visButton('重试', () => setRetryTick(n => n + 1), 'txt')),
      h('div', { className: 'cx-drawer-body' },
        !error && loading && h('div', { className: 'cx-picker-state', role: 'status' }, '正在读取历史对话…'),
        !error && !loading && !items.length && h('div', { className: 'cx-picker-state' },
          effectiveFilter === 'customer' ? '这位客户还没有历史对话。' : '还没有历史对话。'),
        items.length > 0 && h('ul', { className: 'cx-history-list' },
          ...items.map(item => h('li', { key: item.conversationId },
            h('button', {
              type: 'button',
              className: 'cx-history-item',
              disabled: Boolean(openingId),
              'data-active': item.conversationId === activeConversationId || undefined,
              onClick: () => void openConversation(item),
            },
            h('span', { className: 'cx-history-title cut' }, item.title || '未命名对话'),
            h('span', { className: 'cx-history-meta' },
              h('span', { className: 'pill' + (item.customerId ? ' blue' : '') },
                item.customerId ? (item.customerName || '已选客户') : '知识库'),
              h('small', null, openingId === item.conversationId ? '正在打开…' : when(item.updatedAt))))))),
        nextCursor && h('div', { className: 'cx-picker-foot' },
          visButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore(), 'txt', null, { disabled: loadingMore })))));
    }

    const coachStyles = `
      .sales-native .ds-spinner { width: 13px; height: 13px; display: inline-block; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; flex: none; animation: dsh-turn .8s linear infinite; }
      @keyframes dsh-turn { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion:reduce) { .sales-native .ds-spinner { animation:none; } }

      .cx-shell {
        flex: 1;
        min-height: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        background: var(--bg);
        color: var(--ink);
        position: relative;
        overflow: hidden;
      }
      .cx-topbar {
        flex: none;
        min-height: 50px;
        padding: 8px 20px;
        border-bottom: 1px solid var(--line);
        background: var(--bg);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .cx-topbar-title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .cx-topbar-title h1 {
        margin: 0;
        font-size: 15.5px;
        font-weight: 600;
        color: var(--heading);
      }
      .cx-topbar-title svg { color: var(--focus); }
      .cx-topbar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: none;
      }

      .cx-body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        position: relative;
        overflow: hidden;
      }
      .cx-stream {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: var(--line-strong) transparent;
      }
      .cx-stream-inner {
        max-width: 820px;
        width: 100%;
        margin: 0 auto;
        padding: 20px 20px 24px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .cx-transition {
        align-self: center;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 12px;
        border-radius: 999px;
        background: var(--surface);
        border: 1px solid var(--line);
        color: var(--muted);
        font-size: 12px;
      }
      .cx-empty {
        margin: 48px auto 16px;
        max-width: 520px;
        text-align: center;
        display: grid;
        gap: 8px;
        justify-items: center;
      }
      .cx-empty-icon {
        width: 40px;
        height: 40px;
        border-radius: 12px;
        display: grid;
        place-items: center;
        background: var(--blue-soft);
        color: var(--focus);
        border: 1px solid var(--blue-stroke);
      }
      .cx-empty h2 { font-size: 16px; font-weight: 600; color: var(--heading); }
      .cx-empty p { font-size: 13px; color: var(--muted); line-height: 1.6; text-wrap: balance; }
      .cx-divider {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 6px 0;
        color: var(--warn);
        font-size: 12px;
      }
      .cx-divider::before, .cx-divider::after {
        content: "";
        flex: 1;
        height: 1px;
        background: var(--orange-stroke);
      }
      .cx-divider span {
        padding: 3px 10px;
        border-radius: 999px;
        background: var(--orange-soft);
        border: 1px solid var(--orange-stroke);
        white-space: nowrap;
      }

      .cx-state-card {
        max-width: 560px;
        width: 100%;
        margin: 36px auto 0;
        padding: 16px 18px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--surface);
        display: grid;
        gap: 8px;
      }
      .cx-state-card[data-tone="warn"] {
        border-color: var(--orange-stroke);
        background: var(--orange-soft);
      }
      .cx-state-card[data-tone="warn"] strong { color: var(--warn); }
      .cx-state-card p { color: var(--muted); font-size: 13px; line-height: 1.6; }

      /* 左右对话气泡 */
      .cx-msg {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        width: 100%;
      }
      .cx-msg-user { justify-content: flex-end; }
      .cx-msg-ai { justify-content: flex-start; }
      .cx-ai-avatar {
        width: 28px;
        height: 28px;
        border-radius: 8px;
        background: var(--blue-soft);
        border: 1px solid var(--blue-stroke);
        color: var(--focus);
        display: grid;
        place-items: center;
        flex: none;
        margin-top: 2px;
      }
      .cx-bubble {
        min-width: 0;
        border-radius: 14px;
        padding: 11px 14px;
        display: grid;
        gap: 10px;
        overflow-wrap: anywhere;
      }
      .cx-bubble-user {
        max-width: min(76%, 540px);
        background: var(--blue-soft);
        border: 1px solid var(--blue-stroke);
        border-top-right-radius: 4px;
        color: var(--ink);
      }
      .cx-bubble-ai {
        max-width: min(92%, 700px);
        flex: 0 1 auto;
        background: var(--surface);
        border: 1px solid var(--line);
        border-top-left-radius: 4px;
        color: var(--ink);
      }
      .cx-bubble-ai[data-stale="true"] {
        border-color: var(--orange-stroke);
      }
      .cx-msg-att { display: flex; flex-wrap: wrap; gap: 6px; }
      .cx-msg-text {
        margin: 0;
        font-size: 13.5px;
        line-height: 1.72;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        color: var(--ink);
      }
      .cx-md {
        display: grid;
        gap: 8px;
        font-size: 13.5px;
        line-height: 1.72;
        color: var(--ink);
        overflow-wrap: anywhere;
        min-width: 0;
      }
      .cx-md-p { margin: 0; white-space: pre-wrap; }
      .cx-md-h { margin: 4px 0 0; font-weight: 600; color: var(--heading); line-height: 1.45; }
      .cx-md-h1, .cx-md-h2 { font-size: 14.5px; }
      .cx-md-h3, .cx-md-h4 { font-size: 13.5px; }
      .cx-md-ul, .cx-md-ol {
        margin: 0;
        padding-left: 20px;
        display: grid;
        gap: 4px;
      }
      .cx-md-ul li, .cx-md-ol li { padding-left: 2px; }
      .cx-md-quote {
        margin: 0;
        padding: 6px 10px;
        border-left: 3px solid var(--blue-stroke);
        background: var(--well);
        border-radius: 0 7px 7px 0;
        color: var(--muted);
      }
      .cx-md-hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0; }
      .cx-md-code {
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12px;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--well);
        border: 1px solid var(--line);
      }
      .cx-md-pre {
        margin: 0;
        padding: 9px 11px;
        border-radius: 8px;
        background: var(--well);
        border: 1px solid var(--line);
        overflow-x: auto;
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12px;
        line-height: 1.55;
      }
      .cx-md-link { color: var(--focus); text-decoration: none; }
      .cx-md-link:hover { text-decoration: underline; }
      .cx-md-table-wrap {
        width: 100%;
        overflow-x: auto;
        border: 1px solid var(--line);
        border-radius: 8px;
        background: var(--card);
      }
      .cx-md-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12.5px;
        line-height: 1.55;
      }
      .cx-md-table th, .cx-md-table td {
        padding: 7px 10px;
        text-align: left;
        border-bottom: 1px solid var(--line);
        vertical-align: top;
      }
      .cx-md-table th {
        font-weight: 600;
        color: var(--heading);
        background: var(--surface);
        white-space: nowrap;
      }
      .cx-md-table tr:last-child td { border-bottom: 0; }
      .cx-msg-muted { color: var(--muted); font-size: 12.5px; }
      .cx-msg-dim { opacity: .62; }
      .cx-stream-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        font-size: 12.5px;
      }
      .cx-stop-btn { color: var(--muted); }
      .cx-stop-btn:hover { color: var(--err); }
      .cx-stale-note {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 9px;
        border-radius: 8px;
        background: var(--orange-soft);
        border: 1px solid var(--orange-stroke);
        color: var(--warn);
        font-size: 12px;
      }
      .cx-answer-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .cx-copy-answer {
        font-size: 12px;
        color: var(--muted);
        padding: 2px 6px;
      }
      .cx-copy-answer:hover { color: var(--ink); }

      /* 回答气泡内的回复草稿卡 */
      .cx-draft {
        display: grid;
        gap: 9px;
        padding: 12px 13px;
        border-radius: 11px;
        background: var(--card);
        border: 1px solid var(--blue-stroke);
      }
      .cx-draft[data-stale="true"] {
        border-color: var(--line-strong);
        background: var(--bg);
      }
      .cx-draft-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .cx-draft-ops {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .cx-draft-copy { min-height: 26px; padding: 2px 11px; font-size: 12px; }
      .cx-draft-btn { min-height: 26px; padding: 2px 9px; font-size: 12px; color: var(--ink); }
      .cx-draft-text {
        margin: 0;
        font-size: 14px;
        line-height: 1.72;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        color: var(--ink);
      }
      .cx-draft-warn { margin: 0; }
      .cx-copy-note { color: var(--ok); font-size: 12px; }
      .cx-saved {
        display: grid;
        gap: 5px;
        padding: 9px 11px;
        border-radius: 8px;
        background: var(--green-soft);
        border: 1px solid var(--green-stroke);
        overflow-wrap: anywhere;
      }
      .cx-saved p { font-size: 13px; color: var(--ink); }

      /* 低调引用来源 */
      .cx-cites {
        display: flex;
        align-items: baseline;
        gap: 6px;
        flex-wrap: wrap;
        font-size: 11.5px;
        color: var(--muted);
        padding-top: 2px;
      }
      .cx-cites-label { flex: none; color: var(--subtle); }
      .cx-cites-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-wrap: wrap;
        gap: 5px 8px;
      }
      .cx-cites-list a, .cx-cites-list span {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        color: var(--muted);
        text-decoration: none;
        padding: 1px 6px;
        border-radius: 5px;
        background: var(--well);
        border: 1px solid var(--line);
      }
      .cx-cites-list a:hover { color: var(--focus); border-color: var(--blue-stroke); background: var(--blue-soft); }
      .cx-note-line {
        display: flex;
        align-items: flex-start;
        gap: 5px;
        color: var(--muted);
        font-size: 12px;
        line-height: 1.5;
      }
      .cx-note-line svg { margin-top: 2px; }
      .cx-note-warn { color: var(--warn); }
      .cx-error {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 10px 12px;
        border: 1px solid var(--orange-stroke);
        color: var(--warn);
        background: var(--orange-soft);
        border-radius: 9px;
      }
      .cx-error p { margin: 0; line-height: 1.6; overflow-wrap: anywhere; flex: 1 1 200px; }

      .cx-jump-bottom {
        position: absolute;
        left: 50%;
        bottom: 10px;
        transform: translateX(-50%);
        z-index: 4;
        border-radius: 999px;
        padding: 4px 12px;
        background: var(--card);
        border: 1px solid var(--line-strong);
        box-shadow: 0 4px 14px rgba(15, 17, 21, 0.12);
        font-size: 12px;
        color: var(--ink);
      }

      /* 底部输入区 */
      .cx-dock {
        flex: none;
        background: var(--bg);
        border-top: 1px solid var(--line-soft);
        padding: 8px 20px 14px;
      }
      .cx-dock-inner {
        max-width: 820px;
        width: 100%;
        margin: 0 auto;
        display: grid;
        gap: 8px;
        position: relative;
      }
      .cx-shot-slot:empty { display: none; }
      .cx-shot-slot { display: grid; gap: 6px; max-height: min(46dvh, 420px); overflow-y: auto; }
      .cx-shot-slot .sales-soft-card { margin: 0; }

      /* 推荐问题 */
      .cx-suggestions {
        display: grid;
        gap: 6px;
      }
      .cx-suggestions-title { color: var(--subtle); font-size: 11.5px; }
      .cx-suggestions-list {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .cx-sug-chip {
        min-height: 28px;
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--line-strong);
        background: var(--surface);
        color: var(--ink);
        font-size: 12px;
        font-weight: 400;
        white-space: nowrap;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cx-sug-chip:hover:not(:disabled) {
        border-color: var(--blue-stroke);
        background: var(--blue-soft);
        color: var(--focus);
      }
      .cx-suggestions-compact .cx-suggestions-list {
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: none;
        padding-bottom: 2px;
      }
      .cx-suggestions-compact .cx-suggestions-list::-webkit-scrollbar { display: none; }
      .cx-suggestions-compact .cx-sug-chip {
        min-height: 24px;
        padding: 2px 9px;
        font-size: 11.5px;
        flex: none;
      }

      /* 展开画像卡 */
      .cx-popover {
        border: 1px solid var(--line-strong);
        border-radius: 12px;
        background: var(--card);
        box-shadow: 0 10px 28px rgba(15, 17, 21, 0.12);
        padding: 12px 14px;
        display: grid;
        gap: 10px;
        max-height: min(42dvh, 360px);
        overflow-y: auto;
      }
      .cx-pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .cx-pop-link { font-size: 12px; }
      .cx-pop-close { width: 26px; min-height: 26px; color: var(--muted); }
      .cx-micro-wrap { display: inline-flex; align-items: center; gap: 5px; }
      .cx-micro-wrap .micro6 { gap: 2px; }
      .cx-micro-wrap .micro6 i { width: 4px; height: 10px; }
      .cx-quote {
        display: flex;
        text-align: left;
        align-items: flex-start;
        background: var(--surface);
        white-space: normal;
        gap: 7px;
        padding: 8px 10px;
        border: 1px solid var(--line);
        border-radius: 8px;
        color: var(--ink);
        font-size: 12.5px;
        line-height: 1.6;
      }
      .cx-quote span {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        flex: 1;
      }
      .cx-portrait-grid {
        margin: 0;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px 12px;
      }
      .cx-portrait-item { display: grid; gap: 2px; min-width: 0; }
      .cx-portrait-item dt { font-size: 11px; color: var(--subtle); }
      .cx-portrait-item dd {
        margin: 0;
        font-size: 12.5px;
        color: var(--ink);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cx-portrait-item dd.empty { color: var(--subtle); }
      .cx-pop-note { color: var(--muted); }

      /* 粘贴文本抽屉 */
      .cx-paste-panel {
        border: 1px solid var(--line-strong);
        border-radius: 10px;
        background: var(--surface);
        padding: 9px 11px;
        display: grid;
        gap: 6px;
      }
      .cx-paste-panel textarea {
        width: 100%;
        min-height: 76px;
        max-height: 180px;
        resize: vertical;
        border: 1px solid var(--line);
        border-radius: 8px;
        background: var(--card);
        padding: 8px 10px;
        font-size: 12.5px;
        line-height: 1.6;
        color: var(--ink);
      }

      /* 统一输入框 */
      .cx-composer {
        border: 1px solid var(--line-strong);
        border-radius: 14px;
        background: var(--card);
        padding: 8px 10px 8px 12px;
        display: grid;
        gap: 6px;
        box-shadow: 0 2px 10px rgba(15, 17, 21, 0.04);
      }
      .cx-composer:focus-within {
        border-color: var(--blue);
        box-shadow: 0 0 0 3px var(--blue-soft);
      }
      .cx-composer[data-disabled="true"] {
        background: var(--surface);
        opacity: .92;
      }
      .cx-composer-top {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .cx-cust-chip {
        display: inline-flex;
        align-items: center;
        border-radius: 999px;
        background: var(--blue-soft);
        border: 1px solid var(--blue-stroke);
        color: var(--focus);
        max-width: 100%;
      }
      .cx-cust-chip[data-warn="true"] {
        background: var(--orange-soft);
        border-color: var(--orange-stroke);
        color: var(--warn);
      }
      .cx-cust-main {
        border: 0;
        background: transparent;
        color: inherit;
        min-height: 24px;
        padding: 2px 6px 2px 9px;
        font-size: 12px;
        font-weight: 500;
        border-radius: 999px 0 0 999px;
        max-width: 240px;
      }
      .cx-cust-main:hover { background: transparent; opacity: .82; }
      .cx-cust-remove {
        border: 0;
        background: transparent;
        color: inherit;
        min-height: 24px;
        width: 24px;
        padding: 0;
        border-radius: 0 999px 999px 0;
      }
      .cx-cust-remove:hover { background: rgba(128, 128, 128, 0.14); }
      .cx-cust-pick-btn {
        min-height: 24px;
        padding: 2px 9px;
        border-radius: 999px;
        font-size: 12px;
        color: var(--muted);
        border-style: dashed;
      }
      .cx-cust-pick-btn:hover { color: var(--focus); border-color: var(--blue-stroke); background: var(--blue-soft); }
      .cx-cust-swap { min-height: 24px; padding: 2px 6px; font-size: 11.5px; color: var(--muted); }
      .cx-cust-swap:hover { color: var(--focus); }
      .cx-att-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 4px 1px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        background: var(--well);
        border: 1px solid var(--line);
        color: var(--ink);
      }
      .cx-att-chip button {
        border: 0;
        background: transparent;
        min-height: 20px;
        padding: 0 4px;
        color: var(--muted);
      }
      .cx-input {
        width: 100%;
        min-height: 44px;
        max-height: 168px;
        field-sizing: content;
        resize: none;
        border: 0;
        outline: none;
        padding: 2px 2px;
        background: transparent;
        color: var(--ink);
        font-size: 13.5px;
        line-height: 1.6;
        overflow-y: auto;
      }
      .cx-composer-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .cx-attach-wrap { position: relative; display: inline-flex; align-items: center; gap: 6px; }
      .cx-attach-btn {
        min-height: 28px;
        padding: 2px 9px;
        border-radius: 8px;
        color: var(--muted);
        border-color: var(--line);
        background: var(--surface);
        font-size: 12px;
      }
      .cx-attach-btn:hover:not(:disabled) { color: var(--ink); background: var(--surface-hover); }
      .cx-attach-menu {
        position: absolute;
        left: 0;
        bottom: calc(100% + 6px);
        z-index: 15;
        min-width: 210px;
        padding: 5px;
        border-radius: 10px;
        border: 1px solid var(--line-strong);
        background: var(--card);
        box-shadow: 0 10px 28px rgba(15, 17, 21, 0.16);
        display: grid;
        gap: 2px;
      }
      .cx-attach-item {
        width: 100%;
        justify-content: flex-start;
        border: 0;
        background: transparent;
        padding: 7px 9px;
        border-radius: 7px;
        font-size: 12.5px;
        font-weight: 400;
        color: var(--ink);
        text-align: left;
      }
      .cx-attach-item:hover:not(:disabled) { background: var(--surface-hover); }
      .cx-attach-item small { margin-left: auto; font-size: 11px; color: var(--subtle); }
      .cx-send-area { display: flex; align-items: center; gap: 8px; margin-left: auto; }
      .cx-send-btn {
        min-height: 30px;
        padding: 0 13px;
        border-radius: 9px;
        font-size: 12.5px;
      }
      .cx-foot-hint {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        font-size: 11.5px;
        color: var(--subtle);
      }

      /* 客户选择器弹层 */
      .cx-picker-backdrop, .cx-drawer-backdrop {
        position: fixed;
        inset: 0;
        z-index: 40;
        background: rgba(15, 17, 21, 0.32);
        display: flex;
      }
      .cx-picker-backdrop { align-items: center; justify-content: center; padding: 16px; }
      .cx-picker-dialog {
        width: min(440px, 100%);
        max-height: min(560px, 86dvh);
        background: var(--card);
        border: 1px solid var(--line-strong);
        border-radius: 14px;
        padding: 14px 16px;
        box-shadow: 0 18px 48px rgba(15, 17, 21, 0.22);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .cx-picker-hint { font-size: 12px; color: var(--muted); line-height: 1.5; }
      .cx-picker-search {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 36px;
        padding: 0 10px;
        border: 1px solid var(--line-strong);
        border-radius: 9px;
        background: var(--surface);
        color: var(--muted);
      }
      .cx-picker-search:focus-within { border-color: var(--blue); background: var(--card); }
      .cx-picker-search input { flex: 1; border: 0; outline: none; background: transparent; color: var(--ink); font-size: 13px; }
      .cx-picker-clear {
        justify-content: flex-start;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px dashed var(--line-strong);
        background: var(--surface);
        color: var(--muted);
        font-size: 12.5px;
      }
      .cx-picker-clear:hover { color: var(--ink); background: var(--surface-hover); }
      .cx-picker-list, .cx-history-list {
        list-style: none;
        margin: 0;
        padding: 0;
        overflow-y: auto;
        display: grid;
        gap: 4px;
      }
      .cx-picker-list { flex: 1; min-height: 0; }
      .cx-picker-item {
        width: 100%;
        justify-content: space-between;
        padding: 8px 10px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--ink);
        font-weight: 400;
        text-align: left;
      }
      .cx-picker-item:hover, .cx-picker-item[data-active="true"] { background: var(--surface-hover); }
      .cx-picker-item[data-selected="true"] { background: var(--blue-soft); border-color: var(--blue-stroke); }
      .cx-picker-name { font-size: 13px; font-weight: 500; }
      .cx-picker-state { padding: 18px 8px; text-align: center; color: var(--muted); font-size: 12.5px; }
      .cx-picker-error {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--red-soft);
        border: 1px solid var(--red-stroke);
        color: var(--err);
        font-size: 12.5px;
      }
      .cx-picker-foot { display: flex; justify-content: center; padding-top: 4px; }

      /* 历史对话抽屉 */
      .cx-drawer-backdrop { justify-content: flex-end; }
      .cx-drawer {
        width: min(360px, 100vw);
        height: 100%;
        background: var(--card);
        border-left: 1px solid var(--line-strong);
        box-shadow: -12px 0 36px rgba(15, 17, 21, 0.16);
        padding: 14px 14px 18px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .cx-drawer-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--line);
      }
      .cx-drawer-tabs { display: flex; gap: 6px; }
      .cx-drawer-tabs button { flex: 1; min-height: 28px; font-size: 12px; color: var(--muted); }
      .cx-drawer-tabs button.on { background: var(--blue-soft); border-color: var(--blue-stroke); color: var(--focus); font-weight: 600; }
      .cx-drawer-body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
      .cx-history-list li { min-width: 0; width: 100%; }
      .cx-history-item {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: flex-start;
        gap: 5px;
        padding: 9px 10px;
        border: 1px solid var(--line);
        border-radius: 9px;
        background: var(--bg);
        text-align: left;
        font-weight: 400;
      }
      .cx-history-item:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--line-strong); }
      .cx-history-item[data-active="true"] { background: var(--blue-soft); border-color: var(--blue-stroke); }
      .cx-history-title {
        display: block;
        width: 100%;
        text-align: left;
        font-size: 13px;
        font-weight: 500;
        color: var(--ink);
      }
      .cx-history-meta {
        width: 100%;
        min-width: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .cx-history-meta .pill {
        max-width: 68%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cx-history-meta small {
        flex: none;
        margin-left: auto;
        white-space: nowrap;
        text-align: right;
      }

      @media (max-width: 640px) {
        .cx-topbar { padding: 8px 12px; }
        .cx-stream-inner { padding: 14px 12px 18px; gap: 12px; }
        .cx-dock { padding: 8px 12px 12px; }
        .cx-bubble-user { max-width: 88%; }
        .cx-bubble-ai { max-width: 100%; }
        .cx-ai-avatar { display: none; }
        .cx-portrait-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .cx-cust-main { max-width: 170px; }
      }
    `;

    // —— 电脑端调用 V2 业务接口（/sales/m-api）——
    // 先用电脑端登录换一张短期销售令牌（POST team-api/pc-mobile-session），再带 Bearer 调与手机端相同的接口，
    // 权限、AI 次数、撤权都由服务端按同一套规则判定。令牌只放在内存里，不写本地存储。
    const v2Base = '/sales/m-api';
    const v2Messages = {
      MOBILE_SESSION_INVALID: '登录已失效，请刷新页面后重试。',
      MOBILE_SESSION_EXPIRED: '登录已到期，请刷新页面后重试。',
      MOBILE_SESSION_VIEW_CHANGED: '查看视角已切换，请刷新页面。',
      IDEMPOTENCY_KEY_REUSED: '此操作已提交过不同内容，请刷新后再试。',
      MOBILE_PERSON_INACTIVE: '员工账号已停用，请联系管理员。',
      MOBILE_SALES_REVOKED: '你目前没有销售岗位权限，请联系管理员。',
      MOBILE_CREDENTIAL_REVOKED: '登录凭证已撤销，请重新登录。',
      MOBILE_BINDING_REVOKED: '企业微信绑定已失效，请重新绑定企业微信。',
      MOBILE_ACCESS_REVOKED: '工作台权限已变更，请刷新页面。',
      MOBILE_LOGOUT: '当前账号已退出登录。',
      MOBILE_SCOPE_FORBIDDEN: '当前账号不能使用这个功能。',
      WECOM_BINDING_REQUIRED: '这项功能需要先绑定企业微信工作账号，请联系管理员绑定后再用。',
      WECOM_BINDING_AMBIGUOUS: '你绑定了多个企业微信账号，请联系管理员确认主账号。',
      INVALID_ARGUMENT: '提交内容有误，请检查后重试。',
      CUSTOMER_NOT_FOUND: '只能对自己名下的客户使用，客户可能已转交。',
      CUSTOMER_ACCESS_REVOKED: '这位客户已不在你名下。',
      CONTACT_RESTRICTED: '客户已设勿扰，暂停主动跟进与军师话术建议。',
      DRAFTS_BLOCKED: '草稿含违规承诺或极限词，已自动拦截，请换个问法或补充素材。',
      NURTURE_MODE: '当前处于 14 天养号期，暂停视频号转发导语，仅支持生活化内容。',
      DUPLICATE_CHECKIN: '1 分钟内已有重复打卡记录，无需重复提交。',
      CHECKIN_NOT_FOUND: '未找到今日对应打卡记录或已撤销。',
      BODY_TOO_LARGE: '提交内容过大，请缩小后重试。',
      PAYLOAD_TOO_LARGE: '提交内容过大，请缩小后重试。',
      AI_QUOTA_EXCEEDED: '今天的 AI 使用次数已用完，明天再试。',
      AI_OUTPUT_INVALID: '生成结果未通过校验，请重新生成。',
      AI_UPSTREAM_ERROR: '模型服务暂不可用，请稍后重试。',
      AI_DISABLED: 'AI 功能尚未启用，请联系管理员。',
      AI_TIMEOUT: '生成超时，请稍后重试。',
      MODEL_LIMIT: '模型额度已用完，请稍后再试。',
      MODEL_PAUSED: '模型服务已暂停，请稍后重试。',
      SANDBOX_BLOCKED: '当前环境禁止模型调用。',
      EMPTY_EXTRACTION: '没有识别到聊天消息，请换清晰的截图。',
      SCREENSHOT_MISMATCH: '截图与客户名称不一致，请核对。',
      SCREENSHOT_QUEUE_FULL: '截图识别排队的批次太多，请等部分识别完成后再上传。',
      RATE_LIMITED: '操作太频繁，请稍后重试。',
      VLM_UNCONFIGURED: '截图识别尚未配置，请联系管理员。',
      VLM_CONFIG_INVALID: '截图识别配置有误，请联系管理员。',
      VLM_UPSTREAM_ERROR: '截图识别服务暂不可用，请稍后重试。',
      VLM_TIMEOUT: '截图识别超时，请稍后重试。',
      BATCH_NOT_CONFIRMED: '请先确认截图与客户匹配。',
      UNAUTHORIZED: '请先登录工作台。',
      SESSION_REVOKED: '登录状态已失效，请重新登录。',
      BINDING_REQUIRED: '请先绑定企业微信工作账号。',
      BINDING_UNVERIFIED: '企业微信工作账号尚未完成核验，请联系管理员。',
      WECOM_AGENT_CHANGED: '企业微信应用配置已变更，请重新登录。',
      EXCHANGE_CODE_INVALID: '登录凭证已失效，请重新打开。',
      BIND_IDENTITY_INVALID: '绑定身份与当前账号不一致，请重新发起绑定。',
      BIND_TICKET_INVALID: '绑定链接已过期，请重新发起绑定。',
      MOBILE_SESSION_ARGUMENT: '登录参数不完整，请刷新页面后重试。',
      MOBILE_SESSION_KIND_FORBIDDEN: '当前登录方式没有该入口权限。',
      MOBILE_BOARD_FORBIDDEN: '当前账号没有老板看板权限。',
      NOT_WON: '仅已成交客户可执行该操作。',
      CLIENT_DISCONNECTED: '连接已中断，请重试。',
      STREAM_INCOMPLETE: '回答中断了，请重新生成。',
      COACH_CONVERSATION_MISMATCH: '这段对话已绑定其他客户，请开启新对话后再提问。',
    };
    const v2Error = (code, status, fallback) => Object.assign(
      new Error(Object.hasOwn(v2Messages, code) ? v2Messages[code] : fallback || '请求失败，请稍后重试。'), { code, status });
    const v2Revoked = new Set(['MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED',
      'MOBILE_BINDING_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT']);
    const v2Revocation = code => typeof code !== 'string' ? null
      : /^MOBILE_SESSION_/.test(code) || v2Revoked.has(code) ? 'session'
        : ['CUSTOMER_ACCESS_REVOKED', 'CUSTOMER_NOT_FOUND'].includes(code) ? 'customer' : null;

    let v2Token = null;
    let v2TokenRead = null;
    let v2SessionGeneration = 0;
    function v2ResetSession() {
      v2SessionGeneration += 1;
      v2Token = null;
      v2TokenRead = null;
    }
    const v2RetryableSessionCodes = new Set(['MOBILE_SESSION_EXPIRED']);
    function v2Session(force = false, expectedGeneration = v2SessionGeneration) {
      if (expectedGeneration !== v2SessionGeneration) {
        return Promise.reject(v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。'));
      }
      if (!force && v2Token && v2Token.expiresAt - Date.now() > 120000) return Promise.resolve(v2Token.token);
      if (force) v2Token = null;
      if (v2TokenRead && v2TokenRead.generation === expectedGeneration) return v2TokenRead.promise;
      const generation = expectedGeneration;
      const promise = (async () => {
        const response = await fetch(teamApi + 'pc-mobile-session', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        if (generation !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (response.status === 401) checkSession(response);
        let data = {};
        try { data = await response.json(); } catch { data = {}; }
        if (generation !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (!response.ok || typeof data.token !== 'string') throw v2Error(data.code, response.status, data.error);
        const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : Date.parse(data.expiresAt);
        v2Token = { token: data.token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30 * 60000 };
        return data.token;
      })().finally(() => {
        if (v2TokenRead?.promise === promise) v2TokenRead = null;
      });
      v2TokenRead = { generation, promise };
      return promise;
    }

    async function v2Fetch(path, init, signal, timeoutMs) {
      const reqGeneration = v2SessionGeneration;
      const assertSameSession = () => {
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
      };
      const controller = new AbortController();
      const leave = () => controller.abort('leave');
      if (signal?.aborted) leave();
      else signal?.addEventListener('abort', leave, { once: true });
      const timer = timeoutMs && setTimeout(() => controller.abort('timeout'), timeoutMs);
      try {
        for (let attempt = 0; ; attempt += 1) {
          assertSameSession();
          const token = await v2Session(attempt > 0, reqGeneration);
          assertSameSession();
          const headers = new Headers(init.headers);
          headers.set('authorization', 'Bearer ' + token);
          const response = await fetch(v2Base + path, { ...init, headers, signal: controller.signal, redirect: 'error' });
          assertSameSession();
          if (response.ok) return { response, controller, reqGeneration, release: () => { clearTimeout(timer); signal?.removeEventListener('abort', leave); } };
          let data = null;
          try { data = JSON.parse(await response.text()); } catch { data = null; }
          assertSameSession();
          // R-02: 仅允许同一代次内明确的短期令牌到期（MOBILE_SESSION_EXPIRED）透明换票重发；
          // 跨标签页视角切换（可能返回 MOBILE_SESSION_INVALID 或 MOBILE_SESSION_VIEW_CHANGED）、登出或撤权一律立即作废旧令牌并终止，绝不重发业务 POST
          if (attempt === 0 && v2RetryableSessionCodes.has(data?.code) && [401, 403].includes(response.status)) {
            if (v2Token?.token === token) v2Token = null;
            continue;
          }
          if (v2Revocation(data?.code) === 'session' && [401, 403].includes(response.status)) {
            if (v2Token?.token === token || reqGeneration === v2SessionGeneration) v2ResetSession();
          }
          throw v2Error(data?.code, response.status, data?.error);
        }
      } catch (error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        if (typeof error?.code === 'string' || error?.status) throw error;
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('请求超时，请稍后重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接失败，请检查网络后重试。'), { code: 'NETWORK_ERROR' });
      }
    }

    async function v2Request(path, { method = 'GET', json, body, signal, timeoutMs = 20000 } = {}) {
      const headers = { accept: 'application/json', ...(json !== undefined && { 'content-type': 'application/json' }) };
      const { response, reqGeneration, release } = await v2Fetch(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : body },
        signal, timeoutMs);
      try {
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (response.status === 204) return null;
        let parsed;
        try { parsed = await response.json(); }
        catch { throw v2Error('INVALID_RESPONSE', response.status, '服务返回的内容无法读取。'); }
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        return parsed;
      } finally { release(); }
    }

    async function v2FetchBlob(url, { signal, timeoutMs = 30000 } = {}) {
      const rel = typeof url === 'string' && url.startsWith(v2Base) ? url.slice(v2Base.length) : url;
      const { response, reqGeneration, release } = await v2Fetch(rel, { method: 'GET', headers: {} }, signal, timeoutMs);
      try {
        const blob = await response.blob();
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        return blob;
      } finally { release(); }
    }

    async function v2Stream(path, { json, signal, onChunk }) {
      const { response, controller, reqGeneration, release } = await v2Fetch(path, {
        method: 'POST', headers: { accept: 'text/event-stream', 'content-type': 'application/json' }, body: JSON.stringify(json),
      }, signal, 75000);
      let idle;
      const arm = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort('timeout'), 40000); };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (reqGeneration !== v2SessionGeneration) {
            await reader.cancel().catch(() => {});
            throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
          }
          if (done) break;
          arm();
          onChunk(decoder.decode(value, { stream: true }));
        }
        const rest = decoder.decode();
        if (rest) onChunk(rest);
      } catch (error) {
        await reader.cancel().catch(() => {});
        if (typeof error?.code === 'string' || error?.status) throw error;
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止生成。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('长时间没有收到回答，请重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接中断，请重试。'), { code: 'NETWORK_ERROR' });
      } finally {
        clearTimeout(idle);
        reader.releaseLock();
        release();
      }
    }

    function v2SseParser(onEvent) {
      let buffer = '', event = '', data = [], pendingCr = false;
      const line = text => {
        if (text === '') {
          if (data.length) onEvent({ event: event || 'message', data: data.join('\n') });
          event = ''; data = [];
          return;
        }
        if (text.startsWith(':')) return;
        const colon = text.indexOf(':');
        const field = colon < 0 ? text : text.slice(0, colon);
        let value = colon < 0 ? '' : text.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      };
      return chunk => {
        let text = chunk;
        if (pendingCr && text.startsWith('\n')) text = text.slice(1);
        pendingCr = false;
        buffer += text;
        let match;
        while ((match = /\r\n|\r|\n/.exec(buffer))) {
          if (match[0] === '\r' && match.index === buffer.length - 1) pendingCr = true;
          line(buffer.slice(0, match.index));
          buffer = buffer.slice(match.index + match[0].length);
        }
      };
    }

    // —— 电脑端对话式 AI 军师（POST /sales/m-api/coach/chat + conversations + suggestions）——
    const draftRedlineNames = {
      private_contact: '私下联系',
      private_payment: '私下收款',
      illegal_promise: '违规承诺',
      outcome_promise: '承诺效果',
      ad_absolute: '广告法极限词',
      service_attitude: '服务态度',
    };
    const coachStageLabels = {
      understanding: '正在理解问题…',
      searching: '正在查阅资料…',
      answering: '正在整理回答…',
    };
    const coachChatLimits = { question: 2000, pasted: 6000 };
    const coachLockCodes = new Set([
      'READ_ONLY', 'AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN',
      'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE',
      'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED',
      'MOBILE_SESSION_INVALID', 'MOBILE_LOGOUT', 'WECOM_BINDING_REQUIRED',
      'WECOM_BINDING_AMBIGUOUS', 'CONTACT_RESTRICTED',
    ]);
    const coachRevokeClearCodes = new Set([
      'READ_ONLY', 'CONTACT_RESTRICTED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED',
      'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE', 'MOBILE_CREDENTIAL_REVOKED',
      'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED', 'MOBILE_SESSION_INVALID',
      'MOBILE_LOGOUT',
    ]);
    const coachRequestId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
      : 'coach-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    const coachFail = (state, code, message) => ({
      ...state,
      status: 'error',
      stage: '',
      error: { code, message: Object.hasOwn(v2Messages, code) ? v2Messages[code] : message || '生成失败，请重试。' },
    });

    function coachWarningText(item) {
      if (typeof item === 'string') return item.trim();
      if (!item || typeof item !== 'object') return '';
      if (typeof item.message === 'string' && item.message.trim()) return item.message.trim();
      if (typeof item.text === 'string' && item.text.trim()) return item.text.trim();
      if (item.category) return (item.level ? item.level + ' ' : '') + (draftRedlineNames[item.category] || item.category);
      return '';
    }

    function coachNormalizeDrafts(list) {
      return (Array.isArray(list) ? list : [])
        .filter(item => item && typeof item.text === 'string')
        .slice(0, 3)
        .map((item, idx) => ({
          id: item.id != null ? String(item.id) : 'draft-' + (idx + 1),
          text: item.text,
          refs: Array.isArray(item.refs) ? item.refs : [],
          warnings: Array.isArray(item.warnings) ? item.warnings : [],
          redline: Array.isArray(item.redline) ? item.redline : [],
          ...(Object.hasOwn(item, 'priceVerification') && { priceVerification: item.priceVerification }),
        }));
    }

    function coachChatBuildRequest({ customerId = null, conversationId = '', question = '', pastedText = '', batchIds = [], contextBatchIds = [], suggestionId = '', generation, requestId } = {}) {
      const q = String(question || '').trim();
      const p = String(pastedText || '').trim();
      if (v2Length(q) > coachChatLimits.question) throw new Error('问题最多 ' + coachChatLimits.question + ' 字');
      if (v2Length(p) > coachChatLimits.pasted) throw new Error('粘贴的聊天最多 ' + coachChatLimits.pasted + ' 字');
      const cid = typeof customerId === 'string' && customerId.trim() ? customerId.trim() : null;
      const cleanBatchIds = cid ? (Array.isArray(batchIds) ? batchIds.filter(id => typeof id === 'string' && id.trim()) : []) : [];
      const cleanContextBatchIds = cid ? (Array.isArray(contextBatchIds) ? contextBatchIds.filter(id => typeof id === 'string' && id.trim()) : []) : [];
      if (!q && !p && !cleanBatchIds.length && !cleanContextBatchIds.length) {
        throw new Error('请输入问题，或附带聊天截图 / 聊天文本。');
      }
      const json = { requestId: requestId || coachRequestId() };
      if (q) json.question = q;
      if (conversationId) json.conversationId = conversationId;
      if (cid) json.customerId = cid;
      if (p) json.pastedText = p;
      if (cid && cleanBatchIds.length) json.batchIds = cleanBatchIds;
      if (cid && cleanContextBatchIds.length) json.contextBatchIds = cleanContextBatchIds;
      if (suggestionId) json.suggestionId = suggestionId;
      if (Number.isSafeInteger(generation) && generation >= 0) json.generation = generation;
      return json;
    }

    // 重试沿用原 requestId 和原请求体；若遇到幂等键冲突或会话错配才换新 requestId。
    function coachChatRetryRequest(failedMsg) {
      const prev = failedMsg?.requestJson;
      if (!prev || typeof prev !== 'object') return null;
      const code = failedMsg?.error?.code;
      if (code === 'IDEMPOTENCY_KEY_REUSED') return { ...prev, requestId: coachRequestId() };
      if (code === 'COACH_CONVERSATION_MISMATCH') {
        const { conversationId: _drop, ...rest } = prev;
        return { ...rest, requestId: coachRequestId() };
      }
      return { ...prev };
    }

    function coachChatCreateTurn({ requestJson, customerId = null, generation, mediaRevision = null }) {
      return {
        id: 'a:' + requestJson.requestId,
        role: 'assistant',
        status: 'streaming',
        stage: '',
        requestId: requestJson.requestId,
        requestJson,
        expectedCustomerId: customerId || null,
        expectedGeneration: generation,
        mediaRevision: mediaRevision ?? null,
        fromHistory: false,
        conversationId: requestJson.conversationId || '',
        contextVersion: null,
        streamingText: '',
        hasAnswer: false,
        messageId: '',
        text: '',
        refs: [],
        knowledge: [],
        knowledgeStatus: '',
        missingCalls: 0,
        invalidatedReason: '',
        drafts: [],
        stale: false,
        error: null,
        at: new Date().toISOString(),
      };
    }

    function coachChatReduce(state, { event, data }) {
      if (state.status !== 'streaming') return state;
      let payload;
      try { payload = JSON.parse(data); } catch { return coachFail(state, 'AI_OUTPUT_INVALID'); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'status') {
        if (typeof payload.stage !== 'string') return coachFail(state, 'AI_OUTPUT_INVALID');
        return Object.hasOwn(coachStageLabels, payload.stage) ? { ...state, stage: payload.stage } : state;
      }
      if (event === 'meta') {
        if (payload.requestId !== undefined && state.requestId && payload.requestId !== state.requestId) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        if (payload.generation !== undefined && payload.generation !== null &&
            state.expectedGeneration !== undefined && payload.generation !== state.expectedGeneration) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        const expectedCid = state.expectedCustomerId || null;
        if (expectedCid !== null && payload.customerId !== undefined && payload.customerId !== expectedCid) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        if (expectedCid === null && payload.customerId != null && payload.customerId !== '') {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        return {
          ...state,
          conversationId: typeof payload.conversationId === 'string' && payload.conversationId ? payload.conversationId : state.conversationId,
          contextVersion: payload.contextVersion ?? state.contextVersion,
          knowledgeStatus: typeof payload.knowledgeStatus === 'string' ? payload.knowledgeStatus : state.knowledgeStatus,
          knowledge: Array.isArray(payload.knowledge) ? payload.knowledge : state.knowledge,
          missingCalls: Number.isFinite(payload.missingCalls) && payload.missingCalls > 0 ? payload.missingCalls : 0,
          invalidatedReason: typeof payload.invalidatedReason === 'string' ? payload.invalidatedReason : '',
        };
      }
      if (event === 'delta') {
        return typeof payload.text === 'string'
          ? { ...state, streamingText: state.streamingText + payload.text }
          : coachFail(state, 'AI_OUTPUT_INVALID');
      }
      if (event === 'answer') {
        if (typeof payload.text !== 'string') return coachFail(state, 'AI_OUTPUT_INVALID');
        if (payload.drafts !== undefined && !Array.isArray(payload.drafts)) return coachFail(state, 'AI_OUTPUT_INVALID');
        const drafts = coachNormalizeDrafts(payload.drafts);
        if (!payload.text.trim() && !drafts.some(item => item.text.trim())) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        return {
          ...state,
          hasAnswer: true,
          messageId: payload.messageId != null ? String(payload.messageId) : state.messageId,
          text: payload.text,
          refs: Array.isArray(payload.refs) ? payload.refs : [],
          ...(Object.hasOwn(payload, 'priceVerification') && { priceVerification: payload.priceVerification }),
          drafts,
        };
      }
      if (event === 'done') {
        if (!state.hasAnswer) return coachFail(state, 'AI_OUTPUT_INVALID');
        return { ...state, status: 'done', stage: '' };
      }
      if (event === 'error') {
        return coachFail(state, typeof payload.code === 'string' ? payload.code : 'AI_UPSTREAM_ERROR', payload.message);
      }
      return state;
    }

    function coachHistoryToMessages(rawMessages) {
      if (!Array.isArray(rawMessages)) return [];
      return rawMessages.map((msg, idx) => {
        if (!msg || typeof msg !== 'object') return null;
        const id = msg.messageId != null ? String(msg.messageId) : 'h-' + idx;
        if (msg.role === 'user') {
          return {
            id,
            role: 'user',
            text: typeof msg.text === 'string' ? msg.text : '',
            attachments: {
              pastedChars: Number(msg.attachments?.pastedChars) || 0,
              screenshotCount: Number(msg.attachments?.screenshotCount) || 0,
            },
            at: msg.at || '',
          };
        }
        if (msg.role === 'assistant') {
          return {
            id,
            messageId: id,
            role: 'assistant',
            status: 'done',
            stage: '',
            fromHistory: true,
            mediaRevision: null,
            streamingText: '',
            hasAnswer: true,
            text: typeof msg.text === 'string' ? msg.text : '',
            refs: Array.isArray(msg.refs) ? msg.refs : [],
            knowledge: Array.isArray(msg.knowledge) ? msg.knowledge : [],
            knowledgeStatus: '',
            missingCalls: 0,
            invalidatedReason: '',
            ...(Object.hasOwn(msg, 'priceVerification') && { priceVerification: msg.priceVerification }),
            drafts: coachNormalizeDrafts(msg.drafts),
            stale: msg.stale === true,
            error: null,
            at: msg.at || '',
          };
        }
        return null;
      }).filter(Boolean);
    }

    function coachIsEnterSend(event, composing = false) {
      if (!event || event.key !== 'Enter') return false;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
      if (composing || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return false;
      return true;
    }

    function coachExtractPastedImages(clipboardData) {
      const files = [];
      const seen = new Set();
      for (const file of Array.from(clipboardData?.files || [])) {
        if (file && /^image\//.test(file.type || '') && !seen.has(file)) {
          seen.add(file);
          files.push(file);
        }
      }
      if (!files.length) {
        for (const item of Array.from(clipboardData?.items || [])) {
          if (item?.kind === 'file' && /^image\//.test(item.type || '')) {
            const file = item.getAsFile?.();
            if (file) files.push(file);
          }
        }
      }
      return files;
    }

    const v2Length = value => Array.from(value).length;
    const pcShotLimits = { count: 9, single: 10 * 1024 * 1024, total: 30 * 1024 * 1024 };
    const shotTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    function pcShotError(files, beforeCompression = false) {
      if (!files.length) return '请选择截图';
      if (files.length > pcShotLimits.count) return '一次最多选 ' + pcShotLimits.count + ' 张截图';
      if (files.some(file => file.type && !shotTypes.has(file.type))) return '只支持 JPG、PNG、WebP 截图';
      if (beforeCompression) return '';
      if (files.some(file => file.size > pcShotLimits.single)) return '单张截图不能超过 10 MB';
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (total > pcShotLimits.total) return '截图合计不能超过 30 MB，请分几次上传';
      return '';
    }
    const wecomCustomerId = id => typeof id === 'string' && /^WECOM-[a-f0-9]{24}$/.test(id);
    const mismatchText = { title_mismatch: '截图里的聊天对象和当前客户名字不一致', missing_title: '截图里没有识别到聊天对象的名字',
      ambiguous_name: '有同名客户，需要你确认是这一位' };

    async function copyDraft(text, node) {
      try {
        await navigator.clipboard.writeText(text);
        return '已复制';
      } catch {
        if (node?.isConnected) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
        return '已选中，请按 Ctrl+C 复制';
      }
    }

    const nonPriceUnitTail = /^(?:多|余|[+＋])?(?:人|天|晚|名|个|节|分钟|分|秒|号|点钟?|周|星期|分成|步|家|次|年|月|日|小时|位|套|期|所|件|课时|校区|学员|学生|粉丝|粉|篇|条|册|本|场|台|户|单|流量|浏览|点击|播放|阅读|关注|用户|客户|%|％)/;
    const perUnitTail = /^(?:每|一|\/)(?:位|人|个|套|期|节|天|年|月|次|名|科|门|课|课时)/;
    const nonPricePrefixTail = /(?:累计|人数|粉丝|浏览量|播放量|阅读量|用户数|学员数|课时数|销量)[：:达共约超]*$/;
    const scaledMoneyPattern = /(?:\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十]+)(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z]))/gi;
    const colloquialPricePattern = /(?:只要|只需|只收|仅需|仅售|仅付|仅收|仅要|低至|每人|每位|每套|每期|每节|单人)(?:约|仅需|只要|只需|只收|仅售|[:=])?(?:\d+(?:,\d{3})*(?:\.\d+)?(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z]))?|[零〇一二两三四五六七八九十百千万]+)|(?:每年|每月|每天)(?:约|仅需|只要|只需|只收|仅售|[:=])?(?:\d{3,}(?:,\d{3})*(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?:\d+(?:\.\d+)?|[一二两三四五六七八九][零〇一二两三四五六七八九十]*)(?:万|千|百(?!万)|k(?![a-z])))/gi;
    const perUnitNumberPattern = /(?:\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万]+)(?:每|一|\/)(?:位|人|个|套|期|节|天|年|月|次|名|科|门|课|课时)/gi;
    function coachDraftNeedsPriceCheck(draft) {
      const text = String(draft?.text ?? '').normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]/gu, '');
      const verification = draft?.priceVerification;
      if (verification?.priceUnverified === true || text.includes('待核价')) return true;
      const explicitPrice = /(?:人民币|RMB|CNY|[¥￥$€])[\d零〇一二两三四五六七八九十百千万]|(?:\d[\d,.]*|[零〇一二两三四五六七八九十百千万亿]+)(?:万|千|百|亿)?(?:元|块钱?|圆|美金|美元|折)|(?:原价|现价|门市价|刊例价|续费价|复训价|复购价|体验价|试听价|拼团价|套餐价|会员价|内部价|底价|报价|收费|费用|学费|报名费|售价|单价|总价|价格|定金|押金|全款|尾款|实付|应付|补交|补缴|优惠价|折后价|到手价|特价|活动价|早鸟价|团报价|预付|另收|立减|直降|减免|满减|抵扣)(?:是|为|约|只要|只需|只收|仅需|[:=]){0,3}[\d零〇一二两三四五六七八九十百千万]/i;
      let hasPrice = explicitPrice.test(text);
      if (!hasPrice) {
        colloquialPricePattern.lastIndex = 0;
        let match;
        while ((match = colloquialPricePattern.exec(text))) {
          const raw = match[0];
          const after = text.slice(match.index + raw.length);
          const perUnit = perUnitTail.test(after) || (/[万千百]一$/.test(raw) && /^(?:位|人|个|套|期|节|天|年|月|次|名|科|门)/.test(after));
          if (!perUnit && nonPriceUnitTail.test(after)) continue;
          hasPrice = true;
          break;
        }
      }
      if (!hasPrice) {
        perUnitNumberPattern.lastIndex = 0;
        let match;
        while ((match = perUnitNumberPattern.exec(text))) {
          const before = text.slice(Math.max(0, match.index - 8), match.index);
          const after = text.slice(match.index + match[0].length);
          if (/(?:一共|共计|总计)$/.test(before) && /^(?:学员|学生|客户)/.test(after)) continue;
          if (!/^(?:\d{2,}(?:\.\d+)?|\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?[万千百]|[一二两三四五六七八九][零〇一二两三四五六七八九十]*[万千百])/.test(match[0])) continue;
          hasPrice = true;
          break;
        }
      }
      if (!hasPrice) {
        scaledMoneyPattern.lastIndex = 0;
        let match;
        while ((match = scaledMoneyPattern.exec(text))) {
          const raw = match[0];
          const before = text.slice(Math.max(0, match.index - 12), match.index);
          const after = text.slice(match.index + raw.length);
          // 识别「两千一位」「3千一人」等按人/按套计价口语（避免把“一”并入千位后误将“位/人”当作非价格单位跳过）
          const perUnit = perUnitTail.test(after) || (/[万千百]一$/.test(raw) && /^(?:位|人|个|套|期|节|天|年|月|次|名|科|门)/.test(after));
          if (!perUnit && (nonPriceUnitTail.test(after) || nonPricePrefixTail.test(before))) continue;
          hasPrice = true;
          break;
        }
      }
      if (!hasPrice) return false;
      return verification?.priceUnverified !== false || !Array.isArray(verification.citations) ||
        !verification.citations.some(source => typeof source === 'string' ? source.trim() :
          source && typeof source === 'object' && !Array.isArray(source) &&
          Object.values(source).some(value => typeof value === 'string' && value.trim()));
    }

    // —— 统一对话式 AI 军师面板：选了客户带客户资料，没选客户只查知识库 ——
    function CoachChatPanel({
      customerId = null,
      card = null,
      plan = null,
      canShot = false,
      batches = [],
      setBatches,
      contextBatches = [],
      setContextBatches,
      screenshotSlot = null,
      onAttachScreenshot,
      onPasteImages,
      onCreatePlan = null,
      onOpenCustomer,
      onOpenPicker,
      onRemoveCustomer,
      seedTrigger = null,
      onSeedUsed,
      hydratedConv = null,
      resetNonce = 0,
      staleCheckNonce = 0,
      transitionNote = '',
      onConversationChange,
      onRevoked,
    }) {
      const cid = typeof customerId === 'string' && customerId ? customerId : null;
      const [messages, setMessages] = useState([]);
      const [conversationId, setConversationId] = useState('');
      const [question, setQuestion] = useState('');
      const [pasted, setPasted] = useState('');
      const [pasteOpen, setPasteOpen] = useState(false);
      const [attachOpen, setAttachOpen] = useState(false);
      const [profileOpen, setProfileOpen] = useState(false);
      const [suggestions, setSuggestions] = useState([]);
      const [running, setRunning] = useState(false);
      const [notice, setNotice] = useState(null);
      const [locked, setLocked] = useState('');
      const [gone, setGone] = useState(false);
      const [showJumpBottom, setShowJumpBottom] = useState(false);

      const scopeRef = useRef(null);
      const streamRef = useRef(null);
      const sugCtrlRef = useRef(null);
      const staleSyncCtrlRef = useRef(null);
      const revokedRef = useRef(false);
      const generationRef = useRef(1);
      const composingRef = useRef(false);
      const stickBottomRef = useRef(true);
      const scrollRef = useRef(null);
      const inputRef = useRef(null);
      const attachWrapRef = useRef(null);
      const lastSeedIdRef = useRef(null);
      const lastHydrateNonceRef = useRef(0);
      const lastResetNonceRef = useRef(resetNonce);
      const lastStaleNonceRef = useRef(staleCheckNonce);
      const prevMediaRevRef = useRef(null);
      const pendingStaleSyncRef = useRef(false);
      const latestMediaRevRef = useRef(plan?.data?.mediaRevision);
      latestMediaRevRef.current = plan?.data?.mediaRevision;
      const latchedRevRef = useRef(null);

      const planRevocationError = plan?.error && ([401, 403, 404].includes(plan.error.status) ||
        Boolean(v2Revocation(plan.error.code)) || ['READ_ONLY', 'CONTACT_RESTRICTED'].includes(plan.error.code)) ? plan.error : null;
      const planReady = !plan || (!planRevocationError && Boolean(plan.data || plan.error));

      const live = () => !scopeRef.current?.signal.aborted;

      function clearAndRevoke(code, message, kind) {
        streamRef.current?.abort();
        streamRef.current = null;
        sugCtrlRef.current?.abort();
        sugCtrlRef.current = null;
        staleSyncCtrlRef.current?.abort();
        staleSyncCtrlRef.current = null;
        pendingStaleSyncRef.current = false;
        if (revokedRef.current) return;
        revokedRef.current = true;
        generationRef.current += 1;
        setRunning(false);
        setMessages([]);
        setConversationId('');
        setSuggestions([]);
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setProfileOpen(false);
        setNotice(null);
        setBatches?.([]);
        setContextBatches?.([]);
        onConversationChange?.('');
        onRevoked?.(code);
        if (kind === 'customer') setGone(true);
        else setLocked(message || '当前会话或权限已变更，暂不可使用 AI 军师。');
      }

      // 按服务端 GET /coach/conversations/:id 的逐条 stale 判断更新失效态；
      // 服务端暂时查不到或网络失败时保持既有 stale 状态不变（既不误放行已知失效，也不误锁正常草稿）。
      async function syncConversationStale(targetConvId) {
        if (!cid || !targetConvId || !live() || revokedRef.current || locked || gone) return;
        const reqGen = generationRef.current;
        staleSyncCtrlRef.current?.abort();
        const ctrl = new AbortController();
        staleSyncCtrlRef.current = ctrl;
        try {
          const res = await v2Request('/coach/conversations/' + encodeURIComponent(targetConvId), { signal: ctrl.signal });
          if (ctrl.signal.aborted || !live() || revokedRef.current || reqGen !== generationRef.current) return;
          if (!res || res.conversationId !== targetConvId || (res.customerId || null) !== cid || !Array.isArray(res.messages)) return;
          const staleById = new Map();
          for (const item of res.messages) {
            if (item && item.role === 'assistant' && item.messageId != null) {
              staleById.set(String(item.messageId), item.stale === true);
            }
          }
          if (!staleById.size) return;
          setMessages(list => {
            let changed = false;
            const next = list.map(msg => {
              if (msg.role !== 'assistant' || msg.status !== 'done') return msg;
              const key = msg.messageId ? String(msg.messageId) : '';
              if (!key || !staleById.has(key)) return msg;
              const serverStale = staleById.get(key);
              if (Boolean(msg.stale) === serverStale) return msg;
              changed = true;
              return { ...msg, stale: serverStale };
            });
            return changed ? next : list;
          });
        } catch (failure) {
          if (ctrl.signal.aborted || !live() || revokedRef.current) return;
          const code = failure?.code;
          if (v2Revocation(code) === 'customer') clearAndRevoke(code, failure.message, 'customer');
          else if (v2Revocation(code) === 'session' || coachRevokeClearCodes.has(code)) clearAndRevoke(code, failure.message, 'session');
          // 其余临时不可达错误静默保留现有每条消息的 stale 状态
        } finally {
          if (staleSyncCtrlRef.current === ctrl) staleSyncCtrlRef.current = null;
        }
      }

      // 切客户/卸载时中止全部在途请求，重置会话状态
      useEffect(() => {
        const controller = new AbortController();
        scopeRef.current = controller;
        revokedRef.current = false;
        generationRef.current += 1;
        streamRef.current = null;
        lastSeedIdRef.current = null;
        prevMediaRevRef.current = null;
        pendingStaleSyncRef.current = false;
        setMessages([]);
        setConversationId('');
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setProfileOpen(false);
        setSuggestions([]);
        setRunning(false);
        setNotice(null);
        setLocked('');
        setGone(false);
        setShowJumpBottom(false);
        stickBottomRef.current = true;
        onConversationChange?.('');
        return () => {
          controller.abort();
          streamRef.current?.abort();
          streamRef.current = null;
          sugCtrlRef.current?.abort();
          sugCtrlRef.current = null;
          staleSyncCtrlRef.current?.abort();
          staleSyncCtrlRef.current = null;
        };
      }, [cid]);

      // 失权/勿扰错误优先阻断并立即清掉内容
      useEffect(() => {
        if (!planRevocationError) return;
        const code = planRevocationError.code;
        if (v2Revocation(code) === 'customer' || planRevocationError.status === 404) {
          clearAndRevoke(code || 'CUSTOMER_ACCESS_REVOKED', planRevocationError.message, 'customer');
        } else {
          clearAndRevoke(code || 'READ_ONLY', planRevocationError.message, 'session');
        }
      }, [planRevocationError]);

      // P1-07: 流进行中首个到达的 mediaRevision 锁存为本轮答案基线，绝不被后续更新覆写
      useEffect(() => {
        if (!cid || plan?.data?.mediaRevision == null) return;
        if (streamRef.current && latchedRevRef.current == null) {
          latchedRevRef.current = plan.data.mediaRevision;
        }
        const rev = plan.data.mediaRevision;
        setMessages(list => {
          let changed = false;
          const next = list.map(msg => {
            if (msg.role === 'assistant' && !msg.fromHistory && msg.mediaRevision == null) {
              changed = true;
              return { ...msg, mediaRevision: rev };
            }
            return msg;
          });
          return changed ? next : list;
        });
      }, [cid, plan?.data?.mediaRevision]);

      // 客户材料变化或证据撤回时，向服务端复核当前会话各消息的 stale 状态（不盲锁全部草稿）
      useEffect(() => {
        const rev = plan?.data?.mediaRevision;
        const revChanged = rev != null && prevMediaRevRef.current != null && prevMediaRevRef.current !== rev;
        if (rev != null) prevMediaRevRef.current = rev;
        const nonceChanged = staleCheckNonce !== lastStaleNonceRef.current;
        lastStaleNonceRef.current = staleCheckNonce;
        if (!cid || locked || gone || planRevocationError) return;
        if (revChanged || nonceChanged) {
          if (running) {
            pendingStaleSyncRef.current = true;
          } else if (conversationId) {
            pendingStaleSyncRef.current = false;
            void syncConversationStale(conversationId);
          }
        } else if (!running && pendingStaleSyncRef.current && conversationId) {
          pendingStaleSyncRef.current = false;
          void syncConversationStale(conversationId);
        }
      }, [cid, plan?.data?.mediaRevision, staleCheckNonce, conversationId, running, locked, gone, planRevocationError]);

      // 拉取推荐问题（按当前客户或通用知识）
      useEffect(() => {
        if (locked || gone || planRevocationError) {
          setSuggestions([]);
          return;
        }
        const ctrl = new AbortController();
        sugCtrlRef.current?.abort();
        sugCtrlRef.current = ctrl;
        const expectedCid = cid;
        const url = expectedCid ? '/coach/suggestions?customerId=' + encodeURIComponent(expectedCid) : '/coach/suggestions';
        v2Request(url, { signal: ctrl.signal })
          .then(res => {
            if (ctrl.signal.aborted || !live() || revokedRef.current) return;
            const list = (Array.isArray(res?.items) ? res.items : [])
              .filter(item => item && typeof item.id === 'string' && typeof item.question === 'string' && item.question.trim())
              .slice(0, 5)
              .map(item => ({ id: item.id, label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : item.question.trim(), question: item.question.trim() }));
            setSuggestions(list);
          })
          .catch(failure => {
            if (ctrl.signal.aborted || !live() || revokedRef.current) return;
            const code = failure?.code;
            if (v2Revocation(code) === 'customer') clearAndRevoke(code, failure.message, 'customer');
            else if (v2Revocation(code) === 'session' || coachRevokeClearCodes.has(code)) clearAndRevoke(code, failure.message, 'session');
            else setSuggestions([]);
          });
        return () => { ctrl.abort(); if (sugCtrlRef.current === ctrl) sugCtrlRef.current = null; };
      }, [cid, locked, gone, planRevocationError]);

      // 从历史对话恢复会话
      useEffect(() => {
        if (!hydratedConv?.nonce || hydratedConv.nonce === lastHydrateNonceRef.current) return;
        const conv = hydratedConv.conv;
        if (!conv || (conv.customerId || null) !== cid) return;
        lastHydrateNonceRef.current = hydratedConv.nonce;
        streamRef.current?.abort();
        streamRef.current = null;
        staleSyncCtrlRef.current?.abort();
        staleSyncCtrlRef.current = null;
        pendingStaleSyncRef.current = false;
        generationRef.current += 1;
        setRunning(false);
        setConversationId(conv.conversationId || '');
        setMessages(coachHistoryToMessages(conv.messages));
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setNotice(null);
        setBatches?.([]);
        setContextBatches?.([]);
        stickBottomRef.current = true;
        setShowJumpBottom(false);
        onConversationChange?.(conv.conversationId || '');
      }, [hydratedConv?.nonce, cid]);

      // 新对话重置
      useEffect(() => {
        if (resetNonce === lastResetNonceRef.current) return;
        lastResetNonceRef.current = resetNonce;
        streamRef.current?.abort();
        streamRef.current = null;
        staleSyncCtrlRef.current?.abort();
        staleSyncCtrlRef.current = null;
        pendingStaleSyncRef.current = false;
        generationRef.current += 1;
        setRunning(false);
        setConversationId('');
        setMessages([]);
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setProfileOpen(false);
        setNotice(null);
        setBatches?.([]);
        setContextBatches?.([]);
        stickBottomRef.current = true;
        setShowJumpBottom(false);
        onConversationChange?.('');
        inputRef.current?.focus?.();
      }, [resetNonce]);

      // 点击外部或按 Esc 关闭附件菜单
      useEffect(() => {
        if (!attachOpen || typeof document === 'undefined') return;
        const onDown = event => {
          if (attachWrapRef.current && !attachWrapRef.current.contains?.(event.target)) setAttachOpen(false);
        };
        const onKey = event => { if (event.key === 'Escape') setAttachOpen(false); };
        document.addEventListener?.('mousedown', onDown);
        document.addEventListener?.('keydown', onKey);
        return () => {
          document.removeEventListener?.('mousedown', onDown);
          document.removeEventListener?.('keydown', onKey);
        };
      }, [attachOpen]);

      // 仅在销售处于底部附近时自动滚动到底，往上翻看时不抢滚动
      useEffect(() => {
        const el = scrollRef.current;
        if (el && stickBottomRef.current) el.scrollTop = el.scrollHeight;
      }, [messages]);

      // 多行输入自适应高度（清空后恢复初始高度）
      useEffect(() => {
        const el = inputRef.current;
        if (!el || !el.style || typeof el.scrollHeight !== 'number') return;
        el.style.height = 'auto';
        if (question) el.style.height = Math.min(el.scrollHeight, 168) + 'px';
      }, [question]);

      async function sendTurn({ overrideQuestion = null, suggestionId = '', retryMsg = null } = {}) {
        if (running || streamRef.current || locked || gone || planRevocationError || !live()) return;
        let json;
        let reqGen;
        const isMismatchRetry = Boolean(retryMsg && retryMsg.error?.code === 'COACH_CONVERSATION_MISMATCH');
        if (retryMsg) {
          json = coachChatRetryRequest(retryMsg);
          if (!json) return;
          reqGen = isMismatchRetry
            ? generationRef.current
            : (Number.isSafeInteger(json.generation) ? json.generation : generationRef.current);
          if (isMismatchRetry) json = { ...json, generation: reqGen };
        } else {
          reqGen = generationRef.current;
          const includeAttachments = overrideQuestion === null || Boolean(suggestionId);
          try {
            json = coachChatBuildRequest({
              customerId: cid,
              conversationId,
              question: overrideQuestion !== null ? overrideQuestion : question,
              pastedText: includeAttachments ? pasted : '',
              batchIds: includeAttachments && cid ? batches.map(b => b.batchId) : [],
              contextBatchIds: includeAttachments && cid ? contextBatches : [],
              suggestionId,
              generation: reqGen,
            });
          } catch (validationError) {
            setNotice({ error: true, text: validationError.message });
            return;
          }
        }

        const controller = new AbortController();
        const leave = () => controller.abort();
        scopeRef.current?.signal.addEventListener('abort', leave, { once: true });
        streamRef.current = controller;
        setRunning(true);
        setNotice(null);
        setAttachOpen(false);
        stickBottomRef.current = true;
        setShowJumpBottom(false);

        latchedRevRef.current = cid ? (latestMediaRevRef.current ?? null) : null;
        let assistantState = coachChatCreateTurn({
          requestJson: json,
          customerId: cid,
          generation: reqGen,
          mediaRevision: latchedRevRef.current,
        });
        const withLiveRev = next => {
          if (!cid || !next || next.mediaRevision != null) return next;
          const latched = latchedRevRef.current ?? latestMediaRevRef.current;
          if (latched != null) {
            latchedRevRef.current = latched;
            return { ...next, mediaRevision: latched };
          }
          return next;
        };

        if (retryMsg && !isMismatchRetry) {
          const targetId = retryMsg.id;
          setMessages(list => list.map(m => m.id === targetId ? assistantState : m));
        } else {
          const userMsg = {
            id: 'u:' + json.requestId,
            role: 'user',
            text: json.question || '',
            attachments: {
              pastedChars: json.pastedText ? v2Length(json.pastedText) : 0,
              screenshotCount: (json.batchIds?.length || 0) + (json.contextBatchIds?.length || 0),
            },
            at: new Date().toISOString(),
          };
          setMessages(list => {
            const base = isMismatchRetry
              ? list.filter(m => m.id !== retryMsg.id && m.id !== 'u:' + retryMsg.requestId)
              : list;
            return [...base, userMsg, assistantState];
          });
          if (!retryMsg && (overrideQuestion === null || Boolean(suggestionId))) {
            if (overrideQuestion === null) setQuestion('');
            setPasted('');
            setPasteOpen(false);
            setBatches?.([]);
            setContextBatches?.([]);
          }
        }

        const isCurrent = () => live() && reqGen === generationRef.current;
        const publish = () => {
          if (!isCurrent()) return;
          const snap = assistantState;
          setMessages(list => list.map(m => m.id === snap.id ? snap : m));
        };

        const feed = v2SseParser(item => {
          if (!isCurrent()) { controller.abort(); return; }
          assistantState = withLiveRev(coachChatReduce(assistantState, item));
          if (assistantState.status === 'error' && v2Revocation(assistantState.error?.code)) controller.abort();
          publish();
        });

        try {
          await v2Stream('/coach/chat', { json, signal: controller.signal, onChunk: feed });
          if (assistantState.status === 'streaming') {
            assistantState = coachFail(assistantState, 'STREAM_INCOMPLETE');
          }
        } catch (failure) {
          if (assistantState.status === 'streaming') {
            assistantState = {
              ...assistantState,
              status: 'error',
              stage: '',
              error: { code: failure.code, message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message },
            };
          }
        } finally {
          scopeRef.current?.signal.removeEventListener('abort', leave);
          if (streamRef.current === controller) streamRef.current = null;
        }

        if (!isCurrent()) return;
        assistantState = withLiveRev(assistantState);
        setRunning(false);
        const code = assistantState.error?.code;

        // 仅在轮次完整结束（done）时落库会话编号；未完成轮次服务端已清理，绝不把临时 conversationId 带入下一问
        if (assistantState.status === 'done') {
          const hadPriorConv = Boolean(conversationId);
          if (assistantState.conversationId) {
            setConversationId(assistantState.conversationId);
            onConversationChange?.(assistantState.conversationId);
          }
          publish();
          if (cid && hadPriorConv && assistantState.invalidatedReason && assistantState.conversationId) {
            void syncConversationStale(assistantState.conversationId);
          }
          return;
        }

        if (code === 'BATCH_NOT_CONFIRMED' || code === 'EVIDENCE_REVOKED') {
          setBatches?.([]);
          setContextBatches?.([]);
          if (code === 'EVIDENCE_REVOKED' && conversationId) {
            void syncConversationStale(conversationId);
          }
        }
        if (v2Revocation(code) === 'customer') {
          clearAndRevoke(code, assistantState.error?.message, 'customer');
          return;
        }
        const sessionRevoked = v2Revocation(code) === 'session' || coachRevokeClearCodes.has(code);
        if (sessionRevoked) {
          clearAndRevoke(code, assistantState.error?.message, 'session');
          return;
        }
        if (coachLockCodes.has(code)) {
          setLocked(assistantState.error?.message || '当前暂不可使用 AI 军师。');
          return;
        }
        if (code === 'COACH_CONVERSATION_MISMATCH') {
          // 对话确实不能继续时清空 conversationId，并在画面插入明显分隔提示，避免误以为军师记得前文
          setConversationId('');
          onConversationChange?.('');
          const snap = assistantState;
          setMessages(list => {
            const updated = list.map(m => m.id === snap.id ? snap : m);
            const hasPriorDone = updated.some(m => m.role === 'assistant' && m.status === 'done');
            const alreadyDivided = updated.at(-1)?.role === 'divider';
            if (!hasPriorDone || alreadyDivided) return updated;
            return [...updated, {
              id: 'div:' + snap.requestId,
              role: 'divider',
              text: '以上对话已无法继续，接下来将开启新对话（不再沿用前文）',
            }];
          });
          return;
        }
        publish();
      }

      // 从客户档案带问题跳转过来（coachSeed）
      useEffect(() => {
        if (!seedTrigger?.id || seedTrigger.id === lastSeedIdRef.current || !planReady || locked || gone || planRevocationError) return;
        if (running || streamRef.current) { onSeedUsed?.(); return; }
        lastSeedIdRef.current = seedTrigger.id;
        onSeedUsed?.();
        const nextQ = String(seedTrigger.question || '').trim();
        if (nextQ) void sendTurn({ overrideQuestion: nextQ });
      }, [seedTrigger?.id, planReady, locked, gone]);

      function handlePaste(event) {
        if (event.defaultPrevented || locked || gone || running) return;
        const files = coachExtractPastedImages(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        if (!cid) {
          setNotice({ error: true, text: '请先选择一位企微客户，再粘贴聊天截图。' });
          return;
        }
        if (!canShot || typeof onPasteImages !== 'function') {
          setNotice({ error: true, text: '当前客户暂不支持上传聊天截图，可改为粘贴聊天文本。' });
          return;
        }
        setNotice(null);
        onPasteImages(files);
      }

      if (gone) {
        return h('div', { className: 'cx-body' },
          h('div', { className: 'cx-stream' },
            h('div', { className: 'cx-stream-inner' },
              h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                h('strong', null, '无法继续提问'),
                h('p', null, '这位客户已不在你名下，或已转交给别人。请刷新客户列表。')))));
      }

      const customerName = card ? visTitle(card) : '';
      const qLen = v2Length(question);
      const pLen = v2Length(pasted);
      const overLimit = qLen > coachChatLimits.question || pLen > coachChatLimits.pasted;
      const hasInput = Boolean(question.trim() || pasted.trim() || (cid && (batches.length > 0 || contextBatches.length > 0)));
      const disabled = running || Boolean(locked) || Boolean(planRevocationError);
      const hasMessages = messages.length > 0;
      const lastAssistantId = [...messages].reverse().find(m => m.role === 'assistant')?.id || '';

      return h('div', { className: 'cx-body', onPaste: handlePaste },
        h('div', {
          ref: scrollRef,
          className: 'cx-stream',
          role: 'log',
          'aria-live': 'polite',
          'aria-relevant': 'additions text',
          'aria-label': '军师对话记录',
          onScroll: e => {
            const el = e.currentTarget;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
            stickBottomRef.current = nearBottom;
            setShowJumpBottom(!nearBottom && messages.length > 0);
          },
        },
        h('div', { className: 'cx-stream-inner' },
          transitionNote && h('div', { className: 'cx-transition', role: 'status' },
            visIcon('info-circle', 13), h('span', null, transitionNote)),
          locked && h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
            h('strong', null, '暂不可使用 AI 军师'),
            h('p', null, locked)),
          !locked && !hasMessages && h('div', { className: 'cx-empty' },
            h('div', { className: 'cx-empty-icon', 'aria-hidden': true }, visIcon('sparkles', 20)),
            h('h2', null, cid ? '和军师聊聊「' + customerName + '」' : '有什么想问的？'),
            h('p', null, cid
              ? '已关联客户资料与沟通记录，直接提问、粘贴聊天或上传截图都可以。'
              : '只查知识库，需要结合客户资料时在下方选择客户。')),
          ...messages.map(msg => msg.role === 'divider'
            ? h('div', { key: msg.id, className: 'cx-divider', role: 'status' }, h('span', null, msg.text))
            : msg.role === 'user'
              ? h(CoachUserBubble, { key: msg.id, message: msg })
              : h(CoachAssistantBubble, {
                key: msg.id,
                message: msg,
                isLatest: msg.id === lastAssistantId,
                liveMediaRevision: plan?.data?.mediaRevision,
                customerId: cid,
                locked: Boolean(locked),
                running,
                planData: plan?.data,
                onStop: () => streamRef.current?.abort(),
                onRetry: target => void sendTurn({ retryMsg: target }),
                onAnotherDraft: () => void sendTurn({ overrideQuestion: '请换一个角度，重新写一条更自然的回复草稿。' }),
                onCreatePlan,
                onViewPlan: cid ? () => onOpenCustomer?.(cid) : null,
              })))),

        showJumpBottom && h('button', {
          type: 'button',
          className: 'cx-jump-bottom',
          onClick: () => {
            stickBottomRef.current = true;
            setShowJumpBottom(false);
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          },
        }, visIcon('chevron-down', 13), '回到底部'),

        !locked && h('div', { className: 'cx-dock' },
          h('div', { className: 'cx-dock-inner' },
            h('div', { className: 'cx-shot-slot' }, screenshotSlot),
            profileOpen && cid && h(CoachContextPopover, {
              data: plan?.data,
              card,
              error: plan?.error,
              onOpenCustomer: () => { setProfileOpen(false); onOpenCustomer?.(cid); },
              onChangeCustomer: () => { setProfileOpen(false); onOpenPicker?.(); },
              onClose: () => setProfileOpen(false),
            }),
            h(CoachSuggestions, {
              items: suggestions,
              compact: hasMessages,
              disabled,
              onPick: item => void sendTurn({ overrideQuestion: item.question, suggestionId: item.id }),
            }),
            pasteOpen && h('div', { className: 'cx-paste-panel' },
              h('div', { className: 'line' },
                h('strong', { className: 'row' }, visIcon('file-description', 14), '粘贴聊天文本'),
                h('div', { className: 'row' },
                  h('small', { className: pLen > coachChatLimits.pasted ? 'red' : undefined }, pLen + '/' + coachChatLimits.pasted + ' 字'),
                  pasted && visButton('清空', () => setPasted(''), 'txt'),
                  visButton('收起', () => setPasteOpen(false), 'txt'))),
              h('textarea', {
                rows: 4,
                value: pasted,
                disabled,
                'aria-label': '粘贴聊天文本',
                placeholder: cid ? '粘贴尚未录入工作台的聊天记录作为本轮参考…' : '粘贴需要参考的对话或文字材料…',
                onChange: e => setPasted(e.target.value),
              })),
            notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
            h('form', {
              className: 'cx-composer',
              'aria-label': '向 AI 军师提问',
              noValidate: true,
              onSubmit: e => { e.preventDefault(); void sendTurn(); },
            },
            h('div', { className: 'cx-composer-top' },
              cid
                ? h(Fragment, null,
                  h('span', { className: 'cx-cust-chip' },
                    h('button', {
                      type: 'button',
                      className: 'cx-cust-main',
                      'aria-expanded': profileOpen,
                      'aria-controls': 'coach-profile-popover',
                      title: '点击展开客户画像与重点',
                      onClick: () => setProfileOpen(cur => !cur),
                    }, visIcon('user', 13), h('span', { className: 'cut' }, customerName), visIcon(profileOpen ? 'chevron-up' : 'chevron-down', 12)),
                    h('button', {
                      type: 'button',
                      className: 'cx-cust-remove',
                      'aria-label': '移除客户，开始新对话',
                      title: '移除客户（将开始新对话，改为仅查知识库）',
                      onClick: () => { setProfileOpen(false); onRemoveCustomer?.(); },
                    }, visIcon('x', 12))),
                  visButton('换客户', () => { setProfileOpen(false); onOpenPicker?.(); }, 'txt cx-cust-swap'))
                : h(Fragment, null,
                  visButton('选择客户', () => onOpenPicker?.(), 'cx-cust-pick-btn', 'plus', { 'aria-label': '选择提问客户' }),
                  h('small', { className: 'quiet' }, '未选客户 · 仅查知识库')),
              cid && contextBatches.length > 0 && h('span', { className: 'cx-att-chip' },
                visIcon('photo', 12),
                '复用截图 ' + contextBatches.length + ' 批',
                h('button', { type: 'button', 'aria-label': '移除历史截图', disabled, onClick: () => setContextBatches?.([]) }, '×')),
              cid && batches.map((batch, idx) => h('span', { key: batch.batchId, className: 'cx-att-chip' },
                visIcon('photo', 12),
                '截图 ' + batch.count + ' 条',
                h('button', { type: 'button', 'aria-label': '移除这批截图', disabled, onClick: () => setBatches?.(list => list.filter((_, at) => at !== idx)) }, '×'))),
              pasted.trim() && h('span', { className: 'cx-att-chip' },
                h('button', { type: 'button', onClick: () => setPasteOpen(true) }, '聊天文本 ' + pLen + ' 字'),
                h('button', { type: 'button', 'aria-label': '移除粘贴文本', disabled, onClick: () => setPasted('') }, '×'))),
            h('textarea', {
              ref: inputRef,
              className: 'cx-input',
              rows: 2,
              value: question,
              disabled,
              'aria-label': cid ? '向军师提问关于 ' + customerName : '向军师提问',
              placeholder: cid
                ? '问问怎么回复或推进「' + customerName + '」…（Enter 发送，Shift+Enter 换行，可直接粘贴截图）'
                : '输入产品、课程或话术问题…（Enter 发送，Shift+Enter 换行）',
              onChange: e => setQuestion(e.target.value),
              onCompositionStart: () => { composingRef.current = true; },
              onCompositionEnd: () => { composingRef.current = false; },
              onKeyDown: e => {
                if (coachIsEnterSend(e, composingRef.current)) {
                  e.preventDefault();
                  if (hasInput && !disabled) void sendTurn();
                }
              },
              onPaste: handlePaste,
            }),
            h('div', { className: 'cx-composer-foot' },
              h('div', { className: 'cx-attach-wrap', ref: attachWrapRef },
                h('button', {
                  type: 'button',
                  className: 'cx-attach-btn',
                  disabled,
                  'aria-haspopup': 'menu',
                  'aria-expanded': attachOpen,
                  onClick: () => setAttachOpen(cur => !cur),
                }, visIcon('paperclip', 14), '附件'),
                attachOpen && h('div', { className: 'cx-attach-menu', role: 'menu', 'aria-label': '添加材料' },
                  h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'cx-attach-item',
                    disabled: disabled || !cid || !canShot || typeof onAttachScreenshot !== 'function',
                    onClick: () => { setAttachOpen(false); onAttachScreenshot?.(); },
                  }, visIcon('photo', 14), h('span', null, '上传聊天截图'),
                    !cid ? h('small', null, '需先选客户') : !canShot && h('small', null, '当前不可用')),
                  h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'cx-attach-item',
                    disabled,
                    onClick: () => { setAttachOpen(false); setPasteOpen(true); },
                  }, visIcon('file-description', 14), h('span', null, '粘贴聊天文本')))),
              h('div', { className: 'cx-send-area' },
                qLen > 1500 && h('small', { className: qLen > coachChatLimits.question ? 'red' : 'quiet' }, qLen + '/' + coachChatLimits.question),
                running
                  ? visButton('停止', () => streamRef.current?.abort(), 'cx-send-btn', 'player-stop')
                  : visButton('发送', undefined, 'primary cx-send-btn', 'arrow-up', {
                    type: 'submit',
                    disabled: disabled || !hasInput || overLimit,
                    title: 'Enter 发送，Shift+Enter 换行',
                  })))),
            h('small', { className: 'cx-foot-hint' }, visIcon('lock', 12),
              cid ? '仅供内部参考，不会自动回复客户' : '仅查知识库，不读取客户资料'))));
    }
    // —— 聊天截图入档：选图 → 识别 → 逐条核对修改 → 保存到聊天记录 ——
    // 哪些客户值得上传由销售自己判断；AI 只负责识别，保存前每条都能改，谁说的识别不出来必须人工选。
    const pad2 = value => String(value).padStart(2, '0');
    // 上传前压缩、切长图用手机端的 image-compress.js 和 image-slice.js（构建时拼进来）。
    function shotLocalTime(iso) {
      const date = new Date(iso);
      if (!Number.isFinite(date.getTime())) return '';
      return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + 'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }
    function shotDraftRows(messages) {
      return (messages || []).map((message, index) => ({ key: index + ':' + (message.index ?? index),
        sourceIndex: message.sourceIndex ?? message.index, position: index, imageIndex: message.imageIndex,
        originalTime: message.occurredAt,
        direction: message.direction === 'incoming' || message.direction === 'outgoing' ? message.direction : '',
        content: message.content || '', time: shotLocalTime(message.occurredAt), timeText: message.timeText || '',
        estimated: message.timeEstimated === true }));
    }
    function shotPayload(rows, schema) {
      return rows.map(row => ({ content: row.content.trim(), direction: row.direction,
        occurredAt: row.time === shotLocalTime(row.originalTime) ? row.originalTime : new Date(row.time).toISOString(),
        ...(schema === 2 && { sourceIndex: row.sourceIndex }) }));
    }
    function shotMappingProblem(rows, draft) {
      if (draft?.confirmationSchema === 2) {
        const source = new Set(rows.map(row => row.sourceIndex));
        if (source.size !== rows.length || rows.some(row => !Number.isSafeInteger(row.sourceIndex) || row.sourceIndex < 0)) {
          return '原始消息行号缺失或重复，请重新识别后核对。';
        }
      } else if (draft?.multiImage && rows.some((row, index) => row.position !== index &&
        (!Number.isInteger(row.imageIndex) || row.imageIndex !== draft.messages[index]?.imageIndex))) {
        return '当前服务无法确认删行后的原图归属。请从末行删除，或分图上传。';
      }
      return '';
    }
    function shotProblem(rows, draft) {
      if (!rows.length) return '没有要保存的消息';
      if (rows.some(row => !row.direction)) return '还有消息没选是谁说的';
      if (rows.some(row => !row.content.trim())) return '有消息内容是空的，删掉或补上';
      if (rows.some(row => !Number.isFinite(new Date(row.time).getTime()))) return '有消息时间不对，请补上';
      return shotMappingProblem(rows, draft);
    }

    // 每张上传图片的小写 SHA-256，只给服务端做查重提示。算不出来就不传，不影响上传。
    async function shotRawHashes(files) {
      const subtle = typeof crypto !== 'undefined' ? crypto.subtle : null;
      if (!subtle) return null;
      const hashes = await Promise.all(files.map(async file => {
        try {
          const digest = new Uint8Array(await subtle.digest('SHA-256', await file.arrayBuffer()));
          return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
        } catch { return null; }
      }));
      return hashes.some(Boolean) ? hashes : null;
    }
    const shotIds = list => [...new Set((Array.isArray(list) ? list : []).filter(id => typeof id === 'string' && id))];
    // 上传回执：兼容旧的单个 pendingBatchId 和逐图查重的新字段。
    function shotReceipt(result) {
      const items = Array.isArray(result?.items) ? result.items : [];
      return {
        allReused: result?.status === 'all_reused',
        pendingBatchIds: shotIds([...shotIds(result?.pendingBatchIds), result?.pendingBatchId]),
        contextBatchIds: result?.coachReuseEligible === false ? [] : shotIds(result?.coachContextBatchIds),
        // 批次是别的上传留下的时，本次选的文件和它的图号对不上，不能拿来当原图。
        ownsBatch: id => !items.length || items.some(item => item?.pendingBatchId === id && item.dedupeState === 'new'),
        warnings: [
          items.some(item => item?.crossCustomerWarning === true) && '疑似其他客户聊天截图，请核对客户对象',
          items.some(item => item?.sameBinding === false) && '有截图是用另一个企微工作号上传的，请切换到该工作号查看',
        ].filter(Boolean),
      };
    }
    // 高风险说明：服务端给的中文原因直接显示，内部代码不展示。
    function shotRiskText(reasons) {
      const known = (Array.isArray(reasons) ? reasons : []).filter(text => typeof text === 'string' && /[一-鿿]/.test(text));
      return (known.join('；') || '这批截图可能不属于当前客户，或与已有记录冲突') + '。请逐条核对全部消息后再确认。';
    }
    // 只有没有任何风险提示、每条消息都识别完整的批次，才能不展开直接确认。
    const shotQuickOk = (rows, draft) => draft.highRisk !== true && !draft.mismatchWarning && !draft.alreadyUploaded &&
      !draft.warnings?.length && !rows.some(row => row.estimated) && !shotProblem(rows, draft);

    // 核对气泡用纯文本可编辑区；不受控，避免每次输入回写文字导致光标跳动。
    let shotEditMode = '';
    function shotEditable() {
      if (shotEditMode) return shotEditMode;
      try {
        const probe = document.createElement('div');
        probe.contentEditable = 'plaintext-only';
        shotEditMode = probe.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true';
      } catch { shotEditMode = 'true'; }
      return shotEditMode;
    }
    function ShotBubble({ value, disabled, onChange, onFocus }) {
      const node = useRef(null);
      useEffect(() => {
        const el = node.current;
        if (el && el.innerText.replace(/\n$/, '') !== value) el.textContent = value;
      }, [value]);
      return h('div', { ref: node, className: 'sales-shot-bubble', role: 'textbox', 'aria-multiline': true, 'aria-label': '消息内容',
        contentEditable: disabled ? 'false' : shotEditable(), suppressContentEditableWarning: true, onFocus,
        onPaste: event => {
          const text = event.clipboardData?.getData('text/plain');
          if (text === undefined) return;
          event.preventDefault();
          document.execCommand('insertText', false, text);
        },
        onInput: event => onChange(event.currentTarget.innerText.replace(/\n$/, '').slice(0, 2000)) });
    }
    function shotTimeLabel(row) {
      const clock = row.time ? row.time.slice(11, 16) : '';
      if (row.estimated) return clock + '（按前条推算，请核对）';
      return row.timeText || (row.time ? row.time.slice(5, 10).replace('-', '/') + ' ' + clock : '时间待补');
    }

    // —— 截图后台识别：本人名下识别中、待核对的批次。切客户、刷新都从服务端恢复 ——
    // 有识别中的批次每 3 秒查一次，否则 30 秒；页面在后台时 60 秒。会话不能查（非企微销售）就停，等下次上传再查。
    const shotJobs = (() => {
      let items = [], timer = 0, inflight = null, blocked = false, want = '', started = false;
      let changed = false;
      const listeners = new Set();
      const originals = new Map(), warnings = new Map();
      const hidden = () => typeof document !== 'undefined' && document.hidden;
      // 测试环境可能没有计时器，没有就只在上传、放弃时手动刷新。
      const later = (fn, ms) => typeof setTimeout === 'function' ? setTimeout(fn, ms) : 0;
      const cancelTimer = id => { if (id && typeof clearTimeout === 'function') clearTimeout(id); };
      function schedule() {
        cancelTimer(timer);
        if (!started || !listeners.size || blocked) return;
        const delay = hidden() ? 60000 : items.some(item => item.status === 'recognizing') ? 3000 : 30000;
        timer = later(() => void refresh(), delay);
      }
      function refresh() {
        cancelTimer(timer);
        if (inflight) return inflight;
        changed = false;
        inflight = v2Request('/screenshot-jobs', { timeoutMs: 15000 }).then(data => {
          if (changed) return;
          blocked = false;
          items = Array.isArray(data?.items) ? data.items : [];
          const live = new Set(items.map(item => item.pendingBatchId));
          for (const map of [originals, warnings]) for (const id of map.keys()) if (!live.has(id)) map.delete(id);
          for (const listener of listeners) listener(items);
        }, error => { if (!changed && [401, 403].includes(error?.status)) blocked = true; })
          .finally(() => { inflight = null; if (changed) return refresh(); schedule(); });
        return inflight;
      }
      return {
        items: () => items,
        subscribe(listener) {
          listeners.add(listener);
          listener(items);
          return () => { listeners.delete(listener); if (!listeners.size) cancelTimer(timer); };
        },
        // 顶栏入口挂载、或刚提交了后台识别时才开始轮询；只渲染单个客户时不额外请求。
        start() { if (!started) { started = true; void refresh(); } },
        // 上传或放弃后立即刷新；被会话拦下过的也重新试一次。
        kick(submitted = false) {
          if (submitted) started = true;
          if (!started) return Promise.resolve();
          blocked = false; changed = Boolean(inflight);
          return refresh();
        },
        originals, warnings,
        // 从任务入口点进来的批次：打开该客户后直接弹出核对。
        want(id) { if (id !== undefined) want = id; return want; },
      };
    })();
    function useShotJobs() {
      const [items, setItems] = useState(shotJobs.items());
      useEffect(() => shotJobs.subscribe(setItems), []);
      return items;
    }
    const shotPhaseText = { queued: '排队中', running: '识别中', retrying: '识别出错，稍后自动重试' };
    // 识别中的批次说明：排队中、已识别 3/7 段、出错重试。progress 按实际识别的段数计，没切的图算 1 段。
    function shotProgressText(item) {
      const total = item?.progress?.total || 0, done = Math.min(total, item?.progress?.completed || 0);
      if (item?.phase === 'retrying') return shotPhaseText.retrying + (total > 1 ? '（已识别 ' + done + '/' + total + ' 段）' : '');
      if (item?.phase === 'running' && total > 1) return '已识别 ' + done + '/' + total + ' 段';
      return shotPhaseText[item?.phase] || '识别中';
    }
    // 顶栏入口：本人所有识别中、待核对的截图，点一条直接打开该客户的核对。
    function ShotJobsTray({ onOpen }) {
      const items = useShotJobs();
      const [open, setOpen] = useState(false);
      useEffect(() => { shotJobs.start(); }, []);
      if (!items.length) return null;
      const running = items.filter(item => item.status === 'recognizing').length;
      const ready = items.length - running;
      const label = [running && '识别中 ' + running, ready && '待核对 ' + ready].filter(Boolean).join(' · ');
      return h(Fragment, null,
        visButton(h(Fragment, null, visIcon('photo'), h('span', null, '截图 ' + label)),
          () => setOpen(true), 'plain v-shot-tray' + (ready ? ' ready' : ''), null, { 'aria-label': '截图识别：' + label }),
        open && h(Modal, { title: '截图识别', onClose: () => setOpen(false) },
          h('div', { className: 'line' }, h('h2', null, '截图识别'), h(CloseButton, { onClose: () => setOpen(false) })),
          caption('识别在后台进行，可以先处理别的客户。识别好的批次保留 24 小时，过期未核对会自动放弃。', { className: 'sales-muted' }),
          h('ul', { className: 'v-shot-jobs' }, ...items.map(item => h('li', { key: item.pendingBatchId },
            h('button', { type: 'button', disabled: item.sameBinding === false,
              title: item.sameBinding === false ? '这批截图是用另一个企微号上传的，请切换到该企微号后核对' : undefined,
              onClick: () => { setOpen(false); onOpen?.(item); } },
              h('b', { className: 'cut' }, item.customerName || '客户'),
              h('span', { className: 'push ' + (item.status === 'recognizing' ? 'muted' : 'orange') },
                item.status === 'recognizing' ? shotProgressText(item) : '待核对')))))));
    }

    function ScreenshotImport({ lead, onSaved, compact = false, triggerUploadRef = null, quickShotPicker, shotDrafts, embedded = false, hideTrigger = false, onReviewChange, onReuse, onEvidenceRevoked }) {
      const localPicker = useRef(null);
      const picker = quickShotPicker || localPicker;
      const scope = useRef(null);
      const pending = useRef(false);
      const [busy, setBusy] = useState('');
      const [draft, setDraft] = useState(null);
      const [rows, setRows] = useState([]);
      const [notice, setNotice] = useState(null);
      const [reviewOpen, setReviewOpen] = useState(false);
      const [selected, setSelected] = useState('');
      const [timing, setTiming] = useState('');
      // 正在对照的原图序号；null 表示没打开原图面板。
      const [original, setOriginal] = useState(null);
      // 后台识别：这位客户在本企微号下识别中、待核对的批次；识别失败的批次单独提示。
      const jobs = useShotJobs();
      const mine = jobs.filter(item => item.customerId === lead.id && item.sameBinding !== false);
      const running = mine.find(item => item.status === 'recognizing');
      const ready = mine.find(item => item.status === 'pending_confirmation');
      const live = useRef({});
      live.current = { running, ready };
      const loaded = useRef('');
      const watching = useRef('');
      const [failed, setFailed] = useState(null);
      // 军师页的低风险批次先给摘要，一键确认；展开后逐条核对。
      const [expanded, setExpanded] = useState(false);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        const saved = shotDrafts?.current?.get(lead.id);
        const restore = saved && (!saved.draft.expiresAt || Date.parse(saved.draft.expiresAt) > Date.now());
        if (!restore) shotDrafts?.current?.delete(lead.id);
        pending.current = !!restore;
        loaded.current = ''; watching.current = ''; setFailed(null);
        setBusy(''); setDraft(restore ? saved.draft : null); setRows(restore ? saved.rows : []); setNotice(null); setReviewOpen(false); setOriginal(null); setExpanded(false);
        const target = files => { if (!controller.signal.aborted) return upload(files); };
        if (triggerUploadRef) triggerUploadRef.current = target;
        return () => {
          controller.abort();
          if (triggerUploadRef?.current === target) triggerUploadRef.current = null;
        };
      }, [lead.id, triggerUploadRef, shotDrafts]);
      useEffect(() => {
        if (draft?.targetId === lead.id && pending.current) shotDrafts?.current?.set(lead.id, { draft, rows });
      }, [draft, rows, lead.id, shotDrafts]);
      useEffect(() => {
        onReviewChange?.(draft?.targetId === lead.id);
      }, [draft, lead.id, onReviewChange]);
      const path = '/customers/' + encodeURIComponent(lead.id) + '/screenshots';
      // 识别好了：载入待核对内容，出现「继续核对截图」；从顶栏入口点进来的直接打开核对。
      useEffect(() => {
        if (!ready || busy) return;
        const wanted = shotJobs.want() === ready.pendingBatchId;
        if (draft?.pendingBatchId === ready.pendingBatchId) {
          if (wanted && embedded) { shotJobs.want(''); setReviewOpen(true); }
          return;
        }
        if (draft || loaded.current === ready.pendingBatchId) return;
        loaded.current = ready.pendingBatchId;
        setNotice(cur => cur?.submitted ? null : cur);
        void loadPending(ready.pendingBatchId, wanted);
      }, [ready?.pendingBatchId, draft?.pendingBatchId, busy]);
      // 识别中的批次从列表里消失又没有变成待核对：多半是识别失败，查一次原因。
      useEffect(() => {
        const id = running?.pendingBatchId;
        if (id) { watching.current = id; return; }
        const gone = watching.current;
        watching.current = '';
        if (gone && !ready) void loadPending(gone, false);
      }, [running?.pendingBatchId, ready?.pendingBatchId]);

      async function loadPending(id, open, { silent = false } = {}) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted) return;
        try {
          const data = await v2Request(path + '/pending', { signal, timeoutMs: 20000 });
          if (signal.aborted) return;
          const item = (data?.items || []).find(entry => entry.pendingBatchId === id);
          if (!item) {
            if (!silent) setNotice(cur => cur?.submitted ? null : cur);
            return;
          }
          if (item.status === 'failed') {
            setNotice(null);
            return setFailed(item);
          }
          if (item.status !== 'pending_confirmation' || !Array.isArray(item.messages) || pending.current) return;
          const files = shotJobs.originals.get(id);
          const next = { ...item, targetId: lead.id, warnings: shotJobs.warnings.get(id), ...screenshotDraftImages(item, files) };
          const nextRows = shotDraftRows(item.messages);
          pending.current = true;
          shotDrafts?.current?.set(lead.id, { draft: next, rows: nextRows });
          setFailed(null);
          setDraft(next); setRows(nextRows); setOriginal(null); setExpanded(false);
          if (open) shotJobs.want('');
          if (embedded) setReviewOpen(open);
          setNotice({ text: '截图识别好了，请逐条核对，改好后保存。' });
        } catch (error) {
          if (!signal.aborted && !silent) setNotice({ error: true, text: error.message });
        }
      }
      // 取消识别中的批次，或清掉识别失败的批次。
      async function drop(id, text) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted || !id) return;
        setFailed(null);
        setNotice(text ? { text } : null);
        await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal }).catch(() => undefined);
        if (!signal.aborted) void shotJobs.kick();
      }

      async function upload(files) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted) return;
        if (pending.current) return setNotice({ error: true, text: '本批截图还在处理，请先核对保存或放弃，再添加新截图。' });
        const { running: busyJob, ready: readyJob } = live.current;
        if (busyJob || readyJob) return setNotice({ error: true,
          text: '这位客户还有一批截图' + (busyJob ? '在识别' : '待核对') + '，处理完再传新的。' });
        if (files.length > pcShotLimits.count) return setNotice({ error: true, text: pcShotError(files) });
        pending.current = true;
        setFailed(null);
        setBusy('reading');
        setNotice({ text: '正在识别截图，大约需要半分钟…' });
        try {
          // 先在本机压缩再校验大小：原图超限但压缩后够小的也能传。
          const ready = await compressScreenshots(files);
          if (signal.aborted) return;
          const problem = pcShotError(ready);
          if (problem) { pending.current = false; setNotice({ error: true, text: problem }); return; }
          // 长截图切成几段并行识别，原图照常上传留作证据；切不了就只传原图。
          const slices = await sliceScreenshots(ready);
          if (signal.aborted) return;
          const body = new FormData();
          for (const file of ready) body.append('images', file, file.name || 'screenshot.png');
          for (const { file, image, part, parts, top, height } of slices) {
            body.append(['segment', image, part, parts, top, height].join('.'), file, file.name);
          }
          const hashes = await shotRawHashes(ready);
          if (signal.aborted) return;
          if (hashes) body.append('rawHashes', JSON.stringify(hashes));
          const result = await v2Request(path + '?async=1', { method: 'POST', body, signal, timeoutMs: 90000 });
          if (signal.aborted) return;
          const receipt = shotReceipt(result);
          const say = text => setNotice({ text: [text, ...receipt.warnings].join('。') + '。', error: receipt.warnings.length > 0 });
          if (receipt.contextBatchIds.length) onReuse?.(receipt.contextBatchIds);
          if (receipt.warnings.length) for (const id of receipt.pendingBatchIds) shotJobs.warnings.set(id, receipt.warnings);
          // 全部图片都是已核对过的：不再识别，历史批次已附入下一轮军师。
          if (receipt.allReused) {
            pending.current = false;
            say('已复用历史已核对截图（无需重复识别）');
            return true;
          }
          // 后台识别：服务端收下就返回，识别好了再从任务列表载入核对内容。
          if (result?.status === 'recognizing' && receipt.pendingBatchIds.length) {
            pending.current = false;
            if (embedded) for (const id of receipt.pendingBatchIds) if (receipt.ownsBatch(id)) shotJobs.originals.set(id, ready);
            setNotice({
              text: ['已提交识别，可以先处理别的客户，识别好了会提醒你核对', ...receipt.warnings].join('。') + '。',
              error: receipt.warnings.length > 0,
              submitted: true,
            });
            void shotJobs.kick(true).then(() => {
              if (signal.aborted) return;
              const liveMine = shotJobs.items().filter(item => item.customerId === lead.id && item.sameBinding !== false);
              if (!liveMine.some(item => receipt.pendingBatchIds.includes(item.pendingBatchId))) {
                void loadPending(receipt.pendingBatchIds[0], false, { silent: true });
              }
            });
            return true;
          }
          // 没有新图、只有以前上传后还没核对的批次：直接载入第一批，其余的随任务列表依次出现。
          if (receipt.pendingBatchIds.length && !Array.isArray(result.messages)) {
            pending.current = false;
            loaded.current = receipt.pendingBatchIds[0];
            say('这些截图已在待核对批次里，请先核对');
            void shotJobs.kick(true);
            await loadPending(receipt.pendingBatchIds[0], true);
            return true;
          }
          if (!result?.pendingBatchId || !Array.isArray(result.messages)) throw new Error('无法读取截图批次，请重新识别。');
          setExpanded(false);
          const draft = { ...result, warnings: receipt.warnings, multiImage: files.length > 1, targetId: lead.id, ...(embedded && { originals: files }) };
          const rows = shotDraftRows(result.messages);
          shotDrafts?.current?.set(lead.id, { draft, rows });
          setDraft(draft); setRows(rows); setOriginal(null);
          if (embedded) setReviewOpen(true);
          setNotice({ text: '识别好了，请逐条核对，改好后保存。' });
          return true;
        } catch (error) {
          if (!signal.aborted) { pending.current = false; setNotice({ error: true, text: error.message }); }
        } finally {
          if (!signal.aborted) setBusy('');
        }
      }
      async function save() {
        const signal = scope.current.signal;
        if (signal.aborted || busy || draft?.targetId !== lead.id) return;
        const problem = shotProblem(rows, draft);
        if (problem) return setNotice({ error: true, text: problem });
        const highRisk = draft.highRisk === true;
        if (highRisk && !draft.riskChecked) return setNotice({ error: true, text: '请逐条核对消息，并勾选确认后再保存。' });
        const schema = highRisk ? 2 : draft.confirmationSchema;
        setBusy('saving');
        try {
          const result = await v2Request(path + '/confirm', { method: 'POST', signal,
            json: { pendingBatchId: draft.pendingBatchId, ...(schema === 2 && { confirmationSchema: 2 }),
              ...(rows.some(row=>row.insertDraft) && {includeAnchors:true}),
              messages: shotPayload(rows, schema), ...(draft.painPoint && { painPoint: true }),
              ...(highRisk && { highRiskConfirmed: true, riskVersion: draft.riskVersion }) } });
          if (signal.aborted) return;
          await finishDraftCalls(rows,result,{request:v2Request,id:lead.id,signal});
          if(signal.aborted)return;
          pending.current = false;
          setDraft(null); setRows([]);
          shotDrafts?.current?.delete(lead.id);
          const dedupTotal = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
          const skipped = dedupTotal ? '，重复的 ' + dedupTotal + ' 条已跳过' : '';
          const pain = draft.painPoint ? '，已记挖出痛点' : '';
          setNotice(compact && onSaved ? null : { text: '已保存 ' + (result.insertedCount || 0) + ' 条到聊天记录' + skipped + pain + '。' });
          onSaved?.(draft.painPoint ? { ...result, painPointRecorded: true } : result);
          void shotJobs.kick();
        } catch (error) {
          if (signal.aborted) return;
          if (error.code === 'EVIDENCE_REVOKED') return dropRevoked(draft.pendingBatchId);
          if (['HIGH_RISK_REVIEW_REQUIRED', 'DIRECTION_REQUIRED'].includes(error.code)) { setExpanded(true); if (embedded) setReviewOpen(true); }
          setNotice({ error: true, text: error.code === 'ALREADY_RESOLVED' ? '本批已处理，请刷新聊天记录核对结果。' : error.message });
          if (error.code === 'HIGH_RISK_REVIEW_REQUIRED') await reloadRisk(draft, signal);
        } finally {
          if (!signal.aborted) setBusy('');
        }
      }
      // 证据已撤回：本批草稿和附给军师的批次一起清掉。
      function dropRevoked(id) {
        pending.current = false;
        loaded.current = id;
        shotDrafts?.current?.delete(lead.id);
        setDraft(null); setRows([]); setReviewOpen(false); setExpanded(false);
        setNotice({ error: true, text: '这批截图的证据已撤回，已清理本批，请重新上传。' });
        onEvidenceRevoked?.(id);
        void shotJobs.kick();
      }
      // 风险版本变化后重新拉取本批。消息没变时保留已做的修改，变了就按最新内容重新核对。
      async function reloadRisk(old, signal) {
        try {
          const data = await v2Request(path + '/pending', { signal, timeoutMs: 20000 });
          if (signal.aborted) return;
          const item = (data?.items || []).find(entry => entry.pendingBatchId === old.pendingBatchId);
          if (!item || !Array.isArray(item.messages)) return setNotice({ error: true, text: '本批状态已变化，请刷新后重新核对。' });
          const same = JSON.stringify(item.messages) === JSON.stringify(old.messages);
          setDraft(current => current && { ...current, highRisk: true, riskChecked: false, riskVersion: item.riskVersion,
            riskReasons: item.riskReasons, messages: item.messages });
          if (!same) setRows(shotDraftRows(item.messages));
        } catch (error) {
          if (!signal.aborted) setNotice({ error: true, text: '最新批次读取失败，请重试。' + error.message });
        }
      }
      async function discard() {
        const id = draft?.pendingBatchId;
        shotDrafts?.current?.delete(lead.id);
        pending.current = false;
        setDraft(null); setRows([]); setNotice({ text: '已放弃这批截图。' });
        if (id) await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal: scope.current.signal }).catch(() => undefined);
        if (id) void shotJobs.kick();
      }
      const change = (key, patch) => setRows(list => list.map(row => row.key === key ? { ...row, ...patch } : row));
      const remove = key => {
        const next = rows.filter(item => item.key !== key);
        const problem = shotMappingProblem(next, draft);
        if (problem) return setNotice({ error: true, text: problem });
        setRows(next);
        setNotice(null);
      };

      if (!draft || draft.targetId !== lead.id) {
        if (embedded && running) return h('div', { className: 'minor v-review-hint v-shot-running', role: 'status' },
          h('span', null, '截图' + shotProgressText(running) + '，可以先处理别的客户'),
          quietButton('取消', { onClick: () => void drop(running.pendingBatchId, '已取消这批截图识别。') }),
          notice?.error && h('span', { role: 'alert', style: { flexBasis: '100%', color: 'var(--red)' } }, notice.text));
        if (embedded && failed) return h('div', { className: 'minor v-review-hint', role: 'alert', 'data-error': true },
          h('span', null, '截图识别没有成功：' + (v2Messages[failed.code] || '请换清晰的截图重新上传。').replace(/[。.]$/, '') + '。'),
          quietButton('知道了', { onClick: () => void drop(failed.pendingBatchId, '') }));
        if (embedded) return notice?.text && caption(notice.text, { role: notice.error ? 'alert' : 'status',
          className: 'minor v-review-hint', 'data-error': notice.error });
        if (compact) {
          const showNotice = Boolean(notice?.text) && !(hideTrigger && failed) && !(hideTrigger && running && notice?.submitted && !notice?.error);
          return h(Fragment, null,
            h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
              onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
            !hideTrigger && button(busy === 'reading' ? '正在识别…' : '上传聊天截图', {
              className: 'sales-button', disabled: Boolean(busy), onClick: () => picker.current?.click(),
            }),
            hideTrigger && running && h('div', { className: 'minor v-review-hint v-shot-running', role: 'status' },
              h('span', null, '截图' + shotProgressText(running) + '，可先继续提问'),
              quietButton('取消', { onClick: () => void drop(running.pendingBatchId, '已取消这批截图识别。') })),
            hideTrigger && failed && h('div', { className: 'minor v-review-hint', role: 'alert', 'data-error': true },
              h('span', null, '截图识别没有成功：' + (v2Messages[failed.code] || '请换清晰的截图重新上传。').replace(/[。.]$/, '') + '。'),
              quietButton('知道了', { onClick: () => void drop(failed.pendingBatchId, '') })),
            showNotice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error, style: { flexBasis: '100%' } }));
        }
        return h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '上传聊天截图' },
          h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
            onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
          h('div', { className: 'sales-actions' },
            button(busy === 'reading' ? '正在识别…' : '上传聊天截图', { className: 'sales-button sales-primary', disabled: Boolean(busy), onClick: () => picker.current?.click() }),
            caption('最多 9 张，压缩后每张不超过 10 MB，合计不超过 30 MB。识别后先核对再保存。')),
          notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }));
      }

      if (compact && !embedded && !expanded && shotQuickOk(rows, draft)) return h('section', { className: 'sales-soft-card', 'aria-label': '截图识别结果' },
        h('strong', null, '识别到 ' + rows.length + ' 条消息，确认属于「' + (draft.customerName || lead.name) + '」？'),
        ...rows.slice(0, 3).map(row => h('small', { key: row.key, className: 'sales-muted' },
          (row.direction === 'incoming' ? '客户：' : '我方：') + row.content.slice(0, 60))),
        rows.length > 3 && h('small', { className: 'sales-muted' }, '还有 ' + (rows.length - 3) + ' 条，可展开查看'),
        notice?.error && caption(notice.text, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '确认入档', { className: 'sales-button sales-primary', disabled: Boolean(busy), onClick: () => void save() }),
          quietButton('展开核对', { disabled: Boolean(busy), onClick: () => setExpanded(true) }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() })));

      const unknown = rows.filter(row => !row.direction).length;
      const locked = busy === 'saving';
      const calls = rows.filter(row => screenshotCall(row.content));
      const batch = files => batchCalls({rows,files,signal:scope.current.signal,stage:(row,callDraft)=>change(row.key,{callDraft})});
      function attach(row,files) {
        if (locked) return;
        if (files?.length > 1) return batch(files);
        openCallEditor({request:v2Request,id:lead.id,signal:scope.current.signal,slot:callDraftSlot(row),files,
          context:[rows[rows.indexOf(row)-1]?.content,rows[rows.indexOf(row)+1]?.content].filter(Boolean).map(t=>t.slice(0,80)).join(' / '),
          staged:row.callDraft,stage:callDraft=>change(row.key,{callDraft})});
      }
      const originals = embedded && Array.isArray(draft.originals) ? draft.originals : [];
      const viewing = Number.isInteger(original) && original >= 0 && original < originals.length ? original : null;
      // 点别的消息时收起上一条的改时间框。
      const select = key => { setSelected(key); if (timing !== key) setTiming(''); };
      // 微信式左右气泡：客户在左，我方在右；时间相同的连续消息只显示一次时间条。
      function shotBubbleRows() {
        const items = [];
        let lastTime = null;
        for (const row of rows) {
          if (row.time !== lastTime || row.estimated) {
            items.push(h('li', { key: 'time:' + row.key, className: 'sales-shot-time', 'data-estimated': row.estimated || undefined },
              h('button', { type: 'button', disabled: locked, 'aria-label': '修改时间：' + shotTimeLabel(row),
                onClick: () => { setSelected(row.key); setTiming(row.key); } }, shotTimeLabel(row))));
          }
          lastTime = row.time;
          const side = row.direction === 'incoming' ? 'in' : row.direction === 'outgoing' ? 'out' : 'unknown';
          const flip = side === 'in' ? 'outgoing' : 'incoming';
          const swap = () => { change(row.key, { direction: flip }); setSelected(row.key); };
          items.push(h('li', { key: row.key, className: 'sales-shot-row', 'data-side': side,
            'data-selected': selected === row.key || undefined, onClick: () => select(row.key) },
            side !== 'unknown' && h('button', { type: 'button', className: 'sales-shot-avatar', disabled: locked,
              'aria-label': '换成' + (side === 'in' ? '我方' : '客户') + '说的', onClick: swap }, side === 'in' ? '客' : '我'),
            h('div', { className: 'sales-shot-body' },
              h('div', { className: 'sales-shot-meta' },
                side === 'unknown' && h('small', { 'data-warn': true }, '没认出是谁说的'),
                draft.multiImage && (Number.isInteger(row.imageIndex) && originals[row.imageIndex]
                  // 点「图 N」直接在左侧打开这条消息所在的原图。
                  ? h('button', { type: 'button', className: 'sales-shot-imgtag', 'data-on': viewing === row.imageIndex || undefined,
                    title: '对照原图 ' + (row.imageIndex + 1), onClick: event => {
                      // 打开原图后列表变窄、行会重排，让刚点的这条留在视野里。
                      const item = event.currentTarget.closest('li');
                      setOriginal(row.imageIndex);
                      requestAnimationFrame(() => item?.scrollIntoView?.({ block: 'nearest' }));
                    } }, '图 ' + (row.imageIndex + 1))
                  : h('small', null, Number.isInteger(row.imageIndex) ? '图 ' + (row.imageIndex + 1) : '原图待核对'))),
              h(ShotBubble, { value: row.content, disabled: locked, onFocus: () => select(row.key),
                onChange: content => change(row.key, { content,callDraft:null }) }),
              screenshotCall(row.content) && h('button',{type:'button',disabled:locked,className:'call-drop',
                onClick:()=>attach(row),onDragOver:e=>{e.preventDefault();e.stopPropagation();},
                onDrop:e=>{e.preventDefault();e.stopPropagation();attach(row,[...e.dataTransfer.files]);}},
                row.callDraft?.label || '补录音 · 拖到这里或点击添加'),
              side === 'unknown' && h('div', { className: 'sales-shot-pick' },
                button('← 客户说的', { disabled: locked, onClick: () => change(row.key, { direction: 'incoming' }) }),
                button('我方说的 →', { disabled: locked, 'data-side': 'out', onClick: () => change(row.key, { direction: 'outgoing' }) })),
              row.insertDraft && h('small',null,(row.insertDraft.input.side==='before'?'之前':'之后')+'插入 · '+row.insertDraft.label),
              selected === row.key && h('div', { className: 'sales-shot-tools' },
                button('插入通话',{disabled:locked,onClick:event=>{
                  event.stopPropagation();
                  openCallEditor({request:v2Request,id:lead.id,signal:scope.current.signal,
                    anchor:{...row,occurredAt:callDraftSlot(row).at},staged:row.insertDraft,context:row.content.slice(0,80),
                    stage:insertDraft=>change(row.key,{insertDraft})});
                }}),
                side !== 'unknown' && button('⇄ 换到' + (side === 'in' ? '我方' : '客户'), { disabled: locked, onClick: swap }),
                button('改时间', { disabled: locked, onClick: event => { event.stopPropagation(); setTiming(timing === row.key ? '' : row.key); } }),
                button('删除', { disabled: locked, 'data-danger': true, onClick: event => { event.stopPropagation(); remove(row.key); } })),
              timing === row.key && h('input', { type: 'datetime-local', className: 'sales-shot-time-input', value: row.time,
                'aria-label': '时间', disabled: locked, onChange: event => change(row.key, { time: event.target.value, estimated: false }) }))));
        }
        return items;
      }
      if (embedded && !reviewOpen) return h('button', { className: 'v-review-hint', type: 'button', onClick: () => setReviewOpen(true) },
        '继续核对截图 · ' + rows.length + ' 条待确认');
      // 打开原图后左右对照：左边原图（长截图按宽度铺满、上下滚动），右边逐条核对。
      const editor = h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '核对截图识别结果',
        'data-split': viewing !== null || undefined },
        h('h3', { className: 'sales-card-title' }, (embedded ? lead.name + ' · ' : '') + '核对识别结果 · ' + rows.length + ' 条'),
        viewing !== null && h(VisualShotOriginals, { customerId:lead.id, files: originals, duplicate: draft.duplicateImages, index: viewing,
          onPick: setOriginal, onClose: () => setOriginal(null) }),
        h('div', { className: 'sales-shot-main' },
        originals.length > 0 && viewing === null && h('div', { className: 'sales-shot-originals' },
          ...originals.map((file, i) => h('button', { type: 'button', key: i, title: file?.name, disabled: !file, onClick: () => setOriginal(i) },
            '查看原图' + (originals.length > 1 ? ' ' + (i + 1) : '') + (draft.duplicateImages?.includes(i) ? ' · 重复' : '')))),
        ...(draft.warnings || []).map(text => caption(text + '。', { key: text, role: 'alert', className: 'sales-feedback', 'data-error': true })),
        draft.highRisk === true && caption(shotRiskText(draft.riskReasons), { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        draft.mismatchWarning && caption((mismatchText[draft.mismatchReason] || '截图和当前客户需要确认') +
          '。截图聊天对象：' + (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || lead.name) + '。确认是这位再保存。',
          { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        Array.isArray(draft.duplicateImages) && draft.duplicateImages.length > 0 && caption('本批有 ' + draft.duplicateImages.length + ' 张重复截图，已自动跳过识别。', { className: 'sales-muted' }),
        draft.alreadyUploaded && caption('提示：部分截图之前已上传入档，确认时重复消息将自动跳过。', { className: 'sales-warning' }),
        h('div', { className: 'sales-shot-legend' },
          h('span', null, h('i', { className: 'sales-shot-key' }), '客户', h('i', { className: 'sales-shot-key out' }), '我方'),
          h('span', null, '点气泡改文字 · 点头像换边')),
        calls.length > 0 && h('div',{className:'sales-actions'},
          h('small',null,'识别到 '+calls.length+' 次通话 · 可先入档，稍后补录'),
          quietButton('定位下一条',{disabled:locked,onClick:e=>{
            const index = calls.findIndex(r=>r.key===selected);
            const next = (index+1)%calls.length;
            select(calls[next].key);
            e.currentTarget.closest('.sales-shot-main')?.querySelectorAll('.call-drop')[next]?.scrollIntoView({block:'center'});
          }}),
          quietButton('批量添加录音',{disabled:locked,onClick:()=>batch()})),
        h('ol', { className: 'sales-shot-rows' }, ...shotBubbleRows()),
        unknown > 0 && caption('有 ' + unknown + ' 条没认出是谁说的，请点「客户说的」或「我方说的」。', { className: 'sales-warning' }),
        // 勾选后随确认一起记一次「挖出痛点」，计入当天有效沟通；只传截图不计。
        h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' } },
          h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.painPoint), disabled: busy === 'saving',
            onChange: event => { const checked = event.target.checked; setDraft(current => current && { ...current, painPoint: checked }); } }),
          '这批聊天里挖出了客户痛点'),
        draft.highRisk === true && h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--ink)', cursor: 'pointer' } },
          h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.riskChecked), disabled: busy === 'saving',
            onChange: event => { const checked = event.target.checked; setDraft(current => current && { ...current, riskChecked: checked }); } }),
          '我已逐条核对全部消息，确认属于当前客户'),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '保存到聊天记录', { className: 'sales-button sales-primary', disabled: Boolean(busy) || !rows.length || (draft.highRisk === true && !draft.riskChecked), onClick: () => void save() }),
          embedded && quietButton('稍后核对', { disabled: Boolean(busy), onClick: () => setReviewOpen(false) }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() }))));
      return embedded ? h(Modal, { title: '核对截图识别结果', variant: viewing !== null ? 'shot-review-split' : 'shot-review',
        onClose: () => { if (!busy) setReviewOpen(false); } }, editor) : editor;
    }
    // The team uses the same authenticated m-api as H5. The queue is per actor,
    // never reconstructed from a (possibly filtered or read-only) page of customers.
    const planBuckets = {
      active: '我的待办', late: '超时待核', soon: '近 60 分钟', later: '今天稍后', free: '未定时',
      review: '建议待确认', retry: '待定下一步', future: '未来安排', hold: '已暂停', done: '今日完成', conflict: '时间冲突',
    };
    const planTypes = { call: '回电', paper: '发资料', message: '文字跟进', check: '内部核对' };
    const planTone = { late: 'red', soon: 'blue', review: 'purple', retry: 'orange', free: 'orange', done: 'green' };
    const planRestrictions = { stop: '客户已限制主动联系', wait: '等待客户主动联系', text: '仅文字沟通，不安排电话', closed: '该客户已结案或暂不跟进' };
    const planResults = { miss: '未接通', partial: '接通未谈完', talked: '已完成沟通', sent: '已发', checked: '已核对' };

    function planEndpoint(filters) {
      const query = new URLSearchParams({ bucket: filters.bucket, limit: '20' });
      for (const key of ['q', 'kind', 'cursor', 'time', 'wecomAccount']) if (filters[key]) query.set(key, filters[key]);
      return '/customers/followups?' + query;
    }
    function planTime(item, serverNow) {
      const day = item.day && crmDateOk(item.day) ? crmDue(item.day, serverNow || Date.now()) : '日期待定';
      if (!item.day && !item.start) return '未定时';
      return day + (item.start ? ' ' + item.start + (item.end ? '–' + item.end : '') : ' · 未定时');
    }
    function planDisabled(item, restriction) {
      return !!(item?.holdCode && item.holdCode !== 'manual') ||
        !!(restriction && (restriction !== 'text' || item?.kind === 'call'));
    }

    // Only active views poll. Abort older reads *before* changing the filters
    // or writing, so late replies cannot restore an obsolete version.
    function usePlanRead(path, revision, suspend = false) {
      const [display, setDisplay] = useState({});
      const [tick, setTick] = useState(0);
      const refresh = () => setTick(n => n + 1);
      useEffect(() => {
        if (suspend) return;
        let dead = false, current, timer;
        const delay = data => {
          const until = Date.parse(data?.nextChangeAt) - Date.parse(data?.serverNow);
          return Number.isFinite(until) && until > 0 ? Math.min(30000, Math.max(1200, until + 250)) : 30000;
        };
        const schedule = ms => { clearTimeout(timer); timer = setTimeout(read, ms); timer?.unref?.(); };
        const doc = typeof document === 'undefined' ? null : document;
        const nav = typeof navigator === 'undefined' ? null : navigator;
        async function read() {
          if (dead || doc?.hidden || current) return;
          if (nav?.onLine === false) { offline(); return; }
          const req = current = new AbortController();
          // Keep the last successful snapshot while a slow poll is outstanding.
          const pending = setTimeout(() => {
            if (!dead && req === current) setDisplay(prev => ({ ...(prev.path === path ? prev : {}),path,reading:true }));
          },350);
          pending?.unref?.();
          try {
            const data = await v2Request(path, { signal: req.signal });
            if (dead || req.signal.aborted) return;
            if (!Array.isArray(data?.items)) throw new Error('计划数据格式不正确');
            setDisplay({ path, data, receivedAt:Date.now() });
            schedule(delay(data));
          } catch (error) {
            if (dead || req.signal.aborted) return;
            const denied = [401, 403, 404, 405].includes(error.status);
            setDisplay(old => ({ path, error, receivedAt:!denied && old.path === path ? old.receivedAt : null, data: !denied && old.path === path ? old.data : null }));
            if (!denied && error.status !== 400) schedule(30000);
          } finally {
            clearTimeout(pending);
            if (req === current) current = null;
          }
        }
        function offline() {
          current?.abort(); current = null; clearTimeout(timer);
          setDisplay(old => ({ path, data: old.path === path ? old.data : null, error: new Error('已离线，计划待同步') }));
        }
        function wake() {
          if (!doc?.hidden) schedule(80);
        }
        void read();
        window.addEventListener('online', wake);
        window.addEventListener('offline', offline);
        window.addEventListener('focus', wake);
        doc?.addEventListener('visibilitychange', wake);
        return () => {
          dead = true; current?.abort(); clearTimeout(timer);
          window.removeEventListener('online', wake);
          window.removeEventListener('offline', offline);
          window.removeEventListener('focus', wake);
          doc?.removeEventListener('visibilitychange', wake);
        };
      }, [path, revision, tick, suspend]);
      return { ...(display.path === path ? display : {reading:!suspend}), refresh };
    }

    function PlanQueue({ initial, onPick, onClose, revision }) {
      const [filters, setFilters] = useState(typeof initial === 'string' ? { bucket: initial } : initial);
      const [input, setInput] = useState('');
      const [back, setBack] = useState([]);
      const area = useRef(null);
      const path = planEndpoint(filters);
      const { data, error, refresh } = usePlanRead(path, revision);
      function change(next) {
        setBack([]);
        setFilters(old => ({ ...old, ...next, cursor: '' }));
      }
      useEffect(() => {
        const q = input.trim();
        if (q === (filters.q || '')) return;
        const wait = setTimeout(() => change({ q }), 300);
        return () => clearTimeout(wait);
      }, [input, filters.q]);
      useEffect(() => { if (area.current) area.current.scrollTop = 0; }, [path]);
      const counts = data?.counts;
      const pages = data?.nextCursor;
      return h(Modal, { title: '我的跟进计划', variant: 'followups', onClose },
        h('div', { className: 'sales-plan-dialog' },
          h('div', { className: 'sales-toolbar' },
            h('strong', null, '我的跟进计划'),
            h('div', { className: 'sales-actions' },
              data && h('small', null, '更新于 ' + clock(data.serverNow)),
              quietButton('刷新', { onClick: refresh }), h(CloseButton, { onClose }))),
          caption(filters.time ? '仅显示今天 ' + filters.time + ' 的任务，点分组可查看其他时间。' :
            '按事项计算，含往日未完成。建议、暂停和未谈完单独列出。'),
          h('div', { className: 'sales-plan-filters' },
            ...Object.entries(planBuckets).map(([key, label]) => quietButton(label + (Number.isFinite(counts?.[key]) ? ' ' + counts[key] : ''), {
              key, 'aria-pressed': filters.bucket === key, onClick: () => change({ bucket: key, time: '' }),
            }))),
          h('div', { className: 'sales-plan-search' },
            h('input', { type: 'search', 'aria-label': '搜索计划', placeholder: '搜索客户或计划', value: input, maxLength: 40,
              onChange: event => setInput(event.target.value) }),
            h('select', { value: filters.kind || '', 'aria-label': '动作类型', onChange: e => change({ kind: e.target.value }) },
              h('option', { value: '' }, '全部动作'), ...Object.entries(planTypes).map(([key, title]) => h('option', { key, value: key }, title)))),
          error && h('div', { role: 'alert', className: 'sales-plan-warn' }, error.message, ' ',
            quietButton('重新读取首页', { onClick: () => { change({}); refresh(); } })),
          !error && !data && h(ReadStatus,{text:'正在读取个人计划…'}),
          h('div', { ref: area, className: 'sales-plan-rows' },
            data && !data.items.length && caption('当前条件下没有任务。'),
            ...(data?.items || []).map(item => h('button', { key: item.id, type: 'button', className: 'sales-plan-row',
              onClick: () => onPick(item), disabled: !!error },
              h('span', { className: 'sales-pill', 'data-tone': planTone[item.bucket] }, planBuckets[item.bucket] || item.bucket),
              h('span', null, h('b', null, item.customerName || '未命名客户'), ' · ', item.title,
                item.conflictCount > 1 && h('small', { className: 'sales-plan-warn' }, ' 同时段 ' + item.conflictCount + ' 件')),
              h('span', null, planTime(item, data.serverNow)), glyph('chevronDown', 12)))),
          h('div', { className: 'sales-toolbar' },
            quietButton('上一页', { disabled: !back.length, onClick: () => {
              setFilters({ ...filters, cursor: back[back.length - 1] }); setBack(back.slice(0, -1));
            } }),
            h('small', null, '第 ' + (back.length + 1) + ' 页'),
            quietButton('下一页', { disabled: !pages || !!error, onClick: () => {
              setBack([...back, filters.cursor || '']); setFilters({ ...filters, cursor: pages });
            } }))));
    }

    function planInitial(item, retry, today, restriction) {
      return {
        title: retry ? '核对后续安排 · ' + item.title.slice(0, 95) : item?.title || '',
        kind: retry ? 'check' : item?.kind || (restriction === 'text' ? 'message' : 'call'),
        day: retry ? crmAddBusinessDays(today, 1) : item?.day || today,
        start: retry ? '' : item?.start || '',
        end: retry ? '' : item?.end || '',
        lead: String(!retry && item?.start ? item.leadMinutes ?? -1 : 10), reason: '',
      };
    }

    function planFields(form, today, item, retry) {
      const { day, start, end, lead, kind } = form;
      const title = form.title.trim(), reason = form.reason.trim();
      if (!title || [...title].length > 120) throw new Error('请填写 1 到 120 字的具体事项。');
      if (!crmDateOk(day) || day < today) throw new Error('请选择今天或之后的日期。');
      if (end && (!start || end <= start)) throw new Error('请先选择开始时间，最晚时间须晚于开始时间。');
      if (!retry && item?.origin === 'evidence' && (item.day !== day || (item.start || '') !== start ||
          (item.end || '') !== end) && !reason) throw new Error('调整原约定时请补充改约或时间更正依据。');
      return { title, kind, day, start: start || null, end: end || null,
        leadMinutes: start && Number(lead) >= 0 ? Number(lead) : null, ...(reason && { reason }) };
    }

    function planReminderPreview(form, serverNow) {
      if (!form.day || !form.start) return '未定时 · 只列入计划，不弹出提醒';
      const instant = value => Date.parse(form.day + 'T' + value + ':00+08:00');
      const at = instant(form.start), now = Date.parse(serverNow);
      if (!Number.isFinite(at)) return '';
      if (instant(form.end || form.start) + 60000 <= now) return '时间已过，保存后会进入逾期，建议重新选时间。';
      if (Number(form.lead) < 0) return '仅列入计划，未开启提醒';
      const due = at - Number(form.lead) * 60000;
      return due <= now ? '提醒时间已到，保存后会在工作台提示。' : '预计提醒 · ' + crmStamp(due) + '（北京时间）';
    }

    function planQuickDays(today) {
      const days = [[today, '今天'], [crmShift(today, 1), '明天'], [crmAddBusinessDays(today, 1), '下个工作日']];
      return days.filter(([day], i) => days.findIndex(([value]) => day === value) === i);
    }

    function planDuplicate(choice, form, today) {
      return Boolean(choice?.existingId && choice.kind === form.kind && (choice.day || today) === form.day &&
        (choice.start || '') === form.start);
    }

    function PlanAvailability({ id, values, item, disabled, onPick }) {
      const { day,start,end } = values;
      const [result,setResult] = useState(null);
      const query = new URLSearchParams({ day,start, ...(end && {end}), ...(item && {exclude:item.id}) });
      const route = '/customers/' + encodeURIComponent(id) + '/followups/availability?' + query;
      useEffect(() => {
        if (!start || !day || end && end <= start || disabled) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
          void v2Request(route, { signal:controller.signal }).then(value => {
            if (!controller.signal.aborted) setResult({route,value});
          }, () => { if (!controller.signal.aborted) setResult({route,error:true}); });
        },300);
        return () => { clearTimeout(timer); controller.abort(); };
      },[route,disabled]);
      if (result?.route !== route || disabled) return null;
      if (result.error) return h('small',null,'暂时无法检查时间冲突。');
      if (!result.value?.count) return null;
      return h('div', { className:'v-plan-overlap', role:'status' },
        h('span',null,'同时段已有 ' + result.value.count + ' 件安排。已约时间请先与客户核对。'),
        result.value.alternatives?.length > 0 && h('div', { className:'row wrap' }, '可改到',
          ...result.value.alternatives.map(option => visButton(option.start + (option.end ? '–' + option.end : ''),
            () => onPick(option), 'v-choice', null, {key:option.start}))));
    }

    function PlanEditor({ id, customerName, data, draft, onClose, onSave, onEdit, busy, stale, today, restriction, error }) {
      const { item, action } = draft;
      const title = { create: '新建跟进计划', edit: '编辑跟进计划', retry: '安排下一次', accept: '核对并采纳' }[action];
      const create = action === 'create';
      const enabled = create && data.recognition?.available;
      const blank = () => {
        const initial = planInitial(item, action === 'retry', today, restriction);
        if (create && data.profileEdit?.selected?.channel === '微信文字优先') initial.kind = 'message';
        return initial;
      };
      const [values, setValues] = useState(() => draft.choices?.[0]?.form || blank());
      const [problem, setProblem] = useState('');
      const [sentence, setSentence] = useState(draft.sentence || '');
      const [choices, setChoices] = useState(draft.choices || []);
      const [selected, setSelected] = useState(draft.choices?.length ? 0 : -1);
      const [status, setStatus] = useState(draft.suggestion ? '这是一项建议，核对后再保存。' : draft.choices?.length ? '上一项已保存，请继续核对。' : '');
      const [pending, setPending] = useState(false);
      const touched = useRef(false);
      const current = useRef(null);
      const active = choices[selected];
      const duplicate = planDuplicate(active, values, today);
      const linked = active?.existingId && data.items.find(it => it.id === active.existingId);
      const unavailable = stale || busy || pending;
      function fill(rows, index) {
        setChoices(rows); setSelected(index); setProblem('');
        if (index >= 0) { setValues(rows[index].form); touched.current = false; }
      }
      function select(index) {
        if (index === selected) return;
        const rows = choices.map((row,i) => i === selected ? { ...row, form: values } : row);
        fill(rows,index);
      }
      async function recognize(text) {
        if (current.current || stale || busy) return;
        const token = current.current = new AbortController();
        setPending(true); setStatus('正在识别…'); setProblem('');
        try {
          const result = await v2Request('/customers/' + encodeURIComponent(id) + '/followups/recognize', {
            method: 'POST', json: text.trim() ? { mode: 'sentence', text: text.trim() } : { mode: 'recent' },
            signal: token.signal, timeoutMs: 22000,
          });
          if (token.signal.aborted) return;
          const rows = result.items.map(it => ({ ...it, form: planInitial(it, false, today, restriction) }));
          if (rows.length) fill(rows, touched.current ? -1 : 0);
          else { fill([], -1); if (!touched.current) setValues(blank()); }
          setStatus(result.message + (rows.length && touched.current ? '。选择一项替换下方内容。' : ''));
        } catch (e) {
          if (!token.signal.aborted) {
            fill([], -1);
            if (!touched.current) setValues(blank());
            setStatus((e.message || '暂时无法识别') + ' 仍可手动填写。');
          }
        } finally {
          if (!token.signal.aborted) { current.current = null; setPending(false); }
        }
      }
      useEffect(() => {
        // Only an explicit “提取计划” click supplies a sentence. Typing or
        // opening the ordinary form never calls a model.
        const timer = enabled && draft.sentence && setTimeout(() => void recognize(draft.sentence), 0);
        return () => { clearTimeout(timer); current.current?.abort(); current.current = null; };
      }, []);
      function update(key, value) {
        touched.current = true; setProblem('');
        setValues(old => ({ ...old, [key]: value, ...(key === 'start' && !value && { end: '' }) }));
      }
      function field(key, name, type, props = {}) {
        const common = { disabled: unavailable, value: values[key], onChange: e => update(key, e.target.value), ...props };
        return h('label', null, name,
          typeof type === 'string' ? h('input', { type, ...common })
            : h('select', common, ...Object.entries(type).map(([k, v]) => h('option', { key: k, value: k }, v))));
      }
      function submit(e) {
        e.preventDefault();
        if (unavailable || duplicate) return;
        try {
          if (restriction === 'text' && values.kind === 'call') throw new Error('客户只允许文字沟通，请改用其他动作。');
          const fields = planFields(values, today, item, action === 'retry');
          if (active?.anchor) fields.anchor = active.anchor;
          setProblem('');
          onSave(action, item, fields, remaining);
        } catch (e) { setProblem(e.message); }
      }
      const remaining = selected >= 0 ? choices.filter((row,i) => i !== selected && !row.existingId) : [];
      const reminderOptions = { '-1': '仅列入计划', 0: '到点提示', 5: '提前 5 分钟', 10: '提前 10 分钟',
        15: '提前 15 分钟', 20: '提前 20 分钟', 30: '提前 30 分钟', 60: '提前 1 小时' };
      if (values.lead && !Object.hasOwn(reminderOptions, values.lead))
        reminderOptions[values.lead] = '提前 ' + values.lead + ' 分钟';
      const kinds = { ...planTypes };
      if (restriction === 'text') delete kinds.call;
      const tool = enabled && h('div', { className: 'v-plan-smart' },
        h('div', { className: 'line' }, h('b', null, '一句话填计划'),
          h('small', null, data.recognition.model ? '智能识别 · 保存前可修改' : '自动提取时间与动作')),
        h('div', { className: 'row' },
          h('textarea', { rows: 2, 'aria-label': '一句话填计划', value: sentence, disabled: unavailable, maxLength: 2000,
            placeholder: '例：明天下午三点半回电确认排课，提前20分钟提醒',
            onChange: e => {
              setSentence(e.target.value);
              if (choices.length) {
                fill([], -1);
                setStatus('已改输入，可重新识别。');
                if (!touched.current) setValues(blank());
              }
            } }),
          visButton(pending ? '识别中' : sentence.trim() ? '识别填写' : '从沟通提取',
            () => void recognize(sentence), 'txt', 'sparkles', { disabled: unavailable })),
        status && h('small', { role: 'status' }, status),
        choices.length > 0 && h('div', { className: 'v-draft-choices' }, ...choices.map((it,i) => {
          const label = (it.existingId ? '已有 · ' : '') + it.title + ' · ' + planTime(it, data.serverNow);
          return visButton(h('span', { className: 'cut' }, label), () => select(i), 'v-choice', selected === i ? 'check' : null,
            { key: i, title: label, disabled: unavailable, 'aria-pressed': selected === i });
        })),
        active?.reason && active.reason !== '从销售速记提取，请核对' && h('small', null, active.reason),
        active?.quote && !sentence.trim() && h('blockquote', null, active.quote),
        active?.existingId && !duplicate && h('small',null,'时间或动作已改，将另建一项，原计划保留。'),
        duplicate && (linked && ['open','review','retry'].includes(linked.state) && !linked.readOnly && !planDisabled(linked, restriction)
          ? visButton(linked.state === 'review' ? '核对待确认建议' : '编辑已有计划 · 不重复新建',
            () => onEdit({ action: linked.state === 'review' ? 'accept' : linked.state === 'retry' ? 'retry' : 'edit', item: linked }), 'txt')
          : h('small', null, '已有相关计划，请从计划详情查看。')));
      return h(Modal, { title, onClose: busy ? undefined : onClose, variant: 'plan-edit' },
        h('form', { className: 'sales-plan-form', onSubmit: submit },
          h('div', { className: 'line' }, h('strong', null, title),
            h('small', { className: 'cut' }, customerName), h(CloseButton, { onClose: busy ? undefined : onClose })),
          tool,
          (restriction === 'text' || data.profile?.preference) &&
            h('small',null,restriction === 'text' ? '只接受文字沟通，已禁用电话' : '联系偏好 · ' + data.profile.preference),
          item?.quote && h('blockquote', null, item.quote, item.timeQuote && h('div', null,'相邻消息 · ' + item.timeQuote)),
          action === 'accept' && item?.proposed && !(restriction === 'text' && item.proposed.kind === 'call') &&
            h('div', { className:'v-plan-smart' },
              h('b',null,'可能的安排 · ' + item.proposed.title + ' · ' + planTime(item.proposed,data.serverNow)),
              h('small',null,'按 ' + item.proposed.sourceDay + ' 解读。请核对说话人和实际发生日期，上传时间可能与沟通时间不同。'),
              visButton('我已核实，填入表单',() => {
                touched.current = true;
                setValues({ ...planInitial(item.proposed,false,today,restriction),
                  reason:'销售已核实说话人和' + item.proposed.sourceDay + '的沟通时间' });
                setProblem('');
              },'txt','calendar-event',{disabled:unavailable})),
          item && caption('原安排 · ' + planTime(item, data.serverNow) + '　' + item.title),
          field('title', '具体事项', 'text', { required: true, maxLength: 120, placeholder: '可直接填写，例如回电确认试听日期' }),
          h('div', { className: 'sales-plan-fields' }, field('kind', '跟进动作', kinds),
            field('day', '计划日期（北京时间）', 'date', { min: today, required: true })),
          h('div', { className: 'row v-day-choices' }, ...planQuickDays(today).map(([day, name]) =>
            visButton(name, () => update('day', day), 'v-choice', null, { key: day, disabled: unavailable, 'aria-pressed': values.day === day }))),
          h('div', { className: 'sales-plan-fields' }, field('start', '开始时间（可不填）', 'time'),
            field('end', '最晚时间（可不填）', 'time', { disabled: unavailable || !values.start })),
          data.availability && h(PlanAvailability, { id, values, item, disabled: unavailable, onPick: choice => {
            touched.current = true;
            setValues(old => ({ ...old, start:choice.start, end:choice.end || '' }));
          } }),
          field('lead', '站内提醒', reminderOptions, { disabled: unavailable || !values.start }),
          h('small', { className: 'v-due-tip' }, visIcon('clock'), planReminderPreview(values, data.serverNow)),
          item && field('reason', '调整依据', 'text', { maxLength: 240, placeholder: '例如客户刚改约到明天，原话会保留' }),
          (stale || problem || error) && caption(stale ? '任务或权限已变化，已保留输入。请核对最新内容后重新打开。' : problem || error,
            { role: 'alert', className: 'sales-plan-warn' }),
          h('div', { className: 'line wrap v-plan-footer' },
            h('small', null, '仅在工作台打开时提醒'),
            h('div', { className: 'sales-actions' },
              quietButton('取消', { disabled: busy, onClick: onClose }),
              button(busy ? '保存中…' : action === 'accept' ? '调整并采纳' : remaining.length ? '保存并继续' : '保存计划', {
                type: 'submit', className: 'sales-button sales-primary', disabled: unavailable || duplicate,
              })))));
    }

    function planAcceptGroup(proposals, serverNow) {
      // A short, visible group of explicit independent actions only. Ambiguous,
      // expired or conflicting proposals always require an individual decision.
      return proposals.length >= 2 && proposals.length <= 3 &&
        new Set(proposals.map(item => item.kind)).size === proposals.length &&
        proposals.every(item => item.origin === 'evidence' && item.quote && !item.change && !item.timeLink && !item.readOnly &&
          !item.holdCode && item.kind !== 'check' && !(item.conflictCount > 1) && !item.overlapCount &&
          (!item.day || item.day >= crmToday(serverNow)));
    }

    function PlanEntry({ item, data, focused, locked, onEdit, onAction, initialRecording = false }) {
      const [recording, setRecording] = useState(initialRecording);
      const root = useRef(null);
      useEffect(() => {
        if (focused) root.current?.scrollIntoView?.({ block: 'nearest' });
      }, [focused]);
      const { kind, state, bucket, readOnly, blockedReason } = item;
      const legacy = item.origin === 'legacy';
      const blocked = planDisabled(item, data.restriction);
      const modify = data.canEdit && !legacy && !readOnly && state !== 'done' && state !== 'cancel';
      const action = (label, name, result, main = false) => button(label, {
        className: main ? 'sales-button sales-primary' : 'sales-button sales-small-button',
        disabled: locked, onClick: () => onAction(name, item, result),
      });
      const editor = (label, type) => quietButton(label, { disabled: locked, onClick: () => onEdit({ action: type, item }) });
      const review = state === 'review';
      const time = planTime(item, data.serverNow);
      const passed = item.day && item.day < crmToday(data.serverNow);
      const origin = legacy ? '旧版日期计划' : item.origin === 'evidence' ? '沟通材料' : item.origin === 'note' ? '销售速记' : item.origin === 'assisted' ? 'AI 辅助 · 销售已确认' : item.origin === 'rule' ? '规则建议' : '销售安排';
      const due = item.remindAt && state === 'open' && !blocked && !legacy;
      return h('article', { className: 'sales-plan-item', ref: root, 'data-focused': !!focused, 'data-plan-id': item.id },
        h('div', { className: 'sales-toolbar' },
          h('strong', null, item.title),
          h('span', { className: 'sales-pill', 'data-tone': planTone[bucket] },
            state === 'cancel' ? '已取消' : state === 'done' ? '已完成' : planBuckets[bucket] || '待核对')),
        state === 'done' && item.result && caption((planResults[item.result] || '已处理') + (item.completedAt ? ' · ' + crmStamp(item.completedAt) : '')),
        h('div', { className: 'sales-plan-label' }, glyph('clock', 13), time),
        due && bucket !== 'late' && caption('站内提醒 ' + crmStamp(item.remindAt)),
        item.originalSchedule?.day && ['day','start','end'].some(field => item.originalSchedule[field] !== item[field]) &&
          caption('原约定 · ' + planTime(item.originalSchedule, data.serverNow)),
        item.lastAttemptAt && caption('已拨 ' + item.attemptCount + ' 次 · 最近 ' + crmStamp(item.lastAttemptAt)),
        item.quote ? h('details', { open: review || undefined }, h('summary', null, origin + (item.sourceAt ? ' · ' + crmStamp(item.sourceAt) : '')),
          h('blockquote', null, item.quote, item.timeQuote && h('div', null, '相邻消息 · ' + item.timeQuote))) : caption(origin),
        item.reason && !['客户原话，待确认', '我方安排，待确认'].includes(item.reason) && (review || !item.reason.includes('待确认')) && caption(item.reason),
        review && item.overlapCount > 0 && caption('同一时段已安排 ' + item.overlapCount + ' 件，请先核对再采纳。', { className: 'sales-plan-warn' }),
        item.conflictCount > 1 && state === 'open' && caption('同一时段有 ' + item.conflictCount + ' 件安排，请核对时间。', { className: 'sales-plan-warn' }),
        legacy && caption('在客户名旁的「…」中选择「原计划 · 下一步」维护。'),
        blockedReason && caption(blockedReason, { className: 'sales-plan-warn' }),
        bucket === 'late' && caption('时间已过，请先核实实际结果。'),
        state === 'retry' && caption((planResults[item.result] || '本次未完成') + '，已停止本次提醒，后续需另排。'),
        modify && h('div', { className: 'sales-actions' },
          review ? h(Fragment, null,
            !blocked && !passed && !item.timeLink && !(item.kind === 'check' && item.origin === 'evidence') && action(item.change === 'cancel' ? '核对取消' : item.change === 'reschedule' ? '确认改约' : '采纳', 'accept', null, true),
            !blocked && editor(passed ? '更正时间后采纳' : item.timeLink ? '核对时间后采纳' : '调整', 'accept'),
            action('忽略', 'ignore'))
            : state === 'hold' ? ((!blocked || ['change', 'source'].includes(item.holdCode) &&
                !planDisabled(null, data.restriction)) && action('核对并恢复', 'resume'))
              : state === 'retry' ? (!blocked && editor('安排下一次', 'retry'))
                : state === 'open' && !blocked && h(Fragment, null,
                  kind === 'call' ? quietButton(recording ? '收起结果' : '记录通话结果', {
                    disabled: locked, onClick: () => setRecording(v => !v), 'aria-expanded': recording,
                  }) : kind === 'check' ? action('核对完成', 'result', 'checked') : action('确认已发', 'result', 'sent'),
                  editor('调整', 'edit'), action('暂停', 'pause')),
          ['hold', 'open', 'retry'].includes(state) && action('取消此项', 'cancel')),
        modify && recording && kind === 'call' && state === 'open' && !blocked &&
          h('div', { className: 'sales-actions sales-plan-results' }, action('未接通', 'result', 'miss'),
            action('接通未谈完', 'result', 'partial'), action('已接通并谈完', 'result', 'talked')));
    }

    function useCustomerPlan({ id, customerName, editable, revision, focusTask, onChanged, ready }) {
      const path = '/customers/' + encodeURIComponent(id) + '/followups';
      const [busy, setBusy] = useState(false);
      const [draft, setDraft] = useState(null);
      const [note, setNote] = useState(null);
      useEffect(() => {
        if (note && !note.bad) {
          const timer = setTimeout(() => setNote(null), 9000);
          return () => clearTimeout(timer);
        }
      },[note]);
      const submit = useRef(null);
      const scope = useRef(null);
      const retry = useRef(null);
      const { data, error, refresh, reading, receivedAt } = usePlanRead(path, revision, busy || !ready);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => controller.abort();
      }, [id]);
      const canEdit = editable && data?.canEdit === true;
      const locked = !canEdit || busy || !!error;
      function edit(next) { setNote(null); setDraft(next); }

      async function write(action, item, fields = {}, remaining = []) {
        if (locked || submit.current) return;
        const signal = scope.current.signal;
        const payload = { action, ...(item && { id: item.id, version: item.version }), ...fields };
        const key = JSON.stringify(payload);
        if (key !== retry.current?.key) retry.current = { key, requestId: crypto.randomUUID() };
        submit.current = true;
        setBusy(true); setNote(null);
        try {
          const saved = await v2Request(path, { method: 'POST', signal, json: { ...payload, requestId: retry.current.requestId } });
          if (signal.aborted) return;
          const changed = Array.isArray(saved?.items) && saved.changedId && saved.items.find(it => it.id === saved.changedId && it.customerId === id);
          if (!Array.isArray(saved?.items) || action === 'create' && !changed)
            throw new Error('未取得当前客户的保存回执，请核对计划。用原内容重试不会重复创建。');
          retry.current = null;
          setDraft(remaining.length ? { action: 'create', choices: remaining } : null);
          const open = changed?.state === 'open' && ['create','edit','accept','retry'].includes(action);
          if (open && action === 'create') draft?.onCreated?.(changed);
          setNote({ id: open ? changed.id : null, text: fields.result === 'miss' || fields.result === 'partial'
            ? '已保留联系目标，请核对下一步，未记为完成。' : open
              ? '已保存 · ' + planTime(changed, saved.serverNow) + ' · ' + changed.title : '计划已更新' });
          onChanged();
        } catch (failure) {
          if (signal.aborted) return;
          setNote({ bad: true, text: failure.code === 'PLAN_SOURCE_CHANGED' ? failure.message :
            failure.status === 409 ? '任务已变化，请核对最新版本。' :
            failure.code === 'REQUEST_TIMEOUT' || failure.code === 'NETWORK_ERROR'
              ? '结果暂不确定，将重新读取。请先核实，重试同一操作不会重复入账。' : failure.message });
        } finally {
          submit.current = false;
          if (!signal.aborted) setBusy(false);
        }
      }
      async function perform(name, item, result) {
        const warning = name === 'resume' ? '已核对客户最新要求，并确认可以恢复「' + item.title + '」？'
          : name === 'cancel' ? '取消「' + item.title + '」？不会记为已完成。'
          : name === 'ignore' ? '忽略这条建议？' : result === 'sent' ? '确认已经通过其他渠道发出「' + item.title + '」？这里只记录结果。'
            : result === 'talked' ? '确认已接通，并已完成「' + item.title + '」？' : '';
        const signal = scope.current.signal;
        if (warning && !await askConfirm(warning, '确认')) return;
        if (!signal.aborted) await write(name, item, result ? { result } : {});
      }
      const canCreate = canEdit && (!data.restriction || data.restriction === 'text');
      const draw = item => h(PlanEntry, { key: item.id, item, locked, data: { ...data, canEdit },
        focused: focusTask?.id === item.id ? focusTask : null, onEdit: edit, onAction: perform });
      const open = data?.items.filter(item => !['done', 'cancel'].includes(item.state)) || [];
      const history = data?.items.filter(item => ['done', 'cancel'].includes(item.state)) || [];
      const proposals = open.filter(item => item.state === 'review' && !item.holdCode);
      const safeBatch = planAcceptGroup(proposals, data?.serverNow);
      async function adoptGroup() {
        if (locked || submit.current || !safeBatch) return;
        const signal = scope.current.signal;
        submit.current = true;
        setBusy(true);
        setNote(null);
        let count = 0;
        try {
          // Distinct versions and receipts: never re-accept rows already saved after an interruption.
          for (const item of proposals) {
            if (signal.aborted) return;
            await v2Request(path, { method: 'POST', signal, json: {
              id: item.id, version: item.version, action: 'accept', requestId: crypto.randomUUID(),
            } });
            count++;
          }
          if (!signal.aborted) setNote({ text: '已采纳 ' + count + ' 项，仅在工作台内提醒。' });
        } catch (failure) {
          if (!signal.aborted) setNote({ bad: true, text: '已确认 ' + count + ' 项，剩余结果请刷新核对。' + failure.message });
        } finally {
          submit.current = false;
          if (!signal.aborted) { setBusy(false); onChanged(); }
        }
      }
      const pinned = open.find(item => item.id === focusTask?.id);
      if (pinned) open.unshift(...open.splice(open.indexOf(pinned), 1));
      const old = draft?.item;
      const stale = !canCreate || !!error || old && !open.some(item => item.id === old.id &&
        item.version === old.version && item.state === old.state && item.holdCode === old.holdCode && !item.readOnly);
      const panel = h('section', { className: 'sales-soft-card sales-rail-card sales-plan-panel', 'aria-label': '客户跟进计划' },
        h('div', { className: 'sales-toolbar' }, h('strong', null, '跟进计划', open.length ? ' · ' + open.length : ''),
          canCreate && quietButton('新增计划', { onClick: () => edit({ action: 'create' }), disabled: locked })),
        proposals.length > 0 && caption('有 ' + proposals.length + ' 条建议，请核对来源和时间。'),
        canCreate && safeBatch && button('采纳 ' + proposals.length + ' 项', {
          className: 'sales-button sales-primary', disabled: locked, onClick: adoptGroup,
        }),
        data?.restrictionSource?.quote && h('blockquote', null, data.restrictionSource.quote),
        error && h('div', { role: 'alert', className: 'sales-plan-warn' }, error.message, quietButton('刷新', { onClick: refresh })),
        note && caption(note.text, { role: 'status', className: note.bad ? 'sales-plan-warn' : 'sales-muted' }),
        data?.restriction && caption(planRestrictions[data.restriction] || '联系受限'),
        !data && !error && caption('读取计划中…'),
        data && !open.length && caption('暂无待办或待确认建议'),
        ...open.map(draw),
        history.length > 0 && h('details', { open: history.some(item => item.id === focusTask?.id) },
          h('summary', null, '处理记录 · ' + history.length), ...history.map(draw)),
        !data && error && caption('暂时无法取得计划。'));
      const editor = draft && data && h(PlanEditor, { key: [draft.action,draft.item?.id,draft.choices?.length].join('/'),
        draft, id, data, customerName: data.items[0]?.customerName || customerName, onEdit: edit, onClose: () => setDraft(null), onSave: write,
        error: note?.bad ? note.text : '', busy, stale, today: crmToday(data.serverNow), restriction: data.restriction });
      const items = visualTaskPair(data?.items || [], focusTask, data?.serverNow);
      return { data, items, error, refresh, reading, receivedAt, busy, canEdit, canCreate, note, locked, perform, edit, proposals, safeBatch, adoptGroup, panel, editor };
    }
    // Shared by the workbench and the real, per-customer task controls.
    const visActions = {
      call: ['回电', 'phone-call'], paper: ['发资料', 'file-description'],
      check: ['确认', 'calendar-check'], message: ['文字', 'message-circle'],
    };
    const visTitle = card => card?.name || card?.customerName || '未命名客户';
    function visName(card) {
      const title = visTitle(card);
      const parts = title.split(/\s+·\s+/u);
      return { title, name: parts[0], organization: card.organization || parts.slice(1).join(' · ') };
    }
    function visButton(label, onClick, className = '', icon, props = {}) {
      return h('button', { type: 'button', className, onClick, ...props }, icon && visIcon(icon), label);
    }
    const visTool = (name, label, onClick, className = '') => visButton(null, onClick, 'ico ' + className, name,
      { title: label, 'aria-label': label });
    const visPill = (label, tone = '') => h('span', { className: 'pill ' + tone }, label);
    function visGrade(card) {
      const grade = card.grade?.grade;
      return /^[SABC]$/.test(grade) ? visPill(grade + ' 级', ({ S: 'gold', A: 'red', B: 'blue' })[grade] || '') : visPill('待分级');
    }

    function CallTranscript({ id, recording, plan, onAdjust, onClose }) {
      const host = useRef(null);
      const latest = useRef(null);
      latest.current = { plan, onAdjust, onClose };
      useEffect(() => {
        for (const other of host.current.closest('.sales-visual')?.querySelectorAll('audio') || []) other.pause();
        const player = mountCallTranscript(host.current, {
          id, recording, request: v2Request, formatTime: crmStamp,
          mediaPath: pcRecordingUrl(id, recording.recordingId),
          close: () => latest.current.onClose(),
          refresh: () => latest.current.plan.refresh(),
          plan: () => {
            const p = latest.current.plan;
            return { canEdit: p.canEdit, locked: p.locked, items: p.data?.items };
          },
          adjust: item => latest.current.onAdjust(item),
        });
        return player.dispose;
      }, [id, recording.recordingId]);
      return h('div', { ref: host, className: 'call-replay-host' });
    }

    function WorkbenchFact({ id, fact, data, enabled, onSaved, onReload, onFull }) {
      const { key, name, value, evidence } = fact;
      // Keep the exact version the sales rep started from. Background polling
      // must not silently replace a draft or allow a stale correction.
      const [meta] = useState(data?.profileEdit);
      const [content, setContent] = useState(value || '');
      const [channel, setChannel] = useState(meta?.channels.includes(meta.selected?.channel) ? meta.selected.channel : '');
      const [period, setPeriod] = useState(meta?.selected?.period || '');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const scope = useRef(null);
      useEffect(() => {
        scope.current = new AbortController();
        return () => scope.current?.abort();
      }, [id]);
      const preference = key === 'preference';
      const editable = enabled && meta?.editable.includes(key);
      const changed = meta && data?.profileEdit?.version !== meta.version;
      const ready = preference ? channel || period : content.trim();
      async function save(restore) {
        if (!editable || busy || changed) return;
        if (restore && !await askConfirm('移除这项人工修改，并重新按当前可用资料展示？', '恢复自动值')) return;
        const signal = scope.current.signal;
        if (signal.aborted) return;
        setBusy(true); setError('');
        try {
          const result = await v2Request('/customers/' + encodeURIComponent(id) + '/followups/profile', {
            method: 'POST', signal, json: { field: key, version: meta.version,
              ...(restore ? { restore: true } : { value: preference ? { channel, period } : content.trim() }) },
          });
          if (!signal.aborted) onSaved(result);
        } catch (failure) {
          if (signal.aborted) return;
          if ([401,403,404,409].includes(failure.status)) onReload();
          setError(failure.status === 409 ? '档案已更新，请核对后再操作。' : failure.message);
        } finally { if (!signal.aborted) setBusy(false); }
      }
      const select = (label, list, selected, change) => h('label', null, label,
        h('select', { value: selected, onChange: e => change(e.target.value), disabled: busy },
          h('option', { value: '' }, '未指定'), ...list.map(item => h('option', { key: item, value: item }, item))));
      return h('form', { className: 'sales-plan-form', onSubmit: e => { e.preventDefault(); if (ready) void save(false); } },
        h('div', { className: 'v-fact-origin' }, h('b', null, value || '待确认'),
          h('small', null, evidence?.source || '暂无已核实资料'),
          evidence?.excerpt && h('blockquote', null, evidence.excerpt),
          evidence?.underlying && caption('原资料 · ' + evidence.underlying)),
        editable && (preference
          ? h(Fragment, null, select('沟通方式',meta.channels,channel,setChannel),
            select('方便时段',meta.periods,period,setPeriod), caption('只记录客户偏好，不改变联系权限或自动创建提醒。'))
          : h('label', null, '修改' + name, h('input', { type: 'text', required: true, maxLength: 60, value: content,
            placeholder: '填写' + name, disabled: busy, onChange: e => setContent(e.target.value) }))),
        (changed || error) && h('div', { role: 'alert', className: 'sales-plan-warn' },
          changed ? '有更新，当前值为「' + (data?.profile?.[key] || '待确认') + '」。输入已保留，请重新打开核对。' : error),
        h('div', { className: 'line wrap' },
          visButton('完整画像与标签', onFull, 'txt', null, { disabled: busy }),
          editable && h('div', { className: 'row wrap' },
            meta.manual.includes(key) && visButton('恢复自动值', () => void save(true), '', null, { disabled: busy || changed }),
            h('button', { type: 'submit', className: 'primary', disabled: busy || changed || !ready }, busy ? '保存中…' : '保存修改'))));
    }

    function VisualTop({ theme, onTheme, account, accounts, onAccount, onAccounts, onDeals, onReports, onMaster, masterName,
      onCommand, onSettings, onRefresh, onAdmin, onQuality, switchView, viewMode, busy, onQueue, onList, onHome, temporary, activity, onShotJob }) {
      const [menu, setMenu] = useState('');
      const callScope = useRef(null);
      useEffect(()=>{
        const scope=new AbortController();
        callScope.current=scope;
        return ()=>scope.abort();
      },[]);
      const doThenClose = fn => () => { setMenu(''); fn(); };
      const current = accounts.find(a => a.corpId + ':' + a.userId === account);
      const reminders = accounts.filter(a => a.canEditRestriction && a.restriction?.reminder);
      const accountName = v => v.displayName || v.name || v.userId;
      const name = account ? (current ? accountName(current) : '当前工作号') : '全部工作号';
      const pick = value => doThenClose(() => onAccount(value));
      const choice = (label, fn, icon, disabled) => visButton(label, doThenClose(fn), 'opt', icon, { disabled });
      const title = menu === 'accounts' ? '按工作号筛选' : '工作台工具';
      return h('header', { className: 'top' },
        visTool('menu-2', '客户列表', onList, 'mob'),
        h('div', { className: 'brand row' }, h('i', { className: 'dot' }), temporary || '销售工作台'),
        h('i', { className: 'sep desk' }),
        h('div', { className: 'tabs' }, visButton('客户工作台', onHome, 'on', null, { 'aria-current': 'page' }),
          visButton('成交管理', onDeals)),
        h('div', { className: 'controls push' },
          h(ShotJobsTray, { onOpen: onShotJob }),
          visButton('待补录音',()=>callPendingList({request:v2Request,signal:callScope.current.signal,onSelect:slot=>{
            const signal=callScope.current.signal;
            void openPendingCall(slot,v2Request,signal,()=>onShotJob({customerId:slot.customerId,call:true}));
          }}),'plain desk','phone-incoming'),
          onAccounts && reminders.length > 0 && visButton('限加提醒 ' + reminders.length, onAccounts, 'plain', null,
            { title: reminders.map(a => accountName(a) + ' · ' + a.restriction.label).join('，') }),
          activity && h(DeskSync,{activity,onRefresh}),
          visButton(h(Fragment, null, h('span', { className: 'desk' }, '更多工具'), visIcon('info-circle')),
            () => setMenu('tools'), 'plain quiet', null, { 'aria-label': '工作台工具' }),
          h('span', { className: 'sep desk' }),
          visButton(h(Fragment, null, h('span', { className: 'cut' }, name), visIcon('chevron-down')), () => setMenu('accounts'),
            'desk v-account', 'brand-wechat', { 'aria-label': '按接待企微号筛选', title: name }),
          visTool('calendar-event', '我的安排', onQueue, 'mob'),
          visTool(theme === 'dark' ? 'sun' : 'moon', '切换亮暗主题', onTheme),
          visTool('settings', '设置', onSettings),
          visTool('dots', '更多页面', () => setMenu('tools'), 'rin')),
        menu && h(Modal, { title, onClose: () => setMenu('') },
          h('div', { className: 'line' }, h('h2', null, title), h(CloseButton, { onClose: () => setMenu('') })),
          menu === 'accounts'
            ? h(Fragment, null, visButton('全部工作号', pick(''), 'opt', !account ? 'check' : 'brand-wechat'),
              ...accounts.map(a => {
                const id = a.corpId + ':' + a.userId;
                return visButton(accountName(a) + ' · ' + a.userId, pick(id), 'opt', account === id ? 'check' : 'brand-wechat', { key: id });
              }))
            : h(Fragment, null, choice('我的计划', onQueue, 'calendar-event'),
              onAccounts && choice('我的企微账号', onAccounts, 'brand-wechat'),
              choice('成交管理', onDeals, 'history'),
              onMaster && choice(masterName, onMaster, 'file-description'),
              onReports && choice('团队日报', onReports, 'calendar-event'),
              visButton('工作号 · ' + name, () => setMenu('accounts'), 'opt', 'brand-wechat'),
              choice('快捷命令', onCommand, 'search'), choice('刷新数据', onRefresh, 'refresh', busy),
              onQuality && choice('红线复核', onQuality, 'shield-check'),
              onAdmin && choice('老板看板', onAdmin, 'arrow-up-right'),
              switchView && choice(viewMode === 'sales' ? '返回管理员' : '销售视角', switchView, 'user', busy))));
    }

    function VisualRing({ today, size }) {
      const { totalPeople: n, donePeople: done } = today || {};
      const pct = n ? Math.min(100, Math.max(0, done * 100 / n)) : 0;
      const circle = { cx: 22, cy: 22, r: 18, fill: 'none', strokeWidth: 4 };
      return h('span', { className: 'dial', style: { '--sz': size + 'px' } },
        h('svg', { viewBox: '0 0 44 44', 'aria-hidden': true },
          h('circle', { ...circle, stroke: 'var(--track)' }),
          h('circle', { ...circle, stroke: n && done === n ? 'var(--green)' : 'var(--blue)', pathLength: 100,
            strokeLinecap: 'round', strokeDasharray: pct + ' 100', transform: 'rotate(-90 22 22)', opacity: pct ? 1 : 0 })),
        h('b', null, n ? Math.round(pct) + '%' : '—'));
    }

    // One line at any workload. Keep imminent appointments and the selected
    // customer in view, and route multi-task moments to a filtered queue.
    function visiblePlanSlots(slots, now, activeId) {
      const compare = (a, b) => a.time.localeCompare(b.time);
      const all = [...slots].sort(compare);
      const keep = new Set();
      if (all.length > 4) {
        const add = s => { if (s && keep.size < 4) keep.add(s); };
        add(all.find(s => s.first.customerId === activeId));
        add(all.filter(s => s.time < now).at(-1));
        all.filter(s => s.time >= now).forEach(add);
        [...all].reverse().forEach(add);
      }
      const chosen = keep.size ? [...keep] : all;
      return [...chosen, { time: now, now: true }].sort((a,b) => compare(a,b) || Number(!!b.now) - Number(!!a.now));
    }

    function VisualTimeline({ data, error, onPick, queue, activeId, slim, setSlim, refresh }) {
      const { today, counts, due, serverNow } = data || {};
      const time = serverNow ? clock(serverNow) : '--:--';
      const slots = today?.slots || [];
      const at = visiblePlanSlots(slots, time, activeId);
      const active = counts?.active ?? '—';
      const open = filter => () => queue({ bucket: filter });
      const indicator = (size, mode) => visButton(h(Fragment, null, h(VisualRing, { today, size }),
        mode === 'pc' ? h('div', { className: 'dialLegend' },
          h('span', null, '今日跟进 · 客户'), h('strong', null, today?.donePeople ?? '—',
            h('em', null, ' / ' + (today?.totalPeople ?? '—') + ' 人')))
          : h('b', null, (today?.donePeople ?? '—') + ' / ' + (today?.totalPeople ?? '—') + ' 人')),
        open('active'), mode === 'pc' ? 'dprogress' : 'plain', null, { title: '按客户去重，所有当日任务完成才计一人。打开我的跟进计划' });
      const late = visButton(h(Fragment, null, '逾期 ', h('b', null, counts?.late ?? '—')), open('late'), 'plain red', 'clock-exclamation');
      const list = visButton('待办 ' + active + ' 件', open('active'), 'dayBtn', 'calendar-event',
        { title: '含往日逾期。共 ' + (counts?.people ?? '—') + ' 人，打开完整日程' });
      const tick = slot => {
        if (slot.now) return h('span', { key: 'clock', className: 'now' }, h('i'), h('b', null, '现在'), time);
        const { first: task, count } = slot;
        const action = visActions[task.kind] || visActions.check;
        const mode = task.bucket === 'late' ? 'past' : count > 1 ? 'conflict' : task.customerId === activeId ? 'next' : '';
        const text = count > 1 ? '同刻 ' + count + ' 件' : visName(task).name + ' · ' + action[0];
        return h('button', { key: slot.time, type: 'button', className: 'tick ' + mode, disabled: !!error,
          title: count > 1 ? '查看 ' + slot.time + ' 的 ' + count + ' 件任务' : task.customerName + ' · ' + task.title,
          onClick: count > 1 ? () => queue({ bucket: 'active', time: slot.time }) : () => onPick(task) },
          h('span', { className: 'nHead' }, slot.time), h('span', { className: 'tickIcon' }, visIcon(action[1])),
          h('span', { className: 'nTail' }, text));
      };
      return h(Fragment, null,
        slim ? h('div', { className: 'v-resume line' }, list, visButton('展开今日跟进', () => setSlim(false), 'txt', 'chevron-down'))
          : h(Fragment, null,
            h('div', { className: 'progressHead', 'aria-label': '我的计划' },
              indicator(47, 'pc'),
              h('div', { className: 'trackWrap' }, h('div', { className: 'trackTime' },
                ...(slots.length ? at.map(tick) : [h('span', { key: 'empty', className: 'v-no-time' },
                  error ? '日程未更新' : !data ? '正在核对日程…' : '今天暂无定时任务')]))),
              h('div', { className: 'headTools' }, h('div', { className: 'smallStack' },
                late, visButton(h(Fragment, null, '未定时 ', h('b', null, counts?.free ?? '—')), open('free'), 'plain quiet', 'clock')),
                h('div', { className: 'v-agenda-open' }, list,
                  (counts?.review > 0 || counts?.retry > 0) && visButton(counts.review > 0 ? '待确认 ' + counts.review : '待重排 ' + counts.retry,
                    open(counts.review > 0 ? 'review' : 'retry'), 'txt sm')),
                visTool('chevron-up', '收起今日跟进', () => setSlim(true)))),
            h('div', { className: 'mstrip' }, indicator(32, 'mobile'), late, list)),
        error ? h('div', { role: 'status', className: 'sales-plan-alert' }, error.message,
          serverNow && '最近更新 ' + time, quietButton('重试', { onClick: refresh }))
          : due?.first && h('div', { className: 'sales-plan-alert', role: 'status' },
            visIcon('clock'), '提醒已到 · ' + due.count + ' 件',
            h('strong', null, due.first.customerName + ' · ' + due.first.title),
            quietButton('查看任务', { onClick: () => onPick(due.first) })));
    }

    const visGroups = { all: '全部', late: '逾期', today: '今天', wait: '等待', done: '完成', stop: '勿扰' };
    const visPrimaryGroupOrder = ['all', 'late', 'today', 'wait'];

    function VisualSchedule({ activeId, visible, account, revision, onPick, onSummary, onActivity, request }) {
      const [queue, setQueue] = useState(null);
      const [slim, setSlim] = useState(false);
      const params = new URLSearchParams({ bucket: 'active', limit: '1' });
      if (account) params.set('wecomAccount', account);
      if (visible) params.set('visible', visible);
      const { data, error, refresh, reading, receivedAt } = usePlanRead('/customers/followups?' + params, revision);
      useEffect(() => { onActivity?.({reading,error,receivedAt}); },[reading,error,receivedAt,onActivity]);
      useEffect(() => { onSummary(data); }, [data, onSummary]);
      useEffect(() => {
        if (request) setQueue(request);
      }, [request]);
      if (error?.status === 404 || error?.status === 405) return caption('当前版本暂不支持任务日程');
      return h(Fragment, null,
        h(VisualTimeline, { data, error, refresh, queue: setQueue, onPick, activeId, slim, setSlim }),
        queue && h(PlanQueue, {
          key: [queue.bucket, queue.time, account].join('/'), initial: { ...queue, wecomAccount: account },
          revision, onClose: () => setQueue(null), onPick: item => { setQueue(null); onPick(item); },
        }));
    }

    function VisualList({ page, items, selected, summaries, drafts, filters, search, loading, error,
      onSearch, onChange, onOpen, more, showFilters, showAgenda, agendaCount = null, legacy, onRetryGrouping, currentLabel, now,
      account = '', accounts = [], onAccount = null, onShotJob = null, onPendingCall = null }) {
      const totals = !legacy && page?.planCounts;
      // 截图后台识别的状态挂在客户行上：待核对优先于识别中。
      const shots = new Map();
      for (const job of useShotJobs()) if (shots.get(job.customerId) !== 'pending_confirmation') shots.set(job.customerId, job.status);
      const group = filters.planBucket || 'all';
      const filter = key => onChange({ planBucket: key, bucket: 'ALL' });
      const scope = value => onChange({ scope: value, planBucket: 'all', bucket: 'ALL' });
      const pressed = ok => ({ 'aria-pressed': ok, disabled: loading });
      const outside = selected && selected === currentLabel?.id && !items.some(c => c.id === selected);
      const accountName = v => v.displayName || v.name || v.userId;
      return h('nav', { className: 'customers col', 'aria-label': '客户列表' },
        h('div', { className: 'leftTop', style: { border: 0 } },
          h('div', { className: 'seg' },
            visButton('我的客户', () => scope('mine'), filters.scope === 'mine' ? 'on' : '', null, pressed(filters.scope === 'mine')),
            visButton(legacy ? '可见客户' : '全部客户', () => scope('all'), filters.scope !== 'mine' ? 'on' : '', null, pressed(filters.scope !== 'mine'))),
          (accounts.length > 0 || onShotJob || onPendingCall) && h('div', { className: 'v-list-tools' },
            accounts.length > 0 && onAccount && h('select', {
              'aria-label': '按接待企微号筛选',
              value: account,
              disabled: loading,
              onChange: e => onAccount(e.target.value),
            },
            h('option', { value: '' }, '全部工作号'),
            ...accounts.map(a => {
              const key = a.corpId + ':' + a.userId;
              return h('option', { key, value: key }, accountName(a));
            })),
            onShotJob && h(ShotJobsTray, { onOpen: onShotJob }),
            onPendingCall && visTool('phone-incoming', '待补录音', onPendingCall)),
          h('div', { className: 'row' },
            h('label', { className: 'row grow search' }, visIcon('search'),
              h('input', { type: 'search', value: search, maxLength: 40, placeholder: '客户、机构或下一步',
                'aria-label': '搜索客户', onChange: e => onSearch(e.target.value) }),
              h('kbd', { className: 'desk' }, 'Ctrl K')),
            visTool('adjustments-horizontal', '更多筛选', showFilters, 'filter'))),
        legacy ? h('div', { className:'line v-groups',role:'status' },
          h('small',null,'计划分组暂不可用'),
          visButton('重试分组',onRetryGrouping,'txt','refresh',{disabled:loading,title:'重新读取我的客户与计划分组'}))
        : h('div', { className: 'tabs v-groups', 'aria-label': '客户分组' },
          ...visPrimaryGroupOrder.map(k =>
            visButton(visGroups[k] + ' ' + (totals?.[k] ?? '—'), () => filter(k),
              group === k ? 'on' : '', null, { ...pressed(group === k), key: k }))),
        !legacy && filters.sort && h('label', { className: 'line v-customer-sort' }, '排序',
          h('select', { 'aria-label': '客户排序', value: filters.sort, disabled: loading,
            onChange: e => onChange({ sort: e.target.value }) },
            h('option', { value: 'uncontacted' }, '最新未联系优先'),
            h('option', { value: 'newest' }, '添加时间从新到旧'),
            h('option', { value: 'oldest' }, '添加时间从旧到新'),
            h('option', { value: 'plan' }, '跟进计划优先'))),
        h('div', { className: 'scroll v-people','aria-busy':loading },
          error && h('div', { className: 'empty', role: 'alert' }, error, visButton('重试', () => onChange({}))),
          !error && !items.length && (loading || !page ? h(ReadStatus,{text:'正在读取客户列表…'}) : h('div',{className:'empty'},'没有匹配的客户')),
          !error && outside && h('div', { className: 'fine v-outside cut', title: currentLabel.name }, '当前查看 · ' + currentLabel.name + '（列表外）'),
          ...items.map(card => h(CrmRow, { key: card.id, card, selected: selected === card.id, now: now || page.asOf,
            plan: summaries?.[card.id] || card.planSummary, draft: drafts.has(card.id), shot: shots.get(card.id), onOpen })),
          page?.nextCursor && visButton(loading ? '加载中…' : '加载更多', more, 'v-next txt', null, { disabled: loading })),
        h('div', { className: 'afoot line' }, h('span', {role:'status'}, loading ? '正在读取…' : !page ? '未更新' :
          totals?.[group] != null ? totals[group] + ' 位客户' : '已载入 ' + items.length + ' 位'),
          totals && visButton('勿扰 ' + totals.stop, () => filter('stop'), group === 'stop' ? 'txt' : 'plain quiet', 'bell-off'),
          visButton('筛选', showFilters, 'plain quiet v-only-filter', 'adjustments-horizontal'),
          showAgenda && visButton('我的安排' + (Number.isSafeInteger(agendaCount) && agendaCount > 0 ? ' ' + agendaCount : ''),
            showAgenda, 'plain quiet', 'calendar-time', { title: '打开我的跟进安排与到期提醒队列' })),
        h(VisSplit, { side: 'left' }));
    }

    function VisSplit({ side }) {
      function resize(e) {
        const container = e.currentTarget.closest('.sales-visual');
        if (e.button !== 0 || !container) return;
        const handle = e.currentTarget;
        handle.setPointerCapture(e.pointerId);
        e.preventDefault();
        handle.onpointermove = event => {
          const r = container.getBoundingClientRect();
          const other = container.querySelector(side === 'left' ? 'aside.col' : 'nav.customers');
          const max = Math.min(side === 'left' ? 385 : 450, r.width - (other?.offsetWidth || 0) - 470);
          const px = side === 'left' ? event.clientX - r.left : r.right - event.clientX;
          container.style.setProperty('--' + side, Math.max(side === 'left' ? 248 : 292, Math.min(max, px)) + 'px');
        };
        handle.onlostpointercapture = () => { handle.onpointermove = null; };
      }
      return h('div', { className: 'sash', onPointerDown: resize, title: '拖动调整栏宽，双击还原',
        onDoubleClick: e => e.currentTarget.closest('.sales-visual')?.style.removeProperty('--' + side) });
    }

    const visStages = [['new', '初步接洽'], ['contacting', '确认需求'], ['proposal', '方案沟通'], ['appointed', '预约体验']];
    function VisualStages({ card, reached = [], onShow }) {
      if (card.contactRestricted || card.terminalType) return h('div', { className: 'paused' }, visIcon('bell-off'),
        card.contactRestricted ? '已限制主动联系' : crmStages[card.terminalType] || '暂不推进');
      const current = visStages.findIndex(([key]) => key === card.stage);
      return h('div', { className: 'journey', 'aria-label': '跟进阶段' },
        ...visStages.map(([key, label], i) => {
          const done = i < current && reached.includes(key);
          return h('button', { key, type: 'button', onClick: () => onShow(key), className: done ? 'past' : i === current ? 'here' : '',
            'aria-current': i === current ? 'step' : undefined, title: label + (done ? ' · 曾进入' : i === current ? ' · 当前' : ' · 暂无完成依据') },
            h('i', null, done ? visIcon('check') : i === current ? h('s') : null), h('span', null, label));
        }));
    }

    function VisualProfile({ data, card, onOpen }) {
      const values = { ...data?.profile };
      if (!Object.hasOwn(values, 'org')) values.org = visName(card).organization;
      const cells = [
        ['city', '所在城市', 'map-pin'], ['org', '所属机构', 'building'], ['need', '主要需求', 'list-check'],
        ['worry', '当前顾虑', 'alert-circle'], ['buyer', '决策关系', 'users'], ['preference', '联系偏好', 'phone'],
      ];
      const ready = cells.filter(([key]) => values[key]).length;
      return h('section', { className: 'card faceV', 'aria-label': '客户画像' },
        h('div', { className: 'line' }, h('h2', null, '客户画像'),
          h('span', { className: 'row', title: '有内容的字段数，不代表意向或人工确认率' },
            h('span', { className: 'micro6' }, ...cells.map(([key]) => h('i', { key, className: values[key] ? '' : 'blank' }))),
            h('small', null, data ? ready + '/6' : '—/6'))),
        h('div', { className: 'factGrid' }, ...cells.map(([key, name, icon]) =>
          h('button', { key, className: 'fact' + (!values[key] ? ' missing' : ''), type: 'button',
            onClick: () => onOpen({ key, name, value: values[key], evidence: data?.profileSources?.[key] }),
            title: values[key] || '查看档案或补充信息' },
            h('span', { className: 'row' }, visIcon(icon), name),
            h('b', { className: 'cut' }, values[key] || (data ? '待确认' : '—'))))));
    }

    function VisualMatrix({ data, onOpen }) {
      const types = { message: ['文字', 'message-circle'], call: ['通话', 'phone'], paper: ['资料', 'file-description'] };
      const days = data?.interactionDays || [];
      const grid = days.length === 7 ? h('div', { className: 'eGrid' }, h('span'),
        ...days.map(({ day }, i) => h('span', { key: day }, i === 6 ? '今' : Number(day.slice(-2)))),
        ...['customer', 'sales'].map((direction, i) => {
          const label = i ? '我方' : '客户';
          return h(Fragment, { key: direction }, h('b', null, label), ...days.map(row => {
            const event = row[direction];
            const type = types[event?.type];
            const name = row.day + ' ' + label + ' · ' + (type ? type[0] + ' ' + event.count + ' 条' : '无已核实材料');
            return visButton(type ? visIcon(type[1]) : '·', () => onOpen({ title: name, event }),
              'evt ' + (!type ? 'gapEvent' : i ? 'us' : 'them'), null, { key: row.day, title: name, 'aria-label': name });
          }));
        })) : h('div', { className: 'empty' }, data ? '互动明细暂不可用' : '正在同步…');
      return h('section', { className: 'card calV' },
        h('div', { className: 'line' }, h('h2', null, '近 7 天互动'),
          visTool('info-circle', '互动图说明', () => onOpen({ title: '互动图说明' }))),
        grid,
        h('div', { className: 'row keyV' }, visIcon('message-circle'), '文字', visIcon('phone'), '通话',
          visIcon('file-description'), '资料', h('span', { className: 'push' }, '· 未记录')));
    }

    // A paper requested ahead of a call stays independently actionable. A late
    // task, a selected queue row, or a hard restriction has higher priority.
    function visualTaskPair(items, focus, serverNow) {
      const live = items.filter(item => !['done', 'cancel'].includes(item.state));
      const lead = live.find(item => item.id === focus?.id) || live[0];
      const today = serverNow && crmToday(serverNow);
      const finished = items.filter(item => item.state === 'done' && item.completedAt &&
        today && crmToday(item.completedAt) === today && (!item.day || item.day === today));
      if (!lead) {
        const paper = finished.find(it => it.kind === 'paper');
        const call = paper && finished.find(it => it.kind === 'call' && it.customerId === paper.customerId);
        return paper && call ? [paper, call] : finished.slice(0, 2);
      }
      const pair = [lead, ...live.filter(item => item !== lead)].slice(0, 2);
      if (lead.kind === 'call' && ['open','retry'].includes(lead.state) && lead.bucket !== 'late' && lead.day) {
        const paper = [...live, ...finished].find(item => item.kind === 'paper' && item.customerId === lead.customerId &&
          (item.state === 'done' || (item.state === 'open' && !item.start)) && (item.day === lead.day || (!item.day && lead.day === today)));
        if (paper) return [paper, lead];
      }
      return pair;
    }
    function VisualTasks({ plan, onEvidence, onManage, onMaterial }) {
      const { data, items, error, refresh, canEdit, canCreate, note, locked, perform, edit, proposals = [], safeBatch, adoptGroup } = plan;
      const [picked, setPicked] = useState(null);
      const info = picked && data?.items.find(x => x.id === picked);
      const blocked = data?.restriction;
      const count = data?.items.filter(item => !['done', 'cancel'].includes(item.state)).length || 0;
      const shown = items.length;
      const extra = count - items.filter(it => it.state !== 'done').length;
      const hiddenReviews = proposals.filter(proposal => !items.some(it => it.id === proposal.id));
      const card = h('section', { className: 'card planCard', 'aria-label': '客户跟进计划' },
        h('div', { className: 'line' },
          h('div', { className: 'row' },
            visButton(h('h2', null, '跟进计划'), onManage, 'v-title', null, { title: '全部计划及历史' }),
            canCreate && visButton('新建', () => edit({ action: 'create' }), 'v-new-plan', 'plus',
              { disabled: locked, 'aria-label': '新建跟进计划', title: '直接手填或从一句话提取' })),
          visButton(h(Fragment, null,
            h('span', { className: 'checkSteps' }, ...items.map(item =>
              h('i', { key: item.id, className: item.state === 'done' ? 'checked' : '' }))),
            h('small', null, extra > 0 ? '共 ' + count + ' 项' : shown ?
              items.filter(it => it.state === 'done').length + ' / ' + shown : '查看')),
            onManage, 'v-title row', null, { 'aria-label': '全部跟进计划' })),
        error && h('div', { role: 'alert', className: 'fine' }, error.message, visButton('重试', refresh, 'txt')),
        (plan.busy || plan.reading && data) && h(ReadStatus,{text:plan.busy ? '正在保存计划…' : '正在更新计划…',compact:true}),
        data?.restriction && h('p', { className: 'fine' }, planRestrictions[blocked]),
        note && h('div', { role: 'status', className: note.bad ? 'orange fine' : 'fine' },
          note.id && data?.items.some(it => it.id === note.id && it.state === 'open')
            ? visButton(h('span',{ className:'cut' }, note.text), () => setPicked(note.id), 'txt v-saved-plan', 'circle-check', { title:note.text })
            : note.text),
        hiddenReviews.length > 0 && visButton(h('span',{className:'cut'}, hiddenReviews.length === 1
          ? '待确认 · ' + hiddenReviews[0].title : '待确认 ' + hiddenReviews.length + ' 条建议'),
          hiddenReviews.length === 1 ? () => setPicked(hiddenReviews[0].id) : onManage, 'txt v-review-link', 'sparkles'),
        canEdit && safeBatch && visButton('采纳 ' + proposals.length + ' 项', adoptGroup, 'primary', 'check', { disabled: locked }),
        canCreate && data?.guidance && h('div', { className:'v-plan-advice' },
          h('div', {className:'line'}, h('b',null,'AI 建议'),visButton('填入计划', () => edit({action:'create', suggestion:true,
            choices:[{...data.guidance,form:planInitial(data.guidance,false,crmToday(data.serverNow))}]}),'txt','sparkles',{disabled:locked})),
          h('p',null,data.guidance.title), h('small',null,'依据 · ' + data.guidance.quote)),
        !shown && !data?.guidance && !error && !blocked && h('div', { className: 'noticeOnly row' }, visIcon(canEdit ? 'calendar-plus' : 'info-circle'),
          !data ? h(ReadStatus,{text:'正在同步计划…',compact:true}) : canEdit ? '暂无待办，可手动添加或核对沟通材料。' : '暂无待办'),
        shown > 0 && h('div', { className: 'stepsV' }, ...items.map((item, i) => {
          const { state, kind, bucket, title } = item;
          const readOnly = item.readOnly || item.origin === 'legacy' || !canEdit;
          const done = state === 'done', late = bucket === 'late';
          const isFirst = !items.slice(0, i).some(it => it.state !== 'done');
          const tone = done ? 'complete' : late ? 'miss' : isFirst ? 'primaryJob' : '';
          const details = () => setPicked(item.id);
          const act = (label, fn, cls) => visButton(label, fn, cls, null, { disabled: locked });
          const proof = item.origin !== 'note' && item.quote && item.sourceId;
          const change = () => edit({ action: state === 'review' ? 'accept' : state === 'retry' ? 'retry' : 'edit', item });
          let actions;
          if (!done && !readOnly && !planDisabled(item, blocked)) {
            if (state === 'review' && item.timeLink) actions = h(Fragment, null,
              act('核对时间后采纳',change,'primary'),act('忽略',() => perform('ignore',item),'txt'));
            else if (state === 'review' && item.kind === 'check' && item.origin === 'evidence') actions = h(Fragment, null,
              act('核对并填写',change,'primary'),act('忽略',() => perform('ignore',item),'txt'));
            else if (state === 'review') actions = h(Fragment, null,
              act(item.change === 'reschedule' ? '确认改约' : item.change === 'cancel' ? '核对取消' : '采纳',
                () => perform('accept', item), 'primary'), act('调整', change, 'txt'), act('忽略', () => perform('ignore', item), 'txt'));
            else if (state === 'open') actions = kind === 'paper'
              ? h(Fragment, null, act('准备资料', () => onMaterial(item), 'primary'), act('标记已发', () => perform('result', item, 'sent'), 'txt'), act('编辑', change, 'txt'))
              : h(Fragment, null, act(kind === 'call' ? '记录结果' : kind === 'check' ? '标记完成' : '确认已发',
                () => kind === 'call' ? details() : perform('result', item, kind === 'check' ? 'checked' : 'sent'), isFirst ? 'primary' : ''),
                act('改期', change, 'txt'));
            else if (state === 'retry') actions = act('安排下一次', change, 'primary');
            else actions = act('核对暂停', details, 'txt');
          }
          const whenText = done ? '已完成' : state === 'retry' ? (planResults[item.result] || '通话未完成') + ' · 待重排' : state === 'hold' ? '已暂停' :
            (state === 'review' ? '待确认 · ' : '') + (!item.start && item.day === crmToday(data.serverNow)
              ? '今天 · 未定时' : planTime(item, data.serverNow)) + (late ? ' · 超时待核' : '');
          return h('section', { key: item.id, className: 'stepV ' + tone, 'data-plan-id': item.id },
            visButton(visIcon(done ? 'check' : (visActions[kind] || visActions.check)[1]), details, 'stepNode', null, { title: title + ' · 详情及更多操作' }),
            h('div', { className: 'grow' },
              h('div', { className: 'line' }, visButton(h('b', { className: 'cut' }, title), details, 'v-title v-truncate', null, { title }),
                visButton(proof ? '原话' : item.origin === 'note' ? '速记' : '详情', proof ? () => onEvidence(item) : details, 'txt sm', proof ? 'quote' : 'dots')),
              h('div', { className: 'row subLine' }, visIcon(done ? 'circle-check' : late ? 'clock-exclamation' : 'clock'), whenText),
              item.timeQuote && h('small', { className: 'v-source-note cut', title: item.timeQuote }, '相邻消息 · ' + item.timeQuote),
              state === 'review' && item.origin === 'note' && h('small', { className: 'v-source-note cut', title: item.quote }, item.quote),
              (item.conflictCount > 1 || item.overlapCount > 0) && h('small', { className: 'orange' }, '有时间冲突，请先核实'),
              actions && h('div', { className: 'row acts wrap' }, actions)));
        })),
        extra > hiddenReviews.length && visButton('另有 ' + (extra-hiddenReviews.length) + ' 项', onManage, 'txt'));
      return h(Fragment, null, card, info && h(Modal, { title: '计划详情', onClose: () => setPicked(null) },
        h('div', { className: 'line' }, h('h2', null, '计划详情'), h(CloseButton, { onClose: () => setPicked(null) })),
        h(PlanEntry, { item: info, initialRecording: info.kind === 'call', locked, data: { ...data, canEdit }, focused: false,
          onEdit: next => { setPicked(null); edit(next); },
          onAction: async (...args) => { await perform(...args); setPicked(null); } })));
    }
    // Sales archive and master-table receipts are different resources. Only
    // the followup endpoint can attest to a verified customer document.
    function archivePresentation(record, id, editable) {
      if (!record || record.id !== id) return null;
      const { sync, task } = record;
      if (record.acl && record.acl.status !== 'verified') return {
        state:'issue', label:'档案权限待核', retry:false, checks:record.acl.checks,
        settings:editable && record.allowSelfSelectLocation === true,
        message:record.acl.issues?.join('，') || '请由管理员核实接手人和原档案权限。'
      };
      const doc = sync?.document;
      const url = sync?.url;
      const active = ['queued','running'].includes(task?.state);
      const writing = ['queued','creating','writing-document'].includes(sync?.phase);
      const trusted = typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]+$/i.test(url);
      const verified = !!record.version && sync?.phase === 'synced' && sync.synced === true &&
        doc?.version === record.version && sync.version === record.version &&
        (!sync.table || sync.table.version === record.version) &&
        typeof doc.verifiedAt === 'string' && Number.isFinite(Date.parse(doc.verifiedAt));
      const review = record.identityPending || sync?.conflict || record.publicationBlock ||
        ['permission-denied','needs-review','waiting-target'].includes(sync?.phase);
      const issue = record.identityPending ? '客户身份待核对，请先确认归属。' :
        sync?.conflict ? '飞书文档有人工修改，请联系管理员核对版本。' :
        sync?.phase === 'permission-denied' ? '飞书目录缺少写入权限，请核对归档位置或联系管理员。' :
        record.publicationBlock || (sync?.phase === 'waiting-target' ? '飞书归档目录还没有配置。' : '') ||
        (task?.state === 'failed' ? task.issue || '跟进材料整理失败。' : '') ||
        sync?.issue || sync?.tableIssue ||
        (sync?.phase === 'partial' ? '档案正文已写入，客户总表的链接尚未回写。' : '') ||
        (sync?.phase === 'needs-review' ? '档案状态待人工核对。' : '') ||
        (sync?.phase === 'retry' ? '本次归档未完成，系统将自动重试。' : '') ||
        (sync?.synced === true && (!verified || !trusted) ? '回执不完整，暂时无法核验飞书文档。' : '');
      if (issue) return { state:'issue', label:'档案待处理', message:issue,
        settings:editable && record.allowSelfSelectLocation === true && !record.identityPending,
        retry:!!(editable && record.canEdit === true && record.targetConfigured && !review &&
          !active && !record.stale && record.version && record.version === sync?.version && sync?.id &&
          ['partial','retry'].includes(sync.phase)) };
      if (record.picture?.asrFailed) return {state:'issue',label:'转写失败',message:'录音已保存，请在录音详情重试转写。'};
      if (record.picture?.transcribing) return {state:'pending',label:'已保存，转写中'};
      if (record.archiveProgress?.state==='pending') return {state:'pending',label:'已保存，待整理'};
      if (record.archiveProgress?.state==='publishing') return {state:'pending',label:'已建档，待同步'};
      if (active || writing) return { state:'pending', label:active ? '整理档案中' : '正在归档' };
      if (verified && trusted && !record.stale) return { state:'ready', url, at:doc.verifiedAt };
      return null;
    }

    function CustomerArchive({ id, revision, editable, onSettings }) {
      const [state,setState] = useState(null);
      const [open,setOpen] = useState(false);
      const [busy,setBusy] = useState(false);
      const [error,setError] = useState('');
      const [tick,setTick] = useState(0);
      const [checking,setChecking] = useState(false);
      const [checkedAt,setCheckedAt] = useState('');
      const write = useRef(null);
      const serial = useRef(0);
      const endpoint = teamApi + 'followup?' + new URLSearchParams({lead:id});
      const refresh = () => { setChecking(true); setTick(n=>n+1); };
      useEffect(() => {
        setState(null); setOpen(false); setBusy(false); setError(''); setChecking(false); setCheckedAt('');
        return () => { serial.current++; write.current?.abort(); write.current = null; };
      },[id,editable]);
      useEffect(() => {
        if (!id || busy) return;
        const controller = new AbortController();
        const ticket = ++serial.current;
        let timer, polling = false;
        const valid = () => !controller.signal.aborted && serial.current === ticket;
        async function read() {
          if (!valid() || polling || document.hidden) return;
          polling = true;
          clearTimeout(timer);
          try {
            const res = await fetch(endpoint,{ credentials:'same-origin',cache:'no-store',redirect:'error',
              signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]) });
            if (!valid()) return;
            checkSession(res);
            if ([401,403,404,405].includes(res.status)) { setState(null); setOpen(false); return; }
            if (!res.ok) throw new Error();
            const record = await res.json();
            if (!valid()) return;
            const view = archivePresentation(record,id,editable);
            setState({ id,revision,editable,view });
            setCheckedAt(syncClock(Date.now()));
            setError('');
            if (!view || view.state === 'ready') setOpen(false);
            if (view?.state === 'pending') timer = setTimeout(read,5000);
          } catch {
            if (valid()) setState({ id,revision,editable,view:{ state:'issue',label:'档案未更新',message:'未能读取飞书档案状态，请重新检查。' } });
          } finally { polling = false; if (valid()) setChecking(false); }
        }
        const wake = () => { if (!document.hidden) void read(); };
        // Switching quickly between customers should not start an archive
        // lookup for each transient selection.
        timer = setTimeout(read,240);
        document.addEventListener('visibilitychange',wake);
        return () => { clearTimeout(timer); controller.abort(); document.removeEventListener('visibilitychange',wake); };
      }, [id,revision,editable,tick,busy]);
      const view = state?.id === id && state.revision === revision && state.editable === editable ? state.view : null;
      if (!view) return null;
      const label = text => h('span',{className:'v-archive-label'},text);
      if (view.state === 'ready') return h('a',{ className:'v-archive-link', href:view.url, target:'_blank',
        rel:'noopener noreferrer', 'aria-label':'查看飞书档案',title:'上次核验 ' + crmStamp(view.at) },
        visIcon('file-description'), label('查看飞书档案'),visIcon('arrow-up-right'));
      if (view.state === 'pending') return h('span',{className:'v-archive-link',role:'status',title:view.label},
        h('i',{className:'ds-spinner'}),label(view.label));
      async function retry() {
        if (!view.retry || !editable || write.current || busy || checking) return;
        const version = serial.current;
        if (!await askConfirm('重新提交这位客户的已保存档案到飞书？提交后会重新核对回执。','重新提交') ||
            serial.current !== version || write.current) return;
        const controller = write.current = new AbortController();
        setBusy(true); setError('');
        try {
          const res = await fetch(endpoint,{method:'POST',credentials:'same-origin',redirect:'error',
            headers:{'content-type':'application/json'},body:JSON.stringify({id,action:'retry-sync'}),
            signal:AbortSignal.any([controller.signal,AbortSignal.timeout(55000)])});
          if (!controller.signal.aborted) checkSession(res);
          if (!res.ok) throw new Error();
        } catch {
          if (!controller.signal.aborted) setError('提交结果还未确认，正在重新核对档案。请勿连续重试。');
        } finally {
          if (!controller.signal.aborted) { setBusy(false); refresh(); }
          if (write.current === controller) write.current = null;
        }
      }
      return h(Fragment,null,
        visButton(label(view.label), () => setOpen(true), 'v-archive-link v-archive-issue','alert-circle',
          {'aria-label':view.label,title:view.label}),
        open && h(Modal,{title:'飞书档案状态',variant:'archive',onClose:() => setOpen(false)},
          h('div',{className:'line'},h('h2',null,'飞书档案状态'),h(CloseButton,{onClose:()=>setOpen(false)})),
          view.checks && h('div',{className:'sales-acl-stages'},
            ...[['directory','目录'],['incoming','接手人'],['document','原件'],['former','旧人权限']].map(([k,label])=>
              h('span',{key:k,'data-ok':String(view.checks[k])},view.checks[k]?'✓ ':'○ ',label))),
          h('p',{role:'status',className:'v-archive-message'},
            busy ? '正在提交，请等待飞书回执…' : checking ? '正在读取最新回执…' : error || view.message),
          checkedAt && !checking && !busy && h('small',null,'最近检查 ' + checkedAt),
          h('div',{className:'row wrap'},
            visButton('重新检查',refresh,'','refresh',{disabled:busy || checking}),
            view.settings && onSettings && visButton('查看归档位置',()=>{ setOpen(false); onSettings(); },'','settings',{disabled:busy || checking}),
            view.retry && visButton('重试归档',() => void retry(),'primary','upload',{disabled:busy || checking}))));
    }

    // —— 电脑端 V2 客户工作台（今日日程、客户队列、沟通记录与跟进计划）——
    const crmBuckets = { P0_URGENT: '等我回', P1_OVERDUE: '已逾期', P1_DUE: '今天跟进', P2_WAITING: '等客户', P3_CLOSED: '已结案', GRADE_UPDATE: '今日待更新' };
    const crmReasons = { terminal_closed: '已结案', sleeping_waiting: '等待唤醒', sleeping_overdue: '唤醒日已过',
      sleeping_due: '今天需唤醒', never_contacted: '尚未首联', returning: '回流待联系', contact_restricted: '客户已设勿扰',
      touched_today: '今日已跟进', follow_overdue: '跟进已逾期', follow_due: '今天需跟进', waiting: '等待客户回复' };
    const crmStages = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
    const crmGrades = { S: 'S', A: 'A', B: 'B', C: 'C', pending: '待评估' };
    const crmEndReasons = { refused: '明确拒绝', budget: '预算不符', irrelevant: '同行或广告', customer_deleted: '客户删好友' };
    const crmLegacyEnd = { legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' };
    const crmTagKinds = { custom: '自定义', need: '需求', budget: '预算', decision: '决策人', other: '其他' };
    const crmTagCaption = kind => crmTagKinds[kind] || ({ channel: '渠道', product: '产品' })[kind] || kind;
    const crmQuickNotePresets = ['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量'];
    // Contract 5 / P0-02 速记动作与标签强互斥（前端即时兜底，服务端同样强校验）
    function crmToggleQuickNoteTag(list, tag) {
      const current = Array.isArray(list) ? list : [];
      const active = current.includes(tag);
      if (active) return { tags: current.filter(x => x !== tag), clearNextDate: false };
      if (tag === '未接通') {
        return { tags: [...current.filter(x => !['未接通', '已接通', '挖出痛点'].includes(x)), '未接通'], clearNextDate: true };
      }
      if (tag === '已接通' || tag === '挖出痛点') {
        return { tags: [...current.filter(x => x !== '未接通' && x !== tag), tag], clearNextDate: false };
      }
      return { tags: [...current, tag], clearNextDate: false };
    }
    function crmBuildQuickNotePayload({ version, text, noteTags = [], noteNextDate = '', blocked = false, noteActions = false, today = crmToday() }) {
      const isAttempt = noteTags.includes('未接通');
      const cleanedTags = isAttempt
        ? noteTags.filter(t => !['已接通', '挖出痛点'].includes(t))
        : noteTags.filter(t => t !== '未接通');
      const payload = {
        version,
        text: String(text || '').trim(),
        quickTags: cleanedTags,
        source: 'note',
        ...(!blocked && !isAttempt && crmDateOk(noteNextDate) && noteNextDate >= today ? { nextFollowAt: noteNextDate } : {}),
      };
      if (noteActions) {
        payload.action = isAttempt ? 'attempt' : cleanedTags.includes('已接通') ? 'connected' : 'note';
      }
      return payload;
    }
    const crmEventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
      handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注', memo: '客户备注',
      'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
      'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
      'identity-claim': '客户身份认领', touch: '触达记录' };
    const portraitFieldOrder = [
      ['city', '所在城市'],
      ['subject', '经营科目'],
      ['scale', '校区与学员规模'],
      ['needDirection', '核心需求方向'],
      ['blocker', '未转化卡点/顾虑'],
      ['decision', '决策人关系'],
    ];
    Object.assign(v2Messages, {
      CURSOR_INVALID: '分页已失效，已回到第一页。',
      VERSION_CONFLICT: '客户已被别人更新，已刷新为最新内容。',
      NO_SUGGESTION: '这条建议已经处理过了，已刷新。',
      SUGGESTION_CHANGED: '建议已变化，已刷新为最新内容。',
      CRM_NOT_MIGRATED: '这位客户还没迁移到新版跟进，请联系管理员。',
      DEAL_REQUIRED: '请先登记成交。',
      DEAL_REQUEST_CONFLICT: '这次登记与已有成交记录不一致，请刷新核对。',
      CONTACT_RESTRICTED: '客户已设勿扰，暂停主动跟进与军师话术建议。',
      METHOD_NOT_ALLOWED: '这个操作方式不受支持。',
      READ_ONLY: '当前为只读模式，无法保存。',
      WECOM_ACCOUNT_NOT_FOUND: '企微账号不存在或暂无权限。',
      CUSTOMER_CLOSED: '客户已结案，不能安排新的跟进日期。',
      MEDIA_EXPIRED: '原图或录音已过留存期。',
      MEDIA_LINK_INVALID: '查看链接已过期，请刷新后重试。',
      MEDIA_NOT_FOUND: '找不到对应的原图或录音文件。',
      DOSSIER_DISABLED: '当前租户尚未启用 6 维画像档案。',
      EVIDENCE_REVOKED: '该批证据已撤回，请刷新核对。',
      ALREADY_RESOLVED: '记录已处理，请刷新查看。',
      FORBIDDEN_SCOPE: '当前账号无权处理此记录。',
      INVALID_ROW_MAPPING: '截图行号与原图对不上，请重新核对后确认。',
      AMBIGUOUS_ROW_MAPPING: '请刷新到最新版本后再确认这批截图。',
      DIRECTION_REQUIRED: '请先选择每条消息的发送方（客户或销售）。',
      HIGH_RISK_REVIEW_REQUIRED: '这批截图存在风险提示，请展开逐条核对后再确认入档。',
      COACH_REQUEST_IN_PROGRESS: 'AI 军师正在处理相同请求，请稍候。',
      DEAL_NOT_FOUND: '找不到对应的成交记录，请刷新核对。',
      MOMENTS_RETIRED: '朋友圈功能已下线。',
    });

    const crmDateOk = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const at = new Date(value + 'T00:00:00Z');
      return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value;
    };
    const crmDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    const crmToday = (now = Date.now()) => crmDayFormat.format(new Date(now));
    const crmShift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    const crmTomorrow = (now = Date.now()) => crmShift(crmToday(now), 1);
    function crmAddBusinessDays(dateStr, workdays) {
      let cur = dateStr;
      let added = 0;
      while (added < workdays) {
        cur = crmShift(cur, 1);
        const wd = new Date(cur + 'T00:00:00Z').getUTCDay();
        if (wd !== 0 && wd !== 6) added++;
      }
      return cur;
    }
    function crmDue(date, now = Date.now()) {
      if (!crmDateOk(date)) return '';
      if (date === crmToday(now)) return '今天';
      if (date === crmTomorrow(now)) return '明天';
      return Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日';
    }
    const crmClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    function crmStamp(value) {
      if (!value) return '未记录';
      if (crmDateOk(value)) return value;
      let instant = value;
      if (typeof value === 'string') {
        if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) instant = value.replace(' ', 'T') + '+08:00';
        else if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return '未记录';
      }
      const at = new Date(instant);
      return Number.isFinite(+at) ? crmToday(at) + ' ' + crmClock.format(at) : '未记录';
    }

    function crmStagePatch(stage, value, current, now = Date.now()) {
      if (!Object.hasOwn(crmStages, stage)) throw new Error('请选择阶段。');
      const patch = { stage };
      if (stage === 'lost') {
        if (!Object.hasOwn(crmEndReasons, value)) throw new Error('请选择结束原因。');
        patch.terminalReason = value;
      } else if (stage === 'sleeping') {
        if (!crmDateOk(value) || value < crmTomorrow(now)) throw new Error('唤醒日最早为明天。');
        patch.wakeAt = value;
      } else if (stage === 'won') throw new Error('请先登记成交。');
      if (current.stage === 'sleeping' && stage !== 'sleeping') patch.wakeAt = null;
      return patch;
    }
    const crmPlanBlocked = card => card.contactRestricted ? '客户限制联系，不能安排跟进计划。'
      : card.terminalType ? '客户已结案，重新激活后才能安排跟进。' : '';
    const crmErrorAction = ({ status, code }) => status === 404 || ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED'].includes(code) ? 'missing'
      : code === 'CURSOR_INVALID' ? 'firstPage'
        : status === 409 && ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED'].includes(code) ? 'refresh' : 'message';
    const crmDefaultBucket = counts => Object.keys(crmBuckets).find(key => counts?.[key] > 0) || 'P0_URGENT';
    const crmGradeMarks = grade => [grade?.reviewDue && ['待复核 · 今日待更新', 'warn'], grade?.scale === 'chain' && ['连锁', ''],
      grade?.scale === 'small' && ['小校区(封顶B)', ''], grade?.nonTarget && ['非目标', ''], grade?.returning && ['回流客户', '']]
      .filter(Boolean).map(([label, tone]) => h('span', { key: label, className: 'sales-meta-flag', 'data-tone': tone || undefined }, label));

    function crmListQuery(filters, page) {
      const query = new URLSearchParams();
      for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount', 'scope', 'planBucket', 'sort']) {
        if (filters[key] && filters[key] !== 'ALL') query.set(key, filters[key]);
      }
      if (page) { query.set('asOf', page.asOf); query.set('cursor', page.nextCursor); }
      return query;
    }

    async function crmReadFirst(filters, request, signal) {
      const query = { ...filters };
      const read = () => request('/customers?' + crmListQuery(query), { signal });
      let data;
      try {
        data = await read();
      } catch (error) {
        // A legacy host may reject the plan filters. Preserve the account,
        // search and CRM filters. Never retry an access or unrelated error.
        if (signal.aborted || !query.planBucket || error.status !== 400 || error.code !== 'INVALID_ARGUMENT') throw error;
        if (query.sort) {
          delete query.sort;
          return crmReadFirst(query, request, signal);
        }
        const all = query.scope === 'all';
        delete query.scope;
        if (!all) delete query.planBucket;
        try {
          data = await read();
        } catch (fallback) {
          if (!all || signal.aborted || fallback.status !== 400 || fallback.code !== 'INVALID_ARGUMENT') throw fallback;
          delete query.planBucket;
          query.scope = 'all';
          data = await read();
        }
      }
      if (!Array.isArray(data?.items)) throw new Error('客户列表暂时不可用。');
      // Some earlier hosts accept the request but do not group by plan.
      // Keep the accepted query for cursors and never derive totals from one page.
      const legacy = !query.planBucket || !Number.isSafeInteger(data.planCounts?.[query.planBucket]);
      return { data, query, legacy };
    }

    function crmTaskTime(task, state, now) {
      if (state === 'done') return '完成';
      if (state === 'late') {
        const end = task?.end || task?.start;
        const minutes = Math.floor((Date.parse(now) - Date.parse(task?.day + 'T' + end + ':00+08:00')) / 60000);
        return minutes >= 1 && minutes < 60 ? '逾期 ' + minutes + ' 分' :
          minutes >= 60 && minutes < 1440 ? '逾期 ' + Math.floor(minutes / 60) + ' 小时' : '逾期';
      }
      if (state === 'future' && task?.day && now) return crmDue(task.day, now);
      if (task?.start && task.state === 'open' && ['soon', 'later'].includes(state)) return task.start;
      return task ? planBuckets[task.bucket] || '待处理' : '';
    }

    function CrmRow({ card, selected, onOpen, plan, draft, now, shot }) {
      const { bucket, reason, dueDate } = card.actionBucket || {};
      const date = dueDate || card.nextFollowAt;
      const { name, organization } = visName(card);
      const next = plan?.first;
      const actions = plan?.actions || [];
      const readonly = card.readOnly || card.canEdit === false;
      const stopped = card.contactRestricted || card.planBucket === 'stop';
      const closed = card.planRestriction === 'closed' || ['won','lost'].includes(card.terminalType);
      const uncontacted = reason === 'never_contacted' && !stopped && !closed && card.planRestriction !== 'wait';
      const entered = crmStamp(card.enteredAt);
      const added = entered === '未记录' ? '添加时间未记录' : '添加 ' + entered;
      const stage = crmStages[card.stage] || '';
      const meta = [!uncontacted && (crmReasons[reason] || reason), card.nextStep?.trim() && '下一步 · ' + card.nextStep.trim()].filter(Boolean).join(' · ');
      const oldTime = uncontacted ? '未联系' : bucket === 'P1_DUE' ? '今天到期' : crmBuckets[bucket] || '待确认';
      const state = next?.bucket || card.planBucket;
      const time = readonly ? '只读' : stopped ? '勿扰' : closed ? '已结案' : crmTaskTime(next, state, now) || oldTime;
      const reminders = [stage, (card.gradeSuggestion || card.aiPendingSuggestion) && 'AI 建议待确认',
        card.grade?.decayed && '已降级', !next && crmDateOk(date) && '下次 ' + Number(date.slice(5, 7)) + '/' + Number(date.slice(8)),
      ].filter(Boolean);
      const captionText = [organization, !plan && reminders.join(' · ')].filter(Boolean).join(' · ') || stage;
      const tone = readonly || stopped || closed ? 'quiet' : state === 'late' ? 'red' :
        state === 'done' ? 'good' : uncontacted || ['soon', 'later', 'today'].includes(state) ? 'blue' : 'quiet';
      const title = [visTitle(card), card.enteredAt && added, meta, ...reminders, next?.title].filter(Boolean).join(' · ');
      return h('button', { type: 'button', className: 'person' + (selected ? ' on' : ''),
        title, 'aria-pressed': selected, onClick: () => onOpen(card.id) },
        h('span', { className: 'avatar' }, [...name][0]),
        h('div', { className: 'grow' },
          h('div', { className: 'name' }, h('b', { className: 'cut' }, name), visGrade(card),
            h('span', { className: 'push rowTime ' + tone },
              readonly ? visIcon('lock') : state === 'done' ? visIcon('circle-check') : null, time)),
          (!uncontacted || readonly || draft || shot || meta || actions.length > 0) && h('div', { className: 'detail cut jobRow' },
            draft && h('span', { className: 'orange' }, '草稿'),
            shot && h('span', { className: shot === 'pending_confirmation' ? 'orange' : 'muted' },
              shot === 'pending_confirmation' ? '截图待核对' : '截图识别中'),
            readonly || stopped || closed
              ? h('span', { className: 'row muted' }, visIcon(stopped ? 'bell-off' : 'lock'),
                  stopped ? '暂停主动联系' : closed ? stage || '已结案' : (card.ownerName || '同事') + '负责')
              : !actions.length ? h('span', { className: 'cut' }, meta || (uncontacted ? '' : '暂未安排'))
              : actions.map((a, i) => {
                  const [label, icon] = visActions[a.kind] || visActions.check;
                  const done = a.state === 'done';
                  return h(Fragment, { key: a.id }, i > 0 && visIcon('arrow-right'),
                    h('span', { className: 'jobP' + (done ? ' good' : a.bucket === 'late' ? ' red' : '') },
                      visIcon(done ? 'circle-check' : icon), done ? a.kind === 'paper' ? '已发' : '已完成' : label),
                    actions.length === 1 && a.title !== label && h('span', { className: 'cut quiet' }, a.title));
                })),
          h('div', { className: 'line' }, h('small', { className: 'cut' }, captionText),
            h('small', { className: 'cut' }, card.wecomAccountName || card.ownerName || '')),
          card.enteredAt !== undefined && h('div', { className: 'line v-entered' },
            h('small', null, added), uncontacted && time !== '未联系' && h('small', { className: 'blue' }, '未联系'))));
    }

    // 实时 6 维可编辑客户画像（对接 Batch 2 GET/POST /sales/m-api/customers/:id/portrait，空缺项可一键让 AI 军师帮问）
    function CrmPortraitGrid({ id, editable, onSaved, onAskGap = null }) {
      const [portrait, setPortrait] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [editingKey, setEditingKey] = useState('');
      const [draftVal, setDraftVal] = useState('');
      const [saving, setSaving] = useState(false);
      const [notice, setNotice] = useState(null);
      const scope = useRef(null);
      const path = '/customers/' + encodeURIComponent(id) + '/portrait';

      async function load(signal = scope.current?.signal) {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request(path, { signal });
          if (!signal?.aborted) setPortrait(data);
        } catch (failure) {
          if (!signal?.aborted) setError(failure.message || '读取 6 维画像失败');
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setEditingKey(''); setNotice(null);
        void load(controller.signal);
        return () => controller.abort();
      }, [id]);

      async function mutate(changes, msg) {
        if (!portrait?.version || saving) return;
        setSaving(true);
        setNotice(null);
        try {
          const updated = await v2Request(path, { method: 'POST', json: { version: portrait.version, changes }, signal: scope.current?.signal });
          if (scope.current?.signal.aborted) return;
          setPortrait(updated);
          setEditingKey('');
          setNotice({ text: msg });
          onSaved?.(updated);
        } catch (failure) {
          if (scope.current?.signal.aborted) return;
          if (failure.status === 409) {
            await load();
            setNotice({ error: true, text: '画像刚被更新，已自动刷新，请核对后再保存。' });
          } else {
            setNotice({ error: true, text: failure.message || '画像保存失败' });
          }
        } finally {
          if (!scope.current?.signal.aborted) setSaving(false);
        }
      }

      if (loading && !portrait) return caption('正在读取 6 维客户画像…', { role: 'status' });
      if (error && !portrait) return h('div', { className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }), quietButton('重试', { onClick: () => void load() }));
      const fields = portrait?.fields || {};
      const filledCount = portraitFieldOrder.filter(([k]) => Boolean(fields[k]?.value)).length;
      return h('div', { className: 'sales-portrait-wrap' },
        h('div', { className: 'sales-portrait-summary-bar' },
          h('div', { className: 'sales-toolbar' },
            h('strong', { style: { fontSize: '12.5px', color: 'var(--heading)' } }, '6 维客户画像'),
            h('span', { className: 'sales-pill', 'data-tone': filledCount >= 4 ? 'green' : 'blue' }, 'AI 已提取 ' + filledCount + '/6')),
          portrait?.summary && h('p', { className: 'sales-portrait-summary-text' }, portrait.summary)),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-portrait-grid', 'aria-label': '6 维客户画像' },
          ...portraitFieldOrder.map(([key, fallbackLabel]) => {
            const f = fields[key] || {};
            const isEditing = editingKey === key;
            const cands = Array.isArray(f.candidates) ? f.candidates.filter(c => c?.value && c.value !== f.value) : [];
            return h('div', { key, className: 'sales-portrait-card' + (f.value ? '' : ' is-empty-card') },
              h('div', { className: 'sales-portrait-head' },
                h('span', { className: 'sales-portrait-label' }, f.label || fallbackLabel,
                  f.category && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, f.category),
                  f.value && (f.manual
                    ? h('span', { className: 'sales-pill' }, '手动')
                    : h('span', { className: 'sales-pill', 'data-tone': 'blue' }, 'AI'))),
                editable && !isEditing && h('div', { className: 'sales-actions', style: { gap: '4px' } },
                  !f.value && onAskGap && h('button', {
                    type: 'button', className: 'sales-gap-ask-btn', title: '让 AI 军师给出自然了解该维度的提问话术', disabled: saving,
                    onClick: () => onAskGap(f.label || fallbackLabel),
                  }, glyph('sparkle', 11), '帮问'),
                  f.manual && h('button', {
                    type: 'button', className: 'sales-quiet', title: '恢复为 AI 自动提取值', disabled: saving,
                    onClick: () => void mutate({ [key]: { restore: true } }, '已恢复为 AI 自动提取'),
                  }, glyph('undo', 12)),
                  h('button', {
                    type: 'button', className: 'sales-quiet', title: '点击修改', disabled: saving,
                    onClick: () => { setEditingKey(key); setDraftVal(f.value || ''); setNotice(null); },
                  }, glyph('edit', 12), '改'))),
              isEditing
                ? h('form', {
                  className: 'sales-quick-note-row',
                  onSubmit: event => {
                    event.preventDefault();
                    const cleaned = draftVal.trim();
                    if (!cleaned) {
                      setNotice({ error: true, text: '内容不能为空；如需还原为 AI 提取请点左侧恢复按钮。' });
                      return;
                    }
                    void mutate({ [key]: { value: cleaned } }, '画像已保存');
                  },
                },
                h('input', {
                  type: 'text', value: draftVal, maxLength: 60, autoFocus: true, disabled: saving,
                  placeholder: '输入 1–60 字内容',
                  onChange: event => setDraftVal(event.target.value),
                }),
                button(saving ? '存' : '保存', { type: 'submit', className: 'sales-button sales-primary', style: { height: '30px', padding: '0 10px' }, disabled: saving }),
                quietButton('取消', { disabled: saving, onClick: () => { setEditingKey(''); setNotice(null); } }))
                : h('div', { className: 'sales-portrait-val' + (f.value ? '' : ' is-empty') }, f.value || '待沟通明确（AI 自动提取）'),
              f.quote && h('div', { className: 'sales-portrait-quote' }, '“' + f.quote + '”' + (f.at ? ' · ' + crmStamp(f.at) : '')),
              cands.length > 0 && editable && h('div', { className: 'sales-portrait-cand' },
                h('span', null, 'AI 新发现：' + cands[0].value),
                h('button', {
                  type: 'button', className: 'sales-quiet', disabled: saving,
                  onClick: () => void mutate({ [key]: { value: cands[0].value } }, '已采纳 AI 新发现'),
                }, '采纳')));
          })));
    }

    // 统一 PC 客户工作台（整合原「待办」+「全部客户池」+ 两栏客户档案）
    function CrmTodoBoard({ quickShotPicker, drafts, revision, wecomAccount = '', externalSelectedId = '', navParams = null, onSelectCustomer,
      onSyncAccounts, onArchiveSettings, tools = {} }) {
      const [filters, setFilters] = useState({
        scope: navParams?.scope || 'mine',
        planBucket: navParams?.planBucket || 'all',
        sort: 'uncontacted',
        stage: '',
        grade: '',
        q: '',
        wecomAccount,
      });
      const [search, setSearch] = useState('');
      const [page, setPage] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [planRevision, setPlanRevision] = useState(0);
      const [selectedId, setSelectedId] = useState(externalSelectedId || '');
      const [taskFocus, setTaskFocus] = useState(null);
      const noteDrafts = useRef(drafts?.notes || new Map());
      const shotDrafts = useRef(drafts?.shots || new Map());
      const mediaDrafts = useRef(drafts?.media || new Map());
      const [draftIds, setDraftIds] = useState(() => new Set(drafts ?
        [...drafts.notes.keys(), ...drafts.shots.keys(), ...drafts.media.keys()] : []));
      const [scheduleData, setScheduleData] = useState(null);
      const lastSchedule = useRef('');
      const [currentLabel, setCurrentLabel] = useState(null);
      const [sopFilter, setSopFilter] = useState('');
      const [filterOpen, setFilterOpen] = useState(false);
      const [drawer, setDrawer] = useState('');
      const [queue, setQueue] = useState(null);
      const [legacy, setLegacy] = useState(false);
      const [sessionRevoked, setSessionRevoked] = useState(false);
      const cycle = useRef(null);
      const listSeqRef = useRef(0);
      const shell = useRef(null);
      const callScope = useRef(null);
      useEffect(() => {
        const controller = new AbortController();
        callScope.current = controller;
        return () => controller.abort();
      }, []);

      useEffect(() => { if (externalSelectedId && !sessionRevoked) setSelectedId(externalSelectedId); }, [externalSelectedId, sessionRevoked]);
      function onDraftChange(id, dirty) {
        setDraftIds(prev => {
          if (dirty === prev.has(id)) return prev;
          const next = new Set(prev);
          if (dirty) next.add(id); else next.delete(id);
          return next;
        });
      }
      function open(id, task) {
        setTaskFocus(task || null);
        setSelectedId(id);
        onSelectCustomer?.(id);
        // P2-01: 两栏重构后任务落在主栏 profile 标签内，不再启用已下线的旧右栏遮罩 showR
        setDrawer('');
      }
      function resetScroll() {
        const list = shell.current?.querySelector('.v-people');
        if (list) list.scrollTop = 0;
      }
      async function first(next, reset = true) {
        cycle.current?.abort();
        const controller = new AbortController();
        cycle.current = controller;
        const seq = ++listSeqRef.current;
        setLoading(true);
        setError('');
        try {
          const result = await crmReadFirst(next, v2Request, controller.signal);
          if (controller.signal.aborted || listSeqRef.current !== seq) return;
          setSessionRevoked(false);
          setLegacy(result.legacy);
          setFilters(result.query);
          setPage(result.data);
          if (reset) resetScroll();
        } catch (failure) {
          if (!controller.signal.aborted && listSeqRef.current === seq) {
            setPage(null);
            if ([401, 403].includes(failure.status) || Boolean(v2Revocation(failure.code))) {
              setSessionRevoked(true);
              setSelectedId('');
              onSelectCustomer?.('');
            }
            setError(failure.message);
          }
        } finally {
          if (!controller.signal.aborted && listSeqRef.current === seq) setLoading(false);
        }
      }
      async function more() {
        if (!page?.nextCursor || loading) return;
        const controller = cycle.current;
        setLoading(true);
        try {
          const data = await v2Request('/customers?' + crmListQuery(filters, page), { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!Array.isArray(data?.items) || (!legacy && !Number.isSafeInteger(data.planCounts?.[filters.planBucket])))
            throw new Error('客户列表分组已变化，请重新读取。');
          const cards = new Map(page.items.map(card => [card.id, card]));
          for (const card of data.items) cards.set(card.id, card);
          setPage({ ...data, items: [...cards.values()] });
        } catch (failure) {
          if (controller.signal.aborted) return;
          if (crmErrorAction(failure) === 'firstPage') return void first(filters);
          setError(failure.message);
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      useEffect(() => {
        void first({ ...filters, wecomAccount });
        return () => cycle.current?.abort();
      }, [revision, wecomAccount]);
      const appliedNavNonce = useRef('');
      useEffect(() => {
        if (!navParams?.nonce || navParams.nonce === appliedNavNonce.current) return;
        appliedNavNonce.current = navParams.nonce;
        const next = {
          ...filters,
          wecomAccount,
          bucket: 'ALL',
          ...(navParams.planBucket && { planBucket: navParams.planBucket }),
          ...(navParams.scope && { scope: navParams.scope }),
        };
        void first(next);
      }, [navParams?.nonce]);
      useEffect(() => {
        const controller = new AbortController();
        const syncAccounts = () => v2Request('/wecom-accounts', { signal: controller.signal }).then(data => {
          if (!controller.signal.aborted && Array.isArray(data?.accounts)) onSyncAccounts?.(data.accounts);
        }).catch(() => {});
        void syncAccounts();
        window.addEventListener('sales-account-changed', syncAccounts);
        return () => { window.removeEventListener('sales-account-changed', syncAccounts); controller.abort(); };
      }, [revision]);
      useEffect(() => {
        const value = Array.from(search).slice(0, 40).join('');
        if (value === filters.q) return;
        const timer = setTimeout(() => void first({ ...filters, bucket: 'ALL',
          planBucket: legacy ? undefined : 'all', q: value, wecomAccount }), 280);
        return () => clearTimeout(timer);
      }, [search, filters, legacy, wecomAccount]);

      // 链接只决定打开哪位客户，列表始终沿用服务端的跨页顺序。
      const rawItems = page?.items || [];
      const items = !sopFilter ? rawItems
        : sopFilter === 'ai' ? rawItems.filter(c => c.aiPendingSuggestion || c.gradeSuggestion)
          : rawItems.filter(c => c.screenshotUpload?.suggested);
      const activeId = sessionRevoked ? ''
        : (selectedId && (selectedId === externalSelectedId || items.some(c => c.id === selectedId))
          ? selectedId : (externalSelectedId || items[0]?.id || ''));
      const activeCard = items.find(c => c.id === activeId) || null;
      // P1-05: 保留无头跨客户到期提醒与计划摘要订阅（不渲染厚重日程轴，仅到期时轻提醒 + 开放「我的安排」队列）
      const visiblePlanIds = [...new Set([activeId, ...rawItems.slice(-49).map(c => c.id)]
        .filter(cid => cid && /^[A-Za-z0-9_.-]{1,128}$/.test(cid)))].join(',');
      const scheduleQuery = new URLSearchParams({ bucket: 'active', limit: '1' });
      if (wecomAccount) scheduleQuery.set('wecomAccount', wecomAccount);
      if (visiblePlanIds) scheduleQuery.set('visible', visiblePlanIds);
      const scheduleRead = usePlanRead('/customers/followups?' + scheduleQuery, revision + ':' + planRevision);
      useEffect(() => {
        // R-06 / P1-08: 撤权或读取失败时立即清除旧提醒缓存；明确会话/资格撤权时中止在途列表请求、清空客户快照并清除父级选择，阻止旧详情继续挂载
        if (scheduleRead.error) {
          setScheduleData(null);
          const err = scheduleRead.error;
          if ([401, 403].includes(err.status) || Boolean(v2Revocation(err.code))) {
            listSeqRef.current += 1;
            cycle.current?.abort();
            setSessionRevoked(true);
            setPage(null);
            setSelectedId('');
            onSelectCustomer?.('');
            setError(err.message || '当前销售权限已变更，请重新登录。');
          }
        } else {
          setScheduleData(scheduleRead.data || null);
        }
      }, [scheduleRead.data, scheduleRead.error]);
      useEffect(() => {
        if (!scheduleData || legacy) return;
        const signature = JSON.stringify([scheduleData.counts, scheduleData.today, scheduleData.summaryByCustomer]);
        const previous = lastSchedule.current;
        lastSchedule.current = signature;
        if (previous && signature !== previous && !loading && page?.items.length <= 20) void first(filters, false);
      }, [scheduleData]);
      useEffect(() => {
        const onKey = event => {
          if (event.isComposing || event.target?.closest?.('dialog')) return;
          if (event.key === 'Escape') { setDrawer(''); setFilterOpen(false); return; }
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            if (window.innerWidth <= 745) setDrawer('showL');
            requestAnimationFrame(() => shell.current?.querySelector('.search input')?.focus());
            return;
          }
          if (event.metaKey || event.ctrlKey || event.altKey ||
              ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName) || event.target?.isContentEditable) return;
          if (event.key.toLowerCase() === 'n') {
            const note = shell.current?.querySelector('.inputArea .box textarea');
            if (note) { event.preventDefault(); note.focus(); }
          } else if (items.length && ['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            const idx = items.findIndex(c => c.id === activeId);
            const next = Math.min(items.length - 1, Math.max(0, idx + (event.key === 'ArrowDown' ? 1 : -1)));
            open(items[next].id);
            requestAnimationFrame(() => shell.current?.querySelector('.person.on')?.scrollIntoView({ block: 'nearest' }));
          }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [items, activeId]);
      useEffect(() => {
        const root = shell.current;
        if (!root) return;
        let width = window.innerWidth;
        const resize = () => {
          if (width !== window.innerWidth) {
            width = window.innerWidth;
            root.style.removeProperty('--left'); root.style.removeProperty('--right');
            setDrawer('');
          }
        };
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
      }, []);
      function refilter(change) {
        const next = { ...filters, ...change };
        if (legacy) {
          delete next.planBucket;
          delete next.sort;
          if (!next.scope) delete next.scope;
        }
        void first(next);
      }
      function changed() {
        setSelectedId(activeId);
        onSelectCustomer?.(activeId);
        setPlanRevision(n => n + 1);
        void first(filters, false);
      }
      const schedule = () => setQueue({ bucket: 'active' });
      const openPendingCalls = () => {
        const signal = callScope.current?.signal;
        callPendingList({
          request: v2Request,
          signal,
          onSelect: slot => void openPendingCall(slot, v2Request, signal, () => open(slot.customerId)),
        });
      };
      const filtersNode = filterOpen && h(Modal, { title: '客户筛选', onClose: () => setFilterOpen(false) },
        h('div', { className: 'line' }, h('h2', null, '客户筛选'), h(CloseButton, { onClose: () => setFilterOpen(false) })),
        h('div', { className: 'sales-form' },
          h('label', null, '阶段', h('select', { value: filters.stage, onChange: e => refilter({ stage: e.target.value }) },
            h('option', { value: '' }, '全部阶段'), ...Object.entries(crmStages).map(([key,v]) => h('option', { key, value: key }, v)))),
          h('label', null, '评级', h('select', { value: filters.grade, onChange: e => refilter({ grade: e.target.value }) },
            h('option', { value: '' }, '全部评级'), ...Object.entries(crmGrades).map(([key,v]) => h('option', { key, value: key }, v)))),
          h('label', null, '原客户分组', h('select', { value: filters.bucket || 'ALL', onChange: e => refilter({ bucket: e.target.value }) },
            h('option', { value: 'ALL' }, '不限制'), ...Object.entries(crmBuckets).map(([key,v]) => h('option', { key, value: key }, v)))),
          h('label', null, '已加载列表内筛选', h('select', { value: sopFilter, onChange: e => setSopFilter(e.target.value) },
            h('option', { value: '' }, '全部'), h('option', { value: 'ai' }, 'AI 待确认'), h('option', { value: 'upload' }, '建议传图'))),
          h('div', { className: 'row' }, quietButton('重置', { onClick: () => {
            setSopFilter(''); setSearch(''); refilter({ bucket: 'ALL', planBucket: 'all', stage: '', grade: '', q: '' });
          } }), button('完成', { onClick: () => setFilterOpen(false) }))));
      return h('section', { className: 'sales-visual', ref: shell },
        scheduleData?.due?.first && h('div', { className: 'sales-plan-alert', role: 'status' },
          visIcon('clock'), '提醒已到 · ' + scheduleData.due.count + ' 件',
          h('strong', null, scheduleData.due.first.customerName + ' · ' + scheduleData.due.first.title),
          quietButton('查看任务', { onClick: () => open(scheduleData.due.first.customerId, scheduleData.due.first) })),
        queue && h(PlanQueue, {
          key: [queue.bucket, queue.time, wecomAccount].join('/'),
          initial: { ...queue, wecomAccount },
          revision: revision + ':' + planRevision,
          onClose: () => setQueue(null),
          onPick: item => { setQueue(null); open(item.customerId, item); },
        }),
        filtersNode,
        h('div', { className: 'container ' + drawer },
          h(VisualList, { page, items, selected: activeId, summaries: scheduleData?.summaryByCustomer,
            now: scheduleData?.serverNow, drafts: draftIds, filters, search, loading, error,
            onSearch: setSearch, onChange: refilter, onOpen: open, more, showFilters: () => setFilterOpen(true),
            onRetryGrouping: () => void first({ ...filters, bucket:'ALL', scope:'mine', planBucket:'all', sort:'uncontacted' }),
            showAgenda: schedule, agendaCount: scheduleData?.counts?.active ?? null, legacy, currentLabel,
            account: wecomAccount, accounts: tools.accounts || [], onAccount: tools.onAccount,
            onPendingCall: openPendingCalls,
            onShotJob: job => { if (!job.call) shotJobs.want(job.pendingBatchId); setDrawer(''); open(job.customerId); } }),
          activeId ? h(CrmStatusPanel, {
            key: activeId, id: activeId, quickShotPicker, noteDrafts, shotDrafts, draftStore: mediaDrafts, onDraftChange,
            focusTask: taskFocus?.customerId === activeId ? taskFocus : null, onLabel: setCurrentLabel,
            onPlanChanged: changed, onChanged: changed,
            canEdit: activeCard ? (activeCard.canEdit !== false && !activeCard.readOnly) : true,
            drawer, setDrawer, personId: tools.personId, personName:tools.personName, onArchiveSettings,
            onOpenCoach: tools.onOpenCoach,
          }) : h('div', { className: 'empty v-empty' },
            h('div', { style: { marginBottom: '10px' } }, visButton('客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'plain mob', 'users')),
            loading || !page && !error ? '读取客户…' : error ? '客户列表未更新，请重试。' : '从列表选择一位客户。'),
          h('div', { className: 'scrim', onClick: () => setDrawer('') })));
    }

    // 客户卡内多笔成交列表与单点登记/逐笔撤销（Contract 4）
    function CustomerDealsPanel({ id, customerVersion, editable, revision = 0, onChanged, onRegisterDeal, onRevoked }) {
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [busyId, setBusyId] = useState('');
      const [notice, setNotice] = useState(null);
      const scope = useRef(null);
      const mountedRef = useRef(true);
      const revokeSeqRef = useRef(0);
      const activeIdRef = useRef(id);
      activeIdRef.current = id;
      const revokeKeys = useRef(new Map());
      const canWriteRef = useRef(false);
      const path = '/customers/' + encodeURIComponent(id) + '/deals';

      useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
      }, []);

      const items = Array.isArray(state?.items) ? state.items : [];
      const summary = state?.summary || { count: items.length, amount: 0, paid: 0, latest: null };
      const canWrite = Boolean(editable && state && state.canEdit !== false && !state.readOnly);
      canWriteRef.current = canWrite;

      async function load(signal = scope.current?.signal) {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request(path, { signal });
          if (signal?.aborted || activeIdRef.current !== id) return false;
          setState(data);
          return true;
        } catch (failure) {
          if (signal?.aborted || activeIdRef.current !== id) return false;
          // 权限失效或客户不可见时立即清除旧成交快照并通知父级，绝不继续展示旧金额与写按钮
          if ([401, 403, 404].includes(failure.status) ||
              ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_SALES_REVOKED', 'MOBILE_LOGOUT', 'MOBILE_SESSION_INVALID'].includes(failure.code)) {
            setState(null);
            onRevoked?.(failure);
          }
          setError(failure.message || '成交记录读取失败');
          return false;
        } finally {
          if (!signal?.aborted && activeIdRef.current === id) setLoading(false);
        }
      }
      useEffect(() => {
        revokeSeqRef.current += 1;
        revokeKeys.current.clear();
        setState(null);
        setBusyId('');
      }, [id]);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        revokeSeqRef.current += 1;
        setNotice(null);
        setBusyId('');
        void load(controller.signal);
        return () => {
          controller.abort();
          revokeSeqRef.current += 1;
          if (mountedRef.current) setBusyId('');
        };
      }, [id, customerVersion, revision]);

      async function revokeDeal(item) {
        if (!canWriteRef.current || busyId) return;
        const startSignal = scope.current?.signal;
        const seq = ++revokeSeqRef.current;
        const reason = await askText('请填写撤销这笔成交的原因（如退款、登记有误，最多 200 字）：', '输入撤销原因（必填）');
        const cleaned = reason?.trim();
        if (!cleaned || !canWriteRef.current || startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
        if (Array.from(cleaned).length > 200) {
          setNotice({ error: true, text: '撤销原因最多 200 字。' });
          return;
        }
        // P0-08 / R-04: 同一笔成交+相同原因在结果未确认（断网/超时/5xx/HTTP 200 响应截断）时复用同一个 requestId
        const attemptKey = item.id + '\0' + cleaned;
        const requestId = revokeKeys.current.get(attemptKey) || crypto.randomUUID();
        revokeKeys.current.set(attemptKey, requestId);
        setBusyId(item.id);
        setNotice(null);
        try {
          await v2Request(path + '/revoke', {
            method: 'POST',
            signal: startSignal,
            json: {
              version: state?.version ?? customerVersion,
              requestId,
              dealId: item.id,
              reason: cleaned,
            },
          });
          if (startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          if (revokeKeys.current.get(attemptKey) === requestId) revokeKeys.current.delete(attemptKey);
          setNotice({ text: '已撤销成交记录，相关日报与总表数据将按最新记录同步。' });
          const ok = await load(startSignal);
          if (!ok || startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          onChanged?.();
        } catch (failure) {
          if (startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          const uncertain = ['NETWORK_ERROR', 'REQUEST_TIMEOUT', 'INVALID_RESPONSE'].includes(failure.code) || (failure.status >= 500 && failure.status < 600);
          if (!uncertain && revokeKeys.current.get(attemptKey) === requestId) revokeKeys.current.delete(attemptKey);
          // R-03 / P1-02: 区分 DEAL_NOT_FOUND（仅单笔成交不存在，刷新成交列表不删客户卡）与客户不存在/撤权
          if (failure.code === 'DEAL_NOT_FOUND') {
            await load(startSignal);
          } else if (failure.status === 401 || (failure.status === 404 && failure.code !== 'DEAL_NOT_FOUND') ||
              ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED', 'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT', 'MOBILE_SESSION_INVALID'].includes(failure.code)) {
            canWriteRef.current = false;
            setState(null);
            onRevoked?.(failure);
          } else if (failure.status === 403 || failure.code === 'READ_ONLY') {
            canWriteRef.current = false;
            setState(prev => (prev ? { ...prev, canEdit: false, readOnly: true } : null));
            onRevoked?.(failure);
          } else if (failure.status === 409 && failure.code === 'VERSION_CONFLICT') {
            await load(startSignal);
          }
          if (startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          setNotice({
            error: true,
            text: uncertain
              ? (failure.message || '撤销结果未确认。') + ' 保持相同原因重试将复用同一请求键，不会重复提交。'
              : (failure.message || '撤销失败，请刷新核对。'),
          });
        } finally {
          // P1-04: 仅当本次操作代次仍是当前最新操作时才释放 busyId，绝不让旧请求清掉新请求的忙碌态
          if (mountedRef.current && revokeSeqRef.current === seq && activeIdRef.current === id) setBusyId('');
        }
      }

      const money = value => '¥' + Number(value || 0).toLocaleString('zh-CN');

      return h('section', { className: 'v-deals-stack', 'aria-label': '客户成交记录' },
        h('div', { className: 'line' },
          h('strong', { style: { fontSize: '14px' } }, '已确认成交记录'),
          canWrite && button('+ 登记成交', {
            className: 'sales-button sales-primary',
            disabled: Boolean(busyId),
            onClick: () => { if (canWriteRef.current) onRegisterDeal?.(); },
          })),
        loading && !state && h(ReadStatus, { text: '正在读取成交记录…', compact: true }),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }), quietButton('重试', { onClick: () => void load() })),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        state && h('div', { className: 'v-deals-summary' },
          h('div', null, h('small', null, '累计成交单数'), h('strong', null, (summary.count ?? items.length) + ' 单')),
          h('div', null, h('small', null, '累计成交金额'), h('strong', null, money(summary.amount))),
          h('div', null, h('small', null, '累计已收款'), h('strong', null, money(summary.paid))),
          h('div', null, h('small', null, '最近成交日期'), h('strong', null, summary.latest?.date || items[0]?.date || '—'))),
        state && !items.length && caption(canWrite ? '暂无确认成交记录。支持同一客户登记多笔（如定金+尾款或续费）。' : '暂无确认成交记录。'),
        ...items.map(item => h('article', { key: item.id, className: 'v-deal-item' },
          h('div', { className: 'v-deal-main' },
            h('strong', null, item.product || '成交记录'),
            h('small', null, [item.date, item.ownerName, item.wecomAccountName].filter(Boolean).join(' · '))),
          h('div', { className: 'v-deal-side' },
            h('div', { style: { textAlign: 'right' } },
              h('strong', null, money(item.amount)),
              h('div', null, h('small', null, '已收 ' + money(item.paid)))),
            canWrite && item.canRevoke === true && quietButton(busyId === item.id ? '撤销中…' : '撤销', {
              disabled: Boolean(busyId),
              onClick: () => void revokeDeal(item),
            })))));
    }

    // 页内在职客户移交弹窗：严格调用 POST /office-api/wecom/transfers，先读待办再按身份决定是否查候选人
    function CustomerTransferModal({ id, customerName, canOffer = false, onClose, onTransferred }) {
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [busy, setBusy] = useState(false);
      const [pending, setPending] = useState([]);
      const [options, setOptions] = useState([]);
      const [lookupVersion, setLookupVersion] = useState(null);
      const scope = useRef(null);
      const mountedRef = useRef(true);
      const opSeqRef = useRef(0);
      const activeIdRef = useRef(id);
      activeIdRef.current = id;
      const canOfferRef = useRef(canOffer);
      canOfferRef.current = canOffer;
      useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
      }, []);

      async function callTransfer(action, body = {}, signal = scope.current?.signal) {
        const response = await fetch('/office-api/wecom/transfers', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ action, ...body }),
          signal,
        });
        let data = {};
        try { data = await response.json(); } catch { data = {}; }
        if (!response.ok) {
          const msg = [401, 404].includes(response.status)
            ? '请从公司办公入口登录销售岗位后发起客户交接。'
            : (data.error || '客户交接服务暂不可用，请稍后重试。');
          throw Object.assign(new Error(msg), { status: response.status, code: data.code });
        }
        return data;
      }

      async function load(signal = scope.current?.signal) {
        setLoading(true);
        setError('');
        try {
          const listData = await callTransfer('list', { search: customerName || '' }, signal);
          if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
          const pendingRows = (listData.pending || []).filter(item => item.customerId === id);
          setPending(pendingRows);
          // 已有待确认交接或非当前负责人（如接手人）时不调 lookup，避免后端 409 覆盖待办列表
          if (!canOfferRef.current || pendingRows.length > 0) {
            setOptions([]);
            setLookupVersion(null);
            return true;
          }
          try {
            const lookupData = await callTransfer('lookup', { customerId: id }, signal);
            if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
            setOptions(Array.isArray(lookupData.options) ? lookupData.options : []);
            setLookupVersion(lookupData.version ?? null);
          } catch (lookupFailure) {
            if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
            if (lookupFailure.status === 409) {
              const latestList = await callTransfer('list', { search: customerName || '' }, signal);
              if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
              setPending((latestList.pending || []).filter(item => item.customerId === id));
              setOptions([]);
              setLookupVersion(null);
            } else {
              setError(lookupFailure.message);
            }
          }
          return true;
        } catch (failure) {
          if (!signal?.aborted && scope.current?.signal === signal && activeIdRef.current === id) setError(failure.message);
          return false;
        } finally {
          if (!signal?.aborted && scope.current?.signal === signal && activeIdRef.current === id) setLoading(false);
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        opSeqRef.current += 1;
        setBusy(false);
        void load(controller.signal);
        return () => {
          controller.abort();
          opSeqRef.current += 1;
          if (mountedRef.current) setBusy(false);
        };
      }, [id, canOffer]);

      async function offerTo(target) {
        if (busy || !canOfferRef.current) return;
        // R-03 / P1-03: 绑定发起时的控制器、权限引用与操作代次；确认前或请求在途降权均立即终止并复位 busy
        const startSignal = scope.current?.signal;
        const seq = ++opSeqRef.current;
        const ok = await askConfirm('确认将「' + customerName + '」交给 ' + target.name + ' 继续服务？\n对方确认前仍由你负责，不会在企微重复转移好友。', '发起交接');
        if (!ok || !canOfferRef.current || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
        setBusy(true);
        setError('');
        try {
          await callTransfer('offer', { customerId: id, to: target.userId, receiverId: target.receiverId, version: lookupVersion }, startSignal);
          if (startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          setNotice('已发起交接，等待对方确认。');
          const loaded = await load(startSignal);
          if (!loaded || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          onTransferred?.();
        } catch (failure) {
          if (!startSignal?.aborted && scope.current?.signal === startSignal && opSeqRef.current === seq && activeIdRef.current === id) setError(failure.message);
        } finally {
          if (mountedRef.current && opSeqRef.current === seq && activeIdRef.current === id) setBusy(false);
        }
      }

      async function handlePending(item, action, label) {
        if (busy) return;
        const startSignal = scope.current?.signal;
        const seq = ++opSeqRef.current;
        const ok = await askConfirm('确认' + label + '「' + item.name + '」的交接申请？', label);
        if (!ok || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
        setBusy(true);
        setError('');
        try {
          await callTransfer(action, { customerId: item.customerId, id: item.id }, startSignal);
          if (startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          setNotice(action === 'accept' ? '已确认接手该客户。' : '已处理该交接申请。');
          const loaded = await load(startSignal);
          if (!loaded || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          onTransferred?.();
        } catch (failure) {
          if (!startSignal?.aborted && scope.current?.signal === startSignal && opSeqRef.current === seq && activeIdRef.current === id) setError(failure.message);
        } finally {
          if (mountedRef.current && opSeqRef.current === seq && activeIdRef.current === id) setBusy(false);
        }
      }

      return h(Modal, { title: '在职客户交接', onClose: () => { if (!busy) onClose(); } },
        h('div', { className: 'line' }, h('h2', null, '在职客户交接 · ' + customerName), h(CloseButton, { onClose: () => { if (!busy) onClose(); } })),
        h('div', { className: 'v-pop' },
          caption('双方都保留企微好友时，由原销售发起、接手人确认。企微后台直接移交的客户请由管理员核对回执。'),
          loading && h(ReadStatus, { text: '正在核实交接状态与好友关系…', compact: true }),
          notice && caption(notice, { role: 'status', className: 'sales-feedback' }),
          error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          pending.length > 0 && h('div', { className: 'v-transfer-list' },
            h('strong', null, '进行中的交接'),
            ...pending.map(item => h('div', { key: item.id, className: 'v-transfer-card' },
              h('div', null, item.sender + '（' + item.from + '）→ ' + item.receiver + '（' + item.to + '）'),
              item.stale && caption('资料已变化，请撤回或退回后重新发起。'),
              h('div', { className: 'sales-actions' },
                item.side === 'receiver' && !item.stale && button('确认接手', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void handlePending(item, 'accept', '确认接手') }),
                item.side === 'receiver' && quietButton('退回交接', { disabled: busy, onClick: () => void handlePending(item, 'decline', '退回交接') }),
                item.side === 'sender' && quietButton('撤回交接', { disabled: busy, onClick: () => void handlePending(item, 'cancel', '撤回交接') }))))),
          !loading && !error && canOffer && pending.length === 0 && (options.length > 0
            ? h('div', { className: 'v-transfer-list' },
              h('strong', null, '可接手的在职同事'),
              ...options.map(opt => h('div', { key: opt.userId + ':' + opt.receiverId, className: 'v-transfer-card' },
                h('div', { className: 'line' },
                  h('span', null, h('b', null, opt.name), ' · ', opt.account, '（', String(opt.userId || '').slice(-6), '）'),
                  button('交给 TA', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void offerTo(opt) })))))
            : caption('没有其他已核验的在职好友接待人。企微已移交的客户请由管理员核对回执。')),
          !loading && !error && !canOffer && pending.length === 0 &&
            caption('暂无待你处理的在职交接申请。')));
    }

    // 编辑表单（内嵌在状态卡下方）
    function CrmEditor({ type, card, suggestion, busy, onSave, onCancel }) {
      const [stage, setStage] = useState(card.stage);
      const [gradeValue, setGradeValue] = useState(/^[SABC]$/.test(card.grade?.grade) ? card.grade.grade : '');
      const [quoteChoices, setQuoteChoices] = useState([]);
      const [quoteLoading, setQuoteLoading] = useState(false);
      const [selectedQuoteId, setSelectedQuoteId] = useState('');
      const [tags, setTags] = useState(() => (card.tags || []).map(({ kind, value }) => ({ kind, value })));
      const [tagKind, setTagKind] = useState('custom');
      const [tagValue, setTagValue] = useState('');
      const [error, setError] = useState('');
      const today = crmToday();
      const tomorrow = crmTomorrow();
      const [wakeDate, setWakeDate] = useState(() => (type === 'wake'
        ? (suggestion?.wakeAt >= tomorrow ? suggestion.wakeAt : tomorrow)
        : (card.wakeAt && card.wakeAt >= tomorrow ? card.wakeAt : tomorrow)));
      const [planDate, setPlanDate] = useState(() => card.nextFollowAt || '');
      const requestId = useRef(null);
      requestId.current ??= crypto.randomUUID();
      useEffect(() => {
        if (type !== 'grade' || !card?.id) return;
        const controller = new AbortController();
        setQuoteLoading(true);
        setSelectedQuoteId('');
        (async () => {
          const res = await v2Request('/customers/' + encodeURIComponent(card.id) + '/evidence?limit=30', { signal: controller.signal });
          if (controller.signal.aborted) return;
          const msgList = [];
          for (const msg of Array.isArray(res?.messages) ? res.messages : []) {
            // P0-01: 严格读取真实接口字段 messages[].content，且仅允许未撤销的 screenshot_vlm 客户来信
            const text = typeof msg?.content === 'string' ? msg.content.trim() : '';
            if (msg?.source === 'screenshot_vlm' && msg.direction === 'incoming' && !msg.revokedAt && msg.id != null && text) {
              msgList.push({
                key: 'shot:' + msg.id,
                source: 'screenshot',
                evidenceId: String(msg.id),
                quote: text.slice(0, 160),
                at: msg.occurredAt,
                prefix: '[截图] ',
              });
            }
          }
          // P0-01: 独立扫描最多 10 条已核验且具备合法整数 transcriptVersion 的录音（每条最多翻 5 页），不被截图数量挤占
          const recList = [];
          const readyRecs = (Array.isArray(res?.recordings) ? res.recordings : [])
            .filter(rec => rec?.recordingId && rec.state === 'ready' && !rec.revokedAt &&
              rec.kind !== 'markdown' && !String(rec.recordingId).startsWith('md-') &&
              rec.speakerReviewPending !== true && Number.isSafeInteger(rec.transcriptVersion))
            .slice(0, 10);
          for (const rec of readyRecs) {
            if (controller.signal.aborted || recList.length >= 24) break;
            let offset = 0;
            for (let pageNo = 0; pageNo < 5 && !controller.signal.aborted && recList.length < 24; pageNo += 1) {
              const q = new URLSearchParams({
                recordingId: rec.recordingId,
                offset: String(offset),
                version: String(rec.transcriptVersion),
              });
              let tr = null;
              try {
                tr = await v2Request('/customers/' + encodeURIComponent(card.id) + '/followups/transcript?' + q, { signal: controller.signal });
              } catch { break; }
              if (!tr || controller.signal.aborted) break;
              // P0-01: 原始版本与返回版本均须为安全整数且严格相等，且 reviewed === true、未待核对、归属同一录音
              if (tr.recordingId !== rec.recordingId || tr.reviewed !== true || tr.speakerReviewPending === true ||
                  !Number.isSafeInteger(tr.version) || tr.version !== rec.transcriptVersion) break;
              for (const line of Array.isArray(tr.lines) ? tr.lines : []) {
                const text = typeof line?.text === 'string' ? line.text.trim() : '';
                if (!text || line.speaker !== '客户' || line.scene !== '客户沟通' || line.side !== '客户方' || line.primary !== true || !Number.isSafeInteger(line.index)) continue;
                recList.push({
                  key: 'rec:' + rec.recordingId + ':' + line.index,
                  source: 'recording',
                  evidenceId: 'recording:' + rec.recordingId + ':' + line.index,
                  recordingId: rec.recordingId,
                  transcriptVersion: tr.version,
                  segmentId: line.index,
                  quote: text.slice(0, 160),
                  at: tr.occurredAt || rec.occurredAt,
                  prefix: '[核验录音] ',
                });
              }
              if (!Number.isSafeInteger(tr.nextOffset) || tr.nextOffset <= offset) break;
              offset = tr.nextOffset;
            }
          }
          const list = [...msgList, ...recList];
          list.sort((a, b) => (Date.parse(b.at || 0) || 0) - (Date.parse(a.at || 0) || 0));
          setQuoteChoices(list.slice(0, 16));
        })()
          .catch(() => { if (!controller.signal.aborted) setQuoteChoices([]); })
          .finally(() => { if (!controller.signal.aborted) setQuoteLoading(false); });
        return () => controller.abort();
      }, [type, card?.id]);
      const quickDates = [
        ['明天', tomorrow],
        ['+3 工作日', crmAddBusinessDays(today, 3)],
        ['+7 天', crmShift(today, 7)],
      ];
      const quickDateRow = (current, setter) => h('div', { className: 'sales-quick-chips', role: 'group', 'aria-label': '快捷日期' },
        ...quickDates.map(([label, val]) => h('button', {
          key: label, type: 'button', className: 'sales-quick-chip',
          'aria-pressed': current === val,
          onClick: () => setter(val),
        }, label)));
      const field = (label, control) => h('label', null, label, control);
      const option = (value, label) => h('option', { key: value, value }, label);
      const select = (name, labels, value, placeholder, props = {}) => h('select', { name, defaultValue: value ?? '', ...props },
        placeholder !== undefined && option('', placeholder), ...Object.entries(labels).map(([key, label]) => option(key, label)));
      function addTag() {
        const value = tagValue.trim();
        if (!value) return tags;
        if (tags.length >= 30) throw new Error('最多保留 30 个标签。');
        const next = tags.some(tag => tag.kind === tagKind && tag.value === value) ? tags : [...tags, { kind: tagKind, value }];
        setTags(next);
        setTagValue('');
        return next;
      }
      function read(form) {
        const get = name => form.get(name);
        if (type === 'stage') {
          if (stage === 'won') return { openDeal: true };
          return { endpoint: 'crm', body: { patch: crmStagePatch(stage, stage === 'lost' ? get('terminalReason') : get('wakeAt'), card) } };
        }
        if (type === 'plan') return { endpoint: 'crm', body: { patch: { nextFollowAt: get('nextFollowAt') || null, nextStep: get('nextStep').trim() || null } } };
        if (type === 'grade') {
          const picked = get('sabcGrade') || gradeValue;
          if (!/^[SABC]$/.test(picked)) throw new Error('请选择评级。');
          const patch = { sabcGrade: picked, gradeReason: get('gradeReason').trim() };
          if (/^[SAB]$/.test(picked)) {
            const chosen = quoteChoices.find(item => item.key === selectedQuoteId);
            if (!chosen) throw new Error('定为 S/A/B 级必须选择一条已核验的客户本人原话作为依据。');
            patch.gradeEvidence = chosen.source === 'recording'
              ? {
                source: 'recording',
                evidenceId: chosen.evidenceId,
                recordingId: chosen.recordingId,
                transcriptVersion: chosen.transcriptVersion,
                segmentId: chosen.segmentId,
                quote: chosen.quote,
              }
              : {
                source: 'screenshot',
                evidenceId: chosen.evidenceId,
                quote: chosen.quote,
              };
          }
          return { endpoint: 'crm', body: { patch } };
        }
        if (type === 'tags') return { endpoint: 'crm', body: { patch: { tags: addTag() } } };
        if (type === 'wake') return { endpoint: 'crm/suggestion', body: { signature: suggestion.signature, decision: 'accept',
          wakeAt: crmStagePatch('sleeping', get('wakeAt'), card).wakeAt } };
        const amount = Number(get('amount'));
        const paid = Number(get('paid') || 0);
        if (!(amount > 0)) throw new Error('请填写成交金额。');
        if (paid < 0 || paid > amount) throw new Error('已付金额不能超过成交金额。');
        if (!crmDateOk(get('date')) || get('date') > today) throw new Error('成交日期不能晚于今天。');
        return { endpoint: 'deals', body: { requestId: requestId.current, amount, paid, date: get('date'), product: get('product').trim() } };
      }
      async function submit(event) {
        event.preventDefault();
        setError('');
        let data;
        try { data = read(new FormData(event.currentTarget)); }
        catch (failure) { return setError(failure.message); }
        try { await onSave(type, data); }
        catch (failure) {
          setError(type === 'deal' && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(failure.code)
            ? failure.message + ' 登记结果未确认，请保留此表单并重试。' : failure.message);
        }
      }
      const titles = { stage: '改阶段', plan: '跟进计划', grade: '评级', tags: '标签', deal: '登记成交', wake: '采纳休眠建议' };
      return h('form', { className: 'sales-soft-card sales-form sales-v2-editor', onSubmit: submit, 'aria-label': titles[type] },
        h('strong', null, titles[type]),
        type === 'stage' && h(Fragment, null,
          field('客户阶段', h('select', { value: stage, onChange: event => setStage(event.target.value) },
            ...Object.entries(crmStages).map(([key, label]) => option(key, label)))),
          stage === 'lost' && field('结束原因', select('terminalReason', crmEndReasons, crmEndReasons[card.terminalReason] ? card.terminalReason : '', '请选择原因', { required: true })),
          stage === 'sleeping' && h(Fragment, null,
            field('唤醒日', h('input', { name: 'wakeAt', type: 'date', min: tomorrow, value: wakeDate, onChange: event => setWakeDate(event.target.value), required: true })),
            quickDateRow(wakeDate, setWakeDate)),
          stage === 'won' && caption('成交需要先登记金额，保存后会进入登记成交。')),
        type === 'plan' && h(Fragment, null,
          h('div', { className: 'sales-daily-plan' },
            field('下次跟进日', h('input', { name: 'nextFollowAt', type: 'date', value: planDate, onChange: event => setPlanDate(event.target.value) })),
            field('下一步', h('input', { name: 'nextStep', maxLength: 200, defaultValue: card.nextStep || '' }))),
          quickDateRow(planDate, setPlanDate),
          caption('两项都清空即取消计划。')),
        type === 'grade' && h(Fragment, null,
          h('div', { className: 'sales-daily-plan' },
            field('评级', h('select', { name: 'sabcGrade', value: gradeValue, required: true, onChange: event => setGradeValue(event.target.value) },
              option('', '请选择'), ...Object.entries({ S: 'S 级', A: 'A 级', B: 'B 级', C: 'C 级' }).map(([k, lbl]) => option(k, lbl)))),
            field('理由（选填）', h('input', { name: 'gradeReason', maxLength: 200 }))),
          /^[SAB]$/.test(gradeValue) && h('div', { className: 'sales-form' },
            field('客户本人原话依据（S/A/B 级必填）', h('select', {
              value: selectedQuoteId,
              required: true,
              disabled: quoteLoading || busy,
              onChange: event => setSelectedQuoteId(event.target.value),
            },
            option('', quoteLoading ? '正在读取客户原话…' : quoteChoices.length ? '请选择一条已核验的客户本人原话' : '暂无可引用的客户原话'),
            ...quoteChoices.map(item => option(item.key, (item.prefix || '') + '「' + item.quote.slice(0, 48) + '」' + (item.at ? ' · ' + crmStamp(item.at) : ''))))),
            !quoteLoading && !quoteChoices.length && caption('S/A/B 评级须有客户本人原话依据；若尚未入档，请先上传聊天截图或完成录音发言人核对。'))),
        type === 'tags' && h(Fragment, null,
          tags.length ? h('div', { className: 'sales-actions' }, ...tags.map((tag, index) => h('span', { key: tag.kind + tag.value, className: 'sales-pill' },
            crmTagCaption(tag.kind) + ' · ' + tag.value,
            h('button', { type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除标签 ' + tag.value,
              onClick: () => setTags(list => list.filter((_, at) => at !== index)) }, '×')))) : caption('还没有标签。'),
          h('div', { className: 'sales-daily-plan' },
            field('标签类型', h('select', { value: tagKind, onChange: event => setTagKind(event.target.value) },
              ...Object.entries(crmTagKinds).map(([key, label]) => option(key, label)))),
            field('标签内容', h('input', { value: tagValue, maxLength: 60, onChange: event => setTagValue(event.target.value) }))),
          h('div', null, quietButton('添加标签', { onClick: () => { try { addTag(); } catch (failure) { setError(failure.message); } } }))),
        type === 'wake' && h(Fragment, null,
          field('确认唤醒日', h('input', { name: 'wakeAt', type: 'date', min: tomorrow, required: true, value: wakeDate, onChange: event => setWakeDate(event.target.value) })),
          quickDateRow(wakeDate, setWakeDate)),
        type === 'deal' && h('div', { className: 'sales-daily-plan' },
          field('成交金额（元）', h('input', { name: 'amount', type: 'number', min: '0.01', step: '0.01', required: true, defaultValue: suggestion?.amount ?? '' })),
          field('已付金额（元）', h('input', { name: 'paid', type: 'number', min: '0', step: '0.01' })),
          field('成交日期', h('input', { name: 'date', type: 'date', max: today, defaultValue: today, required: true })),
          field('产品（选填）', h('input', { name: 'product', maxLength: 40, defaultValue: suggestion?.product ?? '' }))),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        h('div', { className: 'sales-actions' },
          button(busy ? '保存中…' : type === 'deal' ? '确认登记' : type === 'stage' && stage === 'won' ? '去登记成交' : '保存',
            { type: 'submit', className: 'sales-button sales-primary', disabled: busy || (type === 'grade' && /^[SAB]$/.test(gradeValue) && !selectedQuoteId) }),
          button('取消', { disabled: busy, onClick: onCancel })));
    }

    function CrmStatusPanel({ id, canEdit, onChanged, onArchiveSettings, focusTask, onPlanChanged, quickShotPicker, noteDrafts, shotDrafts, onLabel, draftStore, onDraftChange, drawer, setDrawer, personId, personName, onOpenCoach }) {
      const [detail, setDetail] = useState(null);
      const [error, setError] = useState('');
      const [gone, setGone] = useState(false);
      const [editor, setEditor] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [activeTab, setActiveTab] = useState('portrait');
      const previousNote = noteDrafts?.current?.get(id);
      const [popup, setPopup] = useState(null);
      const [noteTags, setNoteTags] = useState(previousNote?.tags || []);
      const [noteNextDate, setNoteNextDate] = useState(previousNote?.next || '');
      const [noteBusy, setNoteBusy] = useState(false);
      const [tagInput, setTagInput] = useState('');
      const [tagSuggestions, setTagSuggestions] = useState([]);
      const [evidenceRevision, setEvidenceRevision] = useState(0);
      const [focusPanel, setFocusPanel] = useState(false);
      const [centerFeed, setCenterFeed] = useState('chat');
      const [jump, setJump] = useState(null);
      const [pipelineReceipt, setPipelineReceipt] = useState('');
      const [transferOpen, setTransferOpen] = useState(false);
      const [dealsRevision, setDealsRevision] = useState(0);
      const [revokedWrite, setRevokedWrite] = useState(false);
      const scope = useRef(null);
      const registered = useRef(null);
      const version = useRef(null);
      const toolsRef = useRef(null);
      const latestRead = useRef(0);
      const lastProjection = useRef(null);
      const noteRequest = useRef(null);
      const path = '/customers/' + encodeURIComponent(id);
      function showRail(tab = 'portrait') {
        if (tab === 'coach' && onOpenCoach) { onOpenCoach(id); return; }
        setActiveTab(tab);
        setCenterFeed('profile');
      }
      function openPopup(value) {
        if (toolsRef.current) toolsRef.current.open = false;
        setPopup(value);
      }

      async function load(signal = scope.current?.signal) {
        const ticket = ++latestRead.current;
        try {
          const data = await v2Request(path, { signal });
          if (signal?.aborted || ticket !== latestRead.current) return null;
          if (!data?.customer || data.customer.id !== id) throw new Error('客户资料不一致，请重新读取。');
          version.current = data.version;
          setRevokedWrite(false);
          setDetail(data);
          onLabel?.({ id, name: data.customer?.name || '当前客户' });
          setError('');
          return data;
        } catch (failure) {
          if (signal?.aborted || ticket !== latestRead.current) return null;
          if (crmErrorAction(failure) === 'missing' || [401, 403].includes(failure.status)) {
            onLabel?.(null);
            noteDrafts?.current?.delete(id);
            draftStore?.current?.delete(id);
            shotDrafts?.current?.delete(id);
            setDetail(null);
            setEditor(null);
            setTransferOpen(false);
            setGone(true);
          }
          else setError(failure.message);
          return null;
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setDetail(null); setGone(false); setRevokedWrite(false); setEditor(null); setNotice(null); setError('');
        setActiveTab('portrait'); setCenterFeed('chat');
        setPipelineReceipt(''); setTransferOpen(false);
        registered.current = null;
        void load(controller.signal);
        v2Request('/tags/suggestions', { signal: controller.signal }).then(data => {
          if (controller.signal.aborted) return;
          const hot = Array.isArray(data?.customHot) ? data.customHot.map(item => typeof item === 'string' ? item : item?.tag).filter(Boolean) : [];
          setTagSuggestions(hot.slice(0, 8));
        }).catch(() => {});
        return () => controller.abort();
      }, [id]);

      useEffect(() => {
        if (!focusTask) return;
        setActiveTab('portrait');
        setCenterFeed('profile');
        setFocusPanel(['done','cancel'].includes(focusTask.state));
      }, [focusTask]);
      const mayWrite = Boolean(!revokedWrite && canEdit && detail && detail.canEdit !== false && !detail.readOnly &&
        !detail.customer?.readOnly && detail.customer?.canEdit !== false);
      const plan = useCustomerPlan({ id, customerName: detail?.customer?.name, editable: mayWrite, revision: evidenceRevision, focusTask,
        onChanged: () => onPlanChanged?.(), ready: !!detail && !gone });
      const liveEditable = Boolean(!revokedWrite && mayWrite && plan.data?.canEdit !== false);
      const editableRef = useRef(liveEditable);
      editableRef.current = liveEditable;
      // P0-07 / R-03: 动态撤权或转交降为只读时，立即关闭已打开的编辑弹窗并阻止旧回调写入
      useEffect(() => {
        if (!liveEditable) {
          setEditor(null);
        }
      }, [liveEditable]);
      useEffect(() => {
        const next = plan.data;
        if (!next || gone || busy || noteBusy || editor) return;
        const prior = lastProjection.current;
        lastProjection.current = next;
        if (prior && prior.mediaRevision !== next.mediaRevision) {
          setJump(null);
          setEvidenceRevision(n => n + 1);
        }
        const newer = Number.isSafeInteger(next.customerVersion) && next.customerVersion > version.current;
        const profileChanged = prior && prior.profile?.org !== next.profile?.org;
        if (newer) void load();
        if (newer || profileChanged) onChanged?.();
      }, [plan.data, gone, busy, noteBusy, editor]);
      useEffect(() => {
        if (!noteDrafts?.current || !detail || gone) return;
        if (!mayWrite) shotDrafts?.current?.delete(id);
        if (mayWrite && (noteTags.length || noteNextDate))
          noteDrafts.current.set(id, { tags: noteTags, next: noteNextDate });
        else noteDrafts.current.delete(id);
      }, [id, noteDrafts, shotDrafts, detail, gone, mayWrite, noteTags, noteNextDate]);

      // R-03 / P1-02 / P2-03: 统一收口 CRM、速记与成交子面板的撤权与客户消失处理，严格区分 DEAL_NOT_FOUND 与客户丢失
      function handleWriteRevocation(failure, signal = scope.current?.signal) {
        if (!failure || failure.code === 'DEAL_NOT_FOUND') return false;
        const action = crmErrorAction(failure);
        if (action === 'missing' || failure.status === 404 || ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED'].includes(failure.code)) {
          editableRef.current = false;
          setRevokedWrite(true);
          setDetail(null);
          setEditor(null);
          setTransferOpen(false);
          setGone(true);
          return true;
        }
        if ([401, 403].includes(failure.status) || Boolean(v2Revocation(failure.code)) || failure.code === 'READ_ONLY') {
          editableRef.current = false;
          setRevokedWrite(true);
          setEditor(null);
          setTransferOpen(false);
          setDetail(current => (current ? { ...current, canEdit: false, readOnly: true } : current));
          if (signal && !signal.aborted) void load(signal);
          return true;
        }
        return false;
      }

      async function write(endpoint, body) {
        if (!editableRef.current) throw v2Error('READ_ONLY', 403, '当前为只读模式，无法保存。');
        const signal = scope.current.signal;
        try {
          const result = await v2Request(path + '/' + endpoint, { method: 'POST', json: { ...body, version: version.current ?? detail.version }, signal });
          if (Number.isSafeInteger(result?.version)) version.current = result.version;
          if (!signal.aborted) setDetail(current => ({ ...current, version: result.version, customer: { ...current.customer, ...result.customer } }));
          return result;
        } catch (failure) {
          if (signal.aborted) throw failure;
          const action = crmErrorAction(failure);
          if (!handleWriteRevocation(failure, signal) && action === 'refresh') await load(signal);
          throw Object.assign(failure, { handled: action });
        }
      }
      async function run(task, success, closeEditor = false) {
        if (busy) return;
        if (!editableRef.current) { setEditor(null); setNotice({ error: true, text: '当前为只读模式，无法保存。' }); return; }
        setBusy(true);
        setNotice(null);
        const signal = scope.current.signal;
        try {
          await task();
          if (signal.aborted) return;
          if (closeEditor) setEditor(null);
          setNotice({ text: success });
          onChanged?.();
          await load(signal);
        } catch (failure) {
          if (signal.aborted) return;
          if (failure.handled === 'refresh') { setNotice({ error: true, text: failure.message }); return; }
          throw failure;
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const decide = (suggestion, decision, fields = {}) => write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
      async function save(type, data) {
        if (!editableRef.current) { setEditor(null); throw v2Error('READ_ONLY', 403, '当前为只读模式，无法保存。'); }
        if (data.openDeal) return setEditor({ type: 'deal' });
        await run(async () => {
          if (type !== 'deal') return write(data.endpoint, data.body);
          // Contract 4: 新单点成交登记入口不再传 AI 成交建议签名
          await write('deals', data.body);
          setDealsRevision(n => n + 1);
        }, type === 'deal' ? '成交已登记' : '已保存', true);
      }
      function accept(suggestion) {
        if (suggestion.type === 'won') return;
        if (suggestion.type === 'sleeping') return setEditor({ type: 'wake', suggestion });
        void run(() => decide(suggestion, 'accept', {}), '已采纳').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      const dismiss = suggestion => void run(() => decide(suggestion, 'dismiss'), '已忽略')
        .catch(failure => setNotice({ error: true, text: failure.message }));

      if (gone || [401,403].includes(plan.error?.status) || ['CUSTOMER_ACCESS_REVOKED','CUSTOMER_NOT_FOUND'].includes(plan.error?.code)) return h('section', { className: 'sales-soft-card', 'aria-label': '客户状态' },
        setDrawer && visButton('客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'plain mob', 'users'),
        caption('客户不存在或已不在你可查看的范围内。请刷新列表。', { role: 'alert' }));
      if (!detail) return h('section', { className: 'ds-empty', 'aria-label': '客户状态' },
        setDrawer && visButton('客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'plain mob', 'users'),
        error ? h(Fragment, null, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() }))
          : h(ReadStatus,{text:'正在读取客户档案与跟进状态…'}));

      const card = detail.customer;
      const bucket = card.actionBucket || {};
      const editable = mayWrite && plan.data?.canEdit !== false;
      const actions = detail.access?.actions;
      const noteActions = detail.capabilities?.quickNoteAction === 1;
      const canUseCoach = Boolean(editable && card.ownerId && actions?.coach !== false);
      // 退役 AI 疑似成交建议展示：历史 won 建议不再暴露为可采纳卡片
      const suggestions = [card.aiPendingSuggestion, card.gradeSuggestion].filter(s => s && s.type !== 'won');
      const blocked = crmPlanBlocked(card);
      const legacyTags = (card.tags || []).map(tag => crmTagCaption(tag.kind) + ' · ' + tag.value);
      const systemTags = Array.isArray(card.systemTags) ? card.systemTags : [];
      const customTags = Array.isArray(card.customTags) ? card.customTags : [];
      const productTags = Array.isArray(card.productTags) ? card.productTags : [];

      async function saveCustomTags(nextCustom) {
        const cleaned = [...new Set(nextCustom.map(t => String(t || '').trim()).filter(Boolean))].slice(0, 20);
        await run(() => write('crm', { customTags: cleaned }), '标签已更新').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      function addInlineCustomTag(value) {
        const clean = String(value || tagInput).trim();
        if (!clean || busy) return;
        setTagInput('');
        if (customTags.includes(clean)) return;
        void saveCustomTags([...customTags, clean]);
      }
      async function saveQuickNote(text) {
        if (!editableRef.current) throw v2Error('READ_ONLY', 403, '当前为只读模式，无法保存。');
        const textVal = text.trim();
        if (!textVal && !noteTags.length) return;
        setNoteBusy(true);
        setNotice(null);
        const signal = scope.current?.signal;
        try {
          const payload = crmBuildQuickNotePayload({
            version: version.current ?? detail.version,
            text: textVal,
            noteTags,
            noteNextDate,
            blocked: Boolean(blocked),
            noteActions,
            today: crmToday(),
          });
          if (noteActions) {
            const key = JSON.stringify([id, payload]);
            if (noteRequest.current?.key !== key) noteRequest.current = { key, value: crypto.randomUUID() };
            payload.idempotencyKey = noteRequest.current.value;
          }
          const updated = await v2Request(path + '/quick-note', {
            method: 'POST',
            json: payload,
            signal,
          });
          if (signal?.aborted) return;
          if (Number.isSafeInteger(updated?.version) && updated.version < version.current) await load(signal);
          else {
            if (Number.isSafeInteger(updated?.version)) version.current = updated.version;
            if (updated?.customer) setDetail(updated);
          }
          noteRequest.current = null;
          setNoteTags([]);
          setNoteNextDate('');
          setNotice({ text: payload.nextFollowAt ? '跟进速记已保存 · 已排下次跟进 ' + payload.nextFollowAt : '跟进速记已保存' });
          onChanged?.();
          if (!updated?.customer) await load(signal);
        } catch (failure) {
          if (signal?.aborted) return;
          handleWriteRevocation(failure, signal);
          throw failure;
        } finally {
          if (!signal?.aborted) setNoteBusy(false);
        }
      }

      const allTagItems = [
        ...systemTags.map(t => ({ key: 's:' + t, kind: 'system', label: t })),
        ...productTags.map(t => ({ key: 'p:' + t, kind: 'product', label: t })),
        ...customTags.map(t => ({ key: 'c:' + t, kind: 'custom', label: t, removable: true })),
        ...legacyTags.map((label, idx) => ({ key: 'l:' + idx, kind: '', label })),
      ];
      const renderTagChips = items => {
        if (!items.length) return '—';
        return h('div', { className: 'sales-tag-pills' },
          ...items.map(item => h('span', { key: item.key, className: 'sales-tag-pill', 'data-kind': item.kind || undefined }, item.label,
            item.removable && editable && h('button', {
              type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除自定义标签 ' + item.label, disabled: busy,
              onClick: () => void saveCustomTags(customTags.filter(x => x !== item.label)),
            }, '×'))));
      };
      const tagValueNode = renderTagChips(allTagItems);

      const events = Array.isArray(card.events) ? card.events : [];
      const todayStr = crmToday();
      const quickFollowDates = [
        ['明天', crmTomorrow()],
        ['+3工作日', crmAddBusinessDays(todayStr, 3)],
        ['+7天', crmShift(todayStr, 7)],
      ];
      const contextChip = (label, value, editType, extraNode = null) => {
        const clickable = editable && editType && !(editType === 'plan' && Boolean(blocked));
        return h('div', { className: 'sales-ctx-chip', key: label },
          h('span', { className: 'sales-ctx-k' }, label),
          clickable
            ? h('button', {
              type: 'button', className: 'sales-ctx-btn', disabled: busy,
              'aria-label': '编辑' + label,
              onClick: () => { openPopup(null); setEditor(cur => cur?.type === editType ? null : { type: editType }); },
            }, h('span', null, value), h('small', { className: 'sales-ctx-caret', 'aria-hidden': true }, '▾'))
            : h('span', { className: 'sales-ctx-val' }, value),
          extraNode);
      };
      function triggerCoachFromContext(question = '') {
        openPopup(null);
        onOpenCoach?.(id, typeof question === 'string' ? question : '');
      }
      function onMediaSaved(type, receipt) {
        if (scope.current?.signal.aborted) return;
        if (type === 'shot') {
          const count = Number(receipt?.insertedCount) || 0;
          const skipped = Number(receipt?.dedupedCount ?? receipt?.dedupSkippedCount) || 0;
          setPipelineReceipt((receipt?.replayed ? '原回执 · ' : '') + '已保存 ' + count + ' 条，跳过 ' + skipped + ' 条' +
            (receipt?.painPointRecorded ? ' · 已记挖出痛点' : ''));
        }
        setEvidenceRevision(n => n + 1);
        void load();
        onChanged?.();
      }
      function locate(source) {
        openPopup(null);
        setDrawer?.('');
        setCenterFeed('chat');
        setJump({ id: source.sourceId || source.id, version: source.sourceVersion ?? source.version,
          sourceType: source.sourceType || source.source, quote: source.quote || source.excerpt, recordingId: source.recordingId });
      }
      function transcript(rec) { openPopup({ title: '通话转写', recording:rec }); }
      function inspectPlanSource(item) {
        const match = item.sourceType === 'phone_asr' && /^recording:(.+):(\d+)$/.exec(item.sourceId);
        if (match) transcript({ recordingId:match[1], selected:Number(match[2]), transcriptVersion:item.sourceVersion });
        else locate(item);
      }
      const openPlans = () => { openPopup(null); setFocusPanel(true); };
      const active = (plan.data?.items || []).filter(item => item.state === 'open' && item.origin !== 'legacy' &&
        !item.readOnly && !planDisabled(item, plan.data.restriction));
      const offer = (label, kind, result, icon) => {
        const choices = active.filter(item => item.kind === kind);
        if (!choices.length) return null;
        return visButton(label, () => {
          if (choices.length !== 1 || result === 'talked') openPopup({ choose: choices.map(t => t.id), result, title: label });
          else void plan.perform('result', choices[0], result);
        }, '', icon, { disabled: plan.locked });
      };
      const quick = editable && h('div', { className: 'quick' },
        offer('未接通', 'call', 'miss'), offer('已发资料', 'paper', 'sent'), offer('已接通', 'call', 'talked'),
        plan.canCreate && visButton(active.length ? '改提醒' : '约下次', () => {
          const calls = active.filter(t => t.kind === 'call');
          const retry = plan.items.filter(it => it.state === 'retry' && !it.readOnly);
          if (!active.length && retry.length === 1) plan.edit({ action: 'retry', item: retry[0] });
          else if (!active.length && retry.length) openPlans();
          else if (!active.length) plan.edit({ action: 'create' });
          else if (active.length === 1 || calls.length === 1) plan.edit({ action: 'edit', item: calls[0] || active[0] });
          else openPlans();
        }, 'push', 'calendar-plus', { disabled: plan.locked }));
      const meta = [plan.data?.wecomAccountName || card.wecomAccountName, !editable ? (card.ownerName || '同事负责') : card.ownerId === personId ? '我负责' : card.ownerName,
        ({review:'接待关系待核',waiting:'企微接替中',assigned:'工作台已交接',inherited:'企微已接替'})[card.transfer],
        ...new Set([plan.data?.profile?.city, ...(plan.data?.profileTopics || (detail.portraitSummary || '').split(' · '))].filter(Boolean))].filter(Boolean);
      const shortName = visName(card).name;
      const displayName = plan.data?.profile?.org && !shortName.includes(plan.data.profile.org)
        ? shortName + ' · ' + plan.data.profile.org : visTitle(card);
      const chatCard = { ...card, wecomAccountName: plan.data?.wecomAccountName || card.wecomAccountName };
      const miniPlan = !editable ? '只读 · ' + (card.ownerName || '同事负责') : plan.data?.restriction ?
        planRestrictions[plan.data.restriction] : plan.items.length ? plan.items.map(item =>
          (item.start ? item.start + ' ' : '') + (item.state === 'review' ? '待核对' : item.state === 'done' ? '✓ ' + planTypes[item.kind] : planTypes[item.kind])).join(' → ') : '查看跟进计划';
      const tools = h('details', { ref: toolsRef, className: 'v-more' },
        h('summary', { title: '更多操作', 'aria-label': '更多操作' }, visIcon('dots')),
        h('div', { className: 'v-menu' },
          visButton('管理跟进计划', openPlans, 'opt', 'calendar-event'),
          visButton('画像与标签', () => openPopup({ portrait: true, title: '画像与标签' }), 'opt', 'user'),
          visButton('最近动态 · ' + events.length, () => { openPopup(null); setCenterFeed('activity'); }, 'opt', 'history'),
          allTagItems.length > 0 && tagValueNode,
          events.length > 0 && h('details', { className: 'v-last-events' },
            h('summary', null, '最近记录预览'),
            ...events.slice(0, 3).map((ev, i) => h('p', { key: ev.id || i }, crmStamp(ev.at), ' · ', ev.text || '—')))));
      const unifiedQuickBar = editable && h('div', { className: 'v-quick-bar', 'aria-label': '快捷跟进标记与排期' },
        h('div', { className: 'v-quick-row', role: 'group', 'aria-label': '常用跟进标签' },
          h('span', { className: 'sales-label' }, '速记跟进:'),
          ...[...crmQuickNotePresets, ...(noteActions && !blocked ? ['已接通', '未接通'] : [])].map(tag => {
            const active = noteTags.includes(tag);
            const attemptLocked = noteTags.includes('未接通') && ['挖出痛点', '已接通'].includes(tag);
            return h('button', {
              key: tag, type: 'button', className: 'sales-quick-chip', 'aria-pressed': active,
              disabled: noteBusy || attemptLocked,
              onClick: () => {
                const next = crmToggleQuickNoteTag(noteTags, tag);
                setNoteTags(next.tags);
                if (next.clearNextDate) setNoteNextDate('');
              },
            }, tag);
          })),
        noteActions && noteTags.includes('未接通')
          ? caption('未接通只记录拨打尝试，不算首联，不推进阶段，也不安排下次跟进日。')
          : !blocked && h('div', { className: 'v-quick-row', role: 'group', 'aria-label': '顺手排下次跟进日' },
            h('span', { className: 'sales-label' }, '下次跟进:'),
            ...quickFollowDates.map(([label, val]) => h('button', {
              key: label, type: 'button', className: 'sales-quick-chip',
              'aria-pressed': noteNextDate === val, disabled: noteBusy,
              onClick: () => setNoteNextDate(cur => cur === val ? '' : val),
            }, label)),
            h('label', { className: 'sales-quick-chip sales-date-chip', 'data-selected': Boolean(noteNextDate && !quickFollowDates.some(([, v]) => v === noteNextDate)) },
              noteNextDate && !quickFollowDates.some(([, v]) => v === noteNextDate) ? noteNextDate.slice(5) : '自选',
              h('input', {
                type: 'date', min: todayStr, value: noteNextDate, disabled: noteBusy, 'aria-label': '自选下次跟进日',
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch {} },
                onChange: event => setNoteNextDate(event.target.value),
              }))));
      const heading = h('div', { className: 'chatTop' },
        h('div', { className: 'line' },
          h('div', { className: 'name' },
            setDrawer && visTool('users', '客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'mob'),
            h('h1', { className: 'cut', title: displayName }, displayName), visGrade(card),
            !editable ? visPill('只读') : card.contactRestricted ? visPill('勿扰') :
              visPill(crmStages[card.stage] || '跟进中', 'blue')),
          h('div', { className: 'controls' },
            canUseCoach && !card.contactRestricted && visButton('问 AI 军师', () => triggerCoachFromContext(), 'plain blue', 'sparkles'),
            editable && visButton('登记成交', () => { openPopup(null); setEditor({ type: 'deal' }); }, 'plain', 'check'),
            wecomCustomerId(id) && visButton('在职交接', () => setTransferOpen(true), 'plain', 'user'),
            h(CustomerArchive, { key:id, id, revision:detail.version, editable, onSettings:onArchiveSettings }),
            tools)),
        h('div', { className: 'row meta' }, ...meta.map((text, i) => h(Fragment, { key: i },
          i > 0 && h('span', null, '·'), h('span', { className: 'cut', title: text }, text)))),
        detail.portraitSummary && h('p', { className: 'fine', style: { marginTop: '4px' } }, detail.portraitSummary),
        h('div', { className: 'sales-ctx-strip', 'aria-label': '客户状态速览' },
          contextChip('阶段', crmStages[card.stage] || card.stage, 'stage'),
          contextChip('评级', (crmGrades[card.grade?.grade] || '待评估') + (card.grade?.decayed ? ' · 已降级' : ''), 'grade',
            editable && !card.terminalType && /^[SABC]$/.test(card.grade?.grade || '') && quietButton('确认等级不变', {
              disabled: busy,
              onClick: () => void run(() => write('crm/confirm-grade', {}), '已确认等级').catch(failure => setNotice({ error: true, text: failure.message })),
            })),
          contextChip('待办分组', (crmBuckets[bucket.bucket] || '—') + ' · ' + (crmReasons[bucket.reason] || bucket.reason || ''), null),
          contextChip('下一步', (card.nextStep?.trim() || '未安排') + (card.stage === 'sleeping'
            ? (card.wakeAt ? ' · 唤醒 ' + card.wakeAt : '')
            : (card.nextFollowAt ? ' · ' + crmDue(card.nextFollowAt) : '')), 'plan'),
          card.terminalReason && contextChip('结案原因', crmEndReasons[card.terminalReason] || crmLegacyEnd[card.terminalReason] || card.terminalReason, null),
          ...crmGradeMarks(card.grade)),
        h(VisualStages, { card, reached: plan.data?.reachedStages, onShow: key => openPopup({ title: '阶段与评级', stage: key }) }),
        h('div', { className: 'line' },
          h('div', { className: 'tabs', role: 'tablist', 'aria-label': '客户档案内容切换' },
            ...[['chat', '聊天与录音'], ['profile', '画像与计划'], ['deals', '成交记录'], ['files', '附件']].map(([key, title]) =>
              visButton(title, () => { setCenterFeed(key); setJump(null); }, centerFeed === key ? 'on' : '', null,
                { key, role: 'tab', 'aria-selected': centerFeed === key })))));
      const modal = (title, contents) => popup?.recording
        ? h(Modal, { title, variant:'transcript', onClose:()=>openPopup(null) }, contents)
        : h(Modal, { title, variant: popup?.fact ? 'plan-edit' : undefined, onClose: () => openPopup(null) },
        h('div', { className: 'line' }, h('h2', null, title), h(CloseButton, { onClose: () => openPopup(null) })),
        h('div', { className: 'v-pop' }, contents));
      function popupContents() {
        if (!popup) return null;
        if (popup.portrait) return h(Fragment, null,
              h(CrmPortraitGrid, {
                id, editable: editable && actions?.portrait !== false, onSaved: () => { void load(); plan.refresh(); onChanged?.(); },
                onAskGap: canUseCoach && !card.contactRestricted ? label => triggerCoachFromContext('请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口') : null,
              }),
              h('section', { className: 'sales-soft-card sales-rail-card', 'aria-label': '三层标签管理' },
                h('div', { className: 'sales-toolbar' },
                  h('strong', { style: { fontSize: '12.5px' } }, '三层标签'),
                  editable && quietButton('批量编辑', { disabled: busy, onClick: () => { openPopup(null); setEditor({ type: 'tags' }); } })),
                tagValueNode,
                editable && h(Fragment, null,
                  h('div', { className: 'sales-quick-note-row' },
                    h('input', {
                      type: 'text', value: tagInput, maxLength: 32, placeholder: '添加自定义标签回车…',
                      'aria-label': '快速添加自定义标签', disabled: busy,
                      onChange: event => setTagInput(event.target.value),
                      onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); addInlineCustomTag(); } },
                    }),
                    quietButton('加', { disabled: busy || !tagInput.trim(), onClick: () => addInlineCustomTag() })),
                  tagSuggestions.length > 0 && h('div', { className: 'sales-quick-chips' },
                    ...tagSuggestions.filter(t => !customTags.includes(t)).slice(0, 6).map(t => h('button', {
                      key: t, type: 'button', className: 'sales-quick-chip', disabled: busy,
                      onClick: () => addInlineCustomTag(t),
                    }, '+ ' + t))))),
              null);
        if (popup.stage) return h(Fragment, null, caption('当前阶段 · ' + (crmStages[card.stage] || '待核对')),
          caption('仅依据已记录的轨迹标记曾经进入的阶段。切换阶段需人工确认。'),
          editable && button('编辑阶段', { onClick: () => { openPopup(null); setEditor({ type: 'stage' }); } }));
        if (popup.choose) return h(Fragment, null, ...active.filter(t => popup.choose.includes(t.id)).map(item => {
          const mark = result => () => { openPopup(null); void plan.perform('result', item, result); };
          return h('div', { key: item.id, className: 'card' }, h('b', null, item.title), caption(planTime(item, plan.data.serverNow)),
            h('div', { className: 'row wrap' },
              popup.result === 'talked' && visButton('接通未谈完', mark('partial')),
              visButton(popup.result === 'talked' ? '已完成本次沟通' : popup.title, mark(popup.result), 'primary')));
        }));
        if (popup.material) return h(Fragment, null, h('b', null, popup.material.title),
          popup.material.quote && h('blockquote', { className: 'quote' }, popup.material.quote),
          caption('请核对资料与对方要求。生成提纲和复制都不会记为已发。'),
          canUseCoach && !plan.data?.restriction && visButton('请军师准备提纲', () =>
            triggerCoachFromContext('请根据已核实的沟通记录和知识库，为这项工作列出可核对的资料提纲，不做未经确认的报价：' + popup.material.title), 'primary', 'sparkles'));
        if (popup.recording) return h(CallTranscript, { id, recording:popup.recording, plan, onClose:()=>openPopup(null),
          onAdjust: item => { openPopup(null); plan.edit({ action: item.state === 'review' ? 'accept' : 'edit', item }); } });
        if (popup.fact) return h(WorkbenchFact, { id, fact: popup.fact, data: plan.data, enabled: editable && !plan.locked,
          onFull: () => openPopup({ portrait: true, title: '画像与标签' }), onReload: plan.refresh,
          onSaved: result => {
            openPopup(null); plan.refresh(); void load();
            setNotice({ text: popup.fact.name + '已更新 · ' + (result.profile?.[popup.fact.key] || '待确认') });
          } });
        const event = popup.event;
        return event ? h(Fragment, null,
          caption('最近一条 · ' + crmStamp(event.at) + ' · 该方向共 ' + event.count + ' 条'),
          h('div', { className: 'quote' }, event.excerpt || '录音资料'),
          visButton('定位沟通记录', () => locate(event), 'primary', 'arrow-right'))
          : caption('按发生日展示双向互动。灰点仅表示没有已核实记录，不能据此判定客户未回复。');
      }
      return h(Fragment, null,
        h(VisualConversation, {
          key: id, id, card: chatCard, editable: editable && actions?.quickNote !== false, actions, feed: centerFeed, setFeed: setCenterFeed, heading,
          evidenceRevision, draftStore, shotDrafts, quickShotPicker, onSaved: onMediaSaved, onSubmitNote: saveQuickNote,
          onDraftChange, jump, quickActions: h(Fragment, null, quick, unifiedQuickBar), onTranscript: transcript, hasNoteTags: !!noteTags.length,
          onDraftPlan: plan.canCreate && plan.data?.recognition?.available && !plan.locked
            ? sentence => plan.edit({ action: 'create', sentence }) : null,
          legacyActions: editable && (noteTags.length > 0 || noteNextDate) &&
            visButton([...noteTags, noteNextDate].filter(Boolean).join(' · ') + ' ×', () => { setNoteTags([]); setNoteNextDate(''); }, 'txt'),
        },
            pipelineReceipt && h('div', { className: 'sales-pipeline-receipt', role: 'status' },
              h('span', null, '✓ ' + pipelineReceipt),
              h('div', { className: 'sales-actions', style: { gap: '6px' } },
                canUseCoach && !card.contactRestricted && !plan.data?.restriction && h('button', {
                  type: 'button', className: 'sales-button sales-ai-accept',
                  onClick: () => triggerCoachFromContext(),
                }, glyph('sparkle', 12), '去 AI 军师出回复 →'),
                quietButton('×', { 'aria-label': '关闭提示', onClick: () => setPipelineReceipt('') }))),
            notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),

            ...suggestions.map(suggestion => h('section', { key: suggestion.type, className: 'sales-ai-strip', 'aria-label': 'AI 建议' },
              h('div', { className: 'sales-ai-strip-body' },
                h('div', { className: 'sales-ai-strip-head' },
                  h('span', { className: 'sales-ai-badge' }, glyph('sparkle', 11), 'AI 建议'),
                  h('strong', null, suggestion.type === 'grade' ? '建议转为 ' + suggestion.grade + ' 级' : crmStages[suggestion.type] || '待确认'),
                  suggestion.wakeAt && h('span', { className: 'sales-label' }, '· 建议唤醒日 · ' + suggestion.wakeAt)),
                (suggestion.reason || !suggestion.quote) && h('p', { className: 'sales-ai-strip-reason' }, crmEndReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'),
                suggestion.quote && h('span', { className: 'sales-ai-strip-quote' }, '“' + suggestion.quote + '”'),
                !suggestion.signature && caption('建议缺少签名，暂时无法确认。')),
              editable && h('div', { className: 'sales-ai-strip-ops' },
                button('采纳', { className: 'sales-button sales-ai-accept', disabled: busy || !suggestion.signature, onClick: () => accept(suggestion) }),
                quietButton('忽略', { disabled: busy || !suggestion.signature, onClick: () => dismiss(suggestion) })))),

            blocked && editable && caption(blocked),
            editable && editor && h(Modal, { title: '编辑客户信息', onClose: () => { if (!busy) setEditor(null); } },
              h(CrmEditor, { key: editor.type, type: editor.type, card, suggestion: editor.suggestion, busy,
                onSave: save, onCancel: () => setEditor(null) })),
          centerFeed === 'profile' && h('div', { className: 'v-profile-tab', 'aria-label': '画像与跟进计划' },
            h(VisualTasks, { plan, onManage: openPlans, onEvidence: inspectPlanSource,
              onMaterial: item => openPopup({ title: '准备资料', material: item }) }),
            h(VisualProfile, { data: plan.data, card, onOpen: fact => openPopup({ fact, title: fact.name }) }),
            h(CrmPortraitGrid, {
              id, editable: editable && actions?.portrait !== false, onSaved: () => { void load(); plan.refresh(); onChanged?.(); },
              onAskGap: canUseCoach && !card.contactRestricted ? label => triggerCoachFromContext('请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口') : null,
            })),
          centerFeed === 'deals' && h(CustomerDealsPanel, {
            id, customerVersion: detail.version, editable, revision: dealsRevision,
            onChanged: () => { void load(); onChanged?.(); },
            onRevoked: failure => handleWriteRevocation(failure, scope.current?.signal),
            onRegisterDeal: () => { openPopup(null); setEditor({ type: 'deal' }); },
          }),
          centerFeed === 'activity' && h('section', { className: 'sales-timeline-block', 'aria-label': '完整跟进动态' },
                h('div', { className: 'sales-toolbar' },
                  h('strong', { style: { fontSize: '13px' } }, '完整跟进时间轴（近 ' + events.length + ' 条）'),
                  quietButton('回到聊天记录', { onClick: () => setCenterFeed('chat') })),
                events.length > 0
                  ? h('ul', { className: 'sales-events' }, ...events.slice(0, 30).map((ev, idx) => h('li', { key: ev.id || idx },
                    h('span', { className: 'sales-label' }, (crmEventNames[ev.type] || eventLabel[ev.type] || ev.type || '跟进') + ' · ' +
                      timelineActor(ev,card,{id:personId,name:personName}) + ' · ' + crmStamp(ev.at)),
                    h('span', null, ev.text || '—'))))
                  : caption('暂无跟进动态。'))),
        transferOpen && h(CustomerTransferModal, {
          id, customerName: shortName, canOffer: editable,
          onClose: () => setTransferOpen(false),
          onTransferred: () => { void load(); onChanged?.(); },
        }),
        popup && modal(popup.title, popupContents()),
        focusPanel && h(Modal, { title: '跟进计划', onClose: () => setFocusPanel(false) },
          h('div', { className: 'line' }, h('h2', null, visTitle(card)), h(CloseButton, { onClose: () => setFocusPanel(false) })), plan.panel),
        plan.editor);
    }
// Keep a compressed clip only while its original File is retained by a draft.
// No persistent browser storage and no upload until the worker has finished.
const compressedRecordings = new WeakMap();
function needsRecordingCompression(file) { return file.size > 30 * 1024 * 1024; }

// Some file pickers omit the MIME type for M4A. The server still checks magic bytes and decodes the file.
function recordingBody(file) {
  if (typeof file.type !== 'string' || /^(audio\/|application\/(octet-stream|ogg)$)/i.test(file.type)) return file;
  return new File([file], file.name, { type: 'application/octet-stream', lastModified: file.lastModified });
}

function runRecordingWorker(file, signal, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/sales/team-static/recording-worker.js', { type: 'module' });
    let timer;
    function finish(result) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      if (signal?.aborted) reject(signal.reason || new Error('已停止上传。'));
      else resolve(result);
    }
    const cancel = () => finish({ failed: true });
    const watchdog = () => {
      clearTimeout(timer);
      timer = setTimeout(cancel, 120000);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onerror = worker.onmessageerror = cancel;
    worker.onmessage = ({ data }) => {
      if (Number.isInteger(data.percent)) {
        watchdog();
        progress?.('压缩中 ' + data.percent + '%');
      } else finish(data);
    };
    watchdog();
    try { worker.postMessage(file); } catch { cancel(); }
  });
}

async function prepareRecording(file, extension, signal, progress) {
  const limit = 100 * 1024 * 1024;
  if (signal?.aborted) throw signal.reason || new Error('已停止上传。');
  if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB。');
  if (!needsRecordingCompression(file)) return { file, extension };
  const cached = compressedRecordings.get(file);
  if (cached) return cached;
  progress?.('正在检查录音…');
  const result = await runRecordingWorker(file, signal, progress).catch(() => ({ failed: true }));
  if (signal?.aborted) throw signal.reason || new Error('已停止上传。');
  if (result.tooLong) throw new Error('录音超过 4 小时，请分段后上传。');
  if (result.blob?.size > 0 && result.blob.size < file.size && result.blob.size <= limit) {
    const compressed = { file: result.blob, extension: result.extension };
    compressedRecordings.set(file, compressed);
    return compressed;
  }
  if (file.size > limit) throw new Error(result.failed
    ? '本机无法压缩这条录音，请用新版电脑浏览器上传或先将文件压缩至 100 MB 以内。'
    : '录音压缩后仍超过 100 MB，请分段上传。');
  return { file, extension, fallback: !!result.failed };
}

function recordingUploadError(error) {
  if (error.status === 413) return '录音超过上传入口限制，请核对文件大小和网关配置（上限 100 MB）。';
  if (error.status === 415) return '录音内容与格式不符或不受支持，请换用 M4A 或 MP3 文件。';
  if (error.status === 422) return '录音无法完整解码或超过 4 小时，请检查后重试。';
  if ([408, 504].includes(error.status) || error.code === 'REQUEST_TIMEOUT')
    return '录音上传超时，请先核对是否已入档，再重试。';
  return error.message || '录音上传未确认，请先核对附件。';
}

const mobileAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
const mobileAudioAccept = mobileAudioTypes.map(type => '.' + type).join(',') + ',audio/*';
function mobileAudioExtension(file) {
  const type = /\.([a-z0-9]+)$/i.exec(file?.name)?.[1]?.toLowerCase();
  if (!file?.size) throw new Error('录音文件为空，请重新选择');
  if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB');
  if (!mobileAudioTypes.includes(type)) throw new Error('请选择 ' + mobileAudioTypes.join(' / ') + ' 格式的录音');
  return type;
}
async function uploadRecordingFile({ file, extension, id, signal, request, progress, occurredAt }) {
  const ready = needsRecordingCompression(file)
    ? await prepareRecording(file, extension, signal, progress) : { file, extension };
  if (signal.aborted) throw signal.reason || new Error('已停止上传。');
  if (needsRecordingCompression(file)) progress?.(ready.fallback ? '压缩不可用，上传原件' : '上传中');
  const params = new URLSearchParams({ extension: ready.extension, ...(occurredAt && { occurredAt }) });
  const receipt = await request('/customers/' + encodeURIComponent(id) + '/recordings?' + params, {
    method: 'POST', body: recordingBody(ready.file), signal, timeoutMs: 600000,
  });
  if (!receipt?.recording?.recordingId) throw new Error('录音回执不完整，请先核对附件');
  return receipt;
}
// Keep the product's per-person six uploads/minute limit. The server performs
// content deduplication; do not assume equal filenames mean equal recordings.
async function uploadMobileClips({ files, id, request, signal, progress }) {
  const failed = [], saved = [];
  if (!files.length || signal.aborted) return { failed,saved };
  if (files.length > 6) throw new Error('每分钟最多上传 6 段录音，请分批选择');
  for (const [index,file] of files.entries()) {
    if (signal.aborted) break;
    progress?.(index + 1,files.length);
    let extension;
    try { extension = mobileAudioExtension(file); }
    catch (error) { failed.push({name:file.name,message:error.message}); continue; }
    try {
      const result = await uploadRecordingFile({ file, extension, id, request, signal,
        progress: stage => progress?.(index + 1, files.length, stage) });
      if (signal.aborted) break;
      saved.push(result);
    } catch (error) {
      if (signal.aborted) break;
      if ([401,403,404].includes(error.status)) throw error;
      failed.push({ file, name:file.name, message:recordingUploadError(error) });
      if (error.status === 429) {
        for (const pending of files.slice(index+1)) failed.push({file:pending,name:pending.name,message:'达到上传频率上限，请稍后再试'});
        break;
      }
    }
  }
  return { failed,saved };
}

function callLabel(slot) {
  return ({ pending:'待补录', later:'稍后补录', none:'无录音', noted:'已速记', ready:'已补全',
    processing:'转写中', review:'待核对发言人', failed:'转写失败' })[slot?.status] || '待补录';
}
function callTime(iso) {
  return new Date(Date.parse(iso) + 8*3600000).toISOString().slice(0,16).replace('T',' ');
}
function callDuration(seconds) {
  const total = Math.round(seconds);
  return total > 0 ? (total >= 60 ? Math.floor(total/60)+'分' : '')+(total%60)+'秒' : '时长未知';
}

// Timeline-only placement. Preserve the independent attachment list and the original rows.
function positionRows(rows, slots = []) {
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

function fileCallDate(name) {
  const m = /(?:^|\D)(20\d\d)[_.年-]?(\d\d)[_.月-]?(\d\d)[日_T .-]*(\d\d)[:._-]?(\d\d)(?:[:._-]?(\d\d))?(?!\d)/.exec(name || '');
  if (!m) return '';
  const local = m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5];
  const stamp = Date.parse(local+':'+(m[6]||'00')+'+08:00');
  return Number.isFinite(stamp) && callTime(new Date(stamp).toISOString()).replace(' ','T') === local ? local : '';
}

function callMatch(slot, seconds, iso) {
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

async function finishDraftCalls(rows,receipt,options) {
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

function openCallEditor(options) {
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

function callDraftSlot(row) {
  return {...screenshotCall(row.content),at:row.time && Number.isFinite(Date.parse(row.time)) ?
    new Date(row.time).toISOString() : row.originalTime, estimated:row.estimated,recordingIds:[]};
}

function callRowContext(messages,slot) {
  const i=messages.findIndex(row=>row.id===slot.anchor);
  if(i<0) return '';
  const before=messages[i-(slot.side==='after'?0:1)], after=messages[i+(slot.side==='before'?0:1)];
  return [before && '前一句 · '+before.content.slice(0,80),after && '后一句 · '+after.content.slice(0,80)].filter(Boolean).join('  /  ');
}

function batchCalls({rows,stage,signal,files}) {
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

async function openPendingCall(slot,request,signal,onDone) {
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

function callPendingList({request,signal,onSelect,customerId}) {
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

    // —— 电脑端：聊天记录（证据）、红线处置。接口与手机端相同，经 v2Request 调用 ——
    Object.assign(v2Messages, {
      TRANSCRIPT_FORMAT: '未识别出有效的多人转写，请检查 UTF-8 编码、发言人标签和正文。',
      CALL_CHANGED: '通话已更新或录音已关联，请刷新后核对。',
      NOT_WON: '当前客户状态不支持此操作。',
      FORBIDDEN_SCOPE: '当前账号无权处理这条记录。',
      ALREADY_RESOLVED: '这条告警已被处置，已刷新列表。',
      EVIDENCE_REVOKED: '对应证据已撤回或变更，已刷新列表。',
    });
    const redlineRules = { private_contact: '引导私下联系', private_payment: '引导向个人账户付款',
      illegal_promise: '绝对化或违规承诺', outcome_promise: '承诺效果', ad_absolute: '广告法极限词', service_attitude: '辱骂或人身攻击' };
    const redlineRule = rule => Object.hasOwn(redlineRules, rule) ? redlineRules[rule] : rule;

    // 聊天记录：接口按时间倒序分页，界面按时间正序，「更早的记录」往前补；同一条消息只显示一次。
    const evidenceSources = { wecom_archive: '会话存档', screenshot_vlm: '截图识别', phone_asr: '电话转写', legacy_collector: '历史聊天' };
    const evidenceCoverageNote = { covered: '以下为已入档的沟通，记录可能不完整。', partial: '仅有部分沟通材料，记录可能不完整。',
      none: '还没有聊天记录。上传截图并确认后可在这里查看。' };
    const evidenceTypes = { image: '[图片]', voice: '[语音]', video: '[视频]', file: '[文件]', link: '[链接]', emotion: '[表情]',
      location: '[位置]', card: '[名片]', miniprogram: '[小程序]' };
    const evidenceText = message => (typeof message?.content === 'string' && message.content.trim()) || evidenceTypes[message?.msgType] || '[消息]';
    function mergeEvidence(current, page) {
      const seen = new Set(current.messages.map(message => message.id));
      const older = (page.messages || []).filter(message => message?.id != null && !seen.has(message.id) && seen.add(message.id));
      const curRecs = Array.isArray(current.recordings) ? current.recordings : [];
      const seenRec = new Set(curRecs.map(r => r.recordingId));
      const addedRecs = (page.recordings || []).filter(r => r?.recordingId && !seenRec.has(r.recordingId) && seenRec.add(r.recordingId));
      return {
        messages: [...older.reverse(), ...current.messages],
        ...(page.positions && {positions:page.positions}),
        recordings: [...curRecs, ...addedRecs],
        nextCursor: page.nextCursor || null,
        coverage: current.loaded ? current.coverage : page.coverage || 'none',
        loaded: true,
      };
    }

    const pcAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
    function pcAudioExtension(file) {
      const ext = /\.([a-z0-9]+)$/i.exec(file?.name || '')?.[1].toLowerCase();
      if (!file?.size) throw new Error('录音文件为空，请重新选择。');
      if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB。');
      if (!pcAudioTypes.includes(ext)) throw new Error('请选择 ' + pcAudioTypes.join(' / ') + ' 格式的录音。');
      return ext;
    }

    function CrmAudioUploader({ id, onUploaded, compact = false, triggerAudioRef = null, onQueue }) {
      const picker = useRef(null);
      const queue = useRef(null);
      const onReceipt = useRef(onUploaded);
      const queueListener = useRef(onQueue);
      queueListener.current = onQueue;
      onReceipt.current = onUploaded;
      const [rows, setRows] = useState([]);
      useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const jobs = [];
        let active = false, seq = 0;
        const show = () => {
          const updates = jobs.map(({ key, name, status, text }) => ({ key, name, status, text }));
          if (queueListener.current) queueListener.current(updates);
          else setRows(updates);
        };
        async function drain() {
          if (active || signal.aborted) return;
          active = true;
          try {
            let job;
            while (!signal.aborted && (job = jobs.find(item => item.status === 'queued'))) {
              Object.assign(job, { status: 'uploading', text: '上传中…' });
              show();
              let receipt;
              try {
                // Preserve an explicitly entered call time. For an undated file the
                // mobile endpoint records its own receipt time and checks the hash.
                const prepared = needsRecordingCompression(job.file)
                  ? await prepareRecording(job.file, job.extension, signal, text => { job.text = text; show(); }) : job;
                if (signal.aborted) return;
                job.text = prepared.fallback ? '压缩不可用，上传原件…' : '上传中…';
                show();
                const query = new URLSearchParams({extension:prepared.extension,...(job.occurredAt && {occurredAt:job.occurredAt})});
                receipt = await v2Request('/customers/' + encodeURIComponent(id) + '/recordings?' + query, {
                  method: 'POST', body: recordingBody(prepared.file), signal, timeoutMs: 600000,
                });
                if (!receipt?.recording?.state && !receipt?.recording?.recordingId)
                  throw new Error('未取得录音回执，请先核对附件再重试。');
              } catch (failure) {
                if (signal.aborted) return;
                Object.assign(job, { status: 'failed', text: recordingUploadError(failure) });
                show();
                continue;
              }
              if (signal.aborted) return;
              Object.assign(job, { status: 'saved', file: null,
                text: receipt?.recording?.state === 'ready' ? '已入档，转写完成' : '已入档，可稍后查看转写状态' });
              show();
              onReceipt.current?.(receipt);
            }
          } finally {
            active = false;
            // In the visual composer the per-customer draft owns failed files and their retry times.
            if (queueListener.current) jobs.length = 0;
          }
        }
        function enqueue(input) {
          if (signal.aborted) return;
          const files = Array.isArray(input) ? input : [input];
          for (const entry of files.filter(Boolean)) {
            const file = queueListener.current ? entry.file : entry;
            const job = { key: queueListener.current ? entry.key : ++seq, name: file.name || '未命名录音' };
            try {
              Object.assign(job, { file, extension: pcAudioExtension(file), occurredAt: entry.occurredAt || (queueListener.current ? null : new Date().toISOString()),
                status: 'queued', text: '等待上传' });
            } catch (error) { Object.assign(job, { status: 'invalid', text: error.message }); }
            jobs.push(job);
          }
          show();
          void drain();
        }
        queue.current = { enqueue, retry(key) {
          const job = jobs.find(item => item.key === key && item.status === 'failed');
          if (!job || signal.aborted) return;
          Object.assign(job, { status: 'queued', text: '等待重试' });
          show();
          void drain();
        }, clear() {
          for (let i = jobs.length - 1; i >= 0; i--) if (!['queued', 'uploading'].includes(jobs[i].status)) jobs.splice(i, 1);
          show();
        } };
        if (triggerAudioRef) triggerAudioRef.current = enqueue;
        setRows([]);
        return () => {
          controller.abort();
          jobs.length = 0;
          queue.current = null;
          if (triggerAudioRef?.current === enqueue) triggerAudioRef.current = null;
        };
      }, [id, triggerAudioRef]);
      if (onQueue) return null;
      const busy = rows.some(row => ['queued', 'uploading'].includes(row.status));
      return h(compact ? Fragment : 'section', compact ? null : { className: 'sales-soft-card', 'aria-label': '上传通话录音' },
        h('input', { ref: picker, type: 'file', multiple: true, accept: pcAudioTypes.map(type => '.' + type).join(','), hidden: true,
          onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; queue.current?.enqueue(files); } }),
        button(busy ? '添加更多录音' : '上传通话录音 (≤300 MB)', { disabled: false, onClick: () => picker.current?.click() }),
        !compact && caption('支持 ' + pcAudioTypes.join(' / ') + '，每段最多 300 MB，可多选。'),
        rows.length > 0 && h('div', { role: 'status', style: { flexBasis: '100%', overflowWrap: 'anywhere' } },
          ...rows.map(row => h('div', { key: row.key, className: 'sales-feedback', 'data-error': ['failed', 'invalid'].includes(row.status) },
            row.name + ' · ' + row.text, row.status === 'failed' && quietButton('重试', { onClick: () => queue.current?.retry(row.key) }))),
          !busy && quietButton('清除上传列表', { onClick: () => queue.current?.clear() })));
    }

    // Native audio requests carry the PC session cookie. The team route
    // rechecks the customer and recording on every Range request.
    function pcRecordingUrl(customerId, recordingId) {
      return teamApi + 'recording-media?' + new URLSearchParams({ customerId, recordingId });
    }

    function CrmEvidence({ id, defaultOpen = false, bare = false, visual = null }) {
      const [state, setState] = useState({ messages: [], recordings: [], nextCursor: null, coverage: null, loaded: false });
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [preview, setPreview] = useState(null);
      const [audioUrls, setAudioUrls] = useState({});
      const scope = useRef(null);
      const blobs = useRef([]);
      const previewGeneration = useRef(0);
      function releaseMedia() {
        previewGeneration.current++;
        for (const url of blobs.current) { try { URL.revokeObjectURL(url); } catch {} }
        blobs.current = [];
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => {
          controller.abort();
          releaseMedia();
        };
      }, [id]);
      async function openImage(imageUrl) {
        const signal = scope.current?.signal;
        const generation = ++previewGeneration.current;
        setPreview({ loading: true, url: '', error: '' });
        try {
          const blob = await readSessionMedia(imageUrl, { customerId:id, signal, request:v2Request, load: url => v2FetchBlob(url, { signal }) });
          if (signal?.aborted || generation !== previewGeneration.current) return;
          const objUrl = URL.createObjectURL(blob);
          blobs.current.push(objUrl);
          setPreview({ loading: false, url: objUrl, error: '' });
        } catch (failure) {
          if (!signal?.aborted && generation === previewGeneration.current) {
            setPreview({ loading: false, url: '', error: failure.code === 'MEDIA_EXPIRED' ? '原图已过 30 天留存期。' : failure.message });
          }
        }
      }
      function closePreview() {
        previewGeneration.current++;
        if (preview?.url) { try { URL.revokeObjectURL(preview.url); } catch {} }
        setPreview(null);
      }
      function playRecording(rec) {
        if (!rec?.recordingId || !rec.mediaUrl || scope.current?.signal.aborted) return;
        const key = rec.recordingId;
        setAudioUrls({ [key]: { url: pcRecordingUrl(id,key), onError: () => {
          if (!scope.current?.signal.aborted) setAudioUrls(cur => cur[key]?.url ?
            { [key]: { error: '无法播放，请核对登录状态和录音格式。' } } : cur);
        } } });
      }
      async function load(current = state) {
        if (loading) return;
        const signal = scope.current?.signal;
        setLoading(true);
        setError('');
        try {
          const query = new URLSearchParams({ limit: '30', ...(current.loaded && current.nextCursor && { cursor: current.nextCursor }) });
          const page = await v2Request('/customers/' + encodeURIComponent(id) + '/evidence?' + query, { signal });
          if (!signal?.aborted) setState(mergeEvidence(current, page));
        } catch (failure) {
          if (signal?.aborted) return;
          // 客户已转交或不可见：连同已显示的聊天一起清掉，不能继续留着原文
          if (crmErrorAction(failure) === 'missing' || [401, 403].includes(failure.status)) {
            releaseMedia();
            setPreview(null); setAudioUrls({});
            setState({ messages: [], recordings: [], nextCursor: null, coverage: null, loaded: true, denied: true });
            setError('客户不存在或无权查看。');
          } else setError(failure.message);
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }
      useEffect(() => {
        if (defaultOpen && !state.loaded) void load();
      }, [id, defaultOpen]);
      if (visual) return h(VisualEvidence, { ...visual, signal:scope.current?.signal, state, loading, error, load, audioUrls, playRecording,
        preview, openImage, closePreview });
      const recordings = state.recordings || [];
      const content = [
        state.coverage && caption(evidenceCoverageNote[state.coverage] || '', { key: 'cov', className: state.coverage === 'partial' ? 'sales-warning' : 'sales-muted' }),
        recordings.length > 0 && h('div', { key: 'recs', className: 'sales-v2-recordings' },
          h('strong', null, '通话录音（' + recordings.length + ' 条）'),
          ...recordings.map(rec => {
            const audio = audioUrls[rec.recordingId];
            const dur = Number.isFinite(rec.duration) ? Math.round(rec.duration) + ' 秒' : '';
            return h('div', { key: rec.recordingId, className: 'sales-v2-recording-row' },
              h('span', null, crmStamp(rec.occurredAt) + (dur ? ' · ' + dur : '')),
              audio?.url
                ? h('audio', { controls: true, autoPlay: true, src: audio.url, onError:audio.onError, style: { height: '30px', maxWidth: '240px' } })
                : audio?.error
                  ? caption(audio.error, { className: 'sales-feedback', 'data-error': true })
                  : quietButton(audio?.loading ? '加载中…' : '播放录音', { disabled: Boolean(audio?.loading), onClick: () => void playRecording(rec) }));
          })),
        preview && h('div', { key: 'prev', className: 'sales-soft-card sales-v2-lightbox', role: 'dialog', 'aria-label': '聊天截图原图' },
          h('div', { className: 'sales-actions', style: { justifyContent: 'space-between' } },
            h('strong', null, '截图原图'),
            quietButton('关闭原图', { onClick: closePreview })),
          preview.loading && caption('正在加载加密原图…'),
          preview.error && caption(preview.error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          preview.url && h('img', { src: preview.url, alt: '聊天截图原图', style: { maxWidth: '100%', maxHeight: '420px', borderRadius: '10px', objectFit: 'contain' } })),
        state.loaded && state.nextCursor && quietButton(loading ? '正在加载…' : '更早的记录', { key: 'more', disabled: loading, onClick: () => void load() }),
        state.messages.length ? h('ol', { key: 'msgs', className: 'sales-v2-evidence' }, ...state.messages.map(message =>
          h('li', { key: message.id, 'data-side': message.direction === 'incoming' ? 'customer' : message.direction === 'outgoing' ? 'sales' : 'unknown' },
            h('p', null, evidenceText(message)),
            h('small', null, ({ incoming: '客户', outgoing: '我方' }[message.direction] || '待核对') + ' · ' +
              crmStamp(message.occurredAt) + (message.timeEstimated ? '（估算）' : '') + ' · ' + (evidenceSources[message.source] || '其他来源'),
              message.imageUrl && h('button', {
                type: 'button', className: 'sales-quiet', style: { marginLeft: '8px', fontSize: '11.5px', height: '22px', padding: '0 7px' },
                onClick: () => void openImage(message.imageUrl),
              }, '查看原图')))))
          : state.loaded && !error && !state.coverage && !recordings.length ? caption('暂无聊天记录。', { key: 'empty' })
          : !state.loaded && !error && caption('正在读取聊天记录…', { key: 'loading' }),
        error && h('div', { key: 'err', className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() })),
      ];
      if (bare) {
        return h('section', { className: 'sales-evidence-stream', 'aria-label': '聊天记录（会话存档、截图、电话转写）' }, ...content);
      }
      return h('details', { className: 'sales-disclosure', open: defaultOpen || undefined, onToggle: event => {
        if (event.currentTarget.open && !state.loaded) void load();
      } }, h('summary', null, '聊天记录（会话存档、截图、电话转写）'), ...content);
    }

    // 红线处置：按状态查看告警，待处置的可以确认违规、标记已整改或误报忽略。需要质检复核权限。
    const redlineStatuses = { open: '待处置', confirmed: '已确认违规', remediated: '已整改', dismissed: '误报忽略' };
    const redlineActions = { confirm: '确认违规', remediate: '标记已整改', dismiss: '误报忽略' };
    const redlineResults = { confirm: '确认违规', remediate: '已整改', dismiss: '误报忽略' };
    const redlineLevel = level => level === 'P0' ? { label: 'P0 阻断', tone: 'red' } : level === 'P1' ? { label: 'P1 提醒', tone: 'orange' }
      : { label: level || '提醒', tone: '' };
    const redlineCategory = (category, reason) => {
      const mapped = category ? redlineRule(category) : '';
      return mapped && mapped !== category ? mapped : reason?.trim() || mapped || '红线告警';
    };
    function redlinePayload(alert, action, note = '') {
      if (!Number.isSafeInteger(alert?.version) || alert.version < 1) throw new Error('告警版本缺失，请刷新后重试。');
      if (!Number.isSafeInteger(alert.evidenceVersion) || alert.evidenceVersion < 1) throw new Error('证据版本缺失，请刷新后重试。');
      if (!Object.hasOwn(redlineActions, action)) throw new Error('请选择有效的处置动作。');
      const trimmed = typeof note === 'string' ? note.trim() : '';
      if (v2Length(trimmed) > 500) throw new Error('处置备注不能超过 500 字。');
      return { expectedVersion: alert.version, expectedEvidenceVersion: alert.evidenceVersion, action, note: trimmed };
    }
    const redlineSort = alerts => (Array.isArray(alerts) ? alerts : []).map((alert, index) => ({ alert, index }))
      .sort((a, b) => (({ P0: 0, P1: 1 })[a.alert.level] ?? 2) - (({ P0: 0, P1: 1 })[b.alert.level] ?? 2) ||
        String(b.alert.createdAt || '').localeCompare(String(a.alert.createdAt || '')) || a.index - b.index).map(entry => entry.alert);

    function RedlineBoard({ onCustomer }) {
      const [status, setStatus] = useState('open');
      const [alerts, setAlerts] = useState(null);
      const [error, setError] = useState('');
      const [forbidden, setForbidden] = useState('');
      const [acting, setActing] = useState(null);
      const [note, setNote] = useState('');
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [levelFilter, setLevelFilter] = useState('');
      const [counts, setCounts] = useState(null);
      const [nextCursor, setNextCursor] = useState(null);
      const [loadingMore, setLoadingMore] = useState(false);
      const cycle = useRef(null);
      async function load(next = status, nextLevel = levelFilter, appendCursor = '') {
        if (!appendCursor) {
          cycle.current?.abort();
          const controller = new AbortController();
          cycle.current = controller;
          setAlerts(null);
          setCounts(null);
          setLoadingMore(false);
          setNextCursor(null);
        } else {
          setLoadingMore(true);
        }
        const signal = cycle.current?.signal;
        setError('');
        try {
          const query = new URLSearchParams({ status: next, paged: '1', limit: '50' });
          if (nextLevel) query.set('level', nextLevel);
          if (appendCursor) query.set('cursor', appendCursor);
          const result = await v2Request('/redline/alerts?' + query, { signal });
          if (signal?.aborted) return;
          if (!Array.isArray(result) && !Array.isArray(result?.items)) throw new Error('未取得有效的告警列表。');
          const items = Array.isArray(result) ? redlineSort(result) : result.items;
          if (!Array.isArray(result) && result?.counts) setCounts(result.counts);
          setNextCursor(!Array.isArray(result) ? (result?.nextCursor || null) : null);
          setAlerts(prev => appendCursor && Array.isArray(prev) ? [...prev, ...items] : items);
        } catch (failure) {
          if (signal?.aborted) return;
          if (failure.code === 'CURSOR_INVALID') {
            setNextCursor(null);
            return void load(next, nextLevel, '');
          }
          if (failure.status === 403) setForbidden(failure.code === 'FORBIDDEN_SCOPE' || !failure.code ? '当前账号未开通质检复核权限，请联系管理员。' : failure.message);
          else setError(failure.message);
        } finally {
          if (!signal?.aborted) setLoadingMore(false);
        }
      }
      useEffect(() => { void load(status, levelFilter, ''); return () => cycle.current?.abort(); }, [status, levelFilter]);
      async function resolve(event) {
        event.preventDefault();
        if (busy || !acting) return;
        let payload;
        try { payload = redlinePayload(acting.alert, acting.action, note); }
        catch (failure) { return setNotice({ error: true, text: failure.message }); }
        setBusy(true);
        setNotice(null);
        try {
          await v2Request('/redline/alerts/' + encodeURIComponent(acting.alert.id) + '/resolve', { method: 'POST', json: payload });
          setNotice({ text: '已完成处置：' + redlineActions[acting.action] });
          setActing(null);
          setNote('');
          void load(status, levelFilter, '');
        } catch (failure) {
          if (failure.status === 403 && failure.code === 'FORBIDDEN_SCOPE') { setActing(null); setForbidden(failure.message); return; }
          if (failure.status === 404 || (failure.status === 409 && ['VERSION_CONFLICT', 'ALREADY_RESOLVED', 'EVIDENCE_REVOKED'].includes(failure.code))) {
            setActing(null);
            setNotice({ error: true, text: failure.status === 404 ? '找不到该红线告警，已刷新列表。' : failure.code === 'VERSION_CONFLICT'
              ? '告警版本已更新，已刷新列表。' : failure.message });
            void load(status, levelFilter, '');
            return;
          }
          setNotice({ error: true, text: failure.message });
        } finally { setBusy(false); }
      }
      if (forbidden) return h('section', { className: 'sales-section' }, h('h3', null, '暂无红线处置权限'), caption(forbidden));
      return h(Fragment, null,
        h('div', { className: 'sales-toolbar' },
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '处置状态' },
            ...Object.entries(redlineStatuses).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
              'aria-pressed': status === key, onClick: () => { setActing(null); setNotice(null); setStatus(key); } }, label))),
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '风险级别' },
            ...[['', '全部'], ['P0', 'P0 阻断' + (counts ? ' ' + (counts.P0 ?? 0) : '')], ['P1', 'P1 提醒' + (counts ? ' ' + (counts.P1 ?? 0) : '')]].map(([lvl, label]) =>
              h('button', { key: lvl || 'all', type: 'button', className: 'sales-chip', 'aria-pressed': levelFilter === lvl,
                onClick: () => { setActing(null); setLevelFilter(lvl); } }, label))),
          quietButton('刷新', { disabled: alerts === null && !error, onClick: () => void load(status, levelFilter, '') })),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        error && h('div', { className: 'sales-actions' }, caption('读取红线告警失败：' + error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load(status, levelFilter, '') })),
        alerts === null ? !error && h(ReadStatus,{text:'正在读取红线告警…'}) : !alerts.length
          ? h('p', { className: 'sales-empty' }, status === 'open' ? '当前没有待处置的红线告警。' : '当前状态暂无红线记录。')
          : h('div', { className: 'sales-v2-answer' }, ...alerts.map(alert => {
            const level = redlineLevel(alert.level);
            const category = redlineCategory(alert.category, alert.reason);
            const facts = [alert.reason && alert.reason !== category && '命中说明 · ' + alert.reason,
              '负责销售 · ' + (alert.ownerName || (alert.ownerId ? '已离开团队的同事' : '未指定')),
              alert.status !== 'open' && '处置结果 · ' + (redlineResults[alert.resolvedAction] || redlineStatuses[alert.status] || alert.status),
              alert.status !== 'open' && '处置人 · ' + (alert.resolvedByName || (alert.resolvedBy ? '已离开团队的同事' : '—')) + ' · ' + crmStamp(alert.resolvedAt),
              alert.resolvedNote?.trim() && '处置备注 · ' + alert.resolvedNote.trim()].filter(Boolean);
            const open = acting?.alert.id === alert.id;
            return h('article', { key: alert.id, className: 'sales-soft-card sales-v2-redline', 'data-level': alert.level },
              h('div', { className: 'sales-actions' }, h('span', { className: 'sales-pill', 'data-tone': level.tone }, level.label),
                h('strong', null, category), h('small', { className: 'sales-muted' }, crmStamp(alert.createdAt))),
              h('blockquote', null, alert.quoteRedacted || '（无摘录）'),
              ...facts.map(text => caption(text, { key: text })),
              alert.customerId && h('div', { className: 'sales-actions' }, caption('关联客户 · ' + (alert.customerName || alert.customerId)),
                onCustomer && quietButton('查看客户', { onClick: () => onCustomer(alert.customerId) })),
              alert.status === 'open' && !open && h('div', { className: 'sales-actions' },
                ...Object.entries(redlineActions).map(([action, label]) => button(label, { key: action,
                  className: action === 'confirm' ? 'sales-button sales-primary' : 'sales-button',
                  onClick: () => { setActing({ alert, action }); setNote(''); setNotice(null); } }))),
              open && h('form', { className: 'sales-form', onSubmit: resolve, 'aria-label': redlineActions[acting.action] },
                h('label', null, '处置备注（选填）', h('textarea', { rows: 2, value: note, disabled: busy,
                  placeholder: acting.action === 'dismiss' ? '说明误报原因（如上下文为合规声明）' : acting.action === 'remediate'
                    ? '说明已采取的整改措施' : '记录核查结论与跟进要求', onChange: event => setNote(event.target.value) }),
                h('small', { className: v2Length(note) > 500 ? 'sales-warning' : 'sales-muted' }, v2Length(note) + '/500 字')),
                h('div', { className: 'sales-actions' },
                  button(busy ? '提交中…' : '提交' + redlineActions[acting.action], { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
                  button('取消', { disabled: busy, onClick: () => setActing(null) }))));
          }),
          nextCursor && h('div', { className: 'sales-actions' },
            quietButton(loadingMore ? '加载中…' : '加载更多告警', { disabled: loadingMore, onClick: () => void load(status, levelFilter, nextCursor) }))));
    }
    // The visual workbench uses the existing authenticated evidence, upload and quick-note endpoints.
    const visualConversationStyles = `
      .sales-visual .v-flow { overflow-anchor: none; }
      .sales-visual .v-flow .words { min-width: 0; }
      .sales-visual .v-flow .who { flex-wrap: wrap; overflow-wrap: anywhere; }
      .sales-visual .v-flow .who .cut { max-width: 12em; }
      .sales-visual .v-flow .who .v-origin, .sales-visual .v-flow .who .v-origin:hover {
        display: inline-flex; align-items: center; gap: 6px; border: 1px solid transparent;
        color: var(--muted); cursor: default; white-space: nowrap;
      }
      .sales-visual .v-flow .v-match .bubble, .sales-visual .v-flow .callout.v-match {
        border-color: var(--blue); box-shadow: 0 0 0 2px var(--blue-soft);
      }
      .sales-visual .v-flow .callout audio, .sales-visual .v-file-media audio { width: 100%; height: 34px; }
      .sales-visual .v-flow .callout summary { cursor: pointer; flex-wrap: wrap; }
      .sales-visual .v-flow .callout .v-audio-track { position: relative; min-width: 0; height: 23px; }
      .sales-visual .v-flow .callout .v-audio-track::before {
        content: ""; position: absolute; inset: 0 4px;
        background: linear-gradient(to right, var(--blue) var(--played, 0%), var(--blue-stroke) var(--played, 0%));
        mask: repeating-linear-gradient(90deg, #000 0 2px, transparent 2px 4px) center / 100% 8px no-repeat,
          repeating-linear-gradient(90deg, #000 0 2px, transparent 2px 20px) center / 100% 16px no-repeat;
      }
      .sales-visual .v-flow .callout .v-audio-duration { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .sales-visual .v-flow .v-note { overflow-wrap: anywhere; text-align: center; font-size: 12px; color: var(--muted); }
      .sales-visual .v-review-hint, .sales-visual .v-draft-report { margin: 5px 0; font-size: 12px; overflow-wrap: anywhere; }
      .sales-visual .v-draft-report { max-height: 60px; overflow: auto; }
      /* 截图后台识别：顶栏入口、任务列表、当前客户的识别中提示 */
      .sales-visual .v-shot-tray { gap: 5px; font-size: 12px; color: var(--muted); }
      .sales-visual .v-shot-tray.ready { color: var(--warn); background: var(--orange-soft); border-color: var(--orange-stroke); }
      .sales-visual .v-shot-jobs { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; min-width: min(420px, 80vw); }
      .sales-visual .v-shot-jobs button { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); text-align: left; font-weight: 400; }
      .sales-visual .v-shot-jobs button:hover:not(:disabled) { background: var(--surface-hover); }
      .sales-visual .v-shot-jobs small { color: var(--subtle); flex: none; }
      .sales-visual .v-shot-jobs .muted { color: var(--muted); } .sales-visual .v-shot-jobs .orange { color: var(--warn); }
      .sales-visual .v-shot-running, .sales-visual .v-review-hint[data-error=true] { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-visual .v-shot-running { color: var(--muted); }
      .sales-visual .v-review-hint[data-error=true], .sales-visual .v-draft-report[role=alert],
      .sales-visual .v-flow [role=alert], .sales-visual .file[data-failed=true] { color: var(--red); }
      .sales-visual .file .txt.cut { flex: 1; text-align: left; }
      .sales-visual .file .ico { flex: none; }
      .sales-visual .v-file-media { display: grid; gap: 12px; overflow-wrap: anywhere; }
      .sales-visual .v-file-media img { max-width: 100%; max-height: 66dvh; object-fit: contain; margin-inline: auto; }
      .sales-visual .v-flow .v-archive-file { overflow-wrap: anywhere; min-width: 0; }
      .sales-visual .v-flow .v-archive-file button { flex: none; }
      .sales-visual .inputArea input[hidden] { display: none; }
      .sales-visual .inputArea .attRow .file { min-width: 0; }
      .sales-visual .inputArea .composeFoot small { min-width: 0; max-width: 45%; white-space: nowrap; }
      .sales-visual .inputArea .composeFoot small svg { flex: none; }
      @media (max-width:745px) { .sales-visual .inputArea .v-submit { margin-left: auto; } }
      .sales-visual .chat .overlayDrop { pointer-events: none; }
      .sales-visual .chat .overlayDrop[hidden] { display: none; }
      .sales-visual .sales-modal-box[data-variant^="shot-review"] { width: min(670px, 94vw); max-height: 88dvh; overflow: auto; }
      .sales-visual .sales-modal-box[data-variant="shot-review-split"] { width: min(1180px, 96vw); height: 88dvh; }
      .sales-visual .sales-modal-box[data-variant^="shot-review"][open] { display: flex; flex-direction: column; overflow: hidden; }
      .sales-visual .sales-shot-import .sales-actions { flex-wrap: wrap; }
      /* 核对截图：微信式左右气泡，客户在左、我方在右（工作台浅蓝） */
      .sales-visual .sales-modal-box[data-variant^="shot-review"] .sales-shot-import { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .sales-shot-main { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .sales-shot-originals { display: flex; flex-wrap: wrap; gap: 6px; }
      /* 打开原图：左原图、右核对；长截图在左栏按宽度铺满、上下滚动 */
      .sales-visual .sales-modal-box .sales-shot-import[data-split=true] { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); grid-template-rows: auto minmax(0, 1fr); gap: 10px 16px; }
      .sales-visual .sales-modal-box .sales-shot-import[data-split=true] > h3 { grid-column: 1 / -1; }
      .sales-visual .v-shot-originals { min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
      .sales-visual .v-shot-originals-head { display: flex; align-items: center; gap: 6px; padding: 6px; border-bottom: 1px solid var(--line); background: var(--bg); }
      .sales-visual .v-shot-originals-tabs { flex: 1; min-width: 0; display: flex; gap: 4px; overflow-x: auto; }
      .sales-visual .v-shot-originals-head button { min-height: 26px; padding: 0 8px; font-weight: 400; flex: none; }
      .sales-visual .v-shot-originals-tabs button[aria-pressed=true] { color: var(--focus); background: var(--blue-soft); border-color: var(--blue-stroke); }
      .sales-visual .v-shot-originals-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
      .sales-visual .v-shot-originals-body .v-review-image { display: block; max-width: 100%; height: auto; margin: 0 auto; cursor: zoom-in; }
      .sales-visual .v-shot-originals-body[data-actual=true] .v-review-image { max-width: none; cursor: zoom-out; }
      @media (max-width: 900px) {
        .sales-visual .sales-modal-box .sales-shot-import[data-split=true] { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 42dvh) minmax(0, 1fr); }
      }
      .sales-visual .sales-shot-import { --shot-in: var(--card); --shot-out: #e3edfd; }
      [data-theme="dark"] .sales-visual .sales-shot-import { --shot-in: #1b1e25; --shot-out: #19294a; }
      .sales-visual .sales-shot-legend { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
      .sales-visual .sales-shot-legend > span:first-child { display: inline-flex; align-items: center; gap: 4px; }
      .sales-visual .sales-shot-key { width: 10px; height: 10px; border-radius: 3px; border: 1px solid var(--line-strong); background: var(--shot-in); }
      .sales-visual .sales-shot-key.out { margin-left: 8px; background: var(--shot-out); border-color: var(--blue-stroke); }
      .sales-visual .sales-shot-rows { flex: 1; min-height: 160px; overflow: auto; overscroll-behavior: contain; list-style: none; margin: 0; padding: 4px 14px 14px; display: block; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); }
      .sales-visual .sales-shot-time { text-align: center; margin: 12px 0 8px; }
      .sales-visual .sales-shot-time button { border: 0; background: transparent; min-height: 0; padding: 2px 7px; border-radius: 5px; font-size: 11px; font-weight: 400; color: var(--subtle); }
      .sales-visual .sales-shot-time button:hover { background: var(--surface-hover); }
      .sales-visual .sales-shot-time[data-estimated=true] button { color: var(--orange); background: var(--orange-soft); }
      .sales-visual .sales-shot-row { display: flex; gap: 9px; align-items: flex-start; margin: 0 0 12px; padding: 0; border: 0; background: transparent; }
      .sales-visual .sales-shot-row[data-side=out] { flex-direction: row-reverse; }
      .sales-visual .sales-shot-row[data-side=unknown] { justify-content: center; }
      .sales-visual .sales-shot-avatar { width: 34px; height: 34px; min-height: 0; padding: 0; flex: none; border-radius: 7px; font-size: 13px; font-weight: 600; color: var(--muted); background: var(--shot-in); border: 1px solid var(--line); }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-avatar { background: var(--blue); border-color: var(--blue); color: #fff; }
      .sales-visual .sales-shot-body { max-width: 72%; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-body { align-items: flex-end; }
      .sales-visual .sales-shot-row[data-side=unknown] .sales-shot-body { max-width: 86%; align-items: center; }
      .sales-visual .sales-shot-meta { display: flex; gap: 5px; margin: 0 2px 3px; }
      .sales-visual .sales-shot-meta:empty { display: none; }
      .sales-visual .sales-shot-meta small { font-size: 10.5px; color: var(--subtle); padding: 0 5px; border-radius: 4px; background: var(--line-soft); }
      .sales-visual .sales-shot-meta small[data-warn=true] { color: var(--orange); background: var(--orange-soft); }
      .sales-visual .sales-shot-imgtag { min-height: 0; padding: 0 5px; border: 0; border-radius: 4px; font-size: 10.5px; font-weight: 400; color: var(--subtle); background: var(--line-soft); }
      .sales-visual .sales-shot-imgtag:hover, .sales-visual .sales-shot-imgtag[data-on=true] { color: var(--focus); background: var(--blue-soft); }
      .sales-visual .sales-shot-bubble { position: relative; min-width: 40px; padding: 8px 11px; border-radius: 6px; font-size: 13.5px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; outline: none; cursor: text; color: var(--ink); background: var(--shot-in); border: 1px solid var(--line); }
      .sales-visual .sales-shot-bubble::before { content: ""; position: absolute; top: 11px; border: 6px solid transparent; }
      .sales-visual .sales-shot-row[data-side=in] .sales-shot-bubble::before { left: -12px; border-right-color: var(--shot-in); }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-bubble { background: var(--shot-out); border-color: var(--blue-stroke); }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-bubble::before { right: -12px; border-left-color: var(--shot-out); }
      .sales-visual .sales-shot-row[data-side=unknown] .sales-shot-bubble { border: 1.5px dashed var(--orange); }
      .sales-visual .sales-shot-bubble:focus { box-shadow: 0 0 0 2px var(--blue-stroke); }
      .sales-visual .sales-shot-pick { display: flex; gap: 8px; margin-top: 6px; }
      .sales-visual .sales-shot-pick button { border-radius: 14px; color: var(--muted); font-weight: 400; }
      .sales-visual .sales-shot-pick button[data-side=out] { color: var(--blue); border-color: var(--blue-stroke); }
      .sales-visual .sales-shot-tools { display: flex; gap: 4px; margin-top: 5px; }
      .sales-visual .sales-shot-tools button { min-height: 24px; padding: 0 8px; font-size: 11.5px; font-weight: 400; color: var(--muted); border-color: var(--line); }
      .sales-visual .sales-shot-tools button[data-danger=true] { color: var(--red); }
      .sales-visual .sales-shot-time-input { margin-top: 5px; font-size: 12px; padding: 3px 6px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--bg); }
    `;

    const visualImageAccept = '.jpg,.jpeg,.png,.webp';
    const visualAudioAccept = pcAudioTypes.map(type => '.' + type).join(',')+',.md';
    const visualTime = stamp => Number.isFinite(Date.parse(stamp)) ? crmClock.format(new Date(stamp)) : '时间待核';
    function visualDuration(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return '';
      const total = Math.round(seconds);
      return [Math.floor(total / 60), total % 60].map(n => String(n).padStart(2, '0')).join(':');
    }

    // The tick marks are a playback ruler. The evidence endpoint supplies no waveform or transcript.
    function visualPlayback(event) {
      const audio = event.currentTarget;
      const track = audio.closest('details')?.querySelector('.v-audio-track');
      if (!track || !Number.isFinite(audio.duration) || !audio.duration || !Number.isFinite(audio.currentTime)) return;
      const percent = Math.min(100, Math.max(0, Math.round(audio.currentTime / audio.duration * 100)));
      track.style.setProperty('--played', percent + '%');
      track.setAttribute('aria-valuenow', String(percent));
      track.title = '播放进度 ' + visualDuration(audio.currentTime) + ' / ' + visualDuration(audio.duration);
    }

    function visualChronology(state, events, filesOnly) {
      const rows = [];
      const seenImages = new Set();
      for (const message of state.messages) {
        if (filesOnly) {
          if (!message.imageUrl && !['file', 'image'].includes(message.msgType)) continue;
          if (message.imageUrl && seenImages.has(message.imageUrl)) continue;
          if (message.imageUrl) seenImages.add(message.imageUrl);
        }
        rows.push({ key: 'message:' + message.id, at: message.occurredAt, message });
      }
      for (const rec of state.recordings || []) {
        rows.push({ key: 'recording:' + rec.recordingId, at: rec.occurredAt, rec });
      }
      if (!filesOnly) for (const [index, event] of (events || []).entries()) {
        if (event.type !== 'follow' || !['note', 'paste'].includes(event.source) || event.revokedAt) continue;
        rows.push({ key: 'note:' + (event.id || event.at + ':' + index), at: event.at, note: event });
      }
      const time = row => Number.isFinite(Date.parse(row.at)) ? Date.parse(row.at) : -Infinity;
      rows.sort((a, b) => time(a) - time(b));
      return filesOnly ? rows : positionRows(rows,state.positions);
    }

    function visualSource(rows, jump) {
      const id = jump?.sourceId ?? jump?.id;
      if (!id) return null;
      const rec = /^recording:(.+):\d+$/.exec(id);
      if (rec || jump.sourceType === 'phone_asr') {
        const row = rows.find(item => item.rec?.recordingId === (rec?.[1] || id));
        if (row) return { key: row.key, hint: '已定位原录音，请播放核对。' };
        if (rec) return { hint: '对应录音已不可用，请核对最新材料。' };
      }
      const position = rows.find(item=>item.slot?.side==='at' && item.slot.anchor===id);
      if(position)return {key:position.key};
      const row = rows.find(item => item.message && String(item.message.id) === String(id));
      if (!row) return { missing: true };
      const version = jump.sourceVersion ?? jump.version;
      if ((version != null && row.message.version !== version) ||
          (jump.sourceType && jump.sourceType !== row.message.source)) {
        return { hint: '来源版本已变化，请核对最新记录。' };
      }
      return { key: row.key };
    }

    function visualBubble(text, quote, incoming) {
      const start = quote ? text.indexOf(quote) : -1;
      if (start >= 0) return h(Fragment, null, text.slice(0, start), h('mark', null, quote), text.slice(start + quote.length));
      if (!incoming) return text;
      // Emphasise literal document names and times only. Never manufacture an appointment from them.
      const fragments = text.split(/((?:[一二三四五六七八九十\d]+个?校区的?)?(?:试点)?(?:排期表|报价单|报价表|课程安排|师资介绍|课程介绍|课表)|(?:今天|明天|后天)?(?:下午|上午|晚上|早上)?[一二三四五六七八九十两\d]{1,3}点(?:半|[一二三四五六七八九十\d]{1,3}分)?|(?:[01]?\d|2[0-3])[:：][0-5]\d(?:\s*(?:至|到|[-~—])\s*(?:[01]?\d|2[0-3])[:：][0-5]\d)?)/u);
      return fragments.map((part, i) => i % 2 ? h('mark', { key: i }, part) : part);
    }

    function VisualEvidence({ card, id, signal, onCallSaved, canPosition, clearDrag, filesOnly, flow, jump, state, loading, error, load, audioUrls, playRecording,
      preview, openImage, closePreview, onTranscript }) {
      const rows = visualChronology(state, state.denied ? [] : card.events, filesOnly);
      const writable = canPosition && !filesOnly && !state.denied;
      const edit = (slot,anchor,side,files) => openCallEditor({request:v2Request,id,signal,slot,anchor,side,files,
        context:slot ? callRowContext(state.messages,slot) : anchor.content.slice(0,100),onDone:onCallSaved});
      const place = (slot,anchor,side) => ({
        onClick:()=>edit(slot,anchor,side),
        onDragOver:e=>{e.preventDefault();e.stopPropagation();clearDrag();e.currentTarget.dataset.drag='true';},
        onDragLeave:e=>{delete e.currentTarget.dataset.drag;},
        onDrop:e=>{e.preventDefault();e.stopPropagation();clearDrag();delete e.currentTarget.dataset.drag;
          edit(slot,anchor,side,[...e.dataTransfer.files]);}
      });
      const target = visualSource(rows, filesOnly ? null : jump);
      const anchor = useRef(null);
      const previous = useRef(null);
      const focused = useRef(null);
      const firstLoad = useRef(true);
      const lastFeed = useRef(filesOnly);
      const tail = useRef(null);
      const search = useRef({ jump, pages: 0 });
      // The plan shortcuts and attachment tray can resize the viewport after
      // the first paint. Follow the tail only if the reader was already there.
      useEffect(() => {
        const root = flow.current;
        if (!root || filesOnly || typeof ResizeObserver === 'undefined') return;
        let lastHeight = root.clientHeight;
        const observer = new ResizeObserver(() => {
          const tailGap = root.scrollHeight - root.scrollTop - lastHeight;
          if (Math.abs(tailGap) < 3 && !previous.current) root.scrollTop = root.scrollHeight;
          lastHeight = root.clientHeight;
        });
        observer.observe(root);
        return () => observer.disconnect();
      }, [filesOnly]);
      useEffect(() => {
        if (!state.loaded || loading || error) return;
        const root = flow.current;
        if (!root) return;
        if (search.current.jump !== jump) search.current = { jump, pages: 0 };
        // Bound automatic lookups. Older pages remain accessible via the explicit history control.
        if (target?.missing && state.nextCursor && search.current.pages < 3) {
          search.current.pages++;
          void load();
          return;
        }
        if (target && (focused.current?.jump !== jump || focused.current?.key !== target.key) && anchor.current) {
          anchor.current.scrollIntoView({ block: 'center', behavior: 'auto' });
          focused.current = { jump, key: target.key };
        } else if (previous.current) {
          const old = previous.current;
          root.scrollTop = old.top + root.scrollHeight - old.height;
        } else if (firstLoad.current || lastFeed.current !== filesOnly ||
            (rows.at(-1)?.note && rows.at(-1).key !== tail.current)) {
          root.scrollTop = filesOnly ? 0 : root.scrollHeight;
        }
        lastFeed.current = filesOnly;
        tail.current = rows.at(-1)?.key;
        firstLoad.current = false;
        previous.current = null;
      }, [state, card.events, loading, error, jump, filesOnly]);
      const loadEarlier = () => {
        const root = flow.current;
        previous.current = root && { top: root.scrollTop, height: root.scrollHeight };
        void load();
      };
      const content = [];
      const pending = state.positions?.filter(p=>['pending','later','failed'].includes(p.status)) || [];
      if(writable && pending.length) content.push(h('button',{type:'button',key:'pending-calls',className:'txt',
        onClick:()=>callPendingList({request:v2Request,signal,customerId:id,onSelect:slot=>void openPendingCall(slot,v2Request,signal,onCallSaved)})},
        '通话 '+state.positions.length+' 次 · 待处理 '+pending.length+' 次'));
      if (!filesOnly && (state.coverage === 'partial' || state.messages.some(msg => msg.source === 'legacy_collector'))) {
        content.push(h('div', { key: 'coverage', className: 'v-note' }, '仅显示已入档的沟通，记录可能不完整。'));
      }
      if (state.nextCursor) content.push(h('button', { key: 'earlier', type: 'button', className: 'txt',
        disabled: loading, onClick: loadEarlier }, loading ? '正在读取…' : '更早的记录'));
      if (target && !target.key && state.loaded && !loading && !error) {
        content.push(h('div', { key: 'missing', ref: anchor, role: 'status', className: 'internal' },
          target.hint || (state.nextCursor ? '当前记录中未找到原话，可继续查看更早的记录。' : '未找到对应原话，材料可能已更新或撤回。')));
      }
      let day = '', startOfDay = 0;
      for (const [rowIndex,row] of rows.entries()) {
        const at = Date.parse(row.at);
        const stamp = Number.isFinite(at) ? crmToday(at) : null;
        if (day !== stamp) {
          day = stamp;
          startOfDay = content.length;
          const date = day && day.split('-').map(Number);
          const today = crmToday();
          const prefix = day === today ? '今天 · ' : date && !today.startsWith(date[0] + '-') ? date[0] + ' 年 ' : '';
          content.push(h('div', { key: 'day:' + row.key, className: 'dater', 'data-today': day === today || undefined },
            date ? prefix + date[1] + ' 月 ' + date[2] + ' 日' : '日期待核对'));
        }
        const { rec, message, note } = row;
        const match = row.key === target?.key;
        const props = { key: row.key, ref: match ? anchor : undefined, 'data-source-id': rec?.recordingId || message?.id };
        const time = visualTime(rec?.occurredAt || row.at);
        if (row.slot) {
          const slot=row.slot;
          if(writable && slot.side==='at' && row.original===state.messages[0]) content.push(h('button',{
            type:'button',key:'before:'+row.key,className:'call-gap',...place(null,row.original,'before')},'＋ 在此之前插入通话'));
          content.push(h('div',{...props,className:'internal call-position','data-source-id':slot.side==='at'?slot.anchor:slot.id},
            h('div',{className:'call-line'},visIcon('phone-incoming'),
              h('strong',null,slot.channel),slot.seconds ? callDuration(slot.seconds)+' · ' : '',callLabel(slot),
              slot.side==='at' && row.original.imageUrl && h('button',{type:'button',className:'txt',onClick:()=>openImage(row.original.imageUrl)},'原图'),
              writable && h('button',{type:'button',className:'call-drop',...place(slot)},
                slot.recordingIds.length ? '管理录音' : '补录音 · 可拖入')),
            slot.note && h('small',null,'销售速记 · '+slot.note)));
          if(writable && slot.side==='at' && row.original===state.messages.at(-1)) content.push(h('button',{
            type:'button',key:'after:'+row.key,className:'call-gap',...place(null,row.original,'after')},'＋ 在此之后插入通话'));
        } else if (note) {
          content.push(h('div', { ...props, className: 'internal' },
            h('div', { className: 'row quiet' }, visIcon('lock'), '内部记录 · ' + time + (note.actor ? ' · ' + note.actor : '')),
            [note.text, ...(note.quickTags || [])].filter(Boolean).join(' · ')));
        } else if (rec?.kind==='markdown') {
          content.push(h('div',{...props,className:'internal call-position'},
            h('div',{className:'call-line'},visIcon('file'),h('b',null,'MD 转写文档'),visualTime(rec.occurredAt),
              h('button',{type:'button',className:'txt',onClick:()=>onTranscript(rec)},'查看转写'))));
        } else if (rec) {
          const audio = audioUrls[rec.recordingId];
          content.push(h('details', { ...props, className: 'callout' + (match ? ' v-match' : ''), open: match || undefined,
            onToggle: e => { if (!e.currentTarget.open) e.currentTarget.querySelector('audio')?.pause(); } },
            h('summary', { onClick: e => {
              if (!e.currentTarget.parentElement.open && rec.mediaUrl && !audio?.url && !audio?.loading) void playRecording(rec);
            } }, visIcon('phone-incoming'), h('b', null, '通话录音'),
              h('span', { className: 'quiet' }, time),
              h('span', { className: 'sound grow v-audio-track', role: 'progressbar', title: '播放进度',
                'aria-label': '录音播放进度', 'aria-valuenow': 0 }),
              h('span', { className: 'v-audio-duration' }, visualDuration(rec.duration)),
              rec.state && onTranscript
                ? h('button', { type:'button', className:'txt push v-transcript-open', 'aria-label':'查看通话转写 · ' + time,
                    onClick: e => { e.preventDefault(); e.stopPropagation(); e.currentTarget.closest('details')?.querySelector('audio')?.pause(); onTranscript(rec); } },
                  rec.speakerReviewPending ? '核对发言人' : !rec.asrConfigured && rec.state === 'queued' ? '转写未启用' : transcriptionLabel(rec.state))
                : h('span', { className: 'blue push' }, rec.mediaUrl ? '播放录音' : '暂不可用'), visIcon('chevron-down')),
            match && h('div', { className: 'minor' }, target.hint),
            h('div', { className: 'trans fine' },
              audio?.url ? h('audio', { controls: true, src: audio.url, onError:audio.onError, 'aria-label': '通话录音 ' + time, onTimeUpdate: visualPlayback,
                onLoadedMetadata: e => {
                  const player = e.currentTarget;
                  if (player.closest('details')?.open) void player.play().catch(() => {});
                } }) :
                h(Fragment, null, audio?.error && h('div', { role: 'alert' }, audio.error),
                  rec.mediaUrl ? h('button', { type: 'button', disabled: !!audio?.loading, onClick: () => void playRecording(rec) },
                    audio?.loading ? '正在加载…' : audio?.error ? '重试播放' : '播放录音') : '录音暂不可用'))));
        } else {
          const mine = message.direction === 'outgoing';
          const who = mine ? (card.readOnly ? card.ownerName || '我方' : '我') :
            message.direction === 'incoming' ? visName(card).name : '说话人待核对';
          const source = evidenceSources[message.source] || '其他来源';
          const image = message.imageUrl && h('button', { type: 'button', className: 'txt', title: '查看原图',
            'aria-label': '查看原图 · ' + time, onClick: () => void openImage(message.imageUrl) }, visIcon('photo'), filesOnly ? '查看原图' : source);
          if(writable && (message===state.messages[0] || rows[rowIndex-1]?.slot || rows[rowIndex-1]?.positioned)) content.push(h('button',{type:'button',key:'before:'+row.key,
            className:'call-gap',...place(null,message,'before')},'＋ 在此之前插入通话'));
          content.push(filesOnly
            ? h('div', { ...props, className: 'card line v-archive-file' },
              h('span', { className: 'grow' }, source + ' · ' + time), image || '没有可查看的原件')
            : h('div', { ...props, className: 'entry' + (mine ? ' mine' : '') + (match ? ' v-match' : ''), 'data-stamp': time },
              h('span', { className: 'avatar', 'aria-hidden': true }, [...who][0]),
              h('div', { className: 'words' },
                h('div', { className: 'who' }, h('span', { className: 'cut' }, who),
                  h('span', null, time + (message.timeEstimated ? '（估算）' : '')), image ||
                    (message.source === 'screenshot_vlm' ? h('span', { className: 'txt v-origin', title: '来源为截图识别，当前没有可供预览的原图' },
                      visIcon('photo'), source) : h('span', null, source))),
                h('div', { className: 'bubble' }, visualBubble(evidenceText(message), match && jump?.quote, message.direction === 'incoming')))));
          if(writable) content.push(h('button',{type:'button',key:'after:'+row.key,className:'call-gap',
            ...place(null,message,'after')},'＋ 插入通话或拖入录音'));
        }
      }
      // Keep a full conversation from the latest day together. A short
      // exchange still shares the viewport with yesterday's context.
      if (!filesOnly && startOfDay > 0 && content.slice(startOfDay).filter(item=>item?.props?.className!=='call-gap').length >= 5) {
        const latest = content.splice(startOfDay);
        content.push(h('div', { key: 'latest:' + day, className: 'v-latest-day' }, ...latest));
      }
      if (state.loaded && !error && !rows.length) content.push(h('div', { key: 'empty', className: 'empty' },
        filesOnly ? '当前已加载的记录中暂无附件。' : '还没有聊天记录。'));
      if (!state.loaded && !error) content.push(h(ReadStatus,{key:'loading',text:'正在读取聊天记录…'}));
      if (error) content.push(h('div', { key: 'error', className: 'v-note', role: 'alert' }, error, ' ',
        h('button', { type: 'button', onClick: () => void load() }, '重试')));
      if (preview) content.push(h(Modal, { key: 'photo', title: '截图原图', onClose: closePreview },
        h('div', { className: 'v-file-media' }, h('div', { className: 'line' }, h('strong', null, '截图原图'), h(CloseButton, { onClose: closePreview })),
          preview.loading && '正在加载加密原图…', preview.error && h('p', { role: 'alert' }, preview.error),
          preview.url && h('img', { src: preview.url, alt: '聊天截图原图' }))));
      return h(Fragment, null, ...content);
    }

    function visualFiles(existing, incoming, canUseImages) {
      const files = existing.slice();
      const warnings = [];
      for (const file of incoming) {
        const name = file.name || '剪贴板图片';
        const image = shotTypes.has(file.type) || (!file.type && /\.(jpe?g|png|webp)$/i.test(name));
        const key = JSON.stringify([name, file.size, file.lastModified]);
        if (files.some(item => item.key === key)) { warnings.push(name + ' 已在草稿中'); continue; }
        if (files.length >= 16) { warnings.push('每次最多暂存 16 件，请分批处理'); break; }
        if (!file.size) { warnings.push(name + ' 为空'); continue; }
        if (image) {
          if (!canUseImages) { warnings.push('当前客户不支持截图入档'); continue; }
          const error = pcShotError([...files.filter(item => item.image).map(item => item.file), file], true);
          if (error) { warnings.push(name + ' · ' + error); continue; }
        } else {
          try { pcAudioExtension(file); }
          catch (error) { warnings.push(name + ' · ' + error.message); continue; }
        }
        files.push({ key, name, image, file, status: 'draft' });
      }
      return { files, warning: [...new Set(warnings)].join('；') };
    }

    function visualDraft(id, store) {
      const saved = store?.current?.get(id);
      const files = (saved?.files || []).map(row => ['queued', 'uploading'].includes(row.status)
        ? { ...row, status: 'failed', text: '上次上传结果未知，请核对后再重试' } : row);
      return { id, text: saved?.text || '', files };
    }

    function useLocalMedia(file) {
      const [preview, setPreview] = useState(null);
      useEffect(() => {
        if (!file) return;
        const src = URL.createObjectURL(file);
        setPreview({ file, src });
        return () => URL.revokeObjectURL(src);
      }, [file]);
      return preview && preview.file === file ? preview.src : null;
    }
    // 核对截图的原图面板：长截图默认按面板宽度铺满、上下滚动；点图片在「适合宽度」和「原始大小」之间切换。
    function VisualShotOriginals({ customerId, files, duplicate, index, onPick, onClose }) {
      const [actual, setActual] = useState(false);
      const [remote, setRemote] = useState(null);
      const source = files[index];
      useEffect(() => {
        setActual(false);
        if (typeof source !== 'string') return;
        const controller = new AbortController();
        const { signal } = controller;
        setRemote(null);
        readSessionMedia(source, { customerId, request:v2Request, signal, load: path=>v2FetchBlob(path,{signal}) })
          .then(file => { if (!signal.aborted) setRemote({source,file}); })
          .catch(error => { if (!signal.aborted) setRemote({source,error:error.message || '原图暂不可用'}); });
        return () => controller.abort();
      }, [customerId,source,index]);
      const current = source === remote?.source ? remote : null;
      const url = useLocalMedia(typeof source === 'string' ? current?.file : source);
      return h('aside', { className: 'v-shot-originals', 'aria-label': '截图原图' },
        h('div', { className: 'v-shot-originals-head' },
          h('div', { className: 'v-shot-originals-tabs' }, ...files.map((file, i) => h('button', { type: 'button', key: i,
            'aria-pressed': i === index, title: file?.name, disabled: !file, onClick: () => onPick(i) },
            (files.length > 1 ? '原图 ' + (i + 1) : '原图') + (duplicate?.includes(i) ? ' · 重复' : '')))),
          h('button', { type: 'button', onClick: () => setActual(!actual) }, actual ? '适合宽度' : '原始大小'),
          h('button', { type: 'button', onClick: onClose }, '收起')),
        // 换图时重新挂载，滚动回到顶部。
        h('div', { key: index, className: 'v-shot-originals-body', 'data-actual': actual || undefined },
          !url && h('span',{role:current?.error?'alert':'status'}, current?.error || '正在读取原图…'),
          url && h('img', { className: 'v-review-image', alt: '待核对原图 ' + (index + 1), src: url,
            title: actual ? '点击适合宽度' : '点击查看原始大小', onClick: () => setActual(!actual) })));
    }
    function VisualFilePreview({ entry, name, close, setTime }) {
      const url = useLocalMedia(entry.file);
      return h(Modal, { title: '本地预览', onClose: close },
        h('div', { className: 'v-file-media' }, h('div', { className: 'line' },
          h('strong', null, '本地预览 · ' + name), h(CloseButton, { onClose: close })),
        h('span', null, entry.name),
        url && (entry.image ? h('img', { src: url, alt: '暂存截图' }) : h('audio', { src: url, controls: true })),
        !entry.image && h(Fragment, null,
          h('span', { className: 'minor' }, '本地播放取决于浏览器对录音格式的支持。'),
          h('label', { className: 'row wrap' }, '实际通话时间',
            h('input', { type: 'datetime-local', value: entry.occurredAt ? shotLocalTime(entry.occurredAt) : '',
              disabled: !setTime, max: shotLocalTime(new Date()), onChange: e => setTime(e.target.value) })),
          h('small', null, '使用本机时区。未填时按上传时间入档。'))));
    }
    function VisualAttachment({ item, open, remove, retry, disabled }) {
      const thumb = useLocalMedia(item.image ? item.file : null);
      const failed = ['failed', 'invalid'].includes(item.status);
      return h('div', { className: 'file', 'data-failed': failed, title: [item.name, item.text].filter(Boolean).join(' · ') },
        item.image ? thumb && h('img', { src: thumb, alt: '' }) : visIcon('file-music'),
        h('button', { type: 'button', className: 'txt cut', onClick: open }, item.name),
        failed ? h('button', { type: 'button', className: 'txt', onClick: retry, disabled }, '重试') :
          item.text && h('small', null, item.text),
        h('button', { type: 'button', className: 'ico', 'aria-label': '移除附件 ' + item.name,
          disabled, onClick: remove }, visIcon('x')));
    }

    function VisualConversation({ id, card, editable, actions, feed, setFeed, heading, children, evidenceRevision,
      draftStore, shotDrafts, quickShotPicker, onSaved, onSubmitNote, onDraftChange, onDraftPlan, onTranscript, jump, quickActions, legacyActions, hasNoteTags = false }) {
      const wecom = wecomCustomerId(id);
      const canShot = wecom && actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false;
      const canRecord = actions?.uploadRecording !== false;
      const name = visName(card).name;
      const flow = useRef(null);
      const allPicker = useRef(null);
      const localPicker = useRef(null);
      const imagePicker = quickShotPicker || localPicker;
      const audioPicker = useRef(null);
      const images = useRef(null);
      const audio = useRef(null);
      const scope = useRef(null);
      const submitting = useRef(false);
      const batch = useRef([]);
      const [dragging, setDragging] = useState(false);
      const [saving, setSaving] = useState(false);
      const [review, setReview] = useState(!!shotDrafts?.current?.has(id));
      const [report, setReport] = useState('');
      const [local, setLocal] = useState(null);
      const [draft, setDraft] = useState(visualDraft(id, editable && draftStore));
      const current = useRef(draft);
      const hasData = editable && (review || hasNoteTags || !!draft.text || draft.files.length > 0);
      const sending = files => files.some(row => ['queued', 'uploading'].includes(row.status));
      const busy = saving || sending(draft.files);
      const inDialog = event => event.target?.closest?.('dialog') || document.querySelector('dialog[open]');

      function patch(next) {
        if (scope.current?.aborted || !editable || current.current?.id !== id) return;
        const value = { ...current.current, ...next };
        current.current = value;
        if (value.text || value.files.length) draftStore?.current?.set(id, value);
        else draftStore?.current?.delete(id);
        setDraft(value);
      }
      function add(files) {
        if (!editable || scope.current?.aborted || !files.length) return;
        if (submitting.current || sending(current.current.files)) return setReport('本批正在保存，请完成后再添加附件。');
        if (!canRecord && Array.from(files).some(file => !/^image\//.test(file.type))) return setReport('当前不可上传录音。');
        const docs=Array.from(files).filter(file=>/\.md$/i.test(file.name));
        if(docs.length) {
          if(files.length!==1)return setReport('请逐份核对 MD 文档，音频和图片请分开添加。');
          return openSpeakerReview({id,request:v2Request,signal:scope.current,file:docs[0],onSaved:()=>onSaved('audio')});
        }
        const next = visualFiles(current.current.files, files, canShot);
        patch({ files: next.files });
        setReport(next.warning);
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller.signal;
        if (!editable) {
          draftStore?.current?.delete(id);
          shotDrafts?.current?.delete(id);
        }
        const restored = visualDraft(id, draftStore);
        current.current = restored;
        setDraft(restored);
        setReport(''); setSaving(false); setLocal(null); setDragging(false);
        setReview(!!shotDrafts?.current?.has(id));
        submitting.current = false;
        const paste = event => {
          if (controller.signal.aborted || event.defaultPrevented || inDialog(event) ||
              event.target?.closest?.('input,select,textarea:not([data-v-memo]),[contenteditable=true]')) return;
          const files = Array.from(event.clipboardData?.files || []);
          if (!files.length) for (const item of Array.from(event.clipboardData?.items || [])) {
            const file = item.kind === 'file' && item.getAsFile();
            if (file) files.push(file);
          }
          if (!files.length) return;
          event.preventDefault();
          add(files);
        };
        if (editable) window.addEventListener('paste', paste);
        return () => {
          controller.abort();
          if (editable) window.removeEventListener('paste', paste);
        };
      }, [id, editable, canShot, canRecord, draftStore, shotDrafts]);
      useEffect(() => { onDraftChange?.(id, hasData); }, [id, hasData]);
      useEffect(() => {
        if (feed !== 'chat' && flow.current) flow.current.scrollTop = 0;
      }, [feed]);

      // Each file retains its identity and occurrence time on retry. Only acknowledged rows leave the tray.
      function queueChanged(updates) {
        const updatesById = new Map(updates.map(item => [item.key, item]));
        patch({ files: current.current.files.flatMap(row => {
          const change = updatesById.get(row.key);
          return change?.status === 'saved' ? [] : [change ? { ...row, ...change } : row];
        }) });
      }
      async function save(retryKey) {
        const signal = scope.current;
        if (!editable || !signal || signal.aborted || submitting.current || sending(current.current.files)) return;
        const snapshot = current.current;
        const text = snapshot.text.trim();
        const entries = snapshot.files.filter(item => !retryKey || item.key === retryKey);
        const photos = entries.filter(item => item.image);
        const clips = entries.filter(item => !item.image);
        if (photos.length && !canShot || clips.length && !canRecord) return setReport('附件权限已变化，请移除附件后再保存。');
        if (photos.length && (review || shotDrafts?.current?.has(id))) return setReport('请先核对上一批截图，或将这批截图移出草稿。');
        if (photos.length && !images.current || clips.length && !audio.current) return setReport('上传组件正在准备，请稍后重试。');
        submitting.current = true;
        setSaving(true);
        setReport('');
        try {
          // Save the note before the uploads change the CRM version. Attachment-only saves do not create empty notes.
          if (!retryKey && (text || hasNoteTags)) {
            const response = await onSubmitNote(text);
            if (signal.aborted || response === false) return;
            patch({ text: '' });
          }
          if (signal.aborted) return;
          setFeed('chat');
          const ready = entries.map(item => ({ ...item, status: 'queued', text: '等待上传',
            occurredAt: item.occurredAt || null }));
          batch.current = ready.map(item=>item.key);
          const byKey = new Map(ready.map(item => [item.key, item]));
          patch({ files: current.current.files.map(row => byKey.get(row.key) || row) });
          if (clips.length) audio.current(ready.filter(item => !item.image));
          if (photos.length) {
            queueChanged(photos.map(item => ({ key: item.key, status: 'uploading', text: '识别中' })));
            const result = await images.current(photos.map(item => item.file));
            if (!signal.aborted) queueChanged(photos.map(item => ({ key: item.key, status: result ? 'saved' : 'failed',
              text: result ? '等待核对' : '识别失败，可重试' })));
          }
        } catch (error) {
          if (!signal.aborted) setReport(error.message || '保存失败，请核对后重试。');
        } finally {
          if (!signal.aborted) { submitting.current = false; setSaving(false); }
        }
      }
      const onPick = event => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        add(files);
      };
      const choose = (ref, iconName, title) => h('button', { type: 'button', className: 'ico', 'aria-label': title, title,
        disabled: busy, onClick: () => ref.current?.click() }, visIcon(iconName));
      const submitDisabled = busy || !(draft.text.trim() || hasNoteTags || draft.files.length);
      const filesOnly = feed === 'files';
      const readOnly = !editable || draft.id !== id;
      const failed = draft.files.find(row => row.status === 'failed' || row.status === 'invalid');
      const batchKeys = batch.current ?? [];
      const inFlight = draft.files.filter(row => ['queued','uploading'].includes(row.status) && batchKeys.includes(row.key));
      const finished = batchKeys.length - inFlight.length;
      return h('main', { className: 'chat col',
        onDragOver: event => {
          if (!event.dataTransfer?.types?.includes('Files')) return;
          event.preventDefault();
          if (!readOnly && !inDialog(event)) setDragging(!event.target.closest?.('.v-flow') ||
            !Array.from(event.dataTransfer?.items || []).some(item=>item.type.startsWith('audio/')));
        },
        onDragLeave: event => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); },
        onDrop: event => {
          setDragging(false);
          if (!event.dataTransfer?.files?.length) return;
          event.preventDefault();
          if (!readOnly && !inDialog(event)) add(Array.from(event.dataTransfer.files));
        } },
        heading,
        h('div', { className: 'scroll v-flow', ref: flow, 'aria-label': filesOnly ? '附件' : feed === 'activity' ? '全部动态' : '聊天与录音' },
          children,
          filesOnly && !readOnly && draft.files.length > 0 && h(Fragment, null,
            h('div', { className: 'dater' }, '本地草稿 · ' + draft.files.length + ' 件'),
            ...draft.files.map(item => h('div', { key: item.key, className: 'card line v-archive-file' },
              h('span', { className: 'grow cut' }, item.name), h('small', null, item.text || '未上传'),
              h('button', { type: 'button', onClick: () => setLocal(item) }, '预览')))),
          ['chat', 'files'].includes(feed) && (wecom
            ? h(CrmEvidence, { key: id + ':' + evidenceRevision, id, defaultOpen: true, bare: true,
              visual: { card, id, canPosition:!readOnly && canRecord, clearDrag:()=>setDragging(false), onCallSaved:()=>onSaved('audio'), filesOnly, flow, jump, onTranscript } })
            : h('div', { className: 'v-note' }, '非企微客户暂不支持聊天原图证据流，可使用内部跟进记录。'))),
        readOnly ? h('div', { className: 'ropad row' }, visIcon('lock'),
          '只读视角 · ' + (card.ownerName ? '由' + card.ownerName + '负责，' : '') + '可查看资料和记录') :
          h('div', { className: 'inputArea' },
            quickActions,
            legacyActions,
            canShot && h(ScreenshotImport, { key: 'shots:' + id, lead: { id, name }, triggerUploadRef: images, shotDrafts,
              embedded: true, compact: true, onReviewChange: setReview, onSaved: receipt => onSaved('shot', receipt) }),
            canRecord && h(CrmAudioUploader, { key: 'clips:' + id, id, triggerAudioRef: audio, onQueue: queueChanged,
              onUploaded: receipt => onSaved('audio', receipt) }),
            inFlight.length > 0 && h(ReadCount,{title:'已处理附件',value:finished,total:batchKeys.length}),
            (report || failed) && h('div', { className: 'v-draft-report', role: 'alert' }, report || failed.name + ' · ' + failed.text),
            h('div', { className: 'box' },
              h('div', { className: 'attRow' }, ...draft.files.map(item => h(VisualAttachment, {
                key: item.key, item, disabled: busy, open: () => setLocal(item), retry: () => void save(item.key),
                remove: () => { patch({ files: current.current.files.filter(row => row.key !== item.key) }); setReport(''); },
              }))),
              h('textarea', { rows: 2, maxLength: 500, 'aria-label': '内部跟进记录', 'data-v-memo': true,
                disabled: saving, value: draft.text, placeholder: '记下跟进内容，或粘贴截图、拖入录音…',
                onChange: event => patch({ text: event.target.value }), onKeyDown: event => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' &&
                      !event.nativeEvent?.isComposing && !event.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    if (!submitDisabled) void save();
                  }
                } }),
              h('div', { className: 'composeFoot' },
                h('input', { type: 'file', hidden: true, multiple: true, ref: allPicker,
                  accept: wecom ? visualImageAccept + ',' + visualAudioAccept : visualAudioAccept, onChange: onPick }),
                canShot && h('input', { type: 'file', hidden: true, multiple: true, ref: imagePicker, accept: visualImageAccept, onChange: onPick }),
                h('input', { type: 'file', hidden: true, multiple: true, ref: audioPicker, accept: visualAudioAccept, onChange: onPick }),
                canRecord && canShot && choose(allPicker, 'plus', '添加截图和录音'),
                canShot && choose(imagePicker, 'photo', '选择截图'),
                canRecord && choose(audioPicker, 'microphone', '选择通话录音或 MD 转写文档'),
                h('small', { className: 'row' }, visIcon('lock'), '只存内部',
                  h('span', { className: 'wide cut' }, ' · ' + name + ' · 不发客户')),
                draft.text.trim() && onDraftPlan
                  ? h('button', { type: 'button', className: 'txt push v-extract', disabled: busy,
                    title: '把这段文字提取成计划草稿，原文仍保留在输入框', onClick: () => onDraftPlan(draft.text.trim()) }, visIcon('sparkles'), '提取计划')
                  : h('span', { className: 'push quiet mono desk' }, 'Ctrl ↵'),
                h('button', { type: 'button', className: 'primary v-submit', disabled: submitDisabled,
                  onClick: () => void save() }, busy ? '保存中…' : '记录跟进'))),
            local && h(VisualFilePreview, { entry: local, name, close: () => setLocal(null),
              setTime: busy || local.status !== 'draft' ? null : value => {
                const at = Date.parse(value);
                if (value && (!Number.isFinite(at) || at > Date.now())) return;
                const occurredAt = value ? new Date(at).toISOString() : null;
                const next = { ...local, occurredAt };
                setLocal(next);
                patch({ files: current.current.files.map(item => item.key === local.key ? next : item) });
              } })),
        dragging && h('div', { className: 'overlayDrop', 'aria-hidden': true }, h('b', null,
          '添加到 ' + name + (card.wecomAccountName ? ' · ' + card.wecomAccountName : '') + ' 的草稿')));
    }

    function FeishuConnectionDetails({ feishu }) {
      if (!feishu?.mode) return null;
      const detail = feishu.token;
      const kv = (k, v, props) => h('div', { className: 'sales-nset-row', ...props },
        h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, k)),
        h('div', { className: 'sales-nset-ctrl' }, h('span', { className: 'sales-nset-sub' }, v)));
      return h(Fragment, null,
        kv('飞书连接模式', feishu.mode === 'app' ? '应用直连（app）' : '命令行（cli）'),
        feishu.mode === 'app' && kv('应用令牌', detail ? (detail.ok ? '最近获取成功 ' : '最近获取失败 ') +
          when(detail.at) + (detail.message ? ' · ' + detail.message : '') : '尚未获取', { role: detail?.ok === false ? 'alert' : 'status' }),
        kv('知识库权限', ({ readable: '可读取', denied: '无读取权限' })[feishu.knowledgePermission] || '尚未验证'),
        feishu.permissionHints?.map(hint => h('p', { className: 'sales-nset-hint', key: hint, role: 'alert' }, hint)));
    }

    function NotificationLedger({ notifications, newFriendGroup, denied = [], analysisCalls, feishu, intake }) {
      const kv = (k, v, props) => h('div', { className: 'sales-nset-row', ...props },
        h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, k)),
        h('div', { className: 'sales-nset-ctrl' }, h('span', { className: 'sales-nset-sub' }, v)));
      return h(Fragment, null,
        h(FeishuConnectionDetails, { feishu }),
        newFriendGroup?.enabled && kv('新客群提醒', (newFriendGroup.chatName || '已配置的飞书群') +
          ' · 自 ' + when(newFriendGroup.since) + ' 起已发 ' + newFriendGroup.sent + ' 条' +
          (newFriendGroup.awaitingReceipt ? ' · 待确认 ' + newFriendGroup.awaitingReceipt + ' 条' : ''), { role: 'status' }),
        analysisCalls && kv('今日 AI 统一分析', analysisCalls.calls + ' 次 · 失败 ' + analysisCalls.failures +
          ' 次 · 平均 ' + analysisCalls.averageMs + ' ms'),
        intake && h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '新客户 · ' + (feishu?.aiTableOnly ? '客户跟进总表 ' : '飞书主表 ') + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('div', { className: 'sales-nset-disclosure-body' },
            ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
              h('p', { className: 'sales-nset-sub', key: job.customerId || job.type + ':' + index },
                [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                  .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && kv('无客户联系权限', denied.map(row => row.memberId).join('、')),
        notifications && h('details', { className: 'sales-nset-disclosure' },
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '未开启，仅记录不发出')),
          h('div', { className: 'sales-nset-disclosure-body' },
            notifications.recent.length ? notifications.recent.map(entry =>
              h('p', { className: 'sales-nset-sub', key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
                when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
                ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                  pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '未发出（通知未开）', skipped: '已跳过',
                })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
                (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))
              : h('p', { className: 'sales-nset-sub' }, '暂无通知记录'))));
    }

    function SalesKnowledgePanel({ onClose }) {
      const [content, setContent] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setContent(null);
        setError('');
        fetch(teamMode ? teamApi + 'knowledge' : '/api/sales/knowledge', { signal: controller.signal }).then(async response => {
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '无法读取飞书知识库。');
          if (!Array.isArray(result?.nodes)) throw new Error('未取得有效的知识库目录，请重试。');
          if (!controller.signal.aborted) setContent(result);
        }).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        return () => controller.abort();
      }, [revision]);
      const link = (label, url, className) => {
        const href = httpsLink(url);
        return href ? h('a', { href, target: '_blank', rel: 'noreferrer', className }, label) : label;
      };
      // The live knowledge endpoint attests only to the directory and one
      // optional excerpt. Do not infer eight connection states from them.
      if (!content) return h(ReadStatus,{text:'正在读取飞书知识库…',error,retry:()=>setRevision(n=>n+1)});
      return h('div', { className:'sales-set-stack','aria-label':'飞书知识库' },
        h('section',{className:'sales-nset-section','aria-label':'资料读取状态'},
          h('div',{className:'sales-nset-heading'},
            h('h3',null,'已读取 ' + content.nodes.length + ' 个目录条目'),
            h('div',{className:'sales-nset-ctrl'},
              content.home && link('在飞书打开 ↗',content.home,'sales-button'),
              quietButton('重新读取',{onClick:()=>setRevision(n=>n+1)}),
              onClose && quietButton('返回工作台',{onClick:onClose}))),
          h('div',{className:'sales-actions'},
            pill('目录可读','green'),
            pill(content.sample?.content ? '样例正文可读' : '未取得样例正文',content.sample?.content ? 'green' : 'orange')),
          caption('每次生成实际引用了哪些资料，请查看回复草稿下方的来源。')),
        content && h('section', { className: 'sales-nset-section', 'aria-label': '知识库目录' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, content.title || '知识库目录'),
            content.hasMore && h('small', null, '更多目录可在飞书中查看')),
          Array.isArray(content.nodes) && content.nodes.length > 0
            ? content.nodes.map(item => h('div', { key: item.url || item.title, className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, glyph('book', 14), item.title)),
              h('div', { className: 'sales-nset-ctrl' },
                httpsLink(item.url) && h('a', { href: item.url, target: '_blank', rel: 'noreferrer', className: 'sales-quiet' }, '打开 ↗'))))
            : h('p', { className: 'sales-nset-hint' }, '当前目录暂无可查看的条目。')),
        content && h('section', { className: 'sales-nset-section', 'aria-label': '产品资料预览' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, '产品资料预览')),
          content.sample ? h('div', { className: 'sales-nset-quote' },
            link(content.sample.title + ' ↗', content.sample.url),
            h('p', null, String(content.sample.content || '').replace(/^#+\s*/gm, '')))
            : h('p', { className: 'sales-nset-hint' }, '正文预览暂不可读，可从目录打开飞书原文。')));
    }

    // 工作号只维护展示别名，负责人由后端绑定。
    function WecomAccountsManager({ personal = false, employeeId } = {}) {
      const [accounts, setAccounts] = useState([]);
      const [loading, setLoading] = useState(true);
      const [busyKey, setBusyKey] = useState('');
      const [notice, setNotice] = useState('');
      const [drafts, setDrafts] = useState({});

      const [loadError,setLoadError]=useState('');
      async function reload(signal) {
        setLoading(true);setLoadError('');
        try {
          const accData = await v2Request('/wecom-accounts', { signal });
          if (signal?.aborted) return;
          if (!Array.isArray(accData?.accounts)) throw new Error('未取得工作号列表。');
          const list = personal ? accData.accounts.filter(a => a.ownerId === employeeId) : accData.accounts;
          setAccounts(list);
          setDrafts(Object.fromEntries(list.map(acc => {
            const key = acc.corpId + ':' + acc.userId;
            return [key, {
              displayName: acc.displayName || acc.name || '',
              date: acc.restriction?.until?.slice(0,10) || '', time: acc.restriction?.until?.slice(11) || '',
            }];
          })));
        } catch (err) {
          if (!signal?.aborted) {
            setAccounts([]);
            setLoadError(err?.message || '暂无法读取动态企微工作号');
          }
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        void reload(controller.signal);
        return () => controller.abort();
      }, []);

      async function saveAccount(acc) {
        if (loading || busyKey || loadError) return;
        const key = acc.corpId + ':' + acc.userId;
        const draft = drafts[key] || {};
        setBusyKey(key);
        setNotice('');
        try {
          const cleanName = (draft.displayName || '').trim();
          if ([...cleanName].length > 20) throw new Error('展示别名最多 20 字。');
          const body = { displayName: cleanName };
          await v2Request('/wecom-accounts/' + encodeURIComponent(acc.corpId) + '/' + encodeURIComponent(acc.userId), {
            method: 'POST', json: body,
          });
          setNotice('已保存「' + (body.displayName || acc.name) + '」的工作号配置。');
          await reload();
        } catch (err) {
          setNotice(err?.message || '保存工作号配置失败');
        } finally {
          setBusyKey('');
        }
      }

      async function saveLimit(acc, action) {
        if (loading || busyKey || loadError) return;
        const key = acc.corpId + ':' + acc.userId;
        const { date, time } = drafts[key];
        if (action === 'limit' && time && !date) return setNotice('请先选择截止日期。');
        setBusyKey(key);
        try {
          await v2Request('/wecom-accounts/' + encodeURIComponent(acc.corpId) + '/' + encodeURIComponent(acc.userId),
            { method:'POST', json:{ restriction:{action,version:acc.restriction?.version || 0,until:date + (time ? 'T' + time : '')} } });
          setNotice(action === 'restore' ? '已确认恢复，请核对企微接待设置。' : '已登记限加，老客户可正常维护。');
          window.dispatchEvent(new Event('sales-account-changed'));
        } catch (err) { setNotice(err.message || '未能保存，请核对当前状态。'); }
        finally { await reload(); setBusyKey(''); }
      }
      const patchDraft = (key, patch) => setDrafts(cur => ({ ...cur, [key]: { ...(cur[key] || {}), ...patch } }));
      return h('section', { className: 'sales-nset-section', 'aria-label': '企微工作号管理' },
        h('div', { className: 'sales-nset-heading' },
          h('h3', null, (personal ? '我的企微账号' : '企微工作号') + (!loading && (!loadError || accounts.length) ? ' · ' + accounts.length + ' 个' : '')),
          h('div', { className: 'sales-nset-ctrl' },
            h('small', null, personal ? '限加不影响老客户跟进' : '修改展示别名不会改变客户归属'),
            quietButton(loading ? '读取中…' : '刷新', { disabled: loading || !!busyKey, onClick: () => void reload() }))),
        notice && h('p', { role: 'status', className: 'sales-feedback', style: { margin: '8px 0 0' } }, notice),
        (loading || loadError) && h(ReadStatus,{text:'正在读取企微工作号…',compact:true,error:loadError,retry:()=>void reload()}),
        accounts.length === 0 && !loading && !loadError && h('p', { className: 'sales-nset-hint' }, '当前暂无已登记企微工作号。'),
        ...accounts.map(acc => {
          const key = acc.corpId + ':' + acc.userId;
          const draft = drafts[key] || { displayName: acc.displayName || '' };
          const saving = !!busyKey || !!loadError || loading;
          return h('div', { key, className: 'sales-nset-member sales-work-id','data-alert':String(!!acc.restriction?.reminder) },
            h('div', { className: 'sales-nset-member-bar' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' },
                  acc.displayName || acc.name || acc.userId,
                  acc.isPrimary && h('small',{className:'sales-id-primary'},'主号'),
                  acc.ownerName && h('small', { style: { color: 'var(--subtle)', fontWeight: 400 } }, '负责 · ' + acc.ownerName),
                  h('small', { style: { color: 'var(--blue)', fontWeight: 500 } }, (acc.customerCount ?? 0) + ' 户'))),
              !personal && h('div', { className: 'sales-nset-ctrl' },
                button(busyKey === key ? '保存中…' : '保存', { disabled: saving, onClick: () => void saveAccount(acc) }))),
            !!acc.previousNames?.length && h('p',{className:'sales-nset-hint'},'曾用名 · '+acc.previousNames.join('、')),
            acc.lastSyncedAt && h('p',{className:'sales-nset-hint'},'同步于 '+new Date(acc.lastSyncedAt).toLocaleString('zh-CN')),
            acc.canEditRestriction && h('details', { open: !!acc.restriction?.reminder },
              h('summary', null, '尾号 ' + acc.userId.slice(-6) + ' · ' + (acc.restriction?.label || '登记限加好友')),
              h('p', {className:'sales-nset-hint'}, '北京时间，时刻可选。期限未知可留空，到期后请核实。'),
              h('div', {className:'sales-nset-acc-fields'},
                h('label', null, '截止日期', h('input',{type:'date',value:draft.date,disabled:saving,onChange:e=>patchDraft(key,{date:e.target.value})})),
                h('label', null, '截止时间', h('input',{type:'time',value:draft.time,disabled:saving,onChange:e=>patchDraft(key,{time:e.target.value})})),
                quietButton('保存限加期限',{disabled:saving,onClick:()=>saveLimit(acc,'limit')}),
                acc.restriction && acc.restriction.status !== 'normal' && quietButton('确认已恢复',{disabled:saving,onClick:()=>saveLimit(acc,'restore')}))),
            !personal && h('div', { className: 'sales-nset-acc-fields' },
              h('label', null, '展示别名（≤20 字）',
                h('input', {
                  type: 'text', value: draft.displayName, maxLength: 20, disabled: saving,
                  onChange: e => patchDraft(key, { displayName: e.target.value }),
                }))));
        }));
    }

    // 只读穿透查看审计（管理员专属，对接 GET /sales/m-api/view-audit）。
    function ViewAuditPanel() {
      const [items, setItems] = useState([]);
      const [loaded, setLoaded] = useState(false);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const resourceNames = { detail: '客户详情', evidence: '聊天证据', screenshot: '截图原图', recording: '通话录音' };

      async function load() {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request('/view-audit?limit=50');
          setItems(Array.isArray(data?.items) ? data.items : []);
          setLoaded(true);
        } catch (err) {
          setError(err?.message || '无法读取查看审计记录');
        } finally {
          setLoading(false);
        }
      }

      return h('details', { className: 'sales-nset-disclosure', onToggle: e => { if (e.currentTarget.open && !loaded) void load(); } },
        h('summary', null, '只读查看记录（最近 50 条）'),
        h('div', { className: 'sales-nset-disclosure-body' },
          h('div', { className: 'sales-nset-member-bar' },
            h('p', { className: 'sales-nset-sub' }, '仅记录非本人/非托管客户详情、聊天证据、截图原图与录音的查看留痕，保留 180 天。'),
            quietButton(loading ? '读取中…' : '刷新', { disabled: loading, onClick: () => void load() })),
          error && h('p', { role: 'alert', className: 'sales-feedback', 'data-error': true }, error),
          loaded && !items.length && h('p', { className: 'sales-nset-hint' }, '暂无只读穿透查看记录。'),
          items.length > 0 && h('div', { className: 'sales-nset-section' }, ...items.map(row =>
            h('div', { key: row.id || (row.at + row.customerId), className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, row.viewerName || row.viewerId),
                h('p', { className: 'sales-nset-sub' }, '查看了 ' + (row.customerName || row.customerId) + ' · ' + (resourceNames[row.resourceType] || row.resourceType))),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-sub' }, crmStamp(row.at))))))));
    }

    function outsideSalesRoster(person) {
      return person.status === 'dismissed' || person.status === 'disabled';
    }

    function PeoplePanel({ currentPersonId, onClose, onChanged }) {
      const [people, setPeople] = useState([]);
      const [rolesEditable, setRolesEditable] = useState(false);
      const [linesEditable, setLinesEditable] = useState(false);
      const [working, setWorking] = useState(true);
      const [message, setMessage] = useState('');
      async function request(body) {
        const response = await fetch(teamApi + 'people', body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : {});
        checkSession(response);
        const data = await response.json();
        if (!response.ok || !Array.isArray(data?.people)) throw new Error(data?.error || '人员名单未能更新。');
        setPeople(data.people);
        setRolesEditable(data.rolesEditable === true);
        setLinesEditable(data.linesEditable === true);
      }
      const [readIssue,setReadIssue]=useState('');
      const readPeople=()=>{
        setWorking(true);setReadIssue('');
        void request().catch(error => setReadIssue(error.message)).finally(() => setWorking(false));
      };
      useEffect(readPeople,[]);
      async function save(body) {
        setWorking(true);
        setMessage('');
        try {
          await request(body);
          if (['transfer-all', 'dismiss', 'restore'].includes(body.action)) await onChanged();
          setMessage({
            disable: '已移出销售岗位，其他独立岗位不受影响。',
            enable: '已恢复。该员工需重新登录飞书。',
            dismiss: '已移出销售名单。名下客户已保留，可在「已移出」中批量转交。',
            restore: '已恢复到销售名单。',
            'transfer-all': '客户已转交。移交记录可在团队页查看。',
            access: '角色和团队已保存。该员工需重新登录飞书。',
            rebind: '企微已重新绑定。该员工需重新登录飞书。',
            unbind: '企微已解绑，原来那台电脑不能再同步了。',
            'confirm-wecom': '企微已手动确认。',
            'business-line': '业务线已保存，之后的新客提醒和日报会发到对应的群。',
          }[body.action]);
        } catch (error) {
          setMessage(error.message);
        } finally {
          setWorking(false);
        }
      }
      const option = (value, title) => h('option', { key: value, value }, title);
      const recipients = people.filter(person => person.status === 'active' && person.wecomBound &&
        (person.roles || [person.role]).some(role => ['sales', 'sales_rep'].includes(role)));
      const wecomLabels = { todo: '待绑定企业微信', verified: '企微已确认', 'pending-verify': '企微待确认', mismatch: '企微账号不一致' };
      const submit = (event, data) => {
        event.preventDefault();
        void save({ ...Object.fromEntries(new FormData(event.currentTarget)), ...data });
      };
      const archivedGroup = (status, label) => {
        const members = people.filter(person => person.status === status);
        return members.length > 0 && h('details', { className: 'sales-nset-disclosure' },
          h('summary', null, label + '（' + members.length + ' 人）'),
          h('div', { className: 'sales-nset-disclosure-body' },
            ...members.map(person => h('article', { className: 'sales-nset-member', key: person.id },
              h('span', { className: 'sales-nset-member-name' }, person.name),
              h('div', { className: 'sales-nset-member-bar' },
                Number.isInteger(person.customerCount) && h('span', { className: 'sales-nset-sub' }, '名下客户 ' + person.customerCount + ' 位'),
                h('div', { className: 'sales-nset-ctrl' },
                  status === 'dismissed' && rolesEditable && button('恢复', { disabled: working,
                    onClick: async () => await askConfirm('将「' + person.name + '」恢复到销售名单？') &&
                      void save({ action: 'restore', id: person.id }) }),
                  status === 'disabled' && person.feishuBound && button('恢复在职', { disabled: working,
                    onClick: async () => await askConfirm('恢复「' + person.name + '」的登录资格？员工需重新登录飞书。') &&
                      void save({ action: 'enable', id: person.id }) }))),
              rolesEditable && person.customerCount > 0 && (recipients.length
                ? h('form', { className: 'sales-nset-member-controls', onSubmit: async event => {
                  event.preventDefault();
                  const recipient = recipients.find(row => row.id === event.currentTarget.elements.recipient.value);
                  if (recipient && await askConfirm('将「' + person.name + '」名下全部客户转给「' + recipient.name + '」？')) {
                    void save({ action: 'transfer-all', fromId: person.id, id: recipient.id });
                  }
                } },
                h('label', null, '接手销售', h('select', { name: 'recipient', defaultValue: '', required: true, disabled: working },
                  option('', '选择在职销售'), ...recipients.map(row => option(row.id, row.name)))),
                button('批量转移客户', { type: 'submit', disabled: working }))
                : h('p', { className: 'sales-nset-sub' }, '尚无已绑定企微的在职销售可以接手。'))))));
      };
      return h('section', { className: 'sales-nset-section', 'aria-busy': working },
        h('div', { className: 'sales-nset-heading' },
          h('h3', null, '人员管理'),
          onClose && quietButton('关闭', { onClick: onClose })),
        message && h('p', { className: 'sales-nset-hint', role: 'status' }, message),
        (readIssue || working) && h(ReadStatus,{text:people.length ? '正在处理人员设置…' : '正在读取人员名单…',error:readIssue,retry:readPeople,compact:true}),
        ...people.filter(person => !outsideSalesRoster(person)).map(person => h('article', { className: 'sales-nset-member', key: person.id },
          h('span', { className: 'sales-nset-member-name' }, person.name),
          h('div', { className: 'sales-nset-member-bar' },
            h('span', { className: 'sales-nset-sub' }, [person.status === 'pending-login' ? '未登录' :
              (wecomLabels[person.wecomBindingStatus] || wecomLabels.todo),
            Number.isInteger(person.customerCount) ? person.customerCount + ' 位客户' : null].filter(Boolean).join(' · ')),
            h('div', { className: 'sales-nset-member-controls' },
              // Existing legacy assignments are visible for migration only.
              person.role === 'admin' && (person.id === currentPersonId || !rolesEditable)
                ? h('span', { className: 'sales-nset-val' }, '超级管理员 · 全部设置权限')
                : person.feishuBound && rolesEditable ? h('label', null, '角色',
                  h('select', { value: ['admin', 'manager'].includes(person.role) ? person.role : 'sales', disabled: working,
                    onChange: async event => {
                      const next = event.target.value;
                      if (!['admin','sales'].includes(next)) return;
                      const label = { admin:'超级管理员（能改所有设置）', sales:'销售' }[next];
                      if (await askConfirm('把「' + person.name + '」改成' + label + '？改完需要重新登录。')) {
                        void save({ id: person.id, action: 'role', role: next });
                      }
                    } },
                  option('admin', '超级管理员'),
                  person.role === 'manager' && h('option',{value:'manager',disabled:true},'旧管理角色（只读）'), option('sales', '销售')))
                  : h('span', { className: 'sales-nset-sub' }, person.role === 'manager' ? '旧管理角色' : '销售'),
              person.role !== 'admin' && (linesEditable ? h('label', null, '业务线',
                h('select', { value: person.businessLine || '', disabled: working,
                  onChange: event => void save({ id: person.id, action: 'business-line', line: event.target.value }) },
                option('', '默认群'), option('b', 'B 端'), option('c', 'C 端')))
                : person.businessLine && h('span', { className: 'sales-nset-sub' }, '业务线 ' + (person.businessLine === 'b' ? 'B 端' : 'C 端'))))),
          (person.status === 'active' || person.id !== currentPersonId) && h('div', { className: 'sales-nset-member-controls' },
            person.status === 'active' && person.wecomBindingStatus === 'pending-verify' && quietButton('手动确认企微', { disabled: working,
              onClick: async () => await askConfirm('已人工核对这位员工的企微账号？') && void save({ action: 'confirm-wecom', id: person.id }) }),
            person.status === 'active' && person.wecomBound && quietButton('解绑企微', { disabled: working,
              onClick: async () => await askConfirm('解绑将撤回原登录和设备权限，继续吗？') && void save({ action: 'unbind', id: person.id }) }),
            person.id !== currentPersonId && person.status === 'pending-login' && !person.feishuBound && rolesEditable && quietButton('移出销售名单', { disabled: working,
              onClick: async () => await askConfirm('将「' + person.name + '」移出销售名单？通讯录同步会保留此设置。名下客户仍会保留，管理员可另行转交。') &&
                void save({ action: 'dismiss', id: person.id }) }),
            person.id !== currentPersonId && quietButton('移出销售岗位', { disabled: working,
              onClick: async () => await askConfirm('移出「' + person.name + '」的销售岗位？将解除企微绑定，并按原岗位规则交接客户。若是员工离职后保留原号，请取消，在飞书确认离职后到「公司管理 → 企微工作号」指定接管人。') &&
                void save({ action: 'disable', id: person.id }) })),
          person.status === 'active' && h('details', { className: 'sales-nset-disclosure', style: { borderBottom: 0, padding: '4px 0 0' } },
            h('summary', { style: { fontSize: '12px', color: 'var(--subtle)' } }, person.wecomBound ? '换绑企微账号' : '手动绑定企微账号'),
            h('form', { className: 'sales-nset-inline-form', style: { paddingTop: '6px' }, onSubmit: async event => {
              event.preventDefault();
              const form = event.currentTarget;
              if (await askConfirm('确认用这个企微成员 ID 绑定？绑定后员工要重新登录。')) submit({ preventDefault() {}, currentTarget: form }, { action: 'rebind', id: person.id });
            } },
              h('input', { name: 'userId', required: true, maxLength: 128, placeholder: '输入企微成员 UserID' }),
              button(person.wecomBound ? '换绑' : '绑定', { type: 'submit', disabled: working }))))),
        archivedGroup('dismissed', '已移出'),
        archivedGroup('disabled', '已离职'));
    }


    function OwnSalesAccount({ data }) {
      const person = data.person;
      const binding = data.wecomBindingStatus || data.wecomSetup?.bindingStatus;
      const wecomState = ({ verified: '企业微信已确认', 'pending-verify': '企业微信待确认', mismatch: '企业微信账号不一致' })[binding] || '企业微信待绑定';
      return h('section', { className: 'sales-nset-section' },
        h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, person.name),
            h('p', { className: 'sales-nset-sub' }, person.feishuBound ? '公司飞书已登录' : '已登录销售工作台')),
          h('div', { className: 'sales-nset-ctrl' },
            h('span', { className: 'sales-nset-status', 'data-tone': binding === 'verified' ? 'green' : 'orange' },
              h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
              wecomState))),
        h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, '销售登录页'),
            h('p', { className: 'sales-nset-sub' }, '重新扫码登录或切换绑定企业微信')),
          h('div', { className: 'sales-nset-ctrl' },
            h('a', { href: '/sales/team?bind=1', target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '核验企微工作号 ↗'))),
        h(WecomAccountsManager, { personal: true, employeeId: person.id }));
    }

    function TeamLoginSettings({ onCompanyLogin, request = (body, signal) => salesApi('team-login', body, signal) }) {
      const [info, setInfo] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [saved, setSaved] = useState(false);
      const [revision,retry] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setError('');
        request(null,controller.signal).then(result=>{
          if (controller.signal.aborted) return;
          if (typeof result?.teamFeishuReady !== 'boolean') return setError('无法确定飞书登录状态。');
          setInfo(result);
        },failure=>{if(!controller.signal.aborted) setError(failure.message);});
        return ()=>controller.abort();
      },[revision]);
      async function configure(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        setBusy(true);
        setError('');
        setSaved(false);
        try {
          await request({ action: 'configure-feishu-team-app',
            appId: fields.get('appId'), appSecret: fields.get('appSecret') });
          form.reset();
          setSaved(true);
          setInfo(await request());
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-nset-section' },
        h('div', { className: 'sales-nset-heading' }, h('h3', null, '团队飞书扫码')),
        h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, '飞书登录入口'),
            h('p', { className: 'sales-nset-sub' }, info ? (info.teamFeishuReady ? '已配置 · 团队成员可通过公司飞书扫码登录' : '待配置 · 请先绑定公司飞书应用') : error ? '登录状态未更新' : '正在读取状态…')),
          h('div', { className: 'sales-nset-ctrl' },
            info && h('span', { className: 'sales-nset-status', 'data-tone': info.teamFeishuReady ? 'green' : 'orange' },
              h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
              info.teamFeishuReady ? '已配置' : '待配置'),
            info && !info.separateLogin && button('配置公司飞书登录', { onClick: onCompanyLogin }),
            h('a', { href: httpsLink(info?.loginUrl) ? info.loginUrl : '/sales/team', target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '打开销售登录页 ↗'))),
        info?.separateLogin && h('form', { className: 'sales-nset-section', onSubmit: configure, autoComplete: 'off' },
          h('div', { className: 'sales-nset-grid2' },
            h('label', null, '应用 ID', h('input', { name: 'appId', required: true, maxLength: 68 })),
            h('label', null, '应用密钥', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', required: true, maxLength: 350 }))),
          h('div', { className: 'sales-actions', style: { paddingBottom: '8px' } },
            button('验证并保存', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
            h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer', className: 'sales-quiet' }, '飞书开发者后台 ↗'))),
        error && h(ReadStatus,{error,retry:!info ? ()=>retry(n=>n+1) : null,compact:true}),
        saved && h('p', { className: 'sales-nset-hint', role: 'status' }, '团队登录应用已保存。'));
    }

    // 首位管理员只能通过已有的 Harness 主机管理接口指定，团队网关不提供此接口。
    function HostAccountBootstrap({ initial, onClose }) {
      const [people, setPeople] = useState(initial.accounts?.people || []);
      const [feishu, setFeishu] = useState(initial.feishu);
      const [section, setSection] = useState(initial.initialSection);
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);
      function select(id) {
        setSection(id);
        window.history.replaceState(null, '', '#sales-settings?section=' + id);
      }
      async function hostRequest(path, body, signal) {
        const response = await fetch('/api/sales/' + path, body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : { signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '无法读取销售设置');
        return result;
      }
      const request = (body, signal) => hostRequest('sales-accounts?view=bootstrap', body, signal);
      async function appoint(event) {
        event.preventDefault();
        const id = new FormData(event.currentTarget).get('id');
        const person = people.find(row => row.id === id);
        if (!person || !await askConfirm('指定' + person.name + '为首位管理员？该账号将可以管理团队。')) return;
        setBusy(true);
        try { await request({ action: 'set-team-owner', id }); onClose(); }
        catch (failure) { setMessage(failure.message); setBusy(false); }
      }
      const sections = [
        feishu && ['company-login', '公司飞书', '公司', 'message'],
        initial.accounts?.people && ['accounts', '销售账号', '团队', 'users'],
      ].filter(Boolean);
      const renderSection = id => id === 'company-login' ? h(SetupStep, { step: feishu, onStep: next => setFeishu(next),
        requestSetup: body => hostRequest('setup', body) }) : h('div', { className: 'sales-set-stack' },
        h(TeamLoginSettings, { onCompanyLogin: () => select('feishu'), request }),
        h('section', { className: 'sales-set-card' },
          h('h3', null, '指定首位管理员'),
          caption('请先让管理员用公司飞书登录销售工作台并绑定企业微信，再刷新账号名单。'),
          h('form', { className: 'sales-form', onSubmit: appoint },
            h('label', null, '销售账号', h('select', { name: 'id', defaultValue: '', required: true },
              h('option', { value: '' }, '请选择'),
              ...people.filter(row => row.feishuBound && row.wecomBound && row.status === 'active')
                .map(row => h('option', { key: row.id, value: row.id }, row.name)))),
            button('指定管理员', { type: 'submit', disabled: busy }),
            quietButton('刷新账号名单', { disabled: busy, onClick: async () => {
              try { setPeople((await request()).people); setMessage(''); } catch (failure) { setMessage(failure.message); }
            } }))),
        message && caption(message, { role: 'alert' }));
      return h('div', { className: 'sales-native' }, h('style', null, styles),
        h(Modal, { title: '设置', variant: 'settings', onClose }, h(SetupWizard, { admin: false,
          section: section === 'feishu' ? 'company-login' : section, sections,
          onSelect: id => select(id === 'company-login' ? 'feishu' : id), renderSection, onClose })));
    }

    // ── 工作台外壳：弹窗、员工引导、设置向导（接口见 r4-api-contract.md） ──
    async function salesApi(name, body, signal) {
      const response = await fetch(teamApi + name, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      } : { signal });
      checkSession(response);
      let data = {};
      try { data = await response.json(); } catch { data = {}; }
      if (!response.ok) {
        throw Object.assign(new Error(data.error || '暂时不可用，请稍后重试'), { code: data.code, status: response.status });
      }
      return data;
    }

    const toneOf = state => ({ ok: 'green', warn: 'orange', error: 'red', todo: '' })[state] || '';
    const stateText = { ok: '已完成', warn: '需留意', error: '有问题', todo: '待配置' };
    const pill = (text, tone = '', props = {}) => h('span', { className: 'sales-pill', 'data-tone': tone, ...props }, text);

    function FollowupSettings() {
      const [status, setStatus] = useState(null);
      const [spaces, setSpaces] = useState([]);
      const [tree, setTree] = useState(null);
      const [spaceId, setSpaceId] = useState('');
      const [spaceName, setSpaceName] = useState('');
      const [rootNode, setRootNode] = useState('');
      const [linkField, setLinkField] = useState('跟进纪要');
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);
      const [candidates, setCandidates] = useState([]);
      const loadStatus = () => salesApi('followup-settings').then(next => {
        if (!next?.config || typeof next.targetReady !== 'boolean') throw new Error('未取得飞书归档配置，请重新读取。');
        setStatus(next);
        const cfg = next?.config || {};
        setSpaceId(cfg.space || '');
        setSpaceName(cfg.spaceName || '');
        setRootNode(cfg.rootNode || '');
        setLinkField(cfg.linkField || '跟进纪要');
      });
      const [loadError,setLoadError] = useState('');
      const retryStatus = () => {
        setLoadError('');
        void loadStatus().catch(error => setLoadError(error.message || '飞书设置读取失败。'));
      };
      useEffect(retryStatus, []);
      async function run(body, reload = true) {
        setBusy(true);
        setMessage('');
        try {
          const result = await salesApi('followup-settings', body);
          if (result.candidates) setCandidates(result.candidates);
          if (result.spaces) setSpaces(result.spaces);
          if (result.nodes) setTree(result);
          setMessage(result.message || result.warning || (result.url ? '原文档已绑定' :
            result.spaces ? '已读取 ' + result.spaces.length + ' 个知识库' : result.nodes ? '' : '设置已保存'));
          if (reload) await loadStatus();
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      }
      function save(event) {
        event.preventDefault();
        const input = Object.fromEntries(new FormData(event.currentTarget));
        try {
          const parents = JSON.parse(input.parents || '{}');
          void run({ action: 'save', config: {
            enabled: Boolean(input.enabled),
            auto: Boolean(input.auto),
            allowMove: Boolean(input.allowMove),
            allowSalesSelfSelect: Boolean(input.allowSalesSelfSelect),
            allowSalesCreateFolder: Boolean(input.allowSalesCreateFolder),
            autoPrepareFolders: Boolean(input.autoPrepareFolders),
            bitableEnabled: Boolean(input.bitableEnabled),
            enableGraphics: Boolean(input.enableGraphics),
            renderMode: input.renderMode || 'rich-minutes',
            model: (input.model || '').trim(),
            space: spaceId.trim(),
            spaceName: spaceName.trim(),
            rootNode: rootNode.trim(),
            parents,
            linkField: linkField.trim(),
            progressField: (input.progressField || '').trim(),
          } });
        } catch { setMessage('销售目录映射须为 JSON 对象。'); }
      }
      const config = status?.config || {};
      const defaultSelf = config.allowSalesSelfSelect !== undefined ? config.allowSalesSelfSelect === true : true;
      const defaultCreate = config.allowSalesCreateFolder !== undefined ? config.allowSalesCreateFolder === true : true;
      const defaultGraphics = config.enableGraphics !== undefined ? config.enableGraphics === true : true;
      const defaultBitable = config.bitableEnabled !== undefined ? config.bitableEnabled === true : true;
      const toggle = (name, label, note, checked) => h('label', { key: name, className: 'sales-switch-row' },
        h('span', { className: 'sales-switch-copy' }, h('span', null, label), note && h('small', null, note)),
        h('input', { name, type: 'checkbox', className: 'sales-switch-input', defaultChecked: checked, disabled: busy }));
      return h('div', { className: 'sales-set-stack', 'aria-label': '客户跟进档案设置' },
        !status && h(ReadStatus,{text:'正在读取客户档案设置…',error:loadError,retry:retryStatus}),
        busy && h(ReadStatus,{text:'正在处理飞书档案设置…',compact:true}),
        status?.configurationIssue && h('div',{className:'sales-redline-warn',role:'status'},status.configurationIssue),
        status?.pilot && h('div',{role:'status'},'当前仅同步指定客户，其他记录保留在工作台。'),
        status?.permissionDeniedCount > 0 && h('div', { className: 'sales-redline-warn', role: 'status', style: { marginBottom: '10px' } },
          glyph('shield', 13),
          h('span', null, '当前有 ' + status.permissionDeniedCount + ' 份飞书档案缺少编辑权限，已自动 30 分钟退避冷却，不影响其他档案正常写入。')),
        status && h('form', { className: 'sales-set-stack', onSubmit: save },
          h('section', { className: 'sales-nset-section' },
            h('div', { className: 'sales-nset-heading' }, h('h3', null, '跟进档案存放位置')),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '飞书知识库'),
                h('p', { className: 'sales-nset-sub' }, spaceName || (spaceId ? '已选（' + spaceId + '）' : '尚未选择目标知识库'))),
              h('div', { className: 'sales-nset-ctrl' },
                spaces.length > 0 && h('select', { className: 'sales-nset-input-md', value: spaceId, disabled: busy, 'aria-label': '选择知识库', onChange: event => {
                  const chosen = spaces.find(item => item.spaceId === event.target.value);
                  setSpaceId(event.target.value);
                  if (chosen) setSpaceName(chosen.name);
                  setTree(null);
                } }, h('option', { value: '' }, '选一个知识库'), ...spaces.map(item => h('option', { key: item.spaceId, value: item.spaceId }, item.name))),
                button(spaces.length ? '重新读取' : '选择知识库', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'spaces' }, false) }))),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '允许归档的总目录'),
                h('p', { className: 'sales-nset-sub' }, rootNode ? '限定仅存在所选总目录下方（' + rootNode + '）' : '默认整个知识库均可选作个人归档目录')),
              h('div', { className: 'sales-nset-ctrl' },
                spaceId && button('选择总目录', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'tree', space: spaceId }, false) }))),
            tree && h('div', { className: 'sales-nset-tree' },
              tree.nodes.length ? h('div', { className: 'sales-nset-section' }, ...tree.nodes.map(node =>
                h('div', { key: node.nodeToken, className: 'sales-nset-row' },
                  h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, node.title)),
                  h('div', { className: 'sales-nset-ctrl' },
                    quietButton('就用这个', { disabled: busy, onClick: () => { setRootNode(node.nodeToken); setTree(null); } }),
                    node.hasChild && quietButton('看下一级', { disabled: busy, onClick: () => void run({ action: 'tree', space: spaceId, parent: node.nodeToken }, false) })))))
                : caption('这一层下面没有目录了'))),
          h('section', { className: 'sales-nset-section' },
            h('div', { className: 'sales-nset-heading' }, h('h3', null, '档案写入与排版')),
            toggle('enabled', '把跟进档案写进飞书知识库', '按「一客一档」自动维护客户独立跟进文档。', config.enabled === true),
            toggle('bitableEnabled', '档案链接回写飞书客户表', '生成或更新档案后自动回填链接字段。', defaultBitable),
            toggle('enableGraphics', '档案中嵌入图文卡片', '自动生成客户全景卡与推进流程图。', defaultGraphics),
            toggle('auto', '后台静默自动整理', '销售提交沟通记录后自动建档，后续更新同一份档案。', config.auto === true),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '档案排版样式'),
                h('p', { className: 'sales-nset-sub' }, '选择写入飞书文档的模板风格')),
              h('div', { className: 'sales-nset-ctrl' },
                h('select', { className: 'sales-nset-input-md', name: 'renderMode', defaultValue: config.renderMode || 'rich-minutes', disabled: busy },
                  h('option', { value: 'rich-minutes' }, '图文版（推荐）'), h('option', { value: 'classic' }, '纯文字版'))))),
          h('section', { className: 'sales-nset-section' },
            h('div', { className: 'sales-nset-heading' }, h('h3', null, '销售个人目录权限')),
            toggle('allowSalesSelfSelect', '允许销售自选存放目录', '在上方总目录范围内自主选择归档位置。', defaultSelf),
            toggle('allowSalesCreateFolder', '允许销售新建个人目录', '首次绑定时可在知识库内一键创建目录。', defaultCreate),
            toggle('autoPrepareFolders', '自动准备销售个人目录', '开启飞书自动发布后，按在职销售资格检查。已有同名目录须核实编辑人，不自动迁移档案。', config.autoPrepareFolders === true),
            toggle('allowMove', '允许迁移原档案', '客户转交后仍须管理员逐份核验，开启此项不会批量迁档。', config.allowMove === true),
            status.locations?.length > 0 && h('div', { className: 'sales-nset-section' },
              h('div', { className: 'sales-nset-heading' }, h('h3', null, '当前各成员归档目录')),
              ...status.locations.map(item => h('div', { key: item.id, className: 'sales-nset-row' },
                h('div', { className: 'sales-nset-meta' },
                  h('span', { className: 'sales-nset-label' }, item.name)),
                h('div', { className: 'sales-nset-ctrl' },
                  h('span', { className: 'sales-nset-sub' }, item.location
                    ? (item.location.pathTitles?.join(' / ') || item.location.title) + (item.location.source === 'self' ? ' · 自选' : ' · 管理员配')
                    : '尚未选择')))))),
          h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '技术参数（一般不用改）'),
            h('div', { className: 'sales-nset-disclosure-body' },
              status.runtime && caption(status.runtime.ready ? '整理服务正常' + (status.runtime.model ? ' · ' + status.runtime.model : '') : (status.runtime.reason || '整理服务未就绪')),
              caption(!status.targetReady ? '还没选存放位置' : !status.writePermitted ? '飞书现在只能读不能写' : status.transportReady ? '飞书应用正常' : '飞书应用还没配好'),
              h('div', { className: 'sales-nset-grid2' },
                h('label', null, '知识库空间 ID', h('input', { name: 'space', value: spaceId, disabled: busy, onChange: event => setSpaceId(event.target.value) })),
                h('label', null, '知识库显示名', h('input', { name: 'spaceName', value: spaceName, disabled: busy, onChange: event => setSpaceName(event.target.value) })),
                h('label', null, '总目录节点（Token 或链接）', h('input', { name: 'rootNode', value: rootNode, disabled: busy, onChange: event => setRootNode(event.target.value) })),
                h('label', null, '整理用 AI 模型（留空用默认）', h('input', { name: 'model', defaultValue: config.model || '', disabled: busy })),
                h('label', null, '客户表档案链接列名', h('input', { name: 'linkField', value: linkField, disabled: busy, onChange: event => setLinkField(event.target.value) })),
                h('label', null, '客户表跟进摘要列名（选填）', h('input', { name: 'progressField', defaultValue: config.progressField || '', disabled: busy }))),
              status.original?.configured && h('div', { className: 'sales-actions' },
                quietButton('在客户表里建链接列', { disabled: busy || !status.transportReady || !status.writePermitted,
                  onClick: () => void run({ action: 'ensure-link-field', fieldName: linkField || '跟进纪要' }, false) })),
              h('label', { className: 'sales-set-field' }, '手动指定销售目录（JSON，旧配置兼容）',
                h('textarea', { name: 'parents', defaultValue: JSON.stringify(config.parents || {}, null, 2), rows: 3, disabled: busy })))),
          h('div', { className: 'sales-nset-footer' },
            quietButton('核对目录和字段', { disabled: busy, onClick: () => void run({ action: 'check' }, false) }),
            button(busy ? '保存中…' : '保存档案设置', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }))),
        status?.targetReady && h('details', { className: 'sales-nset-disclosure', style: { marginTop: '12px' } }, h('summary', null, '绑定已有历史客户文档'),
          h('div', { className: 'sales-nset-disclosure-body' },
            h('form', { className: 'sales-form', onSubmit: event => {
              event.preventDefault();
              if (!status.writePermitted) return;
              void run({ action: 'bind', ...Object.fromEntries(new FormData(event.currentTarget)) });
            } },
              h('div', { className: 'sales-nset-inline-form' },
                h('input', { name: 'id', required: true, placeholder: '输入客户编号' }),
                quietButton('找候选文档', { disabled: busy, onClick: event => void run({ action: 'candidates', id: event.currentTarget.form.elements.id.value }, false) })),
              ...candidates.map(item => caption(item.title, { key: item.nodeToken })),
              status.writePermitted && h('div', { className: 'sales-nset-inline-form' },
                h('input', { name: 'nodeToken', required: true, placeholder: '要绑定的飞书文档节点 Token' }),
                button('绑定', { type: 'submit', disabled: busy }))))),
        message && h('p', { className: 'sales-nset-hint', role: 'status' }, message));
    }

    function MyFollowupLocation({ personName }) {
      const [info, setInfo] = useState(null);
      const [tree, setTree] = useState(null);
      const [stack, setStack] = useState([]);
      const [pasteUrl, setPasteUrl] = useState('');
      const [newTitle, setNewTitle] = useState((personName || '我') + '｜客户跟进');
      const [migrate, setMigrate] = useState(false);
      const [busy, setBusy] = useState(false);
      const [message, setMessage] = useState('');
      const [readError,setReadError] = useState('');
      const loadInfo = () => {
        setReadError('');
        return salesApi('followup-location').then(data=>{
          if (typeof data?.configured !== 'boolean' || (data.configured && !data.space?.id)) throw new Error('未能确认知识库设置，请重试。');
          setInfo(data);
        });
      };
      const retryInfo = () => { void loadInfo().catch(error=>setReadError(error.message)); };
      const loadTree = async (parent = '', nextStack = []) => {
        setBusy(true);
        setMessage('');
        try {
          const query = new URLSearchParams({ view: 'tree', ...(parent && { parent }) });
          const result = await salesApi('followup-location?' + query);
          setTree(result);
          setStack(nextStack);
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      };
      useEffect(retryInfo,[]);
      async function commit(body) {
        setBusy(true);
        setMessage('');
        try {
          const result = await salesApi('followup-location', body);
          const movedText = result.migration ? ' · 已迁移 ' + result.migration.moved + ' 份旧文档' : '';
          setMessage((result.created ? '已新建并绑定个人目录' : result.cleared ? '已清除个人目录选择' : '个人飞书目录已保存') + movedText);
          setPasteUrl('');
          await loadInfo();
          if (tree) await loadTree(tree.parent || '', stack);
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      }
      return h('div', { className: 'sales-nset-section', 'aria-label': '我的飞书档案位置' },
        !info && h(ReadStatus,{text:'正在读取飞书知识库设置…',error:readError,retry:retryInfo}),
        busy && h(ReadStatus,{text:'正在处理飞书目录…',compact:true}),
        info && !info.configured && h('div',{className:'ds-setup-hint'},
          h('strong',null,'飞书归档目录尚未配置'),
          caption('请联系管理员配置客户知识库。配置后可在这里核对归档位置，客户页会在收到回执后显示档案链接。'),
          quietButton('重新检查',{onClick:()=>{setInfo(null);retryInfo();}})),
        info && info.configured && h(Fragment, null,
          h('div', { className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, '目标知识库'),
              h('p', { className: 'sales-nset-sub' }, '公司统一指定的客户跟进档案存放空间')),
            h('div', { className: 'sales-nset-ctrl' },
              h('span', { className: 'sales-nset-val' }, info.space.name || info.space.id))),
          h('div', { className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, '当前归档目录'),
              h('p', { className: 'sales-nset-sub' }, info.current
                ? (info.current.pathTitles || [info.current.title]).join(' / ')
                : '尚未选择个人目录，可在下方浏览目录树或粘贴链接绑定')),
            h('div', { className: 'sales-nset-ctrl' },
              info.current && httpsLink(info.current.url) && h('a', { href: info.current.url, target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '在飞书打开 ↗'),
              info.current && info.allowSelfSelect && info.current.source === 'self' && quietButton('解除自选', { disabled: busy, onClick: () => void commit({ action: 'clear' }) }))),
          info.allowSelfSelect && h(Fragment, null,
            info.existingDocCount > 0 && info.allowMove && h('label', { className: 'sales-switch-row' },
              h('span', { className: 'sales-switch-copy' },
                h('span', null, '切换目录时同步迁移已有文档'),
                h('small', null, '名下已有 ' + info.existingDocCount + ' 份客户跟进文档，开启后换目录时将一并移动')),
              h('input', { type: 'checkbox', className: 'sales-switch-input', checked: migrate, disabled: busy, onChange: event => setMigrate(event.target.checked) })),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '知识库目录树'),
                h('p', { className: 'sales-nset-sub' }, '浏览公司知识库层级，选择已有目录或在指定位置新建个人目录')),
              h('div', { className: 'sales-nset-ctrl' },
                stack.length > 0 && quietButton('返回上一级', { disabled: busy, onClick: () => {
                  const prev = stack.slice(0, -1);
                  void loadTree(prev.at(-1)?.nodeToken || '', prev);
                } }),
                button(tree ? '刷新目录' : '浏览知识库目录', {
                  disabled: busy,
                  onClick: () => void loadTree(tree?.parent || '', stack),
                }))),
            tree && h('div', { className: 'sales-nset-tree' },
              h('div', { className: 'sales-nset-tree-bar' },
                h('span', null, '当前位置：' + (tree.breadcrumb?.length ? tree.breadcrumb.join(' / ') : (tree.spaceName || '知识库根目录')))),
              tree.nodes.length ? h('div', { className: 'sales-nset-section' }, ...tree.nodes.map(node =>
                h('div', { key: node.nodeToken, className: 'sales-nset-row' },
                  h('div', { className: 'sales-nset-meta' },
                    h('span', { className: 'sales-nset-label' },
                      glyph('folder', 14),
                      node.title,
                      node.isMine && pill('当前已选', 'green'),
                      node.claimedByOther && pill('已被 ' + node.ownerName + ' 使用', 'orange'))),
                  h('div', { className: 'sales-nset-ctrl' },
                    !node.claimedByOther && !node.isMine && button('选为我的目录', {
                      disabled: busy, onClick: () => void commit({ action: 'select', nodeToken: node.nodeToken, migrateExisting: migrate }),
                    }),
                    node.hasChild && quietButton('进入下级 ›', {
                      disabled: busy, onClick: () => void loadTree(node.nodeToken, [...stack, node]),
                    })))))
                : h('p', { className: 'sales-nset-hint' }, '当前目录下暂无子节点，你可以直接在下方新建个人目录。'),
              info.allowCreateFolder && h('form', { className: 'sales-nset-inline-form', style: { paddingTop: '6px' }, onSubmit: event => {
                event.preventDefault();
                void commit({ action: 'create', parentToken: tree.parent || '', title: newTitle, migrateExisting: migrate });
              } },
                h('input', { value: newTitle, disabled: busy, maxLength: 80, onChange: event => setNewTitle(event.target.value), placeholder: '新目录名称' }),
                button('在此处新建目录', { type: 'submit', disabled: busy || !newTitle.trim() }))),
            h('div', { className: 'sales-nset-row is-stack' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '按飞书链接直接绑定'),
                h('p', { className: 'sales-nset-sub' }, '直接粘贴你的飞书知识库节点 URL，跳过目录树快速绑定')),
              h('form', { className: 'sales-nset-inline-form', onSubmit: event => {
                event.preventDefault();
                void commit({ action: 'select', url: pasteUrl, migrateExisting: migrate });
              } },
                h('input', { value: pasteUrl, disabled: busy, onChange: event => setPasteUrl(event.target.value),
                  placeholder: 'https://xxx.feishu.cn/wiki/...' }),
                button('按链接绑定', { type: 'submit', disabled: busy || !pasteUrl.trim() }))))),
        message && h('p', { className: 'sales-nset-hint', role: 'status' }, message));
    }

    function CloseButton({ onClose }) {
      return onClose && h('button', { type: 'button', className: 'sales-icon-button', 'aria-label': '关闭', onClick: onClose },
        icon('M6 6l12 12M18 6L6 18')());
    }

    function Modal({ title, onClose, children, variant }) {
      const dialog = useRef(null);
      useEffect(() => {
        const node = dialog.current;
        if (node) {
          node.showModal();
          node.focus({ preventScroll: true });
        }
        return () => node?.close();
      }, []);
      return h('dialog', { className: 'sales-modal-box', 'data-variant': variant, 'aria-label': title, ref: dialog,
        onCancel: event => { event.preventDefault(); onClose?.(); },
        onClick: event => { if (event.target === event.currentTarget) onClose?.(); } }, children);
    }

    const onboardingLabels = {
      feishu: ['飞书登录', '确认你是公司的人'],
      wecom: ['绑定企业微信', '用自己的企微扫一下'],
      ready: ['开通完成', '进入销售工作台'],
    };
    const stepDone = step => ['done', 'verified'].includes(step.status) || step.id === 'wecom' && step.status === 'pending-verify';
    const onboardingComplete = steps => Boolean(steps?.length && steps.every(stepDone));
    function OnboardingSteps({ initial, steps = initial, name, onClose, onEnter, onRetry, onBack, stateError }) {
      if (!steps?.length || onboardingComplete(steps) && !onEnter) return null;
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('h1', null, '欢迎' + (name ? '，' + name : '')),
          ...steps.map(step => h('p', { key: step.id }, onboardingLabels[step.id]?.[0], ' · ',
            stepDone(step) ? '已完成' : step.message || '待完成')),
          steps.some(step => step.id === 'wecom' && !stepDone(step)) &&
            button('绑定企业微信', { onClick: () => window.dispatchEvent(new Event('sales-binding-required')) }),
          stateError && caption(stateError, { role: 'alert' }),
          stateError && button('重试', { onClick: onRetry }),
          onEnter && button('进入工作台', { onClick: onEnter }),
          onBack && quietButton('返回', { onClick: onBack }),
          onClose && quietButton('退出登录', { onClick: onClose })));
    }

    function useOnboarding(enabled, personId) {
      const [state, setState] = useState({ steps: null, error: '' });
      const [revision, setRevision] = useState(0);
      const [review, setReview] = useState(false);
      const wasPending = useRef(false);
      const ready = onboardingComplete(state.steps);
      useEffect(() => {
        if (!enabled || ready) return;
        const controller = new AbortController();
        let reading = false;
        async function load() {
          if (reading) return;
          reading = true;
          try {
            const result = await salesApi('onboarding', null,
              AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
            if (!controller.signal.aborted) {
              const steps = Array.isArray(result.steps) ? result.steps : [];
              if (onboardingComplete(steps) && wasPending.current) setReview(true);
              if (steps.length && !onboardingComplete(steps)) wasPending.current = true;
              setState({ steps, canEnterWorkbench: result.canEnterWorkbench === true, error: '' });
            }
          } catch (failure) {
            if (!controller.signal.aborted) setState(current => ({ ...current,
              ...(failure.status === 404 ? { steps: [], error: '' } : { error: failure.message }) }));
          } finally { reading = false; }
        }
        void load();
        const timer = window.setInterval(load, 15000);
        const onFocus = () => { if (!document.hidden) void load(); };
        window.addEventListener('focus', onFocus);
        return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
      }, [enabled, personId, ready, revision]);
      return { ...state, complete: ready && !review, review,
        enter: () => setReview(false), retry: () => setRevision(value => value + 1) };
    }

    async function copyText(value) {
      try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
    }

    function CopyRow({ label, value }) {
      const [done, setDone] = useState('');
      return h('div', { className: 'sales-nset-row' },
        h('div', { className: 'sales-nset-meta' },
          h('span', { className: 'sales-nset-label' }, label),
          label === '当前出口 IP' && h('p', { className: 'sales-nset-sub' }, '复制后填到企微后台：应用管理 → 自建应用 → 企业可信 IP')),
        h('div', { className: 'sales-nset-ctrl' },
          h('code', { className: 'sales-nset-code' }, value),
          button(done || '复制', { onClick: async () => {
            setDone(await copyText(value) ? '已复制' : '请手动复制');
            window.setTimeout(() => setDone(''), 2000);
          } })));
    }

    function initialValues(fields = []) {
      return Object.fromEntries(fields.map(field => [field.key,
        field.type === 'secret' ? '' : field.type === 'toggle' ? Boolean(field.value) : field.value ?? '']));
    }

    function SetupField({ field, value, onChange, disabled }) {
      const id = 'setup-' + field.key;
      const common = { id, name: field.key, disabled };
      if (field.type === 'toggle') {
        return h('label', { className: 'sales-switch-row', htmlFor: id },
          h('span', { className: 'sales-switch-copy' },
            h('span', null, field.label + (field.required ? ' *' : '')),
            field.help && h('small', null, field.help)),
          h('input', { ...common, type: 'checkbox', className: 'sales-switch-input', checked: Boolean(value), onChange: event => onChange(event.target.checked) }));
      }
      let control;
      if (field.type === 'select') {
        control = h('select', { ...common, className: 'sales-nset-input-md', value: value ?? '', onChange: event => onChange(event.target.value) },
          ...(field.options || []).map(option => h('option', { key: option.value, value: option.value }, option.label)));
      } else {
        const secretSet = field.type === 'secret' && field.value?.set;
        control = h('input', {
          ...common, className: 'sales-nset-input-md', autoComplete: 'off', value: value ?? '',
          type: field.type === 'secret' ? 'password' : ['number', 'time'].includes(field.type) ? field.type : 'text',
          placeholder: field.type === 'secret' ? (secretSet ? '已填写，留空表示不修改' : '请粘贴') : '',
          onChange: event => onChange(event.target.value),
        });
      }
      return h('div', { className: 'sales-nset-row' },
        h('label', { className: 'sales-nset-meta', htmlFor: id },
          h('span', { className: 'sales-nset-label' }, field.label + (field.required ? ' *' : '')),
          field.help && h('p', { className: 'sales-nset-sub' }, field.help)),
        h('div', { className: 'sales-nset-ctrl' }, control));
    }

    function SetupStep({ step, onStep, requestSetup = body => salesApi('setup', body) }) {
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState('');
      const [note, setNote] = useState(null);
      const [groups, setGroups] = useState(null);
      const [groupId, setGroupId] = useState('');
      const fields = (step.fields || []).map(field => groups && ['chatId', 'dailyChatId', 'bChatId', 'cChatId'].includes(field.key) ? { ...field,
        options: [...field.options, ...groups.filter(group => !field.options.some(option => option.value === group.chatId))
          .map(group => ({ value: group.chatId, label: group.name }))] } : field);
      const baseline = initialValues(fields);
      const values = { ...baseline, ...draft?.values };
      const version = draft?.version ?? step.version;
      function edit(key, value) {
        setDraft(current => {
          const changed = { ...current?.values, [key]: value };
          if (value === baseline[key]) delete changed[key];
          return Object.keys(changed).length ? { version: current?.version ?? step.version, values: changed } : null;
        });
      }
      function mergeGroup(result) {
        setDraft(current => {
          if (!current) return null;
          const values = { ...current.values };
          delete values.chatId;
          return Object.keys(values).length ? { version: result.version, values } : null;
        });
        setGroups(null);
        onStep(result);
      }
      async function run(label, body, after) {
        setBusy(label);
        setNote(null);
        try {
          const result = await requestSetup(body);
          if (after) after(result); else onStep(result, body.action !== 'save');
          return result;
        } catch (error) {
          setNote({ text: error.message, error: true });
          return null;
        } finally { setBusy(''); }
      }
      async function saveAndCheck(event) {
        event.preventDefault();
        const saved = await run('保存中…', { action: 'save', step: step.id, values: draft?.values || {}, version });
        if (!saved) return;
        setDraft(null);
        const checked = await run('检测中…', { action: 'check', step: step.id, version: saved.version });
        if (checked) setNote({ text: checked.status === 'ok' ? '已保存，检测通过' : '已保存，检测结果见下方' });
      }
      const actions = step.actions || [];
      return h('div', { className: 'sales-nset-section', 'aria-busy': Boolean(busy) },
        busy && h(ReadStatus,{text:'正在处理设置…',compact:true}),
        note && h('p', { className: 'sales-feedback', 'data-error': note.error, role: note.error ? 'alert' : 'status', style: { marginBottom: '8px' } }, note.text),
        fields.length > 0 && h('form', { id: 'sales-setup-form', className: 'sales-nset-section', onSubmit: event => void saveAndCheck(event) },
          ...fields.map(field => h(Fragment, { key: field.key },
            field.key === 'bChatId' && h('div', { className: 'sales-nset-heading' }, h('h3', null, 'B 端 / C 端分群')),
            h(SetupField, { field, value: values[field.key], disabled: Boolean(busy), onChange: value => edit(field.key, value) }),
            field.key === 'dailyCollectAt' && values.dailyCollectAt !== '18:30' &&
              h('div', { className: 'sales-actions', style: { paddingBottom: '6px' } },
                quietButton('恢复默认 18:30', { disabled: Boolean(busy), onClick: () => edit(field.key, '18:30') })))),
          step.id === 'notify' && values.chatId !== values.dailyChatId && (values.chatId || values.dailyChatId) &&
            h('div', { className: 'sales-actions', style: { padding: '6px 0' } },
              quietButton('两个播报共用一群', { disabled: Boolean(busy),
                onClick: () => edit(values.chatId ? 'dailyChatId' : 'chatId', values.chatId || values.dailyChatId) }))),
        // 技术信息（安装包校验值、证书指纹）收起来，配置后台需要的地址和 IP 照常显示
        ...(step.copy || []).filter(row => !/SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        (step.copy || []).some(row => /SHA|指纹|证书/.test(row.label)) && h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '技术信息（一般用不到）'),
          h('div', { className: 'sales-nset-disclosure-body' },
            ...step.copy.filter(row => /SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })))),
        step.qr && h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, '员工安装指引二维码'), h('p', { className: 'sales-nset-sub' }, '在办公内网打开安装指引')),
          h('div', { className: 'sales-nset-ctrl' }, h('img', { alt: '员工安装指引二维码', width: 120, height: 120, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) }))),
        h('div', { className: 'sales-nset-heading', style: { marginTop: '8px' } },
          h('h3', null, '检测结果'),
          h('div', { className: 'sales-nset-ctrl' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy) || action.disabled || (action.id === 'test-notify' && Boolean(draft?.values.chatId !== undefined)),
                onClick: () => void (action.id === 'create-group' ? run(action.label, { action: action.id, version }, mergeGroup) :
                  action.id === 'test-notify' ? run(action.label, { action: 'test-notify', version }, result => setNote({
                    text: (result.patched ? '群通知验证卡已发送并更新' : '群通知验证卡已发送，卡片更新失败') + ' · ' + result.mentionNote,
                    error: !result.patched })) : run(action.label, { action: action.id })) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-nset-row' },
          h('select', { className: 'sales-nset-input-md', value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId, version }, mergeGroup) }))
          : h('p', { className: 'sales-nset-hint' }, '机器人还不在任何群里：先在飞书新建群「销售通知播报」，把应用机器人拉进群，再点「选择播报群」。')),
        (step.checks || []).length ? h('div', { className: 'sales-nset-section' },
          ...step.checks.map(check => h('div', { key: check.id, className: 'sales-nset-row is-top' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, check.label),
              check.message && h('p', { className: 'sales-nset-sub' }, check.message),
              check.fix && check.status !== 'ok' && h('p', { className: 'sales-nset-sub' }, '怎么处理：' + check.fix)),
            h('div', { className: 'sales-nset-ctrl' },
              h('span', { className: 'sales-nset-status', 'data-tone': toneOf(check.status) },
                h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
                stateText[check.status] || stateText.todo)))))
          : h('p', { className: 'sales-nset-hint' }, '还没有检测。'),
        fields.length > 0 && h('div', { className: 'sales-nset-footer' },
          h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '消息提醒', model: 'AI 模型' };
    const setupIcons = { feishu: 'message', wecom: 'chat', tables: 'overview', notify: 'zap', model: 'sparkle' };
    const setupBlurbs = {
      feishu: '用公司飞书登录工作台，读写飞书表格和知识库。', wecom: '读取企业微信里的客户和聊天。',
      tables: '客户和日报写进哪几张飞书表，字段齐不齐。', notify: '客户等太久没人回时，在飞书群里提醒。',
      model: '画像、回复、跟进判断都用这个 AI 模型。',
    };
    // 一项连接的问题摘要：取第一条没通过的检测
    const stepIssue = step => {
      const bad = (step.checks || []).find(check => check.status !== 'ok');
      if (!bad) return step.status === 'ok' ? '正常' : step.message || '还没检测';
      // 长长的字段名、成员编号列表收成一句话
      const missing = /缺少字段[：:] *(.+)/.exec(bad.message || '');
      const text = missing ? '缺 ' + missing[1].split(/[、,，]/).filter(Boolean).length + ' 个字段' : String(bad.message || '');
      return bad.label + (text ? '：' + (text.length > 48 ? text.slice(0, 48) + '…' : text) : '');
    };

    function ConnectOverview({ steps, onOpen }) {
      const pending = steps.filter(step => step.status !== 'ok');
      const fine = steps.filter(step => step.status === 'ok');
      const serviceRow = (step, isFine) => h('button', {
        key: step.id, type: 'button', className: 'sales-nset-row is-clickable', onClick: () => onOpen(step.id),
      },
        h('div', { className: 'sales-nset-ctrl', style: { gap: '12px', flex: 1, justifyContent: 'flex-start', minWidth: 0 } },
          h('span', { className: 'sales-nset-icon', 'aria-hidden': true }, glyph(setupIcons[step.id] || 'plug', 15)),
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, setupLabels[step.id] || step.title),
            h('p', { className: 'sales-nset-sub' }, isFine ? (step.summary || setupBlurbs[step.id] || '连接正常') : stepIssue(step)))),
        h('div', { className: 'sales-nset-ctrl' },
          h('span', { className: 'sales-nset-status', 'data-tone': isFine ? 'green' : toneOf(step.status) },
            h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
            isFine ? '正常' : '去处理'),
          h('span', { className: 'sales-nset-chev', 'aria-hidden': true }, '›')));
      return h('div', { className: 'sales-set-stack' },
        h(ReadCount,{title:'已通过配置检测',value:fine.length,total:steps.length}),
        pending.length > 0 && h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, '待处理（' + pending.length + ' 项）')),
          ...pending.map(step => serviceRow(step, false))),
        fine.length > 0 && h('section', { className: 'sales-nset-section' },
          pending.length > 0 && h('div', { className: 'sales-nset-heading' }, h('h3', null, '运行正常')),
          ...fine.map(step => serviceRow(step, true))));
    }

    // 设置页：整页显示（不再是弹窗）。左边菜单分「我的 / 公司 / 团队」，右边统一「标题 + 说明 + 卡片」。
    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, onSetupChanged }) {
      const [setup, setSetup] = useState(initial);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (initial || !admin) return;
        const controller = new AbortController();
        setError('');
        salesApi('setup', null, controller.signal).then(result => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(result?.steps)) return setError('未取得外部服务清单。');
          setError(''); setSetup(result);
        }, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [admin, revision]);
      const steps = admin ? setup?.steps || [] : [];
      const connections = steps.filter(item => item.id !== 'notify');
      const pendingCount = connections.filter(step => step.status !== 'ok').length;
      const connectionLink = section !== 'notify' && Object.hasOwn(setupLabels, section);
      const current = sections.find(([id]) => id === (connectionLink ? 'connect' : section)) || sections[0] || [];
      const selected = current[0];
      const step = selected === 'notify' ? steps.find(item => item.id === 'notify') : selected === 'connect' ? connections.find(item => item.id === section) : null;
      function replace(next, checkCompletion = true) {
        if (next?.id) setSetup(previous => ({ ...previous, steps: previous.steps.map(item => item.id === next.id ? next : item) }));
        if (checkCompletion) void onSetupChanged?.();
      }
      const groups = ['我的', '公司', '团队'];
      const heading = step && selected === 'connect' ? setupLabels[step.id] || step.title : current[1] || '设置';
      const blurb = step && selected === 'connect' ? setupBlurbs[step.id] || '' : current[4] || '';
      return h('div', { className: 'sales-set' },
        h('nav', { className: 'sales-set-nav', 'aria-label': '设置' },
          h('h2', null, '设置'),
          ...groups.flatMap(group => {
            const items = sections.filter(row => row[2] === group);
            return items.length ? [h('span', { key: 'g-' + group, className: 'sales-set-group' }, group),
              ...items.map(([id, label, , icon]) => h('button', { key: id, type: 'button', className: 'sales-set-item',
                'aria-current': id === selected ? 'page' : undefined, onClick: () => onSelect?.(id) },
                glyph(icon || 'overview', 16), h('span', null, label),
                id === 'connect' && pendingCount > 0 && h('small', { className: 'sales-set-badge' }, pendingCount)))] : [];
          }),
          admin && teamMode && h('a', {
            className: 'sales-set-item sales-set-admin-link', href: '/office-admin', target: '_blank', rel: 'noreferrer',
          }, glyph('arrowUpRight', 15), h('span', null, '公司管理后台')),
          onLogout && h('button', { type: 'button', className: 'sales-set-item sales-set-logout',
            onClick: async () => await askConfirm('确定退出登录？退出后要重新用飞书扫码登录。') && onLogout() }, glyph('back', 16), h('span', null, '退出登录'))),
        h('main', { className: 'sales-set-main' },
          h('header', { className: 'sales-set-head' },
            h('span', { className: 'sales-set-close' }, h(CloseButton, { onClose })),
            step && selected === 'connect' && h('button', { type: 'button', className: 'sales-set-crumb', onClick: () => onSelect?.('connect') }, '‹ ' + (current[1] || '连接')),
            h('div', { className: 'sales-set-title' }, h('h1', null, heading),
              selected === 'connect' && !step && connections.length > 0 && h('span', { className: 'sales-pill', 'data-tone': pendingCount ? 'orange' : 'green' },
                pendingCount ? pendingCount + ' 项要处理' : '全部正常'),
              step && h('span', { className: 'sales-pill', 'data-tone': toneOf(step.status) }, stateText[step.status] || '还没检测')),
            blurb && h('p', null, blurb)),
          selected === 'connect' || selected === 'notify'
            ? (step ? h(SetupStep, { key: step.id, step, onStep: replace })
              : selected === 'connect'
                ? h('div', { className: 'sales-set-stack' },
                  connections.length ? h(ConnectOverview, { steps: connections, onOpen: onSelect })
                    : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取', { onClick: () => setRevision(value => value + 1) }))
                    : setup ? caption('暂无可配置的外部服务。') : h(ReadStatus,{text:'正在读取外部服务连接…'}),
                  renderSection?.('status'))
                : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取', { onClick: () => setRevision(value => value + 1) }))
                : setup ? caption('尚未配置通知设置项。', { role: 'status' })
                : h(ReadStatus,{text:'正在读取通知设置…'}))
            : renderSection?.(selected)));
    }

    function AiShadowSettings() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const retry = () => {
        setError('');
        void salesApi('ai-shadow').then(data=>{
          if (!data?.mode) return setError('未取得 AI 设置，请重试。');
          setState(data);
        },failure=>setError(failure.message));
      };
      useEffect(retry,[]);
      async function save(body) {
        setBusy(true);
        setError('');
        try { setState(await salesApi('ai-shadow', body)); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }
      if (!state) return h(ReadStatus,{error,text:'正在读取 AI 设置…',retry});
      const labels = { communication: '有效沟通', appointment: '约了时间', diagnosis: '做完诊断', grade: '客户等级' };
      const choose = async mode => {
        if (mode === state.mode) return;
        if (mode === 'auto' && !(await askConfirm('改成「AI 有把握的直接算」后，从今天起 AI 把握高的判断会直接记进日报，确定吗？'))) return;
        void save({ action: 'set-mode', mode });
      };
      const option = (mode, title, note) => h('button', { type: 'button', className: 'sales-nset-choice', 'aria-pressed': state.mode === mode,
        disabled: busy, onClick: () => choose(mode) }, h('strong', null, title), h('small', null, note));
      return h('div', { className: 'sales-set-stack' },
        error && caption(error, { role: 'alert' }),
        h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, 'AI 的判断怎么算进日报')),
          h('div', { className: 'sales-nset-choices' },
            option('shadow', '先给建议，销售确认后才算', '稳妥。AI 只给建议，销售点确认才记进日报。'),
            option('auto', 'AI 有把握的直接算', '省事。AI 把握高的判断直接记进日报，拿不准的仍要人确认。')),
          h('p', { className: 'sales-nset-hint' }, '客户自己说出来的资料（科目、城市、学员人数等）不管选哪种，都会自动记进客户档案。')),
        h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, 'AI 判断准不准'),
            state.daily && h('small', null, '今日已用 ' + state.daily.used + ' 次' + (state.daily.limit ? ' / 上限 ' + state.daily.limit : ''))),
          ...Object.entries(labels).map(([key, label]) => {
            const row = state.stats?.[key] || {};
            return h('div', { key, className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, label),
                h('p', { className: 'sales-nset-sub' }, 'AI 判断了 ' + (row.judged || 0) + ' 次，人工核对过 ' + (row.reviewed || 0) + ' 次')),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-rate' }, row.rate == null ? '还没人核对' : '和人一致 ' + Math.round(row.rate * 100) + '%')));
          }),
          state.daily?.paused && h('div', { className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, 'AI 额度状态'),
              h('p', { className: 'sales-nset-sub' }, '已暂停，将于 ' + when(state.daily.pausedUntil) + ' 自动恢复')),
            h('div', { className: 'sales-nset-ctrl' },
              quietButton('立即恢复', { disabled: busy, onClick: () => void save({ action: 'resume-model' }) })))));
    }
    const automationLabels = {
      autoAdoptInternal: 'AI 的建议自动采用（只影响内部）',
      autoPublishFeishuDossier: '客户档案自动写进飞书',
      autoUploadDaily: '日报自动上传',
      autoQualityAlert: '发现销售严重问题时自动提醒',
    };
    const riskLabels = { perfunctory_reply: '回复太敷衍', over_promise: '承诺说过头',
      missing_discovery: '有关键问题没问', contact_limit_breach: '违反联系限制' };
    const tableLabels = { leadsTable: '新客户表', wecomTable: '企微客户表', masterTable: '客户主表', dailyTable: '日报表', focusTable: '重点客户表' };

    function BusinessProfileSettings() {
      const [saved, setSaved] = useState(null);
      const [draft, setDraft] = useState(null);
      const [preview, setPreview] = useState(null);
      const [feedback, setFeedback] = useState(null);
      const [busy, setBusy] = useState(false);
      const normalizeProfile = raw => ({
        revision: raw?.revision ?? 0,
        companyName: raw?.companyName || '',
        departmentName: raw?.departmentName || '',
        timezone: raw?.timezone || 'Asia/Shanghai',
        knowledge: { wikiUrl: '', ttlSeconds: 300, ...(raw?.knowledge || {}) },
        products: Array.isArray(raw?.products) ? raw.products : [],
        quality: {
          discovery: raw?.quality?.discovery || {},
          rules: raw?.quality?.rules || {},
          ruleVersion: raw?.quality?.ruleVersion || '',
        },
        automation: raw?.automation || {},
        daily: { cutoff: '22:00', newDays: 2, waitDays: 3, ...(raw?.daily || {}) },
        feishu: {
          tables: raw?.feishu?.tables || {},
          masterFields: raw?.feishu?.masterFields || {},
          dailyFields: raw?.feishu?.dailyFields || {},
        },
      });
      async function load() {
        try {
          setFeedback(null);
          const result=await salesApi('business-profile');
          if (!Number.isInteger(result?.revision)) throw new Error('未取得客户规则版本，无法编辑。');
          const profile=normalizeProfile(result);
          setSaved(profile);
          setDraft(profile);
          setFeedback(null);
        } catch (error) { setFeedback({ error: true, text: error.message }); }
      }
      useEffect(() => { void load(); }, []);
      const update = (key, value) => setDraft(current => ({ ...current, [key]: value }));
      const rowField = (label, hint, inputProps, narrow = false) => h('div', { className: 'sales-nset-row', key: label },
        h('div', { className: 'sales-nset-meta' },
          h('span', { className: 'sales-nset-label' }, label),
          hint && h('p', { className: 'sales-nset-sub' }, hint)),
        h('div', { className: 'sales-nset-ctrl' },
          h('input', { className: narrow ? 'sales-nset-input-sm' : 'sales-nset-input-md', disabled: busy, ...inputProps })));
      const gridField = (label, props) => h('label', { className: 'sales-set-field', key: label }, label,
        h('input', { disabled: busy, ...props }));
      const gridText = (label, value, change) => gridField(label, { value, onChange: event => change(event.target.value) });
      const gridNumber = (label, value, change, min, max, step = 1) =>
        gridField(label, { type: 'number', min, max, step, value, onChange: event => change(Number(event.target.value)) });
      const gridList = (label, values, change) => gridField(label, { defaultValue: values.join('、'),
        onBlur: event => change(event.target.value.split(/[、,，\n]+/).map(item => item.trim()).filter(Boolean)) });
      const section = (title, right, ...children) => h('section', { className: 'sales-nset-section' },
        h('div', { className: 'sales-nset-heading' }, h('h3', null, title), right), ...children);
      async function submit(action) {
        setBusy(true);
        setFeedback(null);
        try {
          if (action === 'preview-products') {
            setPreview(await salesApi('business-profile', { action, products: draft.products }));
          } else {
            const values = Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
              key !== 'revision' && JSON.stringify(saved[key]) !== JSON.stringify(value)));
            const profile = normalizeProfile(await salesApi('business-profile', { action, revision: saved.revision, profile: values }));
            setSaved(profile);
            setDraft(profile);
            setPreview(null);
            setFeedback({ text: '已保存，新规则从现在开始生效。' });
          }
        } catch (error) { setFeedback({ error: true, text: error.message }); }
        finally { setBusy(false); }
      }
      if (!draft) return h(ReadStatus,{error:feedback?.error && feedback.text,text:'正在读取客户规则…',retry:()=>void load()});
      const product = (index, key, value) => {
        update('products', draft.products.map((row, i) => i === index ? { ...row, [key]: value } : row));
        setPreview(null);
      };
      const configure = (group, name, value) => update(group, { ...draft[group], [name]: value });
      const mappedField = (grp, name) => gridField(name, { value: draft.feishu[grp]?.[name] || '', placeholder: name,
        onChange: event => {
          const fields = { ...draft.feishu[grp] };
          if (event.target.value) fields[name] = event.target.value;
          else delete fields[name];
          configure('feishu', grp, fields);
        } });
      const stageNames = { initial: '初联必问', evaluation: '评估必问', proposal: '报价必问' };
      const automationHints = {
        autoAdoptInternal: '仅影响内部标签与进度，绝不外发给客户',
        autoPublishFeishuDossier: '客户达标后自动写入飞书五段式档案',
        autoUploadDaily: '到达统计截点后自动汇总并推送飞书',
        autoQualityAlert: '抽查样本达标且误报率低时触发群提醒',
      };
      return h('div', { className: 'sales-set-stack sales-business-center', key: saved.revision },
        section('基础信息与日报节拍', null,
          rowField('公司名称', '显示在工作台与飞书报表抬头', { value: draft.companyName, onChange: e => update('companyName', e.target.value) }),
          rowField('部门名称', '用于区分业务归属与团队战报', { value: draft.departmentName, onChange: e => update('departmentName', e.target.value) }),
          rowField('日报统计截点', '每日汇总昨日至今日有效沟通与成交数据的截止时刻', { type: 'time', value: draft.daily.cutoff, onChange: e => configure('daily', 'cutoff', e.target.value) }, true),
          rowField('新客户判定天数', '未聊满几天内仍归入「新客户」队列', { type: 'number', min: 1, max: 14, value: draft.daily.newDays ?? 2, onChange: e => configure('daily', 'newDays', Number(e.target.value)) }, true),
          rowField('待激活提醒天数', '连续几天无互动后提示销售重新激活', { type: 'number', min: 1, max: 30, value: draft.daily.waitDays ?? 3, onChange: e => configure('daily', 'waitDays', Number(e.target.value)) }, true),
          rowField('飞书产品知识库链接', '供 AI 军师检索产品资料与话术原则', { value: draft.knowledge.wikiUrl, onChange: e => configure('knowledge', 'wikiUrl', e.target.value) })),

        section('自动化开关', null,
          ...Object.entries(automationLabels).map(([key, label]) => h('label', { key, className: 'sales-switch-row' },
            h('span', { className: 'sales-switch-copy' },
              h('span', null, label),
              automationHints[key] && h('small', null, automationHints[key])),
            h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.automation[key]), disabled: busy,
              onChange: event => configure('automation', key, event.target.checked) })))),

        section('在售产品（' + draft.products.length + ' 项）',
          h('div', { className: 'sales-nset-ctrl' },
            quietButton('校验历史匹配', { disabled: busy, onClick: () => void submit('preview-products') }),
            button('+ 新增产品', { disabled: busy, onClick: () => update('products', [...draft.products,
              { productId: '', name: '', aliases: [], knowledgeNode: '', principlesNode: '' }]) })),
          ...draft.products.map((row, i) => h('details', { key: i, className: 'sales-nset-disclosure' },
            h('summary', null,
              h('span', null, row.name || '未命名产品',
                row.aliases?.length > 0 && h('small', { style: { color: 'var(--subtle)', marginLeft: '8px', fontWeight: 400 } }, row.aliases.slice(0, 3).join(' · ')))),
            h('div', { className: 'sales-nset-disclosure-body' },
              h('div', { className: 'sales-nset-grid2' },
                gridText('产品名称', row.name, value => product(i, 'name', value)),
                gridList('客户别名（顿号分隔）', row.aliases, value => product(i, 'aliases', value)),
                gridText('资料页 Token', row.knowledgeNode, value => product(i, 'knowledgeNode', value)),
                gridText('话术原则页 Token', row.principlesNode, value => product(i, 'principlesNode', value))),
              h('div', { className: 'sales-actions' },
                quietButton('删除产品', { disabled: busy, onClick: () => {
                  update('products', draft.products.filter((_, index) => index !== i)); setPreview(null);
                } }))))),
          preview && h('div', { role: 'status', className: 'sales-nset-quote' },
            caption('历史 ' + preview.opportunities.length + ' 条意向中匹配 ' + preview.opportunities.filter(row => row.productId).length + ' 条' +
              (preview.aliases.length ? ' · 存在 ' + preview.aliases.length + ' 个别名冲突' : '')),
            ...preview.aliases.map(row => caption('冲突：「' + row.alias + '」→ ' + row.productIds.join('、'), { key: row.alias })),
            h('ul', { className: 'sales-items' }, ...preview.opportunities.slice(0, 12).map(row =>
              h('li', { key: row.leadId + row.opportunityId }, row.name + ' → ' + (row.productId || '未匹配')))))),

        section('S / A / B / C 统一分级标准',
          h('small', null, 'S/A 满 1 工作日待复核、满 2 工作日降级；B 满 7 天降 C'),
          ...[['S', '即将成交', '明确卡点并问价格/排期，或已约谈定金'],
            ['A', '高意向', '机构老板有明确需求；个人老师封顶 A'],
            ['B', '有回应', '已回复地区或规模，尚未聊透需求'],
            ['C', '低意向/非目标', '寒暄、无意向，或家长/同行固定 C']]
            .map(([grade, name, rule]) => h('div', { className: 'sales-nset-row', key: grade },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' },
                  h('span', { className: 'sales-grade', 'data-grade': grade }, grade + ' 级'),
                  name)),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-sub' }, rule))))),

        section('必问清单（AI 质检基准）', null,
          ...Object.entries(draft.quality.discovery).map(([stage, values]) =>
            rowField(stageNames[stage] || stage, '用顿号分隔多个必问项', {
              defaultValue: values.join('、'),
              onBlur: event => configure('quality', 'discovery', {
                ...draft.quality.discovery,
                [stage]: event.target.value.split(/[、,，\n]+/).map(item => item.trim()).filter(Boolean),
              }),
            }))),

        h('details', { className: 'sales-nset-disclosure', style: { marginTop: '14px' } },
          h('summary', null, '高级技术配置（飞书字段映射与风控参数）'),
          h('div', { className: 'sales-nset-disclosure-body' },
            section('风控抽查阈值', null,
              ...Object.entries(draft.quality.rules).map(([kind, rule]) => {
                const set = (key, value) => configure('quality', 'rules', { ...draft.quality.rules, [kind]: { ...rule, [key]: value } });
                return h('details', { key: kind, className: 'sales-nset-disclosure' }, h('summary', null, riskLabels[kind]),
                  h('div', { className: 'sales-nset-disclosure-body' },
                    h('div', { className: 'sales-nset-grid2' },
                      h('label', { className: 'sales-set-field' }, '严重级别', h('select', { disabled: busy,
                        value: rule.severity, onChange: event => set('severity', event.target.value) },
                      ...[['low', '轻微'], ['medium', '一般'], ['high', '严重']].map(([value, label]) => h('option', { key: value, value }, label)))),
                      gridList('提醒人编号', rule.notifyPeople, value => set('notifyPeople', value)),
                      gridList('参考触发词', rule.phrases, value => set('phrases', value)),
                      gridNumber('最小人工样本', rule.minSamples, value => set('minSamples', value), 1, 10000),
                      gridNumber('误报率上限', rule.maxFalsePositiveRate, value => set('maxFalsePositiveRate', value), 0, 1, 0.01),
                      gridNumber('暂停阈值', rule.pauseFalsePositives, value => set('pauseFalsePositives', value), 1, 10000),
                      gridNumber('企微最少样本', rule.minPerSource.wecom, value => set('minPerSource', { ...rule.minPerSource, wecom: value }), 0, 10000))));
              })),
            section('飞书表名与字段映射', null,
              h('div', { className: 'sales-nset-grid2' },
                ...Object.entries(tableLabels).map(([key, label]) => gridText(label, draft.feishu.tables[key] || '',
                  value => configure('feishu', 'tables', { ...draft.feishu.tables, [key]: value })))),
              h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '客户主表列名（18 项）'),
                h('div', { className: 'sales-nset-grid2' },
                  ...['同步键', '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像', '正式评级',
                    '评级建议', '下一步', '计划日期', '最后同步时间', '接待员工', '首联状态', '首联时间', '下次跟进时间',
                    '最近联系时间', '评级依据'].map(name => mappedField('masterFields', name)))),
              h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '日报表列名（10 项）'),
                h('div', { className: 'sales-nset-grid2' },
                  ...['同步键', '日期', '销售', '新加好友', '有效沟通', '打电话',
                    '成交单数', '成交金额', '收款金额', '数据状态'].map(name => mappedField('dailyFields', name))))),
            section('系统参数', null,
              h('div', { className: 'sales-nset-grid2' },
                gridText('时区', draft.timezone, value => update('timezone', value)),
                gridNumber('知识库缓存（秒）', draft.knowledge.ttlSeconds, value => configure('knowledge', 'ttlSeconds', value), 0, 3600),
                gridText('规则版本号', draft.quality.ruleVersion, value => configure('quality', 'ruleVersion', value)))))),

        h('div', { className: 'sales-nset-footer' },
          quietButton('撤销改动', { disabled: busy, onClick: () => void load() }),
          button(busy ? '保存中…' : '保存全部设置', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void submit('save') })),
        feedback && h('p', { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error, style: { marginTop: '8px' } }, feedback.text));
    }

    function QualityReviews({ initialId, onCustomer, people }) {
      const [state, setState] = useState(null);
      const [kind, setKind] = useState('all');
      const [who, setWho] = useState('all');
      const [pendingOnly, setPendingOnly] = useState(false);
      const [shown, setShown] = useState(20);
      const [proof, setProof] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const refresh = async () => {
        setError('');
        try {
          const next=await salesApi('behavior-quality');
          if (!Array.isArray(next?.rows)) throw new Error('未取得有效的抽查记录。');
          setState(next);
        } catch (failure) { setError(failure.message); setState(null); }
      };
      useEffect(() => { void refresh(); }, []);
      async function review(id, action, verdict) {
        setBusy(true);
        setError('');
        try {
          const result = await salesApi('behavior-quality', { id, action, verdict });
          if (action === 'evidence') setProof(result);
          else { setProof(null); await refresh(); }
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      async function resume(category) {
        setBusy(true);
        setError('');
        try { await salesApi('behavior-quality', { action: 'resume-category', category }); await refresh(); }
        catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      if (!state) return h(ReadStatus,{error,text:'正在读取行为抽查记录…',retry:()=>void refresh()});
      const nameOf = id => people?.get(id) || '同事';
      const all = Array.isArray(state?.rows) ? state.rows.slice().sort((a, b) => Number(b.id === initialId) - Number(a.id === initialId)) : [];
      const gates = state?.gates || {};
      const peopleIn = [...new Set(all.map(row => row.personId))];
      const rows = all.filter(row => (kind === 'all' || row.category === kind) && (who === 'all' || row.personId === who) &&
        (!pendingOnly || !row.verdict));
      const chip = (active, label, onClick, count) => h('button', { type: 'button', className: 'sales-grade-chip', 'aria-pressed': active, onClick },
        label, count != null && h('small', null, count));
      return h('div', { className: 'sales-set-stack', 'aria-label': '销售行为抽查' },
        error && caption(error, { role: 'alert' }),
        state && Object.keys(gates).length > 0 && h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, '抽查规则门槛')),
          ...Object.entries(gates).map(([key, gate]) =>
            h('div', { className: 'sales-nset-row', key },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, riskLabels[key]),
                h('p', { className: 'sales-nset-sub' }, '已核对 ' + gate.reviewed + ' 条 · 误报 ' + gate.falsePositives + ' 条')),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-status', 'data-tone': gate.paused ? 'orange' : gate.ready ? 'green' : '' },
                  h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
                  gate.paused ? '提醒已暂停' : gate.ready ? '会发提醒' : '试运行'),
                state.canResume && gate.paused && quietButton('恢复提醒', { disabled: busy, onClick: () => void resume(key) }))))),
        initialId && !all.some(row => row.id === initialId) && h('div', { className: 'sales-actions', style: { paddingTop: '10px' } },
          button('看看提醒的依据', { disabled: busy, onClick: () => void review(initialId, 'evidence') })),
        state && all.length > 0 && h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, '抽查记录'),
            h('div', { className: 'sales-nset-ctrl' },
              h('select', { value: who, onChange: event => { setWho(event.target.value); setShown(20); } },
                h('option', { value: 'all' }, '全部销售'), ...peopleIn.map(id => h('option', { key: id, value: id }, nameOf(id)))),
              h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' } },
                h('input', { type: 'checkbox', className: 'sales-switch-input', checked: pendingOnly, onChange: event => setPendingOnly(event.target.checked) }),
                '仅未核对'))),
          h('div', { className: 'sales-chips', style: { padding: '10px 0 6px' } },
            chip(kind === 'all', '全部', () => { setKind('all'); setShown(20); }, all.length),
            ...Object.keys(gates).map(key => chip(kind === key, riskLabels[key], () => { setKind(key); setShown(20); },
              all.filter(row => row.category === key).length))),
          rows.length ? h('div', { className: 'sales-nset-section' }, ...rows.slice(0, shown).map(row => h('div', { key: row.id, className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, riskLabels[row.category]),
              h('p', { className: 'sales-nset-sub' }, nameOf(row.personId) + ' · ' + when(row.at))),
            h('div', { className: 'sales-nset-ctrl' },
              row.verdict ? pill(row.verdict === 'confirmed' ? '属实' : '误报', row.verdict === 'confirmed' ? 'red' : '')
                : quietButton('核对原文', { disabled: busy, onClick: () => void review(row.id, 'evidence') })))))
            : h('p', { className: 'sales-nset-hint' }, '没有符合条件的记录。'),
          rows.length > shown && h('div', { className: 'sales-actions', style: { paddingTop: '8px' } },
            quietButton('再显示 20 条（还有 ' + (rows.length - shown) + ' 条）', { onClick: () => setShown(value => value + 20) }))),
        state && !all.length && h('p', { className: 'sales-nset-hint' }, '现在没有待核对的抽查记录。'),
        proof && h(Modal, { title: '抽查依据', onClose: () => setProof(null) },
          h('div', { className: 'sales-daily' },
            proof.proof.excerpts ? h('ul', { className: 'sales-items' }, ...proof.proof.excerpts.map(row =>
              h('li', { key: row.ref }, caption(row.from + ' · ' + when(row.at) + (row.startSec == null ? '' : ' · 通话 ' + row.startSec + ' 秒')),
                h('blockquote', null, row.quote)))) :
              caption(when(proof.proof.from) + ' 至 ' + when(proof.proof.to) + ' · ' +
                ({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[proof.proof.stage] +
                ' · 必问 ' + proof.proof.checklist.join('、') + ' · 可能漏问 ' + proof.proof.missing.join('、')),
            h('div', { className: 'sales-actions' },
              button('确认属实', { disabled: busy, onClick: () => void review(proof.id, 'review', 'confirmed') }),
              quietButton('误报忽略', { disabled: busy, onClick: () => void review(proof.id, 'review', 'false_positive') }),
              onCustomer && quietButton('打开客户详情', { onClick: () => onCustomer(proof.customerId) })))));
    }
    const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

    function customerState(item) {
      const due = typeof item.nextAt === 'string' ? item.nextAt.slice(0, 10) : '';
      if (due && item.queueStatus !== 'closed') {
        const today = todayKey();
        if (due < today) return { text: '过了该跟的日子', tone: 'red' };
        if (due === today) return { text: '今天该跟了', tone: 'red' };
      }
      return { text: queueLabel(item), tone: '' };
    }

    const recentChatsFor = item => item.chatFacts?.recent ?? item.profile?.chats ?? [];
    function lastCustomerChat(item) {
      return recentChatsFor(item).reduce((latest, chat) => {
        if (!chat.text?.trim()) return latest;
        return !latest || (Date.parse(chat.at) || 0) >= (Date.parse(latest.at) || 0) ? chat : latest;
      }, null);
    }
    function customerDescription(item, manager) {
      const last = lastCustomerChat(item);
      const speaker = last?.direction === 'outgoing' || ['我', '销售'].includes(last?.from) ? '销售' : '客户';
      return [item.nextStep?.trim() || (last && speaker + '：' + last.text.trim()) || item.source, manager && item.owner?.name]
        .filter(Boolean).join(' · ') || '暂无记录';
    }

    const daysAgo = at => {
      const n = Date.parse(at);
      if (!Number.isFinite(n)) return '';
      const d = Math.floor((Date.now() - n) / 86400000);
      return d <= 0 ? '今天' : d === 1 ? '昨天' : d + ' 天前';
    };
    const monthDay = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : ''; };
    const transferIn = item => (item.transfers || []).filter(row => row.to?.id === item.owner?.id).at(-1);

    function CustomerRow({ item, manager, selected, onOpen }) {
      const state = customerState(item);
      const moved = transferIn(item);
      const grade = displayGrade(item);
      const suggested = !grade && /^[SABC]$/.test(item.suggestedGrade || '') ? item.suggestedGrade : '';
      const recent = recentChatsFor(item);
      const lastIn = [...recent].reverse().find(chat => chat.direction === 'incoming' && chat.text?.trim());
      const facts = item.chatFacts || {};
      const lastIncomingAt = facts.lastIncomingAt || lastIn?.at;
      const desc = item.headline || (lastIn ? '客户：' + lastIn.text.trim() : item.nextStep?.trim() || item.source || '还没聊过');
      const meta = [
        item.statusReason && (item.statusUncertain ? item.statusReason + '（同步不全）' : item.statusReason),
        manager && item.owner?.name,
        !item.statusReason && (lastIncomingAt ? '客户' + daysAgo(lastIncomingAt) + '回过' : facts.count ? '客户还没回过' : ''),
        moved && ((manager ? (moved.from?.name || '?') + ' → ' + (moved.to?.name || '?') : '从 ' + (moved.from?.name || '?') + ' 转来') + ' · ' + monthDay(moved.at)),
      ].filter(Boolean).join(' · ');
      return h('li', null, h('button', {
        type: 'button', className: 'sales-item sales-customer-row',
        'data-selected': selected ? 'true' : undefined,
        onClick: () => onOpen?.(item.id),
      },
      avatarTile(item.name),
      h('span', { className: 'sales-item-main' },
        h('span', { className: 'sales-item-title' },
          h('span', null, item.name),
          grade ? gradeLabel(grade) : suggested && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, 'AI 建议 ' + suggested)),
        h('span', { className: 'sales-item-desc sales-row-headline' }, desc),
        meta && h('span', { className: 'sales-row-meta' }, meta)),
      h('span', { className: 'sales-item-side' },
        h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
        item.screenshotUpload?.suggested && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, '建议传图'),
        item.nextAt ? h('span', null, '下次 ' + item.nextAt.slice(5, 10).replace('-', '/')) : facts.lastAt && h('span', null, daysAgo(facts.lastAt)))));
    }

    // R-01: 按客户 ID key 彻底隔离单个客户的军师上下文、计划草稿与截图上传器；切客立即卸载销毁，杜绝跨客计划串写
    function CoachCustomerSession({
      currentId,
      card,
      canShot,
      activeSeed,
      onConsumeSeed,
      onOpenCustomer,
      onOpenPicker,
      onRemoveCustomer,
      hydratedConv = null,
      resetNonce = 0,
      transitionNote = '',
      onConversationChange,
      onSessionRevoked,
    }) {
      const [batches, setBatches] = useState([]);
      const [mediaRevision, setMediaRevision] = useState(0);
      const [staleCheckNonce, setStaleCheckNonce] = useState(0);
      const [sessionRevoked, setSessionRevoked] = useState(false);
      // 服务端复核过的历史截图批次，附带进下一轮军师。
      const [contextBatches, setContextBatches] = useState([]);
      const shotPickerRef = useRef(null);
      const shotUploadRef = useRef(null);
      const plan = useCustomerPlan({
        id: currentId,
        customerName: card.name || '',
        editable: !sessionRevoked,
        revision: mediaRevision,
        ready: true,
        onChanged: () => setMediaRevision(n => n + 1),
      });
      const planRevoked = Boolean(plan.error && ([401, 403, 404].includes(plan.error.status) ||
        Boolean(v2Revocation(plan.error.code)) || ['READ_ONLY', 'CONTACT_RESTRICTED'].includes(plan.error.code)));
      const allowWrite = !sessionRevoked && !planRevoked;
      const screenshotSlot = canShot && allowWrite ? h(ScreenshotImport, {
        key: 'coach-shots:' + currentId,
        lead: { id: currentId, name: card.name },
        quickShotPicker: shotPickerRef,
        triggerUploadRef: shotUploadRef,
        compact: true,
        hideTrigger: true,
        onReuse: ids => setContextBatches(list => [...new Set([...list, ...ids])]),
        onEvidenceRevoked: id => {
          setBatches(list => list.filter(batch => batch.batchId !== id));
          setContextBatches(list => list.filter(item => item !== id));
          setMediaRevision(n => n + 1);
          setStaleCheckNonce(n => n + 1);
        },
        onSaved: receipt => {
          if (receipt?.batchId) {
            setBatches(list => list.some(b => b.batchId === receipt.batchId)
              ? list : [...list, { batchId: receipt.batchId, count: Number(receipt.insertedCount) || 0 }]);
          }
          setMediaRevision(n => n + 1);
          plan.refresh();
        },
      }) : null;
      return h(Fragment, null,
        h(CoachChatPanel, {
          key: 'standalone-coach:' + currentId,
          customerId: currentId,
          card,
          plan,
          canShot: Boolean(canShot && allowWrite),
          batches,
          setBatches,
          contextBatches,
          setContextBatches,
          screenshotSlot,
          seedTrigger: activeSeed,
          onSeedUsed: () => onConsumeSeed?.(),
          onRevoked: code => {
            setSessionRevoked(true);
            if (v2Revocation(code) === 'session') onSessionRevoked?.(code);
          },
          onAttachScreenshot: canShot && allowWrite ? () => shotPickerRef.current?.click() : undefined,
          onPasteImages: canShot && allowWrite ? files => void shotUploadRef.current?.(files) : undefined,
          onCreatePlan: allowWrite && plan.canCreate && !plan.locked ? (text, onCreated) => {
            const suggestion = {
              kind: 'check',
              title: text.trim().split(/[。\n]/)[0].trim().slice(0, 100) || '核对军师建议',
              quote: text.slice(0, 240),
              reason: '来自军师的建议，保存前可修改。默认仅内部核对。',
            };
            plan.edit({
              action: 'create',
              suggestion: true,
              onCreated,
              choices: [{ ...suggestion, form: planInitial(suggestion, false, crmToday(plan.data?.serverNow)) }],
            });
          } : null,
          onOpenCustomer,
          onOpenPicker,
          onRemoveCustomer,
          hydratedConv,
          resetNonce,
          staleCheckNonce,
          transitionNote,
          onConversationChange,
        }),
        plan.editor);
    }

    // 独立对话式「AI 军师」工作页：选了客户就带客户资料，没选客户只查知识库；
    // 勿扰与只读客户严格提示限制、绝不自动切到无客户提问；切客卸载子会话防串写
    function CoachModuleHost({ selectedId, onSelectCustomer, onOpenCustomer, coachSeed = null, onConsumeSeed = null }) {
      const [currentId, setCurrentId] = useState(() => coachSeed?.customerId || selectedId || '');
      const [detailState, setDetailState] = useState({ id: '', data: null, loading: false, error: '' });
      const [pickerOpen, setPickerOpen] = useState(false);
      const [historyOpen, setHistoryOpen] = useState(false);
      const [activeConversationId, setActiveConversationId] = useState('');
      const [hydratedConv, setHydratedConv] = useState(null);
      const [resetNonce, setResetNonce] = useState(0);
      const [transitionNote, setTransitionNote] = useState('');
      const [hostLocked, setHostLocked] = useState('');
      const prevSelectedIdRef = useRef(selectedId || '');
      const detailScopeRef = useRef(null);
      const convNonceRef = useRef(0);

      useEffect(() => {
        if (selectedId && selectedId !== prevSelectedIdRef.current) {
          setDetailState({ id: selectedId, data: null, loading: true, error: '' });
          setCurrentId(selectedId);
          setHydratedConv(null);
          setActiveConversationId('');
          setTransitionNote('');
        }
        prevSelectedIdRef.current = selectedId || '';
      }, [selectedId]);

      useEffect(() => {
        if (coachSeed?.id && coachSeed.customerId && coachSeed.customerId !== currentId) {
          setDetailState({ id: coachSeed.customerId, data: null, loading: true, error: '' });
          setCurrentId(coachSeed.customerId);
          setHydratedConv(null);
          setActiveConversationId('');
          setTransitionNote('');
        }
      }, [coachSeed?.id, coachSeed?.customerId]);

      function loadCustomerDetail(targetId, signal) {
        if (!targetId) {
          setDetailState({ id: '', data: null, loading: false, error: '' });
          return;
        }
        setDetailState({ id: targetId, data: null, loading: true, error: '' });
        v2Request('/customers/' + encodeURIComponent(targetId), { signal })
          .then(res => {
            if (signal?.aborted) return;
            if (!res?.customer || res.customer.id !== targetId) {
              setDetailState({ id: targetId, data: null, loading: false, error: '客户资料不一致，请重新读取。' });
              return;
            }
            setDetailState({ id: targetId, data: res, loading: false, error: '' });
          })
          .catch(failure => {
            if (signal?.aborted) return;
            if (v2Revocation(failure?.code) === 'session') {
              setHostLocked(failure.message || '登录状态已失效，请刷新页面后重试。');
              setDetailState({ id: targetId, data: null, loading: false, error: '' });
              return;
            }
            setDetailState({ id: targetId, data: null, loading: false, error: failure.message || '读取客户详情失败，请重试。' });
          });
      }

      useEffect(() => {
        const controller = new AbortController();
        detailScopeRef.current = controller;
        loadCustomerDetail(currentId, controller.signal);
        return () => controller.abort();
      }, [currentId]);

      function selectCustomer(item) {
        setPickerOpen(false);
        const nextId = item?.id || '';
        if (!nextId || nextId === currentId) return;
        const nextName = visTitle(item);
        setDetailState({ id: nextId, data: null, loading: true, error: '' });
        setCurrentId(nextId);
        setHydratedConv(null);
        setActiveConversationId('');
        setTransitionNote('已切换为「' + nextName + '」，已开始新对话');
        prevSelectedIdRef.current = nextId;
        onSelectCustomer?.(nextId);
      }

      function removeCustomer() {
        setPickerOpen(false);
        if (!currentId) return;
        setDetailState({ id: '', data: null, loading: false, error: '' });
        setCurrentId('');
        setHydratedConv(null);
        setActiveConversationId('');
        setResetNonce(n => n + 1);
        setTransitionNote('已移除客户，改为仅查知识库的新对话');
      }

      function startNewChat() {
        setHistoryOpen(false);
        setPickerOpen(false);
        setHydratedConv(null);
        setActiveConversationId('');
        setTransitionNote('');
        setResetNonce(n => n + 1);
      }

      function openHistoryConversation(conv) {
        setHistoryOpen(false);
        const targetCid = typeof conv?.customerId === 'string' && conv.customerId ? conv.customerId : '';
        convNonceRef.current += 1;
        setHydratedConv({ nonce: convNonceRef.current, conv });
        setTransitionNote('');
        setActiveConversationId(conv?.conversationId || '');
        if (targetCid !== currentId) {
          setDetailState({ id: targetCid, data: null, loading: Boolean(targetCid), error: '' });
          setCurrentId(targetCid);
          if (targetCid) {
            prevSelectedIdRef.current = targetCid;
            onSelectCustomer?.(targetCid);
          }
        }
      }

      const detail = detailState.id === currentId ? detailState.data : null;
      const card = detail?.customer && detail.customer.id === currentId ? detail.customer : null;
      const actions = detail?.access?.actions;
      const restricted = Boolean(card?.contactRestricted);
      const canEdit = Boolean(detail && card && !detail.readOnly && detail.canEdit === true &&
        !card.readOnly && card.canEdit !== false);
      const canCoach = Boolean(canEdit && !restricted && actions?.coach === true);
      const canShot = Boolean(canCoach && wecomCustomerId(currentId) &&
        actions?.uploadScreenshot === true && actions?.confirmScreenshot === true);
      const detailPending = Boolean(currentId && (detailState.loading || detailState.id !== currentId));
      const detailError = currentId && !detailPending && detailState.id === currentId ? detailState.error : '';
      const activeSeed = coachSeed && (!coachSeed.customerId || coachSeed.customerId === currentId) ? coachSeed : null;
      const blockedCustomerName = card ? visTitle(card) : '当前客户';

      return h('section', { className: 'sales-visual cx-shell', 'aria-label': 'AI 军师' },
        h('header', { className: 'cx-topbar' },
          h('div', { className: 'cx-topbar-title' },
            visIcon('sparkles', 17),
            h('h1', null, 'AI 军师')),
          h('div', { className: 'cx-topbar-actions' },
            visButton('历史对话', () => setHistoryOpen(cur => !cur), 'plain', 'history', {
              disabled: Boolean(hostLocked),
              'aria-expanded': historyOpen,
            }),
            visButton('新对话', startNewChat, '', 'plus', { disabled: Boolean(hostLocked) }))),

        hostLocked
          ? h('div', { className: 'cx-body' },
            h('div', { className: 'cx-stream' },
              h('div', { className: 'cx-stream-inner' },
                h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                  h('strong', null, '暂不可使用 AI 军师'),
                  h('p', null, hostLocked)))))
          : !currentId
            ? h(CoachChatPanel, {
              key: 'coach-session:general',
              customerId: null,
              card: null,
              plan: null,
              canShot: false,
              seedTrigger: activeSeed,
              onSeedUsed: () => onConsumeSeed?.(),
              onOpenCustomer,
              onOpenPicker: () => setPickerOpen(true),
              onRemoveCustomer: removeCustomer,
              hydratedConv: hydratedConv && !hydratedConv.conv?.customerId ? hydratedConv : null,
              resetNonce,
              transitionNote,
              onConversationChange: setActiveConversationId,
              onRevoked: code => setHostLocked(v2Messages[code] || '当前会话或权限已变更，暂不可使用 AI 军师。'),
            })
            : currentId && card && canCoach
              ? h(CoachCustomerSession, {
                key: 'coach-session:' + currentId,
                currentId,
                card,
                canShot,
                activeSeed,
                onConsumeSeed,
                onOpenCustomer,
                onOpenPicker: () => setPickerOpen(true),
                onRemoveCustomer: removeCustomer,
                hydratedConv: hydratedConv && hydratedConv.conv?.customerId === currentId ? hydratedConv : null,
                resetNonce,
                transitionNote,
                onConversationChange: setActiveConversationId,
                onSessionRevoked: code => setHostLocked(v2Messages[code] || '登录状态已失效，请刷新页面后重试。'),
              })
              : h('div', { className: 'cx-body' },
                h('div', { className: 'cx-stream' },
                  h('div', { className: 'cx-stream-inner' },
                    detailPending && h('section', { className: 'cx-state-card', role: 'status' },
                      h(ReadStatus, { text: '正在核验客户资料与军师权限…', compact: true })),
                    !detailPending && detailError && h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                      h('strong', null, '读取客户资料失败'),
                      h('p', null, detailError),
                      h('div', { className: 'row' },
                        visButton('重新读取', () => loadCustomerDetail(currentId, detailScopeRef.current?.signal), '', 'refresh'))),
                    !detailPending && !detailError && card && restricted && h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                      h('strong', null, '客户已设勿扰 / 限制联系'),
                      h('p', null, '系统已暂停该客户的 AI 军师话术生成与主动跟进。如需查询通用知识，请手动移除当前客户标签。')),
                    !detailPending && !detailError && card && !restricted && !canCoach && h('section', { className: 'cx-state-card', role: 'status' },
                      h('strong', null, !canEdit ? '同事负责的客户（只读）' : '当前客户暂不可使用 AI 军师'),
                      h('p', null, !canEdit ? '仅负责人本人可对该客户使用 AI 军师。' : '当前会话或权限不支持对该客户生成军师建议。')))),
                h('div', { className: 'cx-dock' },
                  h('div', { className: 'cx-dock-inner' },
                    h('div', { className: 'cx-composer', 'data-disabled': 'true' },
                      h('div', { className: 'cx-composer-top' },
                        h('span', { className: 'cx-cust-chip', 'data-warn': restricted || undefined },
                          h('span', { className: 'cx-cust-main row' },
                            visIcon('user', 13), h('span', { className: 'cut' }, blockedCustomerName)),
                          h('button', {
                            type: 'button',
                            className: 'cx-cust-remove',
                            'aria-label': '移除客户，开始新对话',
                            title: '移除客户（改为仅查知识库新对话）',
                            onClick: removeCustomer,
                          }, visIcon('x', 12))),
                        visButton('换客户', () => setPickerOpen(true), 'txt cx-cust-swap'),
                        card && visButton('打开客户档案', () => onOpenCustomer?.(currentId), 'txt cx-cust-swap', 'arrow-up-right')),
                      h('textarea', {
                        className: 'cx-input',
                        rows: 2,
                        disabled: true,
                        value: '',
                        readOnly: true,
                        'aria-label': '当前客户不可提问',
                        placeholder: detailPending ? '正在核验客户资料…'
                          : restricted ? '该客户已设勿扰，暂停军师提问'
                            : !canEdit ? '同事负责的客户为只读，无法向军师提问'
                              : '当前客户暂不可使用 AI 军师',
                      }),
                      h('div', { className: 'cx-composer-foot' },
                        h('span', null),
                        visButton('发送', undefined, 'primary cx-send-btn', 'arrow-up', { disabled: true })))))),

        h(CoachCustomerPicker, {
          open: pickerOpen,
          currentId,
          hasConversation: Boolean(activeConversationId),
          onSelect: selectCustomer,
          onClear: removeCustomer,
          onClose: () => setPickerOpen(false),
        }),
        h(CoachHistoryDrawer, {
          open: historyOpen,
          currentId,
          activeConversationId,
          onPick: openHistoryConversation,
          onClose: () => setHistoryOpen(false),
          onRevoked: code => setHostLocked(v2Messages[code] || '登录状态已失效，请刷新页面后重试。'),
        }));
    }

    function RedlineModulePage({ qualityId, leads, onCustomer }) {
      const [sub, setSub] = useState(qualityId ? 'quality' : 'redline');
      useEffect(() => { if (qualityId) setSub('quality'); }, [qualityId]);
      const people = new Map((leads || []).flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : []));
      return h('section', { className: 'sales-module-shell', 'aria-label': '红线处置' },
        h('div', { className: 'sales-module-head' },
          h('div', null,
            h('h2', null, '红线处置与合规抽查'),
            caption('处理销售会话命中合规红线的告警，或复核 AI 行为抽查记录。')),
          h('div', { className: 'sales-actions' },
            button('红线告警', { className: sub === 'redline' ? 'sales-button sales-primary' : 'sales-button', 'aria-pressed': sub === 'redline', onClick: () => setSub('redline') }),
            button('行为抽查', { className: sub === 'quality' ? 'sales-button sales-primary' : 'sales-button', 'aria-pressed': sub === 'quality', onClick: () => setSub('quality') }))),
        sub === 'quality'
          ? h(QualityReviews, { key: qualityId || 'all', initialId: qualityId, people })
          : h(RedlineBoard, { onCustomer }));
    }

    function SalesPanel(props) {
      if (props.initialData?.hostBootstrap) {
        return h(HostAccountBootstrap, {
          initial: props.initialData.hostBootstrap,
          onClose: () => window.location.replace(window.location.pathname + window.location.search),
        });
      }
      return h(SalesWorkbench, props);
    }

    function SalesWorkbench({ initialData, onLogout }) {
      const link = teamMode ? new URLSearchParams(window.location.search) : new URLSearchParams();
      const linkedId = link.get('customer') || '';
      const [data, setData] = useState(initialData || null);
      const role = teamMode && data?.person && !['admin', 'manager', 'owner'].includes(data.role ?? data.person.role)
        ? data.person.id : 'manager';
      const manager = role === 'manager';
      const admin = data?.role === 'admin' || Boolean(data?.peopleAdmin);
      const temporarySalesView = data?.viewMode === 'sales';
      const salesAccess = data?.salesAccess !== false;
      const boardAccess = teamMode ? data?.bossBoard === true : manager;
      const [qualityId, setQualityId] = useState(link.get('quality') || '');
      const [navCustomerParams, setNavCustomerParams] = useState(null);
      const [navReportDate, setNavReportDate] = useState('');
      const [coachSeed, setCoachSeed] = useState(null);
      const companySetup = data?.settingsAdmin ?? admin;
      const readOnlyCompany = manager && !companySetup;
      const peopleAdmin = data?.peopleAdmin ?? admin;
      const teamAccounts = companySetup || peopleAdmin;
      const capabilities = normalizeSalesCapabilities(data, { salesAccess, manager });
      const canViewReports = capabilities.viewTeamDaily;
      const canViewRedline = capabilities.qualityReview;

      const settingsSections = [
        salesAccess && teamMode && ['my-followup-location', '我的飞书目录', '我的', 'folder', '你名下客户的跟进档案，存到飞书知识库的哪个目录。'],
        salesAccess && !teamAccounts && ['accounts', '我的账号', '我的', 'user', '你的登录账号和企业微信绑定状态。'],
        companySetup && ['connect', '连接状态', '公司', 'plug', '查看企业微信、同步器和飞书运行状态，点击任一服务进去配置或检测。'],
        (companySetup || readOnlyCompany) && ['business', '客户规则', '公司', 'sliders', '产品、客户分级、客户状态和日报时间怎么算。'],
        (companySetup || readOnlyCompany) && ['ai', 'AI 与跟进档案', '公司', 'sparkle', 'AI 的判断要不要人工确认，客户跟进档案存到飞书哪里。'],
        salesAccess && (companySetup || !admin && data?.salesAccountsReady) && ['knowledge', '销售资料库', '公司', 'book', 'AI 写回复时参考的产品和话术资料。'],
        companySetup && ['notify', '通知设置', '公司', 'message', '设置通知通道、播报群和提醒时间。'],
        teamAccounts && ['accounts', '销售账号', '团队', 'users', '查看团队登录方式和账号状态。'],
        canViewRedline && ['quality', '行为抽查', '团队', 'shield', 'AI 抽查销售回复里的问题，你确认后才算数。'],
        teamMode && canViewRedline && data?.person && ['redline', '红线处置', '团队', 'shield', '销售会话命中红线规则的告警，确认违规、标记整改或误报忽略。'],
      ].filter(Boolean);
      const sectionAlias = { followup: 'ai', people: 'accounts', status: 'connect' };

      const tabHash = { workbench: '#sales-mine', coach: '#sales-coach', master: '#sales-feishu-master', reports: '#sales-reports', redline: '#sales-redline' };
      function linkedTab(hash) {
        if (hash === tabHash.coach) return 'coach';
        if (hash === tabHash.redline) return canViewRedline ? 'redline' : 'workbench';
        if (hash === tabHash.master) return 'master';
        // 独立成交管理页已退役：旧 #sales-deals 与无权日报链接统一落到客户档案（成交在客户卡内单点登记）
        if (hash === '#sales-deals') return 'workbench';
        if (['#sales-daily', tabHash.reports, '#sales-team'].includes(hash)) return canViewReports ? 'reports' : 'workbench';
        if (hash === tabHash.workbench || hash === '#sales-archive' || hash === '#sales-workspace') return 'workbench';
      }
      const initialState = () => {
        const linked = linkedSettingsSection();
        if (linked !== null) return { tab: 'workbench', settingsOpen: true, section: linked };
        if (qualityId && canViewRedline) return { tab: 'redline', settingsOpen: false, section: '' };
        if (!salesAccess || link.get('setup') === '1' || link.get('sales-entry') === 'setup') return { tab: 'workbench', settingsOpen: true, section: '' };
        return { tab: linkedTab(window.location.hash) || 'workbench', settingsOpen: false, section: '' };
      };
      const init = initialState();
      const [route, setRoute] = useState(init.tab);
      const tab = route === 'reports' && !canViewReports ? 'workbench' : route === 'redline' && !canViewRedline ? 'workbench' : route;
      const [settingsOpen, setSettingsOpen] = useState(init.settingsOpen);
      const [settingsSection, setSettingsSection] = useState(init.section);
      const [hostSubmenuActive, setHostSubmenuActive] = useState(false);
      const hostGenerationRef = useRef(0);
      const seenLogoutIds = useRef(new Set());
      const activeModule = settingsOpen ? 'settings' : tab === 'coach' ? 'coach' : tab === 'reports' || tab === 'master' ? 'reports' : tab === 'redline' ? 'redline' : 'customers';
      const [setupError, setSetupError] = useState('');
      const [theme, setTheme] = useState(() => {
        try {
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('dsh_sales_theme_v2') : '';
          return ['light', 'dark'].includes(saved) ? saved : 'light';
        } catch { return 'light'; }
      });
      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'light' ? 'dark' : 'light';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_sales_theme_v2', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme;
      const themeLabel = theme === 'light' ? '浅色精密' : '深色炭黑';

      const [wecomAccount, setWecomAccount] = useState('');
      const [wecomAccounts, setWecomAccounts] = useState([]);
      const [selectedCustomerId, setSelectedCustomerId] = useState(linkedId);
      const quickShotPicker = useRef(null);
      // Persist in the current panel only. Switching accounts or sales views
      // must discard all drafts, including in-memory attachments.
      const panelDrafts = useRef(null);
      const draftOwner = teamMode && data?.person && salesAccess && !data.boardOnly
        ? JSON.stringify([data.person.id,data.person.tenantId,data.role,data.viewMode]) : null;
      if (!draftOwner) panelDrafts.current = null;
      else if (draftOwner !== panelDrafts.current?.owner) panelDrafts.current = {
        owner:draftOwner, notes:new Map(), shots:new Map(), media:new Map(),
      };
      const [cmdkOpen, setCmdkOpen] = useState(false);
      const [cmdkQuery, setCmdkQuery] = useState('');
      const [cmdkIdx, setCmdkIdx] = useState(0);
      const [crmRevision, setCrmRevision] = useState(0);
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);

      const showSelfOnboarding = teamMode && tab === 'onboarding';
      const [enteredFor, setEnteredFor] = useState(null);
      const entered = Boolean(enteredFor && enteredFor === data?.person?.id);
      const onboarding = useOnboarding(salesAccess && teamMode && Boolean(data?.person) && !temporarySalesView &&
        (!manager || showSelfOnboarding || entered), data?.person?.id);
      const onboardingPending = salesAccess && !manager && teamMode && !temporarySalesView && !onboarding.complete && onboarding.steps?.length !== 0 &&
        !(entered && onboarding.canEnterWorkbench) &&
        data?.wecomBindingStatus !== 'verified' && !onboarding.steps?.some(step => step.id === 'wecom' && step.status === 'verified');

      const go = next => {
        setRoute(next);
        setSettingsOpen(false);
        setFeedback(null);
        const hash = tabHash[next] || tabHash.workbench;
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };
      const selectSection = section => {
        setSettingsSection(section);
        const hash = '#sales-settings' + (section ? '?section=' + encodeURIComponent(section) : '');
        window.history.replaceState(null, '', hash);
      };
      const showSettings = section => {
        setSettingsOpen(true);
        selectSection(section || '');
      };
      const closeSettings = () => {
        setSettingsOpen(false);
        const hash = tabHash[tab] || tabHash.workbench;
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };

      function exitSelfOnboarding() {
        if (onboarding.canEnterWorkbench) setEnteredFor(data.person.id);
        onboarding.enter();
        const target = new URL(window.location.href);
        target.searchParams.delete('connect');
        window.history.replaceState(null, '', target.pathname + target.search + target.hash);
        go('workbench');
      }

      const standaloneTeamWeb = teamMode && (() => { try { return window.top === window; } catch { return true; } })();
      const openStandaloneBoard = () => {
        try {
          if (window.top && window.top !== window && window.top.location.origin === window.location.origin) {
            window.top.location.hash = '#boss-board';
            return true;
          }
        } catch {}
        if (teamMode) { window.location.assign('/boss-board'); return true; }
        return false;
      };

      useEffect(() => {
        if (!boardAccess) return;
        if (window.location.hash === '#sales-boss-board' || (!salesAccess && !qualityId && linkedSettingsSection() === null)) {
          openStandaloneBoard();
        }
      }, [boardAccess, salesAccess, qualityId]);

      const handleLogout = () => {
        v2ResetSession();
        if (teamMode && typeof window !== 'undefined' && window.parent && window.parent !== window && hostGenerationRef.current > 0) {
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('out-' + Date.now());
          seenLogoutIds.current.add(requestId);
          try {
            window.parent.postMessage({
              version: SALES_NAV_VERSION,
              type: 'SALES_LOGOUT',
              requestId,
              generation: hostGenerationRef.current,
            }, window.location.origin);
          } catch {}
        }
        onLogout?.();
      };

      const navigateModule = (module, rawParams = undefined) => {
        if (!SALES_NAV_MODULES.includes(module)) {
          return { ok: false, reason: 'invalid', module: activeModule };
        }
        const validated = validateSalesNavParams(module, rawParams);
        if (!validated.ok) {
          return { ok: false, reason: 'invalid', module: activeModule };
        }
        if (!canAccessSalesModule(module, { salesAccess, boardOnly: Boolean(data?.boardOnly), capabilities })) {
          return { ok: false, reason: 'forbidden', module: activeModule };
        }
        const params = validated.params;
        if (module === 'settings') {
          showSettings(params.section || '');
          return { ok: true, module: 'settings' };
        }
        setSettingsOpen(false);
        setFeedback(null);
        if (module === 'coach') {
          if (params.customerId) setSelectedCustomerId(params.customerId);
          go('coach');
          return { ok: true, module: 'coach' };
        }
        if (module === 'customers') {
          if (params.customerId) setSelectedCustomerId(params.customerId);
          if (params.planBucket || params.scope) {
            setNavCustomerParams({
              ...(params.planBucket && { planBucket: params.planBucket }),
              ...(params.scope && { scope: params.scope }),
              nonce: Date.now() + ':' + Math.random().toString(36).slice(2, 7),
            });
          }
          go('workbench');
          return { ok: true, module: 'customers' };
        }
        if (module === 'reports') {
          if (params.date) setNavReportDate(params.date);
          go('reports');
          return { ok: true, module: 'reports' };
        }
        if (module === 'redline') {
          if (params.qualityId) setQualityId(params.qualityId);
          go('redline');
          return { ok: true, module: 'redline' };
        }
        return { ok: false, reason: 'invalid', module: activeModule };
      };

      const navStateLatest = useRef(null);
      navStateLatest.current = { activeModule, capabilities, salesAccess, navigateModule, handleLogout };
      const handshakeReadyRef = useRef(false);

      // postMessage V1 双向导航桥（仅当嵌入同源 Harness iframe 时激活；超时自动保留 5 模块兜底栏）
      useEffect(() => {
        if (!teamMode || typeof window === 'undefined' || !window.parent || window.parent === window) return;
        const origin = window.location.origin;
        const post = payload => {
          try { window.parent.postMessage({ version: SALES_NAV_VERSION, ...payload }, origin); } catch {}
        };
        let acked = false;
        const timeout = setTimeout(() => { if (!acked) setHostSubmenuActive(false); }, 600);
        const onMessage = event => {
          if (event.origin !== origin || event.source !== window.parent) return;
          const msg = event.data;
          if (!validateSalesNavEnvelope(msg)) return;
          if (msg.type === 'SALES_HOST_ACK') {
            if (msg.generation < hostGenerationRef.current) return;
            acked = true;
            clearTimeout(timeout);
            hostGenerationRef.current = msg.generation;
            setHostSubmenuActive(msg.submenuAvailable === true);
            // P1-06: ACK 到达后立即补发当前最新权限快照，关闭「ACK 到达前角色已降级」的时序缺口
            const latest = navStateLatest.current;
            if (latest) {
              post({
                type: 'SALES_STATE_SYNC',
                generation: msg.generation,
                module: latest.activeModule,
                capabilities: latest.capabilities,
                salesAccess: latest.salesAccess,
              });
            }
            return;
          }
          if (msg.type === 'SALES_NAVIGATE') {
            if (msg.generation < hostGenerationRef.current) return;
            hostGenerationRef.current = msg.generation;
            const current = navStateLatest.current;
            const res = current.navigateModule(msg.module, msg.params);
            post({
              type: 'SALES_NAVIGATED',
              requestId: msg.requestId,
              generation: msg.generation,
              ok: res.ok,
              module: res.module,
              ...(res.reason && { reason: res.reason }),
            });
            return;
          }
          if (msg.type === 'SALES_LOGOUT') {
            if (hostGenerationRef.current > 0 && msg.generation !== hostGenerationRef.current) return;
            if (seenLogoutIds.current.has(msg.requestId)) return;
            seenLogoutIds.current.add(msg.requestId);
            v2ResetSession();
            onLogout?.();
          }
        };
        window.addEventListener('message', onMessage);
        const snap = navStateLatest.current;
        handshakeReadyRef.current = true;
        post({
          type: 'SALES_READY',
          generation: hostGenerationRef.current,
          module: snap.activeModule,
          capabilities: snap.capabilities,
          salesAccess: snap.salesAccess,
        });
        return () => {
          clearTimeout(timeout);
          window.removeEventListener('message', onMessage);
        };
      }, []);

      useEffect(() => {
        if (!handshakeReadyRef.current || hostGenerationRef.current <= 0 || !teamMode || typeof window === 'undefined' || !window.parent || window.parent === window) return;
        try {
          window.parent.postMessage({
            version: SALES_NAV_VERSION,
            type: 'SALES_STATE_SYNC',
            generation: hostGenerationRef.current,
            module: activeModule,
            capabilities,
            salesAccess,
          }, window.location.origin);
        } catch {}
      }, [activeModule, salesAccess, capabilities.viewTeamDaily, capabilities.viewTeamDealDetails, capabilities.backfillAllDaily, capabilities.qualityReview]);

      useEffect(() => {
        const onHash = () => {
          const next = linkedTab(window.location.hash);
          if (next) { setSettingsOpen(false); setRoute(next); }
          else if (linkedSettingsSection() !== null) { setSettingsSection(linkedSettingsSection()); setSettingsOpen(true); }
          else if (window.location.hash === '#sales-boss-board' && boardAccess) { openStandaloneBoard(); }
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, [canViewReports, canViewRedline, boardAccess]);

      useEffect(() => {
        try {
          if (typeof document !== 'undefined' && document.documentElement) {
            document.documentElement.style.colorScheme = theme;
          }
        } catch {}
      }, [theme]);

      // 全局 Ctrl+K / Cmd+K 快捷命令面板
      useEffect(() => {
        const onKeyDown = event => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
            if (!event.shiftKey && document.querySelector('.sales-visual .search input')) return;
            event.preventDefault();
            setCmdkQuery('');
            setCmdkIdx(0);
            setCmdkOpen(v => !v);
          }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, []);

      const leads = (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);

      // P1-06: 角色或视角变更时彻底清空全部旧管理/质检能力字段，绝不让响应省略的假值字段继承旧特权
      function mergeSessionData(current, result, extra = {}) {
        const roleChanged = (result.role !== undefined && result.role !== current?.role) ||
          (result.viewMode !== undefined && result.viewMode !== current?.viewMode);
        const base = current ? { ...current } : {};
        if (roleChanged) {
          delete base.capabilities;
          delete base.peopleAdmin;
          delete base.qualityReview;
          delete base.isAdmin;
          delete base.isManager;
          delete base.dailyAdmin;
          delete base.canManageTeam;
          delete base.admin;
        }
        return {
          ...base,
          ...result,
          capabilities: result.capabilities !== undefined ? result.capabilities : (roleChanged ? undefined : base.capabilities),
          ...extra,
        };
      }

      async function refresh() {
        const result = await getLead();
        setData(current => mergeSessionData(current, result, { bootstrap: false }));
        setCrmRevision(v => v + 1);
      }
      async function switchViewMode() {
        setBusy(true);
        setFeedback(null);
        v2ResetSession();
        try {
          await salesApi('view-mode', { mode: data.viewMode === 'sales' ? 'admin' : 'sales' });
          window.location.reload();
        } catch (error) {
          setFeedback({ text: error.message, error: true });
          setBusy(false);
        }
      }
      async function checkSetupComplete() {
        if (!admin) return;
        try {
          const session = await salesApi('session-info');
          setSetupError('');
          setData(current => mergeSessionData(current, {
            setupComplete: session.setupComplete,
            ...(session.role !== undefined && { role: session.role }),
            ...(session.viewMode !== undefined && { viewMode: session.viewMode }),
            ...(session.capabilities !== undefined && { capabilities: session.capabilities }),
            ...(session.peopleAdmin !== undefined && { peopleAdmin: session.peopleAdmin }),
            ...(session.qualityReview !== undefined && { qualityReview: session.qualityReview }),
          }));
        } catch (failure) { setSetupError(failure.message); }
      }

      const needsCustomers = tab === 'reports' || tab === 'master' || (settingsOpen && ['accounts', 'people'].includes(settingsSection) && admin) || !teamMode;
      useEffect(() => {
        if (!teamMode || !salesAccess || !needsCustomers || !data?.bootstrap || onboardingPending) return;
        let active = true;
        getLead().then(result => {
          if (active) setData(current => mergeSessionData(current, result, { bootstrap: false }));
        }, error => { if (active) setFeedback({ text: error.message, error: true }); });
        return () => { active = false; };
      }, [salesAccess, needsCustomers, data?.bootstrap, onboardingPending]);

      async function chatSync() {
        if (busy) return;
        setBusy(true);
        setFeedback({ text: '正在刷新…' });
        try {
          await refresh();
          setFeedback(null);
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

      if (onboardingPending || showSelfOnboarding) {
        return h('div', { className: 'sales-native', 'data-theme': themeAttr }, h('style', null, styles),
          onboarding.steps?.length ? h(OnboardingSteps, {
            steps: onboarding.steps, name: data.person.name,
            onClose: handleLogout, onRetry: onboarding.retry,
            canEnterWorkbench: onboarding.canEnterWorkbench,
            onBack: showSelfOnboarding ? exitSelfOnboarding : undefined, stateError: onboarding.error,
            onEnter: showSelfOnboarding || onboarding.canEnterWorkbench ? exitSelfOnboarding : onboarding.review ? onboarding.enter : undefined,
          })
            : h('section', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
              h('div', { className: 'sales-onboarding-inner' },
                caption(onboarding.error || '正在读取员工开通状态…', { role: onboarding.error ? 'alert' : 'status' }),
                onboarding.error && button('重试', { onClick: onboarding.retry }),
                showSelfOnboarding && quietButton('返回工作台', { onClick: exitSelfOnboarding }),
                quietButton('退出登录', { onClick: handleLogout }))));
      }

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterName = data?.customerMaster?.aiTableOnly ? '客户跟进总表' : '飞书客户主表';
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const onMaster = salesAccess && masterCustomers ? () => go('master') : null;
      const onReports = salesAccess && canViewReports ? () => go('reports') : null;
      const onCustomer = id => { setSelectedCustomerId(id); go('workbench'); };
      const useV2Workbench = Boolean(salesAccess && teamMode && data?.person && !data?.boardOnly);

      const renderSettingsModal = () => {
        if (!settingsOpen) return null;
        const readOnly = content => companySetup ? content : h('fieldset', { className: 'sales-readonly', disabled: true },
          h('p', { className: 'sales-readonly-note' }, '这里只有超级管理员能改，你只能看。'), content);
        const renderSection = section => {
          return section === 'status' ? (companySetup ? h(StatusBlock) : null)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? readOnly(h(BusinessProfileSettings))
            : section === 'redline' ? h(RedlineBoard, { onCustomer(id) { setSelectedCustomerId(id); go('workbench'); } })
            : section === 'quality' ? h(QualityReviews, { initialId: qualityId, people: new Map(leads.flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : [])) })
            : section === 'accounts' ? h('div', { className: 'sales-set-stack' },
              companySetup && h(TeamLoginSettings, { onCompanyLogin: () => selectSection('feishu') }),
              companySetup && h(WecomAccountsManager),
              peopleAdmin && h(PeoplePanel, { currentPersonId: data?.person?.id, onChanged: chatSync }),
              companySetup && h(ViewAuditPanel),
              !companySetup && salesAccess && h(OwnSalesAccount, { data }))
            : section === 'knowledge' ? h(SalesKnowledgePanel)
            : section === 'ai' ? h('div', { className: 'sales-set-stack' }, readOnly(h(AiShadowSettings)), companySetup && h(FollowupSettings))
            : null;
        };
        const section = sectionAlias[settingsSection] || settingsSection || '';
        return h(Modal, { title: '设置', variant: 'settings', onClose: closeSettings },
          setupError && caption(setupError, { role: 'alert' }),
          h(SetupWizard, {
            initial: companySetup ? data?.setup : null, admin: companySetup, section, sections: settingsSections,
            onSelect: selectSection, renderSection,
            onClose: closeSettings, onLogout: teamMode ? handleLogout : null, onSetupChanged: checkSetupComplete,
          }));
      };

      // 命令面板候选列表
      const cmdkActions = [
        salesAccess && useV2Workbench && { key: 'act:coach', label: '切到 AI 军师', tag: '页面', run: () => go('coach') },
        { key: 'act:wb', label: '切到客户档案', tag: '页面', run: () => go('workbench') },
        onMaster && { key: 'act:master', label: '切到' + masterName, tag: '页面', run: onMaster },
        onReports && { key: 'act:rep', label: '切到团队日报', tag: '页面', run: onReports },
        useV2Workbench && quickShotPicker?.current && { key: 'act:shot', label: '给当前客户上传聊天截图', tag: '动作', run: () => quickShotPicker.current?.click() },
        canViewRedline && { key: 'act:red', label: '打开红线风险处置', tag: '合规', run: () => go('redline') },
        { key: 'act:set', label: '打开账号与设置', tag: '设置', run: () => showSettings('') },
        { key: 'act:thm', label: '切换主题（当前：' + themeLabel + '）', tag: '外观', run: cycleTheme },
      ].filter(Boolean);
      const qLower = cmdkQuery.trim().toLowerCase();
      const cmdkCustomers = qLower ? leads.filter(c => String(c.name || '').toLowerCase().includes(qLower)).slice(0, 6) : [];
      const cmdkFiltered = qLower ? cmdkActions.filter(a => a.label.toLowerCase().includes(qLower)) : cmdkActions;

      const page = (() => {
        if (!salesAccess) {
          return h('section', { className: 'sales-soft-card' },
            h('strong', null, '当前账号为管理/只读视角'),
            caption('点击右上角「设置」或前往「老板看板」查看全公司数据。'));
        }
        if (tab === 'coach' && useV2Workbench) {
          return h(CoachModuleHost, {
            selectedId: selectedCustomerId,
            onSelectCustomer: setSelectedCustomerId,
            onOpenCustomer: onCustomer,
            coachSeed,
            onConsumeSeed: () => setCoachSeed(null),
          });
        }
        if (tab === 'redline' && canViewRedline) {
          return h(RedlineModulePage, { qualityId, leads, onCustomer });
        }
        if (tab === 'master') {
          if (data?.bootstrap) return h(ReadStatus, { text: '正在读取客户列表…', error: feedback?.error && feedback.text, retry: chatSync });
          return h(CustomerMaster, { role, customers: masterCustomers || [], initialId: selectedCustomerId,
            configured: masterConfigured, masterName, onCustomer, onBack: () => go('workbench') });
        }
        if (tab === 'reports' && canViewReports) {
          return h(DailyDashboard, { role, leads, masterName, onMaster, onCustomer,
            initialDate: navReportDate,
            canUploadDaily: data?.person?.capabilities?.uploadDaily,
            canBackfillAllDaily: capabilities.backfillAllDaily,
            canViewDealDetails: capabilities.viewTeamDealDetails,
            timezone: data?.businessTimezone,
            onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'accounts' : section),
          });
        }
        if (useV2Workbench) {
          return h(CrmTodoBoard, {
            key: draftOwner, drafts:panelDrafts.current,
            revision: crmRevision,
            wecomAccount,
            externalSelectedId: selectedCustomerId,
            navParams: navCustomerParams,
            onSelectCustomer: setSelectedCustomerId,
            onSyncAccounts: setWecomAccounts,
            onArchiveSettings: () => showSettings('my-followup-location'),
            quickShotPicker,
            tools: { theme, account: wecomAccount, accounts: wecomAccounts, personId: data?.person?.id, personName:data?.person?.name,
              temporary: temporarySalesView ? data.person.name + ' · 销售视角' : null,
              onAccount: setWecomAccount, onTheme: cycleTheme,
              onSettings: () => showSettings(''), onAccounts: () => showSettings('accounts'), onRefresh: () => void chatSync(), busy,
              onCommand: () => { setCmdkQuery(''); setCmdkIdx(0); setCmdkOpen(true); },
              onAdmin: standaloneTeamWeb && boardAccess ? () => window.location.assign('/boss-board') : null,
              onQuality: teamMode && canViewRedline && data?.person ? () => go('redline') : null,
              switchView: data?.viewMode ? () => void switchViewMode() : null, viewMode: data?.viewMode,
              onOpenCoach: (cid, question) => {
                if (cid) setSelectedCustomerId(cid);
                if (typeof question === 'string' && question.trim()) {
                  setCoachSeed({ id: Date.now() + ':' + Math.random().toString(36).slice(2, 6), customerId: cid || '', question: question.trim() });
                } else {
                  setCoachSeed(null);
                }
                go('coach');
              },
              onReports, onMaster, masterName,
            },
          });
        }
        return h('section', { className: 'sales-soft-card' },
          leads.length > 0
            ? h('ul', { className: 'sales-items' }, ...leads.map(item => h(CustomerRow, { key: item.id, item, manager, selected: item.id === selectedCustomerId, onOpen: setSelectedCustomerId })))
            : h('p', { className: 'sales-empty' }, data ? '暂无客户记录。' : '正在读取客户…'));
      })();


      const fallbackModules = [
        salesAccess && !data?.boardOnly && ['coach', 'AI 军师', 'sparkle'],
        salesAccess && !data?.boardOnly && ['customers', '客户档案', 'users'],
        salesAccess && canViewReports && ['reports', '团队日报', 'calendar'],
        canViewRedline && ['redline', '红线处置', 'shield'],
        ['settings', '账号与设置', 'sliders'],
      ].filter(Boolean);

      return h('div', { className: 'sales-native', 'data-theme': themeAttr }, h('style', null, styles + visualWorkbenchStyles + visualConversationStyles + coachStyles + progressStyles),
        h('div', { className: 'sales-page', 'data-followups': useV2Workbench && (tab === 'workbench' || tab === 'coach') || undefined },
          // V3.1 轻量 5 模块兜底栏：仅在未接入 Harness 路线 1 侧栏或握手超时时显示；接入后右侧零冗余顶栏
          !hostSubmenuActive && h('header', { className: 'sales-fallback-bar', 'aria-label': '销售功能导航' },
            h('nav', { className: 'sales-fallback-nav', 'aria-label': '销售工作台模块' },
              ...fallbackModules.map(([modId, modLabel, modIcon]) => h('button', {
                key: modId, type: 'button', className: 'sales-fallback-item',
                'aria-current': activeModule === modId ? 'page' : undefined,
                onClick: () => navigateModule(modId),
              }, glyph(modIcon, 13), modLabel))),
            h('div', { className: 'sales-fallback-tools' },
              temporarySalesView && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, data.person.name + ' · 销售视角'),
              h('button', {
                type: 'button', className: 'sales-cmd-btn',
                title: '快捷命令面板 (Ctrl+K)',
                onClick: () => { setCmdkQuery(''); setCmdkOpen(true); },
              }, glyph('search', 13), h('span', { className: 'sales-kbd' }, 'Ctrl K')),
              standaloneTeamWeb && boardAccess && h('button', {
                type: 'button', className: 'sales-cmd-btn',
                onClick: () => window.location.assign('/boss-board'),
              }, '老板看板', glyph('arrowUpRight', 12)),
              data?.viewMode && h('button', {
                type: 'button', className: 'sales-cmd-btn', disabled: busy,
                onClick: () => void switchViewMode(),
              }, data.viewMode === 'sales' ? '返回管理员' : '销售视角'),
              h('button', {
                type: 'button', className: 'sales-cmd-btn', 'data-icon-only': 'true',
                'aria-label': theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
                title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
                onClick: cycleTheme,
              }, glyph(theme === 'light' ? 'moon' : 'sun', 13)),
              h('button', {
                type: 'button', className: 'sales-cmd-btn', 'data-icon-only': 'true', disabled: busy || !data,
                'aria-label': '刷新数据', title: '刷新数据',
                onClick: () => void chatSync(),
              }, glyph('refresh', 13)),
              data?.boardOnly && h('a', { className: 'sales-cmd-btn', href: '/sales/team?bind=1' }, '绑定企微'))),

          // 宽侧栏接管导航时仍保留独立的视角切换与刷新微条（仅当账号具备视角切换能力时渲染，防管理员切到销售视角后回不去）
          hostSubmenuActive && data?.viewMode && h('div', { className: 'sales-view-switch-bar', role: 'region', 'aria-label': '工作台视角切换' },
            h('span', { className: 'sales-pill', 'data-tone': temporarySalesView ? 'orange' : 'blue' },
              temporarySalesView ? (data.person?.name || '当前账号') + ' · 销售视角' : '管理员视角'),
            h('button', {
              type: 'button', className: 'sales-cmd-btn', disabled: busy,
              onClick: () => void switchViewMode(),
            }, data.viewMode === 'sales' ? '返回管理员' : '销售视角')),

          data?.upgradeMessage && h('p', { className: 'sales-banner', role: 'status' }, data.upgradeMessage),
          feedback && !settingsOpen && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          page),

        // Overlay 1: Floating Liquid-Glass Settings Center (renders OVER live blurred workbench!)
        renderSettingsModal(),

        // Overlay 2: Ctrl+K Quick Command Palette
        cmdkOpen && (() => {
          const allItems = [
            ...cmdkCustomers.map(c => ({ key: 'c:' + c.id, label: c.name, tag: '打开客户', tone: 'blue', run: () => { setSelectedCustomerId(c.id); go('workbench'); } })),
            ...cmdkFiltered.map(act => ({ key: act.key, label: act.label, tag: act.tag, tone: '', run: act.run })),
          ];
          const safeIdx = allItems.length ? Math.min(cmdkIdx, allItems.length - 1) : 0;
          return h(Modal, { title: '快捷命令', variant: 'cmdk', onClose: () => setCmdkOpen(false) },
            h('label', { className: 'sales-search-field' },
              glyph('search', 14),
              h('input', {
                type: 'search', autoFocus: true, value: cmdkQuery,
                placeholder: '搜索客户姓名、或执行快捷命令…',
                onChange: event => { setCmdkQuery(event.target.value); setCmdkIdx(0); },
                onKeyDown: event => {
                  if (!allItems.length) return;
                  if (event.key === 'ArrowDown') { event.preventDefault(); setCmdkIdx(i => (i + 1) % allItems.length); }
                  else if (event.key === 'ArrowUp') { event.preventDefault(); setCmdkIdx(i => (i - 1 + allItems.length) % allItems.length); }
                  else if (event.key === 'Enter') { event.preventDefault(); const pick = allItems[safeIdx]; if (pick) { setCmdkOpen(false); pick.run(); } }
                },
              })),
            h('ul', { className: 'sales-cmdk-list' },
              ...allItems.map((item, idx) => h('li', { key: item.key }, h('button', {
                type: 'button', className: 'sales-cmdk-item', 'data-active': idx === safeIdx ? 'true' : undefined,
                onMouseEnter: () => setCmdkIdx(idx),
                onClick: () => { setCmdkOpen(false); item.run(); },
              }, h('span', null, item.label), h('span', { className: 'sales-pill', 'data-tone': item.tone || undefined }, item.tag))))),
            h('div', { className: 'sales-cmdk-foot' },
              h('span', null, h('span', { className: 'sales-kbd' }, '↑↓'), ' 选择'),
              h('span', null, h('span', { className: 'sales-kbd' }, 'Enter'), ' 打开'),
              h('span', null, h('span', { className: 'sales-kbd' }, 'Esc'), ' 关闭')));
        })());
    }
    function StatusBlock() {
      const [status, setStatus] = useState(null);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      async function load(signal) {
        const next = await salesApi('connection-status', null, signal);
        if (signal?.aborted) return;
        if (!next?.wecom && !next?.feishu && !next?.sync) throw new Error('暂未取得服务状态，请重试。');
        setStatus(next);
      }
      useEffect(() => {
        const controller = new AbortController();
        load(controller.signal).catch(failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, []);
      async function refresh(connect) {
        setBusy(connect ? 'connect' : 'refresh');
        setError('');
        setMessage('');
        try {
          if (connect) {
            const sync = await salesApi('connection-status', { action: 'connect' });
            setMessage(sync.errorCode ? '同步未完成，请检查企业微信的连接状态。' : sync.running
              ? '客户同步器已连接。' : sync.reason || '同步器尚未启动，请检查企业微信配置。');
          }
          await load();
        } catch (failure) { setStatus(null); setError(failure.message); }
        finally { setBusy(''); }
      }
      const { wecom, sync, feishu } = status || {};
      const statusRow = (label, detail, tone) => h('div', { className: 'sales-nset-row' },
        h('div', { className: 'sales-nset-meta' },
          h('span', { className: 'sales-nset-label' }, label),
          h('p', { className: 'sales-nset-sub' }, detail)),
        h('div', { className: 'sales-nset-ctrl' },
          h('span', { className: 'sales-nset-status', 'data-tone': tone },
            h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
            tone === 'green' ? '正常' : tone === 'orange' ? '异常' : status || error ? '未取得' : '读取中')));
      const kvRow = (label, value) => h('div', { className: 'sales-nset-row' },
        h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, label)),
        h('div', { className: 'sales-nset-ctrl' }, h('span', { className: 'sales-nset-val' }, value)));
      const wecomOk = Boolean(wecom?.token && wecom?.permission);
      const syncOk = Boolean(sync?.running);
      const feishuOk = Boolean(feishu && !feishu.failed);
      return h('div', { className: 'sales-set-stack' },
        h('section', { className: 'sales-nset-section', 'aria-label': '服务状态' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, '核心服务运行状态'),
            h('div', { className: 'sales-nset-ctrl' },
              button(busy === 'connect' ? '连接中…' : '一键连接', { disabled: Boolean(busy) || !status, onClick: () => void refresh(true) }),
              quietButton(busy === 'refresh' ? '刷新中…' : '刷新状态', { disabled: Boolean(busy), onClick: () => void refresh(false) }))),
          busy && h(ReadStatus,{text:busy==='connect' ? '正在连接服务…' : '正在刷新服务状态…',compact:true}),
          statusRow('企业微信', !wecom ? (status || error ? '未返回这项状态' : '等待读取') : wecomOk
            ? '令牌有效 · 已开通客户联系权限 · ' + wecom.members + ' 名成员' : wecom.message || '未连通',
            !wecom ? '' : wecomOk ? 'green' : 'orange'),
          statusRow('同步器', !sync ? (status || error ? '未返回这项状态' : '等待读取') : syncOk ? (sync.pid ? '运行中 · PID ' + sync.pid : '运行中') +
            (sync.lastPoll ? ' · 最近同步 ' + when(sync.lastPoll) : Number.isInteger(sync.seen) ? ' · 存量 ' + sync.seen + ' 位' : '') : '未运行',
            !sync ? '' : syncOk ? 'green' : 'orange'),
          statusRow('飞书', !feishu ? (status || error ? '未返回这项状态' : '等待读取') : feishu.synced + ' 已同步 / ' + feishu.leads + ' 位客户' +
            (feishu.incremental ? ' · 2 分钟增量同步中' : '') +
            (feishu.failed ? ' · ' + feishu.failed + ' 条异常' : ''),
            !feishu ? '' : feishuOk ? 'green' : 'orange'),
          status && h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '连接明细'),
            h('div', { className: 'sales-nset-disclosure-body' },
              wecom?.corpId && kvRow('企业 ID', wecom.corpId),
              wecom?.ip && kvRow('出口 IP', wecom.ip),
              sync?.baselineDone !== undefined && kvRow('同步基线', sync.baselineDone ? '已建立' : '未建立'),
              Number.isInteger(sync?.pending) && kvRow('待重试客户', sync.pending + ' 位'),
              (sync?.lastScan || sync?.lastPoll) && kvRow('最近扫描', sync.lastScan || when(sync.lastPoll)),
              feishu?.lastWrite && kvRow('最近写入飞书', when(feishu.lastWrite)))),
          error && h('p', { className: 'sales-nset-hint', role: 'alert' }, error),
          message && h('p', { className: 'sales-nset-hint', role: 'status' }, message)),
        status && h('details', { className: 'sales-nset-disclosure', 'aria-label': '同步明细', style: { marginTop: '8px' } },
          h('summary', null, '同步与通知明细'),
          h('div', { className: 'sales-nset-disclosure-body' },
            h(NotificationLedger, { notifications: status.notifications, newFriendGroup: status.newFriendGroup,
              denied: sync?.noContactPermission, analysisCalls: status.analysisCalls, feishu, intake: status.intake }))));
    }

    const SALES_SIDEBAR_NAV_KEY = Symbol.for('dsh-sales-inbox.sidebar-nav');
    const SALES_SIDEBAR_HOST_KEY = Symbol.for('dsh-sales-inbox.sidebar-host-active');
    const SALES_SIDEBAR_PENDING_KEY = Symbol.for('dsh-sales-inbox.sidebar-pending');

    function TeamSalesPanel() {
      const parseRoute = () => {
        const raw = window.location.hash || '';
        const qIndex = raw.indexOf('?');
        const baseHash = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
        const hashQuery = qIndex >= 0 ? new URLSearchParams(raw.slice(qIndex + 1)) : new URLSearchParams();
        const searchQuery = new URLSearchParams(window.location.search);
        const params = new URLSearchParams({ desktop: '1' });
        if (searchQuery.get('sales-entry') === 'setup') params.set('setup', '1');
        for (const key of ['customer', 'quality', 'bind', 'setup']) {
          const value = hashQuery.get(key) || searchQuery.get(key);
          if (value) params.set(key, value);
        }
        const normalizedBase = ['#sales', '#sales-archive', '#sales-workspace', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)
          ? '#sales-mine' : baseHash;
        const hash = salesSettingsHash(raw) || (normalizedBase === '#sales-mine' ? '' : (reportHashes.includes(normalizedBase) ? normalizedBase : ''));
        return '/sales/team?' + params.toString() + hash;
      };
      const [src, setSrc] = useState(parseRoute);
      const docSrc = src.split('#')[0];
      const [mode, setMode] = useState('team');
      const iframeRef = useRef(null);
      const generationRef = useRef(0);
      const navStateRef = useRef({
        activeModule: 'customers',
        salesAccess: true,
        capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false },
        badges: {},
      });
      const pendingNavRef = useRef(null);
      const inFlightNavRef = useRef(null);
      const navTimeoutRef = useRef(null);
      const iframeReadyRef = useRef(false);
      const loggedOutRef = useRef(false);
      const seenLogoutRef = useRef(new Set());

      useEffect(() => {
        generationRef.current += 1;
        const origin = window.location.origin;
        iframeReadyRef.current = false;
        // P0-02: 切 docSrc 时不提前清除 loggedOutRef，必须等新 iframe 文档实际触发 onLoad 才解除登出锁，彻底封死文档切换窗口
        const clearNavTimer = () => {
          if (navTimeoutRef.current) {
            clearTimeout(navTimeoutRef.current);
            navTimeoutRef.current = null;
          }
        };
        const resetSessionState = () => {
          // P0-02: 登出立即置已登出标记并递增宿主代次，彻底作废旧代次/零代次/缺失代次迟到的 READY 与 SYNC，直到 iframe 实际重载
          loggedOutRef.current = true;
          generationRef.current += 1;
          clearNavTimer();
          inFlightNavRef.current = null;
          pendingNavRef.current = null;
          iframeReadyRef.current = false;
          if (typeof window !== 'undefined' && window[SALES_SIDEBAR_PENDING_KEY]) {
            delete window[SALES_SIDEBAR_PENDING_KEY];
          }
          navStateRef.current = {
            activeModule: 'customers',
            salesAccess: false,
            capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false },
            badges: {},
          };
        };
        const dispatchSync = () => {
          try { window.dispatchEvent(new CustomEvent('dsh-sales-sidebar-sync')); } catch {}
        };
        const postToIframe = payload => {
          const target = iframeRef.current?.contentWindow;
          if (!target) return false;
          try {
            target.postMessage({ version: SALES_NAV_VERSION, ...payload }, origin);
            return true;
          } catch { return false; }
        };
        const sendHostAck = () => {
          if (!iframeReadyRef.current) return false;
          return postToIframe({
            type: 'SALES_HOST_ACK',
            generation: generationRef.current,
            submenuAvailable: Boolean(window[SALES_SIDEBAR_HOST_KEY]),
            activeModule: navStateRef.current.activeModule,
          });
        };
        const sendNavigate = (module, rawParams) => {
          if (!SALES_NAV_MODULES.includes(module)) return false;
          const validated = validateSalesNavParams(module, rawParams);
          if (!validated.ok) return false;
          const params = validated.params;
          // P1-01: iframe 未 READY 前只记录最后一次有效目标，不视为已投递；待 READY 后立即重发
          if (!iframeReadyRef.current) {
            pendingNavRef.current = { module, params };
            return true;
          }
          const gen = generationRef.current;
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('nav-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
          const message = { type: 'SALES_NAVIGATE', requestId, generation: gen, module, params };
          clearNavTimer();
          inFlightNavRef.current = { requestId, generation: gen, module };
          if (!postToIframe(message)) {
            inFlightNavRef.current = null;
            pendingNavRef.current = { module, params };
            return false;
          }
          navTimeoutRef.current = setTimeout(() => {
            if (inFlightNavRef.current?.requestId === requestId) {
              inFlightNavRef.current = null;
            }
            navTimeoutRef.current = null;
          }, 1500);
          return true;
        };
        const broadcastLogout = () => {
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('out-' + Date.now());
          seenLogoutRef.current.add(requestId);
          const wasReady = iframeReadyRef.current;
          const prevGen = generationRef.current;
          resetSessionState();
          dispatchSync();
          if (wasReady) postToIframe({ type: 'SALES_LOGOUT', requestId, generation: prevGen });
        };

        const bridge = {
          getState: () => ({ ...navStateRef.current }),
          navigate: sendNavigate,
          logout: broadcastLogout,
        };
        window[SALES_SIDEBAR_NAV_KEY] = bridge;
        if (window[SALES_SIDEBAR_PENDING_KEY]?.module) {
          const rawPending = window[SALES_SIDEBAR_PENDING_KEY];
          delete window[SALES_SIDEBAR_PENDING_KEY];
          const checked = validateSalesNavParams(rawPending.module, rawPending.params);
          if (SALES_NAV_MODULES.includes(rawPending.module) && checked.ok) {
            pendingNavRef.current = { module: rawPending.module, params: checked.params };
          }
        }

        const onMessage = event => {
          if (event.origin !== origin) return;
          if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
          const msg = event.data;
          if (!validateSalesNavEnvelope(msg)) return;
          const liveGen = generationRef.current;
          if (msg.type === 'SALES_READY') {
            // P0-02: 已登出状态下严禁接受任何迟到 READY（含 generation 缺失、0 或旧正整数），直到 iframe 重新加载（onLoad / docSrc 变更）
            if (loggedOutRef.current) return;
            const isInitial = msg.generation === undefined || msg.generation === 0;
            if (!isInitial && msg.generation !== liveGen) return;
            // P1-06: 未登出时，同址 window.location.reload()（如切换管理/销售视角）会发送新的初始 READY；递增代次并同步最新权限
            if (isInitial && iframeReadyRef.current) {
              generationRef.current += 1;
              clearNavTimer();
              inFlightNavRef.current = null;
            }
            const nextCaps = normalizeSalesCapabilities({ capabilities: msg.capabilities }, { salesAccess: msg.salesAccess === true });
            navStateRef.current = {
              activeModule: msg.module,
              salesAccess: msg.salesAccess === true,
              capabilities: nextCaps,
              badges: isPlainObj(msg.badges) ? { ...msg.badges } : {},
            };
            iframeReadyRef.current = true;
            dispatchSync();
            sendHostAck();
            if (pendingNavRef.current) {
              const queued = pendingNavRef.current;
              pendingNavRef.current = null;
              sendNavigate(queued.module, queued.params);
            }
            return;
          }
          if (msg.type === 'SALES_STATE_SYNC') {
            if (!iframeReadyRef.current || msg.generation !== liveGen) return;
            const nextCaps = normalizeSalesCapabilities({ capabilities: msg.capabilities }, { salesAccess: msg.salesAccess === true });
            navStateRef.current = {
              activeModule: msg.module,
              salesAccess: msg.salesAccess === true,
              capabilities: nextCaps,
              badges: isPlainObj(msg.badges) ? { ...msg.badges } : {},
            };
            dispatchSync();
            return;
          }
          if (msg.type === 'SALES_NAVIGATED') {
            if (!iframeReadyRef.current || msg.generation !== liveGen) return;
            const inflight = inFlightNavRef.current;
            if (!inflight || inflight.requestId !== msg.requestId || inflight.generation !== msg.generation) return;
            if (msg.ok && msg.module !== inflight.module) return;
            clearNavTimer();
            inFlightNavRef.current = null;
            if (msg.ok) {
              navStateRef.current = { ...navStateRef.current, activeModule: msg.module };
              dispatchSync();
            }
            return;
          }
          if (msg.type === 'SALES_LOGOUT') {
            if (!iframeReadyRef.current || msg.generation !== liveGen) return;
            if (seenLogoutRef.current.has(msg.requestId)) return;
            seenLogoutRef.current.add(msg.requestId);
            resetSessionState();
            dispatchSync();
          }
        };
        const onHostChange = () => sendHostAck();
        window.addEventListener('message', onMessage);
        window.addEventListener('dsh-sales-sidebar-host-change', onHostChange);
        return () => {
          generationRef.current += 1;
          clearNavTimer();
          inFlightNavRef.current = null;
          pendingNavRef.current = null;
          iframeReadyRef.current = false;
          window.removeEventListener('message', onMessage);
          window.removeEventListener('dsh-sales-sidebar-host-change', onHostChange);
          if (window[SALES_SIDEBAR_NAV_KEY] === bridge) delete window[SALES_SIDEBAR_NAV_KEY];
        };
      }, [docSrc]);

      useEffect(() => {
        const controller = new AbortController();
        const update = () => setSrc(parseRoute());
        window.addEventListener('hashchange', update);
        fetch('/api/sales/entry-mode', { signal: controller.signal })
          .then(response => {
            if (!response.ok) throw new Error();
            return response.json();
          })
          .then(result => { if (!controller.signal.aborted) setMode(result.mode); })
          .catch(() => { if (!controller.signal.aborted) setMode('unavailable'); });
        return () => { controller.abort(); window.removeEventListener('hashchange', update); };
      }, []);
      if (mode !== 'team') return caption(mode ? '暂时无法打开团队工作台' : '正在打开团队工作台…');
      return h('iframe', {
        ref: iframeRef,
        title: '团队销售工作台',
        src,
        onLoad: () => {
          if (loggedOutRef.current) {
            loggedOutRef.current = false;
            iframeReadyRef.current = false;
            generationRef.current += 1;
          }
        },
        style: { width: '100%', height: '100%', minHeight: '600px', border: 0, display: 'block' },
      });
    }

    if (teamMode) return { SalesPanel };
    return {
      inject: ['slots'],
      apply(ctx) {
        let layout;
        let ready = false;
        const navigate = panel => layout?.selectPanel(panel);
        const activateLink = () => {
          if (!ready || !layout) return;
          const params = new URLSearchParams(window.location.search);
          if (!params.has('sales-entry') && params.has('panel') && !['sales-mine', 'sales-archive'].includes(params.get('panel'))) return;
          const rawHash = window.location.hash || '';
          const queryIndex = rawHash.indexOf('?');
          const baseHash = queryIndex === -1 ? rawHash : rawHash.slice(0, queryIndex);
          // 退役入口的旧书签统一落到真实客户工作台。
          if (['#sales', '#sales-archive', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)) {
            window.location.hash = '#sales-mine' + (queryIndex === -1 ? '' : rawHash.slice(queryIndex));
            navigate(mine);
            return;
          }
          const settings = salesSettingsHash(rawHash);
          if (settings && baseHash !== '#sales-settings') {
            const query = new URLSearchParams(queryIndex === -1 ? '' : rawHash.slice(queryIndex + 1));
            query.set('section', new URLSearchParams(settings.split('?')[1]).get('section'));
            window.location.hash = '#sales-settings?' + query;
            return navigate(mine);
          }
          if (baseHash === '#sales-mine' || baseHash === '#sales-workspace' ||
              reportHashes.includes(baseHash) && baseHash !== '#sales-boss-board' ||
              params.has('sales-entry') || params.has('quality') || params.has('customer')) navigate(mine);
        };

        ctx.slots.inject('main', () => {
          const unregister = [ctx.slots.register({ name: 'main', key: mine },
            () => h(TeamSalesPanel, {}))];
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          // 每个部门插件只占侧栏一个入口（销售 / 人事 / …），部门内的页面用页内标签切换，方便以后合并。
          // 旧归档书签由 activateLink 引回客户工作台。
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '销售',
          }, salesIcon);
          return () => { removeMine(); };
        });
        ctx.inject(['layout'], scope => {
          layout = scope.layout;
          queueMicrotask(activateLink);
          window.addEventListener('hashchange', activateLink);
          return () => window.removeEventListener('hashchange', activateLink);
        });
      },
    };
  },
};
const registerTeamView = window[Symbol.for('dsh-sales-inbox.team-view')];
if (typeof registerTeamView === 'function') registerTeamView(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();
