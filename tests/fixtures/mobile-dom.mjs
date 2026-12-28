import assert from 'node:assert/strict';

export function setupRichDom(t, { innerHeight = 800, visualViewport = null } = {}) {
  class FakeNode extends EventTarget {
    constructor(tag) {
      super();
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.attributes = {};
      this.value = '';
      this.text = '';
      this.className = '';
      this.isConnected = true;
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.scrollTop = 0;
      this.scrollHeight = 400;
      this.clientHeight = 400;
      const styles = new Map();
      this.style = {
        setProperty: (k, v) => styles.set(k, v),
        getPropertyValue: k => styles.get(k) || '',
        removeProperty: k => styles.delete(k),
      };
      const names = () => this.className.split(/\s+/).filter(Boolean);
      this.classList = {
        add: (...list) => { this.className = [...new Set([...names(), ...list])].join(' '); },
        remove: (...list) => { this.className = names().filter(n => !list.includes(n)).join(' '); },
        contains: name => names().includes(name),
        toggle: (name, on) => {
          const active = on === undefined ? !names().includes(name) : Boolean(on);
          if (active) this.classList.add(name); else this.classList.remove(name);
          return active;
        },
      };
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        node.parent = this;
        this.children.push(node);
      }
    }
    add(node) { this.append(node); }
    prepend(...nodes) {
      for (const node of [...nodes].reverse()) {
        if (!node) continue;
        node.parent = this;
        this.children.unshift(node);
      }
    }
    replaceChildren(...nodes) {
      this.text = '';
      this.children = [];
      this.append(...nodes);
    }
    replaceWith(next) {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) {
        next.parent = this.parent;
        this.parent.children[idx] = next;
      }
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this);
      this.parent = null;
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some(child => child.contains?.(target));
    }
    set textContent(text) { this.text = String(text); this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.dispatchEvent(new Event('close')); } }
    click() { if (!this.disabled) { this.onclick?.(); this.dispatchEvent(new Event('click')); } }
    focus() {}
    matches() { return false; }
    all() { return [this, ...this.children.flatMap(node => node.all())]; }
    querySelector(sel) {
      if (sel.startsWith('.')) return this.all().find(node => node.classList.contains(sel.slice(1)));
      return this.all().find(node => node.tag === sel);
    }
    querySelectorAll(sel) {
      if (sel.startsWith('.')) return this.all().filter(node => node.classList.contains(sel.slice(1)));
      return this.all().filter(node => node.tag === sel);
    }
    byClass(name) { return this.all().filter(node => node.classList.contains(name)); }
    button(label) { return this.all().find(node => node.tag === 'button' && node.textContent === label); }
    byAria(label) { return this.all().find(node => node.attributes['aria-label'] === label); }
  }

  const body = new FakeNode('body');
  const documentElement = new FakeNode('html');
  const notice = new FakeNode('div');
  const win = Object.assign(new EventTarget(), {
    innerHeight,
    scrollY: 0,
    scrollTo() {},
    visualViewport,
    confirm: () => assert.fail('不得调用浏览器弹窗'),
    alert: () => assert.fail('不得调用浏览器弹窗'),
    prompt: () => assert.fail('不得调用浏览器弹窗'),
  });
  const doc = Object.assign(new EventTarget(), {
    body,
    documentElement,
    visibilityState: 'visible',
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: text => { const n = new FakeNode('#text'); n.text = String(text); return n; },
    getElementById: () => notice,
    querySelector: () => null,
  });
  const globals = {
    document: doc,
    window: win,
    history: { state: null, scrollRestoration: 'auto', replaceState(state) { this.state = state; } },
    Option: class extends FakeNode { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  return { body, documentElement, notice, win, doc, FakeNode };
}
