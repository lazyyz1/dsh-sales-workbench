import { coachTacticsEnabled } from '../merge/auto-filing-policy.mjs';
import { matchTactics, tacticLinks } from '../tactics/match.mjs';
import { tacticLinksCurrent } from '../tactics/index.mjs';
import { fingerprint } from './coach-chat-scope.mjs';
import { matchingStrategies } from './coach-model.mjs';
import { splitAiContext, tacticOutputAllowed } from './pricing-source-guard.mjs';

const stamp = (tenant,{caseId,tacticId,version}) => fingerprint([tenant,caseId,version,tacticId]);

// Keep matching metadata out of model input, price evidence, receipts and K references.
export function selectCoachTactics(options,pricing,context,lead) {
  const {storage,sourceEnv,ratingFor} = options;
  const {tenantKey} = pricing;
  if (!pricing.pricingSourceGuard || !tenantKey || !coachTacticsEnabled(sourceEnv)) return;
  const rating = lead && ratingFor?.(lead);
  const tactics = storage.read(db=>matchTactics(db,sourceEnv,tenantKey,{
    ...context,lead,rating,strategies:matchingStrategies(context)
  }));
  if (!tactics.length) return;
  const parts = splitAiContext({officialKnowledge:context.knowledge,customerEvidence:context.messages,
    internalTactics:tactics,contactPolicy:context.contactPolicy,tenantKey});
  if (parts.internalTactics.length!==tactics.length) return;
  return {parts,links:tacticLinks(tactics),stamps:tactics.map(t=>stamp(tenantKey,t)),
    allowOutput:tacticOutputAllowed(parts.internalTactics)};
}

export function withCoachTactics(context,selection) {
  if (!selection) return context;
  const {internalTactics,officialKnowledge,customerEvidence,contactPolicy} = selection.parts;
  return {...context,knowledge:officialKnowledge,internalTactics,
    ...(context.messages && {messages:customerEvidence}),...(context.contactPolicy && {contactPolicy})};
}

// History contains only opaque stamps. Resolve the requested subset once per read, never per model chunk.
export function currentCoachStamps({sourceEnv,storage},pricing,rows) {
  const wanted = new Set(rows.flatMap(row=>row.tacticStamps ?? []));
  const current = new Set();
  const tenant = pricing.tenantKey;
  if (!wanted.size || !tenant || !pricing.pricingSourceGuard || !coachTacticsEnabled(sourceEnv)) return current;
  return storage.read(db=>{
    const links = db.prepare("SELECT c.case_id caseId,c.version,a.tactic_id tacticId FROM sales_case_cards c "+
      "JOIN sales_tactic_atoms a USING(tenant_key,case_id) WHERE c.tenant_key=? AND c.status='approved' "+
      "AND a.status='approved' AND a.usage_scope='internal_tactic'").all(tenant);
    for (const link of links) {
      const key = stamp(tenant,link);
      if (wanted.has(key) && tacticLinksCurrent(db,tenant,[link])) current.add(key);
    }
    return current;
  });
}

export const stampsCurrent = (row,current) => !row.tacticStamps || row.tacticStamps.every(key=>current?.has(key));

export function officialRefs(refs,knowledge) {
  const allowed = new Set(knowledge.map(k=>k.ref));
  return [...new Set((refs ?? []).filter(ref=>/^K[1-9]\d*$/.test(ref) && allowed.has(ref)))];
}
