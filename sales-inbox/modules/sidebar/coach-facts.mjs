import { explicitPlanLimit } from '../../plan-contact.mjs';
import { contactPolicy } from '../../customer-ai-context.mjs';
import { contactType, sameFact } from '../../customer-fact-materials.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { tokens } from './knowledge-index.mjs';
import { fingerprint } from './coach-conversations.mjs';
import { turnQuote } from './coach-basis.mjs';
import { scanAmounts } from './coach-prices.mjs';

const compact=text=>text.normalize('NFKC').replace(/[\s\p{Cf}*_]/gu,'');
const stamp=t=>fingerprint(['turn',t.evidenceId,t.version]);
const factStamp=r=>fingerprint(['profile',r.id,r.version,r.state,r.value]);

function relevant(turns,question) {
  const words=tokens(question);
  const hits=[];
  for (const t of turns) {
    for (let i=0;i<t.text.length;i+=400) {
      const text=t.text.slice(i,i+480);
      let score=0;
      for (const term of tokens(text)) if (words.has(term)) score++;
      if (score) hits.push({t,text,score});
      if (i+480>=t.text.length) break;
    }
  }
  return hits.sort((a,b)=>b.score-a.score || Date.parse(b.t.at)-Date.parse(a.t.at)||b.t.index-a.t.index).slice(0,10);
}

export function factContext(lead,options,view,question,available,used) {
  const {customerFacts,gradeView}=options;
  const turns=customerFacts.turnsFor(lead);
  for (const turn of turns) available.add(stamp(turn));
  for (const r of view.evidence) if (!view.fields[r.field].manual) available.add(factStamp(r));
  const longTermFacts=[];
  for (const [field,r] of Object.entries(view.fields)) {
    if (r.manual) {
      const key=fingerprint(['manual',field,r.state,r.value]);
      available.add(key); used.add(key);
      longTermFacts.push({field,value:r.value,source:'人工修正',state:r.state});
      continue;
    }
    const latest=new Map();
    for (const item of r.items) { const same=sameFact(item); latest.delete(same); latest.set(same,item); }
    for (const item of [...latest.values()].slice(-6)) {
      used.add(factStamp(item));
      longTermFacts.push({field,value:item.interpretation||item.value,at:item.at,source:item.actor,...(item.legacy && {legacy:true}),
        backgroundOnly:!item.eligible && !item.legacy});
    }
  }
  const {channel,permission,visit}=view.controls;
  for (const item of [channel,permission,visit]) if (item?.evidenceId) used.add(stamp(item));
  const manual=view.fields.contact.manual ? view.fields.contact.value : '';
  const formal=[lead.contactRestriction,manual].filter(Boolean);
  const policy=contactPolicy(lead.contactRestriction,{value:manual,correction:view.contactCorrection});
  // A product name before “不要电话联系” can prevent the generic fact parser
  // from recognizing the limit. Only use confirmed customer speech, never a note.
  const limited = turns.findLast(turn => turn.confirmed && turn.kind !== 'markdown' &&
    turn.text.split(/(?<=[。；;！？!?])/u).some(part => explicitPlanLimit(part).textOnly));
  const extraLimit = limited && (!channel || Date.parse(limited.at) > Date.parse(channel.at));
  if (extraLimit) used.add(stamp(limited));
  const guard={limits:[...new Set([...formal,...view.contactLimits,...(extraLimit ? ['仅文字联系'] : [])])],
    textOnly:Boolean(extraLimit) || policy.calls || channel?.kind==='textOnly' || formal.some(v=>contactType(v)==='textOnly'),
    stopped:policy.stopped || permission?.kind==='stop' || formal.some(v=>contactType(v)==='stop'),
    visitCancelled:visit?.kind==='cancelled',...(visit && {visit:visit.value})};
  const controlStamp=fingerprint(['policy',guard]);
  used.add(controlStamp); available.add(controlStamp);
  const recent=turns.slice(-30).map(t=>({t,text:t.text.slice(-480)}));
  const matches=relevant(turns,question);
  function quotation({t,text}) {
    used.add(stamp(t));
    return {at:t.at,text,direction:t.confirmed?'incoming':t.speaker==='销售'?'outgoing':'system',
      source:t.kind,from:t.role ? t.speaker+'（疑似'+t.role+'）' : t.speaker,location:t.location,
      ...(!t.confirmed && t.speaker!=='销售' && {backgroundOnly:true,notice:'说话人未核对或转述，不能视为客户承诺'})};
  }
  const grade=gradeView?.(lead);
  const reason=grade?.reason;
  const gradeStamp=fingerprint(['grade',grade?.grade,reason]);
  used.add(gradeStamp); available.add(gradeStamp);
  const messages=recent.map(quotation);
  const quotes=matches.map(quotation);
  const background=[...messages,...quotes,...longTermFacts].some(r=>r.backgroundOnly);
  // 只有本轮送给模型、已记入指纹的原话才能引用，原件变化时随整轮失效。
  const quotable=[...new Set([...matches,...recent].map(({t})=>t))].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
    .map(turnQuote).filter(Boolean);
  return {messages,quotable,guard,policy,background,progress:view.progress,
    layers:{contactPolicy:guard,longTermFacts,gradeReason:reason,messages,quotes}};
}

