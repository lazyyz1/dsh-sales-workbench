import { enforceContact } from './coach-facts.mjs';
import { coachTacticsEnabled, coachPlaybookEnabled } from '../merge/auto-filing-policy.mjs';
import { assertCurrentInternalDependencies, policyStamp, currentCoachStamps, officialRefs, selectCoachTactics, stampsCurrent, withCoachTactics } from './coach-tactics.mjs';
import { randomUUID } from 'node:crypto';
import { coachConversations, fingerprint, changed } from './coach-conversations.mjs';
import { batchStampsCurrent, chatMaterials, coachTimeline, latestTranscript, materialsCurrent,
  referencesCurrent, reviewReferences } from './coach-chat-sources.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { reply } from '../../core/http.mjs';
import { salesCoachScreenshotPath, COACH_SCREENSHOT_MAX_BYTES } from './coach-upload.mjs';
import { withScreenshotBody, screenshotTranscript } from './coach-screenshot.mjs';
import { withVoiceBody, salesVoicePath, transcribeVoice, VOICE_INPUT_MAX_BYTES } from '../voice-input/index.mjs';
import { createCustomerAccess } from '../mobile-api/customer-access.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { sidebarKnowledge } from '../../feishu-reply-knowledge.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { activeStreamsFor } from '../auth/active-streams.mjs';
import { projectPortrait } from '../crm-v2/portrait.mjs';
import { crmCardView } from '../crm-v2/view.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { beginChat, previousTurns } from './coach-chat-store.mjs';
import { tryDirectAnswer } from './coach-direct-answer.mjs';
import { asksPrivate } from './knowledge-index.mjs';
import { canAnswerWithoutLookup } from './coach-chat-intent.mjs';
import { answerChat, batchesCurrent, parseChat, privateQueryNotice, reviewDraftPrices, whileActive } from './coach-chat.mjs';
import { isOfficialPricingSource, pricingOptions, scanUnauthorizedPromises } from './pricing-source-guard.mjs';
import { createPriceStream, stripKnowledgeMarkers, verifyPrices } from './coach-prices.mjs';
import { assertSalesTenant, boundedText, fields, invalid, jsonBody, missing, mobileTenantRoute, parameters, wrongMethod } from '../mobile-api/shared.mjs';

export const coachRouteSpec = { path: '/sales/m-api/sidebar/coach', kind: 'exact', transport: 'web', access: 'team', bodyLimit: 64 * 1024 };
export const generalCoachRouteSpec = { ...coachRouteSpec, path: '/sales/m-api/coach/general' };
export const voiceRouteSpec = { ...coachRouteSpec, path:salesVoicePath, bodyLimit:VOICE_INPUT_MAX_BYTES };
export const coachScreenshotRouteSpec = { ...coachRouteSpec, path:salesCoachScreenshotPath, bodyLimit:COACH_SCREENSHOT_MAX_BYTES };

function coachUploadRoute({ mobileAuth, matchesDesktopLogin }, processUpload) {
  const denied = () => new RequestError(403, '请重新核对销售登录身份', { code:'MOBILE_SCOPE_FORBIDDEN' });
  function authenticate(request) {
    const current = mobileAuth(request);
    const { session } = current;
    if (!['sales_pc','sales_wecom','sales_feishu'].includes(session.sessionKind) ||
        ((session.sessionKind === 'sales_pc' || session.origin === 'pc') && !matchesDesktopLogin(request.headers.get('cookie'), session))) throw denied();
    return current;
  }
  const handle = mobileTenantRoute(authenticate, async (request, identity, url) => {
    if (request.method !== 'POST') throw wrongMethod();
    parameters(url.searchParams, []);
    const personId = identity.person.id, tenantKey = identity.actor.tenantId;
    const { tokenHash, sessionKind } = identity.session;
    function reverify() {
      const current = authenticate(request);
      assertSalesTenant(current, denied);
      if (current.person.id !== personId || current.actor.tenantId !== tenantKey ||
          current.session.tokenHash !== tokenHash || current.session.sessionKind !== sessionKind) throw denied();
      identity.actor.assertCurrent();
    }
    return processUpload(request, { personId, tenantKey }, reverify, denied);
  });
  return async request => {
    const response = await handle(request);
    response.headers.set('cache-control','private, no-store');
    return response;
  };
}

