import { channelLimited, planPermission } from '../../plan-contact.mjs';
import { dateInTimezone, crmBusinessDate } from '../../business-clock.mjs';
import { gradeReview } from '../crm-v2/grade-review.mjs';
import { reviewContact } from '../private-review/guard.mjs';
import { SCENE_KEYS } from './vocabulary.mjs';
import { tacticTags } from '../tactics/match.mjs';
import { isInternalMaterial } from '../sidebar/pricing-source-guard.mjs';

const verified = m => m?.direction==='incoming' && !m.backgroundOnly && !m.revoked && !m.revokedAt && !m.revoked_at && m.state!=='revoked' &&
  !isInternalMaterial(m) && !/^(manual|sales_note|销售补记)$/i.test(m.source) && typeof m.text==='string' && !!m.text.trim() &&
  !/转述|转告|听说|(?:同事|朋友|家长|老师|别人|第三方|他|她)(?:说|表示)/.test(m.text);

export function buildContactPermissionProjection({lead={},rating,reviewSource={},futurePlansByPurchase,
  pricingUnavailable=false,now=Date.now()}) {
  const day=dateInTimezone(now);
  const items=rating?.items ?? [];
  const active=rating?.active ?? (items.length===1 ? items[0] : null);
  const source={...reviewSource,layers:{messages:(reviewSource.layers?.messages ?? []).filter(verified)}};
  let contact;
  try { contact=reviewContact(lead,rating,source,now); }
  catch (error) {
    if (error.code!=='CONTACT_RESTRICTED') throw error;
    contact={guard:{...source.guard,stopped:true}};
  }
  const {guard,refusedTargets=[]}=contact;
  const restrictionsByPurchase=Object.fromEntries(items.map(item=>[item.id,{
    id:item.id,name:item.name,permittedOutreach:item.permittedOutreach,status:item.restriction?.status,
    allowance:item.restriction?.allowance,channelLimited:channelLimited(lead,item)
  }]));
  const future=Object.create(null);
  const plans=futurePlansByPurchase ?? source.futurePlansByPurchase;
  if (Array.isArray(plans)) {
    for (const p of plans) future[p.purchaseId || 'customer']=true;
  } else Object.assign(future,plans instanceof Map ? Object.fromEntries(plans) : plans);
  for (const item of items) if (item.restriction?.allowance?.day>day) future[item.id]=true;
  if (crmBusinessDate(lead.crmV2?.nextFollowAt)>day) future[lead.nextPurchaseId || 'customer']=true;
  if ((source.hasFuturePlan || source.future) && !Object.keys(future).length) future.customer=true;
  // reviewContact also flags a refusal of a different product. Keep that refusal scoped to its target.
  const verifyTarget=!!(((source.verifyTarget || contact.verifyTarget) && !refusedTargets.length) ||
    (!active && (items.length>1 || refusedTargets.length)));
  return {stopped:!!guard.stopped,textOnly:!!guard.textOnly,visitCancelled:!!guard.visitCancelled,
    activePurchaseId:active?.id ?? null,verifyTarget,pricingUnavailable,refusedTargets,
    restrictionsByPurchase,futurePlansByPurchase:future,day};
}

const visit=/到访|来访|面谈|见面|到店|上门|到校|来校|到现场|过来看看|来一趟|来体验/;
export function normalizePlaybookActionToPlan(template,contactProjection) {
  const title=[template.title,template.thinking_logic ?? template.thinkingLogic,
    template.reply_skeleton ?? template.replySkeleton].filter(Boolean).join(' ').normalize('NFKC');
  const action=title.replace(/[\s\p{Cf}]/gu,'');
  const phone=/电话|致电|拨打|语音|回拨|回电|电联|通话|打给|打过去|拨号|打个?call/i.test(action);
  const invite=(template.scene_key ?? template.sceneKey)==='close_invite' ||
    (template.method_class ?? template.methodClass)==='soft_invite' || visit.test(action) || /邀请|邀约/.test(action);
  const internal=!phone && !invite && /内部(?:核实|核对|确认|查证|复核)|仅核实事项|内部查阅/.test(action) &&
    !/微信|企微|短信|发给|发送|发消息|联络|联系客户|回复客户|询问客户|推介|推荐|推销|外呼|您|你(?:好|的|想|有)|方便吗/.test(action);
  const plan={kind:internal?'check':phone?'call':'message',channel:internal?null:phone?'phone':'wecom_text',
    purchaseId:template.purchaseId ?? template.purchase_id ?? contactProjection.activePurchaseId,
    actionType:internal?'internal_verify':'outreach',day:contactProjection.day,title};
  return {plan,limits:{textOnly:contactProjection.textOnly,refused:contactProjection.refusedTargets ?? []}};
}

