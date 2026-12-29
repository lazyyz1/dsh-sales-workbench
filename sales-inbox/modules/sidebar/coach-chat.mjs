import { boundedContext, enforceContact, screenAnswer, unsafeAdvice } from './coach-facts.mjs';
import { randomUUID } from 'node:crypto';
import { businessTimezone } from '../../business-clock.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { sidebarKnowledge } from '../../feishu-reply-knowledge.mjs';
import { batchStampsCurrent, chatMaterials, materialsCurrent, referencesCurrent, reviewReferences } from './coach-chat-sources.mjs';
import { createCustomerAccess } from '../mobile-api/customer-access.mjs';
import { assertSalesTenant, boundedText, fields, invalid, missing, mobileTenantRoute, parameters, readSnapshot, wrongMethod } from '../mobile-api/shared.mjs';
import { changed, fingerprint } from './coach-chat-scope.mjs';
import { chatModeFor, listChats, readChat } from './coach-chat-store.mjs';
import { freshDirectSync, matchesDirectAnswer } from './coach-direct-answer.mjs';
import { canAnswerWithoutLookup, suggestions, resolveIntent, understandingContext } from './coach-chat-intent.mjs';
import { isOfficialPricingSource, pricingOptions, projectKnowledge, scanUnauthorizedPromises, screenUnauthorizedPromises } from './pricing-source-guard.mjs';
import { matchingStrategies, screensCoachStream } from './coach-model.mjs';
import { customerAmounts, stripKnowledgeMarkers, verifyPrices } from './coach-prices.mjs';
import { asksPrivate } from './knowledge-index.mjs';
import { attachBasis, verifyNextStep } from './coach-basis.mjs';
import { assertCurrentInternalDependencies, policyStamp, historyOutputGuard, currentCoachStamps, officialRefs, selectCoachTactics, stampsCurrent, withCoachTactics } from './coach-tactics.mjs';

const base = '/sales/m-api/coach/';
export const chatSpec = { path:base+'chat', kind:'exact', transport:'web', access:'team', bodyLimit:64*1024 };
const listSpec = { ...chatSpec, path:base+'conversations' };
const detailSpec = { ...listSpec, path:listSpec.path+'/:id', matcher:/^\/sales\/m-api\/coach\/conversations\/[\w.-]{1,128}$/ };
const suggestionSpec = { ...chatSpec, path:base+'suggestions' };
export const chatSpecs = [chatSpec, listSpec, detailSpec, suggestionSpec];

function customerKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(value)) throw invalid();
  return value;
}

export function parseChat(body) {
  fields(body, ['requestId','mode','question','pastedText','conversationId','customerId','batchIds','contextBatchIds','suggestionId','generation']);
  const { mode, customerId, batchIds = [], contextBatchIds = [], suggestionId, generation, conversationId } = body;
  const requestId = boundedText(body.requestId, 256);
  const question = boundedText(body.question === undefined ? '' : body.question, 2000, true);
  const pastedText = boundedText(body.pastedText === undefined ? '' : body.pastedText, 6000, true);
  if (customerId !== undefined) customerKey(customerId);
  if (mode !== undefined && mode !== 'knowledge' && mode !== 'reply') throw invalid();
  if (customerId && mode === 'knowledge') throw invalid();
  if (suggestionId !== undefined) boundedText(suggestionId, 128);
  if (generation !== undefined && (!Number.isSafeInteger(generation) || generation < 0)) throw invalid();
  if (!Array.isArray(batchIds) || !Array.isArray(contextBatchIds)) throw invalid();
  const ids = [...batchIds,...contextBatchIds];
  if (ids.length && !customerId || !ids.length && !question && !pastedText) throw invalid();
  for (const id of ids) boundedText(id, 256);
  return { requestId, question, pastedText, customerId, mode, batchIds, contextBatchIds, suggestionId, generation,
    conversationId:conversationId === undefined ? undefined : boundedText(conversationId,128) };
}

const snapshotClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone:businessTimezone, month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
function snapshotNote(sync) {
  const at=Date.parse(sync.syncedAt);
  if (!Number.isFinite(at)) return '\n部分资料未能及时刷新，当前参考的是较早的知识快照，请核实最新口径。';
  const {month,day,hour,minute}=Object.fromEntries(snapshotClock.formatToParts(at).map(p=>[p.type,p.value]));
  return '\n当前参考的是北京时间 '+month+' 月 '+day+' 日 '+hour+':'+minute+' 的知识快照，部分资料未能及时刷新，请核实最新口径。';
}

// 只拆出服务端原样追加的提示，兼容旧版 ISO 后缀，时间不参与正文核价。
function snapshotParts(row) {
  const sync=row.meta.knowledgeSync, text=row.answer.text;
  if (sync?.state!=='stale') return {body:text,note:''};
  const note=snapshotNote(sync);
  const legacy='\n当前参考的是 '+sync.syncedAt+' 的知识快照，部分资料未能及时刷新，请核实最新口径。';
  const suffix=[note,legacy].find(value=>text.endsWith(value));
  return {body:suffix ? text.slice(0,-suffix.length) : text,note};
}

function safeAdvice(answer) {
  const {nextStep,...rest}=answer;
  return {...rest,...(nextStep && !scanUnauthorizedPromises(nextStep).length && {nextStep}),
    drafts:(answer.drafts ?? []).filter(d=>!scanUnauthorizedPromises(d.text).length && !scanUnauthorizedPromises(d.label).length)};
}

// 生成完成后，快照可能在下次查看或重试前越过 5 分钟。只改变展示，不覆盖原始回执。
export function reviewDraftPrices(row,index,pricing={},currentStamps,now=Date.now) {
  if (!stampsCurrent(row,currentStamps)) throw changed();
  const reports=row.reports || [];
  const used=(row.references ?? []).flatMap(([ref,stamp])=>{
    const source=index.get(stamp);
    return source ? [projectKnowledge(source,{...source,ref},pricing)] : [];
  });
  const sync=used.find(source=>source.priceStale)?.sync;
  const fresh=used.filter(source=>!source.priceStale);
  // 只复核落库时已核准的引用，不能从别的句子、别的草稿或后续轮次借用依据。
  const answer=safeAdvice(row.answer);
  const accept=historyOutputGuard(row);
  if (row.tacticStamps) {
    if (answer.nextStep && (!accept(answer.nextStep) || !verifyNextStep(answer.nextStep))) delete answer.nextStep;
    answer.refs=officialRefs(answer.refs,used);
    answer.drafts=answer.drafts.filter(d=>accept(d.text) && (!d.label || accept(d.label)))
      .map(d=>({...d,refs:officialRefs(d.refs,used)}));
  }
  const relatedTexts=[answer.text,...answer.drafts.map(d=>d.text)];
  const drafts=answer.drafts.map(draft=>({...draft,...verifyPrices(draft.text,fresh,
    draft.priceVerification.citations,{...pricing,strict:true,reports,replay:true,productIds:row.products,question:row.user?.text,relatedTexts})}));
  const {body,note}=snapshotParts(row);
  if (answer.answerMode === 'official_direct') {
    // 旧回执只能复核，不能借新段落补签。任一依据失效时整条直返撤标并遮价。
    const currentSync=used.find(source=>source.sync)?.sync;
    const issuedAt=row.at ? ()=>Date.parse(row.at) : now;
    const valid=!row.stale && !answer.stale && !row.priceStale && !answer.priceStale &&
      freshDirectSync(row.meta.knowledgeSync,issuedAt) && freshDirectSync(currentSync,now) &&
      answer.priceVerification?.priceUnverified===false && Array.isArray(answer.priceVerification.citations) &&
      Array.isArray(answer.refs) && answer.refs.length && used.length===answer.refs.length && used.length===row.references.length &&
      answer.priceVerification.citations.every(ref=>answer.refs.includes(ref)) &&
      used.every(source=>answer.refs.includes(source.ref) && isOfficialPricingSource(source,pricing) &&
        source.pricingProducts?.every(product=>isOfficialPricingSource(product,pricing)) &&
        row.meta.knowledge.some(k=>k.ref===source.ref && k.url===source.url && k.title===source.title) &&
        freshDirectSync(source.sync,now));
    const verified=valid && matchesDirectAnswer(body,used) && verifyPrices(body,used,answer.priceVerification.citations,
      {...pricing,strict:true,partial:true,replay:true});
    if (verified && !verified.priceVerification.priceUnverified && verified.text===body) {
      return {...row,meta:{...row.meta,knowledgeSync:currentSync},answer:{...answer,...verified}};
    }
    delete answer.answerMode;
    const masked=verifyPrices(body,[],[],{...pricing,strict:true,partial:true,replay:true});
    return {...row,meta:{...row.meta,knowledgeSync:currentSync},answer:{...answer,
      text:masked.text+(currentSync?.state==='stale' ? snapshotNote(currentSync) : note),
      stale:true,drafts:[],priceVerification:{priceUnverified:true,citations:[]}}};
  }
  // 受控的冲突提示展示各方原价，不可作为已核价的报价或草稿。
  const reviewed=row.conflict && !pricing.pricingSourceGuard ? {text:screenUnauthorizedPromises(stripKnowledgeMarkers(body))} :
    verifyPrices(body,used,row.answer.priceVerification.citations,{...pricing,strict:true,partial:true,reports,replay:true,accept,question:row.user?.text});
  const text=reviewed.text+(sync ? snapshotNote(sync) : note);
  return {...row,meta:sync ? {...row.meta,knowledgeSync:sync} : row.meta,
    answer:{...answer,...reviewed,text,drafts}};
}

