import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { fixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createDoubaoAsr } from '../sales-inbox/doubao-asr.mjs';
import { labelRecordingSpeakers } from '../sales-inbox/profile.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const origin = 'https://sales.example';
const wav = Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'), Buffer.alloc(16000)]);
const providerResponse = (code, data = {}) => Response.json(data, { headers: { 'X-Api-Status-Code': code } });
const modelResponse = roles => Response.json({ choices: [{ message: { content: JSON.stringify({ roles }) } }] });
const lines = [
  { start_time: 10, end_time: 540, text: '您好，请问您校区多少人？', additions: { speaker: '1' } },
  { start_time: 560, end_time: 990, text: '三百人，想了解收费。', additions: { speaker: '0' } },
];

async function upload(f, id, bytes) {
  const window = new AbortController();
  const token = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: f.seller.name }).token;
  const path = '/sales/m-api/customers/' + id + '/recordings';
  const uploaded = await f.core.routes.get(routeFor(path).path)(new Request(origin + path + '?extension=wav', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'audio/wav' }, body: bytes, signal: window.signal,
  }));
  assert.ok([200, 202].includes(uploaded.status));
  const receipt = await uploaded.json();
  window.abort(); // Leaving the customer immediately after the acknowledgement.
  return receipt.recording.recordingId;
}

async function setup(t, { lostResponse = false, noRoles = false, multi } = {}) {
  const f = fixture(t);
  const ids = Array.from({ length: multi ? 4 : 1 }, (_, i) => {
    const externalId = 'recording' + i;
    const id = weComCustomerId(f.corp, externalId);
    f.customer(id, f.seller, { wecom: { corpId: f.corp, memberId: f.seller.name, externalId } });
    return id;
  });
  const files = ids.map((id, i) => { const bytes = Buffer.from(wav); bytes[45] = i; return bytes; });
  const jobs = ids.map((id, i) => upload(f, id, files[i]));
  if (multi) jobs.push(upload(f, ids[0], files[0]));
  const receipts = await Promise.all(jobs);
  if (multi) assert.equal(receipts[0], receipts.at(-1));
  await f.core.stop();
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const calls = [], timers = [], errors = [], timings = [];
  let host, source, queries = 0;
  const start = async () => {
    timers.length = 0;
    host = await startWorkbenchServer({
      dataDir: f.folder, config: { company: { tenantKey: 'tenant' }, port: 0, gateway: { origin, port },
        prepareHost: false, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32),
          DSH_SALES_DOUBAO_ASR_KEY: 'speech-test', DSH_SALES_ASR_API_KEY: 'legacy-test', DEEPSEEK_API_KEY: 'analysis-test' } },
      clock: { now: f.now, setInterval(fn, ms) { timers.push({ fn, ms }); return fn; }, clearInterval() {} },
      logger: { log() {}, info(key, fields) { if (key === '[sales-asr]') timings.push(JSON.parse(fields)); },
        warn() {}, error(...args) { errors.push(args); } },
      async fetch(url, init) {
        const body = JSON.parse(init.body);
        const op = new URL(url).pathname.split('/').pop();
        calls.push({ op, url, headers: new Headers(init.headers), body, redirect: init.redirect });
        if (op === 'submit') {
          source = new URL(body.audio.url);
          if (lostResponse) throw Error('connection closed');
          return providerResponse('20000000');
        }
        if (multi && op === 'query') return multi(new Headers(init.headers).get('x-api-request-id'));
        if (op === 'query') return queries++ === 0 ? providerResponse('20000002') :
          providerResponse('20000000', { result: { utterances: lines } });
        if (op === 'completions') return noRoles ? new Response(null, { status: 400 }) :
          modelResponse([{ speakerId: '0', role: '客户', text: '伪造的原话' }, { speakerId: '1', role: '销售' }]);
        throw Error('unexpected provider');
      },
    });
    assert.equal(host.health().recordingAsr.provider, 'volc.seedasr.auc');
  };
  await start();
  const tick = async () => {
    const slots = host.health().scheduler.timers.flatMap((name, i) => name.startsWith('audio-transcription') ? [timers[i]] : []);
    assert.equal(slots.length, 3);
    for (const slot of slots) slot.fn();
    while (host.health().scheduler.inFlight) await setImmediate();
    assert.deepEqual(errors, []);
  };
  const get = async (method = 'GET', headers = {}, suffix = '', target = source) => {
    const res = await new Promise((resolve, reject) => request({ hostname: '127.0.0.1', port, method, agent: false,
      path: target.pathname + target.search + suffix, headers: { host: target.host, ...headers },
    }, resolve).once('error', reject).end());
    return { status: res.statusCode, bytes: Buffer.concat(await Array.fromAsync(res)), headers: res.headers };
  };
  const row = (i = 0) => f.storage.read(db => JSON.parse(db.prepare('SELECT body FROM phone_recordings WHERE recording_id=?').get(receipts[i]).body));
  return { f, ids, row, calls, timings, get, tick, stop: () => host.stop(), restart: async () => { await host.stop(); await start(); } };
}

