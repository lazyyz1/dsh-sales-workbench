import { constants as sqlite } from 'node:sqlite';
import { businessTimezone, dateInTimezone, instantForDate, shiftBusinessDate, validBusinessDate } from '../../business-clock.mjs';
import { lastCompletedDate } from '../../platform/sales-cohort.mjs';

const profile = { timezone:businessTimezone, daily:{ cutoff:'22:00' } };
const count = n => Number.isSafeInteger(n) && n >= 0;
const iso = ms => new Date(ms).toISOString();
const availability = (...values) => values.every(v => v == null) ? 'unavailable'
  : values.some(v => v == null) ? 'partial' : 'ok';

function reportDates(at, date) {
  if (typeof at === 'string') {
    if (!validBusinessDate(at.slice(0,10)) ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(at))
      throw new Error('INVALID_AT');
    at = Date.parse(at);
  }
  if (!Number.isSafeInteger(at) || !Number.isFinite(+new Date(at))) throw new Error('INVALID_AT');
  if (date !== undefined && !validBusinessDate(date)) throw new Error('INVALID_DATE');
  // Core's brainDay is lastCompletedDate. Its label changes at the START of this slot.
  const calendarDateShanghai = date ?? dateInTimezone(at);
  const businessDate22 = date ?? lastCompletedDate(at, profile);
  const start = instantForDate(businessDate22, '22:00');
  const end = instantForDate(shiftBusinessDate(businessDate22, 1), '22:00');
  return { asOf:iso(at), timezone:businessTimezone, calendarDateShanghai, businessDate22,
    businessWindow:{ start:iso(start), end:iso(end) },
    dateNote:'按副本中留存的整段记录统计，窗口左闭右开。指定日期时分别按自然日和 22 点起算的同名业务日查询。' };
}

// Missing tables/columns on old exports are local gaps. Never swallow access denials or I/O errors.
function rows(db, sql, ...params) {
  try {
    return db.prepare(sql).iterate(...params);
  } catch (error) {
    if (error.code === 'ERR_SQLITE_ERROR' && /^no such (table|column): /.test(error.message)) return [];
    throw error;
  }
}

function sum(current, value) {
  if (!count(value)) return current;
  const result = (current ?? 0) + value;
  if (!count(result)) throw new Error('INVALID_COUNT');
  return result;
}

function quotas(db, day, brainDay) {
  let boss = null, review = null, mobile = null, customerKeys = null, shared = null;
  for (const row of rows(db, `SELECT json_extract(body,'$.used') AS used FROM main.documents
      WHERE namespace='boss-brain-daily-usage' AND json_valid(body) AND json_valid(key)
      AND json_array_length(key)=2 AND json_type(key,'$[0]')='text' AND json_type(key,'$[1]')='text'
      AND json_extract(body,'$.day')=? AND json_type(body,'$.used')='integer'`, brainDay))
    boss = sum(boss, row.used);
  for (const row of rows(db, `SELECT namespace, json_array_length(key) AS dimensions, json_extract(body,'$') AS used
      FROM main.documents WHERE namespace IN ('private-review-daily-usage','mobile-ai-daily-usage')
      AND json_valid(key) AND json_type(key,'$[0]')='text' AND json_extract(key,'$[1]')=?
      AND (json_array_length(key)=2 OR json_type(key,'$[2]')='text')
      AND json_valid(body) AND json_type(body)='integer'`, day)) {
    if (!count(row.used)) continue;
    if (row.namespace === 'mobile-ai-daily-usage') {
      if (row.dimensions === 2) mobile = sum(mobile, row.used);
    } else if (row.dimensions === 2) review = sum(review, row.used);
    else if (row.dimensions === 3) customerKeys = sum(customerKeys, Number(row.used > 0));
  }
  for (const row of rows(db, `SELECT json_extract(body,'$') AS used FROM main.documents
      WHERE namespace='model-usage' AND key=? AND json_valid(body) AND json_type(body)='integer'`, day))
    shared = sum(shared, row.used);
  return { boss, review, mobile, customerKeys, shared };
}

function requests(db, start, end) {
  const result = { total:0, succeeded:0, failed:0, aborted:0, running:0 };
  for (const { status } of rows(db, `SELECT status FROM main.brain_requests
      WHERE created_at>=? AND created_at<?`, start, end)) {
    result.total++;
    if (['succeeded','failed','aborted','running'].includes(status)) result[status]++;
  }
  return result.total ? result : { total:null, succeeded:null, failed:null, aborted:null, running:null };
}

