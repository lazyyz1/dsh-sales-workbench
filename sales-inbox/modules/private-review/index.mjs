import { computeDepsDigest, playbookLinksCurrent } from '../playbook/recall.mjs';
import { randomUUID } from 'node:crypto';
import { immediate } from '../../store/schema.mjs';
import { privateReviewEnabled, privateReviewWindows, reviewPlaybookEnabled } from '../merge/auto-filing-policy.mjs';
import { readOvernight } from './overnight-card.mjs';
import { tacticLinksCurrent } from '../tactics/index.mjs';
import { createReviewAccess } from './access.mjs';
import { currentMaterials, digest, materialSources, reviewKey } from './materials.mjs';

const live = "status IN ('queued','running','ready','insufficient')";
const kinds = new Map([['paste','paste_note'],['screenshot','screenshot_batch'],
  ['recording','recording'],['markdown','markdown']]);

function retire(db,id,now,reason,expectedKey = null) {
  db.prepare(`UPDATE sales_private_reviews SET status=?,lease=NULL,lease_expires_at=NULL,
    payload_json=NULL,invalidated_reason=?,invalidated_at=?,updated_at=? WHERE id=? AND ${live}
    AND (? IS NULL OR idempotency_key=?)`)
    .run(reason === 'superseded' ? 'stale' : 'invalidated',reason,now,now,id,expectedKey,expectedKey);
  return false;
}

