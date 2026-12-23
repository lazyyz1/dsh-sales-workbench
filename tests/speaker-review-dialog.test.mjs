import test from 'node:test';
import assert from 'node:assert/strict';
import { openSpeakerReview } from '../mobile-client/src/speaker-review.js';

// 最小的假 DOM：只实现核对弹窗用到的节点能力，检查交互，不依赖浏览器。
class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], attrs: {}, dataset: {}, listeners: {}, className: '',
      hidden: false, disabled: false, checked: false, scrollTop: 0 });
    if (tag === 'select') { this.options = []; this.selectedIndex = -1; }
  }
  set textContent(text) { this.children = text == null ? [] : [{ text: String(text) }]; }
  get textContent() { return this.children.map(c => c.text ?? c.textContent).join(''); }
  append(...items) { for (const item of items) { const n = typeof item === 'string' ? { text: item } : item; n.parent = this; this.children.push(n); } }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) {
    if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())];
    delete this.attrs[k];
  }
  addEventListener(type, fn, options) { (this.listeners[type] ??= []).push({ fn, once: options?.once }); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(l => l.fn !== fn); }
  dispatch(type, event = {}) {
    for (const l of [...(this.listeners[type] || [])]) { if (l.once) this.removeEventListener(type, l.fn); l.fn(event); }
    return event;
  }
  scrollIntoView() {}
  focus() { doc.activeElement = this; }
  showModal() { this.open = true; }
  close() { if (!this.open) return; this.open = false; this.dispatch('close'); }
  add(option) { option.owner = this; this.options.push(option); if (this.selectedIndex < 0) this.selectedIndex = 0; }
  get value() { return this.options ? this.options[this.selectedIndex]?.value ?? '' : this._value ?? ''; }
  set value(v) { if (this.options) this.selectedIndex = this.options.findIndex(o => o.value === v); else this._value = v; }
  matches(selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      const data = /^\[data-([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (data) return data[2] === undefined ? data[1] in this.dataset : this.dataset[data[1]] === data[2];
      if (part.startsWith('.')) return this.className.split(' ').includes(part.slice(1));
      return this.tagName === part.toUpperCase();
    });
  }
  all(selector) {
    const out = [];
    const walk = n => { for (const c of n.children || []) if (c instanceof Node) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.all(selector)[0] || null; }
}
class Option {
  constructor(text, value = text) { Object.assign(this, { text, value }); }
  remove() { const list = this.owner.options; list.splice(list.indexOf(this), 1); if (this.owner.selectedIndex >= list.length) this.owner.selectedIndex = list.length - 1; }
}
const doc = { body: new Node('body'), createElement: tag => new Node(tag), querySelector: () => null };
let confirms = [];
const fail = () => assert.fail('不得使用浏览器自带弹窗');
Object.assign(globalThis, { document: doc, Option, window: { confirm: fail, alert: fail, prompt: fail } });
// 页内确认框：记录问题，再点确定或取消。
async function answer(yes) {
  const asked = doc.body.children.filter(node => node.className === 'page-dialog');
  assert.equal(asked.length, 1, '同一时间只出现一个确认框');
  confirms.push(asked[0].querySelector('.pd-text').textContent);
  asked[0].querySelector(yes ? '.pd-ok' : '.pd-cancel').onclick();
  await tick();
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const textOf = n => n.textContent;
const hiddenUp = n => { for (let x = n; x; x = x.parent) if (x.hidden) return true; return false; };
function find(root, text, tag = 'BUTTON') {
  const hit = root.all(tag).find(n => textOf(n).startsWith(text) && !hiddenUp(n));
  assert.ok(hit, '找不到：' + text);
  return hit;
}
const click = n => { assert.ok(!n.disabled, '按钮被禁用：' + textOf(n)); n.onclick?.(); };
const submitForm = form => form.onsubmit({ preventDefault() {} });

const base = [
  { label: '销售顾问', name: '小兰', side: '我方', job: '', scene: '客户沟通', primary: false, text: '我是小兰。' },
  { label: '陈老师', name: '陈老师', side: '客户方', job: '', scene: '客户沟通', primary: false, text: '希望先看演示。' },
  { label: '发言人4', name: '发言人4', side: '待确认', job: '', scene: '客户沟通', primary: false, text: '好的。' },
];
const many = n => Array.from({ length: n }, (_, i) => ({ ...base[i % 3], text: '第' + (i + 1) + '段' }));
const preview = (more = {}) => ({ lines: base.map(row => ({ ...row })), mode: 'model', document: true, token: 't1', version: 0,
  title: '多人访谈', occurredAt: '2026-12-09T02:01:00.000Z', contacts: [], ...more });
const md = { name: 'a.md', size: 20, text: async () => '**陈老师**\n你好' };

async function open({ replies = [preview()], file = md, onSaved, extra = {} } = {}) {
  confirms = [];
  doc.body.children = [];
  const calls = [];
  const request = async (path, { json }) => {
    calls.push(json);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(json) : next;
  };
  openSpeakerReview({ id: 'c1', request, file, onSaved, ...extra });
  await tick(); await tick();
  const dialog = doc.body.children.at(-1);
  const scroll = dialog.querySelector('.sp-scroll');
  const panel = dialog.querySelector('.sp-panel');
  const row = i => scroll.querySelector('[data-index="' + i + '"]');
  return { dialog, scroll, panel, calls, row,
    save: dialog.querySelector('.sp-primary'),
    closeButton: dialog.all('BUTTON').find(n => n.getAttribute('aria-label') === '关闭'),
    status: dialog.querySelector('.sp-status'),
    form: () => panel.querySelector('form'),
    nameInput: () => panel.querySelector('input'),
    openRow: i => click(row(i).querySelector('.sp-avatar')) };
}

test('没改动时直接关闭；有改动后关闭和 Esc 都先确认，取消确认则保留弹窗', async () => {
  let s = await open();
  click(s.closeButton);
  assert.equal(s.dialog.open, false);
  assert.equal(confirms.length, 0);

  s = await open();
  s.openRow(1);
  s.nameInput().value = '陈校长';
  submitForm(s.form());
  click(s.closeButton);
  await answer(false);
  assert.equal(s.dialog.open, true);
  const esc = s.dialog.dispatch('cancel', { prevented: false, preventDefault() { this.prevented = true; } });
  assert.equal(esc.prevented, true);
  // 确认框还开着时再按一次 Esc，不叠第二个。
  s.dialog.dispatch('cancel', { preventDefault() {} });
  await answer(false);
  assert.equal(s.dialog.open, true);
  assert.equal(confirms.length, 2);
  s.dialog.dispatch('cancel', { preventDefault() {} });
  await answer(true);
  assert.equal(s.dialog.open, false);
});

test('修改面板固定在底部：翻页、多选都不丢已输入内容；换到别的面板前先确认', async () => {
  const s = await open({ replies: [preview({ lines: many(130) })] });
  s.openRow(1);
  const name = s.nameInput();
  name.value = '陈校长';
  click(find(s.scroll, '下一页'));
  assert.ok(s.row(61));
  assert.equal(s.nameInput(), name);
  click(find(s.scroll, '上一页'));
  s.row(4).onclick();
  click(find(s.row(4), '多选'));
  assert.equal(s.dialog.querySelector('.sp-pickbar').hidden, false);
  assert.equal(s.nameInput(), name);
  assert.equal(name.value, '陈校长');
  assert.equal(s.panel.querySelector('select').options.at(-1).text, '已选的 1 段');

  s.openRow(7);
  await answer(false);
  assert.match(textOf(s.panel.querySelector('b')), /第 2 段/);
  assert.equal(s.nameInput().value, '陈校长');
  assert.equal(confirms.length, 1);
  s.openRow(7);
  await answer(true);
  assert.match(textOf(s.panel.querySelector('b')), /第 8 段/);
});

test('有修改面板时保存按钮说明原因，应用或取消后恢复', async () => {
  const s = await open();
  const hint = s.status.all('BUTTON').find(n => textOf(n).startsWith('先点修改面板'));
  assert.equal(s.save.disabled, false);
  assert.equal(hint.hidden, true);
  s.openRow(1);
  assert.equal(s.save.disabled, true);
  assert.equal(hint.hidden, false);
  click(find(s.panel, '取消'));
  assert.equal(s.save.disabled, false);
  assert.equal(hint.hidden, true);
  assert.equal(s.panel.hidden, true);
});

test('缺少或晚于现在的沟通时间：不提交，标出时间框并聚焦', async () => {
  const s = await open({ replies: [preview({ occurredAt: '' })] });
  const when = s.scroll.querySelector('input');
  click(s.save);
  assert.equal(s.calls.length, 1);
  assert.match(textOf(s.status), /请先填写沟通开始时间/);
  assert.equal(when.getAttribute('aria-invalid'), 'true');
  assert.equal(doc.activeElement, when);
  when.value = '2999-01-01T10:00'; when.oninput();
  assert.equal(when.hasAttribute('aria-invalid'), false);
  click(s.save);
  assert.match(textOf(s.status), /不能晚于现在/);
  assert.equal(s.calls.length, 1);
});

test('提交遇到 409：保留修改，载入最新版本后用新令牌再提交', async () => {
  const changed = Object.assign(new Error('转写已更新，请重新打开。'), { code: 'TRANSCRIPT_CHANGED' });
  let saved;
  const s = await open({ replies: [preview(), changed, preview({ token: 't2', version: 1 }), json => (saved = json, { recordingId: 'md-1' })] });
  s.openRow(1);
  s.nameInput().value = '陈校长';
  submitForm(s.form());
  click(s.save); await tick();
  assert.equal(s.dialog.open, true);
  const resolve = find(s.status, '载入最新版本并保留');
  click(resolve); await tick(); await tick();
  assert.match(textOf(s.status), /保留你的修改/);
  assert.equal(resolve.hidden, true);
  assert.match(textOf(s.row(1)), /陈校长/);
  click(s.save); await tick();
  assert.equal(saved.token, 't2');
  assert.equal(saved.version, 1);
  assert.equal(saved.choices[saved.indices[1]][0], '陈校长');
  assert.equal(s.dialog.open, false);
});

test('分析失败可原地重试；文件格式错误不给重试', async () => {
  const s = await open({ replies: [Object.assign(new Error('请求超时，请稍后重试。'), { code: 'REQUEST_TIMEOUT' }), preview()] });
  assert.match(textOf(s.scroll), /请求超时/);
  click(find(s.scroll, '重试')); await tick(); await tick();
  assert.ok(s.row(0));

  const bad = await open({ file: { name: 'a.txt', size: 5, text: async () => '' } });
  assert.match(textOf(bad.scroll), /不超过 1 MB/);
  assert.equal(bad.scroll.all('BUTTON').some(n => textOf(n) === '重试'), false);
  assert.equal(bad.calls.length, 0);
});

test('等待分析时显示已等待秒数，可直接取消', async () => {
  confirms = [];
  doc.body.children = [];
  openSpeakerReview({ id: 'c1', request: () => new Promise(() => {}), file: md });
  await tick();
  const dialog = doc.body.children.at(-1);
  assert.match(textOf(dialog.querySelector('.sp-scroll')), /已等待 0 秒/);
  click(find(dialog, '取消'));
  assert.equal(dialog.open, false);
  assert.equal(confirms.length, 0);
});

test('按标签批量改人，再撤销恢复；快捷人员不列原始编号标签', async () => {
  const s = await open({ replies: [preview({ lines: many(9), contacts: [{ name: '李俊恒', side: '我方' }] })] });
  const chip = s.scroll.all('BUTTON').find(n => n.className.includes('sp-chip') && textOf(n).includes('发言人4'));
  click(chip);
  assert.match(textOf(s.panel), /修改「发言人4」的全部发言/);
  const quick = s.panel.querySelector('.sp-quick');
  assert.deepEqual(quick.all('B').map(textOf), ['小兰', '陈老师', '李俊恒']);
  assert.equal(s.panel.querySelector('select').selectedIndex, 1);
  s.nameInput().value = '小周';
  click(find(s.panel.querySelector('.sp-seg'), '我方'));
  submitForm(s.form());
  assert.equal([2, 5, 8].every(i => /小周/.test(textOf(s.row(i)))), true);
  assert.equal(s.row(2).dataset.side, 'out');
  const undo = find(s.dialog, '撤销');
  click(undo);
  assert.equal(s.row(2).dataset.side, 'unknown');
  assert.equal(undo.hidden, true);
});

test('待确认的发言可一键归到客户方或我方', async () => {
  const s = await open();
  click(find(s.row(2), '我方 →'));
  assert.equal(s.row(2).dataset.side, 'out');
  assert.ok(s.row(2).querySelector('.sp-avatar'));
});

test('只改一段的场景；没有客户发言的客户沟通分段会被标为存疑', async () => {
  const s = await open({ replies: [preview({ lines: many(6) })] });
  click(s.row(3));
  click(find(s.row(3), '从这里改场景'));
  click(find(s.panel.querySelector('.sp-seg'), '内部复盘'));
  s.panel.querySelector('select').selectedIndex = 1;
  submitForm(s.form());
  assert.equal(s.row(3).dataset.excluded, '1');
  assert.equal(s.row(4).dataset.excluded, undefined);
  const separators = () => s.scroll.all('BUTTON').filter(n => n.className === 'sp-sep-btn').map(textOf);
  assert.deepEqual(separators(), ['第 1–3 段 · 客户沟通 · 进入客户分析', '第 4 段 · 内部复盘 · 不进入客户分析', '第 5–6 段 · 客户沟通 · 进入客户分析']);
  assert.equal(s.scroll.all('BUTTON').some(n => n.className === 'sp-warn-pill'), false);
  assert.match(textOf(s.dialog.querySelector('.sp-summary')), /进入客户分析 5 段 · 不进入 1 段/);

  s.openRow(4);
  click(find(s.panel.querySelector('.sp-seg'), '我方'));
  s.panel.querySelector('select').selectedIndex = 0;
  submitForm(s.form());
  assert.match(separators()[2], /第 5–6 段 · 客户沟通 · 进入客户分析 · 没有客户发言/);
  const pill = s.scroll.all('BUTTON').find(n => n.className === 'sp-warn-pill');
  assert.equal(textOf(pill), '1 处客户沟通无客户发言');
  click(pill);
  assert.equal(s.row(4).dataset.target, '1');
});

test('录音和 MD 都能标客户本人，MD 写明原话可作评级依据', async () => {
  const doc1 = await open();
  doc1.openRow(1);
  assert.equal(doc1.panel.querySelector('.sp-check').hidden, false);
  assert.match(doc1.panel.querySelector('.sp-check').textContent, /原话可作评级依据/);
  const audio = await open({ file: undefined, replies: [preview({ document: false, recordingId: 'rec-1' })], extra: { recordingId: 'rec-1' } });
  audio.openRow(1);
  assert.equal(audio.panel.querySelector('.sp-check').hidden, false);
});
