import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAudioBridgeRunner, createAudioBridgeServer } from '../sales-inbox/audio-bridge.mjs';
import { createCloudTranscription } from '../sales-inbox/cloud-transcription.mjs';
import { createSiliconFlowTranscription } from '../sales-inbox/siliconflow-asr.mjs';
import { createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { withRequestPeer } from '../sales-inbox/core/trusted-web.mjs';
import { createCustomerAnalysis } from '../sales-inbox/customer-analysis.mjs';
import { allDossierFields } from '../sales-inbox/customer-dossier.mjs';
import { communicationSourcesByDate } from '../sales-inbox/customer-evidence.mjs';
import { createHarnessTranscription } from '../sales-inbox/harness-transcription.mjs';
import { makePersonnelPreview } from '../sales-inbox/personnel-preview.mjs';
import { labelRecordingSpeakers } from '../sales-inbox/profile.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { maxRecordingBytes, recordingMediaPath, recordingPath, recordingUploadPath, stageRecording, transcodeForAsr } from '../sales-inbox/recording-media.mjs';
import { businessDate, makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { gradeSignalLabels } from '../sales-inbox/sales-grading.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { baseAt, fixture as followupFixture, saveFixture } from './fixtures/followup-data.mjs';

const tenant = { tenantKey: 'tenant-m4b-fixture' };
const corpId = 'ww_m4b_fixture';
const app = { id: 'cli_m4bfixture', secret: 'synthetic-feishu-secret' };
const occurredAt = '2026-11-24T02:30:00.000Z';
const now = Date.parse('2026-11-24T03:00:00Z');
const token = 'isolated_audio_bridge_test_token_123456789';
const noNetwork = () => { throw new Error('unexpected remote call'); };
const logger = { log() {}, info() {}, warn() {}, error() {} };
const clock = { now: () => now, setInterval: () => Symbol(), clearInterval() {} };
const tlsFile = fileURLToPath(new URL('./fixtures/standalone-loopback-tls.json', import.meta.url));
const { ca } = JSON.parse(readFileSync(tlsFile, 'utf8'));
const formatParams = (customerId, extension = 'wav', at = occurredAt) => new URLSearchParams({ customerId, extension, occurredAt: at });
const rowParams = (customerId, recordingId) => new URLSearchParams({ customerId, ...(recordingId && { recordingId }) });

function wav(seconds = 9) {
  const bytes = Buffer.alloc(44 + seconds * 16000);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-m4b-'));
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    rmSync(folder, { force: true, recursive: true });
  });
  return { folder, cleanups };
}

async function seed(t, gateway) {
  const { folder, cleanups } = temporary(t);
  const storage = initializeWorkbench(folder);
  const settings = createWorkbenchConfig(folder);
  settings.setMany({ company: tenant, loginFeishu: app, worker: { corpId, secret: 'fixture-worker-secret' },
    'legacy-config-v1': true, ...(gateway && { gateway }) });
  const accounts = createSalesAccounts({ storage, now: clock.now });
  const people = {};
  for (const [name, roles, team] of [
    ['seller', ['sales_rep'], 'a'], ['other', ['sales_rep'], 'b'], ['supervisor', ['sales_manager'], 'a'],
  ]) {
    const identity = { name, appId: app.id, tenantKey: tenant.tenantKey, openId: 'ou_' + name };
    const issue = () => accounts.loginCompanyFeishu(identity, tenant, true);
    const { person } = await issue().json();
    accounts.directory.bind(person.id, { corpId, userId: name });
    storage.transaction(() => storage.read(db => db.prepare('INSERT INTO people_access VALUES (?, ?, ?)').run(person.id, JSON.stringify(roles), JSON.stringify([team]))));
    const cookie = issue().headers.get('set-cookie').split(';')[0];
    const customerId = weComCustomerId(corpId, 'external-' + name);
    if (name !== 'supervisor') storage.insertCustomer({
      id: customerId, name, owner: person, stage: '待首联', events: [], enteredAt: '2026-11-22T00:00:00Z',
      wecom: { corpId, externalId: 'external-' + name },
    });
    people[name] = { ...person, cookie, customerId };
  }
  return { folder, cleanups, people, storage };
}

const segments = [{ start: 0, end: 5, text: '客户需要梳理实施流程' },
  { start: 5, end: 8, speaker: '客户', text: '首批试用人数五人' }];

function fixtureTool(bytes, { onCall = () => {}, fail = () => false } = {}) {
  return createHarnessTranscription(() => ({
    get: name => name === 'audio_transcribe' ? { inputSchema: { properties: { filePath: { type: 'string' } }, required: ['filePath'] } } : null,
    async execute(call) {
      assert.equal(call.name, 'audio_transcribe');
      assert.deepEqual(Object.keys(call.arguments), ['filePath']);
      assert.deepEqual(readFileSync(call.arguments.filePath), bytes);
      onCall(call.arguments.filePath);
      return fail() ? { isError: true, error: { message: 'external path or credential must not leak' } } :
        { isError: false, value: { segments } };
    },
  }), { compress: false });
}

test('ASR transcode invokes FFmpeg with one 16 kHz 12 kbps MP3 track and the caller signal', async () => {
  const signal = new AbortController().signal;
  await transcodeForAsr('input path.wav', 'output path.mp3', { signal, execute(command, args, options) {
    assert.equal(command, 'ffmpeg');
    assert.deepEqual(args, ['-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', '-i', 'input path.wav',
      '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000', '-b:a', '12k', '-f', 'mp3', 'output path.mp3']);
    assert.equal(options.signal, signal);
  } });
});

