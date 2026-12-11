import { shiftBusinessDate } from '../../sales-inbox/business-clock.mjs';
import { addBusinessDays, nextBusinessDay, shanghaiDay } from './customer-logic.js';
import { actionButton, element, iconSvg, toast } from './ui.js';

const svgNs = 'http://www.w3.org/2000/svg';

function svgElement(tag, attrs = {}) {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS(svgNs, tag)
    : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, String(value));
  }
  return node;
}

export function segmentedTabs({ items, activeKey, onChange, ariaLabel = '切换视图' }) {
  const nav = element('div', undefined, 'segmented-tabs');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', ariaLabel);
  for (const item of items) {
    const btn = element('button', undefined, 'seg-tab');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    const selected = item.key === activeKey;
    btn.setAttribute('aria-selected', String(selected));
    if (selected) btn.classList.add('is-active');
    btn.append(element('span', item.label));
    if (item.count !== undefined && item.count !== null && item.count !== '') {
      btn.append(element('small', String(item.count), 'seg-count'));
    }
    btn.addEventListener('click', () => {
      if (item.key !== activeKey) onChange?.(item.key);
    });
    nav.append(btn);
  }
  return nav;
}

export function ringGauge({ percent = 0, valueText, label, sublabel = '', tone = 'green', size = 48 }) {
  const card = element('div', undefined, 'ring-gauge');
  card.dataset.tone = tone;
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const strokeWidth = 4.5;
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);

  const wrap = element('div', undefined, 'ring-svg-wrap');
  if (wrap.style) {
    wrap.style.width = size + 'px';
    wrap.style.height = size + 'px';
  }

  const svg = svgElement('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, class: 'ring-svg', 'aria-hidden': 'true' });
  const center = size / 2;
  svg.append(svgElement('circle', { cx: center, cy: center, r, fill: 'none', 'stroke-width': strokeWidth, class: 'ring-track' }));
  if (clamped > 0) {
    svg.append(svgElement('circle', {
      cx: center, cy: center, r, fill: 'none', 'stroke-width': strokeWidth,
      'stroke-linecap': 'round', 'stroke-dasharray': c.toFixed(2), 'stroke-dashoffset': offset.toFixed(2),
      transform: 'rotate(-90 ' + center + ' ' + center + ')',
      class: 'ring-arc', 'data-tone': tone,
    }));
  }
  const centerLabel = element('span', valueText ?? (Math.round(clamped) + '%'), 'ring-val');
  wrap.append(svg, centerLabel);

  const meta = element('div', undefined, 'ring-meta');
  meta.append(element('strong', label));
  if (sublabel) meta.append(element('small', sublabel));
  card.append(wrap, meta);
  return card;
}

export function proportionalBar({ segments = [], title = '', totalText = '' }) {
  const box = element('section', undefined, 'glass-card prop-box');
  if (title || totalText) {
    const head = element('div', undefined, 'prop-head');
    head.append(element('span', title, 'prop-title'));
    if (totalText) head.append(element('small', totalText, 'prop-total'));
    box.append(head);
  }
  const total = segments.reduce((sum, seg) => sum + Math.max(0, Number(seg.value) || 0), 0);
  const track = element('div', undefined, 'prop-bar');
  const legend = element('div', undefined, 'prop-legend');

  for (const seg of segments) {
    const val = Math.max(0, Number(seg.value) || 0);
    const pct = total > 0 ? Math.round((val / total) * 100) : 0;
    if (val > 0) {
      const slice = element('div', pct >= 14 ? (seg.shortLabel || seg.label) + ' ' + pct + '%' : '', 'prop-seg');
      if (slice.style) slice.style.flexGrow = String(val);
      slice.dataset.tone = seg.tone || 'brand';
      slice.title = seg.label + '：' + val + '（' + pct + '%）';
      track.append(slice);
    }
    const item = element('span', undefined, 'prop-dot-item');
    const dot = element('i', undefined, 'prop-dot');
    dot.dataset.tone = seg.tone || 'brand';
    item.append(dot, element('span', seg.label + ' ' + (total > 0 ? pct + '%' : val)));
    legend.append(item);
  }
  if (!total) track.append(element('div', '暂无数据', 'prop-empty'));
  box.append(track, legend);
  return box;
}

