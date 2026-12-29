import { DatabaseSync } from 'node:sqlite';

// 仅读取工作台副本中的调用回执。跨日重试按该段/批第一次调用的工作台日期归组。
function* receipts(db) {
  const calls = db.prepare(`SELECT body->>'$.date' AS date, body->>'$.state' AS state,
      body->>'$.startedAt' AS started, body->>'$.finishedAt' AS finished,
      body->>'$.status' AS status, body->>'$.failureKind' AS reason, body->>'$.screenshot' AS metrics
    FROM documents WHERE namespace='model-task-receipts' AND json_type(body,'$.screenshot')='object'
    ORDER BY started`);
  for (const row of calls.iterate()) yield { ...row, metrics: JSON.parse(row.metrics) };
}

function summarize(days) {
  return [...days.values()].map(({ durations, ...summary }) => {
    if (summary.failures) summary.failures = Object.fromEntries(summary.failures);
    durations.sort((a, b) => a - b);
    const percentile = p => durations[Math.ceil(p * durations.length) - 1] ?? null;
    return { ...summary, successP50Ms: percentile(0.5), successP90Ms: percentile(0.9), successMaxMs: percentile(1) };
  });
}

// 一期口径，每次尝试单独计数，含没有批次关联键的旧回执。
export function screenshotDaily(db) {
  const days = new Map();
  for (const { date, state, status, reason, metrics } of receipts(db)) {
    if (!days.has(date)) days.set(date, { date, calls: 0, images: 0, bytes: 0, retries: 0, success: 0, failed: 0,
      cancelled: 0, unfinished: 0, failures: new Map(), outputChars: 0, unlinkedCalls: 0, durations: [] });
    const day = days.get(date);
    const { imageCount, imageBytes, attempt, durationMs } = metrics;
    if (!metrics.batchId) day.unlinkedCalls++;
    day.outputChars += metrics.outputChars ?? 0;
    day.calls++;
    day.images += imageCount;
    day.bytes += imageBytes;
    if (attempt > 1) day.retries++;
    if (state === 'success') {
      day.success++;
      if (Number.isFinite(durationMs)) day.durations.push(durationMs);
    } else if (state === 'failed') {
      day.failed++;
      const key = reason === 'http' ? 'HTTP ' + status : String(reason ?? 'unknown');
      day.failures.set(key, (day.failures.get(key) ?? 0) + 1);
    } else if (state === 'cancelled') day.cancelled++;
    else day.unfinished++;
  }
  return summarize(days);
}

// 批耗时包含排队和退避，止于全部段识别成功。缺少成功回执时无法区分仍在重试、放弃和终止。
export function screenshotGrouped(db, by) {
  if (!['batch', 'segment'].includes(by)) throw new TypeError('请选择 batch 或 segment');
  const batch = by === 'batch', groups = new Map(), days = new Map();
  for (const { date, state, started, finished, metrics: m } of receipts(db)) {
    if (!m.batchId) continue;
    const key = batch ? m.batchId : m.batchId + '/' + m.segmentIndex;
    if (!groups.has(key)) groups.set(key, {
      date, start: batch ? m.batchStartedAt : started, end: null, done: new Set(),
      expected: batch ? m.segmentCount : 1, images: batch ? m.originalCount : 1, empty: new Set(),
      bytes: batch ? m.originalBytes : m.imageBytes, calls: 0, retries: 0, outputChars: 0,
    });
    const group = groups.get(key);
    group.calls++;
    if (m.attempt > 1) group.retries++;
    group.outputChars += m.outputChars ?? 0;
    if (state === 'success') {
      group.done.add(m.segmentIndex);
      if (m.messageCount === 0) group.empty.add(m.segmentIndex);
      else group.empty.delete(m.segmentIndex);
      group.end = Math.max(group.end ?? 0, finished);
    }
  }
  for (const group of groups.values()) {
    const { date, calls, retries, expected, done, empty, start, end, images, bytes, outputChars } = group;
    if (!days.has(date)) days.set(date, { date, units: 0, expectedSegments: 0, calls: 0, retries: 0, success: 0,
      incomplete: 0, emptySegments: 0, ...(batch && { emptyBatches: 0 }),
      images: 0, bytes: 0, unknownSizes: 0, outputChars: 0, durations: [] });
    const day = days.get(date);
    day.units++;
    day.expectedSegments += expected;
    day.calls += calls;
    day.retries += retries;
    day.images += images;
    if (Number.isFinite(bytes)) day.bytes += bytes;
    else day.unknownSizes++;
    day.outputChars += outputChars;
    day.emptySegments += empty.size;
    // 单段识别成功可以没有文字。全批都空时没有草稿，单列并排除出成功批耗时。
    if (batch && empty.size === expected) day.emptyBatches++;
    else if (done.size === expected) {
      day.success++;
      if (Number.isFinite(start) && end >= start) day.durations.push(end - start);
    } else day.incomplete++;
  }
  return summarize(days);
}

if (import.meta.main) {
  const mode = process.argv[3] ?? '--by=call';
  if (!process.argv[2] || process.argv.length > 4 || !/^--by=(call|batch|segment)$/.test(mode)) {
    throw new Error('用法为 node scripts/report-screenshot-vlm.mjs <工作台数据库副本> [--by=call|batch|segment]');
  }
  const db = new DatabaseSync(process.argv[2], { readOnly: true });
  try { console.log(JSON.stringify(mode === '--by=call' ? screenshotDaily(db) : screenshotGrouped(db, mode.slice(5)), null, 2)); }
  finally { db.close(); }
}
