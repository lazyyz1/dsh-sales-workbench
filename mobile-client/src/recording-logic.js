import { needsRecordingCompression, prepareRecording, recordingBody, recordingUploadError } from './recording-compress.js';

const mobileAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
export const mobileAudioAccept = mobileAudioTypes.map(type => '.' + type).join(',') + ',audio/*';
export function mobileAudioExtension(file) {
  const type = /\.([a-z0-9]+)$/i.exec(file?.name)?.[1]?.toLowerCase();
  if (!file?.size) throw new Error('录音文件为空，请重新选择');
  if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB');
  if (!mobileAudioTypes.includes(type)) throw new Error('请选择 ' + mobileAudioTypes.join(' / ') + ' 格式的录音');
  return type;
}
export async function uploadRecordingFile({ file, extension, id, signal, request, progress, occurredAt }) {
  const ready = needsRecordingCompression(file)
    ? await prepareRecording(file, extension, signal, progress) : { file, extension };
  if (signal.aborted) throw signal.reason || new Error('已停止上传。');
  if (needsRecordingCompression(file)) progress?.(ready.fallback ? '压缩不可用，上传原件' : '上传中');
  const params = new URLSearchParams({ extension: ready.extension, ...(occurredAt && { occurredAt }) });
  const receipt = await request('/customers/' + encodeURIComponent(id) + '/recordings?' + params, {
    method: 'POST', body: recordingBody(ready.file), signal, timeoutMs: 600000,
  });
  if (!receipt?.recording?.recordingId) throw new Error('录音回执不完整，请先核对附件');
  return receipt;
}
// Keep the product's per-person six uploads/minute limit. The server performs
// content deduplication; do not assume equal filenames mean equal recordings.
export async function uploadMobileClips({ files, id, request, signal, progress }) {
  const failed = [], saved = [];
  if (!files.length || signal.aborted) return { failed,saved };
  if (files.length > 6) throw new Error('每分钟最多上传 6 段录音，请分批选择');
  for (const [index,file] of files.entries()) {
    if (signal.aborted) break;
    progress?.(index + 1,files.length);
    let extension;
    try { extension = mobileAudioExtension(file); }
    catch (error) { failed.push({name:file.name,message:error.message}); continue; }
    try {
      const result = await uploadRecordingFile({ file, extension, id, request, signal,
        progress: stage => progress?.(index + 1, files.length, stage) });
      if (signal.aborted) break;
      saved.push(result);
    } catch (error) {
      if (signal.aborted) break;
      if ([401,403,404].includes(error.status)) throw error;
      failed.push({ file, name:file.name, message:recordingUploadError(error) });
      if (error.status === 429) {
        for (const pending of files.slice(index+1)) failed.push({file:pending,name:pending.name,message:'达到上传频率上限，请稍后再试'});
        break;
      }
    }
  }
  return { failed,saved };
}
