import { coachTacticsEnabled, coachPlaybookEnabled, pricingSourceGuardEnabled } from '../merge/auto-filing-policy.mjs';
import { lacksOfficialPrice, playbookLinksCurrent, selectMergedInternalGuidance, tacticStamp, playbookStamp } from '../playbook/recall.mjs';
import { buildContactPermissionProjection, extractVerifiedCustomerSignals } from '../playbook/customer-signals.mjs';
import { isPlaybookDocFresh } from '../playbook/feishu-sync.mjs';
import { futurePlans } from '../private-review/access.mjs';
import { tacticLinksCurrent } from '../tactics/index.mjs';
import { changed, fingerprint } from './coach-chat-scope.mjs';
import { matchingStrategies, unlinkedNotes } from './coach-model.mjs';
import { enforceContact } from './coach-facts.mjs';
import { tacticOutputAllowed } from './pricing-source-guard.mjs';

const isPlaybook=stamp=>stamp.startsWith('pb:');

export function selectCoachTactics(options,pricing,context,customer,personId) {
  const {storage,sourceEnv,ratingFor,now=Date.now}=options;
  const {tenantKey}=pricing;
  const useLegacy=coachTacticsEnabled(sourceEnv), usePlaybook=coachPlaybookEnabled(sourceEnv,personId);
  if (!pricing.pricingSourceGuard || !pricingSourceGuardEnabled(sourceEnv) || !tenantKey || !(useLegacy || usePlaybook)) return;
  // Projection helpers use their no-lead defaults. Pasted chat is a search hint only.
  const lead = customer ?? undefined;
  const hints = !lead && context.replyMode
    ? {...context,question:[context.question,unlinkedNotes(context.pastedText)].filter(Boolean).join('\n')}
    : context;
  const rating=lead && ratingFor?.(lead);
  const strategies=matchingStrategies(context);
  return storage.read(db=>{
    const at=now();
    let contactProjection,signals;
    const pricingUnavailable=usePlaybook && lacksOfficialPrice(context.knowledge,pricing);
    if (usePlaybook) {
      const messages=context.signalMessages ?? context.messages;
      contactProjection=buildContactPermissionProjection({lead,rating,now:at,pricingUnavailable,
        reviewSource:{layers:{messages},guard:context.guard,policy:context.policy},
        futurePlansByPurchase:lead?.id ? futurePlans(db,tenantKey,lead,rating,at) : []});
      enforceContact({guard:contactProjection});
      signals=extractVerifiedCustomerSignals({...hints,messages,lead,rating,strategies,now:at,allowQuestionFallback:!lead});
    }
    const selection=selectMergedInternalGuidance({db,sourceEnv,tenantKey,personId,consumer:'coach',
      context:{...hints,strategies},lead,rating,contactProjection,signals,pricingUnavailable,now:at});
    if (selection.parts.internalTactics.length) {
      if (options.restrictionPolicy) selection.policyStamp=policyStamp(options);
      return selection;
    }
  });
}

export function withCoachTactics(context,selection) {
  if (!selection) return context;
  const {internalTactics,officialKnowledge,customerEvidence,contactPolicy} = selection.parts;
  return {...context,knowledge:officialKnowledge,internalTactics,
    ...(context.messages && {messages:customerEvidence}),...(context.contactPolicy && {contactPolicy})};
}

