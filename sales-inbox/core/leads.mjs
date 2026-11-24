import { createHash } from 'node:crypto';
import { storeLead, WorkbenchStorageError } from '../store/index.mjs';
import { isMasterCustomer } from '../customer-master.mjs';
import { manualGradeLocked } from '../sales-grading.mjs';
import { salesCustomerCard } from '../sales-daily.mjs';
import { applyWeComLifecycle, isLocalWeComCustomerId, isWeComCustomerId, prepareWeComImport, weComCustomerId } from '../wecom-leads.mjs';
import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';

export function createLeadServices({ storage, dossierConfig, localWeCom, accounts, wecomLoginConfig,
  chatWorkspace, autoGradeEnabled, gradeSuggestions, masterConfigured, originalCustomers, dossiers, customerMaster,
  callFeishu, wecomReportTable, readSyncConfig, readOnlyResponse, logger = console, now = Date.now, transcriptionAvailable }) {
  const includeDailyLead = isMasterCustomer;
  const supported = id => isWeComCustomerId(id) || isLocalWeComCustomerId(id);
  const resolveOwner = (corpId, memberId, name) => {
    const person = accounts.directory.forWeCom(corpId, memberId, name || '企微成员');
    return { id: person.id, name: person.name };
  };
  let refreshingLeadData = false;

  async function withLeadRefresh(refresh) {
    if (refreshingLeadData) throw new RequestError(409, '客户资料正在更新，请稍后重试');
    refreshingLeadData = true;
    try { return await refresh(); } finally { refreshingLeadData = false; }
  }

  function peopleFor(leads) {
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
    return [...people.values()];
  }

  function projectLead(lead, events = []) {
    if (lead.wecom === true && dossierConfig?.sourceIds?.[lead.id]) lead = { ...lead, wecom: dossierConfig.sourceIds[lead.id] };
    return events.length ? { ...lead, events: [...events.filter(event => !(lead.events || []).some(row => row.id === event.id)),
      ...(lead.events || [])].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)) } : lead;
  }

  function load(ownerId) {
    const claims = Map.groupBy(localWeCom.claimEvents(), ([id]) => id);
    const contacts = storage.listCustomers({ ownerId }).map(row => row.body);
    if (storage.readOnly && !storage.sqlite) contacts.push(...localWeCom.importedLeads().filter(lead => !ownerId || lead.owner?.id === ownerId));
    const people = new Map(accounts.mappedMembers().map(person => [person.id, person]));
    return contacts.filter(lead => supported(lead.id)).map(lead => {
      const person = people.get(lead.owner?.id);
      return projectLead(person ? { ...lead, owner: person } : lead, claims.get(lead.id)?.map(([, event]) => event));
    });
  }

  function getLead(id) {
    if (!supported(id)) return;
    if (storage.readOnly) return load().find(lead => lead.id === id);
    const row = storage.getCustomer(id);
    if (row) return projectLead(row.body, localWeCom.claimEvents(id).map(([, event]) => event));
  }

  function updateLead(id, mutate) {
    return storage.updateCustomer(id, current => mutate(projectLead(current))).body;
  }

  function transferCustomer(session, { customerId, id }) {
    return storage.transaction(() => {
      accounts.requireAdmin(session);
      const person = accounts.directory.get(id);
      if (person?.status !== 'active' || !person.wecom_user_id) throw new RequestError(409, '请选择已绑定企微的在职人员');
      const lead = getLead(customerId);
      if (!lead?.owner?.id) throw new RequestError(404, '找不到此客户');
      if (lead.owner.id === id) return lead;
      const owner = { id, name: person.name };
      const at = new Date(now()).toISOString();
      return updateLead(customerId, current => ({ ...current, owner,
        initialOwnerId: current.initialOwnerId ?? current.owner.id,
        ...(current.wecom?.externalId && !current.wecom.local ? {
          wecomOwnerId: current.wecomOwnerId ?? current.owner.id,
        } : {}),
        events: [{ id: 'handoff-' + crypto.randomUUID(), type: 'handoff', at, actor: session.person.name,
          employeeId: session.person.id, fromOwner: current.owner, toOwner: owner,
          text: '客户转交至 ' + owner.name }, ...(current.events || [])],
      }));
    });
  }

  function projectCustomer(lead, actor = 'manager') {
    const card = salesCustomerCard(lead, lead ? chatWorkspace.customerFacts(lead) : undefined, actor);
    if (!card || !autoGradeEnabled) return card;
    const automatic = manualGradeLocked(lead) ? null : gradeSuggestions.automatic(lead);
    return { ...card, effectiveGrade: lead.grade || automatic?.grade || '',
      manualGrade: lead.grade || '', gradeLocked: manualGradeLocked(lead),
      cReason: lead.cReason || (automatic?.grade === 'C' ? automatic.reason : ''),
      autoGradeEnabled: true,
      gradeSource: manualGradeLocked(lead) ? '人工' : automatic ? '系统' : '',
      ...(automatic ? { automaticGrade: { reason: automatic.reason, evidence: automatic.evidence, at: automatic.at } } : {}) };
  }
  function payload(leads, lead = null) {
    const owners = new Map();
    for (const item of leads) {
      if (item.owner) owners.set(item.owner.id, item.owner);
    }
    const card = projectCustomer;
    return { lead: card(lead), leads: leads.map(card), agents: [...owners.values()], chatWorkspaceReady: true,
      upgradeMessage: storage.peopleUnavailable ? storage.unavailable().message : undefined,
      localIdentityPending: leads.filter(item => isLocalWeComCustomerId(item.id)).length,
      dailyAgents: peopleFor(leads.filter(includeDailyLead)), gradeSuggestionReady: Boolean(gradeSuggestions),
      salesAccountsReady: true, transcriptionAvailable,
      customerMaster: { configured: masterConfigured },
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
      timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(iso));
  };

  async function syncWeComLead(lead) {
    if (originalCustomers) {
      const updates = {};
      try {
        dossiers.retainEvidence(lead);
        await customerMaster.upload(lead.id);
        updates.feishuSync = '已同步';
        updates.feishuStage = lead.stage;
        updates.feishuCreateUncertain = false;
      } catch (error) {
        updates.feishuSync = error.message || '飞书同步待重试';
        localWeCom.queueDossier(lead.id);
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
      const found = await callFeishu('+record-list', [
        '--format', 'json', '--limit', '2', '--field-id', '同步键', '--filter-json', filter,
      ], wecomReportTable);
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
      ], wecomReportTable);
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
    if (request.headers.get('origin') || request.headers.get('sec-fetch-site')) return false;
    const secret = readSyncConfig().secret;
    return typeof secret === 'string' && secret.trim().length >= 20 &&
      request.headers.get('x-sales-pilot') === createHash('sha256').update('sales-wecom-import:' + secret.trim()).digest('hex');
  }

  async function importWeCom(request, body, at) {
    if (!wecomWorker(request)) throw new RequestError(403, '请通过本机企微同步器导入');
    const id = weComCustomerId(body.corpId, body.externalId);
    return handleWeComLead(id, async () => {
      let created;
      const lead = storeLead(storage, id, existing => {
        created = !existing;
        return { ...prepareWeComImport(body, at, existing && projectLead(existing), RequestError, resolveOwner), feishuSync: '同步中' };
      });
      return { lead: await syncWeComLead(lead), created };
    });
  }

  async function changeWeComLifecycle(request, body, at) {
    if (!wecomWorker(request)) throw new RequestError(403, '请通过本机企微同步器更新客户状态');
    const id = weComCustomerId(body.corpId, body.externalId);
    return handleWeComLead(id, async () => {
      let changed;
      const lead = storeLead(storage, id, current => {
        const previous = current && projectLead(current);
        const next = applyWeComLifecycle(previous, body, at, RequestError, resolveOwner);
        changed = next !== previous;
        return changed ? next : undefined;
      });
      if (changed && body.kind !== 'matching-clues') localWeCom.queueDossier(id);
      return { lead: getLead(lead.id), changed };
    });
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
              if (body.action === 'sync') return undefined;
              const at = new Date(now()).toISOString();
              const next = projectLead(current);
              next.events ||= [];
              recordFollow(next, body, at);
              next.firstFollowAt ||= at;
              if (!isLocalWeComCustomerId(body.id)) next.feishuSync = '同步中';
              return next;
            });
            if (body.action === 'follow') localWeCom.queueDossier(lead.id);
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

  return { load, getLead, updateLead, peopleFor, projectCustomer, payload, syncWeComLead, withLeadRefresh, transferCustomer,
    wecomWorker, importWeCom, changeWeComLifecycle, busy: id => refreshingLeadData || (id ? wecomBusy.has(id) : wecomBusy.size > 0),
    routes };
}

