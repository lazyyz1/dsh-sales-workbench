import { openMomentCard } from '../moment-card.js';
import { copyDraftText, draftLength, momentColumnFields, momentColumns, momentsError, redlineLabel } from '../draft-logic.js';
import { actionButton, element, emptyState, iconSvg, pageBack, toast } from '../ui.js';

// Batch 3 手机端朋友圈管家 v2：14 天养号开关 → 今日 4 档打卡节拍 & 4:4:2 配比 → 4 大教培栏目生成与合规提示。

function momentResult(result, signal, column) {
  const section = element('section', undefined, 'sidebar-answer');
  const head = element('div', undefined, 'card-heading');
  head.append(element('h2', '生成结果'));
  if (result.format === 'weekend_4part') head.append(element('span', '周末 4 段式', 'status-badge info'));
  section.append(head);
  if (result.knowledgeStatus === 'partial') {
    section.append(element('p', '部分知识库未读取，已参考已连通资料生成。', 'coverage warn'));
  } else if (result.knowledgeStatus && result.knowledgeStatus !== 'matched') {
    section.append(element('p', '未匹配到知识库，文案为通用版本', 'coverage'));
  }
  const references = new Map((result.knowledge || []).map(item => [item.ref, item]));
  for (const draft of result.drafts || []) {
    const card = element('article', undefined, 'detail-card draft-card');
    const content = element('p', draft.text, 'draft-text');
    card.append(element('h3', draft.style || '推荐文案'));
    if (Array.isArray(draft.redline) && draft.redline.length) {
      const warn = element('div', undefined, 'redline-warn-bar');
      const labels = draft.redline.map(r => (r.level || '提醒') + ' · ' + redlineLabel(r.category || '')).join('、');
      warn.append(iconSvg('shield', 13), element('span', '合规提醒：' + labels + '，发布前请核对措辞'));
      card.append(warn);
    }
    const copy = actionButton('复制文案', async () => {
      const status = await copyDraftText(draft.text, navigator.clipboard, () => {
        if (signal.aborted || !content.isConnected) return;
        const range = document.createRange();
        range.selectNodeContents(content);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      if (!signal.aborted && content.isConnected) toast(status === 'copied' ? '已复制文案' : '已选中文案，请长按复制');
    });
    const ops = element('div', undefined, 'inline-actions');
    if (draft.priceVerification?.priceUnverified || draft.text.includes('待核价')) {
      ops.append(element('span', '待核价 · 暂停复制', 'coverage'));
    } else ops.append(copy,actionButton('制作配图',() => openMomentCard({
      title:momentColumns.find(row=>row.key===column)?.label || '工作日常',text:draft.text,signal
    })));
    card.append(content, ops);
    if (Array.isArray(draft.refs) && draft.refs.length) {
      const refs = element('ul', undefined, 'knowledge-refs');
      for (const ref of draft.refs) {
        const source = references.get(ref);
        if (!source) continue;
        const li = element('li');
        const name = ref + ' · ' + source.title;
        let url;
        try { url = new URL(source.url); } catch { /* 缺少有效链接时保留出处文字。 */ }
        if (url && ['https:', 'http:'].includes(url.protocol)) {
          const link = element('a', name);
          Object.assign(link, { href: url.href, target: '_blank', rel: 'noopener noreferrer' });
          li.append(link);
        } else li.textContent = name;
        refs.append(li);
      }
      card.append(element('h4', '引用知识'), refs);
    }
    section.append(card);
  }
  return section;
}

export function momentsPage({ request, signal, show, back }) {
  const main = emptyState('朋友圈管家');
  main.className = 'crm-page mobile-moments';
  main.prepend(pageBack('回客户列表', back));

  const todayBox = element('section', undefined, 'sidebar-answer');
  let todayState = null;
  let activeColumn = 'daily';
  const update = element('div',undefined,'mc-save');
  update.setAttribute('role','status');
  let scheduleBusy = false;
  const columnName = () => momentColumns.find(row=>row.key===activeColumn)?.label || '工作日常';
  const check = actionButton('记已发圈',() => saveSchedule('/moments/checkin',{column:activeColumn},'正在打卡…','已记录发圈'));
  const checkHelp = element('small','发布后再打卡，按当前时间匹配最近的未完成时段。','detail-meta');
  const colButtons = [];

  function syncColumnLock() {
    const nurturing = Boolean(todayState?.nurture?.active);
    if (nurturing && activeColumn === 'video_forward') activeColumn = 'daily';
    check.textContent = '记已发圈 · ' + columnName();
    check.hidden = checkHelp.hidden = !todayState;
    check.disabled = scheduleBusy || fields.disabled;
    product.disabled = nurturing;
    for (const item of colButtons) {
      item.btn.disabled = nurturing && item.key === 'video_forward';
      item.btn.setAttribute('aria-pressed', String(item.key === activeColumn));
    }
  }

  function setScheduleBusy(text) {
    scheduleBusy = !!text;
    todayBox.inert = scheduleBusy;
    todayBox.setAttribute('aria-busy',String(scheduleBusy));
    update.replaceChildren();
    if (text) update.append(element('i',undefined,'mobile-spinner'),element('span',text));
    syncColumnLock();
  }

  async function loadToday() {
    if (scheduleBusy || signal.aborted) return;
    setScheduleBusy('正在读取今日发圈记录…');
    try {
      const data = await request('/moments/today',{signal});
      if (signal.aborted) return;
      if (!Array.isArray(data?.slots)) throw new Error('发圈记录格式不完整，请重试。');
      todayState=data;
      drawToday();
      setScheduleBusy('');
    } catch (error) {
      if (signal.aborted) return;
      todayState=null;
      todayBox.replaceChildren();
      setScheduleBusy('');
      update.append(element('span','发圈记录未更新，可继续写文案。'),actionButton('重试加载',loadToday));
    }
  }
  async function saveSchedule(path,json,pending,success) {
    if (scheduleBusy || fields.disabled || !todayState || signal.aborted) return;
    setScheduleBusy(pending);
    try {
      const data=await request(path,{method:'POST',json,signal});
      if (signal.aborted) return;
      toast(success);
      if (Array.isArray(data?.slots)) {
        todayState=data;
        drawToday();
        setScheduleBusy('');
      } else {
        setScheduleBusy('');
        await loadToday();
      }
    } catch (error) {
      if (signal.aborted) return;
      setScheduleBusy('');
      update.append(element('span',error.message || '提交结果未确认，请先核对记录。'),actionButton('重新核对',loadToday));
    }
  }
  function toggleNurture() {
    const active=!todayState?.nurture?.active;
    return saveSchedule('/moments/nurture',{active},'正在更新养号模式…',active ? '已开启 14 天养号模式' : '已关闭养号模式');
  }
  function undoCheckin(id) {
    if (id) return saveSchedule('/moments/checkin/'+encodeURIComponent(id)+'/undo',{},'正在撤销打卡…','已撤销该条打卡');
  }

  function drawToday() {
    todayBox.replaceChildren();
    if (!todayState) return;
    const nurturing = Boolean(todayState.nurture?.active);
    const nurtureBar = element('div', undefined, 'nurture-banner');
    nurtureBar.dataset.active = String(nurturing);
    const nCopy = element('div');
    nCopy.append(
      element('strong', nurturing ? '14 天养号期进行中' : '常规发圈节拍'),
      element('p', nurturing
        ? '已禁用视频号转发，请以日常人设与干货为主' + (todayState.nurture?.until ? '（至 ' + String(todayState.nurture.until).slice(0, 10) + '）' : '')
        : '开启后以工作日常为主，暂停视频号转发导语。', 'detail-meta')
    );
    const nBtn = actionButton(nurturing ? '提前结束' : '开启养号', toggleNurture);
    nBtn.classList.add('inline-mini-btn');
    nurtureBar.append(nCopy, nBtn);
    todayBox.append(nurtureBar);

    for (const w of todayState.warnings || []) {
      todayBox.append(element('p', w.message || w.code, 'coverage warn'));
    }

    const rhythmCard = element('section', undefined, 'detail-card');
    const doneCount = (todayState.slots || []).filter(s => s.done).length;
    const rHead = element('div', undefined, 'card-heading');
    rHead.append(element('h2', '今日发圈安排'), element('span', doneCount + ' / ' + todayState.slots.length, 'status-badge ' + (doneCount > 0 && doneCount === todayState.slots.length ? 'ok' : '')));
    rhythmCard.append(rHead);
    if (todayState.slots.length) {
      const progress=element('progress');
      progress.max=todayState.slots.length;
      progress.value=doneCount;
      progress.setAttribute('aria-label','今日打卡进度');
      rhythmCard.append(progress);
    }

    const grid = element('div', undefined, 'slots-timeline');
    for (const slot of todayState.slots || []) {
      const card = element('div', undefined, 'slot-card');
      card.dataset.done = String(Boolean(slot.done));
      if (slot.required) card.dataset.required = 'true';
      const mainCol = element('div', undefined, 'slot-main');
      const sh = element('div', undefined, 'slot-head');
      sh.append(
        element('span', slot.at || ''),
        element('span', slot.done ? '已打卡' : (slot.required ? '必发' : '选发'), 'status-badge ' + (slot.done ? 'ok' : slot.required ? 'warn' : ''))
      );
      const actual = slot.done && todayState.checkins?.find(entry=>entry.postedAt===slot.postedAt);
      const issued = actual && momentColumns.find(row=>row.key===actual.column)?.label;
      mainCol.append(sh, element('strong', issued || slot.label || ''));
      card.append(mainCol);
      grid.append(card);
    }
    rhythmCard.append(grid);

    if (todayState.ratio) {
      const { promo = 0, daily = 0, case: cases = 0, target, hint = '' } = todayState.ratio;
      const targetText = typeof target === 'string' && target
        ? target
        : target && typeof target === 'object'
          ? [target.promo ?? 4, target.daily ?? 4, target.case ?? 2].join(':')
          : '4:4:2';
      const sum = promo + daily + cases;
      const rRow = element('div', undefined, 'detail-meta');
      rRow.textContent = '近 10 条配比（目标 ' + targetText + '）：转发/干货 ' + promo + ' · 日常 ' + daily + ' · 案例 ' + cases;
      const bar = element('div', undefined, 'ratio-bar');
      for (const [val, color] of [[promo, '#266df0'], [daily, '#18a058'], [cases, '#f59e0b']]) {
        if (val > 0) {
          const seg = element('span');
          if (seg.style) { seg.style.flex = String(val); seg.style.background = color; }
          bar.append(seg);
        }
      }
      if (!sum) {
        const seg = element('span');
        if (seg.style) { seg.style.flex = '1'; seg.style.background = 'var(--track)'; }
        bar.append(seg);
      }
      rhythmCard.append(rRow, bar);
      if (hint) rhythmCard.append(element('p', hint, 'detail-meta'));
    }

    if (Array.isArray(todayState.checkins) && todayState.checkins.length) {
      const cList = element('div', undefined, 'inline-actions');
      for (const c of todayState.checkins) {
        const label = momentColumns.find(x => x.key === c.column)?.label || c.column;
        const undoBtn = actionButton('撤销 ' + new Date(c.postedAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}) + ' · ' + label, () => undoCheckin(c.id));
        undoBtn.classList.add('quiet', 'inline-mini-btn');
        cList.append(undoBtn);
      }
      rhythmCard.append(cList);
    }
    todayBox.append(rhythmCard);
  }

  // 4 大教培栏目文案生成表单
  const form = element('form', undefined, 'draft-form detail-card');
  form.append(element('h2', 'AI 生成教培朋友圈文案'));
  const fields = element('fieldset');

  const colGrid = element('div', undefined, 'col-grid');
  colGrid.setAttribute('role', 'group');
  colGrid.setAttribute('aria-label', '选择教培栏目');
  for (const col of momentColumns) {
    const btn = element('button', undefined, 'col-btn');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(col.key === activeColumn));
    btn.append(element('strong', col.label), element('small', col.note));
    btn.addEventListener('click', () => {
      activeColumn = col.key;
      syncColumnLock();
    });
    colButtons.push({ key: col.key, btn });
    colGrid.append(btn);
  }
  fields.append(colGrid,check,checkHelp);

  const styleGroup = element('fieldset', undefined, 'style-options');
  styleGroup.append(element('legend', '风格（选填，最多 3 种）'));
  const presets = ['自然', '简洁', '专业干货', '温暖走心'].map(style => {
    const label = element('label');
    const input = element('input');
    Object.assign(input, { type: 'checkbox', value: style });
    label.append(input, document.createTextNode(style));
    styleGroup.append(label);
    return input;
  });
  fields.append(styleGroup);

  const product = element('input');
  product.placeholder = '例如：AI 校区增长营（选填）';
  const prodLabel = element('label', '关联产品（选填）');
  prodLabel.append(product);

  const extra = element('textarea');
  extra.rows = 2;
  extra.placeholder = '补充今天的具体素材、案例数据或想强调的点…';
  const count = element('small', '0/500 字', 'field-count');
  extra.addEventListener('input', () => { count.textContent = draftLength(extra.value) + '/500 字'; });
  const extraLabel = element('label', '补充素材（选填）');
  extraLabel.append(extra, count);
  fields.append(prodLabel, extraLabel);

  const status = element('p', '', 'detail-meta');
  status.setAttribute('role', 'status');
  const generate = element('button', '生成文案', 'action primary');
  generate.type = 'submit';
  const results = element('div');
  form.append(fields, status, generate,actionButton('用自己的文字配图',() => openMomentCard({title:columnName(),text:extra.value,signal})));
  syncColumnLock();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (generate.disabled) return;
    let locked = false;
    try {
      const chosen = presets.filter(input => input.checked).map(input => input.value);
      const requestedColumn=activeColumn;
      const json = momentColumnFields(requestedColumn, chosen, product.disabled ? '' : product.value, extra.value);
      fields.disabled = generate.disabled = true;
      generate.textContent = '生成中…';
      status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span',' 正在生成朋友圈文案…'));
      form.setAttribute('aria-busy','true');
      results.replaceChildren();
      const result = await request('/moments/draft', { method: 'POST', json, signal, timeoutMs: 35000 });
      if (signal.aborted) return;
      if (!result?.drafts?.length) throw new Error('未取得有效文案，请补充素材后重试。');
      results.replaceChildren(momentResult(result, signal, requestedColumn));
      results.scrollIntoView?.({block:'start'});
      status.textContent = '已生成 ' + (result.drafts?.length || 0) + ' 条文案';
      generate.textContent = '重新生成';
    } catch (error) {
      if (signal.aborted) return;
      const action = momentsError(error);
      locked = action.disabled;
      status.textContent = action.message;
      generate.textContent = action.retry ? '重试生成' : '生成文案';
    } finally {
      form.setAttribute('aria-busy','false');
      fields.disabled = false;
      generate.disabled = locked;
      syncColumnLock();
    }
  });

  main.append(update,todayBox,form,results);
  show(main);
  window.scrollTo(0, 0);
  void loadToday();
}