export function enforceContact(source) {
  if (source?.guard?.stopped) throw new RequestError(409,'客户已要求停止主动联系',{code:'CONTACT_RESTRICTED'});
}

const phone=/电话|致电|语音|通话|打给|打过去|拨打|回拨|电联|打个?call|打一个给|来电/i;
const visit=/到访|来访|见面|到店|上门|到校|过来一趟|来一趟|过来看看|来校区|到现场|(?:请|约|让|邀)(?:请)?(?:他|她|您|客户|对方).{0,8}(?:过来|来看看|来坐坐)/;
const negative=/(?:(?<!特|分|区)别(?!人)|不要|不再|不能|不宜|不该|不可|无需|不必|不打|不接|不想|不用|不同意|拒绝|禁止|避免|停止|切勿|不建议|取消|暂停|不方便|没必要|不安排|不催|不去|不来|不约|不考虑|不联系|不适合|不主动)/;
const conditional=/如果|假如|(?<!主)要是|除非|等(?:到)?(?:他|她|客户|对方|您)|(?:同意|允许|确认|许可|愿意)(?:了?再|以后|后)|将来|未来|以后有机会|只有.+才/;
const reported=/^(?:客户|他|她|对方|您)(?:之前|刚刚|刚才|曾经|已经|明确|曾|已|反复)*(?:说|表示|提到|要求|刚打|打过|取消|主动|来过|打来|打了)|^(?:因为|由于|原因是|上次|刚才|之前|刚刚|昨天|此前)/;
const recommendCall=/(?:去|来|挂)(?:一)?(?:个|通)(?:电话|语音)|(?:打|拨|约|接通|安排|进行|邀请|改用|通过|用|发起).{0,6}(?:电话|语音|通话|call)|致电|拨打|回拨|电联|打给|打过去|打一个给|(?:电话|语音)(?:联系|沟通|跟进|邀约|约谈|回访)|通个话|(?:可以|建议|约个|现在|安排|跟他|和他)(?:直接)?通话/i;
const urgeVisit=/邀|催|约|提醒|促成|推动|让他|让她|请他|请她|请您|安排|建议|请来|方便来|争取|务必|直接|赶紧|尽快|确认.{0,6}(?:时间|行程)|(?:来|到|过来).{0,8}(?:吧|好吗|可以吗)/;

function violatesAction(guard,sentence,draft) {
  if (!draft && conditional.test(sentence)) return false;
  for (const clause of sentence.split(/[,，、:：]|(?:但是|不过|然后|还是要|而是)/)) {
    if (!clause) continue;
    if (negative.test(clause) || /(?:电话|通话|到访|来访).{0,4}(?:已取消|已拒绝|不合适|不妥|不可取|不行|没接|不方便)/.test(clause)) continue;
    if (!draft && (reported.test(clause) || /(?:比|相比|与其)(?:直接)?(?:打电话|致电|通话)|(?:打电话|电话联系|电话沟通|致电)(?:很?容易|可能|反而|会(?:让|影响|给|引起|造成|打扰))|(?:打电话|通话|致电)(?:的原因|是因为)/.test(clause))) continue;
    if (guard.textOnly && (draft?phone.test(clause):recommendCall.test(clause))) return true;
    if (guard.visitCancelled && visit.test(clause) && (draft || urgeVisit.test(clause))) return true;
  }
  return false;
}

