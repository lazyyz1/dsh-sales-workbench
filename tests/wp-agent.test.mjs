import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID, verify } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { fixtureAgentBatch } from '../plugins/dsh-work-pulse/contracts/fixtures.mjs';
import { MAX_AGENT_BATCH_BYTES, MAX_AGENT_BATCH_EVENTS, validateAgentBatch } from '../plugins/dsh-work-pulse/contracts/protocol.mjs';
import { evaluatePrivacy, sanitizeSummary } from '../plugins/dsh-work-pulse/agent/privacy.mjs';
import { dHash, hammingDistance } from '../plugins/dsh-work-pulse/agent/dhash.mjs';
import { createAggregator } from '../plugins/dsh-work-pulse/agent/aggregator.mjs';
import { createSampler, workerScript } from '../plugins/dsh-work-pulse/agent/win32-sampler.mjs';
import { createVisionL2, localVision } from '../plugins/dsh-work-pulse/agent/vision-l2.mjs';
import { createDeviceClient } from '../plugins/dsh-work-pulse/agent/client.mjs';
import { createWorkPulseAgent } from '../plugins/dsh-work-pulse/agent/runner.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';

const epoch = Date.parse('2026-12-03T01:00:00Z');
const raw = { appId: 'Code.exe', displayId: 'display-1', windowTitle: 'Local private document name', idleSec: 0 };
const safe = { raw, privacy: evaluatePrivacy(raw), isIdle: false, activityId: randomUUID(), occurredAt: new Date(epoch).toISOString() };
const result = { summary: 'Review 13800138000 OTP 654321', category: 'development', project: 'project A' };
const policy = { l2Enabled: true, visionProvider: 'local', l2MinIntervalSec: 90, l2DhashThreshold: 8, l2DailyQuotaPerPerson: 120 };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'wp-agent-test-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  return folder;
}
function memoryStore() {
  let value;
  return { read: async () => structuredClone(value), write: async next => { value = structuredClone(next); } };
}
function sentinel(bits = 0) {
  const thumbnail = Buffer.alloc(72);
  for (let y = 0; y < 8; y++) {
    thumbnail[y * 9] = 128;
    for (let x = 0; x < 8; x++) thumbnail[y * 9 + x + 1] = thumbnail[y * 9 + x] + (y * 8 + x < bits ? -1 : 1);
  }
  return { jpeg: Buffer.from([255,216,0x5a,0xa5,255,217]), thumbnail, width: 300, height: 200 };
}
function wiped(frame) {
  assert.ok(frame.jpeg.every(b => b === 0));
  assert.ok(frame.thumbnail.every(b => b === 0));
}

test('privacy excludes secure sessions, processes, titles, URLs and monitors before any pixel access', async () => {
  const config = { ...policy, enabledDisplayIds: ['display-1'], exclusions: {
    apps: ['secret.exe'], titlePatterns: ['my payroll'], urlPatterns: ['example.private'],
  } };
  let captures = 0;
  const engine = createVisionL2({ policy: () => config, captureImpl() { captures++; throw Error(); } });
  for (const overrides of [
    { appId: 'C:\\Tools\\1Password.EXE' }, { appId: 'KeePassXC' }, { appId: 'LockApp' }, { appId: 'LogonUI.exe' },
    { appId: 'consent' }, { appId: 'mstsc' }, { locked: true }, { secureDesktop: true }, { rdp: true }, { incognito: true },
    { windowTitle: 'Microsoft Edge — InPrivate' }, { windowTitle: 'Chrome 无痕' }, { windowTitle: '个人网上银行' },
    { url: 'https://bank.example' }, { displayId: 'display-2' }, { displayId: '' }, { appId: 'Secret.exe' },
    { windowTitle: 'MY PAYROLL' }, { url: 'https://example.private' },
  ]) {
    const sample = { ...raw, ...overrides };
    const decision = evaluatePrivacy(sample, config);
    assert.equal(decision.allowed, false);
    assert.equal(decision.safeAppId, '');
    // Even a stale positive decision from an earlier observation cannot bypass the local filter.
    await engine.processSample({ ...safe, raw: sample });
  }
  assert.equal(captures, 0);
  assert.equal(evaluatePrivacy(raw, { enabledDisplayIds: [] }).allowed, false);
  assert.deepEqual(evaluatePrivacy(raw), { safeAppId: 'code', allowed: true, reason: 'allowed' });
  const text = sanitizeSummary('OTP 123456, 11010519900101123X, +86 138 0013 8000, (415) 555-1212 ' + '文'.repeat(170));
  assert.ok(text.length <= 160);
  assert.doesNotMatch(text, /123456|110105|138|415|1212/);
});