export function createVoiceRoute(options) {
  return coachUploadRoute(options, (request, owner, reverify) =>
    withVoiceBody(request, voiceRouteSpec.bodyLimit, async buffer => {
      reverify();
      const result = await transcribeVoice(options.voiceInput, buffer, owner, request.signal);
      reverify();
      return reply(200, result);
    }));
}

export function createCoachScreenshotRoute(options) {
  const { screenshotVlm, now = Date.now } = options;
  const windows = new Map();
  return coachUploadRoute(options, async (request, { tenantKey, personId }, reverify, denied) => {
    const employee = request.headers.get('x-sales-employee-id');
    if (employee !== null && employee !== personId) throw denied();
    const key = JSON.stringify([tenantKey, personId]);
    const at = now(), cutoff = at - 60_000;
    for (const [id, times] of windows) if (times.at(-1) <= cutoff) windows.delete(id);
    const recent = (windows.get(key) ?? []).filter(time => time > cutoff);
    if (recent.length >= 12) throw new RequestError(429, '截图识别过于频繁，请稍后重试', { code:'RATE_LIMITED' });
    windows.set(key, [...recent, at]);

    function verifyActive() {
      try { reverify(); } catch { throw denied(); }
    }
    return withScreenshotBody(request, async image => {
      verifyActive();
      if (options.available && !options.available())
        throw new RequestError(503, '截图识别暂不可用', { code:'AI_DISABLED' });
      let parsed;
      try {
        parsed = await screenshotVlm.parse(image, request.signal, { kind:'coach-ephemeral' });
      } finally {
        verifyActive();
      }
      return reply(200, screenshotTranscript(parsed));
    });
  });
}

const batchUnavailable = () => new RequestError(409, '截图批次尚未确认', { code: 'BATCH_NOT_CONFIRMED' });
const disconnected = () => new RequestError(499, '客户端已断开', { code: 'CLIENT_DISCONNECTED' });
const accessLost = () => new RequestError(403, '客户访问权限已变化', { code: 'CUSTOMER_ACCESS_REVOKED' });
const encoder = new TextEncoder();
const presetQuestions = Object.freeze({
  icebreak: '给出五个自然的破冰问题，帮助了解客户现状。',
  pain_call: '如何挖出客户当前最想解决的痛点，并征得同意约一次电话？',
  objection: '客户嫌贵或觉得太远时，怎样回应并约定下一步？',
  group_lock: '如何确认团报人数、意向和锁位条件，并约定确认动作？',
  after_call: '怎样根据最近一次通话写巩固留言，复述需求并确认下一步？',
});

function parseInput(body, general) {
  const common = ['conversationId', 'requestId', 'question'];
  fields(body, general ? common : [...common, 'customerId', 'corpId', 'externalId', 'pastedText', 'batchIds', 'contextBatchIds', 'preset', 'generation']);
  const requestId = !general && body.requestId === undefined ? randomUUID() : boundedText(body.requestId, 256);
  const conversationId = body.conversationId === undefined ? undefined : boundedText(body.conversationId, 128);
  if (general) return { mode:'general', requestId, conversationId, question:boundedText(body.question, 65536) };
  const { customerId, corpId, externalId, pastedText = '', question = '', batchIds = [], contextBatchIds = [], generation = 0 } = body;
  if (!Number.isSafeInteger(generation) || generation < 0 || !Array.isArray(contextBatchIds)) throw invalid();
  if (corpId !== undefined && !validWeComId(corpId) || externalId !== undefined && !validWeComId(externalId)) throw invalid();
  if (customerId !== undefined && (typeof customerId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(customerId))) throw invalid();
  if (!customerId && !(corpId && externalId) || externalId && !corpId || !Array.isArray(batchIds) ||
      [...batchIds, ...contextBatchIds].some(id => typeof id !== 'string' || !id.trim())) throw invalid();
  return { mode:'customer', conversationId, requestId, generation, contextBatchIds, corpId, customerId: customerId ?? weComCustomerId(corpId, externalId), externalId, batchIds, preset: body.preset,
    pastedText: boundedText(pastedText, 6000, true), question: boundedText(question, 300, true) };
}

