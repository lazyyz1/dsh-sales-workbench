import { recallApprovedTactics } from './index.mjs';

const objections = [
  [/嫌贵|太贵|有点贵|价格偏?高|预算|费用高|负担不起/, ['price','嫌贵','太贵','预算']],
  [/太远|路程|距离|路途|离得远/, ['distance','太远','距离','路程']],
  [/没(?:有)?时间|抽不出(?:空|时间)|时间不够|没空/, ['time','没时间','时间']],
  [/再考虑|考虑考虑|再想想|商量|犹豫/, ['hesitation','再考虑','商量']],
];
const scenarios = {
  icebreak:['破冰','初谈'], discovery:['挖需','需求探询'], pain_call:['约电话'],
  objection:['异议','异议处理'], after_call:['通话后','通话后跟进'],
  group_lock:['团报','锁位'], custom:['定制'],
};
const id = value => typeof value==='string' ? value.trim() : '';
const product = value => id(value?.productId ?? value);

// Prefer verified customer speech. A question can request coaching on a hypothetical objection,
// but it never becomes a customer fact or price report.
export function tacticTags({lead,rating,grade,actorTier,messages=[],intent={},stage=lead?.crmV2?.stage,
  question='',suggestionId,strategies=[],latestCall,verifiedSignals}={}) {
  const active = rating?.active ?? (rating?.items?.length===1 ? rating.items[0] : null);
  const products = [...new Set((intent.products ?? []).map(product).filter(Boolean))];
  const productId = product(active) || id(lead?.intentProductId) || (products.length===1 ? products[0] : '');
  const tier = [active?.effective?.grade,grade?.nonTarget ? 'C' : grade?.grade ?? grade,rating?.legacy?.grade,lead?.grade]
    .map(id).find(value=>/^[SABC]$/.test(value)) || id(actorTier);
  const speech = messages.filter(m=>m.direction==='incoming' && !m.backgroundOnly && !m.revoked && !m.revokedAt &&
    !/^(manual|sales_note|销售补记)$/.test(m.source) && !/转述|转告|听说|(?:同事|朋友|家长|第三方|他|她)(?:说|表示)/.test(m.text));
  const evidence = speech.map(m=>m.text).join('\n');
  const signals = objections.some(([pattern])=>pattern.test(evidence)) ? evidence : question;
  const objectionTags = verifiedSignals !== undefined ? verifiedSignals?.objectionTags ?? [] : objections.filter(([pattern])=>pattern.test(signals)).flatMap(([,tags])=>tags);
  const signal = evidence+'\n'+question;
  const selected = new Set([suggestionId,stage,...strategies]);
  if (stage==='new' || /破冰|开场/.test(signal)) selected.add('icebreak');
  if (intent.discovery || ['new','contacting'].includes(stage) || /挖需|痛点/.test(signal)) selected.add('discovery');
  if (intent.objection || objectionTags.length || /异议/.test(question)) selected.add('objection');
  if (latestCall || speech.some(m=>m.source==='recording') || /通话后|电话后/.test(signal)) selected.add('after_call');
  if (/团报|锁位/.test(signal)) selected.add('group_lock');
  if (intent.custom || /定制|高客单/.test(signal)) selected.add('custom');
  const scenarioTags = [...selected].flatMap(key=>Object.hasOwn(scenarios,key) ? [key,...scenarios[key]] : []);
  return {productId:verifiedSignals?.productId || productId,actorTier:verifiedSignals?.actorTier || tier,
    objectionTags,scenarioTags:verifiedSignals?.scenarioTags ?? scenarioTags};
}

export function matchTactics(db,sourceEnv,tenantKey,context) {
  const tags = tacticTags(context);
  // The old library also stores Chinese aliases. An empty verified set must not act as a wildcard.
  const objectionTags=context.verifiedSignals===undefined ? tags.objectionTags :
    tags.objectionTags.length ? tags.objectionTags.flatMap(tag=>objections.find(([,values])=>values[0]===tag)?.[1] ?? [tag]) : [];
  const options = {...tags,objectionTags,sourceEnv,tenantKey,limit:3,readOnly:true,withVersion:true,
    noObjection:context.verifiedSignals!==undefined && !objectionTags.length};
  const genericOnly = !tags.objectionTags.length && !tags.scenarioTags.length;
  const exact = recallApprovedTactics(db,{...options,genericOnly});
  if (exact.length || genericOnly) return exact;
  // One fallback only. Never relax tenant, product, tier, approval or source checks.
  return recallApprovedTactics(db,{...options,scenarioTags:[],genericOnly:!tags.objectionTags.length});
}

export const tacticLinks = rows => rows.map(({caseId,tacticId,version})=>({caseId,tacticId,version}));