// Only resolve the families that were actually used. No raw template IDs in receipts.
export function currentCoachStamps({sourceEnv,storage,now=Date.now},pricing,rows,personId,observeDoc) {
  const wanted=new Set(rows.flatMap(row=>row.tacticStamps ?? []));
  const current=new Set(), tenant=pricing.tenantKey;
  if (!wanted.size || !tenant || !pricing.pricingSourceGuard || !pricingSourceGuardEnabled(sourceEnv)) return current;
  return storage.read(db=>{
    if (coachTacticsEnabled(sourceEnv) && [...wanted].some(key=>!isPlaybook(key))) {
      const links=db.prepare("SELECT c.case_id caseId,c.version,a.tactic_id tacticId FROM sales_case_cards c "+
        "JOIN sales_tactic_atoms a USING(tenant_key,case_id) WHERE c.tenant_key=? AND c.status='approved' "+
        "AND a.status='approved' AND a.usage_scope='internal_tactic'").all(tenant);
      for (const link of links) {
        const key=tacticStamp(tenant,link);
        if (wanted.has(key) && tacticLinksCurrent(db,tenant,[link])) current.add(key);
      }
    }
    if (coachPlaybookEnabled(sourceEnv,personId) && [...wanted].some(isPlaybook)) {
      const links=db.prepare('SELECT template_id templateId,content_version contentVersion,policy_version policyVersion '+
        "FROM sales_playbook_templates WHERE tenant_key=? AND status='active' AND recall_paused=0").all(tenant);
      for (const link of links) {
        const key=playbookStamp(tenant,link);
        if (wanted.has(key) && playbookLinksCurrent(db,tenant,[link],{now:now(),observeDoc})) current.add(key);
      }
    }
    return current;
  });
}

export function policyStamp(options) {
  const read=options.restrictionPolicy;
  if (!read) return;
  const policy=typeof read==='function' ? read() : read;
  if (!policy || policy.ok===false) throw changed();
  return fingerprint([policy.tenantKey,policy.version,policy.configDigest]);
}

export function assertCurrentInternalDependencies({options,identity,selection,inheritedStamps=[],pricing,
  storage=options.storage,now=options.now ?? Date.now,expectedPolicy=selection?.policyStamp,checkpoint}) {
  if (!selection && !inheritedStamps.length) return;
  const env=options.sourceEnv, personId=identity.person.id, tenant=pricing.tenantKey;
  const legacy=selection?.tacticLinks ?? selection?.links ?? [], pb=selection?.playbookLinks ?? [];
  if (!pricing.pricingSourceGuard || !pricingSourceGuardEnabled(env) || !tenant || tenant!==identity.actor?.tenantId ||
      ((legacy.length || inheritedStamps.some(s=>!isPlaybook(s))) && !coachTacticsEnabled(env)) ||
      ((pb.length || inheritedStamps.some(isPlaybook)) && !coachPlaybookEnabled(env,personId))) throw changed();
  const at=typeof now==='function' ? now() : now;
  try {
    const live=policyStamp(options);
    if ((expectedPolicy!==undefined && live!==expectedPolicy) ||
        (options.policyVersionCheck && options.policyVersionCheck(expectedPolicy,identity)!==true)) throw changed();
    // Only the SQL proof can be cached, and only within one request and one connection.
    // Clock, tenant, flags, employee scope and configuration are always live.
    if (checkpoint?.verified) {
      if (!checkpoint.docs.every(doc=>isPlaybookDocFresh(doc,{now:at}))) throw changed();
      return;
    }
    const docs=[];
    const observeDoc=doc=>docs.push(doc);
    if ((legacy.length || pb.length) && !storage.read(db=>
      (!legacy.length || tacticLinksCurrent(db,tenant,legacy)) && playbookLinksCurrent(db,tenant,pb,{now:at,observeDoc}))) throw changed();
    if (inheritedStamps.length) {
      const proof={tacticStamps:inheritedStamps};
      const current=currentCoachStamps({...options,storage,now:()=>at},pricing,[proof],personId,observeDoc);
      if (!stampsCurrent(proof,current)) throw changed();
    }
    if (checkpoint) Object.assign(checkpoint,{verified:true,docs});
  } catch { throw changed(); }
}

export function historyOutputGuard(row) {
  if (!row.tacticStamps) return;
  return tacticOutputAllowed(row.tacticStamps.some(isPlaybook) ?
    [{usage_scope:'internal_playbook',thinkingLogic:'',replySkeleton:''}] : []);
}

export const stampsCurrent = (row,current) => !row.tacticStamps || row.tacticStamps.every(key=>current?.has(key));

export function officialRefs(refs,knowledge) {
  const allowed = new Set(knowledge.map(k=>k.ref));
  return [...new Set((refs ?? []).filter(ref=>/^K[1-9]\d*$/.test(ref) && allowed.has(ref)))];
}