test('5-second observations merge to five minutes, split on idle, monitor, privacy and sleep; wall rollback adds no duration', async () => {
  const aggregator = createAggregator();
  let tick = 0, wall = epoch, sample = raw;
  const sampler = createSampler({ aggregator, samplerImpl: () => sample, mono: () => tick, now: () => wall });
  async function advance(ms, props = {}, wallDelta = ms) {
    tick += ms; wall += wallDelta; sample = { ...raw, ...props }; return sampler.sample();
  }
  await advance(0);
  for (let i = 0; i < 60; i++) await advance(5000, {}, i === 23 ? -1000 : 5000);
  const first = aggregator.first;
  assert.deepEqual(validateAgentBatch(first), { ok: true });
  assert.equal(first.events.length, 1);
  assert.equal(Date.parse(first.events[0].end) - Date.parse(first.events[0].start), 300000);
  aggregator.acknowledge(first.batchId);
  await advance(5000, { idleSec: 180 });
  await advance(5000, { idleSec: 190 });
  await advance(5000, { displayId: 'display-2' });
  await advance(5000, { displayId: 'display-2' });
  await advance(60000);
  await advance(5000);
  await advance(5000, { locked: true });
  await advance(5000);
  await advance(5000);
  aggregator.flush();
  const second = aggregator.first;
  assert.deepEqual(validateAgentBatch(second), { ok: true });
  assert.deepEqual(second.events.map(e => [e.state, e.displayId, Date.parse(e.end) - Date.parse(e.start)]), [
    ['active','display-1',5000], ['idle','display-1',10000], ['active','display-2',5000],
    ['active','display-1',5000], ['active','display-1',5000],
  ]);
  assert.doesNotMatch(JSON.stringify([first,second]), /windowTitle|private document|ticket|https:|thumbnail/i);
});

test('durable FIFO replays identical IDs, honors both frozen batch limits and rejects non-metadata', t => {
  const dir = temporary(t), queueFile = join(dir, 'queue');
  const aggregator = createAggregator({ queueFile });
  const summary = { ...fixtureAgentBatch.events[1], summary: '描'.repeat(160), project: '项'.repeat(64) };
  for (let i = 0; i < 210; i++) aggregator.summary({ ...summary, eventId: randomUUID() });
  assert.throws(() => aggregator.summary({ ...summary, image: Buffer.from('sentinel') }));
  aggregator.flush();
  const restored = createAggregator({ queueFile });
  assert.deepEqual(restored.first, aggregator.first);
  let count = 0;
  while (restored.first) {
    const batch = restored.first;
    assert.deepEqual(validateAgentBatch(batch), { ok: true });
    assert.ok(batch.events.length < MAX_AGENT_BATCH_EVENTS); // byte cap binds first for these UTF-8 summaries
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= MAX_AGENT_BATCH_BYTES);
    count += batch.events.length; restored.acknowledge(batch.batchId);
  }
  assert.equal(count, 210);
  for (let i = 0; i < 101; i++) restored.summary({ ...summary, summary: 'ok', project: '' });
  restored.flush();
  assert.equal(restored.first.events.length, MAX_AGENT_BATCH_EVENTS);
  restored.revoke();
  assert.equal(createAggregator({ queueFile }).first, undefined);
  assert.deepEqual(readdirSync(dir), ['queue']);
});

