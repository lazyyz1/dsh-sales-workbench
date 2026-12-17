import test from 'node:test';
import assert from 'node:assert/strict';
import { openSpeakerReview } from '../mobile-client/src/speaker-review.js';

// 最小的假 DOM：只实现核对弹窗用到的节点能力，检查交互，不依赖浏览器。
class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], attrs: {}, dataset: {}, listeners: {}, className: '',
      hidden: false, disabled: false, value: '', checked: false, scrollTop: 0 });
    if (tag === 'select') { this.options = []; this.selectedIndex = -1; }
  }
  set textContent(text) { this.children = text == null ? [] : [{ text: String(text) }]; }
  get textContent() { return this.children.map(c => c.text ?? c.textContent).join(''); }
  append(...items) { for (const item of items) { const n = typeof item === 'string' ? { text: item } : item; n.parent = this; this.children.push(n); } }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  replaceWith(...items) { const list = this.parent.children; const i = list.indexOf(this); list.splice(i, 1, ...items); items.forEach(n => { n.parent = this.parent; }); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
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
  get value() { return this.options ? this.options[this.selectedIndex]?.value ?? '' : this._value; }
  set value(v) { if (this.options) this.selectedIndex = this.options.findIndex(o => o.value === v); else this._value = v; }
  matches(selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      const data = /^\[data-index="(\d+)"\]$/.exec(part);
      if (data) return this.dataset.index === data[1];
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
  remove() { const list = this.owner.options; const i = list.indexOf(this); list.splice(i, 1); if (this.owner.selectedIndex >= list.length) this.owner.selectedIndex = list.length - 1; }
}
const doc = { body: new Node('body'), createElement: tag => new Node(tag), querySelector: () => null };
let confirmAnswer = true, confirms = [];
Object.assign(globalThis, { document: doc, Option, window: { confirm: message => { confirms.push(message); return confirmAnswer; } } });

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const textOf = n => n.textContent;
function find(root, text, tag = 'BUTTON') {
  const hit = root.all(tag).find(n => textOf(n).startsWith(text) && !hiddenUp(n));
  assert.ok(hit, '找不到：' + text);
  return hit;
}
const hiddenUp = n => { for (let x = n; x; x = x.parent) if (x.hidden) return true; return false; };
const click = n => { assert.ok(!n.disabled, '按钮被禁用：' + textOf(n)); n.onclick?.(); };

const lines = [
  { label: '销售顾问', name: '小兰', side: '我方', job: '', scene: '客户沟通', primary: false, text: '我是小兰。' },
  { label: '陈老师', name: '陈老师', side: '客户方', job: '', scene: '客户沟通', primary: false, text: '希望先看演示。' },
  { label: '发言人4', name: '发言人4', side: '待确认', job: '', scene: '客户沟通', primary: false, text: '好的。' },
];
const preview = (more = {}) => ({ lines: lines.map(row => ({ ...row })), mode: 'model', document: true, token: 't1', version: 0,
  title: '多人访谈', occurredAt: '2026-12-09T02:01:00.000Z', contacts: [], ...more });
const md = { name: 'a.md', size: 20, text: async () => '**陈老师**\n你好' };

async function open({ replies = [preview()], file = md, onSaved } = {}) {
  confirmAnswer = true; confirms = [];
  doc.body.children = [];
  const calls = [];
  const request = async (path, { json }) => {
    calls.push(json);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(json) : next;
  };
  openSpeakerReview({ id: 'c1', request, file, onSaved });
  await tick(); await tick();
  const dialog = doc.body.children.at(-1);
  const main = dialog.querySelector('.sp-main');
  const editor = () => main.querySelector('.sp-edit');
  const showList = () => click(find(main, '预览全部发言'));
  const turnButton = i => main.querySelector('[data-index="' + i + '"]').all('BUTTON')[0];
  return { dialog, main, calls, editor, showList, turnButton, save: find(dialog, '确认并入档'),
    status: dialog.querySelector('.sp-status') };
}

test('没改动时直接关闭；有改动后关闭和 Esc 都先确认，取消确认则保留弹窗', async () => {
  let s = await open();
  click(find(s.dialog, '关闭'));
  assert.equal(s.dialog.open, false);
  assert.equal(confirms.length, 0);

  s = await open();
  s.showList();
  click(s.turnButton(2));
  s.editor().querySelector('input').value = '王老师';
  s.editor().onsubmit({ preventDefault() {} });
  confirmAnswer = false;
  click(find(s.dialog, '关闭'));
  assert.equal(s.dialog.open, true);
  const esc = s.dialog.dispatch('cancel', { prevented: false, preventDefault() { this.prevented = true; } });
  assert.equal(esc.prevented, true);
  assert.equal(s.dialog.open, true);
  assert.equal(confirms.length, 2);
  confirmAnswer = true;
  s.dialog.dispatch('cancel', { preventDefault() {} });
  assert.equal(s.dialog.open, false);
});

test('编辑中勾选其他段不丢输入；翻到别处前提示，拒绝则编辑框保留', async () => {
  const s = await open();
  s.showList();
  click(s.turnButton(2));
  const name = s.editor().querySelector('input');
  name.value = '王老师';
  const box = s.main.querySelector('[data-index="0"]').querySelector('input');
  box.checked = true; box.onchange();
  assert.equal(s.editor().querySelector('input'), name);
  assert.equal(name.value, '王老师');
  const range = s.editor().all('SELECT').at(-1);
  assert.equal(range.options.at(-1).text, '已勾选的 1 段');
  box.checked = false; box.onchange();
  assert.equal(range.options.length, 3);

  confirmAnswer = false;
  click(s.turnButton(1));
  assert.equal(s.editor().querySelector('input').value, '王老师');
  click(find(s.main, '收起对话'));
  assert.ok(s.editor());
  assert.equal(confirms.length, 2);
  confirmAnswer = true;
  click(s.turnButton(1));
  assert.equal(s.main.querySelector('[data-index="1"]').querySelector('.sp-edit') !== null, true);
});

test('有编辑框时保存按钮说明原因，应用或取消后恢复', async () => {
  const s = await open();
  const hint = s.status.all('BUTTON').find(n => textOf(n).startsWith('先点「应用修改」'));
  assert.equal(s.save.disabled, false);
  assert.equal(hint.hidden, true);
  s.showList();
  click(s.turnButton(0));
  assert.equal(s.save.disabled, true);
  assert.equal(hint.hidden, false);
  click(find(s.editor(), '取消'));
  assert.equal(s.save.disabled, false);
  assert.equal(hint.hidden, true);
});

test('缺少或晚于现在的沟通时间：不提交，标出时间框并聚焦', async () => {
  const s = await open({ replies: [preview({ occurredAt: '' })] });
  const when = s.main.querySelector('input');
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
  const s = await open({ replies: [preview(), changed, preview({ token: 't2', version: 1 }), json => (saved = json, { recordingId: 'md-1' })],
    onSaved: receipt => { saved.receipt = receipt; } });
  s.showList();
  click(s.turnButton(2));
  s.editor().querySelector('input').value = '王老师';
  s.editor().onsubmit({ preventDefault() {} });
  click(s.save); await tick();
  assert.equal(s.dialog.open, true);
  const resolve = find(s.status, '载入最新版本并保留');
  assert.equal(resolve.hidden, false);
  click(resolve); await tick(); await tick();
  assert.match(textOf(s.status), /保留你的修改/);
  assert.equal(resolve.hidden, true);
  assert.match(textOf(s.turnButton(2)), /王老师/);
  click(s.save); await tick();
  assert.equal(saved.token, 't2');
  assert.equal(saved.version, 1);
  assert.equal(saved.choices[saved.indices[2]][0], '王老师');
  assert.equal(s.dialog.open, false);
});

test('分析失败可原地重试；文件格式错误不给重试', async () => {
  const s = await open({ replies: [Object.assign(new Error('请求超时，请稍后重试。'), { code: 'REQUEST_TIMEOUT' }), preview()] });
  assert.match(textOf(s.main), /请求超时/);
  click(find(s.main, '重试')); await tick(); await tick();
  assert.ok(find(s.main, '预览全部发言'));

  const bad = await open({ file: { name: 'a.txt', size: 5, text: async () => '' } });
  assert.match(textOf(bad.main), /不超过 1 MB/);
  assert.equal(bad.main.all('BUTTON').some(n => textOf(n) === '重试'), false);
  assert.equal(bad.calls.length, 0);
});

test('等待分析时显示已等待秒数，可直接取消', async () => {
  confirmAnswer = true; confirms = [];
  doc.body.children = [];
  openSpeakerReview({ id: 'c1', request: () => new Promise(() => {}), file: md });
  await tick();
  const dialog = doc.body.children.at(-1);
  assert.match(textOf(dialog.querySelector('.sp-main')), /已等待 0 秒/);
  click(find(dialog, '取消'));
  assert.equal(dialog.open, false);
  assert.equal(confirms.length, 0);
});
