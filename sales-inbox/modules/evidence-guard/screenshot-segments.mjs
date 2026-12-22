import { RequestError } from '../../core/request-error.mjs';

export const normalizeTitle = title => typeof title === 'string' ? title.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '';
const directions = new Map([['i', 'incoming'], ['o', 'outgoing'], ['u', 'unknown']]);
const invalid = () => new RequestError(422, '识别结果包含无效消息', { code: 'AI_OUTPUT_INVALID' });

// 每个请求只有一张图。仅保存校验过的识别字段，不接受模型提供的原图序号、路径或行号。
export function extractSegment(result) {
  const compact = result != null && Object.hasOwn(result, 'm');
  const rows = compact ? result.m : result?.messages;
  const title = compact ? result.t : result?.chatPartnerTitle;
  // 明确的空数组表示这段没有文字。缺字段或坏 JSON 不能当空段跳过。
  if (!Array.isArray(rows) || title != null && typeof title !== 'string') throw invalid();
  const messages = [];
  let separator;
  for (const row of rows) {
    let message;
    if (compact) {
      if (!Array.isArray(row) || row.length < 2 || row.length > 4 || !directions.has(row[0])) throw invalid();
      message = { direction: directions.get(row[0]), content: row[1], timeText: row[2], cut: row[3] };
    } else {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
      const { direction = 'unknown', content = row.text, timeText, occurredAt, approxTime, confidence, msgType } = row;
      message = { direction, content, timeText, occurredAt, approxTime, confidence, msgType };
    }
    const { direction, content, timeText, occurredAt, approxTime, cut, confidence, msgType } = message;
    if (typeof content !== 'string' || !['incoming', 'outgoing', 'unknown'].includes(direction) ||
        timeText != null && typeof timeText !== 'string' || cut != null && !['t', 'b'].includes(cut) ||
        confidence != null && !Number.isFinite(confidence) || msgType != null && typeof msgType !== 'string' ||
        [occurredAt, approxTime].some(v => v != null && typeof v !== 'string' && !Number.isFinite(v))) throw invalid();
    // 紧凑格式省略同一分隔线下重复的时间。跨段无标签部分交由全批时间推算。
    if (compact) {
      if (timeText?.trim()) separator = timeText;
      else message.timeText = separator;
    }
    if (content.trim()) messages.push(message);
  }
  // 空段也可能读到聊天标题。整批合并后由 messageRows 统一检查是否有消息。
  return { title: title?.trim() ?? '', messages };
}

const textKey = text => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const timeKey = row => row.timeText?.trim() || row.occurredAt || row.approxTime;

// 只比较上一段尾部和下一段头部。半截气泡只可能是左段末条的前缀或右段首条的后缀。
function seamMatch(left, right, first, last) {
  if (left.direction === 'unknown' || left.direction !== right.direction ||
      (left.msgType ?? 'text') !== (right.msgType ?? 'text') ||
      timeKey(left) && timeKey(right) && timeKey(left) !== timeKey(right)) return null;
  const a = textKey(left.content), b = textKey(right.content);
  let kept = left, strong = [...a].length >= 8;
  if (a !== b) {
    if (last && !right.cut && b.startsWith(a) && [...a].length >= (left.cut === 'b' ? 4 : 8)) kept = right;
    else if (!(first && !left.cut && a.endsWith(b) && [...b].length >= (right.cut === 't' ? 4 : 8))) return null;
    strong = true;
  } else if (left.cut && !right.cut) kept = right;
  const other = kept === left ? right : left;
  if (!timeKey(kept) && timeKey(other)) {
    kept = { ...kept, timeText: other.timeText, occurredAt: other.occurredAt, approxTime: other.approxTime };
  }
  return { kept, strong, key: a };
}

function appendSeam(output, previousLength, next) {
  for (let n = Math.min(8, previousLength, next.length); n > 0; n--) {
    const matches = [];
    for (let i = 0; i < n; i++) {
      const match = seamMatch(output[output.length - n + i], next[i], i === 0, i === n - 1);
      if (!match) break;
      matches.push(match);
    }
    if (matches.length !== n) continue;
    // 单条须有长文本或明确的裁断证据；纯短句至少连续三条，排除同一句反复刷屏。
    if (!matches.some(m => m.strong) && (n < 3 || new Set(matches.map(m => m.key)).size < 2)) continue;
    output.splice(output.length - n, n, ...matches.map(m => m.kept));
    output.push(...next.slice(n));
    return;
  }
  output.push(...next);
}

export function mergeSegments(segments, results) {
  const messages = [], titles = new Map();
  for (const [ordinal, segment] of segments.entries()) {
    const result = results[ordinal], key = normalizeTitle(result.title);
    if (key) {
      if (!titles.has(key)) titles.set(key, { title: result.title, count: 0 });
      titles.get(key).count++;
    }
    const previous = segments[ordinal - 1], prior = results[ordinal - 1];
    const adjacent = previous && previous.slot === segment.slot;
    const overlaps = !segment.gap && previous && (!adjacent || segment.top < previous.top + previous.height);
    const before = normalizeTitle(prior?.title);
    const next = result.messages.map(row => ({ ...row, imageIndex: segment.slot }));
    if (overlaps && !(before && key && before !== key)) appendSeam(messages, prior.messages.length, next);
    else messages.push(...next);
  }
  // 相同票数取阅读顺序最早的标题。少数异名也触发归属复核。
  const [winner] = [...titles.values()].sort((a, b) => b.count - a.count);
  return { messages, chatPartnerTitle: winner?.title ?? '', titleConflict: titles.size > 1 };
}
