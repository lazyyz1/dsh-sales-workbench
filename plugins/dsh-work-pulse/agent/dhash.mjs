export function dHash(pixels) {
  if (!(pixels instanceof Uint8Array) || pixels.length !== 72) throw new TypeError('Expected 9 x 8 grayscale pixels');
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const offset = y * 9 + x;
      bits = (bits << 1n) | BigInt(pixels[offset] > pixels[offset + 1]);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

export function hammingDistance(a, b) {
  if (![a, b].every(value => typeof value === 'string' && /^[0-9a-f]{16}$/i.test(value))) throw new TypeError('Invalid dHash');
  let diff = BigInt('0x' + a) ^ BigInt('0x' + b);
  let distance = 0;
  while (diff) {
    diff &= diff - 1n;
    distance++;
  }
  return distance;
}
