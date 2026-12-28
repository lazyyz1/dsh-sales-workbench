import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Run the bundled components with separate hook slots for each mounted component.
export function bossFixture(fetch) {
  const code = readFileSync(new URL('../../boss-board/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML/);
  const window = new EventTarget();
  let factory, active;
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  runInNewContext(code.replace('return { BossBoardApp, viewRegistry };',
    'return { BossBoardApp, BrainView, useBossBrain, DirectiveCard, DirectiveComposer };'),
    { window, document:new EventTarget(), fetch, AbortController, AbortSignal, crypto, URL, setTimeout, clearTimeout });
  const api = factory(() => ({
    Component:class {}, Fragment:'fragment', useMemo:fn => fn(),
    createElement:(tag, props, ...children) => ({ tag, props:props || {}, children:children.flat(Infinity) }),
    useRef(value) { return active.slots[active.i++] ??= { current:value }; },
    useState(value) {
      const { slots } = active, i = active.i++;
      if (!(i in slots)) slots[i] = typeof value === 'function' ? value() : value;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useEffect(fn, deps) {
      const { slots, effects } = active, i = active.i++;
      if (slots[i] && deps.every((x,n) => slots[i].deps[n] === x)) return;
      effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup:fn() }; });
    },
  }), { standalone:true });
  return name => {
    const slots = [];
    return (...args) => {
      active = { slots, i:0, effects:[] };
      const tree = api[name](...args);
      active.effects.forEach(fn => fn());
      return tree;
    };
  };
}
