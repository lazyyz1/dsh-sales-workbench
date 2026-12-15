import { DatabaseSync } from 'node:sqlite';

// 仅读取工作台副本中的调用回执。按开始时的工作台日期统计，每次重试单独计数。
export function screenshotDaily(db) {
  const days = new Map();
  const calls = db.prepare(`SELECT body->>'$.date' AS date, body->>'$.state' AS state,
      body->>'$.status' AS status, body->>'$.failureKind' AS reason, body->>'$.screenshot' AS metrics
    FROM documents WHERE namespace='model-task-receipts' AND json_type(body,'$.screenshot')='object'
    ORDER BY date`);
  for (const { date, state, status, reason, metrics } of calls.iterate()) {
    if (!days.has(date)) days.set(date, { date, calls: 0, images: 0, bytes: 0, retries: 0, success: 0, failed: 0,
      cancelled: 0, unfinished: 0, failures: {}, durations: [] });
    const day = days.get(date);
    const { imageCount, imageBytes, attempt, durationMs } = JSON.parse(metrics);
    day.calls++;
    day.images += imageCount;
    day.bytes += imageBytes;
    if (attempt > 1) day.retries++;
    if (state === 'success') {
      day.success++;
      if (Number.isFinite(durationMs)) day.durations.push(durationMs);
    } else if (state === 'failed') {
      day.failed++;
      const key = reason === 'http' ? 'HTTP ' + status : reason ?? 'unknown';
      day.failures[key] = (day.failures[key] ?? 0) + 1;
    } else if (state === 'cancelled') day.cancelled++;
    else day.unfinished++;
  }
  return [...days.values()].map(({ durations, ...summary }) => {
    durations.sort((a, b) => a - b);
    const percentile = p => durations[Math.ceil(p * durations.length) - 1] ?? null;
    return { ...summary, successP50Ms: percentile(0.5), successP90Ms: percentile(0.9), successMaxMs: percentile(1) };
  });
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('用法为 node scripts/report-screenshot-vlm.mjs <工作台数据库副本>');
  const db = new DatabaseSync(process.argv[2], { readOnly: true });
  try { console.log(JSON.stringify(screenshotDaily(db), null, 2)); }
  finally { db.close(); }
}
