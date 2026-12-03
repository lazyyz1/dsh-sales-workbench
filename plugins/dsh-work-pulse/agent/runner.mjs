import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { DEFAULT_PRIVACY_BLACKLIST as defaults } from '../contracts/protocol.mjs';
import { createAggregator, readJson, saveJson } from './aggregator.mjs';
import { createDeviceClient } from './client.mjs';
import { createSampler, createWindowsWorker, monotonicMs } from './win32-sampler.mjs';
import { createVisionL2 } from './vision-l2.mjs';

const scope = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function effectivePolicy(local, remote) {
  const merged = { ...defaults, ...local };
  for (const key of ['idleThresholdSec','sampleIntervalSec','batchFlushSec','l2MinIntervalSec','l2DailyQuotaPerPerson','l2DhashThreshold']) {
    const values = [local[key], remote[key]].filter(value => value !== undefined);
    if (!values.length) values.push(defaults[key]);
    if (!values.every(value => Number.isSafeInteger(value) && value >= (key.startsWith('l2') ? 0 : 1))) throw new Error('Invalid device policy');
    if (key === 'l2DailyQuotaPerPerson' || key === 'idleThresholdSec') merged[key] = Math.min(...values);
    else if (key === 'l2MinIntervalSec' || key === 'l2DhashThreshold') merged[key] = Math.max(...values);
    else merged[key] = values[0];
  }
  // Either local or central exclusions may restrict a window. An empty display list disables all displays.
  const lists = [local.enabledDisplayIds, remote.enabledDisplayIds, remote.enabledDisplays].filter(list => list !== undefined);
  if (lists.some(list => !Array.isArray(list))) throw new Error('Invalid display policy');
  if (lists.length) merged.enabledDisplayIds = lists[0].filter(id => lists.every(list => list.includes(id)));
  merged.exclusions = {};
  for (const key of ['apps','titlePatterns','urlPatterns']) {
    merged.exclusions[key] = [...new Set([...(local[key] ?? []), ...(local.exclusions?.[key] ?? []),
      ...(remote[key] ?? []), ...(remote.exclusions?.[key] ?? [])])];
  }
  merged.l2Enabled = local.l2Enabled !== false && (remote.l2Enabled ?? local.l2Enabled) === true;
  merged.visionProvider = local.visionProvider ?? remote.visionProvider ?? 'local';
  merged.paused = remote.paused === true;
  return merged;
}

