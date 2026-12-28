import { forViewer } from '../customer-finance.mjs';
import { recordArchiveChange } from '../followup-submissions.mjs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { salesRosterStatus } from '../sales-role.mjs';
import { storeLead, WorkbenchStorageError } from '../store/index.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { followupPool } from '../followup-pool.mjs';
import { manualGradeLocked } from '../sales-grading.mjs';
import { salesCustomerCard } from '../sales-daily.mjs';
import { applyWeComLifecycle, isLocalWeComCustomerId, isWorkbenchCustomerId, prepareWeComImport, weComCustomerId } from '../wecom-leads.mjs';
import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';
import { canReadOwner } from './authorization.mjs';
import { isRetired } from '../retired-tables.mjs';
import { purchasePlanApplies } from '../purchase-grading.mjs';
import { screenshotUploadStatus } from '../modules/crm-v2/view.mjs';
import { customerTransfers } from '../customer-transfers.mjs';
import { projectionValue } from '../store/projection.mjs';
import { handoffCustomer, transferCustomerBatch } from './customer-handoff.mjs';
import { INTERNAL_TRANSFER_ADD_WAYS } from '../modules/intake-master/acquisition.mjs';
import { createCustomerAccess } from '../modules/mobile-api/customer-access.mjs';

export function createLeadServices({ storage, dossierConfig, dossierQueue, accounts, wecomLoginConfig, chatGrading, reconcileAutoStage,
  chatWorkspace, lastScreenshotAt = () => null, autoGradeEnabled, gradeSuggestions, masterConfigured, originalCustomers, dossiers, customerMaster,
  callFeishu, wecomReportTable, readSyncConfig, readOnlyResponse, onIntake, companyIdentity,
  aiTableOnly = () => false, ensureAiRow, uploadNewCustomer = id => customerMaster.upload(id),
  autoPublish = () => true, portraitCard = () => null, followStatusOf = null,
  logger = console, now = Date.now, transcriptionAvailable, sandbox, publish, legacyWorker = true, retired = isRetired }) {
  const includeDailyLead = isMasterCustomer;
  const supported = id => isWorkbenchCustomerId(id) || isLocalWeComCustomerId(id);
  const resolveOwner = (corpId, memberId, name) => {
    const person = accounts.directory.leadOwner(corpId, memberId, name || '企微成员');
    return { id: person.id, name: person.name, ...(person.pausedBindingId && {pausedBindingId:person.pausedBindingId}),
      ...(person.takeoverId && {takeoverId:person.takeoverId}) };
  };
  let refreshingLeadData = false;

  async function withLeadRefresh(refresh) {
    if (refreshingLeadData) throw new RequestError(409, '客户资料正在更新，请稍后重试');
    refreshingLeadData = true;
    try { return await refresh(); } finally { refreshingLeadData = false; }
  }

  function peopleFor(leads, { includeDisabled = false } = {}) {
    const people = new Map(leads.filter(lead => lead.owner).map(lead => [lead.owner.id, lead.owner]));
    for (const lead of leads) {
      for (const event of lead.events || []) {
        if (event.type === 'handoff' && event.fromOwner?.id && !people.has(event.fromOwner.id)) {
          people.set(event.fromOwner.id, event.fromOwner);
        }
        if (event.type === 'follow' && event.employeeId && event.actor && !people.has(event.employeeId)) {
          people.set(event.employeeId, { id: event.employeeId, name: event.actor });
        }
      }
    }
    for (const member of accounts?.mappedMembers(wecomLoginConfig().corpId) || []) people.set(member.id, member);
    // 客户和交接记录可能引用已离开名单的人，以人员目录的最新状态为准。
    return [...people.values()].map(person => {
      const member = accounts?.directory?.get(person.id);
      const status = salesRosterStatus(member);
      return status && person.status !== status ? { ...person, status } : person;
    }).filter(person => !person.id.startsWith('unclaimed-') && !['dismissed','placeholder'].includes(person.status) && (includeDisabled || person.status !== 'disabled'));
  }

  function projectLead(lead) {
    if (lead.wecom === true && dossierConfig?.sourceIds?.[lead.id]) lead = { ...lead, wecom: dossierConfig.sourceIds[lead.id] };
    return lead;
  }

  function load(ownerId) {
    return projectionValue([load, ownerId], () => readLeads(ownerId));
  }

  const mappedPeople = () => projectionValue([mappedPeople], () => new Map(accounts.mappedMembers().map(person => [person.id, person])));
  function withOwnerName(lead) {
    const person = mappedPeople().get(lead.owner?.id);
    return person ? { ...lead, owner: person } : lead;
  }

  function readLeads(ownerId) {
    return storage.listCustomers({ ownerId }).map(row => row.body).filter(lead => supported(lead.id))
      .map(lead => projectLead(withOwnerName(lead)));
  }

  function getLead(id, { direct = false } = {}) {
    if (!supported(id)) return;
    return projectionValue([getLead, id, direct], () => {
      if (storage.readOnly && (!direct || !storage.sqlite)) return load().find(lead => lead.id === id);
      const row = storage.getCustomer(id);
      if (row) return projectLead(row.body);
    });
  }

  function updateLead(id, mutate) {
    return storage.updateCustomer(id, current => {
      const lead=projectLead(current);
      const first=lead.events?.[0]?.id;
      const result=mutate(lead);
      const event=result?.events?.[0];
      if (event?.type==='follow' && event.id && first!==event.id && event.recordedAt && !event.revokedAt) {
        recordArchiveChange(storage,id,'follow',event.id,event.recordedAt);
      }
      return result;
    }).body;
  }

  function transferCustomer(session, { action, customerId, id, fromId }) {
    return storage.transaction(() => {
      accounts.requireAdmin(session);
      if (typeof id !== 'string') throw new RequestError(400, '请选择接手人员');
      const tenant = session.identity?.tenantKey;
      const person = accounts.directory.get(id);
      if (tenant && person?.feishu_tenant !== tenant) throw new RequestError(404, '找不到本公司员工');
      if (person?.status !== 'active' || !person.wecom_user_id || person.sales_removed ||
          (accounts.officeRolesFor && (!accounts.officeRolesFor(person).sales || person.wecom_binding_status !== 'verified')) ||
          accounts.protectedReceptionState?.(person) === 'conflict') {
        throw new RequestError(409, '请选择已核验接待号且具有销售资格的在职人员');
      }
      // The legacy roster also contains local-only archive rows. For tenant-scoped cards
      // use the same per-request company proof as the customer API, before any handoff.
      const checkSource = lead => {
        if (!tenant) return;
        const source = lead.owner?.id && accounts.directory.get(lead.owner.id);
        if ((lead.tenantKey != null && lead.tenantKey !== tenant) ||
            (source?.feishu_tenant && source.feishu_tenant !== tenant) ||
            ((lead.wecom?.corpId || accounts.governed?.(tenant)) && !session.customers?.access(lead))) {
          throw new RequestError(404, '找不到此客户');
        }
        if (lead.owner?.id?.startsWith('unclaimed-') || source?.placeholder)
          throw new RequestError(409, '待分配客户须经接待核验后逐户处理');
      };
      if (action === 'transfer-all') {
        const previous = typeof fromId === 'string' && accounts.directory.get(fromId);
        if (tenant && previous?.feishu_tenant !== tenant && !accounts.localPending?.(previous, tenant))
          throw new RequestError(404, '找不到本公司员工');
        if (!previous || (!previous.sales_removed && !['disabled', 'dismissed'].includes(previous.status))) {
          throw new RequestError(409, '仅可批量转交已离职或已移出人员的客户');
        }
        if (!accounts.rolesFor(person).some(role => ['sales', 'sales_rep'].includes(role))) {
          throw new RequestError(409, '请选择在职销售接手客户');
        }
        const customers = storage.listCustomers({ ownerId: fromId });
        // 允许管理员改派刚自动接手的原批客户，跳过已经单独移交或另行接管的客户。
        const batch = previous.sales_removed && storage.doc('sales-role-last-handoff').get(fromId);
        if (batch && batch.epoch === previous.sales_epoch && batch.successorId !== id) {
          for (const key of batch.customerIds) {
            const row = storage.getCustomer(key);
            const last = row?.body.events?.find(e => e.type === 'handoff');
            if (row?.owner_id === batch.successorId && last?.reason === '销售岗位移除交接' && last.fromOwner?.id === fromId) customers.push(row);
          }
        }
        for (const row of customers) checkSource(projectLead(row.body));
        return transferCustomerBatch({ storage, rows: customers, person, actor: session.person, now, publish, project: projectLead });
      }
      const lead = getLead(customerId);
      if (!lead?.owner?.id) throw new RequestError(404, '找不到此客户');
      checkSource(lead);
      return lead.owner.id === id ? lead : handoffCustomer({ storage, lead, person, actor: session.person, now, publish, project: projectLead });
    });
  }

  // 客户等级统一用「只看聊天记录」的 SABC：AI 优先，人工改过的以人工为准
  function projectCustomer(lead, actor = 'manager') {
    if (!lead) return lead;
    return projectCustomers([lead], actor)[0];
  }

  function projectCustomerById(lead, actor) {
    if (!isMasterCustomer(lead) || !(actor.customers ? actor.customers.access(lead) : canReadOwner(actor, lead.owner?.id))) return null;
    const named = withOwnerName(lead);
    return projectCustomer(named, actor);
  }

  function applyChatGrade(lead, card) {
    if (!chatGrading || !card) return card;
    const view = chatGrading.view(lead);
    const decided = ['S', 'A', 'B', 'C'].includes(view.grade);
    return { ...card, effectiveGrade: view.grade, gradeOrigin: view.source === '人工' ? 'set' : decided ? 'chat' : '',
      chatGrade: view };
  }
  function projectCustomerBase(lead, actor, compact) {
    let facts;
    if (compact && chatWorkspace.customerFactsCompact) facts = chatWorkspace.customerFactsCompact(lead);
    else {
      facts = chatWorkspace.customerFacts(lead);
      if (compact && facts) facts = { ...facts, version: '', recent: facts.recent?.slice(-1) || [] };
    }
    const customer = salesCustomerCard(lead, facts, actor);
    let headline = '';
    try { headline = customer ? portraitCard(lead)?.headline || '' : ''; } catch { headline = ''; }
    const card = customer && { ...customer, screenshotUpload: screenshotUploadStatus(lead, lastScreenshotAt(lead), now()), ...(headline && { headline }),
      transfers: customerTransfers(lead) };
    if (!card) return card;
    if (compact) {
      card._compact = true;
      card.events = [];
      if (card.profile?.chats) card.profile = { ...card.profile, chats: [] };
    }
    // 结合跟进记录和客户态度判断状态。
    let follow = null;
    try { follow = followStatusOf?.(lead, facts) || null; } catch { follow = null; }
    if (follow) Object.assign(card, { queueStatus: follow.queueStatus, statusReason: follow.reason, autoStatus: true,
      ...(follow.ai && { statusByAi: true }),
      ...(follow.suggestedNextAt && !card.nextAt && { nextAt: follow.suggestedNextAt, nextStep: card.nextStep || '客户约的时间到了，再联系一下' }) });
    let identity;
    if (card.events?.some(event => /^P-/.test(event.actor || ''))) {
      identity = { tenant: companyIdentity?.()?.tenantKey, corp: readSyncConfig().corpId };
      card.events = card.events.map(event => {
        if (!/^P-/.test(event.actor || '')) return event;
        const person = accounts.directory?.get(event.actor);
        const visible = person && (person.feishu_tenant ? person.feishu_tenant === identity.tenant :
          identity.corp && person.wecom_corp_id === identity.corp);
        return { ...event, actorName: visible && person.name || '未知操作人' };
      });
    }
    const purchase = gradeSuggestions.rating?.(lead);
    if (purchase) {
      const active = purchase.active;
      return { ...card, purchaseRating: {
        active: active && { id: active.id, name: active.name, effective: active.effective, review: active.review,
          candidate: { grade: active.candidate.grade, status: active.candidate.status } },
        products: purchase.items.map(item => ({ id: item.id, name: item.name })),
        status: purchase.status, legacy: purchase.legacy, canFollow: purchase.canFollow,
        canReply: purchase.canReply,
        canRecordInternalWork: purchase.canRecordInternalWork, canProactiveOutreach: purchase.canProactiveOutreach,
      }, ...(() => {
        // 新评级里没定的，就用以前定的等级，免得列表上看不到
        const set = active?.effective && !active.effective.cleared ? active.effective.grade || '' : '';
        const legacy = purchase.legacy && !purchase.legacy.cleared ? purchase.legacy.grade || '' : '';
        return { effectiveGrade: set || legacy, gradeOrigin: set ? 'set' : legacy ? 'legacy' : '', suggestedGrade: active?.candidate?.grade || '' };
      })(), manualGrade: lead.grade || '',
        ...(purchasePlanApplies(lead, purchase) ? {} : { nextStep: '', nextAt: '' }) };
    }
    const automatic = manualGradeLocked(lead) ? null : gradeSuggestions.automatic(lead);
    const candidate = gradeSuggestions.inspect(lead).suggestion;
    const suggestion = candidate?.unified || candidate?.judgment ? candidate : null;
    if (!autoGradeEnabled && !suggestion && !automatic) return card;
    return { ...card, effectiveGrade: lead.grade || automatic?.grade || '',
      manualGrade: lead.grade || '', gradeLocked: manualGradeLocked(lead),
      cReason: lead.cReason || (automatic?.grade === 'C' ? automatic.reason : ''),
      autoGradeEnabled: Boolean(autoGradeEnabled || automatic || suggestion),
      gradeSource: manualGradeLocked(lead) ? '人工' : automatic ? '系统' : '',
      ...((suggestion || automatic) ? { automaticGrade: {
        grade: (suggestion || automatic).grade, reason: (suggestion || automatic).reason,
        evidence: (suggestion || automatic).evidence, at: (suggestion || automatic).at,
        confidence: (suggestion || automatic).confidence || 'low',
      } } : {}) };
  }
  function projectCustomers(leads, actor = 'manager', { compact = false } = {}) {
    return leads.map(lead => forViewer(applyChatGrade(lead, projectCustomerBase(lead, actor, compact)),lead,actor));
  }
  function payload(leads, lead = null) {
    leads = leads.filter(followupPool(storage));
    const owners = new Map();
    for (const item of leads) {
      if (item.owner) owners.set(item.owner.id, item.owner);
    }
    const agents = [...owners.values()].filter(person => !person.id?.startsWith('unclaimed-') &&
      !['disabled', 'dismissed', 'placeholder'].includes(salesRosterStatus(accounts?.directory?.get(person.id))));
    return { lead: projectCustomer(lead), leads: projectCustomers(leads), agents, chatWorkspaceReady: true,
      upgradeMessage: storage.peopleUnavailable ? storage.unavailable().message : undefined,
      localIdentityPending: leads.filter(item => isLocalWeComCustomerId(item.id)).length,
      dailyAgents: peopleFor(leads.filter(includeDailyLead)), gradeSuggestionReady: Boolean(gradeSuggestions),
      salesAccountsReady: true, transcriptionAvailable,
      customerMaster: { configured: masterConfigured(), aiTableOnly: aiTableOnly() },
      masterCustomers: leads.filter(isMasterCustomer).map(item => ({
        id: item.id, name: item.name, owner: item.owner?.name,
        lastChatAt: item.profile?.lastChatAt,
      })) };
  }

  const wecomBusy = new Set();
  const formatReportTime = iso => {
    if (!iso) return null;
    if (iso.length === 10) return iso + ' 00:00';
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(iso));
  };

  async function syncWeComLead(lead) {
    if (aiTableOnly()) {
      let updates;
      try {
        await ensureAiRow(lead.id);
        updates = { feishuSync: '已同步', feishuStage: lead.stage, feishuCreateUncertain: false };
      } catch (error) {
        // 跟进已经保存，沿用进线队列补建总表行。
        if (!intakeUploads.get(lead.id)) intakeUploads.set(lead.id, {
          attempts: 1, issue: error.message || '总表建行待重试', next: now() + 60000,
        });
        updates = { feishuSync: '同步中' };
      }
      storeLead(storage, lead.id, current => ({ ...current, ...updates }));
      return Object.assign(lead, updates);
    }
    // 旧客户表已停用：基本信息由「客户跟进总表」的新客户建行任务负责
    if (retired(wecomReportTable())) return lead;
    if (originalCustomers()) {
      if (!autoPublish()) return lead;
      const updates = {};
      try {
        dossiers.retainEvidence(lead);
        await customerMaster.upload(lead.id);
        updates.feishuSync = '已同步';
        updates.feishuStage = lead.stage;
        updates.feishuCreateUncertain = false;
      } catch (error) {
        updates.feishuSync = error.message || '飞书同步待重试';
        dossierQueue.queueDossier(lead.id);
      }
      storeLead(storage, lead.id, current => ({ ...current, ...updates }));
      return Object.assign(lead, updates);
    }
    const filter = JSON.stringify({ logic: 'and', conditions: [['同步键', '==', lead.id]] });
    const fields = {
      '联调记录': lead.name, '同步键': lead.id, '接待员工': lead.owner.name,
      '添加方式': lead.source, '添加时间': formatReportTime(lead.enteredAt),
      '首联状态': [lead.firstFollowAt ? '已首联' : '待首联'],
      '首联时间': formatReportTime(lead.firstFollowAt),
      '下次跟进时间': formatReportTime(lead.nextAt),
    };
    try {
      sandbox?.check('feishu', false, '写表格', { table: wecomReportTable(), key: lead.id, fields });
      const found = await callFeishu('+record-list', [
        '--format', 'json', '--limit', '2', '--field-id', '同步键', '--filter-json', filter,
      ], wecomReportTable());
      const ids = found.record_id_list;
      if (!Array.isArray(ids) || ids.length > 1 || found.has_more) {
        throw new Error('飞书联调表存在重复记录，请先核对。');
      }
      const recordId = ids[0];
      if (!recordId) {
        storeLead(storage, lead.id, current => {
          if (current.feishuCreateUncertain) throw new Error('上一笔飞书创建结果待确认，请先查看联调表。');
          return { ...current, feishuCreateUncertain: true };
        });
      }
      await callFeishu('+record-upsert', [
        ...(recordId ? ['--record-id', recordId] : []), '--json', JSON.stringify(fields),
      ], wecomReportTable());
      lead.feishuCreateUncertain = false;
      lead.feishuSync = '已同步';
      // 记录这次同步出去的阶段，避免每轮重复写飞书
      lead.feishuStage = lead.stage;
    } catch (error) {
      lead.feishuSync = error.message || '飞书同步待重试';
    }
    return storeLead(storage, lead.id, current => ({ ...current, feishuSync: lead.feishuSync,
      ...(lead.feishuSync === '已同步' ? { feishuCreateUncertain: false, feishuStage: lead.feishuStage } : {}) }));
  }

  async function handleWeComLead(id, action) {
    if (wecomBusy.has(id)) throw new RequestError(409, '该客资正在同步，请稍后重试。');
    wecomBusy.add(id);
    try { return await action(); } finally { wecomBusy.delete(id); }
  }

  function wecomWorker(request) {
    if (!legacyWorker || request.headers.get('origin') || request.headers.get('sec-fetch-site')) return false;
    const secret = readSyncConfig().secret;
    const signature = request.headers.get('x-sales-pilot');
    if (typeof secret !== 'string' || secret.trim().length < 20 || !/^[a-f0-9]{64}$/.test(signature || '')) return false;
    const expected = createHash('sha256').update('sales-wecom-import:' + secret.trim()).digest();
    return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
  }

  const intakeUploads = storage.doc('intake-uploads');
  async function uploadIntake(id) {
    const job = intakeUploads.get(id);
    if (!job || wecomBusy.has(id) || originalCustomers() && !autoPublish()) return;
    await handleWeComLead(id, async () => {
      try {
        await uploadNewCustomer(id);
        storage.transaction(() => {
          updateLead(id, current => ({ ...current, feishuSync: '已同步', feishuStage: current.stage }));
          intakeUploads.delete(id);
        });
      } catch (error) {
        const attempts = job.attempts + 1;
        const issue = (error.message || '飞书同步待重试').slice(0, 250);
        storage.transaction(() => {
          updateLead(id, current => ({ ...current, feishuSync: aiTableOnly() ? '同步中' : issue }));
          intakeUploads.set(id, { attempts, issue, next: now() + Math.min(3600000, 60000 * 2 ** Math.min(6, attempts - 1)) });
        });
      }
    });
  }

  async function retryIntake(stopped) {
    const due = intakeUploads.entries().filter(([, job]) => job.next <= now()).slice(0, 4);
    for (const [id] of due) {
      if (stopped()) break;
      await uploadIntake(id);
    }
  }

  function intakeStatus() {
    const pending = intakeUploads.entries();
    return { pending: pending.length, recent: pending.slice(-20).map(([customerId, job]) => ({ customerId, ...job })) };
  }

  async function ingestNewCustomer(body, at, { observedByCallback = false } = {}) {
    const id = weComCustomerId(body.corpId, body.externalId);
    const created = storage.transaction(() => {
      if (storage.getCustomer(id)) return false;
      const lead = prepareWeComImport(body, at, null, RequestError, resolveOwner);
      const tenant = companyIdentity?.()?.tenantKey;
      if (tenant) {
        const config = readSyncConfig();
        const corps = [config.corpId, ...(config.intakeMaster?.ownedCorpIds ?? [])];
        if (corps.includes(body.corpId)) {
          const scope = createCustomerAccess({ storage, configuredCorps: () => corps }).snapshot({
            actor: { tenantId: tenant }, workspaceTenant: () => tenant,
            ownerTenantFor: id => accounts.directory.get(id)?.feishu_tenant,
          });
          if (scope.companyProof(lead).decision !== 'review') lead.tenantKey = tenant;
        }
      }
      if (observedByCallback) lead.wecom.observedAt = now();
      storage.insertCustomer({ ...lead, feishuSync: '同步中' });
      intakeUploads.set(id, { attempts: 0, issue: '', next: now() });
      return true;
    });
    if (created) {
      await uploadIntake(id);
      if (!body.backfill && !INTERNAL_TRANSFER_ADD_WAYS.has(body.addWay)) await onIntake(id);
    }
    return { lead: getLead(id), created };
  }

  async function importWeCom(request, body, at) {
    if (!wecomWorker(request)) throw new RequestError(403, '请通过本机企微同步器导入');
    return ingestNewCustomer(body, at);
  }

  async function applyLifecycle(body, at, { observedByCallback = false } = {}) {
    const id = weComCustomerId(body.corpId, body.externalId);
    return handleWeComLead(id, async () => {
      let changed = false;
      let staleObservation = false;
      const lead = storeLead(storage, id, current => {
        const previous = current && projectLead(current);
        if (body.kind === 'removed' && Number.isFinite(body.scanStartedAt) &&
            previous?.wecom?.observedAt >= body.scanStartedAt) {
          staleObservation = true;
          return;
        }
        // Existing contact metadata does not require (or create) a new customer assignment.
        const next = applyWeComLifecycle(previous, body, at, RequestError, (corp,member,name) =>
          accounts.directory.bindingOwner(corp,member) ?? resolveOwner(corp,member,name));
        changed = next !== previous;
        if (observedByCallback) return { ...next, wecom: { ...next.wecom, observedAt: now() } };
        return changed ? next : undefined;
      });
      if (changed && body.kind !== 'matching-clues') dossierQueue.queueDossier(id);
      return { lead: getLead(lead.id), changed, ...(staleObservation && { staleObservation }) };
    });
  }

  async function changeWeComLifecycle(request, body, at) {
    if (!wecomWorker(request)) throw new RequestError(403, '请通过本机企微同步器更新客户状态');
    return applyLifecycle(body, at);
  }

  function recordFollow(lead, body, at) {
    const text = typeof body.note === 'string' ? body.note.trim() : '';
    const nextAt = typeof body.nextAt === 'string' ? body.nextAt : '';
    if (!text || text.length > 500) throw new RequestError(400, '请输入 1 至 500 字的跟进内容');
    if (nextAt && (!/^\d{4}-\d{2}-\d{2}$/.test(nextAt) || !Number.isFinite(Date.parse(nextAt)))) {
      throw new RequestError(400, '下次跟进日期有误');
    }
    lead.stage = '已跟进';
    lead.nextAt = nextAt;
    lead.events.unshift({ type: 'follow', at, occurredAt: at, recordedAt: at, actor: lead.owner.name,
      employeeId: lead.owner.id, channel: '其他', text, nextAt });
  }

  const routes = [{
      path: '/api/sales/lead',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        return Response.json(payload(load()), { headers: { 'Cache-Control': 'no-store' } });
      },
  }, {
      path: '/api/sales/wecom-follow',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'Cache-Control': 'no-store' };
        try {
          const rejected = readOnlyResponse(request);
          if (rejected) return rejected;
          const body = await request.json();
          if (typeof body?.id !== 'string' || (body.action !== 'follow' && body.action !== 'sync')) {
            throw new RequestError(400, '提交内容有误。');
          }
          const data = await handleWeComLead(body.id, async () => {
            const lead = storeLead(storage, body.id, current => {
              if ((!current?.wecom && !isLocalWeComCustomerId(body.id)) || !current?.owner ||
                  current.owner.id !== body.actor) throw new RequestError(403, '请切换为企微接待人。');
              if (current.owner.id.startsWith('unclaimed-') || ['disabled','dismissed','placeholder'].includes(salesRosterStatus(accounts.directory?.get(current.owner.id)))) {
                throw new RequestError(403, '该客户负责人已不在销售名单，请先转交客户。');
              }
              if (body.action === 'sync') return undefined;
              const at = new Date(now()).toISOString();
              const next = projectLead(current);
              next.events ||= [];
              recordFollow(next, body, at);
              recordArchiveChange(storage, body.id, 'follow', next.events[0].id || at, at);
              next.firstFollowAt ||= at;
              if (!isLocalWeComCustomerId(body.id)) next.feishuSync = '同步中';
              return next;
            });
            if (body.action === 'follow') {
              reconcileAutoStage?.(lead.id, { triggerGrade:false, evidenceChanged:true });
              if (dossiers?.customerFacts?.configured) dossiers.customerFacts.trigger(lead.id);
              else dossierQueue.queueDossier(lead.id);
            }
            if (!isLocalWeComCustomerId(lead.id)) await syncWeComLead(lead);
            return payload(load(), lead);
          });
          return Response.json(data, { headers });
        } catch (error) {
          const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
          return Response.json({ error: known ? error.message : '无法保存或同步，请刷新后重试。' },
            { headers, status: known ? error.status : 400 });
        }
      },
  }];

  const wecomRows = () => load().filter(lead => lead.wecom?.externalId && !lead.wecom.local)
    .map(lead => ({ corpId: lead.wecom.corpId, externalId: lead.wecom.externalId,
      memberId: lead.wecom.memberId ?? accounts.directory?.get(lead.wecomOwnerId ?? lead.owner?.id)?.wecomAccounts[0]?.userId,
      ownerId: lead.wecomOwnerId ?? lead.owner?.id, removed: Boolean(lead.wecom.removed),
      matchingClues: Boolean(lead.wecom.name) && Array.isArray(lead.wecom.remark_mobiles) }));

  return { load, getLead, withOwnerName, wecomRows, updateLead, peopleFor, projectCustomer, projectCustomerById, projectCustomers, payload, syncWeComLead, withLeadRefresh, transferCustomer,
    wecomWorker, importWeCom, changeWeComLifecycle, ingestNewCustomer, applyLifecycle, retryIntake, intakeStatus,
    busy: id => refreshingLeadData || (id ? wecomBusy.has(id) : wecomBusy.size > 0),
    routes };
}