export function miniBarChart({ values = [], leftLabel = '', leftValue = '', rightLabel = '', rightValue = '' }) {
  const box = element('div', undefined, 'mini-chart-box glass-card');
  const row = element('div', undefined, 'mini-chart-row');
  if (leftLabel || leftValue) {
    const left = element('div', undefined, 'mini-chart-stat');
    if (leftLabel) left.append(element('small', leftLabel));
    if (leftValue) left.append(element('strong', leftValue));
    row.append(left);
  }
  const bars = element('div', undefined, 'mini-bars');
  const max = Math.max(1, ...values.map(v => Number(v?.value ?? v) || 0));
  for (const entry of values) {
    const num = Number(entry?.value ?? entry) || 0;
    const h = Math.max(10, Math.round((num / max) * 100));
    const bar = element('span', undefined, 'mini-bar');
    if (bar.style) bar.style.height = h + '%';
    if (entry?.label) bar.title = entry.label + '：' + num;
    if (entry?.active) bar.classList.add('is-active');
    bars.append(bar);
  }
  row.append(bars);
  if (rightLabel || rightValue) {
    const right = element('div', undefined, 'mini-chart-stat is-right');
    if (rightLabel) right.append(element('small', rightLabel));
    if (rightValue) right.append(element('strong', rightValue));
    row.append(right);
  }
  box.append(row);
  return box;
}

export function activityHeatmap({ cells = [], title = '' }) {
  const box = element('section', undefined, 'glass-card heatmap-box');
  if (title) box.append(element('div', title, 'heatmap-title'));
  const grid = element('div', undefined, 'heatmap-grid');
  const max = Math.max(1, ...cells.map(c => Number(c?.value ?? c) || 0));
  for (const cell of cells) {
    const val = Number(cell?.value ?? cell) || 0;
    const ratio = val / max;
    const level = val <= 0 ? 0 : ratio >= 0.75 ? 4 : ratio >= 0.5 ? 3 : ratio >= 0.25 ? 2 : 1;
    const dot = element('span', undefined, 'heatmap-cell');
    dot.dataset.level = String(level);
    if (cell?.label) dot.title = cell.label + '：' + val;
    grid.append(dot);
  }
  box.append(grid);
  return box;
}

export function quickDateChips({ input, baseDate, minDate, onPick }) {
  const base = baseDate || shanghaiDay();
  const earliest = minDate || nextBusinessDay();
  const nextBiz = nextBusinessDay();
  const plus3Biz = addBusinessDays(base, 3);
  const plus7Days = shiftBusinessDate(base, 7);
  const presets = [
    { label: '明天', value: nextBiz >= earliest ? nextBiz : earliest },
    { label: '+3 工作日', value: plus3Biz >= earliest ? plus3Biz : earliest },
    { label: '+7 天', value: plus7Days >= earliest ? plus7Days : earliest },
  ];
  const bar = element('div', undefined, 'quick-chips');
  const buttons = [];
  function syncActive() {
    for (const { button, value } of buttons) {
      button.setAttribute('aria-pressed', String(input.value === value));
    }
  }
  for (const preset of presets) {
    const btn = actionButton(preset.label, () => {
      input.value = preset.value;
      syncActive();
      onPick?.(preset.value);
    });
    btn.classList.add('quick-chip');
    btn.setAttribute('aria-pressed', String(input.value === preset.value));
    buttons.push({ button: btn, value: preset.value });
    bar.append(btn);
  }
  input.addEventListener('change', syncActive);
  input.addEventListener('input', syncActive);
  return bar;
}

