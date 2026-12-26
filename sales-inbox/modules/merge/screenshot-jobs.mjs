import { RequestError } from '../../core/request-error.mjs';
import { immediate } from '../../store/schema.mjs';
import { AutomaticReviewRequired, restoreScreenshotDraft, restoreScreenshotRisk } from '../evidence-guard/screenshots.mjs';
import { mergeSegments } from '../evidence-guard/screenshot-segments.mjs';
import { invalid, readSnapshot } from '../mobile-api/shared.mjs';
import { reviewScreenshot, titleFingerprint } from './screenshot-review.mjs';
import { autoScreenshotsEnabled } from './auto-filing-policy.mjs';

const day = 86_400_000;
const iso = time => new Date(time).toISOString();
const cancelled = () => new RequestError(499, '截图请求已取消', { code: 'CLIENT_DISCONNECTED' });
const positive = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
const warn = () => process.emitWarning('截图任务处理异常，请检查工作台存储和媒体目录');
const scope = batch => ({ tenantId: batch.tenantKey, corpId: batch.corpId, customerId: batch.customerId });

function isIntactOriginalBatch({ hashes, originalSlots, segments }) {
  return hashes.length > 0 && hashes.length === originalSlots?.length &&
    segments.length === hashes.length && segments.every((seg, index) =>
      seg.slot === index && seg.part === 0 && seg.parts === 1 && !seg.hash);
}