const truncate = (text, limit) => [...text].slice(0, limit).join('');

function coachPortrait(view) {
  if (!view?.fields) return;
  const { fields } = projectPortrait(view);
  return Object.fromEntries(Object.entries(fields).map(([key, { value, state }]) =>
    [key, { value: truncate(value, 60), state }]));
}

function screenDrafts(items, knowledge, question, pricing) {
  const safe = [];
  const relatedTexts=[question,...items.map(item=>item.text)];
  for (const item of items) {
    const text=stripKnowledgeMarkers(item.text);
    const { hits } = scanTextRedlines(text);
    if (hits.some(hit => hit.level === 'P0') || scanUnauthorizedPromises(text).length) continue;
    const redline = hits.map(({ level, category }) => ({ level, category }));
    const checked = verifyPrices(text, knowledge, item.refs,{...pricing,relatedTexts});
    const refs=[...new Set([...item.refs,...checked.priceVerification.citations])];
    safe.push({ ...item, refs, ...checked, ...(redline.length && { redline }) });
  }
  if (!safe.length) throw new RequestError(422, '草稿含违规承诺，已拦截，请换个问法', { code: 'DRAFTS_BLOCKED' });
  return safe;
}

export function createChatRoute(options) {
  return createRoute(options, false, true);
}

export function createCoachRoute(options) {
  return createRoute(options, false);
}

export function createGeneralCoachRoute(options) {
  return createRoute(options, true);
}

