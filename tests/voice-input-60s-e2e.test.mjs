import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { setup, origin, send, check } from './fixtures/boss-gateway.mjs';
import { forwardBossBusiness } from '../sales-inbox/sales-team-gateway.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { bossVoicePath } from '../sales-inbox/modules/brain/contract.mjs';
import { salesVoicePath, parseWavHeader, VOICE_INPUT_MAX_BYTES } from '../sales-inbox/modules/voice-input/index.mjs';
import { encodeVoiceWav } from '../mobile-client/src/voice/recording-logic.js';

const headers = { host:new URL(origin).host, origin, 'content-type':'audio/wav' };
const transcribe = () => ({ text:'听写成功' });

function wav(seconds, rate = 16000) {
  const size = seconds * rate * 2;
  const b = Buffer.alloc(44 + size);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(size, 40);
  return b.fill(0x53, 44);
}

async function mobile(t, handler = transcribe) {
  const f = await setup(t, { team:true, voiceInput:{ transcribe:handler } });
  const { accounts, storage, now, office } = f;
  const seller = accounts.directory.login({ userId:'seller', name:'seller', appId:'app',
    tenantKey:'tenant', openId:'ou_seller' });
  office.employeeRoles[seller.id] = { sales:'sales' };
  office.salesGovernance = { tenantKey:'tenant' };
  office.singleReception = { enabled:true, employeeIds:[seller.id] };
  const sessions = createMobileSessions({ accounts, storage, now });
  const { token } = sessions.issue(seller.id, { sessionKind:'sales_feishu' });
  const auth = { ...headers, authorization:'Bearer ' + token };
  const post = body => send(f.teamUrl, salesVoicePath, null, { method:'POST', body, headers:auth });
  return { ...f, auth, post, seller, revoke:() => sessions.revoke(token) };
}

test('销售域只有两个精确语音路径放宽到 2.5 MiB，通用路径仍为 1 MiB', () => {
  const file = readFileSync(new URL('../deploy/linux/caddy/Caddyfile', import.meta.url), 'utf8');
  const domain = file.split('{$DSH_SALES_DOMAIN} {')[1].split(/^\}/m)[0];
  const sales = domain.indexOf('handle @sales {');
  assert.ok(sales > 0);
  assert.match(domain.slice(sales), /^handle @sales \{\s*request_body\s*\{\s*max_size 1048576\s*\}\s*import sales_gateway\s*\}/);
  const paths = [...domain.slice(0, sales).matchAll(/^\s*handle (\S+) \{\s*request_body\s*\{\s*max_size 2621440\s*\}\s*import sales_gateway\s*\}/gm)];
  assert.deepEqual(paths.map(m => m[1]).sort(), [salesVoicePath, bossVoicePath].sort());
});

test('手机经销售网关到 Core 完整转发 32、33、45、60 秒 WAV', async t => {
  const received = [];
  const f = await mobile(t, ({ buffer }) => {
    received.push(Buffer.from(buffer));
    return transcribe();
  });
  for (const seconds of [32, 33, 45, 60]) {
    const body = wav(seconds);
    assert.equal(body.length, 44 + 16000 * 2 * seconds);
    assert.deepEqual(await check(f.post(body), 200), { schemaVersion:1, text:'听写成功', durationSec:seconds });
    assert.ok(received.shift().equals(body));
  }
});

test('超字节与超时长分别拒绝，不进入识别', async t => {
  let calls = 0;
  const f = await mobile(t, () => { calls++; return transcribe(); });
  assert.equal(VOICE_INPUT_MAX_BYTES, 2 * 1024 ** 2 + 4096);
  await check(f.post(Buffer.alloc(VOICE_INPUT_MAX_BYTES + 1)), 413, 'VOICE_TOO_LARGE');
  // 66 秒 16 kHz 会先超字节，使用合法的 8 kHz 单独触发时长校验。
  await check(f.post(wav(66, 8000)), 400, 'VOICE_INVALID_AUDIO');
  assert.equal(calls, 0);
});

test('手机 44.1 / 48 kHz 采样经实际编码器生成 60 秒单声道 PCM16', async () => {
  for (const rate of [44100, 48000]) {
    const blob = encodeVoiceWav(new Float32Array(rate * 60).fill(0.5), rate);
    assert.equal(blob.type, 'audio/wav');
    assert.ok(blob.size < 2 * 1024 ** 2);
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.deepEqual(parseWavHeader(bytes), { audioFormat:1, numChannels:1, sampleRate:16000,
      bitsPerSample:16, dataSize:1920000, durationSec:60 });
    assert.equal(bytes.readInt16LE(44), 16384);
  }
});

test('手机断开请求后在途识别收到取消信号', { timeout:10000 }, async t => {
  const started = Promise.withResolvers();
  const f = await mobile(t, async ({ signal }) => {
    started.resolve(signal);
    await once(signal, 'abort');
    return transcribe();
  });
  const req = request(f.teamUrl + salesVoicePath, { method:'POST', headers:f.auth });
  const failure = once(req, 'error');
  t.after(() => { req.destroy(); });
  req.end(wav(60));
  const signal = await started.promise;
  assert.equal(signal.aborted, false);
  const stopped = once(signal, 'abort');
  req.destroy(new Error('cancelled'));
  await Promise.all([failure, stopped]);
  assert.equal(signal.aborted, true);
});

test('识别途中撤销销售资格不回传文字，撤票后重试不再识别', async t => {
  let calls = 0;
  const f = await mobile(t, () => {
    calls++;
    f.storage.transaction(() => f.storage.read(db =>
      db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.seller.id)));
    return transcribe();
  });
  const denied = await check(f.post(wav(60)), 403, 'MOBILE_SALES_REVOKED');
  assert.doesNotMatch(JSON.stringify(denied), /听写成功/);
  f.revoke();
  await check(f.post(wav(60)), 401);
  assert.equal(calls, 1);
});

test('老板语音通过 forwardBossBusiness 分段上传，间隔 1.2 秒仍能识别 60 秒', async t => {
  assert.match(forwardBossBusiness.toString(), /AbortSignal\.timeout\(40000\)/);
  const f = await setup(t, { team:true, voiceInput:{ transcribe } });
  const body = wav(60);
  const result = new Promise((resolve, reject) => {
    const req = request(f.teamUrl + bossVoicePath, { method:'POST',
      headers:{ ...headers, cookie:f.cookie, 'content-length':body.length } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({ status:res.statusCode, headers:res.headers, text }));
    });
    req.on('error', reject);
    req.write(body.subarray(0, 65536));
    delay(1200).then(() => req.end(body.subarray(65536))).catch(reject);
  });
  // check 同时断言 private, no-store 和 nosniff。
  assert.deepEqual(await check(result, 200), { schemaVersion:1, text:'听写成功', durationSec:60 });
});