export function createLeadCallback({ load, payload, wecomWorker, importWeCom, changeWeComLifecycle, wecomMember,
  withLeadRefresh, collectLeadChanges, syncWeComLead, analyzeLeads, readMessages, hasModel, customerAnalysis,
  repairEnvironment, connections, archive, logger, now }) {
  return async request => {
    const worker = wecomWorker(request);
    if (request.method === 'GET') {
      return reply(200, worker ? { leads: load().filter(lead => lead.wecom?.externalId && !lead.wecom.local)
        .map(lead => ({ corpId: lead.wecom.corpId, externalId: lead.wecom.externalId, memberId: wecomMember(lead),
          ownerId: lead.wecomOwnerId ?? lead.owner?.id, removed: Boolean(lead.wecom.removed),
          matchingClues: Boolean(lead.wecom.name) && Array.isArray(lead.wecom.remark_mobiles) })) }
        : payload(load().filter(item => !item.wecom)));
    }
    if (request.method !== 'POST') throw new RequestError(405, '操作不支持');
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      throw new RequestError(415, '提交格式不支持');
    }
    const body = await readBody(request);
    if (!body || typeof body !== 'object') throw new RequestError(400, '提交内容格式有误');
    const leads = load();
    const at = new Date(now()).toISOString();
    if (body.action === 'wecom-import') return reply(200, await importWeCom(request, body, at));
    if (body.action === 'wecom-lifecycle') return reply(200, await changeWeComLifecycle(request, body, at));
    if (worker) throw new RequestError(403, '同步器只可导入企微客户');
    if (body.action === 'chat-sync') return withLeadRefresh(async () => {
      // 一键：触发企微本地采集 → 读归档库 → 合并进各客资 profile
      const result = await collectLeadChanges(leads);
      // 首联状态有变化的才回写飞书，避免每轮都打接口
      const pending = load().filter(item => item.wecom && item.owner && item.feishuStage !== item.stage);
      for (const lead of pending) {
        try {
          await syncWeComLead(lead);
        } catch (error) {
          logger.error('[sales-inbox] 飞书回写失败', lead.id, error.message);
        }
      }
      return reply(200, { ...payload(load()), chatSync: { ...result, feishuWritten: pending.length } });
    });
    if (body.action === 'analyze') return analyzeLeads({
      body, leads, readMessages, hasModel, customerAnalysis, payload, load, withLeadRefresh,
    });
    if (body.action === 'repair') return withLeadRefresh(async () => {
      // 一键连接：补齐环境 → 采集 → 合并，逐步返回结果
      const steps = await repairEnvironment();
      try {
        const result = await collectLeadChanges(leads);
        steps.push({
          key: 'collect',
          ok: true,
          text: '采集完成 · ' + result.chatTotal + ' 条消息（归档共 ' + result.messages + ' 条）',
        });
      } catch (error) {
        steps.push({ key: 'collect', ok: false, text: error.message });
      }
      return reply(200, { ...payload(load()), repair: { steps } });
    });
    if (['save-config', 'test-config', 'sync-now'].includes(body.action)) return connections.handleAction(body);
    if (['archive-collect', 'archive-export'].includes(body.action)) return archive.handleAction(body);
    throw new RequestError(400, '未知操作');
  };
}
