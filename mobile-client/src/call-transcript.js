import { openSpeakerReview } from './speaker-review.js';
import { transcriptPath, transcriptPlans, transcriptNotice, transcriptPosition } from '../../sales-inbox/customer-media.mjs';

// The desktop and H5 dialogs share the same timeline. The caller supplies
// either the authenticated PC audio URL or a session-bound H5 blob loader.
export function mountCallTranscript(host, options) {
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
  let autoJumpPending = selected != null, autoJumped = false;
  const validVersion = value => Number.isSafeInteger(value) && value >= 0 ? value
    : (typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : null);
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
      let result = await request(transcriptPath(id,recordingId,cursor),{signal});
      if (signal.aborted) return;
      if (result.recordingId!==recordingId) throw Error('请重新打开当前录音。');
      let missingSelected = false;
      if (autoJumpPending && selectedIndex != null && result.state === 'ready') {
        if (selectedIndex >= result.total) {
          missingSelected = true;
          autoJumpPending = false;
        } else if (!result.lines.some(line => line.index === selectedIndex) && !autoJumped) {
          autoJumped = true;
          const ps = result.pageSize || 24;
          const targetOffset = Math.floor(selectedIndex / ps) * ps;
          result = await request(transcriptPath(id,recordingId,{version:result.version,offset:targetOffset}),{signal});
          if (signal.aborted) return;
          if (result.recordingId!==recordingId) throw Error('请重新打开当前录音。');
          if (!result.lines.some(line => line.index === selectedIndex)) missingSelected = true;
          autoJumpPending = false;
        } else {
          autoJumpPending = false;
        }
      }
      page = result;
      if(old?.speakerReviewPending && !page.speakerReviewPending)notice('');
      if (old && old.state!==page.state && ['failed','ready'].includes(page.state)) refresh();
      renderPage();
      if (missingSelected) notice('未找到对应原文片段，转写内容可能已更新或已删减。');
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
      const failureMsg = error.status === 404 ? '对应转写原文已不存在或已撤回。' : (error.message || '转写暂不可用');
      blank.append(node('span','',failureMsg),button('重新读取',()=>{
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
  const initVersion = validVersion(transcriptVersion);
  void readPage(selected == null || initVersion == null ? null : {version:initVersion,offset:Math.floor(selected/24)*24});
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