test('录音超过一分钟后继续及时查结果，分段耗时不包含密钥、客户、原文或临时链接', async t => {
  const s = await setup(t);
  try {
    await s.tick();
    await s.get();
    s.f.advance(65000);
    await s.tick();
    assert.equal(s.row().state,'running');
    s.f.advance(4000);
    await s.tick();
    assert.equal(s.row().state,'ready');
    const end = s.timings.at(-1);
    assert.equal(end.phase,'result-handled');
    assert.equal(end.providerAndPollingMs,69000);
    assert.equal(end.totalMs,end.queueMs + end.providerAndPollingMs + end.rolesAndSaveMs);
    assert.ok(s.timings.some(item=>item.phase==='source-read'));
    assert.ok(s.timings.every(item=>item.trace===end.trace));
    assert.doesNotMatch(JSON.stringify(s.timings),/asr-source|token=|WECOM-|speech-test|校区/);
    assert.equal(s.calls.filter(c=>c.op==='submit').length,1);
  } finally { await s.stop(); }
});

test('四位客户五个窗口同时上传，切走后独立转写、重复去重、乱序完成不串客户', async t => {
  const media = new Map();
  const s = await setup(t, { multi: id => {
    const index = media.get(id);
    if (index === 0 && s.f.now() < finishFirst) return providerResponse('20000001');
    return providerResponse('20000000', { result: { text: '独立录音' + index } });
  } });
  const finishFirst = s.f.now() + 12000;
  try {
    await s.tick();
    assert.equal(s.calls.length, 3);
    s.f.advance(2000);
    await s.tick();
    assert.equal(s.calls.length, 4);
    for (const call of s.calls) {
      assert.equal(call.op, 'submit');
      const audio = await s.get('GET', {}, '', new URL(call.body.audio.url));
      assert.equal(audio.status, 200);
      media.set(call.headers.get('x-api-request-id'), audio.bytes[45]);
    }
    assert.deepEqual([...media.values()].sort(), [0, 1, 2, 3]);
    s.f.advance(5000);
    await s.tick();
    s.f.advance(2000);
    await s.tick();
    assert.equal(s.row(0).state, 'running');
    for (const i of [1, 2, 3]) assert.equal(s.row(i).state, 'ready');
    s.f.advance(6000);
    await s.tick();
    for (const [i, id] of s.ids.entries()) {
      assert.equal(s.row(i).customerId, id);
      assert.equal(s.row(i).transcript.text, '独立录音' + i);
    }
    assert.equal(s.calls.filter(x => x.op === 'submit').length, 4);
  } finally { await s.stop(); }
});

