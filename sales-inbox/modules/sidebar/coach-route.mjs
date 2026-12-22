import { randomUUID } from 'node:crypto';
import { coachConversations, fingerprint, changed } from './coach-conversations.mjs';
import { coachSequence } from '../../call-context.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { createCustomerAccess } from '../mobile-api/customer-access.mjs';
import { validWeComId, weComCustomerId } from '../../wecom-leads.mjs';
import { sidebarKnowledge } from '../../feishu-reply-knowledge.mjs';
import { isContactRestricted } from '../../purchase-grading.mjs';
import { activeStreamsFor } from '../auth/active-streams.mjs';
import { projectPortrait } from '../crm-v2/portrait.mjs';
import { crmCardView } from '../crm-v2/view.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { verifyPrices } from './coach-model.mjs';
import { assertSalesTenant, boundedText, fields, invalid, jsonBody, missing, mobileTenantRoute, parameters, wrongMethod } from '../mobile-api/shared.mjs';

export const coachRouteSpec = { path: '/sales/m-api/sidebar/coach', kind: 'exact', transport: 'web', access: 'team', bodyLimit: 64 * 1024 };
export const generalCoachRouteSpec = { ...coachRouteSpec, path: '/sales/m-api/coach/general' };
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

function latestTranscript(rows) {
  for (const row of rows ?? []) {
    if (row?.revokedAt || row?.state === 'revoked' || !row?.transcript) continue;
    const { text } = row.transcript;
    const keyPoints = row.transcript.keyPoints ?? row.keyPoints;
    const source = [row.transcript.summary, row.summary,
      Array.isArray(keyPoints) ? keyPoints.filter(point => typeof point === 'string').join('\n') : keyPoints, text]
      .find(value => typeof value === 'string' && value.trim());
    if (source) return { occurredAt: row.occurredAt, duration: row.duration, summary: truncate(source.trim(), 600) };
  }
}

function screenDrafts(items, knowledge) {
  const safe = [];
  for (const item of items) {
    const { hits } = scanTextRedlines(item.text);
    if (hits.some(hit => hit.level === 'P0')) continue;
    const redline = hits.map(({ level, category }) => ({ level, category }));
    const checked = verifyPrices(item.text, knowledge, item.refs);
    safe.push({ ...item, ...checked, ...(redline.length && { redline }) });
  }
  if (!safe.length) throw new RequestError(422, '草稿含违规承诺，已拦截，请换个问法', { code: 'DRAFTS_BLOCKED' });
  return safe;
}