test('dHash and L2 gates accept exactly eight changed bits, throttle with monotonic time, and persist quota', async () => {
  assert.equal(dHash(sentinel(0).thumbnail), '0000000000000000');
  assert.equal(dHash(sentinel(64).thumbnail), 'ffffffffffffffff');
  assert.equal(hammingDistance(dHash(sentinel(7).thumbnail), dHash(sentinel(0).thumbnail)), 7);
  let tick = 0, bits = 0, usage;
  const captures = [], opts = { policy: () => ({ ...policy, l2DailyQuotaPerPerson: 2 }), mono: () => tick, now: () => epoch + tick,
    readUsage: () => usage, writeUsage: next => { usage = next; }, captureImpl() {
      const frame = sentinel(bits); captures.push(frame); return frame;
    }, providerImpl: async () => result };
  const engine = createVisionL2(opts);
  const event = await engine.processSample(safe);
  assert.equal(event.activityId, safe.activityId);
  assert.deepEqual(validateAgentBatch({ ...fixtureAgentBatch, events: [event] }), { ok: true });
  assert.doesNotMatch(event.summary, /13800138000|654321/);
  tick = 89999; assert.equal(await engine.processSample(safe), undefined);
  assert.equal(captures.length, 1);
  tick = 90000; bits = 7; assert.equal(await engine.processSample(safe), undefined);
  tick += 90000; bits = 8; assert.equal((await engine.processSample(safe)).kind, 'summary');
  tick += 90000; assert.equal(await createVisionL2(opts).processSample(safe), undefined);
  assert.equal(captures.length, 3); captures.forEach(wiped);
  tick += 86400000;
  assert.ok(await createVisionL2(opts).processSample(safe));
  for (const change of [{ paused: true }, { l2Enabled: false }, { quotaUsed: 120 }]) {
    const engine = createVisionL2({ ...opts, policy: () => ({ ...policy, ...change }) });
    assert.equal(await engine.processSample(safe), undefined);
  }
  assert.equal(await engine.processSample({ ...safe, isIdle: true }), undefined);
  assert.equal(captures.length, 4);
});

