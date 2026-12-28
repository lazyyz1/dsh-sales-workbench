import { coachPlaybookEnabled, reviewPlaybookEnabled, coachTacticsEnabled, reviewTacticsEnabled } from '../merge/auto-filing-policy.mjs';
import { usableKnowledge } from '../sidebar/coach-prices.mjs';
import { fingerprint } from '../sidebar/coach-chat-scope.mjs';
import { splitAiContext, tacticOutputAllowed } from '../sidebar/pricing-source-guard.mjs';
import { matchTactics, tacticLinks as legacyLinks } from '../tactics/match.mjs';
import { checkPlaybookContactPermission, buildContactPermissionProjection, extractVerifiedCustomerSignals } from './customer-signals.mjs';
import { verifyPlaybookSources, markPlaybookSourceStale } from './sources.mjs';
import { MAX_FRESHNESS_MS, isPlaybookDocFresh } from './feishu-sync.mjs';
import { validatePlaybookCandidate, isTemplateCommercialClear, PITFALL_TEXT_MAP } from './guard.mjs';

const cap=limit=>Number.isInteger(limit) ? Math.max(0,Math.min(3,limit)) : 0;
const enabled=(env,id,consumer)=>consumer==='coach' ? coachPlaybookEnabled(env,id) :
  consumer==='review' && reviewPlaybookEnabled(env,id);
const linkFor=row=>({templateId:row.template_id,contentVersion:row.content_version,policyVersion:row.policy_version});
export const tacticStamp=(tenant,{caseId,tacticId,version})=>fingerprint([tenant,caseId,version,tacticId]);
export const playbookStamp=(tenant,{templateId,contentVersion,policyVersion})=>
  'pb:'+fingerprint(['pb',tenant,templateId,contentVersion,policyVersion]);

export function lacksOfficialPrice(knowledge,pricing) {
  return !usableKnowledge(knowledge ?? [],pricing).some(k=>k.quoteFacts?.some(f=>!f.conflict));
}

function current(db,row,{now,maxFreshnessMs,readOnly=true,observeDoc}) {
  const tenantKey=row.tenant_key;
  const doc=db.prepare('SELECT * FROM sales_playbook_feishu_docs WHERE tenant_key=? AND scene_key=?').get(tenantKey,row.scene_key);
  if (doc && !isPlaybookDocFresh(doc,{now,maxFreshnessMs})) return false;
  if (doc) observeDoc?.(doc);
  const proof=verifyPlaybookSources(db,{tenantKey,...linkFor(row)});
  if (!proof.ok || !proof.validCount) {
    if (!readOnly) markPlaybookSourceStale(db,tenantKey,row.template_id,{now});
    return false;
  }
  // Unadopted notes cannot participate in either the decision or the projection.
  const checked=validatePlaybookCandidate({...row,ai_supplement_note:''},
    {sensitiveNames:proof.names,redactionVerified:true,sourceVerified:true});
  return checked.safe && checked.proof.actionVerified &&
    isTemplateCommercialClear([row.title,row.trigger_pattern,row.thinking_logic,row.reply_skeleton].join('\n'));
}

const active="SELECT * FROM sales_playbook_templates WHERE tenant_key=? AND status='active' AND recall_paused=0";

export function recallPlaybookTemplates(db,{sourceEnv,tenantKey,personId,consumer,lead,rating,contactProjection,
  signals,pricingUnavailable=false,limit=3,now=Date.now(),maxFreshnessMs=MAX_FRESHNESS_MS,readOnly=true}) {
  if (!tenantKey || !enabled(sourceEnv,personId,consumer) || !cap(limit)) return [];
  const p=contactProjection ?? buildContactPermissionProjection({lead,rating,pricingUnavailable,now});
  if (p.stopped) return [];
  const selected=p.restrictionsByPurchase?.[p.activePurchaseId];
  const rejected=p.refusedTargets?.some(name=>selected?.name?.includes(name) || !selected);
  const excluded={dnd:p.stopped,no_call:p.textOnly,explicit_reject:rejected || selected?.permittedOutreach===false,
    price_unverified:pricingUnavailable || p.pricingUnavailable,non_target:signals?.isNonTarget,custom_high_ticket:signals?.isCustomHighTicket};
  const candidates=[];
  for (const row of db.prepare(active).all(tenantKey)) {
    if (!current(db,row,{now,maxFreshnessMs,readOnly})) continue;
    const tags=JSON.parse(row.objection_tags_json), grades=JSON.parse(row.target_grades_json);
    const scene=Number(!!signals?.sceneKeys?.includes(row.scene_key));
    const overlap=tags.filter(t=>signals?.objectionTags?.includes(t)).length;
    const grade=Number(grades.includes(signals?.actorTier));
    if ((!scene && !overlap) || (!grade && !grades.includes('all')) ||
        JSON.parse(row.exclude_when_json).some(k=>excluded[k]) ||
        !checkPlaybookContactPermission({lead,rating,contactProjection:p,template:row})) continue;
    candidates.push({row,scene,overlap,grade,tags});
  }
  return candidates.sort((a,b)=>b.scene-a.scene || b.overlap-a.overlap || b.grade-a.grade ||
    b.row.heat_score-a.row.heat_score || a.row.template_id.localeCompare(b.row.template_id))
    .slice(0,cap(limit)).map(({row,tags})=>({
      usage_scope:'internal_playbook',internalPlaybook:true,playbookScope:'internal_playbook',...linkFor(row),
      style:row.style_tag,thinkingLogic:row.thinking_logic,replySkeleton:row.reply_skeleton,
      pitfallHints:JSON.parse(row.pitfall_codes_json).map(c=>PITFALL_TEXT_MAP[c]),tags:[row.scene_key,...tags]
    }));
}