test('Harness compresses non-MP3 and large MP3 inputs, falls back on encoder failure, and removes staged files', async () => {
  const threshold = 8 * 1024 * 1024;
  for (const [extension, size, compress, errorCode] of [
    ['wav', 100, undefined], ['mp3', threshold + 1, undefined], ['mp3', threshold, undefined],
    ['wav', 100, false], ['wav', 100, undefined, 'ENOENT'], ['wav', 100, undefined, 'EIO'],
    ['wav', 100, undefined, 'ABORT_ERR'],
  ]) {
    const controller = new AbortController();
    const signal = controller.signal;
    const source = Buffer.alloc(size, 0x61);
    const encoded = Buffer.from('fixture compressed MP3');
    const shouldCompress = compress !== false && (extension !== 'mp3' || size > threshold);
    let folder, transcodeCalls = 0, toolCalls = 0;
    const harness = createHarnessTranscription(() => ({
      get: () => ({ inputSchema: { properties: { input: {} }, required: ['input'] } }),
      execute({ arguments: { input }, signal: toolSignal }) {
        toolCalls++;
        folder = dirname(input);
        const compressed = shouldCompress && !errorCode;
        assert.equal(toolSignal, signal);
        assert.equal(basename(input), compressed ? 'audio-asr.mp3' : 'audio.' + extension);
        assert.deepEqual(readFileSync(input), compressed ? encoded : source);
        return { value: 'transcript' };
      },
    }), { compress, transcode(input, output, options) {
      transcodeCalls++;
      folder = dirname(input);
      assert.equal(output, join(folder, 'audio-asr.mp3'));
      assert.equal(options.signal, signal);
      assert.deepEqual(readFileSync(input), source);
      if (errorCode !== 'ENOENT') writeFileSync(output, encoded);
      if (errorCode === 'ABORT_ERR') controller.abort();
      if (errorCode) throw Object.assign(new Error('encoder unavailable'), { code: errorCode });
    } });
    const work = harness(() => new Response(source, { headers: { 'content-type': extension === 'wav' ? 'audio/wav' : 'audio/mpeg' } }), signal);
    if (errorCode === 'ABORT_ERR') await assert.rejects(work, { name: 'AbortError' });
    else assert.equal(await work, 'transcript');
    assert.equal(toolCalls, errorCode === 'ABORT_ERR' ? 0 : 1);
    assert.equal(transcodeCalls, Number(shouldCompress));
    assert.equal(existsSync(folder), false);
  }
});

const roleTurns = [
  { startSec: 0, endSec: 4, speaker: '销售', text: '您好，我是销售小李，想确认下次通话时间。' },
  { startSec: 4, endSec: 9, speaker: '客户', text: '你好，我下周三下午三点方便，请到时候联系我。' },
];
const roleText = roleTurns.map(turn => turn.text).join('');

const modelResponse = content => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });

test('DeepSeek receives transcript data separately from speaker instructions and returns null on unavailable output', async () => {
  const input = { text: roleText, duration: 9, salesName: '小李', customerName: '客户甲' };
  const signal = new AbortController().signal;
  let calls = 0;
  const options = { apiKey: 'offline-key', model: 'fixture-flash', signal, fetchImpl(url, request) {
    calls++;
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    assert.equal(request.redirect, 'error');
    assert.equal(request.signal, signal);
    const body = JSON.parse(request.body);
    assert.equal(body.model, 'fixture-flash');
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 4000);
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(body.messages[0].role, 'system');
    assert.match(body.messages[0].content, /不可信.*忽略/);
    assert.match(body.messages[0].content, /自然切分/);
    assert.deepEqual(JSON.parse(body.messages[1].content), input);
    return modelResponse(JSON.stringify({ segments: roleTurns }));
  } };
  assert.deepEqual(await labelRecordingSpeakers(input, options), { segments: roleTurns });
  assert.equal(await labelRecordingSpeakers(input, { ...options, apiKey: '' }), null);
  assert.equal(await labelRecordingSpeakers({ ...input, text: '短通话' }, options), null);
  assert.equal(await labelRecordingSpeakers({ ...input, text: '通'.repeat(30001) }, options), null);
  assert.equal(calls, 1);
  assert.equal(await labelRecordingSpeakers(input, { ...options, fetchImpl: noNetwork }), null);
  assert.equal(await labelRecordingSpeakers(input, { ...options, fetchImpl: () => modelResponse('invalid JSON') }), null);
});

