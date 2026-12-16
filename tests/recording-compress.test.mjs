import test from 'node:test';
import assert from 'node:assert/strict';
import { needsRecordingCompression, prepareRecording, recordingBody, recordingUploadError } from '../mobile-client/src/recording-compress.js';
import { mobileAudioExtension, uploadMobileClips } from '../mobile-client/src/recording-logic.js';

const mib = 1024 * 1024;
const clip = size => ({ name: '通话.m4a', type: 'audio/mp4', size });
test('30 MiB 以内直传，选择上限 300 MiB，缺失媒体类型时按二进制传输', async () => {
  assert.equal(needsRecordingCompression(clip(30 * mib)), false);
  assert.equal(needsRecordingCompression(clip(30 * mib + 1)), true);
  assert.equal(mobileAudioExtension(clip(300 * mib)), 'm4a');
  assert.throws(() => mobileAudioExtension(clip(300 * mib + 1)), /300 MB/);
  const raw = new File(['audio'], 'call.m4a');
  const body = recordingBody(raw);
  assert.equal(body.type, 'application/octet-stream');
  assert.equal(await body.text(), await raw.text());
  const small = clip(30 * mib);
  assert.equal((await prepareRecording(small, 'm4a')).file, small);
});

test('无浏览器编码器时仅回退到 100 MiB 以内原件，超限及取消不上传', async () => {
  const valid = clip(100 * mib), large = clip(100 * mib + 1);
  const controller = new AbortController();
  const sent = [];
  const { failed, saved } = await uploadMobileClips({ id: 'sample', files: [valid, large], signal: controller.signal,
    request: async (path, init) => {
      sent.push(init.body);
      assert.equal(init.timeoutMs, 600000);
      assert.match(path, /recordings\?extension=m4a$/);
      return { recording: { recordingId: 'valid' } };
    } });
  assert.deepEqual(sent, [valid]);
  assert.equal(saved.length, 1);
  assert.match(failed[0].message, /100 MB/);
  controller.abort();
  await assert.rejects(prepareRecording(valid, 'm4a', controller.signal), { name: 'AbortError' });
});

test('网关无正文的拒收和超时给出具体提示，权限错误保留原文', () => {
  assert.match(recordingUploadError({status:413}), /入口限制/);
  assert.match(recordingUploadError({status:504}), /核对是否已入档/);
  assert.equal(recordingUploadError({status:403,message:'只读'}), '只读');
});
