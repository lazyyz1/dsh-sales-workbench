import { ackFrame, createFragmentAssembler, decodeFrame, encodeFrame } from './feishu-ws-frame.mjs';

const endpoint = 'https://open.feishu.cn/callback/ws/endpoint';
const utf8 = new TextDecoder('utf-8', { fatal: true });
const heartbeatMs = seconds => Number.isInteger(seconds) && seconds >= 1 && seconds <= 120 ? seconds * 1000 : 30000;
const discoveryError = blocked => Object.assign(new Error('Feishu WebSocket discovery failed'), { blocked });

export async function discoverFeishuEndpoint({ appId, appSecret, fetchImpl = fetch, signal = AbortSignal.timeout(5000) }) {
  if (typeof appId !== 'string' || !appId.trim() || typeof appSecret !== 'string' || !appSecret.trim()) throw discoveryError(true);
  let result;
  try {
    const response = await fetchImpl(endpoint, { method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ AppID: appId, AppSecret: appSecret }) });
    if (!response.ok) throw discoveryError(![408, 429].includes(response.status) && response.status < 500);
    try { result = await response.json(); } catch { throw discoveryError(!signal.aborted); }
  } catch (error) {
    throw discoveryError(error.blocked === true);
  }
  if (result?.code !== 0) throw discoveryError(![1, 429, 500, 1000040351, 1000040352, 99991400].includes(result?.code));
  try {
    const url = new URL(result.data.URL);
    const ids = url.searchParams.getAll('service_id');
    if (url.protocol !== 'wss:' || url.username || url.password || url.port || url.hash ||
        !/^(?:msg-frontier(?:-[a-z0-9]+)?|ws)\.feishu\.cn$/.test(url.hostname) ||
        ids.length !== 1 || !/^[1-9]\d{0,9}$/.test(ids[0]) || Number(ids[0]) > 2147483647) throw discoveryError(true);
    return { url: url.href, service: Number(ids[0]), interval: heartbeatMs(result.data.ClientConfig?.PingInterval) };
  } catch { throw discoveryError(true); }
}