export function createScreenshotJobs({ db, storage, screenshots, parse, requireVlm, resolveActor, assertCanWrite, now, config, env, uploadFeedback }) {
  const concurrency = positive(config?.concurrency, 4);
  const perPerson = positive(config?.perPersonConcurrency, 2);
  const calls = positive(config?.segmentConcurrency, 8);
  const personalCalls = positive(config?.perPersonSegmentConcurrency, 6);
  const capacity = positive(config?.queueLimit, 200);
  const personalCapacity = positive(config?.perPersonQueueLimit, 10);
  db.exec(`CREATE TABLE IF NOT EXISTS screenshot_jobs (
    batch_id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    person_id TEXT NOT NULL, binding_id TEXT NOT NULL, created_at INTEGER NOT NULL, available_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','running','failed')), attempts INTEGER NOT NULL DEFAULT 0,
    image_count INTEGER NOT NULL, input_json TEXT NOT NULL, error_code TEXT, expires_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS screenshot_jobs_due ON screenshot_jobs(state,available_at);
  CREATE INDEX IF NOT EXISTS screenshot_jobs_owner ON screenshot_jobs(tenant_key,person_id,customer_id);
  CREATE TABLE IF NOT EXISTS screenshot_job_segments (
    batch_id TEXT NOT NULL REFERENCES screenshot_jobs(batch_id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','running','done')), available_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, result_json TEXT, format_retried INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(batch_id,ordinal)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS screenshot_segments_due ON screenshot_job_segments(state,available_at);`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('screenshot_job_segments') WHERE name='format_retried'").get()) {
    db.exec('ALTER TABLE screenshot_job_segments ADD COLUMN format_retried INTEGER NOT NULL DEFAULT 0');
  }

  const enqueue = db.prepare(`INSERT INTO screenshot_job_segments(batch_id,ordinal,state,available_at,attempts)
    VALUES(?,?,'queued',?,?)`);
  function enqueueSegments(batch, available, attempts = 0) {
    for (const ordinal of batch.segments.keys()) enqueue.run(batch.batchId, ordinal, available, attempts);
  }

  // 单个 Core 持有调度锁。SQLite 保存待办，内存只存正在执行的句柄、轮次和旧页面的同步等待者。
  const active = new Map(), waiters = new Map(), lastTurn = new Map(), saving = new Map();
  let stopped = false, turn = 0, timer;
  // 落盘中的批次也占一个名额，避免两次并发上传在入队前同时通过容量检查。
  const checkCapacity = db.prepare(`SELECT count(*) AS total, sum(person_id=?) AS personal FROM (
    SELECT person_id FROM screenshot_jobs WHERE state!='failed'
    UNION ALL SELECT person_id FROM screenshot_image_index
      WHERE reserved_until IS NOT NULL AND reserved_until<? AND batch_id<>? GROUP BY batch_id)`);
  function checkRoom(personId, batchId) {
    const { total, personal } = checkCapacity.get(personId, Number.MAX_SAFE_INTEGER, batchId);
    if (total >= capacity || personal >= personalCapacity) {
      throw new RequestError(429, '截图识别队列已满，请等部分任务完成后再上传', { code: 'SCREENSHOT_QUEUE_FULL' });
    }
  }

  function settleSave(id, queued) {
    saving.get(id)?.resolve(queued);
    saving.delete(id);
  }

  async function submit({ actor, session, files, customer, background, signal }) {
    const { bindingId, corpId, userId, salesEpoch, credentialEpoch, salesView } = session;
    const grant = { bindingId, corpId, userId, salesEpoch, credentialEpoch, salesView };
    const original = titleFingerprint(customer);
    const autoFile = background && autoScreenshotsEnabled({ config, env, personId: actor.personId });
    const { batch, summary } = await screenshots.prepare({ ...actor, customer, files,
      admit(id) {
        signal.throwIfAborted();
        requireVlm();
        checkRoom(actor.personId, id);
      },
      onReserved(id) { saving.set(id, Promise.withResolvers()); },
      onSaveError(id) { settleSave(id, false); },
    });
    if (!batch) {
      if (summary.status !== 'recognizing') return summary;
      // 等原上传落盘，不等待模型。原请求入队失败时不能给第二个请求虚假的任务编号。
      const id = summary.pendingBatchId;
      const writing = saving.get(id);
      if (writing && !await writing.promise) throw cancelled();
      signal.throwIfAborted();
      assertCanWrite(db, actor, { tenantId: actor.tenantId, corpId: actor.corpId, customerId: customer.id });
      const row = db.prepare(`SELECT state,attempts,available_at,
        json_array_length(input_json,'$.batch.segments') AS total,input_json->'$.batch.risk' AS risk,
        (SELECT count(*) FROM screenshot_job_segments WHERE batch_id=? AND state='done') AS completed
        FROM screenshot_jobs WHERE batch_id=?`).get(id,id);
      if (!row || row.state === 'failed') throw cancelled();
      const phase = row.state === 'queued' && row.attempts > 0 && row.available_at > now() ? 'retrying' : row.state;
      return { ...summary, ...JSON.parse(row.risk ?? '{}'), phase, progress: { total: row.total, completed: row.completed } };
    }
    const { batchId, tenantKey, customerId, at } = batch;
    try {
      immediate(db, () => {
        signal.throwIfAborted();
        assertCanWrite(db, actor, scope(batch));
        checkRoom(actor.personId, batchId);
        const available = now();
        db.prepare(`INSERT INTO screenshot_jobs(batch_id,tenant_key,corp_id,customer_id,person_id,binding_id,
          created_at,available_at,state,image_count,input_json) VALUES(?,?,?,?,?,?,?,?,'queued',?,?)`)
          .run(batchId, tenantKey, batch.corpId, customerId, actor.personId, String(bindingId), at, available,
            batch.hashes.length, JSON.stringify({ batch, original, grant, autoFile }));
        screenshots.index.queued(batch);
        enqueueSegments(batch, available);
      });
    } catch (error) {
      settleSave(batchId, false);
      await screenshots.removeBatch(batch);
      throw error;
    }
    settleSave(batchId, true);
    wake();
    if (background) return { ...summary, status: 'recognizing', phase: 'queued', pendingBatchId: batchId, originalCount: files.length,
      progress: { total: batch.segments.length, completed: 0 }, duplicateImages: batch.duplicateImages };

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

  function abortBatch(id) {
    for (const task of active.values()) if (task.id === id) task.controller.abort();
  }

  async function cancel(id) {
    const row = db.prepare('DELETE FROM screenshot_jobs WHERE batch_id=? RETURNING input_json').get(id);
    if (!row) return;
    abortBatch(id);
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

  const remaining = db.prepare(`SELECT sum(state='running') AS running, count(*) AS n,
    min(available_at) FILTER (WHERE state='queued') AS next FROM screenshot_job_segments
    WHERE batch_id=? AND state!='done'`);
  const requeue = db.prepare("UPDATE screenshot_jobs SET state='queued',available_at=? WHERE batch_id=?");

  // 最后一段落库后由该段的执行者合并。其余段退避时释放批次名额。
  function settleSegment(id, ordinal, result, retryAt, formatRetry = false) {
    return immediate(db, () => {
      if (retryAt != null) {
        db.prepare(`UPDATE screenshot_job_segments SET state='queued',available_at=?,format_retried=max(format_retried,?)
          WHERE batch_id=? AND ordinal=?`).run(retryAt, Number(formatRetry), id, ordinal);
      } else {
        db.prepare("UPDATE screenshot_job_segments SET state='done',result_json=? WHERE batch_id=? AND ordinal=?")
          .run(JSON.stringify(result), id, ordinal);
      }
      const { running, n, next } = remaining.get(id);
      if (n && !running) requeue.run(next, id);
      return !n;
    });
  }

  async function run(job, signal) {
    const { batch_id: id, ordinal, attempt } = job, waiter = waiters.get(id);
    const { batch, original, grant, autoFile } = JSON.parse(job.input_json);
    // 入队时未放行的批次不追补。复读和最终写入分别读取本实例的当前策略。
    const eligible = () => autoFile === true && !waiter && isIntactOriginalBatch(batch) &&
      autoScreenshotsEnabled({ config, env, personId: job.person_id });
    function verify() {
      signal.throwIfAborted();
      const actor = waiter?.actor ?? resolveActor(job.person_id, grant);
      const customer = assertCanWrite(db, actor, scope(batch));
      return { actor, customer };
    }
    try {
      // -1 仅用于停服发生在最后一段落库与写草稿之间的恢复，不再请求模型。
      if (ordinal >= 0) {
        const { slot, part, parts } = batch.segments[ordinal];
        const image = await screenshots.loadSegment(batch, ordinal);
        readSnapshot(storage, verify);
        const metrics = {
          batchId: id, batchStartedAt: batch.at, originalCount: batch.hashes.length, originalBytes: batch.originalBytes,
          segmentCount: batch.segments.length, segmentIndex: ordinal, imageIndex: batch.indices[slot], part, parts,
          attempt, queueMs: Math.max(0, now() - job.available_at),
        };
        const result = await parse(image, signal, metrics);
        readSnapshot(storage, verify);
        // Never infer the missing title of a second image from the first image.
        if (eligible() && result.title && result.messages.length &&
            result.messages.every(row => !row.cut && row.direction !== 'unknown' &&
              (row.confidence == null || row.confidence >= .98) && !/引用消息|聊天记录|转发自|撤回了一条/.test(row.content))) {
          try {
            const second = await parse(image, signal, { ...metrics, independentReview: true });
            result.checked = second.safe && result.title === second.title &&
              JSON.stringify(result.messages) === JSON.stringify(second.messages);
          } catch { result.checked = false; }
          readSnapshot(storage, verify);
        }
        if (!settleSegment(id, ordinal, result)) return;
      }
      readSnapshot(storage, verify);
      const results = db.prepare('SELECT result_json FROM screenshot_job_segments WHERE batch_id=? ORDER BY ordinal')
        .all(id).map(row => JSON.parse(row.result_json));
      // 仅保留拼接后仍有截断标记的行，供电脑端人工核对。上传与确认协议不变。
      const parsed = screenshots.extract(batch, mergeSegments(batch.segments, results), {
        seamsMerged: true, keepCut: env?.DSH_SALES_MATERIAL_REVIEW_UI === '1' });
      let stagedActor;
      const result = await screenshots.stage(batch, parsed, () => {
        const { actor, customer } = verify();
        const claimed = db.prepare("DELETE FROM screenshot_jobs WHERE batch_id=? AND state='running'").run(id);
        if (!claimed.changes) throw cancelled();
        return { actor, customer: reviewScreenshot(db, customer, original, actor) };
      }, actor => { stagedActor = actor; });
      waiter?.resolve(result);
      // 草稿已提交，之后任何失败都不能进入下面的任务清理分支。
      try {
        if (!stagedActor || !eligible() || result.highRisk || result.alreadyUploaded || batch.duplicateImages.length ||
            result.status !== 'pending_confirmation' || results.length !== batch.hashes.length ||
            !results.every(r => r.checked === true && r.title === results[0].title)) return;
        await screenshots.confirm({ ...stagedActor, customerId: batch.customerId, pendingBatchId: id }, true, {
          batch,
          review() {
            if (!eligible()) throw new AutomaticReviewRequired();
            const { actor, customer } = verify();
            return reviewScreenshot(db, customer, original, actor);
          },
        });
      } catch (error) {
        if (!signal.aborted && !(error instanceof AutomaticReviewRequired)) process.emitWarning('截图自动入档未完成，请查看原批次');
      }
    } catch (error) {
      // 放弃、同批永久失败或停服中断，均不能再写回。
      if (signal.aborted) return;
      // 格式错误只给一次额外机会，和网络错误共用三次上限，重启也不重置。
      const formatRetry = error.code === 'AI_OUTPUT_INVALID' && !job.formatRetried;
      if (!waiter && ordinal >= 0 && (error.retryable || formatRetry) && attempt < 3) {
        const delay = Math.max(1000 * 2 ** (attempt - 1), Math.min(300_000, error.retryAfterMs ?? 0));
        settleSegment(id, ordinal, null, now() + delay, formatRetry);
        return;
      }
      if (waiter || [401, 403, 404].includes(error.status) && error.code !== 'MEDIA_NOT_FOUND') {
        db.prepare('DELETE FROM screenshot_jobs WHERE batch_id=?').run(id);
      } else {
        const code = error instanceof RequestError && error.code ? error.code :
          error.status === 422 ? 'AI_OUTPUT_INVALID' : 'VLM_UPSTREAM_ERROR';
        immediate(db, () => {
          db.prepare("UPDATE screenshot_jobs SET state='failed',error_code=?,expires_at=? WHERE batch_id=?")
            .run(code, now() + day, id);
          db.prepare('UPDATE screenshot_job_segments SET result_json=NULL WHERE batch_id=?').run(id);
        });
      }
      abortBatch(id);
      try { await screenshots.removeBatch(batch); }
      finally { waiter?.reject(error); }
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

  const work = db.prepare(`SELECT j.batch_id,j.person_id,j.created_at,j.rowid AS seq,s.ordinal,s.available_at
    FROM screenshot_jobs j JOIN screenshot_job_segments s ON s.batch_id=j.batch_id
    WHERE j.state!='failed' AND s.state='queued'
    UNION ALL
    SELECT batch_id,person_id,created_at,rowid,-1,available_at FROM screenshot_jobs j
    WHERE state='queued' AND NOT EXISTS (
      SELECT 1 FROM screenshot_job_segments s WHERE s.batch_id=j.batch_id AND s.state!='done')
    ORDER BY created_at,seq,ordinal`);
  function claim({ batch_id: id, ordinal, ...row }) {
    return immediate(db, () => {
      const { attempt, formatRetried } = ordinal < 0 ? { attempt: 0 } : db.prepare(`UPDATE screenshot_job_segments
        SET state='running',attempts=attempts+1 WHERE batch_id=? AND ordinal=? AND state='queued'
        RETURNING attempts AS attempt,format_retried AS formatRetried`).get(id, ordinal);
      const { input_json } = db.prepare(`UPDATE screenshot_jobs SET state='running',attempts=max(attempts,?)
        WHERE batch_id=? AND state!='failed' RETURNING input_json`).get(attempt, id);
      return { ...row, batch_id: id, ordinal, attempt, formatRetried, input_json };
    });
  }

  function dispatch() {
    if (stopped || active.size >= calls) return;
    const at = now(), rows = work.all();
    const people = new Map(), batches = new Map();
    function usage(person) {
      if (!people.has(person)) people.set(person, { calls: 0, batches: 0 });
      return people.get(person);
    }
    function account(id, person) {
      const owner = usage(person);
      owner.calls++;
      if (!batches.has(id)) owner.batches++;
      batches.set(id, (batches.get(id) ?? 0) + 1);
    }
    for (const { id, person } of active.values()) account(id, person);

    // 逐段分配，优先在途调用少的销售，同数时轮转。本人多批也按在途数、上传顺序分配。
    const ready = Map.groupBy(rows.filter(row => row.available_at <= at), row => row.batch_id);
    const rank = id => lastTurn.get(id) ?? 0;
    while (active.size < calls && ready.size) {
      const candidates = [...ready.values()].map(group => group[0]).filter(row => {
        const owner = usage(row.person_id);
        return owner.calls < personalCalls && (batches.has(row.batch_id) ||
          batches.size < concurrency && owner.batches < perPerson);
      });
      if (!candidates.length) break;
      candidates.sort((a, b) => usage(a.person_id).calls - usage(b.person_id).calls ||
        rank(a.person_id) - rank(b.person_id) ||
        (batches.get(a.batch_id) ?? 0) - (batches.get(b.batch_id) ?? 0));
      const job = claim(candidates[0]);
      const { batch_id: id, person_id: person, ordinal } = job;
      ready.get(id).shift();
      if (!ready.get(id).length) ready.delete(id);
      lastTurn.set(person, ++turn);
      account(id, person);
      const controller = new AbortController(), key = id + ':' + ordinal;
      const promise = Promise.resolve().then(() => run(job, controller.signal)).catch(error => {
        warn();
        waiters.get(id)?.reject(error);
      }).finally(() => { active.delete(key); wake(); });
      active.set(key, { id, controller, person, promise });
    }
    const next = Math.min(...rows.filter(row => row.available_at > at).map(row => row.available_at));
    if (Number.isFinite(next)) wake(Math.min(next - at, 300_000));
    if (!rows.length && !active.size) lastTurn.clear();
  }

  // 只取回执摘要。原批次仍在时也必须以同作用域的确认记录为准，撤销后不能重放成功。
  function terminal(batchId, tenant, corpId, customerId, person, binding, at) {
    const base = { pendingBatchId: batchId, customerId };
    const args = [batchId, tenant, corpId, customerId, person, binding];
    const pending = db.prepare(`SELECT confirmed_at, discarding_at, expires_at,
      CASE WHEN confirmed_at IS NOT NULL THEN payload_json->'$.receipt' END AS receipt
      FROM pending_screenshot_batches WHERE batch_id=? AND tenant_key=? AND corp_id=?
      AND customer_id=? AND person_id=? AND binding_id=?`).get(...args);
    if (pending && pending.confirmed_at == null) {
      if (pending.discarding_at != null) return { ...base, status: 'discarded' };
      return { ...base, status: pending.expires_at <= at ? 'expired' : 'missing' };
    }
    const confirmed = db.prepare(`SELECT committed_at, revoked_at FROM confirmed_screenshot_batches
      WHERE batch_id=? AND tenant_id=? AND corp_id=? AND customer_id=? AND person_id=? AND binding_id=?`).get(...args);
    if (!confirmed && !pending) return { ...base, status: 'missing' };
    if (!confirmed || confirmed.revoked_at != null) return { ...base, status: 'revoked' };
    const receipt = JSON.parse(pending?.receipt ?? 'null');
    return { ...base, status: 'committed', filing: receipt?.filing || 'manual',
      insertedCount: receipt?.insertedCount ?? 0, dedupedCount: receipt?.dedupedCount ?? receipt?.dedupSkippedCount ?? 0,
      customerVersion: receipt?.customerVersion ?? null, committedAt: iso(pending?.confirmed_at ?? confirmed.committed_at) };
  }

  function list(identity, customerId, signOriginals, { batchId, corpId } = {}) {
    const tenant = identity.workspaceTenant(), person = identity.person.id;
    const binding = String(identity.session.bindingId);
    const at = now();
    const { access } = identity.customerAccess.snapshot(identity);
    const detail = customerId !== undefined;
    const filter = 'tenant_key=? AND person_id=?' + (detail ? ' AND customer_id=? AND binding_id=?' : '');
    const args = detail ? [tenant, person, customerId, binding] : [tenant, person];
    const jobs = db.prepare(`SELECT batch_id,corp_id,customer_id,binding_id,created_at,state,attempts,error_code,
      coalesce(json_array_length(input_json,'$.batch.originalSlots'), image_count + coalesce(json_array_length(input_json,'$.batch.duplicateImages'),0)) AS original_count,
      coalesce(json_array_length(input_json,'$.batch.segments'),image_count) AS total,
      (SELECT count(*) FROM screenshot_job_segments s WHERE s.batch_id=j.batch_id AND s.state='done') AS completed,
      json_object('risk',input_json->'$.batch.risk') AS upload_json,
      expires_at,available_at FROM screenshot_jobs j WHERE ${filter} AND
      (state!='failed' OR (? AND expires_at>?))`).all(...args, Number(detail), at);
    const drafts = db.prepare(`SELECT batch_id,corp_id,customer_id,binding_id,created_at,expires_at,
      json_array_length(media_refs_json) AS file_count,
      coalesce(json_array_length(upload_json,'$.originalSlots'), json_array_length(media_refs_json) + coalesce(json_array_length(upload_json,'$.duplicateImages'),0)) AS original_count,
      coalesce(upload_json->>'$.uploadedAt',created_at) AS uploaded_at,
      coalesce(upload_json->>'$.segmentCount',json_array_length(media_refs_json)) AS total,
      mismatch_reason,upload_json ${detail ? ',customer_name,partner_title,payload_json' : ''}
      FROM pending_screenshot_batches WHERE ${filter} AND confirmed_at IS NULL AND discarding_at IS NULL
      AND expires_at>?`).all(...args, at);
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
      const item = { ...restoreScreenshotRisk(row), pendingBatchId: row.batch_id, customerId: id, customerName: lead.name,
        originalCount: row.original_count, sameBinding: row.binding_id === binding, uploadedAt: iso(row.uploaded_at ?? row.created_at),
        progress: { total: row.total, completed: row.completed ?? row.total } };
      if (!row.state) {
        Object.assign(item, { status: 'pending_confirmation', expiresAt: iso(row.expires_at) },
          detail && restoreScreenshotDraft(row, { includeCut: env?.DSH_SALES_MATERIAL_REVIEW_UI === '1' &&
            identity.session.origin === 'pc' && ['sales_pc', 'sales_wecom'].includes(identity.session.sessionKind) }));
        if (detail && signOriginals) {
          item.originalUrls = signOriginals(lead, identity, row);
          item.originalCount = item.originalUrls.length;
        }
      } else if (row.state === 'failed') {
        Object.assign(item, { status: 'failed', code: row.error_code, expiresAt: iso(row.expires_at), attempts: row.attempts });
      } else {
        const retry = row.state === 'queued' && row.attempts > 0 && row.available_at > at;
        Object.assign(item, { status: 'recognizing', phase: retry ? 'retrying' : row.state, attempts: row.attempts,
          ...(retry && { retryAt: iso(row.available_at) }) });
      }
      items.push(item);
    }
    const result = { items: items.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)) };
    if (uploadFeedback && !detail) result.uploadFeedback = true;
    if (uploadFeedback && detail && batchId && !items.some(item => item.pendingBatchId === batchId)) {
      if (!bindings.has(binding) || identity.session.corpId !== corpId)
        throw new RequestError(403, '请使用已绑定企微的销售会话', { code: 'MOBILE_SCOPE_FORBIDDEN' });
      result.terminal = terminal(batchId, tenant, corpId, customerId, person, binding, at);
    }
    return result;
  }

  return { submit, discard, list,
    start() {
      stopped = false;
      // Core 在启动前已取得独占调度锁，不必等待租约过期。未结算的尝试不消耗重试次数。
      immediate(db, () => {
        screenshots.index.recoverJobs();
        db.exec("UPDATE screenshot_job_segments SET state='queued',attempts=max(0,attempts-1) WHERE state='running'");
        for (const job of db.prepare("SELECT * FROM screenshot_jobs WHERE state!='failed'").all()) {
          const input = JSON.parse(job.input_json);
          if (!input.batch.segments) {
            // 一期遗留的批任务，按去重后的原图补建段。保留已发生的退避。
            input.batch.segments = input.batch.hashes.map((_, slot) => ({ slot, part: 0, parts: 1 }));
            const attempts = Math.max(0, job.attempts - Number(job.state === 'running'));
            enqueueSegments(input.batch, job.available_at, attempts);
            db.prepare('UPDATE screenshot_jobs SET input_json=? WHERE batch_id=?').run(JSON.stringify(input), job.batch_id);
          }
          const id = job.batch_id;
          const { attempts } = db.prepare('SELECT max(attempts) AS attempts FROM screenshot_job_segments WHERE batch_id=?').get(id);
          db.prepare('UPDATE screenshot_jobs SET attempts=? WHERE batch_id=?').run(attempts, id);
          requeue.run(remaining.get(id).next ?? now(), id);
        }
      });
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
