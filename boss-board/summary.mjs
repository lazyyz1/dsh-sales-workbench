// Generated from sales-inbox/platform/board-summary.mjs. Do not edit.
export const bossBoardPath = '/api/boss-board/v1';
export const bossSalesPath = bossBoardPath + '/departments/sales';
export const bossBoardSummaryPath = bossBoardPath + '/summary';

// This response crosses the department boundary. Build it from numeric fields
// and local labels only; never copy a provider's rows, strings, URLs or user IDs.
const catalog = {
  sales: new Map([
    ['sales.newLeads', ['新增线索','条']],
    ['sales.funnel.wechatAdded', ['新加好友','项']],
    ['sales.funnel.communicationConfirmed', ['有效沟通','项']],
    ['sales.funnel.appointmentConfirmed', ['预约','项']],
    ['sales.funnel.diagnosisConfirmed', ['完成诊断','项']],
    ['sales.funnel.sales', ['成交','项']],
    ['sales.funnel.payments', ['付款','项']],
    ['sales.focus', ['S/A 重点客户','位']],
    ['v2_new_customers', ['新增客户','位']],
    ['v2_deleted_by_customer', ['客户单删数','位']],
    ['v2_single_delete_rate', ['客户单删率','比例']],
    ['v2_p0_urgent', ['需要立即联系','位']],
    ['v2_p1_overdue', ['逾期跟进','位']],
    ['v2_sa_pipeline', ['跟进中 S/A 客户','位']],
    ['v2_upload_suggested', ['建议上传截图','位']],
    ['v2_upload_week_done', ['本周已上传','位']],
    ['v2_redline_open', ['待处置红线','条']],
    ['v2_risky_accounts', ['风险企微账号','个']],
  ]),
  hr: new Map([
    ['hr.headcount', ['在职人数','人']],
    ['hr.day.attendance_rate', ['今日出勤率','%']],
    ['hr.range.attendance_rate', ['期间出勤率','%']],
    ['hr.tasks.open_due', ['到期待办','项']],
  ]),
};
const numeric = (source, keys) => Object.fromEntries(keys.filter(k =>
  Number.isFinite(source?.[k]) || source?.[k] === null).map(k => [k,source[k]]));
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
function timing(board) {
  return { range:['today','week','month'].includes(board.range) ? board.range : 'today',
    asOf:iso(board.asOf), period:{ from:day(board.period?.from), to:day(board.period?.to) } };
}

// This allowlist is applied both inside Core and again at the office gateway.
// Invalid counts, a stale batch or an invalid interval must never become zero.
export function cohortSummary(value, asOf) {
  const missing = { schemaVersion:1, status:'unavailable' };
  if (value?.schemaVersion !== 1 || !['ok','partial'].includes(value.status)) return missing;
  const date = day(value.date), start = iso(value.window?.start), end = iso(value.window?.end);
  const at = iso(value.asOf);
  if (!date || !at || !start || !end || at !== asOf ||
      end !== date + 'T14:00:00.000Z' || Date.parse(end)-Date.parse(start) !== 86400000 ||
      at < end || Date.parse(at)-Date.parse(end) >= 86400000) return missing;
  const fields = ['total','first','unknownFirst','followed','attemptOnly','noEvidence',
    'timePending','transferred','restricted','closed','outOfPool','unassigned','actionable'];
  const counts = numeric(value, fields);
  if (Object.keys(counts).length !== fields.length ||
      Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0 || n > counts.total) ||
      counts.followed + counts.attemptOnly + counts.noEvidence + counts.timePending !== counts.total ||
      counts.first + counts.unknownFirst > counts.total ||
      counts.actionable > counts.noEvidence + counts.attemptOnly) return missing;
  if (Object.hasOwn(value, 'actionableRuleVersion')) {
    const version = value.actionableRuleVersion;
    if (version !== 'legacy-v1' && version !== 'disposition-v1') return missing;
    counts.actionableRuleVersion = version;
  }
  if (Object.hasOwn(value, 'waived')) {
    const n = value.waived;
    if (!counts.actionableRuleVersion || !Number.isSafeInteger(n) || n < 0 || n > counts.total) return missing;
    counts.waived = n;
  }
  if (Object.hasOwn(value, 'shadowActionable')) {
    const n = value.shadowActionable;
    if (counts.actionableRuleVersion !== 'legacy-v1' || !Number.isSafeInteger(n) || n < 0 || n > counts.actionable)
      return missing;
    counts.shadowActionable = n;
  }
  return { schemaVersion:1, status:value.status, date, window:{ start,end }, asOf:at, ...counts };
}

export function summaryDepartment(board) {
  const department = board.department === 'hr' ? 'hr' : 'sales';
  const status = ['ok','delayed','unconfigured','disabled','forbidden'].includes(board.status) ? board.status : 'delayed';
  const metrics = [], seen = new Set();
  const available = status === 'ok' || status === 'delayed';
  for (const row of available && Array.isArray(board.metrics) ? board.metrics : []) {
    const metricId = row?.metricId, definition = catalog[department].get(metricId);
    if (!definition || seen.has(metricId)) continue;
    seen.add(metricId);
    const [label,unit] = definition;
    metrics.push({ metricId, label, unit, value:Number.isFinite(row.value) ? row.value : null,
      missing:row.missing === true || row.note === '部分日期没有数据' || !Number.isFinite(row.value) });
  }
  const result = { schemaVersion:1, boardSummaryOnly:true, department, label:department === 'hr' ? '人事' : '销售',
    ...timing(board), status, watermark:iso(board.watermark), metrics, members:[], alerts:[], sections:[] };
  if (department === 'sales' && available) {
    if (board.department === 'sales' && status === 'ok' && board.range === 'today' && board.cohort != null) {
      result.cohort = cohortSummary(board.cohort, result.asOf);
      if (board.operations) result.operations = Object.fromEntries(
        ['firstContacted','saOverdue'].map(key => [key,
          Number.isSafeInteger(board.operations[key]) && board.operations[key] >= 0 ? board.operations[key] : null]));
    }
    result.acquisitions = numeric(board.acquisitions,
      ['actual','daily','first','held','unclaimedHeld','takeoverHeld','conflictHeld','unclaimed','former','pending','unknownFirst']);
    if (board.customerPool && typeof board.customerPool === 'object') {
      result.customerPool = numeric(board.customerPool,
        ['total','activePool','historicalHold','unclaimedOrFormer','uploadedTotal','unuploadedTotal',
         'uploadedActivePool','unuploadedActivePool','uploadRate','activeUploadRate','waived','explicitOverduePlans']);
    }
    result.v2Summary = numeric(board.v2Summary,
      ['newCustomers','deletedByCustomer','singleDeleteRate','p0Urgent','p1Overdue','saPipeline','saOverdue',
       'saTeachers','saHealth','uploadSuggested','uploadWeekDone','redlineOpen','riskyAccounts']);
  }
  return result;
}

export function summaryBoard(query, boards) {
  const departments = boards.filter(row => ['sales','hr'].includes(row.department) &&
    row.status !== 'forbidden').map(summaryDepartment);
  const ready = departments.filter(d => d.status === 'ok').length;
  return { schemaVersion:1, boardSummaryOnly:true, department:'all', label:'经营汇总',
    ...timing(query), generatedAt:iso(query.asOf), status:ready ? 'ok' : 'delayed',
    coverage:{ departments:departments.length, ready }, members:[], alerts:[], sections:[],
    metrics:departments.flatMap(d=>d.metrics.map(m=>({...m,department:d.department}))), departments };
}
