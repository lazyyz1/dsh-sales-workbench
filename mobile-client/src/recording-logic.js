const mobileAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
export const mobileAudioAccept = mobileAudioTypes.map(type => '.' + type).join(',') + ',audio/*';
export function mobileAudioExtension(file) {
  const type = /\.([a-z0-9]+)$/i.exec(file?.name)?.[1]?.toLowerCase();
  if (!file?.size) throw new Error('录音文件为空，请重新选择');
  if (file.size > 50 * 1024 * 1024) throw new Error('录音文件不能超过 50 MB');
  if (!mobileAudioTypes.includes(type)) throw new Error('请选择 ' + mobileAudioTypes.join(' / ') + ' 格式的录音');
  return type;
}
