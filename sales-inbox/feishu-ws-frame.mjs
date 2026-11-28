const limit = 64 * 1024;
const maxUint64 = (1n << 64n) - 1n;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const invalid = () => new RangeError('Invalid Feishu protobuf frame');

function bytes(value) {
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw invalid();
}

class Reader {
  constructor(input) {
    this.input = input;
    this.offset = 0;
  }
  get done() { return this.offset === this.input.length; }
  varint() {
    let value = 0n;
    for (let i = 0; i < 10; i++) {
      const byte = this.input[this.offset++];
      if (byte === undefined || (i === 9 && byte > 1)) throw invalid();
      value |= BigInt(byte & 127) << BigInt(i * 7);
      if (byte < 128) return value;
    }
    throw invalid();
  }
  take(length) {
    if (length > this.input.length - this.offset) throw invalid();
    const start = this.offset;
    this.offset += length;
    return this.input.subarray(start, this.offset);
  }
  field() {
    const tag = this.varint();
    if (tag < 8n || tag > 0xffffffffn) throw invalid();
    return [Number(tag >> 3n), Number(tag & 7n)];
  }
  sized() {
    const size = this.varint();
    if (size > BigInt(limit)) throw invalid();
    return this.take(Number(size));
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.take(8);
    else if (wire === 2) this.sized();
    else if (wire === 5) this.take(4);
    else throw invalid();
  }
}

function decode(input, fields, required, repeated) {
  const reader = new Reader(input);
  const result = {};
  if (repeated) result[repeated] = [];
  while (!reader.done) {
    const [id, wire] = reader.field();
    const field = fields[id];
    if (!field) { reader.skip(wire); continue; }
    const [name, kind] = field;
    if (wire !== (kind === 'uint64' || kind === 'int32' ? 0 : 2)) throw invalid();
    if (kind === 'header') {
      if (result[name].length >= 64) throw invalid();
      result[name].push(decode(reader.sized(), headerFields, ['key', 'value']));
      continue;
    }
    if (Object.hasOwn(result, name)) throw invalid();
    if (kind === 'uint64') result[name] = reader.varint();
    else if (kind === 'int32') {
      const value = reader.varint();
      if (value > 0xffffffffn && value < 0xffffffff80000000n) throw invalid();
      result[name] = Number(BigInt.asIntN(32, value));
    } else {
      const value = reader.sized();
      result[name] = kind === 'bytes' ? value : utf8.decode(value);
    }
  }
  if (required.some(name => !Object.hasOwn(result, name))) throw invalid();
  return result;
}

const headerFields = { 1: ['key', 'string'], 2: ['value', 'string'] };
const frameFields = {
  1: ['seqId', 'uint64'], 2: ['logId', 'uint64'], 3: ['service', 'int32'], 4: ['method', 'int32'],
  5: ['headers', 'header'], 6: ['payloadEncoding', 'string'], 7: ['payloadType', 'string'],
  8: ['payload', 'bytes'], 9: ['logIdNew', 'string'],
};
const required = ['seqId', 'logId', 'service', 'method'];

export function decodeFrame(input) {
  const data = bytes(input);
  if (data.length > limit + 8192) throw invalid();
  return decode(data, frameFields, required, 'headers');
}

function varint(value) {
  const result = [];
  while (value > 127n) {
    result.push(Number(value & 127n) | 128);
    value >>= 7n;
  }
  return Buffer.from([...result, Number(value)]);
}

function encode(input, fields, requiredFields) {
  if (requiredFields.some(name => input[name] === undefined)) throw invalid();
  const chunks = [];
  let size = 0;
  for (const [id, [name, kind]] of Object.entries(fields)) {
    if (input[name] === undefined) continue;
    const values = kind === 'header' ? input[name] : [input[name]];
    if (!Array.isArray(values) || values.length > 64) throw invalid();
    for (const value of values) {
      const numeric = kind === 'uint64' || kind === 'int32';
      const tag = varint(BigInt(Number(id) * 8 + (numeric ? 0 : 2)));
      let encoded;
      if (kind === 'uint64') {
        if (typeof value !== 'bigint' || value < 0n || value > maxUint64) throw invalid();
        encoded = varint(value);
      } else if (kind === 'int32') {
        if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw invalid();
        encoded = varint(BigInt.asUintN(64, BigInt(value)));
      } else if (kind === 'bytes') encoded = bytes(value);
      else if (kind === 'header') encoded = encode(value, headerFields, ['key', 'value']);
      else {
        if (typeof value !== 'string' || !value.isWellFormed()) throw invalid();
        encoded = Buffer.from(value);
      }
      if (encoded.length > limit) throw invalid();
      const length = numeric ? Buffer.alloc(0) : varint(BigInt(encoded.length));
      size += tag.length + length.length + encoded.length;
      if (size > limit + 8192) throw invalid();
      chunks.push(tag, length, encoded);
    }
  }
  return Buffer.concat(chunks, size);
}

export const encodeFrame = frame => encode(frame, frameFields, required);

export function ackFrame(frame, elapsed, code = 200, data = undefined) {
  const headers = frame.headers.filter(({ key }) => key !== 'biz_rt');
  const body = data === undefined ? { code } : { code, data: Buffer.from(JSON.stringify(data)).toString('base64') };
  return encodeFrame({ ...frame, headers: [...headers, { key: 'biz_rt', value: String(Math.max(0, Math.floor(elapsed))) }],
    payload: Buffer.from(JSON.stringify(body)) });
}

export function createFragmentAssembler({ now = Date.now } = {}) {
  const groups = new Map();
  function add(frame) {
    const at = now();
    for (const [key, group] of groups) if (group.expires <= at) groups.delete(key);
    const headers = new Map();
    for (const { key, value } of frame.headers) {
      if (headers.has(key)) throw invalid();
      headers.set(key, value);
    }
    const sum = headers.get('sum') ?? '1';
    const seq = headers.get('seq') ?? '0';
    const payload = frame.payload;
    if (!payload || !/^(?:[1-9]|1[0-6])$/.test(sum) || !/^(?:[0-9]|1[0-5])$/.test(seq) || +seq >= +sum ||
        payload.length > limit) throw invalid();
    if (+sum === 1) return payload;
    const id = headers.get('message_id');
    if (!id || id.length > 128) throw invalid();
    const key = JSON.stringify([frame.service, frame.method, id]);
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= 64) return null;
      group = { expires: at + 10000, parts: new Array(+sum), count: 0, size: 0 };
      groups.set(key, group);
    }
    const previous = group.parts[+seq];
    if (group.parts.length !== +sum || (previous && !previous.equals(payload)) || (!previous && group.size + payload.length > limit)) {
      groups.delete(key);
      throw invalid();
    }
    if (!previous) {
      group.parts[+seq] = Buffer.from(payload);
      group.size += payload.length;
      group.count++;
    }
    if (group.count !== +sum) return null;
    groups.delete(key);
    return Buffer.concat(group.parts, group.size);
  }
  return { add, clear: () => groups.clear() };
}