function enqueue(db, trigger, access, env, now) {
  const { lead, fields } = access.forTrigger(db,trigger);
  const sources = materialSources(db,fields,lead);
  if (!sources.some(([kind,id]) => kind === kinds.get(trigger.kind) && id === trigger.sourceId)) return null;
  const material_version_hash = digest(sources);
  const key = reviewKey({ ...fields, material_version_hash });
  const prior = db.prepare(`SELECT id,status FROM sales_private_reviews WHERE idempotency_key=?`).get(key);
  if (prior) return ['queued','running','ready','insufficient'].includes(prior.status) ? prior.id : null;

  const { debounceMs, mergeWindowMs } = privateReviewWindows(env);
  const previous = db.prepare(`SELECT * FROM sales_private_reviews WHERE tenant_key=? AND corp_id=?
    AND customer_id=? AND owner_person_id=? AND purchase_id=? AND ${live}`)
    .all(fields.tenant_key,fields.corp_id,fields.customer_id,fields.owner_person_id,fields.purchase_id);
  const merge = previous.find(row => row.status === 'queued' && !row.attempts &&
    now <= row.window_start_at + mergeWindowMs && Object.keys(fields).every(k => row[k] === fields[k]));
  for (const row of previous) if (row !== merge) retire(db,row.id,now,'superseded');
  const id = merge?.id ?? randomUUID();
  const start = merge?.window_start_at ?? now;
  const changes = { material_version_hash, idempotency_key:key, trigger_kind:trigger.kind,
    trigger_source_id:trigger.sourceId, trigger_at:now, due_at:Math.min(now + debounceMs,start + mergeWindowMs), updated_at:now };
  if (merge) {
    db.prepare(`UPDATE sales_private_reviews SET ${Object.keys(changes).map(k => k+'=?')} WHERE id=? AND status='queued'`)
      .run(...Object.values(changes),id);
    db.prepare('DELETE FROM sales_private_review_sources WHERE review_id=?').run(id);
  } else {
    const row = { id,...fields,...changes,status:'queued',window_start_at:start,created_at:now };
    db.prepare(`INSERT INTO sales_private_reviews (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`)
      .run(...Object.values(row));
  }
  const insert = db.prepare(`INSERT INTO sales_private_review_sources
    (review_id,tenant_key,corp_id,customer_id,source_kind,source_id,source_version,occurred_at,uploaded_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const source of sources) insert.run(id,fields.tenant_key,fields.corp_id,fields.customer_id,...source);
  return id;
}

function validReview(db,row,{ fields,lead },sourceEnv,clock) {
  if (!Object.keys(fields).every(k => fields[k] === row[k]) || reviewKey(row) !== row.idempotency_key ||
      !currentMaterials(db,row,lead)) return false;
  // Shared by desktop detail and overnight reuse. Never look up cases in the original mode.
  const pb=row.rule_version.includes(':playbook-v1'), legacy=row.rule_version.includes(':tactics');
  if ((!legacy && !pb) || !['ready','insufficient'].includes(row.status)) return true;
  if (pb && !reviewPlaybookEnabled(sourceEnv,row.owner_person_id)) return false;
  const tacticLinks=db.prepare(`SELECT tenant_key,case_id caseId,tactic_id tacticId,case_version version
    FROM sales_private_review_tactics WHERE review_id=?`).all(row.id);
  if (tacticLinks.length && (!legacy || tacticLinks.some(link=>link.tenant_key!==row.tenant_key) ||
      !tacticLinksCurrent(db,row.tenant_key,tacticLinks))) return false;
  if (!pb) return true;
  const proof=db.prepare('SELECT * FROM sales_private_review_dep_proofs WHERE review_id=? AND tenant_key=?')
    .get(row.id,row.tenant_key);
  if (!proof || proof.expected_tactic_count!==tacticLinks.length) return false;
  const playbookLinks=db.prepare(`SELECT tenant_key,template_id templateId,content_version contentVersion,
    policy_version policyVersion FROM sales_private_review_playbooks WHERE review_id=?`).all(row.id);
  return proof.expected_playbook_count===playbookLinks.length &&
    proof.deps_digest===computeDepsDigest({tacticLinks,playbookLinks}) &&
    playbookLinksCurrent(db,row.tenant_key,playbookLinks,{now:clock()});
}

export function createPrivateReviews(options) {
  const { storage, sourceEnv, now:clock = Date.now, logger = console } = options;
  const access = createReviewAccess(options);
  const valid=(db,row,current)=>validReview(db,row,current,sourceEnv,clock);
  const write = fn => storage.transaction(() => storage.read(fn));
  function snapshot(read) {
    return storage.read(db => {
      const run = () => storage.runOn(db,() => read(db));
      if (db.isTransaction) return run();
      db.exec('BEGIN');
      try { return run(); } finally { db.exec('END'); }
    });
  }

  function readClaim(row, project) {
    return snapshot(db => {
      const claimed = db.prepare(`SELECT * FROM sales_private_reviews WHERE id=? AND status='running'
        AND lease=? AND lease_expires_at>? AND idempotency_key=?`).get(row.id,row.lease,clock(),row.idempotency_key);
      if (!claimed) return null;
      const current = access.forCommit(db,claimed);
      return valid(db,claimed,current) ? project(db,current) : null;
    });
  }

  function discardClaim(row) {
    return write(db => {
      if (db.prepare("SELECT 1 FROM sales_private_reviews WHERE id=? AND status='running' AND lease=?")
          .get(row.id,row.lease)) retire(db,row.id,clock(),'access_changed',row.idempotency_key);
    });
  }

  function enqueuePrivateReview(db,trigger) {
    // Restore the old queue item and its dependencies together on any partial failure.
    function save() {
      db.exec('SAVEPOINT enqueue_private_review');
      try {
        return storage.runOn(db,() => enqueue(db,trigger,access,sourceEnv,clock()));
      } catch (error) {
        db.exec('ROLLBACK TO enqueue_private_review');
        throw error;
      } finally {
        db.exec('RELEASE enqueue_private_review');
      }
    }
    try {
      if (!privateReviewEnabled(sourceEnv,trigger.ownerId)) return null;
      return db.isTransaction ? save() : immediate(db,save);
    } catch (error) {
      try { logger.warn?.('[sales-inbox] 私人复盘未入队',error.code ?? error.name); } catch { /* log only */ }
      return null;
    }
  }

  function claimDuePrivateReview(now = clock(), { leaseMs = 60000, maxAttempts = 3 } = {}) {
    if (![leaseMs,maxAttempts].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError('无效租约或重试次数');
    const due = "((status='queued' AND due_at<=?) OR (status='running' AND lease_expires_at<=?))";
    // The idle poll need not take SQLite's writer lock. Selection and leasing are repeated atomically below.
    if (!storage.read(db=>db.prepare(`SELECT 1 FROM sales_private_reviews WHERE ${due} LIMIT 1`).get(now,now))) return null;
    return write(db => {
      db.prepare(`UPDATE sales_private_reviews SET status='failed',lease=NULL,lease_expires_at=NULL,
        last_error='attempt_limit',updated_at=? WHERE ${due} AND attempts>=?`).run(now,now,now,maxAttempts);
      const row = db.prepare(`SELECT * FROM sales_private_reviews WHERE ${due} ORDER BY due_at,id LIMIT 1`).get(now,now);
      if (!row) return null;
      if (!privateReviewEnabled(sourceEnv,row.owner_person_id)) {
        retire(db,row.id,now,'disabled');
        return null;
      }
      return db.prepare(`UPDATE sales_private_reviews SET status='running',lease=?,lease_expires_at=?,
        attempts=attempts+1,updated_at=? WHERE id=? RETURNING *`).get(randomUUID(),now+leaseMs,now,row.id);
    });
  }

  // Workers carry only the lease and version. Interactive callers may also require a live desktop login.
  function completePrivateReview({ reviewId,lease,expectedIdempotencyKey,status,payload,verifyLive,now:at,tactics=[],playbooks=[],hasPlaybookMode }) {
    if (!['ready','insufficient'].includes(status)) return false;
    if (!reviewId || !lease || !expectedIdempotencyKey) return false;
    return write(db => {
      const now = at ?? clock();
      const row = db.prepare(`SELECT * FROM sales_private_reviews WHERE id=? AND status='running'
        AND lease=? AND lease_expires_at>? AND idempotency_key=?`).get(reviewId,lease,now,expectedIdempotencyKey);
      if (!row) return false;
      try {
        const current = access.forCommit(db,row);
        if (!valid(db,row,current)) return retire(db,row.id,now,'version_changed');
        if (verifyLive !== undefined) {
          if (typeof verifyLive !== 'function' || verifyLive.constructor?.name === 'AsyncFunction')
            return retire(db,row.id,now,'invalid_session');
          const request = verifyLive(Object.freeze({ ...row }));
          if (typeof request?.then === 'function') {
            Promise.resolve(request).catch(() => {});
            return retire(db,row.id,now,'invalid_session');
          }
          if (!(request instanceof Request)) return retire(db,row.id,now,'invalid_session');
          if (!valid(db,row,access.desktop(db,request,row.customer_id))) return retire(db,row.id,now,'version_changed');
        }
      } catch {
        return retire(db,row.id,now,'access_changed');
      }
      const pb=row.rule_version.includes(':playbook-v1');
      if (tactics.length+playbooks.length>3 || (hasPlaybookMode!==undefined && hasPlaybookMode!==pb) ||
          (pb && !reviewPlaybookEnabled(sourceEnv,row.owner_person_id)) ||
          (playbooks.length && (!pb || !playbookLinksCurrent(db,row.tenant_key,playbooks,{now}))))
        return retire(db,row.id,now,'playbook_changed');
      if (tactics.length && (!row.rule_version.includes(':tactics') ||
          !tacticLinksCurrent(db,row.tenant_key,tactics))) return retire(db,row.id,now,'tactic_changed');
      const json = JSON.stringify(payload ?? null);
      const saved = db.prepare(`UPDATE sales_private_reviews SET status=?,payload_json=?,updated_at=?,last_error=NULL,
        lease=NULL,lease_expires_at=NULL WHERE id=? AND status='running' AND lease=? AND lease_expires_at>?
        AND idempotency_key=?`).run(status,json,now,reviewId,lease,now,expectedIdempotencyKey).changes === 1;
      if (saved && tactics.length) {
        const insert = db.prepare(`INSERT INTO sales_private_review_tactics
          (review_id,tenant_key,case_id,tactic_id,case_version) VALUES (?,?,?,?,?)`);
        for (const link of tactics) insert.run(reviewId,row.tenant_key,link.caseId,link.tacticId,link.version);
      }
      if (saved && pb) {
        const insert=db.prepare(`INSERT INTO sales_private_review_playbooks
          (review_id,tenant_key,template_id,content_version,policy_version) VALUES (?,?,?,?,?)`);
        for (const link of playbooks) insert.run(reviewId,row.tenant_key,link.templateId,link.contentVersion,link.policyVersion);
        db.prepare(`INSERT INTO sales_private_review_dep_proofs
          (review_id,tenant_key,expected_playbook_count,expected_tactic_count,deps_digest,created_at)
          VALUES (?,?,?,?,?,?)`).run(reviewId,row.tenant_key,playbooks.length,tactics.length,
            computeDepsDigest({tacticLinks:tactics,playbookLinks:playbooks}),now);
      }
      return saved;
    });
  }

  function failPrivateReview({ reviewId,lease,error,retryAfterMs = 60000,maxAttempts = 3,now = clock() }) {
    if (!Number.isSafeInteger(retryAfterMs) || retryAfterMs < 0 || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1)
      throw new RangeError('无效退避或重试次数');
    const code = /^[A-Z][A-Z0-9_]{0,63}$/.test(error?.code ?? '') ? error.code : 'worker_error';
    return write(db => db.prepare(`UPDATE sales_private_reviews SET
      status=CASE WHEN attempts>=? THEN 'failed' ELSE 'queued' END, due_at=?,updated_at=?,
      lease=NULL,lease_expires_at=NULL,last_error=? WHERE id=? AND status='running' AND lease=? AND lease_expires_at>?`)
      .run(maxAttempts,now+retryAfterMs,now,code,reviewId,lease,now).changes === 1);
  }

  function readPrivateReview(request,customerId) {
    const none = { schemaVersion:1,status:'none' };
    let stale;
    function read(db) {
      const current = access.desktop(db,request,customerId);
      const { tenant_key,corp_id,owner_person_id } = current.fields;
      const row = db.prepare(`SELECT * FROM sales_private_reviews WHERE tenant_key=? AND corp_id=? AND customer_id=?
        AND owner_person_id=? AND ${live} ORDER BY updated_at DESC,rowid DESC LIMIT 1`)
        .get(tenant_key,corp_id,customerId,owner_person_id);
      const usable = row && valid(db,row,current);
      const result = usable ? { schemaVersion:1,status:row.status,
        ...(['ready','insufficient'].includes(row.status) && { payload:JSON.parse(row.payload_json) }) } : none;
      const latest = access.desktop(db,request,customerId);
      if (row && (!usable || !valid(db,row,latest))) {
        stale = row;
        return none;
      }
      return result;
    }
    const result = snapshot(read);
    // A queued row can absorb new material under the same id after the snapshot ends.
    if (stale && !storage.readOnly)
      write(db => retire(db,stale.id,clock(),'version_changed',stale.idempotency_key));
    return result;
  }

  return { enqueuePrivateReview,claimDuePrivateReview,completePrivateReview,failPrivateReview,readPrivateReview,
    readOvernightCard:request => readOvernight(request,options,{ snapshot,access,valid }),
    readClaim,discardClaim };
}