export function createLeadCallback({ load, payload, wecomWorker, importWeCom, changeWeComLifecycle, wecomRows, discoverMembers,
  withLeadRefresh, analyzeLeads, readMessages, hasModel, customerAnalysis,
  repairEnvironment, connections, logger, now, portraitAcceptance = false, intakeAllowed = () => true }) {
  return async request => {
    const worker = wecomWorker(request);
    if (request.method === 'GET') {
      return reply(200, worker ? { leads: wecomRows() }
        : payload(load().filter(item => !item.wecom)));
    }
    if (request.method !== 'POST') throw new RequestError(405, '操作不支持');
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      throw new RequestError(415, '提交格式不支持');
    }
    const body = await readBody(request);
    if (!body || typeof body !== 'object') throw new RequestError(400, '提交内容格式有误');
    if (body.action === 'wecom-directory') {
      if (!worker) throw new RequestError(403, '请通过公司企微同步器更新通讯录');
      if (!intakeAllowed()) throw new RequestError(409, '常驻进线待管理员确认');
      if (!Array.isArray(body.members) || body.members.length > 100) throw new RequestError(400, '企微成员列表无效');
      discoverMembers(body.corpId, body.members);
      return reply(200, { ok: true });
    }
    const leads = load();
    const at = new Date(now()).toISOString();
    if (body.action === 'wecom-import') {
      if (!intakeAllowed()) throw new RequestError(409, '常驻进线待管理员确认');
      return reply(200, await importWeCom(request, body, at));
    }
    if (body.action === 'wecom-lifecycle') return reply(200, await changeWeComLifecycle(request, body, at));
    if (worker) throw new RequestError(403, '同步器只可导入企微客户');
    if (body.action === 'analyze') {
      if (portraitAcceptance && (typeof body.id !== 'string' || !body.id.trim())) {
        throw new RequestError(409, '画像验收期间，请打开一张客户卡单独分析。');
      }
      return analyzeLeads({ body, leads, readMessages, hasModel, customerAnalysis, payload, load, withLeadRefresh });
    }
    if (body.action === 'repair') return withLeadRefresh(async () => {
      const steps = await repairEnvironment();
      if (steps.disabled) return reply(409, steps);
      return reply(200, { ...payload(load()), repair: { steps } });
    });
    if (['save-config', 'test-config', 'sync-now', 'save-notify', 'check-notify', 'test-notify'].includes(body.action)) return connections.handleAction(body);
    throw new RequestError(400, '未知操作');
  };
}