function tokens() {
  return { inputTokens:null, outputTokens:null, coveredCalls:0 };
}

function addUsage(stats, input, output) {
  stats.inputTokens = sum(stats.inputTokens, input);
  stats.outputTokens = sum(stats.outputTokens, output);
  if (count(input) && count(output)) stats.coveredCalls++;
}

function tokenSummary(stats, denominator) {
  return { inputTokens:stats.inputTokens, outputTokens:stats.outputTokens,
    coveredCalls:denominator ? stats.coveredCalls : null,
    tokenCoverage:denominator ? stats.coveredCalls / denominator : null };
}

function playbookUsage(db, day) {
  let docsUsed = null, modelCallsUsed = null;
  for (const row of rows(db, `SELECT docs_used, model_calls_used FROM main.sales_playbook_budget WHERE budget_date=?`, day)) {
    docsUsed = sum(docsUsed, row.docs_used);
    modelCallsUsed = sum(modelCallsUsed, row.model_calls_used);
  }
  const states = { reservedCount:0, dispatchedCount:0, settledCount:0, unknownCount:0, failedOrCancelledCount:0 };
  const usage = tokens();
  let total = 0;
  for (const row of rows(db, `SELECT status, actual_input_tokens, actual_output_tokens
      FROM main.sales_playbook_budget_reservations WHERE budget_date=?`, day)) {
    total++;
    switch (row.status) {
      case 'settled':
        states.settledCount++;
        addUsage(usage, row.actual_input_tokens, row.actual_output_tokens);
        break;
      case 'reserved': states.reservedCount++; break;
      case 'dispatched': states.dispatchedCount++; break;
      case 'cancelled_before_dispatch': case 'cancelled': case 'failed': states.failedOrCancelledCount++; break;
      default: states.unknownCount++;
    }
  }
  const denominator = total ? Math.max(modelCallsUsed ?? 0, total - states.failedOrCancelledCount) : null;
  if (!total) for (const key of Object.keys(states)) states[key] = null;
  return { dateBasis:'calendarDateShanghai', status:availability(docsUsed, modelCallsUsed, total || null),
    docsUsed, modelCallsUsed, ...states, ...tokenSummary(usage, denominator),
    coverageDenominator:denominator,
    note:'日表含预占。仅累计 settled 实结 Token，覆盖率分母取日表占用和未取消预占记录数的较大值。' };
}

// Only fixed public labels can reach the output. Never infer a feature from a model name,
// a generic deepseek receipt, a quota increment, or timestamps shared by multiple tasks.
const providers = new Set(['boss-brain','deepseek','screenshot-vlm','harness']);
const features = new Map([
  ['boss-brain','boss-brain'], ['private-review','private-review'], ['private_review','private-review'],
  ['playbook','playbook'], ['sales-playbook','playbook'], ['coach','coach'], ['mobile-ai','mobile-ai'],
  ['sidebar-coach','coach'], ['mobile-coach','coach'], ['coach-chat','coach'], ['interactive','mobile-ai'],
  ['feishu-bot','feishu-bot'], ['feishu-bot-qa','feishu-bot-qa'], ['screenshot-vlm','screenshot-vlm'],
]);
const attributed = new Set(['boss-brain','private-review','playbook','coach','mobile-ai']);

function featureOf(row) {
  const candidates = new Set();
  if (row.provider === 'boss-brain') candidates.add('boss-brain');
  if (row.screenshot || row.provider === 'screenshot-vlm') candidates.add('screenshot-vlm');
  if (features.has(row.feature)) candidates.add(features.get(row.feature));
  for (const tag of [row.taskId, row.key]) {
    if (typeof tag !== 'string') continue;
    const name = features.get(tag.split(':', 1)[0]);
    if (name) candidates.add(name);
  }
  return candidates.size === 1 ? [...candidates][0] : 'unknown';
}

function calls() {
  return { calls:0, success:0, failed:0, cancelled:0, running:0, ...tokens() };
}

function addReceipt(stats, row) {
  stats.calls++;
  if (['success','failed','cancelled','running'].includes(row.state)) stats[row.state]++;
  addUsage(stats, row.input, row.output);
}

function summary(stats) {
  if (!stats.calls) return Object.fromEntries(Object.keys({ ...stats, tokenCoverage:null }).map(k => [k,null]));
  return { ...stats, ...tokenSummary(stats, stats.calls) };
}