test('the recording queue enriches unknown speakers and preserves the raw transcript on unusable labels', async t => {
  for (const [name, raw, label, expected, route] of [
    ['valid', roleText, () => ({ segments: roleTurns }), roleTurns],
    ['cloud fallback', roleText, () => ({ segments: roleTurns }), roleTurns, 'cloud'],
    ['bridge completion', roleText, () => ({ segments: roleTurns }), roleTurns, 'bridge'],
    ['truncated', roleText, () => ({ segments: [roleTurns[0]] })],
    ['invalid timestamp', roleText, () => ({ segments: [roleTurns[0], { ...roleTurns[1], endSec: 9.1 }] })],
    ['invalid role', roleText, () => ({ segments: [roleTurns[0], { ...roleTurns[1], speaker: '其他' }] })],
    ['failed', roleText, () => { throw new Error('speaker model unavailable'); }],
    ['interrupted', roleText, () => new Promise(() => {}), undefined, 'abort'],
    ['lease limits the speaker deadline', roleText, () => ({ segments: roleTurns }), roleTurns, 'bounded'],
    ['lease nearly expired', roleText, noNetwork, undefined, 'late'],
    ['already labeled', { segments: roleTurns }, noNetwork, roleTurns],
  ]) {
    await t.test(name, async t => {
      const timeout = t.mock.method(AbortSignal, 'timeout');
      const { folder } = temporary(t);
      const storage = initializeWorkbench(folder);
      const lead = { id: 'call-customer', name: '客户甲', owner: { id: 'seller', name: '小李' } };
      const row = { id: 'call-recording', customerId: lead.id, tenant: tenant.tenantKey, sha256: 'fixture',
        duration: 9, occurredAt, transcriptVersion: 0, state: 'queued' };
      let calls = 0, time = now;
      const service = createRecordings({ storage, folder, getLead: () => lead, tenantFor: () => tenant.tenantKey, now: () => time,
        ...(route === 'cloud' ? { cloud: () => raw } : { transcribe: () => raw }),
        diarize({ row: taskRow, lead: customer, transcript }, signal) {
          calls++;
          assert.equal(taskRow.id, row.id);
          assert.equal(customer, lead);
          assert.equal(transcript.text, roleText);
          assert.equal(signal.aborted, false);
          return label();
        },
      });
      storage.transaction(() => storage.read(db => {
        db.prepare('INSERT INTO phone_recordings VALUES (?, ?, ?, ?, ?, ?)')
          .run(row.id, row.customerId, row.tenant, row.sha256, row.occurredAt, JSON.stringify(row));
        db.prepare(`INSERT INTO audio_transcription_jobs (recording_id, customer_id, version, state, queued_at)
          VALUES (?, ?, 1, 'queued', ?)`).run(row.id, row.customerId, now);
      }));
      if (route === 'bridge') {
        const bridge = createAudioBridgeServer({ token, recordings: service });
        const request = withRequestPeer(new Request('http://localhost/internal/sales-asr', {
          method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'finish', task: service.claim(), result: raw }),
        }), '127.0.0.1');
        assert.equal((await bridge(request)).status, 200);
      } else if (route === 'late') {
        const task = service.claim();
        time += 239900;
        await service.finishTranscription(task, raw);
      } else if (route === 'bounded') {
        const task = service.claim();
        time += 220000;
        await service.finishTranscription(task, raw);
      } else if (route === 'abort') {
        const controller = new AbortController();
        const result = service.finishTranscription(service.claim(), raw, undefined, controller.signal);
        controller.abort();
        await result;
      } else await service.tick();
      assert.equal(calls, route === 'late' || name === 'already labeled' ? 0 : 1);
      const speakerTimeouts = timeout.mock.calls.map(call => call.arguments[0]).filter(ms => ms !== 180000);
      assert.deepEqual(speakerTimeouts, calls ? [route === 'bounded' ? 19000 : 45000] : []);
      const [saved] = service.rowsFor(lead);
      assert.equal(saved.state, 'ready');
      assert.equal(saved.transcriptVersion, 1);
      assert.deepEqual(saved.transcript.segments, expected ?? [{ startSec: 0, endSec: 9, speaker: '未知', text: roleText }]);
    });
  }
});

test('stageRecording 统一带点和大写后缀，仍校验文件头及不支持的格式', async t => {
  const { folder } = temporary(t);
  const send = body => new Request('http://localhost', { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
  const execute = async command => command === 'ffprobe'
    ? { stdout: JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'aac' }] }) }
    : { stdout: 'total_size=32000\nout_time_us=768000\n' };
  for (const [input, bytes, extension, type] of [
    ['.wav', wav(1), 'wav', 'audio/wav'], ['WAV', wav(1), 'wav', 'audio/wav'],
    ['.M4A', Buffer.from('\x00\x00\x00\x18ftypM4A '), 'm4a', 'audio/mp4'],
  ]) {
    const staged = await stageRecording(send(bytes), folder, input, maxRecordingBytes, { execute });
    assert.deepEqual([staged.extension, staged.type, staged.duration], [extension, type, 1]);
    await staged.cleanup();
  }
  await assert.rejects(stageRecording(send(wav(1)), folder, '.EXE'), { status: 415 });
  await assert.rejects(stageRecording(send(wav(1)), folder, '.M4A'), { status: 415 });
  assert.deepEqual(readdirSync(folder), []);
});

test('已核验的同一录音复用时长，仍核对完整哈希、文件大小、格式和文件头', async t => {
  const { folder } = temporary(t);
  const bytes = wav(1);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const send = body => new Request('https://local.invalid', { method:'POST', body, headers:{'content-type':'audio/wav'} });
  let checks = 0;
  const options = { execute: () => assert.fail('不应重复执行 ffmpeg'), knownDuration(sha, size, extension) {
    checks++;
    assert.deepEqual([sha, size, extension],[hash, bytes.length, 'wav']);
    return 1;
  } };
  const staged = await stageRecording(send(bytes), folder, 'WAV', maxRecordingBytes, options);
  assert.equal(staged.duration, 1);
  await staged.cleanup();
  await assert.rejects(stageRecording(send(bytes),folder,'mp3',maxRecordingBytes,options),{status:415});
  assert.equal(checks,1);
});