export const privateQueryNotice='军师不提供客户档案查询，请到客户档案里按权限查看。';

export async function answerChat({ options, personId, pricing=pricingOptions(options), input, prepared, turn, context, signal, send, check, open,
  lead, onSelection }) {
  const { generate, loadKnowledge, readProfile, understandingMs = 4500, timeoutMs = 60000 } = options;
  const { question, pastedText, customerId, suggestionId, generation, requestId } = input;
  const chatMode = chatModeFor(input.mode, customerId);
  const replyMode = chatMode === 'reply';
  const { messages, screenshots, turns, invalidated, version } = prepared;
  const products = (loadKnowledge.catalog?.() ?? readProfile?.()?.products ?? [])
    .filter(item=>isOfficialPricingSource(item,pricing)).map(({name,productId,aliases})=>({name,productId,aliases}));
  const privateQuery = !customerId && asksPrivate(question || pastedText);
  // 没有任何客户材料时照常查知识库，提示模型不要因缺画像拒答，并附上参考话术。
  const noProfile = !!customerId && !messages.length && !screenshots.length && !pastedText && !prepared.latestCall &&
    !prepared.layers?.longTermFacts.length && !Object.values(prepared.portrait ?? {}).some(field => field.value);
  Object.assign(context, { mode:'chat', replyMode, products, suggestionId, pastedText, ...(noProfile && {noProfile}) });
  const status = stage => send('status', { stage });
  await check();
  open();
  status('understanding');
  const short = AbortSignal.any([signal, AbortSignal.timeout(Math.min(understandingMs, Math.floor(timeoutMs / 4)))]);
  let model;
  try {
    if (!privateQuery) model = await whileActive(short, () => generate(boundedContext(understandingContext(context)), short, undefined, () => {}));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RequestError && ['MODEL_LIMIT','MODEL_PAUSED','SANDBOX_BLOCKED'].includes(error.code)) throw error;
  }
  await check();
  const intent = resolveIntent(context, model, !model && replyMode ? matchingStrategies(context) : []);
  status('searching');
  const result = privateQuery ? {knowledge:[],knowledgeStatus:'no-match'} : await whileActive(signal, () => sidebarKnowledge(loadKnowledge, {
    ...pricing, messages, question, pastedText, coach:{ turns, screenshots, suggestionId, intent, replyMode, hasCustomer:!!customerId },
  }));
  await check();
  const { knowledgeStatus, sync, differences } = result;
  Object.assign(context, { knowledge:result.knowledge, knowledgeStatus, knowledgeSync:sync && {state:sync.state},
    intent:{ ...intent, products:result.products || [] } });
  const missingFact=result.hit===false && !customerId && !intent.required && !canAnswerWithoutLookup(context);
  const blocked=privateQuery || result.privateQuery || missingFact || differences?.length;
  // 只有聊单可召回内部打法，未关联客户的材料不能当作 CRM 事实。
  const selection = replyMode && !blocked && selectCoachTactics(options,pricing,{...context,
    signalMessages:prepared.signalMessages,guard:prepared.guard,policy:prepared.policy,
    intent:{...intent,products:result.products?.length ? result.products : intent.products}},lead ?? null,personId);
  if (selection) onSelection?.(selection);
  const modelContext = withCoachTactics(context,selection);
  const {knowledge} = modelContext;
  const missingCalls = messages.filter(m => m.direction === 'system' && /原话未知|未取得转写/.test(m.text)).length;
  const meta = { conversationId:turn.conversationId, customerId:customerId ?? null, requestId, generation,
    ...(prepared.progress && {organizing:!prepared.progress.complete,progress:prepared.progress}),
    contextVersion:version, knowledgeStatus, knowledge:knowledge.map(({ ref,title,url }) => ({ ref,title,url })),
    ...(sync && {knowledgeSync:sync}),
    ...(missingCalls && { missingCalls }), ...(invalidated && { invalidatedReason:'context_changed' }) };
  send('meta',meta);
  status('answering');
  let answer;
  const screened=screensCoachStream(generate);
  const buffer=!screened || prepared.guard?.textOnly || prepared.guard?.visitCancelled;
  if (blocked) {
    const refs=[...new Set((differences || []).flat().map(row=>row.ref))];
    const text=privateQuery || result.privateQuery ? privateQueryNotice :
      refs.length && pricing.pricingSourceGuard ? '知识库中同一条件有不同报价，请先核对出处，暂不要对客报价。［待核价］' :
      refs.length ? '知识库中同一条件有不同报价，请先核对出处，暂不要对客报价。\n'+
      differences.map(group=>group.map(row=>row.name+' '+row.tier+' '+row.amount+'元'+(row.project?'（按工程量核定）':'')).join('，')).join('\n') :
      !privateQuery && sync && !['ready','partial','stale'].includes(sync.state) ? '知识库尚未就绪，暂时无法核实，请联系管理员检查同步状态。' :
      !privateQuery && sync?.state==='partial' ? '本次可读资料中没有查到，部分知识来源暂时无法读取。' : '本次可用的知识资料中没有查到。';
    const safe=screenUnauthorizedPromises(text);
    if (!buffer) await send('delta',{text:safe});
    answer={text:safe,refs,drafts:[],priceVerification:{priceUnverified:!!refs.length,citations:refs}};
  } else {
    // 只有内置逐句审核器可以边生成边发出正文。
    const deliver=buffer ? (name,data)=>name==='delta'?Promise.resolve():send(name,data) : send;
    // 仅内置解析器使用原始归因和联系限制，不写入模型上下文。
    const factSource=screened && prepared.guard ? {
      guard:prepared.guard,policy:prepared.policy,layers:prepared.layers,background:prepared.background,
    } : undefined;
    answer=await whileActive(signal, () => generate(boundedContext(modelContext), signal, deliver, () => {},pricing,factSource));
    if (!screened) {
      if (prepared.guard) answer=screenAnswer(prepared,answer);
      const settings={...pricing,strict:true,reports:customerAmounts(context,pricing),question,accept:selection?.allowOutput};
      const checkText=(item,partial)=>{
        const supplied=selection ? officialRefs(item.refs,knowledge) : item.refs ?? [];
        const checked=verifyPrices(item.text,knowledge,supplied,{...settings,partial});
        const refs=[...new Set([...supplied,...checked.priceVerification.citations])];
        return {...item,...checked,refs};
      };
      answer={...checkText(answer,true),drafts:safeAdvice(answer).drafts.map(d=>checkText(d,false))};
    }
  }
  answer=safeAdvice(attachBasis(prepared,answer));
  // 直返标识仅由服务端确定性路径签发。
  delete answer.answerMode;
  if (selection) {
    if (answer.nextStep && (!selection.allowOutput(answer.nextStep) || !verifyNextStep(answer.nextStep,prepared))) delete answer.nextStep;
    answer.drafts=answer.drafts.filter(d=>d.text.trim() && selection.allowOutput(d.text) && (!d.label || selection.allowOutput(d.label)));
  }
  if (prepared.guard) answer=screenAnswer(prepared,answer);
  if (buffer) await send('delta',{text:answer.text});
  if (sync?.state==='stale' && !result.privateQuery) {
    const text=snapshotNote(sync);
    await send('delta',{text});
    answer={...answer,text:answer.text+text};
  }
  const user = { messageId:randomUUID(), role:'user', text:question,
    attachments:{ pastedChars:[...pastedText].length, screenshotCount:new Set([...input.batchIds,...input.contextBatchIds]).size } };
  const used = new Set([...answer.refs,...answer.drafts.flatMap(draft => draft.refs)]);
  const added=knowledge.evidence?.filter(k=>used.has(k.ref)) || [];
  if (added.length) {
    meta.knowledge.push(...added.map(({ref,title,url})=>({ref,title,url})));
    send('meta',meta);
  }
  const references = (result.stamps ?? []).filter(([ref]) => used.has(ref));
  return { mode:chatMode, meta, user, answer:{ messageId:randomUUID(), ...answer }, excluded:prepared.excluded,
    ...(selection && {tacticStamps:selection.stamps}),
    ...(differences?.length && {conflict:true}),
    products:result.products, references, reports:customerAmounts(context,pricing),
    materialStamps:prepared.materialStamps, batchVersions:prepared.batchVersions };
}

