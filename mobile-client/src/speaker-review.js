// Shared by the PC workbench, H5 and WeCom. No markdown is rendered as HTML.
// The layout follows the screenshot review: notice, legend, chat bubbles on a grey well, actions at the foot.
import { pageConfirm } from './page-dialog.js';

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

// 仅当 AI 预览清晰分好角色、无未知角色、无存疑段、且客户方仅有一位时提供一键确认。
export function speakerQuickConfirmModel(preview, lines, { initialIndex = null, staged = null } = {}) {
  // An imported MD already has its sides checked. It still needs one answer: whose words describe the customer.
  const recheck = preview?.document === true && preview.mode === 'confirmed' && !lines?.some(row => row?.primary);
  if (!preview || preview.mode !== 'model' && !recheck || initialIndex != null || staged) return null;
  if (!Array.isArray(lines) || !lines.length) return null;
  const knownSides = new Set(['我方', '客户方', '第三方', ...(recheck ? ['待确认'] : [])]);
  const byLabel = new Map();
  const parts = [];
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (!row || !knownSides.has(row.side) || row.suspect) return null;
    const last = parts[parts.length - 1];
    if (last && last.scene === row.scene) {
      last.end = i;
      last.customer = last.customer || row.side === '客户方';
    } else {
      parts.push({ start: i, end: i, scene: row.scene, customer: row.side === '客户方' });
    }
    let group = byLabel.get(row.label);
    if (!group) {
      group = { label: row.label, first: i, rows: [], names: new Set(), side: row.side };
      byLabel.set(row.label, group);
    }
    if (group.side !== row.side) return null;
    group.names.add(row.name || row.label);
    group.rows.push(row);
  }
  if (parts.length > 1 && parts.some(part => part.scene === '客户沟通' && !part.customer)) return null;
  const groups = [...byLabel.values()].sort((a, b) => a.first - b.first);
  const customerGroups = groups.filter(group => group.side === '客户方');
  if (customerGroups.length !== 1 || customerGroups[0].names.size > 1) return null;

  const roleOf = side => side === '我方' ? '销售' : side === '客户方' ? '客户本人' : side === '待确认' ? '身份待确认' : side;
  const speakers = groups.map(group => {
    const name = group.rows[0].name || group.label;
    const display = name && name !== group.label ? group.label + '（' + name + '）' : group.label;
    const roleLabel = roleOf(group.side);
    const gap = /[0-9A-Za-z]$/.test(display) ? ' ' : '';
    const seen = new Set();
    const samples = [];
    for (const row of group.rows) {
      const text = String(row.text || '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      samples.push(text.length > 120 ? text.slice(0, 120) + '…' : text);
      if (samples.length >= 2) break;
    }
    return {
      label: group.label,
      name,
      display,
      side: group.side,
      roleLabel,
      clause: display + gap + '是' + roleLabel,
      count: group.rows.length,
      samples,
    };
  });
  return {
    headline: speakers.map(item => item.clause).join('，'),
    speakers,
  };
}

