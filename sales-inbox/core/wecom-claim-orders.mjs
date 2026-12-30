import { createHash, randomUUID } from 'node:crypto';
import { validWeComId } from '../customer-keys.mjs';
import { receptionProtectedTenant } from '../single-reception.mjs';
import { claimEvidence, ClaimEvidenceUnavailable } from '../modules/intake-master/claim-evidence.mjs';
import { verifyClaimDetails } from '../modules/intake-master/claim-details.mjs';
import { collectClaimCandidates, validateClaimAuthority, commitClaimBatch, reservation } from './wecom-claim-scope.mjs';
import { RequestError } from './request-error.mjs';

const namespace = 'wecom-claim-orders';
const open = o => ['preparing','authorized','bound_pending','retryable'].includes(o.status);
const executable = o => ['bound_pending','retryable'].includes(o.status);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = () => new RequestError(409,'授权或客户范围已变化，请刷新后重新核对');
const denied = () => new RequestError(403,'请核对当前销售岗位、公司和任期');
const unavailable = () => new ClaimEvidenceUnavailable(409,'接待证据暂不可用，可先普通绑定，存量稍后核对');
const permits = new WeakMap();

// Only the exact object made inside transaction one can consume a reservation.
// No serializable property of the profile or the bind options grants this right.
export function assertBindingAvailable(db, employeeId, identity, at) {
  const lock = reservation(db,identity.corpId,identity.userId,at);
  if (!lock) return;
  const permit = permits.get(identity);
  if (permit?.id !== lock.key || permit.employeeId !== employeeId)
    throw new RequestError(409,'该工作号已有预授权，请由指定员工从领号入口扫码');
}

export function supersedeClaims(storage, at, matches) {
  const orders = storage.doc(namespace);
  const rows = storage.read(db => db.prepare(`SELECT body FROM documents WHERE namespace=?
    AND body->>'$.status' IN ('preparing','authorized','bound_pending','retryable')`).all(namespace));
  for (const row of rows) {
    const order = JSON.parse(row.body);
    if (matches(order)) orders.set(order.id,{...order,version:order.version+1,status:'superseded',updatedAt:at});
  }
}

function bindingVersion(db, order, omit = 0) {
  return digest(db.prepare(`SELECT id,employee_id,bound_at,unbound_at,status,binding_status FROM employee_wecom_accounts
    WHERE corp_id=? AND user_id=? AND id<>? ORDER BY id`).all(order.corpId,order.userId,omit));
}

function policyVersion(db, order, office, actor, employee) {
  const {tenantKey,employeeId,authorizedBy} = order;
  const policies = db.prepare(`SELECT namespace,key,version FROM documents
    WHERE (namespace='office-sales-departments' AND key=?) OR
      (namespace IN ('office-sales-grants','office-sales-exceptions','office-sales-managers','office-sales-department-sources')
        AND key IN (?,?)) ORDER BY namespace,key`).all(tenantKey,employeeId,authorizedBy);
  return digest([policies,office.salesGovernance,office.employeeRoles?.[employeeId],office.employeeRoles?.[authorizedBy],
    office.feishuRoles?.[tenantKey]?.[actor.feishu_user_id],office.feishuRoles?.[tenantKey]?.[employee.feishu_user_id],
    db.prepare('SELECT * FROM people_access WHERE person_id IN (?,?) ORDER BY person_id').all(employeeId,authorizedBy)]);
}

