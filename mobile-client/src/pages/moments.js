import { copyDraftText, draftLength, momentColumnFields, momentColumns, momentsError, redlineLabel } from '../draft-logic.js';
import { actionButton, element, emptyState, iconSvg, pageBack, toast } from '../ui.js';

// Batch 3 手机端朋友圈管家 v2：14 天养号开关 → 今日 4 档打卡节拍 & 4:4:2 配比 → 4 大教培栏目生成与合规提示。

function momentResult(result, signal) {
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
    ops.append(copy);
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
  main.className = 'crm-page';
  main.prepend(pageBack('回客户列表', back));

  const todayBox = element('section', undefined, 'sidebar-answer');
  let todayState = null;
  let activeColumn = 'case';
  let nurtureBusy = false;
  let checkinBusy = false;
  const colButtons = [];

  function syncColumnLock() {
    const nurturing = Boolean(todayState?.nurture?.active);
    if (nurturing && activeColumn === 'video_forward') activeColumn = 'daily';
    for (const item of colButtons) {
      item.btn.disabled = nurturing && item.key === 'video_forward';
      item.btn.setAttribute('aria-pressed', String(item.key === activeColumn));
    }
  }

  async function loadToday() {
    try {
      const data = await request('/moments/today', { signal });
      if (signal.aborted) return;
      todayState = data;
      drawToday();
      syncColumnLock();
    } catch { /* 接口降级时保留文案生成表单 */ }
  }

  async function toggleNurture() {
    if (nurtureBusy) return;
    nurtureBusy = true;
    try {
      const next = !todayState?.nurture?.active;
      await request('/moments/nurture', { method: 'POST', json: { active: next }, signal });
      if (signal.aborted) return;
      toast(next ? '已开启 14 天养号模式' : '已关闭养号模式');
      await loadToday();
    } catch (err) {
      if (!signal.aborted) toast(err.message || '切换养号状态失败');
    } finally {
      if (!signal.aborted) nurtureBusy = false;
    }
  }

  async function doCheckin(column) {
    if (checkinBusy) return;
    checkinBusy = true;
    try {
      await request('/moments/checkin', { method: 'POST', json: { column }, signal });
      if (signal.aborted) return;
      toast('已完成今日发圈打卡');
      await loadToday();
    } catch (err) {
      if (!signal.aborted) toast(err.message || '打卡失败');
    } finally {
      if (!signal.aborted) checkinBusy = false;
    }
  }

  async function undoCheckin(id) {
    if (checkinBusy || !id) return;
    checkinBusy = true;
    try {
      await request('/moments/checkin/' + encodeURIComponent(id) + '/undo', { method: 'POST', json: {}, signal });
      if (signal.aborted) return;
      toast('已撤销该条打卡');
      await loadToday();
    } catch (err) {
      if (!signal.aborted) toast(err.message || '撤销失败');
    } finally {
      if (!signal.aborted) checkinBusy = false;
    }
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
        : '新号或降权号可开启 14 天养号期保护账号权重', 'detail-meta')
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
    rHead.append(element('h2', '今日 4 档发圈打卡'), element('span', doneCount + ' / ' + (todayState.slots?.length || 4), 'status-badge ' + (doneCount >= 2 ? 'ok' : '')));
    rhythmCard.append(rHead);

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
      mainCol.append(sh, element('strong', slot.label || ''));
      card.append(mainCol);
      if (!slot.done) {
        const col = /视频号/.test(slot.label || '') ? (nurturing ? 'daily' : 'video_forward') : /案例/.test(slot.label || '') ? 'case' : 'insight';
        const btn = actionButton('标记已发', () => doCheckin(col));
        btn.classList.add('quiet', 'inline-mini-btn');
        card.append(btn);
      }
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
      for (const [val, color] of [[promo, '#f59e0b'], [daily, '#266df0'], [cases, '#18a058']]) {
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
      for (const c of todayState.checkins.slice(0, 4)) {
        const label = momentColumns.find(x => x.key === c.column)?.label || c.column;
        const undoBtn = actionButton('撤销 · ' + label, () => undoCheckin(c.id));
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
  fields.append(colGrid);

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
  form.append(fields, status, generate);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (generate.disabled) return;
    let locked = false;
    try {
      const chosen = presets.filter(input => input.checked).map(input => input.value);
      const json = momentColumnFields(activeColumn, chosen, product.value, extra.value);
      fields.disabled = generate.disabled = true;
      generate.textContent = '生成中…';
      status.textContent = '正在结合知识库生成并校验红线…';
      results.replaceChildren();
      const result = await request('/moments/draft', { method: 'POST', json, signal, timeoutMs: 35000 });
      if (signal.aborted) return;
      results.replaceChildren(momentResult(result, signal));
      status.textContent = '已生成 ' + (result.drafts?.length || 0) + ' 条文案';
      generate.textContent = '重新生成';
    } catch (error) {
      if (signal.aborted) return;
      const action = momentsError(error);
      locked = action.disabled;
      status.textContent = action.message;
      generate.textContent = action.retry ? '重试生成' : '生成文案';
    } finally {
      fields.disabled = false;
      generate.disabled = locked;
      syncColumnLock();
    }
  });

  main.append(todayBox, form, results);
  show(main);
  window.scrollTo(0, 0);
  void loadToday();
}