export function playbookLinksCurrent(db,tenantKey,links,{now=Date.now(),maxFreshnessMs=MAX_FRESHNESS_MS,observeDoc}={}) {
  return links.every(link=>{
    if (!tenantKey || !link?.templateId || (link.tenant_key ?? tenantKey)!==tenantKey ||
        (link.tenantKey ?? tenantKey)!==tenantKey) return false;
    const row=db.prepare(active+' AND template_id=?').get(tenantKey,link.templateId);
    return !!row && row.content_version===link.contentVersion && row.policy_version===link.policyVersion &&
      current(db,row,{now,maxFreshnessMs,observeDoc});
  });
}

export function computeDepsDigest({tacticLinks=[],playbookLinks=[]}) {
  const stable=tuples=>tuples.map(tuple=>JSON.stringify(tuple)).sort();
  return fingerprint([stable(tacticLinks.map(t=>[t.caseId,t.tacticId,t.version])),
    stable(playbookLinks.map(t=>[t.templateId,t.contentVersion,t.policyVersion]))]);
}

export function selectMergedInternalGuidance({db,sourceEnv,tenantKey,personId,consumer,context={},lead,rating,
  contactProjection,signals,pricingUnavailable=false,limit=3,now=Date.now()}) {
  const useLegacy=consumer==='coach' ? coachTacticsEnabled(sourceEnv) :
    consumer==='review' && reviewTacticsEnabled(sourceEnv,personId);
  const usePlaybook=enabled(sourceEnv,personId,consumer);
  const verifiedSignals=signals ?? (usePlaybook ? extractVerifiedCustomerSignals({...context,lead,rating,now,
    allowQuestionFallback:!lead && consumer==='coach'}) : undefined);
  const projection=contactProjection ?? (usePlaybook ? buildContactPermissionProjection({lead,rating,now,
    reviewSource:{layers:{messages:context.messages},guard:context.guard},pricingUnavailable}) : undefined);
  const legacy=useLegacy && !projection?.stopped ? matchTactics(db,sourceEnv,tenantKey,
    {...context,lead,rating,verifiedSignals}) : [];
  const templates=usePlaybook ? recallPlaybookTemplates(db,{sourceEnv,tenantKey,personId,consumer,lead,rating,
    contactProjection:projection,signals:verifiedSignals,pricingUnavailable,now}) : [];
  const base={officialKnowledge:context.knowledge,customerEvidence:context.messages,contactPolicy:context.contactPolicy,tenantKey};
  const parts=splitAiContext(base);
  const tacticLinks=[],playbookLinks=[],stamps=[];
  // Interleave so a full legacy result cannot starve the second library.
  const candidates=Array.from({length:Math.max(legacy.length,templates.length)},(_,i)=>[legacy[i],templates[i]]).flat();
  for (const candidate of candidates) {
    if (!candidate || stamps.length>=cap(limit)) continue;
    const [projected]=splitAiContext({...base,internalTactics:[candidate]}).internalTactics;
    if (!projected) continue;
    parts.internalTactics.push(projected);
    if (candidate.internalPlaybook) {
      const {templateId,contentVersion,policyVersion}=candidate;
      playbookLinks.push({templateId,contentVersion,policyVersion});
      stamps.push(playbookStamp(tenantKey,candidate));
    } else {
      tacticLinks.push(...legacyLinks([candidate]));
      stamps.push(tacticStamp(tenantKey,candidate));
    }
  }
  return {parts,tacticLinks,playbookLinks,links:tacticLinks,stamps,
    allowOutput:tacticOutputAllowed(stamps.length ? parts.internalTactics : undefined),
    usedLegacy:tacticLinks.length>0,usedPlaybook:playbookLinks.length>0};
}