function ledger(db, day, start, end) {
  const all = calls(), brain = calls(), coach = calls();
  const groups = new Map();
  let unattributed = 0;
  for (const row of rows(db, `SELECT key, json_extract(body,'$.provider') AS provider,
      json_extract(body,'$.feature') AS feature, json_extract(body,'$.taskId') AS taskId,
      json_type(body,'$.screenshot')='object' AS screenshot, json_extract(body,'$.state') AS state,
      json_extract(body,'$.date') AS day, json_extract(body,'$.startedAt') AS started,
      CASE WHEN json_type(body,'$.usage.prompt_tokens')='integer' THEN json_extract(body,'$.usage.prompt_tokens') END AS input,
      CASE WHEN json_type(body,'$.usage.completion_tokens')='integer' THEN json_extract(body,'$.usage.completion_tokens') END AS output
    FROM main.documents WHERE namespace='model-task-receipts' AND json_valid(body)
      AND (json_extract(body,'$.date')=? OR (json_extract(body,'$.startedAt')>=? AND json_extract(body,'$.startedAt')<?))`,
    day, start, end)) {
    const feature = featureOf(row);
    if (feature === 'boss-brain' && count(row.started) && row.started >= start && row.started < end)
      addReceipt(brain, row);
    if (row.day !== day) continue;
    const provider = providers.has(row.provider) ? row.provider : 'other';
    const group = provider + '/' + feature;
    if (!groups.has(group)) groups.set(group, calls());
    addReceipt(groups.get(group), row);
    addReceipt(all, row);
    if (!attributed.has(feature)) unattributed++;
    if (feature === 'coach' || feature === 'mobile-ai') addReceipt(coach, row);
  }
  const byProviderFeature = [...groups.keys()].sort().map(key => {
    const [provider, feature] = key.split('/');
    return { provider, feature, ...summary(groups.get(key)) };
  });
  return { brain:summary(brain), coach:summary(coach), shared:{ ...summary(all),
    unattributedCalls:all.calls ? unattributed : null, byProviderFeature } };
}

const columns = new Map([
  ['documents', ['namespace','key','body']],
  ['brain_requests', ['created_at','status']],
  ['sales_playbook_budget', ['budget_date','docs_used','model_calls_used']],
  ['sales_playbook_budget_reservations', ['budget_date','status','actual_input_tokens','actual_output_tokens']],
]);
const functions = new Set(['total_changes','json_valid','json_type','json_extract','json_array_length']);

// Dedicated snapshot connection only. SQLite authorizes columns, not rows. Keep documents
// accessible only during the fixed synchronous queries, then lock all table reads until close.
export function buildAiUsageReport({ db, at = Date.now(), date, config = {} }) {
  if (!db.isTransaction || db.prepare('PRAGMA query_only').get().query_only !== 1) throw new Error('READ_ONLY');
  const meta = reportDates(at, date);
  const dailyLimit = config.mobileAi?.dailyLimit, modelQuota = config.modelQuota;
  let reading = true, forbiddenReads = 0, deniedOperations = 0;
  db.setAuthorizer((action, table, column, database, source) => {
    if (action === sqlite.SQLITE_READ) {
      if (reading && !source && database === 'main' && columns.get(table)?.includes(column)) return sqlite.SQLITE_OK;
      forbiddenReads++;
    } else if (action === sqlite.SQLITE_SELECT ||
        (action === sqlite.SQLITE_FUNCTION && functions.has(column)) ||
        (action === sqlite.SQLITE_PRAGMA && table === 'query_only' && column === null)) {
      return sqlite.SQLITE_OK;
    } else deniedOperations++;
    return sqlite.SQLITE_DENY;
  });
  let report;
  try {
    report = aggregate(db, meta, dailyLimit, modelQuota);
  } finally {
    reading = false;
    if (forbiddenReads || deniedOperations) throw new Error('READ_ONLY');
  }
  const totalChanges = db.prepare('SELECT total_changes() AS n').get().n;
  if (totalChanges !== 0) throw new Error('READ_ONLY');
  return { ...report, readOnly:true, totalChanges, forbiddenReads, deniedOperations };
}