test('success, invalid model output, crash, timeout, pause and late capture wipe both buffers without temp images', async t => {
  const dir = temporary(t);
  const original = ['TMP','TEMP','TMPDIR'].map(key => [key, process.env[key]]);
  for (const [key] of original) process.env[key] = dir;
  t.after(() => { for (const [key,value] of original) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  for (const mode of ['success','invalid','crash','timeout','pause','late']) {
    const frame = sentinel(8);
    let release, calls = 0, started;
    const ready = new Promise(r => { started = r; });
    const gate = new Promise(r => { release = r; });
    const engine = createVisionL2({ policy: () => policy, timeoutMs: mode === 'timeout' ? 25 : 10000,
      async captureImpl() { calls++; if (mode === 'late') { started(); await gate; } return frame; },
      async providerImpl(bytes) {
        started(); assert.equal(bytes, frame.jpeg);
        if (mode === 'crash') throw new Error('controlled crash');
        if (mode === 'invalid') return { ...result, pixels: 'extra' };
        if (mode === 'timeout' || mode === 'pause') await gate;
        return result;
      } });
    const pending = engine.processSample(safe);
    await ready;
    assert.equal(await engine.processSample(safe), undefined);
    if (mode === 'success') assert.equal((await pending).kind, 'summary');
    else {
      if (mode === 'late' || mode === 'pause') engine.cancel();
      await assert.rejects(pending);
    }
    if (mode !== 'late') wiped(frame);
    release(); await turn(); wiped(frame);
    assert.equal(calls, 1);
    assert.deepEqual(readdirSync(dir), []);
  }
});

test('local OpenAI-compatible request uses a loopback JPEG data URL and wipes the encoded upload body', async () => {
  const frame = sentinel();
  let payload;
  const options = { signal: new AbortController().signal, policy: { localVisionModel: 'test-model' },
    async transport(url, { body, redirect }) {
      assert.equal(url.hostname, '127.0.0.1'); assert.equal(redirect, 'error'); payload = body;
      const parsed = JSON.parse(body);
      assert.equal(parsed.model, 'test-model');
      assert.equal(parsed.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,' + frame.jpeg.toString('base64'));
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    } };
  assert.deepEqual(await localVision(frame.jpeg, options), result);
  assert.ok(payload.every(b => b === 0));
  await assert.rejects(localVision(frame.jpeg, { ...options, policy: { localVisionEndpoint: 'https://outside.invalid' } }), /loopback/);
});

test('Windows GDI encoder renders a synthetic HWND to a bounded in-memory JPEG and wipes its pinned pixels', {
  skip: process.platform !== 'win32',
}, t => {
  const temp = temporary(t);
  const code = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '. $env:WP_TEST_WORKER -LibraryOnly',
    '$form = [Windows.Forms.Form]::new()',
    '$form.ClientSize = [Drawing.Size]::new(1500,800)',
    '$form.BackColor = [Drawing.Color]::Blue',
    '$expected = @{handle=$form.Handle.ToInt64(); bounds=[Drawing.Rectangle]::new(0,0,1500,800)}',
    "$title = [Text.StringBuilder]::new(128); $form.Text = 'Work Pulse test form'",
    "if (!$native::GetWindowTextW($form.Handle,$title,128) -or $title.ToString() -ne $form.Text) { throw 'Window title sampling failed' }",
    "[uint32]$owner = 0; if (!$native::GetWindowThreadProcessId($form.Handle,[ref]$owner) -or $owner -ne $PID) { throw 'Unexpected window owner' }",
    "if ((Get-Bounds $form.Handle).Width -lt 1) { throw 'Window bounds unavailable' }",
    // This fixture stays hidden. Only its own HWND can be handed to PrintWindow.
    "function Assert-CaptureTarget($target,$threshold) { if($target.handle -ne $form.Handle.ToInt64()){ throw 'Wrong HWND' } }",
    '$output = [IO.MemoryStream]::new()',
    'try {',
    '  Write-Capture $expected 180',
    '  $bytes = $output.GetBuffer()',
    "  if ([BitConverter]::ToInt32($bytes,0) -ne $output.Length-4 -or [BitConverter]::ToInt32($bytes,4) -ne 1280) { throw 'Invalid frame' }",
    "  if ($bytes[84] -ne 255 -or $bytes[85] -ne 216 -or $bytes[$output.Length-1] -ne 217) { throw 'Invalid JPEG' }",
    '  $surface = New-Surface 9 8; $surface.pixels[4] = 123; Close-Surface $surface',
    "  if ($surface.pixels[4] -ne 0) { throw 'Pixel retention' }",
    '} finally { if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }; $output.Dispose(); $form.Dispose() }',
  ].join('\n');
  const run = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',
    Buffer.from(code,'utf16le').toString('base64')], { windowsHide: true, stdio: 'inherit', timeout: 15000,
    env: { ...process.env, WP_TEST_WORKER: workerScript, TMP: temp, TEMP: temp } });
  assert.equal(run.status, 0, run.error?.message);
  assert.deepEqual(readdirSync(temp), []);
});

