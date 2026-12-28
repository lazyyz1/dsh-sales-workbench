import { pricingSourceGuardEnabled, privateReviewGenerateEnabled, privateReviewDraftsEnabled, reviewTacticsEnabled, reviewPlaybookEnabled } from '../merge/auto-filing-policy.mjs';
import { lacksOfficialPrice, selectMergedInternalGuidance } from '../playbook/recall.mjs';
import { buildContactPermissionProjection } from '../playbook/customer-signals.mjs';
import { splitAiContext } from '../sidebar/pricing-source-guard.mjs';
import { sabcGradeView } from '../crm-v2/legacy-mapping.mjs';
import { guardPrivateReview, insufficient } from './guard.mjs';
import { generatePrivateReview, officialKnowledge, reviewSnapshot } from './model.mjs';

function abortable(signal,call) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_,reject)=>{
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
  });
  return Promise.race([aborted,Promise.resolve().then(()=>{ signal.throwIfAborted(); return call(); })])
    .finally(()=>signal.removeEventListener('abort',cancel));
}

export function createPrivateReviewWorker({reviews,sourceEnv,clock=globalThis,now=Date.now,
  budget,available,generate,modelOptions,materials,loadKnowledge,timeoutMs=25000}) {
  let timer,active;
  const enabled = () => sourceEnv.DSH_SALES_PRIVATE_REVIEW==='1' &&
    sourceEnv.DSH_SALES_PRIVATE_REVIEW_GENERATE==='1' && available();

  async function processClaim(row,signal) {
    const owner = row.owner_person_id;
    const identity = {reviewId:row.id,lease:row.lease};
    const allowed = () => !signal.aborted && enabled() && privateReviewGenerateEnabled(sourceEnv,owner);
    const read = () => reviews.readClaim(row,(db,current)=>reviewSnapshot(db,row,current,materials,now()));
    try {
      let snapshot = read();
      if (!snapshot || !allowed()) return reviews.discardClaim(row);
      const pricing={pricingSourceGuard:pricingSourceGuardEnabled(sourceEnv),tenantKey:row.tenant_key};
      const draftsEnabled = privateReviewDraftsEnabled(sourceEnv,owner);
      const useLegacy=reviewTacticsEnabled(sourceEnv,owner);
      const usePlaybook=reviewPlaybookEnabled(sourceEnv,owner);
      let result = insufficient(), knowledge = [], selection;
      if (snapshot.enough) {
        const messages = snapshot.source.layers.messages;
        knowledge = await abortable(signal,()=>officialKnowledge(loadKnowledge,messages,pricing));
        if (!allowed()) return reviews.discardClaim(row);
        const {guard,future,verifyTarget} = snapshot.source;
        const contactPolicy={...guard,future,verifyTarget};
        if (!reviews.readClaim(row,(db,{lead,rating,plans})=>{
          if (useLegacy || usePlaybook) {
            const at=now();
            const pricingUnavailable=usePlaybook && lacksOfficialPrice(knowledge,pricing);
            const contactProjection=usePlaybook ? buildContactPermissionProjection({lead,rating,
              reviewSource:snapshot.source,futurePlansByPurchase:plans,pricingUnavailable,now:at}) : undefined;
            selection=selectMergedInternalGuidance({db,sourceEnv,tenantKey:pricing.tenantKey,personId:owner,
              consumer:'review',lead,rating,now:at,contactProjection,pricingUnavailable,
              context:{messages,knowledge,contactPolicy,grade:sabcGradeView(lead.crmV2,at)}});
          }
          return true;
        })) return reviews.discardClaim(row);
        // No browser ticket, impersonation, model output, or customer text in quota records.
        const bgActor = {realActorId:owner};
        result = await budget.run(bgActor,deadline=>{
          const combined = AbortSignal.any([signal,deadline]);
          if (!allowed() || (selection?.usedLegacy && !reviewTacticsEnabled(sourceEnv,owner)) ||
              (usePlaybook && !reviewPlaybookEnabled(sourceEnv,owner))) throw Object.assign(new Error(),{status:409});
          const parts=selection?.parts ?? splitAiContext({officialKnowledge:knowledge,customerEvidence:messages,
            contactPolicy,tenantKey:pricing.tenantKey});
          const selected=pricing.pricingSourceGuard ? parts.officialKnowledge : knowledge;
          const input = {signal:combined,customerEvidence:parts.customerEvidence,contactPolicy:parts.contactPolicy,
            officialKnowledge:selected.map(({ref,title,text})=>({ref,title,text})),
            ...(parts.internalTactics.length && {internalTactics:parts.internalTactics}),
            draftsEnabled:draftsEnabled && !future && !verifyTarget};
          return abortable(combined,()=>generate ? generate(input) : generatePrivateReview(input,modelOptions));
        },{category:'private_review',customerId:row.customer_id,timeoutMs});
        if (!allowed()) return reviews.discardClaim(row);
        knowledge = await abortable(signal,()=>officialKnowledge(loadKnowledge,messages,pricing));
        snapshot = read();
        if (!snapshot || !allowed()) return reviews.discardClaim(row);
      }
      const {source,materialAsOf,latestOccurredAt} = snapshot;
      const checked = guardPrivateReview(result,{...pricing,source,knowledge,draftsEnabled,allowOutput:selection?.allowOutput});
      const time = new Date(Date.parse(materialAsOf)+8*3600000).toISOString().slice(11,16);
      const payload = {...checked,materialAsOf,latestOccurredAt,generatedAt:new Date(now()).toISOString(),
        draftsEnabled,disclaimer:'基于截至 '+time+' 已上传材料生成，发送前请核对企微最新聊天'};
      return reviews.completePrivateReview({...identity,expectedIdempotencyKey:row.idempotency_key,
        status:checked.status,payload,tactics:selection?.tacticLinks,playbooks:selection?.playbookLinks,hasPlaybookMode:usePlaybook});
    } catch (error) {
      if (signal.aborted) return;
      if (!allowed() || [403,404,409].includes(error?.status)) return reviews.discardClaim(row);
      const limited = ['AI_QUOTA_EXCEEDED','AI_DISABLED','MODEL_PAUSED','MODEL_LIMIT'].includes(error?.code);
      const code = limited ? error.code : ['AI_OUTPUT_INVALID','AI_TIMEOUT'].includes(error?.code) ?
        error.code : 'AI_UPSTREAM_ERROR';
      reviews.failPrivateReview({...identity,error:{code},maxAttempts:limited?1:3,retryAfterMs:60000*row.attempts});
    }
  }

  async function tick() {
    if (active) return;
    const controller = new AbortController();
    try {
      if (!enabled()) return;
      const row = reviews.claimDuePrivateReview(now());
      if (!row) return;
      active = controller;
      await processClaim(row,controller.signal);
    } catch {
      // Storage failure: leave the bounded lease for recovery. Never log provider errors or personal text.
    } finally {
      if (active===controller) active=null;
    }
  }
  function start() {
    if (timer!=null) return;
    timer = clock.setInterval(tick,4000);
    timer?.unref?.();
  }
  function stop() {
    if (timer!=null) clock.clearInterval(timer);
    timer=null;
    active?.abort();
    active=null;
  }
  return {start,stop,tick};
}
