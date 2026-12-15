// 长截图切段：只切明显的长图，每段约 2000 像素高，尽量在气泡之间的纯色空白处下刀（不重叠，免得下一段带半截气泡）；
// 找不到空白时硬切，相邻段重叠 240 像素，保证每个气泡至少完整出现在一段里。
// 切出来的段只用来识别，原图照常上传留作证据。手机端和电脑端共用（电脑端构建时去掉 export）。
// 本文件不能有 import：电脑端是直接拼接源码的。
const sliceMinRatio = 2.4;
const sliceTarget = 2000;
const sliceSearch = 360;
const sliceGapRows = 10;
const sliceOverlapGap = 0;
const sliceOverlapBlind = 240;
const sliceMaxParts = 8;

// 中等高度的截图优先整图处理，避免多次模型调用；窄而长的聊天仍需切段。
function sliceNeeded(width, height) {
  return width > 0 && height > 0 && height / width >= sliceMinRatio && (height >= 3200 || height / width >= 4);
}

// 纯函数：给定原图高度和「在 [from, to) 里找一处空白、返回下刀位置或 null」，算出各段的纵向范围。
export function planSlices(width, height, findGap) {
  if (!sliceNeeded(width, height)) return [];
  const count = Math.min(sliceMaxParts, Math.ceil(height / sliceTarget));
  const step = height / count;
  const cuts = [];
  for (let k = 1; k < count; k++) {
    const want = Math.round(step * k);
    const previous = cuts.length ? cuts[cuts.length - 1].y : 0;
    const from = Math.max(previous + sliceTarget / 2, want - sliceSearch);
    const to = Math.min(height - sliceTarget / 2, want + sliceSearch);
    const gap = from < to ? findGap(Math.round(from), Math.round(to), want) : null;
    cuts.push(gap == null ? { y: want, gap: false } : { y: gap, gap: true });
  }
  const parts = [];
  for (let k = 0; k <= cuts.length; k++) {
    const start = k === 0 ? 0 : cuts[k - 1].y - (cuts[k - 1].gap ? sliceOverlapGap : sliceOverlapBlind);
    const end = k === cuts.length ? height : cuts[k].y;
    parts.push({ top: Math.max(0, start), height: Math.min(height, end) - Math.max(0, start) });
  }
  return parts;
}

// 一行像素是否「空白」：横向抽样，和这一行左侧的底色相差都很小。
function sliceBlankRow(data, width, row) {
  const base = row * width * 4;
  const x0 = Math.floor(width * 0.04), x1 = Math.ceil(width * 0.96);
  const r = data[base + x0 * 4], g = data[base + x0 * 4 + 1], b = data[base + x0 * 4 + 2];
  for (let x = x0; x < x1; x += 3) {
    const i = base + x * 4;
    if (Math.abs(data[i] - r) > 6 || Math.abs(data[i + 1] - g) > 6 || Math.abs(data[i + 2] - b) > 6) return false;
  }
  return true;
}

// 在 [from, to) 里找连续空白行，返回离 want 最近的一段空白的中线；没有就返回 null。
function sliceFindGap(context, width, from, to, want) {
  const data = context.getImageData(0, from, width, to - from).data;
  let best = null, run = 0;
  for (let row = 0; row <= to - from; row++) {
    if (row < to - from && sliceBlankRow(data, width, row)) { run++; continue; }
    if (run >= sliceGapRows) {
      const middle = from + row - Math.ceil(run / 2);
      if (best == null || Math.abs(middle - want) < Math.abs(best - want)) best = middle;
    }
    run = 0;
  }
  return best;
}

// 把一张图切成若干段 JPEG；不是长图、解不开或浏览器不支持时返回空数组（只传原图）。
export async function sliceScreenshot(file) {
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return [];
  let bitmap = null;
  const canvas = document.createElement('canvas');
  try {
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!sliceNeeded(width, height)) return [];
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return [];
    context.drawImage(bitmap, 0, 0);
    const plan = planSlices(width, height, (from, to, want) => sliceFindGap(context, width, from, to, want));
    const parts = [];
    const piece = document.createElement('canvas');
    piece.width = width;
    for (const [index, range] of plan.entries()) {
      piece.height = range.height;
      const target = piece.getContext('2d');
      target.fillStyle = '#fff';
      target.fillRect(0, 0, width, range.height);
      target.drawImage(canvas, 0, range.top, width, range.height, 0, 0, width, range.height);
      const blob = await new Promise(resolve => piece.toBlob(resolve, 'image/jpeg', 0.85));
      if (!blob) return [];
      const name = (file.name || 'screenshot').replace(/\.[^./]*$/, '') + '-part' + (index + 1) + '.jpg';
      parts.push({ file: new File([blob], name, { type: 'image/jpeg' }), part: index, parts: plan.length, top: range.top, height: range.height });
    }
    piece.width = piece.height = 0;
    return parts;
  } catch {
    return [];
  } finally {
    canvas.width = canvas.height = 0;
    bitmap?.close?.();
  }
}

// 一批原图依次切段，结果带上所属原图序号。逐张处理，避免手机内存吃紧。
export async function sliceScreenshots(files) {
  const all = [];
  // Reserve space for multipart boundaries. A partial set of segments is
  // invalid, so an oversized image falls back to its full upload as a unit.
  const originals = Array.from(files || []);
  let remaining = 64 * 1024 * 1024 - 256 * 1024 - originals.reduce((n,file)=>n+file.size,0);
  for (const [image, file] of originals.entries()) {
    if (remaining <= 0) break;
    const pieces = await sliceScreenshot(file);
    const bytes = sliceUploadBytes(pieces, remaining);
    if (!bytes) continue;
    remaining -= bytes;
    for (const part of pieces) all.push({ ...part, image });
  }
  return all;
}

export function sliceUploadBytes(pieces, remaining) {
  if (!pieces.length || pieces.length > sliceMaxParts) return 0;
  let bytes = 0;
  for (const { file } of pieces) {
    if (!(file.size > 0) || file.size > 10 * 1024 * 1024) return 0;
    bytes += file.size;
  }
  return bytes <= remaining ? bytes : 0;
}

// Do not infer the number of original files from the number of VLM calls.
export function screenshotDraftImages(item, localFiles) {
  const remote = item.originalUrls || [];
  const count = item.originalCount ?? Math.max(remote.length, localFiles?.length || 0,
    ...(item.messages || []).map(m => Number.isInteger(m.imageIndex) ? m.imageIndex + 1 : 0));
  const originals = Array.from({length:count}, (_,i) => localFiles?.[i] || remote[i] || null);
  return { multiImage: count > 1, originals: originals.some(Boolean) ? originals : [] };
}