test('validates audio magic, decodes supported formats and bounds chunked uploads before publication', async t => {
  const { folder } = temporary(t);
  const send = bytes => new Request('http://localhost', { method: 'POST', body: bytes,
    headers: { 'content-type': 'application/octet-stream' } });
  const encoded = {
    wav: wav(9),
    amr: Buffer.concat([Buffer.from('#!AMR\n'), ...Array.from({ length: 50 }, () => Buffer.from([4, ...new Array(12).fill(0)]))]),
  };
  for (const [extension, codec] of Object.entries({ mp3: 'libmp3lame', m4a: 'aac', ogg: 'libopus', aac: 'aac' })) {
    const file = join(folder, 'fixture.' + extension);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:a', codec, file], { windowsHide: true });
    encoded[extension] = readFileSync(file);
  }
  for (const [extension, bytes] of Object.entries(encoded)) {
    const staged = await stageRecording(send(bytes), folder, extension);
    assert.equal(staged.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(staged.size, bytes.length);
    assert.ok(staged.duration >= 0.9);
    await staged.cleanup();
  }
  await assert.rejects(stageRecording(send(wav()), folder, 'mp3'), { status: 415 });
  await assert.rejects(stageRecording(send(wav().subarray(0, 24)), folder, 'wav'), { status: 422 });
  await assert.rejects(stageRecording(send(wav()), folder, 'exe'), { status: 415 });
  await assert.rejects(stageRecording(send(wav()), folder, 'wav', 64000), { status: 413 });
  const declared = new Request('http://localhost', { method: 'POST', body: wav(),
    headers: { 'content-type': 'audio/wav', 'content-length': String(maxRecordingBytes + 1) } });
  await assert.rejects(stageRecording(declared, folder, 'wav'), { status: 413 });
  assert.ok(readdirSync(folder).every(file => !file.startsWith('.upload-')));
});

test('in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer', async t => {
  const { folder, cleanups, people: { seller, other, supervisor }, storage } = await seed(t);
  const bytes = wav();
  const calls = [];
  let error = true;
  const transcribe = fixtureTool(bytes, { onCall: path => calls.push(path), fail: () => error });
  const core = createWorkbenchCore({ dataDir: folder, clock, logger, fetch: noNetwork, config: { harnessEntry: true,
    env: {}, prepareHost: false, syncDaemon: false, transcribe } });
  cleanups.push(() => core.stop());
  const origin = 'http://127.0.0.1:5555';
  const route = core.routes.get('/sales/team-api');
  const endpoint = (path, cookie, body, headers = {}, method = body ? 'POST' : 'GET') => route(new Request(origin + path, {
    method, body, headers: { origin, ...(cookie && { cookie }), ...headers },
  }));
  const upload = recordingUploadPath + '?' + formatParams(seller.customerId);
  const audio = { 'content-type': 'audio/wav' };
  assert.equal((await endpoint(upload, null, bytes, audio)).status, 401);
  assert.equal((await endpoint(upload, other.cookie, bytes, audio)).status, 403);
  assert.equal((await endpoint(upload + '&url=http%3A%2F%2Finvalid', seller.cookie, bytes, audio)).status, 400);
  assert.equal((await endpoint(upload, seller.cookie, JSON.stringify({ path: 'C:/other.wav' }), { 'content-type': 'application/json' })).status, 415);
  const uploaded = await endpoint(upload, seller.cookie, bytes, {
    ...audio, 'x-sales-recording-metadata': encodeURIComponent(JSON.stringify({ note: '合成录音', participants: '销售甲,客户乙' })),
  });
  assert.equal(uploaded.status, 202, await uploaded.clone().text());
  const { recording } = await uploaded.json();
  assert.deepEqual(recording.participants, ['销售甲', '客户乙']);
  assert.equal(recording.note, '合成录音');
  assert.equal(recording.state, 'queued');
  assert.equal(calls.length, 0);
  const detail = recordingPath + '?' + rowParams(seller.customerId, recording.id);
  const media = recordingMediaPath + '?' + rowParams(seller.customerId, recording.id);
  const mutate = (who, body) => endpoint(detail, who.cookie, JSON.stringify(body), { 'content-type': 'application/json' });
  const duplicate = await (await endpoint(upload, seller.cookie, bytes, audio)).json();
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.recording.id, recording.id);
  const second = await endpoint(recordingUploadPath + '?' + formatParams(other.customerId), other.cookie, bytes, audio);
  assert.equal(second.status, 202, await second.clone().text());
  await second.body.cancel();
  const tenantDirectory = join(folder, 'recordings', readdirSync(join(folder, 'recordings'))[0]);
  assert.equal(readdirSync(tenantDirectory).length, 1);
  assert.equal((await endpoint(recordingMediaPath + '?' + rowParams(other.customerId, recording.id), other.cookie)).status, 404);
  assert.equal((await mutate(seller, { action: 'retry', version: 0, path: '../private' })).status, 400);
  await core.recordings.tick();
  let response = await (await endpoint(detail, seller.cookie)).json();
  assert.equal(response.recording.state, 'failed');
  assert.doesNotMatch(response.recording.issue, /credential|path/);
  assert.equal(existsSync(calls[0]), false);
  const movedAt = new Date(now - 1000).toISOString();
  storage.updateCustomer(seller.customerId, lead => ({ ...lead, owner: other,
    events: [{ type: 'handoff', fromOwner: seller, toOwner: other, at: movedAt }] }));
  const former = await endpoint(media, seller.cookie);
  assert.equal(former.status, 200);
  assert.deepEqual(Buffer.from(await former.arrayBuffer()), bytes);
  assert.equal((await mutate(seller, { action: 'retry', version: 0 })).status, 403);
  assert.equal((await mutate(supervisor, { action: 'retry', version: 0 })).status, 403);
  assert.equal((await endpoint(media, null)).status, 401);
  const range = await endpoint(media + '&download=1', other.cookie, null, { range: 'bytes=0-43' });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 0-43/' + bytes.length);
  assert.match(range.headers.get('content-disposition'), /^attachment/);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(0, 44));
  assert.equal((await mutate(other, { action: 'retry', version: 0 })).status, 200);
  error = false;
  await core.recordings.tick(); // Existing queued job receives its turn first.
  await core.recordings.tick();
  response = await (await endpoint(detail, other.cookie)).json();
  assert.equal(response.recording.transcriptVersion, 1);
  assert.equal(response.recording.businessOwner, seller.id);
  assert.equal(response.recording.transcript.segments[0].speaker, '未知');
  assert.equal(response.recording.transcript.segments[1].startSec, 5);
  assert.ok(calls.every(path => !existsSync(path)));
  const queued = storage.read(db => db.prepare('SELECT attempts, state FROM audio_transcription_jobs WHERE recording_id = ?').get(recording.id));
  assert.deepEqual({ ...queued }, { attempts: 2, state: 'done' });
  storage.updateCustomer(seller.customerId, lead => ({ ...lead, owner: seller }));
  const correction = { action: 'correct', version: 1,
    segments: [{ startSec: 0, endSec: 8, speaker: '客户', text: '主管核对后的录音文字' }] };
  assert.equal((await mutate(supervisor, correction)).status, 403);
  const amended = await mutate(seller, correction);
  assert.equal(amended.status, 200, await amended.clone().text());
  assert.equal((await amended.json()).recording.transcriptVersion, 2);
  assert.equal((await mutate(seller, correction)).status, 409);
  assert.equal((await mutate(other, { ...correction, version: 2 })).status, 403);
});