// Only an actual background quotation, attributed as an accomplished commitment,
// is evidence of a false attribution. A status verb alone proves nothing.
const subject=/(?:客户|对方|您|你|(?<!其)他|她)/;
const attribution=new RegExp('('+subject.source+').{0,12}?(?:承诺|答应|同意|确认|约好|说好|保证)');
const openAttribution=new RegExp(subject.source+'.{0,12}?(?:承诺|答应|同意|确认|约好|说好|保证)(?:了|过|会|要|可以|愿意|如下|内容如下)?(?:[：:]?(?:按.{1,8}|先|会先))?[：:]?$');
const uncertain=new RegExp('还没|没有|并未|尚未|不曾|未核|待核|转述|是否|(?:请|先|需|需要|须|要|去|再)(?:核实|核对)|(?:核实|核对|确认|问)一下|问问|求证|查证|据说|听说|疑似|(?:并非|不是).{0,6}'+subject.source+'|(?:没|未|不)(?:承诺|答应|同意|确认|约好|说好|保证)');
const topicBreak=/^(?:但是|但|不过|然而|而|并且|而且|且|只是|同时|另外|至于|关于)/;
const circumstanceBody=/(?<!现|正|存|所|实|内|外|潜|自)在(?:(?!(?<!现|正|存|所|实|内|外|潜|自)在|(?:并没有|没有|并未|还没|不曾)(?!确定|确认|核实|核对|定|付|交|签|到))[^,，;；。！？!?]){1,24}?(?:的情况下|的前提下|期间|之前|(?<!提|目|当|从|此|先|早|以|眼|面|空|超)前|(?<!及|按|准|同|随|临|暂|当|平|有|即|适|届|何|几|此|彼|这|那|小)时)/;
const circumstance=new RegExp('('+subject.source+'[^,，;；。！？!?]{0,10}?)'+circumstanceBody.source+'(?=(?:已|已经|也|仍|还是|就|便|都|均)?(?:承诺|答应|同意|确认|约好|说好|保证|还没|没有|并未|尚未|不曾|没|未|不))','g');
const stripCircumstance=s=>s.replace(circumstance,'$1');
const postAttribution=new RegExp('('+subject.source+')(?:[^,，;；。！？!?]{0,10}?'+circumstanceBody.source+')?.{0,12}?(?:承诺|答应|同意|确认|约好|说好|保证)');
const stative=/(?:(?:还没|没有|并未|尚未|不曾|暂未|未经|没|未|待|有待|尚待|亟待)(?:核实|核对|核|确认|证实|查证|考证|确定|定)|不确定|不属实|转述|是否属实|存疑)/;
const modalVerify=/(?:(?:仍|还|尚)?(?:需|需要|须|要)|请|先)(?:核实|核对|证实|查证|考证|确认|确定)|是否(?:属实|核实|核对|证实|确认|确定)/;
const directTail=new RegExp('^[”’"》』】]?(?:(?:(?:这?一?(?:件事|事|说法|承诺|约定|消息|情况|点)|的(?:说法|承诺|约定|消息|内容)|本身)(?:真伪|真假)?(?:是否属实)?(?:目前|暂时|当前|至今)?(?:还|仍|尚|暂|仅|只|仅为|只是|系|属于|有)?(?:'+stative.source+'|'+modalVerify.source+'))|(?:(?:是否属实)?(?:目前|暂时|当前|至今)?(?:还|仍|尚|暂|仅|只|仅为|只是|系|属于|有)?'+stative.source+'))[。！？!?]*$');
const clauseSplit=new RegExp('[,，;；、()（）]|——+|(?=(?:但是|但|不过|然而|并且|而且|(?<!因|从|进|转|反|继|然)而|且|只是|(?:同时|另外)(?='+subject.source+')))');
function misattributed(source,sentence) {
  if (!source.background || !source.layers) return false;
  const normalize=s=>compact(s).replace(/\p{P}/gu,'');
  const clauses=sentence.split(clauseSplit).filter(Boolean);
  const parts=clauses.map(normalize);
  const text=parts.join('');
  // Track the shortest span containing each quotation, including quotes split by punctuation.
  const starts=[];
  let offset=0;
  for (const part of parts) { starts.push(offset); offset+=part.length; }
  function trimAfterQuote(prefixClauses, clause, need) {
    let seen=0, cut=clause.length;
    for (let i=0;i<clause.length;i++) {
      if (!/\p{P}/u.test(clause[i]) && ++seen===need) { cut=i+1; break; }
    }
    const tail=clause.slice(cut);
    if (directTail.test(tail)) return { text:clause, hedged:true };
    const pre=stripCircumstance((prefixClauses+clause.slice(0,cut)).replace(/\[待核价\]/g,''));
    if (!attribution.test(pre) && !topicBreak.test(tail.replace(/^[”’"》』】]+/,''))) {
      const post=postAttribution.exec(tail);
      if (post) {
        let end=post.index+post[0].length;
        const suffix=/^(?:的(?!说法|承诺|约定|消息|内容)|[了过])+/.exec(tail.slice(end));
        if (suffix) end+=suffix[0].length;
        return directTail.test(tail.slice(end)) ? { text:clause, hedged:true } : { text:clause.slice(0,cut+end), hedged:false };
      }
    }
    return { text:clause.slice(0,cut), hedged:false };
  }
  function attributed(quote) {
    for (let pos=text.indexOf(quote);pos>=0;pos=text.indexOf(quote,pos+1)) {
      let first=starts.findLastIndex(start=>start<=pos);
      let last=starts.findLastIndex(start=>start<pos+quote.length);
      const quoteEnd=trimAfterQuote(clauses.slice(first,last).join(''),clauses[last],pos+quote.length-starts[last]);
      if (quoteEnd.hedged) continue;
      const spanText=(from,to)=>{
        const items=clauses.slice(from,to+1);
        if (to===last) items[items.length-1]=quoteEnd.text;
        return items.join('').replace(/\[待核价\]/g,'');
      };
      const base=spanText(first,last);
      const baseCore=stripCircumstance(base);
      if (!attribution.test(baseCore)) {
        if (conditional.test(baseCore) || uncertain.test(baseCore)) continue;
        let matched=false;
        for (let k=first-1;k>=0;k--) {
          const prev=stripCircumstance(clauses[k].replace(/[。！？!?：:\s]+$/u,''));
          if (openAttribution.test(prev)) { first=k; matched=true; break; }
          if (topicBreak.test(clauses[k]) || conditional.test(prev) || uncertain.test(prev) || attribution.test(prev)) break;
        }
        if (!matched) {
          const next=last+1<clauses.length ? stripCircumstance(clauses[last+1].replace(/[。！？!?：:\s]+$/u,'')) : '';
          if (next && openAttribution.test(next) && !/^(?:关于|至于|另外|同时)/.test(clauses[last+1])) last++;
          else continue;
        }
      }
      const target=spanText(first,last);
      const targetCore=stripCircumstance(target);
      if (conditional.test(targetCore) || uncertain.test(targetCore)) continue;
      let guarded=false;
      for (let k=first-1;k>=0;k--) {
        if (/如果|假如|(?<!主)要是|除非|^等(?:到)?/.test(clauses[k])) { guarded=true; break; }
        if (topicBreak.test(clauses[k])) break;
      }
      if (guarded) continue;
      return true;
    }
    return false;
  }
  const {messages=[],quotes=[],longTermFacts=[]}=source.layers;
  const material=[...messages,...quotes,...longTermFacts];
  return material.some(r=>{
    if (!r.backgroundOnly) return false;
    const raw=r.text || r.value || '';
    const quote=normalize(raw);
    if (quote.length<4) return false;
    if (!attributed(quote)) {
      if (!sentence.includes('[待核价]')) return false;
      // 同一金额解析器只替换原话中的金额位置，不能把占位符当任意文字通配符。
      let masked=raw;
      for (const {start,end} of scanAmounts(raw).reverse()) masked=masked.slice(0,start)+'［待核价］'+masked.slice(end);
      if (masked===raw || !attributed(normalize(masked))) return false;
    }
    return !material.some(other=>!other.backgroundOnly &&
      other.direction==='incoming' && normalize(other.text).includes(quote));
  });
}

function sentences(text) {
  return text.split(/(?<=[。！？!?；;\n])/u).filter(Boolean);
}

export function unsafeAdvice(source,text,draft=false) {
  if (!source?.guard) return false;
  return sentences(text).some(s=>{
    const value=compact(s);
    return violatesAction(source.guard,value,draft) || misattributed(source,value) ||
      Boolean(draft && source.policy?.blocksTime?.(value));
  });
}

export function screenAnswer(source,answer) {
  const drafts=(answer.drafts ?? []).filter(d=>!unsafeAdvice(source,d.text,true));
  const clean=sentences(answer.text).filter(s=>!unsafeAdvice(source,s)).join('').trim();
  if (/[\p{L}\p{N}]/u.test(clean)) return {...answer,text:clean,drafts};
  const text=source.guard.visitCancelled?'到访已取消，请先用微信文字核对客户当前意愿。':
    source.guard.textOnly?'请只用微信文字沟通，先核对客户的当前需求。':'请先核对原话、说话人和联系约定，再决定下一步。';
  return {...answer,text,drafts,refs:[],priceVerification:{citations:[],priceUnverified:false}};
}

// Bound serialized input. Restrictions, the user question and individual price rows remain intact.
export const maxContext=48000;
export function boundedContext(context) {
  if (!context.contactPolicy) return context;
  const {contactPolicy,longTermFacts,grade,gradeReason,portrait,messages,quotes,knowledge,...rest}=context;
  const result={contactPolicy,longTermFacts,grade,gradeReason,portrait,messages,quotes,...rest,knowledge};
  const tooLong=()=>JSON.stringify(result).length>maxContext;
  for (const key of ['turns','screenshots','messages','longTermFacts','quotes','knowledge']) {
    const rows=result[key];
    if (!Array.isArray(rows)) continue;
    const min=['knowledge','quotes','messages'].includes(key)?1:0;
    let length=rows.length;
    while (length>min && tooLong()) {
      length=Math.max(min,Math.floor(length*.75));
      result[key]=key==='knowledge'||key==='quotes'?rows.slice(0,length):rows.slice(rows.length-length);
    }
  }
  if (tooLong()) throw new RequestError(400,'上下文过长，请缩短本次补充材料',{code:'INVALID_ARGUMENT'});
  return result;
}