export function openSpeakerReview({id,request,signal,file,recordingId,onSaved,position,stage,listen,initialIndex,staged,batch,onFinish}) {
  if(signal?.aborted){onFinish?.({status:'aborted'});return;}
  let outcome={status:'skipped'};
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
  const heading=batch ? '核对发言人 · 第 '+batch.index+'/'+batch.total+' 份 · '+file.name : '核对发言人';
  dialog.setAttribute('aria-label',heading);
  const head=el('div',null,'sp-head');
  const title=el('strong',heading,'sp-title');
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
  const leave=()=>{controller.abort();dialog.close();};
  signal?.addEventListener('abort',leave,{once:true});
  dialog.addEventListener('close',()=>{
    signal?.removeEventListener('abort',leave);
    controller.abort();
    dialog.remove();
    onFinish?.(signal?.aborted ? {status:'aborted'} : outcome);
  },{once:true});
  // Esc goes through the same check as the close button; nothing is saved until confirm.
  dialog.addEventListener('cancel',e=>{e.preventDefault();closeReview();});
  dialog.showModal();
  const api=(json)=>request(path,{method:'POST',json,signal:controller.signal,timeoutMs:75000});
  const picked=new Set();
  const history=[];
  const size=60;
  let preview,lines,source,when,oddCursor=0,filter='',page=0,selectedRow=null,target=null,edit=null,draft=null,timeEdited=false,quickMode=false,submitting=false,quickButtons=[];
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
      if(controller.signal.aborted || !dialog.open)return;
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
      quickMode=Boolean(speakerQuickConfirmModel(preview,lines,{initialIndex,staged}));
      render();
      if(target!=null)reveal(target);
    }catch(e){
      if(controller.signal.aborted)return;
      if(batch){
        outcome={status:'failed',reason:e.message || '读取转写失败'};
        dialog.close();
        return;
      }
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
  function quickViewNode(quick){
    const wrap=el('div',null,'sp-quick-view');
    const card=el('section',null,'sp-quick-card');
    card.setAttribute('aria-label','AI 发言人识别结论');
    card.append(el('span','AI 已分好发言人','sp-tag sp-ok'),el('p',quick.headline,'sp-quick-headline'));
    const list=el('div',null,'sp-quick-list');
    for(const sp of quick.speakers){
      const item=el('div',null,'sp-quick-item');
      item.dataset.side=sideKey[sp.side];
      const top=el('div',null,'sp-quick-item-head');
      const roleTag=el('span',sp.roleLabel,'sp-tag'+(sp.side==='我方'?' sp-on':sp.side==='客户方'?' sp-ok':''));
      top.append(avatarOf(sp.side,sp.name,'sp-dot'),el('b',sp.display),roleTag,el('small',sp.count+' 段','sp-muted'));
      item.append(top);
      const quotes=el('div',null,'sp-quick-samples');
      for(const sample of sp.samples){
        quotes.append(el('blockquote','“'+sample+'”','sp-quick-sample'));
      }
      item.append(quotes);
      list.append(item);
    }
    if(preview.document)card.append(el('p',preview.possibleCall?'疑似电话或语音通话，确认本人并核实对话后参与统计。':'通话依据不足，不计电话。确认本人的原话仍可用于评级。','sp-muted'));
    card.append(list);
    const ops=el('div',null,'sp-quick-actions');
    const confirmBtn=button('确认无误',()=>void submit(true),'sp-btn sp-primary sp-quick-confirm');
    confirmBtn.disabled=submitting;
    const fixBtn=button('有不对的',()=>{quickMode=false;render();},'sp-btn sp-quick-edit');
    fixBtn.disabled=submitting;
    quickButtons=[confirmBtn,fixBtn];
    ops.append(confirmBtn,fixBtn);
    card.append(ops);
    wrap.append(card);
    return wrap;
  }
  function render(){renderList();renderPanel();}
  function renderList(){
    const top=scroll.scrollTop;
    const parts=sections();
    title.textContent=heading+' · '+lines.length+' 段 · '+groups().length+' 位发言人';
    const quick=quickMode && !edit && !history.length ? speakerQuickConfirmModel(preview,lines) : null;
    if(quickMode && !quick) quickMode=false;
    if(quick){
      scroll.replaceChildren(...[noticeNode(parts),quickViewNode(quick)].filter(Boolean));
      pickBar.hidden=true;
      pickBar.replaceChildren();
      const counted=lines.filter(row=>row.scene==='客户沟通').length;
      summary.textContent='进入客户分析 '+counted+' 段 · 不进入 '+(lines.length-counted)+' 段';
      undo.hidden=true;
      save.hidden=true;
      save.disabled=submitting;
      pending.hidden=true;
      scroll.scrollTop=top;
      return;
    }
    save.hidden=false;
    quickButtons=[];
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
    save.disabled=submitting||!!edit;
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
      doc.append(el('b',preview.title||file?.name||'MD 转写'),el('small',preview.possibleCall?'疑似电话或语音通话，核对双方及客户本人后判断是否计入通话':'未识别为电话，不计通话','sp-tag'));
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
    const primaryLabel=el('label',null,'sp-check');primaryLabel.append(primary,preview.document?' 已确认是客户本人（原话可作评级依据，标注来自 MD）':' 已确认是客户本人（可作评级原话）');
    // Documents never count as customer quotes, so the switch only exists for recordings.
    const adjust=()=>{primaryLabel.hidden=side!=='客户方';if(primaryLabel.hidden)primary.checked=false;};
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
  // 一键确认时页面已写明「是客户本人」，录音和 MD 的本人原话可参与评级。
  async function submit(quick=false){
    if(controller.signal.aborted || !dialog.open || submitting || !!edit || !preview)return;
    error.textContent='';resolve.hidden=true;
    const issue=timeIssue();
    if(issue){
      error.textContent=issue;
      when.setAttribute('aria-invalid','true');
      when.scrollIntoView?.({block:'center'});
      when.focus();
      return;
    }
    const decided=quick ? lines.map(row=>row.side==='客户方' && row.scene==='客户沟通' ? {...row,primary:true} : row) : lines;
    const input={...source,action:'confirm',version:preview.version,token:preview.token,...packSpeakers(decided),
      ...(!source.recordingId && {occurredAt:new Date(when.value+':00+08:00').toISOString()}),
      ...(position && {position})};
    submitting=true;
    save.disabled=close.disabled=true;scroll.inert=true;
    for(const btn of quickButtons) btn.disabled=true;
    try{
      if(stage)stage({source,preview,lines:decided,when:when.value,input});
      else {
        const receipt=await api(input);
        if(controller.signal.aborted)return;
        outcome={status:'saved'};
        onSaved?.(receipt);
      }
      dialog.close();
    }catch(e){
      if(e.code==='TRANSCRIPT_CHANGED'){
        error.textContent='材料刚被更新，这次没有保存。你的修改还在，可以载入最新版本后继续提交。';
        resolve.hidden=false;
      }else error.textContent=e.message || '保存失败';
    }finally{
      submitting=false;
      save.disabled=!!edit;close.disabled=false;scroll.inert=false;
      for(const btn of quickButtons) btn.disabled=false;
    }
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
      if(quickMode && !speakerQuickConfirmModel(preview,lines)) quickMode=false;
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
.sp-review .sp-title{font-size:15.5px;font-weight:600;color:var(--heading,var(--ink));overflow-wrap:anywhere}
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
.sp-review .sp-quick-view{padding:4px 16px 16px;display:grid;gap:12px}
.sp-review .sp-quick-card{display:grid;gap:12px;padding:14px;border-radius:10px;border:1px solid var(--line,#e6e9ef);background:var(--surface,#f8f9fb)}
.sp-review .sp-quick-card>.sp-tag{justify-self:start;font-size:11.5px;padding:2px 8px}
.sp-review .sp-quick-headline{font-size:15px;font-weight:600;line-height:1.5;color:var(--heading,var(--ink));overflow-wrap:anywhere}
.sp-review .sp-quick-list{display:grid;gap:8px}
.sp-review .sp-quick-item{display:grid;gap:7px;padding:10px 12px;border-radius:8px;border:1px solid var(--line,#e6e9ef);background:var(--card,#fff)}
.sp-review .sp-quick-item-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.sp-review .sp-quick-item-head b{font-size:13px;color:var(--heading,var(--ink));overflow-wrap:anywhere}
.sp-review .sp-quick-item-head .sp-muted{margin-left:auto}
.sp-review .sp-quick-samples{display:grid;gap:5px}
.sp-review .sp-quick-sample{margin:0;padding:6px 10px;border-radius:6px;border-left:2px solid var(--line-strong,#d5dae3);background:var(--surface,#f8f9fb);color:var(--ink,#111318);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.sp-review .sp-quick-item[data-side=out] .sp-quick-sample{background:var(--sp-out);border-left-color:var(--blue,#266df0)}
.sp-review .sp-quick-actions{display:flex;flex-wrap:wrap;gap:8px;padding-top:4px}
.sp-review .sp-quick-actions .sp-btn{min-height:40px;min-width:96px;padding:0 16px;font-size:13.5px;flex:1 1 120px}
@media(pointer:coarse){.sp-review .sp-btn{min-height:40px;height:auto}.sp-review .sp-small{min-height:32px}
  .sp-review input:not([type=checkbox]),.sp-review select{height:40px;font-size:16px}}
@media(max-width:480px){dialog.sp-review{width:100vw;max-width:100vw;height:94dvh;margin:auto 0 0;border-radius:14px 14px 0 0}}
`;
}