export function tagPillBar({ systemTags = [], productTags = [], customTags = [], suggestions = null, readOnly = false, onSave }) {
  const wrap = element('div', undefined, 'tag-bar-wrap');
  const pills = element('div', undefined, 'tag-pills');

  for (const label of systemTags) {
    pills.append(element('span', label, 'tag-pill is-system'));
  }
  for (const label of productTags) {
    const chip = element('span', undefined, 'tag-pill is-product');
    chip.append(element('span', label));
    if (!readOnly && onSave) {
      const rm = element('button', '×', 'tag-remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', '移除产品标签 ' + label);
      rm.addEventListener('click', () => {
        const nextProducts = productTags.filter(item => item !== label);
        void commitTags(customTags, nextProducts);
      });
      chip.append(rm);
    }
    pills.append(chip);
  }
  for (const label of customTags) {
    const chip = element('span', undefined, 'tag-pill is-custom');
    chip.append(element('span', label));
    if (!readOnly && onSave) {
      const rm = element('button', '×', 'tag-remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', '删除自定义标签 ' + label);
      rm.addEventListener('click', () => {
        const nextCustom = customTags.filter(item => item !== label);
        void commitTags(nextCustom, productTags);
      });
      chip.append(rm);
    }
    pills.append(chip);
  }

  let saving = false;
  let editorOpen = false;
  const editor = element('div', undefined, 'tag-inline-editor glass-well');
  editor.hidden = true;

  async function commitTags(nextCustom, nextProducts) {
    if (saving || readOnly || !onSave) return;
    saving = true;
    wrap.classList.add('is-busy');
    try {
      await onSave({ customTags: nextCustom, productTags: nextProducts });
    } finally {
      saving = false;
      wrap.classList.remove('is-busy');
    }
  }

  if (!readOnly && onSave) {
    const addBtn = element('button', '+ 标签', 'tag-pill tag-add-trigger');
    addBtn.type = 'button';
    addBtn.setAttribute('aria-expanded', 'false');
    addBtn.addEventListener('click', () => {
      editorOpen = !editorOpen;
      editor.hidden = !editorOpen;
      addBtn.setAttribute('aria-expanded', String(editorOpen));
      if (editorOpen) input.focus();
    });
    pills.append(addBtn);

    const inputRow = element('form', undefined, 'tag-input-row');
    const input = element('input');
    input.type = 'text';
    input.placeholder = '输入自定义标签（≤20字，最多15个）';
    input.maxLength = 20;
    input.setAttribute('aria-label', '自定义标签名');
    const submitBtn = element('button', '添加', 'action primary');
    submitBtn.type = 'submit';
    inputRow.append(input, submitBtn);

    function submitNewTag() {
      const normalized = input.value.normalize('NFKC').trim();
      if (!normalized) return;
      if (Array.from(normalized).length > 20) return toast('单个标签最多 20 个字');
      const exists = customTags.some(item => item.normalize('NFKC').toLowerCase() === normalized.toLowerCase());
      if (exists) { input.value = ''; return toast('已有相同标签'); }
      if (customTags.length >= 15) return toast('每位客户最多 15 个自定义标签');
      input.value = '';
      void commitTags([...customTags, normalized], productTags);
    }
    inputRow.addEventListener('submit', event => {
      event.preventDefault();
      submitNewTag();
    });
    editor.append(inputRow);

    const hotList = (suggestions?.customHot || []).filter(item => {
      const word = String(item?.tag || '').trim();
      return word && !customTags.some(existing => existing.toLowerCase() === word.toLowerCase());
    });
    if (hotList.length) {
      const hotGroup = element('div', undefined, 'tag-suggest-group');
      hotGroup.append(element('small', '团队常用（点击即加）'));
      const hotRow = element('div', undefined, 'tag-suggest-chips');
      for (const item of hotList.slice(0, 12)) {
        const chip = element('button', '+ ' + item.tag, 'tag-suggest-chip');
        chip.type = 'button';
        chip.addEventListener('click', () => {
          if (customTags.length >= 15) return toast('每位客户最多 15 个自定义标签');
          void commitTags([...customTags, item.tag], productTags);
        });
        hotRow.append(chip);
      }
      hotGroup.append(hotRow);
      editor.append(hotGroup);
    }

    const availProducts = (suggestions?.productTags || []).filter(p => !productTags.includes(p));
    if (availProducts.length) {
      const prodGroup = element('div', undefined, 'tag-suggest-group');
      prodGroup.append(element('small', '意向产品'));
      const prodRow = element('div', undefined, 'tag-suggest-chips');
      for (const prod of availProducts) {
        const chip = element('button', '+ ' + prod, 'tag-suggest-chip is-product');
        chip.type = 'button';
        chip.addEventListener('click', () => void commitTags(customTags, [...productTags, prod]));
        prodRow.append(chip);
      }
      prodGroup.append(prodRow);
      editor.append(prodGroup);
    }
  }

  wrap.append(pills);
  if (!readOnly && onSave) wrap.append(editor);
  return wrap;
}