function scopeVersions(db, customers) {
  const ids = JSON.stringify(customers.map(c => c.customerId));
  const archives = db.prepare(`SELECT key,version FROM documents WHERE namespace='customer-followup-bindings'
    AND substr(key,1,instr(key,'|')-1) IN (SELECT value FROM json_each(?)) ORDER BY key`).all(ids);
  const plans = db.prepare(`SELECT namespace,key,version FROM documents WHERE
    (namespace='a-followup-plans-v1' AND json_valid(key) AND key->>'$[2]' IN (SELECT value FROM json_each(?))) OR
    (namespace IN ('customer-followup','customer-followup-create-claims') AND key IN (SELECT value FROM json_each(?))) OR
    (namespace='customer-followup-tasks' AND body->>'$.customerId' IN (SELECT value FROM json_each(?)))
    ORDER BY namespace,key`).all(ids,ids,ids);
  const jobs = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_dossier_jobs'").get() ?
    db.prepare('SELECT lead,generation FROM customer_dossier_jobs WHERE lead IN (SELECT value FROM json_each(?)) ORDER BY lead').all(ids) : [];
  return { archiveVersion:digest([archives,jobs]), planVersion:digest(plans), archives:archives.length, plans:plans.length };
}

function summary(o) {
  const { id, version, status, userId, employeeId, name, eligible, excluded, breakdown, archives, plans,
    expiresAt, authorizedAt, receipt } = o;
  return { id, version, status, userId, employeeId, name, eligible, excluded, breakdown, archives, plans,
    expiresAt, authorizedAt, receipt, bound:Boolean(o.bindingId), replaced:Boolean(o.replacedBy) };
}