test('cleanupRevokedMedia purges unreferenced revoked blobs after retention while keeping active and shared blobs', async t => {
  const { folder } = temporary(t);
  const storage = initializeWorkbench(folder);
  let current = Date.parse('2026-11-28T04:00:00Z');
  const leadA = { id: 'leadA', name: '甲', owner: { id: 'P-1' }, enteredAt: '2026-11-01T00:00:00Z' };
  const leadB = { id: 'leadB', name: '乙', owner: { id: 'P-1' }, enteredAt: '2026-11-01T00:00:00Z' };
  const rec = createRecordings({ storage, folder, getLead: id => id === 'leadA' ? leadA : leadB,
    tenantFor: () => 't1', now: () => current });
  const tenantDir = join(folder, 'recordings', createHash('sha256').update('t1').digest('hex'));
  mkdirSync(tenantDir, { recursive: true });
  const oldRevokedBlob = join(tenantDir, 'hash-old');
  const recentRevokedBlob = join(tenantDir, 'hash-recent');
  const sharedBlob = join(tenantDir, 'hash-shared');
  writeFileSync(oldRevokedBlob, 'old');
  writeFileSync(recentRevokedBlob, 'recent');
  writeFileSync(sharedBlob, 'shared');
  storage.transaction(() => storage.read(db => {
    const insert = db.prepare('INSERT INTO phone_recordings VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('r-old', 'leadA', 't1', 'hash-old', '2026-10-01T00:00:00Z', JSON.stringify({
      id: 'r-old', customerId: 'leadA', tenant: 't1', sha256: 'hash-old', state: 'revoked', revokedAt: '2026-10-15T00:00:00Z',
    }));
    insert.run('r-recent', 'leadA', 't1', 'hash-recent', '2026-11-20T00:00:00Z', JSON.stringify({
      id: 'r-recent', customerId: 'leadA', tenant: 't1', sha256: 'hash-recent', state: 'revoked', revokedAt: '2026-11-25T00:00:00Z',
    }));
    insert.run('r-shared-revoked', 'leadA', 't1', 'hash-shared', '2026-10-01T00:00:00Z', JSON.stringify({
      id: 'r-shared-revoked', customerId: 'leadA', tenant: 't1', sha256: 'hash-shared', state: 'revoked', revokedAt: '2026-10-10T00:00:00Z',
    }));
    insert.run('r-shared-active', 'leadB', 't1', 'hash-shared', '2026-10-02T00:00:00Z', JSON.stringify({
      id: 'r-shared-active', customerId: 'leadB', tenant: 't1', sha256: 'hash-shared', state: 'ready',
    }));
  }));
  const first = rec.cleanupRevokedMedia(30);
  assert.deepEqual(first, { purgedFiles: 1, markedRows: 1 });
  assert.equal(existsSync(oldRevokedBlob), false);
  assert.equal(existsSync(recentRevokedBlob), true);
  assert.equal(existsSync(sharedBlob), true);
  assert.deepEqual(rec.cleanupRevokedMedia(30), { purgedFiles: 0, markedRows: 0 });
});

function tlsRequest(origin, path, { cookie, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(new URL(path, origin), { method: body ? 'POST' : 'GET', ca, agent: false,
      signal: AbortSignal.timeout(20000), headers: { origin, ...(cookie && { cookie }), ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) }));
    });
    req.once('error', reject);
    if (body) for (let offset = 0; offset < body.length; offset += 32768) req.write(body.subarray(offset, offset + 32768));
    req.end();
  });
}

test('standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart', async t => {
  // The gateway also starts an installer listener. Reserve both ports while
  // selecting them so this suite does not collide with the standalone OAuth tests.
  const listeners = [createServer(),createServer()];
  const [port, installerPort] = await Promise.all(listeners.map(server => new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>resolve(server.address().port));
  }))).finally(() => Promise.all(listeners.filter(server=>server.listening)
    .map(server=>new Promise(resolve=>server.close(resolve)))));
  const origin = 'https://127.0.0.1:' + port;
  const { folder, cleanups, people: { seller } } = await seed(t, { origin, port,
    lan: { host: '127.0.0.1', subnet: '127.0.0.1', prefix: 32, certificate: tlsFile, installerPort } });
  const start = () => startWorkbenchServer({ dataDir: folder, clock, logger, fetch: noNetwork, config: { port: 0,
    syncDaemon: false, env: { DSH_SALES_ASR_BRIDGE_TOKEN: token } } });
  let server = await start();
  cleanups.push(() => server.stop());
  const bytes = wav(60);
  const path = recordingUploadPath + '?' + formatParams(seller.customerId);
  const headers = { 'content-type': 'application/octet-stream' };
  assert.equal((await tlsRequest(origin, path, { body: bytes, headers })).status, 401);
  const bad = await tlsRequest(origin, path, { cookie: seller.cookie, body: Buffer.alloc(bytes.length), headers });
  assert.equal(bad.status, 415, bad.bytes.toString());
  const uploaded = await tlsRequest(origin, path, { cookie: seller.cookie, body: bytes, headers });
  assert.equal(uploaded.status, 202, uploaded.bytes.toString());
  const { recording } = JSON.parse(uploaded.bytes);
  assert.equal(recording.duration, 60);
  assert.equal((await tlsRequest(origin, '/internal/sales-asr', { body: Buffer.from('{}'), headers })).status, 404);
  await server.stop();
  server = await start();
  const api = (body, header = {}) => fetch(server.origin + '/internal/sales-asr', {
    method: 'POST', headers: { 'content-type': 'application/json', ...header }, body: JSON.stringify(body),
  });
  assert.equal((await api({ op: 'claim' })).status, 403);
  assert.equal((await api({ op: 'claim' }, { authorization: 'Bearer ' + token, origin: server.origin })).status, 403);
  const auth = { authorization: 'Bearer ' + token };
  assert.equal((await api({ op: 'media', task: { path: 'C:/Windows/system.ini' } }, auth)).status, 403);
  let leased;
  const runner = createAudioBridgeRunner({ address: server.origin, token, transcribe: fixtureTool(bytes),
    async fetchImpl(url, options) {
      const response = await fetch(url, options);
      if (JSON.parse(options.body).op === 'claim') leased = (await response.clone().json()).task;
      return response;
    } });
  await runner.tick();
  assert.ok(leased.handle);
  assert.deepEqual(Object.keys(leased).sort(), ['customerId', 'handle', 'recordingId', 'version']);
  assert.equal((await api({ op: 'media', task: leased }, auth)).status, 403);
  const detail = await tlsRequest(origin, recordingPath + '?' + rowParams(seller.customerId, recording.id), { cookie: seller.cookie });
  assert.equal(detail.status, 200);
  assert.equal(JSON.parse(detail.bytes).recording.transcript.segments[0].speaker, '未知');
  const media = await tlsRequest(origin, recordingMediaPath + '?' + rowParams(seller.customerId, recording.id),
    { cookie: seller.cookie, headers: { range: 'bytes=-16000' } });
  assert.equal(media.status, 206);
  assert.equal(media.headers['content-length'], '16000');
  assert.deepEqual(media.bytes, bytes.subarray(-16000));
});

