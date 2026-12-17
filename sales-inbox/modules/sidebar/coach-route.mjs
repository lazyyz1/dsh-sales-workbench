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
import { boundedText, fields, invalid, jsonBody, missing, mobileTenantRoute, parameters, wrongMethod } from '../mobile-api/shared.mjs';

export const coachRouteSpec = { path: '/sales/m-api/sidebar/coach', kind: 'exact', transport: 'web', access: 'team', bodyLimit: 64 * 1024 };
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

function parseInput(body) {
  fields(body, ['customerId', 'corpId', 'externalId', 'pastedText', 'question', 'batchIds', 'preset']);
  const { customerId, corpId, externalId, pastedText = '', question = '', batchIds = [] } = body;
  if (corpId !== undefined && !validWeComId(corpId) || externalId !== undefined && !validWeComId(externalId)) throw invalid();
  if (customerId !== undefined && (typeof customerId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(customerId))) throw invalid();
  if (!customerId && !(corpId && externalId) || externalId && !corpId || !Array.isArray(batchIds) ||
      batchIds.some(id => typeof id !== 'string' || !id.trim())) throw invalid();
  return { corpId, customerId: customerId ?? weComCustomerId(corpId, externalId), externalId, batchIds, preset: body.preset,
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

export function createCoachRoute({ storage, mobileAuth, customerAccess = createCustomerAccess({ storage }), budget, chatWorkspace, loadKnowledge, generate, dossiers, readRecordings, readProfile,
  ratingFor, confirmedBatch = () => null, now = Date.now, streams = activeStreamsFor(storage, now), timeoutMs = 60_000, log = () => {} }) {
  return mobileTenantRoute(request => mobileAuth(request, { customer: true }), async (request, identity, url) => {
    if (request.method !== 'POST') throw wrongMethod();
    parameters(url.searchParams, []);
    const { customerId, corpId, externalId, pastedText, question, batchIds, preset } = parseInput(await jsonBody(request, coachRouteSpec.bodyLimit));
    const currentLead = (streaming = false) => {
      const current = mobileAuth(request, { customer: true });
      const lead = storage.getCustomer(customerId)?.body;
      if (!lead || (corpId && lead.wecom?.corpId !== corpId) || (externalId && lead.wecom?.externalId !== externalId)) {
        throw streaming ? accessLost() : missing();
      }
      try { customerAccess.authorize(lead, current); }
      catch (error) {
        if (streaming && error instanceof RequestError) throw accessLost();
        throw error;
      }
      if (lead.wecom.removed) throw streaming ? accessLost() : missing();
      if (isContactRestricted(lead, ratingFor?.(lead))) {
        throw new RequestError(409, '客户已设勿扰，军师不再给主动跟进建议', { code: 'CONTACT_RESTRICTED' });
      }
      return lead;
    };
    currentLead();
    if (preset !== undefined && (typeof preset !== 'string' || !Object.hasOwn(presetQuestions, preset))) throw invalid();
    const promptQuestion = question && preset
      ? question + '\n补充参考（以用户问题为先）：' + presetQuestions[preset]
      : question || presetQuestions[preset] || '';
    if (request.signal.aborted) throw disconnected();
    const started = now();
    const registration = streams.register({ ...identity.session, personId: identity.person.id, customerId });
    const local = new AbortController();
    const lifetime = AbortSignal.any([request.signal, registration.signal, local.signal]);
    const response = Promise.withResolvers();
    let output, heartbeat, cancelled = false, charCount = [...pastedText, ...question].length;
    function event(name, data) {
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
    async function prepare(deadline) {
      const signal = AbortSignal.any([deadline, lifetime]);
      const screenshots = [];
      for (const batchId of batchIds) {
        const batch = await whileActive(signal, () => confirmedBatch({ personId: identity.person.id,
          bindingId: identity.session.bindingId, customerId, batchId }));
        if (typeof batch?.text !== 'string') throw new RequestError(409, '截图批次尚未确认', { code: 'BATCH_NOT_CONFIRMED' });
        screenshots.push(batch.text);
        charCount += [...batch.text].length;
      }
      signal.throwIfAborted();
      currentLead();
      return screenshots;
    }
    async function run(deadline, screenshots) {
      const signal = AbortSignal.any([deadline, lifetime]);
      const lead = currentLead();
      const facts = chatWorkspace.customerFactsCompact(lead);
      const history = chatWorkspace.readMessages(lead);
      let recordings = [];
      try { recordings = readRecordings?.(lead) ?? []; } catch { /* 录音暂不可读时保留缺口 */ }
      const sequence = coachSequence(history,recordings);
      // Long images can put the relevant call outside the usual 30-message window.
      const recent = sequence.messages.slice(-30);
      const earlier = sequence.messages.slice(0,-30);
      const centres = earlier.flatMap((m,i) => m.direction === 'system' ? [i] : []).slice(-3);
      const nearby = earlier.filter((_,i) => centres.some(n => Math.abs(i-n)<=2));
      const messages = [...nearby,...recent].map(({ at, direction, text }) => ({ at,direction,text }));
      const missingCalls = messages.filter(m => m.direction === 'system' && /原话未知|未取得转写/.test(m.text)).length;
      const { knowledge, knowledgeStatus } = await whileActive(signal,
        () => sidebarKnowledge(loadKnowledge, { messages, pastedText, question: promptQuestion }));
      const current = currentLead();
      const customer = crmCardView(current, facts, { now: now() });
      // 画像、录音读取失败只少一块上下文，不影响出话术。
      const optional = read => { try { return read(); } catch { return undefined; } };
      const portrait = optional(() => coachPortrait(dossiers?.view(current)));
      const latestCall = optional(() => latestTranscript(recordings.filter(row => !sequence.linked.has(row.id))));
      const products = readProfile?.()?.products?.map(product => product?.name).filter(name => typeof name === 'string' && name.trim());
      const context = { customer, messages, pastedText, screenshots, question: promptQuestion, knowledge,
        hasIncomingChat: facts?.incomingCount > 0 || history.some(row => row.direction === 'incoming' && row.text?.trim()),
        ...(customer.stage && { stage: customer.stage }), grade: customer.grade.grade, systemTags: customer.systemTags,
        ...(portrait && { portrait }), ...(latestCall && { latestCall }), ...(products?.length && { products }) };
      const meta = { customerId, ...(missingCalls && {missingCalls}), knowledge: knowledge.map(({ ref, title, url }) => ({ ref, title, url })),
        evidenceCoverage: customer.actionBucket.evidenceCoverage, knowledgeStatus, ...(preset && { preset }) };
      let sentence = '';
      function flush() {
        if (sentence) event('delta', { text: verifyPrices(sentence, knowledge).text });
        sentence = '';
      }
      function send(name, data) {
        signal.throwIfAborted();
        try { currentLead(true); }
        catch (error) {
          local.abort(error);
          throw error;
        }
        if (name !== 'delta') {
          flush();
          return event(name, data);
        }
        // 每个上游片段仍校验权限，金额可能跨片段，只在句末或换段时出站。
        for (const part of data.text.split(/(?<=[。！？；\n])/)) {
          sentence += part;
          if (/[。！？；\n]$/.test(part)) flush();
        }
      }
      const items = await whileActive(signal, () => generate(context, signal, send, () => open(meta)));
      currentLead(true);
      flush();
      return screenDrafts(items, knowledge);
    }
    async function serve() {
      let code = 'OK';
      try {
        const items = await budget.run(identity.actor, run, { timeoutMs, prepare });
        lifetime.throwIfAborted();
        currentLead(true);
        event('drafts', { items });
        event('done', {});
      } catch (cause) {
        let error = cause;
        if (request.signal.aborted || cancelled) error = disconnected();
        else if (registration.signal.aborted) {
          const reason = registration.signal.reason;
          error = new RequestError(403, '会话或客户访问权限已变化', {
            code: typeof reason === 'string' && /^(?:MOBILE_[A-Z_]+|CUSTOMER_ACCESS_REVOKED)$/.test(reason) ? reason : 'MOBILE_ACCESS_REVOKED',
          });
        }
        if (!(error instanceof RequestError)) error = new RequestError(502, '模型服务暂不可用', { code: 'AI_UPSTREAM_ERROR' });
        code = error.code;
        local.abort(error);
        if (!output) response.reject(error);
        else if (!cancelled) event('error', { code, message: error.message });
      } finally {
        clearInterval(heartbeat);
        registration.release();
        if (output && !cancelled) output.close();
        try { log({ customerId, charCount, elapsedMs: now() - started, code }); } catch { /* 日志故障不影响关流。 */ }
      }
    }
    void serve();
    return response.promise;
  }, missing);
}