async function coreFixture(t) {
  const state = { claimed: false, approved: false, revoked: false, policy: {}, version: 1, batches: [], heartbeats: [], nonces: new Set() };
  const pairingId = randomUUID(), deviceId = randomUUID(), challenge = randomUUID();
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const bytes = Buffer.concat(chunks), path = req.url;
      const action = path.split('/').pop(), data = action === 'vision-summarize' ? null : JSON.parse(bytes);
      const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      assert.equal(path, '/work-pulse/api/agent/v1/' + action); assert.equal(req.method, 'POST');
      if (action === 'begin') {
        state.key = data.publicKey;
        return reply(200, { pairingId, challenge, shortCode: 'APP123', expiresAt: epoch + 900000 });
      }
      if (action === 'claim') {
        assert.equal(data.pairingId, pairingId);
        assert.ok(verify(null, Buffer.from(challenge), state.key, Buffer.from(data.signature, 'base64url')));
        if (!state.approved) return reply(409, { error: 'PAIRING_UNAVAILABLE' });
        state.claimed = true;
        return reply(200, { deviceId, deviceToken: 'fixtureToken', tenantId: 'test', personId: 'me' });
      }
      const h = req.headers, nonce = h['x-wp-nonce'];
      assert.equal(h.authorization, 'Bearer fixtureToken');
      assert.equal(h['x-wp-device-id'], deviceId);
      assert.match(h['x-wp-timestamp'], /^\d{13}$/);
      assert.ok(nonce && !state.nonces.has(nonce)); state.nonces.add(nonce);
      assert.ok(verify(null, Buffer.from(['POST',path,h['x-wp-timestamp'],nonce,digest(bytes)].join('\n')),
        state.key, Buffer.from(h['x-wp-signature'], 'base64url')));
      if (state.revoked) return reply(401, { error: 'INVALID_DEVICE_REQUEST' });
      const controls = { policy: state.policy, policyVersion: state.version };
      if (action === 'heartbeat') { state.heartbeats.push(data); return reply(200, controls); }
      if (action === 'vision-summarize') {
        assert.equal(h['content-type'], 'image/jpeg'); assert.deepEqual(bytes, sentinel().jpeg);
        return reply(200, result);
      }
      assert.equal(action, 'batches');
      state.batches.push(data); assert.deepEqual(validateAgentBatch(data), { ok: true });
      if (state.failures?.length) return reply(state.failures.shift(), {});
      return reply(200, { batchId: data.batchId, ...controls });
    } catch (error) { state.failure = error; res.writeHead(500); res.end('{}'); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(r => server.close(r)); if (state.failure) throw state.failure; });
  return { state, origin: 'http://127.0.0.1:' + server.address().port };
}

test('device polls for approval, signs actual HTTP bytes, retries 429/503 with new nonces and stops on revocation', async t => {
  const { state, origin } = await coreFixture(t), storage = memoryStore(), delays = [];
  let pairing, revoked = false;
  const client = createDeviceClient({ origin, storage, now: () => epoch, sleep: async ms => { delays.push(ms); },
    onPairing: p => { pairing = p; }, onControl: control => { revoked ||= control.revoked === true; } });
  await client.initialize(); await client.pollPair();
  assert.equal(client.paired, false); assert.equal(pairing.shortCode, 'APP123');
  state.approved = true; await client.pollPair();
  assert.equal(client.paired, true);
  await client.heartbeat({});
  state.failures = [429,503]; await client.uploadBatch(fixtureAgentBatch);
  assert.deepEqual(delays, [1000,2000]);
  assert.deepEqual(state.batches, Array(3).fill(fixtureAgentBatch));
  assert.deepEqual(await client.summarize(sentinel().jpeg), result);
  state.revoked = true; await assert.rejects(client.heartbeat({}));
  assert.ok(revoked); assert.equal(client.paired, false);
  const saved = await storage.read(); assert.ok(saved.revoked); assert.equal(saved.privateKey, undefined);
});