// 即使注入的读取器没有取消接口，也要及时结束等待、释放会话和计时器。
async function whileActive(signal, work) {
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

export function createCoachRoute(options) {
  return createRoute(options, false);
}

export function createGeneralCoachRoute(options) {
  return createRoute(options, true);
}

function createRoute({ storage, mobileAuth, customerAccess = createCustomerAccess({ storage }), budget, chatWorkspace, loadKnowledge,
  generate, dossiers, readRecordings, readProfile, ratingFor, confirmedBatch = () => null, now = Date.now,
  streams = activeStreamsFor(storage, now), timeoutMs = 60_000, log = () => {} }, general) {
  const begin = coachConversations(storage, now);
  function authenticate(request) {
    const current = mobileAuth(request, { customer: !general });
    const { sessionKind } = current.session;
    if (sessionKind !== 'sales_wecom' && (general || sessionKind !== 'sales_pc')) {
      throw new RequestError(403, '请使用销售会话', { code: 'MOBILE_SCOPE_FORBIDDEN' });
    }
    return current;
  }
  return mobileTenantRoute(authenticate, async (request, identity, url) => {
    if (request.method !== 'POST') throw wrongMethod();
    parameters(url.searchParams, []);
    const input = parseInput(await jsonBody(request, coachRouteSpec.bodyLimit), general);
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
    const turn = begin(identity, input);
    let registration;
    try { registration = streams.register({ ...identity.session, personId: identity.person.id, customerId }); }
    catch (error) { turn.release(); throw error; }
    const local = new AbortController();
    const lifetime = AbortSignal.any([request.signal, registration.signal, local.signal]);
    const response = Promise.withResolvers();
    const events = [];
    let output, heartbeat, cancelled = false, charCount = [...pastedText, ...question].length;
    function event(name, data) {
      events.push([name, data]);
      output.enqueue(encoder.encode('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n'));
    }
    function open(meta) {
      const body = new ReadableStream({
        start(controller) { output = controller; },
        cancel() { cancelled = true; local.abort(disconnected()); },
      });
      event('meta', meta);
      heartbeat = setInterval(() => output.enqueue(encoder.encode(': heartbeat\n\n')), 15_000);
      response.resolve(new Response(body, { headers: {
        'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no',
      } }));
    }
    // 通用入口不读取客户、画像、录音或截图，两个入口只共用身份、限额、知识和流控制。
    function materials(lead) {
      if (general) return { sourceVersion:fingerprint(['general',turn.conversationId]), messages:[] };
      const history = chatWorkspace.readMessages(lead);
      let recordings = [];
      try { recordings = readRecordings?.(lead) ?? []; } catch { /* 读取失败时保留通话缺口 */ }
      return { sourceVersion:fingerprint([lead, history, recordings]), history, recordings };
    }
    function timeline({ history, recordings }) {
      const sequence = coachSequence(history, recordings);
      const recent = sequence.messages.slice(-30);
      const earlier = sequence.messages.slice(0,-30);
      const centres = earlier.flatMap((m,i) => m.direction === 'system' ? [i] : []).slice(-3);
      const nearby = earlier.filter((_,i) => centres.some(n => Math.abs(i-n)<=2));
      const messages = [...nearby,...recent].map(({ at, direction, text }) => ({ at,direction,text }));
      return { messages, sequence };
    }
    const requested = new Set([...batchIds, ...contextBatchIds]);
    let prepared, knowledgeVersion;
    async function prepare(deadline) {
      const signal = AbortSignal.any([deadline, lifetime]);
      const source = materials(currentLead());
      const prior = turn.saved ?? turn.previous;
      let invalidated = prior && prior.sourceVersion !== source.sourceVersion;
      const batches = new Map(), batchVersions = new Map();
      const inherited = !invalidated && prior ? prior.batchVersions.keys() : [];
      for (const batchId of new Set([...requested, ...inherited])) {
        const batch = identity.session.bindingId && await whileActive(signal, () => confirmedBatch({
          personId: identity.person.id, bindingId: identity.session.bindingId, customerId, batchId }));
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
      const screenshots = [], seen = new Set();
      for (const [id, batch] of batches) {
        if (invalidated && !requested.has(id)) { batchVersions.delete(id); continue; }
        const text = batch.evidence ? batch.evidence.filter(row => {
          if (seen.has(row.id)) return false;
          seen.add(row.id);
          return true;
        }).map(row => row.text).join('\n') : batch.text;
        if (text) screenshots.push(text);
        charCount += [...text].length;
      }
      signal.throwIfAborted();
      const current = currentLead();
      if (requested.size && materials(current).sourceVersion !== source.sourceVersion) throw changed();
      prepared = { ...source, ...(!general && timeline(source)), screenshots, batchVersions, invalidated,
        version:fingerprint([source.sourceVersion, [...batchVersions]]),
        turns: !invalidated && turn.previous ? turn.previous.history : [] };
      return prepared;
    }
    async function knowledgeFor(signal) {
      const result = await whileActive(signal, () => sidebarKnowledge(loadKnowledge, {
        messages: prepared.messages, pastedText, question:promptQuestion,
      }));
      knowledgeVersion = fingerprint(result);
      return result;
    }
    // 其他连接提交看 data_version，同一连接的提交看 total_changes()。
    // 只在有写入时重读材料，避免每个模型分块都装载全部录音与聊天。
    let checkpoint;
    function checkedLead() {
      const lead = currentLead(true);
      if (!general) {
        const stamp = storage.read?.(db => db.prepare(
          'SELECT data_version || char(58) || total_changes() AS stamp FROM pragma_data_version').get().stamp);
        if (stamp === undefined || stamp !== checkpoint) {
          if (materials(lead).sourceVersion !== prepared.sourceVersion) throw changed();
          checkpoint = stamp;
        }
      }
      return lead;
    }
    async function run(deadline) {
      const signal = AbortSignal.any([deadline, lifetime]);
      const { messages, history, recordings, sequence, screenshots, turns, version, invalidated } = prepared;
      const { knowledge, knowledgeStatus } = await knowledgeFor(signal);
      const current = checkedLead();
      const context = { question:promptQuestion, knowledge, turns };
      const meta = { conversationId:turn.conversationId, requestId, contextVersion:version,
        knowledge:knowledge.map(({ ref, title, url }) => ({ ref, title, url })), knowledgeStatus };
      if (general) {
        context.mode = meta.mode = 'general';
        const result = await whileActive(signal, () => generate(context, signal, undefined, () => open(meta)));
        // 等完整引用到齐后核价，跨帧金额也不能以原文提前出站。
        const answer = { refs:result.refs, ...verifyPrices(result.text, knowledge, result.refs) };
        for (const text of answer.text.match(/[\s\S]{1,160}/gu)) {
          signal.throwIfAborted();
          currentLead(true);
          event('delta', { text });
        }
        return answer;
      }
      const missingCalls = messages.filter(m => m.direction === 'system' && /原话未知|未取得转写/.test(m.text)).length;
      const facts = chatWorkspace.customerFactsCompact(current);
      const customer = crmCardView(current, facts, { now:now() });
      const optional = read => { try { return read(); } catch { return undefined; } };
      const portrait = optional(() => coachPortrait(dossiers?.view(current)));
      const latestCall = optional(() => latestTranscript(recordings.filter(row => !sequence.linked.has(row.id))));
      const products = readProfile?.()?.products?.map(product => product?.name).filter(name => typeof name === 'string' && name.trim());
      Object.assign(context, { customer, messages, pastedText, screenshots,
        hasIncomingChat: facts?.incomingCount > 0 || history.some(row => row.direction === 'incoming' && row.text?.trim()),
        ...(customer.stage && { stage:customer.stage }), grade:customer.grade.grade, systemTags:customer.systemTags,
        ...(portrait && { portrait }), ...(latestCall && { latestCall }), ...(products?.length && { products }) });
      Object.assign(meta, { customerId, generation, ...(invalidated && { invalidatedReason:'context_changed' }),
        ...(missingCalls && { missingCalls }), evidenceCoverage:customer.actionBucket.evidenceCoverage, ...(preset && { preset }) });
      let sentence = '';
      function flush() {
        if (sentence) event('delta', { text:verifyPrices(sentence, knowledge).text });
        sentence = '';
      }
      function send(name, data) {
        signal.throwIfAborted();
        checkedLead();
        if (name !== 'delta') {
          flush();
          return event(name, data);
        }
        for (const part of data.text.split(/(?<=[。！？；\n])/)) {
          sentence += part;
          if (/[。！？；\n]$/.test(part)) flush();
        }
      }
      const items = await whileActive(signal, () => generate(context, signal, send, () => open(meta)));
      checkedLead();
      flush();
      return { items:screenDrafts(items, knowledge) };
    }
    async function replay() {
      const timer = new AbortController();
      const timeout = setTimeout(() => timer.abort(new RequestError(504, '复核超时', { code:'AI_TIMEOUT' })), timeoutMs);
      try {
        await prepare(timer.signal);
        await knowledgeFor(AbortSignal.any([timer.signal,lifetime]));
        checkedLead();
        if (knowledgeVersion !== turn.saved.knowledgeVersion) throw changed();
        for (const [name, data] of turn.saved.events) {
          lifetime.throwIfAborted();
          currentLead(true);
          if (name === 'meta') open(data);
          else event(name,data);
        }
      } finally { clearTimeout(timeout); }
    }
    async function serve() {
      let code = 'OK';
      try {
        if (turn.saved) return await replay();
        const result = await budget.run(identity.actor, run, { timeoutMs, prepare });
        lifetime.throwIfAborted();
        checkedLead();
        event(general ? 'answer' : 'drafts', result);
        event('done', {});
        const answer = events.filter(([name]) => name === 'delta').map(([,data]) => data.text).join('');
        const exchange = { question:promptQuestion, answer:truncate(answer, 2000),
          ...(!general && { pastedText, drafts:result.items.map(item => item.text) }) };
        turn.finish({ events, knowledgeVersion, sourceVersion:prepared.sourceVersion, batchVersions:prepared.batchVersions,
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
        turn.release();
        clearInterval(heartbeat);
        registration.release();
        if (output && !cancelled) output.close();
        try { log({ customerId, charCount, elapsedMs:now()-started, code }); } catch { /* 日志故障不影响关流。 */ }
      }
    }
    void serve();
    return response.promise;
  }, general ? undefined : missing);
}
