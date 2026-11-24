/* QR Model 2, version 10-L, byte mode. Fixed size covers up to 271 UTF-8 bytes. */
const size = 57;
const blockLengths = [68, 68, 69, 69];
const parityLength = 18;

function multiply(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    b >>>= 1;
  }
  return result;
}

function codewords(text) {
  const bytes = Buffer.from(text);
  if (bytes.length > 271) throw new Error('员工登录链接过长，无法生成二维码');
  const bits = [];
  const append = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  append(4, 4);
  append(bytes.length, 16);
  for (const byte of bytes) append(byte, 8);
  append(0, 4);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; words.length < 274; i++) words.push(i % 2 ? 0x11 : 0xec);
  let generator = [1];
  for (let i = 0, root = 1; i < parityLength; i++, root = multiply(root, 2)) {
    const next = Array(generator.length + 1).fill(0);
    generator.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= multiply(coefficient, root);
    });
    generator = next;
  }
  let offset = 0;
  const blocks = blockLengths.map(length => {
    const data = words.slice(offset, offset += length);
    const work = [...data, ...Array(parityLength).fill(0)];
    for (let i = 0; i < data.length; i++) {
      const factor = work[i];
      generator.forEach((coefficient, j) => { work[i + j] ^= multiply(coefficient, factor); });
    }
    return { data, parity: work.slice(data.length) };
  });
  return ['data', 'parity'].flatMap(key =>
    Array.from({ length: Math.max(...blocks.map(block => block[key].length)) }, (_, index) =>
      blocks.flatMap(block => index < block[key].length ? [block[key][index]] : [])).flat());
}

export const staffQrData = text => 'data:image/svg+xml;base64,' + Buffer.from(staffQr(text)).toString('base64');

export function staffQr(text) {
  const matrix = Array.from({ length: size }, () => Array(size).fill(null));
  const put = (x, y, value) => {
    if (x >= 0 && x < size && y >= 0 && y < size) matrix[y][x] = Number(value);
  };
  const square = (x, y, radius, pattern) => {
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      put(x + dx, y + dy, pattern(Math.max(Math.abs(dx), Math.abs(dy))));
    }
  };
  for (let i = 0; i < size; i++) {
    put(6, i, i % 2 === 0);
    put(i, 6, i % 2 === 0);
  }
  for (const [x, y] of [[3, 3], [53, 3], [3, 53]]) square(x, y, 4, distance => distance !== 2 && distance !== 4);
  for (const x of [6, 28, 50]) for (const y of [6, 28, 50]) {
    if ((x === 6 && y !== 28) || (x === 50 && y === 6)) continue;
    square(x, y, 2, distance => distance !== 1);
  }
  const format = 0x77c4; // L, mask 0
  const bit = (word, index) => (word >>> index) & 1;
  for (let i = 0; i <= 5; i++) put(8, i, bit(format, i));
  put(8, 7, bit(format, 6));
  put(8, 8, bit(format, 7));
  put(7, 8, bit(format, 8));
  for (let i = 9; i < 15; i++) put(14 - i, 8, bit(format, i));
  for (let i = 0; i < 8; i++) put(size - 1 - i, 8, bit(format, i));
  for (let i = 8; i < 15; i++) put(8, size - 15 + i, bit(format, i));
  put(8, size - 8, 1);
  let version = 10 << 12;
  for (let i = 17; i >= 12; i--) if (bit(version, i)) version ^= 0x1f25 << (i - 12);
  version |= 10 << 12;
  for (let i = 0; i < 18; i++) {
    const a = size - 11 + i % 3;
    const b = Math.floor(i / 3);
    put(a, b, bit(version, i));
    put(b, a, bit(version, i));
  }
  const words = codewords(text);
  let index = 0;
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let row = 0; row < size; row++) {
      const y = up ? size - 1 - row : row;
      for (const x of [right, right - 1]) {
        if (matrix[y][x] !== null) continue;
        put(x, y, bit(words[index >>> 3] || 0, 7 - (index++ & 7)) ^ ((x + y) % 2 === 0));
      }
    }
  }
  if (index !== words.length * 8) throw new Error('二维码数据长度错误');
  const pixels = matrix.flatMap((row, y) => row.flatMap((dark, x) => dark ? ['M' + x + ' ' + y + 'h1v1h-1z'] : [])).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 65 65" shape-rendering="crispEdges"><path fill="white" d="M-4 -4h65v65h-65z"/><path d="' + pixels + '"/></svg>';
}