export function decisionSheet({
  title,
  badgeText = '',
  badgeTone = 'amber',
  prompt = '',
  evidenceText = '',
  copyable = false,
  reasonText = '',
  options = [],
  initialValue = '',
  primaryLabel = '确认执行 →',
  dangerLabel = '',
  cancelLabel = '取消',
  onPrimary,
  onDanger,
  signal,
}) {
  const dialog = element('dialog', undefined, 'decision-sheet');
  dialog.dataset.tone = badgeTone;
  dialog.setAttribute('aria-label', title || '确认操作');

  const head = element('div', undefined, 'sheet-head');
  const titleWrap = element('div', undefined, 'sheet-title-wrap');
  if (badgeText) {
    const badge = element('span', badgeText, 'status-badge');
    badge.dataset.tone = badgeTone;
    titleWrap.append(badge);
  }
  titleWrap.append(element('h2', title));
  const closeIcon = element('button', undefined, 'sheet-close');
  closeIcon.type = 'button';
  closeIcon.setAttribute('aria-label', '关闭');
  closeIcon.append(iconSvg('x', 13));
  head.append(titleWrap, closeIcon);
  dialog.append(head);

  if (prompt) dialog.append(element('p', prompt, 'sheet-prompt'));

  if (evidenceText) {
    const well = element('div', undefined, 'glass-well sheet-well');
    const wellHead = element('div', undefined, 'sheet-well-head');
    wellHead.append(element('small', '依据内容'));
    if (copyable) {
      const copyBtn = element('button', '复制', 'sheet-copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(evidenceText);
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制'; }, 1600);
        } catch {
          toast('请长按下方文字复制');
        }
      });
      wellHead.append(copyBtn);
    }
    well.append(wellHead, element('p', evidenceText, 'sheet-evidence pre-line'));
    dialog.append(well);
  }

  if (reasonText) dialog.append(element('p', reasonText, 'sheet-reason'));

  let selectedValue = initialValue || options[0]?.value || '';
  if (options.length) {
    const cards = element('div', undefined, 'radio-cards');
    const cardNodes = [];
    for (const opt of options) {
      const card = element('button', undefined, 'radio-card');
      card.type = 'button';
      card.setAttribute('role', 'radio');
      const isSelected = opt.value === selectedValue;
      card.setAttribute('aria-checked', String(isSelected));
      if (isSelected) card.classList.add('is-selected');
      const top = element('div', undefined, 'radio-card-top');
      const indicator = element('span', undefined, 'radio-indicator');
      if (isSelected) indicator.append(iconSvg('check', 10));
      top.append(element('strong', opt.title), indicator);
      card.append(top);
      if (opt.desc) card.append(element('small', opt.desc));
      card.addEventListener('click', () => {
        selectedValue = opt.value;
        for (const item of cardNodes) {
          const active = item.value === selectedValue;
          item.node.setAttribute('aria-checked', String(active));
          item.node.classList.toggle('is-selected', active);
          const ind = item.node.querySelector('.radio-indicator');
          if (active) ind.replaceChildren(iconSvg('check', 10));
          else ind.replaceChildren();
        }
      });
      cardNodes.push({ value: opt.value, node: card });
      cards.append(card);
    }
    dialog.append(cards);
  }

  const alertNode = element('p', '', 'form-error');
  alertNode.setAttribute('role', 'alert');
  dialog.append(alertNode);

  const actions = element('div', undefined, 'sheet-actions');
  const cancelBtn = actionButton(cancelLabel, () => dialog.close('cancel'));
  cancelBtn.classList.add('sheet-btn-muted');
  actions.append(cancelBtn);

  let dangerBtn = null;
  if (dangerLabel && onDanger) {
    dangerBtn = actionButton(dangerLabel, () => runAction(onDanger));
    dangerBtn.classList.add('sheet-btn-danger');
    actions.append(dangerBtn);
  }

  const primaryBtn = actionButton(primaryLabel, () => runAction(onPrimary));
  primaryBtn.classList.add('action', 'primary', 'sheet-btn-primary');
  actions.append(primaryBtn);
  dialog.append(actions);

  let busy = false;
  function setBusyState(next) {
    busy = next;
    cancelBtn.disabled = closeIcon.disabled = primaryBtn.disabled = next;
    if (dangerBtn) dangerBtn.disabled = next;
  }

  async function runAction(handler) {
    if (busy || !handler) return dialog.close('confirm');
    alertNode.textContent = '';
    setBusyState(true);
    try {
      await handler(selectedValue, () => { if (dialog.open) dialog.close('confirm'); });
      if (dialog.open) dialog.close('confirm');
    } catch (error) {
      if (!signal?.aborted) alertNode.textContent = error?.message || '操作失败，请重试';
    } finally {
      if (dialog.open) setBusyState(false);
    }
  }

  closeIcon.addEventListener('click', () => { if (!busy) dialog.close('cancel'); });
  const closeOnAbort = () => { if (dialog.open) dialog.close('abort'); };
  signal?.addEventListener('abort', closeOnAbort, { once: true });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    signal?.removeEventListener('abort', closeOnAbort);
    dialog.remove();
  }, { once: true });

  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
