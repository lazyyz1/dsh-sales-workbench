import { actorId, assertActorCurrent, can, canReadOwner, hasAllScope } from './core/authorization.mjs';
import { RequestError } from './core/request-error.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { workbenchFor } from './store/index.mjs';
import { join } from 'node:path';
import { projectionDatabase, projectionValue } from './store/projection.mjs';
import { messageFingerprint } from './local-wecom-chats.mjs';
import { createCustomerMemory, formalContext, contextHash, contactPolicy, retainAnalysisHistory } from './customer-ai-context.mjs';
import { dossierContext } from './customer-dossier.mjs';
import { generateChatWorkspaceAnalysis } from './profile.mjs';
import { CustomerAnalysisError } from './customer-analysis.mjs';
import { redactConversationText } from './sales-grading.mjs';
import { archiveMessageTypes, archivePayloadColumns, serializeArchiveMessage } from './setup/employee-harness/archive-messages.mjs';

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

function legacyPortrait(lead, detail) {
  const old = lead.profile?.ai;
  const previous = lead.profile?.chats;
  if (!old || !detail.binding || !previous?.length) return null;
  const key = (at, from, body) => JSON.stringify([
    Date.parse(at),
    from,
    String(body ?? '').replace(/\[敏感数据已脱敏\]/g, '').replace(/\s+/g, ' ').trim(),
  ]);
  const counts = new Map();
  for (const msg of detail.messages) {
    const id = key(msg.at, msg.direction === 'outgoing' ? '我' : '客户', msg.text);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const msg of previous) {
    const id = key(msg.at, msg.from, msg.text);
    if (!counts.get(id)) return null;
    counts.set(id, counts.get(id) - 1);
  }
  return {
    id: 'legacy:' + lead.id, kind: 'portrait', legacy: true, at: old.at,
    summary: old.summary, approach: old.nextAction, portrait: projectPortrait(old), evidence: [], stale: true,
    talkingPoints: Array.isArray(old.talkingPoints) ? old.talkingPoints : [],
    risks: Array.isArray(old.risks) ? old.risks : [],
  };
}

