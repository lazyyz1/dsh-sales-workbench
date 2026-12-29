import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { setup, openOffice, login, send, check, origin } from './fixtures/boss-gateway.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { dailyPreview } from '../sales-inbox/daily-metrics.mjs';
import { bossVoicePath, brainRoot } from '../sales-inbox/modules/brain/contract.mjs';
import { createVoiceInputService, parseWavHeader, isWavContentType, salesVoicePath, VOICE_INPUT_MAX_BYTES }
  from '../sales-inbox/modules/voice-input/index.mjs';

function wav(seconds = 1, { rate = 16000, channels = 1, bits = 16, extra = false } = {}) {
  const frame = channels * bits / 8, size = Math.round(seconds * rate) * frame;
  const offset = extra ? 58 : 36;
  const b = Buffer.alloc(offset + 8 + size + (size & 1));
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * frame, 28);
  b.writeUInt16LE(frame, 32); b.writeUInt16LE(bits, 34);
  if (extra) {
    b.write('LIST', 36); b.writeUInt32LE(4, 40); b.write('INFO', 44);
    b.write('JUNK', 48); b.writeUInt32LE(1, 52);
  }
  b.write('data', offset); b.writeUInt32LE(size, offset + 4);
  b.fill(0x53, offset + 8, offset + 8 + size);
  return b;
}
const host = new URL(origin).host;
const audio = wav(3, { extra:true });
const key = 'test-speech-key';
const overrides = { DSH_SALES_DOUBAO_ASR_KEY:key };
const input = { buffer:audio, tenantKey:'tenant', personId:'测试员工13812345678' };
const response = (result = { text:'测试听写' }, code = '20000000', status = 200) =>
  Response.json({ result }, { status, headers:{ 'x-api-status-code':code } });
const service = (fetchImpl, options) => createVoiceInputService({ apiKey:key, fetchImpl, ...options });
const post = (body = audio, headers = {}, chunked = false) =>
  ({ method:'POST', body, chunked, headers:{ 'content-type':'audio/wav', ...headers } });
const expected = { schemaVersion:1, text:'测试听写', durationSec:3 };
const meta = brainRoot + '/meta';