function aggregate(db, meta, dailyLimit, modelQuota) {
  const { calendarDateShanghai:day, businessDate22, businessWindow } = meta;
  const start = Date.parse(businessWindow.start), end = Date.parse(businessWindow.end);
  const quota = quotas(db, day, businessDate22);
  const { brain, coach, shared } = ledger(db, day, start, end);
  const requestStats = requests(db, start, end);
  const receiptDifference = quota.shared == null || shared.calls == null ? null : quota.shared - shared.calls;
  return {
    meta:{ ...meta, coverageNote:'公共回执按一次准入计一次，覆盖率为同时记录输入和输出 Token 的回执占比。各路与公共账本有重叠，不能相加。' },
    bossBrain:{
      dateBasis:'businessDate22', status:availability(requestStats.total, quota.boss, brain.calls),
      requests:requestStats, used:quota.boss, modelRounds:brain.calls, ...tokenSummary(brain, brain.calls),
      note:'按请求创建、模型准入时刻分别归日。每位老板仅保留一个额度槽位，覆盖后历史用量不可得，只汇总日期命中的槽位。',
    },
    privateReview:{
      dateBasis:'calendarDateShanghai', status:availability(quota.review), used:quota.review,
      activeCustomerKeys:quota.customerKeys, ...tokenSummary(tokens(), null),
      note:'仅合计员工日额度，活跃员工与客户组合另计。无独立完整 Token 账本。',
    },
    playbook:playbookUsage(db, day),
    coachAndMobileAi:{
      dateBasis:'calendarDateShanghai', status:availability(quota.mobile, coach.calls), used:quota.mobile,
      dailyLimitPerPerson:count(dailyLimit) ? dailyLimit : null,
      ...coach, note:'军师与同系列交互 AI 共享额度。流式军师未单列功能和 Token，仅统计可明确归因的回执。',
    },
    sharedModelLedger:{
      dateBasis:'calendarDateShanghai', status:receiptDifference ? 'partial' : availability(quota.shared, shared.calls),
      used:quota.shared, receiptDifference,
      dailyLimit:count(modelQuota) && modelQuota > 0 ? modelQuota : null,
      ...shared, note:'额度取 model-usage，调用及未归因数仅取可见回执，通用 deepseek 不能识别具体业务。',
      rmbCost:null, rmbCostNote:'未配置实时单价与完整四路归因，不估算人民币费用',
    },
  };
}

export function formatAiUsageReportText(report) {
  const { meta, bossBrain:b, privateReview:r, playbook:p, coachAndMobileAi:c, sharedModelLedger:s } = report;
  const n = value => value ?? '未知';
  const usage = row => `Token 输入 ${n(row.inputTokens)}，输出 ${n(row.outputTokens)}，覆盖率 ` +
    (row.tokenCoverage == null ? '未知' : (row.tokenCoverage * 100).toFixed(1) + '%');
  const states = row => `调用 ${n(row.calls)}，成功 ${n(row.success)}，失败 ${n(row.failed)}，取消 ${n(row.cancelled)}，进行中 ${n(row.running)}`;
  const q = b.requests;
  return [
    `AI 已知用量与额度  观察时刻 ${meta.asOf}  北京时间`,
    `22 点业务日 businessDate22  ${meta.businessDate22} 22:00 至次日 22:00`,
    `4C 老板大脑  请求 ${n(q.total)}，成功 ${n(q.succeeded)}，失败 ${n(q.failed)}，中止 ${n(q.aborted)}，进行中 ${n(q.running)}`,
    `  额度占用 ${n(b.used)}，已记录模型轮次 ${n(b.modelRounds)}，${usage(b)}`, b.note,
    `北京自然日 calendarDateShanghai  ${meta.calendarDateShanghai}`,
    `私人复盘  额度占用 ${n(r.used)}，活跃员工与客户组合 ${n(r.activeCustomerKeys)}，${usage(r)}`, r.note,
    `活体打法库  文档 ${n(p.docsUsed)}，模型额度占用 ${n(p.modelCallsUsed)}，${usage(p)}`,
    `  预留 ${n(p.reservedCount)}，已派发 ${n(p.dispatchedCount)}，实结 ${n(p.settledCount)}，未知状态 ${n(p.unknownCount)}，失败或取消 ${n(p.failedOrCancelledCount)}`, p.note,
    `AI 军师与交互 AI  额度占用 ${n(c.used)}，每人日限额 ${n(c.dailyLimitPerPerson)}，${states(c)}，${usage(c)}`, c.note,
    `公共模型回执  额度占用 ${n(s.used)}，日限额 ${n(s.dailyLimit)}，占用减可见回执 ${n(s.receiptDifference)}，未归因 ${n(s.unattributedCalls)}`,
    `  ${states(s)}，${usage(s)}`,
    ...s.byProviderFeature.map(row => `  ${row.provider} / ${row.feature}  ${states(row)}，${usage(row)}`),
    s.note, meta.dateNote, meta.coverageNote, s.rmbCostNote,
  ].join('\n');
}