export async function batchesCurrent(row, identity, customerId, confirmedBatch, wait) {
  for (const [batchId, version] of row.batchVersions) {
    const batch = await wait(() => confirmedBatch({ personId:identity.person.id, bindingId:identity.session.bindingId, customerId, batchId }));
    if (!batch || fingerprint(batch) !== version) return false;
  }
  return true;
}

export function historyAnswer(row, stale, index, pricing={},currentStamps,now=Date.now) {
  const { answer, at, meta } = row;
  if (!stampsCurrent(row,currentStamps)) return {messageId:answer.messageId,role:'assistant',at,stale:true,
    text:'参考资料已变化，请重新提问。',knowledge:[],refs:[],drafts:[],priceVerification:{priceUnverified:true,citations:[]}};
  const knowledgeChanged = !referencesCurrent(row,index);
  const info = { role:'assistant', at, knowledge:meta.knowledge };
  if (answer.answerMode==='official_direct' || !stale && !knowledgeChanged) {
    const source = stale || knowledgeChanged ? {...row,stale:true} : row;
    return safeAdvice({...reviewDraftPrices(source,index,pricing,currentStamps,now).answer,...info});
  }
  const shown = { ...answer, ...info };
  // 材料或依据变了，原话和下一步也不再作数。
  delete shown.quotes;
  delete shown.nextStep;
  if (row.tacticStamps) shown.refs=officialRefs(shown.refs,meta.knowledge ?? []);
  const {body,note}=snapshotParts(row);
  shown.text=screenUnauthorizedPromises(stripKnowledgeMarkers(body));
  // 已失效的建议不再提供可操作草稿。无法复核当时知识版本时也不展示旧金额。
  if (knowledgeChanged || row.reports?.length || pricing.pricingSourceGuard) {
    const remaining = (row.references ?? []).filter(([,stamp]) => index.has(stamp))
      .map(([ref,stamp]) => projectKnowledge(index.get(stamp),{...index.get(stamp),ref},pricing));
    Object.assign(shown, verifyPrices(body,remaining,answer.priceVerification.citations,{ ...pricing, strict:true, partial:true,
      reports:stale?[]:row.reports,replay:true,accept:historyOutputGuard(row) }));
    shown.priceVerification.priceUnverified ||= answer.priceVerification.priceUnverified;
  }
  return { ...shown, text:shown.text+note, stale:true, drafts:[] };
}

