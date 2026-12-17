// Shared by the PC workbench, H5 and WeCom. No markdown is rendered as HTML.
export function isTranscriptFile(file) { return /\.md$/i.test(file?.name || ''); }

export function packSpeakers(lines) {
  const choices=[], byKey=new Map();
  const indices=lines.map(line=>{
    const row=[line.name,line.side,line.scene,!!line.primary,line.job || ''];
    const key=JSON.stringify(row);
    if(!byKey.has(key)){byKey.set(key,choices.length);choices.push(row);}
    return byKey.get(key);
  });
  return {choices,indices};
}

export function openSpeakerReview({id,request,signal,file,recordingId,onSaved,position,stage,listen,initialIndex,staged}) {
  if(signal?.aborted)return;
  const path='/customers/'+encodeURIComponent(id)+'/speaker-review';
  function el(tag,text,cls) {
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  }
  function button(label,run,cls) {
    const node=el('button',label,cls);
    node.type='button';
    node.onclick=run;
    return node;
  }
  function select(values,label,value) {
    const node=el('select');
    node.setAttribute('aria-label',label);
    for(const v of values)node.add(new Option(v,v));
    node.value=value;
    return node;
  }
  const dialog=el('dialog',null,'sp-review');
  dialog.setAttribute('aria-label','核对发言人');
  const head=el('div',null,'sp-line');
  const title=el('strong','核对发言人');
  const close=button('关闭',closeReview);
  head.append(title,close);
  const main=el('div',null,'sp-main');
  const foot=el('div',null,'sp-line sp-foot');
  const status=el('div',null,'sp-status');
  const error=el('small',null,'sp-alert');
  error.setAttribute('role','alert');
  // Saving waits for the open editor; say so instead of leaving a dead button.
  const pending=button('先点「应用修改」或「取消」，才能保存 · 回到编辑处',()=>{
    const form=main.querySelector('.sp-edit');
    form?.scrollIntoView({block:'center'});
    form?.querySelector('input,select')?.focus();
  },'sp-hint');
  pending.hidden=true;
  const resolve=button('载入最新版本并保留我的修改',()=>void reload(),'sp-hint');
  resolve.hidden=true;
  status.append(error,pending,resolve);
  const save = button(stage?'确认并随截图提交':recordingId?'保存核对结果':'确认并入档',submit,'sp-primary');
  save.disabled=true;
  foot.append(status,save);
  dialog.append(el('style',`
    dialog.sp-review { width:min(560px,96vw); max-width:96vw; max-height:90dvh; padding:0; margin:auto;
      overflow:hidden; border-radius:14px; color:var(--ink,#182031); background:var(--bg,#fff);
      border:1px solid var(--line,#dce1e9); font:14px/1.55 system-ui,sans-serif; }
    dialog.sp-review[open] {display:flex;flex-direction:column}
    dialog.sp-review::backdrop {background:#13223752}
    .sp-review * {box-sizing:border-box;min-width:0;overflow-wrap:anywhere}
    .sp-review .sp-main {display:flex;flex-direction:column;gap:10px;overflow:auto;padding:0 17px 14px;overscroll-behavior:contain}
    .sp-review .sp-main>* {flex:none}
    .sp-review .sp-group,.sp-review .sp-line,.sp-review .sp-chips {display:flex;align-items:center;gap:6px;justify-content:space-between}
    .sp-review .sp-group {padding:5px 0;border-bottom:1px solid var(--line,#e1e6ee)}
    .sp-review>.sp-line {padding:12px 16px;flex:none}
    .sp-review .sp-foot {border-top:1px solid var(--line,#e1e6ee)}
    .sp-review .sp-chips {flex-wrap:wrap;justify-content:flex-start}
    .sp-review :is(input:not([type=checkbox]),select,button) {font:inherit;font-size:13px;max-width:100%;background:var(--bg,#fff);color:inherit;border:1px solid var(--line,#dce1e9);border-radius:8px;padding:7px 9px;}
    .sp-review button {color:var(--blue,#2262c9);cursor:pointer;white-space:normal}
    .sp-review button:disabled {opacity:.5;cursor:default}
    dialog.sp-review button.sp-primary {background:var(--blue,#2262c9);color:white;flex:none}
    dialog.sp-review button.sp-person {border:0;color:inherit;font-size:14px;font-weight:600;text-align:left;flex:1;padding:2px}
    .sp-review small {font-size:12px;color:var(--muted,#606978);font-weight:400;display:block}
    .sp-review .sp-alert,.sp-review .sp-warning,.sp-review .sp-person[data-side="待确认"] {color:var(--amber,#985319)}
    .sp-review .sp-turn,.sp-review .sp-edit {background:var(--surface,#f5f7fb);border-radius:10px;padding:11px}
    .sp-review .sp-turn[data-side="我方"] {background:var(--blue-soft,#edf5ff)}
    .sp-review .sp-turn p {margin:8px 0;color:inherit;font-size:14px;white-space:pre-wrap}
    .sp-review .sp-edit {display:grid;gap:8px;grid-template-columns:minmax(0,1fr)}
    .sp-review .sp-edit [hidden],.sp-review .sp-foot [hidden] {display:none}
    .sp-review .sp-status {flex:1;display:grid;gap:2px;justify-items:start}
    dialog.sp-review button.sp-hint {border:0;background:none;padding:2px 0;text-align:left;font-size:12px;color:var(--amber,#985319);text-decoration:underline}
    .sp-review input[aria-invalid="true"] {border-color:var(--amber,#985319);box-shadow:0 0 0 2px #98531933}    @media(pointer:coarse){.sp-review button{min-height:40px}.sp-review :is(input:not([type=checkbox]),select){font-size:16px}}
  `),head,main,foot);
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
  const selected=new Set();
  const sides=['我方','客户方','第三方','待确认'];
  const scenes=['客户沟通','内部复盘','无关内容'];
  let preview,lines,source,when,focus=null,filter='',page=0,show=initialIndex!=null;
  let edited=false,draft=null;
  const size=32;
  const atValue=iso=>new Date(Date.parse(iso)+28800000).toISOString().slice(0,16);
  const labelFor=line=>[line.name,line.side,line.primary?'客户本人':line.job].filter(Boolean).join(' · ');
  const unsaved=()=>edited||!!draft?.dirty();
  function closeReview(){
    if(close.disabled)return;
    if(unsaved() && !window.confirm('本次核对还没有提交，关闭后所有修改都会丢失。确定关闭吗？'))return;
    dialog.close();
  }
  // Anything that rebuilds the list drops the open editor. Ask before losing typed changes.
  function leaveEditor(){
    return !draft?.dirty() || window.confirm('正在编辑的发言人还没有应用，继续会丢掉这次修改。确定继续吗？');
  }
  function waiting(){
    const started=Date.now();
    const text=el('p');
    const tick=()=>{text.textContent='正在分析发言人和谈单分界… 已等待 '+Math.round((Date.now()-started)/1000)+' 秒';};
    tick();
    const timer=setInterval(tick,1000);
    controller.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
    main.replaceChildren(text,el('small','材料越长越慢，通常不超过 1 分钟。'),button('取消',()=>dialog.close()));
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
      when.oninput=()=>{edited=true;if(when.hasAttribute('aria-invalid')){when.removeAttribute('aria-invalid');error.textContent='';}};
      if (initialIndex!=null && lines[initialIndex]){focus=initialIndex;page=Math.floor(initialIndex/size);}
      render();
    }catch(e){
      if(controller.signal.aborted)return;
      // A bad file stays bad; network, timeout and server hiccups can be retried in place.
      const retry=e.code!=='TRANSCRIPT_FORMAT';
      main.replaceChildren(el('p',e.message || '读取转写失败，请重试','sp-alert'),
        ...(retry?[button('重试',()=>void load(),'sp-primary')]:[]),button('关闭',()=>dialog.close()));
    }finally{stop();}
  }
  function go(n,mode='') {
    if(!leaveEditor())return;
    focus=null;show=true;filter=mode;page=Math.floor(n/size);
    render();
    const target=main.querySelector('[data-index="'+n+'"]')||main.querySelector('.sp-turn');
    target?.scrollIntoView({block:'center'});
  }
  function editor(i,all=false) {
    const line=lines[i];
    const form=el('form',null,'sp-edit');
    const name=el('input');name.value=line.name;name.maxLength=80;name.required=true;name.placeholder='姓名';
    name.setAttribute('aria-label','人员姓名');
    const side=select(sides,'所属方',line.side);
    const job=el('input');job.value=line.job || '';job.maxLength=30;job.placeholder='身份或职务（选填）';
    job.setAttribute('aria-label','身份或职务');
    const primary=el('input');primary.type='checkbox';primary.checked=!!line.primary;
    const primaryLabel=el('label');primaryLabel.append(primary,' 已确认是客户本人');
    function adjust(){primaryLabel.hidden=side.value!=='客户方';if(primaryLabel.hidden)primary.checked=false;}
    side.onchange=adjust;adjust();
    const shortcuts=el('div',null,'sp-chips');
    const known=new Map();
    for(const p of [...lines,...(preview.contacts || [])])if(p.name && p.side!=='待确认' && !known.has(p.name))known.set(p.name,p);
    for(const [key,p] of known)shortcuts.append(button(key,()=>{
      name.value=key;job.value=p.job||'';side.value=p.side;primary.checked=!!p.primary;adjust();
    }));
    const ranges=['仅这一段','该标签全部发言','从这里开始的同标签发言'];
    if(selected.size)ranges.push('已勾选的 '+selected.size+' 段');
    const range=select(ranges,'修改范围',all?ranges[1]:selected.has(i)?ranges[3]:ranges[0]);
    form.append(el('strong','原标签 · '+line.label),el('small',line.reason||'核对真实发言人'),shortcuts,name,side,job,primaryLabel,range);
    const actions=el('div',null,'sp-line');
    const apply=el('button','应用修改','sp-primary');apply.type='submit';
    actions.append(button('取消',()=>{draft=null;focus=null;render();}),apply);
    form.append(actions);
    const snapshot=()=>JSON.stringify([name.value.trim(),side.value,job.value.trim(),primary.checked]);
    const initial=snapshot();
    draft={
      dirty:()=>snapshot()!==initial,
      // Ticking turns while editing only refreshes the "selected" range, keeping what was typed.
      sync(){
        const option=range.options[3];
        if(selected.size){
          if(option)option.text='已勾选的 '+selected.size+' 段';
          else range.add(new Option('已勾选的 '+selected.size+' 段'));
        }else if(option){
          if(range.selectedIndex===3)range.selectedIndex=0;
          option.remove();
        }
      }
    };
    form.onsubmit=e=>{
      e.preventDefault();
      if(!name.value.trim()){name.focus();return;}
      const mode=range.selectedIndex;
      for(const [j,row] of lines.entries()){
        const update=mode===0?j===i:mode===3?selected.has(j):line.label===row.label&&(mode===1||j>=i);
        if(update)Object.assign(row,{name:name.value.trim(),side:side.value,job:job.value.trim(),primary:primary.checked,
          suspect:false,reason:'已人工调整'});
      }
      edited=true;draft=null;
      selected.clear();focus=null;render();
    };
    return form;
  }
  function render(){
    const top=main.scrollTop;
    draft=null;
    main.replaceChildren();
    const labels=[...new Set(lines.map(row=>row.label))];
    title.textContent='核对发言人 · '+labels.length+' 个标签 · '+lines.length+' 段';
    const confirmed=preview.mode==='confirmed';
    main.append(el('small',confirmed?(preview.duplicate?'该文档已入档，复用现有记录。':'已保留人工核对结果。'):
      preview.mode==='model'?'AI 初判，点击有误的人名即可修改。':'未获得 AI 结果，已按原始标签预分组，请核对。','sp-muted'));
    if(preview.document) {
      main.append(el('strong',preview.title||file?.name||'MD 转写'));
      if(!source.recordingId)main.append(el('small','沟通开始时间 · 北京时间'),when);
      main.append(el('small','MD 仅作背景，不计通话业绩或评级原话。'));
    }
    for(const label of labels){
      const same=lines.filter(row=>row.label===label);
      const i=lines.indexOf(same[0]);
      const names=[...new Set(same.map(labelFor))];
      const group=el('div',null,'sp-group');
      const summary=button(names.length===1?names[0]:'已区分 '+names.length+' 个身份',()=>{
        if(!leaveEditor())return;
        focus=focus==='g'+i?null:'g'+i;render();
        main.querySelector('form')?.scrollIntoView({block:'nearest'});
      },'sp-person');
      summary.dataset.side=same[0].side;
      summary.append(el('small',(same[0].name===label?'':'原标签 '+label+' · ')+same.length+' 段 · 修改'));
      group.append(summary,button('查看发言',()=>go(0,label)));
      main.append(group);
      if(focus==='g'+i)main.append(editor(i,true));
    }
    const boundaries=lines.flatMap((line,i)=>i===0||line.scene!==lines[i-1].scene?[i]:[]);
    const sections=el('div',null,'sp-chips');
    for(const [j,i] of boundaries.entries()) sections.append(button((i+1)+'–'+(boundaries[j+1]||lines.length)+' '+lines[i].scene,()=>go(i)));
    main.append(sections,el('small','内部复盘和无关内容保留原文，不进入客户分析。'));
    const flagged=lines.filter(row=>row.suspect).length;
    if(flagged)main.append(button('有 '+flagged+' 段归属存疑 · 集中核对',()=>go(0,'?'),'sp-warning'));
    main.append(button(show?'收起对话':'预览全部发言与调整分界',()=>{
      if(!leaveEditor())return;
      show=!show;filter='';focus=null;page=0;render();
    }));
    save.disabled=focus!=null;
    pending.hidden=focus==null;
    if(!show)return;
    if(filter==='?' && !flagged)filter='';
    const keys=lines.flatMap((row,i)=>!filter||(filter==='?'?row.suspect:row.label===filter)?[i]:[]);
    page=Math.min(page,Math.max(0,Math.ceil(keys.length/size)-1));
    const nav=el('div',null,'sp-line');
    if(filter)nav.append(button('查看全部',()=>go(0)));
    if(page>0)nav.append(button('上一页',()=>{if(leaveEditor()){page--;focus=null;render();}}));
    nav.append(el('small',(filter==='?'?'待核实':filter||'全部')+' · '+keys.length+' 段'));
    if((page+1)*size<keys.length)nav.append(button('下一页',()=>{if(leaveEditor()){page++;focus=null;render();}}));
    main.append(nav);
    for(const i of keys.slice(page*size,(page+1)*size)){
      const row=lines[i];
      const block=el('div',null,'sp-turn');block.dataset.index=String(i);block.dataset.side=row.side;
      const meta=el('div',null,'sp-chips');
      const tick=el('input');tick.type='checkbox';tick.checked=selected.has(i);tick.setAttribute('aria-label','选择第'+(i+1)+'段');
      tick.onchange=()=>{if(tick.checked)selected.add(i);else selected.delete(i);draft?.sync();};
      meta.append(tick,button('第'+(i+1)+'段 · '+labelFor(row),()=>{
        if(focus===i || !leaveEditor())return;
        focus=i;render();main.querySelector('form')?.scrollIntoView({block:'nearest'});
      }));
      if(listen && Number.isFinite(row.startSec))meta.append(button('回听',()=>listen(row.startSec)));
      if(filter)meta.append(button('看上下文',()=>go(i)));
      const scene = select(scenes,'从第'+(i+1)+'段开始的场景',row.scene);
      scene.onchange=()=>{
        if(!leaveEditor()){scene.value=row.scene;return;}
        edited=true;
        const previous=row.scene;
        for(let k=i;k<lines.length && lines[k].scene===previous;k++)lines[k].scene=scene.value;
        render();
      };
      const divider=button(row.scene+' · 调整分界',()=>{
        divider.replaceWith(el('small','从本段起，到下一分界'),scene);
        scene.focus();
      });
      block.append(meta,el('p',row.text),divider);
      if(focus===i)block.append(editor(i));
      main.append(block);
    }
    main.scrollTop=top;
    if(focus!=null)main.querySelector('.sp-edit')?.scrollIntoView({block:'nearest'});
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
      when.scrollIntoView({block:'center'});
      when.focus();
      return;
    }
    const input={...source,action:'confirm',version:preview.version,token:preview.token,...packSpeakers(lines),
      ...(!source.recordingId && {occurredAt:new Date(when.value+':00+08:00').toISOString()}),
      ...(position && {position})};
    save.disabled=close.disabled=true;main.inert=true;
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
    }finally{save.disabled=close.disabled=false;main.inert=false;}
  }
  // Re-read the material after a 409. When the turns are unchanged, carry every manual decision over.
  async function reload(){
    const mine=lines;
    resolve.disabled=save.disabled=true;main.inert=true;
    error.textContent='正在载入最新版本…';
    try{
      const next=await api({action:'preview',...source});
      if(controller.signal.aborted)return;
      const same=next.lines.length===mine.length && next.lines.every((row,i)=>row.label===mine[i].label && row.text===mine[i].text);
      if(!same && !window.confirm('材料内容已经变化，之前的修改无法沿用。载入最新内容重新核对吗？')){
        error.textContent='材料已变化，当前修改无法提交。';
        return;
      }
      preview=next;
      if(next.recordingId)source={recordingId:next.recordingId};
      lines=next.lines.map((row,i)=>same?{...row,...pick(mine[i])}:{...row});
      if(!same){edited=false;selected.clear();}
      resolve.hidden=true;focus=null;
      render();
      error.textContent=same?'已载入最新版本并保留你的修改，请核对后再提交。':'已载入最新内容，请重新核对。';
    }catch(e){
      if(!controller.signal.aborted)error.textContent=e.message || '载入失败，请重试';
    }finally{
      resolve.disabled=false;main.inert=false;
      if(preview && focus==null)save.disabled=false;
    }
  }
  const pick=({name,side,job,primary,scene,suspect,reason})=>({name,side,job,primary,scene,suspect,reason});
  void load();
}
