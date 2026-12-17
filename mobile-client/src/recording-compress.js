// Keep a compressed clip only while its original File is retained by a draft.
// No persistent browser storage and no upload until the worker has finished.
const compressedRecordings = new WeakMap();
export function needsRecordingCompression(file) { return file.size > 30 * 1024 * 1024; }

// Some file pickers omit the MIME type for M4A. The server still checks magic bytes and decodes the file.
export function recordingBody(file) {
  if (typeof file.type !== 'string' || /^(audio\/|application\/(octet-stream|ogg)$)/i.test(file.type)) return file;
  return new File([file], file.name, { type: 'application/octet-stream', lastModified: file.lastModified });
}

function runRecordingWorker(file, signal, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/sales/team-static/recording-worker.js', { type: 'module' });
    let timer;
    function finish(result) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      if (signal?.aborted) reject(signal.reason || new Error('已停止上传。'));
      else resolve(result);
    }
    const cancel = () => finish({ failed: true });
    const watchdog = () => {
      clearTimeout(timer);
      timer = setTimeout(cancel, 120000);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onerror = worker.onmessageerror = cancel;
    worker.onmessage = ({ data }) => {
      if (Number.isInteger(data.percent)) {
        watchdog();
        progress?.('压缩中 ' + data.percent + '%');
      } else finish(data);
    };
    watchdog();
    try { worker.postMessage(file); } catch { cancel(); }
  });
}

export async function prepareRecording(file, extension, signal, progress) {
  const limit = 100 * 1024 * 1024;
  if (signal?.aborted) throw signal.reason || new Error('已停止上传。');
  if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB。');
  if (!needsRecordingCompression(file)) return { file, extension };
  const cached = compressedRecordings.get(file);
  if (cached) return cached;
  progress?.('正在检查录音…');
  const result = await runRecordingWorker(file, signal, progress).catch(() => ({ failed: true }));
  if (signal?.aborted) throw signal.reason || new Error('已停止上传。');
  if (result.tooLong) throw new Error('录音超过 4 小时，请分段后上传。');
  if (result.blob?.size > 0 && result.blob.size < file.size && result.blob.size <= limit) {
    const compressed = { file: result.blob, extension: result.extension };
    compressedRecordings.set(file, compressed);
    return compressed;
  }
  if (file.size > limit) throw new Error(result.failed
    ? '本机无法压缩这条录音，请用新版电脑浏览器上传或先将文件压缩至 100 MB 以内。'
    : '录音压缩后仍超过 100 MB，请分段上传。');
  return { file, extension, fallback: !!result.failed };
}

export function recordingUploadError(error) {
  if (error.status === 413) return '录音超过上传入口限制，请核对文件大小和网关配置（上限 100 MB）。';
  if (error.status === 415) return '录音内容与格式不符或不受支持，请换用 M4A 或 MP3 文件。';
  if (error.status === 422) return '录音无法完整解码或超过 4 小时，请检查后重试。';
  if ([408, 504].includes(error.status) || error.code === 'REQUEST_TIMEOUT')
    return '录音上传超时，请先核对是否已入档，再重试。';
  return error.message || '录音上传未确认，请先核对附件。';
}