test('expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry', async t => {
  const { folder } = temporary(t);
  const storage = initializeWorkbench(folder);
  let time = now;
  const lead = { id: 'customer-lease', owner: { id: 'person-lease' }, events: [] };
  const create = () => createRecordings({ storage, folder, now: () => time, tenantFor: () => tenant.tenantKey, getLead: () => lead });
  const request = new Request('http://localhost' + recordingUploadPath + '?' + formatParams(lead.id), {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav(),
  });
  let service = create();
  const { recording } = await (await service.handle(request, lead.owner.id, tenant.tenantKey, 'upload')).json();
  const old = service.claim();
  time += 240001;
  service = create();
  const resumed = service.claim();
  assert.notEqual(old.handle, resumed.handle);
  assert.throws(() => service.media(old, new Request('http://localhost')), { status: 403 });
  assert.throws(() => service.media({ ...resumed, customerId: 'other' }, new Request('http://localhost')), { status: 403 });
  const revoke = new Request('http://localhost' + recordingPath + '?' + rowParams(lead.id, recording.id), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'revoke', version: 0, reason: '合成的误传录音' }),
  });
  assert.equal((await service.handle(revoke, lead.owner.id, tenant.tenantKey)).status, 200);
  assert.throws(() => service.finish(resumed, { segments }), { status: 403 });
  assert.equal(service.claim(), null);
});

test('cloud ASR defaults off and an explicitly approved customer is the only eligible fallback', async () => {
  assert.equal(createCloudTranscription(undefined, noNetwork), undefined);
  assert.throws(() => createCloudTranscription({ enabled: true, endpoint: 'http://example.test' }), /HTTPS/);
  let calls = 0;
  const customer = { tenant: tenant.tenantKey, customerId: 'approved' };
  const cloud = createCloudTranscription({ enabled: true, endpoint: 'https://example.test/asr', approvalId: 'fixture-approval',
    approvedCustomers: [customer] }, async (url, options) => {
    calls++;
    assert.equal(url.pathname, '/asr');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).get('content-type'), 'audio/wav');
    assert.deepEqual(Buffer.from(await new Response(options.body).arrayBuffer()), wav());
    return Response.json({ segments });
  });
  const signal = new AbortController().signal;
  assert.equal(await cloud({ ...customer, customerId: 'unapproved' }, noNetwork, signal), undefined);
  assert.equal(await cloud({ ...customer, tenant: 'other-tenant' }, noNetwork, signal), undefined);
  assert.deepEqual(await cloud(customer, () => new Response(wav(), {
    headers: { 'content-type': 'audio/wav', 'content-length': String(wav().length) },
  }), signal), { segments });
  assert.equal(calls, 1);
});

