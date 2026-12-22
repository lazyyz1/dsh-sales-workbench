import { unsafeAdvice } from './modules/sidebar/coach-facts.mjs';
import { withFactPortrait } from './customer-dossier.mjs';
import { filterFinancial, forViewer } from './customer-finance.mjs';
import { coachSequence } from './call-context.mjs';
import { legacyArchiveActor } from './followup-events.mjs';
import { actorId, assertActorCurrent, can, canReadOwner, canWriteOwner, hasAllScope } from './core/authorization.mjs';
import { RequestError } from './core/request-error.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { workbenchFor } from './store/index.mjs';
import { join } from 'node:path';
import { projectionValue } from './store/projection.mjs';
import { createCustomerMemory, formalContext, contextHash, contactPolicy, retainAnalysisHistory } from './customer-ai-context.mjs';
import { dossierContext } from './customer-dossier.mjs';
import { generateChatWorkspaceAnalysis } from './profile.mjs';
import { CustomerAnalysisError } from './customer-analysis.mjs';
import { isContactRestricted } from './purchase-grading.mjs';
import { redactConversationText } from './sales-grading.mjs';

class WorkspaceError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const outcomes = new Set(['有推进', '已成交', '已流失', '待确认']);
const levels = new Set(['高', '中', '低', '未知']);
const withSpeaker = item => item.kind === 'placeholder' ? { ...item, text: redactConversationText(
  item.direction === 'outgoing' ? '[销售发送了一条非文本消息]' : '[客户发送了一条非文本消息]') } : item;
const withRedactedLink = item => item?.kind === 'link' ? { ...item, text: redactConversationText(item.text) } : item;

function projectPortrait(result) {
  const list = values => Array.isArray(values) ? values.map(value => text(value, 140)).filter(Boolean).slice(0, 4) : [];
  return {
    intent: levels.has(result.intent) ? result.intent : '未知',
    urgency: levels.has(result.urgency) ? result.urgency : '未知',
    budget: text(result.budget, 80) || '未提及',
    decisionMaker: text(result.decisionMaker, 80) || '未提及',
    needs: list(result.needs),
    objections: list(result.objections),
  };
}

function projectCase(item) {
  const { id, title, outcome, situation, action, lesson, tags, status, reviewedAt } = item;
  return { id, title, outcome, situation, action, lesson, tags, status, reviewedAt };
}

function findCases(cases, messages, followups) {
  const narrative = [...messages.slice(-24), ...followups.slice(0, 4)].map(item => item.text).join('\n');
  return cases.filter(item => item.status === 'published')
    .map(item => ({ item, matches: item.tags.filter(tag => narrative.includes(tag)).length }))
    .filter(result => result.matches > 0).sort((a, b) => b.matches - a.matches)
    .slice(0, 3).map(result => projectCase(result.item));
}

