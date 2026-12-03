import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRIVACY_BLACKLIST as defaults } from '../contracts/protocol.mjs';
import { evaluatePrivacy } from './privacy.mjs';

export const monotonicMs = () => Number(process.hrtime.bigint() / 1_000_000n);
export const workerScript = fileURLToPath(new URL('./windows-worker.ps1', import.meta.url));

// One request owns stdout until its entire frame arrives. Killing a blocked PrintWindow also
// invalidates its ticket. Only mutable buffers cross the pipe, including on partial reads.
export function createWindowsWorker() {
  let child, pending;
  let tail = Promise.resolve();
  function terminate() {
    const old = child;
    child = undefined;
    old?.kill();
    pending?.reject(new Error('Windows sampler unavailable'));
  }
  function launch() {
    const power = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const proc = spawn(power, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', workerScript],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = proc;
    const failed = () => { if (child === proc) terminate(); };
    proc.on('error', failed);
    proc.once('close', failed);
    proc.stdin.on('error', failed);
    proc.stdout.on('data', bytes => {
      try { if (child === proc && pending) pending.read(bytes); }
      catch { failed(); }
      finally { bytes.fill(0); }
    });
  }
  function request(command, signal) {
    async function run() {
      signal?.throwIfAborted();
      if (!child) launch();
      return new Promise((resolve, reject) => {
        const header = Buffer.alloc(4);
        let offset = 0, frame;
        const timer = setTimeout(terminate, 12000);
        function finish() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', terminate);
          pending = undefined;
        }
        pending = {
          reject(error) { frame?.fill(0); finish(); reject(error); },
          read(chunk) {
            let start = 0;
            if (!frame) {
              start = chunk.copy(header, offset, 0, Math.min(chunk.length, 4 - offset));
              offset += start;
              if (offset < 4) return;
              const size = header.readUInt32LE();
              if (size > 8 * 1024 * 1024) throw new Error('Invalid worker frame');
              frame = Buffer.alloc(size);
              offset = 0;
            }
            if (chunk.length - start > frame.length - offset) throw new Error('Unexpected worker data');
            offset += chunk.copy(frame, offset, start);
            if (offset === frame.length) { finish(); resolve(frame); }
          },
        };
        signal?.addEventListener('abort', terminate, { once: true });
        child.stdin.write(command + '\n');
      });
    }
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }
  return {
    async sample(signal) {
      const bytes = await request('sample', signal);
      try { return bytes.length ? JSON.parse(bytes.toString('utf8')) : { secureDesktop: true }; }
      finally { bytes.fill(0); }
    },
    async capture(sample, { signal, idleThresholdSec }) {
      if (!/^[a-f0-9-]{36}$/.test(sample.ticket) || !Number.isSafeInteger(idleThresholdSec)) return;
      const frame = await request('capture ' + sample.ticket + ' ' + idleThresholdSec, signal);
      if (frame.length <= 80) { frame.fill(0); return; }
      // The views share the frame allocation. The caller wipes both pixel ranges.
      return { width: frame.readUInt32LE(), height: frame.readUInt32LE(4),
        thumbnail: frame.subarray(8, 80), jpeg: frame.subarray(80) };
    },
    close: terminate,
  };
}

export function createSampler({ samplerImpl, aggregator, mono = monotonicMs, now = Date.now, policy = () => ({}) }) {
  let previous;
  let generation = 0;
  function cut() { generation++; previous = undefined; aggregator.cut(); }
  return {
    cut,
    async sample(signal) {
      const epoch = generation;
      let raw;
      try { raw = await samplerImpl(signal); }
      catch (error) { if (generation === epoch) cut(); throw error; }
      if (epoch !== generation || signal?.aborted) return;
      const config = policy();
      const tick = mono(), wall = now();
      const maxGap = (config.sampleIntervalSec ?? defaults.sampleIntervalSec) * 3000;
      const privacy = evaluatePrivacy(raw, config);
      const delta = previous ? tick - previous.tick : 0;
      if (previous && (delta < 0 || delta > maxGap || wall - previous.wall > maxGap)) cut();
      const at = previous ? previous.at + delta : wall;
      if (!privacy.allowed || !Number.isFinite(raw.idleSec) || raw.idleSec < 0) {
        cut();
        if (aggregator.due(tick)) aggregator.flush();
        return { privacy: { ...privacy, allowed: false } };
      }
      const state = raw.idleSec >= (config.idleThresholdSec ?? defaults.idleThresholdSec) ? 'idle' : 'active';
      const meta = { appId: privacy.safeAppId, displayId: raw.displayId, state };
      let activityId;
      if (previous) {
        const id = aggregator.span(previous.meta, previous.at, at, tick);
        if (Object.keys(meta).every(key => meta[key] === previous.meta[key])) activityId = id;
        else aggregator.cut();
      }
      previous = { meta, tick, wall, at };
      if (aggregator.due(tick)) aggregator.flush();
      return { raw, privacy, isIdle: state === 'idle', activityId, occurredAt: new Date(at).toISOString() };
    },
  };
}
