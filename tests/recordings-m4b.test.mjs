import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAudioBridgeRunner } from '../sales-inbox/audio-bridge.mjs';
import { createCloudTranscription } from '../sales-inbox/cloud-transcription.mjs';
import { createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createCustomerAnalysis } from '../sales-inbox/customer-analysis.mjs';
import { allDossierFields } from '../sales-inbox/customer-dossier.mjs';
import { communicationSourcesByDate } from '../sales-inbox/customer-evidence.mjs';
import { createHarnessTranscription } from '../sales-inbox/harness-transcription.mjs';
import { makePersonnelPreview } from '../sales-inbox/personnel-preview.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { maxRecordingBytes, recordingMediaPath, recordingPath, recordingUploadPath, stageRecording } from '../sales-inbox/recording-media.mjs';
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
    accounts.directory.manage(person.id, 'fixture', 'access', { roles, teamIds: [team] });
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
  }));
}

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
  assert.equal((await endpoint(upload, supervisor.cookie, bytes, audio)).status, 403);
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
  assert.equal((await endpoint(media, seller.cookie)).status, 403);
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
  const amended = await mutate(supervisor, correction);
  assert.equal(amended.status, 200, await amended.clone().text());
  assert.equal((await amended.json()).recording.transcriptVersion, 2);
  assert.equal((await mutate(supervisor, correction)).status, 409);
  assert.equal((await mutate(other, { ...correction, version: 2 })).status, 403);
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
  const reserve = createServer();
  await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const origin = 'https://127.0.0.1:' + port;
  const { folder, cleanups, people: { seller } } = await seed(t, { origin, port,
    lan: { host: '127.0.0.1', subnet: '127.0.0.1', prefix: 32, certificate: tlsFile } });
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
