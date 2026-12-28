import { immediate } from '../../store/schema.mjs';
import { playbookDistillEnabled } from '../merge/auto-filing-policy.mjs';

const calendar = new Intl.DateTimeFormat('sv-SE',{ timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit' });
export const beijingBudgetDate = (nowMs = Date.now()) => calendar.format(nowMs);

const dimensions = {
  dailyDocs:['DAILY_DOCS',10,30], dailyCalls:['DAILY_CALLS',25,80],
  dailyInputTokens:['DAILY_INPUT_TOKENS',120000,500000], dailyOutputTokens:['DAILY_OUTPUT_TOKENS',30000,150000],
  perDocCandidates:['PER_DOC_CANDIDATES',6,12], perDocMerges:['PER_DOC_MERGES',3,10],
  perTaskRetries:['PER_TASK_RETRIES',2,5]
};
const count = n => Number.isSafeInteger(n) && n >= 0;
const id = value => typeof value === 'string' && !!value.trim() && !value.includes('\0');
export function resolvePlaybookBudgetLimits(env = {}) {
  const limits = {};
  for (const [name,[suffix,fallback,cap]] of Object.entries(dimensions)) {
    const key = 'DSH_SALES_PLAYBOOK_'+suffix;
    const raw = Object.hasOwn(env,key) ? env[key] : fallback;
    const num = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    limits[name] = count(num) ? Math.min(num,cap) : 0;
  }
  return limits;
}

export function checkExecutionAllowed({ pauseAi, portraitAcceptance, config, sourceEnv, sandbox } = {}) {
  try {
    const settings = typeof sandbox?.settings === 'function' ? sandbox.settings() : sandbox;
    const allowed = !pauseAi && !portraitAcceptance && !config?.pauseAi && !settings?.enabled &&
      sourceEnv?.DSH_SALES_PAUSE_AI !== '1' && sourceEnv?.DSH_SALES_SANDBOX_LOCAL !== '1' &&
      sourceEnv?.DSH_SALES_SANDBOX !== '1';
    return { allowed };
  } catch {
    return { allowed:false };
  }
}

export function canExecutePlaybookCall({ executionState, env }) {
  const sourceEnv = executionState?.sourceEnv;
  if (!checkExecutionAllowed(executionState).allowed || !checkExecutionAllowed({sourceEnv:env}).allowed) return false;
  const state = { paused:false, sandbox:false };
  return playbookDistillEnabled({ ...env, ...sourceEnv },state) && playbookDistillEnabled({ ...sourceEnv, ...env },state);
}

function expires(now,ttlMs) {
  if (!count(now) || !now || !count(ttlMs) || !ttlMs || !count(now+ttlMs)) throw new RangeError('INVALID_LEASE');
  return now+ttlMs;
}

export function acquireWorkerLease(db,{ tenantKey, ownerToken, ttlMs = 60000, now = Date.now() }) {
  if (!id(tenantKey) || !id(ownerToken)) throw new TypeError('INVALID_LEASE');
  const row = db.prepare(`INSERT INTO sales_playbook_worker_lease
      (tenant_key,owner_token,lease_generation,lease_until,updated_at) VALUES (?,?,1,?,?)
    ON CONFLICT(tenant_key) DO UPDATE SET owner_token=excluded.owner_token,
      lease_generation=lease_generation+1,lease_until=excluded.lease_until,updated_at=excluded.updated_at
    WHERE lease_until<=excluded.updated_at
    RETURNING lease_generation leaseGeneration,lease_until leaseUntil`).get(tenantKey,ownerToken,expires(now,ttlMs),now);
  return row ? { acquired:true, ...row } : { acquired:false };
}

export function renewWorkerLease(db,{ tenantKey, ownerToken, leaseGeneration, ttlMs = 60000, now = Date.now() }) {
  const row = db.prepare(`UPDATE sales_playbook_worker_lease SET lease_until=max(lease_until,?),updated_at=?
    WHERE tenant_key=? AND owner_token=? AND lease_generation=? AND lease_until>?
    RETURNING lease_until leaseUntil`).get(expires(now,ttlMs),now,tenantKey,ownerToken,leaseGeneration,now);
  return { renewed:!!row, ...row };
}

export function assertWorkerLease(db,{ tenantKey, ownerToken, leaseGeneration, now = Date.now() }) {
  if (!count(now) || !now || !count(leaseGeneration) || !id(ownerToken) || !id(tenantKey)) return false;
  return !!db.prepare(`SELECT 1 FROM sales_playbook_worker_lease
    WHERE tenant_key=? AND owner_token=? AND lease_generation=? AND lease_until>?`)
    .get(tenantKey,ownerToken,leaseGeneration,now);
}

export function enqueuePlaybookTask(db,{ taskId, tenantKey, documentId, documentRevision, taskKind,
  maxRetries = 2, now = Date.now() }) {
  if (![taskId,tenantKey,documentId].every(id) || !count(documentRevision)) throw new TypeError('INVALID_TASK');
  const max = count(maxRetries) ? Math.min(maxRetries,dimensions.perTaskRetries[2]) : 0;
  const result = db.prepare(`INSERT INTO sales_playbook_tasks
    (task_id,tenant_key,document_id,document_revision,task_kind,max_retries,status,updated_at)
    VALUES (?,?,?,?,?,?,'queued',?) ON CONFLICT(task_id) DO NOTHING`)
    .run(taskId,tenantKey,documentId,documentRevision,taskKind,max,now);
  return { enqueued:result.changes === 1 };
}

export function claimPlaybookTask(db,params) {
  const { tenantKey, taskId, leaseGeneration } = params;
  return immediate(db,()=>{
    const now = params.now ?? Date.now();
    if (!assertWorkerLease(db,{...params,now})) return { claimed:false };
    // 接手已失效租约的在途任务也算一次重试，不能通过不断换租绕过上限。
    const task = db.prepare(`UPDATE sales_playbook_tasks SET task_version=task_version+1,
        retry_count=retry_count+(status='running'),status='running',lease_generation=?,updated_at=?
      WHERE tenant_key=? AND task_id=? AND retry_count<=max_retries AND
        (status='queued' OR (status='running' AND lease_generation<? AND retry_count<max_retries))
      RETURNING task_version taskVersion,document_revision documentRevision,retry_count retryCount`)
      .get(leaseGeneration,now,tenantKey,taskId,leaseGeneration);
    return { claimed:!!task, ...task };
  });
}

export function failOrRetryPlaybookTask(db,params) {
  const { tenantKey, taskId, leaseGeneration } = params;
  return immediate(db,()=>{
    const now = params.now ?? Date.now();
    if (!assertWorkerLease(db,{...params,now})) return { retried:false };
    const row = db.prepare(`UPDATE sales_playbook_tasks SET
        status=CASE WHEN retry_count<max_retries THEN 'queued' ELSE 'failed' END,
        retry_count=retry_count+(retry_count<max_retries),updated_at=?
      WHERE tenant_key=? AND task_id=? AND status='running' AND lease_generation=?
      RETURNING status,retry_count retryCount`).get(now,tenantKey,taskId,leaseGeneration);
    if (row) {
      // 预占表没有 task_version。重新排队前必须封死本次尚未派发的预占。
      for (const r of db.prepare(`SELECT reservation_id FROM sales_playbook_budget_reservations
        WHERE tenant_key=? AND task_id=? AND status='reserved'`).all(tenantKey,taskId))
        cancelReserved(db,tenantKey,r.reservation_id,now);
    }
    return { retried:row?.status === 'queued', ...row };
  });
}

function runningTask(db,tenantKey,taskId,leaseGeneration) {
  return db.prepare(`SELECT * FROM sales_playbook_tasks WHERE tenant_key=? AND task_id=? AND
    lease_generation=? AND status='running' AND retry_count<=max_retries`).get(tenantKey,taskId,leaseGeneration);
}

export function assertTaskWritebackValid(db,params) {
  const { tenantKey, taskId, ownerToken, leaseGeneration, expectedTaskVersion, expectedDocumentRevision,
    sourceStillValid, now = Date.now() } = params;
  if (![tenantKey,taskId,ownerToken].every(id) || ![leaseGeneration,expectedTaskVersion,expectedDocumentRevision,now].every(count) ||
      !now) return false;
  const task = db.prepare(`SELECT t.* FROM sales_playbook_tasks t JOIN sales_playbook_worker_lease l
    ON l.tenant_key=t.tenant_key AND l.lease_generation=t.lease_generation
    WHERE t.tenant_key=? AND t.task_id=? AND t.task_version=? AND t.document_revision=?
      AND t.status='running' AND t.retry_count<=t.max_retries
      AND l.owner_token=? AND l.lease_generation=? AND l.lease_until>?`)
    .get(tenantKey,taskId,expectedTaskVersion,expectedDocumentRevision,ownerToken,leaseGeneration,now);
  return !!task && (typeof sourceStillValid === 'function' ? sourceStillValid(task) : sourceStillValid) === true;
}

const denied = reason => ({ reserved:false, reason });
function requireOne(result) {
  if (result.changes !== 1) throw new Error('BUDGET_INCONSISTENT');
}

// 日表是含所有未结预占的总账。每次提炼预占一个候选位，每次融合预占一个融合位。
export function reserveModelCall(db,params) {
  const { reservationId, tenantKey, documentId, documentRevision, taskId, callKind,
    reservedInputTokens:input, reservedOutputTokens:output, leaseGeneration, env } = params;
  if (![reservationId,tenantKey,documentId,taskId].every(id) || !count(input) || !count(output) ||
      !input || !output || !['distill','merge'].includes(callKind)) return denied('INVALID_RESERVATION');
  return immediate(db,()=>{
    if (!canExecutePlaybookCall(params)) return denied('PAUSED');
    const now = params.now ?? Date.now();
    if (!assertWorkerLease(db,{...params,now})) return denied('LEASE_LOST');
    const task = runningTask(db,tenantKey,taskId,leaseGeneration);
    if (!task || task.document_id !== documentId || task.document_revision !== documentRevision ||
        (task.task_kind === 'merge') !== (callKind === 'merge')) return denied('INVALID_TASK');
    if (db.prepare('SELECT 1 FROM sales_playbook_budget_reservations WHERE reservation_id=?').get(reservationId))
      return denied('DUPLICATE_RESERVATION');
    const date = beijingBudgetDate(now);
    const limits = resolvePlaybookBudgetLimits(env ?? params.executionState?.sourceEnv);
    const day = db.prepare('SELECT * FROM sales_playbook_budget WHERE tenant_key=? AND budget_date=?').get(tenantKey,date);
    const doc = db.prepare(`SELECT * FROM sales_playbook_doc_budget
      WHERE tenant_key=? AND budget_date=? AND document_id=?`).get(tenantKey,date,documentId);
    const fresh = Number(!doc);
    const merge = Number(callKind === 'merge');
    const candidate = 1-merge;
    if ((day?.docs_used ?? 0)+fresh > limits.dailyDocs ||
        (day?.model_calls_used ?? 0)+1 > limits.dailyCalls ||
        (day?.input_tokens_used ?? 0)+input > limits.dailyInputTokens ||
        (day?.output_tokens_used ?? 0)+output > limits.dailyOutputTokens ||
        (doc?.candidate_count ?? 0)+candidate > limits.perDocCandidates ||
        (doc?.merge_calls ?? 0)+merge > limits.perDocMerges ||
        task.retry_count > limits.perTaskRetries) return denied('BUDGET_EXHAUSTED');

    db.prepare(`INSERT INTO sales_playbook_budget
      (tenant_key,budget_date,docs_used,model_calls_used,input_tokens_used,output_tokens_used,updated_at)
      VALUES (?,?,?,1,?,?,?) ON CONFLICT(tenant_key,budget_date) DO UPDATE SET
      docs_used=docs_used+excluded.docs_used,model_calls_used=model_calls_used+1,
      input_tokens_used=input_tokens_used+excluded.input_tokens_used,
      output_tokens_used=output_tokens_used+excluded.output_tokens_used,updated_at=excluded.updated_at`)
      .run(tenantKey,date,fresh,input,output,now);
    db.prepare(`INSERT INTO sales_playbook_doc_budget
      (tenant_key,budget_date,document_id,document_revision,candidate_count,merge_calls,lease_generation,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(tenant_key,budget_date,document_id) DO UPDATE SET
      document_revision=excluded.document_revision,candidate_count=candidate_count+excluded.candidate_count,
      merge_calls=merge_calls+excluded.merge_calls,lease_generation=excluded.lease_generation,updated_at=excluded.updated_at`)
      .run(tenantKey,date,documentId,documentRevision,candidate,merge,leaseGeneration,now);
    db.prepare(`INSERT INTO sales_playbook_budget_reservations
      (reservation_id,tenant_key,budget_date,document_id,task_id,call_kind,reserved_input_tokens,
       reserved_output_tokens,status,lease_generation,created_at) VALUES (?,?,?,?,?,?,?,?,'reserved',?,?)`)
      .run(reservationId,tenantKey,date,documentId,taskId,callKind,input,output,leaseGeneration,now);
    return { reserved:true, budgetDate:date, reservationId };
  });
}

function cancelReserved(db,tenantKey,reservationId,now) {
  const row = db.prepare(`UPDATE sales_playbook_budget_reservations SET status='cancelled_before_dispatch',settled_at=?
    WHERE tenant_key=? AND reservation_id=? AND status='reserved' RETURNING *`).get(now,tenantKey,reservationId);
  if (!row) return false;
  const key = [tenantKey,row.budget_date,row.document_id];
  const merge = Number(row.call_kind === 'merge');
  requireOne(db.prepare(`UPDATE sales_playbook_doc_budget SET candidate_count=candidate_count-?,
    merge_calls=merge_calls-?,updated_at=? WHERE tenant_key=? AND budget_date=? AND document_id=?`)
    .run(1-merge,merge,now,...key));
  const removed = db.prepare(`DELETE FROM sales_playbook_doc_budget WHERE tenant_key=? AND budget_date=?
    AND document_id=? AND candidate_count=0 AND merge_calls=0`).run(...key).changes;
  requireOne(db.prepare(`UPDATE sales_playbook_budget SET docs_used=docs_used-?,model_calls_used=model_calls_used-1,
    input_tokens_used=input_tokens_used-?,output_tokens_used=output_tokens_used-?,updated_at=?
    WHERE tenant_key=? AND budget_date=?`)
    .run(removed,row.reserved_input_tokens,row.reserved_output_tokens,now,tenantKey,row.budget_date));
  return true;
}

export function cancelReservationBeforeDispatch(db,{ tenantKey, reservationId, now = Date.now() }) {
  return immediate(db,()=>({ cancelled:cancelReserved(db,tenantKey,reservationId,now) }));
}

// 返回许可后由调用方在事务外单次传输。重复请求绝不再次返回派发许可。
export function dispatchModelCall(db,params) {
  const { tenantKey, reservationId, leaseGeneration } = params;
  return immediate(db,()=>{
    const row = db.prepare(`SELECT * FROM sales_playbook_budget_reservations
      WHERE tenant_key=? AND reservation_id=? AND status='reserved'`).get(tenantKey,reservationId);
    if (!row || row.lease_generation !== leaseGeneration) return { dispatched:false, cancelled:false };
    const allowed = canExecutePlaybookCall(params);
    const now = params.now ?? Date.now();
    if (!allowed || !assertWorkerLease(db,{...params,now}) ||
        !runningTask(db,tenantKey,row.task_id,leaseGeneration))
      return { dispatched:false, cancelled:cancelReserved(db,tenantKey,reservationId,now) };
    requireOne(db.prepare(`UPDATE sales_playbook_budget_reservations SET status='dispatched'
      WHERE reservation_id=? AND tenant_key=? AND status='reserved'`).run(reservationId,tenantKey));
    return { dispatched:true, attempts:1 };
  });
}

export function settleReservation(db,{ reservationId, tenantKey, actualInputTokens, actualOutputTokens, now = Date.now() }) {
  if (!count(actualInputTokens) || !count(actualOutputTokens)) throw new RangeError('INVALID_USAGE');
  return immediate(db,()=>{
    const row = db.prepare(`SELECT * FROM sales_playbook_budget_reservations
      WHERE reservation_id=? AND tenant_key=?`).get(reservationId,tenantKey);
    const result = db.prepare(`UPDATE sales_playbook_budget_reservations SET status='settled',
      actual_input_tokens=?,actual_output_tokens=?,settled_at=?
      WHERE reservation_id=? AND tenant_key=? AND status='dispatched'`)
      .run(actualInputTokens,actualOutputTokens,now,reservationId,tenantKey);
    if (result.changes !== 1) return { settled:false, alreadySettled:row?.status === 'settled' };
    requireOne(db.prepare(`UPDATE sales_playbook_budget SET
      input_tokens_used=max(0,input_tokens_used+?),output_tokens_used=max(0,output_tokens_used+?),updated_at=?
      WHERE tenant_key=? AND budget_date=?`)
      .run(actualInputTokens-row.reserved_input_tokens,actualOutputTokens-row.reserved_output_tokens,now,tenantKey,row.budget_date));
    return { settled:true };
  });
}

export function markReservationUnknown(db,{ reservationId, tenantKey, now = Date.now() }) {
  const result = db.prepare(`UPDATE sales_playbook_budget_reservations SET status='unknown',settled_at=?
    WHERE tenant_key=? AND reservation_id=? AND status='dispatched'`).run(now,tenantKey,reservationId);
  return { unknown:result.changes === 1 };
}