export function createChatWorkspace({
  folder, loadLeads, generate = generateChatWorkspaceAnalysis, loadFeishuReplyKnowledge, findMember,
  readRecordings, screenshotMessages, evidenceMessages = screenshotMessages ?? (() => []), dossierFor, gradeOf, gradeView, unifiedAnalysis,
  generateCaseDraft, getLead = id => loadLeads().find(lead => lead.id === id),
}) {
  mkdirSync(folder, { recursive: true });
  const storage = () => workbenchFor(folder);
  const remember = createCustomerMemory(join(folder, 'customer-long-term-facts.json'));

  function state() {
    return projectionValue([state], readState);
  }
  const readState = () => ({ analyses: [], cases: [], ...storage().readFile('chat-workspace.json', {}) });

  function changeState(mutate) {
    return storage().transaction(() => {
      const data = readState();
      mutate(data);
      storage().writeFile('chat-workspace.json', data);
    });
  }

  function scope(actor) {
    const leads = loadLeads();
    return scopeFromLeads(actor, leads);
  }

  function readable(actor, lead) {
    return actor.customers ? actor.customers.access(lead) : canReadOwner(actor, lead.owner?.id);
  }

  function scopeFromLeads(actor, leads) {
    leads = leads.filter(lead => !lead.owner?.id?.startsWith('unclaimed-'));
    const owners = new Map();
    for (const lead of leads) if (lead.owner && readable(actor, lead)) owners.set(lead.owner.id, lead.owner.name);
    const id = actorId(actor);
    if (!hasAllScope(actor) && !owners.has(id)) {
      const member = findMember?.(id);
      if (!member) throw new WorkspaceError(403, '销售身份无效，请重新登录');
      owners.set(id, member.name);
    }
    return {
      allowed: leads.filter(lead => readable(actor, lead)),
      roles: [{ id: 'manager', name: '老板' }, ...Array.from(owners, ([id, name]) => ({ id, name }))],
    };
  }

  function combinedMessages(lead, through) {
    const rows = evidenceMessages(lead);
    return through == null ? rows : projectionValue([combinedMessages, rows, through], () =>
      rows.filter(row => Date.parse(row.at) <= through));
  }

  function readMessages(lead, _data, forContext = true, through) {
    const rows = combinedMessages(lead, through);
    return projectionValue([readMessages, rows, forContext], () => rows.map(message => ({
      ...(forContext ? withSpeaker(message) : message), from: message.kind === 'call' ? '系统' : message.direction === 'outgoing' ? '我' : '客户',
    })));
  }

  function customerFacts(lead, data, through) {
    const rows = readMessages(lead, data, false, through);
    return projectionValue([customerFacts, rows], () => summarizeMessages(rows));
  }

  function customerFactsCompact(lead, data) {
    const rows = readMessages(lead, data, false);
    return projectionValue([customerFactsCompact, rows], () => summarizeMessages(rows, true));
  }

  function summarizeMessages(messages, compact = false) {
    if (messages.some(row => row.kind === 'call')) messages = messages.filter(row => row.kind !== 'call');
    const outgoingCount = messages.filter(message => message.direction === 'outgoing').length;
    const dated = messages.filter(message => message.timeEstimated !== true);
    const outgoing = dated.filter(message => message.direction === 'outgoing');
    return {
      count: messages.length, incomingCount: messages.length - outgoingCount, outgoingCount,
      lastAt: dated.at(-1)?.at ?? '', firstOutgoingAt: outgoing[0]?.at ?? '',
      lastOutgoingAt: outgoing.at(-1)?.at ?? '', lastIncomingAt: dated.findLast(message => message.direction !== 'outgoing')?.at ?? '',
      version: compact ? '' : createHash('sha256').update(JSON.stringify(messages)).digest('hex'),
      recent: messages.slice(compact ? -1 : -24),
    };
  }

  function context(lead, data, persist = false, includeDossier = true, through) {
    const allMessages = combinedMessages(lead, through);
    const messages = allMessages.slice(-250);
    const customerContext = formalContext(lead, gradeOf);
    const dossier = includeDossier && dossierFor?.(lead, allMessages);
    if (dossier) customerContext.dossier = dossierContext(dossier);
    const manualFacts = (lead.events || []).filter(item => item.type === 'follow' && !item.revokedAt && item.actor !== legacyArchiveActor)
      .map(item => ({ id: item.id || contextHash([item.actor, item.occurredAt || item.at, item.text]),
        at: item.occurredAt || item.at, text: item.text, source: 'manual' }));
    const kinds = { budget: 'budget', need: 'needs', decision: 'decision' };
    const longTermFacts = remember(lead, [...allMessages, ...manualFacts], persist)
      .filter(item => !kinds[item.kind] || !Object.hasOwn(customerContext.dossier || {}, kinds[item.kind]));
    const followups = (lead.events || []).filter(item => item.type === 'follow' && !item.revokedAt).slice(0, 12).map(item => ({
      at: item.occurredAt || item.at, author: item.actor, text: item.text, nextAt: item.nextAt || '', source: '人工跟进',
    }));
    const cases = findCases(data.cases, messages, followups);
    const knowledge = storage().readFile('chat-product-notes.json', []).slice(0, 12)
      .map(item => ({ title: text(item.title, 80), body: text(item.body, 1000) }))
      .filter(item => item.title && item.body);
    const unified = includeDossier ? unifiedAnalysis?.() : null;
    const portrait = withFactPortrait(unified?.latest(lead),dossier);
    const analysis = portrait && portrait.signature === unified.signature(lead) ? portrait : null;
    const signature = createHash('sha256').update(JSON.stringify({
      messages, followups, cases, knowledge, customerContext, longTermFacts,
      history: dossier?.history?.done, historyVersion: dossier?.history?.rule, analysisId: analysis?.id,
    })).digest('hex');
    return { messages, followups, cases, knowledge, signature, customerContext, longTermFacts, analysis, dossier };
  }

  function readCustomerContext(lead, persist) {
    const { customerContext, longTermFacts } = context(lead,state(),persist);
    return { ...customerContext, longTermFacts };
  }

  function readAnalysisContext(lead, persist, through) {
    const { customerContext, longTermFacts } = context(lead, state(), persist, false, through);
    return { ...customerContext, longTermFacts };
  }

  const evidenceVersion = item => contextHash([item.at, item.direction, item.text]);
  function evidenceIsCurrent(lead, bindingKey, versions) {
    // 旧归档复盘不能作为当前证据发布。
    if (bindingKey || !versions?.length) return false;
    const messages = new Map(combinedMessages(lead).map(item => [item.id, evidenceVersion(item)]));
    return versions.every(row => messages.get(row.id) === row.version);
  }

  function chatCustomer(lead) {
    const { count, lastAt } = customerFacts(lead);
    // 聊单页用 bound 筛选有聊天证据的客户，和归档绑定无关。
    return {
      id: lead.id, name: lead.name, owner: lead.owner?.name ?? '待分派', source: lead.source,
      stage: lead.stage, nextAt: lead.nextAt, bound: count > 0, count, lastAt,
    };
  }

  function archiveStatus(actor) {
    scope(actor);
    return { readable: false, linkedCustomers: 0, messageCount: 0 };
  }

  function view(actor, leadId, employee = actorId(actor), single = false) {
    const direct = single && leadId ? getLead(leadId) : null;
    if (actor.customers && leadId) actor.customers.requireCustomer(direct ?? getLead(leadId));
    if (single && !direct) throw new WorkspaceError(404, '在当前账号下找不到这张客户卡');
    if (direct && !readable(actor, direct)) throw new WorkspaceError(403, '无权访问当前客户聊天原文');
    const { allowed, roles } = single ? scopeFromLeads(actor, [direct]) : scope(actor);
    const lead = allowed.find(item => item.id === leadId) || allowed[0];
    if (leadId && lead?.id !== leadId) {
      if (getLead(leadId)) throw new WorkspaceError(403, '无权访问当前客户聊天原文');
      throw new WorkspaceError(404, '在当前账号下找不到这张客户卡');
    }
    const data = state();
    const customers = allowed.map(chatCustomer);
    const detail = lead ? context(lead, data) : null;
    if (lead) actor.customers?.audit(lead, 'evidence');
    const selected = lead ? customers.find(item => item.id === lead.id) : null;
    const purchaseRating = lead && unifiedAnalysis?.().rating?.(lead);
    const restricted = lead && isContactRestricted(lead, purchaseRating);
    const analyses = detail ? data.analyses.filter(item => item.leadId === lead.id && (!item.owner || item.owner === lead.owner?.id) &&
      item.chatKey === null) : [];
    const unifiedSignature = analyses.some(item => item.unified) ? unifiedAnalysis?.().signature(lead) : undefined;
    const history = kind => analyses.filter(item => item.kind === kind).slice(0, 5).map(result => {
      const references = (result.references || []).filter(ref => data.cases.some(item => item.id === ref.id && item.status === 'published'));
      const knowledgeVersion = loadFeishuReplyKnowledge?.version?.();
      const signature = result.unified ? unifiedSignature : detail.signature;
      return { ...result, references, stale: result.signature !== signature ||
        Boolean(knowledgeVersion && result.knowledgeVersion && knowledgeVersion !== result.knowledgeVersion) };
    });
    const portraits = detail ? history('portrait') : [];
    if (portraits.length) portraits[0]=withFactPortrait(portraits[0],detail.dossier);
    const reviews = can(actor, 'chat:review') ? history('review') : [];
    if (restricted) {
      // 只隐藏旧话术，保留历史记录和复盘事实。
      for (const row of [...portraits, ...reviews]) {
        row.draft = row.approach = row.nextAction = '';
        row.talkingPoints = [];
        if (row.portrait) row.portrait = { ...row.portrait, nextAction: '', talkingPoints: [] };
      }
    }
    return {
      roles, customers, cases: data.cases.filter(item => item.status === 'published' ||
        (can(actor, 'chat:review') && (hasAllScope(actor) || allowed.some(lead => lead.id === item.reviewLeadId)))).map(projectCase),
      active: selected ? forViewer({
        ...selected, note: lead.note, draftScope: contextHash([employee, lead.id]), bindingId: null,
        messages: detail.messages, customerContext: detail.customerContext, longTermFacts: detail.longTermFacts,
        dossier: detail.dossier,
        ...(gradeView && { chatGrade: gradeView(lead) }),
        purchaseRating,
        followups: detail.followups, portraitHistory: portraits, replyHistory: restricted ? [] : history('reply'),
        reviewHistory: reviews,
        matchedCases: detail.cases,
      },lead,actor) : null,
    };
  }

  async function analyze(kind, lead, data, body, actor) {
    function checkContact(customer) {
      const purchase = unifiedAnalysis?.().rating?.(customer);
      const restricted = isContactRestricted(customer, purchase);
      if (kind === 'reply' && restricted) {
        throw new RequestError(409, '客户已设勿扰，不出回复草稿，请自己回复', { code: 'CONTACT_RESTRICTED' });
      }
      return { purchase, restricted };
    }
    const { purchase, restricted } = checkContact(lead);
    const current = context(lead, data, true);
    const controls=current.dossier?.controls;
    if (kind==='reply' && controls?.permission?.kind==='stop') {
      throw new RequestError(409,'客户已设勿扰，不出回复草稿，请自己回复',{code:'CONTACT_RESTRICTED'});
    }
    const { messages, followups, knowledge } = current;
    if (!messages.some(item => item.text) && !followups.length) throw new WorkspaceError(422, '先上传聊天截图，或补记一次沟通');
    if (kind === 'review' && !messages.some(item => item.text)) throw new WorkspaceError(422, '先上传聊天截图，再生成有聊天依据的复盘');
    const selectedId = kind === 'portrait' ? null : body.messageId;
    const selected = selectedId ? messages.find(item => item.id === selectedId) : null;
    if (selectedId && !selected) throw new WorkspaceError(409, '消息已更新，请重新选择');
    const replyable = item => item?.direction === 'incoming' && item.kind !== 'placeholder' && Boolean(item.text?.trim());
    if (kind === 'reply' && selected && !replyable(selected)) {
      throw new WorkspaceError(422, '请选择一条有文字的客户消息生成回复');
    }
    const target = selected || (kind === 'reply' ? messages.findLast(replyable) : null);
    const restrictedReply = kind === 'reply' && purchase && !purchase.canProactiveOutreach;
    const boundary = purchase?.active?.restriction?.proof?.evidence?.at;
    // 暂停、C 级等其他限制仍可针对新来信回复。
    const responding = restrictedReply && target?.direction === 'incoming' && (!boundary || Date.parse(target.at) > Date.parse(boundary));
    if (restrictedReply && !target) throw new WorkspaceError(409, '这个客户说过别主动联系，等他发消息来再回。');
    const style = ['short', 'warm', 'push'].includes(body.style) ? (restrictedReply && body.style === 'push' ? '' : body.style) : '';
    const selectedIndex = target ? messages.indexOf(target) : messages.length - 1;
    const after = kind === 'review' && target ? Math.min(6, messages.length - selectedIndex - 1) : 0;
    const relevant = messages.slice(Math.max(0, selectedIndex - 23 + after), selectedIndex + 1 + after);
    const notes = followups.filter(item => kind === 'review' || !target || Date.parse(item.at) <= Date.parse(target.at)).slice(0, 6);
    const cases = findCases(data.cases, relevant, notes);
    const feishu = loadFeishuReplyKnowledge
      ? await loadFeishuReplyKnowledge({ messages: relevant, target, followups: notes,
        portrait: current.analysis?.portrait, dossier: current.customerContext.dossier })
      : null;
    let result;
    try {
      const ordered = relevant.some(item => item.positions) ? coachSequence(relevant,readRecordings?.(lead) || []).messages : relevant;
      const promptMessages = ordered.map(item => withRedactedLink(withSpeaker(item)));
      result = await generate({ kind, messages: promptMessages, target: target ? promptMessages[ordered.indexOf(target)] : null,
        followups: notes, cases, knowledge,
        feishuKnowledge: feishu?.candidates, salesPrinciples: feishu?.principles, stage: lead.stage,
        customerContext: { ...current.customerContext, ...(purchase && { purchase: {
          product: purchase.active?.name, restriction: purchase.active?.restriction,
          permission: restricted ? '勿扰，不出回复草稿和跟进建议' : purchase.canProactiveOutreach ? '可以正常跟进' : '只回复客户这句话，不主动约下次',
        } }) }, longTermFacts: current.longTermFacts,
        portrait: current.analysis?.portrait, nextAction: current.analysis?.nextAction,
        restricted: restricted || Boolean(restrictedReply), ...(kind === 'reply' && { style }) });
    } catch (error) {
      const issue = error?.code === 'NO_MODEL' ? '当前未配置 AI 模型，可以先查看聊天和跟进记录' :
        kind !== 'reply' ? '分析暂未生成，请重试' : error?.code === 'MODEL_OUTPUT_FORMAT' ?
          '模型没有返回可用的回复草稿，请重试。' : '暂时无法生成回复建议，请重试。';
      throw new WorkspaceError(502, issue);
    }
    changeState(latest => {
      const currentLead = scope(actor).allowed.find(item => item.id === lead.id);
      if (!currentLead || currentLead.owner?.id !== lead.owner?.id ||
          context(currentLead, latest).signature !== current.signature) {
        throw new WorkspaceError(409, '客户或会话关联已有变动，请刷新后重试');
      }
      const hideAdvice = restricted || checkContact(currentLead).restricted;
      const evidenceIds = new Set(relevant.map(item => item.id));
      const evidence = Array.isArray(result.evidence)
        ? Array.from(new Set(result.evidence.filter(id => evidenceIds.has(id)))).slice(0, 4) : [];
      const usedSources = new Set(Array.isArray(result.knowledge_refs) ? result.knowledge_refs : []);
      const feishuReferences = feishu?.candidates.filter(item => usedSources.has(item.ref)) || [];
      const contact=current.customerContext.dossier?.contact;
      const policy = controls ? contactPolicy(current.customerContext.contactRestriction, {
        value:current.dossier.fields.contact.manual ? contact?.value : '', correction:contact?.correction,
      }) : contactPolicy(current.customerContext.contactRestriction,contact,current.longTermFacts);
      const permittedAnswer = responding && !/之后|过两天|下周|主动联系|给您电话|致电|再次联络|再次联系|这几天联系/.test(result.draft || '');
      const guard={textOnly:controls?.channel?.kind==='textOnly',visitCancelled:controls?.visit?.kind==='cancelled'};
      const answerPolicy = permittedAnswer ? contactPolicy('', { restrictions: (controls?[]:contact?.restrictions || [])
        .filter(value => /电话|语音|文字|微信/.test(value)) }) : policy;
      if (kind === 'reply' && (!permittedAnswer && restrictedReply ||
          controls && (unsafeAdvice({guard},result.approach||'') || unsafeAdvice({guard},result.draft||'',true)) ||
          answerPolicy.blocks(result.draft || '', true) || answerPolicy.blocks(result.approach || ''))) {
        throw new WorkspaceError(422, restrictedReply ? 'AI 写的回复里约了下次联系，但这个客户说过别主动联系。点「重新生成」再试一次。' : 'AI 写的回复和客户要求的联系方式冲突了（比如客户说过别打电话）。点「重新生成」再试一次。');
      }
      if (kind === 'reply' && !feishuReferences.some(ref => ref.title === '产品卖点与产品介绍') && /(?:售价|报价|收费|价格|费用).{0,6}\d+\s*(?:元|万)/.test(result.draft || '')) {
        throw new WorkspaceError(422, 'AI 写了一个资料里查不到的价格，没敢给你。点「重新生成」，或先问清客户具体要什么。');
      }
      latest.analyses.unshift({
        id: randomUUID(), kind, leadId: lead.id, owner: lead.owner?.id, chatKey: null, at: new Date().toISOString(),
        signature: current.signature, summary: text(result.summary, 320), approach: hideAdvice ? '' : text(result.approach, 500),
        draft: hideAdvice ? '' : text(result.draft, 800), strength: text(result.strength, 400), gap: text(result.gap, 400),
        ...(kind === 'reply' && target && { targetMessageId: target.id }),
        ...(kind === 'reply' && style && { style }),
        ...(kind === 'portrait' ? { portrait: projectPortrait(result.portrait || {}) } : {}),
        ...(feishu ? { feishuDocumentsRead: feishu.readCount, feishuMatched: feishu.candidates.length, feishuReferences } : {}),
        ...(feishu ? { knowledgeVersion: feishu.version, knowledgeStatus: feishu.status } : {}),
        evidenceVersions: evidence.map(id => ({ id, version: evidenceVersion(relevant.find(item => item.id === id)) })),
        evidence, references: cases.map(item => ({ id: item.id, title: item.title })), model: text(result.model, 80),
      });
      latest.analyses = retainAnalysisHistory(latest.analyses);
    });
  }

  function changeCase(data, id, command) {
    const item = data.cases.find(current => current.id === id);
    if (!item) throw new WorkspaceError(404, '找不到这条案例');
    const allowedStatus = command === 'case-publish' ? ['draft', 'withdrawn'] : ['published'];
    if (!allowedStatus.includes(item.status)) throw new WorkspaceError(409, '案例状态已变化，请刷新后重试');
    if (command === 'case-publish' && item.reviewLeadId) {
      const lead = loadLeads().find(row => row.id === item.reviewLeadId);
      if (!lead || !evidenceIsCurrent(lead, item.reviewBinding, item.reviewEvidence)) {
        throw new WorkspaceError(409, '案例引用的聊天已变更，请重新核对复盘依据');
      }
    }
    item.status = command === 'case-publish' ? 'published' : 'withdrawn';
    item.reviewedAt = new Date().toISOString();
  }

  function caseReview(data, body, lead) {
    const analysis = data.analyses.find(item => item.id === body.reviewId && item.kind === 'review' && item.leadId === body.leadId);
    if (!analysis) throw new WorkspaceError(422, '请先完成此客户的聊单复盘');
    if (!evidenceIsCurrent(lead, analysis.chatKey, analysis.evidenceVersions)) {
      throw new WorkspaceError(409, '复盘依据无法与当前聊天核对，请重新复盘');
    }
    if (data.cases.some(item => item.reviewId === analysis.id)) throw new WorkspaceError(409, '该次复盘已建立案例，可到案例库查看');
    return analysis;
  }

  async function suggestCase(data, body, lead) {
    if (!generateCaseDraft) throw new WorkspaceError(503, '未配置案例草稿模型');
    const { summary, strength, gap, approach } = caseReview(data, body, lead);
    const analysis = unifiedAnalysis?.().latest(lead);
    let result;
    try {
      const review = Object.fromEntries(Object.entries({ summary, strength, gap, approach })
        .map(([key, value]) => [key, redactConversationText(value)]));
      result = await generateCaseDraft({ review, portrait: analysis?.portrait, nextAction: analysis?.nextAction });
    } catch (error) {
      throw new WorkspaceError(502, error.code === 'NO_MODEL' ? '未配置案例草稿模型' : '分析暂未生成，请重试');
    }
    const fields = { title: 80, situation: 260, actionText: 260, lesson: 320, tags: 100 };
    const draft = Object.fromEntries(Object.entries(fields).map(([key, max]) => [key, text(redactConversationText(result?.[key]), max)]));
    if (Object.values(draft).some(value => !value)) throw new WorkspaceError(502, '分析暂未生成，请重试');
    const current = loadLeads().find(item => item.id === lead.id);
    if (!current) throw new WorkspaceError(404, '找不到这张客户卡');
    caseReview(state(), body, current);
    return { draft };
  }

  function makeCase(data, body, lead) {
    const analysis = caseReview(data, body, lead);
    const fields = {
      title: text(body.title, 80), situation: text(body.situation, 260), action: text(body.actionText, 260),
      lesson: text(body.lesson, 320), outcome: body.confirmOutcome === 'yes' ? text(body.outcome, 12) : '待确认',
    };
    const tags = Array.from(new Set(text(body.tags, 100).split(/[，,、\s]+/).map(tag => text(tag, 16)).filter(Boolean))).slice(0, 6);
    if (!outcomes.has(fields.outcome) || Object.values(fields).some(value => !value) || !tags.length) {
      throw new WorkspaceError(400, '请填写场景、处理动作、结果、经验和至少一个关键词');
    }
    data.cases.unshift({ id: randomUUID(), reviewId: analysis.id, reviewLeadId: lead.id,
      reviewBinding: analysis.chatKey, reviewEvidence: analysis.evidenceVersions, ...fields, tags, status: 'draft' });
  }

  async function action(actor, body, employee) {
    const { allowed } = scope(actor);
    const lead = allowed.find(item => item.id === body.leadId);
    const command = body.action;
    if (['portrait', 'reply', 'review', 'case-draft'].includes(command)) {
      actor.customers?.requireCustomer(lead, true);
      if (lead && !canWriteOwner(actor, lead.owner?.id)) throw new WorkspaceError(403, '请由客户负责人操作');
    }
    if (['review', 'case-draft', 'case-publish', 'case-withdraw'].includes(command) && !can(actor, 'chat:review')) {
      throw new WorkspaceError(403, '请使用老板账号操作');
    }
    if (['case-publish', 'case-withdraw'].includes(command) && !hasAllScope(actor)) {
      throw new WorkspaceError(403, '当前操作需要全局聊天复盘权限');
    }
    const data = state();
    if (!lead && !['case-publish', 'case-withdraw'].includes(command)) throw new WorkspaceError(404, '请先选择可查看的客户');
    switch (command) {
      case 'portrait':
        if (unifiedAnalysis) await unifiedAnalysis().analyze(lead, undefined, { force: body.refresh === true });
        else await analyze(command, lead, data, body, actor);
        break;
      case 'reply':
      case 'review':
        await analyze(command, lead, data, body, actor);
        break;
      case 'case-draft':
        if (body.preview === true) return suggestCase(data, body, lead);
        changeState(current => {
          const latest = scope(actor).allowed.find(item => item.id === lead.id);
          if (!latest) throw new WorkspaceError(409, '客户归属已变化，请刷新后重试');
          makeCase(current, body, latest);
        });
        break;
      case 'case-publish':
      case 'case-withdraw':
        changeState(current => changeCase(current, body.caseId, command));
        break;
      default:
        throw new WorkspaceError(400, '未知操作');
    }
    return view(actor, body.leadId, employee);
  }

  const handle = async (request, authenticatedActor, employee) => {
    try {
      const url = new URL(request.url);
      const actor = authenticatedActor;
      if (!actor) throw new WorkspaceError(401, '请先登录工作台');
      let result;
      if (request.method === 'GET') {
        if (url.searchParams.get('view') === 'archive-status') {
          return Response.json(archiveStatus(actor), { headers: { 'cache-control': 'no-store' } });
        }
          const leadId = url.searchParams.get('lead');
          result = view(actor, leadId, employee, url.searchParams.get('mode') === 'single' || url.searchParams.get('single') === '1');
      } else if (request.method === 'POST') {
        if (!request.headers.get('content-type')?.startsWith('application/json')) throw new WorkspaceError(415, '提交格式有误');
        const raw = await request.text();
        if (raw.length > 8192) throw new WorkspaceError(413, '提交内容太长');
        const body = JSON.parse(raw);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new WorkspaceError(400, '提交内容格式有误');
        assertActorCurrent(actor);
        result = await action(actor, body, employee);
      } else {
        throw new WorkspaceError(405, '操作方式不支持');
      }
      return Response.json(result, { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      const known = error instanceof RequestError || error instanceof WorkspaceError || error instanceof CustomerAnalysisError;
      const status = known ? error.status : error instanceof SyntaxError ? 400 : 500;
      const message = known ? error.message
        : error instanceof SyntaxError ? '数据格式有误' : '暂时无法读取聊单工作台';
      return Response.json(filterFinancial({ error: message, ...(error.code && { code: error.code }), ...error.customerFlags }), { status, headers: { 'cache-control': 'no-store' } });
    }
  };
  return Object.assign(handle, { readMessages, customerFacts, customerFactsCompact, readCustomerContext, readAnalysisContext });
}

