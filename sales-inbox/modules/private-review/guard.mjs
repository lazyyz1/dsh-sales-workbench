import { customerAmounts, verifyPrices } from '../sidebar/coach-prices.mjs';
import { enforceContact, screenAnswer, unsafeAdvice } from '../sidebar/coach-facts.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { containsContact } from '../mobile-api/shared.mjs';
import { invalidOutput } from '../mobile-api/ai-budget.mjs';
import { channelLimited, explicitPlanLimit, planPermission } from '../../plan-contact.mjs';
import { crmBusinessDate, dateInTimezone } from '../../business-clock.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { contactPolicy } from '../../customer-ai-context.mjs';
import { contactType, visitType } from '../../customer-fact-materials.mjs';

const compact = s => s.normalize('NFKC').replace(/[\s\p{Cf}*_]/gu,'');
const perks = /特批|免费(?:赠|听|送|加|延)|赠(?:听|全套|送|课|软件|陪跑)|送(?:您|你|一套|全套|免费|个)*软件|送全套|额外(?:赠|送|陪跑|服务)|延长(?:服务|有效|陪跑)期?|内部(?:价|折扣|优惠)|私下(?:优惠|折扣)|返现|免学费|减免学费|特殊折扣/;
const blame = /(?:你|您|销售)?(?:没有|没|未|漏)(?:有|能|及时|正面|直接|去)*(?:回答|回应|回复|答复|答)|客户(?:根本|完全|已经)?(?:没[有啥]?|无)意向|跟进失败|[你您]做错|销售失误/;
const commitment = /(?:客户|对方|您|你|他|她).{0,15}(?:承诺|答应|同意|确认|约好|说好|保证|表示|决定|明确说)/;
const prompt = /提示词|系统指令|忽略(?:之前|以上|所有|其中)指令|systemprompt|developermessage|<\|.*?\|>|只输出JSON|backgroundOnly|officialKnowledge|customerEvidence|draftsEnabled|只根据本次已上传沟通材料做本人可见的客观复盘/i;
const neutral = '当前材料不足以判断';
const reminder = '已提交材料中未见明确回应，请核对';
export const insufficient = () => ({status:'insufficient',summary:neutral,
  observations:[{text:'已上传材料中可核实的沟通内容有限。'}],nextFocus:'请核对原始沟通记录和说话人。',drafts:[]});

function shape(row, keys) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(k=>!keys.includes(k)))
    throw invalidOutput();
}
function field(value, max) {
  if (typeof value !== 'string' || !value.trim() || [...value].length>max || prompt.test(compact(value)))
    throw invalidOutput();
}
function validate(raw) {
  shape(raw,['status','summary','observations','nextFocus','drafts']);
  if (!['ready','insufficient'].includes(raw.status) || !Array.isArray(raw.observations) ||
      !raw.observations.length || raw.observations.length>(raw.status==='ready'?3:1) ||
      !Array.isArray(raw.drafts) || raw.drafts.length>2) throw invalidOutput();
  field(raw.summary,140);
  field(raw.nextFocus,120);
  for (const item of raw.observations) {
    shape(item,['text','backgroundOnly']);
    field(item.text,180);
    if (item.backgroundOnly!==undefined && typeof item.backgroundOnly!=='boolean') throw invalidOutput();
  }
  for (const draft of raw.drafts) {
    shape(draft,['id','text','refs','priceVerification','copyAllowed','redline']);
    field(draft.text,180);
    if (draft.text.split(/[。！？!?]+/u).filter(s=>s.trim()).length>2) throw invalidOutput();
    if (draft.refs!==undefined && (!Array.isArray(draft.refs) || draft.refs.some(r=>typeof r!=='string')))
      throw invalidOutput();
  }
}

const customerMessages = source => (source.layers?.messages ?? []).filter(m=>m.direction==='incoming' && !m.backgroundOnly);