test('豆包 2.0 标准版走真实销售网关，重启后继续查询，DeepSeek 只返回角色', async t => {
  const s = await setup(t);
  try {
    await s.tick();
    const [first] = s.calls;
    assert.equal(first.url, 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit');
    assert.equal(first.headers.get('x-api-key'), 'speech-test');
    assert.equal(first.headers.get('x-api-resource-id'), 'volc.seedasr.auc');
    assert.equal(first.headers.get('x-api-sequence'), '-1');
    assert.equal(first.redirect, 'error');
    assert.equal(first.body.audio.format, 'wav');
    assert.match(first.body.audio.url, /^https:\/\/sales\.example\/sales\/asr-source\?token=[A-Za-z0-9_-]{43}$/);
    assert.equal(first.body.request.ssd_version, '200');
    assert.ok(first.body.request.enable_speaker_info && first.body.request.show_utterances);
    assert.equal((await s.get('GET', {}, 'x')).status, 404);
    assert.equal((await s.get('GET', { cookie: 'sales_workbench=not-a-session' })).status, 404);
    assert.equal((await s.get('POST')).status, 404);
    assert.equal((await s.get('HEAD')).headers['content-length'], String(wav.length));
    assert.deepEqual((await s.get('GET', { range: 'bytes=0-43' })).bytes, wav.subarray(0, 44));
    assert.deepEqual((await s.get()).bytes, wav);
    await s.tick();
    assert.equal(s.calls.length, 1);
    await s.restart();
    s.f.advance(5000);
    await s.tick();
    assert.equal(s.row().state, 'running');
    s.f.advance(5000);
    await s.tick();
    assert.deepEqual(s.calls.map(x => x.op), ['submit', 'query', 'query', 'completions']);
    assert.equal(s.calls[1].headers.get('x-api-request-id'), first.headers.get('x-api-request-id'));
    assert.deepEqual(s.calls[1].body, {});
    assert.equal(s.calls[3].url, 'https://api.deepseek.com/chat/completions');
    assert.equal(s.calls[3].headers.get('authorization'), 'Bearer analysis-test');
    assert.equal(s.calls[3].headers.has('x-api-key'), false);
    assert.equal(s.row().state, 'ready');
    assert.deepEqual(s.row().transcript.segments.map(x => [x.startSec, x.endSec, x.text, x.speaker]),
      [[0.01, 0.54, lines[0].text, '销售'], [0.56, 0.99, lines[1].text, '客户']]);
    assert.equal((await s.get()).status, 404);
  } finally { await s.stop(); }
});

test('豆包提交回执丢失不重复提交，DeepSeek 不可用时保留未知角色和原话', async t => {
  const s = await setup(t, { lostResponse: true, noRoles: true });
  try {
    for (let i = 0; i < 3; i++) { await s.tick(); s.f.advance(6000); }
    assert.equal(s.calls.filter(x => x.op === 'submit').length, 1);
    assert.equal(s.row().state, 'ready');
    assert.deepEqual(s.row().transcript.segments.map(x => x.speaker), ['未知','未知']);
    assert.equal(s.row().transcript.text, lines.map(x => x.text).join('\n'));
  } finally { await s.stop(); }
});

test('豆包取音权限在撤销、跨租户或超过有效期时立即失效', async t => {
  const s = await setup(t);
  try {
    await s.tick();
    const change = (key, value) => s.f.write(db => db.prepare('UPDATE phone_recordings SET body=json_set(body,?,?)').run('$.' + key, value));
    change('tenant', 'other');
    assert.equal((await s.get()).status, 404);
    change('tenant', 'tenant');
    change('revokedAt', new Date(s.f.now()).toISOString());
    assert.equal((await s.get()).status, 404);
    change('revokedAt', null);
    assert.equal((await s.get()).status, 200);
    s.f.advance(15 * 60000);
    assert.equal((await s.get()).status, 404);
    s.f.advance(3 * 3600000);
    await s.tick();
    assert.match(s.row().issue, /超时/);
    assert.equal(s.calls.length, 1);
  } finally { await s.stop(); }
});

test('启用豆包不自动重试以前失败的录音', async t => {
  const s = await setup(t);
  try {
    s.f.write(db => db.exec(`
      UPDATE audio_transcription_jobs SET state='failed',attempts=1,issue='unavailable';
      UPDATE phone_recordings SET body=json_set(body,'$.state','failed')`));
    await s.restart();
    s.f.advance(60000);
    await s.tick();
    assert.equal(s.calls.length, 0);
    assert.equal(s.row().state, 'failed');
  } finally { await s.stop(); }
});

test('豆包拒绝空结果、无效时间戳、静音和取音失败，不信任服务商返回的角色名称', async () => {
  const signal = new AbortController().signal;
  const api = (code, result) => createDoubaoAsr({ apiKey: 'test', origin, fetchImpl: () => providerResponse(code, { result }) });
  for (const [code, result, expected] of [
    ['20000003', {}, 'ASR_SILENCE'], ['45000006', {}, 'MEDIA_UNAVAILABLE'],
    ['20000000', { text: '' }, 'INVALID_TRANSCRIPT'],
    ['20000000', { utterances: [{ ...lines[0], start_time: null }] }, 'INVALID_TRANSCRIPT'],
  ]) await assert.rejects(api(code, result).query('job', signal), { code: expected });
  const result = await api('20000000', { utterances: [{ ...lines[0], additions: { speaker: '客户' } }] }).query('job', signal);
  assert.equal(result.segments[0].speaker, '未知');
  assert.equal(result.segments[0].speakerId, undefined);
  assert.throws(() => createDoubaoAsr({ apiKey: 'test', origin: 'http://example.org' }), /HTTPS/);
  const input = { text: '一段没有明确角色的通话，确定不能伪造身份', segments: [{ speakerId: '1', text: '说话内容' }] };
  const duplicate = [{ speakerId: '1', role: '客户' }, { speakerId: '1', role: '销售' }];
  assert.equal(await labelRecordingSpeakers(input, { apiKey: 'test', fetchImpl: () => modelResponse(duplicate) }), null);
});