test('flash 一次 POST 精确请求契约、稳定脱敏 uid、清洗和按字符截断', async () => {
  const calls = [];
  const engine = service(async (url, init) => {
    calls.push({ url, ...init, body:JSON.parse(init.body) });
    return response({ text:' \x00先\u200B说\uFEFF' + '😀'.repeat(1001) });
  });
  const result = await engine.transcribe(input);
  assert.deepEqual(result, { text:'先说' + '😀'.repeat(998), durationSec:3, provider:'volc.bigasr.auc_turbo' });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash');
  assert.equal(call.method, 'POST');
  assert.equal(call.redirect, 'error');
  assert.ok(call.signal instanceof AbortSignal);
  const id = call.headers['X-Api-Request-Id'];
  assert.match(id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.deepEqual(call.headers, { 'Content-Type':'application/json', 'X-Api-Key':key,
    'X-Api-Resource-Id':'volc.bigasr.auc_turbo', 'X-Api-Request-Id':id, 'X-Api-Sequence':'-1' });
  const { uid } = call.body.user;
  assert.match(uid, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(uid, /测试员工|13812345678/);
  assert.deepEqual(call.body, { user:{ uid }, audio:{ format:'wav', data:audio.toString('base64') },
    request:{ model_name:'bigmodel', enable_itn:true, enable_punc:true } });
  await engine.transcribe(input);
  assert.equal(calls[1].body.user.uid, uid);
  assert.notEqual(calls[1].headers['X-Api-Request-Id'], id);
});

test('无整段文本则拼接分句；静音、空文本和仅控制符均为 422', async () => {
  const result = await service(() => response({ utterances:[{ text:'第一' }, { text:'句' }] })).transcribe(input);
  assert.equal(result.text, '第一句');
  for (const reply of [response({}, '20000003'), response({ text:' \n\u200d' }), response({})])
    await assert.rejects(service(() => reply).transcribe(input), { status:422, code:'VOICE_EMPTY' });
});

test('上游拒绝、限流、故障、异常响应、超时及取消统一脱敏', async () => {
  for (const fetchImpl of [401,403,429,500].map(s => () => response({ text:key }, '20000000', s)).concat([
    () => { throw Error(key); }, () => { throw new DOMException(key,'TimeoutError'); },
    () => new Response(key, { headers:{ 'x-api-status-code':'20000000' } }), () => response({}, '55000000'),
  ])) {
    await assert.rejects(service(fetchImpl).transcribe(input), error =>
      error.status === 503 && error.code === 'VOICE_ASR_UNAVAILABLE' && !error.message.includes(key));
  }
  const controller = new AbortController();
  const engine = service((url, { signal }) => new Promise((resolve,reject) =>
    signal.addEventListener('abort', () => reject(signal.reason))));
  const pending = engine.transcribe({ ...input, signal:controller.signal });
  controller.abort();
  await assert.rejects(pending, { status:503, code:'VOICE_ASR_UNAVAILABLE' });
});

test('PCM WAV 支持扩展块、奇数字节填充、双声道和时长边界', () => {
  for (const type of ['audio/wav','Audio/Wave; rate=16000','audio/x-wav']) assert.ok(isWavContentType(type));
  assert.ok(!isWavContentType('audio/wav-fake'));
  assert.equal(parseWavHeader(audio).durationSec, 3);
  assert.equal(parseWavHeader(wav(.15, { rate:48000, channels:2 })).durationSec, .15);
  assert.equal(parseWavHeader(wav(65, { rate:8000, bits:8 })).durationSec, 65);
  assert.equal(parseWavHeader(wav(1)).dataSize, 32000);
});

test('拒绝伪造魔数、损坏块、非 PCM、非法采样参数、过短及超过 65 秒', () => {
  const bad = [Buffer.from('not WAV'), audio.subarray(0, 44), wav(.149), wav(65.01), wav(0),
    wav(1,{channels:3}), wav(1,{bits:24}), wav(1,{rate:7999}), wav(1,{rate:48001})];
  for (const offset of [0,4,8,12,16,20,28,32,36,40]) {
    const b = wav(); b[offset] ^= 0xff; bad.push(b);
  }
  for (const bytes of bad) assert.throws(() => parseWavHeader(bytes), { status:400, code:'VOICE_INVALID_AUDIO' });
});

test('租户和员工分别限频，第 13 次拒绝，满 60 秒只释放对应次数', async () => {
  let at = 0, calls = 0;
  const engine = service(() => { calls++; return response(); }, { now:() => at });
  for (let i = 0; i < 12; ++i) { at = i * 100; await engine.transcribe(input); }
  const limited = { status:429, code:'RATE_LIMITED' };
  at = 59999;
  await assert.rejects(engine.transcribe(input), limited);
  await engine.transcribe({ ...input, personId:'other' });
  await engine.transcribe({ ...input, tenantKey:'other' });
  at++;
  await engine.transcribe(input);
  await assert.rejects(engine.transcribe(input), limited);
  assert.equal(calls, 15);
});

test('密钥及开关决定 meta，关闭、沙箱和停 AI 均不外呼', async t => {
  for (const apiKey of ['', '  ', 'x\ny', 'x\r']) assert.equal(service(null, { apiKey }).enabled(), false);
  let calls = 0;
  for (const options of [{}, { overrides }, { overrides:{ ...overrides, DSH_VOICE_INPUT:'0' } },
    { overrides, sandbox:{ enabled:true } }, { overrides:{ ...overrides, DSH_SALES_PAUSE_AI:'1' } }]) {
    const f = await setup(t, { ...options, fetchImpl:() => { calls++; return response(); } });
    const active = options.overrides === overrides && !options.sandbox;
    assert.equal((await check(f.direct(meta), 200)).voiceInputEnabled, active);
    if (!active) await check(f.direct(bossVoicePath, post()), 503, 'VOICE_UNAVAILABLE');
  }
  assert.equal(calls, 0);
});

test('老板办公网关直连，校验独立代理头、上下文、登录、老板角色和原始同源', async t => {
  let calls = 0;
  const f = await setup(t, { overrides, fetchImpl:() => { calls++; return response(); } });
  const gateway = await openOffice(f);
  const { contextId } = await check(f.direct(meta), 200);
  const call = (cookie, headers) => send(gateway.url, bossVoicePath, cookie, post(audio,
    { origin, 'content-type':'audio/x-wav', 'x-boss-brain-context':contextId, ...headers }, true));
  assert.deepEqual(await check(call(f.cookie), 200), expected);
  assert.equal(gateway.forwarded.at(-1).headers.get('content-type'), 'audio/wav');
  assert.equal(gateway.forwarded.at(-1).headers.get('x-boss-brain-context'), contextId);
  await check(send(f.service.origin, bossVoicePath, f.cookie, post()), 401);
  await check(call(null), 401);
  await check(call(f.cookie, { origin:'https://other.invalid' }), 403);
  await check(call(f.cookie, { 'x-boss-brain-context':'0'.repeat(64) }), 403);
  await check(call(f.cookie, { authorization:'Bearer fake' }), 403);
  const seller = f.accounts.directory.login({ userId:'seller', name:'seller', appId:'app', tenantKey:'tenant', openId:'ou_seller' });
  f.office.employeeRoles[seller.id] = { sales:'sales' };
  f.env.DSH_BOSS_BRAIN_EMPLOYEES += ',' + seller.id;
  await check(send(gateway.url, bossVoicePath, login(f.accounts,'seller'), post(audio,{origin})), 403);
  assert.equal(calls, 1);
  assert.equal(gateway.harnessCalls(), 0);
});

test('老板语音独立限额，办公网关与 Core 都拒绝超长、错误格式，聊天仍限 16 KiB', async t => {
  const f = await setup(t, { overrides, fetchImpl:() => response() });
  const { url } = await openOffice(f);
  for (const direct of [false,true]) {
    const call = (path, body, type = 'audio/wav', chunked = false) => direct
      ? f.direct(path, post(body, { 'content-type':type }, chunked))
      : send(url, path, f.cookie, post(body, { origin,'content-type':type }, chunked));
    await check(call(bossVoicePath, audio, 'application/json'), 415, 'UNSUPPORTED_MEDIA_TYPE');
    await check(call(bossVoicePath, 'not WAV'), 400, 'VOICE_INVALID_AUDIO');
    for (const chunked of [false,true]) await check(call(bossVoicePath, Buffer.alloc(VOICE_INPUT_MAX_BYTES+1),
      'audio/wav', chunked), 413, 'VOICE_TOO_LARGE');
    await check(call(brainRoot+'/chat', ' '.repeat(16385), 'application/json', true), 413, 'BODY_TOO_LARGE');
  }
});

test('老板识别途中撤权或跨越北京时间 22 点，拒绝返回文字', async t => {
  for (const revoke of [true,false]) {
    let at = Date.parse('2026-12-28T13:59:59Z');
    const f = await setup(t, { now:() => at, voiceInput:{ transcribe() {
      if (revoke) delete f.office.employeeRoles[f.id].boss;
      else at += 1000;
      return { text:'禁止返回' };
    } } });
    const { url } = await openOffice(f);
    const result = await check(send(url,bossVoicePath,f.cookie,post(audio,{origin})),403);
    assert.ok(!JSON.stringify(result).includes('禁止返回'));
  }
});

async function sales(t, options = {}) {
  const f = await setup(t, { team:true, overrides, fetchImpl:() => response(), ...options });
  const gateway = await openOffice(f);
  const { accounts, office, storage, now } = f;
  const seller = accounts.directory.login({ userId:'seller', name:'seller', appId:'app', tenantKey:'tenant', openId:'ou_seller' });
  office.employeeRoles[seller.id] = { sales:'sales' };
  office.salesGovernance = { tenantKey:'tenant' };
  office.singleReception = { enabled:true, employeeIds:[seller.id] };
  const sessions = createMobileSessions({ accounts, storage, now });
  const cookie = login(accounts,'seller');
  const pc = sessions.issue(seller.id, { sessionKind:'sales_pc', origin:'pc', parentToken:cookie.split('=')[1],
    pcSessionKey:accounts.teamSession(cookie,'app','tenant').key }).token;
  const phone = sessions.issue(seller.id, { sessionKind:'sales_feishu' }).token;
  const update = fields => storage.transaction(() => storage.read(db =>
    db.prepare('UPDATE people SET ' + fields + ' WHERE id=?').run(seller.id)));
  const call = (token, { base = token === pc ? gateway.url : f.teamUrl, loginCookie = token === pc ? cookie : null,
    headers, body, chunked } = {}) => send(base, salesVoicePath, loginCookie, post(body, {
      ...(base !== f.service.origin && { host, origin }), authorization:'Bearer ' + token, ...headers,
    }, chunked));
  return { ...f, seller, sessions, gateway, pc, phone, update, call };
}

test('销售电脑、飞书手机、企微侧栏共用二进制接口，电脑父 Cookie 和同源必验', async t => {
  const f = await sales(t);
  for (const token of [f.pc,f.phone]) {
    assert.deepEqual(await check(f.call(token, { chunked:true }), 200), expected);
    await check(f.call(token, { headers:{origin:'https://other.invalid'} }), 403);
  }
  await check(f.call(f.pc, {loginCookie:null}), 401);
  await check(f.call(f.pc, {base:f.teamUrl, loginCookie:f.cookie}), 403);
  await check(f.call(f.phone, {base:f.gateway.url, loginCookie:login(f.accounts,'seller')}), 403);
  const boss = f.sessions.issue(f.id,{ sessionKind:'boss_feishu' }).token;
  await check(f.call(boss), 403, 'MOBILE_SCOPE_FORBIDDEN');
  f.accounts.directory.bind(f.seller.id, { corpId:'wwTest', userId:'seller', name:'seller' });
  const wecom = f.sessions.issue(f.seller.id,{ sessionKind:'sales_wecom', corpId:'wwTest', userId:'seller' }).token;
  assert.deepEqual(await check(f.call(wecom), 200), expected);
  assert.equal(f.gateway.harnessCalls(), 0);
});

test('销售网关与 Core 双层限制实际字节，允许 60 秒 WAV，拒绝 JSON 和超限流', async t => {
  const f = await sales(t);
  for (const [token, base] of [[f.pc,f.gateway.url],[f.phone,f.teamUrl],[f.phone,f.service.origin]]) {
    const call = options => f.call(token, { base, ...options });
    assert.equal((await check(call({ body:wav(60), chunked:true }), 200)).durationSec, 60);
    await check(call({ headers:{ 'content-type':'application/json' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    for (const chunked of [true,false])
      await check(call({ body:Buffer.alloc(VOICE_INPUT_MAX_BYTES+1), chunked }), 413, 'VOICE_TOO_LARGE');
  }
});

test('离职、撤销销售资格、跨租户、撤销票据均拒绝，无外呼', async t => {
  let calls = 0;
  const f = await sales(t, { fetchImpl:() => { calls++; return response(); } });
  for (const fields of ["status='disabled'", 'sales_removed=1', "feishu_tenant='other'"]) {
    f.update(fields);
    await check(f.call(f.phone), 403);
    f.update("status='active',sales_removed=0,feishu_tenant='tenant'");
  }
  f.sessions.revoke(f.phone);
  await check(f.call(f.phone), 401);
  assert.equal(calls, 0);
});

test('销售电脑和手机均在识别后复核在职资格，撤权不返回文本', async t => {
  for (const kind of ['pc','phone']) {
    const f = await sales(t, { fetchImpl:() => { f.update('sales_removed=1'); return response(); } });
    const result = await check(f.call(f[kind]), 403, 'MOBILE_SALES_REVOKED');
    assert.equal(result.text, undefined);
  }
});

test('自定义引擎无需密钥，清空缓冲，沙箱与暂停优先，录音库、日报和客户档案不变', async t => {
  let captured;
  const f = await sales(t, { overrides:{}, voiceInput:{ transcribe({ buffer }) {
    captured = buffer;
    return { text:expected.text };
  } } });
  assert.equal((await check(f.direct(meta), 200)).voiceInputEnabled, true);
  const lead = { id:'voice-customer', tenantKey:'tenant', name:'test', owner:{ id:f.seller.id }, events:[],
    crmV2:{}, contactRestricted:true };
  f.storage.insertCustomer(lead);
  const snapshot = () => {
    const recordings = f.storage.read(db => db.prepare('SELECT body FROM phone_recordings').all().map(r => JSON.parse(r.body)));
    const customer = f.storage.getCustomer(lead.id).body;
    const { totals } = dailyPreview({ date:'2026-12-28', window:{ start:f.now()-1000, end:f.now()+1000 },
      people:[f.seller], leads:[customer], recordings:() => recordings });
    return { customer, recordings, calls:totals.phoneCalls, communication:totals.communicationConfirmed,
      files:readdirSync(f.dataDir,{recursive:true}).sort() };
  };
  const before = snapshot();
  assert.equal(before.calls, 0);
  assert.equal(before.recordings.length, 0);
  assert.deepEqual(await check(f.call(f.phone), 200), expected);
  assert.ok(captured.every(byte => byte === 0));
  assert.deepEqual(await check(f.direct(bossVoicePath, post()), 200), expected);
  assert.deepEqual(snapshot(), before);
  for (const file of before.files) {
    const path = join(f.dataDir,file);
    if (!statSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    assert.ok(!bytes.includes(expected.text) && !bytes.includes(audio) && !bytes.includes(audio.toString('base64')));
  }
  for (const flag of ['DSH_SALES_PAUSE_AI','DSH_SALES_SANDBOX_LOCAL']) {
    f.env[flag] = '1';
    await check(f.call(f.phone), 503, 'VOICE_UNAVAILABLE');
    delete f.env[flag];
  }
});

test('标准版复用既有 HTTPS 取音入口，仅在请求期间可访问内存字节', async t => {
  let source, served, requestId;
  const read = () => new Promise((resolve, reject) => {
    request(source, { headers:{host} }, resolve).once('error', reject).end();
  });
  const operations = [];
  const f = await setup(t, { team:true, overrides:{ ...overrides, DSH_VOICE_INPUT_MODE:'auc' },
    async fetchImpl(url, init) {
      const op = new URL(url).pathname.split('/').at(-1);
      operations.push(op);
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-api-resource-id'), 'volc.seedasr.auc');
      if (op === 'submit') {
        requestId = headers.get('x-api-request-id');
        const media = new URL(JSON.parse(init.body).audio.url);
        assert.equal(media.origin, origin);
        source = f.teamUrl + media.pathname + media.search;
        served = Buffer.concat(await Array.fromAsync(await read()));
        return response({});
      }
      assert.equal(headers.get('x-api-request-id'), requestId);
      return response();
    } });
  assert.deepEqual(await check(f.direct(bossVoicePath,post()), 200), expected);
  assert.deepEqual(operations,['submit','query']);
  assert.ok(served.equals(audio));
  const expired = await read();
  expired.resume();
  assert.equal(expired.statusCode, 404);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM audio_doubao_tasks').get().n),0);
});

test('同一员工跨老板和销售入口共用限频，识别故障不暴露上游内容', async t => {
  let calls = 0;
  const f = await sales(t, { fetchImpl:() => {
    calls++;
    if (calls === 1) throw Error('sensitive-provider-error');
    if (calls === 2) return response({},'20000003');
    return response();
  } });
  const boss = () => send(f.teamUrl,bossVoicePath,f.cookie,post(audio,{host,origin}));
  const error = await check(boss(),503,'VOICE_ASR_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(error), /sensitive-provider-error/);
  await check(boss(),422,'VOICE_EMPTY');
  f.accounts.directory.bind(f.id,{corpId:'wwVoice',userId:'boss',name:'boss'});
  const token = f.sessions.issue(f.id,{sessionKind:'sales_wecom',corpId:'wwVoice',userId:'boss'}).token;
  for (let i=0; i<10; ++i) await check(f.call(token),200);
  await check(boss(),429,'RATE_LIMITED');
  assert.equal(calls,12);
  await check(f.call(f.phone),200);
});

test('标准版提交失败即注销内存取音链接，禁止回退重发', async () => {
  let link, submits = 0;
  const engine = service(() => assert.fail('禁止切回极速版'), { mode:'auc', doubaoAsr:{
    origin,
    submit(id, token) {
      submits++;
      link = new Request(origin + '/sales/asr-source?token=' + token);
      throw Error('unknown submission status');
    },
  } });
  await assert.rejects(engine.transcribe(input), { status:503, code:'VOICE_ASR_UNAVAILABLE' });
  assert.equal(submits,1);
  assert.equal(engine.source(link),null);
});