test('runner pauses, resumes, cancels in-flight L2 on revoke and purges queued summaries on disk', async t => {
  const root = temporary(t), { state, origin } = await coreFixture(t);
  const frames = [], storage = memoryStore();
  let ms = 0, providerSignal, started, release;
  const inflight = new Promise(r => { started = r; }), gate = new Promise(r => { release = r; });
  state.policy = { l2Enabled: true, l2MinIntervalSec: 0 }; state.approved = true;
  const agent = createWorkPulseAgent({ root, storage, origin, now: () => epoch + ms, mono: () => ms, samplerImpl: () => raw,
    captureImpl() { const frame = sentinel(frames.length * 8); frames.push(frame); return frame; },
    async providerImpl(_, { signal }) {
      if (frames.length > 1) { providerSignal = signal; started(); await gate; } return result;
    } });
  await agent.heartbeat(); await agent.sample();
  ms += 5000; await agent.sample(); await turn();
  agent.pause(); wiped(frames[0]);
  const queue = join(root, readdirSync(root).find(n => n.endsWith('.queue.json')));
  assert.ok(JSON.parse(readFileSync(queue))[0].events.some(e => e.kind === 'summary'));
  ms += 5000; await agent.sample(); assert.equal(frames.length, 1);
  agent.resume(); await agent.sample(); ms += 5000; await agent.sample(); await inflight;
  state.revoked = true; await assert.rejects(agent.heartbeat());
  assert.ok(providerSignal.aborted); wiped(frames[1]);
  assert.deepEqual(JSON.parse(readFileSync(queue)), []);
  release(); await turn(); agent.flush(); await agent.upload();
  assert.equal(state.batches.length, 0); assert.deepEqual(JSON.parse(readFileSync(queue)), []);
  await agent.stop();
});

test('remote pause interrupts a provider, local pause survives restart and offline metadata drains after recovery', async t => {
  const root = temporary(t), { state, origin } = await coreFixture(t), storage = memoryStore();
  let ms = 0, reads = 0, offline = false, started, release;
  const running = new Promise(r => { started = r; }), gate = new Promise(r => { release = r; });
  const frame = sentinel();
  state.approved = true; state.policy = { l2Enabled: true };
  const options = { root, origin, storage, now: () => epoch + ms, mono: () => ms,
    samplerImpl() { reads++; return raw; }, captureImpl: () => frame, providerImpl: async () => { started(); await gate; return result; },
    fetchImpl: (url, init) => { if (offline) throw Error('controlled offline'); return fetch(url, init); } };
  const first = createWorkPulseAgent(options);
  await first.heartbeat(); await first.sample(); ms += 5000; await first.sample(); await running;
  state.version++; state.policy.paused = true; await first.heartbeat(); wiped(frame);
  release(); await turn(); await first.sample(); assert.equal(reads, 2);
  first.pause(); await first.stop();
  state.policy.paused = false; state.version++;
  const second = createWorkPulseAgent(options);
  try {
    await second.heartbeat(); await second.sample(); assert.equal(reads, 2);
    second.resume(); offline = true; await assert.rejects(second.upload(), /controlled offline/);
    const queueFile = join(root, readdirSync(root).find(name => name.endsWith('.queue.json')));
    const committed = JSON.parse(readFileSync(queueFile));
    assert.equal(committed[0].events.length, 1);
    offline = false; await second.upload();
    assert.deepEqual(state.batches, committed); assert.deepEqual(JSON.parse(readFileSync(queueFile)), []);
    assert.deepEqual(validateAgentBatch(state.batches[0]), { ok: true });
  } finally { await second.stop(); }
});

