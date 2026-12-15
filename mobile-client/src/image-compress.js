// 上传前在本机压缩聊天截图：宽度超过 1080 的等比缩小，统一转 JPEG，减少上传和识别的数据量。
// 压不小、解不开或超出画布上限时原样上传；逐张处理，避免手机内存吃紧。
const maxWidth = 1080;
const quality = 0.85;
const maxPixels = 16_000_000;
const keepBelowBytes = 400 * 1024;

export async function compressScreenshot(file) {
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file;
  if (file.type && !file.type.startsWith('image/')) return file;
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxWidth / bitmap.width);
    if (scale === 1 && file.size <= keepBelowBytes) return file;
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    if (!width || !height || width * height > maxPixels) return file;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    canvas.width = 0;
    canvas.height = 0;
    if (!blob || blob.size >= file.size) return file;
    const name = (file.name || 'screenshot').replace(/\.[^./]*$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close?.();
  }
}

export async function compressScreenshots(files) {
  const ready = [];
  for (const file of Array.from(files || [])) ready.push(await compressScreenshot(file));
  return ready;
}
