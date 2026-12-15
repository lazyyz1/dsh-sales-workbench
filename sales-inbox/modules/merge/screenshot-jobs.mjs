import { RequestError } from '../../core/request-error.mjs';
import { immediate } from '../../store/schema.mjs';
import { restoreScreenshotDraft } from '../evidence-guard/screenshots.mjs';
import { invalid, readSnapshot } from '../mobile-api/shared.mjs';
import { reviewScreenshot, titleFingerprint } from './screenshot-review.mjs';

const day = 86_400_000;
const iso = time => new Date(time).toISOString();
const progress = (imageCount, done = false) => ({ total: imageCount, completed: done ? imageCount : 0 });
const cancelled = () => new RequestError(499, '截图请求已取消', { code: 'CLIENT_DISCONNECTED' });
const positive = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
const warn = () => process.emitWarning('截图任务处理异常，请检查工作台存储和媒体目录');
const scope = batch => ({ tenantId: batch.tenantKey, corpId: batch.corpId, customerId: batch.customerId });

export function createScreenshotJobs({ db, storage, screenshots, parse, resolveActor, assertCanWrite, now, config }) {
  const concurrency = positive(config?.concurrency, 4);
  const perPerson = positive(config?.perPersonConcurrency, 2);
  const capacity = positive(config?.queueLimit, 200);
  const personalCapacity = positive(config?.perPersonQueueLimit, 10);
  db.exec(`CREATE TABLE IF NOT EXISTS screenshot_jobs (
    batch_id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    person_id TEXT NOT NULL, binding_id TEXT NOT NULL, created_at INTEGER NOT NULL, available_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','running','failed')), attempts INTEGER NOT NULL DEFAULT 0,
    image_count INTEGER NOT NULL, input_json TEXT NOT NULL, error_code TEXT, expires_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS screenshot_jobs_due ON screenshot_jobs(state,available_at);
  CREATE INDEX IF NOT EXISTS screenshot_jobs_owner ON screenshot_jobs(tenant_key,person_id,customer_id);`);

  // 单个 Core 持有调度锁。SQLite 保存待办，内存只存正在执行的句柄、轮次和旧页面的同步等待者。
  const active = new Map(), waiters = new Map(), lastTurn = new Map();
  let stopped = false, turn = 0, timer;
  const checkCapacity = db.prepare(`SELECT count(*) AS total, sum(person_id=?) AS personal FROM screenshot_jobs WHERE state!='failed'`);
  function checkRoom(personId) {
    const { total, personal } = checkCapacity.get(personId);
    if (total >= capacity || personal >= personalCapacity) {
      throw new RequestError(429, '截图识别队列已满，请等部分任务完成后再上传', { code: 'SCREENSHOT_QUEUE_FULL' });
    }
  }

  async function submit({ actor, session, files, customer, background, signal }) {
    checkRoom(actor.personId);
    const { bindingId, corpId, userId, salesEpoch, credentialEpoch, salesView } = session;
    const grant = { bindingId, corpId, userId, salesEpoch, credentialEpoch, salesView };
    const original = titleFingerprint(customer);
    const { batch } = await screenshots.prepare({ ...actor, customer, files });
    const { batchId, tenantKey, customerId, at } = batch;
    try {
      immediate(db, () => {
        signal.throwIfAborted();
        assertCanWrite(db, actor, scope(batch));
        checkRoom(actor.personId);
        db.prepare(`INSERT INTO screenshot_jobs(batch_id,tenant_key,corp_id,customer_id,person_id,binding_id,
          created_at,available_at,state,image_count,input_json) VALUES(?,?,?,?,?,?,?,?,'queued',?,?)`)
          .run(batchId, tenantKey, batch.corpId, customerId, actor.personId, String(bindingId), at, now(),
            batch.hashes.length, JSON.stringify({ batch, original, grant }));
      });
    } catch (error) {
      await screenshots.removeBatch(batch);
      throw error;
    }
    wake();
    if (background) return { status: 'recognizing', phase: 'queued', pendingBatchId: batchId,
      progress: progress(batch.hashes.length), duplicateImages: batch.duplicateImages };

    // 旧页面仍等待 200 或原来的错误，并且保留原会话的取消与续验语义。
    const waiter = Promise.withResolvers();
    waiters.set(batchId, { ...waiter, actor });
    const abort = () => cancel(batchId).catch(waiter.reject);
    signal.addEventListener('abort', abort, { once: true });
    try { return await waiter.promise; }
    finally {
      signal.removeEventListener('abort', abort);
      waiters.delete(batchId);
    }
  }

  async function cancel(id) {
    const row = db.prepare('DELETE FROM screenshot_jobs WHERE batch_id=? RETURNING input_json').get(id);
    if (!row) return;
    active.get(id)?.controller.abort();
    try { await screenshots.removeBatch(JSON.parse(row.input_json).batch); }
    finally { waiters.get(id)?.reject(cancelled()); }
  }

  async function discard(input) {
    const { pendingBatchId: id, personId, bindingId, corpId, tenantId, customerId } = input;
    if (typeof id !== 'string') throw invalid();
    const row = db.prepare('SELECT * FROM screenshot_jobs WHERE batch_id=?').get(id);
    if (!row) return screenshots.discard(input);
    if (row.tenant_key !== tenantId || row.person_id !== personId || row.binding_id !== String(bindingId) ||
        row.customer_id !== customerId || row.corp_id !== corpId) {
      throw new RequestError(403, '无权放弃该批次', { code: 'FORBIDDEN_SCOPE' });
    }
    await cancel(id);
    return { status: 'discarded' };
  }

  async function run(job, signal) {
    const id = job.batch_id, waiter = waiters.get(id);
    const { batch, original, grant } = JSON.parse(job.input_json);
    function verify() {
      signal.throwIfAborted();
      const actor = waiter?.actor ?? resolveActor(job.person_id, grant);
      const customer = assertCanWrite(db, actor, scope(batch));
      return { actor, customer };
    }
    try {
      const images = await screenshots.loadImages(batch);
      readSnapshot(storage, verify);
      const parsed = await parse(images, signal, { attempt: job.attempts, queueMs: Math.max(0, now() - job.available_at),
        extract: result => screenshots.extract(batch, result) });
      signal.throwIfAborted();
      const result = await screenshots.stage(batch, parsed, () => {
        const { actor, customer } = verify();
        const claimed = db.prepare("DELETE FROM screenshot_jobs WHERE batch_id=? AND state='running'").run(id);
        if (!claimed.changes) throw cancelled();
        return { actor, customer: reviewScreenshot(db, customer, original, actor) };
      });
      waiter?.resolve(result);
    } catch (error) {
      // 放弃已删除任务。停服则留给下一次启动恢复，不把中断记成模型失败。
      if (signal.aborted) return;
      if (!waiter && error.retryable && job.attempts < 3) {
        const delay = Math.max(1000 * 2 ** (job.attempts - 1), Math.min(300_000, error.retryAfterMs ?? 0));
        db.prepare("UPDATE screenshot_jobs SET state='queued',available_at=? WHERE batch_id=?").run(now() + delay, id);
        return;
      }
      if (waiter || [401, 403, 404].includes(error.status) && error.code !== 'MEDIA_NOT_FOUND') {
        db.prepare('DELETE FROM screenshot_jobs WHERE batch_id=?').run(id);
      } else {
        const code = error instanceof RequestError && error.code ? error.code :
          error.status === 422 ? 'AI_OUTPUT_INVALID' : 'VLM_UPSTREAM_ERROR';
        db.prepare("UPDATE screenshot_jobs SET state='failed',error_code=?,expires_at=? WHERE batch_id=?")
          .run(code, now() + day, id);
      }
      await screenshots.removeBatch(batch);
      waiter?.reject(error);
    }
  }

  function wake(delay = 0) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { dispatch(); }
      catch { warn(); wake(1000); }
    }, delay);
    if (delay) timer.unref();
  }

  function dispatch() {
    if (stopped || active.size >= concurrency) return;
    const at = now();
    const rows = db.prepare(`SELECT batch_id,person_id,available_at FROM screenshot_jobs
      WHERE state='queued' ORDER BY created_at,rowid`).all();
    const counts = new Map();
    const count = person => counts.get(person) ?? 0;
    for (const { person } of active.values()) counts.set(person, count(person) + 1);
    // 同一人按上传顺序。先给在跑批次少的人，再按上次获分配的先后轮转，退避不占名额。
    const ready = rows.filter(row => row.available_at <= at);
    const rank = id => lastTurn.get(id) ?? 0;
    while (active.size < concurrency && ready.length) {
      ready.sort((a, b) => count(a.person_id) - count(b.person_id) || rank(a.person_id) - rank(b.person_id));
      const { batch_id: id, person_id: person } = ready.shift();
      if (count(person) >= perPerson) break;
      const job = db.prepare(`UPDATE screenshot_jobs SET state='running',attempts=attempts+1
        WHERE batch_id=? AND state='queued' RETURNING *`).get(id);
      if (!job) continue;
      lastTurn.set(person, ++turn);
      counts.set(person, count(person) + 1);
      const controller = new AbortController();
      const promise = run(job, controller.signal).catch(error => {
        warn();
        waiters.get(id)?.reject(error);
      }).finally(() => { active.delete(id); wake(); });
      active.set(id, { controller, person, promise });
    }
    const next = Math.min(...rows.filter(row => row.available_at > at).map(row => row.available_at));
    if (Number.isFinite(next)) wake(Math.min(next - at, 300_000));
    if (!rows.length && !active.size) lastTurn.clear();
  }

  function list(identity, customerId) {
    const tenant = identity.workspaceTenant(), person = identity.person.id;
    const binding = String(identity.session.bindingId);
    const { access } = identity.customerAccess.snapshot(identity);
    const detail = customerId !== undefined;
    const filter = 'tenant_key=? AND person_id=?' + (detail ? ' AND customer_id=? AND binding_id=?' : '');
    const args = detail ? [tenant, person, customerId, binding] : [tenant, person];
    const jobs = db.prepare(`SELECT batch_id,corp_id,customer_id,binding_id,created_at,image_count,state,attempts,error_code,
      expires_at,available_at FROM screenshot_jobs WHERE ${filter} AND
      (state!='failed' OR (? AND expires_at>?))`).all(...args, Number(detail), now());
    const drafts = db.prepare(`SELECT batch_id,corp_id,customer_id,binding_id,created_at,expires_at,
      coalesce(upload_json->>'$.uploadedAt',created_at) AS uploaded_at,
      json_array_length(media_refs_json) AS image_count
      ${detail ? ',customer_name,partner_title,mismatch_reason,payload_json,upload_json' : ''}
      FROM pending_screenshot_batches WHERE ${filter} AND confirmed_at IS NULL AND discarding_at IS NULL
      AND expires_at>?`).all(...args, now());
    const bindings = new Set(db.prepare(`SELECT id FROM employee_wecom_accounts
      WHERE employee_id=? AND status='active' AND binding_status='verified'`).all(person).map(row => String(row.id)));
    const items = [], customers = new Map();
    for (const row of [...jobs, ...drafts]) {
      const id = row.customer_id;
      if (!bindings.has(row.binding_id)) continue;
      if (!customers.has(id)) {
        const lead = storage.getCustomer(id)?.body;
        customers.set(id, access(lead)?.canEdit ? lead : null);
      }
      const lead = customers.get(id);
      if (!lead || lead.wecom.corpId !== row.corp_id) continue;
      const item = { pendingBatchId: row.batch_id, customerId: id, customerName: lead.name,
        sameBinding: row.binding_id === binding, uploadedAt: iso(row.uploaded_at ?? row.created_at),
        progress: progress(row.image_count, !row.state) };
      if (!row.state) {
        Object.assign(item, { status: 'pending_confirmation', expiresAt: iso(row.expires_at) },
          detail && restoreScreenshotDraft(row));
      } else if (row.state === 'failed') {
        Object.assign(item, { status: 'failed', code: row.error_code, expiresAt: iso(row.expires_at), attempts: row.attempts });
      } else {
        const retry = row.state === 'queued' && row.attempts > 0;
        Object.assign(item, { status: 'recognizing', phase: retry ? 'retrying' : row.state, attempts: row.attempts,
          ...(retry && { retryAt: iso(row.available_at) }) });
      }
      items.push(item);
    }
    return { items: items.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)) };
  }

  return { submit, discard, list,
    start() {
      stopped = false;
      // Core 在启动前已取得独占调度锁，不必等待租约过期。未结算的尝试不消耗重试次数。
      db.exec("UPDATE screenshot_jobs SET state='queued',attempts=max(0,attempts-1) WHERE state='running'");
      wake();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      for (const { controller } of active.values()) controller.abort();
      await Promise.allSettled([...active.values()].map(job => job.promise));
    },
    cleanup() {
      db.prepare("DELETE FROM screenshot_jobs WHERE state='failed' AND expires_at<=?").run(now());
    },
  };
}
