import { randomUUID } from 'node:crypto';
import { validWeComId } from '../customer-keys.mjs';
import { followupPool } from '../followup-pool.mjs';
import { receptionProtectedTenant } from '../single-reception.mjs';
import { requireFreeAccount, supersedeReassignments } from '../wecom-takeovers.mjs';
import { accountImpact } from './account-impact.mjs';
import { transferCustomerBatch } from './customer-handoff.mjs';
import { RequestError } from './request-error.mjs';
import { reservation } from './wecom-claim-scope.mjs';

const namespace = 'wecom-seat-reassignments';
const prepareLifetime = 30 * 60_000;
const authorizedLifetime = 24 * 60 * 60_000;
const permits = new WeakMap();
export const seatPermit = identity => permits.get(identity);
const open = o => o.status === 'preparing' || o.status === 'authorized';
const conflict = (message = '工作号或授权范围已变化，请重新预览') => new RequestError(409,message);
const denied = () => new RequestError(403,'请核对本公司在职身份、销售权限及任期');
const invalid = () => new RequestError(400,'请只提交工作号和接手人，或订单编号、版本及确认选项');

function summary(o) {
  const { id,version,status,userId,name,fromEmployeeId,toEmployeeId,expiresAt,clearCustomAlias,receipt } = o;
  return { id,version,status,userId,name,fromEmployeeId,toEmployeeId,expiresAt,clearCustomAlias,receipt,...o.impact };
}

