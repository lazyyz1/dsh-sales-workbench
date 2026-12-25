import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

test('Core 提前拒绝录音时限时收尾，未完成的上传连接不再接受签票', async t => {
  let origin;
  await createSalesFixture(t, { createPool:({coreUrl}) => {
    origin = coreUrl;
    return { shutdown:async () => {} };
  } });
  for (const path of ['/sales/m-api/customers/example/recordings','/sales/team-api/recordings-upload']) {
    const result = await new Promise((resolve,reject) => {
      const req = httpRequest(new URL(path,origin), {method:'POST',headers:{connection:'keep-alive'},
        signal:AbortSignal.timeout(5000)}, res => {
        res.once('end', () => { resolve([res.statusCode,res.headers.connection]); req.destroy(); });
        res.on('error',reject).resume();
      });
      req.once('error',reject);
      req.write(Buffer.alloc(1024));
    });
    assert.deepEqual(result,[401,'close']);
  }
});

test('旧 TLS 网关在录音请求体停止发送时仍会限时返回原拒绝结果', async t => {
  const certificate = fileURLToPath(new URL('./fixtures/standalone-loopback-tls.json', import.meta.url));
  const { ca } = JSON.parse(readFileSync(certificate, 'utf8'));
  let origin;
  const server = createSalesGateway({
    listener: { certificate },
    readConfig: () => ({ origin }),
    fetchImpl: async () => Response.json({ error: '未登录' }, { status: 401 }),
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  origin = new URL('https://127.0.0.1:' + server.address().port);
  const status = await new Promise((resolve, reject) => {
    const req = httpsRequest(new URL('/sales/team-api/recordings-upload', origin), {
      ca, agent: false, method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { origin: origin.origin, 'content-type': 'application/octet-stream' },
    }, res => {
      res.once('end', () => { resolve(res.statusCode); req.destroy(); });
      res.on('error', reject).resume();
    });
    req.once('error', reject);
    // The client never sends the terminating chunk.
    req.write(Buffer.alloc(1024));
  });
  assert.equal(status, 401);
});

test('独立销售长录音：同事拒写、本人重复上传只记一次，电脑端分段播放与退出均不依赖个人实例', async t => {
  const f = await createSalesFixture(t);
  const seller = f.cookies.seller, peer = f.cookies.peer;
  const id = f.ids.mine;
  const path = '/sales/m-api/customers/' + id + '/recordings?extension=wav';
  const upload = (cookie, token) => f.send(path, cookie, wav, { token, headers: { 'content-type': 'audio/wav' } });
  // Three minutes of silent PCM with the same header layout as the desktop fixture.
  const wav = Buffer.alloc(44 + 16000 * 180);
  Buffer.from('524946460000000057415645666d74201000000001000100401f0000803e0000020010006461746100000000', 'hex').copy(wav);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  const rejected = await upload(peer, (await f.issue(peer)).token);
  assert.equal(rejected.status, 403);
  assert.equal((await rejected.json()).code, 'READ_ONLY');
  const { token } = await f.issue(seller);
  const first = await upload(seller, token);
  assert.equal(first.status, 202);
  const { recording } = await first.json();
  assert.equal(recording.duration, 180);
  const second = await upload(seller, token);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).recording.recordingId, recording.recordingId);
  const playback = '/sales/team-api/recording-media?' + new URLSearchParams({ customerId: id, recordingId: recording.recordingId });
  const range = await f.send(playback, seller, undefined, { headers: { range: 'bytes=-16000' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes ' + (wav.length - 16000) + '-' + (wav.length - 1) + '/' + wav.length);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), wav.subarray(-16000));
  const logout = await f.send('/sales/team-api/logout', seller, {});
  assert.equal(logout.status, 200);
  assert.equal((await logout.json()).ok, true);
  assert.equal((await f.send(playback, seller)).status, 401);
  assert.equal(f.stats.external, 0);
  assert.equal(f.stats.harness, 0);
});