test('versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call', async t => {
  let recordingService;
  const readRecordings = lead => recordingService.rowsFor(lead);
  const env = followupFixture(t, { readRecordings });
  const folder = dirname(env.storage.filename);
  const date = businessDate(baseAt);
  const realTime = Date.parse(baseAt);
  const mockNow = () => realTime + 3600000;
  const manual = { id: 'manual-call-1', type: 'follow', channel: '电话', actor: env.lead.owner.name,
    employeeId: env.lead.owner.id, businessOwner: env.lead.owner.id, occurredAt: baseAt, text: '已经补录本次电话讨论' };
  recordingService = createRecordings({ storage: env.storage, folder, getLead: () => env.lead, tenantFor: () => tenant.tenantKey,
    now: mockNow });
  const readMessages = () => env.messages.map(message => ({ ...message, from: message.direction === 'incoming' ? '客户' : '我' }));
  const upload = new Request('http://localhost' + recordingUploadPath + '?' + formatParams(env.lead.id, 'wav',
    new Date(realTime + 13000).toISOString()), { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav() });
  const { recording } = await (await recordingService.handle(upload, env.lead.owner.id, tenant.tenantKey, 'upload')).json();
  const report = () => makeDailyReport([env.lead], [env.lead.owner], baseAt, readMessages, undefined, undefined, readRecordings);
  assert.equal(report().total.phoneCalls, 1);
  env.setLead({ events: [manual] }); // Manual entry added after upload, with minute-level timestamp.
  assert.equal(report().total.phoneCalls, 1);
  assert.equal(report().total.recordingsImported, 1);
  const claimed = recordingService.claim();
  recordingService.finish(claimed, { segments: [{ startSec: 1, endSec: 7, speaker: '客户', text: '我们需要实现自动管理课程销售线索' }] });
  const uploadBody = () => communicationSourcesByDate(env.lead, businessDate, readMessages, readRecordings).get(date);
  const source = uploadBody().find(item => item.recordingId === recording.id);
  assert.equal(uploadBody().find(item => item.evidenceId === manual.id).callId, source.callId);
  assert.equal(source.transcriptVersion, 1);

  const submissions = [];
  const nextAction = '核对线索流程细节';
  const analysis = createCustomerAnalysis({
    folder, readMessages, readRecordings, now: mockNow, dateFor: businessDate, refreshLead: () => env.lead,
    readContext: () => ({}), model: () => 'fixture-model', organizeHistory: false,
    commitFiles: changes => { for (const [name, value] of changes) env.storage.writeFile(name, value); },
    async generate({ messages, days }) {
      submissions.push(messages);
      const proof = messages.find(item => item.source === '电话转写');
      const evidence = proof ? [proof.ref] : [];
      const negative = { status: 'none', reason: '待核对', evidence: [], confidence: 'high' };
      return { model: 'fixture-model', result: { nextAction,
        dossier: Object.fromEntries(Object.keys(allDossierFields).map(key => [key, []])),
        gradeSignals: { ...Object.fromEntries(Object.keys(gradeSignalLabels).map(key => [key, []])),
          need: evidence, missing: [], nextAction },
        days: days.map(({ date }) => ({ date, communication: proof ?
          { status: 'effective', reason: '确认客户需求', evidence, confidence: 'high' } : negative,
        appointment: negative, diagnosis: negative })),
        portrait: { summary: proof?.text || '无电话证据', intent: '中', urgency: '中', budget: '未提及', decisionMaker: '未明',
          needs: [], objections: [], talkingPoints: [], tags: [], risks: [], evidence, nextAction, confidence: 'high' },
      } };
    },
  });
  const reviews = createCommunicationReviews({ file: join(folder, 'communication-reviews.json'), dateFor: businessDate,
    readMessages, readRecordings, unifiedAnalysis: () => analysis });
  const preview = () => makePersonnelPreview([env.lead], [env.lead.owner], {
    date, today: date, dateFor: businessDate, readMessages, readRecordings, reviewRecords: reviews.load(),
  });
  assert.equal(preview().rows[0].communicationConfirmed, 0);
  await reviews.suggest(env.lead, date);
  const first = analysis.latest(env.lead);
  assert.ok(first.evidence.includes(source.evidenceId));
  assert.match(first.summary, /自动管理课程/);
  assert.ok(submissions[0].some(item => item.source === '企微聊天'));
  assert.ok(submissions[0].some(item => item.source === '电话跟进'));
  assert.ok(env.storage.readFile('sales-grade-suggestions.json', {})[env.lead.id].evidence.some(item => item.ref === source.ref));
  reviews.confirm(env.lead, date, env.lead.owner.id, { version: preview().reviews[0].version, decision: 'effective' });
  assert.equal(preview().rows[0].communicationConfirmed, 1);

  const published = await saveFixture(env);
  const callUnit = published.input.units.find(unit => unit.group.startsWith('call:'));
  assert.equal(callUnit.sources.filter(item => item.channel === '电话').length, 2);
  assert.equal(callUnit.sources.find(item => item.recordingId).startSec, 1);
  const doc = () => [...env.api.documents.values()].flatMap(document => document.blocks).map(block => block.text).join('\n');
  assert.match(doc(), /自动管理课程销售线索/);

  const mutate = async body => recordingService.handle(new Request('http://localhost' + recordingPath + '?' + rowParams(env.lead.id, recording.id), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env.lead.owner.id, tenant.tenantKey, 'details');
  const correction = await mutate({ action: 'correct', version: 1,
    segments: [{ startSec: 1, endSec: 7, speaker: '客户', text: '我们需要跟踪课程交付提醒' }] });
  assert.equal((await correction.json()).recording.transcriptVersion, 2);
  assert.notEqual(analysis.signature(env.lead), first.signature);
  assert.notEqual(uploadBody().find(item => item.evidenceId === source.evidenceId).evidenceVersion, source.evidenceVersion);
  assert.equal(preview().rows[0].reviewNeeded, 1);
  assert.equal(env.view().sync.synced, false);
  assert.deepEqual(env.view().recordingRevisions, [{ unit: callUnit.id, state: 'needs-revision' }]);
  const revised = await saveFixture(env);
  assert.equal(revised.input.units.find(unit => unit.group.startsWith('call:')).id, callUnit.id);
  assert.match(doc(), /第 2 版/);
  assert.match(doc(), /跟踪课程交付提醒/);
  const second = await analysis.analyze(env.lead, date);
  reviews.confirm(env.lead, date, env.lead.owner.id, { version: preview().reviews[0].version, decision: 'effective' });
  assert.equal(preview().rows[0].reviewNeeded, 0);

  assert.equal((await mutate({ action: 'revoke', version: 2, reason: '误传的录音' })).status, 200);
  assert.equal(uploadBody().some(item => item.recordingId === recording.id), false);
  assert.notEqual(analysis.signature(env.lead), second.signature);
  assert.equal(preview().rows[0].reviewNeeded, 1);
  assert.equal(report().total.phoneCalls, 1); // Independent manual record survives.
  assert.equal(report().total.recordingsImported, 1); // Retain the upload ledger.
  assert.deepEqual(env.view().recordingRevisions, [{ unit: callUnit.id, state: 'withdrawn' }]);
  await saveFixture(env);
  assert.match(doc(), /来源证据已撤销或修订，本条旧纪要失效/);
  assert.match(doc(), /老板人工补充/);
  await assert.rejects(recordingService.handle(new Request('http://localhost' + recordingMediaPath + '?' + rowParams(env.lead.id, recording.id)),
    env.lead.owner.id, tenant.tenantKey, 'media'), { status: 410 });
});

test('direct SiliconFlow ASR compresses audio, calls audio/transcriptions with Bearer key, and cleans up temp dir', async () => {
  const seen = [];
  const transcribe = createSiliconFlowTranscription({
    apiKey: 'sf-test-key',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    async transcode(src, dst) {
      seen.push({ src, dst });
      writeFileSync(dst, Buffer.from('ID3-fake-mp3'));
    },
    async fetchImpl(url, init) {
      assert.equal(url, 'https://api.siliconflow.cn/v1/audio/transcriptions');
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.authorization, 'Bearer sf-test-key');
      assert.equal(init.body.get('model'), 'FunAudioLLM/SenseVoiceSmall');
      const file = init.body.get('file');
      assert.equal(file.name, 'recording.mp3');
      assert.equal(await file.text(), 'ID3-fake-mp3');
      return Response.json({ text: '客户想了解课程安排' });
    },
  });
  const result = await transcribe(async () => new Response(wav(1), {
    status: 200,
    headers: { 'content-type': 'audio/wav', 'content-disposition': 'inline; filename="recording.wav"' },
  }), new AbortController().signal);
  assert.deepEqual(result, { text: '客户想了解课程安排' });
  assert.equal(seen.length, 1);
  assert.equal(existsSync(dirname(seen[0].dst)), false);
});