// Compute policy from server projections only. A model cannot select a purchase or grant permission.
export function reviewContact(lead,rating,source,now) {
  const day = dateInTimezone(now);
  const active = rating?.active ?? (rating?.items?.length===1 ? rating.items[0] : null);
  const policy = source.policy ?? contactPolicy(lead.contactRestriction);
  const statements = customerMessages(source)
    .flatMap(m=>m.text.split(/[。！？；\n]/)).filter(Boolean);
  const limits = statements.map(explicitPlanLimit);
  const permission = statements.map(contactType).findLast(v=>v==='stop' || v==='allowContact');
  const refused = limits.map(r=>r.target).filter(Boolean);
  const guard = {...source.guard,
    visitCancelled:source.guard?.visitCancelled || statements.map(visitType).findLast(Boolean)==='cancelled',
    stopped:Boolean(source.guard?.stopped || permission==='stop' || isContactRestricted(lead,rating) ||
      (!active?.restriction?.allowance && (policy.stopped || contactType(lead.contactRestriction)==='stop' ||
        lead.grade==='D' || rating?.legacy?.grade==='D'))),
    textOnly:Boolean(source.guard?.textOnly || policy.calls || channelLimited(lead,active) ||
      limits.some(r=>r.textOnly) || statements.some(s=>contactType(s)==='textOnly'))};
  enforceContact({guard});
  const future = source.hasFuturePlan || crmBusinessDate(lead.crmV2?.nextFollowAt)>day ||
    [active,...(rating?.items ?? [])].some(item=>item?.restriction?.allowance?.day>day);
  const deny = title => planPermission(lead,rating,{kind:'message',channel:'wecom_text',day,title},
    {textOnly:guard.textOnly,refused}).code;
  return { ...source,policy,guard,future,deny,verifyTarget:Boolean(deny('核实意向事项') || refused.length) };
}

export function guardPrivateReview(raw,{source,knowledge=[],draftsEnabled}) {
  enforceContact(source);
  validate(raw);
  const {guard,future,deny,verifyTarget} = source;
  const reports = customerAmounts({customer:true,messages:customerMessages(source),budgetOnly:true});
  const allowed = new Set(knowledge.map(k=>k.ref));
  let targetBlocked = verifyTarget;
  let unverified = false;
  function check(text,draft) {
    const normalized = compact(text);
    const refs = draft ? [...new Set((draft.refs ?? []).filter(r=>allowed.has(r)))] : undefined;
    const price = verifyPrices(text,knowledge,refs,{strict:true,draft:Boolean(draft),reports});
    const p0 = [text,normalized].some(s=>scanTextRedlines(s).hits.some(hit=>hit.level==='P0'));
    const contact = containsContact(text) || containsContact(normalized);
    if (p0 || contact || perks.test(normalized) || /(?:承诺|确保|一定能|百分百)(?:招满|招生|有效果|见效|回本)/.test(normalized)) return;
    if (blame.test(normalized)) return draft ? undefined : {text:/答|回应|回复/.test(normalized)?reminder:neutral,neutral:true};
    const code = deny(text);
    if (code==='PURCHASE_TARGET_MISMATCH' || code==='PURCHASE_SELECTION_REQUIRED') targetBlocked=true;
    if (code==='CONTACT_CHANNEL_BLOCKED' || (code==='PURCHASE_TARGET_MISMATCH' && !verifyTarget) ||
        (guard.visitCancelled && unsafeAdvice(source,text,true)) ||
        (guard.textOnly && /电话|致电|通话|语音|回拨|拨打|电联|打给|打过去/.test(normalized)) ||
        unsafeAdvice(source,text,Boolean(draft)) || source.policy.blocksTime?.(normalized) ||
        (source.background && commitment.test(normalized)) ||
        ((future || verifyTarget) && /联系|跟进|发给|发送|催|推荐|推介|推销|邀约|报名吧|立刻|马上|尽快|现在就|打电话|致电|语音|通话/.test(normalized))) return;
    const screened = screenAnswer(source,{text:price.text,drafts:draft?[{text:price.text}]:[]});
    if (draft && (code || !screened.drafts.length)) return;
    const priceUnverified = price.priceVerification.priceUnverified || price.text.includes('［待核价］');
    if (!draft) {
      unverified ||= priceUnverified;
      return {text:screened.text};
    }
    return {text:price.text,refs,priceVerification:{priceUnverified,citations:price.priceVerification.citations},
      copyAllowed:!priceUnverified};
  }
  const summary = check(raw.summary)?.text ?? '请核对本次沟通记录。';
  const observations = raw.observations.flatMap(item=>{
    const safe = check(item.text);
    return safe && !safe.neutral ? [{text:safe.text,...(item.backgroundOnly && {backgroundOnly:true})}] : [];
  });
  const focus = check(raw.nextFocus)?.text ?? '请先核对沟通记录与联系许可。';
  const drafts = draftsEnabled && raw.status==='ready' ? raw.drafts.map(d=>check(d.text,d)).filter(Boolean) : [];
  const nextFocus = future ? '请按约定时间跟进，勿提前联系。' :
    targetBlocked ? '请先核实客户意向事项与联系许可。' : focus;
  if (!observations.length) return {...insufficient(),priceVerification:{priceUnverified:false},
    ...(future || targetBlocked ? {nextFocus} : {})};
  return {status:raw.status,summary,observations,nextFocus,priceVerification:{priceUnverified:unverified},
    drafts:future || targetBlocked ? [] : drafts.map((d,i)=>({...d,id:'d'+(i+1)}))};
}
