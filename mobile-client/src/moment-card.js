// Standalone frontend utility shared by the desktop and mobile bundles.
// No external fonts, network requests, persistent drafts or publication calls.
export function momentCardLines(text, limit, measure) {
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh',{granularity:'grapheme'}) : null;
  const rows = [];
  for (const block of text.trim().replace(/\r\n?/g,'\n').split('\n')) {
    const chars = segmenter ? Array.from(segmenter.segment(block),s => s.segment) : Array.from(block);
    let row = '';
    for (const ch of chars) {
      if (row && measure(row+ch) > limit) {
        const parts = segmenter ? Array.from(segmenter.segment(row),s => s.segment) : Array.from(row);
        // Avoid isolated trailing punctuation at the start of a new line.
        if (parts.length > 1 && /^[，。？！：；、,.!?）》」”]/u.test(ch) && measure(parts.at(-1)+ch) <= limit) {
          const end = parts.pop();
          rows.push(parts.join(''));
          row = end;
        } else {
          rows.push(row);
          row = '';
        }
      }
      row += ch;
    }
    rows.push(row);
  }
  return rows;
}

export function drawMomentCard(canvas, title, text, theme) {
  if (!title.trim() || !text.trim()) throw new Error('请补充标题和正文。');
  if (Array.from(title).length > 24 || Array.from(text).length > 160) throw new Error('标题最多 24 字，正文最多 160 字，请精简后再保存。');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器无法绘制图片，请换用系统浏览器。');
  const font = (weight,size) => { ctx.font = weight+' '+size+'px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'; };
  const measure = value => ctx.measureText(value).width;
  const lines = (v,width) => momentCardLines(v,width,measure);
  const [bg,ink,accent,pale,secondary] = theme === 'paper'
    ? ['#FFF9EE','#39271C','#B3481C','#F8DEBF','#E8AF72']
    : ['#F2F6FF','#0D2245','#205BD5','#D9E7FF','#8CB6FF'];
  ctx.fillStyle = bg;
  ctx.fillRect(0,0,1080,1350);
  const line = (points,color,width=2) => {
    ctx.beginPath();
    for (const [i,p] of points.entries()) i ? ctx.lineTo(...p) : ctx.moveTo(...p);
    ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
  };
  const circle = (x,y,r,fill) => {
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fillStyle=fill;ctx.fill();
  };
  // A small open-book mark and a ruled baseline keep the graphic useful
  // regardless of the chosen sales topic.
  line([[92,86],[116,82],[146,93],[176,82],[200,86],[200,138],[176,134],[146,145],[116,134],[92,138],[92,86]],accent,6);
  line([[146,94],[146,143]],accent,5);
  line([[230,115],[986,115]],secondary,2);
  font(700,72);
  const titles=lines(title,895);
  if (titles.length>2) throw new Error('标题超过两行，请缩短后再保存。');
  ctx.fillStyle=ink;
  titles.forEach((row,i)=>ctx.fillText(row,90,267+96*i));
  const top=267+96*(titles.length-1);
  line([[94,top+58],[183,top+58]],accent,10);
  let rows, size;
  for (size=51;size>=36;size--) {
    font(450,size);
    rows=lines(text,892);
    if (top+98+rows.length*size*1.68<1040) break;
  }
  if (size<36) throw new Error('正文行数太多，请减少空行或精简文字。');
  ctx.fillStyle=ink;
  rows.forEach((row,i)=>ctx.fillText(row,92,top+98+(i+1)*size*1.68));
  // Two local illustrations, with a clear text-safe area above them.
  if (theme==='paper') {
    circle(804,1166,112,secondary);
    ctx.fillStyle=pale;
    ctx.beginPath();ctx.moveTo(0,1190);ctx.quadraticCurveTo(250,960,660,1195);
    ctx.quadraticCurveTo(820,1290,1080,1112);ctx.lineTo(1080,1350);ctx.lineTo(0,1350);ctx.fill();
    ctx.strokeStyle=accent;ctx.lineWidth=5;
    for (let i=0;i<7;i++) {
      ctx.beginPath();ctx.moveTo(-20,1200+i*21);ctx.bezierCurveTo(290,1450+i*16,610,940+i*19,1110,1238+i*18);ctx.stroke();
    }
  } else {
    const books = [[620,1080,335,88,secondary],[556,1168,390,88,accent],[580,1256,432,94,secondary]];
    for (const [x,y,w,h,c] of books) {
      ctx.fillStyle=c;ctx.fillRect(x,y,w,h);
      ctx.fillStyle=bg;ctx.fillRect(x+26,y+11,w-26,h-22);
      line([[x+51,y+h/2],[x+w-12,y+h/2]],pale,6);
    }
    circle(483,1273,77,accent);
    for (let i=0;i<8;i++) {
      ctx.strokeStyle=secondary;ctx.lineWidth=4;
      ctx.beginPath();ctx.arc(22,1412,190+i*24,Math.PI*1.45,Math.PI*2);ctx.stroke();
    }
  }
}

