import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { MAX_AGENT_BATCH_BYTES, MAX_AGENT_BATCH_EVENTS, validateAgentBatch, WORK_PULSE_PROTOCOL_VERSION as v } from '../contracts/protocol.mjs';

export function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export function saveJson(file, data) {
  writeFileSync(file + '.partial', JSON.stringify(data), { mode: 0o600, flush: true });
  renameSync(file + '.partial', file);
}

function checkBatch(batch) {
  if (!validateAgentBatch(batch).ok || Buffer.byteLength(JSON.stringify(batch)) > MAX_AGENT_BATCH_BYTES) {
    throw new Error('Invalid Work Pulse metadata batch');
  }
}

export function createAggregator({ queueFile, batchFlushSec = 300, policyVersion = 1 } = {}) {
  let queue = queueFile ? readJson(queueFile, []) : [];
  for (const batch of queue) checkBatch(batch);
  let current;
  let events = [];
  let flushAt;
  const iso = ms => new Date(ms).toISOString();
  function persist(next) {
    if (queueFile) saveJson(queueFile, next);
    queue = next;
  }
  function cut() {
    if (current && current.end > current.start) {
      const { id: eventId, start, end, appId, displayId, state, summaries } = current;
      events.push({ kind: 'activity', eventId, start: iso(start), end: iso(end), appId, displayId, state }, ...summaries);
    }
    current = undefined;
  }
  function flush() {
    cut();
    if (events.length) {
      const additions = [];
      let batch;
      for (const event of events) {
        if (!batch || batch.events.length === MAX_AGENT_BATCH_EVENTS ||
            Buffer.byteLength(JSON.stringify({ ...batch, events: [...batch.events, event] })) > MAX_AGENT_BATCH_BYTES) {
          batch = { v, batchId: randomUUID(), policyVersion, events: [] };
          additions.push(batch);
        }
        batch.events.push(event);
      }
      additions.forEach(checkBatch);
      persist([...queue, ...additions]);
      events = [];
    }
    flushAt = undefined;
  }
  return {
    // Each span has two observations bracketing it. A cut prevents joining across an unobserved gap.
    span({ appId, displayId, state }, start, end, monoMs) {
      if (!(end > start)) return;
      if (!current || current.end !== start || current.appId !== appId || current.displayId !== displayId || current.state !== state) {
        cut();
        current = { id: randomUUID(), start, end, appId, displayId, state, summaries: [] };
      } else current.end = end;
      flushAt ??= monoMs - (end - start) + batchFlushSec * 1000;
      return current.id;
    },
    summary(event) {
      if (event?.kind !== 'summary') throw new Error('Invalid summary');
      checkBatch({ v, batchId: randomUUID(), policyVersion, events: [event] });
      if (current?.id === event.activityId) current.summaries.push(event);
      else events.push(event); // Its completed activity is already ahead of it in the queue.
    },
    due(monoMs) { return flushAt !== undefined && monoMs >= flushAt; },
    cut, flush,
    setFlushInterval(seconds) { batchFlushSec = seconds; },
    setVersion(value) {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid policy version');
      if (policyVersion !== value) { flush(); policyVersion = value; }
    },
    get first() { return queue[0]; },
    acknowledge(id) { if (queue[0]?.batchId === id) persist(queue.slice(1)); },
    revoke() { events = []; current = undefined; flushAt = undefined; persist([]); },
  };
}
