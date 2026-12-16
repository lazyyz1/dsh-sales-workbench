import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { RequestError } from './core/request-error.mjs';

export const recordingUploadPath = '/sales/team-api/recordings-upload';
export const recordingPath = '/sales/team-api/recordings';
export const recordingMediaPath = '/sales/team-api/recording-media';
export const maxRecordingBytes = 100 * 1024 * 1024;
const maxSeconds = 4 * 60 * 60;
const exec = promisify(execFile);
const formats = {
  mp3: ['audio/mpeg', 'mp3', ['mp3']],
  wav: ['audio/wav', 'wav'],
  m4a: ['audio/mp4', 'mov', ['aac', 'alac', 'mp3']],
  ogg: ['audio/ogg', 'ogg', ['opus', 'vorbis', 'flac', 'speex']],
  aac: ['audio/aac', 'aac', ['aac']],
  amr: ['audio/amr', 'amr', ['amr_nb', 'amr_wb']],
};

export async function transcodeForAsr(sourcePath, targetPath, { signal, execute = exec } = {}) {
  await execute('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', '-i', sourcePath,
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000', '-b:a', '12k', '-f', 'mp3', targetPath],
  { signal, windowsHide: true });
}

function matchesMagic(extension, bytes) {
  const has = (value, offset = 0) => bytes.subarray(offset, offset + value.length).equals(Buffer.from(value));
  const adts = bytes[0] === 255 && (bytes[1] & 246) === 240;
  switch (extension) {
    case 'mp3': return has('ID3') || bytes[0] === 255 && (bytes[1] & 224) === 224 && (bytes[1] & 6) !== 0;
    case 'wav': return has('RIFF') && has('WAVE', 8);
    case 'm4a': return has('ftyp', 4);
    case 'ogg': return has('OggS');
    case 'aac': return adts || has('ID3');
    case 'amr': return has('#!AMR\n') || has('#!AMR-WB\n');
    default: return false;
  }
}

async function decodeDuration(file, extension, signal, execute) {
  const [, demuxer, codecs] = formats[extension];
  // Force the expected demuxer and prohibit references outside the uploaded file.
  const input = ['-protocol_whitelist', 'file', '-f', demuxer,
    ...(demuxer === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []), '-i', file];
  try {
    const { stdout } = await execute('ffprobe', ['-v', 'error', ...input, '-show_entries', 'stream=codec_type,codec_name:stream_disposition=attached_pic',
      '-of', 'json'], { signal, timeout: 15000, windowsHide: true, maxBuffer: 16384 });
    const streams = JSON.parse(stdout).streams;
    const audio = streams.filter(stream => stream.codec_type === 'audio');
    if (audio.length !== 1 || streams.some(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1) ||
        codecs && !codecs.includes(audio[0].codec_name)) throw new Error('format');
    // FFmpeg 6 can report the start of the final packet in out_time_us.
    // Count decoded 16-bit mono samples so the final utterance is not clipped.
    const decoded = await execute('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', ...input, '-map', '0:a:0',
      '-vn', '-sn', '-dn', '-t', String(maxSeconds + 1), '-stats_period', '5', '-progress', 'pipe:1',
      '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', '-f', 's16le', devNull],
    { signal, timeout: 180000, windowsHide: true, maxBuffer: 32768 });
    const seconds = Number([...decoded.stdout.matchAll(/^total_size=(\d+)\r?$/gm)].at(-1)?.[1]) / 32000;
    if (seconds > 0 && seconds <= maxSeconds) return seconds;
  } catch (error) {
    if (error.code === 'ENOENT') throw new RequestError(503, '录音校验服务未安装 FFmpeg / ffprobe', { code: 'MEDIA_TOOLS_MISSING' });
    if (signal.aborted) throw signal.reason;
  }
  throw new RequestError(422, '音频无法解码或时长超出四小时');
}

export async function stageRecording(request, directory, extension, maxBytes = maxRecordingBytes, { execute = exec, knownDuration } = {}) {
  if (typeof extension === 'string') extension = extension.replace(/^\./, '').toLowerCase();
  if (!Object.hasOwn(formats, extension) || !request.body) throw new RequestError(415, '请选择支持的音频文件');
  const type = request.headers.get('content-type')?.split(';')[0].trim();
  if (!type || !/^(audio\/[\w.+-]+|application\/(octet-stream|ogg))$/.test(type) || request.headers.has('content-encoding')) {
    throw new RequestError(415, '请直接上传音频文件');
  }
  if (Number(request.headers.get('content-length')) > maxBytes) throw new RequestError(413, '录音文件超过体积上限');
  const hash = createHash('sha256');
  let size = 0;
  let header = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) return done(new RequestError(413, '录音文件超过体积上限'));
      if (header.length < 12) {
        header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
        if (header.length === 12 && !matchesMagic(extension, header)) return done(new RequestError(415, '音频内容与文件格式不符'));
      }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, '.upload-' + randomUUID());
  const cleanup = () => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  try {
    await pipeline(request.body, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: request.signal });
    if (!matchesMagic(extension, header)) throw new RequestError(415, '音频内容与文件格式不符');
    const sha256 = hash.digest('hex');
    const previous = knownDuration?.(sha256, size, extension);
    const duration = Number.isFinite(previous) && previous > 0 && previous <= maxSeconds
      ? previous : await decodeDuration(file, extension, request.signal, execute);
    return { file, cleanup, sha256, size, extension, type: formats[extension][0], duration };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function recordingMedia(file, row, request, { internal = false } = {}) {
  const { size, type, extension } = row;
  const headers = new Headers({ 'content-type': type, 'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes',
    'content-disposition': (new URL(request.url).searchParams.get('download') === '1' ? 'attachment' : 'inline') +
      '; filename="recording.' + extension + '"' });
  let start = 0, end = size - 1, status = 200;
  const range = internal ? null : request.headers.get('range');
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    }
    if (!match || !(match[1] || match[2]) || start >= size || end < start) {
      headers.set('content-range', 'bytes */' + size);
      return new Response(null, { status: 416, headers });
    }
    status = 206;
    headers.set('content-range', 'bytes ' + start + '-' + end + '/' + size);
  }
  headers.set('content-length', String(end - start + 1));
  // Node 24.18's implicit async-iterator conversion can close a stream twice
  // when the peer disconnects after receiving Content-Length bytes.
  const body = request.method === 'HEAD' ? null : Readable.toWeb(
    createReadStream(file, { start, end, signal: request.signal }), { strategy: { highWaterMark: 1 } });
  return new Response(body, { status, headers });
}