export function createAccountReassignment({ storage,accounts,tenant,corp,office = {},salesRole,audit,
  now = Date.now,env = process.env,pool = followupPool }) {
  const { directory } = accounts;
  const orders = storage.doc(namespace);
  const enabled = () => env.DSH_SALES_WECOM_SEAT_REASSIGN === '1';
  const available = () => enabled() && !!tenant() && !!corp() &&
    !office.singleReception?.guardOnly && !receptionProtectedTenant(office,tenant());
  function guard() {
    if (!enabled()) throw new RequestError(404,'在职换人未开启');
    if (!available()) throw conflict('当前公司接待策略或配置不允许在职换人');
  }
  // Commit stale/expiry before reporting a conflict. Any actual write failure still rolls back everything.
  function write(fn) {
    const result = storage.transaction(() => storage.read(db => fn(db, now())));
    if (result instanceof RequestError) throw result;
    return result;
  }
  function person(id, role = 'sales') {
    const p = typeof id === 'string' && directory.get(id);
    if (!p || p.status !== 'active' || p.feishu_tenant !== tenant() || p.sales_removed ||
        (role === 'admin' ? salesRole(p) !== 'admin' : role === 'sales' && !salesRole(p))) throw denied();
    return p;
  }
  function get(ref) {
    if (!ref || typeof ref.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.version)) throw invalid();
    const o = orders.get(ref.id);
    if (!o || o.tenantKey !== tenant() || o.corpId !== corp()) throw new RequestError(404,'找不到本公司的换人单');
    return o;
  }
  function save(db,o,status,atMs,actor,patch = {}) {
    const next = {...o,...patch,status,version:o.version+1,updatedAt:atMs};
    orders.set(o.id,next);
    audit(db,o.toEmployeeId,actor,'wecom-seat-'+status,new Date(atMs).toISOString(),{
      orderId:o.id,version:next.version,fromEmployeeId:o.fromEmployeeId,corpId:o.corpId,userId:o.userId,
      oldBindingId:o.oldBindingId,clearCustomAlias:o.clearCustomAlias,...patch.receipt });
    return summary(next);
  }
  function authority(db,o,atMs) {
    const actor = person(o.authorizedBy,'admin');
    const from = person(o.fromEmployeeId,'holder'), to = person(o.toEmployeeId);
    if (from.id === to.id || actor.sales_epoch !== o.authorizerEpoch ||
        from.sales_epoch !== o.fromEpoch || to.sales_epoch !== o.toEpoch) throw denied();
    requireFreeAccount(storage,o.corpId,o.userId);
    if (reservation(db,o.corpId,o.userId,atMs,o.id)) throw conflict('该工作号已有待办授权');
    const bindings = db.prepare(`SELECT * FROM employee_wecom_accounts WHERE employee_id=? AND status='active'
      ORDER BY is_primary DESC,id DESC`).all(from.id);
    const old = bindings.find(b => b.id === o.oldBindingId && b.corp_id === o.corpId && b.user_id === o.userId);
    if (old?.binding_status !== 'verified' || old.unbound_at != null || !(Date.parse(old.bound_at) <= atMs)) throw conflict();
    return { actor,from,to,old,bindings };
  }
  function inspect(db,o,atMs) {
    const ctx = authority(db,o,atMs);
    return accountImpact(db,ctx.old,ctx.bindings,o.tenantKey,pool(storage),atMs,'reassign');
  }
  function prepare(actorId,input) {
    return write((db,atMs) => {
      guard();
      const actor = person(actorId,'admin');
      const prior = Object.hasOwn(input,'id') ? get(input) : null;
      if (prior && (prior.status !== 'stale' || prior.version !== input.version)) throw conflict();
      const {userId,toEmployeeId,fromEmployeeId,clearCustomAlias = false} = prior ?? input;
      if (!validWeComId(userId) || typeof toEmployeeId !== 'string' || typeof clearCustomAlias !== 'boolean') throw invalid();
      const binding = db.prepare(`SELECT * FROM employee_wecom_accounts WHERE corp_id=? AND user_id=?
        AND status='active' AND binding_status='verified'`).get(corp(),userId);
      if (!binding || (fromEmployeeId !== undefined && binding.employee_id !== fromEmployeeId) ||
          (prior && prior.oldBindingId !== binding.id)) throw conflict();
      const from = person(binding.employee_id,'holder'), to = person(toEmployeeId);
      if (from.id === to.id) throw conflict('请选择另一位在职销售');
      const o = { id:randomUUID(),version:0,tenantKey:tenant(),corpId:corp(),userId,name:binding.name,
        fromEmployeeId:from.id,toEmployeeId,fromEpoch:from.sales_epoch,toEpoch:to.sales_epoch,
        authorizedBy:actorId,authorizerEpoch:actor.sales_epoch,oldBindingId:binding.id,
        clearCustomAlias,createdAt:atMs,expiresAt:atMs+prepareLifetime };
      const {counts,proof} = inspect(db,o,atMs);
      return save(db,o,'preparing',atMs,actorId,{impact:counts,proof});
    });
  }
  function authorize(actorId,input) {
    return write((db,atMs) => {
      guard();
      person(actorId,'admin');
      const o = get(input);
      if (o.authorizedBy !== actorId) throw denied();
      if (o.version !== input.version || o.status !== 'preparing') throw conflict();
      if (atMs >= o.expiresAt) {
        save(db,o,'expired',atMs,actorId);
        return conflict('预览已过期，请重新预览');
      }
      const {counts,proof} = inspect(db,o,atMs);
      if (proof !== o.proof || counts.pendingScreenshots) {
        save(db,o,'stale',atMs,actorId);
        return conflict(counts.pendingScreenshots ? '请先处理在途或待确认截图' : undefined);
      }
      if (input.clearCustomAlias !== o.clearCustomAlias) throw conflict('请确认预览中的自定义别名选项');
      if (counts.removedCoachTurns && input.acceptCoachLoss !== true) throw conflict('请确认永久清除私人军师记录');
      if (counts.lastAccount && input.acceptLastAccount !== true) throw conflict('请确认原使用人将无已核验工作号');
      supersedeReassignments(storage,atMs,other => other.id !== o.id && other.oldBindingId === o.oldBindingId);
      return save(db,o,'authorized',atMs,actorId,{authorizedAt:atMs,expiresAt:atMs+authorizedLifetime,
        acceptCoachLoss:input.acceptCoachLoss === true,acceptLastAccount:input.acceptLastAccount === true});
    });
  }
  function cancel(actorId,input) {
    return write((db,atMs) => {
      guard();
      person(actorId,'admin');
      const o = get(input);
      if (o.version !== input.version || (!open(o) && o.status !== 'stale')) throw conflict();
      return save(db,o,open(o) && atMs >= o.expiresAt ? 'expired' : 'cancelled',atMs,actorId);
    });
  }
  function scan(session,ref,profile) {
    return write((db,atMs) => {
      const o = get(ref);
      const id = accounts.currentSalesSession(session);
      if (session.method !== 'feishu' || session.identity?.tenantKey !== o.tenantKey ||
          id !== o.toEmployeeId || !accounts.activeTeamLogin(id,session.key) || person(id).sales_epoch !== o.toEpoch)
        throw denied();
      if (profile && (profile.corpId !== o.corpId || profile.userId !== o.userId))
        throw conflict('扫码账号与指定工作号不一致，请切换后重试');
      if (profile && o.status === 'completed') return summary(o);
      guard();
      if (profile && ['stale','superseded','cancelled','expired'].includes(o.status)) return summary(o);
      if (o.status !== 'authorized' || o.version !== ref.version) throw conflict();
      if (atMs >= o.expiresAt) {
        const expired = save(db,o,'expired',atMs,id);
        return profile ? expired : conflict('授权已过期，请联系管理员重新指定');
      }
      let ctx;
      try { ctx = authority(db,o,atMs); }
      catch (error) {
        if (!(error instanceof RequestError)) throw error;
        const stopped = save(db,o,'superseded',atMs,id);
        return profile ? stopped : error;
      }
      if (!profile) return {id:o.id,version:o.version,corpId:o.corpId,userId:o.userId};
      const {old,bindings,actor,to} = ctx;
      const {rows,counts,proof} = accountImpact(db,old,bindings,o.tenantKey,pool(storage),atMs,'reassign');
      if (proof !== o.proof || counts.pendingScreenshots || (counts.removedCoachTurns && !o.acceptCoachLoss) ||
          (counts.lastAccount && !o.acceptLastAccount)) {
        const stale = save(db,o,'stale',atMs,id);
        if (counts.pendingScreenshots) {
          const error = conflict('存在在途或待确认截图，换人已暂停');
          error.seat = {id:o.id,status:stale.status};
          return error;
        }
        return stale;
      }

      const at = new Date(atMs).toISOString();
      const identity = {...profile};
      permits.set(identity,{id:o.id,employeeId:id,fromEmployeeId:o.fromEmployeeId,oldBindingId:o.oldBindingId,
        authorizedBy:o.authorizedBy,primary:Boolean(old.is_primary),at,atMs});
      let newBindingId;
      try { newBindingId = directory.reassignBinding(db,identity); }
      finally { permits.delete(identity); }
      const kind = 'account-seat-reassign';
      storage.doc('wecom-binding-origins').set(String(newBindingId),{kind,orderId:o.id});
      const transferred = transferCustomerBatch({storage,rows,person:to,actor,claimOwnerKey:o.fromEmployeeId,
        reason:'在职工作号换人',handoffKind:kind,now:()=>atMs});
      if (o.clearCustomAlias) db.prepare(`UPDATE wecom_account_profiles SET display_name=NULL,updated_at=?,updated_by=?
        WHERE corp_id=? AND user_id=? AND display_name IS NOT NULL`).run(at,actor.id,o.corpId,o.userId);
      const receipt = {orderId:o.id,effectiveAt:at,oldBindingId:o.oldBindingId,newBindingId,transferred};
      storage.doc('wecom-seat-reassignment-receipts').set(o.id,receipt);
      return save(db,o,'completed',atMs,id,{receipt});
    });
  }
  function list(employeeId) {
    guard();
    const employee = employeeId && person(employeeId);
    const rows = storage.read(db=>db.prepare(`SELECT body FROM documents WHERE namespace=?
      AND body->>'$.tenantKey'=? AND body->>'$.corpId'=? AND body->>'$.status'<>'preparing'
      AND (? IS NULL OR body->>'$.toEmployeeId'=?) ORDER BY rowid DESC`)
      .all(namespace,tenant(),corp(),employeeId??null,employeeId??null));
    return rows.flatMap(({body})=>{
      const o = JSON.parse(body);
      if (open(o) && now() >= o.expiresAt) o.status = 'expired';
      if (!employee) return [summary(o)];
      if (o.authorizedAt == null || employee.sales_epoch !== o.toEpoch) return [];
      const {id,version,status,userId,name,expiresAt} = o;
      return [{id,version,status,userId,name,expiresAt,transferable:o.impact.transferable,transferred:o.receipt?.transferred}];
    });
  }
  return {enabled,available,prepare,authorize,cancel,list,start:(session,ref)=>scan(session,ref),
    complete:(session,ref,profile)=>scan(session,ref,profile)};
}