function createRoute(options, generalOnly, chat = false) {
  const { storage, mobileAuth, customerAccess = createCustomerAccess({ storage }), budget, chatWorkspace, loadKnowledge,
  generate, dossiers, readRecordings, readProfile, ratingFor, confirmedBatch = () => null, now = Date.now,
  streams = activeStreamsFor(storage, now), timeoutMs = 60_000, log = () => {} } = options;
  const begin = coachConversations(storage, now);
  function authenticate(request) {
    const current = mobileAuth(request, { customer: !generalOnly });
    const { sessionKind } = current.session;
    if (sessionKind !== 'sales_wecom' && (generalOnly || !['sales_pc', 'sales_feishu'].includes(sessionKind))) {
      throw new RequestError(403, '请使用销售会话', { code: 'MOBILE_SCOPE_FORBIDDEN' });
    }
    return current;
  }
  return mobileTenantRoute(authenticate, async (request, identity, url) => {
    if (request.method !== 'POST') throw wrongMethod();
    parameters(url.searchParams, []);
    const body = await jsonBody(request, coachRouteSpec.bodyLimit);
    const input = chat ? parseChat(body) : parseInput(body, generalOnly);
    const pricing=pricingOptions(options,identity.actor.tenantId);
    const personId=identity.person.id;
    const anyInternal=()=>coachTacticsEnabled(options.sourceEnv) || coachPlaybookEnabled(options.sourceEnv,personId);
    const expectedPolicy=anyInternal() ? policyStamp(options) : undefined;
    const general = generalOnly || chat && !input.customerId;
    const { customerId, corpId, externalId, pastedText = '', question, batchIds = [], contextBatchIds = [],
      preset, generation, requestId } = input;
    function currentLead(streaming = false) {
      const current = authenticate(request);
      assertSalesTenant(current);
      if (identity.person.id !== current.person.id || current.session.bindingId !== identity.session.bindingId ||
          identity.actor.tenantId !== current.actor.tenantId) throw accessLost();
      if (general) return;
      const lead = storage.getCustomer(customerId)?.body;
      if (!lead?.crmV2 || lead.wecom?.removed || (corpId && (current.session.corpId !== corpId || lead.wecom?.corpId !== corpId)) ||
          (externalId && lead.wecom?.externalId !== externalId)) throw streaming ? accessLost() : missing();
      try { customerAccess.authorize(lead, current); }
      catch (error) {
        if (streaming && error instanceof RequestError) throw accessLost();
        throw error;
      }
      if (isContactRestricted(lead, ratingFor?.(lead))) {
        throw new RequestError(409, '客户已设勿扰，军师不再给主动跟进建议', { code:'CONTACT_RESTRICTED' });
      }
      return lead;
    }
    currentLead();
    if (preset !== undefined && (typeof preset !== 'string' || !Object.hasOwn(presetQuestions, preset))) throw invalid();
    const promptQuestion = question && preset
      ? question + '\n补充参考（以用户问题为先）：' + presetQuestions[preset]
      : question || presetQuestions[preset] || '';
    if (request.signal.aborted) throw disconnected();
    const started = now();
    const turn = chat ? beginChat(storage, now, identity, input) : begin(identity, input);
    let registration;
    try { registration = streams.register({ ...identity.session, personId: identity.person.id, customerId }); }
    catch (error) { turn.release(); throw error; }
    const local = new AbortController();
    const lifetime = AbortSignal.any([request.signal, registration.signal, local.signal]);
    const response = Promise.withResolvers();
    const events = [];
    let output, heartbeat, watchdog, cancelled = false, charCount = [...pastedText, ...question].length;
    function event(name, data) {
      if (['delta','answer','drafts'].includes(name) && (selection || inheritedStamps?.length)) checkedLead();
      if (!chat) events.push([name, data]);
      output.enqueue(encoder.encode('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n'));
    }
    function open(meta) {
      const body = new ReadableStream({
        start(controller) { output = controller; },
        cancel() { cancelled = true; local.abort(disconnected()); },
      });
      if (meta) event('meta', meta);
      heartbeat = setInterval(() => output.enqueue(encoder.encode(': heartbeat\n\n')), 15_000);
      response.resolve(new Response(body, { headers: {
        'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no',
      } }));
    }
    // 通用模式不读取客户、画像、录音或截图。
    function materials(lead) {
      if (general) return { sourceVersion:fingerprint(['general',turn.conversationId]), messages:[] };
      if (chat) return chatMaterials(lead, options);
      const history = chatWorkspace.readMessages(lead);
      let recordings = [];
      try { recordings = readRecordings?.(lead) ?? []; } catch { /* 读取失败时保留通话缺口 */ }
      return { sourceVersion:fingerprint([lead, history, recordings]), history, recordings };
    }
    const requested = new Set([...batchIds, ...contextBatchIds]);
    let prepared, knowledgeVersion, selection, inheritedStamps;
    function select(value) {
      selection = value;
      checkpoint = undefined;
    }
    function readBatch(batchId, signal) {
      return identity.session.bindingId && whileActive(signal, () => confirmedBatch({
        personId:identity.person.id, bindingId:identity.session.bindingId, customerId, batchId }));
    }
    function screenshotTexts(batches) {
      const screenshots = [], seen = new Set();
      for (const batch of batches.values()) {
        const text = batch.evidence ? batch.evidence.filter(row => {
          if (seen.has(row.id)) return false;
          seen.add(row.id);
          return true;
        }).map(row => row.text).join('\n') : batch.text;
        if (text) screenshots.push(text);
        charCount += [...text].length;
      }
      return screenshots;
    }
    async function prepareChat(signal) {
      const rows = turn.saved ? [turn.saved] : turn.previousRows;
      const ids = new Set(requested);
      for (const row of rows) for (const id of row.batchVersions.keys()) ids.add(id);
      const batches = new Map(), versions = new Map();
      for (const id of ids) {
        const batch = await readBatch(id,signal);
        if (typeof batch?.text !== 'string' || !batch.text.trim()) {
          if (requested.has(id) || turn.saved) throw batchUnavailable();
          continue;
        }
        batches.set(id,batch);
        versions.set(id,fingerprint(batch));
      }
      currentLead();
      const reviewSignal = AbortSignal.any([signal,AbortSignal.timeout(5000)]);
      const index = await reviewReferences(rows,loadKnowledge,work => whileActive(reviewSignal,work),pricing);
      signal.throwIfAborted();
      const source = general ? null : chatMaterials(currentLead(),options,promptQuestion);
      enforceContact(source);
      const excluded = [];
      const stamps = currentCoachStamps(options,pricing,rows,personId);
      const valid = rows.filter(row => {
        if (stampsCurrent(row,stamps) && materialsCurrent(row,source) && referencesCurrent(row,index) && batchStampsCurrent(row,versions)) return true;
        excluded.push(row.answer.messageId);
        return false;
      });
      if (turn.saved && excluded.length) throw changed();
      const turns = turn.saved ? [] : previousTurns(valid.map(row=>reviewDraftPrices(row,index,pricing,stamps,now)));
      const kept = valid.slice(0,turns.length);
      const carried = turn.saved ? valid : kept;
      const inherited = new Set(carried.flatMap(row=>row.tacticStamps ?? []));
      if (inherited.size) inheritedStamps = [...inherited];
      const active = new Set(requested);
      for (const row of carried) for (const id of row.batchVersions.keys()) active.add(id);
      for (const id of batches.keys()) if (!active.has(id)) { batches.delete(id); versions.delete(id); }
      const materialStamps = turn.saved?.materialStamps ?? source?.materialStamps ?? [];
      // 流中还要保护本次带入的旧回答，落库时只记本轮直接使用的原始材料。
      const liveStamps = new Set(materialStamps);
      for (const row of kept) for (const stamp of row.materialStamps ?? []) liveStamps.add(stamp);
      const invalidated = excluded.some(id => !rows[0]?.excluded?.includes(id));
      prepared = { messages:[], ...source, turns, screenshots:screenshotTexts(batches), batchVersions:versions,
        replay:turn.saved && reviewDraftPrices(turn.saved,index,pricing,stamps,now),
        materialStamps, liveStamps:[...liveStamps], excluded, invalidated,
        version:fingerprint([turn.conversationId,materialStamps,[...versions]]) };
      return prepared;
    }
    async function prepare(deadline) {
      const signal = AbortSignal.any([deadline, lifetime]);
      if (chat) return prepareChat(signal);
      const source = materials(currentLead());
      const prior = turn.saved ?? turn.previous;
      let invalidated = prior && prior.sourceVersion !== source.sourceVersion;
      if (prior?.tacticStamps && !stampsCurrent(prior,currentCoachStamps(options,pricing,[prior],personId))) invalidated = true;
      const batches = new Map(), batchVersions = new Map();
      const inherited = !invalidated && prior ? prior.batchVersions.keys() : [];
      for (const batchId of new Set([...requested, ...inherited])) {
        const batch = await readBatch(batchId,signal);
        if (typeof batch?.text !== 'string' || !batch.text.trim()) {
          if (requested.has(batchId) || turn.saved) throw batchUnavailable();
          invalidated = true;
        } else {
          const version = fingerprint(batch);
          if (prior?.batchVersions.has(batchId) && prior.batchVersions.get(batchId) !== version) invalidated = true;
          batchVersions.set(batchId, version);
          batches.set(batchId, batch);
        }
      }
      if (invalidated && turn.saved) throw changed();
      if (!invalidated) inheritedStamps = prior?.tacticStamps;
      if (invalidated) for (const id of batches.keys()) {
        if (!requested.has(id)) { batchVersions.delete(id); batches.delete(id); }
      }
      const screenshots = screenshotTexts(batches);
      signal.throwIfAborted();
      const current = currentLead();
      if (requested.size && materials(current).sourceVersion !== source.sourceVersion) throw changed();
      prepared = { ...source, ...(!general && coachTimeline(source.history, source.recordings)), screenshots, batchVersions, invalidated,
        version:fingerprint([source.sourceVersion, [...batchVersions]]),
        turns: !invalidated && turn.previous ? turn.previous.history : [] };
      return prepared;
    }
    async function knowledgeFor(signal) {
      const result = general && asksPrivate(question) ? {knowledgeStatus:'no-match',knowledge:[],privateQuery:true} :
        await whileActive(signal, () => sidebarKnowledge(loadKnowledge, {
        ...pricing, messages:prepared.messages, pastedText, question,
        coach:{ turns:turn.saved?.searchTurns ?? prepared.turns, screenshots:prepared.screenshots, suggestionId:preset,hasCustomer:!general },
      }));
      // 旧协议按原事件原样重放。守卫或快照变化时拒绝旧回执，不能直接回放旧 delta。
      const version = ['p15a',pricing,result,result.knowledge.evidence,result.knowledge.catalog];
      if (anyInternal() && !result.privateQuery && !result.differences?.length &&
          !(result.hit===false && !canAnswerWithoutLookup({question,turns:prepared.turns}))) {
        const lead = checkedLead();
        const customer = lead && crmCardView(lead,chatWorkspace.customerFactsCompact(lead),{now:now()});
        select(selectCoachTactics(options,pricing,{knowledge:result.knowledge,question,suggestionId:preset,
          messages:prepared.messages,signalMessages:prepared.selected,grade:customer?.grade.grade,stage:customer?.stage,systemTags:customer?.systemTags,
          intent:{products:result.products},screenshots:prepared.screenshots,pastedText},lead,personId));
        if (selection) {
          if (selection.usedPlaybook) version.push(selection.tacticLinks,selection.playbookLinks,selection.stamps);
          else version.push(selection.tacticLinks.map(({caseId,version})=>[caseId,version]),selection.stamps);
          knowledgeVersion = fingerprint(version);
          return {...result,knowledge:selection.parts.officialKnowledge};
        }
      }
      knowledgeVersion = fingerprint(version);
      return result;
    }
    // 其他连接提交看 data_version，同一连接的提交看 total_changes()。
    // 只在有写入时重读材料，避免每个模型分块都装载全部录音与聊天。
    let checkpoint, checkpointDb, dependencyProof;
    function checkedLead() {
      const lead = currentLead(true);
      if (!general || selection || inheritedStamps) {
        const { db, stamp } = storage.read?.(db => ({ db, stamp:db.prepare(
          'SELECT data_version || char(58) || total_changes() AS stamp FROM pragma_data_version').get().stamp })) ?? {};
        if (stamp === undefined || db !== checkpointDb || stamp !== checkpoint) {
          dependencyProof={};
          const fresh = materials(lead);
          if (chat ? !general && !prepared.liveStamps.every(stamp => fresh.available.has(stamp))
            : fresh.sourceVersion !== prepared.sourceVersion) throw changed();
          checkpointDb = db;
          checkpoint = stamp;
        }
        assertCurrentInternalDependencies({options,identity,selection,inheritedStamps,pricing,storage,now,
          expectedPolicy,checkpoint:dependencyProof});
      }
      return lead;
    }
    async function checkBatches(signal) {
      if (!await batchesCurrent(prepared, identity, customerId, confirmedBatch, work => whileActive(signal, work))) throw changed();
      signal.throwIfAborted();
      checkedLead();
    }
    async function tryDirect(deadline) {
      const signal = AbortSignal.any([deadline, lifetime]);
      const result = turn.saved ? prepared.replay :
        await whileActive(signal, () => tryDirectAnswer({ input, prepared, turn, pricing, loadKnowledge, now }));
      await checkBatches(signal);
      return result;
    }
    async function runChat(context, signal, lead) {
      // 其他进程写入、评级拒联等没有本进程的提交回调，等待上游时也要取消。
      watchdog = setInterval(() => {
        try { checkedLead(); }
        catch (error) { local.abort(error); }
      }, 1500);
      const send = (name, data) => {
        signal.throwIfAborted();
        if (name === 'delta') return checkBatches(signal).then(() => event(name, data));
        checkedLead();
        event(name, data);
      };
      const result = await answerChat({ options, personId, pricing, input, prepared, turn, context, signal, lead, onSelection:select,
        send, check:() => checkBatches(signal), open });
      await checkBatches(signal);
      return result;
    }
    async function run(deadline) {
      const signal = AbortSignal.any([deadline, lifetime]);
      const { messages, history, recordings, sequence, screenshots, turns, version, invalidated } = prepared;
      const { knowledge, knowledgeStatus, sync, privateQuery, hit } = chat ? {} : await knowledgeFor(signal);
      const current = checkedLead();
      const context = { question:promptQuestion, knowledge, turns, ...(sync && {spaceKnowledge:{state:sync.state}}) };
      const meta = { conversationId:turn.conversationId, requestId, contextVersion:version,
        knowledge:knowledge?.map(({ ref, title, url }) => ({ ref, title, url })), knowledgeStatus, ...(sync && {knowledgeSync:sync}) };
      const cited=new Set();
      function supplement() {
        const used=knowledge.evidence?.filter(k=>cited.has(k.ref)) || [];
        if (used.length) event('meta',{...meta,knowledge:[...meta.knowledge,...used.map(({ref,title,url})=>({ref,title,url}))]});
      }
      if (chat && general) return runChat(context, signal);
      if (general) {
        if (privateQuery || hit===false && !canAnswerWithoutLookup(context)) {
          const text=privateQuery ? privateQueryNotice : '当前可读的知识资料没有命中，请核对资料范围。';
          open(meta);
          event('delta',{text});
          return {refs:[],...verifyPrices(text,[],[],pricing)};
        }
        context.mode = meta.mode = 'general';
        const result = await whileActive(signal, () => generate(withCoachTactics(context,selection), signal, undefined, () => open(meta)));
        if (selection) checkedLead();
        // 等完整引用到齐后核价，跨帧金额也不能以原文提前出站。
        const refs=selection ? officialRefs(result.refs,knowledge) : result.refs;
        const answer = { refs, ...verifyPrices(result.text, knowledge, refs,
          {...pricing,draft:false,partial:true,accept:selection?.allowOutput}) };
        if (selection && !answer.text.trim()) throw new RequestError(422,'回答包含内部材料，请换个问法',{code:'DRAFTS_BLOCKED'});
        for (const ref of answer.priceVerification.citations) cited.add(ref);
        answer.refs=[...new Set([...answer.refs,...cited])];
        supplement();
        for (const text of answer.text.match(/[\s\S]{1,160}/gu)) {
          signal.throwIfAborted();
          checkedLead();
          event('delta', { text });
        }
        return answer;
      }
      const missingCalls = messages.filter(m => m.direction === 'system' && /原话未知|未取得转写/.test(m.text)).length;
      const facts = chatWorkspace.customerFactsCompact(current);
      const customer = crmCardView(current, facts, { now:now() });
      const optional = read => { try { return read(); } catch { return undefined; } };
      const portrait = chat ? prepared.portrait : optional(() => coachPortrait((dossiers?.legacyView ?? dossiers?.view)?.(current)));
      const latestCall = chat ? prepared.latestCall : optional(() => latestTranscript(recordings.filter(row => !sequence.linked.has(row.id))));
      const products = !chat && (loadKnowledge.catalog?.() ?? readProfile?.()?.products)?.filter(p=>isOfficialPricingSource(p,pricing)).map(product => product?.name).filter(name => typeof name === 'string' && name.trim());
      Object.assign(context, { customer, messages, pastedText, screenshots,
        hasIncomingChat: facts?.incomingCount > 0 || history.some(row => row.direction === 'incoming' && row.text?.trim()),
        ...(customer.stage && { stage:customer.stage }), grade:customer.grade.grade, systemTags:customer.systemTags,
        ...(portrait && { portrait }), ...(latestCall && { latestCall }), ...(products?.length && { products }) });
      if (chat) return runChat(Object.assign(context,prepared.layers), signal, current);
      Object.assign(meta, { customerId, generation, ...(invalidated && { invalidatedReason:'context_changed' }),
        ...(missingCalls && { missingCalls }), evidenceCoverage:customer.actionBucket.evidenceCoverage, ...(preset && { preset }) });
      const stream=createPriceStream(knowledge,selection ? {...pricing,accept:selection.allowOutput} : pricing);
      function deliver(chunks) {
        for (const {text,priceVerification} of chunks) {
          for (const ref of priceVerification.citations) cited.add(ref);
          signal.throwIfAborted();
          checkedLead();
          event('delta',{text});
        }
      }
      function flush() {
        deliver(stream.finish(false));
      }
      function send(name, data) {
        signal.throwIfAborted();
        checkedLead();
        if (name !== 'delta') {
          flush();
          return event(name, data);
        }
        deliver(stream.push(data.text));
      }
      const items = await whileActive(signal, () => generate(withCoachTactics(context,selection), signal, send, () => open(meta)));
      checkedLead();
      flush();
      const candidates=selection ? items.filter(item=>selection.allowOutput(item.text))
        .map(({id,text,refs})=>({id,text,refs:officialRefs(refs,knowledge)})) : items;
      const drafts=screenDrafts(candidates,knowledge,promptQuestion,pricing);
      for (const d of drafts) for (const ref of d.priceVerification.citations) cited.add(ref);
      supplement();
      return { items:drafts };
    }
    async function replay() {
      const timer = new AbortController();
      const timeout = setTimeout(() => timer.abort(new RequestError(504, '复核超时', { code:'AI_TIMEOUT' })), timeoutMs);
      try {
        await prepare(timer.signal);
        if (chat) {
          const { meta, answer } = prepared.replay;
          const signal = AbortSignal.any([timer.signal,lifetime]);
          await checkBatches(signal);
          open(meta);
          event('delta', { text:answer.text });
          event('answer', answer);
          event('done', {});
          return;
        }
        await knowledgeFor(AbortSignal.any([timer.signal,lifetime]));
        checkedLead();
        if (knowledgeVersion !== turn.saved.knowledgeVersion) throw changed();
        for (const [name, data] of turn.saved.events) {
          lifetime.throwIfAborted();
          checkedLead();
          if (name === 'meta' && !output) open(data);
          else event(name,data);
        }
      } finally { clearTimeout(timeout); }
    }
    async function serve() {
      let code = 'OK';
      try {
        // 直返回执重放也受 AI 开关和身份复验保护，不重新占额或改写原回执。
        const directReplay = chat && general && turn.saved?.answer.answerMode === 'official_direct';
        if (turn.saved && !directReplay) return await replay();
        const result = await budget.run(identity.actor, run, { timeoutMs, prepare, ...(chat && general && { tryDirect }) });
        lifetime.throwIfAborted();
        checkedLead();
        const tacticStamps = [...new Set([...(inheritedStamps ?? []),...(selection?.stamps ?? [])])];
        if (chat) {
          if (tacticStamps.length) result.tacticStamps = tacticStamps;
          if (!directReplay) turn.finish(result, checkedLead);
          if (directReplay || result.answer.answerMode === 'official_direct') {
            open(result.meta);
            event('delta', { text:result.answer.text });
          }
          event('answer', result.answer);
          event('done', {});
          return;
        }
        event(general ? 'answer' : 'drafts', result);
        event('done', {});
        const answer = events.filter(([name]) => name === 'delta').map(([,data]) => data.text).join('');
        const exchange = { question:promptQuestion, answer:truncate(answer, 2000),
          ...(!general && { pastedText, drafts:result.items.map(item => item.text) }) };
        checkedLead();
        turn.finish({ events, knowledgeVersion, searchTurns:prepared.turns, sourceVersion:prepared.sourceVersion, batchVersions:prepared.batchVersions,
          tacticStamps,
          history:[...prepared.turns,exchange] });
      } catch (cause) {
        let error = cause;
        if (request.signal.aborted || cancelled) error = disconnected();
        else if (registration.signal.aborted) {
          const reason = registration.signal.reason;
          error = new RequestError(403, '会话或客户访问权限已变化', {
            code: typeof reason === 'string' && /^(?:MOBILE_[A-Z_]+|CUSTOMER_ACCESS_REVOKED)$/.test(reason) ? reason : 'MOBILE_ACCESS_REVOKED',
          });
        }
        if (!(error instanceof RequestError)) error = new RequestError(502, '模型服务暂不可用', { code:'AI_UPSTREAM_ERROR' });
        code = error.code;
        local.abort(error);
        if (!output) response.reject(error);
        else if (!cancelled) event('error', { code, message:error.message });
      } finally {
        try { turn.release(); } catch { /* 进程异常时由租约过期清理 */ }
        clearInterval(heartbeat);
        clearInterval(watchdog);
        registration.release();
        if (output && !cancelled) output.close();
        try { log({ customerId, charCount, elapsedMs:now()-started, code }); } catch { /* 日志故障不影响关流。 */ }
      }
    }
    void serve();
    return response.promise;
  }, generalOnly ? undefined : missing);
}
