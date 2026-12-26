import { runInNewContext } from 'node:vm';
import { buildClient } from '../../scripts/build-client.mjs';

export function pc(exportNames, respond, sessionFields = () => ({}), browser = {}) {
  let factory;
  const events = new EventTarget();
  const calls = [];
  const code = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportNames.join(', ') + ' };');
  runInNewContext(code, {
    ...browser, document: globalThis.document, setInterval, clearInterval,
    URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, TextDecoder, TextEncoder, FormData, Uint8Array, crypto, CustomEvent,
    requestAnimationFrame: fn => fn(),
    setTimeout: (fn, ms, ...args) => { const timer = setTimeout(fn, ms, ...args); timer.unref?.(); return timer; }, clearTimeout,
    fetch: async (url, init = {}) => {
      const path = String(url).replace('/sales/m-api', '');
      if (path.includes('pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'a'.repeat(43), expiresAt: Date.now() + 600000, ...sessionFields() });
      const json = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ path, method: init.method || 'GET', json, body: init.body });
      return respond(path, json, calls, init);
    },
    window: { ...browser, location: new URL('https://office.example/sales/team'), addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
      [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } },
  });
  const states = [], refs = [], effects = [];
  let cursor, queue;
  const api = factory(() => ({
    Fragment: 'fragment',
    useState(init) {
      const i = cursor.state++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useRef(init) { const i = cursor.ref++; return refs[i] ??= { current: init }; },
    useEffect(fn, deps) {
      const i = cursor.effect++, old = effects[i];
      if (!old || !deps || deps.some((dep, k) => !Object.is(dep, old.deps?.[k]))) queue.push({ i, fn, deps });
    },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  }), { team: true });
  const draw = (name, props = {}) => {
    cursor = { state: 0, ref: 0, effect: 0 }; queue = [];
    const tree = api[name](props);
    for (const { i, fn, deps } of queue) { effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; }
    return tree;
  };
  return { api, calls, events, draw, state:()=>[states,refs], dispose() { for (const effect of effects) effect?.cleanup?.(); } };
}