export function checkPlaybookContactPermission({lead={},rating,contactProjection:p,template}) {
  if (!p || p.stopped) return false;
  const {plan,limits}=normalizePlaybookActionToPlan(template,p);
  if (planPermission(lead,rating,plan,limits).code) return false;
  if (plan.actionType==='internal_verify') return true;
  const future=p.futurePlansByPurchase ?? {};
  const pending=key=>Array.isArray(future[key]) ? future[key].length>0 : !!future[key];
  const exclusion=template.exclude_when_json ?? template.excludeWhen ?? [];
  const excludes=typeof exclusion==='string' ? JSON.parse(exclusion) : exclusion;
  if (excludes.includes('no_call') && p.textOnly || excludes.includes('price_unverified') && p.pricingUnavailable) return false;
  return !p.verifyTarget && !(p.visitCancelled && visit.test(plan.title.replace(/\s/g,''))) &&
    !pending('customer') && !pending('*') && !pending(plan.purchaseId);
}

const objections={
  price:/嫌贵|太贵|有点贵|价格偏?高|费用高|负担不起|超(?:出)?预算|预算(?:不够|有限|紧张|不足)|贵了/,
  distance:/太远|有点远|路程长|距离远|离得远|路途遥远/,
  time:/没(?:有)?时间|抽不出(?:空|时间)|时间不够|没空|时间不方便/,
  hesitation:/再考虑|考虑考虑|再想想|商量|犹豫/,
  trust:/不信任|不靠谱|不放心/,effect:/担心效果|怕没效果|没有效果/,
  decision_maker:/家人决定|领导决定|不是我做主|问问家人/
};
export function extractVerifiedCustomerSignals({lead,rating,messages=[],grade,actorTier,stage=lead?.crmV2?.stage,
  question='',suggestionId,strategies=[],latestCall,allowQuestionFallback=false,now=Date.now()}) {
  const speech=messages.filter(verified);
  const fallback=!speech.length && allowQuestionFallback ? question : '';
  const text=(speech.map(m=>m.text).join('\n') || fallback).normalize('NFKC')
    .replace(/[ \t\p{Cf}]/gu,'').replace(/不(?:嫌|算|太|觉得|是很)?贵|价格没问题|预算(?:足够|充足|够)|(?:距离)?不远|(?<!没)有时间|时间方便|(?:不用|不必|无需|不要)再?商量/g,' ');
  const objectionTags=Object.keys(objections).filter(key=>objections[key].test(text));
  const {productId,actorTier:tier,scenarioTags}=tacticTags({lead,rating,grade,actorTier,stage,suggestionId,
    messages:speech,question:fallback,strategies,latestCall,verifiedSignals:{objectionTags}});
  const scenes=new Set([stage,suggestionId,...strategies].filter(key=>SCENE_KEYS.includes(key)));
  if (scenarioTags.includes('icebreak') || /破冰|开场/.test(text)) scenes.add('icebreak');
  if (objectionTags.includes('price')) scenes.add('price');
  if (objectionTags.some(t=>['time','hesitation','decision_maker','distance'].includes(t))) scenes.add('time_partner');
  if (/唤醒|挽回|沉默/.test(text) || stage==='dormant') scenes.add('wakeup_rescue');
  if (/邀约|到访|报名/.test(text) || ['won','closing'].includes(stage)) scenes.add('close_invite');
  if (/避坑/.test(text)) scenes.add('pitfalls');
  if (!scenes.size || scenarioTags.includes('discovery')) scenes.add('discovery');
  const nonTarget=grade?.nonTarget ?? (lead?.crmV2 && gradeReview(lead.crmV2,now).nonTarget);
  return {productId,actorTier:tier,objectionTags,sceneKeys:[...scenes],scenarioTags,
    hasVerifiedSpeech:!!speech.length,isNonTarget:!!(nonTarget || lead?.nonTarget || rating?.active?.nonTarget),
    isCustomHighTicket:!!(lead?.isCustomHighTicket || scenarioTags.includes('custom'))};
}
