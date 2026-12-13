const mobileAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
export const mobileAudioAccept = mobileAudioTypes.map(type => '.' + type).join(',') + ',audio/*';
export function mobileAudioExtension(file) {
  const type = /\.([a-z0-9]+)$/i.exec(file?.name)?.[1]?.toLowerCase();
  if (!file?.size) throw new Error('录音文件为空，请重新选择');
  if (file.size > 50 * 1024 * 1024) throw new Error('录音文件不能超过 50 MB');
  if (!mobileAudioTypes.includes(type)) throw new Error('请选择 ' + mobileAudioTypes.join(' / ') + ' 格式的录音');
  return type;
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
      const result = await request('/customers/' + encodeURIComponent(id) + '/recordings?' + new URLSearchParams({extension}), {
        method:'POST',body:file,signal,timeoutMs:120000,
      });
      if (signal.aborted) break;
      if (!result?.recording?.recordingId) throw new Error('录音回执不完整，请先核对附件');
      saved.push(result);
    } catch (error) {
      if (signal.aborted) break;
      if ([401,403,404].includes(error.status)) throw error;
      failed.push({ file, name:file.name, message:error.message || '上传未确认，请先核对附件' });
      if (error.status === 429) {
        for (const pending of files.slice(index+1)) failed.push({file:pending,name:pending.name,message:'达到上传频率上限，请稍后再试'});
        break;
      }
    }
  }
  return { failed,saved };
}