test('pulse-only package verifies and starts unlinked without any Sales runtime or WeComArchive', async t => {
  const root = temporary(t), dir = join(root, 'package'), data = join(root, 'state');
  mkdirSync(dir); mkdirSync(data);
  const archive = join(root, 'pulse.zip');
  let file = archive;
  if (process.platform === 'win32' && process.versions.node.startsWith('24.')) {
    const license = join(root,'fixture-license.txt'), out = join(root,'build');
    writeFileSync(license,'Test fixture license');
    const buildScript = fileURLToPath(new URL('../scripts/build-collector.mjs', import.meta.url));
    const build = spawnSync(process.execPath, [buildScript,'--version','1.2.3','--mode','pulse-only',
      '--out',out,'--node-license',license], { stdio: 'inherit', windowsHide: true, timeout: 60000 });
    assert.equal(build.status, 0, build.error?.message);
    file = join(out,'collector-1.2.3.zip');
  } else writeFileSync(file, makeCollectorPackage({ mode: 'pulse-only', version: '1.2.3',
    node: Buffer.from('test node'), nodeLicense: Buffer.from('fixture license') }));
  const extract = spawnSync(process.platform === 'win32' ? join(process.env.SystemRoot, 'System32/tar.exe') : 'unzip',
    process.platform === 'win32' ? ['-xf',file,'-C',dir] : ['-q',file,'-d',dir], { stdio: 'inherit', windowsHide: true });
  assert.equal(extract.status, 0, extract.error?.message);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package-manifest.json'))), { mode: 'pulse-only' });
  for (const name of ['archive','app/assistant.mjs','app/archive-runtime.mjs','tools/hide-archive.ps1']) assert.equal(existsSync(join(dir,name)), false);
  const main = join(dir, 'app/main.mjs');
  const runtime = file === archive ? process.execPath : join(dir, 'node.exe');
  assert.equal(spawnSync(runtime, [main,'--verify-package'], { stdio: 'inherit', windowsHide: true }).status, 0);
  if (process.platform === 'win32') {
    // An unpaired device initializes without DPAPI encryption until begin succeeds. Observe the
    // normal long-lived entry point offline and request a graceful tray exit.
    writeFileSync(join(data,'work-pulse.json'), JSON.stringify({ origin: 'http://127.0.0.1:1' }));
    writeFileSync(join(data,'request-exit'), '');
    const run = spawnSync(runtime, [main,data], { stdio: 'inherit', windowsHide: true, timeout: 10000 });
    assert.equal(run.status, 0, run.error?.message); assert.ok(existsSync(join(data,'started.json')));
    assert.equal(existsSync(join(data,'archive-data')), false);
  }
  assert.throws(() => makeCollectorPackage({ version: '1.2.3', mode: 'sales+pulse' }), /WeComArchive/);
});

test('default sales+pulse validates its archive and can start Pulse with no linked Sales device', { skip: process.platform !== 'win32' }, t => {
  const root = temporary(t), data = join(root,'data'), archive = Buffer.from('fixture WeComArchive');
  mkdirSync(data);
  const zip = makeCollectorPackage({ version: '1.0.0', node: Buffer.from('node'), nodeLicense: Buffer.from('license'),
    archive, archiveHash: digest(archive) });
  writeFileSync(join(root,'package.zip'),zip);
  assert.equal(spawnSync(join(process.env.SystemRoot,'System32/tar.exe'), ['-xf',join(root,'package.zip'),'-C',root],
    { stdio: 'inherit', windowsHide: true }).status, 0);
  const main = join(root,'app/main.mjs');
  assert.equal(JSON.parse(readFileSync(join(root,'package-manifest.json'))).mode, 'sales+pulse');
  assert.equal(spawnSync(process.execPath,[main,'--verify-package'],{ stdio: 'inherit', windowsHide: true }).status,0);
  writeFileSync(join(data,'work-pulse.json'),JSON.stringify({ origin: 'http://127.0.0.1:1' }));
  writeFileSync(join(data,'request-exit'),'');
  const run = spawnSync(process.execPath,[main,data],{ stdio:'inherit', windowsHide:true, timeout:10000 });
  assert.equal(run.status,0,run.error?.message);
  assert.ok(existsSync(join(data,'work-pulse/status.json'))); assert.equal(existsSync(join(data,'archive-data')),false);
  rmSync(join(root, 'archive/WeComArchive.exe'));
  assert.equal(spawnSync(process.execPath,[main,'--verify-package'],{ stdio:'ignore',windowsHide:true }).status,1);
});