export function createFeishuWs({ readConfig, allowed, ingest, onCard, wake = () => {}, fetchImpl, WebSocketImpl = globalThis.WebSocket,
  now = Date.now, clock = globalThis, jitter = Math.random }) {
  let running = false;
  let key;
  let session;
  let timer;
  let state = 'off';
  let failures = 0;
  let lastAckAt = null;
  let nextReconnectAt = null;

  function cancel() {
    const current = session;
    session = undefined;
    clock.clearTimeout(timer);
    timer = undefined;
    nextReconnectAt = null;
    if (!current) return;
    clock.clearTimeout(current.timer);
    current.cancelDiscovery?.();
    current.controller.abort();
    current.fragments.clear();
    try { current.socket?.close(); } catch {}
  }

  function reconcile() {
    if (!running) return;
    const cfg = readConfig();
    const eligible = cfg.mode === 'ws' && allowed();
    const nextKey = eligible ? JSON.stringify([cfg.tenant, cfg.appId, cfg.appSecret, cfg.botOpenId, cfg.allowDm, cfg.chatIds]) : null;
    if (key === nextKey) return;
    cancel();
    key = nextKey;
    failures = 0;
    lastAckAt = null;
    state = cfg.mode === 'ws' ? 'suspended' : 'off';
    if (!eligible) return;
    if (!cfg.tenant || !cfg.appId || !cfg.appSecret || (!cfg.allowDm && (!cfg.botOpenId || !cfg.chatIds?.length))) {
      state = 'blocked_config';
      return;
    }
    void connect(cfg);
  }

  function live(current) {
    reconcile();
    return session === current;
  }

  function fail(current, blocked) {
    if (!live(current)) return;
    cancel();
    failures++;
    if (blocked) {
      state = 'blocked_config';
      return;
    }
    const open = failures >= 5;
    const base = Math.min(60000, 1000 * 2 ** Math.min(6, failures - 1));
    const wait = open ? 300000 : Math.min(60000, base + Math.floor(base * 0.2 * jitter()));
    state = open ? 'circuit_open' : 'backoff';
    nextReconnectAt = now() + wait;
    timer = clock.setTimeout(() => {
      const previousKey = key;
      reconcile();
      if (running && key && key === previousKey && !session) {
        nextReconnectAt = null;
        void connect(readConfig());
      }
    }, wait);
  }

  async function connect(cfg) {
    const current = { controller: new AbortController(), fragments: createFragmentAssembler({ now }) };
    session = current;
    state = 'discovering';
    try {
      const deadline = new Promise((_, reject) => {
        current.cancelDiscovery = () => reject(discoveryError(false));
        current.timer = clock.setTimeout(() => {
          current.controller.abort();
          current.cancelDiscovery();
        }, 5000);
      });
      const target = await Promise.race([deadline, discoverFeishuEndpoint({ ...cfg, fetchImpl, signal: current.controller.signal })]);
      if (!live(current)) return;
      clock.clearTimeout(current.timer);
      current.cancelDiscovery = undefined;
      state = 'connecting';
      const socket = current.socket = new WebSocketImpl(target.url);
      socket.binaryType = 'arraybuffer';
      current.timer = clock.setTimeout(() => fail(current, false), 10000);
      bindSocket(current, socket, target);
    } catch (error) {
      fail(current, error.blocked === true);
    }
  }

  function bindSocket(current, socket, target) {
    let outstanding = false;
    let misses = 0;
    function ping() {
      if (!live(current)) return;
      if (outstanding && ++misses >= 2) return fail(current, false);
      outstanding = true;
      try {
        socket.send(encodeFrame({ seqId: 0n, logId: 0n, service: target.service, method: 0,
          headers: [{ key: 'type', value: 'ping' }] }));
        current.timer = clock.setTimeout(ping, target.interval);
      } catch { fail(current, false); }
    }
    socket.addEventListener('open', () => {
      if (!live(current) || state !== 'connecting') return;
      clock.clearTimeout(current.timer);
      state = 'connected';
      ping();
    });
    socket.addEventListener('error', () => fail(current, false));
    socket.addEventListener('close', event => fail(current, [1002, 1003, 1007, 1008].includes(event.code)));
    socket.addEventListener('message', event => {
      if (!live(current) || state !== 'connected') return;
      const start = now();
      let frame, payload, type;
      try {
        frame = decodeFrame(event.data);
        const types = frame.headers.filter(header => header.key === 'type');
        if (types.length !== 1 || frame.service !== target.service || ![0, 1].includes(frame.method)) throw discoveryError(true);
        type = types[0].value;
        if (frame.method === 0) {
          if (type === 'pong') {
            misses = 0;
            outstanding = false;
            failures = 0;
          }
          return;
        }
        if (type !== 'event' && type !== 'card') return;
        if (frame.payloadEncoding && !['identity', 'utf-8'].includes(frame.payloadEncoding)) throw discoveryError(true);
        const assembled = current.fragments.add(frame);
        if (!assembled) return;
        payload = JSON.parse(utf8.decode(assembled));
      } catch {
        fail(current, true);
        return;
      }
      if (type === 'card') {
        let cardReply;
        let code = 200;
        try {
          cardReply = onCard ? onCard(payload) : { toast: { type: 'info', content: '当前未启用卡片回调处理' } };
        } catch (error) {
          if (error?.status && error.status < 500) {
            cardReply = { toast: { type: 'warning', content: error.message || '当前无法处理此卡片操作' } };
          } else {
            code = 500;
          }
        }
        try {
          socket.send(ackFrame(frame, now() - start, code, code === 200 ? cardReply : undefined));
          if (code === 200) {
            lastAckAt = now();
            failures = 0;
          }
        } catch {
          fail(current, false);
        }
        return;
      }
      let accepted = true;
      try { ingest(payload, 'ws'); } catch { accepted = false; }
      try {
        socket.send(ackFrame(frame, now() - start, accepted ? 200 : 500));
        if (accepted) {
          lastAckAt = now();
          failures = 0;
        }
      } catch {
        fail(current, false);
      }
      if (accepted) wake();
    });
  }

  return {
    start() { if (!running) { running = true; key = undefined; reconcile(); } },
    reconcile,
    stop() { running = false; cancel(); key = undefined; state = 'off'; },
    status: () => ({ state, lastAckAt, failures, nextReconnectAt }),
  };
}