export function openMomentCard({ title, text, signal }) {
  if (signal?.aborted) return;
  const node = (tag,content,cls) => {
    const el = document.createElement(tag);
    if (content) el.textContent=content;
    if (cls) el.className=cls;
    return el;
  };
  const dialog = node('dialog',null,'dsh-art');
  dialog.setAttribute('aria-label','制作朋友圈配图');
  const style = node('style',`
    dialog.dsh-art { width:min(720px,calc(100% - 24px)); padding:20px; margin:auto; border:1px solid var(--line,#dde1e8); border-radius:16px; background:var(--bg,#fff); color:var(--ink,#171a21); font:14px/1.5 system-ui,sans-serif; max-height:92dvh; overflow:auto; box-sizing:border-box; }
    .dsh-art::backdrop { background:#11182766; }
    .dsh-art * { box-sizing:border-box; }
    .dsh-art header { display:flex; align-items:center; justify-content:space-between; font-size:17px; padding:0; background:none; border:0; margin-bottom:14px; }
    .dsh-art .poster-grid { display:grid; grid-template-columns:44% minmax(0,1fr); gap:20px; align-items:start; }
    .dsh-art img { display:block; width:100%; aspect-ratio:4/5; height:auto; border-radius:8px; border:1px solid var(--line,#e6e9ef); }
    .dsh-art .poster-fields,.dsh-art label { display:grid; gap:10px; font-size:13px; }
    .dsh-art label { gap:5px; }
    .dsh-art input,.dsh-art textarea,.dsh-art button,.dsh-art a { font:inherit; color:inherit; padding:8px 10px; background:var(--surface,#f5f7f9); border:1px solid var(--line-strong,#d9deea); border-radius:8px; }
    .dsh-art input,.dsh-art textarea { width:100%; line-height:1.6; min-width:0; resize:vertical; }
    .dsh-art header button { background:none; font-size:13px; padding:4px 10px; }
    .dsh-art .poster-options { display:flex; gap:8px; }
    .dsh-art button { cursor:pointer; }
    .dsh-art .poster-options button { flex:1; }
    .dsh-art button[aria-pressed=true] { color:var(--blue,#266df0); border-color:currentColor; background:var(--blue-soft,#e8f1ff); }
    .dsh-art [role=status] { font-size:12px; color:var(--muted,#5d6574); }
    .dsh-art [role=status][data-error=true] { color:var(--red,#ba3d35); }
    .dsh-art a { display:block; text-align:center; color:var(--cta-fg,#fff); background:var(--cta-bg,#111318); border-color:transparent; text-decoration:none; font-weight:600; }
    .dsh-art a[aria-disabled=true] { opacity:.45; cursor:default; }
    .dsh-art :is(a,button,input,textarea):focus-visible { outline:2px solid var(--blue,#266df0); outline-offset:2px; }
    @media(max-width:600px) {
      dialog.dsh-art { padding:15px; }
      .dsh-art .poster-grid { grid-template-columns:minmax(0,1fr); gap:12px; }
      .dsh-art img { width:min(54%,24vh); margin:0 auto; }
      .dsh-art .poster-fields { gap:8px; }
      .dsh-art textarea { height:88px; }
    }
  `);
  const head=node('header'), close=node('button','关闭');
  close.type='button';
  head.append(node('strong','制作朋友圈配图'),close);
  const preview=node('img'), canvas=node('canvas');
  canvas.width=1080;
  canvas.height=1350;
  preview.alt='朋友圈配图预览';
  const grid=node('div',null,'poster-grid');
  const form=node('div',null,'poster-fields');
  const titleLabel=node('label','标题'), bodyLabel=node('label','正文');
  const topic=node('input'), content=node('textarea');
  topic.value=title;
  content.value=text;
  content.rows=5;
  titleLabel.append(topic);
  bodyLabel.append(content);
  const options=node('div',null,'poster-options');
  options.setAttribute('role','group');
  options.setAttribute('aria-label','配图版式');
  const status=node('span'), save=node('a','保存 PNG 图片');
  status.setAttribute('role','status');
  save.download='朋友圈配图.png';
  let current='book',timer, version=0, url='';
  function revoke() {
    if (url) URL.revokeObjectURL(url);
    url='';
    save.removeAttribute('href');
    save.setAttribute('aria-disabled','true');
    preview.removeAttribute('src');
    preview.style.visibility='hidden';
  }
  function update() {
    const revision=++version;
    clearTimeout(timer);
    revoke();
    status.dataset.error='false';
    status.textContent='正在排版…';
    timer=setTimeout(() => {
      function failure(message) {status.dataset.error='true';status.textContent=message;}
      try {
        drawMomentCard(canvas,topic.value,content.value,current);
        canvas.toBlob(blob=>{
          if (revision!==version || !dialog.open || signal?.aborted) return;
          if (!blob) return failure('图片导出失败，请换用系统浏览器。');
          url=URL.createObjectURL(blob);
          preview.src=url;
          preview.style.visibility='visible';
          save.href=url;
          save.setAttribute('aria-disabled','false');
          status.textContent='1080 × 1350 · 只在本机制作，可长按保存。发布前请核对隐私与措辞。';
        },'image/png');
      } catch (error) {failure(error.message || '暂时无法制作配图，请重试。');}
    },120);
  }
  for (const [key,name] of [['book','蓝调书页'],['paper','暖色山景']]) {
    const btn=node('button',name);
    btn.type='button';
    btn.setAttribute('aria-pressed',String(current===key));
    btn.addEventListener('click',()=>{
      current=key;
      for (const option of options.children) option.setAttribute('aria-pressed',String(option===btn));
      update();
    });
    options.append(btn);
  }
  topic.addEventListener('input',update);
  content.addEventListener('input',update);
  form.append(options,titleLabel,bodyLabel,status,save);
  grid.append(preview,form);
  dialog.append(style,head,grid);
  const leave=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    version++;
    clearTimeout(timer);
    revoke();
    signal?.removeEventListener('abort',leave);
    dialog.remove();
  },{once:true});
  close.addEventListener('click',leave);
  signal?.addEventListener('abort',leave,{once:true});
  document.body.append(dialog);
  dialog.showModal();
  update();
}