export function createWorkPulseAgent({ root, origin, config = {}, storage, fetchImpl, samplerImpl, captureImpl, providerImpl,
  mono = monotonicMs, now = Date.now, agentVersion = '1', timeoutMs, onStatus = () => {} }) {
  mkdirSync(root, { recursive: true });
  const stateFile = join(root, 'local-state.json');
  let localPaused = readJson(stateFile, {}).paused === true;
  let rules = effectivePolicy(config, {}), version = 0, authorized = false, stopped = false;
  let client, aggregator, sampler, vision, worker, pairing, displays = [], timer, lastStatus, lease;
  let samplerUnavailable = false;
  let network, sampling, uploading, visionTask, initialized;
  let nextSample = 0, nextHeartbeat = 0, nextUpload = 0, generation = 0;
  const lifetime = new AbortController();
  let captureSession = new AbortController();
  const paused = () => localPaused || rules.paused || client?.revoked || stopped;
  const policy = () => ({ ...rules, paused: paused() });

  function publish() {
    const state = client?.revoked ? 'revoked' : stopped ? 'stopped' : !client?.paired ? 'pairing' :
      paused() ? 'paused' : !authorized ? 'connecting' : samplerUnavailable ? 'sampler-unavailable' : 'active';
    const value = { origin, state, localPaused, l2Enabled: rules.l2Enabled, ...(state === 'pairing' && pairing) };
    if (JSON.stringify(value) !== lastStatus) {
      saveJson(join(root, 'status.json'), value);
      lastStatus = JSON.stringify(value);
      onStatus(value);
    }
  }
  function interrupt() {
    generation++;
    vision?.cancel();
    captureSession.abort();
    captureSession = new AbortController();
    sampler?.cut();
  }
  function control(result) {
    if (result.revoked) {
      authorized = false;
      interrupt();
      aggregator?.revoke();
    } else if (result.policyVersion === undefined || result.policyVersion >= version) {
      let next;
      try { next = result.policy ? effectivePolicy(config, result.policy) : { ...rules }; }
      catch (error) {
        authorized = false;
        interrupt();
        publish();
        throw error;
      }
      if (result.paused === true) next.paused = true;
      if (result.quota) {
        next.quotaDate = result.quota.date;
        next.quotaUsed = result.quota.used;
        next.l2DailyQuotaPerPerson = Math.min(next.l2DailyQuotaPerPerson, result.quota.limit);
      }
      const oldRules = { ...rules, quotaUsed: undefined }, newRules = { ...next, quotaUsed: undefined };
      if (JSON.stringify(oldRules) !== JSON.stringify(newRules) || (result.policyVersion ?? version) !== version) {
        interrupt();
        aggregator?.flush();
      }
      rules = next;
      version = result.policyVersion ?? version;
      aggregator?.setVersion(version);
      aggregator?.setFlushInterval(rules.batchFlushSec);
    }
    publish();
  }
  function bind() {
    if (aggregator || !client.deviceId) return;
    const queueFile = join(root, scope([origin, client.deviceId]) + '.queue.json');
    aggregator = createAggregator({ queueFile, batchFlushSec: rules.batchFlushSec, policyVersion: version });
    if (client.revoked) { aggregator.revoke(); return; }
    const usageFile = join(root, scope(client.personScope) + '.usage.json');
    worker = createWindowsWorker();
    sampler = createSampler({ samplerImpl: samplerImpl ?? worker.sample, aggregator, policy, mono, now });
    vision = createVisionL2({ captureImpl: captureImpl ?? worker.capture, providerImpl, client, policy, now, mono, timeoutMs,
      readUsage: () => readJson(usageFile, undefined), writeUsage: value => saveJson(usageFile, value) });
  }
  async function init() {
    // The CLI and tray can be launched independently. A process-owned lock protects
    // the same user's retry queue, pairing and quota ledger, and releases on process exit.
    const db = new DatabaseSync(join(root, 'agent-lock.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
      lease = db;
      if (!storage) {
        const { createDeviceStorage } = await import('../../../sales-inbox/collector/device-storage.mjs');
        storage = createDeviceStorage(root, join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'));
      }
      client = createDeviceClient({ origin, storage, fetchImpl, now, onControl: control,
        onPairing(value) { pairing = value; publish(); } });
      await client.initialize();
      bind();
      publish();
    } catch (error) { lease = undefined; db.close(); throw error; }
  }
  const initialize = () => initialized ??= init();
  function heartbeat() {
    network ??= (async () => {
      await initialize();
      if (stopped || client.revoked) return;
      if (!client.paired) await client.pollPair(lifetime.signal);
      if (!client.paired || stopped) return;
      bind();
      const reply = await client.heartbeat({ agentVersion, appliedPolicyVersion: version, paused: Boolean(paused()), displays,
        l2Enabled: rules.l2Enabled, l2Status: rules.l2Enabled ? paused() ? 'paused' : 'ready' : 'disabled' }, lifetime.signal);
      if (!reply.policy || !Number.isSafeInteger(reply.policyVersion)) throw new Error('Missing device policy');
      authorized = true;
      publish();
    })().finally(() => { network = undefined; });
    return network;
  }
  function sample() {
    if (paused() || !authorized) return Promise.resolve();
    sampling ??= (async () => {
      const epoch = generation;
      const obs = await sampler.sample(captureSession.signal);
      if (!obs || epoch !== generation || paused()) return;
      if (samplerUnavailable) { samplerUnavailable = false; publish(); }
      if (!obs.privacy.allowed || obs.isIdle || !obs.activityId) vision.cancel();
      if (Array.isArray(obs.raw?.displays)) {
        displays = obs.raw.displays.slice(0,32).map(({ id, width, height, primary }) => ({
          id, width, height, primary, enabled: !rules.enabledDisplayIds || rules.enabledDisplayIds.includes(id),
        }));
      }
      if (vision.inFlight || !obs.activityId) return;
      visionTask = vision.processSample(obs).then(event => {
        if (event && epoch === generation && !paused()) aggregator.summary(event);
      }).catch(() => {}).finally(() => { visionTask = undefined; });
    })().finally(() => { sampling = undefined; });
    return sampling;
  }
  function upload() {
    if (paused() || !authorized || !aggregator?.first) return Promise.resolve();
    uploading ??= (async () => {
      const signal = captureSession.signal;
      while (!paused() && aggregator.first && !signal.aborted) {
        const { batchId } = await client.uploadBatch(aggregator.first, signal);
        aggregator.acknowledge(batchId);
      }
    })().finally(() => { uploading = undefined; });
    return uploading;
  }
  function setPaused(value) {
    if (value) { localPaused = true; interrupt(); }
    saveJson(stateFile, { paused: value });
    localPaused = value;
    if (value) aggregator?.flush();
    publish();
  }
  function tick() {
    const command = join(root, 'tray-command.json');
    const action = readJson(command, null)?.action;
    if (action) {
      rmSync(command, { force: true });
      if (action === 'pause' || action === 'resume') setPaused(action === 'pause');
    }
    const at = mono();
    if (aggregator?.due(at)) aggregator.flush();
    if (at >= nextHeartbeat && !network) {
      nextHeartbeat = at + (client?.paired ? 15000 : 3000);
      void heartbeat().catch(() => {});
    }
    if (at >= nextSample && !sampling) {
      nextSample = at + 1000 * rules.sampleIntervalSec;
      void sample().catch(() => { vision?.cancel(); samplerUnavailable = true; publish(); });
    }
    if (at >= nextUpload && !uploading) {
      nextUpload = at + 5000;
      void upload().catch(() => {});
    }
  }
  return {
    initialize, heartbeat, sample, upload,
    async start() {
      await initialize();
      if (!timer && !stopped) {
        const step = () => {
          try { tick(); }
          catch { interrupt(); }
        };
        step();
        timer = setInterval(step, 250);
      }
    },
    pause() { setPaused(true); },
    resume() { setPaused(false); },
    flush() { aggregator?.flush(); },
    async stop() {
      stopped = true;
      clearInterval(timer);
      interrupt();
      lifetime.abort();
      client?.stop();
      worker?.close();
      await Promise.allSettled([initialized, network, sampling, uploading, visionTask]);
      if (lease) {
        try { aggregator?.flush(); publish(); }
        finally { lease.close(); lease = undefined; }
      }
    },
  };
}

export async function runStandalone({ root, config, agentVersion, once = false, exitFile, onStarted, onStatus }) {
  const agent = createWorkPulseAgent({ root, origin: config.origin, config, agentVersion, onStatus });
  if (once) {
    try { await agent.initialize(); onStarted?.(); await agent.heartbeat(); }
    finally { await agent.stop(); }
    return;
  }
  await agent.start();
  onStarted?.();
  try {
    await new Promise(resolve => {
      const finish = () => {
        clearInterval(timer);
        process.off('SIGINT', finish);
        process.off('SIGTERM', finish);
        resolve();
      };
      const timer = setInterval(() => { if (exitFile && existsSync(exitFile)) finish(); }, 250);
      process.once('SIGINT', finish);
      process.once('SIGTERM', finish);
    });
  } finally { await agent.stop(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, origin] = process.argv.slice(2);
  if (!root || !origin) throw new Error('Usage: node runner.mjs <Work Pulse data directory> <Core origin>');
  await runStandalone({ root, config: { ...readJson(join(root, 'work-pulse.json'), {}), origin },
    onStatus: s => console.log(s.shortCode ? 'Approve device ' + s.pairingId + ' with code ' + s.shortCode + ' in Work Pulse.' : 'Work Pulse ' + s.state) });
}
