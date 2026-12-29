// 两端共用。只传单张图片，识别后仅在当前输入区保留文字。
export const coachScreenshotOcrPath = '/coach/screenshot-ocr';
export const coachMaxTempScreenshots = 4;
export const coachReplyStarters = [
  '分析客户顾虑并给回复话术',
  '怎么自然推进到约时间或体验课？',
  '客户嫌贵或犹豫怎么回应？',
].map((question, i) => ({ id: 'temp-' + i, label: question, question }));

export function coachReplyHistory(row) {
  return row?.mode === 'reply' || Boolean(row?.customerId);
}

async function coachCompressTempImage(file) {
  if (typeof document === 'undefined') return file;
  let bitmap, url;
  try {
    if (typeof createImageBitmap === 'function') bitmap = await createImageBitmap(file);
    else if (typeof Image === 'function' && typeof URL.createObjectURL === 'function') {
      bitmap = new Image();
      url = URL.createObjectURL(file);
      bitmap.src = url;
      await bitmap.decode();
    } else return file;
    const edge = Math.max(bitmap.width, bitmap.height);
    if (edge <= 1600 && file.size <= 800 * 1024) return file;
    const scale = Math.min(1, 1600 / edge);
    const canvas = document.createElement('canvas');
    const encode = quality => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    const draw = ratio => {
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return true;
    };
    if (!draw(scale)) return file;
    let blob = await encode(0.85);
    const target = 900 * 1024;
    if (blob?.size > target) blob = await encode(0.72);
    // 高噪点图片降质后仍可能超限，再按面积缩小一次。
    if (blob?.size > target) {
      if (!draw(scale * Math.sqrt(target / blob.size) * 0.9)) return file;
      blob = await encode(0.72);
    }
    canvas.width = canvas.height = 0;
    return blob?.size ? blob : file;
  } catch {
    return file;
  } finally {
    bitmap?.close?.();
    if (url) URL.revokeObjectURL(url);
  }
}

export async function prepareCoachScreenshot(file) {
  if (!/^image\/(?:png|jpe?g|webp)$/i.test(file?.type || '')) {
    throw new Error('请选择 PNG、JPEG 或 WebP 格式的聊天截图。');
  }
  const blob = await coachCompressTempImage(file);
  if (blob.size > 6 * 1024 * 1024) throw new Error('截图不能超过 6 MiB，请压缩或裁剪后重试。');
  return blob;
}

export function mergeCoachTempScreenshots(tempShots, pastedText, limit = 6000) {
  const parts = tempShots.map(({ text }, i) =>
    (tempShots.length > 1 ? '[截图 ' + (i + 1) + ']\n' : '') + text.trim());
  if (pastedText?.trim()) parts.push(pastedText.trim());
  const chars = Array.from(parts.join('\n\n'));
  return { text: chars.slice(0, limit).join(''), truncated: chars.length > limit };
}

// 串行识别，保留用户选择的顺序。取消期间即使解码或请求迟到，也不再上传或回填。
export async function recognizeCoachScreenshots(files, count, request, options, onShot) {
  const { signal } = options;
  const remaining = coachMaxTempScreenshots - count;
  for (const file of files.slice(0, remaining)) {
    if (signal.aborted) return;
    const body = await prepareCoachScreenshot(file);
    if (signal.aborted) return;
    const result = await request(coachScreenshotOcrPath, {
      ...options, method: 'POST', body, contentType: body.type, timeoutMs: 65000,
    });
    if (signal.aborted) return;
    if (!result?.text?.trim()) throw new Error('未识别到聊天文字，请换一张清晰的对话截图。');
    const { title, messageCount, text } = result;
    onShot({ id: ++coachTempShotId, title, messageCount, text });
  }
  if (files.length > remaining) return '每轮最多添加 4 张临时截图，多余的截图未上传。';
}
let coachTempShotId = 0;