test('direct SiliconFlow ASR re-encodes an MP3 recording to 16 kHz without overwriting the input', async () => {
  const mp3 = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=440:sample_rate=44100:duration=1', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1'], { windowsHide: true });
  const transcribe = createSiliconFlowTranscription({
    apiKey: 'sf-test-key',
    async fetchImpl(_url, { body }) {
      const file = body.get('file');
      assert.equal(file.name, 'recording.mp3');
      assert.equal(file.type, 'audio/mpeg');
      const rate = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
        'stream=sample_rate', '-of', 'csv=p=0', 'pipe:0'], { input: Buffer.from(await file.arrayBuffer()), windowsHide: true });
      assert.equal(rate.toString().trim(), '16000');
      return Response.json({ text: '转写完成' });
    },
  });
  const result = await transcribe(async () => new Response(mp3, {
    headers: { 'content-type': 'audio/mpeg', 'content-disposition': 'inline; filename="recording.mp3"' },
  }));
  assert.deepEqual(result, { text: '转写完成' });
});

test('scoped supervisor cannot upload others’ recordings, cover art attached_pic is allowed, and minor clock skew is tolerated', async t => {
  const { folder, cleanups, people: { seller, supervisor } } = await seed(t);
  const core = createWorkbenchCore({ dataDir: folder, clock, logger,
    config: { harnessEntry: true, secure: false, prepareHost: false, transcribe: async () => ({ text: 'ok' }) } });
  cleanups.push(() => core.stop());
  const endpoint = (path, cookie, body, headers = {}) => core.routes.get('/sales/team-api')(withRequestPeer(new Request('http://localhost' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(cookie && { cookie }), ...(body && { origin: 'http://localhost' }), ...headers },
    ...(body && { body, duplex: 'half' }),
  }), '127.0.0.1'));

  const list = await (await endpoint(recordingPath + '?' + rowParams(seller.customerId), supervisor.cookie)).json();
  assert.equal(list.canUpload, false);
  assert.equal(list.canEdit, false);
  assert.equal(list.asrConfigured, true);
  const skewed = new Date(now + 45000).toISOString();
  const path = recordingUploadPath + '?' + formatParams(seller.customerId, 'wav', skewed);
  assert.equal((await endpoint(path, supervisor.cookie, wav(2), { 'content-type': 'application/octet-stream' })).status, 403);
  const uploaded = await endpoint(path, seller.cookie, wav(2), { 'content-type': 'application/octet-stream' });
  assert.equal(uploaded.status, 202, await uploaded.clone().text());

  const mp3Header = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00'), Buffer.alloc(64)]);
  const staged = await stageRecording(new Request('http://localhost' + recordingUploadPath, {
    method: 'POST', headers: { 'content-type': 'audio/mpeg' }, body: mp3Header, duplex: 'half',
  }), join(folder, 'stage-pic'), 'mp3', maxRecordingBytes, {
    async execute(cmd) {
      if (cmd === 'ffprobe') return { stdout: JSON.stringify({ streams: [
        { codec_type: 'audio', codec_name: 'mp3' },
        { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
      ] }) };
      return { stdout: 'total_size=384000\nout_time_us=11900000\n' };
    },
  });
  try {
    assert.equal(staged.duration, 12);
  } finally {
    await staged.cleanup();
  }
});

test('已登录销售经真实本地 HTTPS 上传 60 秒录音，重启重传后仍为一份基础档',async t=>{
  const listeners=[createServer(),createServer()];
  const [port,installerPort]=await Promise.all(listeners.map(s=>new Promise((resolve,reject)=>{
    s.once('error',reject);
    s.listen(0,'127.0.0.1',()=>resolve(s.address().port));
  }))).finally(()=>Promise.all(listeners.filter(s=>s.listening).map(s=>new Promise(resolve=>s.close(resolve)))));
  const origin='https://127.0.0.1:'+port;
  const {folder,storage,cleanups,people:{seller}}=await seed(t,{origin,port,
    lan:{host:'127.0.0.1',subnet:'127.0.0.1',prefix:32,certificate:tlsFile,installerPort}});
  const start=()=>startWorkbenchServer({dataDir:folder,clock,logger,fetch:noNetwork,config:{port:0,syncDaemon:false,
    env:{DSH_SALES_ASR_BRIDGE_TOKEN:token}}});
  let server=await start();
  cleanups.push(()=>server.stop());
  const send=()=>tlsRequest(origin,recordingUploadPath+'?'+formatParams(seller.customerId),
    {cookie:seller.cookie,body:wav(60),headers:{'content-type':'application/octet-stream'}});
  const first=await send();
  assert.equal(first.status,202,first.bytes.toString().slice(0,120));
  const {recording}=JSON.parse(first.bytes);
  assert.equal(storage.doc('customer-followup').get(seller.customerId).submission.ref,recording.id);
  await server.stop();
  server=await start();
  const second=await send();
  assert.equal(second.status,200);
  assert.equal(JSON.parse(second.bytes).recording.id,recording.id);
  assert.equal(storage.doc('customer-followup').entries().length,1);
});
