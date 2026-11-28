import assert from 'node:assert/strict';
import test from 'node:test';
import { ackFrame, createFragmentAssembler, decodeFrame, encodeFrame } from '../sales-inbox/feishu-ws-frame.mjs';

const frame = { seqId: 18446744073709551615n, logId: 9007199254740993n, service: -2147483648, method: 1,
  headers: [{ key: 'type', value: 'event' }, { key: 'biz_rt', value: '1' }],
  payloadEncoding: 'identity', payloadType: 'json', payload: Buffer.from('消息'), logIdNew: 'correlation' };

test('pbbp2 preserves 64-bit IDs, repeated headers and ACK correlation', () => {
  assert.deepEqual(decodeFrame(encodeFrame(frame)), frame);
  const ack = decodeFrame(ackFrame(frame, 12.9));
  assert.deepEqual(ack, { ...frame, headers: [frame.headers[0], { key: 'biz_rt', value: '12' }],
    payload: Buffer.from('{"code":200}') });
  const cardAck = decodeFrame(ackFrame(frame, 5.2, 200, { toast: { type: 'success', content: '已记录首响' } }));
  const parsedCardAck = JSON.parse(cardAck.payload.toString('utf8'));
  assert.equal(parsedCardAck.code, 200);
  assert.deepEqual(JSON.parse(Buffer.from(parsedCardAck.data, 'base64').toString('utf8')),
    { toast: { type: 'success', content: '已记录首响' } });
  assert.throws(() => encodeFrame({ ...frame, seqId: 2n ** 64n }));
  assert.throws(() => encodeFrame({ ...frame, logId: 10 }));
  assert.throws(() => encodeFrame({ ...frame, payloadEncoding: '\ud800' }));
});

test('protobuf rejects truncated fields, overflows and bad UTF-8 while skipping bounded unknown fields', () => {
  const base = encodeFrame({ seqId: 0n, logId: 0n, service: 0, method: 0 });
  const withTail = tail => Buffer.concat([base, Buffer.from(tail)]);
  const encoded = encodeFrame(frame);
  assert.throws(() => decodeFrame(encoded.subarray(0, -1)));
  assert.throws(() => decodeFrame(Buffer.from([0x08, ...new Array(9).fill(0xff), 2])));
  assert.throws(() => decodeFrame(Buffer.from([0x08, ...new Array(10).fill(0xff), 0])));
  assert.throws(() => decodeFrame(withTail([0x32, 2, 0xc0, 0xaf])));
  assert.throws(() => decodeFrame(withTail([0x50, 0x80])));
  assert.throws(() => decodeFrame(withTail([0x52, 10, 0])));
  assert.throws(() => decodeFrame(withTail([0x53])));
  assert.throws(() => decodeFrame(withTail([0x20, 1])));
  assert.deepEqual(decodeFrame(withTail([0x50, 3, 0x52, 2, 0xff, 0xff, 0x55, 0, 0, 0, 0,
    0x51, 0, 0, 0, 0, 0, 0, 0, 0])), decodeFrame(base));
});

const part = (id, seq, payload, sum = 2) => ({
  ...frame, headers: [{ key: 'message_id', value: id }, { key: 'sum', value: String(sum) }, { key: 'seq', value: String(seq) }],
  payload: Buffer.from(payload),
});

test('reassembles out of order, accepts identical duplicates, invalidates conflicts and expires at 10 seconds', () => {
  let at = 1000;
  const fragments = createFragmentAssembler({ now: () => at });
  assert.equal(fragments.add(part('a', 1, 'b')), null);
  assert.equal(fragments.add(part('a', 1, 'b')), null);
  assert.equal(fragments.add(part('a', 0, 'a')).toString(), 'ab');
  assert.equal(fragments.add(part('bad', 0, 'a')), null);
  assert.throws(() => fragments.add(part('bad', 0, 'x')));
  assert.equal(fragments.add(part('old', 0, 'a')), null);
  at += 10000;
  assert.equal(fragments.add(part('old', 1, 'b')), null);
});

test('limits reassembly to 64 KiB, sixteen parts and sixty-four in-flight groups', () => {
  const fragments = createFragmentAssembler();
  assert.throws(() => fragments.add(part('a', 0, 'a', 17)));
  assert.throws(() => fragments.add(part('a', 2, 'a', 2)));
  assert.equal(fragments.add(part('big', 0, Buffer.alloc(65536))), null);
  assert.throws(() => fragments.add(part('big', 1, 'b')));
  fragments.add(part('exact', 0, Buffer.alloc(32768)));
  assert.equal(fragments.add(part('exact', 1, Buffer.alloc(32768))).length, 65536);
  for (let i = 0; i < 64; i++) assert.equal(fragments.add(part(String(i), 0, 'a')), null);
  assert.equal(fragments.add(part('overflow', 0, 'a')), null);
  assert.equal(fragments.add(part('0', 1, 'b')).toString(), 'ab');
  assert.equal(fragments.add(part('overflow', 1, 'b')), null);
});