export function chatReadRoutes(options) {
  const { storage, mobileAuth, ratingFor, customerAccess = createCustomerAccess({ storage }), now = Date.now,
    loadKnowledge, confirmedBatch } = options;
  function authenticate(request) {
    const identity = mobileAuth(request);
    if (!['sales_pc','sales_wecom','sales_feishu'].includes(identity.session.sessionKind)) {
      throw new RequestError(403, '请使用销售会话', { code:'MOBILE_SCOPE_FORBIDDEN' });
    }
    assertSalesTenant(identity);
    return identity;
  }
  const handler = mobileTenantRoute(authenticate, async (request, identity, url) => {
    if (request.method !== 'GET') throw wrongMethod();
    function leadFor(id, hide = true) {
      const lead = storage.getCustomer(id)?.body;
      try {
        if (!lead?.crmV2 || lead.wecom?.removed) throw missing();
        customerAccess.authorize(lead, identity);
        if (isContactRestricted(lead, ratingFor?.(lead))) {
          throw new RequestError(409, '客户已设勿扰，军师不再给主动跟进建议', { code:'CONTACT_RESTRICTED' });
        }
        return lead;
      } catch (error) {
        if (hide && error instanceof RequestError) return null;
        throw error;
      }
    }
    if (url.pathname === suggestionSpec.path) {
      const { customerId } = parameters(url.searchParams,['customerId']);
      if (!customerId) return reply(200,{ items:suggestions() });
      return readSnapshot(storage, () => {
        const lead = leadFor(customerKey(customerId), false);
        const source=chatMaterials(lead,options);
        enforceContact(source);
        const {history,recordings,portrait}=source;
        const items = suggestions({ messages:history.slice(-30), portrait, stage:lead.crmV2.stage,
          hasIncomingChat:history.some(row => row.direction === 'incoming'), latestCall:recordings.some(row => row.kind !== 'markdown') });
        return reply(200,{ items:items.filter(item=>!unsafeAdvice(source,item.label+item.question)) });
      });
    }
    if (url.pathname === listSpec.path) {
      const params = parameters(url.searchParams,['customerId','cursor','limit']);
      if (params.customerId) customerKey(params.customerId);
      return readSnapshot(storage, () => reply(200, storage.read(db => listChats(db,now(),identity,params,leadFor))));
    }
    if (!detailSpec.matcher.test(url.pathname)) throw missing();
    parameters(url.searchParams, []);
    const conversationId = url.pathname.split('/').at(-1);
    const read = () => readSnapshot(storage, () => {
      identity = authenticate(request);
      return storage.read(db => readChat(db,now(),identity,conversationId,leadFor));
    });
    const { rows, customerId } = read();
    const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const wait = work => whileActive(deadline,work);
    const pricing=pricingOptions(options,identity.actor.tenantId);
    const expectedPolicy=rows.some(row=>row.tacticStamps?.length) ? policyStamp(options) : undefined;
    const index = await reviewReferences(rows,loadKnowledge,wait,pricing);
    const versions = new Map();
    for (const row of rows) {
      for (const batchId of row.batchVersions.keys()) {
        if (versions.has(batchId)) continue;
        const batch = await wait(() => confirmedBatch({ personId:identity.person.id,
          bindingId:identity.session.bindingId,customerId,batchId })).catch(() => null);
        versions.set(batchId,batch && fingerprint(batch));
      }
    }
    const { lead, rows:current, ...info } = read();
    const source = lead && chatMaterials(lead,options);
    const stamps = currentCoachStamps(options,pricing,current,identity.person.id);
    const messages = current.flatMap(row => {
      if (stampsCurrent(row,stamps)) assertCurrentInternalDependencies({options,identity,pricing,
        inheritedStamps:row.tacticStamps,expectedPolicy});
      const stale = !materialsCurrent(row,source) || !batchStampsCurrent(row,versions);
      return [{ ...row.user, at:row.at }, historyAnswer(row,stale,index,pricing,stamps,now)];
    });
    return reply(200, { ...info, messages });
  });
  return [listSpec,detailSpec,suggestionSpec].map(spec => [spec.path,handler]);
}

// 即使注入的读取器没有取消接口，也要及时结束等待、释放会话和计时器。
export async function whileActive(signal, work) {
  signal.throwIfAborted();
  const stopped = Promise.withResolvers();
  const abort = () => stopped.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const result = await Promise.race([stopped.promise, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    })]);
    signal.throwIfAborted();
    return result;
  } finally { signal.removeEventListener('abort', abort); }
}
