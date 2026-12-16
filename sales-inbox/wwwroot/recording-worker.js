// Vendored unmodified from mediabunny@1.66.8 dist/bundles/mediabunny.min.mjs (MPL-2.0).
// Source: https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz (src/).
// This worker only reads the selected Blob. Restrict formats to local, single-file audio.
import { Input, BlobSource, MP4, MP3, WAVE, ADTS, OGG, Conversion, Output, BufferTarget,
  canEncodeAudio, Mp4OutputFormat, OggOutputFormat } from './mediabunny-1.66.8.js';

// Ogg muxers generate a random stream serial. Use one fixed serial for our single
// stream and recalculate page CRCs so uploading the same clip twice can deduplicate.
function stableOgg(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    let c = i << 24;
    for (let n = 0; n < 8; n++) c = (c << 1) ^ (c < 0 ? 0x04c11db7 : 0);
    return c;
  });
  for (let start = 0, end; start < bytes.length; start = end) {
    if (view.getUint32(start) !== 0x4f676753) throw Error('ogg');
    const count = bytes[start + 26];
    end = start + 27 + count;
    for (let i = 0; i < count; i++) end += bytes[start + 27 + i];
    if (!(end <= bytes.length)) throw Error('page');
    view.setUint32(start + 14, 1, true);
    view.setUint32(start + 22, 0);
    let sum = 0;
    for (let i = start; i < end; i++) sum = (sum << 8) ^ crcTable[(sum >>> 24) ^ bytes[i]];
    view.setUint32(start + 22, sum, true);
  }
}

async function compress(file) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, MP3, WAVE, ADTS, OGG] });
  const tracks = await input.getAudioTracks();
  if (tracks.length !== 1 || (await input.getVideoTracks()).length) throw Error('tracks');
  const track = tracks[0];
  const duration = await track.computeDuration() - await track.getFirstTimestamp();
  if (!Number.isFinite(duration) || duration <= 0) throw Error('duration');
  if (duration > 14400.1) return { tooLong: true };
  if (file.size * 8 / duration <= 50000) return { original: true };
  const numberOfChannels = await track.getNumberOfChannels();
  if (![1, 2].includes(numberOfChannels)) throw Error('channels');
  const settings = { numberOfChannels, bitrate: 48000, sampleRate: 24000 };
  const aac = await canEncodeAudio('aac', settings);
  const target = new BufferTarget();
  const output = new Output({ target, format: aac ? new Mp4OutputFormat() : new OggOutputFormat() });
  const conversion = await Conversion.init({
    input, output, tags: { creationTime: null }, showWarnings: false,
    audio: { ...settings, codec: aac ? 'aac' : 'opus', forceTranscode: true },
  });
  if (!conversion.isValid || conversion.discardedTracks.length) throw Error('codec');
  let last = -1;
  conversion.onProgress = value => {
    const percent = Math.min(99, Math.floor(value * 100));
    if (percent > last) { last = percent; self.postMessage({ percent }); }
  };
  await conversion.execute();
  if (!target.buffer?.byteLength) throw Error('empty');
  if (!aac) stableOgg(target.buffer);
  const blob = new Blob([target.buffer], { type: aac ? 'audio/mp4' : 'audio/ogg' });
  const check = new Input({ source: new BlobSource(blob), formats: [aac ? MP4 : OGG] });
  const result = await check.getPrimaryAudioTrack();
  const length = await result.computeDuration() - await result.getFirstTimestamp();
  if (!(Math.abs(length - duration) < 0.5) || await result.getNumberOfChannels() !== numberOfChannels)
    throw Error('incomplete');
  return { blob, extension: aac ? 'm4a' : 'ogg' };
}

self.onmessage = async ({ data }) => {
  try { self.postMessage(await compress(data)); }
  catch { self.postMessage({ failed: true }); }
};