export function createClaimOrders({storage, accounts, tenant, corp, office = {}, salesRole, audit, readSyncConfig,
  fetchImpl, now = Date.now, env = process.env}) {
  const {directory,claimDatabase} = accounts;
  const orders = storage.doc(namespace);
  const write = fn => storage.transaction(() => storage.read(fn));
  const enabled = () => env.DSH_SALES_WECOM_PREAUTHORIZED_CLAIM === '1';
  const available = () => enabled() && !office.singleReception?.guardOnly && !receptionProtectedTenant(office,tenant());
  function guard() {
    if (!enabled()) throw new RequestError(404,'工作号预授权未开启');
    if (!available() || !tenant() || !corp()) throw new RequestError(409,'当前公司接待策略或配置不允许预授权');
  }
  function get(id) {
    const o = typeof id === 'string' && orders.get(id);
    if (!o || o.tenantKey !== tenant() || o.corpId !== corp()) throw new RequestError(404,'找不到本公司的授权单');
    return o;
  }
  // Every transition runs under BEGIN IMMEDIATE. Re-read after every await.
  function transition(db, o, status, patch = {}, actor = o.authorizedBy) {
    if (get(o.id).version !== o.version || !open(o)) throw conflict();
    const next = {...o,...patch,status,version:o.version+1,updatedAt:now()};
    orders.set(o.id,next);
    audit(db,o.employeeId,actor,'wecom-claim-'+status,new Date(now()).toISOString(),
      {orderId:o.id,userId:o.userId,corpId:o.corpId,version:next.version,bindingId:next.bindingId,eligible:o.eligible});
    return next;
  }
  function current(ref) {
    const o = get(ref.id);
    if (o.status !== 'completed' && o.version !== ref.version) throw conflict();
    return o;
  }
  function person(id, admin = false) {
    const p = typeof id === 'string' && directory.get(id);
    if (!p || p.feishu_tenant !== tenant() || p.status !== 'active' || p.sales_removed ||
        !salesRole(p) || (admin && salesRole(p) !== 'admin')) throw denied();
    return p;
  }
  function validate(db, o) {
    guard();
    if (o.corpId !== corp() || o.tenantKey !== tenant()) throw denied();
    const actor = person(o.authorizedBy,true), employee = person(o.employeeId);
    if (actor.sales_epoch !== o.authorizerEpoch || employee.sales_epoch !== o.employeeEpoch) throw denied();
    const ctx = {storage,office,tenant:o.tenantKey,corpId:o.corpId,userId:o.userId,employee,actor,now,
      isSalesAdmin:p=>salesRole(p)==='admin',canReceive:salesRole};
    const authority = validateClaimAuthority(db,ctx,o);
    if (o.queueOwnerKey && o.queueOwnerKey !== authority.slot.owner_key) throw conflict();
    return {ctx,authority};
  }
  function local(db, o, verified) {
    const {ctx,authority} = validate(db,o);
    const frozen = o.customers && new Set(o.customers.map(c=>c.customerId));
    const {eligible,excluded,candidates} = collectClaimCandidates(db,ctx,authority,frozen);
    const pending = new Map(), snapshot = {};
    const proof = claimEvidence(claimDatabase,o.corpId,o.userId,now(),{pending,verified,snapshot,expectedEpoch:o.sourceInstanceEpoch});
    const allowed = new Set(eligible.map(r=>r.body.wecom.externalId));
    for (const id of pending.keys()) if (!allowed.has(id)) pending.delete(id);
    const rows = eligible.filter(r=>proof.has(r.body.wecom.externalId));
    const customers = rows.map(({body,version})=>({customerId:body.id,customerVersion:version,
      ...snapshot.relations.get(body.wecom.externalId)})).sort((a,b)=>a.customerId.localeCompare(b.customerId));
    const versions = scopeVersions(db,customers);
    const slot = authority.slot;
    const fixed = {customers,sourceInstanceEpoch:snapshot.epoch,queueOwnerKey:slot.owner_key,
      ...versions, policyVersion:policyVersion(db,o,office,ctx.actor,ctx.employee),bindingVersion:bindingVersion(db,o,o.createdBindingId || 0)};
    const scopeDigest = digest([o.tenantKey,o.corpId,o.userId,o.employeeId,o.employeeEpoch,o.authorizedBy,o.authorizerEpoch,fixed]);
    return {ctx,slot,rows,proof,pending,snapshot,eligible,scope:{...fixed,scopeDigest,name:slot.name,
      eligible:rows.length,excluded:candidates.length-rows.length,breakdown:{...excluded,evidence:eligible.length-rows.length}}};
  }

  async function checkDetails(o, signal) {
    const {pending,snapshot,eligible} = storage.read(db=>local(db,o));
    const expected = new Map(o.customers?.map(c=>[c.customerId,c.evidenceFingerprint]));
    if (o.customers && (snapshot.epoch !== o.sourceInstanceEpoch || eligible.length !== o.customers.length ||
        eligible.some(({body}) => snapshot.relations.get(body.wecom.externalId)?.evidenceFingerprint !==
          expected.get(body.id)))) throw conflict();
    const config = pending.size && readSyncConfig?.();
    const checkedAt = now();
    let verified;
    if (pending.size) {
      try {
        verified = await verifyClaimDetails(pending,o.corpId,o.userId,config,fetchImpl,signal,{requireComplete:Boolean(o.customers)});
      } catch { throw unavailable(); }
    }
    return db => {
      if (verified && (now()-checkedAt >= 300000 || readSyncConfig()?.secret !== config.secret ||
          readSyncConfig()?.corpId !== config.corpId)) throw unavailable();
      const result = local(db,o,verified);
      if (result.pending.size && !verified) throw unavailable();
      return {...result,verified};
    };
  }

  async function prepare(actorId, input, check, signal) {
    guard();
    check();
    const actor = person(actorId,true);
    const prior = input.id && current(input);
    if (prior && (prior.status !== 'stale' || prior.replacedBy)) throw conflict();
    const employee = person(prior ? prior.employeeId : input.employeeId);
    const userId = prior ? prior.userId : input.userId;
    if (!validWeComId(userId)) throw new RequestError(400,'请选择工作号');
    const o = {id:randomUUID(),version:1,tenantKey:tenant(),corpId:corp(),userId,employeeId:employee.id,
      employeeEpoch:employee.sales_epoch,authorizedBy:actor.id,authorizerEpoch:actor.sales_epoch,
      status:'preparing',authorizedAt:null,bindingId:prior?.bindingId ?? null,previousOrderId:prior?.id};
    let finish;
    try { finish = await checkDetails(o,signal); }
    catch (error) { if (error instanceof ClaimEvidenceUnavailable) throw unavailable(); throw error; }
    return write(db=>{
      check();
      const {scope} = finish(db);
      if (!scope.eligible) return {...summary(scope),status:'empty'};
      const prepared = {...o,...scope,updatedAt:now(),expiresAt:now()+300000};
      orders.set(o.id,prepared);
      return summary(prepared);
    });
  }

  async function authorize(actorId, ref, check, signal) {
    guard();
    check();
    const o = current(ref);
    if (o.authorizedBy !== actorId || o.status !== 'preparing' || now() >= o.expiresAt) throw conflict();
    const finish = await checkDetails(o,signal);
    const result = write(db=>{
      check();
      const {scope} = finish(db);
      if (scope.scopeDigest !== o.scopeDigest || now() >= o.expiresAt) throw conflict();
      if (o.previousOrderId) {
        const prior = get(o.previousOrderId);
        if (prior.status !== 'stale' || prior.replacedBy || prior.bindingId !== o.bindingId) throw conflict();
        orders.set(prior.id,{...prior,version:prior.version+1,replacedBy:o.id,updatedAt:now()});
      }
      const authorizedAt = now();
      const next = transition(db,o,'authorized',{authorizedAt,expiresAt:authorizedAt+1800000});
      return next.bindingId ? transition(db,next,'bound_pending') : next;
    });
    return result.bindingId ? execute(result,check,signal) : summary(result);
  }

  // Late scan attempts retire the reservation durably, even though the scan is rejected.
  function expireBeforeScan(ref) {
    const o = current(ref);
    if (o.status !== 'authorized' || now() < o.expiresAt) return;
    write(db=>transition(db,o,'expired'));
    throw conflict();
  }

  function scanOrder(session, ref) {
    guard();
    const employeeId = accounts.currentSalesSession(session);
    const o = current(ref);
    if (session.method !== 'feishu' || session.identity?.tenantKey !== o.tenantKey ||
        employeeId !== o.employeeId || !accounts.activeTeamLogin(employeeId,session.key)) throw denied();
    if (o.status !== 'authorized' || now() >= o.expiresAt || o.bindingId) throw conflict();
    return o;
  }
  function start(session, ref) {
    guard();
    expireBeforeScan(ref);
    const o = scanOrder(session,ref);
    storage.read(db=>validate(db,o));
    return {id:o.id,version:o.version,corpId:o.corpId,userId:o.userId};
  }

  function bind(session, ref, profile) {
    if (profile.corpId !== ref.corpId || profile.userId !== ref.userId)
      throw new RequestError(409,'扫码账号与指定工作号不一致，请切换后重试');
    guard();
    expireBeforeScan(ref);
    return write(db=>{
      const o = scanOrder(session,ref);
      if (o.corpId !== profile.corpId || o.userId !== profile.userId) throw conflict();
      const {ctx} = validate(db,o);
      if (bindingVersion(db,o) !== o.bindingVersion || policyVersion(db,o,office,ctx.actor,ctx.employee) !== o.policyVersion) throw conflict();
      const identity = {...profile};
      permits.set(identity,o);
      try { directory.bind(o.employeeId,identity); }
      finally { permits.delete(identity); }
      const binding = activeBinding(db,o);
      if (!binding || binding.employee_id !== o.employeeId || now() >= o.expiresAt) throw conflict();
      storage.doc('wecom-binding-origins').set(String(binding.id),{kind:'account-inventory-claim',orderId:o.id});
      return summary(transition(db,o,'bound_pending',{bindingId:binding.id,createdBindingId:binding.id,
        boundAt:binding.bound_at},o.employeeId));
    });
  }

  function activeBinding(db,o) {
    return db.prepare(`SELECT id,employee_id,bound_at FROM employee_wecom_accounts
      WHERE corp_id=? AND user_id=? AND status='active' AND binding_status='verified'`).get(o.corpId,o.userId);
  }

  function stopReason(db,o) {
    if (now() >= o.expiresAt) return 'expired';
    const binding = activeBinding(db,o);
    if (binding?.id !== o.bindingId || binding.employee_id !== o.employeeId ||
        (o.boundAt && o.boundAt !== binding.bound_at)) return 'superseded';
    try {
      if (person(o.employeeId).sales_epoch !== o.employeeEpoch ||
          person(o.authorizedBy,true).sales_epoch !== o.authorizerEpoch) return 'superseded';
    } catch (e) { if (e instanceof RequestError) return 'superseded'; throw e; }
  }

  async function execute(ref,check = () => {},signal) {
    guard();
    check();
    const o = current(ref);
    if (o.status === 'completed') return summary(o);
    if (!executable(o)) throw conflict();
    let finish, failure;
    failure = storage.read(db=>stopReason(db,o));
    if (!failure) {
      try { finish = await checkDetails(o,signal); }
      catch (error) {
        if (!(error instanceof RequestError)) throw error;
        failure = error instanceof ClaimEvidenceUnavailable ? 'retryable' : 'stale';
      }
    }
    function finalize(db, failed) {
      guard();
      check();
      const latest = get(o.id);
      if (latest.version !== o.version) return summary(latest);
      const reason = stopReason(db,latest) || failed;
      if (reason) return summary(transition(db,latest,reason));
      const {ctx,slot,rows,proof,scope,verified} = finish(db);
      if (!rows.length || scope.scopeDigest !== o.scopeDigest) return summary(transition(db,o,'stale'));
      const result = commitClaimBatch(db,{storage,rows,employee:ctx.employee,actor:ctx.actor,slot,now,
        reason:'预授权工作号存量认领',claimDatabase,until:o.expiresAt,verified,proof,
        handoffKind:'account-inventory-claim',audit,excluded:o.excluded,orderId:o.id,expectedEpoch:o.sourceInstanceEpoch});
      guard();
      const receipt = {...result,orderId:o.id,bindingId:o.bindingId,completedAt:now()};
      storage.doc('wecom-claim-receipts').set(o.id,receipt);
      return summary(transition(db,o,'completed',{receipt}));
    }
    try { return write(db=>finalize(db,failure)); }
    catch (error) {
      // A last-moment evidence failure must roll back ALL handoffs before saving the outcome.
      if (!(error instanceof RequestError) || error.status !== 409) throw error;
      return write(db=>finalize(db,error instanceof ClaimEvidenceUnavailable ? 'retryable' : 'stale'));
    }
  }

  function cancel(actorId,ref) {
    guard();
    person(actorId,true);
    return write(db=>{
      const o = current(ref);
      if (!open(o)) throw conflict();
      return summary(transition(db,o,now() >= o.expiresAt ? 'expired' : 'cancelled',{},actorId));
    });
  }
  function list(employeeId) {
    guard();
    const rows = storage.read(db=>db.prepare(`SELECT body FROM documents WHERE namespace=?
      AND body->>'$.tenantKey'=? AND body->>'$.corpId'=? AND body->>'$.status'<>'preparing'
      AND (? IS NULL OR body->>'$.employeeId'=?) ORDER BY rowid DESC`)
      .all(namespace,tenant(),corp(),employeeId??null,employeeId??null));
    const employeeEpoch = employeeId && directory.get(employeeId)?.sales_epoch;
    const seen = new Set();
    return rows.flatMap(({body})=>{
      const o = JSON.parse(body);
      if (open(o) && now() >= o.expiresAt) o.status = 'expired';
      if (!employeeId) return [summary(o)];
      if (!['authorized','bound_pending','retryable','stale','completed'].includes(o.status) ||
          o.replacedBy || seen.has(o.userId) || o.employeeEpoch !== employeeEpoch ||
          (o.bindingId && storage.read(db=>activeBinding(db,o))?.id !== o.bindingId)) return [];
      seen.add(o.userId);
      const {id,version,userId,name,status,eligible,expiresAt} = o;
      return [{id,version,userId,name,status,eligible,expiresAt,transferred:o.receipt?.transferred}];
    });
  }
  return {enabled,available,prepare,authorize,start,bind,execute,cancel,list};
}
