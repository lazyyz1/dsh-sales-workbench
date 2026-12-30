import { createHash } from 'node:crypto';
import { ownershipDiff, readOwnershipEvidence } from '../modules/intake-master/ownership-review.mjs';
import { validWeComId } from '../customer-keys.mjs';
import { matchesTransferTime } from './transfer-results.mjs';
import { RequestError } from './request-error.mjs';

const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const stale = () => new RequestError(409,'配置、客户或接待关系已变化，请刷新后重新核验');
export const transferCheckInterval = 30 * 60_000;

export function createOwnershipReview({storage,accounts,customerAccess,offboarding,tenant,config,office,
  database=accounts.claimDatabase, credentials, env=process.env, now=Date.now, automaticJobs=false, paused=()=>false}) {
  const reviewEnabled = () => env.DSH_SALES_WECOM_OWNERSHIP_REVIEW==='1';
  const jobEnabled = () => env.DSH_SALES_WECOM_TRANSFER_CHECK_JOB==='1';
  const states = storage.doc('wecom-ownership-review-state');
  let running = false;

  function scope() {
    const company = tenant(), cfg = config(), corp = cfg?.corpId, file = database?.();
    if (!company || !validWeComId(corp)) throw new RequestError(409,'请先核对公司及企微配置');
    const contact = credentials?.(corp);
    return {company,corp,file,key:digest([company,corp]),
      revision:digest([company,corp,file,cfg.secret,cfg.agentSecret,cfg.agentId,cfg.revision,
        contact?.corpId,contact?.secret,contact?.revision])};
  }

  function snapshot(s) {
    const {company,corp,file,revision} = s;
    const evidence = readOwnershipEvidence(file,corp,now());
    const {companyProof} = customerAccess.snapshot({actor:{tenantId:company},workspaceTenant:tenant,
      ownerTenantFor:id=>accounts.directory.get(id)?.feishu_tenant});
    const diff = storage.read(db=>{
      const cards = db.prepare(`SELECT id,version,owner_id,body FROM customers
        WHERE body->>'$.wecom.corpId'=? ORDER BY id`).iterate(corp).map(r=>({...r,body:JSON.parse(r.body)}));
      return ownershipDiff(db,{tenant:company,corp,cards,evidence,companyProof,now:now(),
        eligible:id=>accounts.officeRolesFor(accounts.directory.get(id),office).sales});
    });
    const candidates = new Map();
    for (const item of diff.items) {
      if (item.category!=='transferCandidate') continue;
      item.fingerprint = digest([revision,item]);
      candidates.set(item.customerId,item);
    }
    return {...diff,candidates,available:Boolean(evidence)};
  }

  function present(s,diff) {
    const state = states.get(s.key);
    const cache = state?.revision===s.revision ? state : null;
    const items = diff.items.map(({customerId,category,version,from,to,ownerId,receiverId,fingerprint})=>{
      if (!customerId) return {category,label:'身份待核'};
      const item = {category,label:'尾号 '+customerId.slice(-8),version,from,to,ownerId,receiverId};
      const observation = fingerprint && cache?.observations[fingerprint];
      if (observation) {
        item.checkState = observation.state;
        if (observation.state==='confirmed') Object.assign(item,{customerId,reviewKey:digest([fingerprint,observation.takeoverAt])});
      }
      return item;
    });
    return {reviewEnabled:reviewEnabled(),jobEnabled:jobEnabled(),corpId:s.corp,available:diff.available,
      summary:diff.summary,items,lastCheck:cache?.lastCheck ?? null};
  }
  function read() {
    if (!reviewEnabled()) throw new RequestError(404,'客户归属核对未启用');
    const s = scope();
    return present(s,snapshot(s));
  }

  // The key only pins what was displayed. It is neither a receipt nor a confirmation token.
  function requireCandidate(body, live) {
    if (!reviewEnabled() || paused()) throw stale();
    const s = scope();
    const item = snapshot(s).candidates.get(body.customerId);
    if (!item || body.corpId!==s.corp || body.mode!=='active' || item.version!==body.version ||
        item.from!==body.from || item.to!==body.to || !body.reviewKey) throw stale();
    const observation = states.get(s.key)?.observations[item.fingerprint];
    if (observation?.state!=='confirmed' || body.reviewKey!==digest([item.fingerprint,observation.takeoverAt]) ||
        live && (live.relation!=='candidate' || live.state!=='done' || live.takeoverAt!==observation.takeoverAt)) throw stale();
  }

  async function checkTransfers({manual=false,check=()=>{},stopped=()=>false}={}) {
    const enabled = () => (manual ? reviewEnabled() : automaticJobs && jobEnabled()) &&
      !paused() && !storage.readOnly && !stopped();
    if (!enabled()) throw new RequestError(409,'接替核验未启用或已暂停');
    if (running) throw new RequestError(409,'正在核验接替回执，请稍后刷新');
    running = true;
    try {
      check();
      const s = scope();
      const guard = () => {
        check();
        if (!enabled() || scope().revision!==s.revision) throw stale();
      };
      const before = snapshot(s);
      if (!before.available) throw new RequestError(409,'请等待 M1 完整轮询后再核验');
      const observations = {};
      const groups = Map.groupBy(before.candidates.values(),r=>JSON.stringify([r.from,r.to]));
      let confirmed = 0, failed = 0;
      for (const group of groups.values()) {
        guard();
        const {from,to} = group[0];
        let results;
        try {
          const pair = await offboarding.reviewPair(s.corp,from,to,false,guard,new Set(group.map(r=>r.customerId)));
          results = new Map(pair.rows.map(r=>[r.customerId,r]));
        } catch (error) {
          if (error instanceof RequestError) throw error;
          failed += group.length;
        }
        guard();
        for (const item of group) {
          const r = results?.get(item.customerId);
          const success = r?.state==='done' && r.relation==='candidate' && r.takeoverAt>0 &&
            matchesTransferTime(r.takeoverAt,item.enteredAt,item.boundAt);
          if (success) confirmed++;
          observations[item.fingerprint] = success ? {state:'confirmed',takeoverAt:r.takeoverAt}
            : {state:results ? 'unconfirmed' : 'unavailable'};
        }
      }
      // All HTTP work is finished. Only persist observations for the exact same candidate set.
      return storage.transaction(()=>{
        guard();
        const after = snapshot(s);
        if (!after.available || after.candidates.size!==before.candidates.size ||
            [...after.candidates.values()].some(r=>!observations[r.fingerprint])) throw stale();
        const lastCheck = {checkedAt:now(),manual,checked:after.candidates.size,confirmed,failed};
        states.set(s.key,{revision:s.revision,lastCheck,observations});
        return manual ? present(s,after) : lastCheck;
      });
    } finally { running=false; }
  }
  return {reviewEnabled,jobEnabled,read,checkTransfers,requireCandidate};
}