function archiveSnapshot(filename, chatKey, includeList, limit = 250) {
  if (!filename) return { conversations: [], messages: [] };
  return projectionValue([archiveSnapshot, filename, chatKey, includeList, limit], () => projectionDatabase(filename, db => {
    const columns = projectionValue([archiveSnapshot, db], () => new Set(db.prepare('pragma table_info(messages)').all().map(row => row.name)));
    // Older archives have row IDs instead of the stable message ID.
    const messageId = columns.has('stable_message_id') ? 'm.stable_message_id' : 'cast(m.rowid as text)';
    const source = columns.has('source_instance_id') ? "coalesce(m.source_instance_id, 'legacy')" : "'legacy'";
    const direct = "from messages m join conversations c on c.conversation_id = m.conversation_id " +
      `where coalesce(c.conversation_type, 'direct') = 'direct' and m.direction in ('incoming', 'outgoing')
        and m.message_type IN (${archiveMessageTypes})`;
    const conversations = includeList ? db.prepare(
      'select c.conversation_id as conversationId, c.display_name as name, ' + source + ' as source, ' +
      'max(m.sent_at) as lastAt, count(*) as count ' + direct +
      ' group by c.conversation_id, c.display_name, source order by lastAt desc'
    ).all().map(row => ({ ...row, id: JSON.stringify([row.source, row.conversationId]) })) : [];
    const messages = chatKey ? db.prepare(
      'select ' + messageId + ' as id, ' + source + ' as source, m.sent_at as at, ' +
      'm.direction, m.message_type as type, m.body_text as body, ' + archivePayloadColumns(columns, 'm.') + ' ' + direct +
      ' and ' + source + ' = ? and c.conversation_id = ? order by m.sent_at desc, 1 desc limit ?'
    ).all(...JSON.parse(chatKey), limit).reverse().flatMap(row => {
      const message = serializeArchiveMessage(row);
      return message ? [{ id: JSON.stringify([row.source, row.id]), source: row.source, at: row.at,
        direction: row.direction, type: message.kind || row.type, ...message }] : [];
    }) : [];
    return { conversations, messages };
  }, { conversations: [], messages: [] }));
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
  folder, archivePath, localChatSources, localWeCom, loadLeads, generate = generateChatWorkspaceAnalysis, loadFeishuReplyKnowledge, findMember,
  screenshotMessages = () => [], dossierFor, gradeOf, gradeView, unifiedAnalysis, queueAnalysis, generateCaseDraft, getLead = id => loadLeads().find(lead => lead.id === id),
}) {
  mkdirSync(folder, { recursive: true });
  const storage = () => workbenchFor(folder);
  const remember = createCustomerMemory(join(folder, 'customer-long-term-facts.json'));

  function state() {
    return projectionValue([state], readState);
  }
  const readState = () => ({ bindings: [], analyses: [], cases: [], ...storage().readFile('chat-workspace.json', {}) });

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

  function scopeFromLeads(actor, leads) {
    const owners = new Map();
    for (const lead of leads) if (lead.owner && canReadOwner(actor, lead.owner.id)) owners.set(lead.owner.id, lead.owner.name);
    const id = actorId(actor);
    if (!hasAllScope(actor) && !owners.has(id)) {
      const member = findMember?.(id);
      if (!member) throw new WorkspaceError(403, '销售身份无效，请重新登录');
      owners.set(id, member.name);
    }
    return {
      allowed: leads.filter(lead => canReadOwner(actor, lead.owner?.id)),
      roles: [{ id: 'manager', name: '老板' }, ...Array.from(owners, ([id, name]) => ({ id, name }))],
    };
  }

  function sourceAllowed(source) {
    const sources = localChatSources?.();
    return !sources || sources.includes(source);
  }

  function bindingsFor(lead, data) {
    return data.bindings.filter(item => item.leadId === lead.id && sourceAllowed(JSON.parse(item.chatKey)[0]));
  }

  function combinedMessages(lead, bindings, limit, through) {
    const shots = screenshotMessages(lead);
    return projectionValue([combinedMessages, lead, ...bindings, limit, through, shots.length ? shots : null], () => mergeMessages(lead, bindings, limit, through, shots));
  }

  function mergeMessages(lead, bindings, limit, through, shots) {
    const messages = bindings.flatMap(binding => archiveSnapshot(archivePath, binding.chatKey, false, -1).messages);
    const local = localWeCom?.summary(lead, true, -1, true);
    const byId = new Map(messages.map(message => [createHash('sha256').update(message.id).digest('hex'), message]));
    for (const message of local?.messages ?? []) byId.set(message.id, message);
    if (Array.isArray(lead.profile?.chats) && lead.profile.chats.length) mergeLegacyMessages(lead.profile.chats, byId, messages, local?.revisions);
    if (shots.length) {
      const existing = new Set([...byId.values()].map(row => messageFingerprint(row.at, row.direction, row.text)));
      for (const row of shots) {
        if (!['incoming', 'outgoing'].includes(row.direction)) continue;
        const key = messageFingerprint(row.at, row.direction, row.text);
        if (!existing.has(key)) byId.set(row.id, row);
        existing.add(key);
      }
    }
    const rows = [...byId.values()];
    const ordered = (through == null ? rows : rows.filter(row => Date.parse(row.at) <= through)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return limit < 0 ? ordered : ordered.slice(-limit);
  }

  function mergeLegacyMessages(chats, byId, messages, revisions) {
    const direction = { 我: 'outgoing', 客户: 'incoming' };
    const fingerprint = message => messageFingerprint(message.at, message.direction, message.text);
    const known = new Map();
    function remember(id, signature) {
      if (!known.has(signature)) known.set(signature, new Set());
      known.get(signature).add(id);
    }
    for (const [id, message] of byId) remember(id, fingerprint(message));
    // The archive may still hold an older representation of the same message ID.
    for (const message of messages) remember(createHash('sha256').update(message.id).digest('hex'), fingerprint(message));
    for (const revision of revisions ?? []) {
      if (byId.has(revision.id)) remember(revision.id, revision.fingerprint);
    }
    for (const [index, message] of chats.entries()) {
      if (!direction[message.from] || typeof message.text !== 'string' || !message.text.trim() ||
          !Number.isFinite(Date.parse(message.at))) continue;
      const key = 'legacy-' + index;
      const row = { id: key, at: message.at, direction: direction[message.from], text: message.text, source: 'legacy', type: 'text' };
      const mirrors = known.get(fingerprint(row));
      if (!mirrors?.size) byId.set(key, row);
      else mirrors.delete(mirrors.values().next().value);
    }
  }

  function readMessages(lead, data = state(), forContext = true, through) {
    const rows = combinedMessages(lead, bindingsFor(lead, data), -1, through);
    return projectionValue([readMessages, rows, forContext], () => rows.map(message => ({
      ...(forContext ? withSpeaker(message) : message), from: message.direction === 'outgoing' ? '我' : '客户',
    })));
  }

  function firstResponseEvidence(lead) {
    return bindingsFor(lead, state()).filter(binding => binding.ownerId === lead.owner?.id)
      .flatMap(binding => archiveSnapshot(archivePath, binding.chatKey, false, -1).messages);
  }

  function followupResponseEvidence(lead) {
    const messages = new Map(firstResponseEvidence(lead).map(message => {
      const id = createHash('sha256').update(message.id).digest('hex');
      return [id, { ...message, id }];
    }));
    for (const message of localWeCom?.summary(lead, true, -1, true).messages || []) {
      if (!message.senderOwnerId || message.senderOwnerId === lead.owner.id) messages.set(message.id, message);
    }
    return [...messages.values()];
  }

  function customerFacts(lead, data = state(), through) {
    const rows = readMessages(lead, data, false, through);
    return projectionValue([customerFacts, rows], () => summarizeMessages(rows));
  }

  function customerFactsCompact(lead, data = state()) {
    if (!localWeCom?.latestSummary || lead.profile?.chats?.length || bindingsFor(lead, data).length || screenshotMessages(lead).length) {
      const facts = customerFacts(lead, data);
      return { ...facts, version: '', recent: facts.recent.slice(-1) };
    }
    const { latest, ...stats } = localWeCom.latestSummary(lead);
    return { ...stats, version: '', recent: latest ? [{ ...latest, from: latest.direction === 'outgoing' ? '我' : '客户' }] : [] };
  }

  function summarizeMessages(messages) {
    const outgoing = messages.filter(message => message.direction === 'outgoing');
    return {
      count: messages.length, incomingCount: messages.length - outgoing.length, outgoingCount: outgoing.length,
      lastAt: messages.at(-1)?.at ?? '', firstOutgoingAt: outgoing[0]?.at ?? '',
      lastOutgoingAt: outgoing.at(-1)?.at ?? '', lastIncomingAt: messages.filter(message => message.direction !== 'outgoing').at(-1)?.at ?? '',
      version: createHash('sha256').update(JSON.stringify(messages)).digest('hex'),
      recent: messages.slice(-24),
    };
  }

  function context(lead, data, persist = false, includeDossier = true, through) {
    const bindings = bindingsFor(lead, data);
    const binding = bindings[0];
    const allMessages = combinedMessages(lead, bindings, -1, through);
    const messages = allMessages.slice(-250);
    const customerContext = formalContext(lead, gradeOf);
    const dossier = includeDossier && dossierFor?.(lead, allMessages);
    if (dossier) customerContext.dossier = dossierContext(dossier);
    const manualFacts = (lead.events || []).filter(item => item.type === 'follow' && !item.revokedAt && item.actor !== '企微归档')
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
    const portrait = unified?.latest(lead);
    const analysis = portrait && portrait.signature === unified.signature(lead) ? portrait : null;
    const signature = createHash('sha256').update(JSON.stringify({
      chatKey: binding?.chatKey, messages, followups, cases, knowledge, customerContext, longTermFacts,
      history: dossier?.history?.done, historyVersion: dossier?.history?.rule, analysisId: analysis?.id,
    })).digest('hex');
    return { binding, bindings, messages, allMessages, followups, cases, knowledge, signature, customerContext, longTermFacts, analysis, dossier };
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
  function evidenceIsCurrent(lead, data, bindingKey, versions) {
    const current = context(lead, data);
    if ((bindingKey && !current.bindings.some(binding => binding.chatKey === bindingKey)) || !versions?.length) return false;
    const messages = new Map(current.allMessages.map(item => [item.id, evidenceVersion(item)]));
    return versions.every(row => messages.get(row.id) === row.version);
  }

  function archiveCustomers(allowed, data) {
    const { conversations } = archiveSnapshot(archivePath, null, true);
    const customers = allowed.map(lead => chatCustomer(lead, data));
    return { conversations, customers };
  }

  function chatCustomer(lead, data) {
    const { count, lastAt } = customerFacts(lead, data);
    return {
      id: lead.id, name: lead.name, owner: lead.owner?.name ?? '待分派', source: lead.source,
      stage: lead.stage, nextAt: lead.nextAt, bound: count > 0, count, lastAt,
    };
  }

  function archiveStatus(actor) {
    const { allowed } = scope(actor);
    const { customers } = archiveCustomers(allowed, state());
    let linkedCustomers = 0;
    let messageCount = 0;
    for (const customer of customers) {
      if (!customer.bound || customer.count === 0) continue;
      linkedCustomers++;
      messageCount += customer.count;
    }
    return { readable: Boolean(archivePath && existsSync(archivePath)) || linkedCustomers > 0, linkedCustomers, messageCount };
  }

  function view(actor, leadId, employee = actorId(actor), single = false) {
    const direct = single && leadId ? getLead(leadId) : null;
    if (single && !direct) throw new WorkspaceError(404, '在当前账号下找不到这张客户卡');
    if (direct && !canReadOwner(actor, direct.owner?.id)) throw new WorkspaceError(403, '无权访问当前客户聊天原文');
    const { allowed, roles } = single ? scopeFromLeads(actor, [direct]) : scope(actor);
    const lead = allowed.find(item => item.id === leadId) || allowed[0];
    if (leadId && lead?.id !== leadId) {
      if (getLead(leadId)) throw new WorkspaceError(403, '无权访问当前客户聊天原文');
      throw new WorkspaceError(404, '在当前账号下找不到这张客户卡');
    }
    const data = state();
    const { conversations, customers } = single ? { conversations: [], customers: [chatCustomer(lead, data)] }
      : archiveCustomers(allowed, data);
    const detail = lead ? context(lead, data) : null;
    const selected = lead ? customers.find(item => item.id === lead.id) : null;
    const analyses = detail ? data.analyses.filter(item => item.leadId === lead.id && (!item.owner || item.owner === lead.owner?.id) &&
      (item.chatKey === null || detail.bindings.some(binding => item.chatKey === binding.chatKey))) : [];
    const unifiedSignature = analyses.some(item => item.unified) ? unifiedAnalysis?.().signature(lead) : undefined;
    const history = kind => analyses.filter(item => item.kind === kind).slice(0, 5).map(result => {
      const references = (result.references || []).filter(ref => data.cases.some(item => item.id === ref.id && item.status === 'published'));
      const knowledgeVersion = loadFeishuReplyKnowledge?.version?.();
      const signature = result.unified ? unifiedSignature : detail.signature;
      return { ...result, references, stale: result.signature !== signature ||
        Boolean(knowledgeVersion && result.knowledgeVersion && knowledgeVersion !== result.knowledgeVersion) };
    });
    const portraits = detail ? history('portrait') : [];
    const legacy = detail ? legacyPortrait(lead, detail) : null;
    if (legacy) portraits.push(legacy);
    return {
      roles, customers, cases: data.cases.filter(item => item.status === 'published' ||
        (can(actor, 'chat:review') && (hasAllScope(actor) || allowed.some(lead => lead.id === item.reviewLeadId)))).map(projectCase),
      choices: can(actor, 'chat:review') && hasAllScope(actor) ? conversations.filter(item => sourceAllowed(item.source)).map(item => ({
        ...item, used: data.bindings.some(binding => binding.chatKey === item.id && binding.leadId !== lead?.id),
      })) : [],
      active: selected ? {
        ...selected, note: lead.note, draftScope: contextHash([employee, lead.id]), bindingId: detail.binding?.chatKey ?? null,
        messages: detail.messages, customerContext: detail.customerContext, longTermFacts: detail.longTermFacts,
        dossier: detail.dossier,
        ...(gradeView && { chatGrade: gradeView(lead) }),
        purchaseRating: unifiedAnalysis?.().rating?.(lead),
        followups: detail.followups, portraitHistory: portraits, replyHistory: history('reply'),
        reviewHistory: can(actor, 'chat:review') ? history('review') : [],
        matchedCases: detail.cases,
      } : null,
    };
  }

  async function analyze(kind, lead, data, body, actor) {
    const current = context(lead, data, true);
    const { messages, followups, knowledge } = current;
    if (!messages.some(item => item.text) && !followups.length) throw new WorkspaceError(422, '先关联有内容的会话，或保存一条人工跟进');
    if (kind === 'review' && !messages.some(item => item.text)) throw new WorkspaceError(422, '先关联会话，再生成有聊天依据的复盘');
    const selectedId = kind === 'portrait' ? null : body.messageId;
    const selected = selectedId ? messages.find(item => item.id === selectedId) : null;
    if (selectedId && !selected) throw new WorkspaceError(409, '消息已更新，请重新选择');
    const replyable = item => item?.direction === 'incoming' && item.kind !== 'placeholder' && Boolean(item.text?.trim());
    if (kind === 'reply' && selected && !replyable(selected)) {
      throw new WorkspaceError(422, '请选择一条有文字的客户消息生成回复');
    }
    const target = selected || (kind === 'reply' ? messages.findLast(replyable) : null);
    const purchase = unifiedAnalysis?.().rating?.(lead);
    const restrictedReply = kind === 'reply' && purchase && !purchase.canProactiveOutreach;
    const boundary = purchase?.globalStop?.evidence?.at || purchase?.active?.restriction?.proof?.evidence?.at;
    // 客户发来的消息总是可以回；受限时只是让 AI 只回这句、不主动约下次。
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
      const promptMessages = relevant.map(item => withRedactedLink(withSpeaker(item)));
      result = await generate({ kind, messages: promptMessages, target: target ? promptMessages[relevant.indexOf(target)] : null,
        followups: notes, cases, knowledge,
        feishuKnowledge: feishu?.candidates, salesPrinciples: feishu?.principles, stage: lead.stage,
        customerContext: { ...current.customerContext, ...(purchase && { purchase: {
          product: purchase.active?.name, restriction: purchase.active?.restriction,
          permission: purchase.canProactiveOutreach ? '可以正常跟进' : '只回复客户这句话，不主动约下次',
        } }) }, longTermFacts: current.longTermFacts,
        portrait: current.analysis?.portrait, nextAction: current.analysis?.nextAction,
        ...(kind === 'reply' && { style, restricted: Boolean(restrictedReply) }) });
    } catch (error) {
      const issue = error?.code === 'NO_MODEL' ? '当前未配置 AI 模型，可以先查看聊天和跟进记录' :
        kind !== 'reply' ? '分析暂未生成，请重试' : error?.code === 'MODEL_OUTPUT_FORMAT' ?
          '模型没有返回可用的回复草稿，请重试。' : '暂时无法生成回复建议，请重试。';
      throw new WorkspaceError(502, issue);
    }
    changeState(latest => {
      const currentLead = scope(actor).allowed.find(item => item.id === lead.id);
      const binding = currentLead && bindingsFor(currentLead, latest)[0];
      if (!currentLead || currentLead.owner?.id !== lead.owner?.id || binding?.chatKey !== current.binding?.chatKey ||
          context(currentLead, latest).signature !== current.signature) {
        throw new WorkspaceError(409, '客户或会话关联已有变动，请刷新后重试');
      }
      const evidenceIds = new Set(relevant.map(item => item.id));
      const evidence = Array.isArray(result.evidence)
        ? Array.from(new Set(result.evidence.filter(id => evidenceIds.has(id)))).slice(0, 4) : [];
      const usedSources = new Set(Array.isArray(result.knowledge_refs) ? result.knowledge_refs : []);
      const feishuReferences = feishu?.candidates.filter(item => usedSources.has(item.ref)) || [];
      const policy = contactPolicy(current.customerContext.contactRestriction, current.customerContext.dossier?.contact, current.longTermFacts);
      const permittedAnswer = responding && !/之后|过两天|下周|主动联系|给您电话|致电|再次联络|再次联系|这几天联系/.test(result.draft || '');
      const answerPolicy = permittedAnswer ? contactPolicy('', { restrictions: (current.customerContext.dossier?.contact?.restrictions || [])
        .filter(value => /电话|语音|文字|微信/.test(value)) }) : policy;
      if (kind === 'reply' && (!permittedAnswer && restrictedReply ||
          answerPolicy.blocks(result.draft || '', true) || answerPolicy.blocks(result.approach || ''))) {
        throw new WorkspaceError(422, restrictedReply ? 'AI 写的回复里约了下次联系，但这个客户说过别主动联系。点「重新生成」再试一次。' : 'AI 写的回复和客户要求的联系方式冲突了（比如客户说过别打电话）。点「重新生成」再试一次。');
      }
      if (kind === 'reply' && !feishuReferences.some(ref => ref.title === '产品卖点与产品介绍') && /(?:售价|报价|收费|价格|费用).{0,6}\d+\s*(?:元|万)/.test(result.draft || '')) {
        throw new WorkspaceError(422, 'AI 写了一个资料里查不到的价格，没敢给你。点「重新生成」，或先问清客户具体要什么。');
      }
      latest.analyses.unshift({
        id: randomUUID(), kind, leadId: lead.id, owner: lead.owner?.id, chatKey: binding?.chatKey ?? null, at: new Date().toISOString(),
        signature: current.signature, summary: text(result.summary, 320), approach: text(result.approach, 500),
        draft: text(result.draft, 800), strength: text(result.strength, 400), gap: text(result.gap, 400),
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
      if (!lead || !evidenceIsCurrent(lead,data,item.reviewBinding,item.reviewEvidence)) {
        throw new WorkspaceError(409, '案例引用的聊天已变更，请重新核对复盘依据');
      }
    }
    item.status = command === 'case-publish' ? 'published' : 'withdrawn';
    item.reviewedAt = new Date().toISOString();
  }

  function caseReview(data, body, lead) {
    const analysis = data.analyses.find(item => item.id === body.reviewId && item.kind === 'review' && item.leadId === body.leadId);
    if (!analysis) throw new WorkspaceError(422, '请先完成此客户的聊单复盘');
    if (!evidenceIsCurrent(lead,data,analysis.chatKey,analysis.evidenceVersions)) {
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
    if (['bind', 'review', 'case-draft', 'case-publish', 'case-withdraw'].includes(command) && !can(actor, 'chat:review')) {
      throw new WorkspaceError(403, '请使用老板账号操作');
    }
    if (['bind', 'case-publish', 'case-withdraw'].includes(command) && !hasAllScope(actor)) {
      throw new WorkspaceError(403, '当前操作需要全局聊天复盘权限');
    }
    const data = state();
    if (!lead && !['case-publish', 'case-withdraw'].includes(command)) throw new WorkspaceError(404, '请先选择可查看的客户');
    switch (command) {
      case 'bind': {
        const chat = archiveSnapshot(archivePath, null, true).conversations.find(item => item.id === body.conversationId);
        if (!chat || !sourceAllowed(chat.source)) throw new WorkspaceError(404, '找不到这个单聊会话');
        changeState(current => {
          if (!scope(actor).allowed.some(item => item.id === lead.id)) throw new WorkspaceError(409, '客户归属已变化，请刷新后重试');
          if (current.bindings.some(item => item.chatKey === chat.id && item.leadId !== lead.id)) {
            throw new WorkspaceError(409, '该会话已关联其他客户');
          }
          current.bindings = current.bindings.filter(item => item.leadId !== lead.id);
          current.bindings.push({ leadId: lead.id, chatKey: chat.id, ...(!hasAllScope(actor) && actorId(actor) === lead.owner?.id ? { ownerId: actorId(actor) } : {}) });
        });
        queueAnalysis?.(lead.id);
        break;
      }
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
        const candidate = url.searchParams.get('candidate');
        if (candidate) {
          if (!can(actor, 'chat:review') || !hasAllScope(actor)) throw new WorkspaceError(403, '请使用老板账号操作');
          const chats = archiveSnapshot(archivePath, null, true).conversations;
          if (!chats.some(chat => chat.id === candidate && sourceAllowed(chat.source))) {
            throw new WorkspaceError(404, '找不到这个单聊会话');
          }
          const { messages } = archiveSnapshot(archivePath, candidate, false);
          result = { messages: messages.slice(-3).map(({ at, direction, text: body }) => ({ at, direction, text: text(body, 120) })) };
        } else {
          const leadId = url.searchParams.get('lead');
          result = view(actor, leadId, employee, url.searchParams.get('mode') === 'single' || url.searchParams.get('single') === '1');
        }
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
      return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } });
    }
  };
  return Object.assign(handle, { readMessages, firstResponseEvidence, followupResponseEvidence, customerFacts, customerFactsCompact, readCustomerContext, readAnalysisContext });
}

